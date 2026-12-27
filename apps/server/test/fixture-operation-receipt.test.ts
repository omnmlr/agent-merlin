import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { mkdtemp,mkdir,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { CoreStore } from '../src/store.ts';
import { createCoreServer } from '../src/server.ts';
import { createFixtureAuthenticator } from '../src/auth.ts';
import { makeCounterFixture } from '../src/fixtures.ts';
import { fingerprint,jsonObject } from '../src/validation.ts';
import type { Event,Authenticator } from '../src/types.ts';
import type { FixtureDecisionBinding,FixtureOperationKind } from '../src/fixture-operation-receipt.ts';
import type { ManagedAgentsConfig } from '../src/managed-agents.ts';

const uuid=()=>randomUUID(),ownerId='fixture-owner',collabId='fixture-collaborator',viewerId='fixture-viewer',otherId='fixture-other';
const ownerToken='owner-fixture-'+uuid(),collabToken='collab-fixture-'+uuid(),viewerToken='viewer-fixture-'+uuid(),otherToken='other-fixture-'+uuid();
const auth=createFixtureAuthenticator([{id:ownerId,token:ownerToken,canCreateProject:true},{id:collabId,token:collabToken},{id:viewerId,token:viewerToken},{id:otherId,token:otherToken,canCreateProject:true}]);
const hash=(body:unknown)=>fingerprint(jsonObject(body));
function binding(expectedProjectRevision:number,expectedThreadId:string|null,jobId=uuid()):FixtureDecisionBinding{return {expectedProjectRevision,expectedThreadId,jobId,decisionFingerprint:hash({jobId,expectedProjectRevision,expectedThreadId})};}
function lookup(prefix:string,kind:FixtureOperationKind,requestId:string,body:unknown,fixtureBinding?:FixtureDecisionBinding,overrides?:{fingerprint?:string;decisionFingerprint?:string;jobId?:string}){
  const q=new URLSearchParams({kind,fingerprint:overrides?.fingerprint??hash(body)});
  if(fixtureBinding){q.set('jobId',overrides?.jobId??fixtureBinding.jobId);q.set('decisionFingerprint',overrides?.decisionFingerprint??fixtureBinding.decisionFingerprint);}
  return prefix+'/operations/'+requestId+'?'+q.toString();
}
async function until<T>(fn:()=>Promise<T>,predicate:(x:T)=>boolean,timeout=4000):Promise<T>{const end=Date.now()+timeout;for(;;){const v=await fn();if(predicate(v))return v;if(Date.now()>end)throw Error('Timed out waiting for local synthetic evidence');await new Promise(r=>setTimeout(r,15));}}
async function network(core:ReturnType<typeof createCoreServer>){
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const address=core.server.address();assert(address&&typeof address==='object');const base='http://127.0.0.1:'+address.port;
  async function req(path:string,body?:unknown,credential:string|null=ownerToken){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(credential?{authorization:'Bearer '+credential}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(6000)});return {status:r.status,data:await r.json() as any,cache:r.headers.get('cache-control')};}
  /** Destroy the actual client socket immediately after an observed committed
   * event and before HTTP delivery. Core can finish its own durable operation;
   * the test has deliberately received no successful mutation response. */
  async function loseResponse(path:string,body:unknown,store:CoreStore,predicate:(e:Event)=>boolean){
    const bytes=JSON.stringify(body);let seen=false;let unsubscribe=()=>{};
    await new Promise<void>((resolve,reject)=>{
      const request=httpRequest(base+path,{method:'POST',headers:{authorization:'Bearer '+ownerToken,'content-type':'application/json','content-length':Buffer.byteLength(bytes)}},r=>{r.resume();reject(new Error('Mutation response was unexpectedly delivered'));});
      const timer=setTimeout(()=>{request.destroy();reject(new Error('Lost-response fixture never committed'));},3500);
      unsubscribe=store.subscribe(e=>{if(!seen&&predicate(e)){seen=true;request.destroy(new Error('Synthetic client connection deliberately lost'));}});
      request.on('error',err=>{clearTimeout(timer);if(seen)resolve();else reject(err);});
      request.end(bytes);
    }).finally(unsubscribe);
    assert(seen,'Local durable event must precede synthetic client loss');
  }
  return {base,req,loseResponse};
}
async function setup(t:TestContext,opts:{timeout?:number;auth?:Authenticator}={}){
  const tmp=await mkdtemp(join(tmpdir(),'merlin-operation-receipt-')),db=join(tmp,'state.sqlite'),workspaceRoot=join(tmp,'workspace'),stateDirectory=join(tmp,'private-state');
  await mkdir(workspaceRoot,{mode:0o700});const first=new CoreStore(db),project=first.createProject('Synthetic decision authority',ownerId),foreign=first.createProject('Other owned fixture',otherId),second=first.createProject('Same owner separate fixture',ownerId);
  first.setMember(project.id,ownerId,collabId,'collaborator');first.setMember(project.id,ownerId,viewerId,'viewer');first.putSurface(project.id,makeCounterFixture(project.id));
  const fake=fileURLToPath(new URL('../../../packages/agent-adapters/test/fixtures/fake-codex.mjs',import.meta.url)),tracePath=join(stateDirectory,'synthetic-trace.jsonl');
  const managedAgents:ManagedAgentsConfig={mode:'fixture',stateDirectory,workers:[{projectId:project.id,workerId:'fixture-worker',workspaceRoot,command:process.execPath,args:[fake],fixtureEnv:{FIXTURE_STATE_PATH:join(stateDirectory,'synthetic-provider.json'),FIXTURE_TRACE_PATH:tracePath},requestTimeoutMs:opts.timeout??1200,approvalTimeoutMs:2000}]};
  const open=async(store:CoreStore,managed=true)=>{const core=createCoreServer({store,auth:opts.auth??auth,...(managed?{managedAgents}:{})});const x=await network(core);return {...x,store,core,close:async()=>{await core.stop();store.close();}};};
  let current=await open(first),closed=false;t.after(async()=>{if(!closed)await current.close();await rm(tmp,{recursive:true,force:true});});
  const prefix='/api/projects/'+project.id,trace=async()=>{const raw=await readFile(tracePath,'utf8').catch(()=>null);return raw?raw.trim().split('\n').filter(Boolean).map(x=>JSON.parse(x) as any):[];};
  const projectRevision=async()=>((await current.req(prefix)).data.project.revision as number);
  async function session(){const fixtureBinding=binding(await projectRevision(),null),body={requestId:uuid(),workerId:'fixture-worker',fixtureBinding};const r=await current.req(prefix+'/agents',body);assert.equal(r.status,201,JSON.stringify(r.data));return {sid:r.data.agent.sessionId as string,thread:r.data.agent.threadId as string,route:prefix+'/agents/'+r.data.agent.sessionId,body,opened:r.data};}
  async function restart(managed=false){await current.close();closed=true;current=await open(new CoreStore(db),managed);closed=false;return current;}
  return {db,project,foreign,second,prefix,current:()=>current,trace,projectRevision,session,restart};
}

test('actual lost HTTP action response is recovered only by exact owner-private historical GET; atomic revision and decision binding across restart',async(t)=>{
  const h=await setup(t);let x=h.current();const staleRevision=await h.projectRevision();
  // A different surface changes the project revision but not the counter.
  x.store.putSurface(h.project.id,makeCounterFixture(h.project.id,'other-counter'));
  const stale={id:uuid(),projectId:h.project.id,surfaceId:'local-counter',actionId:'fixture.increment',expectedRevision:0,input:{amount:5},fixtureBinding:binding(staleRevision,null)};
  assert.equal((await x.req(h.prefix+'/actions',stale)).status,409);
  assert.equal((await x.req(lookup(h.prefix,'action',stale.id,stale,stale.fixtureBinding))).data.status,'unknown');
  assert.equal(x.store.getSurface(h.project.id,'local-counter').state.count,0);
  const fixtureBinding=binding(await h.projectRevision(),null),body={id:uuid(),projectId:h.project.id,surfaceId:'local-counter',actionId:'fixture.increment',expectedRevision:0,input:{amount:7},fixtureBinding};
  assert.equal((await x.req(h.prefix+'/actions',body,collabToken)).status,403);
  await x.loseResponse(h.prefix+'/actions',body,x.store,e=>e.type==='surface.updated'&&e.payload.requestId===body.id);
  const path=lookup(h.prefix,'action',body.id,body,fixtureBinding),receipt=await x.req(path);
  assert.equal(receipt.status,200);assert.equal(receipt.cache,'no-store');assert.equal(receipt.data.status,'complete');assert.equal(receipt.data.outcome,'applied');assert.equal(receipt.data.historical,true);
  assert.equal(receipt.data.receipt.surface.state.count,7);assert.equal(receipt.data.receipt.surface.revision,1);assert.equal(receipt.data.receipt.replayed,false);
  assert.equal(receipt.data.binding.fixtureBinding.expectedProjectRevision,fixtureBinding.expectedProjectRevision);assert.equal(receipt.data.binding.fixtureBinding.jobId,fixtureBinding.jobId);assert.equal(receipt.data.binding.surfaceId,'local-counter');assert(!('input' in receipt.data.binding));
  const wrongPaths=[lookup(h.prefix,'managed',body.id,body,fixtureBinding),lookup(h.prefix,'action',body.id,body,fixtureBinding,{fingerprint:'0'.repeat(64)}),lookup(h.prefix,'action',body.id,body,fixtureBinding,{jobId:'wrong-job'}),lookup(h.prefix,'action',body.id,body,fixtureBinding,{decisionFingerprint:'1'.repeat(64)}),lookup(h.prefix,'action',body.id,body),lookup('/api/projects/'+h.second.id,'action',body.id,body,fixtureBinding)];
  for(const bad of wrongPaths){const r=await x.req(bad);assert.deepEqual(r.data,{status:'unknown',kind:bad.includes('kind=managed')?'managed':'action',requestId:body.id});}
  assert.equal((await x.req(path,undefined,viewerToken)).status,403);assert.equal((await x.req(path,undefined,collabToken)).status,403);assert.equal((await x.req(path,undefined,otherToken)).status,404);assert.equal((await x.req(path,undefined,null)).status,401);
  assert.equal((await x.req(path+'&fingerprint='+'0'.repeat(64))).status,400);
  assert.equal((await x.req(path,{})).status,404);
  // Another, independent fixture action changes live state. Read returns the
  // original immutable action receipt, not the latest counter value.
  const second={id:uuid(),projectId:h.project.id,surfaceId:'local-counter',actionId:'fixture.increment',expectedRevision:1,input:{amount:2}};
  const live=await x.req(h.prefix+'/actions',second,collabToken);assert.equal(live.status,200);assert.equal(live.data.surface.state.count,9);
  assert.equal((await x.req(lookup(h.prefix,'action',second.id,second))).data.status,'unknown'); // different actor, even current owner
  assert.deepEqual((await x.req(path)).data,receipt.data);
  const replay=await x.req(h.prefix+'/actions',body);assert.equal(replay.status,200);assert.equal(replay.data.replayed,true);assert.equal(replay.data.surface.state.count,7);
  assert.equal(x.store.getSurface(h.project.id,'local-counter').state.count,9);
  x=await h.restart();assert.deepEqual((await x.req(path)).data,receipt.data);assert.equal(x.store.getSurface(h.project.id,'local-counter').state.count,9);
  assert.equal((await x.req(h.prefix+'/events?after=0')).data.events.filter((e:any)=>e.payload.requestId===body.id).length,1);
  const database=new DatabaseSync(h.db),row=database.prepare('SELECT receipt FROM action_receipts WHERE project_id=? AND id=?').get(h.project.id,body.id)!;
  const corrupt=JSON.parse(String(row.receipt));corrupt.result.count=999;database.prepare('UPDATE action_receipts SET receipt=? WHERE project_id=? AND id=?').run(JSON.stringify(corrupt),h.project.id,body.id);database.close();
  assert.deepEqual((await x.req(path)).data,{status:'unknown',kind:'action',requestId:body.id});
});

test('real synthetic managed admission after lost HTTP response, exact stale project/thread/turn rejection and historical no-dispatch lookup after restart',async(t)=>{
  const h=await setup(t);let x=h.current();const s=await h.session();
  const openPath=lookup(h.prefix,'managed',s.body.requestId,s.body,s.body.fixtureBinding),opened=await x.req(openPath);
  assert.equal(opened.data.status,'complete');assert.equal(opened.data.outcome,'accepted');assert.equal(opened.data.receipt.body.agent.sessionId,s.sid);assert.equal(opened.data.binding.fixtureBinding.expectedThreadId,null);
  // A definitive known pre-effect rejected complete receipt is historical too.
  const duplicateOpenBinding=binding(await h.projectRevision(),null),duplicateOpen={requestId:uuid(),workerId:'fixture-worker',fixtureBinding:duplicateOpenBinding};
  const refused=await x.req(h.prefix+'/agents',duplicateOpen);assert.equal(refused.status,409);assert.equal(refused.data.error.code,'managed_workspace_claimed');
  const rejection=await x.req(lookup(h.prefix,'managed',duplicateOpen.requestId,duplicateOpen,duplicateOpenBinding));assert.equal(rejection.data.status,'complete');assert.equal(rejection.data.outcome,'rejected');assert.deepEqual(rejection.data.receipt.body,refused.data);
  const wrongThread={requestId:uuid(),prompt:'synthetic no effect',selection:null,fixtureBinding:binding(await h.projectRevision(),'other-thread')};
  assert.equal((await x.req(s.route+'/submit',wrongThread)).status,409);
  const stale={requestId:uuid(),prompt:'synthetic stale',selection:null,fixtureBinding:binding(await h.projectRevision(),s.thread)};
  x.store.putSurface(h.project.id,makeCounterFixture(h.project.id,'separate-revision'));
  assert.equal((await x.req(s.route+'/submit',stale)).status,409);
  assert.equal((await h.trace()).filter(v=>v.method==='turn/start').length,0);
  assert.equal((await x.req(lookup(h.prefix,'managed',stale.requestId,stale,stale.fixtureBinding))).data.status,'unknown');
  const fixtureBinding=binding(await h.projectRevision(),s.thread),body={requestId:uuid(),prompt:'hold',selection:null,fixtureBinding};
  await x.loseResponse(s.route+'/submit',body,x.store,e=>e.type==='agent.turn.accepted'&&e.payload.sessionId===s.sid);
  const path=lookup(h.prefix,'managed',body.requestId,body,fixtureBinding);
  const complete=await until(()=>x.req(path),r=>r.data.status==='complete');
  assert.equal(complete.data.outcome,'accepted');assert.equal(complete.data.operation,'submit');assert.equal(complete.data.binding.sessionId,s.sid);assert.equal(complete.data.binding.threadId,s.thread);assert.equal(complete.data.binding.fixtureBinding.jobId,fixtureBinding.jobId);assert(!JSON.stringify(complete.data.binding).includes('prompt'));
  const turn=complete.data.receipt.body.result.turnId;assert.equal(typeof turn,'string');assert.equal(complete.data.receipt.body.result.disposition,'started');
  assert.equal((await h.trace()).filter(v=>v.method==='turn/start').length,1);
  assert.equal((await x.req(lookup(h.prefix,'managed',body.requestId,body,fixtureBinding,{decisionFingerprint:'0'.repeat(64)}))).data.status,'unknown');
  const wrongTurn={requestId:uuid(),expectedTurnId:'wrong-turn',prompt:'synthetic stale',selection:null,fixtureBinding:binding(await h.projectRevision(),s.thread)};
  assert.equal((await x.req(s.route+'/steer',wrongTurn)).status,409);assert.equal((await h.trace()).filter(v=>v.method==='turn/steer').length,0);
  // Explicit bound interrupt acknowledgement remains distinct from actual
  // terminal status; a newly completed state never overwrites old submit.
  const interruptBinding=binding(await h.projectRevision(),s.thread),interrupt={requestId:uuid(),expectedTurnId:turn,fixtureBinding:interruptBinding};
  const sent=await x.req(s.route+'/interrupt',interrupt);assert.equal(sent.status,200,JSON.stringify(sent.data));assert.equal(sent.data.result,'requested');
  const cancel=await x.req(lookup(h.prefix,'managed',interrupt.requestId,interrupt,interruptBinding));assert.equal(cancel.data.status,'complete');assert.equal(cancel.data.outcome,'accepted');assert.equal(cancel.data.receipt.body.result,'requested');assert.equal(cancel.data.binding.expectedTurnId,turn);
  await until(()=>x.req(s.route),r=>r.data.agent.phase==='interrupted');
  assert.deepEqual((await x.req(path)).data,complete.data);
  const traceBefore=await h.trace();assert.equal(traceBefore.filter(v=>v.method==='turn/interrupt').length,1);
  x=await h.restart(false); // no managed supervisor or worker attached
  assert.deepEqual((await x.req(path)).data,complete.data);assert.deepEqual((await x.req(openPath)).data,opened.data);
  assert.equal((await x.req(s.route)).data.agent.connection,'detached');
  assert.equal((await x.req(path,undefined,viewerToken)).status,403);assert.equal((await x.req(path,undefined,otherToken)).status,404);
  assert.equal((await x.req(lookup('/api/projects/'+h.second.id,'managed',body.requestId,body,fixtureBinding))).data.status,'unknown');
  const traceAfter=await h.trace();assert.equal(traceAfter.filter(v=>v.method==='turn/start').length,1);assert.equal(traceAfter.filter(v=>v.method==='turn/interrupt').length,1);assert.equal(traceAfter.filter(v=>v.method==='thread/start').length,1);
  // Even a structurally valid altered historical snapshot fails the bound digest.
  const database=new DatabaseSync(h.db),row=database.prepare('SELECT response FROM managed_operations WHERE project_id=? AND id=?').get(h.project.id,body.requestId)!;
  const corrupt=JSON.parse(String(row.response));corrupt.body.agent.updatedAt='2026-12-27T00:00:00.000Z';database.prepare('UPDATE managed_operations SET response=? WHERE project_id=? AND id=?').run(JSON.stringify(corrupt),h.project.id,body.requestId);database.close();
  assert.deepEqual((await x.req(path)).data,{status:'unknown',kind:'managed',requestId:body.requestId});
});

test('fixture pending/uncertain mutation lookup stays unknown; same request cannot dispatch twice after lost admission',async(t)=>{
  const h=await setup(t,{timeout:700});let x=h.current();const s=await h.session(),fixtureBinding=binding(await h.projectRevision(),s.thread),body={requestId:uuid(),prompt:'timeout',selection:null,fixtureBinding};
  const path=lookup(h.prefix,'managed',body.requestId,body,fixtureBinding),pending=x.req(s.route+'/submit',body);
  const db=new DatabaseSync(h.db);try{
    await until(async()=>db.prepare('SELECT status FROM managed_operations WHERE project_id=? AND id=?').get(h.project.id,body.requestId)?.status,v=>v==='pending');
    assert.deepEqual((await x.req(path)).data,{status:'unknown',kind:'managed',requestId:body.requestId});
    const outcome=await pending;assert.equal(outcome.status,409);assert.equal(db.prepare('SELECT status FROM managed_operations WHERE project_id=? AND id=?').get(h.project.id,body.requestId)?.status,'uncertain');
    assert.deepEqual((await x.req(path)).data,{status:'unknown',kind:'managed',requestId:body.requestId});
    const repeat=await x.req(s.route+'/submit',body);assert.equal(repeat.status,409);assert.equal(repeat.data.error.code,'operation_uncertain');
    assert.equal((await h.trace()).filter(v=>v.method==='turn/start').length,1);
  }finally{db.close();}
  x=await h.restart(false);assert.deepEqual((await x.req(path)).data,{status:'unknown',kind:'managed',requestId:body.requestId});assert.equal((await h.trace()).filter(v=>v.method==='turn/start').length,1);
});


test('exact bound queue and steer keep original turn and submission identity; resume is read back without another reattachment',async(t)=>{
  const h=await setup(t);let x=h.current();const s=await h.session();
  const noSelection={requestId:uuid(),prompt:'synthetic missing selection',fixtureBinding:binding(await h.projectRevision(),s.thread)};
  assert.equal((await x.req(s.route+'/submit',noSelection)).status,400);
  const submit={requestId:uuid(),prompt:'hold',selection:null,fixtureBinding:binding(await h.projectRevision(),s.thread)};
  const started=await x.req(s.route+'/submit',submit);assert.equal(started.status,200,JSON.stringify(started.data));const turn=started.data.result.turnId;
  const queued={requestId:uuid(),expectedTurnId:turn,prompt:'next synthetic fixture turn',selection:null,fixtureBinding:binding(await h.projectRevision(),s.thread)};
  const queueResponse=await x.req(s.route+'/queue',queued);assert.equal(queueResponse.status,200,JSON.stringify(queueResponse.data));
  const queueReceipt=await x.req(lookup(h.prefix,'managed',queued.requestId,queued,queued.fixtureBinding));assert.equal(queueReceipt.data.outcome,'accepted');assert.equal(queueReceipt.data.binding.expectedTurnId,turn);assert.equal(queueReceipt.data.receipt.body.result.disposition,'queued');assert.equal(queueReceipt.data.receipt.body.result.turnId,null);
  const steer={requestId:uuid(),expectedTurnId:turn,prompt:'finish',selection:null,fixtureBinding:binding(await h.projectRevision(),s.thread)};
  const steerResponse=await x.req(s.route+'/steer',steer);assert.equal(steerResponse.status,200,JSON.stringify(steerResponse.data));
  const steerPath=lookup(h.prefix,'managed',steer.requestId,steer,steer.fixtureBinding),steerReceipt=await x.req(steerPath);assert.equal(steerReceipt.data.outcome,'accepted');assert.equal(steerReceipt.data.receipt.body.result.turnId,turn);assert.equal(steerReceipt.data.receipt.body.result.disposition,'steered');
  await until(()=>x.req(s.route),r=>r.data.agent.phase==='completed'&&r.data.agent.lastTurnId!==turn);
  await x.req(s.route+'/detach',{requestId:uuid()});x=await h.restart(true);
  const resume={requestId:uuid(),fixtureBinding:binding(await h.projectRevision(),s.thread)};const resumed=await x.req(s.route+'/resume',resume);assert.equal(resumed.status,200,JSON.stringify(resumed.data));
  const path=lookup(h.prefix,'managed',resume.requestId,resume,resume.fixtureBinding),receipt=await x.req(path);assert.equal(receipt.data.outcome,'accepted');assert.equal(receipt.data.receipt.body.agent.threadId,s.thread);
  assert.deepEqual((await x.req(steerPath)).data,steerReceipt.data);
  assert.deepEqual((await x.req(path)).data,receipt.data);
  const trace=await h.trace();assert.equal(trace.filter(v=>v.method==='turn/start').length,2);assert.equal(trace.filter(v=>v.method==='turn/steer').length,1);assert.equal(trace.filter(v=>v.method==='thread/resume').length,1);
});

test('owner role rechecked on read and external authentication mode cannot bind local fixture decisions or inspect receipts',async(t)=>{
  let downgrade=false;const dynamic:Authenticator={...auth,async authenticate(headers){const p=await auth.authenticate(headers);return p&&p.id===ownerId&&downgrade?{...p,roleCeiling:'viewer'}:p;}};
  const h=await setup(t,{auth:dynamic}),x=h.current(),body={id:uuid(),projectId:h.project.id,surfaceId:'local-counter',actionId:'fixture.inspect',expectedRevision:0,input:{}};
  const r=await x.req(h.prefix+'/actions',body);assert.equal(r.status,200);const path=lookup(h.prefix,'action',body.id,body);
  const legacy=await x.req(path);assert.equal(legacy.data.status,'complete');assert.equal(legacy.data.binding,null);
  downgrade=true;assert.equal((await x.req(path)).status,403);downgrade=false;
  const separate=new CoreStore(':memory:'),scope='external-tenant',actor='external-owner',p=separate.createProject('External synthetic denied',actor,scope);
  const external:Authenticator={mode:'external',authenticate:async()=>({id:actor,authScope:scope,roleCeiling:'owner',canCreateProject:true})};
  const core=createCoreServer({store:separate,auth:external}),net=await network(core);
  try{
    const prefix='/api/projects/'+p.id,fixtureBinding=binding(0,null),action={id:uuid(),projectId:p.id,surfaceId:'local-counter',actionId:'fixture.increment',expectedRevision:0,input:{amount:1},fixtureBinding};
    assert.equal((await net.req(prefix+'/actions',action)).status,403);
    assert.equal((await net.req(lookup(prefix,'action',action.id,action,fixtureBinding))).status,404);
  }finally{await core.stop();separate.close();}
});
