import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CoreStore } from '../src/store.ts';
import { createCoreServer } from '../src/server.ts';
import { createFixtureAuthenticator } from '../src/auth.ts';
import { resolveSponsorOperator } from '../src/sponsor-operator.ts';
import { sponsorTenant } from '../src/sponsor-state.ts';
import type { SponsorHostConfig } from '../src/sponsor-host.ts';
import type { Authenticator } from '../src/types.ts';

const owner={id:'fixture-owner',token:randomUUID(),canCreateProject:true},viewer={id:'fixture-viewer',token:randomUUID()},editor={id:'fixture-collaborator',token:randomUUID()},other={id:'fixture-other',token:randomUUID(),canCreateProject:true};
const auth=createFixtureAuthenticator([owner,viewer,editor,other]);
const limit={maxOperations:2,maxBytes:131,maxRecords:0,maxAudioMs:0,maxSpeechChars:100};
const speech={operations:['speak-reply'],limits:limit};
const capture={operations:['transcribe-utterance'],limits:{...limit,maxBytes:100000,maxAudioMs:2000}};
const tenantId=sponsorTenant(null,owner.id);
const scope=(projectId:string)=>({projectId,tenantId,ownerId:owner.id});
const operator=(projects:unknown[],checkOnly=false)=>({MERLIN_SPONSOR_MODE:'fixture',MERLIN_SPONSOR_CONFIG_JSON:JSON.stringify({version:1,projects}),MERLIN_SPONSOR_VALIDATE_ONLY:checkOnly?'1':'0'});

async function lab(t:TestContext){
  const root=await mkdtemp(join(tmpdir(),'merlin-reply-capability-')),db=join(root,'state.sqlite');
  let store=new CoreStore(db),core:ReturnType<typeof createCoreServer>|null=null;
  const reply=store.createProject('Authorized fixture reply',owner.id).id,transcribe=store.createProject('Capture-only fixture',owner.id).id,missing=store.createProject('Unconfigured owner project',owner.id).id,foreign=store.createProject('Other owner',other.id).id;
  store.setMember(reply,owner.id,viewer.id,'viewer');store.setMember(reply,owner.id,editor.id,'collaborator');
  const projects=[{...scope(reply),caps:{speechChars:30},connectors:{deepgram:speech}},{...scope(transcribe),connectors:{deepgram:capture}}];
  const stop=async()=>{if(core){await core.stop();core=null;}};
  t.after(async()=>{await stop();store.close();await rm(root,{recursive:true,force:true});});
  const resolve=async(checkOnly=false)=>(await resolveSponsorOperator(operator(projects,checkOnly),{store,auth})).host!;
  const open=async(config:SponsorHostConfig|undefined,authenticator:Authenticator=auth,currentStore=store)=>{
    await stop();
    core=createCoreServer({store:currentStore,auth:authenticator,sponsorHost:config});
    core.server.listen(0,'127.0.0.1');await once(core.server,'listening');
    const addr=core.server.address();assert(addr&&typeof addr==='object');const base='http://127.0.0.1:'+addr.port;
    const request=async(projectId=reply,credential:string|null=owner.token,suffix='/voice/replies/capability',method='GET')=>{
      const r=await fetch(base+'/api/projects/'+projectId+'/sponsors'+suffix,{method,headers:{...(credential?{authorization:'Bearer '+credential}:{}),...(method==='POST'?{'content-type':'application/json'}:{})},...(method==='POST'?{body:'{}'}:{}),redirect:'error',signal:AbortSignal.timeout(4000)});
      return {status:r.status,data:await r.json() as any,cache:r.headers.get('cache-control')};
    };
    return request;
  };
  return {reply,transcribe,missing,foreign,resolve,open,db,stop,store:()=>store,async restart(){await stop();store.close();store=new CoreStore(db);}};
}
test('actual Core returns only exact operator-authorized fixture reply scope, finite WAV envelope and conservative readiness, without effects',async t=>{
  const l=await lab(t);
  const before=l.store().getView(l.reply,owner.id).latestSeq;
  const req=await l.open(await l.resolve()),response=await req();
  assert.equal(response.status,200,JSON.stringify(response.data));
  assert.equal(response.cache,'no-store');
  assert.deepEqual(response.data,{enabled:true,mode:'fixture',authority:'operator-fixture-speak-reply-v1',scope:{projectId:l.reply,tenantId,actorId:owner.id},
    limits:{maxChars:30,maxAudioBytes:3244,maxAudioMs:100},configuredMaxChars:30,maxSubmitChars:20,submitAvailable:true,remaining:{operations:2,bytes:131,speechChars:100}});
  assert.deepEqual((await req()).data,response.data);
  assert.deepEqual(l.store().sponsorState.usage(scope(l.reply),'deepgram'),{operations:0,bytes:0,records:0,audioMs:0,speechChars:0});
  assert.equal(l.store().getView(l.reply,owner.id).latestSeq,before);
  assert(!JSON.stringify(response.data).includes('sprite.internal'));assert(!JSON.stringify(response.data).includes(owner.token));
  assert.equal((await req(l.reply,owner.token,'/voice/replies/capability?tenantId=wrong')).status,400);
  assert.equal((await req(l.reply,owner.token,'/voice/%72eplies/capability?ownerId=wrong')).status,400);
  assert.equal((await req(l.reply,owner.token,'/voice/replies/capability','POST')).status,404);
});
test('exact scope remains readable for previously delivered results after budget is exhausted; new submission readiness is false across restart',async t=>{
  const l=await lab(t);let request=await l.open(await l.resolve());
  // Simulate already-reserved canonical durable usage, not an actual provider
  // or synthetic synthesis call. The GET itself never reserves anything.
  l.store().sponsorState.reserve(scope(l.reply),'deepgram',{operations:1,bytes:30,records:0,audioMs:0,speechChars:10},limit);
  const reduced=await request();
  assert.equal(reduced.status,200);assert.equal(reduced.data.maxSubmitChars,15);assert.deepEqual(reduced.data.remaining,{operations:1,bytes:101,speechChars:90});
  assert.equal(reduced.data.limits.maxChars,30);assert.equal(reduced.data.submitAvailable,true);
  l.store().sponsorState.reserve(scope(l.reply),'deepgram',{operations:1,bytes:30,records:0,audioMs:0,speechChars:10},limit);
  const exhausted=await request();assert.equal(exhausted.status,200);assert.equal(exhausted.data.submitAvailable,false);assert.equal(exhausted.data.maxSubmitChars,0);assert.deepEqual(exhausted.data.scope,reduced.data.scope);
  assert.deepEqual(exhausted.data.limits,reduced.data.limits);
  assert.deepEqual(exhausted.data.remaining,{operations:0,bytes:71,speechChars:80});
  await l.restart();request=await l.open(await l.resolve());assert.deepEqual((await request()).data,exhausted.data);
});
test('actual Core denies nonowners, foreign/unconfigured projects, transcribe-only, disabled and validate-only or unqualified injected policy',async t=>{
  const l=await lab(t);const configured=await l.resolve();let req=await l.open(configured);
  assert.equal((await req(l.reply,null)).status,401);
  for(const cred of [editor.token,viewer.token])assert.equal((await req(l.reply,cred)).status,403);
  assert.equal((await req(l.reply,other.token)).status,404);assert.equal((await req(l.foreign,owner.token)).status,404);
  const foreign=await req(l.foreign,other.token);assert.equal(foreign.status,503);assert(!Object.hasOwn(foreign.data,'scope'));
  assert.equal((await req(l.missing)).status,503);
  assert.equal((await req(l.transcribe)).status,403);
  // Generic connector status remains true for capture-only; frontend must
  // consume the actual separate reply capability instead of that boolean.
  assert.equal((await req(l.transcribe,owner.token,'')).data.deepgram,true);
  req=await l.open(undefined);assert.equal((await req()).status,503);
  req=await l.open(await l.resolve(true));assert.equal((await req()).status,403);
  let policyCalls=0;req=await l.open({...configured,authorize:()=>{policyCalls++;return true;}});
  assert.equal((await req()).status,403);assert.equal(policyCalls,0);
  const cloned=await l.open({...configured});assert.equal((await cloned()).status,403);
  // Even another connection to the same exact DB/project cannot reuse a
  // resolved operator authority whose policy was bound to a different store.
  const alternate=new CoreStore(l.db);
  try{const copiedStore=await l.open(configured,auth,alternate);assert.equal((await copiedStore()).status,403);}
  finally{await l.stop();alternate.close();}
  assert.equal(l.store().sponsorState.usage(scope(l.reply),'deepgram').operations,0);
});
test('current role is rechecked during reply capability request; stale owner cannot receive private scope',async t=>{
  const l=await lab(t);let count=0,stale=false;
  const current:Authenticator={...auth,authenticate:async headers=>{
    const who=await auth.authenticate(headers);
    if(stale&&who?.id===owner.id&&++count>=2)return {...who,roleCeiling:'viewer'};
    return who;
  }};
  const req=await l.open(await l.resolve(),current);
  assert.equal((await req()).status,200);
  stale=true;count=0;
  const denied=await req();assert.equal(denied.status,403);assert(count>=2);assert(!Object.hasOwn(denied.data,'scope'));
  stale=false;
  assert.equal((await req()).status,200);
});

test('native reply capability is restricted to exact serving WorkOS operator speech policy, with no provider requests on discovery',async t=>{
  const store=new CoreStore(':memory:');
  const {workOSStagingScope}=await import('../src/workos-auth.ts');
  const scopeId=workOSStagingScope('client_replynative','https://fixture-workos.invalid','org_replynative');
  const id=scopeId+':user_replynative',viewerId=scopeId+':user_viewnative';
  const p=store.createProject('Native capability synthetic scope',id,scopeId),q=store.createProject('Capture-only scope',id,scopeId);
  store.setMember(p.id,id,viewerId,'viewer');
  let downgraded=false;
  const external:Authenticator={mode:'external',provider:'workos-authkit-staging',authenticate(headers){
    if(headers.authorization==='Bearer owner')return {id,authScope:scopeId,roleCeiling:downgraded?'viewer':'owner',canCreateProject:true};
    if(headers.authorization==='Bearer viewer')return {id:viewerId,authScope:scopeId,roleCeiling:'viewer',canCreateProject:false};
    return null;
  }};
  const projects=[p,q].map((x,i)=>({projectId:x.id,ownerId:id,tenantId:scopeId,caps:{speechChars:30},connectors:{deepgram:{...(i===0?speech:capture),gatewayBaseUrl:'http://sprite.internal/v1/gateway/deepgram/synthetic-native'}}}));
  const context={store,auth:external,stagingScopes:[scopeId]},config={version:1,allowLiveDispatch:true,projects};
  const resolve=(validate=false)=>resolveSponsorOperator({MERLIN_SPONSOR_MODE:'workos-staging',MERLIN_SPONSOR_CONFIG_JSON:JSON.stringify(config),MERLIN_SPONSOR_VALIDATE_ONLY:validate?'1':'0'},context);
  const actualFetch=globalThis.fetch;let upstream=0,core:ReturnType<typeof createCoreServer>|undefined;
  // The operator's exact native transport captures this in-process fail-closed
  // fetch double at construction; it cannot contact the configured gateway.
  globalThis.fetch=async()=>{upstream++;throw Error('No gateway/provider calls in capability tests');};
  t.after(async()=>{globalThis.fetch=actualFetch;if(core)await core.stop();store.close();});
  const live=(await resolve()).host!,dry=(await resolve(true)).host!;
  const open=async(host:SponsorHostConfig|undefined)=>{
    if(core)await core.stop();core=createCoreServer({store,auth:external,sponsorHost:host});
    core.server.listen(0,'127.0.0.1');await once(core.server,'listening');
    const address=core.server.address();assert(address&&typeof address==='object');
    return async(projectId=p.id,credential:string|null='owner')=>{
      const r=await actualFetch('http://127.0.0.1:'+address.port+'/api/projects/'+projectId+'/sponsors/voice/replies/capability',{headers:credential?{Authorization:'Bearer '+credential}:{},signal:AbortSignal.timeout(4000)});
      return {status:r.status,body:await r.json() as any,cache:r.headers.get('cache-control')};
    };
  };
  let get=await open(live),r=await get();assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.cache,'no-store');
  assert.deepEqual(r.body,{enabled:true,mode:'live',authority:'operator-native-speak-reply-v1',scope:{projectId:p.id,tenantId:scopeId,actorId:id},limits:{maxChars:30,maxAudioBytes:2*1024*1024,maxAudioMs:60000},configuredMaxChars:30,maxSubmitChars:20,submitAvailable:true,remaining:{operations:2,bytes:131,speechChars:100}});
  assert.equal((await get(p.id,null)).status,401);assert.equal((await get(p.id,'viewer')).status,403);assert.equal((await get(q.id)).status,403);
  downgraded=true;assert.equal((await get()).status,403);downgraded=false;
  get=await open({...live});assert.equal((await get()).status,403);
  get=await open(dry);assert.equal((await get()).status,403);
  get=await open(undefined);assert.equal((await get()).status,503);
  assert.equal(upstream,0);assert.equal(store.sponsorState.usage({projectId:p.id,ownerId:id,tenantId:scopeId},'deepgram').operations,0);
});
