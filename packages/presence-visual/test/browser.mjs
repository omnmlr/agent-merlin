import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,stat,mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {join,resolve,dirname,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {build} from 'vite';
import {chromium} from 'playwright';
const packageRoot=dirname(dirname(fileURLToPath(import.meta.url)));
const root=join(packageRoot,'demo');
const temporary=await mkdtemp(join(tmpdir(),'merlin-presence-demo-'));
const output=resolve(process.env.MERLIN_PRESENCE_SCREENSHOTS??join(packageRoot,'test-results'));
await mkdir(output,{recursive:true});
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8'};
let server,browser;
const sha=buf=>createHash('sha256').update(buf).digest('hex');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
try{
 const out=join(temporary,'dist');
 await build({root,base:'./',logLevel:'warn',build:{outDir:out,emptyOutDir:true}});
 server=createServer(async(req,res)=>{
   try{
    const url=new URL(req.url,'http://127.0.0.1');const path=resolve(out,'.'+(url.pathname==='/'?'/index.html':url.pathname));
    if(relative(out,path).startsWith('..'+sep)||path===out||!(await stat(path)).isFile()){res.writeHead(404).end();return;}
    res.writeHead(200,{'Content-Type':types[path.slice(path.lastIndexOf('.'))]??'application/octet-stream','Cache-Control':'no-store'});res.end(await readFile(path));
   }catch{res.writeHead(404).end();}
 });
 await new Promise((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',yes);});
 const origin='http://127.0.0.1:'+server.address().port;
 const executablePath=process.env.CHROMIUM_PATH;
 browser=await chromium.launch({headless:true,chromiumSandbox:true,...(executablePath?{executablePath}:{}),args:['--disable-background-networking']});
 const external=[],errors=[];
 async function newPage(viewport,extra={}){
   const context=await browser.newContext({viewport,deviceScaleFactor:1,...extra});
   await context.route('**/*',route=>{const url=route.request().url();if(url.startsWith(origin+'/')||url.startsWith('data:')||url.startsWith('blob:'))return route.continue();external.push(new URL(url).origin);return route.abort();});
   const p=await context.newPage();p.on('pageerror',e=>errors.push(e.message));return p;
 }
 const page=await newPage({width:1440,height:960});
 await page.goto(origin);await page.waitForFunction(()=>window.lumenDemo?.metrics()[0].framesRendered>3);
 await pause(600);
 const initial=await page.evaluate(()=>window.lumenDemo.metrics());
 assert.equal(initial[0].renderer,'webgl2','actual WebGL2 qualification');
 assert.equal(initial[0].fallbackReason,'none');
 assert.equal(initial[0].state,'working');
 assert.equal(initial.length,4);
 assert.ok(initial.every(x=>x.pixels<=420_000&&x.width<=2048&&x.height<=2048));
 await page.screenshot({path:join(output,'lumen-desktop-working.png'),fullPage:true});
 await page.locator('#lumen').screenshot({path:join(output,'lumen-hero-working.png')});
 await page.locator('.samples').screenshot({path:join(output,'lumen-compact.png')});
 const a=await page.locator('#lumen').screenshot();await pause(250);const b=await page.locator('#lumen').screenshot();
 assert.notEqual(sha(a),sha(b),'actual animated frame changed');
 // Decode an actual browser screenshot to objectively reject an empty render.
 const visibility=await page.evaluate(async encoded=>{
   const blob=await(await fetch('data:image/png;base64,'+encoded)).blob();
   const img=await createImageBitmap(blob),c=document.createElement('canvas');c.width=img.width;c.height=img.height;
   const ctx=c.getContext('2d');ctx.drawImage(img,0,0);const data=ctx.getImageData(0,0,c.width,c.height).data;
   let bright=0,peak=0;for(let i=0;i<data.length;i+=4){const value=Math.max(data[i],data[i+1],data[i+2]);peak=Math.max(peak,value);if(value>90)bright++;}
   return {bright,peak,pixels:c.width*c.height};
 },a.toString('base64'));
 assert.ok(visibility.bright>300&&visibility.peak>150,'visible magical familiar');
 const motionMetrics=await page.evaluate(()=>window.lumenDemo.metrics());
 for(const state of ['idle','listening','approval']){
   await page.locator('[data-state='+state+']').click();
   await pause(750);
   assert.equal((await page.evaluate(()=>window.lumenDemo.metrics()[0])).state,state);
   await page.locator('#lumen').screenshot({path:join(output,'lumen-hero-'+state+'.png')});
 }
 const frameBefore=await page.evaluate(()=>{window.lumenDemo.visible(false);return window.lumenDemo.metrics()[0].framesRendered});
 await pause(350);const halted=await page.evaluate(()=>window.lumenDemo.metrics()[0]);
 assert.equal(halted.framesRendered,frameBefore);assert.equal(halted.scheduled,false);
 await page.evaluate(()=>window.lumenDemo.visible(true));
 await page.waitForFunction(n=>window.lumenDemo.metrics()[0].framesRendered>n,frameBefore);
 const mobile=await newPage({width:390,height:844},{deviceScaleFactor:2,isMobile:true,hasTouch:true});
 await mobile.goto(origin+'/?quality=low');await mobile.waitForFunction(()=>window.lumenDemo?.metrics()[0].framesRendered>2);
 await mobile.screenshot({path:join(output,'lumen-mobile.png'),fullPage:true});
 const mobileMetrics=await mobile.evaluate(()=>window.lumenDemo.metrics());
 assert.equal(mobileMetrics[0].quality,'low');assert.ok(mobileMetrics.every(x=>x.pixels<=420_000));
 assert.equal(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 const still=await newPage({width:1100,height:760},{reducedMotion:'reduce'});
 await still.goto(origin);await still.waitForFunction(()=>window.lumenDemo?.metrics()[0].framesRendered>=1);await pause(200);
 const staticMetrics=await still.evaluate(()=>window.lumenDemo.metrics());
 assert.ok(staticMetrics.every(x=>x.reducedMotion&&!x.scheduled));
 const first=await still.locator('#lumen').screenshot();await pause(300);const second=await still.locator('#lumen').screenshot();
 assert.equal(sha(first),sha(second),'reduced-motion image is genuinely static');
 await still.locator('[data-state=approval]').click();await pause(100);
 assert.notEqual(sha(first),sha(await still.locator('#lumen').screenshot()),'state still updates without motion');
 const fallback=await newPage({width:1200,height:820});
 await fallback.goto(origin+'/?backend=canvas2d&static=1');await fallback.waitForFunction(()=>window.lumenDemo?.metrics()[0].framesRendered>=1);
 assert.ok((await fallback.evaluate(()=>window.lumenDemo.metrics())).every(x=>x.renderer==='canvas2d'&&x.fallbackReason==='forced'&&!x.scheduled));
 await fallback.screenshot({path:join(output,'lumen-canvas2d.png'),fullPage:true});
 await page.evaluate(()=>window.lumenDemo.visible(false));await mobile.evaluate(()=>window.lumenDemo.visible(false));
 // The production workspace uses ONE compact instance, not the four-instance
 // visual gallery. Benchmark the actual compact dimensions without screenshots
 // competing with normal RAF rendering.
 const compact=await newPage({width:390,height:844},{deviceScaleFactor:2,isMobile:true,hasTouch:true});
 await compact.goto(origin+'/?single=compact&size=88&quality=low');
 await compact.waitForFunction(()=>window.lumenDemo?.metrics()[0].framesRendered>=8);
 const startSample=await compact.evaluate(()=>({time:performance.now(),count:window.lumenDemo.metrics()[0].framesRendered}));
 await pause(2000);
 const endSample=await compact.evaluate(()=>({time:performance.now(),metrics:window.lumenDemo.metrics()[0]}));
 const compactHz=(endSample.metrics.framesRendered-startSample.count)*1000/(endSample.time-startSample.time);
 assert.ok(compactHz>4,'compact scene continuously updates');
 assert.ok(endSample.metrics.pixels<=90_000&&endSample.metrics.raySteps<=48);
 await compact.locator('#compact88').screenshot({path:join(output,'familiar-compact-88.png')});
 const compactState=[];
 for(const state of ['idle','listening','working','approval']){
  await compact.evaluate(s=>window.lumenDemo.states(s),state);await pause(420);
  const png=await compact.locator('#compact88').screenshot({path:join(output,'familiar-compact-'+state+'.png')});
  compactState.push({state,sha256:sha(png)});
 }
 assert.equal(new Set(compactState.map(v=>v.sha256)).size,4,'all observed state appearances differ');
 // Genuine static 40px mark remains recognizable/visible.
 const tiny=await newPage({width:390,height:844},{deviceScaleFactor:1,reducedMotion:'reduce'});
 await tiny.goto(origin+'/?single=compact&size=40');
 await tiny.waitForFunction(()=>window.lumenDemo?.metrics()[0].framesRendered>=1);
 const tinyPng=await tiny.locator('#compact88').screenshot({path:join(output,'familiar-compact-40.png')});
 const tinyVisual=await tiny.evaluate(async encoded=>{
   const blob=await(await fetch('data:image/png;base64,'+encoded)).blob(),img=await createImageBitmap(blob),c=document.createElement('canvas');
   c.width=img.width;c.height=img.height;const ctx=c.getContext('2d');ctx.drawImage(img,0,0);
   const p=ctx.getImageData(0,0,c.width,c.height).data;let max=0,visible=0;for(let i=0;i<p.length;i+=4){const value=Math.max(p[i],p[i+1],p[i+2]);max=Math.max(max,value);if(value>45)visible++;}
   return {bright:visible,peak:max,pixels:c.width*c.height};
 },tinyPng.toString('base64'));
 assert.ok(tinyVisual.bright>30&&tinyVisual.peak>120,'40px actual character remains visibly lit');
 await tiny.evaluate(()=>window.lumenDemo.states('listening'));const level0=await tiny.locator('#compact88').screenshot();
 await tiny.evaluate(()=>window.lumenDemo.level(1));const level1=await tiny.locator('#compact88').screenshot();
 assert.notEqual(sha(level0),sha(level1),'actual host level affects static listening appearance');
 const loss=await newPage({width:390,height:844});
 await loss.goto(origin+'/?single=compact&size=88');
 await loss.waitForFunction(()=>window.lumenDemo?.metrics()[0].framesRendered>2);
 const lossSupported=await loss.evaluate(()=>{const gl=document.querySelector('canvas').getContext('webgl2');const e=gl?.getExtension('WEBGL_lose_context');if(!e)return false;e.loseContext();return true;});
 if(lossSupported){await loss.waitForFunction(()=>window.lumenDemo.metrics()[0].renderer==='canvas2d');assert.equal((await loss.evaluate(()=>window.lumenDemo.metrics()[0])).fallbackReason,'context-loss');}
 await compact.evaluate(()=>window.lumenDemo.visible(false));await loss.evaluate(()=>window.lumenDemo.visible(false));
 const solo=await newPage({width:900,height:700});
 await solo.goto(origin+'/?single=hero');await solo.waitForFunction(()=>window.lumenDemo?.metrics()[0].framesRendered>=8);
 const heroStart=await solo.evaluate(()=>({time:performance.now(),count:window.lumenDemo.metrics()[0].framesRendered}));await pause(1800);
 const heroEnd=await solo.evaluate(()=>({time:performance.now(),metrics:window.lumenDemo.metrics()[0]}));
 const heroHz=(heroEnd.metrics.framesRendered-heroStart.count)*1000/(heroEnd.time-heroStart.time);
 if(process.env.MERLIN_PRESENCE_RECORD==='1'){
   // Actual canvas-stream recording; never microphone, screen camera or
   // audio. The visual states are declared demo controls.
   const recording=await solo.evaluate(async()=>{
     const canvas=document.querySelector('canvas'),stream=canvas.captureStream(24);
     if(stream.getAudioTracks().length!==0)throw Error('Unexpected audio track');
     const type=MediaRecorder.isTypeSupported('video/webm;codecs=vp9')?'video/webm;codecs=vp9':'video/webm';
     const rec=new MediaRecorder(stream,{mimeType:type,videoBitsPerSecond:1_800_000}),chunks=[];
     const complete=new Promise((yes,no)=>{rec.ondataavailable=e=>chunks.push(e.data);rec.onstop=yes;rec.onerror=no;});
     rec.start(200);window.lumenDemo.states('idle');
     const wait=ms=>new Promise(r=>setTimeout(r,ms));
     await wait(1300);window.lumenDemo.states('listening');await wait(1300);window.lumenDemo.states('working');await wait(1800);window.lumenDemo.states('approval');await wait(1400);
     rec.stop();await complete;stream.getTracks().forEach(track=>track.stop());
     const buf=new Uint8Array(await new Blob(chunks,{type}).arrayBuffer());
     let binary='';for(let i=0;i<buf.length;i+=32768)binary+=String.fromCharCode(...buf.subarray(i,i+32768));
     return {base64:btoa(binary),bytes:buf.length,mimeType:type};
   });
   assert(recording.bytes>1000);await writeFile(join(output,'familiar-actual-motion.webm'),Buffer.from(recording.base64,'base64'));
 }
 await compact.evaluate(()=>window.lumenDemo.dispose());await tiny.evaluate(()=>window.lumenDemo.dispose());await loss.evaluate(()=>window.lumenDemo.dispose());await solo.evaluate(()=>window.lumenDemo.dispose());
 await page.evaluate(()=>window.lumenDemo.dispose());assert.equal(await page.locator('canvas').count(),0);
 assert.ok((await page.evaluate(()=>window.lumenDemo.metrics())).every(x=>!x.scheduled));
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 const report={mode:'local procedural rendering only',chromium:browser.version(),visibility,motionMetrics,mobileMetrics,staticMetrics,
   actualMovement:true,staticReducedMotion:true,forcedCanvas2D:true,offscreenPause:true,disposed:true,compactBenchmark:{hz:compactHz,metrics:endSample.metrics,tinyVisual,compactState},heroBenchmark:{hz:heroHz,metrics:heroEnd.metrics},contextLossFallback:lossSupported,externalRequests:external.length,browserErrors:errors.length};
 await writeFile(join(output,'metrics.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify(report,null,2));
}finally{
 await browser?.close();if(server)await new Promise(r=>server.close(r));await rm(temporary,{recursive:true,force:true});
}
