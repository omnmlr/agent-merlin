/** Full local integration: actual CoreStore, real local fixture auth, real
 * sponsor operator policy and its unmodified synthetic Deepgram transport,
 * actual HttpReplyHost/ReplySession, Chromium native audio decoder.
 * No provider requests, model calls, real credentials or network except
 * controlled loopback. A finite static proxy forwards Core responses AS IS. */
import {build} from 'vite';
import {chromium} from 'playwright';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer,request as nodeRequest} from 'node:http';
import {once} from 'node:events';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {CoreStore} from '../../../apps/server/src/store.ts';
import {createFixtureAuthenticator} from '../../../apps/server/src/auth.ts';
import {createCoreServer} from '../../../apps/server/src/server.ts';
import {resolveSponsorOperator} from '../../../apps/server/src/sponsor-operator.ts';
import {sponsorTenant} from '../../../apps/server/src/sponsor-state.ts';
import {HttpReplyHost,ReplySession} from '../src/index.ts';

const root=dirname(dirname(fileURLToPath(import.meta.url)));
const tmp=await mkdtemp(join(tmpdir(),'merlin-reply-core-qualification-'));
const originalFetch=globalThis.fetch;
const owner='fixture-owner',viewer='fixture-viewer';
const ownerToken='local-owner-'+randomUUID(),viewerToken='local-viewer-'+randomUUID();
const text='Exact fixture reply: café and 🧙.',lostText='Another reviewed synthetic reply.';
const sha=x=>createHash('sha256').update(x).digest('hex');
const auth=createFixtureAuthenticator([{id:owner,token:ownerToken,canCreateProject:true},{id:viewer,token:viewerToken}]);
let store,core,server,browser,coreOrigin;
const deniedExternal=[],browserExternal=[],wire=[];
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return s.address().port;};
try{
  const out=join(tmp,'build');
  await build({root,logLevel:'warn',build:{outDir:out,emptyOutDir:true,rollupOptions:{input:join(root,'test/reply-core-browser/index.html')}}});
  store=new CoreStore(join(tmp,'core.sqlite'));
  const project=store.createProject('Private synthetic qualification',owner);
  store.setMember(project.id,owner,viewer,'viewer');
  const scope={projectId:project.id,tenantId:sponsorTenant(null,owner),actorId:owner};
  const prefix='/api/projects/'+project.id+'/sponsors';
  const limits={maxOperations:2,maxBytes:64*1024,maxRecords:0,maxAudioMs:0,maxSpeechChars:160};
  // Officially supported existing local fixture operator path. No injected
  // replacement of sponsor routes, receipt, evidence or speech output.
  const operator=await resolveSponsorOperator({MERLIN_SPONSOR_MODE:'fixture',MERLIN_SPONSOR_CONFIG_JSON:JSON.stringify({
    version:1,projects:[{projectId:project.id,ownerId:owner,tenantId:scope.tenantId,caps:{speechChars:80},connectors:{deepgram:{operations:['speak-reply'],limits}}}]
  })},{store,auth});
  assert.equal(operator.summary.providerQualification,'synthetic-only');assert.equal(operator.summary.liveDispatchEnabled,false);
  assert.equal(operator.host.mode,'fixture');assert.equal(operator.host.projects[0].connectors.deepgram.gateway.transportKind(),'injected');
  core=createCoreServer({store,auth,sponsorHost:operator.host});
  const corePort=await listen(core.server);coreOrigin='http://127.0.0.1:'+corePort;
  // The only Node fetch allowed for the remainder of the test is this actual
  // local Core origin. Existing synthetic provider uses a finite in-process
  // transport; accidental global provider calls fail and are counted.
  globalThis.fetch=(input,init)=>{
    const u=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
    if(u.origin!==coreOrigin){deniedExternal.push(u.origin);throw Error('Test refused external fetch');}
    return originalFetch(input,init);
  };
  const direct=(token,request=globalThis.fetch)=>new HttpReplyHost(project.id,{token,request:(path,init)=>{
    assert.equal(typeof path,'string');assert.ok(path.startsWith(prefix));return request(coreOrigin+path,init);
  }});
  const capability=async()=>{const r=await fetch(coreOrigin+prefix,{headers:{authorization:'Bearer '+ownerToken},signal:AbortSignal.timeout(5000)});assert.equal(r.status,200);return r.json();};
  const init=await capability();assert.equal(init.enabled,true);assert.equal(init.mode,'fixture');assert.equal(init.deepgram,true);assert.equal(init.streamingSpeech,false);
  assert.equal(init.usage.deepgram.operations,0);
  // Deliberately false local UI role assertions must not bypass actual Core.
  // The viewer's real fixture-authenticated request is rejected, before usage.
  const denied=new ReplySession({host:direct(viewerToken),scope:{...scope,actorId:viewer},mode:'fixture',isCurrentOwner:()=>true});
  const review=await denied.review('Viewer cannot approve');
  denied.confirm({...scope,actorId:viewer,replyId:review.replyId,revision:review.revision,text:review.text,sha256:review.sha256,mode:'fixture',purpose:'buffered-speech-reply',approvedExactText:true,sendForSynthesis:true});
  await denied.submit();assert.equal(denied.snapshot().phase,'rejected');assert.equal(denied.snapshot().providerDispatched,false);denied.dispose();
  assert.equal((await capability()).usage.deepgram.operations,0);
  const unauth=new HttpReplyHost(project.id,{request:(path,init)=>fetch(coreOrigin+path,init)});
  await assert.rejects(unauth.capabilities(),e=>e.status===401);
  // Trusted test server only serves exact bundle files and forwards the four
  // exact sponsor routes to the actual Core on loopback. It neither injects
  // test auth nor creates, edits, interprets or substitutes JSON responses.
  const permitted=new Set(['/voice/replies/approve','/voice/consents/grant','/voice/replies/speak','/voice/consents/revoke'].map(p=>prefix+p));
  server=createServer(async(req,res)=>{
    try{
      const u=new URL(req.url,'http://127.0.0.1');
      if(u.pathname.startsWith('/api/')){
        if(req.method!=='POST'||u.search||!permitted.has(u.pathname)){res.writeHead(404).end();return;}
        assert.equal(req.headers.authorization,'Bearer '+ownerToken);
        const upstream=nodeRequest({host:'127.0.0.1',port:corePort,path:req.url,method:req.method,headers:{...req.headers}},received=>{
          wire.push({path:u.pathname.slice(prefix.length),status:received.statusCode});res.writeHead(received.statusCode,received.headers);received.pipe(res);
        });
        upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});
        req.pipe(upstream);return;
      }
      const path=resolve(out,'.'+u.pathname);
      if(req.method!=='GET'||path===out||relative(out,path).startsWith('..'+sep)||!(await stat(path)).isFile()){res.writeHead(404).end();return;}
      res.writeHead(200,{'Content-Type':path.endsWith('.html')?'text/html':path.endsWith('.js')?'text/javascript':'application/octet-stream','Cache-Control':'no-store'}).end(await readFile(path));
    }catch{if(!res.headersSent)res.writeHead(500);res.end();}
  });
  const origin='http://127.0.0.1:'+await listen(server),executablePath=process.env.MERLIN_CHROMIUM_EXECUTABLE;
  browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:['--no-sandbox','--autoplay-policy=user-gesture-required']});
  const ctx=await browser.newContext();const errors=[];
  await ctx.route('**/*',route=>{const u=route.request().url();if(u.startsWith(origin+'/')||u.startsWith('blob:')||u.startsWith('data:'))return route.continue();browserExternal.push(new URL(u).origin);return route.abort();});
  const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
  // Ephemeral controlled fixture token only, delivered in page memory, not
  // static assets, URL, browser storage, reports or external origins.
  await page.addInitScript(data=>{window.replyCoreBootstrap=data;},{scope,token:ownerToken});
  await page.goto(origin+'/test/reply-core-browser/index.html');await page.waitForFunction(()=>window.replyCoreFixture);
  const state=()=>page.evaluate(()=>window.replyCoreFixture.snapshot());
  const audio=()=>page.evaluate(()=>window.replyCoreFixture.audio());
  assert.equal((await state()).phase,'idle');assert.equal((await audio()).src,null);assert.deepEqual(wire,[]);
  await page.click('#review');await page.waitForFunction(()=>window.replyCoreFixture.snapshot().phase==='review');
  const d=(await state()).draft;assert.equal(d.text,text);assert.equal(d.sha256,sha(text));assert.deepEqual(wire,[]);
  await page.click('#confirm');assert.equal((await state()).phase,'approved');assert.deepEqual(wire,[]);
  await page.click('#send');await page.waitForFunction(()=>['audio-ready','uncertain','rejected'].includes(window.replyCoreFixture.snapshot().phase));
  const snap=await state();assert.equal(snap.phase,'audio-ready',snap.errorCode);
  assert.equal(snap.evidence.result,'synthetic-fixture');assert.equal(snap.evidence.mode,'fixture');
  assert.equal(snap.audio.byteLength,3244);assert.equal(snap.audio.durationMs,100);assert.equal(snap.audio.sampleRate,16000);
  assert.equal(snap.audio.sha256,snap.evidence.audioSha256);assert.equal(snap.evidence.characters,[...text].length);
  assert.equal((await audio()).src,null);assert.equal((await audio()).paused,true);
  assert.deepEqual(wire,[{path:'/voice/replies/approve',status:201},{path:'/voice/consents/grant',status:200},{path:'/voice/replies/speak',status:200}]);
  const firstUsage=(await capability()).usage.deepgram;assert.equal(firstUsage.operations,1);assert.equal(firstUsage.speechChars,[...text].length);
  // Actual durable operation lookup, not invented receipt or audio replay.
  const operation=(await direct(ownerToken).operation(snap.requestId,new AbortController().signal)).operation;
  assert.equal(operation.status,'complete');assert.equal(operation.mode,'fixture');assert.equal(operation.evidence.projectId,scope.projectId);
  assert.equal(operation.evidence.tenantId,scope.tenantId);assert.equal(operation.evidence.actorId,owner);
  assert.equal(operation.evidence.refs[0].sha256,sha(text));assert.equal(operation.evidence.refs[0].approvalId,snap.evidence.approvalId);
  assert.equal(operation.evidence.metrics.audioSha256,snap.audio.sha256);assert.equal(operation.audioBase64,undefined);
  const noPlayEvents=await page.evaluate(()=>window.replyCoreFixture.mediaEvents());assert.deepEqual(noPlayEvents,[]);
  // Fixture WAV is intentionally only 100 ms, so observe true media events
  // instead of trying to catch a transient play clock by polling. No sound
  // is claimed: inspect actual PCM and verify all samples are zero.
  await page.click('#play');
  await page.waitForFunction(()=>window.replyCoreFixture.mediaEvents().some(e=>e.type==='ended'));
  const events=await page.evaluate(()=>window.replyCoreFixture.mediaEvents());assert(events.some(e=>e.type==='playing'));
  const ended=events.find(e=>e.type==='ended');assert.ok(ended.currentTime>=0.09&&ended.duration===0.1);
  const decoded=await page.evaluate(()=>window.replyCoreFixture.verifiedBytes());assert.equal(decoded.length,1);assert.equal(decoded[0].byteLength,3244);assert.equal(decoded[0].nonzeroSamples,0);
  assert.equal((await state()).phase,'audio-ready');assert.equal((await audio()).paused,true);assert.equal((await audio()).src,null);
  assert.equal(await page.evaluate(async u=>{try{await fetch(u);return false;}catch{return true;}},decoded[0].url),true);
  await page.click('#revoke');await page.waitForFunction(()=>window.replyCoreFixture.snapshot().phase==='revoked');
  assert.equal((await state()).audio,undefined);assert.equal((await state()).revocation,'revoked');assert.equal((await audio()).src,null);
  assert.deepEqual(wire.at(-1),{path:'/voice/consents/revoke',status:200});
  await page.click('#dispose');assert.equal((await state()).phase,'disposed');assert.equal((await state()).draft,undefined);
  assert.equal((await capability()).usage.deepgram.operations,1);assert.deepEqual(errors,[]);
  // A second, separately reviewed source is allowed within the two-op test
  // budget. Simulate the loss of the *actual successful reply response* after
  // Core commits its receipt; never retry speech. The exact GET reconciles
  // complete-no-audio, and the existing Core receipt does not replay bytes.
  let actualSpeakStatus,lookupCount=0;
  const lossy=direct(ownerToken,async(url,init)=>{
    const response=await globalThis.fetch(url,init);
    if(url.endsWith('/voice/replies/speak')){
      actualSpeakStatus=response.status;assert.equal(response.status,200);
      await response.body.cancel();throw Error('Fixture deliberately loses returned speech bytes');
    }
    if(url.includes('/operations/'))lookupCount++;
    return response;
  });
  const lost=new ReplySession({host:lossy,scope,mode:'fixture',isCurrentOwner:()=>true});
  const l=await lost.review(lostText);
  lost.confirm({...scope,replyId:l.replyId,revision:l.revision,text:l.text,sha256:l.sha256,mode:'fixture',purpose:'buffered-speech-reply',approvedExactText:true,sendForSynthesis:true});
  await lost.submit();assert.equal(actualSpeakStatus,200);assert.equal(lost.snapshot().phase,'uncertain');assert.equal(lost.snapshot().audio,undefined);
  await assert.rejects(lost.submit());await lost.reconcile();assert.equal(lookupCount,1);assert.equal(lost.snapshot().phase,'complete-no-audio');assert.equal(lost.snapshot().audio,undefined);
  await assert.rejects(lost.play());assert.equal(lost.snapshot().operation.status,'complete');assert.equal(lost.snapshot().evidence.result,'synthetic-fixture');
  await lost.revoke();assert.equal(lost.snapshot().phase,'revoked');lost.dispose();
  const finalUsage=(await capability()).usage.deepgram;assert.equal(finalUsage.operations,2);assert.equal(finalUsage.speechChars,[...text].length+[...lostText].length);
  assert.deepEqual(browserExternal,[]);assert.deepEqual(deniedExternal,[]);
  // This report excludes generated fixture tokens, original reply content and
  // private project/tenant IDs; it documents actual scope/receipt checks.
  console.log(JSON.stringify({mode:'actual-core-local-synthetic-operator',browser:browser.version(),actualAuthenticatedCore:true,providerQualification:operator.summary.providerQualification,
    rejectedViewerBeforeUsage:true,unauthenticatedDenied:true,exactReviewedTextApproval:true,noAutoPlay:true,actualMediaDecoder:{durationMs:snap.audio.durationMs,byteLength:decoded[0].byteLength,nonzeroSamples:decoded[0].nonzeroSamples,actualEndedSeconds:ended.currentTime},
    blobRevoked:true,consentRevoked:true,exactBrowserRoutes:wire,lostActualResponse:{status:actualSpeakStatus,lookupCount,final:'complete-no-audio'},logicalFixtureUsage:finalUsage,
    externalRequests:0,liveProviderCalls:0,pass:true},null,2));
  await ctx.close();
}finally{
  globalThis.fetch=originalFetch;
  await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));
  await core?.stop();store?.close();await rm(tmp,{recursive:true,force:true});
}
