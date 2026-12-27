import {workspaceAction,expandComposer,sessionCoordinates,reviewCoordinates} from './fixtures/aurora-ui.mjs';
/** Production Nocturne app -> actual Core -> deterministic Codex fixture.
 * No external model/provider or credentials. Real iframe HTML, not a mock. */
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {preview} from 'vite';
import {chromium} from 'playwright';
import {openPreviewCoreFixture} from './fixtures/workspace-preview-core.mjs';

async function availablePort(){const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const a=s.address();assert(a&&typeof a!=='string');await new Promise((yes,no)=>s.close(e=>e?no(e):yes()));return a.port;}
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,label,ms=12000)=>{const deadline=Date.now()+ms;while(!await fn()){if(Date.now()>deadline)throw Error('Timed out: '+label);await pause(40);}};
const port=Number(process.env.MERLIN_PREVIEW_CANVAS_PORT)||await availablePort(),origin='http://127.0.0.1:'+port;
const f=await openPreviewCoreFixture(origin,{designedOutput:true});
const root=fileURLToPath(new URL('../',import.meta.url));
let browser,web,disabledFixture,disabledWeb;
const errors=[],external=[],publications=[],accesses=[];
try{
  const boot=await fetch(f.base+'/api/projects/'+f.project.id+'/fixture/bootstrap-message',{method:'POST',headers:{authorization:'Bearer '+f.token,'content-type':'application/json'},body:'{}'});
  assert.equal(boot.status,201);const originalSurface=(await boot.json()).surface.id;
  web=await preview({root,configFile:false,preview:{host:'127.0.0.1',port,strictPort:true,proxy:{'/api':{target:f.base,changeOrigin:false,ws:true},'/preview':{target:f.base,changeOrigin:false}}}});
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
  async function newPage(url,viewport={width:1440,height:900}){
    const p=await browser.newPage({viewport});p.setDefaultTimeout(12000);p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',async r=>{
      const u=new URL(r.request().url());if(u.origin!==url&&!['data:','about:','blob:'].includes(u.protocol)){external.push(u.origin);return r.abort();}
      if(u.pathname.endsWith('/previews/publish'))publications.push({path:u.pathname,body:r.request().postDataJSON()});
      if(u.pathname.startsWith('/preview/')){const h=await r.request().allHeaders();accesses.push({method:r.request().method(),path:u.pathname,query:u.search,bearer:'authorization' in h});}
      return r.continue();
    });return p;
  }
  async function connect(p,url,bearer){
    await p.goto(url);await p.getByRole('button',{name:'Connection settings: Local fixture'}).click();
    await p.getByLabel('Local bearer token').fill(bearer);await p.getByRole('button',{name:'Connect to Core'}).click();
    await p.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();
  }
  async function choose(p,title){
    if((await p.locator('.project-name').innerText())===title)return;
    await p.locator('.project-button').click();await p.getByRole('menuitem',{name:title,exact:true}).click();
    await p.waitForFunction(t=>document.querySelector('.project-name')?.textContent===t,title);
    await p.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();
  }
  const panel=p=>p.getByRole('complementary',{name:'Managed agents'});
  const showAgents=p=>workspaceAction(p,'Show managed agents');
  const publish=p=>panel(p).getByRole('button',{name:'Publish completed preview',exact:true});
  const previewFrame=p=>p.locator('[data-surface="workspace-preview"] iframe');
  async function build(p,fixture,prompt){
    const box=panel(p);const previous=(await fixture.api.getAgent(fixture.project.id,fixture.session.sessionId)).lastTurnId;await box.getByLabel('Managed instruction').fill(prompt);
    const start=box.getByRole('button',{name:'Start turn',exact:true});await until(()=>start.isEnabled(),'Start enabled');await start.click();
    await until(async()=>{const current=await fixture.api.getAgent(fixture.project.id,fixture.session.sessionId);return current.phase==='completed'&&current.lastTurnId&&current.lastTurnId!==previous;},'new exact worker completion');
    await until(async()=> (await box.locator('.managed-status strong').innerText()).toLowerCase()==='completed','visible completed turn');
    return (await fixture.api.getAgent(fixture.project.id,fixture.session.sessionId)).lastTurnId;
  }
  const page=await newPage(origin);await connect(page,origin,f.token);await choose(page,f.project.title);
  await page.locator('[data-surface="'+originalSurface+'"]').waitFor();await showAgents(page);
  await sessionCoordinates(panel(page));assert.equal(await publish(page).count(),0);
  const t0=await build(page,f,'Build the synthetic material study');
  await until(()=>publish(page).isEnabled(),'r0 candidate enabled');assert.equal(publications.length,0);assert.equal(await previewFrame(page).count(),0);
  await publish(page).click();const first=page.frameLocator('[data-surface="workspace-preview"] iframe');
  await first.getByRole('heading',{name:'Less, but better.'}).waitFor();await first.getByRole('button',{name:'Rendered '+t0}).waitFor();
  const uri0=await previewFrame(page).getAttribute('src');assert(uri0?.startsWith('/preview/'+f.project.id+'/0/'));
  assert.equal(await previewFrame(page).getAttribute('sandbox'),'');assert.equal(await previewFrame(page).getAttribute('referrerpolicy'),'no-referrer');
  assert(await previewFrame(page).evaluate(el=>el.contentDocument===null),'opaque sandbox');
  assert.equal(publications.length,1);assert.equal(publications[0].body.expectedRevision,null);assert.equal(publications[0].body.expectedTurnId,t0);
  assert.equal(publications[0].body.sessionId,f.session.sessionId);
  const earlierActual=await f.actualHtml();
  await panel(page).getByRole('button',{name:'Close managed agents'}).click();
  assert.equal(await page.getByRole('button',{name:'Exit surface focus'}).count(),1);
  assert(await page.getByText('Published synthetic output · r0',{exact:true}).isVisible());
  if(process.env.MERLIN_PREVIEW_CANVAS_SCREENSHOTS){const d=process.env.MERLIN_PREVIEW_CANVAS_SCREENSHOTS;await mkdir(d,{recursive:true});await pause(350);await page.screenshot({path:join(d,'published-r0.png')});}
  await page.getByRole('button',{name:'Exit surface focus'}).click();await page.locator('[data-surface="'+originalSurface+'"]').waitFor();
  await showAgents(page);const t1=await build(page,f,'Change the synthetic material study to warm clay with a calmer headline');assert.notEqual(t1,t0);
  await until(()=>publish(page).isEnabled(),'r1 candidate enabled');assert.equal(publications.length,1);
  await publish(page).click();await first.getByRole('button',{name:'Rendered '+t1}).waitFor();await first.getByRole('heading',{name:'Made for stillness.'}).waitFor();
  const uri1=await previewFrame(page).getAttribute('src');assert(uri1?.startsWith('/preview/'+f.project.id+'/1/'));assert.notEqual(uri1,uri0);
  assert.equal(publications.length,2);assert.equal(publications[1].body.expectedRevision,0);assert.equal(publications[1].body.expectedTurnId,t1);
  const old=await fetch(f.base+uri0,{headers:{Authorization:'Bearer '+f.token}});assert.equal(old.status,200);assert.equal(await old.text(),earlierActual);
  assert.notEqual(await f.actualHtml(),earlierActual);
  await page.getByRole('button',{name:'Close managed agents'}).click();await page.getByText('Published synthetic output · r1',{exact:true}).waitFor();
  if(process.env.MERLIN_PREVIEW_CANVAS_SCREENSHOTS){await pause(350);await page.screenshot({path:join(process.env.MERLIN_PREVIEW_CANVAS_SCREENSHOTS,'published-r1.png')});}
  // Switching away closes the iframe while the project GET is still pending,
  // and delayed exact ticket responses cannot restore a superseded workspace.
  let beginGet,releaseGet,finishGet;const gotGet=new Promise(r=>beginGet=r),getGate=new Promise(r=>releaseGet=r),getDone=new Promise(r=>finishGet=r);
  const delayedProject=async r=>{try{const response=await r.fetch();beginGet(response.status());await getGate;await r.fulfill({response});}catch {}finally{finishGet();}};
  await page.route('**/api/projects/'+f.other.id,delayedProject);
  await page.locator('.project-button').click();await page.getByRole('menuitem',{name:f.other.title,exact:true}).click();
  assert.equal(await gotGet,200);await until(()=>previewFrame(page).count().then(n=>n===0),'preview closes before stale project GET returns');
  releaseGet();await getDone;await page.unroute('**/api/projects/'+f.other.id,delayedProject);await page.waitForFunction(t=>document.querySelector('.project-name')?.textContent===t,f.other.title);
  let issueTicket,releaseTicket,finishTicket;const issued=new Promise(r=>issueTicket=r),gate=new Promise(r=>releaseTicket=r),done=new Promise(r=>finishTicket=r);
  const ticketDelay=async r=>{try{const response=await r.fetch();issueTicket(response.status());await gate;await r.fulfill({response});}catch {}finally{finishTicket();}};
  await page.route('**/previews/session',ticketDelay);await choose(page,f.project.title);
  assert.equal(await Promise.race([issued,pause(6000).then(()=>0)]),200);assert.equal(await previewFrame(page).count(),0);
  await choose(page,f.other.title);releaseTicket();await done;await page.unroute('**/previews/session',ticketDelay);
  assert.equal(await previewFrame(page).count(),0);await choose(page,f.project.title);await first.getByRole('button',{name:'Rendered '+t1}).waitFor();
  // Owner-only frame access requires fresh scoped GET/ticket; viewer receives
  // canonical metadata but cannot obtain a document or publication control.
  const viewer=await newPage(origin,{width:390,height:844});await connect(viewer,origin,f.viewerToken);await choose(viewer,f.project.title);
  await viewer.getByText('Preview access closed',{exact:true}).waitFor();assert.equal(await previewFrame(viewer).count(),0);
  await showAgents(viewer);await panel(viewer).getByText(/Read-only managed-agent controls/).waitFor();assert.equal(await publish(viewer).count(),0);
  const mobile=await newPage(origin,{width:390,height:844});await connect(mobile,origin,f.token);await choose(mobile,f.project.title);
  await mobile.frameLocator('[data-surface="workspace-preview"] iframe').getByRole('button',{name:'Rendered '+t1}).waitFor();
  assert(await mobile.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  if(process.env.MERLIN_PREVIEW_CANVAS_SCREENSHOTS)await mobile.screenshot({path:join(process.env.MERLIN_PREVIEW_CANVAS_SCREENSHOTS,'published-mobile.png'),fullPage:true});
  // Real disabled Core host: same app, actual completed worker and a disabled
  // capability response. No publication or simulated success is allowed.
  const disabledPort=await availablePort(),disabledOrigin='http://127.0.0.1:'+disabledPort;
  disabledFixture=await openPreviewCoreFixture(disabledOrigin,{previewEnabled:false});
  disabledWeb=await preview({root,configFile:false,preview:{host:'127.0.0.1',port:disabledPort,strictPort:true,proxy:{'/api':{target:disabledFixture.base,ws:true,changeOrigin:false},'/preview':{target:disabledFixture.base,changeOrigin:false}}}});
  const unavailable=await newPage(disabledOrigin);await connect(unavailable,disabledOrigin,disabledFixture.token);await choose(unavailable,disabledFixture.project.title);await showAgents(unavailable);
  await build(unavailable,disabledFixture,'Build when preview host is disabled');await panel(unavailable).getByText('Core has not enabled synthetic preview publication.',{exact:true}).waitFor();
  assert.equal(await publish(unavailable).isDisabled(),true);assert.equal(await previewFrame(unavailable).count(),0);
  assert.equal(publications.length,2);assert(accesses.some(r=>r.method==='HEAD'&&r.path===uri0));assert(accesses.some(r=>r.method==='GET'&&r.path===uri1));
  assert(accesses.every(r=>!r.bearer&&!r.query),'no bearer or query on actual protected document or HEAD');assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log(JSON.stringify({mode:'synthetic_fixture_only',productionCanvas:true,actualIframeRevisions:[0,1],explicitPublications:publications.length,immutableHistoricalBytes:true,otherSurfaceRetained:true,staleProjectGETClosedFrame:true,delayedTicketStayedClosed:true,viewerDenied:true,mobileNoOverflow:true,disabledHostHonest:true,noBearerPreviewRequests:true,externalRequests:0},null,2));
}finally{await browser?.close();await disabledWeb?.close();await disabledFixture?.close();await web?.close();await f.close();}
