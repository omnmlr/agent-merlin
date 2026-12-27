import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp,mkdir,rm,chmod,stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { CoreStore } from '../src/store.ts';
import { createCoreServer } from '../src/server.ts';
import { createFixtureAuthenticator } from '../src/auth.ts';
import { makeCounterFixture } from '../src/fixtures.ts';
import { FixtureIntelligenceHost } from '../src/intelligence-fixture-host.ts';
import { CoreError } from '../src/errors.ts';
import type { Authenticator } from '../src/types.ts';

const owner={id:'director',token:randomUUID(),canCreateProject:true},viewer={id:'viewer',token:randomUUID()},collaborator={id:'collaborator',token:randomUUID()},other={id:'other-owner',token:randomUUID(),canCreateProject:true};
const fixtureAuth=createFixtureAuthenticator([owner,viewer,collaborator,other]);
const input=(seq:number,direction:Record<string,unknown>,id='private-input-'+seq)=>({id,seq,direction});
async function lab(t:TestContext,{auth=fixtureAuth,enabled=true}:{auth?:Authenticator;enabled?:boolean}={}){
  const root=await mkdtemp(join(tmpdir(),'merlin-private-intelligence-')),stateDirectory=join(root,'private'),database=join(root,'core.sqlite');
  await mkdir(stateDirectory,{mode:0o700});
  let store=new CoreStore(database),core:ReturnType<typeof createCoreServer>,base='',closed=false;
  const projectId=store.createProject('Dedicated synthetic counter',owner.id).id,otherProject=store.createProject('Another synthetic project',owner.id).id,foreign=store.createProject('Another owner',other.id).id;
  store.putSurface(projectId,makeCounterFixture(projectId));
  store.putSurface(otherProject,makeCounterFixture(otherProject));
  store.putSurface(foreign,makeCounterFixture(foreign));
  store.setMember(projectId,owner.id,viewer.id,'viewer');store.setMember(projectId,owner.id,collaborator.id,'collaborator');
  const config={mode:'fixture' as const,projectId,ownerId:owner.id,stateDirectory};
  const prefix='/api/projects/'+projectId,path=prefix+'/intelligence';
  const open=async(active:boolean)=>{core=createCoreServer({auth,store,...(active?{intelligenceFixture:config}:{})});core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const address=core.server.address();assert(address&&typeof address==='object');base='http://127.0.0.1:'+address.port;closed=false;};
  const close=async()=>{if(closed)return;closed=true;await core.stop();store.close();};
  await open(enabled);
  t.after(async()=>{await close();await rm(root,{recursive:true,force:true});});
  const req=async(suffix='',body?:unknown,token=owner.token,absolute=false,origin?:string)=>{
    const r=await fetch(base+(absolute?suffix:path+suffix),{redirect:'error',method:body===undefined?'GET':'POST',signal:AbortSignal.timeout(9000),
      headers:{authorization:'Bearer '+token,...(body!==undefined?{'content-type':'application/json'}:{}),...(origin?{origin}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:r.status,data:await r.json() as any,cache:r.headers.get('cache-control')};
  };
  const good=async(suffix='',body?:unknown)=>{const r=await req(suffix,body);assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.cache,'no-store');return r.data;};
  return {root,stateDirectory,config,projectId,otherProject,foreign,path,prefix,req,good,store:()=>store,core:()=>core,counter:()=>store.getSurface(projectId,'local-counter'),
    async restart(active=true){await close();store=new CoreStore(database);await open(active);}};
}

test('owner-only actual HTTP fixture direction, explicit bounded step, current verified observation and durable exact idempotence',async t=>{
  const l=await lab(t);
  const status=await l.good();assert.equal(status.mode,'fixture');assert.equal(status.nextSeq,1);assert.deepEqual(status.counter,{count:0,label:'Counter'});assert.equal(status.stepRequestId,null);
  const direction=input(1,{kind:'increment',amount:4,expectedCount:0});
  const queued=await l.good('/input',direction);assert.equal(queued.delivery,'recorded');assert.equal(queued.briefing.commitments[0].phase,'queued');assert.match(queued.stepRequestId,/^[a-f0-9]{64}$/);assert.equal(l.counter().state.count,0);
  assert.equal((await l.good()).stepRequestId,queued.stepRequestId); // status never runs it
  const applied=await l.good('/step',{requestId:queued.stepRequestId});assert.equal(applied.briefing.commitments[0].phase,'verified',JSON.stringify(applied));assert.equal(applied.briefing.commitments[0].evidence.verdict,'passed');
  assert.equal(applied.counter.count,4);assert.equal(l.counter().state.count,4);assert.equal(applied.stepRequestId,null);
  assert.equal((await l.req('/step',{requestId:queued.stepRequestId})).status,409);
  const duplicate=await l.good('/input',direction);assert.equal(duplicate.delivery,'stale-or-replay');assert.equal(duplicate.nextSeq,2);assert.equal(duplicate.briefing.commitments.length,1);
  assert.equal((await l.req('/input',input(1,{kind:'increment',amount:5,expectedCount:0}))).status,409);
  const canonical=l.store().getEvents(l.projectId,0,500).events;const appliedEvents=canonical.filter(e=>e.type==='surface.updated'&&e.payload.requestId===queued.stepRequestId);
  assert.equal(appliedEvents.length,1);assert.equal(appliedEvents[0]!.source,'system');assert(!JSON.stringify(canonical).includes('private-input-1'));
  await l.restart();const restarted=await l.good();assert.equal(restarted.nextSeq,2);assert.equal(restarted.briefing.commitments[0].phase,'verified');assert.equal(restarted.counter.count,4);
  assert.equal((await l.good('/input',direction)).delivery,'stale-or-replay');
  assert.equal((await l.req('/step',{requestId:queued.stepRequestId})).status,409);assert.equal(l.counter().revision,1);
  for(const file of ['intelligence.sqlite','intelligence-writer.sqlite'])assert.equal((await stat(join(l.stateDirectory,file))).mode&0o077,0);
});

test('explicit deterministic choice, no effect from suggestion or stop/resume, stale choice and mismatched step denied',async t=>{
  const l=await lab(t);
  const proposal=await l.good('/input',input(1,{kind:'propose-label'}));assert.equal(proposal.briefing.next.kind,'ask');assert.deepEqual(proposal.choice.options,[{choice:0,label:'Counter A'},{choice:1,label:'Counter B'}]);assert.equal(proposal.stepRequestId,null);assert.equal(l.counter().state.label,'Counter');
  assert.equal((await l.req('/input',input(2,{kind:'choose',questionId:'wrong-choice',choice:1}))).status,409);
  const chosen=await l.good('/input',input(2,{kind:'choose',questionId:proposal.choice.questionId,choice:1}));
  assert(chosen.stepRequestId);assert.equal(l.counter().state.label,'Counter');assert.equal((await l.req('/step',{requestId:'wrong-step'})).status,409);
  const stopped=await l.good('/input',input(3,{kind:'stop'}));assert.equal(stopped.briefing.paused,true);assert.equal(stopped.briefing.commitments[0].phase,'cancelled');assert.equal((await l.req('/step',{requestId:chosen.stepRequestId})).status,409);
  await l.restart();const paused=await l.good();assert.equal(paused.briefing.paused,true);assert.equal(paused.counter.label,'Counter');
  const resumed=await l.good('/input',input(4,{kind:'resume'}));assert.equal(resumed.briefing.paused,false);assert.equal(resumed.stepRequestId,null);assert.equal(resumed.briefing.commitments[0].phase,'cancelled');
  const again=await l.good('/input',input(5,{kind:'propose-label'}));assert.notEqual(again.choice.questionId,proposal.choice.questionId);
  const plan=await l.good('/input',input(6,{kind:'choose',questionId:again.choice.questionId,choice:0}));
  const applied=await l.good('/step',{requestId:plan.stepRequestId});assert.equal(applied.counter.label,'Counter A');assert.equal(applied.briefing.commitments[1].phase,'verified');
  const events=l.store().getEvents(l.projectId,0,500).events;assert(!JSON.stringify(events).includes(again.choice.questionId));
});

test('lost actual nested Core action response remains unknown through cold restart, explicit receipt lookup never dispatches twice',async t=>{
  const l=await lab(t);
  const queued=await l.good('/input',input(1,{kind:'increment',amount:6,expectedCount:0}));
  let dropped=false,posts=0,lookups=0;
  l.core().server.prependListener('request',(req,res)=>{
    if(req.method==='GET'&&req.url?.startsWith(l.prefix+'/operations/'))lookups++;
    if(req.method!=='POST'||req.url!==l.prefix+'/actions')return;
    posts++;
    const off=l.store().subscribe(e=>{if(e.type==='surface.updated'&&e.payload.requestId===queued.stepRequestId){dropped=true;res.destroy(Error('Synthetic committed response intentionally lost'));}});
    res.once('close',off);
  });
  const lost=await l.good('/step',{requestId:queued.stepRequestId});
  assert(dropped);assert.equal(posts,1);assert.equal(lookups,0);assert.equal(lost.counter.count,6);assert.deepEqual(lost.briefing.unresolvedRequests,[queued.stepRequestId]);assert.equal(lost.briefing.commitments[0].phase,'unknown',JSON.stringify(lost));assert.equal(lost.stepRequestId,null);
  await l.restart();l.core().server.prependListener('request',req=>{if(req.method==='POST'&&req.url===l.prefix+'/actions')posts++;if(req.method==='GET'&&req.url?.startsWith(l.prefix+'/operations/'))lookups++;});
  const restored=await l.good();assert.equal(restored.briefing.commitments[0].phase,'unknown');assert.equal(restored.counter.count,6);
  assert.equal((await l.req('/reconcile',{requestId:'unknown'})).status,409);
  const reconciled=await l.good('/reconcile',{requestId:queued.stepRequestId});assert.equal(lookups,1);assert.equal(posts,1);
  assert.deepEqual(reconciled.briefing.unresolvedRequests,[]);assert.equal(reconciled.briefing.commitments[0].phase,'verified');assert.equal(reconciled.briefing.commitments[0].evidence.verdict,'passed');
  assert.equal((await l.req('/step',{requestId:queued.stepRequestId})).status,409);assert.equal((await l.req('/reconcile',{requestId:queued.stepRequestId})).status,409);
  assert.equal(l.counter().state.count,6);assert.equal(l.counter().revision,1);
});

test('strict owner/scope, current reauthentication, fixed typed direction and default disabled',async t=>{
  let revoked=false,limit=false;
  const auth:Authenticator={...fixtureAuth,authenticate:async headers=>{const p=await fixtureAuth.authenticate(headers);return p?.id===owner.id?(revoked?null:limit?{...p,roleCeiling:'viewer'}:p):p;}};
  const l=await lab(t,{auth});
  for(const token of [viewer.token,collaborator.token])assert.equal((await l.req('',undefined,token)).status,403);
  assert.equal((await l.req('',undefined,other.token)).status,404);
  assert.equal((await l.req('/api/projects/'+l.otherProject+'/intelligence',undefined,owner.token,true)).status,404);
  assert.equal((await l.req('/api/projects/'+l.foreign+'/intelligence',undefined,other.token,true)).status,404);
  assert.equal((await l.req('',undefined,owner.token,false,'https://unauthorized.example')).status,403);
  for(const direction of [{kind:'work',skill:'code',task:'any'},{kind:'text',text:'arbitrary'},{kind:'increment',amount:999,expectedCount:0},{kind:'increment',amount:1,expectedCount:0,workerId:'anything'},{kind:'resume',sessionId:'anything'}])
    assert.equal((await l.req('/input',input(1,direction))).status,400);
  assert.equal((await l.req('/input',input(3,{kind:'stop'}))).status,409);
  assert.equal((await l.req('/input',input(1,{kind:'increment',amount:1,expectedCount:999}))).status,409);
  const queued=await l.good('/input',input(1,{kind:'increment',amount:1,expectedCount:0}));
  revoked=true;assert.equal((await l.req('/step',{requestId:queued.stepRequestId})).status,401);revoked=false;
  limit=true;assert.equal((await l.req('/step',{requestId:queued.stepRequestId})).status,403);limit=false;
  assert.equal(l.counter().state.count,0);
  let attempts=0;l.core().server.prependListener('request',req=>{if(req.method==='POST'&&req.url===l.prefix+'/actions'){attempts++;revoked=true;}});
  // Revocation at actual nested admission, after host preflight: never changes state.
  const denied=await l.req('/step',{requestId:queued.stepRequestId});assert.equal(denied.status,401);assert.equal(attempts,1);revoked=false;
  assert.equal(l.counter().state.count,0);const observed=await l.good();assert.equal(observed.briefing.commitments[0].phase,'unknown');assert.equal(observed.stepRequestId,null);
  // A denied-before-admission write has no durable matching receipt: unknown,
  // not a made-up rejection or permission to send the action again.
  const unrecovered=await l.good('/reconcile',{requestId:queued.stepRequestId});assert.deepEqual(unrecovered.briefing.unresolvedRequests,[queued.stepRequestId]);assert.equal(attempts,1);
  await l.restart(false);assert.deepEqual(await l.good(),{enabled:false,mode:'disabled'});assert.equal((await l.req('/input',input(2,{kind:'stop'}))).status,503);
});

test('dedicated private filesystem, single-writer lease and mismatched workspace fail closed',async t=>{
  const l=await lab(t);
  assert.throws(()=>createCoreServer({store:l.store(),auth:{...fixtureAuth,mode:'external'},intelligenceFixture:l.config}),/local fixture/);
  assert.throws(()=>createCoreServer({store:l.store(),auth:fixtureAuth,intelligenceFixture:l.config}),/lock|busy/i);
  await chmod(l.stateDirectory,0o755);
  assert.throws(()=>createCoreServer({store:l.store(),auth:fixtureAuth,intelligenceFixture:l.config}),/private/);
  await chmod(l.stateDirectory,0o700);
  const queued=await l.good('/input',input(1,{kind:'increment',amount:2,expectedCount:0}));
  l.store().putSurface(l.projectId,makeCounterFixture(l.projectId,'unregistered'));
  assert.equal((await l.req('/step',{requestId:queued.stepRequestId})).status,409);
  assert.equal(l.counter().state.count,0);
});

test('nonloopback or inactive library listener cannot expose stale private status or input',async t=>{
  const l=await lab(t,{enabled:false});let address:{address:string;port:number;family:string}|null={address:'192.0.2.1',port:8787,family:'IPv4'};
  // A numeric inert documentation address, never bound or contacted.
  const host=new FixtureIntelligenceHost(l.store(),fixtureAuth,l.config,()=>address);
  try{
    const who={id:owner.id,canCreateProject:true},reauth=async()=>who,token='Bearer '+owner.token;
    for(const value of [address,null]){
      address=value;
      await assert.rejects(host.handle(l.projectId,who,'GET',[],null,token,reauth),e=>e instanceof CoreError&&e.code==='fixture_loopback_required');
      await assert.rejects(host.handle(l.projectId,who,'POST',['input'],input(1,{kind:'stop'}),token,reauth),e=>e instanceof CoreError&&e.code==='fixture_loopback_required');
    }
    assert.equal(l.counter().revision,0);
  }finally{await host.close();}
});
