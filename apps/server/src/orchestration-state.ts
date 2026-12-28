import type { DatabaseSync } from 'node:sqlite';
import type { Command, SchedulerLease, ReviewedPlan } from '@merlin/intelligence';
import { fail } from './errors.ts';
import type { CoreStore } from './store.ts';
import { fingerprint, id, jsonObject, revision } from './validation.ts';
import type { ManagedOperationResponse, Principal, Selection } from './types.ts';

type Row = Record<string, unknown>;
type Mode = 'live' | 'fixture';
export type WorkerCommand = Exclude<Command,{kind:'action'}>;
export interface ScopedDispatch {
  command: WorkerCommand;
  mode: Mode;
  current: () => boolean;
}
const hash = (v:unknown) => fingerprint(jsonObject(v));

/** Companion bindings only. The result continues to live in managed_operations. */
export function initOrchestrationSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS orchestration_projects (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('fixture','live')),
      grant_id TEXT NOT NULL UNIQUE, binding TEXT NOT NULL, generation INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orchestration_admissions (
      project_id TEXT NOT NULL REFERENCES orchestration_projects(project_id) ON DELETE CASCADE,
      request_id TEXT NOT NULL, job_id TEXT NOT NULL, worker_id TEXT NOT NULL,
      generation INTEGER NOT NULL, command_digest TEXT NOT NULL, approval_event_id TEXT, receipt_digest TEXT,
      PRIMARY KEY(project_id,request_id), UNIQUE(project_id,approval_event_id),
      FOREIGN KEY(project_id,request_id) REFERENCES managed_operations(project_id,id) ON DELETE CASCADE
    );
  `);
}

export function approvedReference(store: CoreStore, projectId: string, actorId: string, requirementId: string): ReviewedPlan {
  const {requirement, capture, approvalEventId} = store.approvedIntent(projectId,actorId,requirementId);
  return {requirementId, planHash:String(requirement.spec.planHash), captureId:capture.captureId,
    approvalEventId, surfaceId:capture.selection.surfaceId, objectId:capture.selection.objectId,
    revision:capture.source.pin.revision, manifestSha256:capture.source.pin.sha256,
    selectionDigest:hash(capture.selection)};
}

export class OrchestrationState {
  #db: DatabaseSync;
  #core: CoreStore;
  constructor(db: DatabaseSync, core: CoreStore) { this.#db=db; this.#core=core; }

  #registration(projectId: string) {
    return this.#db.prepare('SELECT * FROM orchestration_projects WHERE project_id=?').get(projectId);
  }
  enrolled(projectId: string) { return !!this.#registration(projectId); }

  admitted(projectId:string, requestId:string) {
    return !!this.#db.prepare('SELECT 1 FROM orchestration_admissions WHERE project_id=? AND request_id=?')
      .get(projectId,requestId);
  }

  usage(projectId:string,who:Principal,mode:Mode,sessionId:string): number|undefined {
    this.#owner(projectId,who,mode);
    // Cumulative per thread, persisted by the adapter and strictly monotone.
    const row=this.#db.prepare(`SELECT e.payload FROM managed_adapter_events m JOIN events e
      ON e.project_id=m.project_id AND e.id=m.event_id WHERE m.project_id=? AND m.session_id=?
      AND e.source='agent' AND e.type='agent.turn.usage' ORDER BY e.seq DESC LIMIT 1`).get(projectId,sessionId);
    if (row) return JSON.parse(String(row.payload)).threadTotalTokens;
  }

  /** One owner lane per project. A fresh journal cannot silently reset limits or adopt a legacy thread. */
  enroll(projectId: string, who: Principal, mode: Mode, lease: SchedulerLease) {
    const {grantId,binding,generation,expiresAt}=lease;
    id(grantId,'grantId'); revision(expiresAt,'deadline'); revision(generation,'generation');
    if(!/^[a-f0-9]{64}$/.test(binding)||!generation) throw Error('Invalid scheduler lease');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#owner(projectId,who,mode);
      const old=this.#registration(projectId);
      if ((old && (old.owner_id!==who.id || old.mode!==mode || old.grant_id!==grantId ||
        old.binding!==binding || old.expires_at!==expiresAt || Number(old.generation)>=generation)) ||
        (!old && (this.#core.listManagedAgents(projectId).length ||
          this.#db.prepare('SELECT 1 FROM managed_operations WHERE project_id=? LIMIT 1').get(projectId)))) {
        fail(409,'scheduler_binding_conflict','Restore the original dedicated project journal and worker bindings');
      }
      this.#db.prepare(`INSERT INTO orchestration_projects VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(project_id) DO UPDATE SET generation=excluded.generation`)
        .run(projectId,who.id,mode,grantId,binding,generation,expiresAt);
      // Only a database that opted into managed orchestration requires the new writer.
      this.#db.exec('PRAGMA user_version=10; COMMIT');
    } catch(error) { this.#db.exec('ROLLBACK'); throw error; }
  }

  #owner(projectId:string,who:Principal,mode:Mode) {
    if(this.#core.projectScope(projectId)!==(who.authScope??null) || (mode==='live')!==!!who.authScope ||
      (who.roleCeiling!==undefined && who.roleCeiling!=='owner'))
      fail(403,'scheduler_scope','Current authorized owner required');
    this.#core.requireRole(projectId,who.id,['owner']);
  }

  /** Repeat immediately before the serialized adapter effect. */
  check(who: Principal, dispatch: ScopedDispatch) {
    const {command:c,mode}=dispatch;
    const f=c.fence;
    this.#owner(c.projectId,who,mode);
    const row=this.#registration(c.projectId);
    if (!dispatch.current() || !f || !row || row.owner_id!==who.id || row.mode!==mode ||
      row.grant_id!==f.grantId || row.binding!==f.binding || row.generation!==f.generation ||
      row.expires_at!==f.expiresAt || (c.kind!=='interrupt' && c.kind!=='resume' && Date.now()>=f.expiresAt))
      fail(409,'dispatch_expired','Current scheduler authorization required');
    if (this.#core.getProject(c.projectId).revision!==c.projectRevision)
      fail(409,'stale_revision','Project changed before managed admission');
    if (c.kind==='open') {
      if (c.workerId!==f.workerId || this.#core.listManagedAgents(c.projectId).some(a => a.snapshot.workerId===c.workerId))
        fail(409,'managed_workspace_claimed','An owned worker must be reattached');
      return;
    }
    const record=this.#core.getManagedAgent(c.projectId,c.sessionId), a=record.snapshot;
    if(record.ownerId!==who.id || a.workerId!==f.workerId || a.threadId!==c.threadId || a.mode!==mode || a.queue.length)
      fail(409,'managed_scope_mismatch','The selected managed session changed');
    if (c.kind==='submit' && (a.lastTurnId!==c.previousTurnId || a.activeTurnId ||
      !['idle','completed','failed','interrupted'].includes(a.phase))) fail(409,'turn_mismatch','Predecessor changed');
    if ((c.kind==='steer'||c.kind==='interrupt') && (a.activeTurnId!==c.expectedTurnId || a.phase!=='running'))
      fail(409,'turn_mismatch','The selected turn changed');
    if (c.review) this.selection(who,dispatch);
  }

  /** The reviewed capture replaces no generic selectableObjects manifest. Only
   * this sealed internal path can resolve the independent measured selection. */
  selection(who: Principal, dispatch: ScopedDispatch): Selection|null {
    const {command:c,mode}=dispatch;
    const ref=c.review;
    if (!ref) return null;
    if(mode!=='fixture' || c.kind!=='submit' || c.selection!==null || c.target?.surfaceId!==ref.surfaceId ||
      c.target.revision!==ref.revision || c.target.objectId!==ref.objectId ||
      hash(approvedReference(this.#core,c.projectId,who.id,ref.requirementId))!==hash(ref))
      fail(409,'stale_selection','Expected the exact independently reviewed capture');
    const {capture}=this.#core.approvedIntent(c.projectId,who.id,ref.requirementId);
    const pin=this.#core.currentIntentPreview(c.projectId,who.id,ref.revision,ref.manifestSha256);
    if(pin.eventId!==capture.source.publicationEventId || pin.lineage.sessionId!==c.sessionId ||
      pin.lineage.threadId!==c.threadId || pin.lineage.turnId!==c.previousTurnId ||
      pin.lineage.workerId!==c.fence?.workerId) fail(409,'stale_selection','Plan belongs to a different output');
    return capture.selection;
  }

  /** Called in Core's existing beginManagedOperation transaction. */
  admit(projectId:string, subjectId:string, requestId:string, operation:string, sessionId:string|null,
    dispatch?: ScopedDispatch): Selection|null {
    if (!dispatch) {
      if (operation!=='approval' && this.enrolled(projectId)) fail(403,'scheduler_required','Use the scoped task interface');
      return null;
    }
    const c=dispatch.command;
    const scope=this.#core.projectScope(projectId);
    const actor:Principal={id:subjectId,canCreateProject:false,...(scope?{authScope:scope}:{})};
    if(projectId!==c.projectId || requestId!==c.requestId || operation!==c.kind ||
      sessionId!==(c.kind==='open'?null:c.sessionId) || !c.fence) fail(409,'managed_scope_mismatch','Command scope changed');
    this.check(actor,dispatch);
    const approval=c.review?.approvalEventId ?? null;
    if (approval && this.#db.prepare('SELECT 1 FROM orchestration_admissions WHERE project_id=? AND approval_event_id=?')
      .get(projectId,approval)) fail(409,'approval_consumed','Approval has already been used');
    this.#db.prepare(`INSERT INTO orchestration_admissions
      (project_id, request_id, job_id, worker_id, generation, command_digest, approval_event_id)
      VALUES(?,?,?,?,?,?,?)`).run(projectId,requestId,c.jobId,c.fence.workerId,c.fence.generation,hash(c),approval);
    return this.selection(actor,dispatch);
  }

  complete(projectId:string, requestId:string, receipt:ManagedOperationResponse) {
    this.#db.prepare(`UPDATE orchestration_admissions SET receipt_digest=?
      WHERE project_id=? AND request_id=? AND receipt_digest IS NULL`).run(hash(receipt),projectId,requestId);
  }

  /** Historical read. No current-turn assumptions and no mutation on missing data. */
  lookup(who:Principal, mode:Mode, c:WorkerCommand): ManagedOperationResponse|null {
    this.#owner(c.projectId,who,mode);
    const row=this.#db.prepare(`SELECT o.response, a.receipt_digest, a.command_digest, a.job_id,
      a.generation, p.grant_id, p.binding, p.mode FROM managed_operations o
      JOIN orchestration_admissions a ON a.project_id=o.project_id AND a.request_id=o.id
      JOIN orchestration_projects p ON p.project_id=o.project_id AND p.owner_id=o.subject_id
      WHERE o.project_id=? AND o.id=? AND o.subject_id=? AND o.operation=? AND o.session_id IS ?
      AND o.status='complete'`).get(c.projectId,c.requestId,who.id,c.kind,c.kind==='open'?null:c.sessionId) as Row|undefined;
    if(!row || !c.fence || row.mode!==mode || row.grant_id!==c.fence.grantId || row.binding!==c.fence.binding ||
      row.generation!==c.fence.generation || row.job_id!==c.jobId || row.command_digest!==hash(c)) return null;
    const response=JSON.parse(String(row.response)) as ManagedOperationResponse;
    return hash(response)===row.receipt_digest ? response : null;
  }
}
