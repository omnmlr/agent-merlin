import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, realpath, stat, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { FileSessionStore, openManagedCodex } from '@agent-merlin/agent-adapters';
import type { AgentEvent, ApprovalCommand, ApprovalDecision, ApprovalPreview, CodexAdapter, LiveOpenOptions } from '@agent-merlin/agent-adapters';
import { openFixtureCodex } from '@agent-merlin/agent-adapters/testing';
import { CoreError, fail } from './errors.ts';
import { publicAgentSnapshot } from './managed-events.ts';
import { CoreStore } from './store.ts';
import type { ApprovalContext, InstructionRequest, PreparedInstruction } from './managed-lineage.ts';
import { readExpectedFixturePreview } from './managed-preview-source.ts';
import type { ManagedPreviewLineage } from './preview-contract.ts';
import type { Authenticator, JsonObject, ManagedAgentRecord, ManagedAgentSnapshot, ManagedAgentState, ManagedOperationResponse, Principal } from './types.ts';
import { asObject, fingerprint, id, jsonObject, onlyKeys, str } from './validation.ts';
import { MANAGED_PRE_EFFECT_REJECTIONS,parseFixtureDecisionBinding } from './fixture-operation-receipt.ts';
import type { FixtureDecisionBinding,FixtureManagedAdmission } from './fixture-operation-receipt.ts';
import type { ScopedDispatch } from './orchestration-state.ts';

interface WorkerScope { projectId:string; workerId:string; workspaceRoot:string; requestTimeoutMs?:number; approvalTimeoutMs?:number }
export interface FixtureManagedWorker extends WorkerScope {
  /** Trusted host config only: synthetic subprocess never selected by live mode. */
  command:string; args:string[]; fixtureEnv?:Record<string,string>;
}
export interface LiveManagedWorker extends WorkerScope {
  authorization?:LiveOpenOptions['authorization'];
  workerHome:string; codexHome:string; binary?:string; providerEnv?:Record<string,string>;
}
export type ManagedOperation='open'|'resume'|'submit'|'steer'|'queue'|'interrupt'|'advance'|'cancel-queued'|'detach'|'approval';
export interface LiveOperationAuthorization {
  actorId:string; projectId:string; workerId:string; sessionId:string|null; requestId:string; operation:ManagedOperation;
  /** Hash of exact operation body, no plaintext prompt or command in the policy event. */
  requestFingerprint:string;
  task?: Readonly<{jobId:string;capability?:string;projectRevision:number;generation:number;resource:string;
    expiresAt:number;threadId?:string;previousTurnId?:string|null}>;
  expectedTurnId?:string; approvalId?:string; approvalDigest?:string; decision?:ApprovalDecision;
}
export type ManagedAgentsConfig=
  | {mode:'fixture';stateDirectory:string;workers:readonly FixtureManagedWorker[]}
  | {mode:'live';stateDirectory:string;workers:readonly LiveManagedWorker[];authorizeLiveOperation:(request:Readonly<LiveOperationAuthorization>)=>boolean|Promise<boolean>};

interface Binding { worker:FixtureManagedWorker|LiveManagedWorker; root:string; bindingHash:string;workspaceHash:string }
interface Connection { adapter:CodexAdapter; record:ManagedAgentRecord; lost:boolean; faulted:boolean }
type Reauthorize=()=>Promise<Principal>;
interface ApprovalPolicy {
  current(preview:ApprovalPreview,ownerId:string,requestId:string):boolean;
  refresh():Promise<boolean>;
}
export interface ManagedApprovalPreview extends ApprovalPreview {adapterCanAccept:boolean;context:ApprovalContext}
interface ApprovalGrant extends ApprovalCommand {
  projectId:string;sessionId:string;threadId:string;turnId:string;itemId:string;requestId:string;
  coreDigest:string;reauthorize?:Reauthorize;actor:Principal;denied?:'approval_authorization_revoked'|'approval_context_changed'
}
interface OperationContext {requestId:string;operation:ManagedOperation;body:JsonObject;fingerprint:string;fixtureBinding?:FixtureDecisionBinding;dispatch?:ScopedDispatch}
function sha(value:string):string{return createHash('sha256').update(value).digest('hex');}
function within(root:string,target:string):boolean{
  const rel=relative(root,target);
  return rel===''||!(rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel));
}
function exactPrompt(v:unknown):string{return str(v,'prompt',24_000);}
function exactTurn(v:unknown):string{
  const turn=str(v,'expectedTurnId',180);
  if(/[\x00-\x1f\x7f]/.test(turn))fail(400,'invalid_turn','Invalid expected turn ID');
  return turn;
}
function approvalDigest(v:unknown):string{
  if(typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v))fail(400,'invalid_digest','Approval digest must be exactly 64 lowercase hexadecimal characters');
  return v;
}

function typedAdapterError(error:unknown):CoreError|null{
  // Adapter's turn guard is checked in its own state serializer, not merely in the Core HTTP handler.
  const e=error as {code?:string}|null;
  if(e?.code==='TURN_MISMATCH')return new CoreError(409,'turn_mismatch','The selected turn is no longer active. Refresh the agent state before directing it.');
  if(e?.code==='DISPATCH_EXPIRED')return new CoreError(409,'dispatch_expired','Managed dispatch authorization expired');
  return error instanceof CoreError?error:null;
}

/**
 * A single-process managed-session supervisor. An exclusive state-directory
 * lock prevents a second Core from attaching to the same FileSessionStore;
 * a durable unique workspace binding prevents a different thread becoming its
 * writer. A crash leaves a lock requiring deliberate operator recovery.
 */
export class ManagedAgentManager {
  private readonly core:CoreStore;
  private readonly config:ManagedAgentsConfig;
  private tail:Promise<unknown>=Promise.resolve();
  private closing=false;
  private fixturePreviewCapture=false;
  private stateDirectory:string|null=null;
  private privateStore:FileSessionStore|null=null;
  private lockHandle:FileHandle|null=null;
  private lockToken:string|null=null;
  private readonly connections=new Map<string,Connection>();
  private readonly grants=new Map<string,ApprovalGrant>();
  private approvalPolicy?:ApprovalPolicy;
  constructor(core:CoreStore,auth:Authenticator,config:ManagedAgentsConfig){
    if(config.mode==='fixture'&&auth.mode!=='local-fixture')throw new Error('Managed fixture transport requires local fixture authentication');
    if(config.mode==='live'&&(auth.mode!=='external'||typeof config.authorizeLiveOperation!=='function'))throw new Error('Live managed agents require external authentication and an explicit operator authorization policy');
    if(!isAbsolute(config.stateDirectory))throw new Error('Managed-agent stateDirectory must be an absolute private directory');
    const workers=new Set<string>();
    for(const w of config.workers){
      id(w.projectId,'worker.projectId');id(w.workerId,'worker.workerId');
      if(!isAbsolute(w.workspaceRoot))throw new Error('Managed worker workspace must be an absolute dedicated directory');
      const key=w.projectId+':'+w.workerId;
      if(workers.has(key))throw new Error('Duplicate managed worker binding');
      workers.add(key);
      for(const duration of [w.requestTimeoutMs,w.approvalTimeoutMs])if(duration!==undefined&&(!Number.isSafeInteger(duration)||duration<100||duration>600_000))throw new Error('Managed worker timeout out of bounds');
    }
    this.core=core;this.config=config;
  }
  mode(){return this.config.mode;}
  bindApprovalPolicy(policy:ApprovalPolicy){
    if(this.approvalPolicy)throw Error('approval_policy_already_bound');
    this.approvalPolicy=policy;
  }
  enableFixturePreviewCapture():void{if(this.config.mode!=='fixture')throw new Error('Preview capture is fixture-only');this.fixturePreviewCapture=true;}
  assertPreviewStagingIsolation(root:string):void{
    for(const path of [this.config.stateDirectory,...this.config.workers.map(w=>w.workspaceRoot)])
      if(within(root,resolve(path))||within(resolve(path),root))throw new Error('Preview staging must be separate from worker workspaces and private state');
  }
  private execute<T>(fn:()=>Promise<T>):Promise<T>{
    if(this.closing)return Promise.reject(new CoreError(503,'managed_agent_shutdown','Managed agents are shutting down'));
    const next=this.tail.then(fn);
    this.tail=next.catch(()=>{});
    return next;
  }
  private async lease():Promise<FileSessionStore>{
    if(this.privateStore)return this.privateStore;
    await mkdir(this.config.stateDirectory,{recursive:true,mode:0o700});
    const root=await realpath(this.config.stateDirectory);
    const info=await stat(root);
    if(!info.isDirectory()||(info.mode&0o077)!==0)fail(503,'managed_state_not_private','Managed-agent state storage must be a private directory (0700)');
    // Never create a private session store under the active repository/working directory.
    const cwd=await realpath(process.cwd());
    if(within(cwd,root)||within(root,cwd))fail(503,'managed_state_not_isolated','Managed-agent state directory must be separate from the Core working directory');
    const file=join(root,'.merlin-managed-core.lock');
    let handle:FileHandle;
    try{handle=await open(file,'wx',0o600);}
    catch{fail(409,'managed_writer_locked','Managed-agent state is already locked by another Core or requires explicit crash recovery');}
    const token=randomUUID();
    try{
      await handle.writeFile(JSON.stringify({token,pid:process.pid})+'\n','utf8');await handle.sync();
    }catch(error){await handle.close().catch(()=>{});await unlink(file).catch(()=>{});throw error;}
    try{
      const sessionDir=join(root,'sessions');await mkdir(sessionDir,{recursive:true,mode:0o700});
      const resolved=await realpath(sessionDir),sessionInfo=await stat(resolved);
      if(!within(root,resolved)||resolved===root||!sessionInfo.isDirectory()||(sessionInfo.mode&0o077)!==0)fail(503,'managed_state_not_private','Adapter session storage is not a private child directory');
      this.lockHandle=handle;this.lockToken=token;this.stateDirectory=root;
      this.privateStore=new FileSessionStore(resolved);return this.privateStore;
    }catch(error){await handle.close().catch(()=>{});await unlink(file).catch(()=>{});throw error;}
  }
  private async binding(projectId:string,workerId:string):Promise<Binding>{
    const worker=this.config.workers.find(w=>w.projectId===projectId&&w.workerId===workerId);
    if(!worker)fail(404,'managed_worker_not_found','No operator-configured worker is available for this project');
    let root:string;
    try{root=await realpath(worker.workspaceRoot);if(!(await stat(root)).isDirectory())throw new Error('directory');}
    catch{fail(503,'managed_worker_unavailable','Configured managed worker directory is unavailable');}
    // Qualify topology before touching provider credentials or session state.
    const coreRoot=await realpath(process.cwd());
    if(within(coreRoot,root)||within(root,coreRoot))fail(503,'managed_workspace_not_isolated','Managed worker workspace must be separate from the trusted Core checkout');
    await this.lease();
    if(!this.stateDirectory||within(root,this.stateDirectory)||within(this.stateDirectory,root))fail(503,'managed_workspace_not_isolated','Managed worker workspace must be separate from private session storage');
    return {worker,root,bindingHash:sha(JSON.stringify([this.config.mode,projectId,workerId,root])),workspaceHash:sha(root)};
  }
  private requireOwner(projectId:string,who:Principal):void{
    if(this.core.projectScope(projectId)!==(who.authScope??null))fail(404,'project_not_found','Project not found');
    this.core.requireRole(projectId,who.id,['owner']);
    if(who.roleCeiling!==undefined&&who.roleCeiling!=='owner')fail(403,'forbidden','This role cannot perform the action');
  }
  private async freshOwner(projectId:string,who:Principal,reauthorize?:Reauthorize):Promise<void>{
    this.requireOwner(projectId,who);
    if(!reauthorize&&this.config.mode==='live')fail(403,'live_operation_not_authorized','Live operation needs current authenticated ownership');
    if(reauthorize){
      const current=await reauthorize();
      if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
      this.requireOwner(projectId,current);
    }
  }
  private async authorize(who:Principal,projectId:string,workerId:string,sid:string|null,ctx:OperationContext,extras:Partial<LiveOperationAuthorization>={},reauthorize?:Reauthorize):Promise<void>{
    await this.freshOwner(projectId,who,reauthorize);
    if(this.config.mode==='fixture')return;
    const worker=this.config.workers.find(w=>w.projectId===projectId&&w.workerId===workerId);
    if(!worker||worker.authorization?.confirmed!==true)fail(503,'live_worker_not_authorized','Live worker has not been explicitly configured and authorized');
    const request:LiveOperationAuthorization={actorId:who.id,projectId,workerId,sessionId:sid,requestId:ctx.requestId,operation:ctx.operation,requestFingerprint:ctx.fingerprint,...extras};
    const c=ctx.dispatch?.command;
    if(c?.fence)request.task=Object.freeze({jobId:c.jobId,capability:c.capability,projectRevision:c.projectRevision,
      generation:c.fence.generation,resource:c.fence.resource,expiresAt:c.fence.expiresAt,
      ...(c.kind!=='open'?{threadId:c.threadId}:{}),...(c.kind==='submit'?{previousTurnId:c.previousTurnId}:{})});
    let allowed=false;
    try{allowed=(await this.config.authorizeLiveOperation(Object.freeze(request)))===true;}
    catch{/* fail closed */}
    if(!allowed)fail(403,'live_operation_not_authorized','Operator policy denied this live managed-agent operation');
    await this.freshOwner(projectId,who,reauthorize);
  }
  private operation(operation:ManagedOperation,body:unknown,allowed:readonly string[]):OperationContext{
    const o=asObject(body);onlyKeys(o,['requestId',...allowed,'fixtureBinding']);
    const requestId=id(o.requestId,'requestId'),hasBinding=Object.hasOwn(o,'fixtureBinding');
    if(hasBinding&&(this.config.mode!=='fixture'||!['open','resume','submit','steer','queue','interrupt'].includes(operation)))fail(403,'fixture_binding_disabled','Decision binding is restricted to the supported synthetic fixture controls');
    const fixtureBinding=hasBinding?parseFixtureDecisionBinding(o.fixtureBinding):undefined;
    const normalized=jsonObject(fixtureBinding?{...o,fixtureBinding}:o);
    return {requestId,operation,body:normalized,fingerprint:fingerprint(normalized),fixtureBinding};
  }
  private replayResponse(response:ManagedOperationResponse):ManagedOperationResponse{
    return {...response,body:{...response.body,replayed:true}};
  }
  /** This wraps only operations with already validated scope/authorization.
   * Pending/ambiguous receipts survive a Core restart and cannot submit twice. */
  private async guarded(projectId:string,who:Principal,sid:string|null,ctx:OperationContext,fn:(prepared:PreparedInstruction|null)=>Promise<ManagedOperationResponse>,instruction?:InstructionRequest,fixtureScope?:{workerId:string;expectedTurnId?:string}):Promise<ManagedOperationResponse>{
    let fixture:FixtureManagedAdmission|undefined;
    if(ctx.fixtureBinding){if(!fixtureScope)fail(403,'fixture_binding_scope','Exact managed fixture scope required');fixture={fixtureBinding:ctx.fixtureBinding,...fixtureScope};}
    const earlier=this.core.beginManagedOperation(projectId,who.id,ctx.requestId,ctx.operation,sid,ctx.fingerprint,instruction,fixture,ctx.dispatch);
    if(earlier)return this.replayResponse(earlier);
    try{
      const result=await fn(instruction?this.core.preparedManagedInstruction(projectId,ctx.requestId):null);
      const safe={httpStatus:result.httpStatus,body:jsonObject({...result.body,replayed:false})};
      this.core.completeManagedOperation(projectId,ctx.requestId,safe);
      return safe;
    }catch(error){
      const known=typedAdapterError(error);
      // Known preconditions fail before a provider side effect; the typed
      // turn guard is enforced inside the adapter serializer. Preserve their
      // exact rejection receipt without pretending uncertain outcomes failed.
      if(known&&(MANAGED_PRE_EFFECT_REJECTIONS.includes(known.code)||ctx.dispatch&&known.code==='dispatch_expired')){
        const result={httpStatus:known.status,body:jsonObject({error:{code:known.code,message:known.message},replayed:false})};
        this.core.completeManagedOperation(projectId,ctx.requestId,result);return result;
      }
      this.core.uncertainManagedOperation(projectId,ctx.requestId);
      // Do not expose raw provider exception text, paths, command details or credentials.
      if(known)throw known;
      fail(409,'managed_operation_uncertain','Operation failed or its outcome is unknown. Inspect the agent state; do not blindly repeat it.');
    }
  }
  private state(record:ManagedAgentRecord):ManagedAgentState{
    const connection=this.connections.get(record.snapshot.sessionId);
    const connected=connection&&!connection.lost&&!connection.faulted;
    // A durable phase is evidence of the most recently observed provider state;
    // without an attached connection it is not an assertion the turn still runs.
    return {...record.snapshot,providerVerified:connected?connection.adapter.snapshot().providerVerified:false,
      connection:connected?'attached':connection?'lost':'detached'};
  }
  list(projectId:string,who:Principal){
    this.requireOwner(projectId,who);
    return {enabled:true,mode:this.config.mode,workers:this.config.workers.filter(w=>w.projectId===projectId).map(w=>({id:w.workerId,mode:this.config.mode})),agents:this.core.listManagedAgents(projectId).map(r=>this.state(r))};
  }
  get(projectId:string,who:Principal,sid:string):ManagedAgentState{
    this.requireOwner(projectId,who);
    return this.state(this.core.getManagedAgent(projectId,sid));
  }
  reviewIds(projectId:string,who:Principal,sid:string) {
    const agent=this.get(projectId,who,sid);
    return agent.connection==='attached' ? this.liveConnection(projectId,sid).adapter.pendingReviewIds() : [];
  }
  private liveConnection(projectId:string,sid:string):Connection{
    this.core.getManagedAgent(projectId,sid);
    const c=this.connections.get(sid);
    if(!c||c.lost||c.faulted)fail(409,'managed_agent_detached','Managed agent is not connected. Reattach and reconcile before sending work.');
    return c;
  }
  private async openConnection(projectId:string,who:Principal,binding:Binding,resume?:ManagedAgentRecord,beforeConnect?:()=>boolean):Promise<ManagedOperationResponse>{
    const store=await this.lease();
    const worker=binding.worker;
    let seenCreatedOrResumed=false;
    let sinkFault=false;
    let disconnected=false;
    let connectionVerified=false;
    let openedId:string|undefined=resume?.snapshot.sessionId;
    let sinkTail:Promise<unknown>=Promise.resolve();
    const ingest=async(event:AgentEvent)=>{
      try{
        const sid=id(event.payload.sessionId,'sessionId');
        if(openedId&&openedId!==sid)fail(403,'managed_scope_mismatch','Worker emitted another managed session');
        openedId=sid;
        const privateRecord=await store.load(sid);
        if(!privateRecord||privateRecord.projectId!==projectId||privateRecord.workerId!==worker.workerId||privateRecord.workspaceRoot!==binding.root||privateRecord.mode!==this.config.mode)
          fail(403,'managed_scope_mismatch','Worker record does not belong to configured scope');
        if(event.type==='agent.turn.completed'&&event.source==='agent'&&privateRecord.mode==='live')connectionVerified=true;
        if(event.type==='agent.connection.disconnected'||event.type==='agent.authorization.changed'){
          disconnected=true;connectionVerified=false;
          const attached=this.connections.get(sid);if(attached)attached.lost=true;
        }
        const snapshot=publicAgentSnapshot(privateRecord,connectionVerified);
        const record:ManagedAgentRecord={snapshot,ownerId:who.id,bindingHash:binding.bindingHash,workspaceHash:binding.workspaceHash};
        const committed=this.core.ingestManagedAdapterEvent(record,event);
        if(this.fixturePreviewCapture&&snapshot.mode==='fixture'&&event.source==='agent'&&event.type==='agent.turn.completed'&&
          snapshot.phase==='completed'&&snapshot.lastTurnId===event.payload.turnId&&snapshot.activeTurnId===null&&snapshot.queue.length===0){
          // Adapter awaits this sink before any next turn. Capture the exact
          // terminal bytes' digest now, not after a later user click. Preview
          // is optional: missing/unsafe output disables publication without
          // pretending the completed managed turn itself failed.
          try{this.core.recordManagedPreviewCandidate(projectId,who.id,sid,snapshot.lastTurnId!,committed.id,readExpectedFixturePreview(binding.root));}
          catch{/* no candidate means explicit publication fails closed */}
        }
        if(event.type==='agent.session.created'||event.type==='agent.session.resumed')seenCreatedOrResumed=true;
        const attached=this.connections.get(sid);if(attached)attached.record=record;
      }catch(error){
        sinkFault=true;
        if(openedId){const attached=this.connections.get(openedId);if(attached)attached.faulted=true;}
        throw error; // adapter must stop scheduling more work if event persistence fails.
      }
    };
    const onEvent=(event:AgentEvent):Promise<void>=>{
      const next=sinkTail.then(()=>ingest(event));
      sinkTail=next.catch(()=>{});
      return next;
    };
    const authorizeApproval=async(request:Parameters<NonNullable<LiveOpenOptions['authorizeApproval']>>[0]):Promise<boolean>=>{
      const grant=this.grants.get(request.approvalId);
      if(!grant||grant.actorId!==request.actorId||grant.expectedDigest!==request.expectedDigest||grant.decision!==request.decision||
        grant.projectId!==request.projectId||grant.sessionId!==request.sessionId||grant.threadId!==request.threadId||grant.turnId!==request.turnId||grant.itemId!==request.itemId||
        request.projectId!==projectId||request.actorId!==who.id)return false;
      try{
        if(grant.decision==='accept' && this.core.orchestration.enrolled(projectId) &&
          (await this.approvalPolicy?.refresh())!==true)throw Error('grant_required');
        await this.freshOwner(projectId,grant.actor,grant.reauthorize);
      }catch{grant.denied='approval_authorization_revoked';return false;}
      try{
        const pending=this.approval(projectId,grant.actor,grant.sessionId,grant.approvalId);
        if(pending.digest!==grant.coreDigest||(grant.decision==='accept'&&!pending.canAccept)){
          grant.denied='approval_context_changed';return false;
        }
      }catch{grant.denied='approval_context_changed';return false;}
      this.grants.delete(grant.approvalId); // one exact operation; no session approval.
      return true;
    };
    const common={projectId,workerId:worker.workerId,workspaceRoot:binding.root,store,resumeSessionId:resume?.snapshot.sessionId,onEvent,authorizeApproval,requestTimeoutMs:worker.requestTimeoutMs,approvalTimeoutMs:worker.approvalTimeoutMs,includeAssistantText:false,beforeConnect};
    const result=this.config.mode==='fixture'
      ?await openFixtureCodex({...common,fixture:true,command:(worker as FixtureManagedWorker).command,args:(worker as FixtureManagedWorker).args,fixtureEnv:(worker as FixtureManagedWorker).fixtureEnv})
      :await openManagedCodex({...common,authorization:(worker as LiveManagedWorker).authorization,workerHome:(worker as LiveManagedWorker).workerHome,codexHome:(worker as LiveManagedWorker).codexHome,binary:(worker as LiveManagedWorker).binary,providerEnv:(worker as LiveManagedWorker).providerEnv});
    if(result.status==='unavailable'){
      if(result.threadOutcome==='unknown')fail(409,'managed_operation_uncertain','The worker may have received the thread request');
      return {httpStatus:503,body:{status:'unavailable',mode:result.mode,reason:result.reason,message:'Managed Codex is unavailable; inspect the configured worker. No fixture fallback.'}};
    }
    const adapter=result.adapter;const sid=adapter.snapshot().sessionId;
    await sinkTail;
    if(!seenCreatedOrResumed||sinkFault||disconnected||openedId!==sid){
      await adapter.close().catch(()=>{});
      fail(503,'managed_event_persistence_failed','Managed worker could not be attached with durable observable state');
    }
    const record=this.core.getManagedAgent(projectId,sid);
    this.connections.set(sid,{adapter,record,lost:false,faulted:false});
    return {httpStatus:resume?200:201,body:{status:'available',mode:result.mode,verification:result.verification,agent:jsonObject(this.state(record))}};
  }
  /** The scheduler is an in-process authority. No HTTP payload can create a dispatch fence. */
  dispatch(who:Principal,scope:ScopedDispatch,reauthorize:Reauthorize):Promise<ManagedOperationResponse>{
    const c=structuredClone(scope.command);
    const dispatch={command:c,current:scope.current,mode:scope.mode};
    if(dispatch.mode!==this.config.mode) fail(403,'managed_scope_mismatch','Worker transport mismatch');
    this.core.orchestration.check(who,dispatch);
    const body={requestId:c.requestId};
    if(c.kind==='open')return this.openWorker(c.projectId,who,{...body,workerId:c.workerId},reauthorize,dispatch);
    if(c.kind==='resume')return this.resumeWorker(c.projectId,who,c.sessionId,body,reauthorize,dispatch);
    return this.controlWorker(c.projectId,who,c.sessionId,c.kind,{...body,
      ...(c.kind!=='submit'?{expectedTurnId:c.expectedTurnId}:{}),
      ...(c.kind!=='interrupt'?{prompt:c.prompt,selection:c.selection}:{})},reauthorize,dispatch);
  }
  private gate(who:Principal,ctx:OperationContext,dispatch?:ScopedDispatch){
    if(!dispatch)return undefined;
    ctx.dispatch=dispatch;
    ctx.fingerprint=fingerprint(jsonObject({body:ctx.body,command:dispatch.command}));
    return ()=>{this.core.orchestration.check(who,dispatch);return true;};
  }
  open(projectId:string,who:Principal,raw:unknown,reauthorize?:Reauthorize):Promise<ManagedOperationResponse>{
    return this.openWorker(projectId,who,raw,reauthorize);
  }
  private openWorker(projectId:string,who:Principal,raw:unknown,reauthorize?:Reauthorize,dispatch?:ScopedDispatch):Promise<ManagedOperationResponse>{
    this.requireOwner(projectId,who);
    const ctx=this.operation('open',raw,['workerId']);
    const gate=this.gate(who,ctx,dispatch);
    const workerId=id(ctx.body.workerId,'workerId');
    return this.execute(async()=>{
      const worker=this.config.workers.find(w=>w.projectId===projectId&&w.workerId===workerId);
      if(!worker)fail(404,'managed_worker_not_found','No operator-configured worker is available for this project');
      await this.authorize(who,projectId,workerId,null,ctx,{},reauthorize);
      return this.guarded(projectId,who,null,ctx,async()=>{
        const binding=await this.binding(projectId,workerId);
        if(this.core.findManagedWorkspace(binding.workspaceHash))fail(409,'managed_workspace_claimed','This workspace has an owned managed session. Reattach that session instead.');
        return this.openConnection(projectId,who,binding,undefined,gate);
      },undefined,{workerId});
    });
  }
  resume(projectId:string,who:Principal,sid:string,raw:unknown,reauthorize?:Reauthorize):Promise<ManagedOperationResponse>{
    return this.resumeWorker(projectId,who,sid,raw,reauthorize);
  }
  private resumeWorker(projectId:string,who:Principal,sid:string,raw:unknown,reauthorize?:Reauthorize,dispatch?:ScopedDispatch):Promise<ManagedOperationResponse>{
    this.requireOwner(projectId,who);
    const ctx=this.operation('resume',raw,[]);
    const gate=this.gate(who,ctx,dispatch);
    return this.execute(async()=>{
      const original=this.core.getManagedAgent(projectId,sid);
      if(original.ownerId!==who.id)fail(403,'managed_scope_mismatch','Managed agent owner differs');
      await this.authorize(who,projectId,original.snapshot.workerId,sid,ctx,{},reauthorize);
      return this.guarded(projectId,who,sid,ctx,async()=>{
        const binding=await this.binding(projectId,original.snapshot.workerId);
        if(binding.bindingHash!==original.bindingHash||binding.workspaceHash!==original.workspaceHash||original.snapshot.mode!==this.config.mode)fail(403,'managed_scope_mismatch','Operator worker binding changed; original session will not be attached');
        const attached=this.connections.get(sid);
        if(attached&&!attached.lost&&!attached.faulted)return {httpStatus:200,body:{status:'available',mode:original.snapshot.mode,agent:jsonObject(this.state(this.core.getManagedAgent(projectId,sid)))}};
        if(attached){await attached.adapter.close();this.connections.delete(sid);}
        return this.openConnection(projectId,who,binding,original,gate);
      },undefined,{workerId:original.snapshot.workerId});
    });
  }
  control(projectId:string,who:Principal,sid:string,operation:Exclude<ManagedOperation,'open'|'resume'|'approval'>,raw:unknown,reauthorize?:Reauthorize):Promise<ManagedOperationResponse>{
    return this.controlWorker(projectId,who,sid,operation,raw,reauthorize);
  }
  private controlWorker(projectId:string,who:Principal,sid:string,operation:Exclude<ManagedOperation,'open'|'resume'|'approval'>,raw:unknown,reauthorize?:Reauthorize,dispatch?:ScopedDispatch):Promise<ManagedOperationResponse>{
    this.requireOwner(projectId,who);
    const allowed=operation==='submit'?['prompt','selection']:operation==='steer'||operation==='queue'?['prompt','selection','expectedTurnId']:operation==='interrupt'?['expectedTurnId']:operation==='cancel-queued'?['submissionId']:[];
    const ctx=this.operation(operation,raw,allowed);
    const gate=this.gate(who,ctx,dispatch);
    const prompt=operation==='submit'||operation==='steer'||operation==='queue'?exactPrompt(ctx.body.prompt):undefined;
    const turn=operation==='steer'||operation==='queue'||operation==='interrupt'?exactTurn(ctx.body.expectedTurnId):undefined;
    const submissionId=operation==='cancel-queued'?id(ctx.body.submissionId,'submissionId'):undefined;
    if(prompt!==undefined&&(this.config.mode==='live'||ctx.fixtureBinding)&&!Object.hasOwn(ctx.body,'selection'))fail(400,'selection_required','Send the exact selected object or explicit null');
    const instruction=prompt===undefined?undefined:{originalInstruction:prompt,selection:ctx.body.selection??null,expectedTurnId:turn??null};
    return this.execute(async()=>{
      const original=this.core.getManagedAgent(projectId,sid);
      if(original.ownerId!==who.id)fail(403,'managed_scope_mismatch','Managed agent owner differs');
      await this.authorize(who,projectId,original.snapshot.workerId,sid,ctx,{expectedTurnId:turn},reauthorize);
      return this.guarded(projectId,who,sid,ctx,async prepared=>{
        if(operation==='detach'){
          const c=this.connections.get(sid);
          if(c)await this.detach(c);
          return {httpStatus:200,body:{operation,agent:jsonObject(this.state(this.core.getManagedAgent(projectId,sid)))}};
        }
        const connection=this.liveConnection(projectId,sid);const adapter=connection.adapter;
        let result:unknown;
        if(instruction&&!prepared)fail(500,'managed_instruction_corrupt','Private instruction source is missing');
        if(operation==='submit')result=await adapter.submit(prepared!.providerPrompt,{mode:'start',
          expectedPreviousTurnId:dispatch?.command.previousTurnId,beforeDispatch:gate});
        else if(operation==='steer'||operation==='queue'){
          const options={mode:operation,expectedTurnId:turn!,beforeDispatch:gate} as const;
          result=await adapter.submit(prepared!.providerPrompt,options);
        }
        else if(operation==='interrupt') {
          // Exact expectedTurnId inside the adapter serializer, not merely a racy Core check.
          result=await adapter.interrupt(turn!,gate);
        }
        else if(operation==='advance')result=await adapter.advanceQueue();
        else if(operation==='cancel-queued')result=await adapter.cancelQueued(submissionId!);
        else fail(404,'not_found','Unknown managed agent operation');
        if(connection.faulted)fail(503,'managed_event_persistence_failed','Managed worker event persistence failed; reconnect before sending more work');
        const snapshot=this.core.getManagedAgent(projectId,sid);
        return {httpStatus:200,body:jsonObject({operation,result,agent:this.state(snapshot)})};
      },instruction,{workerId:original.snapshot.workerId,expectedTurnId:turn});
    });
  }
  /** Keep capture and canonical publication in the same manager serializer
   * as control operations. The fixed fixture output is never exposed as an
   * arbitrary path or used after a canceled, unknown or queued-active turn. */
  withCompletedFixturePreview<T>(projectId:string,who:Principal,sid:string,expectedTurnId:string,reauthorize:Reauthorize,
    consume:(input:{bytes:Buffer;lineage:ManagedPreviewLineage;workspaceRoot:string;privateStateRoot:string})=>T):Promise<T>{
    this.requireOwner(projectId,who);
    if(this.config.mode!=='fixture')fail(503,'preview_fixture_only','Only explicitly managed synthetic fixture output can be published in this host');
    return this.execute(async()=>{
      await this.freshOwner(projectId,who,reauthorize);
      const record=this.core.getManagedAgent(projectId,sid);
      if(record.ownerId!==who.id)fail(403,'managed_scope_mismatch','Managed agent owner differs');
      const c=this.liveConnection(projectId,sid),binding=await this.binding(projectId,record.snapshot.workerId);
      if(binding.bindingHash!==record.bindingHash||binding.workspaceHash!==record.workspaceHash||!this.stateDirectory)
        fail(409,'managed_scope_mismatch','Managed worker binding changed');
      await this.freshOwner(projectId,who,reauthorize);
      const check=()=>{
        if(c.lost||c.faulted)fail(409,'preview_turn_not_completed','Managed worker is not attached and quiescent');
        const a=c.adapter.snapshot();
        if(a.mode!=='fixture'||a.sessionId!==sid||a.projectId!==projectId||a.threadId!==record.snapshot.threadId||
          a.phase!=='completed'||a.activeTurnId!==null||a.lastTurnId!==expectedTurnId||a.queue.length!==0)
          fail(409,'preview_turn_not_completed','Only the current completed, quiescent synthetic turn can publish');
        return this.core.managedPreviewEvidence(projectId,who.id,sid,expectedTurnId);
      };
      const lineage=check(),bytes=readExpectedFixturePreview(binding.root),after=check();
      if(fingerprint(jsonObject(lineage))!==fingerprint(jsonObject(after)))fail(409,'preview_lineage_unverified','Managed turn changed during capture');
      this.core.assertManagedPreviewCandidate(projectId,who.id,lineage,bytes);
      // The host callback is synchronous and only stages/commits the pinned
      // bytes; no await permits a different control operation to interleave.
      return consume({bytes,lineage,workspaceRoot:binding.root,privateStateRoot:this.stateDirectory});
    });
  }
  private adapterApproval(projectId:string,who:Principal,sid:string,approvalId:string):ApprovalPreview{
    this.requireOwner(projectId,who);
    const record=this.core.getManagedAgent(projectId,sid);
    if(record.ownerId!==who.id)fail(403,'managed_scope_mismatch','Managed agent owner differs');
    const connection=this.liveConnection(projectId,sid);
    const preview=connection.adapter.getPendingApproval(approvalId);
    const state=connection.adapter.snapshot();
    if(!preview||preview.projectId!==projectId||preview.sessionId!==sid||preview.threadId!==state.threadId||preview.turnId!==state.activeTurnId||state.phase!=='running'||Date.parse(preview.expiresAt)<=Date.now())
      fail(404,'managed_approval_not_found','Active managed approval not found');
    return preview;
  }
  private bindApproval(preview:ApprovalPreview,ownerId:string):ManagedApprovalPreview{
    const context=this.core.managedApprovalContext(preview,ownerId);
    const canAccept=preview.canAccept&&context.status==='verified'&&
      (!this.core.orchestration.enrolled(preview.projectId) ||
        this.approvalPolicy?.current(preview,ownerId,context.requestId)===true);
    // Exact provider digest is kept internal. Browser reviews only a
    // Core-scoped digest that also commits to the immutable private source,
    // current validated selection and effective ability to approve.
    const digest=fingerprint(jsonObject({
      version:'managed-approval-lineage-v1',ownerId,adapterDigest:preview.digest,approvalId:preview.approvalId,
      projectId:preview.projectId,sessionId:preview.sessionId,threadId:preview.threadId,turnId:preview.turnId,
      itemId:preview.itemId,method:preview.method,expiresAt:preview.expiresAt,context,canAccept,adapterCanAccept:preview.canAccept
    }));
    return {...preview,adapterCanAccept:preview.canAccept,digest,canAccept,context};
  }
  approval(projectId:string,who:Principal,sid:string,approvalId:string):ManagedApprovalPreview{
    return this.bindApproval(this.adapterApproval(projectId,who,sid,approvalId),who.id);
  }
  decide(projectId:string,who:Principal,sid:string,approvalId:string,raw:unknown,reauthorize?:Reauthorize):Promise<ManagedOperationResponse>{
    this.requireOwner(projectId,who);
    const ctx=this.operation('approval',raw,['expectedDigest','decision']);
    // Path component is part of idempotency binding, not an interchangeable operation.
    ctx.fingerprint=fingerprint(jsonObject({approvalId,body:ctx.body}));
    const digest=approvalDigest(ctx.body.expectedDigest);
    const decision=ctx.body.decision;
    if(decision!=='accept'&&decision!=='decline'&&decision!=='cancel')fail(400,'invalid_decision','Approval decision must be accept, decline or cancel once');
    return this.execute(async()=>{
      const record=this.core.getManagedAgent(projectId,sid);
      if(record.ownerId!==who.id)fail(403,'managed_scope_mismatch','Managed agent owner differs');
      await this.authorize(who,projectId,record.snapshot.workerId,sid,ctx,{approvalId,approvalDigest:digest,decision},reauthorize);
      return this.guarded(projectId,who,sid,ctx,async()=>{
        const rawPreview=this.adapterApproval(projectId,who,sid,approvalId);
        const preview=this.bindApproval(rawPreview,who.id);
        if(preview.digest!==digest)fail(409,'approval_digest_mismatch','Approval digest does not match the pending operation');
        if(decision==='accept'&&preview.context.status!=='verified')fail(403,'approval_context_unavailable','Original instruction or selection is not uniquely verified for this turn');
        if(decision==='accept'&&!preview.canAccept)fail(403,'approval_not_supported','This operation cannot be accepted by the current adapter');
        const connection=this.liveConnection(projectId,sid);
        const grant:ApprovalGrant={approvalId,expectedDigest:rawPreview.digest,coreDigest:digest,decision,actorId:who.id,projectId,sessionId:sid,threadId:preview.threadId,turnId:preview.turnId,itemId:preview.itemId,requestId:ctx.requestId,actor:who,reauthorize};
        this.grants.set(approvalId,grant);
        try{
          await connection.adapter.decideApproval({approvalId,expectedDigest:rawPreview.digest,decision,actorId:who.id});
        }catch(error){
          if(grant.denied==='approval_authorization_revoked')fail(403,grant.denied,'The current owner authorization is no longer valid');
          if(grant.denied==='approval_context_changed')fail(409,grant.denied,'The approval changed before the worker decision was sent');
          throw error;
        }finally{this.grants.delete(approvalId);}
        if(connection.faulted)fail(503,'managed_event_persistence_failed','Approval outcome could not be recorded');
        return {httpStatus:200,body:{status:'decision-sent',approvalId,decision,agent:jsonObject(this.state(this.core.getManagedAgent(projectId,sid)))}};
      });
    });
  }
  private async detach(connection:Connection):Promise<void>{
    const record=connection.record;
    const sid=record.snapshot.sessionId;await connection.adapter.close();
    const state=await (await this.lease()).load(sid);
    if(!state)fail(503,'managed_session_unavailable','Private managed record is unavailable');
    this.core.recordManagedDetach({...record,snapshot:publicAgentSnapshot(state,false)});
    this.connections.delete(sid);
  }
  async close():Promise<void>{
    if(this.closing)return;
    this.closing=true;
    await this.tail.catch(()=>{});
    this.grants.clear();
    let failed=false;
    for(const connection of this.connections.values())try{await this.detach(connection);}catch{failed=true;await connection.adapter.close().catch(()=>{});}
    this.connections.clear();
    if(this.lockHandle&&this.stateDirectory&&this.lockToken){
      const lock=join(this.stateDirectory,'.merlin-managed-core.lock');
      await this.lockHandle.close().catch(()=>{});
      // If shutdown/reconciliation failed, leave the lease rather than letting
      // another process make an unsafe automatic assumption about the worker.
      if(!failed){
        try{const content=JSON.parse(await readFile(lock,'utf8'));if(content.token===this.lockToken)await unlink(lock);}catch{/* explicit recovery needed */}
      }
    }
    this.privateStore=null;
  }
}
