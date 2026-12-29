import { createHash,randomUUID } from 'node:crypto';
import { parseEvent as sharedEvent, parseSelection as sharedSelection, parseRequirement as sharedRequirement, validateActionRequest as sharedAction, validateUncompiledFeedbackEvidence, nextRevision } from '@merlin/protocol';
import { DatabaseSync } from 'node:sqlite';
import { fail } from './errors.ts';
import { counterFixtureActions } from './fixtures.ts';
import { messageFixtureActions } from './message-fixture.ts';
import { actionRequest, asObject, checkInput, eventPayload, eventType, fingerprint, id, jsonObject, onlyKeys, protocolBoundary, revision, str, surface as parseSurface } from './validation.ts';
import type { ActionReceipt, Event, JsonObject, ManagedAgentRecord, ManagedOperationResponse, ManagedSession, Project, ProjectView, RegisteredAction, Requirement, Role, SessionStatus, Source, Surface } from './types.ts';
import type { AgentEvent } from '@agent-merlin/agent-adapters';
import { normalizeManagedEvent, validateManagedSnapshot } from './managed-events.ts';
import { initSponsorSchema,SponsorState } from './sponsor-state.ts';
import { initOwnerDesignSchema,OwnerDesignState } from './owner-design-state.ts';
import { initOrchestrationSchema, OrchestrationState, type ScopedDispatch } from './orchestration-state.ts';
import { MANAGED_PREVIEW_SURFACE_ID,MANAGED_PREVIEW_ENTRYPOINT,MANAGED_PREVIEW_HTML_MAX_BYTES } from './preview-contract.ts';
import type { ManagedPreviewLineage,ManagedPreviewReceipt,StoredManagedPreview } from './preview-contract.ts';
import { PREVIEW_LIMITS } from '@merlin/workspace-preview';
import type { PreviewPin,PublishedPreview } from '@merlin/workspace-preview';
import { providerInstruction, verifyCanonicalSelection } from './managed-lineage.ts';
import type { ApprovalContext, InstructionRequest, PreparedInstruction } from './managed-lineage.ts';
import type { ApprovalPreview } from '@agent-merlin/agent-adapters';
import type { Selection } from './types.ts';
import { MANAGED_PRE_EFFECT_REJECTIONS,parseFixtureDecisionBinding } from './fixture-operation-receipt.ts';
import type { FixtureDecisionBinding,FixtureManagedAdmission,FixtureOperationBindingRecord,FixtureOperationKind,HistoricalOperationReceipt,OperationLookupIdentity } from './fixture-operation-receipt.ts';
import type { Candidate,CompileInput,CompileResult,VerificationResult } from '@merlin/intent';
import { INTENT_CAPTURE_LIMIT,INTENT_VERIFICATION_LIMIT } from './intent-evidence-contract.ts';
import type { CompileTrustedIntent,IntentApprovalReceipt,IntentApprovedPlan,IntentCapture,IntentCorrectionReceipt,IntentEvidenceSource,IntentReviewAdmission,IntentVerification,PendingIntentCapture } from './intent-evidence-contract.ts';

type Row = Record<string, unknown>;
type StoredAction = { subject_id: string; fingerprint: string; receipt: string };

function decoded<T>(row: Row, column = 'data'): T {
  return JSON.parse(String(row[column])) as T;
}

function freeze<T>(value: T): Readonly<T> {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const v of Object.values(value)) freeze(v);
    Object.freeze(value);
  }
  return value;
}

const legalTransitions: Record<SessionStatus, readonly SessionStatus[]> = {
  queued:['running','cancel_requested','failed'],
  running:['awaiting_approval','cancel_requested','completed','failed'],
  awaiting_approval:['running','cancel_requested','failed'],
  cancel_requested:['cancelled','completed','failed'],
  cancelled:[], completed:[], failed:[]
};

export class CoreStore {
  private readonly db: DatabaseSync;
  readonly storagePath: string;
  readonly sponsorState:SponsorState;
  readonly ownerDesignState:OwnerDesignState;
  readonly orchestration:OrchestrationState;
  private readonly listeners = new Set<(event: Event) => void>();
  private deliveryQueue: Event[] = [];
  private delivering = false;
  private readonly now: () => Date;
  constructor(path: string, now: () => Date = () => new Date()) {
    this.storagePath=path;
    this.now=now;
    this.db=new DatabaseSync(path);
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
    const version=this.db.prepare('PRAGMA user_version').get()?.user_version;
    if(Number(version)>10){this.db.close();throw new Error('Database schema is newer than this Core version');}
    try{
    this.db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0),
        latest_seq INTEGER NOT NULL DEFAULT 0 CHECK(latest_seq >= 0), auth_scope TEXT
      );
      CREATE TABLE IF NOT EXISTS memberships (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, subject_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('owner','collaborator','viewer')), PRIMARY KEY(project_id,subject_id)
      );
      CREATE TABLE IF NOT EXISTS surfaces (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision >= 0), data TEXT NOT NULL, PRIMARY KEY(project_id,id)
      );
      CREATE TABLE IF NOT EXISTS events (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
        id TEXT NOT NULL UNIQUE, timestamp TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('user','merlin','agent','system')),
        type TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(project_id,seq)
      );
      CREATE TABLE IF NOT EXISTS client_events (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, subject_id TEXT NOT NULL,
        client_id TEXT NOT NULL, fingerprint TEXT NOT NULL, event_id TEXT NOT NULL REFERENCES events(id),
        PRIMARY KEY(project_id,subject_id,client_id)
      );
      CREATE TABLE IF NOT EXISTS requirements (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, id TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY(project_id,id)
      );
      CREATE TABLE IF NOT EXISTS action_receipts (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, id TEXT NOT NULL,
        subject_id TEXT NOT NULL, fingerprint TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(project_id,id)
      );
      CREATE TABLE IF NOT EXISTS sessions (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision >= 0), data TEXT NOT NULL, PRIMARY KEY(project_id,id)
      );
      CREATE TABLE IF NOT EXISTS managed_agents (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        owner_id TEXT NOT NULL, binding_hash TEXT NOT NULL, workspace_hash TEXT NOT NULL UNIQUE, snapshot TEXT NOT NULL,
        UNIQUE(project_id,id)
      );
      CREATE TABLE IF NOT EXISTS managed_adapter_events (
        origin_id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL REFERENCES managed_agents(id) ON DELETE CASCADE,
        event_id TEXT NOT NULL REFERENCES events(id), fingerprint TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS managed_operations (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        id TEXT NOT NULL, subject_id TEXT NOT NULL, operation TEXT NOT NULL, session_id TEXT,
        fingerprint TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','complete','uncertain')), response TEXT,
        PRIMARY KEY(project_id,id)
      );
      -- This is an owner-private source journal, NOT the public event stream.
      CREATE TABLE IF NOT EXISTS managed_instruction_events (
        source_event_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, request_id TEXT NOT NULL,
        session_id TEXT NOT NULL REFERENCES managed_agents(id) ON DELETE CASCADE,
        thread_id TEXT NOT NULL, actor_id TEXT NOT NULL,
        operation TEXT NOT NULL CHECK(operation IN ('submit','steer','queue')),
        original_instruction TEXT NOT NULL, selection_json TEXT NOT NULL, provider_prompt_hash TEXT NOT NULL,
        expected_turn_id TEXT, start_seq INTEGER NOT NULL,
        submission_id TEXT, receipt_turn_id TEXT, admission_event_id TEXT REFERENCES events(id),
        UNIQUE(project_id,request_id), UNIQUE(session_id,submission_id),
        FOREIGN KEY(project_id,request_id) REFERENCES managed_operations(project_id,id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS managed_instruction_turn ON managed_instruction_events(project_id,session_id,expected_turn_id);
      CREATE INDEX IF NOT EXISTS managed_event_session ON managed_adapter_events(project_id,session_id);
    `);
    // Old local-fixture databases retain NULL identity scope. Never auto-adopt
    // those projects under a new external tenant.
      const columns=this.db.prepare('PRAGMA table_info(projects)').all() as Row[];
      if(!columns.some(column=>column.name==='auth_scope'))this.db.exec('ALTER TABLE projects ADD COLUMN auth_scope TEXT;');
      initSponsorSchema(this.db);
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS managed_preview_candidates (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, owner_id TEXT NOT NULL,
          session_id TEXT NOT NULL, turn_id TEXT NOT NULL, lineage TEXT NOT NULL, html_sha256 TEXT NOT NULL, html_size INTEGER NOT NULL,
          PRIMARY KEY(project_id,session_id,turn_id)
        );
        CREATE TABLE IF NOT EXISTS managed_preview_pins (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, revision INTEGER NOT NULL,
          sha256 TEXT NOT NULL, owner_id TEXT NOT NULL, session_id TEXT NOT NULL,
          turn_id TEXT NOT NULL, request_id TEXT NOT NULL, expected_revision INTEGER,
          lineage TEXT NOT NULL, published TEXT NOT NULL, surface TEXT NOT NULL,
          html_bytes BLOB NOT NULL, event_id TEXT NOT NULL REFERENCES events(id),
          PRIMARY KEY(project_id,revision), UNIQUE(project_id,session_id,turn_id), UNIQUE(project_id,request_id)
        );
        CREATE TABLE IF NOT EXISTS intent_private_events (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, owner_id TEXT NOT NULL,
          id TEXT NOT NULL UNIQUE, seq INTEGER NOT NULL, timestamp TEXT NOT NULL,
          source TEXT NOT NULL CHECK(source IN ('user','system')), type TEXT NOT NULL, payload TEXT NOT NULL,
          PRIMARY KEY(project_id,seq)
        );
        CREATE TABLE IF NOT EXISTS intent_captures (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, owner_id TEXT NOT NULL,
          id TEXT NOT NULL, request_id TEXT NOT NULL, request_fingerprint TEXT NOT NULL,
          observation_event_id TEXT NOT NULL REFERENCES intent_private_events(id), capture_sha256 TEXT NOT NULL, data TEXT NOT NULL,
          PRIMARY KEY(project_id,id), UNIQUE(project_id,request_id)
        );
        CREATE TABLE IF NOT EXISTS intent_corrections (
          project_id TEXT NOT NULL, capture_id TEXT NOT NULL, owner_id TEXT NOT NULL,
          request_id TEXT NOT NULL, request_fingerprint TEXT NOT NULL, data TEXT NOT NULL,
          answer_request_id TEXT, answer_fingerprint TEXT, answer_data TEXT,
          PRIMARY KEY(project_id,capture_id), UNIQUE(project_id,request_id), UNIQUE(project_id,answer_request_id),
          FOREIGN KEY(project_id,capture_id) REFERENCES intent_captures(project_id,id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS intent_requirements (
          project_id TEXT NOT NULL, requirement_id TEXT NOT NULL, capture_id TEXT NOT NULL, owner_id TEXT NOT NULL,
          plan_hash TEXT NOT NULL, proposal_event_id TEXT NOT NULL REFERENCES events(id), proposed_revision INTEGER NOT NULL,
          approval_request_id TEXT, approval_event_id TEXT REFERENCES events(id),
          PRIMARY KEY(project_id,requirement_id), UNIQUE(project_id,capture_id), UNIQUE(project_id,approval_request_id),
          FOREIGN KEY(project_id,requirement_id) REFERENCES requirements(project_id,id) ON DELETE CASCADE,
          FOREIGN KEY(project_id,capture_id) REFERENCES intent_captures(project_id,id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS intent_verifications (
          project_id TEXT NOT NULL, id TEXT NOT NULL, owner_id TEXT NOT NULL, request_id TEXT NOT NULL,
          request_fingerprint TEXT NOT NULL, requirement_id TEXT NOT NULL, event_id TEXT NOT NULL REFERENCES intent_private_events(id), data TEXT NOT NULL,
          PRIMARY KEY(project_id,id), UNIQUE(project_id,request_id),
          FOREIGN KEY(project_id,requirement_id) REFERENCES intent_requirements(project_id,requirement_id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS intent_reviews (
          project_id TEXT NOT NULL, verification_id TEXT NOT NULL, owner_id TEXT NOT NULL,
          request_id TEXT NOT NULL, request_fingerprint TEXT NOT NULL, review_id TEXT NOT NULL,
          decision TEXT NOT NULL CHECK(decision IN ('approve','reject')), review_event_id TEXT NOT NULL REFERENCES intent_private_events(id),
          result_verification_id TEXT,
          PRIMARY KEY(project_id,verification_id), UNIQUE(project_id,request_id),
          FOREIGN KEY(project_id,verification_id) REFERENCES intent_verifications(project_id,id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS fixture_operation_bindings (
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN ('managed','action')),
          request_id TEXT NOT NULL, actor_id TEXT NOT NULL, request_fingerprint TEXT NOT NULL, binding_sha256 TEXT NOT NULL, receipt_sha256 TEXT, data TEXT NOT NULL,
          PRIMARY KEY(project_id,kind,request_id)
        );
      `);
      initOwnerDesignSchema(this.db);
      initOrchestrationSchema(this.db);
      this.db.exec(Number(version)===10?'COMMIT;':'PRAGMA user_version = 9; COMMIT;');
    }catch(err){try{this.db.exec('ROLLBACK;');}catch{/* no open migration transaction */}this.db.close();throw err;}
    this.sponsorState=new SponsorState(this.db,this);
    this.orchestration=new OrchestrationState(this.db,this);
    this.ownerDesignState=new OwnerDesignState(this.db,{
      project:id=>this.getProject(id),scope:id=>this.projectScope(id),owner:(id,subject)=>{this.requireRole(id,subject,['owner']);},
      surface:(id,sid)=>this.getSurface(id,sid),requirements:(id,subject)=>this.getView(id,subject).requirements,
      write:fn=>this.write(fn),publish:(s,previous,events)=>{
        this.saveSurface(s,previous);
        this.append(s.projectId,'system',previous===null?'surface.created':'surface.updated',{surface:jsonObject(s)},events);
      }
    });
  }
  close(): void { this.listeners.clear(); this.db.close(); }
  subscribe(listener: (event:Event)=>void): ()=>void {
    this.listeners.add(listener);
    return ()=>this.listeners.delete(listener);
  }
  private write<T>(fn: (events:Event[])=>T): T {
    const events: Event[]=[];
    this.db.exec('BEGIN IMMEDIATE;');
    let value: T;
    try { value=fn(events); this.db.exec('COMMIT;'); }
    catch(err) { try { this.db.exec('ROLLBACK;'); } catch { /* preserve original failure */ } throw err; }
    // Live consumers only see committed events. A dead client must not abort a committed write.
    this.deliveryQueue.push(...events);
    if(!this.delivering){
      this.delivering=true;
      try{while(this.deliveryQueue.length){const event=freeze(structuredClone(this.deliveryQueue.shift()!)) as Event;for(const listener of [...this.listeners]){try{listener(event);}catch{/* disconnected client */}}}}
      finally{this.delivering=false;}
    }
    return value;
  }

  private projectRow(projectId:string): Row {
    const row=this.db.prepare('SELECT id,title,revision,latest_seq,auth_scope FROM projects WHERE id=?').get(projectId) as Row|undefined;
    if(!row) fail(404,'project_not_found','Project not found');
    return row;
  }
  getProject(projectId:string): Project {
    const row=this.projectRow(projectId);
    return {id:String(row.id),title:String(row.title),revision:Number(row.revision)};
  }
  projectScope(projectId:string):string|null {const row=this.projectRow(projectId);return row.auth_scope===null?null:String(row.auth_scope);}
  latestSeq(projectId:string): number { return Number(this.projectRow(projectId).latest_seq); }
  private bumpProject(projectId:string): void { this.db.prepare('UPDATE projects SET revision=revision+1 WHERE id=?').run(projectId); }

  createProject(title:string, owner:string, authScope:string|null=null): Project {
    const p:Project={id:randomUUID(),title:str(title,'title',140),revision:0};
    id(owner,'owner');if(authScope!==null)id(authScope,'project authentication scope');
    return this.write(events=>{
      this.db.prepare('INSERT INTO projects(id,title,auth_scope) VALUES(?,?,?)').run(p.id,p.title,authScope);
      this.db.prepare('INSERT INTO memberships(project_id,subject_id,role) VALUES(?,?,?)').run(p.id,owner,'owner');
      this.append(p.id,'system','project.created',{project:jsonObject(p),owner},events);
      return p;
    });
  }

  role(projectId:string, subjectId:string): Role|null {
    const row=this.db.prepare('SELECT role FROM memberships WHERE project_id=? AND subject_id=?').get(projectId,subjectId) as Row|undefined;
    return row ? row.role as Role : null;
  }
  requireRole(projectId:string, subjectId:string, roles:readonly Role[]): Role {
    // Nonmembers get the same not-found response as unknown projects.
    const role=this.role(projectId,subjectId);
    if(!role) fail(404,'project_not_found','Project not found');
    if(!roles.includes(role)) fail(403,'forbidden','This role cannot perform the action');
    return role;
  }
  listProjects(subjectId:string, authScope:string|null=null): (Project&{role:Role})[] {
    const rows=this.db.prepare('SELECT p.id,p.title,p.revision,m.role FROM projects p JOIN memberships m ON m.project_id=p.id WHERE m.subject_id=? AND p.auth_scope IS ? ORDER BY p.id').all(subjectId,authScope) as Row[];
    return rows.map(r=>({id:String(r.id),title:String(r.title),revision:Number(r.revision),role:r.role as Role}));
  }
  listMembers(projectId:string): {subjectId:string;role:Role}[] {
    this.projectRow(projectId);
    return (this.db.prepare('SELECT subject_id,role FROM memberships WHERE project_id=? ORDER BY role,subject_id').all(projectId) as Row[]).map(r=>({subjectId:String(r.subject_id),role:r.role as Role}));
  }
  setMember(projectId:string, actor:string, subjectId:string, role:'collaborator'|'viewer'): {subjectId:string;role:Role} {
    id(subjectId,'subjectId');
    if(role!=='collaborator'&&role!=='viewer') fail(400,'invalid_role','Owner cannot be granted or changed through this endpoint');
    return this.write(events=>{
      this.requireRole(projectId,actor,['owner']);
      const currentRole=this.role(projectId,subjectId);
      if(currentRole==='owner') fail(409,'owner_protected','Project owner cannot be reassigned');
      if(currentRole===role) return {subjectId,role};
      this.db.prepare('INSERT INTO memberships(project_id,subject_id,role) VALUES(?,?,?) ON CONFLICT(project_id,subject_id) DO UPDATE SET role=excluded.role').run(projectId,subjectId,role);
      this.bumpProject(projectId);
      this.append(projectId,'system','membership.updated',{subjectId,role},events);
      return {subjectId,role};
    });
  }

  private append(projectId:string,source:Source,type:string,payload:unknown,pending:Event[]): Event {
    const kind=eventType(type);
    const body=eventPayload(source,kind,payload);
    const row=this.db.prepare('UPDATE projects SET latest_seq=latest_seq+1 WHERE id=? RETURNING latest_seq').get(projectId) as Row|undefined;
    if(!row) fail(404,'project_not_found','Project not found');
    const e:Event={id:randomUUID(),projectId,seq:Number(row.latest_seq),timestamp:this.now().toISOString(),source,type:kind,payload:body};
    protocolBoundary(sharedEvent,e,'event');
    this.db.prepare('INSERT INTO events(project_id,seq,id,timestamp,source,type,payload) VALUES(?,?,?,?,?,?,?)').run(projectId,e.seq,e.id,e.timestamp,e.source,e.type,JSON.stringify(e.payload));
    pending.push(e);return e;
  }
  private eventFromRow(row:Row):Event {
    return {id:String(row.id),projectId:String(row.project_id),timestamp:String(row.timestamp),seq:Number(row.seq),source:row.source as Source,type:String(row.type),payload:decoded<JsonObject>(row,'payload')};
  }
  private getEvent(projectId:string,eventId:string): Event|null {
    const row=this.db.prepare('SELECT * FROM events WHERE project_id=? AND id=?').get(projectId,eventId) as Row|undefined;
    return row?this.eventFromRow(row):null;
  }
  getEvents(projectId:string, after:number, limit=500): {events:Event[];latestSeq:number;hasMore:boolean} {
    const latestSeq=this.latestSeq(projectId);
    revision(after,'after');
    if(after>latestSeq) fail(409,'cursor_ahead','Event cursor is ahead of the project',{latestSeq});
    if(!Number.isInteger(limit)||limit<1||limit>500) fail(400,'invalid_limit','limit must be between 1 and 500');
    const rows=this.db.prepare('SELECT * FROM events WHERE project_id=? AND seq>? ORDER BY seq LIMIT ?').all(projectId,after,limit) as Row[];
    const events=rows.map(r=>this.eventFromRow(r));
    return {events,latestSeq,hasMore:(events.at(-1)?.seq??after)<latestSeq};
  }
  appendInternalEvent(projectId:string,source:Exclude<Source,'user'>,type:string,payload:unknown):Event {
    if(!['merlin','agent','system'].includes(source)) fail(400,'invalid_source','Internal event source is not supported');
    // Only canonical transactional mutation methods may emit state receipts.
    if(type.startsWith('intent.')||['surface.created','surface.updated','action.completed','requirement.proposed','requirement.approved','agent.session.detached'].includes(type))
      fail(400,'reserved_event_type','State events must be emitted by the authoritative Core mutation');
    const body=asObject(payload,'internal event');
    if(Object.hasOwn(body,'adapterEventId')||Object.hasOwn(body,'adapterTimestamp'))fail(400,'reserved_event_payload','Managed adapter provenance is assigned only by durable managed ingestion');
    return this.write(events=>this.append(projectId,source,type,body,events));
  }
  private assertCurrentSelection(projectId:string, raw:unknown):void {
    const selection=asObject(raw,'selection');
    onlyKeys(selection,['projectId','surfaceId','objectId','surfaceRevision','properties'],'selection');
    if(selection.projectId!==projectId)fail(400,'scope_mismatch','Selection belongs to another project');
    const s=this.getSurface(projectId,id(selection.surfaceId,'selection.surfaceId'));
    id(selection.objectId,'selection.objectId');
    const expected=revision(selection.surfaceRevision,'selection.surfaceRevision');
    if(s.revision!==expected)fail(409,'stale_selection','Selected surface has changed',{actualRevision:s.revision});
    // The renderer/intent verifier resolves objectId and claims about visual properties.
    // This layer guarantees project scope and the exact observed surface revision.
    jsonObject(selection.properties,'selection.properties');
    protocolBoundary(sharedSelection,selection,'selection');
  }
  appendUserEvent(projectId:string,subjectId:string,raw:unknown):{event:Event;replayed:boolean} {
    const o=asObject(raw);onlyKeys(o,['source','projectId','type','payload','clientEventId']);
    if(o.source!==undefined&&o.source!=='user') fail(400,'invalid_source','Clients can only submit user events');
    if(o.projectId!==undefined&&o.projectId!==projectId) fail(400,'scope_mismatch','Event belongs to another project');
    const type=eventType(o.type);
    if(!/^user\./.test(type)) fail(400,'invalid_event_type','Clients must use the user.* namespace');
    const payload=eventPayload('user',type,o.payload);
    if(Object.hasOwn(payload,'surface')||Object.hasOwn(payload,'requirement'))
      fail(400,'reserved_event_payload','User events cannot publish authoritative surface or requirement state');
    const clientId=o.clientEventId===undefined?null:id(o.clientEventId,'clientEventId');
    const hash=fingerprint({type,payload});
    return this.write(events=>{
      this.requireRole(projectId,subjectId,['owner','collaborator']);
      if(clientId) {
        const row=this.db.prepare('SELECT fingerprint,event_id FROM client_events WHERE project_id=? AND subject_id=? AND client_id=?').get(projectId,subjectId,clientId) as Row|undefined;
        if(row) {
          if(row.fingerprint!==hash) fail(409,'idempotency_conflict','Event ID was previously used with different content');
          const old=this.getEvent(projectId,String(row.event_id));
          if(!old) fail(500,'corrupt_event','Stored event receipt is missing');
          return {event:old,replayed:true};
        }
      }
      if(type==='user.selection'||(payload.selection!==undefined&&payload.selection!==null)) this.assertCurrentSelection(projectId,payload.selection);
      const event=this.append(projectId,'user',type,payload,events);
      if(clientId) this.db.prepare('INSERT INTO client_events(project_id,subject_id,client_id,fingerprint,event_id) VALUES(?,?,?,?,?)').run(projectId,subjectId,clientId,hash,event.id);
      return {event,replayed:false};
    });
  }

  getSurface(projectId:string,surfaceId:string): Surface {
    const row=this.db.prepare('SELECT data FROM surfaces WHERE project_id=? AND id=?').get(projectId,surfaceId) as Row|undefined;
    if(!row) fail(404,'surface_not_found','Surface not found');
    return decoded<Surface>(row);
  }
  private saveSurface(s:Surface,expectedRevision:number|null):void {
    if(expectedRevision===null) {
      if(this.db.prepare('SELECT 1 FROM surfaces WHERE project_id=? AND id=?').get(s.projectId,s.id)) fail(409,'surface_exists','Surface already exists');
      this.db.prepare('INSERT INTO surfaces(project_id,id,revision,data) VALUES(?,?,?,?)').run(s.projectId,s.id,s.revision,JSON.stringify(s));
    } else {
      const changed=this.db.prepare('UPDATE surfaces SET revision=?,data=? WHERE project_id=? AND id=? AND revision=?').run(s.revision,JSON.stringify(s),s.projectId,s.id,expectedRevision);
      if(Number(changed.changes)!==1) fail(409,'stale_revision','Surface changed since the supplied revision');
    }
    this.bumpProject(s.projectId);
  }
  /** Trusted adapter boundary, not a public arbitrary executable registration endpoint. */
  putSurface(projectId:string,value:unknown,expectedRevision:number|null=null): {surface:Surface;event:Event} {
    const s=parseSurface(value,projectId);
    if(expectedRevision===null&&s.revision!==0) fail(400,'invalid_revision','A new surface starts at revision zero');
    return this.write(events=>{
      this.projectRow(projectId);
      if(expectedRevision!==null) {
        revision(expectedRevision,'expectedRevision');
        const old=this.getSurface(projectId,s.id);
        if(old.revision!==expectedRevision) fail(409,'stale_revision','Surface changed since the supplied revision',{actualRevision:old.revision});
        s.revision=protocolBoundary(nextRevision,expectedRevision,'revision');
      }
      this.saveSurface(s,expectedRevision);
      const event=this.append(projectId,'system',expectedRevision===null?'surface.created':'surface.updated',{surface:jsonObject(s)},events);
      return {surface:s,event};
    });
  }
  private builtinFixtureAction(actionId:string):RegisteredAction|undefined {return counterFixtureActions.get(actionId)??messageFixtureActions.get(actionId);}
  private assertFixtureProjectRevision(projectId:string,ownerId:string,binding:FixtureDecisionBinding):void {
    this.requireRole(projectId,ownerId,['owner']);
    if(this.projectScope(projectId)!==null)fail(403,'fixture_binding_scope','Decision binding is restricted to the local synthetic fixture');
    const actual=this.getProject(projectId).revision;
    if(actual!==binding.expectedProjectRevision)fail(409,'stale_revision','Project changed since the exact fixture decision',{actualProjectRevision:actual});
  }
  private insertFixtureBinding(record:FixtureOperationBindingRecord,receipt?:ActionReceipt):void {
    const data=jsonObject(record);
    this.db.prepare('INSERT INTO fixture_operation_bindings(project_id,kind,request_id,actor_id,request_fingerprint,binding_sha256,receipt_sha256,data) VALUES(?,?,?,?,?,?,?,?)')
      .run(record.projectId,record.kind,record.requestId,record.actorId,record.requestFingerprint,fingerprint(data),receipt?fingerprint(jsonObject(receipt)):null,JSON.stringify(data));
  }
  private fixtureBindingRecord(projectId:string,kind:FixtureOperationKind,requestId:string):FixtureOperationBindingRecord|null {
    const row=this.db.prepare('SELECT * FROM fixture_operation_bindings WHERE project_id=? AND kind=? AND request_id=?').get(projectId,kind,requestId) as Row|undefined;
    if(!row)return null;
    const data=decoded<FixtureOperationBindingRecord>(row);
    if(data.projectId!==projectId||data.kind!==kind||data.requestId!==requestId||data.actorId!==row.actor_id||data.requestFingerprint!==row.request_fingerprint||
      fingerprint(jsonObject(data))!==row.binding_sha256)fail(500,'fixture_receipt_corrupt','Stored fixture binding is inconsistent');
    parseFixtureDecisionBinding(data.fixtureBinding);
    return data;
  }
  private assertFixtureReplayBinding(projectId:string,actorId:string,kind:FixtureOperationKind,requestId:string,hash:string,expected:FixtureDecisionBinding):void {
    const stored=this.fixtureBindingRecord(projectId,kind,requestId);
    if(!stored||stored.actorId!==actorId||stored.requestFingerprint!==hash||fingerprint(jsonObject(stored.fixtureBinding))!==fingerprint(jsonObject(expected)))
      fail(409,'idempotency_conflict','Receipt does not match original fixture decision');
  }
  private exactFixtureReceipt(projectId:string,kind:FixtureOperationKind,requestId:string,receipt:unknown):boolean {
    const row=this.db.prepare('SELECT receipt_sha256 FROM fixture_operation_bindings WHERE project_id=? AND kind=? AND request_id=?').get(projectId,kind,requestId) as Row|undefined;
    return !!row&&row.receipt_sha256===fingerprint(jsonObject(receipt));
  }
  private sameLookupBinding(binding:FixtureOperationBindingRecord|null,actorId:string,identity:OperationLookupIdentity):boolean {
    if(!binding)return identity.jobId===undefined&&identity.decisionFingerprint===undefined;
    return binding.actorId===actorId&&binding.requestFingerprint===identity.requestFingerprint&&binding.fixtureBinding.jobId===identity.jobId&&binding.fixtureBinding.decisionFingerprint===identity.decisionFingerprint;
  }
  /** Observations only. Exact current owner and matching subject, operation
   * domain, wire fingerprint and (when present) decision identity are required.
   * An absent, incomplete, uncertain, mismatched or corrupt receipt is unknown.
   * This never creates an admission, attaches a process or retries a mutation. */
  historicalFixtureOperation(projectId:string,ownerId:string,requestId:string,identity:OperationLookupIdentity):HistoricalOperationReceipt {
    this.requireRole(projectId,ownerId,['owner']);
    if(this.projectScope(projectId)!==null)fail(403,'fixture_binding_scope','Historical lookup is restricted to local synthetic fixtures');
    const unknown:HistoricalOperationReceipt={status:'unknown',kind:identity.kind,requestId};
    try{
      if(identity.kind==='action'){
        const row=this.db.prepare('SELECT * FROM action_receipts WHERE project_id=? AND id=?').get(projectId,requestId) as Row|undefined;
        if(!row||row.subject_id!==ownerId||row.fingerprint!==identity.requestFingerprint)return unknown;
        const binding=this.fixtureBindingRecord(projectId,'action',requestId);
        if(!this.sameLookupBinding(binding,ownerId,identity))return unknown;
        const receipt=decoded<ActionReceipt>(row,'receipt'),event=this.getEvent(projectId,receipt.event.id),s=parseSurface(receipt.surface,projectId);
        if(binding&&!this.exactFixtureReceipt(projectId,'action',requestId,receipt))return unknown;
        if(receipt.id!==requestId||receipt.replayed!==false||!event||event.source!=='system'||!['surface.updated','action.completed'].includes(event.type)||event.payload.requestId!==requestId||
          typeof event.payload.actionId!=='string'||!this.builtinFixtureAction(event.payload.actionId)||s.kind!=='simulator'||s.state.fixture!==true||
          fingerprint(jsonObject(receipt.event))!==fingerprint(jsonObject(event))||fingerprint(jsonObject(event.payload.surface))!==fingerprint(jsonObject(s))||fingerprint(jsonObject(event.payload.result))!==fingerprint(jsonObject(receipt.result)))return unknown;
        if(binding&&(binding.operation!=='action'||binding.surfaceId!==s.id||binding.actionId!==event.payload.actionId||binding.fixtureBinding.expectedThreadId!==null||
          binding.expectedSurfaceRevision===undefined||s.revision!==binding.expectedSurfaceRevision+(event.type==='surface.updated'?1:0)))return unknown;
        return {status:'complete',kind:'action',requestId,projectId,actorId:ownerId,historical:true,outcome:'applied',requestFingerprint:identity.requestFingerprint,binding,receipt};
      }
      const row=this.db.prepare('SELECT * FROM managed_operations WHERE project_id=? AND id=?').get(projectId,requestId) as Row|undefined;
      if(!row||row.subject_id!==ownerId||row.fingerprint!==identity.requestFingerprint||row.status!=='complete'||row.response===null)return unknown;
      const binding=this.fixtureBindingRecord(projectId,'managed',requestId);
      if(!this.sameLookupBinding(binding,ownerId,identity))return unknown;
      const operation=String(row.operation),sessionId=row.session_id===null?null:String(row.session_id);
      // Deliberately only the ordinary fixture worker controls used by the
      // engine; private approval previews and other controls are not exposed.
      if(!['open','resume','submit','steer','queue','interrupt'].includes(operation)||binding&&(binding.operation!==operation||binding.sessionId!==sessionId))return unknown;
      const receipt=decoded<ManagedOperationResponse>(row,'response'),body=jsonObject(receipt.body);
      if(binding&&!this.exactFixtureReceipt(projectId,'managed',requestId,receipt))return unknown;
      if(body.replayed!==false||!Number.isSafeInteger(receipt.httpStatus))return unknown;
      const result=(outcome:'accepted'|'rejected'):HistoricalOperationReceipt=>({status:'complete',kind:'managed',requestId,projectId,actorId:ownerId,historical:true,outcome,operation,sessionId,requestFingerprint:identity.requestFingerprint,binding,receipt});
      if(receipt.httpStatus>=400){
        const error=asObject(body.error,'historical managed error');
        return typeof error.code==='string'&&MANAGED_PRE_EFFECT_REJECTIONS.includes(error.code)?result('rejected'):unknown;
      }
      if(receipt.httpStatus!==200&&receipt.httpStatus!==201)return unknown;
      const agent=asObject(body.agent,'historical agent receipt'),{connection,...rawSnapshot}=agent,snapshot=validateManagedSnapshot(rawSnapshot);
      if(!['attached','lost','detached'].includes(String(connection))||snapshot.mode!=='fixture'||snapshot.projectId!==projectId||sessionId!==null&&snapshot.sessionId!==sessionId)return unknown;
      const actual=this.getManagedAgent(projectId,snapshot.sessionId);
      if(actual.ownerId!==ownerId||actual.snapshot.mode!=='fixture'||actual.snapshot.threadId!==snapshot.threadId||actual.snapshot.workerId!==snapshot.workerId)return unknown;
      if(binding&&(binding.workerId!==snapshot.workerId||binding.threadId!==null&&binding.threadId!==snapshot.threadId))return unknown;
      if(operation==='open'||operation==='resume')return body.status==='available'&&body.mode==='fixture'?result('accepted'):unknown;
      if(body.operation!==operation)return unknown;
      if(operation==='interrupt'){
        // Request acknowledgement, never confirmation of interrupted terminal
        // state. Exact expected turn remains frozen in the bound admission.
        if(body.result!=='requested')return unknown;
        if(binding&&(!binding.expectedTurnId||![snapshot.activeTurnId,snapshot.lastTurnId].includes(binding.expectedTurnId)))return unknown;
        return result('accepted');
      }
      const admitted=asObject(body.result,'historical submission receipt'),submissionId=id(admitted.submissionId,'submissionId');
      const rowInstruction=this.db.prepare('SELECT * FROM managed_instruction_events WHERE project_id=? AND request_id=?').get(projectId,requestId) as Row|undefined;
      const type=operation==='submit'?'agent.turn.accepted':operation==='steer'?'agent.submission.steered':'agent.submission.queued';
      const expected=operation==='submit'?'started':operation==='steer'?'steered':'queued';
      const turnId=admitted.turnId;
      if(!rowInstruction||rowInstruction.actor_id!==ownerId||rowInstruction.session_id!==snapshot.sessionId||rowInstruction.thread_id!==snapshot.threadId||rowInstruction.operation!==operation||
        rowInstruction.submission_id!==submissionId||rowInstruction.receipt_turn_id!==turnId||admitted.disposition!==expected||
        (operation==='queue'?turnId!==null:typeof turnId!=='string')||operation==='steer'&&turnId!==rowInstruction.expected_turn_id||binding&&binding.expectedTurnId!==rowInstruction.expected_turn_id)return unknown;
      const events=this.canonicalManagedEvents(projectId,snapshot.sessionId,snapshot.threadId,type,'submissionId',submissionId);
      if(events.length!==1||events[0]!.id!==rowInstruction.admission_event_id||events[0]!.source!=='system'||events[0]!.seq<=Number(rowInstruction.start_seq)||
        (turnId===null?events[0]!.payload.turnId!==undefined:events[0]!.payload.turnId!==turnId))return unknown;
      return result('accepted');
    }catch{return unknown;}
  }

  executeAction(projectId:string,subjectId:string,raw:unknown,registry:ReadonlyMap<string,RegisteredAction>,allowFixtureBinding=false):ActionReceipt {
    const input=asObject(raw),hasBinding=Object.hasOwn(input,'fixtureBinding');
    if(hasBinding&&!allowFixtureBinding)fail(403,'fixture_binding_disabled','Bound actions require explicitly authenticated local fixture mode');
    const fixtureBinding=hasBinding?parseFixtureDecisionBinding(input.fixtureBinding):undefined;
    const {fixtureBinding:_,...action}=input;
    const r=actionRequest(action,projectId);
    const hash=fingerprint(jsonObject(fixtureBinding?{...r,fixtureBinding}:r));
    return this.write(events=>{
      this.requireRole(projectId,subjectId,fixtureBinding?['owner']:['owner','collaborator']);
      const oldReceipt=this.db.prepare('SELECT subject_id,fingerprint,receipt FROM action_receipts WHERE project_id=? AND id=?').get(projectId,r.id) as StoredAction|undefined;
      if(oldReceipt) {
        if(oldReceipt.subject_id!==subjectId||oldReceipt.fingerprint!==hash) fail(409,'idempotency_conflict','Action ID was previously used with different content');
        const receipt=JSON.parse(oldReceipt.receipt) as ActionReceipt;
        if(fixtureBinding){this.assertFixtureReplayBinding(projectId,subjectId,'action',r.id,hash,fixtureBinding);if(!this.exactFixtureReceipt(projectId,'action',r.id,receipt))fail(409,'operation_uncertain','Historical fixture receipt cannot be verified');}
        return {...receipt,replayed:true};
      }
      if(fixtureBinding){
        if(fixtureBinding.expectedThreadId!==null||!this.builtinFixtureAction(r.actionId)||registry.get(r.actionId)!==this.builtinFixtureAction(r.actionId))fail(403,'fixture_binding_scope','Bound action must be a registered local fixture action');
        this.assertFixtureProjectRevision(projectId,subjectId,fixtureBinding);
      }
      let s=this.getSurface(projectId,r.surfaceId);
      if(fixtureBinding&&(s.kind!=='simulator'||s.state.fixture!==true))fail(403,'fixture_binding_scope','Bound action requires actual registered fixture surface');
      if(s.revision!==r.expectedRevision) fail(409,'stale_revision','Surface changed since the supplied revision',{actualRevision:s.revision});
      const desc=s.actions.find(a=>a.id===r.actionId);
      const handler=registry.get(r.actionId);
      if(!desc||!handler||desc.mutates!==handler.mutates) fail(400,'unregistered_action','Action is not registered for this surface');
      checkInput(r.input,desc.inputSchema);
      protocolBoundary(input=>sharedAction(s,input),r,'registered action');
      const outcome=handler.handle(freeze(structuredClone(r.input)),freeze(structuredClone(s)));
      const result=jsonObject(outcome.result,'action result');
      if(desc.mutates) {
        if(outcome.state===undefined) fail(500,'action_failed','Mutating handler did not return state');
        s={...s,revision:protocolBoundary(nextRevision,s.revision,'revision'),state:jsonObject(outcome.state,'action state')};
        this.saveSurface(s,r.expectedRevision);
      } else if(outcome.state!==undefined) fail(500,'action_failed','Read-only handler returned state');
      const event=this.append(projectId,'system',desc.mutates?'surface.updated':'action.completed',{surface:jsonObject(s),actionId:r.actionId,requestId:r.id,result},events);
      const receipt:ActionReceipt={id:r.id,surface:s,result,event,replayed:false};
      this.db.prepare('INSERT INTO action_receipts(project_id,id,subject_id,fingerprint,receipt) VALUES(?,?,?,?,?)').run(projectId,r.id,subjectId,hash,JSON.stringify(receipt));
      if(fixtureBinding)this.insertFixtureBinding({projectId,actorId:subjectId,kind:'action',operation:'action',requestId:r.id,requestFingerprint:hash,fixtureBinding,surfaceId:r.surfaceId,actionId:r.actionId,expectedSurfaceRevision:r.expectedRevision},receipt);
      return receipt;
    });
  }

  getRequirement(projectId:string,rid:string):Requirement {
    const row=this.db.prepare('SELECT data FROM requirements WHERE project_id=? AND id=?').get(projectId,rid) as Row|undefined;
    if(!row) fail(404,'requirement_not_found','Requirement not found');
    return decoded<Requirement>(row);
  }
  private assertBoundFeedback(projectId:string,r:Requirement,requireCurrent:boolean):void {
    if(r.spec.kind!=='uncompiled-feedback')return;
    if(r.evidenceIds.length!==1)fail(400,'invalid_evidence','Uncompiled selected feedback must cite one exact feedback event');
    const evidence=this.getEvent(projectId,r.evidenceIds[0]!);
    if(!evidence)fail(400,'invalid_evidence','Recorded feedback is unavailable in this project');
    const bound=protocolBoundary(spec=>validateUncompiledFeedbackEvidence(spec,evidence),r.spec,'feedback evidence');
    if(requireCurrent)this.assertCurrentSelection(projectId,bound.selection);
  }
  proposeRequirement(projectId:string,subjectId:string,raw:unknown):{requirement:Requirement;event:Event} {
    const o=asObject(raw);onlyKeys(o,['title','spec','evidenceIds','projectId','status']);
    if(o.projectId!==undefined&&o.projectId!==projectId) fail(400,'scope_mismatch','Requirement belongs to another project');
    if(o.status!==undefined&&o.status!=='proposed') fail(400,'invalid_status','A new requirement must be proposed');
    if(!Array.isArray(o.evidenceIds)||o.evidenceIds.length<1||o.evidenceIds.length>64) fail(400,'invalid_evidence','Requirement must cite one to 64 event IDs');
    const evidenceIds=o.evidenceIds.map(v=>id(v,'evidenceId'));
    if(new Set(evidenceIds).size!==evidenceIds.length) fail(400,'invalid_evidence','Requirement evidence IDs must be unique');
    const r:Requirement={id:randomUUID(),projectId,title:str(o.title,'title',140),status:'proposed',evidenceIds,spec:jsonObject(o.spec,'spec')};
    protocolBoundary(sharedRequirement,r,'requirement');
    if(r.spec.format==='merlin.intent/v0')fail(400,'reserved_intent_plan','Compiled intent requires an authoritative browser capture and separate intent approval');
    return this.write(events=>{
      this.requireRole(projectId,subjectId,['owner','collaborator']);
      for(const evidenceId of evidenceIds) if(!this.getEvent(projectId,evidenceId)) fail(400,'invalid_evidence','Evidence event is unavailable in this project');
      this.assertBoundFeedback(projectId,r,true);
      this.db.prepare('INSERT INTO requirements(project_id,id,data) VALUES(?,?,?)').run(projectId,r.id,JSON.stringify(r));
      this.bumpProject(projectId);
      const event=this.append(projectId,'user','requirement.proposed',{requirement:jsonObject(r),subjectId},events);
      return {requirement:r,event};
    });
  }
  /** Trusted call host only, after a separate explicit decision to preserve
   * this exact transcript and canonical selection in the shared project.
   * Feedback and the uncompiled proposal commit together. No code/action,
   * implicit approval or new provider permission is created. */
  preserveReviewedVoiceCorrection(projectId:string,subjectId:string,draftId:string,direction:string,rawSelection:unknown):{requirement:Requirement;feedback:Event;event:Event|null;replayed:boolean} {
    const rid='voice-'+id(draftId,'voice draft');
    id(rid,'requirement ID');str(direction,'spoken direction',2000);
    return this.write(events=>{
      this.requireRole(projectId,subjectId,['owner']);
      const selection=verifyCanonicalSelection(projectId,rawSelection,sid=>this.getSurface(projectId,sid));
      if(!selection)fail(409,'unverified_selection','A verified current selected object is required');
      const spec=jsonObject({kind:'uncompiled-feedback',direction,selection});
      const existing=this.db.prepare('SELECT data FROM requirements WHERE project_id=? AND id=?').get(projectId,rid) as Row|undefined;
      if(existing){
        const r=decoded<Requirement>(existing);
        if(fingerprint(r.spec)!==fingerprint(spec)||r.evidenceIds.length!==1)fail(409,'idempotency_conflict','Voice feedback differs from the saved proposal');
        this.assertBoundFeedback(projectId,r,true);
        const feedback=this.getEvent(projectId,r.evidenceIds[0]!);
        if(!feedback)fail(500,'corrupt_event','Stored feedback is unavailable');
        return {requirement:r,feedback,event:null,replayed:true};
      }
      const feedback=this.append(projectId,'user','user.feedback',eventPayload('user','user.feedback',{text:direction,selection}),events);
      const r:Requirement={id:rid,projectId,title:direction.replace(/\s+/g,' ').trim().slice(0,137),status:'proposed',evidenceIds:[feedback.id],spec};
      protocolBoundary(sharedRequirement,r,'requirement');
      this.assertBoundFeedback(projectId,r,true);
      this.db.prepare('INSERT INTO requirements(project_id,id,data) VALUES(?,?,?)').run(projectId,rid,JSON.stringify(r));this.bumpProject(projectId);
      const event=this.append(projectId,'user','requirement.proposed',{requirement:jsonObject(r),subjectId},events);
      return {requirement:r,feedback,event,replayed:false};
    });
  }
  approveRequirement(projectId:string,subjectId:string,rid:string):{requirement:Requirement;event:Event|null;replayed:boolean} {
    return this.write(events=>{
      this.requireRole(projectId,subjectId,['owner']);
      const r=this.getRequirement(projectId,rid);
      if(r.spec.format==='merlin.intent/v0')fail(409,'reserved_intent_approval','Compiled intent must use its exact source-bound approval route');
      if(r.status==='approved') return {requirement:r,event:null,replayed:true};
      if(r.status!=='proposed') fail(409,'invalid_status','Only a proposed requirement may be approved');
      // A valid earlier proposal stays historical when its surface advances;
      // approval preserves that original evidence, never rebinds it.
      this.assertBoundFeedback(projectId,r,false);
      r.status='approved';
      this.db.prepare('UPDATE requirements SET data=? WHERE project_id=? AND id=?').run(JSON.stringify(r),projectId,rid);
      this.bumpProject(projectId);
      const event=this.append(projectId,'user','requirement.approved',{requirement:jsonObject(r),subjectId},events);
      return {requirement:r,event,replayed:false};
    });
  }

  getSession(projectId:string,sid:string):ManagedSession {
    const row=this.db.prepare('SELECT data FROM sessions WHERE project_id=? AND id=?').get(projectId,sid) as Row|undefined;
    if(!row) fail(404,'session_not_found','Managed session not found');
    return decoded<ManagedSession>(row);
  }
  /** Adapter-owned session creation. An adapter may only store observable IDs/status, not hidden reasoning or credentials. */
  createSession(projectId:string,raw:unknown):{session:ManagedSession;event:Event} {
    const o=asObject(raw);onlyKeys(o,['id','adapter','threadId','turnId','metadata']);
    const threadId=o.threadId==null?null:str(o.threadId,'threadId',256);
    const turnId=o.turnId==null?null:str(o.turnId,'turnId',256);
    const s:ManagedSession={id:o.id===undefined?randomUUID():id(o.id,'sessionId'),projectId,adapter:str(o.adapter,'adapter',80),threadId,turnId,status:'queued',revision:0,metadata:eventPayload('system','session.metadata',o.metadata??{})};
    return this.write(events=>{
      this.projectRow(projectId);
      if(this.db.prepare('SELECT 1 FROM sessions WHERE project_id=? AND id=?').get(projectId,s.id)) fail(409,'session_exists','Managed session already exists');
      this.db.prepare('INSERT INTO sessions(project_id,id,revision,data) VALUES(?,?,?,?)').run(projectId,s.id,s.revision,JSON.stringify(s));
      this.bumpProject(projectId);
      const event=this.append(projectId,'system','session.created',{session:jsonObject(s)},events);
      return {session:s,event};
    });
  }
  updateSession(projectId:string,sid:string,raw:unknown):{session:ManagedSession;event:Event} {
    const o=asObject(raw);onlyKeys(o,['expectedRevision','status','threadId','turnId','metadata']);
    const expected=revision(o.expectedRevision,'expectedRevision');
    if(typeof o.status!=='string'||!Object.hasOwn(legalTransitions,o.status)) fail(400,'invalid_status','Unknown managed session status');
    const status=o.status as SessionStatus;
    return this.write(events=>{
      const s=this.getSession(projectId,sid);
      if(s.revision!==expected) fail(409,'stale_revision','Session changed since supplied revision',{actualRevision:s.revision});
      if(status!==s.status&&!legalTransitions[s.status].includes(status)) fail(409,'invalid_transition','Session transition is not allowed');
      if(legalTransitions[s.status].length===0) fail(409,'terminal_session','Terminal sessions cannot be updated');
      s.status=status;s.revision++;
      if(o.threadId!==undefined) s.threadId=o.threadId===null?null:str(o.threadId,'threadId',256);
      if(o.turnId!==undefined) s.turnId=o.turnId===null?null:str(o.turnId,'turnId',256);
      if(o.metadata!==undefined) s.metadata=eventPayload('system','session.metadata',o.metadata);
      const updated=this.db.prepare('UPDATE sessions SET revision=?,data=? WHERE project_id=? AND id=? AND revision=?').run(s.revision,JSON.stringify(s),projectId,sid,expected);
      if(Number(updated.changes)!==1) fail(409,'stale_revision','Session changed during update');
      this.bumpProject(projectId);
      const event=this.append(projectId,'system','session.updated',{session:jsonObject(s)},events);
      return {session:s,event};
    });
  }
  private managedRow(row:Row):ManagedAgentRecord {
    return {ownerId:String(row.owner_id),bindingHash:String(row.binding_hash),workspaceHash:String(row.workspace_hash),snapshot:decoded<ManagedAgentRecord['snapshot']>(row,'snapshot')};
  }
  getManagedAgent(projectId:string,sid:string):ManagedAgentRecord {
    const row=this.db.prepare('SELECT * FROM managed_agents WHERE project_id=? AND id=?').get(projectId,sid) as Row|undefined;
    if(!row)fail(404,'managed_agent_not_found','Managed agent not found');
    return this.managedRow(row);
  }
  listManagedAgents(projectId:string):ManagedAgentRecord[] {
    this.projectRow(projectId);
    return (this.db.prepare('SELECT * FROM managed_agents WHERE project_id=? ORDER BY rowid').all(projectId) as Row[]).map(row=>this.managedRow(row));
  }
  findManagedWorkspace(workspaceHash:string):ManagedAgentRecord|null {
    const row=this.db.prepare('SELECT * FROM managed_agents WHERE workspace_hash=?').get(workspaceHash) as Row|undefined;
    return row?this.managedRow(row):null;
  }
  private checkManagedBinding(existing:ManagedAgentRecord,record:ManagedAgentRecord):void {
    const a=existing.snapshot,b=record.snapshot;
    if(existing.ownerId!==record.ownerId||existing.bindingHash!==record.bindingHash||existing.workspaceHash!==record.workspaceHash||a.projectId!==b.projectId||a.sessionId!==b.sessionId||a.workerId!==b.workerId||a.threadId!==b.threadId||a.mode!==b.mode)
      fail(403,'managed_scope_mismatch','Managed agent binding does not match its durable owner');
  }
  /** Trusted, exact adapter event ingestion, with snapshot and event in one commit. */
  ingestManagedAdapterEvent(record:ManagedAgentRecord,raw:AgentEvent):Event {
    const snapshot=validateManagedSnapshot(record.snapshot);
    id(record.ownerId,'ownerId');
    if(!/^[a-f0-9]{64}$/.test(record.bindingHash)||!/^[a-f0-9]{64}$/.test(record.workspaceHash))fail(400,'invalid_agent_binding','Managed worker binding hashes are invalid');
    record={...record,snapshot};
    const normalized=normalizeManagedEvent(raw,snapshot);
    const hash=fingerprint(jsonObject(normalized));
    return this.write(events=>{
      this.requireRole(snapshot.projectId,record.ownerId,['owner']);
      const prior=this.db.prepare('SELECT * FROM managed_agents WHERE id=?').get(snapshot.sessionId) as Row|undefined;
      if(prior)this.checkManagedBinding(this.managedRow(prior),record);
      const duplicate=this.db.prepare('SELECT event_id,fingerprint FROM managed_adapter_events WHERE origin_id=?').get(normalized.originId) as Row|undefined;
      if(duplicate){
        if(duplicate.fingerprint!==hash)fail(409,'adapter_event_conflict','Managed adapter event identity conflicts with an earlier receipt');
        const e=this.getEvent(snapshot.projectId,String(duplicate.event_id));
        if(!e||e.payload.sessionId!==snapshot.sessionId)fail(409,'adapter_event_conflict','Managed adapter event belongs to a different session');
        return e;
      }
      if(!prior) {
        if(normalized.type!=='agent.session.created')fail(409,'managed_agent_not_initialized','First managed event must be a confirmed session creation');
        if(this.findManagedWorkspace(record.workspaceHash))fail(409,'managed_workspace_claimed','Managed workspace already has an owned session');
        this.db.prepare('INSERT INTO managed_agents(id,project_id,owner_id,binding_hash,workspace_hash,snapshot) VALUES(?,?,?,?,?,?)').run(snapshot.sessionId,snapshot.projectId,record.ownerId,record.bindingHash,record.workspaceHash,JSON.stringify(snapshot));
      } else {
        this.db.prepare('UPDATE managed_agents SET snapshot=? WHERE id=? AND project_id=?').run(JSON.stringify(snapshot),snapshot.sessionId,snapshot.projectId);
      }
      const event=this.append(snapshot.projectId,normalized.source,normalized.type,normalized.payload,events);
      this.db.prepare('INSERT INTO managed_adapter_events(origin_id,project_id,session_id,event_id,fingerprint) VALUES(?,?,?,?,?)').run(normalized.originId,snapshot.projectId,snapshot.sessionId,event.id,hash);
      return event;
    });
  }
  /** Trusted connection-close record, not proof a provider turn was cancelled. */
  recordManagedDetach(record:ManagedAgentRecord):void {
    const snapshot=validateManagedSnapshot(record.snapshot);record={...record,snapshot};
    this.write(events=>{
      const existing=this.getManagedAgent(snapshot.projectId,snapshot.sessionId);
      this.checkManagedBinding(existing,record);
      this.db.prepare('UPDATE managed_agents SET snapshot=? WHERE id=? AND project_id=?').run(JSON.stringify({...snapshot,providerVerified:false}),snapshot.sessionId,snapshot.projectId);
      this.append(snapshot.projectId,'system','agent.session.detached',{provider:'codex',mode:snapshot.mode,sessionId:snapshot.sessionId,threadId:snapshot.threadId,phase:snapshot.phase},events);
    });
  }
  /** Durable admission fence: pending/uncertain requests are never automatically replayed. */
  beginManagedOperation(projectId:string,subjectId:string,requestId:string,operation:string,sid:string|null,requestFingerprint:string,instruction?:InstructionRequest,fixture?:FixtureManagedAdmission,dispatch?:ScopedDispatch):ManagedOperationResponse|null {
    return this.write(()=>{
      this.requireRole(projectId,subjectId,['owner']);
      const old=this.db.prepare('SELECT * FROM managed_operations WHERE project_id=? AND id=?').get(projectId,requestId) as Row|undefined;
      if(old){
        if(old.subject_id!==subjectId||old.operation!==operation||old.session_id!==sid||old.fingerprint!==requestFingerprint)fail(409,'idempotency_conflict','Managed operation ID was previously used with different content');
        if(fixture)this.assertFixtureReplayBinding(projectId,subjectId,'managed',requestId,requestFingerprint,fixture.fixtureBinding);
        if(old.status!=='complete')fail(409,'operation_uncertain','Previous operation may have reached the worker; inspect or reattach before issuing a new request');
        const receipt=decoded<ManagedOperationResponse>(old,'response');
        if(fixture&&!this.exactFixtureReceipt(projectId,'managed',requestId,receipt))fail(409,'operation_uncertain','Historical fixture receipt cannot be verified');
        return receipt;
      }
      let binding:FixtureOperationBindingRecord|undefined;
      if(fixture){
        this.assertFixtureProjectRevision(projectId,subjectId,fixture.fixtureBinding);
        if(!['open','resume','submit','steer','queue','interrupt'].includes(operation))fail(403,'fixture_binding_scope','This managed action is not an admitted fixture decision');
        const expectThread=fixture.fixtureBinding.expectedThreadId,expectedTurnId=fixture.expectedTurnId??null;
        if(operation==='open'){
          if(sid!==null||expectThread!==null||expectedTurnId!==null)fail(409,'stale_revision','Expected unopened fixture worker');
        }else{
          if(!sid)fail(409,'stale_revision','Expected exact existing fixture session');
          const a=this.getManagedAgent(projectId,sid);
          if(a.ownerId!==subjectId||a.snapshot.mode!=='fixture'||a.snapshot.workerId!==fixture.workerId||expectThread!==a.snapshot.threadId)fail(409,'stale_revision','Expected exact fixture session and thread');
          if(['steer','queue','interrupt'].includes(operation)&&(expectedTurnId===null||a.snapshot.activeTurnId!==expectedTurnId))fail(409,'turn_mismatch','The selected fixture turn is no longer active');
          if(operation==='submit'&&(a.snapshot.activeTurnId!==null||a.snapshot.queue.length!==0))fail(409,'stale_revision','Expected idle fixture session');
        }
        binding={projectId,actorId:subjectId,kind:'managed',operation,requestId,requestFingerprint,fixtureBinding:fixture.fixtureBinding,workerId:fixture.workerId,sessionId:sid,threadId:expectThread,expectedTurnId};
      }
      this.db.prepare('INSERT INTO managed_operations(project_id,id,subject_id,operation,session_id,fingerprint,status) VALUES(?,?,?,?,?,?,?)').run(projectId,requestId,subjectId,operation,sid,requestFingerprint,'pending');
      const measured=this.orchestration.admit(projectId,subjectId,requestId,operation,sid,dispatch);
      if(binding)this.insertFixtureBinding(binding);
      if(instruction){
        if(!sid||!['submit','steer','queue'].includes(operation))fail(400,'invalid_instruction','Instruction is not a prompt operation');
        const agent=this.getManagedAgent(projectId,sid);
        if(agent.ownerId!==subjectId)fail(403,'managed_scope_mismatch','Managed agent owner differs');
        const selection=measured??verifyCanonicalSelection(projectId,instruction.selection,surfaceId=>this.getSurface(projectId,surfaceId));
        const prompt=providerInstruction(instruction.originalInstruction,selection);
        this.db.prepare(`INSERT INTO managed_instruction_events(source_event_id,project_id,request_id,session_id,thread_id,actor_id,operation,
          original_instruction,selection_json,provider_prompt_hash,expected_turn_id,start_seq) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(randomUUID(),projectId,requestId,sid,agent.snapshot.threadId,subjectId,operation,instruction.originalInstruction,
            JSON.stringify(selection),fingerprint({prompt}),instruction.expectedTurnId,this.latestSeq(projectId));
      }
      return null;
    });
  }
  /** Internal only: an immutable, exact server-created source event. */
  preparedManagedInstruction(projectId:string,requestId:string):PreparedInstruction|null {
    const row=this.db.prepare('SELECT * FROM managed_instruction_events WHERE project_id=? AND request_id=?').get(projectId,requestId) as Row|undefined;
    if(!row)return null;
    const selection=decoded<Selection|null>(row,'selection_json');
    const originalInstruction=String(row.original_instruction),providerPrompt=providerInstruction(originalInstruction,selection);
    if(fingerprint({prompt:providerPrompt})!==row.provider_prompt_hash)fail(500,'managed_instruction_corrupt','Managed private instruction is inconsistent');
    return {sourceEventId:String(row.source_event_id),requestId,originalInstruction,selection,providerPrompt};
  }
  private canonicalManagedEvents(projectId:string,sid:string,threadId:string,type:string,field:'submissionId'|'turnId'|'approvalId',value:string):Event[]{
    // Only events admitted by the trusted adapter sink are eligible even if
    // an ordinary user/internal event happens to have the same type or IDs.
    const rows=this.db.prepare(`SELECT e.* FROM managed_adapter_events a JOIN events e ON a.event_id=e.id
      WHERE a.project_id=? AND a.session_id=? AND e.project_id=a.project_id AND e.type=?
      AND json_extract(e.payload,'$.threadId')=? AND json_extract(e.payload,'$.${field}')=?
      ORDER BY e.seq LIMIT 3`).all(projectId,sid,type,threadId,value) as Row[];
    return rows.map(row=>this.eventFromRow(row));
  }
  completeManagedOperation(projectId:string,requestId:string,response:ManagedOperationResponse):void {
    this.write(()=>{
      const row=this.db.prepare('SELECT * FROM managed_instruction_events WHERE project_id=? AND request_id=?').get(projectId,requestId) as Row|undefined;
      if(row&&response.httpStatus===200){
        const result=asObject(response.body.result,'managed submission receipt');
        const expected=row.operation==='submit'?'started':row.operation==='steer'?'steered':'queued';
        const eventType=row.operation==='submit'?'agent.turn.accepted':row.operation==='steer'?'agent.submission.steered':'agent.submission.queued';
        const submissionId=id(result.submissionId,'submissionId');
        const turnId=result.turnId===null?null:str(result.turnId,'turnId',180);
        if(result.disposition!==expected||(expected==='queued'?turnId!==null:turnId===null)||expected==='steered'&&turnId!==row.expected_turn_id)
          fail(409,'managed_instruction_admission_uncertain','The instruction admission receipt is inconsistent');
        const matches=this.canonicalManagedEvents(projectId,String(row.session_id),String(row.thread_id),eventType,'submissionId',submissionId);
        const event=matches[0];
        if(matches.length!==1||!event||event.source!=='system'||event.seq<=Number(row.start_seq)||
          (turnId===null?event.payload.turnId!==undefined:event.payload.turnId!==turnId))
          fail(409,'managed_instruction_admission_uncertain','The exact instruction admission event was not confirmed');
        const change=this.db.prepare(`UPDATE managed_instruction_events SET submission_id=?,receipt_turn_id=?,admission_event_id=?
          WHERE project_id=? AND request_id=? AND submission_id IS NULL`).run(submissionId,turnId,event.id,projectId,requestId);
        if(Number(change.changes)!==1)fail(409,'managed_instruction_admission_uncertain','Instruction admission is already bound');
      }
      const r=this.db.prepare("UPDATE managed_operations SET status='complete',response=? WHERE project_id=? AND id=? AND status='pending'").run(JSON.stringify(response),projectId,requestId);
      if(Number(r.changes)!==1)fail(409,'operation_uncertain','Operation receipt is no longer pending');
      this.orchestration.complete(projectId,requestId,response);
      if(this.db.prepare("SELECT 1 FROM fixture_operation_bindings WHERE project_id=? AND kind='managed' AND request_id=?").get(projectId,requestId)){
        const bound=this.db.prepare("UPDATE fixture_operation_bindings SET receipt_sha256=? WHERE project_id=? AND kind='managed' AND request_id=? AND receipt_sha256 IS NULL").run(fingerprint(jsonObject(response)),projectId,requestId);
        if(Number(bound.changes)!==1)fail(409,'operation_uncertain','Fixture receipt digest was already recorded');
      }
    });
  }
  /** Trusted publication evidence: the exact current, completed fixture turn,
   * durably admitted by Core, observed writing the sole expected preview file.
   * Generic/public lookalike events have no adapter-journal authority. */
  private observedPreviewLineage(projectId:string,ownerId:string,sid:string,turnId:string):{lineage:ManagedPreviewLineage;submissionId:string;start:Event} {
    this.requireRole(projectId,ownerId,['owner']);
    const record=this.getManagedAgent(projectId,sid),a=record.snapshot;
    if(record.ownerId!==ownerId||a.mode!=='fixture'||a.phase!=='completed'||a.activeTurnId!==null||a.lastTurnId!==turnId||a.queue.length!==0)
      fail(409,'preview_turn_not_completed','Only the current completed, quiescent synthetic turn can publish a preview');
    const starts=this.canonicalManagedEvents(projectId,sid,a.threadId,'agent.turn.accepted','turnId',turnId);
    const terminals=this.canonicalManagedEvents(projectId,sid,a.threadId,'agent.turn.completed','turnId',turnId);
    const start=starts[0],completed=terminals[0];
    if(starts.length!==1||terminals.length!==1||!start||!completed||start.source!=='system'||completed.source!=='agent'||start.seq>=completed.seq||typeof start.payload.submissionId!=='string')
      fail(409,'preview_lineage_unverified','Exact admitted/completed turn evidence is missing or ambiguous');
    const submissionId=start.payload.submissionId;
    const uniqueStarts=this.canonicalManagedEvents(projectId,sid,a.threadId,'agent.turn.accepted','submissionId',submissionId);
    if(uniqueStarts.length!==1||uniqueStarts[0]!.id!==start.id)fail(409,'preview_lineage_unverified','Duplicate turn admission');
    for(const kind of ['agent.turn.interrupted','agent.turn.failed','agent.turn.cancelRequested','agent.turn.cancelAcknowledged','agent.turn.cancelUncertain','agent.submission.uncertain'])
      if(this.canonicalManagedEvents(projectId,sid,a.threadId,kind,'turnId',turnId).length)
        fail(409,'preview_lineage_unverified','Cancelled or uncertain turn cannot publish');
    if(this.canonicalManagedEvents(projectId,sid,a.threadId,'agent.submission.uncertain','submissionId',submissionId).length||
      this.canonicalManagedEvents(projectId,sid,a.threadId,'agent.submission.queueCancelled','submissionId',submissionId).length)
        fail(409,'preview_lineage_unverified','Cancelled or uncertain submission cannot publish');
    const outputs=this.db.prepare(`SELECT e.* FROM managed_adapter_events m JOIN events e ON m.event_id=e.id
      WHERE m.project_id=? AND m.session_id=? AND e.project_id=m.project_id AND e.source='agent' AND e.type='agent.item.completed'
      AND json_extract(e.payload,'$.threadId')=? AND json_extract(e.payload,'$.turnId')=? AND json_extract(e.payload,'$.itemType')='fileChange'
      AND e.seq>? AND e.seq<? AND EXISTS(SELECT 1 FROM json_each(e.payload,'$.files') f
        WHERE json_extract(f.value,'$.path')=? AND json_extract(f.value,'$.kind') IN ('add','modify','update'))
      LIMIT 2`).all(projectId,sid,a.threadId,turnId,start.seq,completed.seq,MANAGED_PREVIEW_ENTRYPOINT) as Row[];
    if(outputs.length!==1)fail(409,'preview_output_unverified','The completed turn did not unambiguously report the expected preview output');
    return {lineage:{provider:'codex',mode:'fixture',workerId:a.workerId,sessionId:sid,threadId:a.threadId,turnId,
      acceptedEventId:start.id,completedEventId:completed.id,fileEventId:String(outputs[0]!.id)},submissionId,start};
  }
  managedPreviewEvidence(projectId:string,ownerId:string,sid:string,turnId:string):ManagedPreviewLineage{
    const {lineage,submissionId,start}=this.observedPreviewLineage(projectId,ownerId,sid,turnId);
    const unresolved=this.db.prepare(`SELECT 1 FROM managed_instruction_events i JOIN managed_operations o
      ON i.project_id=o.project_id AND i.request_id=o.id WHERE i.project_id=? AND i.session_id=? AND i.thread_id=?
      AND i.operation='steer' AND i.expected_turn_id=? AND o.status<>'complete' LIMIT 1`).get(projectId,sid,lineage.threadId,turnId);
    if(unresolved)fail(409,'preview_lineage_unverified','Current turn has unresolved direction');
    const admitted=this.db.prepare(`SELECT i.*,o.status AS operation_status,o.response AS operation_response FROM managed_instruction_events i
      JOIN managed_operations o ON i.project_id=o.project_id AND i.request_id=o.id WHERE i.project_id=? AND i.session_id=?
      AND i.thread_id=? AND i.actor_id=? AND i.submission_id=?`).get(projectId,sid,lineage.threadId,ownerId,submissionId) as Row|undefined;
    if(!admitted||admitted.operation_status!=='complete'||!admitted.admission_event_id||!['submit','queue'].includes(String(admitted.operation)))
      fail(409,'preview_lineage_unverified','No durable owner admission for this exact turn');
    const receipt=decoded<ManagedOperationResponse>(admitted,'operation_response'),result=receipt.body.result;
    if(receipt.httpStatus!==200||!result||typeof result!=='object'||Array.isArray(result)||result.submissionId!==submissionId)
      fail(409,'preview_lineage_unverified','Owner admission receipt is not confirmed');
    if(admitted.operation==='submit'){
      if(admitted.receipt_turn_id!==turnId||admitted.admission_event_id!==start.id||result.turnId!==turnId||result.disposition!=='started')
        fail(409,'preview_lineage_unverified','Submission does not bind this turn');
    }else{
      const queued=this.canonicalManagedEvents(projectId,sid,lineage.threadId,'agent.submission.queued','submissionId',submissionId);
      if(queued.length!==1||queued[0]!.id!==admitted.admission_event_id||queued[0]!.seq>=start.seq||admitted.receipt_turn_id!==null||result.turnId!==null||result.disposition!=='queued')
        fail(409,'preview_lineage_unverified','Queue does not bind the accepted turn');
    }
    return lineage;
  }
  /** Capture only a digest at the confirmed terminal event, while the actual
   * fixture output is quiescent in the adapter serializer. Do not recreate
   * a missing candidate later by guessing what a workspace file contained. */
  recordManagedPreviewCandidate(projectId:string,ownerId:string,sid:string,turnId:string,completedEventId:string,bytes:Buffer):void {
    if(bytes.length<1||bytes.length>MANAGED_PREVIEW_HTML_MAX_BYTES)fail(409,'preview_output_unsafe','Preview candidate exceeds limits');
    this.write(()=>{
      const {lineage}=this.observedPreviewLineage(projectId,ownerId,sid,turnId);
      if(lineage.completedEventId!==completedEventId)fail(409,'preview_lineage_unverified','Completion event does not match candidate');
      const digest=createHash('sha256').update(bytes).digest('hex');
      // Immutable first capture: duplicates must not overwrite the observed
      // terminal bytes even if the physical workspace later changes.
      this.db.prepare(`INSERT OR IGNORE INTO managed_preview_candidates(project_id,owner_id,session_id,turn_id,lineage,html_sha256,html_size)
        VALUES(?,?,?,?,?,?,?)`).run(projectId,ownerId,sid,turnId,JSON.stringify(lineage),digest,bytes.length);
    });
  }
  assertManagedPreviewCandidate(projectId:string,ownerId:string,lineage:ManagedPreviewLineage,bytes:Buffer):void{
    const row=this.db.prepare('SELECT * FROM managed_preview_candidates WHERE project_id=? AND owner_id=? AND session_id=? AND turn_id=?')
      .get(projectId,ownerId,lineage.sessionId,lineage.turnId) as Row|undefined;
    if(!row||fingerprint(jsonObject(decoded<ManagedPreviewLineage>(row,'lineage')))!==fingerprint(jsonObject(lineage)))
      fail(409,'preview_output_unverified','No exact preview bytes were captured at confirmed turn completion');
    if(row.html_size!==bytes.length||row.html_sha256!==createHash('sha256').update(bytes).digest('hex'))
      fail(409,'preview_output_changed','Preview file differs from the bytes captured at confirmed completion');
  }
  private previewRow(row:Row):StoredManagedPreview {
    if(!(row.html_bytes instanceof Uint8Array))fail(500,'preview_storage_invalid','Malformed stored preview bytes');
    const htmlBytes=Buffer.from(row.html_bytes);
    if(htmlBytes.length<1||htmlBytes.length>MANAGED_PREVIEW_HTML_MAX_BYTES)fail(500,'preview_storage_invalid','Stored preview bytes exceed limits');
    const lineage=decoded<ManagedPreviewLineage>(row,'lineage'),published=decoded<PublishedPreview>(row,'published'),surface=decoded<Surface>(row,'surface');
    const eventId=String(row.event_id),projectId=String(row.project_id),event=this.getEvent(projectId,eventId);
    if(published.pin.projectId!==projectId||published.pin.revision!==row.revision||published.pin.sha256!==row.sha256||
      lineage.sessionId!==row.session_id||lineage.turnId!==row.turn_id||!event||event.source!=='system'||
      !['surface.created','surface.updated'].includes(event.type)||fingerprint(jsonObject(event.payload.surface))!==fingerprint(jsonObject(surface)))
      fail(500,'preview_storage_invalid','Stored preview pin is inconsistent with its canonical event');
    // Restore original immutable bytes independently of a historical owner's
    // current role. Every actual asset request still checks the current role.
    return {ownerId:String(row.owner_id),requestId:String(row.request_id),expectedRevision:row.expected_revision===null?null:Number(row.expected_revision),
      lineage,published,surface,htmlBytes,eventId};
  }
  /** Internal restoration to checked host-owned staging only. Never exposed as HTTP listing. */
  listManagedPreviewPins():StoredManagedPreview[]{
    const bounds=this.db.prepare('SELECT COUNT(*) AS count,COALESCE(MAX(length(html_bytes)),0) AS largest,COALESCE(SUM(length(html_bytes)),0) AS total FROM managed_preview_pins').get() as Row;
    if(Number(bounds.count)>PREVIEW_LIMITS.pins||Number(bounds.largest)>MANAGED_PREVIEW_HTML_MAX_BYTES||Number(bounds.total)>PREVIEW_LIMITS.totalBytes)
      fail(503,'preview_storage_invalid','Stored preview exceeds bounded registry capacity');
    const rows=this.db.prepare('SELECT * FROM managed_preview_pins ORDER BY project_id,revision').all() as Row[];
    return rows.map(row=>this.previewRow(row));
  }
  ownedPreviewPins(projectId:string,ownerId:string):StoredManagedPreview[]{
    this.requireRole(projectId,ownerId,['owner']);
    const rows=this.db.prepare('SELECT * FROM managed_preview_pins WHERE project_id=? AND owner_id=? ORDER BY revision LIMIT ?')
      .all(projectId,ownerId,PREVIEW_LIMITS.pins+1) as Row[];
    if(rows.length>PREVIEW_LIMITS.pins)fail(503,'preview_storage_invalid','Too many managed preview pins');
    return rows.map(r=>this.previewRow(r));
  }
  revokeManagedPreview(projectId:string,ownerId:string,input:{
    requestId:string;expectedProjectRevision:number;publicationEventId:string;revision:number;manifestSha256:string;
  }){
    return this.write(events=>{
      this.requireRole(projectId,ownerId,['owner']);
      const {requestId,publicationEventId,manifestSha256}=input;
      const row=this.db.prepare('SELECT * FROM managed_preview_pins WHERE project_id=? AND owner_id=? AND event_id=? AND revision=? AND sha256=?')
        .get(projectId,ownerId,publicationEventId,input.revision,manifestSha256);
      if(!row||!this.orchestration.enrolled(projectId))fail(404,'preview_not_found','Exact enrolled publication not found');
      const digest=fingerprint(jsonObject(input));
      const existing=this.db.prepare('SELECT * FROM orchestration_revocations WHERE project_id=? AND (request_id=? OR publication_id=?)')
        .get(projectId,requestId,publicationEventId);
      if(existing){
        if(existing.request_digest!==digest)fail(409,'idempotency_conflict','This decision is already recorded');
        return {eventId:String(existing.event_id),replayed:true};
      }
      if(this.getProject(projectId).revision!==input.expectedProjectRevision)fail(409,'stale_revision','The project has changed');
      this.bumpProject(projectId);
      const event=this.append(projectId,'user','artifact.revoked',{publicationEventId,revision:input.revision,manifestSha256},events);
      this.db.prepare('INSERT INTO orchestration_revocations(project_id,publication_id,request_id,request_digest,event_id) VALUES(?,?,?,?,?)')
        .run(projectId,publicationEventId,requestId,digest,event.id);
      return {eventId:event.id,replayed:false};
    });
  }
  hasManagedPreviewPin(projectId:string,ownerId:string,pin:PreviewPin):boolean{
    this.requireRole(projectId,ownerId,['owner']);
    if(pin.projectId!==projectId)return false;
    const row=this.db.prepare('SELECT event_id FROM managed_preview_pins WHERE project_id=? AND revision=? AND sha256=? AND owner_id=?').get(projectId,pin.revision,pin.sha256,ownerId);
    return !!row&&!this.orchestration.revoked(projectId,String(row.event_id));
  }
  prepareManagedPreview(input:{projectId:string;ownerId:string;sessionId:string;turnId:string;requestId:string;expectedRevision:number|null}):{revision:number;replay?:ManagedPreviewReceipt}{
    const {projectId,ownerId,sessionId,turnId,requestId,expectedRevision}=input;
    this.requireRole(projectId,ownerId,['owner']);
    const previous=this.db.prepare('SELECT * FROM managed_preview_pins WHERE project_id=? AND request_id=?').get(projectId,requestId) as Row|undefined;
    if(previous){
      if(previous.owner_id!==ownerId||previous.session_id!==sessionId||previous.turn_id!==turnId||previous.expected_revision!==expectedRevision)
        fail(409,'idempotency_conflict','Preview request ID was previously used with different content');
      const pinned=this.previewRow(previous),event=this.getEvent(projectId,pinned.eventId);
      if(this.orchestration.revoked(projectId,pinned.eventId))fail(409,'publication_revoked','Publication was revoked');
      if(!event||!['surface.created','surface.updated'].includes(event.type)||event.source!=='system'||fingerprint(jsonObject(event.payload.surface))!==fingerprint(jsonObject(pinned.surface)))
        fail(500,'preview_storage_invalid','Stored preview receipt is inconsistent');
      return {revision:pinned.published.pin.revision,replay:{surface:pinned.surface,event,pin:pinned.published.pin,replayed:true}};
    }
    if(this.db.prepare('SELECT 1 FROM managed_preview_pins WHERE project_id=? AND session_id=? AND turn_id=?').get(projectId,sessionId,turnId))
      fail(409,'preview_turn_already_published','A completed managed turn can be published only once; reuse its exact request ID');
    const current=this.db.prepare('SELECT data,revision FROM surfaces WHERE project_id=? AND id=?').get(projectId,MANAGED_PREVIEW_SURFACE_ID) as Row|undefined;
    if(!current&&expectedRevision!==null||current&&current.revision!==expectedRevision)
      fail(409,'stale_revision','Managed preview surface revision changed');
    if(current){
      const surface=decoded<Surface>(current),prior=this.db.prepare('SELECT surface FROM managed_preview_pins WHERE project_id=? AND revision=?').get(projectId,expectedRevision!) as Row|undefined;
      if(!prior||fingerprint(jsonObject(decoded<Surface>(prior,'surface')))!==fingerprint(jsonObject(surface)))
        fail(409,'preview_surface_conflict','Workspace preview surface does not match its previous immutable pin');
    }
    return {revision:expectedRevision===null?0:protocolBoundary(nextRevision,expectedRevision,'preview revision')};
  }
  commitManagedPreview(input:{projectId:string;ownerId:string;sessionId:string;turnId:string;requestId:string;expectedRevision:number|null;
    lineage:ManagedPreviewLineage;published:PublishedPreview;surface:Surface;htmlBytes:Buffer}):ManagedPreviewReceipt{
    const {projectId,ownerId,sessionId,turnId,requestId,expectedRevision,lineage,published,htmlBytes}=input;
    const pin=published.pin,manifest=published.manifest,surface=parseSurface(input.surface,projectId);
    const htmlSha256=createHash('sha256').update(htmlBytes).digest('hex'),manifestSha256=createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
    const file=manifest.files[0],expectedUri='/preview/'+projectId+'/'+pin.revision+'/'+pin.sha256+'/'+MANAGED_PREVIEW_ENTRYPOINT;
    if(htmlBytes.length<1||htmlBytes.length>MANAGED_PREVIEW_HTML_MAX_BYTES||manifest.version!==1||manifest.entrypoint!==MANAGED_PREVIEW_ENTRYPOINT||manifest.scriptMode!=='disabled'||
      manifest.files.length!==1||!file||file.path!==MANAGED_PREVIEW_ENTRYPOINT||file.bytes!==htmlBytes.length||file.sha256!==htmlSha256||manifestSha256!==pin.sha256||
      pin.projectId!==projectId||surface.id!==MANAGED_PREVIEW_SURFACE_ID||surface.kind!=='preview'||surface.revision!==pin.revision||surface.actions.length!==0||
      !surface.artifact||fingerprint(jsonObject(surface.artifact))!==fingerprint(jsonObject(published.artifact))||published.artifact.uri!==expectedUri||
      published.artifact.sha256!==pin.sha256||published.artifact.revision!==pin.revision||
      fingerprint(jsonObject(surface.state.lineage))!==fingerprint(jsonObject({...lineage,htmlSha256})))
      fail(400,'preview_publication_invalid','Preview snapshot, manifest, bytes and surface do not match exactly');
    return this.write(events=>{
      const prepared=this.prepareManagedPreview(input);
      if(prepared.replay)return prepared.replay;
      if(prepared.revision!==pin.revision)fail(409,'stale_revision','Preview revision changed');
      const current=this.managedPreviewEvidence(projectId,ownerId,sessionId,turnId);
      if(fingerprint(jsonObject(current))!==fingerprint(jsonObject(lineage)))
        fail(409,'preview_lineage_unverified','Managed turn changed before publication');
      this.assertManagedPreviewCandidate(projectId,ownerId,lineage,htmlBytes);
      this.orchestration.authorizePublication(projectId,ownerId,lineage,htmlBytes);
      this.saveSurface(surface,expectedRevision);
      const event=this.append(projectId,'system',expectedRevision===null?'surface.created':'surface.updated',{surface:jsonObject(surface)},events);
      this.db.prepare(`INSERT INTO managed_preview_pins(project_id,revision,sha256,owner_id,session_id,turn_id,request_id,expected_revision,lineage,published,surface,html_bytes,event_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(projectId,pin.revision,pin.sha256,ownerId,sessionId,turnId,requestId,expectedRevision,JSON.stringify(lineage),JSON.stringify(published),JSON.stringify(surface),htmlBytes,event.id);
      return {surface,event,pin,replayed:false};
    });
  }

  /** Exact current managed fixture bytes only; no path, URL fetch or arbitrary
   * surface may enter the browser evidence runtime. */
  currentIntentPreview(projectId:string,ownerId:string,expectedRevision:number,sha256:string):StoredManagedPreview {
    this.requireRole(projectId,ownerId,['owner']);
    if(this.projectScope(projectId)!==null)fail(403,'intent_fixture_only','Browser evidence is restricted to controlled local fixture projects');
    const current=this.getSurface(projectId,MANAGED_PREVIEW_SURFACE_ID);
    if(current.revision!==expectedRevision||current.artifact?.sha256!==sha256)fail(409,'stale_intent_source','Published managed preview changed');
    const row=this.db.prepare('SELECT * FROM managed_preview_pins WHERE project_id=? AND owner_id=? AND revision=? AND sha256=?').get(projectId,ownerId,expectedRevision,sha256) as Row|undefined;
    if(!row||this.orchestration.revoked(projectId,String(row.event_id)))fail(409,'unverified_intent_source','Exact current managed preview pin is unavailable');
    const stored=this.previewRow(row),manifest=stored.published.manifest,artifact=stored.published.artifact;
    const htmlSha256=createHash('sha256').update(stored.htmlBytes).digest('hex'),manifestSha256=createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
    const file=manifest.files[0];
    if(stored.lineage.mode!=='fixture'||manifest.version!==1||manifest.scriptMode!=='disabled'||manifest.entrypoint!==MANAGED_PREVIEW_ENTRYPOINT||manifest.files.length!==1||
      !file||file.path!==MANAGED_PREVIEW_ENTRYPOINT||file.bytes!==stored.htmlBytes.length||file.sha256!==htmlSha256||manifestSha256!==sha256||
      artifact.sha256!==sha256||artifact.revision!==expectedRevision||fingerprint(jsonObject(current))!==fingerprint(jsonObject(stored.surface)))
      fail(409,'unverified_intent_source','Published preview manifest, exact bytes and canonical surface do not match');
    return stored;
  }
  private assertIntentSource(projectId:string,ownerId:string,source:IntentEvidenceSource,expectedProjectRevision=source.project.revision):void {
    const now=this.getProject(projectId);
    if(now.id!==source.project.id||now.title!==source.project.title||now.revision!==expectedProjectRevision)
      fail(409,'stale_intent_project','Project changed; refresh exact observation or candidate');
    const retained=this.currentIntentPreview(projectId,ownerId,source.pin.revision,source.pin.sha256),candidate=source.candidate;
    const hash=createHash('sha256').update(retained.htmlBytes).digest('hex');
    if(source.pin.projectId!==projectId||fingerprint(jsonObject(source.pin))!==fingerprint(jsonObject(retained.published.pin))||
      fingerprint(jsonObject(source.staticArtifact))!==fingerprint(jsonObject(retained.published.artifact))||source.htmlSha256!==hash||
      source.publicationEventId!==retained.eventId||fingerprint(jsonObject(source.lineage))!==fingerprint(jsonObject(retained.lineage))||
      candidate.projectId!==projectId||candidate.projectRevision!==source.project.revision||candidate.surfaceId!==MANAGED_PREVIEW_SURFACE_ID||candidate.initialRevision!==source.pin.revision||
      candidate.artifact.kind!=='browser-bundle'||candidate.artifact.revision!==source.pin.revision||!/^[a-f0-9]{64}$/.test(candidate.artifact.sha256??'')||candidate.artifact.uri!=='merlin://bundle/'+candidate.artifact.sha256)
      fail(409,'unverified_intent_source','Retained manifest and browser bundle lineage differ');
  }
  /** Canonical full intent evidence uses an owner-private independent sequence.
   * Public project SSE/WS receives only scoped recording receipts, not raw DOM
   * projections, typed draft corrections or candidate report details. */
  private appendIntentPrivate(projectId:string,ownerId:string,source:'system'|'user',type:string,payload:unknown):Event {
    this.requireRole(projectId,ownerId,['owner']);
    const seq=Number(this.db.prepare('SELECT COALESCE(MAX(seq),0)+1 AS seq FROM intent_private_events WHERE project_id=?').get(projectId)?.seq);
    const event:Event={id:randomUUID(),projectId,seq,timestamp:this.now().toISOString(),source,type:eventType(type),payload:eventPayload(source,type,payload)};
    protocolBoundary(sharedEvent,event,'private intent evidence');
    this.db.prepare('INSERT INTO intent_private_events(project_id,owner_id,id,seq,timestamp,source,type,payload) VALUES(?,?,?,?,?,?,?,?)')
      .run(projectId,ownerId,event.id,event.seq,event.timestamp,event.source,event.type,JSON.stringify(event.payload));return event;
  }
  private getIntentPrivateEvent(projectId:string,ownerId:string,eventId:string):Event|null {
    this.requireRole(projectId,ownerId,['owner']);
    const row=this.db.prepare('SELECT * FROM intent_private_events WHERE project_id=? AND owner_id=? AND id=?').get(projectId,ownerId,eventId) as Row|undefined;
    return row?this.eventFromRow(row):null;
  }
  private recordIntentSummary(projectId:string,type:string,source:Event,fields:JsonObject,events:Event[]):void {
    this.append(projectId,'system',type,{...fields,privateEvidenceId:source.id,evidenceSha256:fingerprint(jsonObject(source))},events);
  }
  private captureRow(row:Row):IntentCapture {
    const data=decoded<IntentCapture>(row),observation=this.getIntentPrivateEvent(String(row.project_id),String(row.owner_id),String(row.observation_event_id));
    if(data.captureId!==row.id||data.ownerId!==row.owner_id||data.requestId!==row.request_id||data.requestFingerprint!==row.request_fingerprint||
      data.source.project.id!==row.project_id||fingerprint(jsonObject(data))!==row.capture_sha256||!observation||observation.type!=='intent.observed'||observation.source!=='system'||fingerprint(jsonObject(observation))!==fingerprint(jsonObject(data.observation)))
      fail(500,'intent_storage_invalid','Stored capture and canonical observation are inconsistent');
    return data;
  }
  getIntentCapture(projectId:string,ownerId:string,captureId:string):IntentCapture {
    this.requireRole(projectId,ownerId,['owner']);
    const row=this.db.prepare('SELECT * FROM intent_captures WHERE project_id=? AND owner_id=? AND id=?').get(projectId,ownerId,captureId) as Row|undefined;
    if(!row)fail(404,'intent_capture_not_found','Capture not found');return this.captureRow(row);
  }
  existingIntentCapture(projectId:string,ownerId:string,requestId:string,requestFingerprint:string):IntentCapture|null {
    this.requireRole(projectId,ownerId,['owner']);
    const row=this.db.prepare('SELECT * FROM intent_captures WHERE project_id=? AND request_id=?').get(projectId,requestId) as Row|undefined;
    if(!row)return null;
    if(row.owner_id!==ownerId||row.request_fingerprint!==requestFingerprint)fail(409,'idempotency_conflict','Capture request ID has different content');
    return this.captureRow(row);
  }
  commitIntentCapture(projectId:string,ownerId:string,input:PendingIntentCapture):IntentCapture {
    const {source,captureId,requestId,requestFingerprint,observationPayload}=input;
    if(input.ownerId!==ownerId)fail(403,'forbidden','Current owner required');
    const surface=parseSurface(input.surface,projectId),selection=protocolBoundary(sharedSelection,input.selection,'measured selection'),payload=jsonObject(observationPayload);
    const objects=jsonObject(surface.state.objects,'measured objects'),candidate=source.candidate;
    if(surface.id!==MANAGED_PREVIEW_SURFACE_ID||surface.kind!=='preview'||surface.revision!==source.pin.revision||surface.actions.length||!surface.artifact||
      fingerprint(jsonObject(surface.artifact))!==fingerprint(jsonObject(candidate.artifact))||selection.projectId!==projectId||selection.surfaceId!==surface.id||selection.surfaceRevision!==surface.revision||
      !Object.hasOwn(objects,selection.objectId)||fingerprint(jsonObject(objects[selection.objectId]))!==fingerprint(jsonObject(selection.properties))||
      fingerprint(jsonObject(payload))!==fingerprint(jsonObject({objectId:selection.objectId,projectRevision:source.project.revision,surfaceId:surface.id,surfaceRevision:surface.revision,artifact:surface.artifact,objects,setupId:input.setupId,initialRevision:candidate.initialRevision,status:'completed',steps:[]})))
      fail(409,'invalid_intent_observation','Measured capture and exact bundle do not agree');
    return this.write(events=>{
      const old=this.existingIntentCapture(projectId,ownerId,requestId,requestFingerprint);if(old)return old;
      this.assertIntentSource(projectId,ownerId,source);
      const count=Number(this.db.prepare('SELECT COUNT(*) AS n FROM intent_captures WHERE project_id=?').get(projectId)?.n);
      if(count>=INTENT_CAPTURE_LIMIT)fail(429,'intent_capture_limit','Capture retention limit reached');
      const observation=this.appendIntentPrivate(projectId,ownerId,'system','intent.observed',payload);
      this.recordIntentSummary(projectId,'intent.captureRecorded',observation,{captureId,surfaceId:surface.id,surfaceRevision:surface.revision,publicationEventId:source.publicationEventId,manifestSha256:source.pin.sha256,bundleSha256:candidate.artifact.sha256!},events);
      const {observationPayload:_,...rest}=input;
      const data:IntentCapture={...rest,surface,selection,observation};
      this.db.prepare('INSERT INTO intent_captures(project_id,owner_id,id,request_id,request_fingerprint,observation_event_id,capture_sha256,data) VALUES(?,?,?,?,?,?,?,?)')
        .run(projectId,ownerId,captureId,requestId,requestFingerprint,observation.id,fingerprint(jsonObject(data)),JSON.stringify(data));
      return data;
    });
  }
  private checkCorrectionReceipt(projectId:string,capture:IntentCapture,row:Row,column='data'):IntentCorrectionReceipt {
    const data=decoded<IntentCorrectionReceipt>(row,column),correction=this.getIntentPrivateEvent(projectId,capture.ownerId,data.correction.id);
    if(data.captureId!==capture.captureId||!correction||correction.source!=='user'||correction.type!=='intent.corrected'||correction.payload.observationId!==capture.observation.id||fingerprint(jsonObject(correction))!==fingerprint(jsonObject(data.correction)))
      fail(500,'intent_storage_invalid','Stored correction does not match canonical evidence');
    if(data.answer){const answer=this.getIntentPrivateEvent(projectId,capture.ownerId,data.answer.id);if(!answer||answer.source!=='user'||answer.type!=='intent.answered'||answer.payload.correctionId!==correction.id||fingerprint(jsonObject(answer))!==fingerprint(jsonObject(data.answer)))fail(500,'intent_storage_invalid','Stored answer is inconsistent');}
    if((data.result.status==='proposed')!==!!data.proposal)fail(500,'intent_storage_invalid','Compiler receipt and proposal differ');
    if(data.proposal){
      if(data.result.status!=='proposed'||fingerprint(jsonObject(data.result.requirement))!==fingerprint(jsonObject(data.proposal.requirement)))fail(500,'intent_storage_invalid','Compiler plan and durable proposal differ');
      const proposed=this.getEvent(projectId,data.proposal.event.id);
      const authority=this.db.prepare('SELECT * FROM intent_requirements WHERE project_id=? AND capture_id=? AND owner_id=?').get(projectId,capture.captureId,capture.ownerId) as Row|undefined;
      if(!proposed||proposed.type!=='requirement.proposed'||proposed.source!=='merlin'||fingerprint(jsonObject(proposed))!==fingerprint(jsonObject(data.proposal.event))||
        fingerprint(jsonObject(proposed.payload.requirement))!==fingerprint(jsonObject(data.proposal.requirement))||!authority||authority.proposal_event_id!==proposed.id||authority.requirement_id!==data.proposal.requirement.id||authority.proposed_revision!==data.proposal.projectRevision)
        fail(500,'intent_storage_invalid','Stored proposal lineage is inconsistent');
    }
    return data;
  }
  private compileCapturedIntent(capture:IntentCapture,correction:Event,answer:Event|undefined,compile:CompileTrustedIntent,events:Event[]):IntentCorrectionReceipt {
    const projectId=capture.source.project.id,ownerId=capture.ownerId;
    const input:CompileInput={project:capture.source.project,surface:capture.surface,selection:capture.selection,observation:capture.observation,correction,...(answer?{answer}:{}),protected:capture.protected};
    if(this.orchestration.enrolled(projectId)){
      const active=this.db.prepare('SELECT requirement_id FROM intent_requirements WHERE project_id=? AND owner_id=? AND approval_event_id IS NOT NULL ORDER BY rowid')
        .all(projectId,ownerId);
      input.requirements=active.map(row=>this.approvedIntent(projectId,ownerId,String(row.requirement_id)).requirement);
    }
    // Compiler accepts evidence only from the durable host capture and owner
    // events above, never browser/agent-supplied observations or plan bodies.
    const result=compile(input),data:IntentCorrectionReceipt={captureId:capture.captureId,correction,...(answer?{answer}:{}),result,replayed:false};
    if(result.status==='proposed'){
      const r=protocolBoundary(sharedRequirement,result.requirement,'compiled requirement');
      const evidenceIds=[capture.observation.id,correction.id,...(answer?[answer.id]:[])],planHash=r.spec.planHash;
      if(r.projectId!==projectId||r.status!=='proposed'||r.spec.format!=='merlin.intent/v0'||typeof planHash!=='string'||!/^[a-f0-9]{64}$/.test(planHash)||r.id!=='intent-'+planHash||JSON.stringify(r.evidenceIds)!==JSON.stringify(evidenceIds))
        fail(409,'invalid_intent_plan','Compiler proposal does not bind exact canonical source');
      this.db.prepare('INSERT INTO requirements(project_id,id,data) VALUES(?,?,?)').run(projectId,r.id,JSON.stringify(r));this.bumpProject(projectId);
      const event=this.append(projectId,'merlin','requirement.proposed',{requirement:jsonObject(r),subjectId:ownerId},events),projectRevision=this.getProject(projectId).revision;
      this.db.prepare('INSERT INTO intent_requirements(project_id,requirement_id,capture_id,owner_id,plan_hash,proposal_event_id,proposed_revision) VALUES(?,?,?,?,?,?,?)')
        .run(projectId,r.id,capture.captureId,ownerId,planHash,event.id,projectRevision);
      data.proposal={requirement:r,event,projectRevision};
    }
    return data;
  }
  correctIntent(projectId:string,ownerId:string,captureId:string,requestId:string,requestFingerprint:string,text:string,compile:CompileTrustedIntent,channel:'text'|'voice'='text'):IntentCorrectionReceipt {
    return this.write(events=>{
      const capture=this.getIntentCapture(projectId,ownerId,captureId);
      const old=this.db.prepare('SELECT * FROM intent_corrections WHERE project_id=? AND (capture_id=? OR request_id=? OR answer_request_id=?)').get(projectId,captureId,requestId,requestId) as Row|undefined;
      if(old){if(old.capture_id!==captureId||old.request_id!==requestId||old.request_fingerprint!==requestFingerprint||old.owner_id!==ownerId)fail(409,'intent_correction_exists','Capture already has a correction; replay its exact request or take a new capture');return {...this.checkCorrectionReceipt(projectId,capture,old),replayed:true};}
      this.assertIntentSource(projectId,ownerId,capture.source);
      const correction=this.appendIntentPrivate(projectId,ownerId,'user','intent.corrected',{observationId:capture.observation.id,channel,text});
      this.recordIntentSummary(projectId,'intent.correctionRecorded',correction,{captureId},events);
      const receipt=this.compileCapturedIntent(capture,correction,undefined,compile,events);
      this.db.prepare('INSERT INTO intent_corrections(project_id,capture_id,owner_id,request_id,request_fingerprint,data) VALUES(?,?,?,?,?,?)')
        .run(projectId,captureId,ownerId,requestId,requestFingerprint,JSON.stringify(receipt));return receipt;
    });
  }
  answerIntent(projectId:string,ownerId:string,captureId:string,requestId:string,requestFingerprint:string,choiceId:string,compile:CompileTrustedIntent):IntentCorrectionReceipt {
    return this.write(events=>{
      const capture=this.getIntentCapture(projectId,ownerId,captureId);
      const row=this.db.prepare('SELECT * FROM intent_corrections WHERE project_id=? AND capture_id=? AND owner_id=?').get(projectId,captureId,ownerId) as Row|undefined;
      if(!row)fail(404,'intent_correction_not_found','Capture must have a typed correction');
      const original=this.checkCorrectionReceipt(projectId,capture,row);
      if(row.answer_request_id){if(row.answer_request_id!==requestId||row.answer_fingerprint!==requestFingerprint)fail(409,'intent_answer_exists','Capture already has a distinct answer');return {...this.checkCorrectionReceipt(projectId,capture,row,'answer_data'),replayed:true};}
      if(this.db.prepare('SELECT 1 FROM intent_corrections WHERE project_id=? AND (request_id=? OR answer_request_id=?)').get(projectId,requestId,requestId))fail(409,'idempotency_conflict','Answer request ID already used');
      if(original.result.status!=='clarification'||!original.result.choices.some(choice=>choice.id===choiceId))fail(409,'invalid_intent_choice','Choose an exact current clarification alternative');
      this.assertIntentSource(projectId,ownerId,capture.source);
      const answer=this.appendIntentPrivate(projectId,ownerId,'user','intent.answered',{correctionId:original.correction.id,choiceId});
      this.recordIntentSummary(projectId,'intent.answerRecorded',answer,{captureId},events);
      const receipt=this.compileCapturedIntent(capture,original.correction,answer,compile,events);
      this.db.prepare('UPDATE intent_corrections SET answer_request_id=?,answer_fingerprint=?,answer_data=? WHERE project_id=? AND capture_id=?')
        .run(requestId,requestFingerprint,JSON.stringify(receipt),projectId,captureId);return receipt;
    });
  }
  getIntentCorrection(projectId:string,ownerId:string,captureId:string):IntentCorrectionReceipt {
    const capture=this.getIntentCapture(projectId,ownerId,captureId);
    const row=this.db.prepare('SELECT * FROM intent_corrections WHERE project_id=? AND owner_id=? AND capture_id=?').get(projectId,ownerId,captureId) as Row|undefined;
    if(!row)fail(404,'intent_correction_not_found','Capture has no correction');
    return this.checkCorrectionReceipt(projectId,capture,row,row.answer_data?'answer_data':'data');
  }
  private intentRequirementAuthority(projectId:string,ownerId:string,requirementId:string):{row:Row;requirement:Requirement;capture:IntentCapture} {
    this.requireRole(projectId,ownerId,['owner']);
    const row=this.db.prepare('SELECT * FROM intent_requirements WHERE project_id=? AND requirement_id=? AND owner_id=?').get(projectId,requirementId,ownerId) as Row|undefined;
    if(!row)fail(404,'intent_requirement_not_found','Authoritative intent requirement not found');
    const requirement=this.getRequirement(projectId,requirementId),capture=this.getIntentCapture(projectId,ownerId,String(row.capture_id));
    const event=this.getEvent(projectId,String(row.proposal_event_id));
    if(requirement.spec.format!=='merlin.intent/v0'||requirement.spec.planHash!==row.plan_hash||requirement.evidenceIds[0]!==capture.observation.id||
      !event||event.source!=='merlin'||event.type!=='requirement.proposed'||event.payload.subjectId!==ownerId||fingerprint(jsonObject(event.payload.requirement))!==fingerprint(jsonObject({...requirement,status:'proposed'})))
      fail(500,'intent_storage_invalid','Intent requirement and immutable proposal differ');
    return {row,requirement,capture};
  }
  getIntentProposal(projectId:string,ownerId:string,requirementId:string):{requirement:Requirement;capture:IntentCapture} {
    const {requirement,capture}=this.intentRequirementAuthority(projectId,ownerId,requirementId);return {requirement,capture};
  }
  approveIntent(projectId:string,ownerId:string,requirementId:string,requestId:string,planHash:string):IntentApprovalReceipt {
    return this.write(events=>{
      const {row,requirement,capture}=this.intentRequirementAuthority(projectId,ownerId,requirementId);
      if(row.plan_hash!==planHash)fail(409,'intent_plan_changed','Review the exact current compiled plan hash');
      if(row.approval_event_id){
        const event=this.getEvent(projectId,String(row.approval_event_id));
        if(row.approval_request_id!==requestId)fail(409,'intent_already_approved','Replay exact original approval request');
        if(!event||event.source!=='user'||event.type!=='requirement.approved'||event.payload.subjectId!==ownerId||requirement.status!=='approved'||fingerprint(jsonObject(event.payload.requirement))!==fingerprint(jsonObject(requirement)))fail(500,'intent_storage_invalid','Approval event differs from requirement');
        return {requirement,event,replayed:true};
      }
      if(requirement.status!=='proposed'||this.db.prepare('SELECT 1 FROM intent_requirements WHERE project_id=? AND approval_request_id=?').get(projectId,requestId))fail(409,'invalid_intent_approval','Current exact proposed plan is required');
      this.assertIntentSource(projectId,ownerId,capture.source,Number(row.proposed_revision));
      requirement.status='approved';this.db.prepare('UPDATE requirements SET data=? WHERE project_id=? AND id=?').run(JSON.stringify(requirement),projectId,requirementId);this.bumpProject(projectId);
      const event=this.append(projectId,'user','requirement.approved',{requirement:jsonObject(requirement),subjectId:ownerId},events);
      this.db.prepare('UPDATE intent_requirements SET approval_request_id=?,approval_event_id=? WHERE project_id=? AND requirement_id=?').run(requestId,event.id,projectId,requirementId);
      return {requirement,event,replayed:false};
    });
  }
  approvedIntent(projectId:string,ownerId:string,requirementId:string):IntentApprovedPlan {
    const {row,requirement,capture}=this.intentRequirementAuthority(projectId,ownerId,requirementId);
    const event=row.approval_event_id?this.getEvent(projectId,String(row.approval_event_id)):null;
    if(requirement.status!=='approved'||!event||event.type!=='requirement.approved'||event.source!=='user'||event.payload.subjectId!==ownerId||fingerprint(jsonObject(event.payload.requirement))!==fingerprint(jsonObject(requirement)))
      fail(403,'intent_approval_required','Separate authoritative owner plan approval required');
    return {capture,requirement,proposalEventId:String(row.proposal_event_id),approvalEventId:event.id};
  }
  private intentVerificationRow(row:Row):IntentVerification {
    const data=decoded<IntentVerification>(row),event=this.getIntentPrivateEvent(String(row.project_id),String(row.owner_id),String(row.event_id));
    if(data.verificationId!==row.id||data.ownerId!==row.owner_id||data.requestId!==row.request_id||data.requestFingerprint!==row.request_fingerprint||data.requirementId!==row.requirement_id||
      !event||event.type!=='intent.verified'||event.source!=='system'||fingerprint(jsonObject(event))!==fingerprint(jsonObject(data.event))||
      event.payload.verificationId!==data.verificationId||event.payload.requirementId!==data.requirementId||event.payload.approvalEventId!==data.approvalEventId||event.payload.captureId!==data.captureId||
      fingerprint(jsonObject(event.payload.source))!==fingerprint(jsonObject(data.source))||fingerprint(jsonObject(event.payload.report))!==fingerprint(jsonObject(data.report))||
      (data.review?fingerprint(jsonObject(event.payload.review))!==fingerprint(jsonObject(data.review)):event.payload.review!==undefined))fail(500,'intent_storage_invalid','Stored candidate verification is inconsistent');
    return data;
  }
  getIntentVerification(projectId:string,ownerId:string,verificationId:string):IntentVerification {
    this.requireRole(projectId,ownerId,['owner']);
    const row=this.db.prepare('SELECT * FROM intent_verifications WHERE project_id=? AND owner_id=? AND id=?').get(projectId,ownerId,verificationId) as Row|undefined;
    if(!row)fail(404,'intent_verification_not_found','Candidate verification not found');return this.intentVerificationRow(row);
  }
  /** Server-owned evidence service access: original private human judgment
   * only for the exact recorded reviewed verification, not a new render. */
  getIntentReviewEvent(projectId:string,ownerId:string,verificationId:string):Event {
    const v=this.getIntentVerification(projectId,ownerId,verificationId),r=v.review;
    if(!r)fail(404,'intent_review_not_found','Verification has no authenticated human judgment');
    const record=this.db.prepare('SELECT * FROM intent_reviews WHERE project_id=? AND owner_id=? AND verification_id=? AND result_verification_id=?').get(projectId,ownerId,r.verificationId,verificationId) as Row|undefined;
    const event=this.getIntentPrivateEvent(projectId,ownerId,r.reviewEventId);
    if(!record||record.review_event_id!==r.reviewEventId||record.review_id!==r.reviewId||record.decision!==r.decision||!event||event.type!=='intent.reviewed'||event.source!=='user'||event.payload.reviewId!==r.reviewId||event.payload.decision!==r.decision)
      fail(500,'intent_storage_invalid','Reviewed candidate and private human judgment are inconsistent');
    return event;
  }
  existingIntentVerification(projectId:string,ownerId:string,requestId:string,requestFingerprint:string):IntentVerification|null {
    this.requireRole(projectId,ownerId,['owner']);
    const row=this.db.prepare('SELECT * FROM intent_verifications WHERE project_id=? AND request_id=?').get(projectId,requestId) as Row|undefined;
    if(!row)return null;
    if(row.owner_id!==ownerId||row.request_fingerprint!==requestFingerprint)fail(409,'idempotency_conflict','Verification request ID has different content');
    return {...this.intentVerificationRow(row),replayed:true};
  }
  /** Exact independent human decision. Persist once before read-only fresh
   * replay. Pending decision can resume the same explicit request, never
   * decide a new candidate or silently synthesize a review event. */
  beginIntentReview(projectId:string,ownerId:string,verificationId:string,requestId:string,requestFingerprint:string,reviewId:string,decision:'approve'|'reject'):IntentReviewAdmission {
    return this.write(events=>{
      const previous=this.getIntentVerification(projectId,ownerId,verificationId);
      if(previous.report.status!=='needs_review'||previous.report.reviewId!==reviewId||previous.review)fail(409,'invalid_intent_review','Review the exact pending subjective result');
      const approval=this.approvedIntent(projectId,ownerId,previous.requirementId);
      if(approval.approvalEventId!==previous.approvalEventId)fail(409,'stale_intent_approval','Original plan approval changed');
      const old=this.db.prepare('SELECT * FROM intent_reviews WHERE project_id=? AND (verification_id=? OR request_id=?)').get(projectId,verificationId,requestId) as Row|undefined;
      if(old){
        if(old.owner_id!==ownerId||old.verification_id!==verificationId||old.request_id!==requestId||old.request_fingerprint!==requestFingerprint||old.review_id!==reviewId||old.decision!==decision)fail(409,'intent_review_exists','Replay the exact original subjective review decision');
        const event=this.getIntentPrivateEvent(projectId,ownerId,String(old.review_event_id));
        if(!event||event.type!=='intent.reviewed'||event.source!=='user'||event.payload.reviewId!==reviewId||event.payload.decision!==decision)fail(500,'intent_storage_invalid','Stored human decision is inconsistent');
        const replayed=old.result_verification_id?this.getIntentVerification(projectId,ownerId,String(old.result_verification_id)):null;
        const binding={verificationId,reviewEventId:event.id,reviewId,decision};
        if(replayed&&(!replayed.review||fingerprint(jsonObject(replayed.review))!==fingerprint(jsonObject(binding))))fail(500,'intent_storage_invalid','Stored human review result is inconsistent');
        if(!replayed)this.assertIntentSource(projectId,ownerId,previous.source);
        return {binding,event,previous,replayed};
      }
      if(this.db.prepare('SELECT 1 FROM intent_verifications WHERE project_id=? AND request_id=?').get(projectId,requestId))fail(409,'idempotency_conflict','Review request ID already used for a verification');
      this.assertIntentSource(projectId,ownerId,previous.source);
      const event=this.appendIntentPrivate(projectId,ownerId,'user','intent.reviewed',{reviewId,decision});
      const binding={verificationId,reviewEventId:event.id,reviewId,decision};
      this.recordIntentSummary(projectId,'intent.reviewRecorded',event,{verificationId,requirementId:previous.requirementId,captureId:previous.captureId},events);
      this.db.prepare('INSERT INTO intent_reviews(project_id,verification_id,owner_id,request_id,request_fingerprint,review_id,decision,review_event_id) VALUES(?,?,?,?,?,?,?,?)')
        .run(projectId,verificationId,ownerId,requestId,requestFingerprint,reviewId,decision,event.id);
      return {binding,event,previous,replayed:null};
    });
  }
  commitIntentVerification(projectId:string,ownerId:string,input:Omit<IntentVerification,'event'|'replayed'>):IntentVerification {
    const {source,report,requestId,requestFingerprint,requirementId}=input;
    return this.write(events=>{
      const old=this.existingIntentVerification(projectId,ownerId,requestId,requestFingerprint);if(old)return old;
      const pendingReview=this.db.prepare('SELECT * FROM intent_reviews WHERE project_id=? AND request_id=?').get(projectId,requestId) as Row|undefined;
      if(input.review){
        const r=input.review;
        if(!pendingReview||pendingReview.owner_id!==ownerId||pendingReview.verification_id!==r.verificationId||pendingReview.review_event_id!==r.reviewEventId||pendingReview.review_id!==r.reviewId||pendingReview.decision!==r.decision||pendingReview.request_fingerprint!==requestFingerprint||pendingReview.result_verification_id)
          fail(409,'invalid_intent_review','No exact current private owner review admission');
        const original=this.getIntentVerification(projectId,ownerId,r.verificationId);
        if(original.requirementId!==requirementId||fingerprint(jsonObject(original.source))!==fingerprint(jsonObject(source)))fail(409,'stale_intent_review','Human review is for a different candidate');
        if(report.status==='passed'&&(r.decision!=='approve'||report.human!=='approved'||report.reviewEventId!==r.reviewEventId)||report.status==='failed'&&report.reason==='human_rejection'&&(r.decision!=='reject'||report.reviewEventId!==r.reviewEventId)||report.status==='needs_review')
          fail(409,'invalid_intent_review','Replay result does not bind exact owner judgment');
      }else if(pendingReview)fail(409,'idempotency_conflict','Verification ID is already used for a human review');
      const approved=this.approvedIntent(projectId,ownerId,requirementId);
      if(input.ownerId!==ownerId||input.captureId!==approved.capture.captureId||input.approvalEventId!==approved.approvalEventId)fail(409,'stale_intent_approval','Candidate plan lineage changed');
      this.assertIntentSource(projectId,ownerId,source);
      if(report.status!=='blocked'&&(report.requirementId!==requirementId||fingerprint(jsonObject(report.candidate))!==fingerprint(jsonObject(source.candidate))))fail(409,'invalid_intent_report','Measured verification does not match exact candidate');
      if(Number(this.db.prepare('SELECT COUNT(*) AS n FROM intent_verifications WHERE project_id=?').get(projectId)?.n)>=INTENT_VERIFICATION_LIMIT)fail(429,'intent_verification_limit','Verification retention limit reached');
      const event=this.appendIntentPrivate(projectId,ownerId,'system','intent.verified',{verificationId:input.verificationId,requirementId,approvalEventId:input.approvalEventId,captureId:input.captureId,source:jsonObject(source),report:jsonObject(report),...(input.review?{review:jsonObject(input.review)}:{})});
      this.recordIntentSummary(projectId,'intent.verificationRecorded',event,{verificationId:input.verificationId,requirementId,captureId:input.captureId,status:report.status,surfaceRevision:source.pin.revision,manifestSha256:source.pin.sha256,bundleSha256:source.candidate.artifact.sha256!},events);
      const data:IntentVerification={...input,event,replayed:false};
      this.db.prepare('INSERT INTO intent_verifications(project_id,id,owner_id,request_id,request_fingerprint,requirement_id,event_id,data) VALUES(?,?,?,?,?,?,?,?)')
        .run(projectId,input.verificationId,ownerId,requestId,requestFingerprint,requirementId,event.id,JSON.stringify(data));
      if(input.review)this.db.prepare('UPDATE intent_reviews SET result_verification_id=? WHERE project_id=? AND request_id=? AND result_verification_id IS NULL').run(input.verificationId,projectId,requestId);return data;
    });
  }

  /** Resolve approval lineage from a provider-verified approval and the exact
   * durable admission/queued-dispatch journal. Never infer it from active turn,
   * last user message or public user.managed-intent events. */
  managedApprovalContext(preview:ApprovalPreview,ownerId:string):ApprovalContext {
    const {projectId,sessionId,threadId,turnId,approvalId}=preview;
    this.requireRole(projectId,ownerId,['owner']);
    const agent=this.getManagedAgent(projectId,sessionId);
    if(agent.ownerId!==ownerId||agent.snapshot.threadId!==threadId)fail(403,'managed_scope_mismatch','Managed agent owner differs');
    const approvalEvents=this.canonicalManagedEvents(projectId,sessionId,threadId,'agent.approval.requested','approvalId',approvalId);
    const observed=approvalEvents[0];
    if(approvalEvents.length!==1||!observed||observed.source!=='agent'||observed.payload.turnId!==turnId||
      observed.payload.itemId!==preview.itemId||observed.payload.method!==preview.method||observed.payload.expiresAt!==preview.expiresAt||observed.payload.canAccept!==preview.canAccept)
      return {status:'unavailable',reason:'unverified_approval'};
    const starts=this.canonicalManagedEvents(projectId,sessionId,threadId,'agent.turn.accepted','turnId',turnId);
    if(starts.length===0)return {status:'unavailable',reason:'missing_admission'};
    const start=starts[0]!;
    if(starts.length!==1||start.source!=='system'||start.seq>=observed.seq||typeof start.payload.submissionId!=='string')return {status:'unavailable',reason:'ambiguous_turn'};
    // A command request after any admitted or uncertain steering cannot be
    // attributed uniquely to one instruction. Even steering that happened
    // after the initial preview invalidates it before accept.
    if(this.canonicalManagedEvents(projectId,sessionId,threadId,'agent.submission.steered','turnId',turnId).length||
       this.canonicalManagedEvents(projectId,sessionId,threadId,'agent.submission.uncertain','turnId',turnId).length||
       this.db.prepare(`SELECT 1 FROM managed_instruction_events i JOIN managed_operations o
         ON i.project_id=o.project_id AND i.request_id=o.id WHERE i.project_id=? AND i.session_id=? AND i.thread_id=?
         AND i.operation='steer' AND i.expected_turn_id=? AND o.status<>'complete' LIMIT 1`).get(projectId,sessionId,threadId,turnId))
      return {status:'unavailable',reason:'ambiguous_turn'};
    const submissionId=start.payload.submissionId;
    const submissionStarts=this.canonicalManagedEvents(projectId,sessionId,threadId,'agent.turn.accepted','submissionId',submissionId);
    if(submissionStarts.length!==1||submissionStarts[0]!.id!==start.id)return {status:'unavailable',reason:'ambiguous_turn'};
    const row=this.db.prepare(`SELECT i.*,o.status AS operation_status,o.response AS operation_response FROM managed_instruction_events i
      JOIN managed_operations o ON i.project_id=o.project_id AND i.request_id=o.id
      WHERE i.project_id=? AND i.session_id=? AND i.thread_id=? AND i.actor_id=? AND i.submission_id=?`)
      .get(projectId,sessionId,threadId,ownerId,submissionId) as Row|undefined;
    if(!row||row.operation_status!=='complete'||!['submit','queue'].includes(String(row.operation))||!row.admission_event_id)
      return {status:'unavailable',reason:'missing_admission'};
    const receipt=decoded<ManagedOperationResponse>(row,'operation_response');
    const result=receipt.body.result;
    if(receipt.httpStatus!==200||!result||typeof result!=='object'||Array.isArray(result)||result.submissionId!==submissionId)
      return {status:'unavailable',reason:'missing_admission'};
    if(row.operation==='submit'){
      if(row.receipt_turn_id!==turnId||row.admission_event_id!==start.id||result.turnId!==turnId||result.disposition!=='started')
        return {status:'unavailable',reason:'ambiguous_turn'};
    }else{
      const queued=this.canonicalManagedEvents(projectId,sessionId,threadId,'agent.submission.queued','submissionId',submissionId);
      if(queued.length!==1||queued[0]!.id!==row.admission_event_id||queued[0]!.seq>=start.seq||row.receipt_turn_id!==null||result.turnId!==null||result.disposition!=='queued')
        return {status:'unavailable',reason:'ambiguous_turn'};
      if(this.canonicalManagedEvents(projectId,sessionId,threadId,'agent.submission.queueCancelled','submissionId',submissionId).length||
        this.canonicalManagedEvents(projectId,sessionId,threadId,'agent.submission.uncertain','submissionId',submissionId).length)
        return {status:'unavailable',reason:'ambiguous_turn'};
    }
    const prepared=this.preparedManagedInstruction(projectId,String(row.request_id));
    if(!prepared)return {status:'unavailable',reason:'missing_admission'};
    try{verifyCanonicalSelection(projectId,prepared.selection,surfaceId=>this.getSurface(projectId,surfaceId));}
    catch{return {status:'unavailable',reason:'stale_selection'};}
    return {status:'verified',originalInstruction:prepared.originalInstruction,selection:prepared.selection,requestId:prepared.requestId,
      submissionId,sourceEventId:prepared.sourceEventId,turnId};
  }
  uncertainManagedOperation(projectId:string,requestId:string):void {
    this.write(()=>{this.db.prepare("UPDATE managed_operations SET status='uncertain' WHERE project_id=? AND id=? AND status='pending'").run(projectId,requestId);});
  }

  getView(projectId:string,subjectId:string): ProjectView {
    const role=this.requireRole(projectId,subjectId,['owner','collaborator','viewer']);
    const project=this.getProject(projectId);
    const surfaces=(this.db.prepare('SELECT data FROM surfaces WHERE project_id=? ORDER BY id').all(projectId) as Row[]).map(r=>decoded<Surface>(r));
    const requirements=(this.db.prepare('SELECT data FROM requirements WHERE project_id=? ORDER BY rowid').all(projectId) as Row[]).map(r=>decoded<Requirement>(r));
    const sessions=(this.db.prepare('SELECT data FROM sessions WHERE project_id=? ORDER BY rowid').all(projectId) as Row[]).map(r=>decoded<ManagedSession>(r));
    const events=(this.db.prepare('SELECT * FROM events WHERE project_id=? ORDER BY seq DESC LIMIT 100').all(projectId) as Row[]).reverse().map(r=>this.eventFromRow(r));
    return {project,role,surfaces,requirements,sessions,events,latestSeq:this.latestSeq(projectId)};
  }
}
