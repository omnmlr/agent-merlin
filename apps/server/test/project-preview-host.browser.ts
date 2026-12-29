import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { sha256 } from '@merlin/evidence-runtime';
import { CoreStore } from '../src/store.ts';
import { createCoreServer } from '../src/server.ts';
import { createFixtureAuthenticator } from '../src/auth.ts';

test('protected private owned-site archive renders actual local HTML, scrolls and clicks; fresh frame point binds a real control',async()=>{
  const store=new CoreStore(':memory:'),owner='preview-owner',token='local-'+randomUUID();
  const auth=createFixtureAuthenticator([{id:owner,token,canCreateProject:true}]);
  const project=store.createProject('Owned practice site',owner),root=mkdtempSync(join(tmpdir(),'merlin-owned-browser-'));
  const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
  const address=probe.address();assert(address&&typeof address==='object');const port=address.port;await new Promise<void>(resolve=>probe.close(()=>resolve()));
  const origin='http://127.0.0.1:'+port;
  const assets=[
    {path:'/index.html',bytes:Buffer.from('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="site.css"></head><body><main aria-label="Opening practice"><button data-merlin-id="start">Start opening drill</button><button id="hint">Show hint</button><p id="msg">Hint hidden</p><footer>End of practice page<button data-merlin-id="review">Review tactic</button></footer></main><script src="site.js"></script></body></html>')},
    {path:'/site.css',bytes:Buffer.from('body{margin:0;font:16px system-ui}button{display:block;margin:20px;width:180px;height:44px;border-radius:8px}footer{margin-top:1000px;padding:20px}')},
    {path:'/site.js',bytes:Buffer.from("document.getElementById('hint').addEventListener('click',()=>document.getElementById('msg').textContent='Hint visible')")},
  ];
  const core=createCoreServer({store,auth,projectPreview:{ownerId:owner,canvasOrigin:origin,stagingRoot:root,allowReviewedScripts:true,allowPointBridge:true,
    chromiumPath:process.env.CHROMIUM_PATH??'/usr/bin/chromium',
    approved:{projectId:project.id,surfaceId:'site-preview',title:'Owned practice site',sourceCommit:'a'.repeat(40),entry:'/index.html',revision:1,projectRevision:project.revision,files:assets.map(f=>({path:f.path,sha256:sha256(f.bytes)}))},assets}});
  core.server.listen(port,'127.0.0.1');await once(core.server,'listening');
  const api=origin+'/api/projects/'+project.id+'/project-preview';
  const post=(suffix:string,body:unknown)=>fetch(api+suffix,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
  let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
  try{
    const open=await post('/open',{});assert.equal(open.status,200);const output=await open.json() as {uri:string;scriptMode:string;pin:{revision:number;sha256:string};pointBridge:{protocol:string;nonce:string;sourceEntrySha256:string;derivedEntrySha256:string}};
    assert.equal(output.scriptMode,'trusted-fixture');assert.equal(output.pointBridge.sourceEntrySha256,sha256(assets[0]!.bytes));assert.notEqual(output.pointBridge.derivedEntrySha256,output.pointBridge.sourceEntrySha256);const cookie=open.headers.get('set-cookie');assert(cookie);
    const cookieValue=cookie.split(';')[0]!.split('=')[1]!;
    browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath:process.env.CHROMIUM_PATH??'/usr/bin/chromium',timeout:15000});
    const context=await browser.newContext({viewport:{width:390,height:720},deviceScaleFactor:1,hasTouch:true,reducedMotion:'reduce',serviceWorkers:'block'});
    const external:string[]=[];
    await context.route('**/*',route=>{
      const u=new URL(route.request().url());if(u.origin===origin||u.protocol==='data:'||u.protocol==='about:')return route.continue();
      external.push(u.origin);return route.abort();
    });
    await context.addCookies([{name:'merlin-project-preview',value:cookieValue,domain:'127.0.0.1',path:output.uri.replace('index.html',''),httpOnly:true,sameSite:'Strict'}]);
    const page=await context.newPage();
    // Same-origin harness represents the parent canvas. No bearer appears in
    // the browser; only the exact path-limited preview cookie is installed.
    await page.goto(origin+'/health');
    await page.evaluate(({uri,pin,pointBridge})=>{
      document.body.replaceChildren();document.body.style.margin='0';
      const frame=document.createElement('iframe');frame.title='Owned site';frame.sandbox.add('allow-scripts');frame.referrerPolicy='no-referrer';frame.style.cssText='display:block;border:0;width:390px;height:720px';
      const state=window as typeof window&{__hints:unknown[]};state.__hints=[];
      addEventListener('message',event=>{if(event.source===frame.contentWindow&&event.origin==='null'&&event.data?.type==='merlin.preview.point/v1/hint'&&event.data.nonce===pointBridge.nonce&&event.data.manifestSha===pin.sha256&&event.data.revision===pin.revision)state.__hints.push(event.data);});
      frame.addEventListener('load',()=>frame.contentWindow?.postMessage({type:'merlin.preview.point/v1/arm',nonce:pointBridge.nonce,manifestSha:pin.sha256,revision:pin.revision},'*'));
      frame.src=uri;document.body.append(frame);
    },output);
    const frame=page.frameLocator('iframe'),start=frame.getByRole('button',{name:'Start opening drill'});
    await start.waitFor();const bounds=await start.boundingBox();assert(bounds);assert.equal(bounds.width,180);
    assert.equal(await page.locator('iframe').evaluate(el=>(el as HTMLIFrameElement).contentDocument===null),true);
    await frame.getByRole('button',{name:'Show hint'}).click();
    assert.equal(await frame.locator('#msg').innerText(),'Hint visible');
    await frame.locator('footer').scrollIntoViewIfNeeded();
    assert.ok(await frame.locator('footer').evaluate(e=>e.ownerDocument.defaultView!.scrollY>0));
    // The evidence browser is fresh and separate; use a new top-of-page frame,
    // not the mutated/scrolled iframe as proof of current user state.
    const render=await post('/render',{width:390,height:720});assert.equal(render.status,200);const captured=await render.json() as {frameDigest:string;pngBase64:string};
    assert.equal(sha256(Buffer.from(captured.pngBase64,'base64')),captured.frameDigest);
    const selected=await post('/select',{frameDigest:captured.frameDigest,x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2});assert.equal(selected.status,200);
    const result=await selected.json() as {evidence:{selection:{properties:{text:string;width:number}}};anchors:{fingerprint:{stableId:string}}[]};
    assert.equal(result.evidence.selection.properties.text,'Start opening drill');
    assert.equal(result.evidence.selection.properties.width,180);assert.equal(result.anchors[0]!.fingerprint.stableId,'start');
    // Direct touch hold + closed stroke on the actual visible iframe, after
    // native scrolling. Browser input, not injected DOM selection.
    const review=frame.getByRole('button',{name:'Review tactic'});
    await review.scrollIntoViewIfNeeded();
    const reviewBounds=await review.boundingBox();assert(reviewBounds);
    const cx=reviewBounds.x+reviewBounds.width/2,cy=reviewBounds.y+reviewBounds.height/2;
    assert.ok(cy>22&&cy<698,'target must have room for the stroke');
    const cdp=await context.newCDPSession(page);
    const point=(theta:number)=>({x:cx+20*Math.cos(theta),y:cy+18*Math.sin(theta)});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point(0)]});
    await page.waitForTimeout(450);
    for(let i=1;i<=16;i++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[point(i*2*Math.PI/16)]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await page.waitForFunction(()=>((window as typeof window&{__hints:unknown[]}).__hints??[]).length===1,{timeout:5000});
    const hint=await page.evaluate(()=>((window as typeof window&{__hints:Record<string,unknown>[]}).__hints)[0]!);
    assert.equal((hint.target as {stableId:string}).stableId,'review');
    assert.ok((hint.scroll as {y:number}).y>0);
    const {type,...focusRequest}=hint;
    assert.equal(type,'merlin.preview.point/v1/hint');
    const focus=await post('/focus',focusRequest);
    assert.equal(focus.status,200,await focus.clone().text());
    const focusResult=await focus.json() as {requestId:string;privateFocus:{kind:string;token:string;nonce:string};evidence:{selection:{properties:{text:string;width:number}}}};
    assert.equal(focusResult.requestId,focusRequest.requestId);
    assert.equal(focusResult.evidence.selection.properties.text,'Review tactic');
    assert.equal(focusResult.evidence.selection.properties.width,180);
    const privateContext=core.projectPreview?.verifyPrivateFocus(project.id,{id:owner,canCreateProject:true},focusResult.privateFocus);
    assert.equal(privateContext?.properties.text,'Review tactic');
    assert.ok(!Object.hasOwn(privateContext!.properties,'value'));
    assert.equal(core.projectPreview?.verifyPrivateFocus(project.id,{id:'outsider',canCreateProject:false},focusResult.privateFocus),null);
    assert.equal(core.projectPreview?.verifyPrivateFocus(project.id,{id:owner,canCreateProject:true},{...focusResult.privateFocus,token:'0'.repeat(32)}),null);
    assert.equal((await post('/invalidate',{nonce:output.pointBridge.nonce,manifestSha:output.pin.sha256,revision:output.pin.revision})).status,200);
    assert.equal(core.projectPreview?.verifyPrivateFocus(project.id,{id:owner,canCreateProject:true},focusResult.privateFocus),null);
    // Replayed and altered hints never become canonical evidence.
    assert.equal((await post('/focus',focusRequest)).status,409);
    assert.equal((await post('/focus',{...focusRequest,requestId:'different',target:{...focusRequest.target as object,text:'wrong target'}})).status,409);
    assert.deepEqual(external,[]);
  }finally{await browser?.close();await core.stop();store.close();rmSync(root,{recursive:true,force:true});}
});
