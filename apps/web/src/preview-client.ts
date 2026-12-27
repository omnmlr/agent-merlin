/** Owner-scoped client for the exact managed fixture preview contract.
 * No browser-supplied file path, model call, secret-bearing URI or historical
 * receipt becomes the current canvas surface.
 */
import { parseEvent, parseSurface } from '@merlin/protocol';
import { ApiError, HttpWorkspace } from './api.ts';
import { managedEvent } from './managed.ts';
import type { Agent } from './managed.ts';
import { asData } from './types.ts';
import type { Surface, WorkspaceEvent, WorkspaceSnapshot } from './types.ts';

export const WORKSPACE_PREVIEW_ID='workspace-preview';
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const projectId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
const revision=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const id=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=512&&!/[\u0000-\u001f\u007f]/.test(v);
const turnId=(v:unknown):v is string=>id(v)&&v.length<=180;
const exact=(value:Record<string,unknown>,keys:string[])=>Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const invalid=(msg='Core returned an invalid managed preview receipt.'):never=>{throw new ApiError(msg,502,'preview_protocol_invalid');};
function canonical(value:unknown):string {
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value!==null&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical((value as Record<string,unknown>)[k])).join(',')+'}';
  return JSON.stringify(value)??'undefined';
}

export type PreviewMode='disabled'|'fixture'|'serve-only';
export interface PreviewCapabilities {enabled:boolean;publishEnabled:boolean;mode:PreviewMode}
export interface PreviewPin {projectId:string;revision:number;sha256:string}
export interface PreviewLineage {
  provider:'codex';mode:'fixture';workerId:string;sessionId:string;threadId:string;turnId:string;
  acceptedEventId:string;fileEventId:string;completedEventId:string;htmlSha256:string;
}
export interface CanonicalWorkspacePreview {surface:Surface;pin:PreviewPin;uri:string;lineage:PreviewLineage}
export interface PublicationCandidate {
  projectId:string;sessionId:string;workerId:string;threadId:string;turnId:string;expectedRevision:number|null;
  acceptedEventId:string;fileEventId:string;completedEventId:string;
}
export interface PublicationReceipt {surface:Surface;event:WorkspaceEvent;pin:PreviewPin;replayed:boolean}
export interface PreviewAccess {uri:string;pin:PreviewPin;expiresAt:number|null}
export type CandidateCheck={candidate:PublicationCandidate;reason:null}|{candidate:null;reason:string};

export function parsePreviewCapabilities(raw:unknown):PreviewCapabilities {
  const v=asData(raw);
  if(!exact(v,['enabled','publishEnabled','mode'])||typeof v.enabled!=='boolean'||typeof v.publishEnabled!=='boolean'||
    !['disabled','fixture','serve-only'].includes(String(v.mode))||v.enabled===(v.mode==='disabled')||v.publishEnabled&&v.mode!=='fixture')return invalid();
  return {enabled:v.enabled,publishEnabled:v.publishEnabled,mode:v.mode as PreviewMode};
}
function parsePin(raw:unknown):PreviewPin{
  const p=asData(raw);if(!exact(p,['projectId','revision','sha256'])||!projectId(p.projectId)||!revision(p.revision)||!digest(p.sha256))return invalid();
  return {projectId:p.projectId,revision:p.revision,sha256:p.sha256};
}
export function previewKey(pin:PreviewPin):string{return [pin.projectId,pin.revision,pin.sha256].join('/');}
function exactUri(pin:PreviewPin):string{return '/preview/'+previewKey(pin)+'/preview.html';}
function parseLineage(raw:unknown):PreviewLineage{
  const p=asData(raw);
  if(!exact(p,['provider','mode','workerId','sessionId','threadId','turnId','acceptedEventId','fileEventId','completedEventId','htmlSha256'])||
     p.provider!=='codex'||p.mode!=='fixture'||!id(p.workerId)||!id(p.sessionId)||!id(p.threadId)||!turnId(p.turnId)||
     !id(p.acceptedEventId)||!id(p.fileEventId)||!id(p.completedEventId)||!digest(p.htmlSha256)||
     new Set([p.acceptedEventId,p.fileEventId,p.completedEventId]).size!==3)return invalid();
  return {provider:'codex',mode:'fixture',workerId:p.workerId,sessionId:p.sessionId,threadId:p.threadId,turnId:p.turnId,
    acceptedEventId:p.acceptedEventId,fileEventId:p.fileEventId,completedEventId:p.completedEventId,htmlSha256:p.htmlSha256};
}
/** Exact Core-owned surface, NOT a general href allowlist or an arbitrary URL. */
export function parseCanonicalWorkspacePreview(raw:unknown,expectedProjectId:string):CanonicalWorkspacePreview {
  let surface:Surface;try{surface=parseSurface(raw);}catch{return invalid();}
  const a=surface.artifact,s=surface.state;
  if(!projectId(expectedProjectId)||surface.projectId!==expectedProjectId||surface.id!==WORKSPACE_PREVIEW_ID||
    surface.kind!=='preview'||surface.actions.length!==0||!a||a.kind!=='static-preview-manifest'||
    !/^preview-[a-f0-9]{64}$/.test(a.id)||a.revision!==surface.revision||!digest(a.sha256)||
    s.previewKind!=='static-workspace'||s.scriptMode!=='disabled'||s.fileCount!==1||s.manifestSha256!==a.sha256)return invalid();
  const pin:PreviewPin={projectId:expectedProjectId,revision:surface.revision,sha256:a.sha256};
  if(a.uri!==exactUri(pin))return invalid('Core returned a noncanonical preview address.');
  const lineage=parseLineage(s.lineage);
  if(lineage.htmlSha256===pin.sha256)return invalid('Preview manifest and HTML digests must describe their different objects.');
  return {surface,pin,uri:a.uri,lineage};
}
export function currentWorkspacePreview(snapshot:WorkspaceSnapshot):CanonicalWorkspacePreview|null {
  const known=snapshot.surfaces.filter(s=>s.id===WORKSPACE_PREVIEW_ID);
  if(known.length===0)return null;
  if(known.length!==1)return invalid('Core returned ambiguous current workspace previews.');
  return parseCanonicalWorkspacePreview(known[0],snapshot.project.id);
}
const cancelledTypes=['agent.turn.interrupted','agent.turn.failed','agent.turn.cancelRequested','agent.turn.cancelAcknowledged','agent.turn.cancelUncertain','agent.submission.uncertain'];
const unavailable=(reason:string):CandidateCheck=>({candidate:null,reason});

/**
 * Public canonical snapshot can only identify a candidate for verification.
 * Core privately checks actual bytes, durable admission and exact lineage at
 * the publication point. A completed label alone never enables Publish.
 */
export function publicationCandidate(snapshot:WorkspaceSnapshot,agent:Agent|null,cap:PreviewCapabilities|null):CandidateCheck{
  if(snapshot.role!=='owner')return unavailable('Only the current workspace owner can publish.');
  if(!cap?.enabled||!cap.publishEnabled||cap.mode!=='fixture')return unavailable('Core has not enabled synthetic preview publication.');
  if(!agent||agent.projectId!==snapshot.project.id||agent.provider!=='codex'||agent.mode!=='fixture'||agent.providerVerified||
    agent.connection!=='attached'||agent.phase!=='completed'||agent.activeTurnId!==null||!turnId(agent.lastTurnId)||agent.queue.length!==0)
    return unavailable('Wait for the exact attached fixture turn to complete with an empty queue.');
  const turn=agent.lastTurnId;
  let current:CanonicalWorkspacePreview|null;
  try{current=currentWorkspacePreview(snapshot);}catch{return unavailable('Current preview surface is invalid; inspect Core before publishing.');}
  if(current?.lineage.sessionId===agent.sessionId&&current.lineage.turnId===turn)return unavailable('This exact turn is already published.');
  // Historical published turns must not be resubmitted when a newer surface exists.
  if(snapshot.events.some(e=>{
    if(e.projectId!==agent.projectId||e.source!=='system'||!['surface.created','surface.updated'].includes(e.type))return false;
    try{const old=parseCanonicalWorkspacePreview(e.payload.surface,agent.projectId);return old.lineage.sessionId===agent.sessionId&&old.lineage.turnId===turn;}catch{return false;}
  }))return unavailable('This turn already has a retained publication.');
  const scope=snapshot.events.filter(e=>managedEvent(e,agent));
  const turns=scope.filter(e=>e.payload.turnId===turn);
  const starts=turns.filter(e=>e.type==='agent.turn.accepted'),terminals=turns.filter(e=>e.type==='agent.turn.completed');
  const started=starts[0],finished=terminals[0];
  if(starts.length!==1||terminals.length!==1||!started||!finished||started.source!=='system'||finished.source!=='agent'||
    !id(started.payload.submissionId)||!revision(started.seq)||!revision(finished.seq)||started.seq>=finished.seq)
    return unavailable('Exact accepted and completed turn evidence is not present in the current Core snapshot.');
  const submission=started.payload.submissionId;
  if(scope.filter(e=>e.type==='agent.turn.accepted'&&e.payload.submissionId===submission).length!==1||
    turns.some(e=>cancelledTypes.includes(e.type))||
    scope.some(e=>e.payload.submissionId===submission&&['agent.submission.uncertain','agent.submission.queueCancelled'].includes(e.type)))
    return unavailable('This turn has ambiguous, cancelled or uncertain admission evidence.');
  const files=turns.filter(e=>e.type==='agent.item.completed'&&e.source==='agent'&&e.payload.itemType==='fileChange'&&
    revision(e.seq)&&e.seq>started.seq!&&e.seq<finished.seq!&&Array.isArray(e.payload.files)&&e.payload.files.some(item=>{
      const f=asData(item);return f.path==='preview.html'&&['add','modify','update'].includes(String(f.kind));
    }));
  if(files.length!==1||!id(started.id)||!id(finished.id)||!id(files[0]?.id)||
    new Set([started.id,finished.id,files[0]?.id]).size!==3)
    return unavailable('No single expected preview output is evidenced for this exact completed turn.');
  if(current&&current.surface.revision===Number.MAX_SAFE_INTEGER)return unavailable('Preview revision limit reached.');
  return {candidate:{projectId:agent.projectId,sessionId:agent.sessionId,workerId:agent.workerId,threadId:agent.threadId,turnId:turn,
    expectedRevision:current?.surface.revision??null,acceptedEventId:started.id,fileEventId:files[0].id,completedEventId:finished.id},reason:null};
}
function sameCandidate(a:PublicationCandidate,b:PublicationCandidate){return canonical(a)===canonical(b);}
export function candidateKey(candidate:PublicationCandidate){return canonical(candidate);}
export function parsePublicationReceipt(raw:unknown,candidate:PublicationCandidate,status:number):PublicationReceipt{
  const v=asData(raw);
  if(!exact(v,['surface','event','pin','replayed'])||typeof v.replayed!=='boolean'||status!==(v.replayed?200:201))return invalid();
  const parsed=parseCanonicalWorkspacePreview(v.surface,candidate.projectId),pin=parsePin(v.pin),l=parsed.lineage;
  const expectedRevision=candidate.expectedRevision===null?0:candidate.expectedRevision+1;
  if(previewKey(parsed.pin)!==previewKey(pin)||pin.revision!==expectedRevision||
    l.sessionId!==candidate.sessionId||l.workerId!==candidate.workerId||l.threadId!==candidate.threadId||l.turnId!==candidate.turnId||
    l.acceptedEventId!==candidate.acceptedEventId||l.fileEventId!==candidate.fileEventId||l.completedEventId!==candidate.completedEventId)return invalid();
  let event:WorkspaceEvent;try{event=parseEvent(v.event);}catch{return invalid();}
  if(event.projectId!==candidate.projectId||event.source!=='system'||event.type!==(expectedRevision===0?'surface.created':'surface.updated')||
    !revision(event.seq)||canonical(event.payload.surface)!==canonical(parsed.surface))return invalid();
  return {surface:parsed.surface,event,pin,replayed:v.replayed};
}

function aborted(signal?:AbortSignal){if(signal?.aborted)throw new DOMException('Preview context changed','AbortError');}
function requestCode(value:unknown):string|undefined{
  const c=asData(asData(value).error).code;return typeof c==='string'&&/^[a-z0-9_-]{1,100}$/.test(c)?c:undefined;
}
function errorFor(status:number,code?:string){return new ApiError('Core rejected or could not verify the preview request (HTTP '+status+').',status,code);}
export function previewErrorMessage(e:unknown):string {
  if(e instanceof ApiError){
    if(e.status===401||e.status===403)return 'Current owner authorization is unavailable. Preview access is closed.';
    if(e.status===409)return 'The preview, turn, revision or output changed. Inspect the current workspace.';
    if(e.status===404)return 'The exact preview or its current workspace was not found.';
    if(e.status===429)return 'Preview access is temporarily limited. Try again later.';
    if(e.status===502)return 'Core returned inconsistent preview data. Nothing will be embedded.';
    if(e.status===503)return 'Preview publication is not enabled or available.';
  }
  return 'Preview request could not be verified. Inspect Core before trying again.';
}
/** The bearer, when present, is local-fixture and memory-only. External mode
 * uses the existing same-origin owner cookie. No bearer goes to the iframe. */
export class WorkspacePreviewClient {
  readonly #token:string;
  readonly #request:typeof fetch;
  readonly #workspace:HttpWorkspace;
  constructor(localFixtureBearer='',request:typeof fetch=(input,init)=>globalThis.fetch(input,init)){
    this.#token=localFixtureBearer;this.#request=request;
    this.#workspace=new HttpWorkspace(localFixtureBearer,(input,init)=>request(input,{...init,redirect:'error'}));
  }
  #path(project:string,suffix=''){
    if(!projectId(project))throw new ApiError('Invalid workspace ID.',400);
    return '/api/projects/'+encodeURIComponent(project)+'/previews'+suffix;
  }
  async #json(path:string,body:unknown|undefined,signal?:AbortSignal){
    aborted(signal);
    const headers=new Headers({Accept:'application/json'});
    if(body!==undefined)headers.set('Content-Type','application/json');
    if(this.#token)headers.set('Authorization','Bearer '+this.#token);
    const result=await this.#request(path,{headers,credentials:'same-origin',cache:'no-store',redirect:'error',signal,
      ...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});
    const data:unknown=result.headers.get('content-type')?.includes('json')?await result.json():undefined;
    aborted(signal);
    if(!result.ok)throw errorFor(result.status,requestCode(data));
    if(data===undefined)return invalid();
    return {status:result.status,data};
  }
  async capabilities(project:string,signal?:AbortSignal){
    const result=await this.#json(this.#path(project),undefined,signal);
    if(result.status!==200)return invalid();
    return parsePreviewCapabilities(result.data);
  }
  /** Fresh owner and current turn checks, then explicit caller's exact POST.
   * Never retries a mutation or adopts a changed candidate. */
  async publish(candidate:PublicationCandidate,requestId:string,signal?:AbortSignal):Promise<PublicationReceipt>{
    if(!projectId(candidate.projectId)||!id(candidate.sessionId)||!id(candidate.threadId)||!turnId(candidate.turnId)||
      !projectId(requestId)||candidate.expectedRevision!==null&&!revision(candidate.expectedRevision))
      throw new ApiError('Invalid exact preview publication request.',400);
    aborted(signal);
    const [snapshot,agent,cap]=await Promise.all([this.#workspace.getProject(candidate.projectId),
      this.#workspace.getAgent(candidate.projectId,candidate.sessionId),this.capabilities(candidate.projectId,signal)]);
    aborted(signal);
    const current=publicationCandidate(snapshot,agent,cap).candidate;
    if(!current||!sameCandidate(current,candidate))throw new ApiError('Current exact publication candidate changed.',409,'stale_preview_candidate');
    const result=await this.#json(this.#path(candidate.projectId,'/publish'),{
      requestId,sessionId:candidate.sessionId,expectedTurnId:candidate.turnId,expectedRevision:candidate.expectedRevision,
    },signal);
    return parsePublicationReceipt(result.data,candidate,result.status);
  }
  async #checkCurrent(expected:CanonicalWorkspacePreview,signal?:AbortSignal){
    // Always derive URI from a fresh authoritative project snapshot.
    aborted(signal);
    const latest=await this.#workspace.getProject(expected.pin.projectId);
    aborted(signal);
    const current=currentWorkspacePreview(latest);
    if(latest.role!=='owner')throw new ApiError('Current owner authorization required.',403);
    if(!current||previewKey(current.pin)!==previewKey(expected.pin)||canonical(current.surface)!==canonical(expected.surface))
      throw new ApiError('Current exact preview changed.',409,'stale_preview_pin');
    return current;
  }
  async openCurrentFrame(surface:Surface,project:string,signal?:AbortSignal):Promise<PreviewAccess>{
    const expected=parseCanonicalWorkspacePreview(surface,project);
    const current=await this.#checkCurrent(expected,signal);
    const cap=await this.capabilities(project,signal);
    if(!cap.enabled)throw new ApiError('Preview host unavailable.',503);
    let expiresAt:number|null=null;
    if(cap.mode==='fixture'){
      if(!this.#token)throw new ApiError('Fixture owner authentication required.',401);
      const response=await this.#json(this.#path(project,'/session'),{revision:current.pin.revision,sha256:current.pin.sha256},signal);
      const v=asData(response.data);
      const now=Date.now(),expiry=typeof v.expiresAt==='string'?Date.parse(v.expiresAt):NaN;
      if(response.status!==200||!exact(v,['uri','expiresAt'])||v.uri!==current.uri||!Number.isFinite(expiry)||expiry<=now||expiry>now+130_000)return invalid();
      expiresAt=expiry;
    }else if(cap.mode!=='serve-only')throw new ApiError('Preview host unavailable.',503);
    // HEAD must succeed with same-origin cookie (NOT Authorization). This
    // checks the exact frame route and independently confirms the raw HTML ETag.
    aborted(signal);
    const head=await this.#request(current.uri,{method:'HEAD',credentials:'same-origin',cache:'no-store',redirect:'error',signal});
    if(head.status!==200)throw errorFor(head.status);
    if(!head.headers.get('content-type')?.includes('text/html')||
      head.headers.get('etag')!=='"'+current.lineage.htmlSha256+'"'||
      !head.headers.get('cache-control')?.includes('no-store'))return invalid('Protected HTML response did not match the exact publication.');
    await this.#checkCurrent(current,signal);
    if(expiresAt!==null&&expiresAt<=Date.now())throw new ApiError('Preview ticket expired before display.',409);
    return {uri:current.uri,pin:current.pin,expiresAt};
  }
}
