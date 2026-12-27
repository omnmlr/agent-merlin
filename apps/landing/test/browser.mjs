import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {preview} from 'vite';

const root=fileURLToPath(new URL('../',import.meta.url)),output=resolve(process.env.MERLIN_LANDING_SCREENSHOTS||join(root,'test-results'));
const server=await preview({root,configFile:false,preview:{host:'127.0.0.1',port:0,strictPort:true}});
const address=server.httpServer.address();assert(address&&typeof address!=='string');const origin='http://127.0.0.1:'+address.port;
await mkdir(output,{recursive:true});
let browser;
const errors=[],external=[],failed=[],metrics=[];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const frameTiming=page=>page.evaluate(async()=>{
  const intervals=[];
  await new Promise(done=>{let start=performance.now(),last=start;
    function tick(t){intervals.push(t-last);last=t;if(t-start>=600)done();else requestAnimationFrame(tick);}
    requestAnimationFrame(tick);
  });
  const ordered=intervals.filter(x=>x>0).sort((a,b)=>a-b);
  return {sampleCount:ordered.length,p50Ms:Math.round(ordered[Math.floor(ordered.length*.5)]||0),p95Ms:Math.round(ordered[Math.min(ordered.length-1,Math.floor(ordered.length*.95))]||0)};
});
try{
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
  for(const [name,viewport,reducedMotion] of [
    ['desktop',{width:1440,height:900},'no-preference'],
    ['mobile',{width:390,height:844},'no-preference'],
    ['small',{width:320,height:700},'reduce'],
    ['reduced',{width:1280,height:800},'reduce'],
  ]){
    const page=await browser.newPage({viewport,deviceScaleFactor:1,reducedMotion});
    page.setDefaultTimeout(7000);
    page.on('pageerror',e=>errors.push(name+': '+e.message));
    page.on('response',r=>{if(r.status()>=400)failed.push(name+': '+new URL(r.url()).pathname+' '+r.status());});
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin===origin||['data:','about:','blob:'].includes(url.protocol))return route.continue();
      external.push(url.origin);return route.abort();
    });
    await page.goto(origin,{waitUntil:'load'});await page.evaluate(()=>document.fonts.ready);
    await page.getByRole('heading',{name:"See the work. Shape what's next."}).waitFor();
    assert.equal(await page.evaluate(()=>document.fonts.check('400 90px "Instrument Serif"')&&document.fonts.check('italic 400 90px "Instrument Serif"')&&document.fonts.check('400 16px "Instrument Sans"')),true);
    await page.waitForFunction(()=>Number(document.querySelector('#light-form').dataset.frames)>0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,name+' horizontal overflow');
    await page.locator('#merlin-presence[data-mounted=true] canvas[data-merlin-presence=hero]').waitFor();
    assert.equal(await page.locator('.presence-float').isVisible(),false);
    assert.equal(await page.getByRole('link',{name:'Try Merlin'}).first().getAttribute('href'),'/workspace/?fixture=1');
    if(viewport.width<=760){
      const control=await page.locator('#motion-control').boundingBox();
      assert.ok(control&&control.y>=0&&control.y+control.height<=viewport.height,'motion control within initial mobile fold');
    }
    assert.equal(await page.locator('.wordmark img').first().evaluate(async img=>{await img.decode();return img.naturalWidth>0}),true);
    assert.equal(await page.locator('.skip-link').evaluate(el=>getComputedStyle(el).opacity),'0');
    await page.locator('.skip-link').focus();
    await page.waitForFunction(()=>{const el=document.querySelector('.skip-link');return document.activeElement===el&&getComputedStyle(el).opacity==='1';});
    await page.locator('.skip-link').evaluate(el=>el.blur());
    const readFrames=()=>page.locator('#light-form').getAttribute('data-frames').then(Number);
    const first=await readFrames();
    await sleep(500);
    const after=await readFrames();
    if(reducedMotion==='reduce')assert.equal(after,first,name+' motion should remain static');
    else assert.ok(after>first,name+' light study animates');
    const heroTiming=await frameTiming(page);
    const metric={viewport:name,framesInHalfSecond:after-first,reducedMotion,heroTiming,sceneDetail:await page.locator('#light-form').getAttribute('data-detail')};
    metrics.push(metric);
    if(name==='desktop'||name==='mobile'){
      await page.getByRole('button',{name:'Pause motion'}).click();
      const paused=await readFrames();const still=await page.locator('#light-form').evaluate(c=>c.toDataURL());
      await sleep(180);assert.equal(await readFrames(),paused);
      assert.equal(await page.locator('#light-form').evaluate(c=>c.toDataURL()),still);
      assert.equal(await page.locator('#hero-art').getAttribute('data-motion-mode'),'manual-paused');
      await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
      await page.screenshot({path:join(output,name+'-hero.png')});
      await page.getByRole('button',{name:'Resume motion'}).click();
      await page.waitForFunction(n=>Number(document.querySelector('#light-form').dataset.frames)>n,paused);
    }else await page.screenshot({path:join(output,name+'-hero.png')});
    await page.getByRole('link',{name:'See it in action'}).click();
    await page.waitForFunction(()=>document.querySelector('#proof').getBoundingClientRect().top<150);
    await page.locator('.proof-crop img').evaluateAll(async imgs=>Promise.all(imgs.map(img=>img.decode())));
    assert.equal(await page.locator('.proof-crop img').evaluateAll((imgs,mobile)=>imgs.every(i=>i.naturalWidth===(mobile?390:1440)&&i.naturalHeight===(mobile?844:900)),viewport.width<=760),true);
    const original=page.getByRole('button',{name:'r0 Original'}),updated=page.getByRole('button',{name:'r1 Updated'}),slider=page.getByRole('slider',{name:'Compare captured revisions'});
    await original.click();assert.equal(await slider.inputValue(),'100');assert.equal(await original.getAttribute('aria-pressed'),'true');
    await updated.click();assert.equal(await slider.inputValue(),'0');assert.equal(await updated.getAttribute('aria-pressed'),'true');
    await slider.focus();await page.keyboard.press('End');assert.equal(await slider.inputValue(),'100');
    await page.keyboard.press('Home');assert.equal(await slider.inputValue(),'0');
    await slider.fill('56');assert.equal(await page.locator('#proof-stage').getAttribute('data-split'),'true');
    assert.match(await page.locator('#compare-status').innerText(),/56% original/);
    if(name==='desktop'||name==='mobile'){
      await page.locator('.proof-figure').screenshot({path:join(output,name+'-proof.png')});
      await updated.click();await page.locator('.proof-figure').screenshot({path:join(output,name+'-revision1.png')});
      await page.screenshot({path:join(output,name+'-full.png'),fullPage:true});
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);
    if(name==='desktop'){
      await page.evaluate(()=>document.activeElement?.blur());
      const proof=page.locator('.proof-figure');
      await proof.scrollIntoViewIfNeeded();
      const b=await proof.boundingBox();assert(b);
      await page.mouse.move(b.x+b.width*.23,b.y+b.height*.23);
      await page.waitForFunction(()=>Math.abs(parseFloat(document.querySelector('.proof-figure').style.getPropertyValue('--depth-y')))>0);
      metric.proofDepthResponsive=true;
    }
    const orbit=page.locator('#chapter-orbit');
    await orbit.scrollIntoViewIfNeeded();await page.waitForTimeout(150);
    let orbitFrames=Number(await orbit.getAttribute('data-frames'));
    const orbitScroll=await orbit.getAttribute('data-scroll');
    await sleep(500);
    let orbitAfter=Number(await orbit.getAttribute('data-frames'));
    if(reducedMotion==='reduce')assert.equal(orbitAfter,orbitFrames);
    else{
      assert.ok(orbitAfter>orbitFrames);
      await page.evaluate(()=>window.scrollBy({top:110,behavior:'instant'}));
      await page.waitForFunction(before=>document.querySelector('#chapter-orbit').dataset.scroll!==before,orbitScroll);
    }
    metric.chapterFramesInHalfSecond=orbitAfter-orbitFrames;
    metric.chapterTiming=await frameTiming(page);
    const closing=page.locator('#closing-constellation');await closing.scrollIntoViewIfNeeded();await sleep(150);
    const closeFirst=Number(await closing.getAttribute('data-frames'));await sleep(500);
    const closeAfter=Number(await closing.getAttribute('data-frames'));
    if(reducedMotion==='reduce')assert.equal(closeAfter,closeFirst);else assert.ok(closeAfter>closeFirst);
    metric.closingFramesInHalfSecond=closeAfter-closeFirst;
    await page.close();
  }
  // Without animation JS, the authored SVG fallback and real proof copy stay
  // visible and actual links remain usable.
  const nojs=await browser.newPage({viewport:{width:390,height:844},javaScriptEnabled:false});
  await nojs.goto(origin);assert.equal(await nojs.locator('.art-fallback').isVisible(),true);
  assert.equal(await nojs.getByRole('link',{name:'View source',exact:true}).getAttribute('href'),'https://github.com/omnmlr/agent-merlin');
  assert.equal(await nojs.locator('.presence-float').isVisible(),true);
  await nojs.close();
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(failed,[]);
  console.log(JSON.stringify({mode:'static_landing',metrics,viewportOverflow:false,licensedFontsLoaded:true,actualProofImagesLoaded:true,
    comparisonWorks:true,pauseMotionWorks:true,reducedMotionStatic:true,noJsFallback:true,externalRequests:external.length,failedRequests:failed.length,output},null,2));
}finally{await browser?.close();await new Promise((yes,no)=>server.httpServer.close(e=>e?no(e):yes()));}
