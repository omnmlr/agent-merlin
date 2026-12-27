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
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
  const errors=[];
  const newPage=async viewport=>{
    const p=await browser.newPage({viewport,deviceScaleFactor:1});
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
  await page.getByRole('heading',{name:'Room for an idea.'}).waitFor();
  await page.waitForFunction(()=>document.querySelector('.merlin-background')?.dataset.renderer==='canvas');
  await page.waitForFunction(()=>document.querySelector('.presence-caption strong')?.textContent==='Standing by');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('.workspace')).backgroundColor),'rgb(0, 0, 0)');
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
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.waitForFunction(()=>document.querySelector('.merlin-background')?.dataset.motion==='reduced');
  const still=await page.evaluate(()=>document.querySelector('.merlin-background canvas').toDataURL());
  await page.mouse.move(box.x+750,box.y+350);await pause(350);
  assert.equal(await page.evaluate(()=>document.querySelector('.merlin-background canvas').toDataURL()),still);
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('.orb-filament')).animationName),'none');
  await page.emulateMedia({reducedMotion:'no-preference'});await page.mouse.move(2,12);await pause(600);
  await page.screenshot({path:join(out,'merlin-01-nocturne-idle.png')});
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
    await page.getByRole('button',{name:'Show managed agents'}).click();
    const panel=page.getByRole('complementary',{name:'Managed agents'});
    await panel.getByRole('button',{name:'Open managed session'}).click();
    await panel.getByTestId('managed-session').waitFor();
    await panel.getByLabel('Managed instruction').fill('approve\nReview the selected synthetic cancellation discrepancy.');
    await panel.getByRole('button',{name:'Start turn',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.presence-caption strong')?.textContent==='Approval pending');
    await panel.getByRole('button',{name:'Review approval · command'}).waitFor();
    const active=(await request(prefix+'/agents')).agents[0];assert.equal(active.phase,'running');assert.equal(active.mode,'fixture');
    await pause(450);
    await page.screenshot({path:join(out,'merlin-03-nocturne-managed.png')});
    await pause(600);
    await panel.getByRole('button',{name:'Review approval · command'}).click();
    const review=panel.getByRole('region',{name:'Managed approval review'});
    await review.getByText('echo synthetic-approval',{exact:false}).waitFor();
    assert(await review.getByText('Review the selected synthetic cancellation discrepancy.',{exact:false}).count());
    await pause(450);
    await page.screenshot({path:join(out,'merlin-04-nocturne-approval.png')});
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

  const website=await newPage({width:1600,height:1000});
  await website.goto(url+'?fixture=1');
  await website.getByRole('button',{name:'Connection settings: Local fixture'}).waitFor();
  const cta=website.frameLocator('iframe[title="Website preview — isolated preview"]').getByRole('button',{name:'Explore collection'});
  await cta.click();
  const inspector=website.getByRole('complementary',{name:'Selected object inspector'});
  await inspector.waitFor();
  await pause(500);
  const previewBox=await website.locator('[data-surface="forme-preview"]').boundingBox(),inspectBox=await inspector.boundingBox();
  assert(previewBox&&inspectBox&&previewBox.x+previewBox.width<=inspectBox.x+2,'context drawer does not cover focal desktop website');
  await website.screenshot({path:join(out,'merlin-02-nocturne-selection.png')});
  await website.close();

  const phone=await newPage({width:390,height:844});
  await phone.goto(url+'?fixture=1');
  await phone.getByRole('button',{name:'Connection settings: Local fixture'}).waitFor();
  await phone.frameLocator('iframe[title="Website preview — isolated preview"]').getByRole('button',{name:'Explore collection'}).click();
  const sheet=phone.getByRole('complementary',{name:'Selected object inspector'});
  await sheet.waitFor();await pause(450);
  assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  const mobileBox=await sheet.boundingBox(),composeBox=await phone.locator('.composer').boundingBox();
  assert(mobileBox&&composeBox&&mobileBox.x>=0&&mobileBox.x+mobileBox.width<=390&&mobileBox.y+mobileBox.height<=composeBox.y+3);
  await phone.screenshot({path:join(out,'merlin-05-nocturne-mobile.png')});
  assert.deepEqual(errors,[]);
  console.log('PASS actual focal desktop canvas, contextual mobile sheet, no overflow or browser errors');
}finally{
  await browser?.close();await web?.httpServer?.close();await core.stop();store.close();await rm(tmp,{recursive:true,force:true});
}
