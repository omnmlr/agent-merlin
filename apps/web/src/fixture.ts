import type { ActionDescriptor, ActionRequest, Data, Project, Requirement, Surface, WorkspaceClient, WorkspaceEvent, WorkspaceSnapshot } from './types.ts';
import { asData, finiteOf, stringOf } from './types.ts';
import { ApiError } from './api.ts';
import { ProtocolError, parseSelection, assertSelectionRevision, parseSurface, validateActionRequest, validateUncompiledFeedbackEvidence } from '@merlin/protocol';

const STORAGE_KEY = 'merlin-local-fixture-v1';
const MAX_EVENTS = 500;
type Store = { snapshots: WorkspaceSnapshot[] };
type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void };
const clone = <T>(value: T): T => structuredClone(value);
function validated<T>(fn:()=>T):T {try{return fn();}catch(error){if(error instanceof ProtocolError)throw new ApiError('Local fixture request did not match the v0 protocol.',error.code==='stale_revision'?409:400,error.code);throw error;}}
const id = () => crypto.randomUUID();
const actions: ActionDescriptor[] = [
  { id: 'preview.set-style', label: 'Change style', mutates: true, inputSchema: {
    type: 'object', required: ['objectId'], properties: { objectId: { type: 'string', enum: ['hero.cta', 'hero.heading', 'hero.card'] }, color: {type:'string'}, radius: {type:'number',minimum:0,maximum:60} }, additionalProperties:false
  } },
  { id: 'preview.navigate', label: 'Open page', mutates: true, inputSchema: { type:'object', required:['page'], properties:{page:{type:'string',enum:['home','collection','about']}}, additionalProperties:false } },
  { id: 'preview.add', label: 'Add to bag', mutates: true, inputSchema: { type:'object', properties:{}, additionalProperties:false } },
  { id: 'preview.reset', label: 'Reset bag', mutates: true, inputSchema: { type:'object', properties:{}, additionalProperties:false } }
];

export function previewState(): Data {
  return {
    mode:'local-fixture', screen:'home', count:0,
    styles: {
      'hero.cta': { color:'#153b32', radius: 7 },
      'hero.heading': { color:'#17251e' },
      'hero.card': { color:'#d8dfcb', radius: 14 },
    }
  };
}
function seedStore(): Store {
  const p: Project = {id:'local-forme',title:'Forme — website study',revision:0};
  const s: Surface = {id:'forme-preview',projectId:p.id,kind:'preview',title:'Website preview',revision:0,state:previewState(),actions:clone(actions)};
  const note: Surface = {id:'forme-notes',projectId:p.id,kind:'document',title:'Design notes',revision:0,state:{mode:'local-fixture',text:'An editorial homepage for a fictional design object. Use Inspect to select an element. Use Interact to navigate or add to the bag. Change the selected button to compare actual rendering.'},actions:[]};
  return {snapshots:[{project:p,surfaces:[s,note],events:[],requirements:[],latestSeq:0},{project:{id:'local-empty',title:'Untitled workspace',revision:0},surfaces:[],events:[],requirements:[],latestSeq:0}]};
}
export const PUBLIC_OPENCHESS_ID='public-openchess';
export const PUBLIC_EMPTY_ID='public-empty';
const publicStore=():Store=>({snapshots:[{project:{id:PUBLIC_OPENCHESS_ID,title:'OpenChess',revision:0},surfaces:[{id:'openchess-public-website',projectId:PUBLIC_OPENCHESS_ID,kind:'preview',title:'OpenChess · live public website',revision:0,state:{mode:'public-project'},actions:[]}],events:[],requirements:[],latestSeq:0},{project:{id:PUBLIC_EMPTY_ID,title:'Untitled workspace',revision:0},surfaces:[],events:[],requirements:[],latestSeq:0}]});
function usableStore(value: unknown): value is Store {
  const data = asData(value);
  return Array.isArray(data.snapshots) && data.snapshots.length > 0 && data.snapshots.length <= 30 &&
    data.snapshots.every(v => {
      const d = asData(v); const p = asData(d.project);
      return typeof p.id === 'string' && typeof p.title === 'string' && typeof p.revision === 'number' &&
        Array.isArray(d.surfaces) && Array.isArray(d.events) && Array.isArray(d.requirements);
    });
}

/** This is an explicitly labelled, local deterministic web fixture, not an agent. */
export class FixtureWorkspace implements WorkspaceClient {
  readonly mode = 'fixture' as const;
  private store: Store;
  private listeners = new Map<string, Set<(event: WorkspaceEvent) => void>>();
  private receipts = new Map<string, { request: ActionRequest; surface: Surface }>();
  private readonly storage?: StorageLike;
  private readonly publicDemo:boolean;
  constructor(storage?: StorageLike, publicDemo=false) {
    this.publicDemo=publicDemo;
    this.storage=storage;
    this.store = publicDemo?publicStore():seedStore();
    try { const raw = storage?.getItem(publicDemo?'merlin-public-workspaces-v2':STORAGE_KEY); if (raw) { const parsed: unknown = JSON.parse(raw); if (usableStore(parsed) && (!publicDemo || parsed.snapshots.some(s=>s.project.id===PUBLIC_OPENCHESS_ID) && parsed.snapshots.every(s=>s.project.id!=='local-forme'))) this.store = parsed; } } catch { /* unavailable local storage */ }
  }
  private save() { try { this.storage?.setItem(this.publicDemo?'merlin-public-workspaces-v2':STORAGE_KEY, JSON.stringify(this.store)); } catch { /* session still works in memory */ } }
  private snapshot(id: string) {
    const found = this.store.snapshots.find(s => s.project.id === id);
    if (!found) throw new ApiError('Local project not found.', 404);
    return found;
  }
  async listProjects() { return this.store.snapshots.map(s => clone(s.project)); }
  async createProject(title: string) {
    const trimmed = title.trim();
    if (!trimmed || trimmed.length > 140) throw new ApiError('Enter a project title between 1 and 140 characters.', 400);
    if (this.store.snapshots.length >= 30) throw new ApiError('Local fixture project limit reached.', 400);
    const project: Project = { id: 'local-' + id(), title:trimmed,revision:0 };
    this.store.snapshots.push({ project, surfaces:[], events:[],requirements:[],latestSeq:0 });
    this.save(); return clone(project);
  }
  async getProject(id: string) { return clone(this.snapshot(id)); }
  async eventsSince(id: string, after: number) { return clone(this.snapshot(id).events.filter(e => (e.seq ?? 0) > after)); }
  private event(s: WorkspaceSnapshot, type: string, payload: Data, source: WorkspaceEvent['source']): WorkspaceEvent {
    const seq = (s.latestSeq ?? 0) + 1;
    const event: WorkspaceEvent = { id:id(),projectId:s.project.id,timestamp:new Date().toISOString(),source,type,payload:clone(payload),seq };
    s.latestSeq = seq; s.events.push(event); s.events = s.events.slice(-MAX_EVENTS);
    s.project.revision++;
    this.save();
    this.listeners.get(s.project.id)?.forEach(fn => fn(clone(event)));
    return clone(event);
  }
  async appendEvent(projectId: string, type: string, payload: Data) {
    if (!['user.selection','user.feedback','user.direction'].includes(type)) throw new ApiError('Unsupported local event type.', 400);
    if(Object.hasOwn(payload,'surface')||Object.hasOwn(payload,'requirement'))throw new ApiError('User events cannot publish authoritative state.',400,'reserved_event_payload');
    if (JSON.stringify(payload).length > 64_000) throw new ApiError('Feedback is too large.', 400);
    const snapshot=this.snapshot(projectId);
    if(type==='user.selection'||payload.selection!==undefined){
      const selected=validated(()=>parseSelection(payload.selection));
      const surface=snapshot.surfaces.find(s=>s.id===selected.surfaceId);
      if(!surface)throw new ApiError('Surface not found.',404);
      validated(()=>assertSelectionRevision(parseSurface(surface),selected));
    }
    return this.event(snapshot,type,payload,'user');
  }
  async applyAction(request: ActionRequest) {
    const receipt = this.receipts.get(request.id);
    if (receipt) {
      if (JSON.stringify(receipt.request) !== JSON.stringify(request)) throw new ApiError('Action ID reused with different input.',409);
      return clone(receipt.surface);
    }
    const s = this.snapshot(request.projectId);
    const surface = s.surfaces.find(v => v.id === request.surfaceId);
    if (!surface) throw new ApiError('Surface not found.',404);
    if (surface.revision !== request.expectedRevision) throw new ApiError('This surface changed. Review and retry.',409);
    if (!surface.actions.find(a => a.id === request.actionId)) throw new ApiError('Action is not registered.',400);
    const input = validated(()=>validateActionRequest(surface,request)).request.input;
    const next = clone(surface.state);
    if (request.actionId === 'preview.set-style') {
      const objectId = stringOf(input.objectId);
      if (!['hero.cta','hero.heading','hero.card'].includes(objectId)) throw new ApiError('Unknown fixture object.',400);
      const styles = asData(next.styles);
      const style = {...asData(styles[objectId])};
      if (typeof input.color !== 'undefined') {
        if (typeof input.color !== 'string' || !/^#[a-f0-9]{6}$/i.test(input.color)) throw new ApiError('Use a six-digit hex color.',400);
        style.color = input.color;
      }
      if (typeof input.radius !== 'undefined') {
        if (typeof input.radius !== 'number' || !Number.isFinite(input.radius) || input.radius < 0 || input.radius > 60 || objectId === 'hero.heading') throw new ApiError('Radius must be between 0 and 60.',400);
        style.radius = input.radius;
      }
      next.styles = {...styles,[objectId]:style};
    } else if (request.actionId === 'preview.navigate') {
      if (!['home','collection','about'].includes(stringOf(input.page))) throw new ApiError('Unknown page.',400);
      next.screen = input.page;
    } else if (request.actionId === 'preview.add') {
      next.count = Math.min(99,finiteOf(next.count)+1);
    } else if (request.actionId === 'preview.reset') {
      next.count = 0;
    } else throw new ApiError('Unsupported fixture action.',400);
    surface.state = next; surface.revision++;
    this.receipts.set(request.id,{request:clone(request),surface:clone(surface)});
    if (this.receipts.size > 1000) this.receipts.delete(this.receipts.keys().next().value!);
    this.event(s,'surface.updated',{ actionId:request.actionId, surface:clone(surface) },'system');
    return clone(surface);
  }
  async proposeRequirement(projectId: string, title: string, spec: Data, evidenceIds: string[]) {
    const s = this.snapshot(projectId);
    if (!title.trim() || title.length > 140 || !evidenceIds.length || !evidenceIds.every(e => s.events.some(v => v.id === e))) throw new ApiError('A title and local evidence are required.',400);
    if(spec.kind==='uncompiled-feedback'){
      if(evidenceIds.length!==1)throw new ApiError('Uncompiled selected feedback must cite one exact feedback event.',400,'invalid_evidence');
      const event=s.events.find(e=>e.id===evidenceIds[0]);
      const bound=validated(()=>validateUncompiledFeedbackEvidence(spec,event));
      const surface=s.surfaces.find(surface=>surface.id===bound.selection.surfaceId);
      if(!surface)throw new ApiError('Surface not found.',404);
      validated(()=>assertSelectionRevision(parseSurface(surface),bound.selection));
    }
    const requirement: Requirement = {id:id(),projectId,title:title.trim(),status:'proposed',spec:clone(spec),evidenceIds:[...evidenceIds]};
    s.requirements.push(requirement);
    this.event(s,'requirement.proposed',{requirement},'user');
    return clone(requirement);
  }
  async approveRequirement(projectId: string, requirementId: string) {
    const s = this.snapshot(projectId); const requirement = s.requirements.find(r => r.id === requirementId);
    if (!requirement || requirement.status !== 'proposed') throw new ApiError('Requirement cannot be approved.',409);
    if(requirement.spec.kind==='uncompiled-feedback'){
      if(requirement.evidenceIds.length!==1)throw new ApiError('Uncompiled selected feedback must cite one exact feedback event.',400,'invalid_evidence');
      validated(()=>validateUncompiledFeedbackEvidence(requirement.spec,s.events.find(e=>e.id===requirement.evidenceIds[0])));
    }
    requirement.status='approved';
    this.event(s,'requirement.approved',{requirement},'user');
    return clone(requirement);
  }
  subscribe(projectId: string, after: number, onEvent: (event: WorkspaceEvent) => void, onStatus: (status: 'fixture') => void) {
    const callbacks = this.listeners.get(projectId) ?? new Set<(event:WorkspaceEvent)=>void>();
    callbacks.add(onEvent); this.listeners.set(projectId,callbacks);
    onStatus('fixture');
    void this.eventsSince(projectId,after).then(events=>events.forEach(onEvent));
    return () => { callbacks.delete(onEvent); if (!callbacks.size) this.listeners.delete(projectId); };
  }
}
