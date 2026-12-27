/** Optional real Chromium CPU-throttle diagnostic. It does not extrapolate to
 * physical phone performance. Require an observed fallback in the known slow
 * lab via MERLIN_EXPECT_LOW_POWER=1; fast hardware may genuinely remain smooth. */
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {preview} from 'vite';
const root=fileURLToPath(new URL('../',import.meta.url)),wait=ms=>new Promise(r=>setTimeout(r,ms));
const server=await preview({root,configFile:false,preview:{host:'127.0.0.1',port:0,strictPort:true}});
const a=server.httpServer.address();assert(a&&typeof a!=='string');const origin='http://127.0.0.1:'+a.port;
let browser;
try{
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:2,hasTouch:true,isMobile:true});
  const external=[],service=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>{
    const u=new URL(r.request().url());
    if(['data:','blob:','about:'].includes(u.protocol))return r.continue();
    if(u.origin!==origin){external.push(u.origin);return r.abort();}
    if(u.pathname.startsWith('/api/')||u.pathname.startsWith('/preview/')){service.push(u.pathname);return r.abort();}
    return r.continue();
  });
  await page.addInitScript(()=>{
    window.merlinLabLongTasks=[];
    try{const observer=new PerformanceObserver(list=>{for(const entry of list.getEntries())window.merlinLabLongTasks.push({start:entry.startTime,duration:entry.duration});});
      observer.observe({type:'longtask',buffered:true});
    }catch{}
  });
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
  await page.goto(origin,{waitUntil:'load'});
  const hero=page.locator('#hero-art'),canvas=page.locator('#light-form');
  await page.waitForFunction(()=>document.querySelector('#hero-art').dataset.ready==='true',{},{timeout:15000});
  const control=page.locator('#motion-control'),rect=await control.boundingBox();
  assert.ok(rect&&rect.y>=0&&rect.y+rect.height<=844,'motion control is visible at mobile fold');
  let lowPower=false;
  try{await page.waitForFunction(()=>document.querySelector('#hero-art').dataset.motionMode==='performance-paused',{},{timeout:15000});lowPower=true;}
  catch(e){if(process.env.MERLIN_EXPECT_LOW_POWER==='1')throw e;}
  const frames=Number(await canvas.getAttribute('data-frames'));
  let stillPose=false,pausedLongTasks=null;
  if(lowPower){
    assert.match(await control.innerText(),/Resume motion.*low-power pause/);
    assert.equal(await hero.getAttribute('data-motion-mode'),'performance-paused');
    const pose=await canvas.evaluate(c=>c.toDataURL()),start=await page.evaluate(()=>performance.now());
    await wait(650);
    assert.equal(await canvas.getAttribute('data-frames'),String(frames));
    assert.equal(await canvas.evaluate(c=>c.toDataURL()),pose);
    stillPose=true;
    pausedLongTasks=await page.evaluate(start=>window.merlinLabLongTasks.filter(x=>x.start>=start).length,start);
  }
  // Explicit manual resume under normal CPU proves the renderer is not
  // permanently disabled and restarts without accumulated timing backlog.
  await cdp.send('Emulation.setCPUThrottlingRate',{rate:1});
  if(lowPower)await control.tap();
  await page.waitForFunction(before=>Number(document.querySelector('#light-form').dataset.frames)>before,frames);
  await page.waitForFunction(()=>document.querySelector('#hero-art').dataset.motionMode==='running');
  await control.tap();
  await page.waitForFunction(()=>document.querySelector('#hero-art').dataset.motionMode==='manual-paused');
  const paused=await canvas.getAttribute('data-frames'),manualPose=await canvas.evaluate(c=>c.toDataURL());
  await wait(300);
  assert.equal(await canvas.getAttribute('data-frames'),paused);
  assert.equal(await canvas.evaluate(c=>c.toDataURL()),manualPose);
  assert.deepEqual(external,[]);assert.deepEqual(service,[]);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({status:'PASS',cpuThrottle:4,viewport:'390×844',automaticLowPowerObserved:lowPower,
    actualStaticPoseVerified:stillPose,pausedLongTasks,normalResume:true,manualPosePreserved:true,controlBottom:rect.y+rect.height,
    externalRequests:0,serviceRequests:0,errors:0},null,2));
}finally{await browser?.close();await new Promise((yes,no)=>server.httpServer.close(e=>e?no(e):yes()));}
