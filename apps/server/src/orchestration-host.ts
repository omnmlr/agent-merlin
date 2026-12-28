import type { Coordinator, ManagedStatus } from '@merlin/intelligence';
import { attachCoordinator } from './coordinator-port.ts';
import { CoreError, fail } from './errors.ts';
import type { ManagedAgentManager, ManagedAgentsConfig } from './managed-agents.ts';
import { qualifyInstallation, type OrchestrationConfig } from './orchestration-config.ts';
import { interpret, ownerOrder, type WorkerRegistration } from './worker-capabilities.ts';
import { asObject, id, onlyKeys, revision, str } from './validation.ts';
import type { CoreStore } from './store.ts';
import type { Authenticator, Principal } from './types.ts';
import type { WorkspacePreviewHostConfig } from './preview-host.ts';
import type { IntentEvidenceHostConfig } from './intent-evidence-host.ts';
import { ReviewedOutput, type ReviewedOutputHosts } from './reviewed-output.ts';

type Reauthorize=()=>Promise<Principal>;
type Mode='fixture'|'live';
export type WorkspaceStatus=ManagedStatus & {
  enabled:true; contract:'merlin.orchestration/v1'; workers:{workerId:string;capabilities:readonly string[]}[];
  outputPolicy:'manual'|'publish-and-verify';
};

function page(query:URLSearchParams) {
  for(const k of query.keys()) if(!['after','limit'].includes(k) || query.getAll(k).length!==1)
    fail(400,'invalid_query','Use one after cursor and optional limit');
  const after=query.get('after')??'0', limit=query.get('limit')??'32';
  if(!/^(0|[1-9][0-9]{0,15})$/.test(after)||!/^[1-9][0-9]?$/.test(limit)||Number(limit)>64)
    fail(400,'invalid_task_cursor','Expected a task cursor and page size of 1–64');
  return [Number(after),Number(limit)] as const;
}

function deny(error:unknown):never {
  if(error instanceof CoreError)throw error;
  const code=error instanceof Error?error.message:'';
  if(code==='owner_required')fail(403,code,'Current owner approval required');
  if(code==='coordinator_backpressure'||code==='task_budget'||code==='readback_budget')
    fail(429,code,'Workspace admission limit reached');
  if(code==='invalid_task_cursor')fail(400,code,'Use an observed task cursor');
  if(code==='coordinator_unavailable'||code==='task_history_gap')fail(503,code,'Managed workspace unavailable');
  if(['unknown_dependency','unsupported_capability','stale_project','stale_turn','stale_acceptance',
    'approval_used','ambiguous_followup','stale_steer','unverified_review','unowned_resume','grant_expired',
    'conflicting_delivery','no_authoritative_lookup','not_queued','owner_sequence_gap','admission_busy',
    'unauthorized_input','not_cancellable','stale_selection'].includes(code))
    fail(409,code,'Refresh the exact workspace and task before making a new decision');
  if(error instanceof Error && error.name==='ZodError')fail(400,'invalid_order','Invalid managed task fields');
  fail(503,'coordinator_unavailable','Managed workspace unavailable');
}

/** One endpoint per authorized project. Holds no HTTP identity or session token. */
export class OrchestrationHost {
  #store:CoreStore;
  #owner:Principal;
  #projectId:string;
  #mode:Mode;
  #workers:readonly WorkerRegistration[];
  #coordinator:Coordinator;
  #ready?:Promise<void>;
  #failed=false;
  #closed=false;
  #unbind?:()=>void;
  #outputs?:ReviewedOutput;
  constructor(store:CoreStore, auth:Authenticator, manager:ManagedAgentManager, agents:ManagedAgentsConfig,
    config:OrchestrationConfig,preview?:WorkspacePreviewHostConfig,evidence?:IntentEvidenceHostConfig,hosts?:ReviewedOutputHosts) {
    const installation=qualifyInstallation(store.storagePath,auth,agents,config,preview,evidence);
    if(config.reviewedOutputs && !hosts)throw Error('output_hosts_required');
    this.#store=store;
    this.#projectId=config.projectId;
    this.#owner=structuredClone(config.owner);
    this.#workers=structuredClone(config.workers);
    this.#mode=agents.mode;
    this.#coordinator=attachCoordinator(store,manager,{...installation,
      onOutputReady:config.reviewedOutputs?()=>this.#outputs?.wake():undefined,
      projectId:this.#projectId,owner:this.#owner,database:config.database,timeoutMs:30000});
    if(config.reviewedOutputs && hosts)this.#outputs=new ReviewedOutput({...hosts,
      projectId:this.#projectId,owner:this.#owner,store,coordinator:this.#coordinator,grant:installation.grant});
    const publisher=evidence?.projects[0];
    if(publisher){
      const allowed=new Set(publisher.approvedHtmlSha256), worker=publisher.workerId;
      this.#unbind=store.orchestration.bindPublisher((project,owner,lineage,sha256)=>{
        if(this.#closed||project!==this.#projectId||owner!==this.#owner.id||lineage.workerId!==worker||
          !allowed.has(sha256)||!installation.grant.current()||
          !store.orchestration.currentLease(project,owner,this.#mode,this.#coordinator.lease()))return false;
        const admission=store.orchestration.outputSource(project,owner,lineage);
        return this.#coordinator.publishable({...admission,...lineage,projectRevision:store.getProject(project).revision});
      });
    }
  }
  start() {
    if(!this.#closed) this.#ready??=this.#coordinator.start().catch(()=>{this.#failed=true;});
  }
  async close(){
    this.#closed=true;
    this.#unbind?.();
    await Promise.all([this.#outputs?.close(),this.#coordinator.close()]);
  }
  #assert(projectId:string,who:Principal) {
    if(projectId!==this.#projectId || this.#store.projectScope(projectId)!==(who.authScope??null))
      fail(404,'project_not_found','Project not found');
    if(who.id!==this.#owner.id||who.authScope!==this.#owner.authScope||who.roleCeiling!==undefined&&who.roleCeiling!=='owner')
      fail(403,'scheduler_scope','This workspace requires the enrolled owner');
    this.#store.requireRole(projectId,who.id,['owner']);
    if(!this.#ready||this.#closed||this.#failed)fail(503,'coordinator_unavailable','Managed workspace unavailable');
    return true;
  }
  #view(status:ManagedStatus):WorkspaceStatus {
    return {...status,enabled:true,contract:'merlin.orchestration/v1',
      outputPolicy:this.#outputs?'publish-and-verify':'manual',
      workers:this.#workers.map(({workerId,capabilities})=>({workerId,capabilities}))};
  }
  async handle(projectId:string, who:Principal, method:string, segments:string[], raw:unknown,
    query:URLSearchParams,reauthorize:Reauthorize) {
    this.#assert(projectId,who);
    await this.#ready;
    const current=async()=>this.#assert(projectId,await reauthorize());
    const route=segments.join('/');
    if(segments.length>1||query.size && !(route==='changes'&&method==='GET'))
      fail(400,'invalid_query','Invalid managed workspace path or query');
    try{
      await current();
      if(method==='GET' && route==='changes'){
        const data=this.#coordinator.changes(...page(query));
        return {status:200,body:data};
      }
      if(method==='GET' && !route || method==='POST' && route==='interpret'){
        const suggestion=route?interpret(this.#workers,raw):undefined;
        const status=this.#view(await this.#coordinator.status());
        await current();
        return {status:200,body:suggestion?{suggestion,status}:status};
      }
      if(method==='POST' && route==='orders'){
        const envelope=ownerOrder({mode:this.#mode,projectId,actorId:who.id,workers:this.#workers,store:this.#store},raw);
        const {delivery,status}=await this.#coordinator.order(envelope,current);
        await current();
        return {status:delivery==='recorded'?202:200,body:{delivery,status:this.#view(status)}};
      }
      if(method==='POST' && route==='reconcile'){
        const body=asObject(raw);onlyKeys(body,['requestId']);
        const status=await this.#coordinator.reconcile(id(body.requestId,'requestId'),current);
        await current();
        return {status:200,body:this.#view(status)};
      }
      if(method==='POST' && route==='revoke'){
        const body=asObject(raw);
        onlyKeys(body,['requestId','publicationEventId','expectedProjectRevision','revision','manifestSha256']);
        const input={requestId:id(body.requestId,'requestId'),publicationEventId:id(body.publicationEventId,'publicationEventId'),
          expectedProjectRevision:revision(body.expectedProjectRevision),revision:revision(body.revision),
          manifestSha256:str(body.manifestSha256,'manifestSha256',64)};
        await current();
        const result=this.#store.revokeManagedPreview(projectId,who.id,input);
        return {status:200,body:result};
      }
      fail(404,'not_found','Unknown orchestration operation');
    }catch(error){return deny(error);}
  }
}
