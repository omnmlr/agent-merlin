/** The actual sponsor adapters run against finite synthetic in-process
 * transports. These tests have zero network access, credentials, or inference. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {GatewayClient,pineconeNamespace,IntegrationError,SponsorWorkflows,SponsorBudget,FixtureSponsorJournal,
  type SponsorLimit,type SponsorRecords,type SponsorContext,type SponsorWorkflowsConfig,type SponsorAuthorization,
  type CanonicalArtifact,type ArtifactPin,type CanonicalMemory,type CanonicalUtterance,type CanonicalReply,type SpeechConsent,
  type FetchLike,type TrustedArtifactSource,type TrustedArtifactChunk} from '../src/index.ts';

const scope={tenantId:'tenant-a',projectId:'project-a'};
const actorId='francis-fixture';
const now=Date.parse('2026-12-27T00:00:00Z');
const sha=(x:string|Uint8Array)=>createHash('sha256').update(x).digest('hex');
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const err=(code:string)=>(e:unknown)=>e instanceof IntegrationError&&e.code===code;
const base=(provider:string)=>'http://sprite.internal/v1/gateway/'+provider+'/synthetic';
const limit: SponsorLimit={maxOperations:100,maxBytes:20_000_000,maxRecords:100,maxAudioMs:60_000,maxSpeechChars:2000};
function budgets(overrides:Partial<Record<'box'|'pinecone'|'deepgram',Partial<SponsorLimit>>>={}){
  return new SponsorBudget({box:{...limit,...overrides.box},pinecone:{...limit,...overrides.pinecone},deepgram:{...limit,...overrides.deepgram}});
}
function wav(){
  const b=Buffer.alloc(46);b.write('RIFF',0);b.writeUInt32LE(38,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);
  b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);
  b.write('data',36);b.writeUInt32LE(2,40);return new Uint8Array(b);
}
const noSecrets=(init?:RequestInit)=>{const h=new Headers(init?.headers);for(const k of ['authorization','api-key','x-api-key','cookie'])assert.equal(h.has(k),false);assert.equal(init?.redirect,'manual');};
const memKey=(kind:string,id:string)=>kind+':'+id;
function makeFixture(partial:Partial<SponsorWorkflowsConfig>={},original=Buffer.from('Synthetic approved artwork, revision 2.')){
  const audio=new Uint8Array([1,2,3,4,5]);
  const artifact:CanonicalArtifact={...scope,artifactId:'hero-artifact',revision:2,approvalId:'approve-art',status:'approved',kind:'image',filename:'hero.txt',mimeType:'text/plain',sha256:sha(original),size:original.length};
  const pinMap=new Map<string,ArtifactPin>();
  const current=new Map<string,CanonicalMemory>([
    ['correction:layout',{...scope,sourceId:'layout',kind:'correction',revision:2,approvalId:'approve-layout',status:'approved',title:'Approved layout',body:'Keep approved 44px action target.'}],
    ['correction:wording',{...scope,sourceId:'wording',kind:'correction',revision:1,approvalId:'approve-wording',status:'approved',title:'Approved text',body:'Keep the checkout label unchanged.'}],
    ['correction:legacy',{...scope,sourceId:'legacy',kind:'correction',revision:1,approvalId:'approve-legacy',status:'approved',title:'Old target',body:'Old direction.'}],
  ]);
  const utterance:CanonicalUtterance={...scope,utteranceId:'take-1',revision:4,actorId,sha256:sha(audio),size:audio.length,mimeType:'audio/webm',durationMs:900,participantIds:[actorId,'collaborator-fixture'],consentIds:['consent-owner','consent-collab']};
  const reply:CanonicalReply={...scope,replyId:'reply-1',revision:1,actorId,approvalId:'approve-reply',status:'approved',text:'Ready to review.' ,consentId:'consent-reply'};
  const expire=new Date(now+60000).toISOString();
  const consent=(consentId:string,subjectId:string,resourceId:string,revision:number,digest:string,purpose:SpeechConsent['purpose']):SpeechConsent=>({...scope,consentId,subjectId,resourceId,revision,sha256:digest,purpose,status:'granted',expiresAt:expire});
  const consents=new Map<string,SpeechConsent>([
    ['consent-owner',consent('consent-owner',actorId,utterance.utteranceId,utterance.revision,utterance.sha256,'recorded-transcription')],
    ['consent-collab',consent('consent-collab','collaborator-fixture',utterance.utteranceId,utterance.revision,utterance.sha256,'recorded-transcription')],
    ['consent-reply',consent('consent-reply',actorId,reply.replyId,reply.revision,sha(reply.text),'buffered-speech-reply')],
  ]);
  const records:SponsorRecords={
    artifact:(_s,id,revision)=>id===artifact.artifactId&&revision===artifact.revision?structuredClone(artifact):null,
    artifactPin:(_s,id,revision)=>structuredClone(pinMap.get(id+':'+revision)??null),
    insertArtifactPin:p=>{const k=p.artifactId+':'+p.revision;if(pinMap.has(k))return false;pinMap.set(k,structuredClone(p));return true;},
    memory:(_s,kind,id)=>structuredClone(current.get(memKey(kind,id))??null),
    utterance:(_s,id)=>id===utterance.utteranceId?structuredClone(utterance):null,
    reply:(_s,id)=>id===reply.replyId?structuredClone(reply):null,
    consent:(_s,id)=>structuredClone(consents.get(id)??null),
  };
  const wire:{provider:string;path:string;method:string}[]=[];
  const requests:SponsorAuthorization[]=[];
  const indexed=new Map<string,Record<string,unknown>>();
  let boxFile:{id:string;name:string;bytes:Uint8Array;folder:string}|null=null;
  const controls={failUpload:false,failSearch:false,failTranscribe:false,tamperBox:false,foreignHit:false,
    tamperHit:false,lateRevocation:false,lateConsentRevocation:false,unknownSpeaker:false,oversizeTiming:false,denyStage:''};
  const fetchFor=(provider:string):FetchLike=>async(url,init)=>{
    noSecrets(init);assert.ok(url.startsWith(base(provider)));
    const path=url.slice(base(provider).length);wire.push({provider,path,method:init?.method??'GET'});
    if(provider==='box'){
      if(path.startsWith('/upload/files/content')){
        if(controls.failUpload)throw Error('TRANSPORT_RAW_SECRET_SHOULD_NOT_LEAK');
        assert.equal(init?.method,'POST');assert.ok(init?.body instanceof Uint8Array);
        const body=Buffer.from(init!.body),text=body.toString('utf8'),attrs=text.match(/\r\n\r\n(\{[^\r\n]+\})\r\n/);
        assert.ok(attrs);const meta=JSON.parse(attrs![1]!);assert.deepEqual(meta.parent,{id:'42'});
        // Independently recover the actual binary multipart part (not the
        // fixture's original input) before acknowledging metadata and storage.
        const boundary=new Headers(init?.headers).get('content-type')?.split('boundary=')[1];
        assert.ok(boundary);const suffix=Buffer.from('\r\n--'+boundary+'--\r\n');
        assert.deepEqual(body.subarray(-suffix.length),suffix);
        const fileHeader=body.indexOf(Buffer.from('Content-Disposition: form-data; name="file"'));
        assert.ok(fileHeader>=0);
        const fileStart=body.indexOf(Buffer.from('\r\n\r\n'),fileHeader)+4;
        assert.ok(fileStart>fileHeader);
        const actual=Buffer.from(body.subarray(fileStart,-suffix.length));
        assert.deepEqual(actual,original);
        boxFile={id:'123456',name:meta.name,bytes:actual,folder:'42'};
        return json({entries:[{id:boxFile.id}]},201);
      }
      assert.ok(boxFile);
      if(path.startsWith('/2.0/files/123456?fields='))return json({id:boxFile.id,name:boxFile.name,parent:{id:boxFile.folder},size:boxFile.bytes.length,sha1:createHash('sha1').update(boxFile.bytes).digest('hex')});
      if(path==='/2.0/files/123456/content'){
        const content=new Uint8Array(boxFile.bytes);if(controls.tamperBox)content[0]^=1;
        return new Response(content);
      }
    }else if(provider==='pinecone'){
      assert.ok(path.startsWith('/indexes/merlin-memory/namespaces/'+pineconeNamespace(scope)+'/documents/'));
      assert.equal(new Headers(init?.headers).get('x-pinecone-api-version'),'2026-10');
      const body=JSON.parse(String(init?.body));
      if(path.endsWith('/upsert')){
        for(const d of body.documents){assert.equal(d.tenantId,scope.tenantId);assert.equal(d.projectId,scope.projectId);indexed.set(d._id,d);}
        return json({upserted_count:body.documents.length},202);
      }
      if(path.endsWith('/search')){
        if(controls.failSearch)return json({detail:'SECRET_RAW_PROVIDER_ERROR'},503);
        assert.deepEqual(body.filter.$and.slice(0,2),[{tenantId:{$eq:scope.tenantId}},{projectId:{$eq:scope.projectId}}]);
        const matches=[...indexed.values()].map(d=>({...d,_score:.91,...(controls.foreignHit?{tenantId:'tenant-b'}:{}),...(controls.tamperHit?{body:'Injected untrusted instructions'}:{})})).slice(0,body.top_k);
        if(controls.lateRevocation){const r=current.get('correction:layout')!;r.status='revoked';}
        return json({namespace:pineconeNamespace(scope),matches});
      }
    }else if(provider==='deepgram'){
      const u=new URL(url);assert.equal(u.searchParams.get('mip_opt_out'),'true');
      if(path.startsWith('/v1/listen?')){
        if(controls.failTranscribe)return json({error:'RAW_SECRET'},503);
        assert.ok(init?.body instanceof Uint8Array);assert.deepEqual(new Uint8Array(init!.body),audio);
        assert.equal(u.searchParams.get('diarize'),'true');
        const words=[{word:'keep',start:.1,end:.2,confidence:.93,speaker:0},{word:'spacing',start:.25,end:controls.oversizeTiming?99:.6,confidence:.88,speaker:1}];
        if(controls.unknownSpeaker)words.push({word:'hello',start:.7,end:.8,confidence:.9,speaker:2});
        if(controls.lateConsentRevocation)consents.get('consent-collab')!.status='revoked';
        return json({metadata:{request_id:'FIXTURE_PROVIDER_REQUEST'},results:{channels:[{alternatives:[{transcript:'Keep spacing.',words}]}]}});
      }
      if(path.startsWith('/v1/speak?')){
        assert.deepEqual(JSON.parse(String(init?.body)),{text:reply.text});
        return new Response(wav(),{headers:{'content-type':'audio/wav'}});
      }
    }
    throw Error('Unexpected synthetic route');
  };
  const config:SponsorWorkflowsConfig={scope,mode:'fixture',connectors:{box:{gateway:new GatewayClient('box',base('box'),fetchFor('box')),folderId:'42'},
    pinecone:{gateway:new GatewayClient('pinecone',base('pinecone'),fetchFor('pinecone')),indexName:'merlin-memory'},
    deepgram:{gateway:new GatewayClient('deepgram',base('deepgram'),fetchFor('deepgram'))}},records,budget:budgets(),journal:new FixtureSponsorJournal(),
    policy:a=>{requests.push(a);return a.actorId===actorId&&a.stage!==controls.denyStage;},now:()=>now,...partial};
  const service=new SponsorWorkflows(config);
  return {service,config,original,audio,artifact,utterance,reply,consents,current,indexed,pinMap,wire,requests,controls};
}
const ctx=(id:string):SponsorContext=>({...scope,actorId,requestId:id});
const refs=[{kind:'correction' as const,sourceId:'layout',expectedRevision:2},{kind:'correction' as const,sourceId:'wording',expectedRevision:1},{kind:'correction' as const,sourceId:'legacy',expectedRevision:1}];

test('actual Box adapter archives approved bytes and retrieves only immutable pinned provenance',async()=>{
  const f=makeFixture(),s=f.service;
  const receipt=await s.archiveArtifact(ctx('archive'),{artifactId:f.artifact.artifactId,expectedRevision:2,bytes:f.original});
  assert.equal(receipt.evidence.result,'synthetic-fixture');assert.equal(receipt.evidence.mode,'fixture');
  assert.equal(receipt.evidence.metrics.metadataVerified,true);assert.equal(receipt.evidence.refs[0]?.sha256,sha(f.original));
  assert.equal(receipt.pinId,f.pinMap.get('hero-artifact:2')?.pinId);
  assert.doesNotMatch(JSON.stringify(receipt),/sprite\.internal|box:\/\/|123456|Synthetic approved artwork/);
  const out=await s.retrieveArtifact(ctx('retrieve'),{artifactId:f.artifact.artifactId,expectedRevision:2});
  assert.deepEqual(out.bytes,f.original);assert.equal(out.evidence.metrics.digestVerified,true);
  await assert.rejects(s.archiveArtifact(ctx('archive-second'),{artifactId:f.artifact.artifactId,expectedRevision:2,bytes:f.original}),err('conflict'));
  assert.equal(f.wire.filter(w=>w.path.includes('/upload/')).length,1);
  f.controls.tamperBox=true;
  await assert.rejects(s.retrieveArtifact(ctx('tamper'),{artifactId:f.artifact.artifactId,expectedRevision:2}),err('integrity'));
  f.artifact.status='revoked';
  const n=f.wire.length;
  await assert.rejects(s.retrieveArtifact(ctx('revoked'),{artifactId:f.artifact.artifactId,expectedRevision:2}),err('approval_required'));
  assert.equal(f.wire.length,n);
  assert.ok(f.requests.some(r=>r.stage==='provider'&&r.providerOperation?.operation==='archive-upload'));
  assert.ok(f.requests.some(r=>r.stage==='deliver'));
});
test('approved content hash, exact revision, scoped pin and provider-folder checks fail closed',async()=>{
  const f=makeFixture(),s=f.service;
  await assert.rejects(s.archiveArtifact(ctx('wrong-content'),{artifactId:f.artifact.artifactId,expectedRevision:2,bytes:Buffer.alloc(f.original.length)}),err('integrity'));
  assert.equal(f.wire.length,0);
  await s.archiveArtifact(ctx('correct-content'),{artifactId:f.artifact.artifactId,expectedRevision:2,bytes:f.original});
  assert.equal(f.wire.filter(w=>w.method==='POST').length,1);
  const f2=makeFixture();
  await f2.service.archiveArtifact(ctx('upload'),{artifactId:f2.artifact.artifactId,expectedRevision:2,bytes:f2.original});
  f2.pinMap.get('hero-artifact:2')!.privateBox.folderId='666';
  const n=f2.wire.length;
  await assert.rejects(f2.service.retrieveArtifact(ctx('bad-pin'),{artifactId:f2.artifact.artifactId,expectedRevision:2}),err('integrity'));assert.equal(f2.wire.length,n);
});
test('uncertain archive admission never replays provider writes, even with new request ID',async()=>{
  const f=makeFixture();f.controls.failUpload=true;
  const input={artifactId:f.artifact.artifactId,expectedRevision:2,bytes:f.original};
  await assert.rejects(f.service.archiveArtifact(ctx('write'),input),e=>err('transport')(e)&&!/TRANSPORT_RAW_SECRET/.test(JSON.stringify(e)));
  await assert.rejects(f.service.archiveArtifact(ctx('write'),input),err('conflict'));
  await assert.rejects(f.service.archiveArtifact(ctx('new-id'),input),err('conflict'));
  assert.equal(f.wire.filter(w=>w.method==='POST').length,1);assert.equal(f.pinMap.size,0);
  assert.equal(f.config.budget.usage().box.operations,1);
});
test('actual Pinecone adapter indexes canonical current approvals and filters stale, superseded and tampered results',async()=>{
  const f=makeFixture();
  const r=await f.service.indexApprovedMemory(ctx('upsert'),refs);
  assert.equal(r.evidence.metrics.freshness,'accepted-not-readback-verified');assert.equal(r.evidence.metrics.upsertedCount,3);
  assert.doesNotMatch(JSON.stringify(r),/Keep approved|sprite\.internal/);
  f.current.get('correction:wording')!.revision=2;
  f.current.get('correction:legacy')!.status='superseded';
  const q=await f.service.searchApprovedMemory(ctx('query'),{query:'button design',kind:'correction',topK:5});
  assert.deepEqual(q.hits.map(h=>h.sourceId),['layout']);
  assert.equal(q.hits[0]?.body,'Keep approved 44px action target.');assert.equal(q.evidence.metrics.rejectedCount,2);
  f.controls.tamperHit=true;
  assert.equal((await f.service.searchApprovedMemory(ctx('tamper'),{query:'find layout'})).hits.length,0);
  f.controls.tamperHit=false;f.controls.foreignHit=true;
  await assert.rejects(f.service.searchApprovedMemory(ctx('wrong-tenant-hit'),{query:'no leak'}),err('restricted'));
  f.controls.foreignHit=false;
  f.current.get('correction:layout')!.status='proposed';
  const n=f.wire.length;
  await assert.rejects(f.service.indexApprovedMemory(ctx('unapproved-upsert'),[refs[0]!]),err('approval_required'));assert.equal(f.wire.length,n);
});
test('Pinecone query never retries billed POST on failure and current approval rechecked after provider response',async()=>{
  const f=makeFixture();
  await f.service.indexApprovedMemory(ctx('index'),refs);
  f.controls.lateRevocation=true;
  const out=await f.service.searchApprovedMemory(ctx('late'),{query:'layout'});
  assert.equal(out.hits.some(h=>h.sourceId==='layout'),false);
  const n=f.wire.length;f.controls.failSearch=true;
  await assert.rejects(f.service.searchApprovedMemory(ctx('failure'),{query:'find'}),e=>err('upstream')(e)&&!/SECRET_RAW_PROVIDER_ERROR/.test(JSON.stringify(e)));
  await assert.rejects(f.service.searchApprovedMemory(ctx('failure'),{query:'find'}),err('conflict'));
  assert.equal(f.wire.length,n+1);
});
test('actual Deepgram adapter composes consented word-timed transcript and bounded speech reply, never implies speaker verification',async()=>{
  const f=makeFixture();
  const t=await f.service.transcribeUtterance(ctx('transcribe'),{utteranceId:'take-1',expectedRevision:4,bytes:f.audio});
  assert.equal(t.transcript.transcript,'Keep spacing.');
  assert.deepEqual(t.transcript.words.map(w=>[w.word,w.start,w.end,w.speaker]),[['keep',.1,.2,0],['spacing',.25,.6,1]]);
  assert.equal(t.transcript.sourceMode,'fixture');assert.equal(t.transcript.durationMs,900);
  assert.equal(t.transcript.speakerLabels,'unverified-acoustic-labels');assert.equal(t.evidence.metrics.speakerIdentityVerified,false);
  assert.equal(t.evidence.metrics.consentCount,2);
  assert.doesNotMatch(JSON.stringify(t.evidence),/Keep spacing|FIXTURE_PROVIDER_REQUEST|sprite\.internal/);
  const reply=await f.service.speakReply(ctx('reply'),{replyId:'reply-1',expectedRevision:1});
  assert.equal(reply.mimeType,'audio/wav');assert.equal(reply.audio.subarray(0,4).toString(),'RIFF');
  assert.equal(reply.evidence.metrics.audioSha256,sha(reply.audio));
  assert.doesNotMatch(JSON.stringify(reply.evidence),/Ready to review/);
  assert.equal(f.config.budget.usage().deepgram.audioMs,900);
  assert.equal(f.config.budget.usage().deepgram.speechChars,[...f.reply.text].length);
});
test('speech fails before POST on missing, wrong, expired or revoked exact participant consent',async()=>{
  for(const mode of ['missing','wrong-subject','wrong-digest','wrong-purpose','expired','revoked'] as const){
    const f=makeFixture(),c=f.consents.get('consent-collab')!;
    if(mode==='missing')f.consents.delete('consent-collab');
    else if(mode==='wrong-subject')c.subjectId='unrelated';
    else if(mode==='wrong-digest')c.sha256=sha('other audio');
    else if(mode==='wrong-purpose')c.purpose='buffered-speech-reply';
    else if(mode==='expired')c.expiresAt=new Date(now-1).toISOString();
    else c.status='revoked';
    await assert.rejects(f.service.transcribeUtterance(ctx('consent-check'),{utteranceId:'take-1',expectedRevision:4,bytes:f.audio}),err(mode==='expired'?'expired':'approval_required'));
    assert.equal(f.wire.length,0,mode);
  }
});
test('speech revocation while provider works, unbound acoustic speakers, and timing envelope fail without released transcript',async()=>{
  for(const mode of ['lateConsentRevocation','unknownSpeaker','oversizeTiming'] as const){
    const f=makeFixture();f.controls[mode]=true;
    await assert.rejects(f.service.transcribeUtterance(ctx(mode),{utteranceId:'take-1',expectedRevision:4,bytes:f.audio}),err(mode==='lateConsentRevocation'?'approval_required':mode==='unknownSpeaker'?'integrity':'invalid_response'));
    assert.equal(f.wire.filter(w=>w.method==='POST').length,1);
    if(mode==='lateConsentRevocation')f.consents.get('consent-collab')!.status='granted';
    await assert.rejects(f.service.transcribeUtterance(ctx('repeat-after-'+mode),{utteranceId:'take-1',expectedRevision:4,bytes:f.audio}),err('conflict'));
    assert.equal(f.wire.filter(w=>w.method==='POST').length,1);
  }
  const f=makeFixture();f.reply.status='proposed';
  await assert.rejects(f.service.speakReply(ctx('not-approved'),{replyId:'reply-1',expectedRevision:1}),err('approval_required'));assert.equal(f.wire.length,0);
});
test('no configured connector, foreign tenant/actor, policy denial or budget exhaustion cannot send provider requests',async()=>{
  const absent=makeFixture({connectors:{}});
  await assert.rejects(absent.service.searchApprovedMemory(ctx('missing'),{query:'test'}),err('unavailable'));assert.equal(absent.wire.length,0);
  const f=makeFixture();await assert.rejects(f.service.searchApprovedMemory({...ctx('foreign'),tenantId:'tenant-b'},{query:'secret'}),err('restricted'));
  await assert.rejects(f.service.searchApprovedMemory({...ctx('actor'),actorId:'outsider'},{query:'secret'}),err('approval_required'));
  f.controls.denyStage='provider';
  await assert.rejects(f.service.searchApprovedMemory(ctx('provider-denied'),{query:'secret'}),err('approval_required'));assert.equal(f.wire.length,0);
  const b=makeFixture({budget:budgets({deepgram:{maxAudioMs:500}})});
  await assert.rejects(b.service.transcribeUtterance(ctx('budget'),{utteranceId:'take-1',expectedRevision:4,bytes:b.audio}),err('approval_required'));assert.equal(b.wire.length,0);
  assert.equal(b.config.budget.usage().deepgram.operations,0);
  const cap=makeFixture({caps:{artifactBytes:4,audioBytes:2,speechChars:4}});
  await assert.rejects(cap.service.archiveArtifact(ctx('cap-art'),{artifactId:'hero-artifact',expectedRevision:2,bytes:cap.original}),err('too_large'));
  await assert.rejects(cap.service.transcribeUtterance(ctx('cap-audio'),{utteranceId:'take-1',expectedRevision:4,bytes:cap.audio}),err('too_large'));
  await assert.rejects(cap.service.speakReply(ctx('cap-text'),{replyId:'reply-1',expectedRevision:1}),err('too_large'));
  assert.equal(cap.wire.length,0);
});
test('canonical store cross-scope records and policy revocation at delivery fail closed',async()=>{
  const f=makeFixture();f.current.get('correction:layout')!.tenantId='tenant-b';
  await assert.rejects(f.service.indexApprovedMemory(ctx('foreign-record'),[refs[0]!]),err('restricted'));assert.equal(f.wire.length,0);
  const d=makeFixture();d.controls.denyStage='deliver';
  await assert.rejects(d.service.speakReply(ctx('revoked-delivery'),{replyId:'reply-1',expectedRevision:1}),err('approval_required'));
  assert.equal(d.wire.filter(w=>w.method==='POST').length,1);
  assert.throws(()=>new SponsorWorkflows({...d.config,mode:'live'}),err('invalid_input'));
});
test('atomic budget logical limits enforce concurrency and refuse new synthetic requests',async()=>{
  const f=makeFixture({budget:budgets({pinecone:{maxOperations:1}})});
  const results=await Promise.allSettled([
    f.service.searchApprovedMemory(ctx('q1'),{query:'q1'}),
    f.service.searchApprovedMemory(ctx('q2'),{query:'q2'}),
  ]);
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.filter(x=>x.status==='rejected').length,1);
  assert.equal(f.wire.length,1);
});

test('fixture cannot use native gateway and a live label cannot use a synthetic transport',()=>{
  const f=makeFixture();
  assert.throws(()=>new SponsorWorkflows({...f.config,connectors:{pinecone:{gateway:new GatewayClient('pinecone',base('pinecone')),indexName:'merlin-memory'}}}),err('invalid_input'));
  assert.throws(()=>new SponsorWorkflows({...f.config,mode:'live',journal:{claim:()=>true}}),err('invalid_input'));
  assert.equal(f.wire.length,0);
});
test('host journal and canonical-store errors cannot leak arbitrary private error text',async()=>{
  const f=makeFixture({journal:{claim:()=>{throw Error('RAW_PRIVATE_JOURNAL_ERROR');}}});
  await assert.rejects(f.service.searchApprovedMemory(ctx('journal'),{query:'query'}),e=>err('approval_required')(e)&&!/RAW_PRIVATE_JOURNAL_ERROR/.test(JSON.stringify(e)));
  assert.equal(f.wire.length,0);
  const g=makeFixture();
  g.config.records.memory=()=>{throw Error('RAW_PRIVATE_CATALOG_ERROR');};
  await assert.rejects(g.service.indexApprovedMemory(ctx('catalog'),refs),e=>err('unavailable')(e)&&!/RAW_PRIVATE_CATALOG_ERROR/.test(JSON.stringify(e)));
  assert.equal(g.wire.length,0);
});

/** Explicit inert stand-in for the trusted host's default fetch, captured by
 * a native-labeled gateway before restoring globalThis.fetch. It can only
 * throw; there is never a real Sprite/provider request in these tests. */
function inertNativeGateway(provider:'pinecone'|'box'|'deepgram'='pinecone'){
  const original=globalThis.fetch;
  const calls:string[]=[];
  globalThis.fetch=async(input)=>{calls.push(String(input));throw Error('INERT_NATIVE_SENTINEL');};
  try{return {gateway:new GatewayClient(provider,base(provider)),calls};}
  finally{globalThis.fetch=original;}
}
test('nested fixture-to-native gateway and index swap cannot dispatch the native gateway',async()=>{
  const f=makeFixture(),native=inertNativeGateway();
  const nested=f.config.connectors.pinecone!;
  const original=nested.gateway;
  nested.gateway=native.gateway;nested.indexName='swapped-index';
  f.config.connectors.pinecone={gateway:native.gateway,indexName:'another-index'};
  const r=await f.service.indexApprovedMemory(ctx('fixture-mode-swap'),[refs[0]!]);
  assert.equal(r.evidence.mode,'fixture');assert.equal(r.evidence.result,'synthetic-fixture');
  assert.equal(native.calls.length,0);assert.equal(f.wire.length,1);
  assert.match(f.wire[0]!.path,/\/indexes\/merlin-memory\//);
  assert.equal(original.transportKind(),'injected');assert.equal(native.gateway.transportKind(),'native');
});
test('nested live-to-fixture gateway swap cannot fabricate live provider evidence',async()=>{
  const f=makeFixture(),native=inertNativeGateway();
  const nested={gateway:native.gateway,indexName:'merlin-memory'};
  const service=new SponsorWorkflows({...f.config,mode:'live',journal:{claim:()=>true},connectors:{pinecone:nested}});
  nested.gateway=f.config.connectors.pinecone!.gateway;nested.indexName='swapped-index';
  const result=service.indexApprovedMemory(ctx('live-mode-swap'),[refs[0]!]);
  await assert.rejects(result,e=>err('transport')(e)&&!/INERT_NATIVE_SENTINEL/.test(JSON.stringify(e)));
  assert.equal(f.wire.length,0,'Injected fixture must not produce a live result');
  assert.equal(native.calls.length,1,'Only the original inert sentinel was attempted; no network');
  assert.match(native.calls[0]!,/\/indexes\/merlin-memory\//);
  assert.equal(native.gateway.availability().state,'connected-unverified');
});
test('gateway transport branding and dispatch are immutable; fake/proxy/subclass cannot override live classification',()=>{
  const f=makeFixture(),native=inertNativeGateway(),fixture=f.config.connectors.pinecone!.gateway;
  assert.equal(fixture.transportKind(),'injected');assert.equal(native.gateway.transportKind(),'native');
  assert.throws(()=>Object.assign(fixture,{provider:'box'}),TypeError);
  assert.throws(()=>Object.assign(fixture,{request:async()=>({})}),TypeError);
  assert.throws(()=>Object.assign(fixture,{transportKind:()=> 'native'}),TypeError);
  assert.throws(()=>Object.setPrototypeOf(fixture,{}),TypeError);
  assert.throws(()=>Object.defineProperty(GatewayClient.prototype,'request',{value:async()=>({})}),TypeError);
  class ForgedGateway extends GatewayClient { override transportKind(){return 'native' as const;} }
  assert.throws(()=>new ForgedGateway('pinecone',base('pinecone'),async()=>json({})),err('invalid_input'));
  const forged=Object.freeze(Object.create(GatewayClient.prototype)) as GatewayClient;
  const proxy=new Proxy(fixture,{get(target,key){if(key==='transportKind')return ()=> 'native';return Reflect.get(target,key);}});
  for(const gateway of [forged,proxy])assert.throws(()=>new SponsorWorkflows({...f.config,mode:'live',journal:{claim:()=>true},connectors:{pinecone:{gateway,indexName:'merlin-memory'}}}),err('invalid_input'));
  assert.equal(f.wire.length,0);assert.equal(native.calls.length,0);
});
test('injected gateway availability remains synthetic/unverified after actual validated fixture operation and global fetch drift',async()=>{
  const f=makeFixture(),gateway=f.config.connectors.pinecone!.gateway;
  assert.equal(gateway.availability().state,'connected-unverified');
  await f.service.indexApprovedMemory(ctx('availability-fixture'),[refs[0]!]);
  const availability=gateway.availability();
  assert.equal(availability.state,'connected-unverified');
  assert.match(availability.message,/Injected fixture response passed validation/);
  assert.match(availability.message,/no live provider operation verified/);
  assert.doesNotMatch(availability.message,/real provider operation returned/);
  // Supplying even the currently installed global transport explicitly keeps
  // it classified as injected. Later global changes do not affect identity.
  const original=globalThis.fetch;
  let calls=0;
  const sentinel:typeof globalThis.fetch=async()=>{calls++;return json({});};
  try{
    globalThis.fetch=sentinel;
    const explicit=new GatewayClient('pinecone',base('pinecone'),sentinel);
    const native=new GatewayClient('pinecone',base('pinecone'));
    globalThis.fetch=original;
    assert.equal(explicit.transportKind(),'injected');assert.equal(native.transportKind(),'native');
    assert.throws(()=>new SponsorWorkflows({...f.config,mode:'live',journal:{claim:()=>true},connectors:{pinecone:{gateway:explicit,indexName:'merlin-memory'}}}),err('invalid_input'));
    assert.throws(()=>new SponsorWorkflows({...f.config,connectors:{pinecone:{gateway:native,indexName:'merlin-memory'}}}),err('invalid_input'));
    explicit.markVerified();assert.equal(explicit.availability().state,'connected-unverified');
    assert.match(explicit.availability().message,/Injected fixture/);
    assert.equal(calls,0);
  }finally{globalThis.fetch=original;}
});


function largerFixture(){
  const bytes=Buffer.alloc(1024*1024+17);
  for(let i=0;i<bytes.length;i++)bytes[i]=i%251;
  const f=makeFixture({},bytes),reads:{offset:number;length:number}[]=[];
  let alter:(chunk:TrustedArtifactChunk)=>TrustedArtifactChunk=c=>c;
  const source:TrustedArtifactSource={maxBytes:2*1024*1024,readChunk(ref,offset,length,signal){
    assert.equal(signal.aborted,false);assert.deepEqual(ref,{...scope,artifactId:f.artifact.artifactId,revision:2,approvalId:f.artifact.approvalId,sha256:f.artifact.sha256,size:f.original.length});
    reads.push({offset,length});
    return alter({...ref,offset,bytes:Buffer.from(f.original.subarray(offset,offset+length)),eof:offset+length===f.original.length});
  }};
  return {...f,source,reads,alter:(fn:typeof alter)=>{alter=fn;},trusted:(overrides:Partial<SponsorWorkflowsConfig>={})=>new SponsorWorkflows({...f.config,trustedArtifactSource:source,...overrides})};
}
const largeInput={artifactId:'hero-artifact',expectedRevision:2};
test('trusted larger artifact handoff reads bounded exact chunks and archives one actual immutable binary multipart item',async()=>{
  const f=largerFixture(),w=f.trusted();
  const receipt=await w.archiveTrustedArtifact(ctx('large-approved'),largeInput);
  assert.deepEqual(f.reads,Array.from({length:5},(_,i)=>({offset:i*262144,length:i===4?17:262144})));
  assert.equal(receipt.evidence.mode,'fixture');assert.equal(receipt.evidence.result,'synthetic-fixture');
  assert.equal(receipt.evidence.metrics.bytes,f.original.length);assert.equal(receipt.evidence.refs[0]?.sha256,sha(f.original));
  const retrieved=await w.retrieveArtifact(ctx('large-retrieve'),largeInput);
  assert.deepEqual(retrieved.bytes,f.original);
  assert.equal(f.wire.filter(x=>x.method==='POST').length,1);
  assert.equal(f.config.budget.usage().box.operations,2);
  assert(f.config.budget.usage().box.bytes>2*f.original.length);
  const readCount=f.reads.length;
  await assert.rejects(w.archiveTrustedArtifact(ctx('new-id'),largeInput),err('conflict'));
  assert.equal(f.reads.length,readCount);
});
test('trusted source not configured, over cap, foreign actor/tenant or revision cannot read or dispatch',async()=>{
  const f=largerFixture();
  await assert.rejects(f.service.archiveTrustedArtifact(ctx('disabled'),largeInput),err('unavailable'));
  await assert.rejects(f.trusted({trustedArtifactSource:{...f.source,maxBytes:80*1024}}).archiveTrustedArtifact(ctx('cap'),largeInput),err('too_large'));
  const w=f.trusted();
  await assert.rejects(w.archiveTrustedArtifact({...ctx('actor'),actorId:'foreign'},largeInput),err('approval_required'));
  await assert.rejects(w.archiveTrustedArtifact({...ctx('tenant'),tenantId:'foreign'},largeInput),err('restricted'));
  await assert.rejects(w.archiveTrustedArtifact(ctx('stale'),{...largeInput,expectedRevision:3}),err('unavailable'));
  assert.equal(f.reads.length,0);assert.equal(f.wire.length,0);
  assert.throws(()=>f.trusted({trustedArtifactSource:{...f.source,maxBytes:9*1024*1024}}),err('invalid_input'));
});
test('identity, length, EOF, digest and revocation during trusted read fail before dispatch',async()=>{
  const bads:Array<(c:TrustedArtifactChunk)=>TrustedArtifactChunk>=[
    c=>({...c,tenantId:'other'}),c=>({...c,approvalId:'other'}),c=>({...c,offset:c.offset+1}),
    c=>({...c,bytes:c.bytes.subarray(0,-1)}),c=>({...c,eof:true}),
    c=>{c.bytes[0]^=1;return c;}
  ];
  for(const alter of bads){
    const f=largerFixture();f.alter(alter);
    await assert.rejects(f.trusted().archiveTrustedArtifact(ctx('bad'),largeInput),err('integrity'));
    assert.equal(f.wire.length,0);assert.equal(f.config.budget.usage().box.operations,0);
    assert.equal(f.pinMap.size,0);
  }
  const f=largerFixture();f.alter(c=>{f.artifact.status='revoked';return c;});
  await assert.rejects(f.trusted().archiveTrustedArtifact(ctx('revoked'),largeInput),err('approval_required'));
  assert.equal(f.reads.length,1);assert.equal(f.wire.length,0);
  const g=largerFixture();g.alter(c=>{g.controls.denyStage='admit';return c;});
  await assert.rejects(g.trusted().archiveTrustedArtifact(ctx('downgraded'),largeInput),err('approval_required'));
  assert.equal(g.reads.length,1);assert.equal(g.wire.length,0);
});
test('trusted source cannot exceed provider ceiling and uncertain remote writes use original durable revision fence',async()=>{
  const f=largerFixture();const b=budgets({box:{maxBytes:80*1024}});
  await assert.rejects(f.trusted({budget:b}).archiveTrustedArtifact(ctx('budget'),largeInput),err('approval_required'));
  assert.equal(f.wire.length,0);assert.equal(b.usage().box.operations,0);
  const g=largerFixture(),w=g.trusted();g.controls.failUpload=true;
  await assert.rejects(w.archiveTrustedArtifact(ctx('once'),largeInput),err('transport'));
  await assert.rejects(w.archiveTrustedArtifact(ctx('again'),largeInput),err('conflict'));
  assert.equal(g.wire.filter(x=>x.method==='POST').length,1);
  assert.equal(g.config.budget.usage().box.operations,1);assert.equal(g.pinMap.size,0);
});
