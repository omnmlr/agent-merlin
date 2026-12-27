import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createHash,randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { SponsorAuthorization,SponsorLimit } from '@merlin/integrations';
import { CoreStore } from '../src/store.ts';
import { createFixtureAuthenticator } from '../src/auth.ts';
import { createWorkOSStagingAuthenticator,workOSStagingScope } from '../src/workos-auth.ts';
import { resolveSponsorOperator,SPONSOR_OPERATOR_MAX_LIMITS } from '../src/sponsor-operator.ts';
import { sponsorTenant } from '../src/sponsor-state.ts';

const uuid=()=>randomUUID(),sha=(b:string|Buffer)=>createHash('sha256').update(b).digest('hex');
const owner='fixture-owner',viewer='fixture-viewer',token='operator-fixture-'+uuid(),viewerToken='operator-fixture-viewer-'+uuid();
const auth=createFixtureAuthenticator([{id:owner,token,canCreateProject:true},{id:viewer,token:viewerToken}]);
const boxLimit:SponsorLimit={maxOperations:2,maxBytes:200_000,maxRecords:0,maxAudioMs:0,maxSpeechChars:0};
const pineLimit:SponsorLimit={maxOperations:3,maxBytes:100_000,maxRecords:20,maxAudioMs:0,maxSpeechChars:0};
const speechLimit:SponsorLimit={maxOperations:2,maxBytes:100_000,maxRecords:0,maxAudioMs:2000,maxSpeechChars:100};
const box={folderId:'42',operations:['archive-artifact','retrieve-artifact'],limits:boxLimit};
const pinecone={indexName:'merlin-fixture',operations:['index-approved-memory','search-approved-memory'],limits:pineLimit};
const deepgram={operations:['transcribe-utterance','speak-reply'],limits:speechLimit};
const env=(mode:string,config:unknown,check=false)=>({MERLIN_SPONSOR_MODE:mode,MERLIN_SPONSOR_CONFIG_JSON:JSON.stringify(config),MERLIN_SPONSOR_VALIDATE_ONLY:check?'1':'0'});
function cfg(projectId:string,connectors:Record<string,unknown>={box,pinecone,deepgram}){return {version:1,projects:[{projectId,ownerId:owner,tenantId:sponsorTenant(null,owner),connectors}]};}
function wav(ms=500):Buffer{const b=Buffer.alloc(44+32*ms);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);return b;}

const workos={clientId:'client_fixtureoperator',apiKey:'sk_test_'+'z'.repeat(24),expectedIssuer:'https://fixture-workos.invalid',appOrigin:'https://canvas-fixture.invalid',organizationIds:['org_operatorfixture'],roleMap:{admin:'owner' as const}};
const workosScope=workOSStagingScope(workos.clientId,workos.expectedIssuer,workos.organizationIds[0]!);const workosOwner=workosScope+':user_operatorfixture';
const endpoint='http://sprite.internal/v1/gateway/pinecone/fixture-operator-native';
function stagingCfg(projectId:string,allowLiveDispatch=true){return {version:1,allowLiveDispatch,projects:[{projectId,ownerId:workosOwner,tenantId:workosScope,connectors:{pinecone:{...pinecone,gatewayBaseUrl:endpoint}}}]};}

function op(projectId:string,tenantId=sponsorTenant(null,owner),actorId=owner):SponsorAuthorization{
  return {projectId,tenantId,actorId,requestId:uuid(),provider:'pinecone',operation:'search-approved-memory',fingerprint:'a'.repeat(64),stage:'provider',resourceIds:[],providerOperation:{provider:'pinecone',operation:'memory-search',scope:{projectId,tenantId},count:5,bytes:100}};
}

test('operator config is disabled by default; strict, bounded, unambiguous and exact on project, tenant and owner',async()=>{
  const store=new CoreStore(':memory:');try{
    const p=store.createProject('Synthetic binding',owner),ctx={store,auth};store.setMember(p.id,owner,viewer,'viewer');
    assert.deepEqual((await resolveSponsorOperator({},ctx)).summary,{mode:'disabled',validateOnly:false,configuredProjects:0,connectors:{box:0,pinecone:0,deepgram:0},liveDispatchEnabled:false,providerQualification:'none'});
    await assert.rejects(resolveSponsorOperator({MERLIN_SPONSOR_MODE:'fixture'},ctx),/explicit bounded JSON/);
    await assert.rejects(resolveSponsorOperator(env('disabled',cfg(p.id)),ctx),/while disabled/);
    await assert.rejects(resolveSponsorOperator(env('live',cfg(p.id)),ctx),/invalid mode/);
    await assert.rejects(resolveSponsorOperator(env('workos-staging',cfg(p.id)),ctx),/authentication mode/);
    await assert.rejects(resolveSponsorOperator({...env('fixture',cfg(p.id)),MERLIN_SPONSOR_VALIDATE_ONLY:'yes'},ctx),/must be 0 or 1/);
    for(const raw of ['{',' '.repeat(65*1024),'{"version":1,"version":1,"projects":[]}',String.raw`{"version":1,"versi\u006fn":1,"projects":[]}`])
      await assert.rejects(resolveSponsorOperator({MERLIN_SPONSOR_MODE:'fixture',MERLIN_SPONSOR_CONFIG_JSON:raw},ctx),/JSON|duplicate/);
    const base=cfg(p.id),item=base.projects[0]!;
    for(const value of [
      {...base,version:2}, {...base,allowLiveDispatch:true}, {...base,projects:[item,item]}, {...base,projects:[{...item,projectId:uuid()}]},
      {...base,projects:[{...item,ownerId:viewer,tenantId:sponsorTenant(null,viewer)}]}, {...base,projects:[{...item,tenantId:'wrong-tenant'}]},
      cfg(p.id,{}),cfg(p.id,{unknown:{}}),cfg(p.id,{box:{...box,gatewayBaseUrl:endpoint}}),cfg(p.id,{box:{...box,folderId:'0'}}),cfg(p.id,{box:{...box,folderId:'042'}}),
      cfg(p.id,{box:{...box,operations:['archive-artifact','archive-artifact']}}),cfg(p.id,{box:{...box,operations:['speak-reply']}}),
      cfg(p.id,{pinecone:{...pinecone,limits:{...pineLimit,maxRecords:0}}}),cfg(p.id,{box:{...box,limits:{...boxLimit,maxOperations:SPONSOR_OPERATOR_MAX_LIMITS.box.maxOperations+1}}}),
      cfg(p.id,{box:{...box,limits:{...boxLimit,maxBytes:-1}}}),cfg(p.id,{box:{...box,limits:{maxOperations:1}}}),
      cfg(p.id,{deepgram:{...deepgram,limits:{...speechLimit,maxAudioMs:0}}}),{...base,projects:[{...item,caps:{audioMs:30_001}}]},
      cfg(p.id,{deepgram:{...deepgram,voice:'../not-a-model'}}),cfg(p.id,{box:{...box,token:'DO_NOT_READ'}}),
    ])await assert.rejects(resolveSponsorOperator(env('fixture',value),ctx));
    const result=await resolveSponsorOperator(env('fixture',cfg(p.id,{pinecone})),ctx);
    assert.equal(result.summary.providerQualification,'synthetic-only');assert.equal(result.host!.mode,'fixture');
    const c=result.host!.projects[0]!;assert.equal(c.connectors.pinecone!.gateway.transportKind(),'injected');assert.equal(c.connectors.box,undefined);assert.deepEqual(c.limits.box,{maxOperations:0,maxBytes:0,maxRecords:0,maxAudioMs:0,maxSpeechChars:0});
    assert.equal(await result.host!.authorize(op(p.id)),true);
    for(const x of [{...op(p.id),actorId:viewer},{...op(p.id),tenantId:'wrong-tenant'},{...op(p.id),projectId:uuid()},
      {...op(p.id),providerOperation:{provider:'pinecone' as const,operation:'verify-index',scope:{projectId:p.id,tenantId:sponsorTenant(null,owner)}}},
      {...op(p.id),provider:'box' as const,operation:'archive-artifact' as const}])assert.equal(await result.host!.authorize(x),false);
    const readback={...op(p.id),operation:'readback-approved-memory' as const,providerOperation:{...op(p.id).providerOperation!,operation:'memory-readback'}};
    assert.equal(await result.host!.authorize(readback),false);
    const enabled=await resolveSponsorOperator(env('fixture',cfg(p.id,{pinecone:{...pinecone,operations:['readback-approved-memory']}})),ctx);
    assert.equal(await enabled.host!.authorize(readback),true);
    const dry=await resolveSponsorOperator(env('fixture',cfg(p.id,{pinecone}),true),ctx);assert.equal(await dry.host!.authorize(op(p.id)),false);
  }finally{store.close();}
});

test('WorkOS operator stage binds exact real identity namespace and native endpoints without discovery, health checks or provider requests',async()=>{
  const store=new CoreStore(':memory:');let calls=0;
  const neverFetch:typeof fetch=async()=>{calls++;throw new Error('UNEXPECTED_EXTERNAL_CALL');};
  const external=createWorkOSStagingAuthenticator(workos,{fetch:neverFetch});
  const current=globalThis.fetch;globalThis.fetch=neverFetch;
  try{
    const p=store.createProject('Staging synthetic seed',workosOwner,workosScope),ctx={store,auth:external,stagingScopes:[workosScope]};
    await assert.rejects(resolveSponsorOperator(env('fixture',cfg(p.id)),ctx),/authentication mode/);
    await assert.rejects(resolveSponsorOperator(env('workos-staging',stagingCfg(p.id,false)),ctx),/explicit allowLiveDispatch/);
    const dry=await resolveSponsorOperator(env('workos-staging',stagingCfg(p.id,false),true),ctx);assert.equal(dry.summary.providerQualification,'not-verified');assert.equal(dry.summary.liveDispatchEnabled,false);assert.equal(await dry.host!.authorize(op(p.id,workosScope,workosOwner)),false);
    const actual=await resolveSponsorOperator(env('workos-staging',stagingCfg(p.id)),ctx);assert.equal(actual.host!.mode,'live');assert.equal(actual.summary.liveDispatchEnabled,true);
    const gateway=actual.host!.projects[0]!.connectors.pinecone!.gateway;assert.equal(gateway.transportKind(),'native');assert.equal(gateway.availability().state,'connected-unverified');
    assert.equal(await actual.host!.authorize(op(p.id,workosScope,workosOwner)),true);
    assert.equal(await actual.host!.authorize(op(p.id,workosScope,owner)),false);
    const base=stagingCfg(p.id),item=base.projects[0]!,connector=item.connectors.pinecone;
    await assert.rejects(resolveSponsorOperator(env('workos-staging',{...base,projects:[{...item,connectors:{pinecone:{...connector,operations:['readback-approved-memory']}}}]}),ctx),/invalid or duplicate connector operation/);
    for(const badEndpoint of [undefined,'https://example.invalid','http://sprite.internal/v1/gateway/../other','http://sprite.internal/v1/gateway/pinecone/fixture?token=not-real','http://user:pass@sprite.internal/v1/gateway/pinecone/fixture','http://sprite.internal/v1/gateway/pinecone/list']){
      await assert.rejects(resolveSponsorOperator(env('workos-staging',{...base,projects:[{...item,connectors:{pinecone:{...connector,gatewayBaseUrl:badEndpoint}}}]}),ctx),/endpoint/);
    }
    await assert.rejects(resolveSponsorOperator(env('workos-staging',base),{...ctx,stagingScopes:['wos:different:org_fixture']}),/pinned WorkOS/);
    const otherScope=workOSStagingScope(workos.clientId,'https://other-issuer.invalid',workos.organizationIds[0]!);
    const other=store.createProject('Other issuer',otherScope+':user_operatorfixture',otherScope);
    await assert.rejects(resolveSponsorOperator(env('workos-staging',{...base,projects:[{...item,projectId:other.id,ownerId:otherScope+':user_operatorfixture',tenantId:otherScope}]}),ctx),/pinned WorkOS/);
    const second=store.createProject('Other project same staging',workosOwner,workosScope),nativeBox={...box,gatewayBaseUrl:'http://sprite.internal/v1/gateway/box/fixture'};
    await assert.rejects(resolveSponsorOperator(env('workos-staging',{...base,projects:[{...item,connectors:{box:nativeBox}},{...item,projectId:second.id,connectors:{box:nativeBox}}]}),ctx),/separate dedicated folders/);
    await assert.rejects(resolveSponsorOperator(env('workos-staging',{...base,projects:[{...item,connectors:{pinecone:connector,box:{...nativeBox,gatewayBaseUrl:endpoint}}}]}),ctx),/different providers/);
    assert.equal(calls,0);
  }finally{globalThis.fetch=current;store.close();}
});

function cli(env:NodeJS.ProcessEnv){
  // No inherited provider account keys or external credentials. All effective
  // credentials in this child are explicitly synthetic test fixtures.
  const child=spawn(process.execPath,['--experimental-strip-types',new URL('../src/index.ts',import.meta.url).pathname],{env,stdio:['ignore','pipe','pipe']});
  let out='',err='';child.stdout!.on('data',x=>out+=String(x));child.stderr!.on('data',x=>err+=String(x));
  const closed=once(child,'close');
  return {child,closed,output:()=>out,errors:()=>err,async port(){const deadline=Date.now()+5000;while(Date.now()<deadline){const p=/listening on 127\.0\.0\.1:(\d+)/.exec(out)?.[1];if(p)return Number(p);if(child.exitCode!==null)break;await new Promise(r=>setTimeout(r,15));}throw new Error('CLI failed to start: '+err);},async stop(){if(child.exitCode===null)child.kill('SIGTERM');const [code]=await closed;assert.equal(code,0,err);}};
}
function fixtureEnv(db:string){return {MERLIN_AUTH_MODE:'local-fixture',MERLIN_HOST:'127.0.0.1',MERLIN_PORT:'0',MERLIN_DB_PATH:db,MERLIN_OWNER_TOKEN:token,MERLIN_VIEWER_TOKEN:viewerToken,MERLIN_MANAGED_AGENT_MODE:'disabled'};}
async function seedDb(t:TestContext){
  const dir=await mkdtemp(join(tmpdir(),'merlin-sponsor-operator-')),db=join(dir,'state.sqlite');t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=new CoreStore(db),project=store.createProject('Operator CLI fixture',owner),foreign=store.createProject('Unconfigured fixture',owner);store.setMember(project.id,owner,viewer,'viewer');
  const artifact=Buffer.from('Synthetic fixture archive exact bytes.');
  store.putSurface(project.id,{id:'preview',projectId:project.id,kind:'preview',title:'Fixture output',revision:0,state:{},actions:[],artifact:{id:'artifact',kind:'image',uri:'artifact://preview',revision:0,sha256:sha(artifact)}});
  store.close();return {db,project,foreign,artifact};
}
async function request(port:number,path:string,body?:unknown,credential:string|null=token){
  const r=await fetch('http://127.0.0.1:'+port+path,{method:body===undefined?'GET':'POST',headers:{...(credential?{authorization:'Bearer '+credential}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(4000)});
  return {status:r.status,data:await r.json() as any};
}

test('actual CLI with explicit fixture routes: six workflows, exact pinned bytes, approved memory, separate consent, durable budget and role',async(t)=>{
  const {db,project,foreign,artifact}=await seedDb(t),config=cfg(project.id),child=cli({...fixtureEnv(db),...env('fixture',config)});t.after(()=>child.stop());
  const port=await child.port(),prefix='/api/projects/'+project.id,p=prefix+'/sponsors',req=(path:string,body?:unknown,credential:string|null=token)=>request(port,path,body,credential);
  const c=await req(p);assert.equal(c.status,200);assert.equal(c.data.mode,'fixture');assert.equal(c.data.box,true);assert.equal(c.data.pinecone,true);assert.equal(c.data.deepgram,true);
  assert.equal((await req(p,undefined,viewerToken)).status,403);assert.equal((await req(p,undefined,null)).status,401);
  assert.equal((await req('/api/projects/'+foreign.id+'/sponsors')).data.mode,'disabled');
  const b={surfaceId:'preview',expectedSurfaceRevision:0,filename:'fixture.txt',mimeType:'text/plain',bytesBase64:artifact.toString('base64')};
  const approval=await req(p+'/artifacts/approve',b);assert.equal(approval.status,201,JSON.stringify(approval.data));
  const archive={requestId:uuid(),artifactId:'artifact',expectedRevision:0,bytesBase64:b.bytesBase64};
  const uploaded=await req(p+'/artifacts/archive',archive);assert.equal(uploaded.status,200,JSON.stringify(uploaded.data));assert.equal(uploaded.data.evidence.result,'synthetic-fixture');assert(!JSON.stringify(uploaded.data).includes('sprite.internal'));
  const downloaded=await req(p+'/artifacts/retrieve',{requestId:uuid(),artifactId:'artifact',expectedRevision:0});assert.equal(downloaded.status,200,JSON.stringify(downloaded.data));assert.equal(downloaded.data.bytesBase64,b.bytesBase64);
  assert.equal((await req(p+'/artifacts/retrieve',{requestId:uuid(),artifactId:'artifact',expectedRevision:0})).status,403);
  assert.equal((await req(p)).data.usage.box.operations,2);
  const e=await req(prefix+'/events',{type:'user.direction',payload:{text:'Synthetic approved correction'}});assert.equal(e.status,201);
  const proposed=await req(prefix+'/requirements',{title:'Round the button',spec:{kind:'correction',direction:'Round the button'},evidenceIds:[e.data.event.id]});assert.equal(proposed.status,201);
  const approved=await req(prefix+'/requirements/'+proposed.data.requirement.id+'/approve',{});assert.equal(approved.status,200);
  const memory={requirementId:proposed.data.requirement.id,expectedRevision:approved.data.event.seq};
  assert.equal((await req(p+'/memory/index',{...memory,requestId:uuid()})).status,409);
  assert.equal((await req(p+'/memory/approve',memory)).status,201);
  assert.equal((await req(p+'/memory/index',{...memory,requestId:uuid()})).data.evidence.result,'synthetic-fixture');
  const search=await req(p+'/memory/search',{requestId:uuid(),query:'button'});assert.equal(search.status,200,JSON.stringify(search.data));assert.equal(search.data.hits[0].title,'Round the button');assert.equal(search.data.evidence.result,'synthetic-fixture');
  assert.equal((await req(p+'/memory/revoke',memory)).status,200);assert.equal((await req(p+'/memory/search',{requestId:uuid(),query:'button'})).data.hits.length,0);
  const recording=wav(),capture=await req(p+'/voice/captures/register',{utteranceId:'voice-fixture',revision:0,bytesBase64:recording.toString('base64'),selfRecorded:true});assert.equal(capture.status,201);
  const transcribe={requestId:uuid(),utteranceId:'voice-fixture',expectedRevision:0,bytesBase64:recording.toString('base64')};
  assert.equal((await req(p+'/voice/captures/transcribe',transcribe)).status,403);
  assert.equal((await req(p+'/voice/consents/grant',{consentId:capture.data.capture.consentId,sha256:sha(recording),confirm:true})).status,200);
  const transcript=await req(p+'/voice/captures/transcribe',transcribe);assert.equal(transcript.status,200,JSON.stringify(transcript.data));assert.equal(transcript.data.transcript.transcript,'Synthetic fixture');assert.equal(transcript.data.transcript.sourceMode,'fixture');assert.equal(transcript.data.evidence.result,'synthetic-fixture');
  const text='Synthetic reply only';const reply=await req(p+'/voice/replies/approve',{replyId:'reply-fixture',revision:0,text});assert.equal(reply.status,201);
  assert.equal((await req(p+'/voice/consents/grant',{consentId:reply.data.reply.consentId,sha256:sha(text),confirm:true})).status,200);
  const speech=await req(p+'/voice/replies/speak',{requestId:uuid(),replyId:'reply-fixture',expectedRevision:0});assert.equal(speech.status,200,JSON.stringify(speech.data));assert.equal(speech.data.evidence.result,'synthetic-fixture');assert.equal(Buffer.from(speech.data.audioBase64,'base64').toString('ascii',0,4),'RIFF');assert(Buffer.from(speech.data.audioBase64,'base64').subarray(44).every(x=>x===0));
  assert.equal((await req(p)).data.usage.deepgram.operations,2);assert(!child.output().includes(token));
  const sql=new DatabaseSync(db);sql.prepare('UPDATE memberships SET role=? WHERE project_id=? AND subject_id=?').run('viewer',project.id,owner);sql.close();
  assert.equal((await req(p)).status,403);
  const restore=new DatabaseSync(db);restore.prepare('UPDATE memberships SET role=? WHERE project_id=? AND subject_id=?').run('owner',project.id,owner);restore.close();
  await child.stop();const restarted=cli({...fixtureEnv(db),...env('fixture',config)});t.after(()=>restarted.stop());const next=await restarted.port();
  assert.equal((await request(next,p)).data.usage.box.operations,2);
  assert.equal((await request(next,p+'/artifacts/retrieve',{requestId:uuid(),artifactId:'artifact',expectedRevision:0})).status,403);
});

test('fixture operator only enables listed connector/operation; no fallback and no private configuration in replies',async(t)=>{
  const {db,project}=await seedDb(t),config=cfg(project.id,{deepgram:{...deepgram,operations:['transcribe-utterance']}}),child=cli({...fixtureEnv(db),...env('fixture',config)});t.after(()=>child.stop());
  const port=await child.port(),p='/api/projects/'+project.id+'/sponsors';const c=await request(port,p);
  assert.equal(c.data.box,false);assert.equal(c.data.pinecone,false);assert.equal(c.data.deepgram,true);assert.equal(c.data.limits.box.maxOperations,0);
  assert.equal((await request(port,p+'/memory/search',{requestId:uuid(),query:'denied'})).status,403);
  const reply=await request(port,p+'/voice/replies/approve',{replyId:'fixture',revision:0,text:'Synthetic reply'});assert.equal(reply.status,201);
  assert.equal((await request(port,p+'/voice/consents/grant',{consentId:reply.data.reply.consentId,sha256:sha('Synthetic reply'),confirm:true})).status,200);
  assert.equal((await request(port,p+'/voice/replies/speak',{requestId:uuid(),replyId:'fixture',expectedRevision:0})).status,403);
  assert.equal((await request(port,p)).data.usage.deepgram.operations,0);
});

test('actual CLI validate-only and invalid config exit without listening; staging dry run is native-unverified',async(t)=>{
  const {db,project}=await seedDb(t),dry=cli({...fixtureEnv(db),...env('fixture',cfg(project.id),true)});
  assert.equal((await dry.closed)[0],0,dry.errors());assert(dry.output().includes('synthetic-only'));assert(!dry.output().includes('listening'));assert(!dry.output().includes(project.id));assert(!dry.output().includes(token));
  const invalid=cli({...fixtureEnv(db),...env('fixture',cfg(project.id,{box:{...box,folderId:'0'}}))});assert.equal((await invalid.closed)[0],1);assert(invalid.errors().includes('dedicated project folder'));assert(!invalid.output().includes('listening'));
  const stage=join(tmpdir(),'merlin-operator-stage-'+uuid()+'.sqlite');t.after(async()=>{for(const p of [stage,stage+'-wal',stage+'-shm'])await rm(p,{force:true});});
  const s=new CoreStore(stage),scoped=s.createProject('Explicit staging operator test',workosOwner,workosScope);s.close();
  const stageEnv={MERLIN_AUTH_MODE:'workos-staging',MERLIN_HOST:'127.0.0.1',MERLIN_PORT:'0',MERLIN_DB_PATH:stage,MERLIN_WORKOS_CLIENT_ID:workos.clientId,MERLIN_WORKOS_API_KEY:workos.apiKey,MERLIN_WORKOS_EXPECTED_ISSUER:workos.expectedIssuer,MERLIN_WORKOS_APP_ORIGIN:workos.appOrigin,MERLIN_WORKOS_ORGANIZATION_IDS:workos.organizationIds.join(','),MERLIN_WORKOS_ROLE_MAP:JSON.stringify(workos.roleMap)};
  const validate=cli({...stageEnv,...env('workos-staging',stagingCfg(scoped.id,false),true)});assert.equal((await validate.closed)[0],0,validate.errors());assert(validate.output().includes('not-verified'));assert(!validate.output().includes(endpoint));assert(!validate.output().includes(workos.apiKey));assert(!validate.output().includes('listening'));
  const serving=cli({...stageEnv,...env('workos-staging',stagingCfg(scoped.id,true))});t.after(()=>serving.stop());const port=await serving.port();
  assert.equal((await request(port,'/health',undefined,null)).status,200);
  assert.equal((await request(port,'/api/projects/'+scoped.id+'/sponsors',undefined,null)).status,401);
});


test('explicit operator readback fixture route observes only exact indexed snapshot and persists its own receipt',async(t)=>{
  const {db,project}=await seedDb(t),config=cfg(project.id,{pinecone:{...pinecone,operations:['index-approved-memory','readback-approved-memory']}});
  const child=cli({...fixtureEnv(db),...env('fixture',config)});t.after(()=>child.stop());
  const port=await child.port(),prefix='/api/projects/'+project.id,p=prefix+'/sponsors',req=(path:string,body?:unknown)=>request(port,path,body);
  const e=await req(prefix+'/events',{type:'user.direction',payload:{text:'Exact synthetic fixture'}});assert.equal(e.status,201);
  const proposed=await req(prefix+'/requirements',{title:'Round corners',spec:{kind:'correction',direction:'Round corners'},evidenceIds:[e.data.event.id]});assert.equal(proposed.status,201);
  const approved=await req(prefix+'/requirements/'+proposed.data.requirement.id+'/approve',{});assert.equal(approved.status,200);
  const ref={requirementId:proposed.data.requirement.id,expectedRevision:approved.data.event.seq};
  const grant=await req(p+'/memory/approve',ref);assert.equal(grant.status,201);
  const read={...ref,approvalId:grant.data.approval.approvalId,requestId:uuid()};
  const notObserved=await req(p+'/memory/readback',read);assert.equal(notObserved.status,200,JSON.stringify(notObserved.data));
  assert.equal(notObserved.data.evidence.metrics.notObserved,true);
  assert.equal((await req(p+'/memory/index',{...ref,requestId:uuid()})).status,200);
  const next={...read,requestId:uuid()},observed=await req(p+'/memory/readback',next);assert.equal(observed.status,200,JSON.stringify(observed.data));
  assert.equal(observed.data.evidence.metrics.observed,true);
  assert.deepEqual((await req(p+'/operations/'+next.requestId)).data.operation.evidence,observed.data.evidence);
  assert.equal((await req(p)).data.usage.pinecone.operations,3);
});
