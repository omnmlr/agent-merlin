import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { sha256 } from '@merlin/evidence-runtime';
import { CoreStore } from '../src/store.ts';
import { createCoreServer } from '../src/server.ts';
import { createFixtureAuthenticator } from '../src/auth.ts';

/** Actual private preview/Chromium focus, HTTP owner routes, injected model
 * response. The test verifies real preview evidence and local action admission;
 * it deliberately makes no provider request or production app changes. */
test('authenticated HTTP model proposal uses actual independently measured private preview and one-time highlight receipt',async()=>{
  const store=new CoreStore(':memory:'),owner='preview-owner',token='local-preview-owner-token';
  const auth=createFixtureAuthenticator([{id:owner,token,canCreateProject:true},{id:'viewer',token:'local-preview-viewer-token',canCreateProject:false}]);
  const project=store.createProject('Owned review',owner);store.setMember(project.id,owner,'viewer','viewer');
  const root=mkdtempSync(join(tmpdir(),'merlin-model-preview-action-'));
  const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const addr=probe.address();assert(addr&&typeof addr==='object');const port=addr.port;await new Promise<void>(resolve=>probe.close(()=>resolve()));
  const origin='http://127.0.0.1:'+port;
  const assets=[{path:'/index.html',bytes:Buffer.from('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}button{display:block;position:absolute;top:32px;left:25px;width:180px;height:44px}</style></head><body><button data-merlin-id="start">Review opening</button></body></html>')}];
  let calls=0;
  const core=createCoreServer({store,auth,ownerModel:{enabled:true,fetch:async(_url,init)=>{
    calls++;const body=JSON.parse(String(init?.body));assert(body.messages[0].content.includes('highlight-selection'));
    assert(JSON.stringify(body).includes('Review opening'));assert(!JSON.stringify(body).includes('private-project-focus'));
    return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:'{"reply":"I can highlight it.","action":"highlight-selection"}'}}]}),{headers:{'content-type':'application/json'}});
  }},projectPreview:{ownerId:owner,canvasOrigin:origin,stagingRoot:root,allowReviewedScripts:true,allowPointBridge:true,chromiumPath:process.env.CHROMIUM_PATH??'/usr/bin/chromium',
    approved:{projectId:project.id,surfaceId:'site-preview',title:'Owned review',sourceCommit:'a'.repeat(40),entry:'/index.html',revision:1,projectRevision:store.getProject(project.id).revision,files:assets.map(f=>({path:f.path,sha256:sha256(f.bytes)}))},assets}});
  core.server.listen(port,'127.0.0.1');await once(core.server,'listening');
  const prefix=origin+'/api/projects/'+project.id;
  const post=async(path:string,body:unknown,authToken=token)=>{const response=await fetch(prefix+path,{method:'POST',headers:{authorization:'Bearer '+authToken,'content-type':'application/json'},body:JSON.stringify(body)});return {status:response.status,data:await response.json() as any};};
  try{
    const open=await post('/project-preview/open',{});assert.equal(open.status,200);
    const {pointBridge,pin}=open.data;
    const render=await post('/project-preview/render',{width:390,height:720});assert.equal(render.status,200);
    const selection=await post('/project-preview/select',{frameDigest:render.data.frameDigest,x:115,y:54});assert.equal(selection.status,200);
    const sel=selection.data.evidence.selection,anchor=selection.data.anchors.find((a:any)=>a.objectId===sel.objectId).fingerprint,p=sel.properties;
    assert.equal(p.text,'Review opening');assert.equal(p.width,180);assert.equal(p.visible,true);assert.equal(p.inViewport,true);
    const focus=await post('/project-preview/focus',{nonce:pointBridge.nonce,requestId:'review-opening',manifestSha:pin.sha256,revision:pin.revision,x:115,y:54,viewport:{width:390,height:720},scroll:{x:0,y:0},target:{stableId:anchor.stableId,tag:anchor.tag,role:anchor.role,text:p.text,rect:{x:p.x,y:p.y,width:p.width,height:p.height}}});
    assert.equal(focus.status,200,JSON.stringify(focus.data.error));const privateFocus=focus.data.privateFocus;
    const configured=await post('/model/configure',{provider:'openrouter',model:'example/model',apiKey:'synthetic-key-not-real',confirmDataShare:true,confirmCharges:true});assert.equal(configured.status,200);assert.equal(calls,0);
    const reply=await post('/model/reply',{message:'Highlight this button.',selection:privateFocus});assert.equal(reply.status,200,JSON.stringify(reply.data.error));assert(reply.data.proposal);assert.equal(reply.data.source,'fixture');assert.equal(reply.data.proposal.label,'Review opening');assert.equal(calls,1);
    assert.equal((await post('/model/confirm-action',{proposalId:reply.data.proposal.id,confirm:true},'local-preview-viewer-token')).status,403);
    assert.equal((await post('/model/confirm-action',{proposalId:reply.data.proposal.id,confirm:false})).status,403);
    const accepted=await post('/model/confirm-action',{proposalId:reply.data.proposal.id,confirm:true});
    assert.equal(accepted.status,200);assert.equal(accepted.data.id,reply.data.proposal.id);assert.equal(accepted.data.kind,'highlight-selection');assert.equal(accepted.data.focusRequestId,privateFocus.requestId);assert.equal(accepted.data.manifestSha,privateFocus.manifestSha);assert(!JSON.stringify(accepted.data).includes(privateFocus.token));assert.equal(calls,1);
    assert.equal((await post('/model/confirm-action',{proposalId:reply.data.proposal.id,confirm:true})).status,409);
    const again=await post('/model/reply',{message:'Show the highlight again.',selection:privateFocus});assert.equal(again.status,200);assert(again.data.proposal);
    assert.equal((await post('/project-preview/invalidate',{nonce:pointBridge.nonce,manifestSha:pin.sha256,revision:pin.revision})).status,200);
    assert.equal((await post('/model/confirm-action',{proposalId:again.data.proposal.id,confirm:true})).status,409);
    assert.equal(calls,2);
    // No shared writes, source edits or external action receipts were invented.
    assert.equal(store.getView(project.id,owner).requirements.length,0);
    assert(!JSON.stringify(store.getEvents(project.id,0,100)).includes('highlight-selection'));
  }finally{await core.stop();store.close();rmSync(root,{recursive:true,force:true});}
});
