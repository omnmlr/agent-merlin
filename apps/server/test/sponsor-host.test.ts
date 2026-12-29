import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { createHash,randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GatewayClient,pineconeNamespace } from '@merlin/integrations';
import type { FetchLike,SponsorAuthorization,SponsorLimit } from '@merlin/integrations';
import { createFixtureAuthenticator } from '../src/auth.ts';
import { CoreStore } from '../src/store.ts';
import { createCoreServer } from '../src/server.ts';
import type { SponsorHostConfig,SponsorHostProject } from '../src/sponsor-host.ts';
import { VOICE_CAPTURE_MAX_BYTES,VOICE_CAPTURE_MAX_MS,VOICE_CAPTURE_MAX_JSON_BYTES,voiceCaptureJsonLimit } from '../src/voice-ingress.ts';
import { sponsorTenant } from '../src/sponsor-state.ts';
import type { Authenticator,Surface } from '../src/types.ts';

const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const uuid=()=>randomUUID();
const owner='fixture-owner',other='fixture-other',viewer='fixture-viewer',collab='fixture-collab';
const identities=[owner,other,viewer,collab].map(id=>({id,token:id+'-'+uuid(),canCreateProject:id===owner||id===other}));
const auth=createFixtureAuthenticator(identities);
const token=(id:string)=>identities.find(v=>v.id===id)!.token;
const base=(p:string)=>'http://sprite.internal/v1/gateway/'+p+'/synthetic';
const json=(x:unknown,status=200)=>Response.json(x,{status});
const limit:SponsorLimit={maxOperations:10,maxBytes:2_000_000,maxRecords:100,maxAudioMs:5000,maxSpeechChars:1000};
function wav(ms=500):Buffer {
  const count=ms*16, dataBytes=count*2,b=Buffer.alloc(44+dataBytes);
  b.write('RIFF');b.writeUInt32LE(36+dataBytes,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);
  b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);
  b.write('data',36);b.writeUInt32LE(dataBytes,40);return b;
}
async function setup(t:TestContext,opts:{auth?:Authenticator;budget?:Partial<Record<'box'|'pinecone'|'deepgram',Partial<SponsorLimit>>>;now?:()=>number;recordingMs?:number;caps?:SponsorHostProject['caps'];checkpoint?:boolean}={}){
  const tmp=await mkdtemp(join(tmpdir(),'merlin-sponsor-core-')),db=join(tmp,'db.sqlite');
  const first=new CoreStore(db),project=first.createProject('Synthetic studio',owner),foreign=first.createProject('Other synthetic tenant',other);
  first.setMember(project.id,owner,viewer,'viewer');first.setMember(project.id,owner,collab,'collaborator');
  const scope={projectId:project.id,tenantId:sponsorTenant(null,owner)};
  const prefix='/api/projects/'+project.id,sponsor=prefix+'/sponsors';
  const artifact=Buffer.from('PRIVATE_SYNTHETIC_ARTIFACT_CONTENT');
  const recording=wav(opts.recordingMs??500),speech=wav(100);
  const wire:{provider:string;path:string;method:string;bodyBytes:number}[]=[];
  const policyCalls:SponsorAuthorization[]=[];
  const index=new Map<string,Record<string,unknown>>();let boxFile:{id:string;name:string;folder:string;bytes:Buffer}|null=null;
  const controls:{failUpload:boolean;tamperDownload:boolean;denyStage:string;policyHook?:(a:SponsorAuthorization)=>Promise<void>|void;transcribeHook?:()=>Promise<void>;searchHook?:()=>Promise<void>;readbackHook?:()=>Promise<void>;tamperReadback?:boolean;uncertainUpsert?:boolean}={failUpload:false,tamperDownload:false,denyStage:''};
  const makeFetch=(provider:string):FetchLike=>async(url,init)=>{
    // Deliberately finite in-process transport: any unknown path fails rather
    // than falling back to a network or consuming credentials.
    assert(url.startsWith(base(provider)));assert.equal(init?.redirect,'manual');
    for(const key of ['authorization','api-key','x-api-key','cookie'])assert(!new Headers(init?.headers).has(key));
    const path=url.slice(base(provider).length);wire.push({provider,path,method:init?.method??'GET',bodyBytes:init?.body instanceof Uint8Array?init.body.byteLength:0});
    if(provider==='box'){
      if(path.startsWith('/upload/files/content')){
        if(controls.failUpload)throw Error('PRIVATE_VENDOR_ERROR');
        assert(init?.body instanceof Uint8Array);
        const body=Buffer.from(init!.body),text=body.toString('utf8'),attrs=text.match(/\r\n\r\n(\{[^\r\n]+\})\r\n/);
        assert(attrs);const meta=JSON.parse(attrs[1]!);assert.equal(meta.parent.id,'42');
        // The synthetic remote must retain bytes actually sent, not a known-good
        // fixture copy. A wrong multipart body must fail archive verification.
        const boundary=new Headers(init!.headers).get('content-type')?.match(/^multipart\/form-data; boundary=(.+)$/)?.[1];
        assert(boundary);
        const fileHeader=body.indexOf(Buffer.from('\r\n--'+boundary+'\r\nContent-Disposition: form-data; name="file";'));
        assert(fileHeader>=0);
        const separator=body.indexOf(Buffer.from('\r\n\r\n'),fileHeader);assert(separator>=0);
        const suffix=Buffer.from('\r\n--'+boundary+'--\r\n');
        assert(body.subarray(-suffix.length).equals(suffix));assert(separator+4<=body.length-suffix.length);
        const received=Buffer.from(body.subarray(separator+4,body.length-suffix.length));
        if(opts.checkpoint)assert.equal(JSON.parse(received.toString('utf8')).schema,'merlin.project-checkpoint/v1');
        else assert.deepEqual(received,artifact);
        boxFile={id:'123456',name:meta.name,folder:'42',bytes:received};return json({entries:[{id:boxFile.id}]},201);
      }
      assert(boxFile);
      if(path.startsWith('/2.0/files/123456?fields='))return json({id:boxFile.id,name:boxFile.name,parent:{id:boxFile.folder},size:boxFile.bytes.length,sha1:createHash('sha1').update(boxFile.bytes).digest('hex')});
      if(path==='/2.0/files/123456/content'){const out=new Uint8Array(boxFile.bytes);if(controls.tamperDownload)out[0]!^=1;return new Response(out);}
    }
    if(provider==='pinecone'){
      assert(path.startsWith('/indexes/merlin-memory/namespaces/'+pineconeNamespace(scope)+'/documents/'));
      const body=JSON.parse(String(init?.body));
      if(path.endsWith('/upsert')){for(const d of body.documents){assert.equal(d.tenantId,scope.tenantId);assert.equal(d.projectId,scope.projectId);index.set(d._id,d);}if(controls.uncertainUpsert)throw Error('synthetic ambiguous write');return json({upserted_count:body.documents.length},202);}
      if(path.endsWith('/fetch')){
        await controls.readbackHook?.();
        assert.equal(body.ids.length,1);const id=body.ids[0],doc=index.get(id);
        return json({namespace:pineconeNamespace(scope),documents:doc?{[id]:{...doc,...(controls.tamperReadback?{title:'tampered'}:{})}}:{}});
      }
      if(path.endsWith('/search')){
        assert.deepEqual(body.filter.$and.slice(0,2),[{tenantId:{$eq:scope.tenantId}},{projectId:{$eq:scope.projectId}}]);
        await controls.searchHook?.();
        return json({namespace:pineconeNamespace(scope),matches:[...index.values()].map(d=>({...d,_score:.9}))});
      }
    }
    if(provider==='deepgram'){
      const params=new URL(url).searchParams;assert.equal(params.get('mip_opt_out'),'true');
      if(path.startsWith('/v1/listen?')){
        assert.deepEqual(Buffer.from(init!.body as Uint8Array),recording);assert.equal(new Headers(init!.headers).get('content-type'),'audio/wav');
        await controls.transcribeHook?.();
        const long=opts.recordingMs&&opts.recordingMs>1000?opts.recordingMs/1000:0;
        return json({metadata:{request_id:'PRIVATE_VENDOR_ID'},results:{channels:[{alternatives:[{transcript:'PRIVATE_TRANSCRIPT_SENTINEL',words:[{word:'Private',start:.1,end:.2,confidence:.95,speaker:0},{word:'transcript',start:long?long-.3:.2,end:long?long-.1:.4,confidence:.9,speaker:0}]}]}]}});
      }
      if(path.startsWith('/v1/speak?')){assert.equal(JSON.parse(String(init!.body)).text,'PRIVATE_REPLY_SENTINEL');return new Response(new Uint8Array(speech),{headers:{'content-type':'audio/wav'}});}
    }
    throw Error('Unexpected synthetic route');
  };
  const config:SponsorHostConfig={mode:'fixture',projects:[{projectId:project.id,ownerId:owner,connectors:{
    box:{gateway:new GatewayClient('box',base('box'),makeFetch('box')),folderId:'42'},
    pinecone:{gateway:new GatewayClient('pinecone',base('pinecone'),makeFetch('pinecone')),indexName:'merlin-memory'},
    deepgram:{gateway:new GatewayClient('deepgram',base('deepgram'),makeFetch('deepgram'))}},
    limits:{box:{...limit,...opts.budget?.box},pinecone:{...limit,...opts.budget?.pinecone},deepgram:{...limit,...opts.budget?.deepgram}},caps:opts.caps}],
    authorize:async(a)=>{policyCalls.push(a);await controls.policyHook?.(a);return a.actorId===owner&&a.stage!==controls.denyStage;},now:opts.now??(()=>Date.parse('2026-12-27T06:00:00Z'))};
  const open=async(store:CoreStore)=>{
    const core=createCoreServer({store,auth:opts.auth??auth,sponsorHost:config});core.server.listen(0,'127.0.0.1');await once(core.server,'listening');
    const address=core.server.address();assert(address&&typeof address==='object');const origin='http://127.0.0.1:'+address.port;
    async function req(path:string,body?:unknown,actor=owner){
      const response=await fetch(origin+path,{headers:{authorization:'Bearer '+token(actor),...(body===undefined?{}:{'content-type':'application/json'})},method:body===undefined?'GET':'POST',...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(5000)});
      return {status:response.status,data:await response.json() as any,cache:response.headers.get('cache-control')};
    }
    return {core,store,req,origin,close:async()=>{await core.stop();store.close();}};
  };
  let x=await open(first),closed=false;t.after(async()=>{if(!closed)await x.close();await rm(tmp,{recursive:true,force:true});});
  const restart=async()=>{await x.close();closed=true;x=await open(new CoreStore(db));closed=false;return x;};
  async function approveArtifact(){
    const surface:Surface={id:'preview',projectId:project.id,kind:'preview',title:'Synthetic artifact',revision:0,state:{},actions:[],artifact:{id:'artifact',kind:'image',uri:'artifact://preview',revision:2,sha256:sha(artifact)}};
    x.core.registerSurface(project.id,surface);
    const result=await x.req(sponsor+'/artifacts/approve',{surfaceId:surface.id,expectedSurfaceRevision:0,filename:'test.txt',mimeType:'text/plain',bytesBase64:artifact.toString('base64')});
    assert.equal(result.status,201,JSON.stringify(result.data));return {surface,approval:result.data.artifact};
  }
  async function requirement(spec:any={kind:'correction',direction:'Keep the button target visible'}){
    const e=await x.req(prefix+'/events',{type:'user.direction',payload:{text:'Synthetic approved requirement evidence'}});
    assert.equal(e.status,201);
    const r=await x.req(prefix+'/requirements',{title:'Approved correction',spec,evidenceIds:[e.data.event.id]});
    assert.equal(r.status,201);
    const approved=await x.req(prefix+'/requirements/'+r.data.requirement.id+'/approve',{});
    assert.equal(approved.status,200);
    return {requirementId:r.data.requirement.id,expectedRevision:approved.data.event.seq};
  }
  return {current:()=>x,restart,project,foreign,prefix,sponsor,scope,config,artifact,recording,speech,wire,index,controls,policyCalls,approveArtifact,requirement};
}

test('Core sponsor routes are disabled by default, scoped to owner, and fixture cannot masquerade as live',async(t)=>{
  const h=await setup(t);const x=h.current(),p=h.sponsor;
  assert.equal((await x.req(p)).data.enabled,true);assert.equal((await x.req(p)).data.mode,'fixture');
  assert.equal((await x.req(p)).data.previewArchive,false);
  assert.equal((await x.req(p+'/artifacts/preview/prepare',{})).status,403);
  assert.equal((await x.req(p,undefined,viewer)).status,403);assert.equal((await x.req(p+'/memory/search',{requestId:uuid(),query:'test'},collab)).status,403);
  assert.equal((await x.req('/api/projects/'+h.project.id+'/sponsors',undefined,other)).status,404);
  assert.equal((await x.req('/api/projects/'+h.foreign.id+'/sponsors',undefined,other)).data.mode,'disabled');
  assert.throws(()=>createCoreServer({store:x.store,auth,sponsorHost:{...h.config,mode:'live'}}),/authentication mode/);
  const disabledStore=new CoreStore(':memory:');const disabledProject=disabledStore.createProject('Disabled',owner),disabled=createCoreServer({store:disabledStore,auth});
  disabled.server.listen(0,'127.0.0.1');await once(disabled.server,'listening');
  const addr=disabled.server.address();assert(addr&&typeof addr==='object');const origin='http://127.0.0.1:'+addr.port;
  try{
    const headers={authorization:'Bearer '+token(owner),'content-type':'application/json'};
    const status=await fetch(origin+'/api/projects/'+disabledProject.id+'/sponsors',{headers});assert.equal((await status.json() as any).mode,'disabled');
    const op=await fetch(origin+'/api/projects/'+disabledProject.id+'/sponsors/memory/search',{method:'POST',headers,body:JSON.stringify({requestId:uuid(),query:'denied'})});assert.equal(op.status,503);
  }finally{await disabled.stop();disabledStore.close();}
  assert.equal(h.wire.length,0);
});

test('Box archives only an owner-approved exact current Surface digest; restart preserves pin, receipt, budget and guarded retrieval via real HTTP',async(t)=>{
  const h=await setup(t);let x=h.current();const p=h.sponsor;
  const {surface,approval}=await h.approveArtifact();assert.equal(approval.sha256,sha(h.artifact));
  const archive={requestId:uuid(),artifactId:'artifact',expectedRevision:2,bytesBase64:h.artifact.toString('base64')};
  assert.equal((await x.req(p+'/artifacts/archive',{...archive,bytesBase64:Buffer.from('tampered').toString('base64')})).status,409);
  assert.equal((await x.req(p+'/artifacts/archive',{...archive,folderId:'666'})).status,400);
  assert.equal(h.wire.length,0);
  const r=await x.req(p+'/artifacts/archive',archive);assert.equal(r.status,200,JSON.stringify(r.data));
  assert.equal(r.data.evidence.result,'synthetic-fixture');assert.equal(r.data.evidence.mode,'fixture');assert.equal(r.data.evidence.refs[0].sha256,sha(h.artifact));
  assert(!JSON.stringify(r.data).includes('123456'));assert(!JSON.stringify(r.data).includes('sprite.internal'));
  const op=await x.req(p+'/operations/'+archive.requestId);assert.equal(op.status,200);assert.equal(op.data.operation.status,'complete');assert.deepEqual(op.data.operation.evidence,r.data.evidence);
  assert.equal(r.data.evidence.metrics.metadataVerified,true);
  assert.equal(r.data.evidence.metrics.pinId,r.data.pinId);
  assert.equal(r.data.evidence.refs[0].approvalId,approval.approvalId);
  const post=h.wire.find(v=>v.provider==='box'&&v.method==='POST');assert(post);
  const usage=(await x.req(p)).data.usage.box;
  assert.deepEqual(usage,{operations:1,bytes:post.bodyBytes,records:0,audioMs:0,speechChars:0});
  // Close the HTTP Core and SQLite store and reconstruct both; the remote
  // fixture alone survives. No re-approval, re-upload or in-memory pin seed.
  const beforeRestart=h.wire.length;
  x=await h.restart();
  assert.deepEqual((await x.req(p)).data.usage.box,usage);
  const persisted=await x.req(p+'/operations/'+archive.requestId);assert.equal(persisted.status,200);assert.deepEqual(persisted.data.operation,op.data.operation);
  assert.equal((await x.req(p+'/operations/'+archive.requestId,undefined,viewer)).status,403);
  assert.equal(h.wire.length,beforeRestart);
  const retrieve={requestId:uuid(),artifactId:'artifact',expectedRevision:2};
  const downloaded=await x.req(p+'/artifacts/retrieve',retrieve);
  assert.equal(downloaded.status,200,JSON.stringify(downloaded.data));assert.equal(downloaded.cache,'no-store');assert.equal(downloaded.data.bytesBase64,h.artifact.toString('base64'));
  assert.equal(sha(Buffer.from(downloaded.data.bytesBase64,'base64')),approval.sha256);
  assert.equal(downloaded.data.evidence.metrics.digestVerified,true);
  assert.equal(downloaded.data.evidence.metrics.pinId,r.data.pinId);
  assert.deepEqual(downloaded.data.evidence.refs,r.data.evidence.refs);
  const retrievalReceipt=await x.req(p+'/operations/'+retrieve.requestId);assert.equal(retrievalReceipt.status,200);
  assert.equal(retrievalReceipt.data.operation.status,'complete');
  assert.deepEqual(retrievalReceipt.data.operation.evidence,downloaded.data.evidence);
  assert.doesNotMatch(JSON.stringify(retrievalReceipt.data),/PRIVATE_SYNTHETIC_ARTIFACT_CONTENT|bytesBase64|123456|sprite\.internal/);
  assert.deepEqual((await x.req(p)).data.usage.box,{...usage,operations:2,bytes:usage.bytes+h.artifact.length});
  const beforeReplay=h.wire.length;
  assert.equal((await x.req(p+'/artifacts/archive',archive)).status,409);
  assert.equal((await x.req(p+'/artifacts/archive',{...archive,requestId:uuid()})).status,409);
  assert.equal(h.wire.length,beforeReplay);
  assert.equal(h.wire.filter(v=>v.provider==='box'&&v.method==='POST').length,1);
  h.controls.tamperDownload=true;assert.equal((await x.req(p+'/artifacts/retrieve',{requestId:uuid(),artifactId:'artifact',expectedRevision:2})).status,409);h.controls.tamperDownload=false;
  // Trusted renderer advances the artifact surface; old exact approval no longer current.
  x.core.registerSurface(h.project.id,{...surface,state:{changed:true}},0);
  const before=h.wire.length;
  assert.equal((await x.req(p+'/artifacts/retrieve',{requestId:uuid(),artifactId:'artifact',expectedRevision:2})).status,403);
  assert.equal(h.wire.length,before);
  const publicView=await x.req(h.prefix,undefined,collab);assert(!JSON.stringify(publicView.data).includes('PRIVATE_SYNTHETIC_ARTIFACT_CONTENT'));
});

test('uncertain archive is fenced by request and exact resource revision across Core restart; budget remains used',async(t)=>{
  const h=await setup(t);let x=h.current(),p=h.sponsor;
  await h.approveArtifact();h.controls.failUpload=true;
  const body={requestId:uuid(),artifactId:'artifact',expectedRevision:2,bytesBase64:h.artifact.toString('base64')};
  const r=await x.req(p+'/artifacts/archive',body);assert.equal(r.status,502,JSON.stringify(r.data));assert(!JSON.stringify(r.data).includes('PRIVATE_VENDOR_ERROR'));
  assert.equal((await x.req(p+'/operations/'+body.requestId)).data.operation.status,'uncertain');
  assert.equal((await x.req(p)).data.usage.box.operations,1);
  x=await h.restart();h.controls.failUpload=false;
  assert.equal((await x.req(p+'/operations/'+body.requestId)).data.operation.status,'uncertain');
  assert.equal((await x.req(p+'/artifacts/archive',body)).status,409);
  assert.equal((await x.req(p+'/artifacts/archive',{...body,requestId:uuid()})).status,409);
  assert.equal(h.wire.filter(v=>v.path.startsWith('/upload/')).length,1);
  assert.equal((await x.req(p)).data.usage.box.operations,1);
});

test('Pinecone indexes approved canonical requirement event revision only, with explicit memory approval, and never releases revoked hits',async(t)=>{
  const h=await setup(t);const x=h.current(),p=h.sponsor;
  const source=await h.requirement();
  const indexBody={requestId:uuid(),...source};
  assert.equal((await x.req(p+'/memory/index',indexBody)).status,409);
  assert.equal((await x.req(p+'/memory/approve',{...source,expectedRevision:source.expectedRevision+1})).status,409);
  assert.equal((await x.req(p+'/memory/approve',{...source,body:'INJECTED_TEXT'})).status,400);
  const eligible=(await x.req(p+'/memory/sources')).data.sources;assert.equal(eligible[0].grantStatus,'not-approved-for-memory');
  const grant=await x.req(p+'/memory/approve',source);assert.equal(grant.status,201);
  const indexed=await x.req(p+'/memory/index',indexBody);assert.equal(indexed.status,200,JSON.stringify(indexed.data));
  assert.equal(indexed.data.evidence.refs[0].id,source.requirementId);assert.equal(indexed.data.evidence.refs[0].approvalId,grant.data.approval.approvalId);
  const captured=[...h.index.values()][0]!;assert.equal(captured.sourceId,source.requirementId);assert.match(String(captured.body),/Keep the button target visible/);
  const search=await x.req(p+'/memory/search',{requestId:uuid(),query:'button'});assert.equal(search.status,200);assert.equal(search.data.hits.length,1);
  assert.equal(search.data.hits[0].sourceId,source.requirementId);
  const replay=await x.req(p+'/memory/index',{...indexBody,requestId:uuid()});assert.equal(replay.status,409);
  await x.req(p+'/memory/revoke',source);
  const revoked=await x.req(p+'/memory/search',{requestId:uuid(),query:'button'});assert.equal(revoked.status,200);assert.deepEqual(revoked.data.hits,[]);
  assert.equal(h.wire.filter(v=>v.path.endsWith('/upsert')).length,1);
  const secret=await h.requirement({kind:'correction',apiKey:'SYNTHETIC_DENIED_KEY'});
  assert.equal((await x.req(p+'/memory/approve',secret)).status,409);
});

test('durable budget ceilings survive Core restart and deny provider dispatch before any extra POST',async(t)=>{
  const h=await setup(t,{budget:{pinecone:{maxOperations:1}}});let x=h.current(),p=h.sponsor;
  const source=await h.requirement();await x.req(p+'/memory/approve',source);
  assert.equal((await x.req(p+'/memory/index',{requestId:uuid(),...source})).status,200);
  x=await h.restart();assert.equal((await x.req(p)).data.usage.pinecone.operations,1);
  const requestId=uuid(),denied=await x.req(p+'/memory/search',{requestId,query:'budget denial'});
  assert.equal(denied.status,403,JSON.stringify(denied.data));
  assert.equal(h.wire.filter(v=>v.provider==='pinecone').length,1);
  assert.equal((await x.req(p+'/operations/'+requestId)).data.operation.status,'uncertain');
});

test('registered measured WAV and exact self-consent gate word-timed private transcript and approved private speech',async(t)=>{
  const h=await setup(t);let x=h.current(),p=h.sponsor;
  const capture={utteranceId:'take',revision:1,bytesBase64:h.recording.toString('base64'),selfRecorded:true};
  assert.equal((await x.req(p+'/voice/captures/register',{...capture,durationMs:1})).status,400);
  assert.equal((await x.req(p+'/voice/captures/register',{...capture,selfRecorded:false})).status,403);
  const registered=await x.req(p+'/voice/captures/register',capture);assert.equal(registered.status,201,JSON.stringify(registered.data));
  const c=registered.data.capture;assert.equal(c.durationMs,500);assert.equal(c.sha256,sha(h.recording));assert.equal(c.consentStatus,'pending');
  const transcribe={requestId:uuid(),utteranceId:'take',expectedRevision:1,bytesBase64:h.recording.toString('base64')};
  assert.equal((await x.req(p+'/voice/captures/transcribe',transcribe)).status,403);
  assert.equal((await x.req(p+'/voice/consents/grant',{consentId:c.consentId,sha256:'0'.repeat(64),confirm:true})).status,409);
  assert.equal((await x.req(p+'/voice/consents/grant',{consentId:c.consentId,sha256:c.sha256,confirm:true},collab)).status,403);
  assert.equal(h.wire.length,0);
  assert.equal((await x.req(p+'/voice/consents/grant',{consentId:c.consentId,sha256:c.sha256,confirm:true})).status,200);
  x=await h.restart();
  const transcriptResult=await x.req(p+'/voice/captures/transcribe',transcribe);assert.equal(transcriptResult.status,200,JSON.stringify(transcriptResult.data));assert.equal(transcriptResult.cache,'no-store');
  assert.equal(transcriptResult.data.transcript.sourceMode,'fixture');assert.equal(transcriptResult.data.transcript.transcript,'PRIVATE_TRANSCRIPT_SENTINEL');
  assert.deepEqual(transcriptResult.data.transcript.words.map((w:any)=>[w.start,w.end]),[[.1,.2],[.2,.4]]);
  assert.equal(transcriptResult.data.transcript.speakerLabels,'unverified-acoustic-labels');assert.equal(transcriptResult.data.evidence.result,'synthetic-fixture');
  const reply=await x.req(p+'/voice/replies/approve',{replyId:'reply',revision:1,text:'PRIVATE_REPLY_SENTINEL'});assert.equal(reply.status,201);
  const s=reply.data.reply;
  const speak={requestId:uuid(),replyId:'reply',expectedRevision:1};
  assert.equal((await x.req(p+'/voice/replies/speak',speak)).status,403);
  assert.equal((await x.req(p+'/voice/consents/grant',{consentId:s.consentId,sha256:s.sha256,confirm:true})).status,200);
  const audio=await x.req(p+'/voice/replies/speak',speak);assert.equal(audio.status,200,JSON.stringify(audio.data));
  assert.equal(audio.data.audioBase64,h.speech.toString('base64'));assert.equal(audio.data.evidence.result,'synthetic-fixture');
  assert.equal((await x.req(p+'/voice/replies/speak',{...speak,requestId:uuid()})).status,409);
  const publicView=await x.req(h.prefix,undefined,collab),events=await x.req(h.prefix+'/events',undefined,viewer),operation=await x.req(p+'/operations/'+transcribe.requestId);
  for(const v of [publicView.data,events.data,operation.data])assert.doesNotMatch(JSON.stringify(v),/PRIVATE_TRANSCRIPT_SENTINEL|PRIVATE_REPLY_SENTINEL|PRIVATE_VENDOR_ID/);
  assert.equal((await x.req(p+'/operations/'+transcribe.requestId,undefined,viewer)).status,403);
  assert.equal((await x.req(p)).data.usage.deepgram.audioMs,500);
});

test('consent revoked while provider works releases no transcript, retains uncertain fence and cannot retry new ID',async(t)=>{
  const h=await setup(t);const x=h.current(),p=h.sponsor;
  const r=await x.req(p+'/voice/captures/register',{utteranceId:'take',revision:1,bytesBase64:h.recording.toString('base64'),selfRecorded:true});const c=r.data.capture;
  await x.req(p+'/voice/consents/grant',{consentId:c.consentId,sha256:c.sha256,confirm:true});
  h.controls.transcribeHook=async()=>{const revoked=await x.req(p+'/voice/consents/revoke',{consentId:c.consentId});assert.equal(revoked.status,200);};
  const body={requestId:uuid(),utteranceId:'take',expectedRevision:1,bytesBase64:h.recording.toString('base64')};
  const reply=await x.req(p+'/voice/captures/transcribe',body);assert.equal(reply.status,403,JSON.stringify(reply.data));
  assert(!JSON.stringify(reply.data).includes('PRIVATE_TRANSCRIPT_SENTINEL'));
  assert.equal((await x.req(p+'/operations/'+body.requestId)).data.operation.status,'uncertain');
  assert.equal((await x.req(p+'/voice/captures/transcribe',{...body,requestId:uuid()})).status,403);
  assert.equal(h.wire.filter(v=>v.path.startsWith('/v1/listen')).length,1);
  assert.equal((await x.req(p+'/voice/consents/grant',{consentId:c.consentId,sha256:c.sha256,confirm:true})).status,409);
});

test('current owner ceiling rechecked after asynchronous host policy, so downgrade denies provider dispatch',async(t)=>{
  let revoked=false;
  const dynamic:Authenticator={...auth,async authenticate(headers){
    const principal=await auth.authenticate(headers);
    return principal&&principal.id===owner&&revoked?{...principal,roleCeiling:'viewer'}:principal;
  }};
  const h=await setup(t,{auth:dynamic}),x=h.current(),p=h.sponsor;
  const source=await h.requirement();await x.req(p+'/memory/approve',source);
  h.controls.policyHook=a=>{if(a.stage==='provider')revoked=true;};
  const requestId=uuid();
  const result=await x.req(p+'/memory/index',{...source,requestId});assert.equal(result.status,403,JSON.stringify(result.data));assert.equal(h.wire.length,0);
  assert.equal((await x.req(p)).status,403);
  revoked=false;h.controls.policyHook=undefined;
  assert.equal((await x.req(p+'/operations/'+requestId)).data.operation.status,'uncertain');
  assert.equal((await x.req(p+'/memory/index',{...source,requestId:uuid()})).status,409);
});

test('scoped external sponsor bindings deny another tenant and live policy defaults to no dispatch; injected/ambiguous configs rejected',async()=>{
  const store=new CoreStore(':memory:');
  const a=store.createProject('Tenant A','external-owner','tenant-a'),b=store.createProject('Tenant B','external-owner','tenant-b');
  // Same local subject token string across two trusted synthetic tenants is
  // intentionally used to prove scope is independent of raw membership.
  const external:Authenticator={mode:'external',authenticate(headers){
    if(headers.authorization==='Bearer tenant-a'||headers.authorization==='Bearer tenant-b')
      return {id:'external-owner',authScope:headers.authorization.slice(7),canCreateProject:true,roleCeiling:'owner'};
    return null;
  }};
  let attempted=0;const old=globalThis.fetch;
  globalThis.fetch=async()=>{attempted++;throw Error('INERT_NATIVE_SENTINEL');};
  let native:GatewayClient;try{native=new GatewayClient('pinecone',base('pinecone'));}finally{globalThis.fetch=old;}
  const binding={projectId:a.id,ownerId:'external-owner',connectors:{pinecone:{gateway:native,indexName:'merlin-memory'}},limits:{box:limit,pinecone:limit,deepgram:limit}};
  const config:SponsorHostConfig={mode:'live',projects:[binding],authorize:()=>false};
  const fake=new GatewayClient('pinecone',base('pinecone'),async()=>{attempted++;return json({});});
  assert.throws(()=>createCoreServer({store,auth:external,sponsorHost:{...config,projects:[{...binding,connectors:{pinecone:{gateway:fake,indexName:'merlin-memory'}}}]}}),/native gateway/);
  assert.throws(()=>createCoreServer({store,auth:external,sponsorHost:{...config,projects:[binding,binding]}}),/Ambiguous/);
  assert.throws(()=>createCoreServer({store,auth:external,sponsorHost:{...config,projects:[{...binding,previewArchive:{workerId:'fixture-worker',approvedHtmlSha256:['a'.repeat(64)]}}]}}),/local fixture Box/);
  const core=createCoreServer({store,auth:external,sponsorHost:config});
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const address=core.server.address();assert(address&&typeof address==='object');
  const origin='http://127.0.0.1:'+address.port,path='/api/projects/'+a.id+'/sponsors';
  try{
    const get=await fetch(origin+path,{headers:{authorization:'Bearer tenant-a'}});assert.equal(get.status,200);assert.equal((await get.json() as any).mode,'live');
    assert.equal((await fetch(origin+path,{headers:{authorization:'Bearer tenant-b'}})).status,404);
    assert.equal((await fetch(origin+'/api/projects/'+b.id+'/sponsors',{headers:{authorization:'Bearer tenant-a'}})).status,404);
    const denied=await fetch(origin+path+'/memory/search',{method:'POST',headers:{authorization:'Bearer tenant-a','content-type':'application/json'},body:JSON.stringify({requestId:uuid(),query:'denied by operator'})});
    assert.equal(denied.status,403);assert.equal(attempted,0);
  }finally{await core.stop();store.close();}
});
test('expired consent, wrong recording bytes and unconfigured connectors cannot dispatch any provider operation',async(t)=>{
  let now=Date.parse('2026-12-27T06:00:00Z');
  const h=await setup(t,{now:()=>now}),x=h.current(),p=h.sponsor;
  const result=await x.req(p+'/voice/captures/register',{utteranceId:'take',revision:1,bytesBase64:h.recording.toString('base64'),selfRecorded:true});const c=result.data.capture;
  await x.req(p+'/voice/consents/grant',{consentId:c.consentId,sha256:c.sha256,confirm:true});
  const changed=Buffer.from(h.recording);changed[changed.length-1]=1;
  const body={requestId:uuid(),utteranceId:'take',expectedRevision:1,bytesBase64:h.recording.toString('base64')};
  assert.equal((await x.req(p+'/voice/captures/transcribe',{...body,bytesBase64:changed.toString('base64')})).status,409);
  now+=600001;
  assert.equal((await x.req(p+'/voice/captures/transcribe',body)).status,409);
  assert.equal(h.wire.length,0);
  const missingStore=new CoreStore(':memory:'),project=missingStore.createProject('Missing connectors',owner);
  const core=createCoreServer({store:missingStore,auth,sponsorHost:{mode:'fixture',authorize:()=>true,projects:[{projectId:project.id,ownerId:owner,connectors:{},limits:{box:limit,pinecone:limit,deepgram:limit}}]}});
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const address=core.server.address();assert(address&&typeof address==='object');
  try{
    const req=await fetch('http://127.0.0.1:'+address.port+'/api/projects/'+project.id+'/sponsors/memory/search',{method:'POST',headers:{authorization:'Bearer '+token(owner),'content-type':'application/json'},body:JSON.stringify({requestId:uuid(),query:'unconfigured'})});
    assert.equal(req.status,503);
  }finally{await core.stop();missingStore.close();}
});

function partialRequestStatus(origin:string,path:string,headers:Record<string,string>):Promise<number>{
  // Send headers only, deliberately withhold the body. A preallocation or
  // authorization denial must respond without waiting for the advertised bytes.
  return new Promise((resolve,reject)=>{
    let finished=false;
    const req=httpRequest(origin+path,{method:'POST',headers},res=>{
      finished=true;const status=res.statusCode??0;res.resume();
      res.once('end',()=>{resolve(status);req.destroy();});
    });
    req.setTimeout(3000,()=>req.destroy(new Error('Server buffered body before admission or size check')));
    req.on('continue',()=>req.destroy(new Error('Unauthorized or oversized request received 100 Continue')));
    req.on('error',e=>{if(!finished)reject(e);});req.flushHeaders();
  });
}
function streamedRequestStatus(origin:string,path:string,headers:Record<string,string>,payload:Buffer):Promise<number>{
  return new Promise((resolve,reject)=>{
    let finished=false;
    const req=httpRequest(origin+path,{method:'POST',headers},res=>{
      finished=true;const status=res.statusCode??0;res.resume();res.once('end',()=>resolve(status));
    });
    req.setTimeout(3000,()=>req.destroy(new Error('Streamed upload did not settle')));
    req.on('error',e=>{if(!finished)reject(e);});
    // No Content-Length; exercise the incremental stream cap, not just headers.
    for(let offset=0;offset<payload.length;offset+=65536)req.write(payload.subarray(offset,offset+65536));
    req.end();
  });
}

test('30-second 16k mono PCM WAV crosses actual voice JSON ingress, exact digest and consent, with one provider receipt only',async(t)=>{
  const h=await setup(t,{recordingMs:30_000,budget:{deepgram:{maxAudioMs:60_000,maxBytes:4_000_000}}});
  const x=h.current(),p=h.sponsor,encoded=h.recording.toString('base64');
  assert.equal(h.recording.length,960044);assert(h.recording.length<VOICE_CAPTURE_MAX_BYTES);
  assert.deepEqual((await x.req(p)).data.voiceCapture,{maxBytes:VOICE_CAPTURE_MAX_BYTES,maxDurationMs:VOICE_CAPTURE_MAX_MS,maxJsonBytes:VOICE_CAPTURE_MAX_JSON_BYTES});
  const b={utteranceId:'long-owner-take',revision:1,bytesBase64:encoded,selfRecorded:true};
  const registered=await x.req(p+'/voice/captures/register',b);assert.equal(registered.status,201,JSON.stringify(registered.data));
  const capture=registered.data.capture;
  assert.equal(capture.durationMs,VOICE_CAPTURE_MAX_MS);assert.equal(capture.sha256,sha(h.recording));assert.equal(capture.consentStatus,'pending');
  const body={requestId:uuid(),utteranceId:b.utteranceId,expectedRevision:1,bytesBase64:encoded};
  assert.equal((await x.req(p+'/voice/captures/transcribe',body)).status,403);
  assert.equal(h.wire.length,0);
  const grant=await x.req(p+'/voice/consents/grant',{consentId:capture.consentId,sha256:capture.sha256,confirm:true});assert.equal(grant.status,200);
  const tr=await x.req(p+'/voice/captures/transcribe',body);assert.equal(tr.status,200,JSON.stringify(tr.data));
  assert.equal(tr.cache,'no-store');assert.equal(tr.data.transcript.durationMs,30_000);assert.equal(tr.data.transcript.sha256,capture.sha256);
  assert.deepEqual(tr.data.transcript.words.map((w:any)=>[w.start,w.end]),[[.1,.2],[29.7,29.9]]);
  assert.equal(tr.data.evidence.result,'synthetic-fixture');assert.equal((await x.req(p)).data.usage.deepgram.audioMs,30_000);
  assert.equal((await x.req(p+'/voice/captures/transcribe',body)).status,409);
  assert.equal((await x.req(p+'/voice/captures/transcribe',{...body,requestId:uuid()})).status,409);
  assert.equal(h.wire.filter(w=>w.path.startsWith('/v1/listen')).length,1);
  const status=await x.req(p+'/operations/'+body.requestId);
  assert.equal(status.data.operation.status,'complete');assert.equal(status.data.operation.evidence.refs[0].sha256,capture.sha256);
  assert.doesNotMatch(JSON.stringify(status.data),/PRIVATE_TRANSCRIPT_SENTINEL|bytesBase64/);
  assert.equal((await x.req(p+'/operations/'+body.requestId,undefined,viewer)).status,403);
  assert.doesNotMatch(JSON.stringify((await x.req(h.prefix,undefined,collab)).data),/PRIVATE_TRANSCRIPT_SENTINEL|bytesBase64/);
  // Generic and Box artifact body caps are unchanged.
  assert.equal((await x.req(h.prefix+'/events',{type:'user.direction',payload:{text:encoded}})).status,413);
  assert.equal((await x.req(p+'/artifacts/approve',{surfaceId:'unused',expectedSurfaceRevision:0,filename:'voice.wav',mimeType:'audio/wav',bytesBase64:encoded})).status,413);
  assert.equal((await x.req(p+'/voice/captures/another-operation',b)).status,413);
});

test('20-second upload remains consent-bound; revocation during provider work returns no transcript and fences retries',async(t)=>{
  const h=await setup(t,{recordingMs:20_000,budget:{deepgram:{maxAudioMs:60_000,maxBytes:4_000_000}}});
  const x=h.current(),p=h.sponsor,bytesBase64=h.recording.toString('base64');
  const registered=await x.req(p+'/voice/captures/register',{utteranceId:'long-revoked',revision:1,bytesBase64,selfRecorded:true});assert.equal(registered.status,201);
  const capture=registered.data.capture;assert.equal(capture.durationMs,20_000);
  await x.req(p+'/voice/consents/grant',{consentId:capture.consentId,sha256:capture.sha256,confirm:true});
  h.controls.transcribeHook=async()=>{assert.equal((await x.req(p+'/voice/consents/revoke',{consentId:capture.consentId})).status,200);};
  const body={requestId:uuid(),utteranceId:'long-revoked',expectedRevision:1,bytesBase64};
  const denied=await x.req(p+'/voice/captures/transcribe',body);assert.equal(denied.status,403);
  assert.doesNotMatch(JSON.stringify(denied.data),/PRIVATE_TRANSCRIPT_SENTINEL/);
  assert.equal((await x.req(p+'/operations/'+body.requestId)).data.operation.status,'uncertain');
  assert.equal((await x.req(p+'/voice/captures/transcribe',{...body,requestId:uuid()})).status,403);
  assert.equal(h.wire.filter(w=>w.path.startsWith('/v1/listen')).length,1);
});

test('large voice ingress enforces exact decoded byte and frame duration caps plus canonical PCM format',async(t)=>{
  const h=await setup(t),x=h.current(),p=h.sponsor;
  const register=(blob:Buffer|string)=>x.req(p+'/voice/captures/register',{utteranceId:uuid(),revision:1,bytesBase64:typeof blob==='string'?blob:blob.toString('base64'),selfRecorded:true});
  assert.equal((await register(wav(30_001))).status,413);
  // This decoded length shares the same encoded allocation ceiling as the
  // exact max bytes, forcing the post-decode check rather than header check.
  const oversized=Buffer.alloc(VOICE_CAPTURE_MAX_BYTES+1);
  assert.equal(oversized.toString('base64').length,Math.ceil(VOICE_CAPTURE_MAX_BYTES/3)*4);
  assert.equal((await register(oversized)).status,413);
  const stereo=wav(100);stereo.writeUInt16LE(2,22);
  const badRiff=wav(100);badRiff.writeUInt32LE(36,4);
  const badFrames=wav(100);badFrames.writeUInt16LE(4,32);
  const badRate=wav(100);badRate.writeUInt32LE(8000,24);
  const badPcm=wav(100);badPcm.writeUInt16LE(3,20);
  const oddData=wav(100);oddData.writeUInt32LE(oddData.length-45,40);
  for(const invalid of [stereo,badRiff,badFrames,badRate,badPcm,oddData])assert.equal((await register(invalid)).status,400);
  const original=wav(100).toString('base64');
  for(const invalid of ['data:audio/wav;base64,'+original,original+' ',original.slice(0,-1)])assert.equal((await register(invalid)).status,400);
  assert.equal(h.wire.length,0);
});

test('voice header and streamed byte ceilings enforce early rejection; cookie-style owner checked before reading body',async(t)=>{
  // This local fixture auth deliberately exposes browserOrigin so Core uses
  // the same POST body ordering branch as a cookie-backed external auth.
  const browserOrigin='https://merlin-staging.example.invalid';
  const h=await setup(t,{auth:{...auth,browserOrigin}}),x=h.current(),path=h.sponsor+'/voice/captures/register';
  const headers={'content-type':'application/json',origin:browserOrigin};
  assert.equal(await partialRequestStatus(x.origin,path,{...headers,authorization:'Bearer '+token(owner),'content-length':String(VOICE_CAPTURE_MAX_JSON_BYTES+1)}),413);
  assert.equal(await partialRequestStatus(x.origin,path,{...headers,authorization:'Bearer '+token(viewer),'content-length':'1000000'}),403);
  assert.equal(await partialRequestStatus(x.origin,path,{...headers,authorization:'Bearer '+token(viewer),'content-length':'1000000',expect:'100-continue'}),403);
  assert.equal(await partialRequestStatus(x.origin,path,{...headers,authorization:'Bearer '+token(owner),'content-length':String(VOICE_CAPTURE_MAX_JSON_BYTES+1),expect:'100-continue'}),413);
  assert.equal(await partialRequestStatus(x.origin,path,{...headers,'content-length':'1000000'}),401);
  assert.equal(await streamedRequestStatus(x.origin,path,{...headers,authorization:'Bearer '+token(owner)},Buffer.alloc(VOICE_CAPTURE_MAX_JSON_BYTES+1,0x20)),413);
  assert.equal(h.wire.length,0);
  const payload=Buffer.from(JSON.stringify({utteranceId:'expect-admitted',revision:1,bytesBase64:wav(20_000).toString('base64'),selfRecorded:true}));
  const allowed=await new Promise<number>((resolve,reject)=>{
    const req=httpRequest(x.origin+path,{method:'POST',headers:{...headers,authorization:'Bearer '+token(owner),'content-length':String(payload.length),expect:'100-continue'}},res=>{
      const status=res.statusCode??0;res.resume();res.once('end',()=>resolve(status));
    });
    req.on('continue',()=>req.end(payload));req.on('error',reject);req.setTimeout(3000,()=>req.destroy(new Error('Admitted Expect upload stalled')));
    req.flushHeaders();
  });
  assert.equal(allowed,201);
});

test('operator project audio caps can tighten the dedicated header and measured duration limits',async(t)=>{
  const h=await setup(t,{caps:{audioBytes:48_000,audioMs:1000}}),x=h.current(),p=h.sponsor;
  const path=p+'/voice/captures/register',headers={'content-type':'application/json',authorization:'Bearer '+token(owner)};
  assert.deepEqual((await x.req(p)).data.voiceCapture,{maxBytes:48_000,maxDurationMs:1000,maxJsonBytes:voiceCaptureJsonLimit(48_000)});
  assert.equal(await partialRequestStatus(x.origin,path,{...headers,'content-length':String(voiceCaptureJsonLimit(48_000)+1)}),413);
  assert.equal((await x.req(path,{utteranceId:'too-long',revision:1,bytesBase64:wav(1200).toString('base64'),selfRecorded:true})).status,413);
  assert.equal((await x.req(path,{utteranceId:'within-cap',revision:1,bytesBase64:wav(1000).toString('base64'),selfRecorded:true})).status,201);
  assert.equal(h.wire.length,0);
});

test('owner revoked between initial large upload authorization and completed body cannot register capture',async(t)=>{
  let armed=false,count=0;
  const authDynamic:Authenticator={...auth,async authenticate(headers){
    const principal=await auth.authenticate(headers);
    if(principal?.id===owner&&armed&&++count>=2)return {...principal,roleCeiling:'viewer'};
    return principal;
  }};
  const h=await setup(t,{auth:authDynamic,recordingMs:20_000}),x=h.current(),path=h.sponsor+'/voice/captures/register';
  const body={utteranceId:'role-race',revision:1,bytesBase64:h.recording.toString('base64'),selfRecorded:true};
  armed=true;assert.equal((await x.req(path,body)).status,403);assert(count>=2);
  armed=false;const retry=await x.req(path,body);
  assert.equal(retry.status,201);assert.equal(retry.data.capture.consentStatus,'pending');assert.equal(h.wire.length,0);
});


test('fixture readback: exact current grant, bounded independent evidence, no replay or implicit upsert',async(t)=>{
  const h=await setup(t,{budget:{pinecone:{maxOperations:5}}}),p=h.sponsor,r=await h.requirement();
  let x=h.current();
  const grant=await x.req(p+'/memory/approve',r);assert.equal(grant.status,201);
  const input={...r,approvalId:grant.data.approval.approvalId,requestId:uuid()};
  const read=(extra:Record<string,unknown>={},actor=owner)=>x.req(p+'/memory/readback',{...input,...extra},actor);
  assert.equal((await read({approvalId:uuid()})).status,409);
  assert.equal((await read({expectedRevision:r.expectedRevision+1})).status,409);
  assert.equal((await read({},viewer)).status,403);
  assert.equal(h.wire.length,0);
  const absent=await read();assert.equal(absent.status,200,JSON.stringify(absent.data));
  assert.deepEqual(absent.data.evidence.metrics,{observed:false,notObserved:true,freshness:'documents-not-observed'});
  assert.equal(absent.data.evidence.result,'synthetic-fixture');
  assert.equal((await read()).status,409);
  const indexId=uuid(),indexed=await x.req(p+'/memory/index',{...r,requestId:indexId});
  assert.equal(indexed.status,200);
  const nextId=uuid(),observed=await read({requestId:nextId});assert.equal(observed.status,200);
  assert.deepEqual(observed.data.evidence.metrics,{observed:true,notObserved:false,freshness:'exact-documents-observed'});
  assert.equal((await x.req(p+'/operations/'+indexId)).data.operation.evidence.metrics.freshness,'accepted-not-readback-verified');
  assert.deepEqual(h.wire.map(w=>w.path.split('/').at(-1)),['fetch','upsert','fetch']);
  x=await h.restart();
  assert.equal((await read({requestId:nextId})).status,409);
  assert.equal((await x.req(p+'/operations/'+nextId)).data.operation.evidence.metrics.observed,true);
  h.controls.tamperReadback=true;
  const tamperedId=uuid();assert.equal((await read({requestId:tamperedId})).status,409);
  assert.equal((await x.req(p+'/operations/'+tamperedId)).data.operation.status,'uncertain');
  h.controls.tamperReadback=false;
  h.controls.readbackHook=async()=>{assert.equal((await x.req(p+'/memory/revoke',r)).status,200);};
  const revokedId=uuid();assert.equal((await read({requestId:revokedId})).status,409);
  assert.equal((await x.req(p+'/operations/'+revokedId)).data.operation.status,'uncertain');
  assert.equal((await read({requestId:uuid()})).status,403);
  assert.deepEqual(h.wire.map(w=>w.path.split('/').at(-1)),['fetch','upsert','fetch','fetch','fetch']);
  assert.equal((await x.req(p)).data.usage.pinecone.operations,5);
});


test('readback observes an uncertain synthetic write independently and obeys exhausted budget before transport',async(t)=>{
  const h=await setup(t,{budget:{pinecone:{maxOperations:2}}}),x=h.current(),p=h.sponsor,r=await h.requirement();
  const grant=await x.req(p+'/memory/approve',r);assert.equal(grant.status,201);
  h.controls.uncertainUpsert=true;
  const writeId=uuid(),write=await x.req(p+'/memory/index',{...r,requestId:writeId});assert.equal(write.status,502);
  assert.equal((await x.req(p+'/operations/'+writeId)).data.operation.status,'uncertain');
  const read={...r,approvalId:grant.data.approval.approvalId,requestId:uuid()};
  const verified=await x.req(p+'/memory/readback',read);assert.equal(verified.status,200);
  assert.equal(verified.data.evidence.metrics.observed,true);
  assert.equal((await x.req(p+'/operations/'+writeId)).data.operation.status,'uncertain');
  assert.equal((await x.req(p+'/memory/readback',{...read,requestId:uuid()})).status,403);
  assert.equal((await x.req(p+'/memory/index',{...r,requestId:uuid()})).status,409);
  assert.deepEqual(h.wire.map(w=>w.path.split('/').at(-1)),['upsert','fetch']);
});

test('owner-reviewed checkpoint archives exact project summary, persists across Core restart and proves full-byte recovery',async(t)=>{
  const h=await setup(t,{checkpoint:true}),p=h.sponsor+'/artifacts/checkpoints';let x=h.current();
  // Include a genuine owner-approved project requirement but no event body.
  await h.requirement({kind:'correction',direction:'Keep the button target visible'});
  const c=(await x.req(p+'/prepare',{})).data.candidate;
  assert.equal(c.projectId,h.project.id);assert.equal(sha(c.content),c.sha256);assert.equal(Buffer.byteLength(c.content),c.size);
  assert.match(c.content,/Keep the button target visible/);assert.doesNotMatch(c.content,/Synthetic approved requirement evidence/);
  assert.equal(h.wire.length,0);
  assert.equal((await x.req(p+'/approve',{expectedProjectRevision:c.revision,sha256:c.sha256,confirm:false})).status,403);
  assert.equal((await x.req(p+'/approve',{expectedProjectRevision:c.revision,sha256:'0'.repeat(64),confirm:true})).status,409);
  assert.equal((await x.req(p+'/prepare',{},viewer)).status,403);
  assert.equal((await x.req(p,undefined,collab)).status,403);
  assert.equal((await x.req(p+'/prepare',{folderId:'1'})).status,400);
  const approval=await x.req(p+'/approve',{expectedProjectRevision:c.revision,sha256:c.sha256,confirm:true});
  assert.equal(approval.status,201);assert.equal(approval.data.checkpoint.status,'approved');assert.equal(h.wire.length,0);
  assert.equal((await x.req(p+'/approve',{expectedProjectRevision:c.revision,sha256:c.sha256,confirm:true})).data.checkpoint.artifactId,c.artifactId);
  const args={requestId:uuid(),artifactId:c.artifactId,expectedRevision:c.revision};
  assert.equal((await x.req(p+'/archive',{...args,bytesBase64:Buffer.from('alternate').toString('base64')})).status,400);
  assert.equal((await x.req(p+'/archive',args,viewer)).status,403);
  const archived=await x.req(p+'/archive',args);
  assert.equal(archived.status,200,JSON.stringify(archived.data));
  assert.equal(archived.data.checkpoint.status,'archived');
  assert.equal(archived.data.evidence.result,'synthetic-fixture');
  assert.equal(archived.data.evidence.metrics.metadataVerified,true);
  assert.equal(h.wire.filter(w=>w.method==='POST'&&w.provider==='box').length,1);
  assert.equal((await x.req(p+'/archive',{...args,requestId:uuid()})).status,409);
  assert.equal((await x.req(p+'/retrieve',{...args,requestId:uuid()},collab)).status,403);
  x=await h.restart();
  const listing=await x.req(p);
  assert.equal(listing.cache,'no-store');assert.equal(listing.data.checkpoints[0].status,'archived');
  assert.doesNotMatch(JSON.stringify(listing.data),/123456|privateBox|boxFileId|folderId|gateway|approvalId/);
  const read=await x.req(p+'/retrieve',{...args,requestId:uuid()});
  assert.equal(read.status,200,JSON.stringify(read.data));assert.equal(read.cache,'no-store');
  assert.equal(read.data.evidence.metrics.digestVerified,true);assert.equal(read.data.evidence.result,'synthetic-fixture');
  const bytes=Buffer.from(read.data.bytesBase64,'base64');assert.equal(sha(bytes),c.sha256);assert.equal(bytes.toString('utf8'),c.content);
  assert.equal(h.wire.filter(w=>w.method==='POST'&&w.provider==='box').length,1);
  h.controls.tamperDownload=true;
  assert.equal((await x.req(p+'/retrieve',{...args,requestId:uuid()})).status,409);
  assert.equal((await x.req(p+'/archive',{...args,requestId:uuid()})).status,409);
});

test('checkpoint approval is current and uncertain write cannot replay through a fresh request or generic artifact route',async(t)=>{
  const h=await setup(t,{checkpoint:true}),p=h.sponsor+'/artifacts/checkpoints';let x=h.current();
  const old=(await x.req(p+'/prepare',{})).data.candidate;
  await h.requirement();
  assert.equal((await x.req(p+'/approve',{expectedProjectRevision:old.revision,sha256:old.sha256,confirm:true})).status,409);
  const c=(await x.req(p+'/prepare',{})).data.candidate;
  const approved=await x.req(p+'/approve',{expectedProjectRevision:c.revision,sha256:c.sha256,confirm:true});
  assert.equal(approved.status,201);
  const args={requestId:uuid(),artifactId:c.artifactId,expectedRevision:c.revision};
  assert.equal((await x.req(h.sponsor+'/artifacts/archive',{...args,bytesBase64:Buffer.from(c.content).toString('base64')})).status,503);
  h.controls.failUpload=true;
  const failed=await x.req(p+'/archive',args);
  assert.equal(failed.status,502,JSON.stringify(failed.data));
  assert.equal((await x.req(p)).data.checkpoints[0].status,'uncertain');
  x=await h.restart();
  assert.equal((await x.req(p)).data.checkpoints[0].status,'uncertain');
  assert.equal((await x.req(p+'/archive',{...args,requestId:uuid()})).status,409);
  assert.equal((await x.req(p+'/retrieve',{...args,requestId:uuid()})).status,409);
  assert.equal(h.wire.filter(w=>w.provider==='box'&&w.method==='POST').length,1);
});
