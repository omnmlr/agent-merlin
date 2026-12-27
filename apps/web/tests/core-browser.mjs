/**
 * Real Chromium + production Vite preview + authenticated loopback Core.
 * All data/credentials are disposable local fixtures; no remote providers.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { openLocalDemo } from '../../../scripts/local-demo.ts';

const port=Number(process.env.MERLIN_CORE_BROWSER_PORT||4813);
if(!Number.isSafeInteger(port)||port<1024||port>65535)throw new Error('Invalid local browser test port');
const url='http://127.0.0.1:'+port;
const output=process.env.MERLIN_SCREENSHOTS||'test-results';
await mkdir(output,{recursive:true});
const demo=await openLocalDemo();
let web,browser;
try{
  const client=demo.client();
  const project=await client.createProject('Studio reservation — synthetic fixture');
  const seeded=await demo.bootstrap(project.id);
  assert.equal(seeded.status,201);
  const surfaceId=seeded.body.surface.id;
  web=await preview({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,
    preview:{host:'127.0.0.1',port,strictPort:true,proxy:{'/api':{target:demo.base,ws:true,changeOrigin:false}}}});
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1});
  page.setDefaultTimeout(12000);
  const errors=[]; let tokenInUrl=false;
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(request.url().includes(demo.tokens.owner))tokenInUrl=true;});
  await page.route('**/*',route=>{
    const u=new URL(route.request().url());
    if(u.origin===url||['data:','blob:','about:'].includes(u.protocol))return route.continue();
    return route.abort();
  });
  async function connect(){
    await page.getByRole('button',{name:'Connection settings: Local fixture'}).waitFor();
    await page.getByRole('button',{name:'Connection settings: Local fixture'}).click();
    await page.getByLabel('Local bearer token').fill(demo.tokens.owner);
    await page.getByRole('button',{name:'Connect to Core'}).click();
    try{await page.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();}catch(error){console.error('Observed state:',(await page.locator('body').innerText()).slice(0,2000).replaceAll(demo.tokens.owner,'[redacted]'));throw error;}
    await page.getByText('Synthetic fixture',{exact:true}).waitFor();
  }
  await page.goto(url);
  await connect();

  const state=page.locator('.sim-states');
  const revision=page.locator('[data-surface="'+surfaceId+'"] .surface-revision');
  const send=async(message,expectedRevision)=>{
    await page.getByRole('textbox',{name:'Synthetic test message'}).fill(message);
    await page.getByRole('button',{name:'Send',exact:true}).click();
    await page.getByRole('button',{name:'Inspect message '+message,exact:true}).waitFor();
    await page.waitForFunction(({id,rev})=>document.querySelector('[data-surface="'+id+'"] .surface-revision')?.textContent==='r'+rev,{id:surfaceId,rev:expectedRevision});
  };
  await send('RESERVE CAMERA',1);
  await send('CANCEL',2);
  assert.match(await state.innerText(),/Actual reservation\s+camera/);
  assert.match(await state.innerText(),/Expected reservation\s+None/);
  const cancel=page.getByRole('button',{name:'Inspect message CANCEL',exact:true});
  assert.match(await cancel.innerText(),/Mismatch/);
  await send('STATUS',3);
  await send('RESERVE LIGHTING',4);
  assert.match(await page.getByRole('button',{name:'Inspect message RESERVE LIGHTING',exact:true}).innerText(),/Mismatch/);

  await cancel.click();
  const inspector=page.getByRole('complementary',{name:'Selected object inspector'});
  await inspector.waitFor();
  assert.match(await inspector.innerText(),/actualReservation\s+camera/);
  assert.match(await inspector.innerText(),/expectedReservation\s+null/);
  await page.screenshot({path:output+'/merlin-core-selected.png'});
  const correction='CANCEL must release the reserved equipment.';
  await page.getByRole('textbox',{name:'Direction for Merlin'}).fill(correction);
  await page.getByRole('button',{name:'Submit direction'}).click();
  await page.getByRole('button',{name:'Preserve feedback as requirement'}).click();
  await page.getByText('Direction only · not an executable check yet.').waitFor();
  await page.getByRole('button',{name:'Approve direction'}).click();
  await page.getByText('Direction approved; verification remains separate.').waitFor();
  const receipt=await client.getProject(project.id);
  assert.equal(receipt.requirements.length,1);
  assert.equal(receipt.requirements[0].status,'approved');
  assert.equal(receipt.requirements[0].spec.kind,'uncompiled-feedback');
  assert.ok(receipt.events.some(event=>event.type==='user.feedback'&&event.payload.text===correction));
  await page.getByRole('button',{name:'Close panel'}).click();
  await page.getByRole('button',{name:'Run checks'}).click();
  await page.getByText('Checks found a mismatch',{exact:true}).waitFor();
  assert.match(await page.locator('.test-report').innerText(),/Cancellation really releases reserved equipment/);
  await page.screenshot({path:output+'/merlin-core-regression.png'});
  const prior=await client.getProject(project.id);
  const s=prior.surfaces.find(surface=>surface.id===surfaceId);
  assert.equal(s.state.report.passed,false);
  assert.equal(s.state.report.checks.filter(check=>check.pass).length,4);

  // The API is the source of truth, not this browser's local storage. A
  // separately authenticated client commits a new revision; SSE renders it.
  await client.applyAction({id:randomUUID(),projectId:project.id,surfaceId,actionId:'fixture.reset',expectedRevision:s.revision,input:{}});
  await page.getByText('Send a message to test actual versus expected behavior.').waitFor();
  await page.waitForFunction(({id,rev})=>document.querySelector('[data-surface="'+id+'"] .surface-revision')?.textContent==='r'+rev,{id:surfaceId,rev:s.revision+1});
  assert.equal(await revision.innerText(),'r'+(s.revision+1));
  assert.equal(await page.evaluate(token=>JSON.stringify({...localStorage,...sessionStorage}).includes(token),demo.tokens.owner),false);

  // A fresh full page reload loses the memory-only bearer, so reauthenticate.
  await page.reload();
  await connect();
  await page.getByRole('button',{name:'Show requirements'}).click();
  await page.getByText(correction,{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Approve direction'}).count(),0);
  assert.equal(tokenInUrl,false);
  assert.deepEqual(errors,[]);
  console.log('PASS: actual Chromium + authenticated Core, shared message reducer, mismatch selection, persisted approved feedback, actual failing regression, remote SSE revision, reconnect, no token URL/storage or page errors');
}finally{
  if(browser)await browser.close();
  try{await demo.close();}finally{if(web){web.httpServer.closeAllConnections();await new Promise((resolve,reject)=>web.httpServer.close(error=>error?reject(error):resolve()));}}
}
