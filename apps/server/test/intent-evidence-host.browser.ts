import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createHash,randomUUID } from 'node:crypto';
import { mkdtemp,mkdir,readFile,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { CoreStore } from '../src/store.ts';
import { createCoreServer } from '../src/server.ts';
import { createFixtureAuthenticator } from '../src/auth.ts';
import type { Authenticator } from '../src/types.ts';
import type { ManagedAgentsConfig } from '../src/managed-agents.ts';
import type { IntentEvidenceHostConfig } from '../src/intent-evidence-host.ts';
import { GatewayClient } from '@merlin/integrations';
import type { FetchLike,SponsorLimit } from '@merlin/integrations';
import type { SponsorHostConfig } from '../src/sponsor-host.ts';
import { PinnedBundle } from '@merlin/evidence-runtime';
import { compileIntent,verifyRequirement } from '@merlin/intent';
import type { IntentEvidenceSource } from '../src/intent-evidence-contract.ts';
import type { Surface } from '../src/types.ts';

const uuid=()=>randomUUID(),sha=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
const ownerId='fixture-owner',viewerId='fixture-viewer',otherId='other-owner';
const ownerToken='intent-owner-'+uuid(),viewerToken='intent-viewer-'+uuid(),otherToken='intent-other-'+uuid();
const auth=createFixtureAuthenticator([{id:ownerId,token:ownerToken,canCreateProject:true},{id:viewerId,token:viewerToken},{id:otherId,token:otherToken,canCreateProject:true}]);
const html=(width:number,tray:number,semantic=true)=>`<!doctype html><html><head><style>body{margin:0}button{display:block;width:${width}px;height:32px}aside{width:${tray}px;height:24px}</style></head><body><section aria-label="Purchase"><button ${semantic?'data-merlin-id="buy"':''}>Buy</button><aside data-merlin-id="sidebar">Summary</aside></section></body></html>`;
const pages=[html(130,200),html(160,200),html(160,180),html(160,200,false),html(240,200)];
async function net(core:ReturnType<typeof createCoreServer>){
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const address=core.server.address();assert(address&&typeof address==='object');const base='http://127.0.0.1:'+address.port;
  async function req(path:string,body?:unknown,token:string|null=ownerToken){
    const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(token?{authorization:'Bearer '+token}:{}),...(body!==undefined?{'content-type':'application/json'}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(40_000)});
    return {status:r.status,data:await r.json() as any};
  }
  return {base,req};
}
async function until(fn:()=>Promise<boolean>){const expires=Date.now()+5000;while(!await fn()){if(Date.now()>expires)throw Error('Synthetic managed turn did not complete');await new Promise(r=>setTimeout(r,18));}}
async function setup(t:TestContext,options:{auth?:Authenticator;approved?:readonly string[];enabled?:boolean;viewport?:{width:number;height:number};boxPreview?:boolean}={}){
  const dir=await mkdtemp(join(tmpdir(),'merlin-intent-evidence-')),db=join(dir,'state.sqlite'),workspaceRoot=join(dir,'fixture-workspace'),stateDirectory=join(dir,'fixture-state'),stagingRoot=join(dir,'preview-staging');
  await mkdir(workspaceRoot,{mode:0o700});const first=new CoreStore(db),project=first.createProject('Synthetic preview correction',ownerId),foreign=first.createProject('Other synthetic project',otherId);
  first.setMember(project.id,ownerId,viewerId,'viewer');
  const fake=fileURLToPath(new URL('../../../packages/agent-adapters/test/fixtures/fake-codex.mjs',import.meta.url));
  let fixture=await readFile(fake,'utf8');const marker='writeFileSync(join(process.cwd(),"preview.html"), "<!doctype html><title>Synthetic preview</title><button>Fixture only</button>");';assert.equal(fixture.split(marker).length,2);
  fixture=fixture.replace(marker,'writeFileSync(join(process.cwd(),"preview.html"), '+JSON.stringify(pages)+'[Number(turn.id.split("-").at(-1))-1] ?? '+JSON.stringify(pages[0])+');');
  const f=join(dir,'registered-synthetic-worker.mjs');await writeFile(f,fixture,{mode:0o600});
  const managedAgents:ManagedAgentsConfig={mode:'fixture',stateDirectory,workers:[{projectId:project.id,workerId:'fixture-worker',workspaceRoot,command:process.execPath,args:[f],fixtureEnv:{FIXTURE_STATE_PATH:join(stateDirectory,'synthetic-provider.json'),FIXTURE_TRACE_PATH:join(stateDirectory,'synthetic-trace.jsonl')},requestTimeoutMs:2000,approvalTimeoutMs:3000}]};
  const previewHost={stagingRoot,canvasOrigin:'http://127.0.0.1:4711'};
  const intentEvidence:IntentEvidenceHostConfig={mode:'fixture',projects:[{projectId:project.id,ownerId,workerId:'fixture-worker',viewport:options.viewport??{width:768,height:480},approvedHtmlSha256:options.approved??pages.slice(0,4).map(sha),semanticTargets:[{semanticId:'buy',objectId:'cta'},{semanticId:'sidebar',objectId:'tray',protect:['width']}]}]};
  const boxWire:string[]=[];let storedBox:{bytes:Buffer;name:string}|undefined;
  const boxControl:{failUpload:boolean;beforeDownload?:()=>Promise<void>}={failUpload:false};
  const base='http://sprite.internal/v1/gateway/box/fixture-preview';
  const boxFetch:FetchLike=async(url,init)=>{
    assert(url.startsWith(base));assert.equal(init?.redirect,'manual');
    for(const k of ['authorization','cookie','api-key'])assert.equal(new Headers(init?.headers).has(k),false);
    const path=url.slice(base.length);boxWire.push(path);
    if(path.startsWith('/upload/files/content')){
      assert(init?.body instanceof Uint8Array);const bytes=Buffer.from(init.body);
      const a=bytes.toString('utf8').match(/\r\n\r\n(\{[^\r\n]+\})\r\n/);assert(a);
      const attrs=JSON.parse(a[1]!);assert.equal(attrs.parent.id,'42');
      const boundary=new Headers(init.headers).get('content-type')?.split('boundary=')[1];assert(boundary);
      const suffix=Buffer.from('\r\n--'+boundary+'--\r\n');
      assert.deepEqual(bytes.subarray(-suffix.length),suffix);
      const start=bytes.indexOf('\r\n\r\n',bytes.indexOf('Content-Disposition: form-data; name="file"'))+4;
      storedBox={name:attrs.name,bytes:Buffer.from(bytes.subarray(start,-suffix.length))};
      assert.deepEqual(storedBox.bytes,Buffer.from(pages[1]!));
      if(boxControl.failUpload)throw Error('PRIVATE_BOX_FIXTURE_UNCERTAIN');
      return Response.json({entries:[{id:'100'}]},{status:201});
    }
    assert(storedBox);
    if(path.startsWith('/2.0/files/100?fields='))return Response.json({id:'100',name:storedBox.name,parent:{id:'42'},size:storedBox.bytes.length,sha1:createHash('sha1').update(storedBox.bytes).digest('hex')});
    assert.equal(path,'/2.0/files/100/content');await boxControl.beforeDownload?.();return new Response(new Uint8Array(storedBox.bytes));
  };
  const limit:SponsorLimit={maxOperations:10,maxBytes:2_000_000,maxRecords:0,maxAudioMs:0,maxSpeechChars:0};
  const sponsorHost:SponsorHostConfig={mode:'fixture',projects:[{projectId:project.id,ownerId,connectors:{box:{gateway:new GatewayClient('box',base,boxFetch),folderId:'42'}},
    limits:{box:limit,pinecone:{...limit,maxOperations:0},deepgram:{...limit,maxOperations:0}},previewArchive:{workerId:'fixture-worker',approvedHtmlSha256:pages.slice(0,4).map(sha)}}],
    authorize:a=>a.actorId===ownerId&&a.provider==='box'};
  const open=async(store:CoreStore)=>{let core:ReturnType<typeof createCoreServer>;try{core=createCoreServer({store,auth:options.auth??auth,managedAgents,previewHost,...(options.enabled===false?{}:{intentEvidence}),...(options.boxPreview?{sponsorHost}:{})});}catch(error){store.close();throw error;}const x=await net(core);return {...x,store,core,close:async()=>{await core.stop();store.close();}};};
  let current=await open(first),closed=false;t.after(async()=>{if(!closed)await current.close();await rm(dir,{recursive:true,force:true});});
  const prefix='/api/projects/'+project.id,intents=prefix+'/intents';let sid:string|undefined,route:string|undefined,revision:number|null=null;
  async function publish(){
    if(!sid){const a=await current.req(prefix+'/agents',{requestId:uuid(),workerId:'fixture-worker'});assert.equal(a.status,201,JSON.stringify(a.data));sid=a.data.agent.sessionId;route=prefix+'/agents/'+sid;}
    const a=await current.req(route!+'/submit',{requestId:uuid(),prompt:'Registered synthetic geometry output',selection:null});assert.equal(a.status,200,JSON.stringify(a.data));
    await until(async()=>{const s=(await current.req(route!)).data.agent;return s.phase==='completed'&&s.lastTurnId===a.data.result.turnId;});
    const r=await current.req(prefix+'/previews/publish',{requestId:uuid(),sessionId:sid,expectedTurnId:a.data.result.turnId,expectedRevision:revision});assert.equal(r.status,201,JSON.stringify(r.data));revision=r.data.pin.revision;return r.data;
  }
  async function source(published:any){return {expectedProjectRevision:(await current.req(prefix)).data.project.revision,expectedSurfaceRevision:published.pin.revision,manifestSha256:published.pin.sha256};}
  async function capture(published:any,target:unknown={kind:'semantic',semanticId:'buy'}){const body={requestId:uuid(),...await source(published),target};const r=await current.req(intents+'/capture',body);assert.equal(r.status,201,JSON.stringify(r.data));return {capture:r.data.capture,body};}
  async function correct(captureId:string,text:string){const body={requestId:uuid(),captureId,text};return {body,result:await current.req(intents+'/correct',body)};}
  async function approve(requirement:any){const body={requestId:uuid(),planHash:requirement.spec.planHash};const r=await current.req(intents+'/requirements/'+requirement.id+'/approve',body);assert.equal(r.status,200,JSON.stringify(r.data));return {body,receipt:r.data};}
  async function verify(requirementId:string,published:any){const body={requestId:uuid(),requirementId,...await source(published)};const r=await current.req(intents+'/verify',body);assert.equal(r.status,201,JSON.stringify(r.data));return {body,verification:r.data.verification};}
  async function restart(){await current.close();closed=true;current=await open(new CoreStore(db));closed=false;return current;}
  const resume=async()=>{assert(route);const r=await current.req(route+'/resume',{requestId:uuid()});assert.equal(r.status,200,JSON.stringify(r.data));};
  return {current:()=>current,db,project,foreign,prefix,intents,publish,source,capture,correct,approve,verify,restart,resume,intentEvidence,previewHost,managedAgents,boxWire,boxControl};
}

test('actual managed fixture preview -> isolated Chromium capture -> exact owner correction and approval -> fail/fix/protected regression/blocked replay with durable receipts',async(t)=>{
  const h=await setup(t);let x=h.current();const baseline=await h.publish();
  assert.equal((await x.req(h.intents)).data.enabled,true);assert.equal((await x.req(h.intents,undefined,viewerToken)).status,403);assert.equal((await x.req(h.intents,undefined,otherToken)).status,404);
  assert.equal((await x.req('/api/projects/'+h.foreign.id+'/intents',undefined,otherToken)).data.enabled,false);
  const wrong={requestId:uuid(),...await h.source(baseline),target:{kind:'semantic',semanticId:'not-registered'}};
  assert.equal((await x.req(h.intents+'/capture',wrong)).status,400);
  assert.equal((await x.req(h.intents+'/capture',{...wrong,target:{kind:'coordinate',x:-1,y:0}})).status,400);
  assert.equal((await x.req(h.intents+'/capture',{...wrong,target:{kind:'semantic',semanticId:'buy'},url:'https://example.invalid'})).status,400);
  assert.equal((await x.req(h.intents+'/capture',{...wrong,target:{kind:'semantic',semanticId:'buy'}},viewerToken)).status,403);
  const {capture,body}=await h.capture(baseline);
  assert.equal(capture.selection.properties.width,130);assert.equal(capture.surface.state.objects.tray.width,200);assert.equal(capture.selection.surfaceRevision,0);
  assert.equal(capture.source.htmlSha256,sha(pages[0]!));assert.equal(capture.source.pin.sha256,baseline.pin.sha256);assert.notEqual(capture.source.candidate.artifact.sha256,baseline.pin.sha256);assert.notEqual(capture.source.candidate.artifact.sha256,capture.source.htmlSha256);
  assert.equal(capture.source.lineage.turnId,baseline.surface.state.lineage.turnId);assert.equal(capture.observation.source,'system');assert.equal(capture.observation.type,'intent.observed');assert.equal(capture.observation.payload.objects.cta.width,130);assert.equal(capture.observation.seq,1);assert.equal(capture.source.publicationEventId,baseline.event.id);
  assert.equal((await x.req(h.intents+'/capture',body)).data.capture.replayed,true);
  assert.equal((await x.req(h.intents+'/capture',{...body,target:{kind:'coordinate',x:5,y:5}})).status,409);
  // Client event lookalikes cannot mint authoritative observation or plan.
  assert.equal((await x.req(h.prefix+'/events',{type:'intent.observed',payload:capture.observation.payload})).status,400);
  assert.throws(()=>x.store.appendInternalEvent(h.project.id,'system','intent.observed',capture.observation.payload),/authoritative/);
  const forged=await x.req(h.prefix+'/events',{type:'user.feedback',payload:{text:'Set width to 160px'}});assert.equal(forged.status,201);
  assert.equal((await x.req(h.intents+'/correct',{requestId:uuid(),captureId:forged.data.event.id,text:'Make it wider'})).status,404);
  const c=await h.correct(capture.captureId,'Set width to 160px');assert.equal(c.result.status,201,JSON.stringify(c.result.data));
  const proposal=c.result.data.proposal,r=proposal.requirement;assert.equal(c.result.data.result.status,'proposed');assert.equal(r.status,'proposed');assert.deepEqual(r.evidenceIds,[capture.observation.id,c.result.data.correction.id]);
  assert.equal(r.spec.checks.find((a:any)=>a.objectId==='cta').baseline,130);assert.equal(r.spec.checks.find((a:any)=>a.objectId==='cta').expected,160);assert.equal(r.spec.checks.find((a:any)=>a.objectId==='tray').expected,200);
  assert.equal((await x.req(h.intents+'/correct',c.body)).data.replayed,true);
  assert.equal((await x.req(h.prefix+'/requirements',{title:r.title,spec:r.spec,evidenceIds:r.evidenceIds})).status,400);
  assert.equal((await x.req(h.prefix+'/requirements/'+r.id+'/approve',{})).status,409);
  assert.equal((await x.req(h.intents+'/verify',{requestId:uuid(),requirementId:r.id,...await h.source(baseline)})).status,403);
  assert.equal((await x.req(h.intents+'/requirements/'+r.id+'/approve',{requestId:uuid(),planHash:'0'.repeat(64)})).status,409);
  const a=await h.approve(r);assert.equal(a.receipt.requirement.status,'approved');assert.equal(a.receipt.event.source,'user');assert.equal((await x.req(h.intents+'/requirements/'+r.id+'/approve',a.body)).data.replayed,true);
  const before=await h.verify(r.id,baseline);assert.equal(before.verification.report.status,'failed');assert.equal(before.verification.report.checks.find((q:any)=>q.objectId==='cta').actual,130);
  assert.equal((await x.req(h.intents+'/verify',before.body)).data.verification.replayed,true);
  const fixed=await h.publish();assert.equal(fixed.pin.revision,1);
  assert.equal((await x.req(h.intents+'/capture',{...body,requestId:uuid()})).status,409);
  const after=await h.verify(r.id,fixed);assert.equal(after.verification.report.status,'passed',JSON.stringify(after.verification.report));assert.equal(after.verification.report.checks.find((q:any)=>q.objectId==='cta').actual,160);assert.equal(after.verification.report.checks.find((q:any)=>q.objectId==='tray').actual,200);
  const broken=await h.publish(),regression=await h.verify(r.id,broken);assert.equal(regression.verification.report.status,'failed');assert.equal(regression.verification.report.checks.find((q:any)=>q.objectId==='tray').actual,180);assert.equal(regression.verification.report.checks.find((q:any)=>q.objectId==='cta').passed,true);
  const missing=await h.publish(),blocked=await h.verify(r.id,missing);assert.equal(blocked.verification.report.status,'blocked');
  const unreviewed=await h.publish();assert.equal((await x.req(h.intents+'/verify',{requestId:uuid(),requirementId:r.id,...await h.source(unreviewed)})).status,403);
  const evidence=(await x.req(h.prefix+'/events?after=0')).data.events;assert.equal(evidence.filter((e:any)=>e.type==='intent.captureRecorded').length,1);assert.equal(evidence.filter((e:any)=>e.type==='intent.verificationRecorded').length,4);assert.equal(evidence.filter((e:any)=>['intent.observed','intent.corrected','intent.verified'].includes(e.type)).length,0);assert(!JSON.stringify(evidence.filter((e:any)=>e.type.startsWith('intent.'))).includes('objects'));assert(!JSON.stringify(evidence.filter((e:any)=>e.type.startsWith('intent.'))).includes('checks'));assert.equal(evidence.filter((e:any)=>e.type==='requirement.approved'&&e.payload.requirement.id===r.id).length,1);
  // The exact authoritative receipts and baseline anchors survive restart;
  // historical proof is not recomputed against the latest fixture file.
  x=await h.restart();
  assert.equal((await x.req(h.intents+'/captures/'+capture.captureId)).data.capture.observation.id,capture.observation.id);assert.equal((await x.req(h.intents+'/captures/'+capture.captureId+'/correction')).data.correction.id,c.result.data.correction.id);
  const verified=await x.req(h.intents+'/verifications/'+after.verification.verificationId);assert.equal(verified.status,200);assert.deepEqual(verified.data.verification.report,after.verification.report);
  assert.equal((await x.req(h.intents+'/requirements/'+r.id)).data.approvalEventId,a.receipt.event.id);
  assert.equal((await x.req(h.intents+'/verify',after.body)).data.verification.replayed,true);
  assert.equal((await x.req(h.intents+'/verifications/'+after.verification.verificationId,undefined,viewerToken)).status,403);
  // Corruption of measured result data cannot substitute for canonical receipt.
  const db=new DatabaseSync(h.db),row=db.prepare('SELECT data FROM intent_verifications WHERE project_id=? AND id=?').get(h.project.id,after.verification.verificationId)!;
  const manipulated=JSON.parse(String(row.data));manipulated.report.status='failed';db.prepare('UPDATE intent_verifications SET data=? WHERE project_id=? AND id=?').run(JSON.stringify(manipulated),h.project.id,after.verification.verificationId);db.close();
  assert.equal((await x.req(h.intents+'/verifications/'+after.verification.verificationId)).status,500);
});

test('coordinate selection, ambiguity and exact distinct answer; stale source cannot be approved',async(t)=>{
  const h=await setup(t),x=h.current(),baseline=await h.publish();const {capture}=await h.capture(baseline,{kind:'coordinate',x:10,y:10});
  assert.equal(capture.selection.properties.width,130);assert.equal(capture.selection.properties.text,'Buy');
  const c=await h.correct(capture.captureId,'Make it wider');assert.equal(c.result.status,201);assert.equal(c.result.data.result.status,'clarification');assert.equal(c.result.data.proposal,undefined);
  assert.equal((await x.req(h.intents+'/answer',{requestId:uuid(),captureId:capture.captureId,choiceId:'0'.repeat(64)})).status,409);
  const answer={requestId:uuid(),captureId:capture.captureId,choiceId:c.result.data.result.choices[0].id};
  const answered=await x.req(h.intents+'/answer',answer);assert.equal(answered.status,201,JSON.stringify(answered.data));assert.equal(answered.data.result.status,'proposed');assert.equal(answered.data.proposal.requirement.evidenceIds.length,3);
  assert.equal((await x.req(h.intents+'/answer',answer)).data.replayed,true);
  const next=await h.publish();assert(next.pin.revision>baseline.pin.revision);
  const r=answered.data.proposal.requirement;assert.equal((await x.req(h.intents+'/requirements/'+r.id+'/approve',{requestId:uuid(),planHash:r.spec.planHash})).status,409);
});

test('subjective correction remains needs_review; current owner downgrade and stale capture do not produce proof',async(t)=>{
  let downgraded=false;const dynamic:Authenticator={...auth,async authenticate(headers){const p=await auth.authenticate(headers);return p&&p.id===ownerId&&downgraded?{...p,roleCeiling:'viewer'}:p;}};
  const h=await setup(t,{auth:dynamic}),x=h.current(),baseline=await h.publish();const {capture}=await h.capture(baseline);
  downgraded=true;assert.equal((await x.req(h.intents+'/correct',{requestId:uuid(),captureId:capture.captureId,text:'Make it cleaner'})).status,403);downgraded=false;
  const c=await h.correct(capture.captureId,'Make it cleaner');assert.equal(c.result.status,201,JSON.stringify(c.result.data));const req=c.result.data.proposal.requirement;await h.approve(req);
  const r=await h.verify(req.id,baseline);assert.equal(r.verification.report.status,'needs_review');assert.equal(typeof r.verification.report.reviewId,'string');
  assert(!('human' in r.verification.report));
  const reviewPath=h.intents+'/verifications/'+r.verification.verificationId+'/review',review={requestId:uuid(),reviewId:r.verification.report.reviewId,decision:'approve'};
  assert.equal((await x.req(reviewPath,{...review,reviewId:'0'.repeat(64)})).status,409);
  downgraded=true;assert.equal((await x.req(reviewPath,review)).status,403);downgraded=false;
  const reviewed=await x.req(reviewPath,review);assert.equal(reviewed.status,201,JSON.stringify(reviewed.data));assert.equal(reviewed.data.verification.report.status,'passed');assert.equal(reviewed.data.verification.report.human,'approved');assert.equal(reviewed.data.verification.report.reviewEventId,reviewed.data.verification.review.reviewEventId);const decision=await x.req(h.intents+'/verifications/'+reviewed.data.verification.verificationId+'/review');assert.equal(decision.status,200);assert.equal(decision.data.review.id,reviewed.data.verification.report.reviewEventId);assert.equal(decision.data.review.type,'intent.reviewed');assert.equal(decision.data.review.payload.decision,'approve');assert.equal((await x.req(h.intents+'/verifications/'+reviewed.data.verification.verificationId+'/review',undefined,viewerToken)).status,403);
  assert.equal((await x.req(reviewPath,review)).data.verification.replayed,true);assert.equal((await x.req(reviewPath,{...review,requestId:uuid(),decision:'reject'})).status,409);
  const second=await h.verify(req.id,baseline);assert.equal(second.verification.report.status,'needs_review');
  const rejected=await x.req(h.intents+'/verifications/'+second.verification.verificationId+'/review',{requestId:uuid(),reviewId:second.verification.report.reviewId,decision:'reject'});assert.equal(rejected.status,201,JSON.stringify(rejected.data));assert.equal(rejected.data.verification.report.status,'failed');assert.equal(rejected.data.verification.report.reason,'human_rejection');
  const stale=await h.verify(req.id,baseline);await h.publish();assert.equal((await x.req(h.intents+'/verifications/'+stale.verification.verificationId+'/review',{requestId:uuid(),reviewId:stale.verification.report.reviewId,decision:'approve'})).status,409);
  downgraded=true;assert.equal((await x.req(h.intents+'/verifications/'+r.verification.verificationId)).status,403);
});

test('host is explicit and fail-closed for missing preview configuration, unregistered projects and unapproved exact bytes',async(t)=>{
  const h=await setup(t,{enabled:false}),x=h.current();assert.deepEqual((await x.req(h.intents)).data,{enabled:false,mode:'disabled'});
  assert.equal((await x.req(h.intents+'/capture',{})).status,503);
  const otherStore=new CoreStore(h.db);try{assert.throws(()=>createCoreServer({store:otherStore,auth,intentEvidence:h.intentEvidence}),/configured managed preview host/);}finally{otherStore.close();}
  const active=await setup(t,{approved:[sha(pages[1]!) ]});const y=active.current(),baseline=await active.publish();
  assert.equal((await y.req(active.intents+'/capture',{requestId:uuid(),...await active.source(baseline),target:{kind:'semantic',semanticId:'buy'}})).status,403);
});


async function verifiedBoxFixture(t:TestContext){
  const h=await setup(t,{boxPreview:true});const x=h.current(),baseline=await h.publish();
  const {capture}=await h.capture(baseline);const corrected=await h.correct(capture.captureId,'Set width to 160px');
  assert.equal(corrected.result.status,201);const requirement=corrected.result.data.proposal.requirement;
  await h.approve(requirement);const fixed=await h.publish(),verified=await h.verify(requirement.id,fixed);
  assert.equal(verified.verification.report.status,'passed');
  const selectors={...await h.source(fixed),verificationId:verified.verification.verificationId};
  const preview=h.prefix+'/sponsors/artifacts/preview';
  const candidate=await x.req(preview+'/prepare',selectors);assert.equal(candidate.status,200,JSON.stringify(candidate.data));
  return {h,x,selectors,preview,fixed,descriptor:candidate.data.candidate};
}
async function archiveProof(t:TestContext,create=verifiedBoxFixture){
  const {h,x,selectors,preview,fixed,descriptor:d}=await create(t);
  assert.equal(d.artifact.kind,'managed-preview-html');assert.equal(d.artifact.sha256,sha(pages[1]!));assert.notEqual(d.artifact.sha256,fixed.pin.sha256);
  assert.equal(d.source.manifestSha256,fixed.pin.sha256);assert.notEqual(d.source.browserBundleSha256,d.artifact.sha256);
  assert(!JSON.stringify(d).includes(pages[1]!));assert.equal(h.boxWire.length,0);
  assert.equal((await x.req(preview+'/prepare',selectors,viewerToken)).status,403);
  assert.equal((await x.req(preview+'/prepare',{...selectors,path:'/etc/passwd'})).status,400);
  assert.equal((await x.req(h.prefix+'/sponsors/artifacts/approve',{surfaceId:'workspace-preview',expectedSurfaceRevision:fixed.pin.revision,filename:'preview.html',mimeType:'text/html',bytesBase64:Buffer.from(pages[1]!).toString('base64')})).status,409);
  assert.equal((await x.req(preview+'/approve',{...selectors,sourceFingerprint:d.sourceFingerprint,confirm:false})).status,403);
  assert.equal((await x.req(preview+'/approve',{...selectors,sourceFingerprint:'0'.repeat(64),confirm:true})).status,409);
  const body={...selectors,sourceFingerprint:d.sourceFingerprint,confirm:true};
  const approved=await x.req(preview+'/approve',body);assert.equal(approved.status,201,JSON.stringify(approved.data));
  assert.deepEqual((await x.req(preview+'/approve',body)).data,approved.data);
  const a=approved.data.artifact,grant={artifactId:a.artifactId,expectedRevision:a.revision,approvalId:a.approvalId};
  assert.equal((await x.req(preview+'/archive',{...grant,requestId:uuid(),bytesBase64:'AAAA'})).status,400);
  assert.equal((await x.req(preview+'/archive',{...grant,requestId:uuid(),approvalId:uuid()})).status,403);
  assert.notEqual((await x.req(h.prefix+'/sponsors/artifacts/archive',{artifactId:a.artifactId,expectedRevision:a.revision,requestId:uuid(),bytesBase64:Buffer.from(pages[1]!).toString('base64')})).status,200);
  assert.equal(h.boxWire.length,0);
  const archiveRequest={...grant,requestId:uuid()},archived=await x.req(preview+'/archive',archiveRequest);
  assert.equal(archived.status,200,JSON.stringify(archived.data));assert.equal(archived.data.evidence.mode,'fixture');assert.equal(archived.data.evidence.refs[0].sha256,d.artifact.sha256);
  assert.equal(h.boxWire.filter(p=>p.startsWith('/upload/')).length,1);
  assert.equal((await x.req(h.prefix+'/sponsors/operations/'+archiveRequest.requestId)).data.operation.status,'complete');
  assert.equal((await x.req(preview+'/archive',{...grant,requestId:uuid()})).status,409);
  const reopened=await h.restart(),download=await reopened.req(preview+'/retrieve',{...grant,requestId:uuid()});
  assert.equal(download.status,200,JSON.stringify(download.data));assert.equal(download.data.bytesBase64,Buffer.from(pages[1]!).toString('base64'));
  assert.equal(download.data.evidence.metrics.digestVerified,true);
  assert.equal((await reopened.req(preview+'/retrieve',{...grant,requestId:uuid()},viewerToken)).status,403);
  const events=(await reopened.req(h.prefix+'/events?after=0')).data.events;
  assert(!JSON.stringify(events).includes(pages[1]!));assert(!JSON.stringify(events).includes(a.approvalId));
  // Revocation after provider output begins must prevent delivery and retain
  // the already admitted operation, not pretend the remote action did not occur.
  h.boxControl.beforeDownload=async()=>{assert.equal((await reopened.req(preview+'/revoke',grant)).status,200);};
  const requestId=uuid(),revoked=await reopened.req(preview+'/retrieve',{...grant,requestId});
  assert.notEqual(revoked.status,200);assert(!('bytesBase64' in revoked.data));
  assert.equal((await reopened.req(h.prefix+'/sponsors/operations/'+requestId)).data.operation.status,'uncertain');
  h.boxControl.beforeDownload=undefined;
  const n=h.boxWire.length;assert.notEqual((await reopened.req(preview+'/retrieve',{...grant,requestId:uuid()})).status,200);assert.equal(h.boxWire.length,n);
}
test('real current verified managed preview archives exact HTML through separate owner-approved fixture source and survives restart',async(t)=>archiveProof(t));
async function uncertainProof(t:TestContext,create=verifiedBoxFixture){
  const {h,x,selectors,preview,descriptor:d}=await create(t);
  const approved=await x.req(preview+'/approve',{...selectors,sourceFingerprint:d.sourceFingerprint,confirm:true});
  assert.equal(approved.status,201);const a=approved.data.artifact,grant={artifactId:a.artifactId,expectedRevision:a.revision,approvalId:a.approvalId};
  h.boxControl.failUpload=true;const requestId=uuid(),failed=await x.req(preview+'/archive',{...grant,requestId});
  assert.equal(failed.status,502,JSON.stringify(failed.data));assert(!JSON.stringify(failed.data).includes('PRIVATE_BOX_FIXTURE_UNCERTAIN'));
  assert.equal((await x.req(h.prefix+'/sponsors/operations/'+requestId)).data.operation.status,'uncertain');
  const reopened=await h.restart();h.boxControl.failUpload=false;
  assert.equal((await reopened.req(preview+'/archive',{...grant,requestId:uuid()})).status,409);
  assert.equal(h.boxWire.filter(p=>p.startsWith('/upload/')).length,1);
  await h.resume();await h.publish();const n=h.boxWire.length;
  assert.equal((await reopened.req(preview+'/prepare',selectors)).status,409);
  assert.equal((await reopened.req(preview+'/archive',{...grant,requestId:uuid()})).status,409);
  assert.equal(h.boxWire.length,n);
}

test('real fixture preview uncertain upload keeps durable fence and changed current source denies every new provider admission',async(t)=>uncertainProof(t));

// A lower-bound durable Core contract test. The publication uses the actual
// managed fixture worker and PinnedBundle, but observations are supplied
// directly to trusted store APIs by this test and replayed by a synthetic
// driver. This does NOT prove browser measurement or qualify a live source.
// The separate real Chromium cases above remain required.
async function syntheticVerifiedBoxFixture(t:TestContext){
  const h=await setup(t,{boxPreview:true}),x=h.current(),baseline=await h.publish();
  const store=x.store,projectId=h.project.id;
  function source(pub:{pin:{revision:number;sha256:string}}):IntentEvidenceSource{
    const p=store.getProject(projectId),retained=store.currentIntentPreview(projectId,ownerId,pub.pin.revision,pub.pin.sha256);
    const bundle=new PinnedBundle('/preview.html',[{path:'/preview.html',bytes:retained.htmlBytes}]);
    const artifact=bundle.artifact('managed-browser-'+sha(JSON.stringify([projectId,'workspace-preview'])),pub.pin.revision);
    return {project:p,pin:retained.published.pin,staticArtifact:retained.published.artifact,htmlSha256:sha(retained.htmlBytes),lineage:retained.lineage,
      publicationEventId:retained.eventId,candidate:{projectId,projectRevision:p.revision,surfaceId:'workspace-preview',initialRevision:pub.pin.revision,artifact}};
  }
  const syntheticSurface=(s:IntentEvidenceSource,width:number):Surface=>({id:'workspace-preview',projectId,kind:'preview',title:'Explicit synthetic store test observation',revision:s.pin.revision,artifact:s.candidate.artifact,
    state:{objects:{cta:{width,text:'Buy'},tray:{width:200}}},actions:[]});
  const original=source(baseline),surface=syntheticSurface(original,130),objects={cta:{width:130,text:'Buy'},tray:{width:200}};
  const captureId=uuid(),setupId='synthetic-offline-store-proof',selection={projectId,surfaceId:surface.id,surfaceRevision:surface.revision,objectId:'cta',properties:objects.cta};
  const capture=store.commitIntentCapture(projectId,ownerId,{captureId,ownerId,requestId:uuid(),requestFingerprint:sha('synthetic-capture'),bindingDigest:sha('synthetic-setup'),setupBaseId:setupId,setupId,viewport:{width:768,height:480},source:original,surface,selection,
    observationPayload:{objectId:'cta',projectRevision:original.project.revision,surfaceId:surface.id,surfaceRevision:surface.revision,artifact:surface.artifact,objects,setupId,initialRevision:original.candidate.initialRevision,status:'completed',steps:[]},anchors:[],protected:[{objectId:'tray',property:'width'}]});
  const correction=store.correctIntent(projectId,ownerId,capture.captureId,uuid(),sha('synthetic-correction'),'Set width to 160px',compileIntent);
  assert.equal(correction.result.status,'proposed');assert(correction.proposal);
  const requirementId=correction.proposal.requirement.id,approval=store.approveIntent(projectId,ownerId,requirementId,uuid(),String(correction.proposal.requirement.spec.planHash));
  const fixed=await h.publish(),next=source(fixed),measured=syntheticSurface(next,160);
  const report=await verifyRequirement(approval.requirement,next.candidate,{reset(id,pin){assert.equal(id,setupId);assert.deepEqual(pin,next.candidate);},observe:()=>measured});
  assert.equal(report.status,'passed',JSON.stringify(report));
  const verification=store.commitIntentVerification(projectId,ownerId,{verificationId:uuid(),ownerId,requestId:uuid(),requestFingerprint:sha('synthetic-verify'),requirementId,approvalEventId:approval.event.id,captureId,source:next,report});
  const selectors={...await h.source(fixed),verificationId:verification.verificationId},preview=h.prefix+'/sponsors/artifacts/preview';
  const candidate=await x.req(preview+'/prepare',selectors);assert.equal(candidate.status,200,JSON.stringify(candidate.data));
  return {h,x,selectors,preview,fixed,descriptor:candidate.data.candidate};
}
test('synthetic canonical store preview archive and delegated-free exact owner recovery lower bound (not Chromium)',async(t)=>archiveProof(t,syntheticVerifiedBoxFixture));
test('synthetic canonical store preview uncertain replay and stale source lower bound (not Chromium)',async(t)=>uncertainProof(t,syntheticVerifiedBoxFixture));
