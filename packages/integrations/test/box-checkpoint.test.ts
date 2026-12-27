import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {BoxCheckpointHandoff,SponsorWorkflows,SponsorBudget,FixtureSponsorJournal,GatewayClient,IntegrationError,
  type ApprovedCheckpoint,type CheckpointRequirement,type CheckpointEvidence,type BoxCheckpointCatalog,type CanonicalArtifact,
  type SponsorRecords,type SponsorContext,type ArtifactPin,type FetchLike,type TrustedArtifactSource} from '../src/index.ts';

const scope={tenantId:'tenant-checkpoint',projectId:'project-checkpoint'};
const sha=(b:string|Uint8Array)=>createHash('sha256').update(b).digest('hex');
const err=(code:string)=>(e:unknown)=>e instanceof IntegrationError&&e.code===code;
const ctx=(requestId:string,actorId='owner-fixture'):SponsorContext=>({...scope,requestId,actorId});
const displayed={id:'checkpoint-one',revision:2};
const artifactId='review-artifact',artifactRev=4;
const key=(id:string,revision:number)=>JSON.stringify([id,revision]);
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});

async function fixture(){
  const bytes=Buffer.alloc(1024*1024+11);
  for(let i=0;i<bytes.length;i++)bytes[i]=i%251;
  const artifact:CanonicalArtifact={...scope,artifactId,revision:artifactRev,approvalId:'artifact-approved',status:'approved',kind:'image',filename:'approved.bin',mimeType:'application/octet-stream',sha256:sha(bytes),size:bytes.length};
  const c:ApprovedCheckpoint={...scope,...displayed,approvalId:'checkpoint-approved',status:'approved',artifact:{id:artifactId,revision:artifactRev},requirements:[{id:'size',revision:3},{id:'preserve',revision:2}],evidence:[{id:'layout-measured',revision:6}]};
  const r1:CheckpointRequirement={...scope,id:'size',revision:3,approvalId:'req-size-approved',status:'approved',sha256:sha('canonical size requirement')};
  const r2:CheckpointRequirement={...scope,id:'preserve',revision:2,approvalId:'req-preserve-approved',status:'approved',sha256:sha('canonical preserve requirement')};
  const e:CheckpointEvidence={...scope,id:'layout-measured',revision:6,status:'verified',sha256:sha('canonical measured evidence'),artifact:{id:artifactId,revision:artifactRev,sha256:artifact.sha256},requirement:{id:r1.id,revision:r1.revision}};
  const canonical=new Map([[key(artifactId,artifactRev),artifact]]);
  const sources=new Map([[key(artifactId,artifactRev),bytes]]);
  const pins=new Map<string,ArtifactPin>(),requirements=new Map([[key(r1.id,r1.revision),r1],[key(r2.id,r2.revision),r2]]),evidence=new Map([[key(e.id,e.revision),e]]);
  const records:SponsorRecords={artifact:(_s,id,revision)=>canonical.get(key(id,revision))??null,artifactPin:(_s,id,revision)=>pins.get(key(id,revision))??null,
    insertArtifactPin:p=>{const k=key(p.artifactId,p.revision);if(pins.has(k))return false;pins.set(k,structuredClone(p));return true;},memory:()=>null,utterance:()=>null,reply:()=>null,consent:()=>null};
  const catalog:BoxCheckpointCatalog={checkpoint:(_s,id,revision)=>id===c.id&&revision===c.revision?c:null,
    requirement:(_s,id,revision)=>requirements.get(key(id,revision))??null,evidence:(_s,id,revision)=>evidence.get(key(id,revision))??null};
  const source:TrustedArtifactSource={maxBytes:2*1024*1024,readChunk(ref,offset,n,signal){
    assert.equal(signal.aborted,false);assert.equal(ref.projectId,scope.projectId);assert.equal(ref.tenantId,scope.tenantId);
    const src=sources.get(key(ref.artifactId,ref.revision));assert(src);
    return {...ref,offset,bytes:Buffer.from(src.subarray(offset,offset+n)),eof:offset+n===src.length};
  }};
  const files=new Map<string,{id:string;name:string;bytes:Buffer;folder:string}>();
  const wire:{method:string;path:string}[]=[];
  const controls={uncertain:false,tamperId:'',revokeDuringDownload:false,allowDelegate:true,allowOwner:true};
  const nativeBase='http://sprite.internal/v1/gateway/box/fixture';
  const fetch:FetchLike=async(url,init)=>{
    assert(url.startsWith(nativeBase));assert.equal(init?.redirect,'manual');
    const p=url.slice(nativeBase.length),method=init?.method??'GET';
    wire.push({method,path:p});
    for(const h of ['authorization','cookie','api-key'])assert.equal(new Headers(init?.headers).has(h),false);
    if(p.startsWith('/upload/files/content')){
      assert.equal(method,'POST');assert(init?.body instanceof Uint8Array);
      const body=Buffer.from(init.body);
      const match=body.subarray(0,2048).toString().match(/\r\n\r\n(\{[^\r\n]+\})\r\n/);assert(match);
      const attr=JSON.parse(match[1]!);assert.equal(attr.parent.id,'42');
      const boundary=new Headers(init.headers).get('content-type')?.split('boundary=')[1];assert(boundary);
      const suffix=Buffer.from('\r\n--'+boundary+'--\r\n');
      assert.deepEqual(body.subarray(-suffix.length),suffix);
      const i=body.indexOf('Content-Disposition: form-data; name="file"');assert(i>=0);
      const start=body.indexOf('\r\n\r\n',i)+4;assert(start>i);
      const content=Buffer.from(body.subarray(start,-suffix.length)),id=String(files.size+1000);
      files.set(id,{id,name:attr.name,folder:attr.parent.id,bytes:content});
      if(controls.uncertain)throw Error('private unknown provider result');
      return json({entries:[{id}]},201);
    }
    const m=p.match(/^\/2\.0\/files\/(\d+)(\?fields=.*|\/content)$/);assert(m);
    const file=files.get(m[1]!);assert(file);
    if(m[2]!.startsWith('?'))return json({id:file.id,name:file.name,parent:{id:file.folder},size:file.bytes.length,sha1:createHash('sha1').update(file.bytes).digest('hex')});
    if(controls.revokeDuringDownload)c.status='revoked';
    const out=Buffer.from(file.bytes);if(file.id===controls.tamperId)out[0]^=1;
    return new Response(new Uint8Array(out));
  };
  const limit={maxOperations:20,maxBytes:20*1024*1024,maxRecords:0,maxAudioMs:0,maxSpeechChars:0};
  const budget=new SponsorBudget({box:limit,pinecone:{...limit,maxOperations:0},deepgram:{...limit,maxOperations:0}});
  const allowed=(actorId:string)=>actorId==='owner-fixture'&&controls.allowOwner||actorId==='delegated-fixture'&&controls.allowDelegate;
  const gateway=new GatewayClient('box',nativeBase,fetch),journal=new FixtureSponsorJournal();
  const newWorkflow=()=>new SponsorWorkflows({scope,mode:'fixture',connectors:{box:{gateway,folderId:'42'}},
    policy:a=>allowed(a.actorId),records,budget,journal,trustedArtifactSource:source});
  const workflow=newWorkflow();
  const newHandoff=(w=newWorkflow())=>new BoxCheckpointHandoff({scope,workflow:w,catalog,records,authorize:(a,ref)=>allowed(a.actorId)&&ref.id===c.id&&ref.revision===c.revision});
  const handoff=newHandoff(workflow);
  await workflow.archiveTrustedArtifact(ctx('canonical-artifact'),{artifactId,expectedRevision:artifactRev});
  const prepare=async()=>{
    const p=await handoff.prepare(ctx('prepare'),displayed);
    // The host fixture explicitly creates a separate manifest approval, rather
    // than the handoff module writing it or treating prepare as authorization.
    canonical.set(key(p.artifact.artifactId,p.artifact.revision),{...p.artifact,approvalId:'manifest-explicit-approval',status:'approved'});
    sources.set(key(p.artifact.artifactId,p.artifact.revision),Buffer.from(p.bytes));
    return p;
  };
  return {bytes,artifact,c,r1,r2,e,canonical,requirements,evidence,files,pins,controls,wire,workflow,handoff,newHandoff,prepare,budget};
}

test('Box checkpoint independently archives manifest and restores exact large artifact plus approved references for authorized delegate',async()=>{
  const f=await fixture();
  const p=await f.prepare();
  const again=await f.handoff.prepare(ctx('prepare-again'),displayed);
  assert.deepEqual(p.bytes,again.bytes);assert.equal(p.sha256,sha(p.bytes));
  assert.deepEqual(p.manifest.requirements.map(r=>r.id),['preserve','size']);
  assert.equal(p.manifest.evidence[0]?.sha256,f.e.sha256);
  assert.equal(p.manifest.artifact.pinId,f.pins.get(key(artifactId,artifactRev))?.pinId);
  assert.doesNotMatch(p.bytes.toString(),/canonical size requirement|canonical measured evidence|sprite\.internal|box:\/\/|approved\.bin/);
  const saved=await f.handoff.archive(ctx('save-checkpoint'),displayed);
  assert.equal(saved.evidence.mode,'fixture');assert.equal(saved.manifestSha256,p.sha256);
  assert.equal(saved.manifestPinId,f.pins.get(key(p.artifact.artifactId,p.artifact.revision))?.pinId);
  assert.deepEqual(f.files.get('1001')?.bytes,p.bytes);
  assert.equal(f.wire.filter(w=>w.method==='POST').length,2);
  const restored=await f.newHandoff().restore(ctx('recover','delegated-fixture'),displayed);
  assert.deepEqual(restored.artifactBytes,f.bytes);assert.deepEqual(restored.manifest,p.manifest);
  assert.equal(restored.manifestSha256,p.sha256);assert.equal(restored.manifest.handoff.actionAuthority,'none');assert.equal(restored.receipt.artifact.actorId,'delegated-fixture');
  assert.equal(restored.receipt.artifact.metrics.digestVerified,true);assert.equal(restored.receipt.manifest.metrics.digestVerified,true);
  assert.equal(f.budget.usage().box.operations,4);
  assert.equal(f.wire.filter(w=>w.method==='POST').length,2);
});
test('checkpoint requires separate manifest approval and current owned scope; foreign and revoked delegate get no provider data',async()=>{
  const f=await fixture();const n=f.wire.length;
  await assert.rejects(f.handoff.archive(ctx('no-approval'),displayed),err('unavailable'));
  await assert.rejects(f.handoff.prepare({...ctx('foreign'),projectId:'other'},displayed),err('restricted'));
  await assert.rejects(f.handoff.prepare(ctx('unknown','unknown'),displayed),err('approval_required'));
  await assert.rejects(f.handoff.prepare(ctx('wrong-revision'),{...displayed,revision:3}),err('approval_required'));
  assert.equal(f.wire.length,n);
  await f.prepare();await f.handoff.archive(ctx('save'),displayed);
  const m=f.wire.length;f.controls.allowDelegate=false;
  await assert.rejects(f.handoff.restore(ctx('denied','delegated-fixture'),displayed),err('approval_required'));
  assert.equal(f.wire.length,m);
});
test('stale, missing or foreign canonical checkpoint sources cannot produce a restored handoff',async()=>{
  const f=await fixture();await f.prepare();await f.handoff.archive(ctx('save'),displayed);const n=f.wire.length;
  f.r1.status='superseded';
  await assert.rejects(f.handoff.restore(ctx('stale'),displayed),err('approval_required'));
  f.r1.status='approved';f.r1.sha256=sha('changed requirement');
  await assert.rejects(f.handoff.restore(ctx('changed-digest'),displayed),err('integrity'));
  f.r1.sha256=sha('canonical size requirement');f.e.requirement={id:'unrelated',revision:8};
  await assert.rejects(f.handoff.restore(ctx('wrong-evidence'),displayed),err('integrity'));
  f.e.requirement={id:f.r1.id,revision:f.r1.revision};f.e.tenantId='foreign';
  await assert.rejects(f.handoff.restore(ctx('foreign-evidence'),displayed),err('restricted'));
  f.e.tenantId=scope.tenantId;f.evidence.delete(key(f.e.id,f.e.revision));
  await assert.rejects(f.handoff.restore(ctx('missing-evidence'),displayed),err('unavailable'));
  assert.equal(f.wire.length,n);
});
test('checkpoint readback digest corruption, mid-download revocation and missing pin fail closed',async()=>{
  const f=await fixture();const p=await f.prepare();await f.handoff.archive(ctx('save'),displayed);
  f.controls.tamperId='1001';
  await assert.rejects(f.handoff.restore(ctx('tampered-manifest'),displayed),err('integrity'));
  f.controls.tamperId='1000';
  await assert.rejects(f.handoff.restore(ctx('tampered-artifact'),displayed),err('integrity'));
  f.controls.tamperId='';f.controls.revokeDuringDownload=true;
  await assert.rejects(f.handoff.restore(ctx('revoked-late'),displayed),err('approval_required'));
  f.c.status='approved';f.controls.revokeDuringDownload=false;
  f.pins.delete(key(p.artifact.artifactId,p.artifact.revision));
  const n=f.wire.length;await assert.rejects(f.handoff.restore(ctx('no-manifest-pin'),displayed),err('unavailable'));
  assert.equal(f.wire.length,n);
});
test('uncertain Box checkpoint POST remains fenced even with a fresh wrapper request',async()=>{
  const f=await fixture();const p=await f.prepare();f.controls.uncertain=true;
  await assert.rejects(f.handoff.archive(ctx('unknown-effect'),displayed),err('transport'));
  assert.equal(f.pins.has(key(p.artifact.artifactId,p.artifact.revision)),false);
  await assert.rejects(f.newHandoff().archive(ctx('new-wrapper-id'),displayed),err('conflict'));
  await assert.rejects(f.handoff.restore(ctx('no-pin'),displayed),err('unavailable'));
  assert.equal(f.wire.filter(w=>w.method==='POST').length,2); // original artifact + one uncertain manifest.
  assert.equal(f.budget.usage().box.operations,2);
});
