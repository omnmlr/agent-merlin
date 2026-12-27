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
 assert.equal(initial[0].renderer,'webgl2','actual CUDA-independent WebGL2 qualification');
 assert.equal(initial[0].fallbackReason,'none');
 assert.equal(initial[0].state,'working');
 assert.equal(initial.length,4);
 assert.ok(initial.every(x=>x.pixels<=1_450_000&&x.width<=2048&&x.height<=2048));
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
 assert.ok(visibility.bright>300&&visibility.peak>150,'visible luminous sculpture');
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
 if(process.env.MERLIN_PRESENCE_RECORD==='1'){
   const dir=join(output,'motion');await mkdir(dir,{recursive:true});const frames=[],start=Date.now();
   await page.locator('[data-state=working]').click();
   for(let i=0;i<18;i++){
     const name='frame-'+String(i).padStart(3,'0')+'.png';const t=Date.now()-start;
     await page.locator('#lumen').screenshot({path:join(dir,name)});frames.push({name,t});await pause(85);
   }
   await writeFile(join(dir,'frames.json'),JSON.stringify({mode:'actual procedural UI frames',frames},null,2));
 }
 const mobile=await newPage({width:390,height:844},{deviceScaleFactor:2,isMobile:true,hasTouch:true});
 await mobile.goto(origin+'/?quality=low');await mobile.waitForFunction(()=>window.lumenDemo?.metrics()[0].framesRendered>2);
 await mobile.screenshot({path:join(output,'lumen-mobile.png'),fullPage:true});
 const mobileMetrics=await mobile.evaluate(()=>window.lumenDemo.metrics());
 assert.equal(mobileMetrics[0].quality,'low');assert.ok(mobileMetrics.every(x=>x.pixels<=1_450_000));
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
 await page.evaluate(()=>window.lumenDemo.dispose());assert.equal(await page.locator('canvas').count(),0);
 assert.ok((await page.evaluate(()=>window.lumenDemo.metrics())).every(x=>!x.scheduled));
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 const report={mode:'local procedural rendering only',chromium:browser.version(),visibility,motionMetrics,mobileMetrics,staticMetrics,
   actualMovement:true,staticReducedMotion:true,forcedCanvas2D:true,offscreenPause:true,disposed:true,externalRequests:external.length,browserErrors:errors.length};
 await writeFile(join(output,'metrics.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify(report,null,2));
}finally{
 await browser?.close();if(server)await new Promise(r=>server.close(r));await rm(temporary,{recursive:true,force:true});
}
