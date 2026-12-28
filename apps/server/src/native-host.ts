import { once } from 'node:events';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inspectSchedule, type SchedulingPolicy } from '@merlin/intelligence';
import { createCoreServer } from './server.ts';
import { CoreStore } from './store.ts';
import { qualifyInstallation, type OrchestrationConfig } from './orchestration-config.ts';
import type { LiveOperationAuthorization, ManagedAgentsConfig } from './managed-agents.ts';
import type { WorkerAuthorization } from './coordinator-port.ts';
import type { Authenticator, Principal } from './types.ts';
import { fail } from './errors.ts';
import { asObject, id, jsonObject, onlyKeys, str } from './validation.ts';

type Limits=Omit<SchedulingPolicy,'mode'>;
type Entitlement=NonNullable<OrchestrationConfig['connector']>;
export interface NativePlan {
  version:'merlin.native/v1';
  enabled:true;
  projectId:string;
  ownerId:string;
  authScope:string;
  corePath:string;
  database:string;
  stateDirectory:string;
  workers:readonly {
    workerId:string; resource:string; capabilities:readonly ('website'|'audit')[];
    workspaceRoot:string; workerHome:string; codexHome:string; binary:string;
  }[];
  budget:Limits;
  connector:Entitlement;
}

/** These authorities are provided by the operator in memory. They cannot be
 * loaded from a JSON file, process environment or HTTP request. */
export interface NativeOperator {
  auth: Authenticator & {mode:'external'};
  grant: WorkerAuthorization;
  /** Independently confirm the exact owner's API-key-backed connector, not only the descriptor. */
  confirmEntitlement(scope:Readonly<{projectId:string;ownerId:string;authScope:string;
    policyScope:string;workers:readonly string[];limits:Readonly<Entitlement>}>,signal:AbortSignal):Promise<boolean>;
  authorizeOperation(operation:Readonly<LiveOperationAuthorization>,signal:AbortSignal):Promise<boolean>;
}
export interface NativeHost {
  mode:'live';
  address:{host:'127.0.0.1';port:number};
  stop():Promise<void>;
}
type Unavailable={status:'unavailable';reason:'disabled'|'configuration'|'authorization'|'unavailable';inference:'NOT RUN'};
export type NativePreflight=Unavailable|{status:'configured';mode:'live';workers:number;
  resume:boolean;operator:'required';inference:'NOT RUN'};
function unavailable(reason:Unavailable['reason']):Unavailable {
  return {status:'unavailable',reason,inference:'NOT RUN'};
}

// The diagnostic is fixed at this boundary; never classify an exception by its message.
class OwnerCredentialPolicyError extends Error {}

function parse(raw:unknown):NativePlan {
  const obj=asObject(jsonObject(raw));
  onlyKeys(obj,['version','enabled','projectId','ownerId','authScope','corePath','database','stateDirectory','workers','budget','connector']);
  if(obj.version!=='merlin.native/v1'||obj.enabled!==true||!Array.isArray(obj.workers)||
    obj.workers.length<1||obj.workers.length>16)throw Error('invalid_plan');
  for(const key of ['projectId','ownerId','authScope'])id(obj[key],key);
  for(const key of ['corePath','database','stateDirectory'])str(obj[key],key,512);
  const connector=asObject(obj.connector);
  onlyKeys(connector,['kind','credentialSource','credentialBindingId','explicitlyEnabled','isolatedExecution','accountEntitled','hardLimitEnforced',
    'unitsPerInstruction','maxProviderUnits','expiresAt']);
  // A descriptor can identify the funding policy, never supply a key. Missing
  // or shared credentials cannot silently fall back to Merlin's operator.
  if(connector.credentialSource!=='owner-api-key')throw new OwnerCredentialPolicyError('owner_api_key_required');
  const budget=asObject(obj.budget);
  if('mode' in budget)throw Error('invalid_plan');
  for(const rawWorker of obj.workers){
    const w=asObject(rawWorker);
    onlyKeys(w,['workerId','resource','capabilities','workspaceRoot','workerHome','codexHome','binary']);
    for(const key of ['workspaceRoot','workerHome','codexHome','binary'])str(w[key],key,512);
    if(!Array.isArray(w.capabilities)||!w.capabilities.every(k=>k==='website'||k==='audit')||
      basename(String(w.binary))!=='codex')throw Error('invalid_worker');
  }
  return obj as unknown as NativePlan;
}

function ownerOf(p:NativePlan):Principal {
  return {id:p.ownerId,authScope:p.authScope,roleCeiling:'owner',canCreateProject:false};
}
function matches(p:NativePlan,who:Principal|null) {
  return !!who&&who.id===p.ownerId&&who.authScope===p.authScope&&who.roleCeiling==='owner';
}
function bindings(plan:NativePlan,grant:WorkerAuthorization,authorize:Extract<ManagedAgentsConfig,{mode:'live'}>['authorizeLiveOperation']){
  const {workers,projectId,stateDirectory}=plan;
  const orchestration:OrchestrationConfig={projectId,owner:ownerOf(plan),database:plan.database,grant,
    policy:{...plan.budget,mode:'live'},connector:plan.connector,
    workers:workers.map(({workerId,resource,capabilities})=>({workerId,resource,capabilities}))};
  const managedAgents:ManagedAgentsConfig={mode:'live',stateDirectory,authorizeLiveOperation:authorize,
    workers:workers.map(({workerId,workspaceRoot,workerHome,codexHome,binary})=>({
      workerId,projectId,workspaceRoot,workerHome,codexHome,binary,requestTimeoutMs:8000,approvalTimeoutMs:60000,
      authorization:{confirmed:true,kind:'fly-connector'},
    }))};
  return {managedAgents,orchestration};
}

function existingFile(path:string){
  const stat=lstatSync(path);
  if(realpathSync(path)!==path || !stat.isFile() || stat.uid!==process.getuid?.() || stat.nlink!==1)
    throw Error('invalid_database');
}

/** Read-only check of Core identity and the exact prior journal, if any.
 * Does not construct Core, acquire leases, load a worker profile or spawn a child. */
function inspect(plan:NativePlan) {
  const {managedAgents,orchestration}=bindings(plan,{current:()=>true,refresh:async()=>null},()=>false);
  const placeholder:Authenticator={mode:'external',authenticate:()=>null};
  const installation=qualifyInstallation(plan.corePath,placeholder,managedAgents,orchestration);
  const {binding}=inspectSchedule(installation.scheduling,installation.catalog);
  existingFile(plan.corePath);
  if(existsSync(join(plan.stateDirectory,'.merlin-managed-core.lock')))throw Error('managed_writer_locked');
  const db=new DatabaseSync(plan.corePath,{readOnly:true});
  try {
    const version=db.prepare('PRAGMA user_version').get()?.user_version;
    if(version!==9&&version!==10)throw Error('wrong_core_schema');
    const role=db.prepare(`SELECT m.role FROM projects p JOIN memberships m ON p.id=m.project_id
      WHERE p.id=? AND p.auth_scope=? AND m.subject_id=?`).get(plan.projectId,plan.authScope,plan.ownerId);
    if(role?.role!=='owner')throw Error('wrong_owner');
    const prior=version===10?db.prepare('SELECT * FROM orchestration_projects WHERE project_id=?').get(plan.projectId):undefined;
    if(!prior){
      if(existsSync(plan.database)||db.prepare('SELECT 1 FROM managed_agents WHERE project_id=? LIMIT 1').get(plan.projectId)||
        db.prepare('SELECT 1 FROM managed_operations WHERE project_id=? LIMIT 1').get(plan.projectId)||
        Date.now()+plan.budget.maxDurationMs>plan.connector.expiresAt)throw Error('dedicated_project_required');
      return false;
    }
    existingFile(plan.database);
    const journal=new DatabaseSync(plan.database,{readOnly:true});
    try {
      const item=journal.prepare(`SELECT json_extract(body,'$.schedule.grantId') AS grant_id,
        json_extract(body,'$.schedule.binding') AS binding, json_extract(body,'$.schedule.expiresAt') AS expires_at,
        json_extract(body,'$.schedule.generation') AS generation, json_extract(body,'$.projectId') AS project_id,
        json_extract(body,'$.actorId') AS actor_id FROM intelligence WHERE singleton=1`).get();
      if(!item||item.project_id!==plan.projectId||item.actor_id!==plan.ownerId||prior.owner_id!==plan.ownerId||
        prior.mode!=='live'||prior.grant_id!==item.grant_id||item.binding!==binding||prior.binding!==binding||
        item.expires_at!==prior.expires_at||Number(item.generation)<Number(prior.generation))
        throw Error('inconsistent_grant');
      return true;
    } finally {journal.close();}
  } finally {db.close();}
}

type NativeDiagnostic='disabled'|'owner_api_key_required'|'invalid_plan'|'local_installation_invalid'|'operator_authorization_required';

/** Local CLI diagnostic, not a provider/identity proof. It exposes only a
 * fixed category, never an exception message, storage path or account detail. */
export function diagnoseNativeHost(raw?:unknown):{result:NativePreflight;diagnostic:NativeDiagnostic} {
  if(!raw||asDisabled(raw))return {result:unavailable('disabled'),diagnostic:'disabled'};
  let plan:NativePlan;
  try {plan=parse(raw);}
  catch(error){
    return {result:unavailable('configuration'),diagnostic:error instanceof OwnerCredentialPolicyError
      ?'owner_api_key_required':'invalid_plan'};
  }
  try {
    return {result:{status:'configured',mode:'live',workers:plan.workers.length,resume:inspect(plan),
      operator:'required',inference:'NOT RUN'},diagnostic:'operator_authorization_required'};
  }catch{return {result:unavailable('configuration'),diagnostic:'local_installation_invalid'};}
}
export function preflightNativeHost(raw?:unknown):NativePreflight {
  return diagnoseNativeHost(raw).result;
}
function asDisabled(raw:unknown){return typeof raw==='object'&&raw!==null&&(raw as {enabled?:unknown}).enabled===false;}

async function limited<T>(fn:(signal:AbortSignal)=>Promise<T>):Promise<T>{
  const controller=new AbortController();
  let timer:NodeJS.Timeout|undefined;
  try {
    return await Promise.race([Promise.resolve().then(()=>fn(controller.signal)),new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>{controller.abort();reject(Error('operator_timeout'));},5000);
    })]);
  } finally {clearTimeout(timer);}
}

function ownerTransport(plan:NativePlan,authority:NativeOperator,grant:WorkerAuthorization): Authenticator {
  const source=authority.auth;
  return {
    mode:'external', browserOrigin:source.browserOrigin, reauthorizeStreams:true,
    async authenticate(headers) {
      if(!grant.current())return null;
      const who=await limited(async()=>source.authenticate(headers));
      return matches(plan,who)&&grant.current()?ownerOf(plan):null;
    },
    assertRequest(req,upgrade) {
      source.assertRequest?.(req,upgrade);
      const url=new URL(req.url??'/','http://127.0.0.1');
      if (url.searchParams.has('token')||url.searchParams.has('access_token'))fail(400,'unsafe_auth','Use verified request headers');
      if(upgrade && url.pathname==='/api/live' && url.searchParams.get('projectId')===plan.projectId)return;
      const prefix='/api/projects/'+plan.projectId;
      if(req.method==='GET'&&url.pathname==='/api/whoami')return;
      if(!upgrade && url.pathname.startsWith(prefix+'/')){
        const path=url.pathname.slice(prefix.length);
        if(req.method==='GET'&&(/^\/(?:stream|events|orchestration(?:\/changes)?|agents)$/.test(path)||
          /^\/agents\/[^/]+(?:\/approvals\/[^/]+)?$/.test(path)))return;
        if(req.method==='POST'&&(/^\/orchestration\/(?:interpret|orders|reconcile)$/.test(path)||
          /^\/agents\/[^/]+\/approvals\/[^/]+\/decide$/.test(path)))return;
      }
      fail(404,'not_found','Route unavailable on this dedicated worker host');
    },
  };
}

/** Explicit operator entry point. Choose a loopback port only. The standalone
 * CLI retains its disabled/fixture restriction. No argv/env credential path. */
export async function startNativeHost(raw?:NativePlan,operator?:NativeOperator,options:{port?:number;signal?:AbortSignal}={}):
Promise<Unavailable|{status:'listening';host:NativeHost;inference:'NOT RUN'}>{
  if(!raw||asDisabled(raw))return unavailable('disabled');
  if(!operator||operator.auth?.mode!=='external'||typeof operator.auth.authenticate!=='function'||
    typeof operator.confirmEntitlement!=='function'||typeof operator.authorizeOperation!=='function'||
    typeof operator.grant?.current!=='function'||typeof operator.grant.refresh!=='function')return unavailable('authorization');
  const port=options.port??0;
  if(!Number.isInteger(port)||port!==0&&(port<1024||port>65535))return unavailable('configuration');
  let plan:NativePlan;
  try {plan=parse(raw);inspect(plan);}catch{return unavailable('configuration');}
  let closed=false;
  const current=()=>!closed&&!options.signal?.aborted&&Date.now()<plan.connector.expiresAt&&operator.grant.current()===true;
  const grant:WorkerAuthorization={current,async refresh(signal){
    if(!current()||signal.aborted)return null;
    const who=await limited(s=>operator.grant.refresh(AbortSignal.any([signal,s])));
    return current()&&!signal.aborted&&matches(plan,who)?ownerOf(plan):null;
  }};
  try{
    const proof=Object.freeze({projectId:plan.projectId,ownerId:plan.ownerId,authScope:plan.authScope,
      policyScope:plan.budget.scope,workers:Object.freeze(plan.workers.map(w=>w.workerId)),
      limits:Object.freeze({...plan.connector})});
    if(!current()||!await grant.refresh(new AbortController().signal)||
      await limited(s=>operator.confirmEntitlement(proof,s))!==true||!current())return unavailable('authorization');
  }catch{return unavailable('authorization');}
  const config=bindings(plan,grant,async request=>{
    if(!current()||request.projectId!==plan.projectId||request.actorId!==plan.ownerId||
      !plan.workers.some(w=>w.workerId===request.workerId)||
      request.operation!=='approval'&&!request.task)return false;
    if(request.operation==='approval' && (!request.approvalDigest||!request.approvalId||!request.decision))return false;
    const accepted=await limited(s=>operator.authorizeOperation(request,s));
    return accepted===true&&current();
  });
  let store:CoreStore|undefined, core:ReturnType<typeof createCoreServer>|undefined;
  let closing:Promise<void>|undefined;
  const shutdown=()=>{void stop().catch(()=>{});};
  function stop(){
    if(closing)return closing;
    closed=true;
    options.signal?.removeEventListener('abort',shutdown);
    closing=(async()=>{try{await core?.stop();}finally{store?.close();}})();
    return closing;
  }
  try{
    // Re-evaluate all local bindings after asynchronous policy checks.
    inspect(plan);
    if(!current())return unavailable('authorization');
    store=new CoreStore(plan.corePath);
    const auth=ownerTransport(plan,operator,grant);
    core=createCoreServer({store,auth,...config});
    core.server.listen(port,'127.0.0.1');
    await once(core.server,'listening');
    const address=core.server.address();
    if(!address||typeof address==='string'||!current())throw Error('unavailable');
    options.signal?.addEventListener('abort',shutdown,{once:true});
    return {status:'listening',host:{mode:'live',address:{host:'127.0.0.1',port:address.port},stop},inference:'NOT RUN'};
  }catch{
    await stop().catch(()=>{});
    return unavailable('unavailable');
  }
}
