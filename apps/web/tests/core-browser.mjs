import {workspaceAction,expandComposer,sessionCoordinates,reviewCoordinates} from './fixtures/aurora-ui.mjs';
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
  await demo.addMember(project.id,'fixture-collaborator','collaborator');
  const collaborator=demo.client(demo.tokens.collaborator);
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

  // A collaborator tries to publish fake visible state using a user event.
  // Core must reject it, and the owner must retain the actual canonical view.
  const initial=await client.getProject(project.id);
  const forgedSurface={...initial.surfaces[0],revision:999,title:'Forged visible surface',state:{actualReservation:'forged',expectedReservation:null}};
  const forgedRequirement={id:'forged-req',projectId:project.id,title:'Forged approved requirement',status:'approved',evidenceIds:['forged'],spec:{}};
  for(const payload of [{surface:forgedSurface},{requirement:forgedRequirement}]){
    await assert.rejects(collaborator.appendEvent(project.id,'user.direction',{text:'Forged user state',...payload}),error=>error.status===400&&error.code==='reserved_event_payload');
  }
  assert.deepEqual(await client.getProject(project.id),initial);
  // An ordinary noncanonical adapter event can carry arbitrary descriptive
  // state. This reaches the browser via actual SSE; it must not mutate the UI.
  demo.store.appendInternalEvent(project.id,'agent','agent.progress',{
    message:'Noncanonical fixture payload delivered',surface:forgedSurface,requirement:forgedRequirement,
  });
  await workspaceAction(page,'Show activity');
  await page.getByText('Noncanonical fixture payload delivered',{exact:true}).waitFor();
  assert.equal(await revision.innerText(),'r0');
  assert.equal(await page.getByText('Forged visible surface',{exact:true}).count(),0);
  await page.getByRole('button',{name:'Close panel'}).click();
  await workspaceAction(page,'Show requirements');
  await page.getByText('No preserved requirements yet.',{exact:false}).waitFor();
  assert.equal(await page.getByText('Forged approved requirement',{exact:true}).count(),0);
  await page.getByRole('button',{name:'Close panel'}).click();
  const afterHostile=await client.getProject(project.id);
  assert.deepEqual(afterHostile.surfaces,initial.surfaces);
  assert.deepEqual(afterHostile.requirements,initial.requirements);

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

  // Hold A's actual successful feedback receipt after it commits in Core,
  // select B while it is in flight, then deliver the delayed response. The
  // event remains historical A evidence; B cannot preserve it.
  const lateCorrection='Race fixture correction for CANCEL only.';
  const eventUrl=url+'/api/projects/'+project.id+'/events';
  let didCommit,releaseReceipt;
  const committed=new Promise(resolve=>{didCommit=resolve;});
  const gate=new Promise(resolve=>{releaseReceipt=resolve;});
  function isDelayed(request){
    return request.method()==='POST'&&request.url()===eventUrl&&request.postDataJSON()?.payload?.text===lateCorrection;
  }
  const delayHandler=async route=>{
    if(!isDelayed(route.request()))return route.fallback();
    const response=await route.fetch();
    didCommit(response.status());
    await gate;
    await route.fulfill({response});
  };
  await page.route(eventUrl,delayHandler);
  const inspector=page.getByRole('complementary',{name:'Selected object inspector'});
  try{
    await cancel.click();
    await inspector.waitFor();
    await expandComposer(page);await page.getByRole('textbox',{name:'Direction for Merlin'}).fill(lateCorrection);
    await page.getByRole('button',{name:'Submit direction'}).click();
    const status=await Promise.race([committed,new Promise(resolve=>setTimeout(()=>resolve('timeout'),10000))]);
    assert.equal(status,201);
    await page.getByRole('button',{name:'Inspect message STATUS',exact:true}).click();
    await page.getByText('STATUS',{exact:true}).first().waitFor();
    assert.match(await inspector.innerText(),/input\s+STATUS/);
    const delivered=page.waitForResponse(response=>isDelayed(response.request()));
    releaseReceipt();await delivered;
    await page.waitForFunction(()=>document.querySelector('.send-button')?.disabled===false);
    assert.equal(await page.getByRole('button',{name:'Preserve feedback as requirement'}).count(),0);
    assert.match(await inspector.innerText(),/input\s+STATUS/);
    const history=await client.getProject(project.id);
    const lateEvent=history.events.find(event=>event.type==='user.feedback'&&event.payload.text===lateCorrection);
    assert.ok(lateEvent);
    assert.equal(lateEvent.payload.selection.properties.input,'CANCEL');
    assert.deepEqual(history.requirements,[]);
  }finally{
    releaseReceipt();
    await page.unroute(eventUrl,delayHandler);
  }

  await cancel.click();
  await inspector.waitFor();
  assert.match(await inspector.innerText(),/actualReservation\s+camera/);
  assert.match(await inspector.innerText(),/expectedReservation\s+null/);
  await page.screenshot({path:output+'/merlin-core-selected.png'});
  const correction='CANCEL must release the reserved equipment.';
  await expandComposer(page);await page.getByRole('textbox',{name:'Direction for Merlin'}).fill(correction);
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
  await workspaceAction(page,'Show requirements');
  await page.getByText(correction,{exact:true}).waitFor();
  await page.getByText('Historical object · r4 · not current verification',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Approve direction'}).count(),0);
  assert.equal(tokenInUrl,false);
  assert.deepEqual(errors,[]);
  console.log('PASS: actual Chromium + authenticated Core, rejected collaborator state forgery, ignored noncanonical streamed state, delayed feedback isolation, shared reducer, persisted exact feedback, historical requirement, failing regression, SSE revision, reconnect, no token URL/storage or page errors');
}finally{
  if(browser)await browser.close();
  try{await demo.close();}finally{if(web){web.httpServer.closeAllConnections();await new Promise((resolve,reject)=>web.httpServer.close(error=>error?reject(error):resolve()));}}
}
