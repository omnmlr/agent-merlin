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
    metrics.push({viewport:name,framesInHalfSecond:after-first,reducedMotion});
    if(name==='desktop'||name==='mobile'){
      await page.getByRole('button',{name:'Pause motion'}).click();
      const paused=await readFrames();await sleep(180);assert.equal(await readFrames(),paused);
      await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
      await page.screenshot({path:join(output,name+'-hero.png')});
      await page.getByRole('button',{name:'Resume motion'}).click();
      await page.waitForFunction(n=>Number(document.querySelector('#light-form').dataset.frames)>n,paused);
    }else await page.screenshot({path:join(output,name+'-hero.png')});
    await page.getByRole('link',{name:'See the workspace'}).click();
    await page.waitForFunction(()=>document.querySelector('#proof').getBoundingClientRect().top<150);
    await page.locator('.proof-crop img').evaluateAll(async imgs=>Promise.all(imgs.map(img=>img.decode())));
    assert.equal(await page.locator('.proof-crop img').evaluateAll(imgs=>imgs.every(i=>i.naturalWidth===1440&&i.naturalHeight===900)),true);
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
    await page.close();
  }
  // Without animation JS, the authored SVG fallback and real proof copy stay
  // visible and actual links remain usable.
  const nojs=await browser.newPage({viewport:{width:390,height:844},javaScriptEnabled:false});
  await nojs.goto(origin);assert.equal(await nojs.locator('.art-fallback').isVisible(),true);
  assert.equal(await nojs.getByRole('link',{name:'View source'}).getAttribute('href'),'https://github.com/omnmlr/agent-merlin');
  await nojs.close();
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(failed,[]);
  console.log(JSON.stringify({mode:'static_landing',metrics,viewportOverflow:false,licensedFontsLoaded:true,actualProofImagesLoaded:true,
    comparisonWorks:true,pauseMotionWorks:true,reducedMotionStatic:true,noJsFallback:true,externalRequests:external.length,failedRequests:failed.length,output},null,2));
}finally{await browser?.close();await new Promise((yes,no)=>server.httpServer.close(e=>e?no(e):yes()));}
