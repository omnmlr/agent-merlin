import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PreviewArchiveFixture,type CurrentPreviewProjection,type PreviewArchiveApproval,type PreviewArchiveInput} from '../experiments/preview-archive-contract.ts';
import {IntegrationError,GatewayClient,SponsorWorkflows,SponsorBudget,FixtureSponsorJournal,type SponsorRecords,type ArtifactPin,type FetchLike} from '../src/index.ts';
const sha=(x:string|Uint8Array)=>createHash('sha256').update(x).digest('hex');
const err=(code:string)=>(e:unknown)=>e instanceof IntegrationError&&e.code===code;
const scope={tenantId:'fixture-tenant',projectId:'fixture-project'},owner='owner-fixture',worker='worker-fixture';
const html=Buffer.from('<main><h1>Reviewed fixture</h1><button>Open collection</button></main>');
const htmlSha256=sha(html),revision=3,projectRevision=8;
const manifest={version:1 as const,entrypoint:'preview.html',scriptMode:'disabled' as const,files:[{path:'preview.html',bytes:html.length,sha256:htmlSha256}]};
const manifestSha256=sha(JSON.stringify(manifest));
const pin={projectId:scope.projectId,revision,sha256:manifestSha256};
const staticArtifact={id:'preview-'+sha(JSON.stringify([scope.projectId,revision,manifestSha256])),kind:'static-preview-manifest',revision,sha256:manifestSha256,uri:'/preview/'+scope.projectId+'/'+revision+'/'+manifestSha256+'/preview.html'};
const bundleSha256=sha(JSON.stringify({format:'merlin.browser-bundle/v1',entry:'/preview.html',files:[['/preview.html','text/html; charset=utf-8',html.length,htmlSha256]]}));
const browserArtifact={id:'managed-browser-'+sha(JSON.stringify([scope.projectId,'workspace-preview'])),kind:'browser-bundle',revision,sha256:bundleSha256,uri:'merlin://bundle/'+bundleSha256};
const lineage={provider:'codex' as const,mode:'fixture' as const,workerId:worker,sessionId:'sid',threadId:'thread',turnId:'turn',acceptedEventId:'accepted',completedEventId:'complete',fileEventId:'file'};
const candidate={projectId:scope.projectId,projectRevision,surfaceId:'workspace-preview',initialRevision:revision,artifact:browserArtifact};
const input:PreviewArchiveInput={expectedProjectRevision:projectRevision,expectedSurfaceRevision:revision,manifestSha256,verificationId:'verified'};
function fixture(){
  const projection:CurrentPreviewProjection=structuredClone({...scope,mode:'fixture',ownerId:owner,projectRevision,
    stored:{ownerId:owner,eventId:'publication',lineage,htmlBytes:html,published:{pin,artifact:staticArtifact,manifest},surface:{id:'workspace-preview',projectId:scope.projectId,kind:'preview',revision,artifact:staticArtifact}},
    verification:{ownerId:owner,verificationId:'verified',requirementId:'requirement',approvalEventId:'plan-approval',captureId:'capture',
      source:{project:{id:scope.projectId,revision:projectRevision},pin,staticArtifact,htmlSha256,lineage,publicationEventId:'publication',candidate},
      event:{id:'verification-event',projectId:scope.projectId,type:'intent.verified',source:'system'},eventSha256:sha('canonical private verification event'),
      report:{status:'passed',human:'not_required',requirementId:'requirement',candidate},
      currentApproval:{status:'approved',requirementId:'requirement',approvalEventId:'plan-approval',captureId:'capture'}}});
  let grant:PreviewArchiveApproval|null=null,allowed=true,reads=0;
  let afterApproval:()=>void=()=>{};
  const host=new PreviewArchiveFixture({mode:'fixture',scope,ownerId:owner,workerId:worker,allowHtmlSha256:[htmlSha256],
    authorize:(actor,s)=>allowed&&actor===owner&&s.projectId===scope.projectId&&s.tenantId===scope.tenantId,
    readCurrent:()=>{reads++;return projection;},readApproval:()=>{const copy=grant&&structuredClone(grant);afterApproval();return copy;}});
  return {host,projection,reads:()=>reads,grant:()=>grant,deny:()=>{allowed=false;},afterApproval:(fn:()=>void)=>{afterApproval=fn;},approve:async()=>{
    const p=await host.prepare(owner,input);grant={...p.artifact,ownerId:owner,approvalId:'explicit-html-approval',status:'approved',sourceFingerprint:p.sourceFingerprint};return p;
  }};
}
test('manifest, browser bundle and raw HTML have distinct digests; only separately approved derived bytes are eligible',async()=>{
  const f=fixture(),p=await f.host.prepare(owner,input);
  assert.notEqual(htmlSha256,manifestSha256);assert.notEqual(htmlSha256,bundleSha256);assert.notEqual(manifestSha256,bundleSha256);
  assert.equal(p.artifact.sha256,htmlSha256);assert.equal(p.source.manifestSha256,manifestSha256);assert.equal(p.source.browserBundleSha256,bundleSha256);
  assert.notEqual(p.artifact.artifactId,staticArtifact.id);assert.equal(p.artifact.kind,'managed-preview-html');assert.equal(p.artifact.size,html.length);
  assert(!('bytes' in p));assert(!JSON.stringify(p).includes(html.toString()));
  await assert.rejects(f.host.readApproved(owner,input,'explicit-html-approval'),err('approval_required'));
  const a=await f.approve();assert.deepEqual(a,p);
  const restored=await f.host.readApproved(owner,input,'explicit-html-approval');
  assert.deepEqual(restored.bytes,html);assert.equal(sha(restored.bytes),p.artifact.sha256);
  assert.equal(restored.descriptor.source.publicationEventId,'publication');assert.equal(restored.descriptor.source.verificationEventId,'verification-event');
  f.grant()!.sha256=manifestSha256;
  await assert.rejects(f.host.readApproved(owner,input,'explicit-html-approval'),err('approval_required'));
});
test('current fixture owner only and fixed selectors; foreign owner, path and raw bytes never reach store',async()=>{
  const f=fixture();await assert.rejects(f.host.prepare('other',input),err('approval_required'));assert.equal(f.reads(),0);
  await assert.rejects(f.host.prepare(owner,{...input,path:'/etc/passwd'} as PreviewArchiveInput),err('invalid_input'));
  await assert.rejects(f.host.prepare(owner,{...input,bytesBase64:html.toString('base64')} as PreviewArchiveInput),err('invalid_input'));
  assert.equal(f.reads(),0);
  f.projection.tenantId='foreign';await assert.rejects(f.host.prepare(owner,input),err('integrity'));
});
test('stale source pin, unverified file digest, wrong evidence bundle, review and approval fail closed',async()=>{
  const mutations:Array<(p:CurrentPreviewProjection)=>void>=[
    p=>{p.projectRevision++;},p=>{p.stored.surface.revision++;},p=>{p.stored.published.manifest.files[0]!.sha256=manifestSha256;},
    p=>{p.verification.source.htmlSha256=manifestSha256;},p=>{p.verification.source.publicationEventId='other';},
    p=>{p.verification.source.candidate.initialRevision++;},p=>{p.verification.report.candidate!.artifact.sha256=htmlSha256;},
    p=>{p.verification.currentApproval.status='revoked';},p=>{p.verification.report.status='needs_review';},
    p=>{p.verification.report.human='approved';},p=>{p.verification.event.projectId='foreign';}
  ];
  for(const mutate of mutations){const f=fixture();mutate(f.projection);await assert.rejects(f.host.prepare(owner,input),err('integrity'));}
  const f=fixture();f.projection.stored.htmlBytes[0]^=1;
  await assert.rejects(f.host.prepare(owner,input),err('approval_required'));
});
test('owner revocation, changed canonical event and substituted approval between reads never release bytes',async()=>{
  const f=fixture();await f.approve();f.afterApproval(()=>{f.deny();});
  await assert.rejects(f.host.readApproved(owner,input,'explicit-html-approval'),err('approval_required'));
  const g=fixture();await g.approve();g.afterApproval(()=>{g.projection.verification.event.id='new-event';});
  await assert.rejects(g.host.readApproved(owner,input,'explicit-html-approval'),err('integrity'));
  const h=fixture();await h.approve();h.afterApproval(()=>{h.grant()!.status='revoked';});
  await assert.rejects(h.host.readApproved(owner,input,'explicit-html-approval'),err('approval_required'));
});
test('existing exact artifact workflow accepts derived approved bytes but rejects the old manifest digest without relaxing checks',async()=>{
  const f=fixture();const p=await f.approve(),source=await f.host.readApproved(owner,input,'explicit-html-approval');
  const pinMap=new Map<string,ArtifactPin>();
  const canonical={...f.grant()!};
  const records:SponsorRecords={artifact:()=>canonical,artifactPin:()=>pinMap.get(canonical.artifactId)??null,insertArtifactPin:x=>{pinMap.set(x.artifactId,structuredClone(x));return true;},memory:()=>null,reply:()=>null,utterance:()=>null,consent:()=>null};
  const wire:string[]=[];let saved:Uint8Array|undefined,name='';
  const fetch:FetchLike=async(url,init)=>{
    const path=url.slice('http://sprite.internal/v1/gateway/box/fixture'.length);wire.push(path);
    if(path.startsWith('/upload/files/content')){
      assert(init?.body instanceof Uint8Array);const body=Buffer.from(init.body),boundary=new Headers(init.headers).get('content-type')?.split('boundary=')[1];assert(boundary);
      const meta=body.toString().match(/\r\n\r\n(\{[^\r\n]+\})\r\n/);assert(meta);const attr=JSON.parse(meta[1]!);name=attr.name;assert.equal(attr.parent.id,'42');
      const start=body.indexOf('\r\n\r\n',body.indexOf('Content-Disposition: form-data; name="file"'))+4,suffix=Buffer.from('\r\n--'+boundary+'--\r\n');
      assert.deepEqual(body.subarray(-suffix.length),suffix);saved=new Uint8Array(body.subarray(start,-suffix.length));assert.deepEqual(Buffer.from(saved),html);
      return new Response(JSON.stringify({entries:[{id:'100'}]}),{status:201});
    }
    assert(saved);
    if(path.startsWith('/2.0/files/100?fields='))return new Response(JSON.stringify({id:'100',name,parent:{id:'42'},size:saved.length,sha1:createHash('sha1').update(saved).digest('hex')}));
    assert.equal(path,'/2.0/files/100/content');return new Response(new Uint8Array(saved));
  };
  const limit={maxOperations:3,maxBytes:1024*1024,maxRecords:0,maxAudioMs:0,maxSpeechChars:0};
  const workflow=new SponsorWorkflows({scope,mode:'fixture',records,connectors:{box:{gateway:new GatewayClient('box','http://sprite.internal/v1/gateway/box/fixture',fetch),folderId:'42'}},
    policy:a=>a.actorId===owner,journal:new FixtureSponsorJournal(),budget:new SponsorBudget({box:limit,pinecone:{...limit,maxOperations:0},deepgram:{...limit,maxOperations:0}})});
  const ctx=(requestId:string)=>({...scope,actorId:owner,requestId}),upload={artifactId:p.artifact.artifactId,expectedRevision:revision,bytes:source.bytes};
  canonical.sha256=manifestSha256;
  await assert.rejects(workflow.archiveArtifact(ctx('wrong-digest'),upload),err('integrity'));assert.equal(wire.length,0);
  canonical.sha256=htmlSha256;
  const receipt=await workflow.archiveArtifact(ctx('approved'),upload);assert.equal(receipt.evidence.mode,'fixture');
  assert.equal(receipt.evidence.refs[0]?.sha256,htmlSha256);
  const retrieved=await workflow.retrieveArtifact(ctx('readback'),upload);assert.deepEqual(retrieved.bytes,html);
});
