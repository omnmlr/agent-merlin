import { Coordinator, parseAgent, projectActivity } from '@merlin/intelligence';
import type { Catalog, Command, Host, Receipt, SchedulingPolicy } from '@merlin/intelligence';
import type { ManagedAgentManager } from './managed-agents.ts';
import type { WorkerCommand } from './orchestration-state.ts';
import { CoreError, fail } from './errors.ts';
import type { CoreStore } from './store.ts';
import type { ManagedOperationResponse, Principal } from './types.ts';
import { isObject } from './validation.ts';

export interface WorkerAuthorization {
  /** Operator-owned project grant, independent of any browser connection. */
  refresh(signal: AbortSignal): Promise<Principal|null>;
  /** Synchronous revocation/deadline check inside the adapter serializer. */
  current(): boolean;
}

/** Bound external policy latency even if a connector ignores cancellation.
 * A late result cannot authorize an operation after the deadline. */
export async function refreshWorkerGrant(grant:WorkerAuthorization,signal?:AbortSignal) {
  const timer=AbortSignal.timeout(5000);
  const limit=signal?AbortSignal.any([signal,timer]):timer;
  limit.throwIfAborted();
  if(!grant.current())return null;
  let abort!:()=>void;
  const deadline=new Promise<null>(resolve=>{
    abort=()=>resolve(null);
    limit.addEventListener('abort',abort,{once:true});
  });
  try {
    const result=await Promise.race([grant.refresh(limit),deadline]);
    return !limit.aborted&&grant.current()?result:null;
  } finally {limit.removeEventListener('abort',abort);}
}
interface Attachment {
  owner: Principal;
  projectId: string;
  database: string;
  catalog: Catalog;
  scheduling: SchedulingPolicy;
  grant: WorkerAuthorization;
  timeoutMs?: number;
  onOutputReady?: () => void;
}

function receipt(c: WorkerCommand, expected: SchedulingPolicy['mode'], row: ManagedOperationResponse|null): Receipt {
  if (!row) return {status:'unknown'};
  const {body:b,httpStatus}=row;
  const {requestId}=c;
  if (httpStatus===503 && b.status==='unavailable' && b.mode===expected) {
    return {status:'rejected',requestId,code:'unavailable'};
  }
  if (httpStatus>=400 && isObject(b.error) && typeof b.error.code==='string') {
    // Only known pre-effect failures can reach a completed admission.
    const code=httpStatus===403?'denied':httpStatus===409?'stale':'unavailable';
    return {status:'rejected',requestId,code};
  }
  if (httpStatus!==(c.kind==='open'?201:200)) return {status:'unknown'};
  const agent=parseAgent(b.agent,c.projectId);
  if (agent.mode!==expected) return {status:'unknown'};
  const accepted={status:'accepted' as const,requestId,agent};
  if (c.kind==='open'||c.kind==='resume') {
    return b.status==='available' && b.mode===expected ? accepted : {status:'unknown'};
  }
  if (b.operation!==c.kind) return {status:'unknown'};
  if (c.kind==='interrupt') {
    return b.result==='requested' ? {...accepted,turnId:c.expectedTurnId} : {status:'unknown'};
  }
  if (!isObject(b.result) || b.result.disposition!==(c.kind==='steer'?'steered':'started') ||
    typeof b.result.turnId!=='string') return {status:'unknown'};
  return {...accepted,turnId:b.result.turnId};
}

/** Trusted in-process adapter, never exposed as a generic HTTP transport.
 * Neither a POST reply nor a coincidentally matching turn settles an admission. */
export function attachCoordinator(store: CoreStore, manager: ManagedAgentManager, input: Attachment) {
  const {projectId,grant}=input, mode=manager.mode();
  const owner=Object.freeze(structuredClone(input.owner));
  if (mode!==input.scheduling.mode || !grant.current()) throw Error('managed_grant_required');
  const directory=manager.list(projectId,owner);
  if (directory.workers.length!==input.catalog.workers.length ||
    !directory.workers.every(w=>input.catalog.workers.some(v=>v.workerId===w.id))) throw Error('managed_catalog_mismatch');
  function requireOwner(who: Principal|null) {
    if (!grant.current() || !who || who.id!==owner.id || who.authScope!==owner.authScope ||
      (who.roleCeiling!==undefined && who.roleCeiling!=='owner') ||
      store.projectScope(projectId)!==(owner.authScope??null)) fail(403,'scheduler_scope','Current project grant required');
    store.requireRole(projectId,who.id,['owner']);
    return owner;
  }
  async function fresh(signal: AbortSignal) {
    signal.throwIfAborted();
    const who=await refreshWorkerGrant(grant,signal);
    signal.throwIfAborted();
    return requireOwner(who);
  }
  let coordinator:Coordinator;
  function lookup(c:Command,signal:AbortSignal): Receipt {
    signal.throwIfAborted();
    if (c.kind==='action'||c.projectId!==projectId) return {status:'unknown'};
    return receipt(c,mode,store.orchestration.lookup(requireOwner(owner),mode,c));
  }
  const host:Host={
    projectId,actorId:owner.id,
    read(signal) {
      signal.throwIfAborted();
      const view=store.getView(projectId,requireOwner(owner).id);
      const {agents}=manager.list(projectId,owner);
      return {
        project:view.project,cursor:view.latestSeq,
        surfaces:view.surfaces.filter(s=>s.id==='workspace-preview').map(s=>({...s,state:{}})),
        requirements:[],
        managed:store.orchestration.facts(projectId,owner,mode),
        agents:agents.map(a=>{
          const threadTotalTokens=store.orchestration.usage(projectId,owner,mode,a.sessionId);
          const active=projectActivity(parseAgent(a,projectId),view.events);
          return {...active,...(active.activeTurnId ? {reviewIds:manager.reviewIds(projectId,owner,a.sessionId)} : {}),
            ...(threadTotalTokens===undefined?{}:{threadTotalTokens})};
        }),
      };
    },
    lookup,
    async execute(c,signal) {
      const {requestId}=c;
      if (c.kind==='action'||c.projectId!==projectId) return {status:'rejected',requestId,code:'denied'};
      const current=()=>!signal.aborted && grant.current() && coordinator.current(c);
      try {
        await manager.dispatch(owner,{command:c,mode,current},()=>fresh(signal));
      } catch (error) {
        // An absent receipt is uncertain except for precise checks made
        // before Core's admission transaction. Never interpret provider text.
        if (error instanceof CoreError && !store.orchestration.admitted(projectId,requestId)) {
          if (['live_operation_not_authorized','scheduler_scope','unauthenticated','forbidden'].includes(error.code))
            return {status:'rejected',requestId,code:'denied'};
          if (['stale_revision','stale_selection','dispatch_expired','approval_consumed'].includes(error.code))
            return {status:'rejected',requestId,code:'stale'};
        }
      }
      return lookup(c,signal);
    },
  };
  coordinator=new Coordinator({
    projectId,actorId:owner.id,database:input.database,catalog:input.catalog,host,
    scheduling:input.scheduling,timeoutMs:input.timeoutMs,
    subscribe:notice=>store.subscribe(notice),onOutputReady:input.onOutputReady,
    authorize:async ({actorId,command},signal)=>actorId===owner.id && command.projectId===projectId &&
      command.kind!=='action' && !!command.fence && (await fresh(signal)).id===owner.id,
  });
  try {
    const lease=coordinator.lease();
    store.orchestration.enroll(projectId,requireOwner(owner),mode,lease);
    manager.bindApprovalPolicy({
      current:(p,actor,requestId)=>p.projectId===projectId && actor===owner.id && grant.current() &&
        store.orchestration.currentLease(projectId,actor,mode,lease) &&
        coordinator.reviewable({requestId,sessionId:p.sessionId,threadId:p.threadId,
          turnId:p.turnId,approvalId:p.approvalId,projectRevision:store.getProject(projectId).revision}),
      refresh:async()=>requireOwner(await refreshWorkerGrant(grant)).id===owner.id,
    });
  }
  catch (error) { void coordinator.close(); throw error; }
  return coordinator;
}
