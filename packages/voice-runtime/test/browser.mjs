/**
 * Actual Chromium input pipeline, but the media stream comes from a generated
 * sine-wave file passed via Chrome's fake microphone flag. No real mic or
 * provider call; all Core responses are synthetic. Vite production build also
 * qualifies worklet bundling and actual browser WAV/crypto APIs.
 */
import {build} from "vite";
import {chromium} from "playwright";
import {mkdtemp,writeFile,readFile,rm,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,dirname,resolve,relative,sep} from "node:path";
import {fileURLToPath} from "node:url";
import {createServer} from "node:http";
import assert from "node:assert/strict";
import {encodePcm16} from "../src/wav.ts";
const root=dirname(dirname(fileURLToPath(import.meta.url)));
const tmp=await mkdtemp(join(tmpdir(),"merlin-voice-chromium-fixture-"));
let server,browser;
try{
  const fakeAudio=join(tmp,"synthetic-microphone.wav");
  const samples=Float32Array.from({length:32000},(_,i)=>.4*Math.sin(2*Math.PI*440*i/16000));
  await writeFile(fakeAudio,encodePcm16(samples));
  const out=join(tmp,"build");
  await build({root,logLevel:"warn",build:{outDir:out,emptyOutDir:true,rollupOptions:{input:join(root,"test/browser/index.html")}}});
  const types={".html":"text/html",".js":"text/javascript",".css":"text/css",".wav":"audio/wav"};
  server=createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,"http://127.0.0.1");let path=resolve(out,"."+url.pathname);
      if(relative(out,path).startsWith(".."+sep)||path===out){res.writeHead(404).end();return;}
      if(!(await stat(path)).isFile()){res.writeHead(404).end();return;}
      const ext=path.slice(path.lastIndexOf("."));
      res.writeHead(200,{"Content-Type":types[ext]??"application/octet-stream","Cache-Control":"no-store"});res.end(await readFile(path));
    }catch{res.writeHead(404).end();}
  });
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const origin="http://127.0.0.1:"+server.address().port;
  const executablePath=process.env.MERLIN_CHROMIUM_EXECUTABLE;
  browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:[
    "--no-sandbox","--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream","--use-file-for-fake-audio-capture="+fakeAudio
  ]});
  const context=await browser.newContext({permissions:["microphone"]});
  const external=[];
  await context.route("**/*",route=>{
    const u=route.request().url();
    if(u.startsWith(origin+"/")||u.startsWith("blob:")||u.startsWith("data:"))return route.continue();
    external.push(u);return route.abort();
  });
  const page=await context.newPage();
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  await page.goto(origin+"/test/browser/index.html");
  await page.waitForFunction(()=>window.voiceFixture);
  assert.equal(await page.evaluate(()=>window.voiceFixture.snapshot().phase),"idle");
  assert.deepEqual(await page.evaluate(()=>window.voiceFixture.calls()),[]);
  await page.click("#record");
  await page.waitForFunction(()=>window.voiceFixture.snapshot().phase==="recording");
  await page.waitForFunction(()=>window.voiceFixture.snapshot().progress.durationMs>=250);
  await page.click("#stop");await page.waitForFunction(()=>window.voiceFixture.snapshot().phase==="preview");
  let snap=await page.evaluate(()=>window.voiceFixture.snapshot());
  assert.equal(snap.captureOrigin,"browser-microphone");assert.ok(snap.take.durationMs>=250&&snap.take.durationMs<=30000);
  const pcm=await page.evaluate(()=>window.voiceFixture.previewBytes());
  assert.equal(pcm.tag,"RIFF");assert.equal(pcm.format,1);assert.equal(pcm.rate,16000);assert.equal(pcm.channels,1);assert.equal(pcm.bits,16);
  assert.equal(pcm.length,snap.take.byteLength);assert.equal(pcm.sha256,snap.take.sha256);
  assert.ok(pcm.nonzero>0&&pcm.max>10,"real fake-device pipeline yielded nonzero PCM");
  assert.equal(await page.evaluate(()=>window.voiceFixture.audioPaused()),true);
  assert.deepEqual(await page.evaluate(()=>window.voiceFixture.trackStates()),["ended"]);
  assert.deepEqual(await page.evaluate(()=>window.voiceFixture.calls()),[]);
  await page.click("#confirm");assert.equal(await page.evaluate(()=>window.voiceFixture.snapshot().phase),"approved");
  assert.deepEqual(await page.evaluate(()=>window.voiceFixture.calls()),[]);
  await page.click("#send");await page.waitForFunction(()=>window.voiceFixture.snapshot().phase==="transcript-ready");
  snap=await page.evaluate(()=>window.voiceFixture.snapshot());
  assert.equal(snap.transcript.sourceMode,"fixture");assert.equal(snap.transcript.evidence.result,"synthetic-fixture");
  const calls=await page.evaluate(()=>window.voiceFixture.calls());
  assert.equal(calls.length,3);assert.equal(calls[0].bytes,pcm.length);assert.equal(calls[2].bytes,pcm.length);
  const old=await page.evaluate(()=>window.voiceFixture.preview());
  await page.click("#discard");assert.equal(await page.evaluate(()=>window.voiceFixture.snapshot().phase),"idle");
  assert.equal(await page.evaluate(async(u)=>{try{await fetch(u);return false}catch{return true}},old),true);
  await page.click("#short");await page.click("#record");
  await page.waitForFunction(()=>window.voiceFixture.snapshot().phase==="preview");
  const capped=await page.evaluate(()=>window.voiceFixture.snapshot());
  assert.equal(capped.take.endedBy,"limit");assert.ok(capped.take.durationMs<=500&&capped.take.byteLength<=16044);
  assert.equal((await page.evaluate(()=>window.voiceFixture.trackStates())).at(-1),"ended");
  assert.deepEqual(await page.evaluate(()=>window.voiceFixture.calls()),[]);
  // Stop/discard local capture without consent; there must still be no calls.
  await page.click("#cancel");assert.equal(await page.evaluate(()=>window.voiceFixture.snapshot().phase),"cancelled");
  assert.deepEqual(await page.evaluate(()=>window.voiceFixture.calls()),[]);
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({mode:"synthetic-chromium-fake-mic-and-core",browser:browser.version(),actualWebAudio:true,
    actualWav:{bytes:pcm.length,rate:pcm.rate,channels:pcm.channels,bits:pcm.bits,nonzeroSamples:pcm.nonzero,maxPcmMagnitude:pcm.max},
    localPreviewNoAutoplay:true,tracksStopped:true,confirmationBeforeUpload:true,exactFixtureRouteSequence:true,
    boundedAutoStop:{durationMs:capped.take.durationMs,bytes:capped.take.byteLength},externalRequests:external.length,liveProviderCalls:0,pass:true},null,2));
  await context.close();
}finally{await browser?.close();if(server)await new Promise(r=>server.close(r));await rm(tmp,{recursive:true,force:true});}
