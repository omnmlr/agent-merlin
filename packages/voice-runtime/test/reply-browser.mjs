/** Actual production Vite browser build, real same-origin HTTP, actual browser
 * media decoder with deterministic synthetic PCM tone. Never a real provider. */
import {build} from 'vite';
import {chromium} from 'playwright';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {encodePcm16} from '../src/wav.ts';
const root=dirname(dirname(fileURLToPath(import.meta.url)));
const tmp=await mkdtemp(join(tmpdir(),'merlin-reply-browser-fixture-'));
const scope={projectId:'fixture-project',tenantId:'fixture-tenant',actorId:'fixture-owner'};
const prefix='/api/projects/'+scope.projectId+'/sponsors';
const text='Fixture reply: café and 🧙.';
const tone=encodePcm16(Float32Array.from({length:48000},(_,i)=>.15*Math.sin(2*Math.PI*300*i/16000)));
const sha=x=>createHash('sha256').update(x).digest('hex');
const calls=[];let draft,consented=false;
const consentId='fixture-consent',approvalId='fixture-approval';
let browser,server;
try{
  const out=join(tmp,'build');
  await build({root,logLevel:'warn',build:{outDir:out,emptyOutDir:true,rollupOptions:{input:join(root,'test/reply-browser/index.html')}}});
  server=createServer(async(req,res)=>{
    const json=(status,body)=>res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(body));
    try{
      const u=new URL(req.url,'http://127.0.0.1');
      if(u.pathname.startsWith(prefix+'/')){
        assert.equal(req.method,'POST');assert.equal(req.headers.authorization,undefined);assert.equal(req.headers['content-type'],'application/json');
        const chunks=[];for await(const c of req){chunks.push(c);if(chunks.reduce((sum,x)=>sum+x.length,0)>8192)throw Error('too large');}
        const body=JSON.parse(Buffer.concat(chunks).toString());calls.push(u.pathname.slice(prefix.length));
        if(u.pathname===prefix+'/voice/replies/approve'){
          assert.deepEqual(Object.keys(body).sort(),['replyId','revision','text']);assert.equal(body.text,text);assert.equal(body.revision,1);
          draft=body;return json(201,{reply:{resourceId:body.replyId,revision:1,sha256:sha(text),consentId,approvalId,consentStatus:'pending'}});
        }
        if(u.pathname===prefix+'/voice/consents/grant'){
          assert.deepEqual(body,{consentId,sha256:sha(text),confirm:true});assert.ok(draft);consented=true;
          return json(200,{consent:{consentId,status:'granted',expiresAt:new Date(Date.now()+600_000).toISOString()}});
        }
        if(u.pathname===prefix+'/voice/replies/speak'){
          assert.ok(consented);assert.deepEqual(Object.keys(body).sort(),['expectedRevision','replyId','requestId']);assert.equal(body.replyId,draft.replyId);assert.equal(body.expectedRevision,1);
          return json(200,{audioBase64:Buffer.from(tone).toString('base64'),mimeType:'audio/wav',evidence:{...scope,schema:1,eventId:'fixture-evidence',timestamp:new Date().toISOString(),
            requestId:body.requestId,provider:'deepgram',operation:'speak-reply',mode:'fixture',result:'synthetic-fixture',
            refs:[{id:draft.replyId,revision:1,sha256:sha(text),approvalId}],metrics:{mode:'buffered-http',audioBytes:tone.length,audioSha256:sha(tone),characters:[...text].length}}});
        }
        if(u.pathname===prefix+'/voice/consents/revoke'){assert.deepEqual(body,{consentId});consented=false;return json(200,{status:'revoked'});}
        throw Error('unexpected route');
      }
      const path=resolve(out,'.'+u.pathname);
      if(path===out||relative(out,path).startsWith('..'+sep)||!(await stat(path)).isFile()){res.writeHead(404).end();return;}
      res.writeHead(200,{'Content-Type':path.endsWith('.html')?'text/html':path.endsWith('.js')?'text/javascript':'application/octet-stream','Cache-Control':'no-store'}).end(await readFile(path));
    }catch{json(500,{error:{code:'fixture_failed'}});}
  });
  await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});
  const origin='http://127.0.0.1:'+server.address().port,executablePath=process.env.MERLIN_CHROMIUM_EXECUTABLE;
  browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:['--no-sandbox','--autoplay-policy=user-gesture-required']});
  const ctx=await browser.newContext();const errors=[],external=[];
  await ctx.route('**/*',route=>{const u=route.request().url();if(u.startsWith(origin+'/')||u.startsWith('blob:')||u.startsWith('data:'))return route.continue();external.push(u);return route.abort();});
  const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/test/reply-browser/index.html');await page.waitForFunction(()=>window.replyFixture);
  const state=()=>page.evaluate(()=>window.replyFixture.snapshot());const audio=()=>page.evaluate(()=>window.replyFixture.audio());
  assert.equal((await state()).phase,'idle');assert.equal((await audio()).src,null);assert.deepEqual(calls,[]);
  await page.click('#review');await page.waitForFunction(()=>window.replyFixture.snapshot().phase==='review');assert.equal((await state()).draft.sha256,sha(text));assert.deepEqual(calls,[]);
  await page.click('#confirm');assert.equal((await state()).phase,'approved');assert.deepEqual(calls,[]);
  await page.click('#send');await page.waitForFunction(()=>window.replyFixture.snapshot().phase==='audio-ready');
  const snap=await state();assert.equal(snap.evidence.result,'synthetic-fixture');assert.equal(snap.audio.sha256,sha(tone));assert.equal(snap.audio.durationMs,3000);assert.equal(snap.audio.byteLength,tone.length);
  assert.equal((await audio()).src,null);assert.equal((await audio()).paused,true);
  assert.deepEqual(calls,['/voice/replies/approve','/voice/consents/grant','/voice/replies/speak']);
  await page.click('#play');await page.waitForFunction(()=>{const a=window.replyFixture.audio();return !a.paused&&a.currentTime>0.08;});
  const playing=await audio();assert.ok(playing.src.startsWith('blob:'));assert.equal(playing.duration,3);assert.ok(playing.readyState>=2);
  const bytes=await page.evaluate(async(url)=>{const b=await (await fetch(url)).arrayBuffer();const v=new DataView(b);let n=0;for(let i=44;i<b.byteLength;i+=2)if(v.getInt16(i,true)!==0)n++;return {byteLength:b.byteLength,nonzero:n};},playing.src);
  assert.equal(bytes.byteLength,tone.length);assert.ok(bytes.nonzero>10000);
  await page.click('#stop');assert.equal((await state()).phase,'audio-ready');assert.equal((await audio()).paused,true);assert.equal((await audio()).src,null);
  assert.equal(await page.evaluate(async u=>{try{await fetch(u);return false;}catch{return true;}},playing.src),true);
  await page.click('#play');await page.waitForFunction(()=>!window.replyFixture.audio().paused);const second=(await audio()).src;assert.notEqual(second,playing.src);
  await page.click('#revoke');await page.waitForFunction(()=>window.replyFixture.snapshot().phase==='revoked');
  assert.equal((await state()).audio,undefined);assert.equal((await audio()).paused,true);assert.equal((await audio()).src,null);
  assert.equal(await page.evaluate(async u=>{try{await fetch(u);return false;}catch{return true;}},second),true);
  assert.deepEqual(calls,['/voice/replies/approve','/voice/consents/grant','/voice/replies/speak','/voice/consents/revoke']);
  await page.click('#dispose');assert.equal((await state()).phase,'disposed');assert.equal((await state()).draft,undefined);
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({mode:'synthetic-http-and-audio-fixture',browser:browser.version(),actualHttp:true,actualDecodedAudio:{...bytes,duration:playing.duration,advancedSeconds:playing.currentTime},exactReviewHash:snap.draft.sha256,noAutoPlay:true,explicitPlayback:true,stoppedAndRevokedBlobUrls:true,exactRoutes:calls,externalRequests:external.length,liveProviderCalls:0,pass:true},null,2));
  await ctx.close();
}finally{await browser?.close();if(server)await new Promise(r=>server.close(r));await rm(tmp,{recursive:true,force:true});}
