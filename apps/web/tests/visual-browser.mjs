import {workspaceAction,expandComposer,sessionCoordinates,reviewCoordinates} from './fixtures/aurora-ui.mjs';
/** Actual browser rendering and motion verification with local synthetic data.
 * Optional frames are captured from the real UI; no agent activity is mocked. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp,mkdir,readFile,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { CoreStore,createCoreServer,createFixtureAuthenticator } from '@merlin/server';

const out=resolve(process.env.MERLIN_SCREENSHOTS||'test-results/visual');
await mkdir(out,{recursive:true});
const tmp=await mkdtemp(join(tmpdir(),'merlin-visual-test-'));
const workspaceRoot=join(tmp,'workspace'),stateDirectory=join(tmp,'private-state');
await mkdir(workspaceRoot,{mode:0o700});
const source=await readFile(fileURLToPath(new URL('../../../packages/agent-adapters/test/fixtures/fake-codex.mjs',import.meta.url)),'utf8');
const marker='const prompt = params.input?.[0]?.text;';
assert.equal(source.split(marker).length,2);
const fixture=join(tmp,'context-aware-fixture.mjs');
await writeFile(fixture,source.replace(marker,"const rawPrompt = params.input?.[0]?.text; const prompt = typeof rawPrompt === 'string' ? rawPrompt.split('\\n')[0] : rawPrompt;"),{mode:0o600});
const token='visual-fixture-'+randomUUID(),auth=createFixtureAuthenticator([{id:'fixture-owner',token,canCreateProject:true}]);
const store=new CoreStore(join(tmp,'core.sqlite'));
const empty=store.createProject('Untitled workspace','fixture-owner'),studio=store.createProject('Studio reservation demo','fixture-owner');
const core=createCoreServer({store,auth,managedAgents:{mode:'fixture',stateDirectory,workers:[{projectId:studio.id,workerId:'synthetic-worker',workspaceRoot,
  command:process.execPath,args:[fixture],fixtureEnv:{FIXTURE_STATE_PATH:join(stateDirectory,'provider.json'),FIXTURE_TRACE_PATH:join(stateDirectory,'trace.jsonl')},requestTimeoutMs:3000,approvalTimeoutMs:120000}]}});
let web,browser;
const port=Number(process.env.MERLIN_VISUAL_BROWSER_PORT||4896),url='http://127.0.0.1:'+port;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
try{
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const base='http://127.0.0.1:'+core.server.address().port;
  const prefix='/api/projects/'+studio.id;
  async function request(path,body){
    const response=await fetch(base+path,{headers:{authorization:'Bearer '+token,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});
    assert(response.ok,'Synthetic Core HTTP '+response.status);return response.json();
  }
  let surface=(await request(prefix+'/fixture/bootstrap-message',{})).surface;
  for(const message of ['RESERVE CAMERA','CANCEL']){
    surface=(await request(prefix+'/actions',{id:randomUUID(),projectId:studio.id,surfaceId:surface.id,actionId:'fixture.send-message',expectedRevision:surface.revision,input:{message}})).surface;
  }
  web=await preview({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,preview:{host:'127.0.0.1',port,strictPort:true,proxy:{'/api':{target:base,ws:true,changeOrigin:false}}}});
  browser=await chromium.launch({headless:true,chromiumSandbox:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--enable-automation','--disable-background-networking']});
  const errors=[];
  const newPage=async (viewport,touch=false)=>{
    const p=await browser.newPage({viewport,deviceScaleFactor:1,...(touch?{hasTouch:true,isMobile:true}:{})});
    // Install before navigation/frame creation. No evaluate, screenshot,
    // wait or extra browser call between inspect-ready and the actual click.
    await p.addInitScript(()=>{
      const events=[];window.__selectionTrace=events;
      const record=x=>{events.push({t:performance.now(),...x});if(events.length>96)events.shift();};
      const frameInfo=()=>({inspect:document.body?.classList.contains('inspect'),project:document.querySelector('.project-name')?.textContent,drawer:document.querySelector('.app-shell')?.dataset.drawer,w:innerWidth,h:innerHeight});
      for(const type of ['pointermove','pointerdown','pointerup','click','touchstart','touchend'])window.addEventListener(type,e=>{
        const hit=e.target?.closest?.('[data-object]'),r=hit?.getBoundingClientRect();
        record({type,target:e.target?.tagName,objectId:hit?.dataset.object,x:e.clientX,y:e.clientY,objectBox:r?.toJSON(),...frameInfo()});
      },true);
      window.addEventListener('message',e=>{
        const d=e.data;
        if(['ready','render','fixture.rendered','fixture.choices-result','fixture.pick-result','select','ink-select','ink-cancel'].includes(d?.type)){
          record({type:d.type,objectId:d.payload?.objectId,revision:d.payload?.revision,mode:d.payload?.mode,selected:d.payload?.selected,sourceFrame:e.source===document.querySelector('iframe')?.contentWindow,origin:e.origin==='null'?'opaque':e.origin===location.origin?'local':'other',...frameInfo()});
        }
      });
      for(const type of ['scroll','resize'])window.addEventListener(type,()=>record({type,...frameInfo()}),true);
    });
    p.setDefaultTimeout(15000);
    p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',r=>{const u=new URL(r.request().url());return u.origin===url||['data:','blob:','about:'].includes(u.protocol)?r.continue():r.abort();});
    return p;
  };
  const page=await newPage({width:1600,height:1000});
  await page.goto(url);
  await page.getByRole('button',{name:'Connection settings: Local fixture'}).click();
  await page.getByLabel('Local bearer token').fill(token);
  await page.getByRole('button',{name:'Connect to Core'}).click();
  await page.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();
  async function project(title){
    if((await page.locator('.project-name').innerText())===title)return;
    await page.locator('.project-button').click();
    await page.getByRole('menuitem',{name:title}).click();
    await page.waitForFunction(t=>document.querySelector('.project-name')?.textContent===t,title);
  }
  // Switch away and back so the honest idle screenshot is not a connection
  // receipt for the preceding test login.
  await project(studio.title);await project(empty.title);
  await page.getByRole('heading',{name:'Empty canvas'}).waitFor();
  await page.waitForFunction(()=>document.querySelector('.merlin-background')?.dataset.renderer==='canvas');
  await page.waitForFunction(()=>document.querySelector('.presence-caption')?.dataset.state==='Standing by');
  await page.waitForFunction(()=>document.querySelector('.presence')?.dataset.renderer==='canvas2d'&&document.querySelector('.presence')?.dataset.artwork==='ready');
  assert(await page.locator('.presence-art canvas').count()===1);
  const presenceNode=await page.locator('.presence-art canvas').elementHandle();
  assert(presenceNode);
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('.workspace')).backgroundColor),'rgb(0, 0, 0)');
  const compact=await page.locator('.compact-caption').boundingBox();assert(compact&&compact.y<160&&Math.abs(compact.x+compact.width/2-page.viewportSize().width/2)<12,'Merlin is centered near top');
  assert.equal(await page.locator('.brand-lockup').count(),0,'no separate permanent logo');
  assert.equal(await page.locator('.compact-caption strong').innerText(),'Merlin');assert.match(await page.locator('.presence-status-line').innerText(),/Ready/);
  if(process.env.MERLIN_AURORA_RECORD==='1'){
    // Genuine chronological frames of a real interactive session. No audio,
    // synthetic pointer overlay, model request or constructed intermediate image.
    const dir=join(out,'aurora-motion-frames');await mkdir(dir,{recursive:true});
    const cdp=await page.context().newCDPSession(page),frames=[],pending=[];
    const onFrame=event=>{
      const t=event.metadata.timestamp!==undefined?event.metadata.timestamp*1000:Date.now();
      const f=join(dir,'actual-'+String(frames.length).padStart(4,'0')+'.jpg');
      frames.push({t,f});pending.push(writeFile(f,Buffer.from(event.data,'base64')));
      void cdp.send('Page.screencastFrameAck',{sessionId:event.sessionId}).catch(()=>{});
    };
    cdp.on('Page.screencastFrame',onFrame);await cdp.send('Page.startScreencast',{format:'jpeg',quality:88,maxWidth:1280,maxHeight:800,everyNthFrame:1});
    try{
      await pause(450);const fieldBox=await page.locator('.merlin-background').boundingBox();assert(fieldBox);
      for(let i=0;i<90;i++){
        const t=i/89;await page.mouse.move(fieldBox.x+fieldBox.width*(.20+.60*t),fieldBox.y+fieldBox.height*(.28+.12*Math.sin(t*Math.PI*3.7)),{steps:1});await pause(15);
      }
      await pause(950);await page.getByRole('button',{name:'Open Merlin controls',exact:true}).click();await pause(550);
      await page.getByRole('textbox',{name:'Direction for Merlin'}).fill('Make something wonderful.');await pause(600);
      await page.keyboard.press('Escape');await pause(600);await page.getByRole('button',{name:'Open Merlin controls',exact:true}).click();await pause(480);
      await page.getByRole('textbox',{name:'Direction for Merlin'}).fill('');await page.keyboard.press('Escape');await pause(400);
    }finally{await cdp.send('Page.stopScreencast');cdp.off('Page.screencastFrame',onFrame);await Promise.all(pending);await cdp.detach();assert(frames.length>10,'actual screencast frames');
      const lines=['ffconcat version 1.0'];for(let i=0;i<frames.length;i++){lines.push("file '"+frames[i].f+"'");lines.push('duration '+Math.max(.04,((frames[i+1]?.t??frames[i].t+120)-frames[i].t)/1000));}lines.push("file '"+frames.at(-1).f+"'");await writeFile(join(out,'aurora-capture.ffconcat'),lines.join('\n')+'\n');
    }
  }
  const field=page.locator('.merlin-background');
  assert.equal(await field.getAttribute('data-background'),'field');
  const alpha=()=>page.evaluate(()=>{
    const c=document.querySelector('.merlin-background canvas');
    const data=c.getContext('2d').getImageData(420,210,160,160).data;
    let sum=0;for(let i=3;i<data.length;i+=4)sum+=data[i];return sum;
  });
  await page.mouse.move(2,12);await pause(400);
  const baseAlpha=await alpha();
  const box=await field.boundingBox();assert(box);
  await page.mouse.move(box.x+500,box.y+290,{steps:12});await pause(550);
  assert((await alpha())>baseAlpha*1.07,'actual Field pointer responsiveness');
  // Pixels from actual departed pointer locations prove a retained trail,
  // not just a circle around the instantaneous cursor. Neutral dots don't count.
  const tinted=(p,rect)=>p.evaluate(({x,y,w,h})=>{const c=document.querySelector('.merlin-background canvas'),d=c.getContext('2d').getImageData(x,y,w,h).data;let n=0;for(let i=0;i<d.length;i+=4)if(d[i+3]>8&&Math.max(d[i],d[i+1],d[i+2])-Math.min(d[i],d[i+1],d[i+2])>8)n++;return n;},rect);
  const brushRect={x:270,y:235,w:170,h:170};
  await page.mouse.move(box.x+280,box.y+295);await page.mouse.move(box.x+415,box.y+310,{steps:14});
  await page.mouse.move(box.x+700,box.y+330,{steps:20});await pause(100);
  assert(await tinted(page,brushRect)>100,'actual departed cursor segment stays luminous');
  await page.screenshot({path:join(out,'merlin-07-aurora-brush.png')});
  await pause(1450);assert.equal(await tinted(page,brushRect),0,'trail decays completely to neutral grid');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.waitForFunction(()=>document.querySelector('.merlin-background')?.dataset.motion==='reduced');
  const still=await page.evaluate(()=>document.querySelector('.merlin-background canvas').toDataURL());
  const wizardStill=await page.locator('.presence-art').screenshot();
  await page.mouse.move(box.x+750,box.y+350);await pause(350);
  assert.equal(await page.evaluate(()=>document.querySelector('.merlin-background canvas').toDataURL()),still);
  assert(wizardStill.equals(await page.locator('.presence-art').screenshot()),'procedural familiar is visually static under reduced motion');
  assert.equal(await page.evaluate(()=>{const el=document.querySelector('.wizard-float');return el?getComputedStyle(el).animationName:document.querySelector('.presence')?.dataset.motion==='reduced'?'none':'animated';}),'none');
  await page.emulateMedia({reducedMotion:'no-preference'});await page.mouse.click(30,150);await page.mouse.move(2,12);await pause(1450);
  assert.equal(await page.getByRole('button',{name:'Open Merlin controls'}).evaluate(el=>getComputedStyle(el).outlineStyle),'none','pointer resting state has no outline');
  assert.equal(await page.locator('.compact-caption strong').evaluate(el=>getComputedStyle(el).textDecorationLine),'none','idle name remains unmarked');
  await page.screenshot({path:join(out,'merlin-01-aurora-idle.png')});
  assert.equal(await page.getByRole('textbox',{name:'Direction for Merlin'}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Voice input',exact:true}).count(),1,'voice is reachable without the text composer');
  await page.keyboard.press('Control+k');
  const directionField=page.getByRole('textbox',{name:'Direction for Merlin'});await directionField.waitFor();
  await page.waitForFunction(()=>document.activeElement===document.querySelector('textarea[aria-label="Direction for Merlin"]'));
  await directionField.fill('Retain this unsubmitted draft.');await page.keyboard.press('Escape');
  assert.equal(await directionField.count(),0);
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Open Merlin controls');
  assert.equal(await page.getByRole('button',{name:'Open Merlin controls'}).evaluate(el=>getComputedStyle(el).outlineStyle),'none','keyboard focus never encloses Merlin in a box');
  const keyboardFocus=await page.locator('.compact-caption').evaluate(el=>({name:getComputedStyle(el.querySelector('strong')).textDecorationLine,thickness:getComputedStyle(el.querySelector('strong')).textDecorationThickness,accent:getComputedStyle(el.querySelector('.presence-status-line')).color}));
  assert.deepEqual(keyboardFocus,{name:'underline',thickness:'2px',accent:'rgb(141, 207, 255)'},'visible keyboard-only name underline and status accent');
  await page.screenshot({path:join(out,'merlin-azure-keyboard-focus.png')});assert(await page.locator('.draft-pin[title="Unsent draft"]').isVisible());assert(await page.getByRole('status',{name:'Merlin presence'}).getByText(/Draft kept/).count()>0);
  await page.getByRole('button',{name:'Open Merlin controls',exact:true}).click();assert.equal(await directionField.inputValue(),'Retain this unsubmitted draft.');
  assert(await presenceNode.evaluate(el=>el===document.querySelector('.presence-art canvas')),'same procedural presence stays mounted through bloom');
  await pause(500);await page.screenshot({path:join(out,'merlin-06-aurora-expanded.png')});
  await page.getByRole('button',{name:'Collapse Merlin controls'}).click();
  assert.equal(await directionField.count(),0);await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Open Merlin controls');
  assert.equal(await page.getByRole('button',{name:'Open Merlin controls'}).evaluate(el=>getComputedStyle(el).outlineStyle),'none','pointer dismissal does not box the at-rest familiar');
  assert.equal(await page.locator('.compact-caption strong').evaluate(el=>getComputedStyle(el).textDecorationLine),'none','pointer dismissal does not show keyboard underline');
  assert(!(await request('/api/projects/'+empty.id+'/events?after=0')).events.some(e=>e.type==='user.direction'));
  console.log('PASS no permanent composer, direct microphone entry without capture, keyboard open, Escape collapse, draft preserved, no hidden send');
  console.log('PASS true black Field, pointer-responsive dots, reduced-motion static canvas and inert orb');

  // Optional genuine actual screenshots timestamped during the same user
  // operations. No fabricated intermediate render or audio.
  let recording=true,frames=[],loop;
  if(process.env.MERLIN_VISUAL_RECORD==='1'){
    const dir=join(out,'frames');await mkdir(dir,{recursive:true});
    loop=(async()=>{while(recording){const t=Date.now(),f=join(dir,'frame-'+String(frames.length).padStart(4,'0')+'.png');await page.screenshot({path:f});frames.push({t,f});await pause(120);}})();
  }
  try{
    await pause(650);
    await page.mouse.move(box.x+520,box.y+240,{steps:15});await pause(400);
    await project(studio.title);
    await page.getByRole('button',{name:'Inspect message CANCEL',exact:true}).click();
    await workspaceAction(page,'Show managed agents');
    const panel=page.getByRole('complementary',{name:'Managed agents'});
    await panel.getByRole('button',{name:'Open managed session'}).click();
    await sessionCoordinates(panel);
    await panel.getByLabel('Managed instruction').fill('approve\nReview the selected synthetic cancellation discrepancy.');
    await panel.getByRole('button',{name:'Start turn',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.presence-caption')?.dataset.state==='Approval pending');
    assert.equal(await page.locator('.presence').first().getAttribute('data-render-state'),'approval');
    await panel.getByRole('button',{name:'Close managed agents'}).click();await page.getByRole('button',{name:'Review waiting approval'}).waitFor();
    await page.getByRole('button',{name:'Open Merlin controls'}).click();assert(await page.getByRole('button',{name:'Review waiting approval'}).isVisible());
    await page.keyboard.press('Escape');await page.getByRole('button',{name:'Review waiting approval'}).click();
    await panel.getByRole('button',{name:'Review approval · command'}).waitFor();
    const active=(await request(prefix+'/agents')).agents[0];assert.equal(active.phase,'running');assert.equal(active.mode,'fixture');
    await pause(450);
    await page.screenshot({path:join(out,'merlin-03-aurora-managed.png')});
    await pause(600);
    await panel.getByRole('button',{name:'Review approval · command'}).click();
    const review=panel.getByRole('region',{name:'Managed approval review'});
    await review.getByText('echo synthetic-approval',{exact:false}).waitFor();
    assert(await review.getByText('Review the selected synthetic cancellation discrepancy.',{exact:false}).count());
    await pause(450);
    await page.screenshot({path:join(out,'merlin-04-aurora-approval.png')});
    await pause(1300);
    console.log('PASS actual scoped managed synthetic worker, approval state and contextual review');
  }finally{
    recording=false;await loop;
    if(frames.length){
      const lines=['ffconcat version 1.0'];
      for(let i=0;i<frames.length;i++){
        lines.push("file '"+frames[i].f+"'");
        lines.push('duration '+Math.max(.04,((frames[i+1]?.t??frames[i].t+150)-frames[i].t)/1000));
      }
      lines.push("file '"+frames.at(-1).f+"'");
      await writeFile(join(out,'capture.ffconcat'),lines.join('\n')+'\n');
    }
  }

  // Snapshot only after failure; all observed data belongs to the synthetic fixture.
  const selectionDiagnostic=async(page,frame)=>({
    host:await page.evaluate(()=>({project:document.querySelector('.project-name')?.textContent,stage:document.querySelector('.canvas-stage')?.getBoundingClientRect().toJSON(),frame:document.querySelector('iframe')?.getBoundingClientRect().toJSON(),drawer:document.querySelector('.app-shell')?.dataset.drawer,events:window.__selectionTrace})),
    frame:await frame.locator('body').evaluate(()=>{const c=document.querySelector('[data-object="hero.cta"]'),r=c?.getBoundingClientRect();return{inspect:document.body.classList.contains('inspect'),box:r?.toJSON(),hit:r?document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)?.tagName:null,selected:c?.dataset.merlinSelected,armed:document.querySelector('.ink-layer')?.classList.contains('armed'),viewport:{w:innerWidth,h:innerHeight},events:window.__selectionTrace};})
  });
  // A real movement witness is not a click retry: wait until Chromium has
  // actually routed the pointer into the controlled frame and registered CTA.
  // Bound the attempt count and fail with trace if there is no input route.
  const actualRoute=async(page,frame,cta,kind='mouse')=>{
    const cdp=kind==='touch'?await page.context().newCDPSession(page):null;
    try{
      for(let attempt=0;attempt<5;attempt++){
        const box=await cta.boundingBox();assert(box);
        // Register receipt before sending the physical input. Locator.evaluate
        // receives the DOM element first and our event name second.
        await frame.locator('body').evaluate((_,eventName)=>{
          window.__actualRouteReceipt=new Promise(resolve=>{
            let timer;
            const finish=value=>{clearTimeout(timer);window.removeEventListener(eventName,receive,true);resolve(value);};
            const receive=event=>{if(event.isTrusted&&event.target?.closest?.('[data-object]')?.dataset.object==='hero.cta')finish(true);};
            window.addEventListener(eventName,receive,true);
            timer=setTimeout(()=>finish(false),1000);
          });
        },kind==='touch'?'touchstart':'pointermove');
        if(cdp){
          const p={x:box.x+box.width/2+(attempt%2?5:-5),y:box.y+box.height/2};
          await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[p]});
          await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
        }else await cta.hover({position:{x:Math.round(box.width/2)+(attempt%2?5:-5),y:Math.round(box.height/2)}});
        const seen=await frame.locator('body').evaluate(()=>window.__actualRouteReceipt);
        if(seen)return;
      }
      console.error('Input route diagnostic',JSON.stringify(await selectionDiagnostic(page,frame)));
      assert.fail('No actual '+kind+' input route to the registered fixture CTA');
    }finally{await cdp?.detach();}
  };
  const website=await newPage({width:1600,height:1000});
  await website.goto(url+'?fixture=1');
  await website.getByRole('button',{name:'Connection settings: Local fixture'}).waitFor();
  const websiteFrame=website.frameLocator('iframe[title="Website preview — isolated preview"]');
  // The fixture DOM may be visible before its nonce-bound host render has
  // arrived. Wait for the real frame's inspect-mode handshake (not a sleep,
  // retry or fabricated click), then require the exact committed selection.
  await websiteFrame.locator('body.inspect').waitFor({state:'attached'});
  const cta=websiteFrame.getByRole('button',{name:'Explore collection',exact:true});
  await actualRoute(website,websiteFrame,cta);
  await cta.click();
  const inspector=website.getByRole('complementary',{name:'Selected object inspector'});
  try{await inspector.waitFor();}catch(error){console.error('Desktop selection diagnostic',JSON.stringify(await selectionDiagnostic(website,websiteFrame)));throw error;}
  assert.match(await inspector.innerText(),/hero\.cta\s*·\s*r0/);
  await websiteFrame.locator('[data-object="hero.cta"][data-merlin-selected="true"]').waitFor({state:'attached'});
  await pause(500);
  const previewBox=await website.locator('[data-surface="forme-preview"]').boundingBox(),inspectBox=await inspector.boundingBox();
  assert(previewBox&&inspectBox&&previewBox.x+previewBox.width<=inspectBox.x+2,'context drawer does not cover focal desktop website');
  await website.screenshot({path:join(out,'merlin-02-aurora-selection.png')});
  await website.close();

  const phone=await newPage({width:390,height:844},true);
  await phone.goto(url+'?fixture=1');
  await phone.getByRole('button',{name:'Connection settings: Local fixture'}).waitFor();
  await phone.locator('.project-button').click();await phone.getByRole('menuitem',{name:'Untitled workspace'}).click();
  await phone.getByRole('heading',{name:'Empty canvas'}).waitFor();
  const mobileField=await phone.locator('.merlin-background').boundingBox();assert(mobileField);
  const cdp=await phone.context().newCDPSession(phone),y=mobileField.y+190;
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:63,y}]});
  for(let x=70;x<=252;x+=14){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+Math.sin(x/30)*18}]});await pause(15);}
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await pause(80);
  const mobileRect={x:43,y:130,w:210,h:120};assert(await tinted(phone,mobileRect)>30,'actual touch swipe leaves luminous path');
  await phone.screenshot({path:join(out,'merlin-08-aurora-touch.png')});await pause(1400);assert.equal(await tinted(phone,mobileRect),0);
  await phone.getByRole('button',{name:'Open interactive example'}).click();
  const phoneFrame=phone.frameLocator('iframe[title="Website preview — isolated preview"]');
  await phoneFrame.locator('body.inspect').waitFor({state:'attached'});
  const phoneCta=phoneFrame.getByRole('button',{name:'Explore collection',exact:true});
  await actualRoute(phone,phoneFrame,phoneCta);
  await phoneCta.click();
  const sheet=phone.getByRole('complementary',{name:'Selected object inspector'});
  try{await sheet.waitFor();}catch(error){console.error('Mobile selection diagnostic',JSON.stringify(await selectionDiagnostic(phone,phoneFrame)));throw error;}
  assert.match(await sheet.innerText(),/hero\.cta\s*·\s*r0/);
  await phoneFrame.locator('[data-object="hero.cta"][data-merlin-selected="true"]').waitFor({state:'attached'});
  await pause(450);
  assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  const mobileBox=await sheet.boundingBox(),composeBox=await phone.locator('.presence-dock').boundingBox();
  assert(mobileBox&&composeBox&&mobileBox.x>=0&&mobileBox.x+mobileBox.width<=390&&mobileBox.y>=composeBox.y+composeBox.height-3);
  await phone.screenshot({path:join(out,'merlin-05-aurora-mobile.png')});
  const reopenPhoneFixture=async()=>{
    await phone.locator('.project-button').click();await phone.getByRole('menuitem',{name:'Untitled workspace'}).click();
    await phone.getByRole('heading',{name:'Empty canvas'}).waitFor();
    await phone.getByRole('button',{name:'Open interactive example'}).click();
    await phoneFrame.locator('body.inspect').waitFor({state:'attached'});
    await phone.locator('.fixture-ink-wrap[data-preview-dom-ready="true"]').waitFor({state:'attached'});
    return phoneFrame.getByRole('button',{name:'Explore collection',exact:true});
  };
  // Separate natural touch case on a fresh opaque frame. The witness is a
  // cancelled, nonmutating real touch, not a synthetic DOM click.
  const touchCta=await reopenPhoneFixture();
  await actualRoute(phone,phoneFrame,touchCta,'touch');
  assert.equal(await sheet.count(),0);
  await touchCta.tap();
  try{await sheet.waitFor();}catch(error){console.error('Mobile natural touch selection diagnostic',JSON.stringify(await selectionDiagnostic(phone,phoneFrame)));throw error;}
  assert.match(await sheet.innerText(),/hero\.cta\s*·\s*r0/);
  await phoneFrame.locator('[data-object="hero.cta"][data-merlin-selected="true"]').waitFor({state:'attached'});
  // Independent explicit fallback: opening the list is not selection.
  await reopenPhoneFixture();
  const choose=phone.getByRole('button',{name:'Choose object',exact:true});
  await choose.click();
  const choices=phone.getByRole('group',{name:'Visible preview objects'});
  const named=choices.getByRole('button',{name:'Explore collection button',exact:true});
  await named.waitFor();assert.equal(await sheet.count(),0);
  await named.click();
  await sheet.waitFor();assert.match(await sheet.innerText(),/hero\.cta\s*·\s*r0/);
  await phoneFrame.locator('[data-object="hero.cta"][data-merlin-selected="true"]').waitFor({state:'attached'});
  assert.equal(await choices.count(),0);
  console.log('PASS actual natural touch tap and explicit visible named-object selection without synthetic click');
  assert.deepEqual(errors,[]);
  console.log('PASS actual focal desktop canvas, responsive pointer+touch trails fade to black, contextual mobile sheet, no overflow or browser errors');
}finally{
  await browser?.close();await web?.httpServer?.close();await core.stop();store.close();await rm(tmp,{recursive:true,force:true});
}
