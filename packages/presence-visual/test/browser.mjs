import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,stat,mkdtemp,mkdir,rm,writeFile,readdir} from 'node:fs/promises';
import {join,resolve,dirname,relative,sep,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {build} from 'vite';
import {chromium} from 'playwright';
const packageRoot=dirname(dirname(fileURLToPath(import.meta.url))),root=join(packageRoot,'demo');
const temporary=await mkdtemp(join(tmpdir(),'merlin-approved-demo-'));
const output=resolve(process.env.MERLIN_PRESENCE_SCREENSHOTS??join(packageRoot,'test-results'));
await mkdir(output,{recursive:true});
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.webp':'image/webp','.png':'image/png'};
const sha=buf=>createHash('sha256').update(buf).digest('hex'),pause=ms=>new Promise(r=>setTimeout(r,ms));
let server,browser;
const errors=[],external=[],assets=[],report={mode:'local approved exact image compositing; no inference or audio'};
try{
 const out=join(temporary,'dist');
 await build({root,base:'./',logLevel:'warn',build:{outDir:out,emptyOutDir:true}});
 const assetFiles=(await readdir(join(out,'assets'))).filter(f=>f.endsWith('.webp'));
 assert.equal(assetFiles.length,1,'one lossless delivery artwork in built output');
 const asset=await readFile(join(out,'assets',assetFiles[0]));
 assert.equal(sha(asset),'e13216d0e29af8f77ddbbc783fed2a8d4784515faff75fffa7039c854f395863');
 report.deliveryBytes=asset.length;report.deliverySha256=sha(asset);
 server=createServer(async(req,res)=>{try{
  const url=new URL(req.url,'http://127.0.0.1'),path=resolve(out,'.'+(url.pathname==='/'?'/index.html':url.pathname));
  if(relative(out,path).startsWith('..'+sep)||path===out||!(await stat(path)).isFile()){res.writeHead(404).end();return;}
  if(extname(path)==='.webp')assets.push(url.pathname);
  res.writeHead(200,{'Content-Type':types[extname(path)]??'application/octet-stream','Cache-Control':'no-store'});res.end(await readFile(path));
 }catch{res.writeHead(404).end();}});
 await new Promise((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',yes);});
 const origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({headless:true,chromiumSandbox:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--disable-background-networking']});
 report.chromium=browser.version();
 async function newPage(viewport,extras={},throttle=1){
  const context=await browser.newContext({viewport,deviceScaleFactor:1,...extras});
  await context.route('**/*',route=>{const u=route.request().url();if(u.startsWith(origin+'/')||u.startsWith('data:')||u.startsWith('blob:'))return route.continue();external.push(new URL(u).origin);return route.abort();});
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  if(throttle>1){const cdp=await context.newCDPSession(page);await cdp.send('Emulation.setCPUThrottlingRate',{rate:throttle});}
  return page;
 }
 async function ready(page,query=''){
  await page.goto(origin+query);await page.waitForFunction(()=>window.lumenDemo?.metrics()[0].artworkReady&&window.lumenDemo.metrics()[0].framesRendered>0);
 }
 async function metrics(p){return p.evaluate(()=>window.lumenDemo.metrics()[0]);}
 async function measure(p,ms=1600){
  const a=await p.evaluate(()=>({t:performance.now(),m:window.lumenDemo.metrics()[0]}));await pause(ms);
  const b=await p.evaluate(()=>({t:performance.now(),m:window.lumenDemo.metrics()[0]}));
  return {hz:(b.m.framesRendered-a.m.framesRendered)*1000/(b.t-a.t),metrics:b.m};
 }
 async function pixels(p,selector){
  const png=await p.locator(selector).screenshot();
  return p.evaluate(async encoded=>{
   const blob=await(await fetch('data:image/png;base64,'+encoded)).blob(),im=await createImageBitmap(blob),c=document.createElement('canvas');c.width=im.width;c.height=im.height;
   const ctx=c.getContext('2d');ctx.drawImage(im,0,0);const data=ctx.getImageData(0,0,c.width,c.height).data;
   let visible=0,blue=0,peak=0;for(let i=0;i<data.length;i+=4){const value=Math.max(data[i],data[i+1],data[i+2]);peak=Math.max(peak,value);if(value>45){visible++;if(data[i+2]>data[i]&&data[i+2]>=data[i+1])blue++;}}
   return {visible,blue,peak,pixels:c.width*c.height};
  },png.toString('base64'));
 }
 // Actual gallery rendering uses one decoded artwork fetch for four mounts.
 const gallery=await newPage({width:1100,height:850});
 const fetchBefore=assets.length;await ready(gallery);
 await gallery.waitForFunction(()=>window.lumenDemo.metrics().length===4&&window.lumenDemo.metrics().every(m=>m.artworkReady));
 assert.equal(assets.length-fetchBefore,1,'shared decoded artwork per document');
 const gm=await gallery.evaluate(()=>window.lumenDemo.metrics());assert(gm.every(m=>m.renderer==='canvas2d'&&m.raySteps===0&&m.artworkSha256==='a76e4ab8e27265f780d4d65a81be1b6735bf8b96a70c0ff4301cf9cd4f5caa8c'));
 await gallery.screenshot({path:join(output,'blue-presence-gallery.png'),fullPage:true});
 await gallery.context().close();
 // Independent hero actual motion and state displays.
 const hero=await newPage({width:900,height:700});
 await ready(hero,'/?single=hero&quality=low');await pause(200);
 const a=await hero.locator('#lumen').screenshot();await pause(270);const b=await hero.locator('#lumen').screenshot();
 assert.notEqual(sha(a),sha(b),'actual approved character moves');
 report.hero=await measure(hero);
 assert(report.hero.hz>=6||report.hero.metrics.performancePaused,'bounded adaptive behavior');
 assert.equal(report.hero.metrics.renderer,'canvas2d');assert(report.hero.metrics.pixels<=220_000);
 await hero.locator('#lumen').screenshot({path:join(output,'blue-hero-working.png')});
 await hero.mouse.move(630,240);await pause(400);await hero.locator('#lumen').screenshot({path:join(output,'blue-hero-hover.png')});
 for(const s of ['idle','listening','approval']){
  await hero.evaluate(s=>window.lumenDemo.states(s),s);await pause(350);
  assert.equal((await metrics(hero)).state,s);await hero.locator('#lumen').screenshot({path:join(output,'blue-hero-'+s+'.png')});
 }
 if(process.env.MERLIN_PRESENCE_RECORD==='1'){
  const recording=await hero.evaluate(async()=>{
   const c=document.querySelector('canvas'),stream=c.captureStream(24);if(stream.getAudioTracks().length)throw Error('Unexpected audio track');
   const type=MediaRecorder.isTypeSupported('video/webm;codecs=vp9')?'video/webm;codecs=vp9':'video/webm';
   const rec=new MediaRecorder(stream,{mimeType:type,videoBitsPerSecond:1_800_000}),chunks=[];
   const complete=new Promise((yes,no)=>{rec.ondataavailable=e=>chunks.push(e.data);rec.onstop=yes;rec.onerror=no;});rec.start(200);
   const wait=ms=>new Promise(r=>setTimeout(r,ms));
   window.lumenDemo.states('idle');await wait(1250);window.lumenDemo.states('listening');window.lumenDemo.level(.8);await wait(1250);window.lumenDemo.states('working');await wait(1600);window.lumenDemo.states('approval');await wait(1400);
   rec.stop();await complete;stream.getTracks().forEach(t=>t.stop());
   const bytes=new Uint8Array(await new Blob(chunks,{type}).arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));return {base64:btoa(binary),bytes:bytes.length};
  });assert(recording.bytes>1000);await writeFile(join(output,'blue-presence-actual-motion.webm'),Buffer.from(recording.base64,'base64'));
 }
 const before=await hero.evaluate(()=>{window.lumenDemo.visible(false);return window.lumenDemo.metrics()[0].framesRendered;});
 await pause(400);const stopped=await metrics(hero);assert.equal(stopped.framesRendered,before);assert.equal(stopped.scheduled,false);
 await hero.evaluate(()=>window.lumenDemo.visible(true));await hero.waitForFunction(n=>window.lumenDemo.metrics()[0].framesRendered>n,before);
 await hero.evaluate(()=>{const el=document.getElementById('lumen');el.style.position='fixed';el.style.top='3000px';});
 await hero.waitForFunction(()=>!window.lumenDemo.metrics()[0].visible&&!window.lumenDemo.metrics()[0].scheduled);
 const off=await metrics(hero);await pause(300);assert.equal((await metrics(hero)).framesRendered,off.framesRendered);
 await hero.evaluate(()=>{const el=document.getElementById('lumen');el.style.position='';el.style.top='';});
 await hero.waitForFunction(n=>window.lumenDemo.metrics()[0].framesRendered>n,off.framesRendered);
 await hero.evaluate(()=>window.lumenDemo.dispose());assert.equal(await hero.locator('canvas').count(),0);assert.equal((await metrics(hero)).scheduled,false);
 await hero.context().close();
 // Compact low-tier actual mobile simulation, only one mount.
 const compact=await newPage({width:390,height:844},{deviceScaleFactor:2,isMobile:true,hasTouch:true},4);
 await ready(compact,'/?single=compact&size=72&quality=low');await pause(300);
 report.compactThrottled=await measure(compact,1900);assert(report.compactThrottled.hz>=5||report.compactThrottled.metrics.performancePaused);
 assert.equal(report.compactThrottled.metrics.renderer,'canvas2d');assert(report.compactThrottled.metrics.pixels<=90_000);
 await compact.locator('#compact88').screenshot({path:join(output,'blue-compact72.png')});
 report.compactPixels=await pixels(compact,'#compact88');assert(report.compactPixels.visible>200&&report.compactPixels.blue/report.compactPixels.visible>.72);
 await compact.context().close();
 // Actual mobile 48px and system reduced-motion, stable pixels + state/level.
 const tiny=await newPage({width:390,height:844},{deviceScaleFactor:1,isMobile:true,hasTouch:true,reducedMotion:'reduce'});
 await ready(tiny,'/?single=compact&size=48');await pause(150);
 const first=await tiny.locator('#compact88').screenshot();await pause(350);const second=await tiny.locator('#compact88').screenshot();
 assert.equal(sha(first),sha(second));assert.equal((await metrics(tiny)).scheduled,false);
 await tiny.locator('#compact88').screenshot({path:join(output,'blue-compact48.png')});
 report.tinyPixels=await pixels(tiny,'#compact88');assert(report.tinyPixels.visible>150&&report.tinyPixels.blue/report.tinyPixels.visible>.70);
 await tiny.evaluate(()=>window.lumenDemo.states('listening'));const level0=await tiny.locator('#compact88').screenshot();
 await tiny.evaluate(()=>window.lumenDemo.level(1));const level1=await tiny.locator('#compact88').screenshot();assert.notEqual(sha(level0),sha(level1),'actual measured level alters static listening accent');
 await tiny.evaluate(()=>window.lumenDemo.states('approval'));const approval=await tiny.locator('#compact88').screenshot();assert.notEqual(sha(approval),sha(level1));
 assert.equal((await metrics(tiny)).scheduled,false);assert.equal((await metrics(tiny)).reducedMotion,true);await tiny.context().close();
 // Genuine asset load error is reported, not replaced by fake/old artwork.
 const missing=await newPage({width:390,height:844});await missing.route('**/*.webp',route=>route.abort());
 await missing.goto(origin+'/?single=compact&size=48');await missing.waitForFunction(()=>window.lumenDemo?.metrics()[0].artworkError);
 const failure=await metrics(missing);assert.equal(failure.artworkReady,false);assert.equal(failure.framesRendered,0);assert.equal(failure.scheduled,false);await missing.context().close();
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 report.status='PASS';report.hiddenPause=true;report.offscreenPause=true;report.reducedMotionStatic=true;report.realListeningLevel=true;report.missingArtworkFailClosed=true;report.disposed=true;report.externalRequests=external.length;report.browserErrors=errors.length;
 await writeFile(join(output,'metrics.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}finally{await browser?.close();if(server)await new Promise(r=>server.close(r));await rm(temporary,{recursive:true,force:true});}
