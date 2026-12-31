import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {request} from 'node:http';
import {CoreStore} from '../src/store.ts';
import {createCoreServer} from '../src/server.ts';
import {createHostedOwnerReviewAuthenticator,hostedReviewIdentity} from '../src/owner-review-auth.ts';
import {resolveHostedOwnerBox,hasHostedOwnerBoxAuthority} from '../src/hosted-owner-box.ts';

const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
test('hosted Box requires exact owner attestation, private approved project, explicit binding and strict canonical checkpoint routes',async()=>{
 const root=mkdtempSync(join(tmpdir(),'merlin-hosted-box-')),staging=join(root,'preview'),web=join(root,'web');
 mkdirSync(staging,{mode:0o700});mkdirSync(web,{mode:0o700});mkdirSync(join(web,'assets'));
 const files={'index.html':'<meta name="merlin-build" content="owner-review">','assets/demo.js':'void 0;','assets/demo.css':'body{color:black}'};
 for(const [path,bytes] of Object.entries(files))writeFileSync(join(web,path),bytes);
 writeFileSync(join(web,'staging-manifest.json'),JSON.stringify({version:1,mode:'owner-review',files:Object.entries(files).map(([path,bytes])=>({path,size:Buffer.byteLength(bytes),sha256:sha(bytes)}))}));
 const store=new CoreStore(':memory:'),reviewId=randomBytes(16).toString('hex'),owner=hostedReviewIdentity(reviewId),code=randomBytes(24).toString('base64url'),origin='https://merlin-hosted-test.sprites.app',start=Date.now();
 let now=start;const auth=createHostedOwnerReviewAuthenticator({origin,reviewId,codeSha256:sha(code),expiresAt:start+600000,codeExpiresAt:start+300000},()=>now);
 const p=store.createProject('Approved School',owner.id,owner.authScope),other=store.createProject('Other project',owner.id,owner.authScope);
 const html='<html><head></head><body><h1>Approved</h1></body></html>';
 const preview={ownerId:owner.id,ownerScope:owner.authScope,canvasOrigin:origin,stagingRoot:staging,approved:{projectId:p.id,projectRevision:p.revision,revision:1,surfaceId:'approved-site-preview',title:p.title,entry:'/index.html',sourceCommit:'a'.repeat(40),files:[{path:'/index.html',sha256:sha(html)}]},assets:[{path:'/index.html',bytes:Buffer.from(html)}]};
 const ctx={store,auth,approved:[preview],confirmed:true},cfg={version:1,allowLiveDispatch:true,projectTitle:p.title,gatewayBaseUrl:'http://sprite.internal/v1/gateway/box/test-only',folderId:'123'};
 let calls=0;const prevFetch=globalThis.fetch;globalThis.fetch=async()=>{calls++;throw Error('unexpected provider call')};
 let core:ReturnType<typeof createCoreServer>|undefined;
 try{
  for(const wrong of [{...cfg,allowLiveDispatch:false},{...cfg,folderId:'0'},{...cfg,folderId:'0123'},{...cfg,projectTitle:other.title},{...cfg,gatewayBaseUrl:'https://external.invalid'},{...cfg,model:'x'}])assert.throws(()=>resolveHostedOwnerBox(wrong,ctx));
  assert.throws(()=>resolveHostedOwnerBox(cfg,{...ctx,confirmed:false}));
  assert.throws(()=>resolveHostedOwnerBox(cfg,{...ctx,auth:{...auth}}));
  const host=resolveHostedOwnerBox(cfg,ctx);
  assert.equal(host.projects[0]?.connectors.box?.gateway.transportKind(),'native');
  assert.equal(host.projects[0]?.connectors.box?.gateway.availability().state,'connected-unverified');
  assert.equal(host.projects[0]?.limits.box.maxOperations,2);assert.equal(host.projects[0]?.limits.box.maxBytes,2*80*1024);
  assert.equal(host.projects[0]?.connectors.deepgram,undefined);assert.equal(host.projects[0]?.connectors.pinecone,undefined);
  assert.equal(hasHostedOwnerBoxAuthority(host,store,auth,[preview]),true);assert.equal(hasHostedOwnerBoxAuthority({...host},store,auth,[preview]),false);
  assert.equal(hasHostedOwnerBoxAuthority(host,store,auth,[]),false);assert.equal(hasHostedOwnerBoxAuthority(host,store,{...auth},[preview]),false);
  assert.throws(()=>createCoreServer({store,auth,stagingWebDirectory:web,projectPreview:preview,sponsorHost:{...host}}),/unapproved sponsor/);
  core=createCoreServer({store,auth,stagingWebDirectory:web,projectPreview:preview,sponsorHost:host});
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');
  const address=core.server.address();assert(address&&typeof address==='object');const port=address.port;
  const call=(path:string,opts:{method?:string;body?:unknown;cookie?:string;requestOrigin?:string}={})=>new Promise<{status:number,body:string,cookie?:string}>((resolve,reject)=>{
    const body=opts.body===undefined?undefined:JSON.stringify(opts.body);
    const req=request({hostname:'127.0.0.1',port,path,method:opts.method??'GET',headers:{host:new URL(origin).host,...(opts.cookie?{cookie:opts.cookie}:{}),...(opts.requestOrigin?{origin:opts.requestOrigin,'sec-fetch-site':'same-origin'}:{}),...(body?{'content-type':'application/json','content-length':Buffer.byteLength(body)}:{})}},res=>{const chunks:Buffer[]=[];res.on('data',b=>chunks.push(b));res.on('end',()=>resolve({status:res.statusCode!,body:Buffer.concat(chunks).toString(),cookie:res.headers['set-cookie']?.[0]?.split(';')[0]}));});req.on('error',reject);req.end(body);
  });
  const path='/api/projects/'+p.id+'/sponsors';
  assert.equal((await call(path)).status,401);
  const logged=await call('/auth/login',{method:'POST',requestOrigin:origin,body:{code}});assert.equal(logged.status,303);const cookie=logged.cookie;assert.ok(cookie);
  const capabilities=await call(path,{cookie});assert.equal(capabilities.status,200);
  assert.equal(JSON.parse(capabilities.body).box,true);assert.equal(JSON.parse(capabilities.body).deepgram,false);
  assert.equal(JSON.parse((await call('/api/projects/'+other.id+'/sponsors',{cookie})).body).enabled,false);
  assert.equal((await call(path+'/artifacts/checkpoints',{cookie})).status,200);
  assert.equal((await call(path+'/artifacts/checkpoints?x=y',{cookie})).status,403);
  for(const route of ['artifacts/approve','artifacts/archive','artifacts/retrieve','artifacts/preview/archive','voice/call/start','memory/approve']){
    assert.equal((await call(path+'/'+route,{method:'POST',cookie,requestOrigin:origin,body:{}})).status,403,route);
  }
  assert.equal((await call(path+'/artifacts/checkpoints/prepare',{method:'POST',cookie,requestOrigin:'https://evil.invalid',body:{}})).status,403);
  const prepared=await call(path+'/artifacts/checkpoints/prepare',{method:'POST',cookie,requestOrigin:origin,body:{}});
  assert.equal(prepared.status,200,prepared.body);const candidate=JSON.parse(prepared.body).candidate;
  assert.equal((await call(path+'/artifacts/checkpoints/approve',{method:'POST',cookie,requestOrigin:origin,body:{expectedProjectRevision:candidate.revision,sha256:candidate.sha256,confirm:false}})).status,403);
  const approved=await call(path+'/artifacts/checkpoints/approve',{method:'POST',cookie,requestOrigin:origin,body:{expectedProjectRevision:candidate.revision,sha256:candidate.sha256,confirm:true}});
  assert.equal(approved.status,201,approved.body);
  assert.equal(JSON.parse(approved.body).checkpoint.status,'approved');
  const listed=await call(path+'/artifacts/checkpoints',{cookie});assert.equal(JSON.parse(listed.body).checkpoints.length,1);
  now=start+600001;
  assert.equal((await call(path,{cookie})).status,401);
  assert.equal(calls,0,'no native or injected provider operations dispatched');
 }finally{globalThis.fetch=prevFetch;auth.revoke();await core?.stop();store.close();rmSync(root,{recursive:true,force:true});}
});
