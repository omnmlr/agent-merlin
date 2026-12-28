import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {preview} from 'vite';
const root=fileURLToPath(new URL('../',import.meta.url)),output=resolve(process.env.MERLIN_LANDING_SCREENSHOTS||join(root,'test-results'));
await mkdir(output,{recursive:true});
const server=await preview({root,configFile:false,preview:{host:'127.0.0.1',port:0,strictPort:true}});
const addr=server.httpServer.address();assert(addr&&typeof addr!=='string');const origin='http://127.0.0.1:'+addr.port;
let browser;const errors=[],external=[],failed=[],service=[],sockets=[],metrics=[];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const timing=page=>page.evaluate(async()=>{
  const frames=[];await new Promise(done=>{let last=performance.now(),start=last;function tick(t){frames.push(t-last);last=t;if(t-start>=600)done();else requestAnimationFrame(tick);}requestAnimationFrame(tick);});
  const list=frames.filter(x=>x>0).sort((a,b)=>a-b);return {count:list.length,p50:Math.round(list[Math.floor(list.length*.5)]||0),p95:Math.round(list[Math.min(list.length-1,Math.floor(list.length*.95))]||0)};
});
try{
 browser=await chromium.launch({headless:true,chromiumSandbox:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
 for(const [name,viewport,reducedMotion] of [
   ['desktop',{width:1440,height:900},'no-preference'],['mobile390',{width:390,height:844},'no-preference'],
   ['mobile360',{width:360,height:800},'no-preference'],
   ['mobile320',{width:320,height:700},'no-preference'],['small',{width:320,height:700},'reduce'],
   ['reduced',{width:1280,height:800},'reduce']
 ]){
   // Exercise normal 320px motion on a real mobile-emulated touch context;
   // retain the original 320px reduced-motion fallback as a separate case.
   const page=await browser.newPage({viewport,deviceScaleFactor:1,reducedMotion,...(name==='mobile320'?{isMobile:true,hasTouch:true}:{})});
   page.setDefaultTimeout(10000);
   page.on('pageerror',e=>errors.push(name+': '+e.message));page.on('response',r=>{if(r.status()>=400)failed.push(r.url()+' '+r.status())});
   await page.route('**/*',r=>{
     const u=new URL(r.request().url());if(['data:','blob:','about:'].includes(u.protocol))return r.continue();
     if(u.origin!==origin){external.push(u.origin);return r.abort();}
     if(u.pathname.startsWith('/api/')||u.pathname.startsWith('/preview/')){service.push(u.pathname);return r.abort();}
     return r.continue();
   });
   await page.routeWebSocket('**/*',ws=>{sockets.push(ws.url());ws.close({code:1008,reason:'static landing'});});
   await page.goto(origin,{waitUntil:'load'});await page.evaluate(()=>document.fonts.ready);
   await page.getByRole('heading',{name:/See your AI work.*Direct what it makes/}).waitFor();
   const cta=page.getByRole('link',{name:'Try Merlin',exact:true});
   const header=page.locator('.site-header');
   const brand=await header.getByRole('link',{name:'Merlin home'}).boundingBox();
   const repo=header.getByRole('link',{name:'Merlin source on GitHub'});
   assert.match(await repo.innerText(),/^GitHub(?:\s*↗)?$/);
   assert.equal(await repo.getAttribute('href'),'https://github.com/omnmlr/agent-merlin');
   const github=await repo.boundingBox(),masthead=await header.boundingBox();
   assert.ok(brand&&github&&masthead);
   assert.ok(brand.x-masthead.x<=48&&github.x+github.width>=masthead.x+masthead.width-48);
   assert.ok(brand.x+brand.width<github.x&&Math.abs((brand.y+brand.height/2)-(github.y+github.height/2))<2);
   assert.ok(github.height>=44);
   const social=page.getByRole('contentinfo').getByRole('link',{name:'Francis on X, @omnmlr'});
   assert.equal(await social.getAttribute('href'),'https://x.com/omnmlr');
   assert.equal(await social.count(),1);
   assert.equal(await cta.count(),1);assert.equal(await cta.getAttribute('href'),'/workspace/?fixture=1');
   assert.equal(await page.evaluate(()=>getComputedStyle(document.body).backgroundColor),'rgb(0, 0, 0)');
   assert.ok(await page.evaluate(()=>document.fonts.check('600 18px "Geist Mono"')&&document.fonts.check('400 18px "Geist Sans"')));
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,name+' horizontal overflow');
   await page.locator('#merlin-presence[data-mounted=true] canvas[data-artwork=ready]').waitFor();
   assert.ok(await page.locator('.brand img').first().evaluate(async i=>{await i.decode();return i.naturalWidth===1216&&i.naturalHeight===1293;}));
   assert.equal(await page.locator('.presence-fallback').evaluate(i=>i.currentSrc),await page.locator('.brand img').first().evaluate(i=>i.currentSrc));
   const field=page.locator('#data-field');await page.waitForFunction(()=>document.querySelector('#data-field').dataset.ready==='true');
   await sleep(200);const first=Number(await field.getAttribute('data-frames'));await sleep(500);const second=Number(await field.getAttribute('data-frames'));
   assert.ok(Number(await field.getAttribute('data-points'))>200);
   const mode=await page.locator('#hero-art').getAttribute('data-motion-mode');
   if(reducedMotion==='reduce'){assert.equal(mode,'reduced-motion');assert.equal(first,second);}
   else{assert.equal(mode,'running',name+' ordinary motion should remain enabled');assert.ok(second>first);}
   const metric={name,mode,framesInHalfSecond:second-first,quality:await field.getAttribute('data-quality'),timing:await timing(page)};
   if(name==='mobile320')assert.equal(metric.quality,'low','normal-motion compact phone uses adaptive low quality');
   if(viewport.width<=760){
     const control=await page.locator('#motion-control').boundingBox();assert.ok(control&&control.y>=0&&control.y+control.height<=viewport.height,'mobile motion control fits');
     const box=await cta.boundingBox();assert.ok(box&&box.y+box.height<viewport.height,'mobile primary CTA fits');
   }
   if(name==='desktop'){
     const a=await field.getAttribute('data-camera'),stage=await page.locator('#hero-art').boundingBox();
     await page.mouse.move(stage.x+stage.width*.78,stage.y+stage.height*.45);
     await page.waitForFunction(before=>document.querySelector('#data-field').dataset.camera!==before,a);
     metric.pointerChangesCamera=true;
   }
   if(reducedMotion!=='reduce'){
     await page.getByRole('button',{name:'Pause motion',exact:true}).click();
     const paused=await field.getAttribute('data-frames'),pose=await field.evaluate(c=>c.toDataURL());await sleep(250);
     assert.equal(await field.getAttribute('data-frames'),paused);assert.equal(await field.evaluate(c=>c.toDataURL()),pose);
     await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));await page.screenshot({path:join(output,'blue-'+name+'-hero.png')});
     await page.getByRole('button',{name:'Resume motion',exact:true}).click();
     await page.waitForFunction(n=>Number(document.querySelector('#data-field').dataset.frames)>Number(n),paused);
   }else await page.screenshot({path:join(output,'blue-'+name+'-hero.png')});
   const shot=page.locator('#workspace-shot');
   await shot.scrollIntoViewIfNeeded();
   const proof=shot.locator('picture:not([hidden]) img');
   if(await proof.count()){
     assert.ok(await proof.evaluate(async(img,mobile)=>{await img.decode();return mobile?img.naturalWidth===390&&img.naturalHeight===844:img.naturalWidth===1440&&img.naturalHeight===900;},viewport.width<=760));
     await shot.screenshot({path:join(output,'blue-'+name+'-workspace.png')});
     await shot.getByRole('button',{name:'Ready',exact:true}).click();
     assert.equal(await shot.getByRole('button',{name:'Ready',exact:true}).getAttribute('aria-pressed'),'true');
     await shot.locator('picture[data-workspace-state=ready]:not([hidden]) img').evaluate(async i=>i.decode());
     await shot.getByRole('button',{name:'Direction controls',exact:true}).click();
     assert.equal(await shot.getByRole('button',{name:'Direction controls',exact:true}).getAttribute('aria-pressed'),'true');

   }
   if(name==='desktop'){
     const box=await shot.boundingBox();await page.mouse.move(box.x+box.width*.8,box.y+box.height*.4);
     await page.waitForFunction(()=>Math.abs(parseFloat(document.querySelector('#workspace-shot').style.getPropertyValue('--shot-ry')))>0);
     metric.actualPanelDepth=true;
   }
   const memory=page.locator('#memory-field');await memory.scrollIntoViewIfNeeded();await sleep(200);
   const mFirst=Number(await memory.getAttribute('data-frames')),pBefore=await memory.getAttribute('data-scroll');await sleep(500);
   const mAfter=Number(await memory.getAttribute('data-frames'));
   if(reducedMotion==='reduce')assert.equal(mAfter,mFirst);
   else{
     assert.ok(mAfter>mFirst);const moved=await page.evaluate(()=>{const before=scrollY;window.scrollBy({top:-90,behavior:'instant'});return Math.abs(scrollY-before)>0;});
     if(moved)await page.waitForFunction(before=>document.querySelector('#memory-field').dataset.scroll!==before,pBefore);
   }
   metric.memoryFramesInHalfSecond=mAfter-mFirst;metric.memoryTiming=await timing(page);
   await social.scrollIntoViewIfNeeded();
   const foot=page.getByRole('contentinfo'),socialBox=await social.boundingBox(),docBox=await foot.getByRole('link',{name:'Documentation'}).boundingBox(),footBrand=await foot.getByRole('link',{name:'Merlin home'}).boundingBox();
   assert.ok(socialBox&&docBox&&footBrand);
   assert.ok(socialBox.y>=docBox.y+docBox.height-1&&socialBox.x>=0&&socialBox.x+socialBox.width<=viewport.width);
   if(viewport.width<=760){
     const disclaimer=await foot.locator('p').boundingBox();assert.ok(disclaimer&&disclaimer.y>=socialBox.y+socialBox.height);
     assert.ok(footBrand.x+footBrand.width<Math.min(docBox.x,socialBox.x));
   }
   metric.footerSocialFits=true;
   if(name==='desktop'||name==='mobile390'||name==='mobile320')await foot.screenshot({path:join(output,'blue-'+name+'-footer.png')});
   if(name==='desktop'||name==='mobile390'||name==='mobile320'){
     await page.screenshot({path:join(output,'blue-'+name+'-full.png'),fullPage:true});
   }
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   metrics.push(metric);await page.close();
 }
 const nojs=await browser.newPage({viewport:{width:390,height:844},javaScriptEnabled:false});
 await nojs.goto(origin);assert.equal(await nojs.locator('.presence-fallback').isVisible(),true);
 assert.ok(await nojs.locator('.presence-fallback').evaluate(async i=>{await i.decode();return i.naturalWidth===1216;}));
 assert.equal(await nojs.getByRole('link',{name:'Try Merlin',exact:true}).getAttribute('href'),'/workspace/?fixture=1');await nojs.close();
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(failed,[]);assert.deepEqual(service,[]);assert.deepEqual(sockets,[]);
 console.log(JSON.stringify({status:'PASS',approvedExactAsset:true,oneRealCTA:true,manualPosePreserved:true,reducedStatic:true,localGeist:true,pointerAndScrollDepth:true,viewportOverflow:false,metrics,externalRequests:0,serviceRequests:0,failedRequests:0,output},null,2));
}finally{await browser?.close();await new Promise((yes,no)=>server.httpServer.close(e=>e?no(e):yes()));}
