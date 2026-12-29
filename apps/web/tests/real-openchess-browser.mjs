/** Exercises exact owner-provided OpenChess module/source build bytes, not a mock page.
 * Browser only; fake microphone and synthetic call are explicitly isolated from real model proof. */
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {chromium} from 'playwright';
import {preview} from 'vite';
import {encodePcm16} from '@merlin/voice-runtime';
import {CoreStore,createCoreServer,createFixtureAuthenticator} from '@merlin/server';
import {resolveSponsorOperator} from '../../server/src/sponsor-operator.ts';
import {resolveApprovedProjectPreview} from '../../server/src/project-preview-operator.ts';
import {sponsorTenant} from '../../server/src/sponsor-state.ts';

async function port(){const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const a=s.address();assert(a&&typeof a==='object');await new Promise((yes,no)=>s.close(e=>e?no(e):yes()));return a.port;}
const bundleDir=process.env.MERLIN_REAL_OPENCHESS_APPROVED_DIR,manifestDigest=process.env.MERLIN_REAL_OPENCHESS_MANIFEST_SHA256;
assert(bundleDir&&manifestDigest,'Provide separately reviewed and pinned OpenChess offline bundle');
const manifest=JSON.parse(await readFile(join(bundleDir,'review-manifest.json'),'utf8'));
assert.equal(manifest.sourceCommit,'a2ac16cdd5b1d667d7ad832de436d5a59d1a4c38');
const root=await mkdtemp(join(tmpdir(),'merlin-openchess-browser-')),staging=await mkdtemp(join(tmpdir(),'merlin-openchess-private-')),fake=join(root,'tone-silence.wav');
await writeFile(fake,encodePcm16(Float32Array.from({length:16000*3},(_,i)=>i<16000*.9?.18*Math.sin(2*Math.PI*430*i/16000):0)));
const store=new CoreStore(':memory:'),owner='fixture-owner',token='private-owner-'+randomUUID(),project=store.createProject('OpenChess',owner);
const auth=createFixtureAuthenticator([{id:owner,token,canCreateProject:true}]);
const binding={projectId:project.id,tenantId:sponsorTenant(null,owner),ownerId:owner};
const webPort=await port(),origin='http://127.0.0.1:'+webPort;
const env={MERLIN_APPROVED_PREVIEW_DIR:bundleDir,MERLIN_APPROVED_PREVIEW_MANIFEST_SHA256:manifestDigest,MERLIN_APPROVED_PREVIEW_PROJECT_ID:project.id,MERLIN_APPROVED_PREVIEW_PROJECT_REVISION:String(project.revision),MERLIN_APPROVED_PREVIEW_CANVAS_ORIGIN:origin,MERLIN_APPROVED_PREVIEW_STAGING_ROOT:staging,CHROMIUM_PATH:process.env.CHROMIUM_PATH};
assert.throws(()=>resolveApprovedProjectPreview({...env,MERLIN_APPROVED_PREVIEW_MANIFEST_SHA256:'0'.repeat(64)},{store,auth}),/manifest digest mismatch/);
assert.throws(()=>resolveApprovedProjectPreview({...env,MERLIN_APPROVED_PREVIEW_PROJECT_REVISION:'999'},{store,auth}),/exact current project revision/);
const projectPreview=resolveApprovedProjectPreview(env,{store,auth});assert(projectPreview);
const sponsor=await resolveSponsorOperator({MERLIN_SPONSOR_MODE:'fixture',MERLIN_SPONSOR_CONFIG_JSON:JSON.stringify({version:1,projects:[{...binding,connectors:{deepgram:{operations:['transcribe-utterance','speak-reply'],limits:{maxOperations:20,maxBytes:1_000_000,maxRecords:0,maxAudioMs:30_000,maxSpeechChars:1200}}},callModel:{provider:'fixture'}}]})},{store,auth});
const core=createCoreServer({store,auth,sponsorHost:sponsor.host,projectPreview});
let browser,web;
try{
 core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const base='http://127.0.0.1:'+core.server.address().port;
 web=await preview({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,preview:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':{target:base,ws:true,changeOrigin:false},'/preview':{target:base,changeOrigin:false}}}});
 browser=await chromium.launch({headless:true,chromiumSandbox:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-audio-capture='+fake]});
 for(const mobile of [true,false]){
  const context=await browser.newContext({viewport:mobile?{width:390,height:760}:{width:1440,height:900},hasTouch:mobile,isMobile:mobile,permissions:['microphone'],serviceWorkers:'block'});
  const external=[],errors=[];
  await context.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin===origin||['data:','blob:','about:'].includes(u.protocol))return r.continue();external.push(u.origin);return r.abort();});
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin);
  await page.getByRole('button',{name:'Connection settings: Local fixture'}).click();
  await page.getByLabel('Local bearer token').fill(token);
  await page.getByRole('button',{name:'Connect to Core'}).click();
  await page.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();
  await page.getByRole('button',{name:'Open project',exact:true}).click();
  const frame=page.frameLocator('iframe[title="Owned project preview"]');
  await frame.getByRole('heading',{name:'Learn by doing.'}).waitFor();
  assert.equal(await frame.locator('.square').count(),64);
  assert.equal(await frame.locator('.square img').count(),4);
  assert.equal(await frame.locator('.square img').evaluateAll(imgs=>imgs.every(i=>i.complete&&i.naturalWidth>0)),true);
  assert.equal(await page.locator('iframe').evaluate(el=>el.contentDocument===null),true);
  const wrong=frame.getByRole('button',{name:'Nd2, move knight to d2'});
  await wrong.scrollIntoViewIfNeeded();
  if(mobile)await wrong.tap();else await wrong.click();
  await frame.locator('#feedback').getByText('On d2 the knight attacks neither g8 nor d7.',{exact:false}).waitFor();
  const feedback=frame.locator('#feedback');
  await feedback.scrollIntoViewIfNeeded();
  await page.waitForTimeout(160);
  const box=await feedback.boundingBox();assert(box);
  const cx=box.x+box.width/2,cy=box.y+box.height/2;
  const point=i=>({x:cx+20*Math.cos(i*2*Math.PI/24),y:cy+18*Math.sin(i*2*Math.PI/24)});
  const response=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/project-preview/focus'),{timeout:30000});
  if(mobile){const cdp=await context.newCDPSession(page);await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point(0)]});await page.waitForTimeout(450);for(let i=1;i<=24;i++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[point(i)]});await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();}
  else{await page.keyboard.down('Shift');await page.mouse.move(point(0).x,point(0).y);await page.mouse.down();for(let i=1;i<=24;i++)await page.mouse.move(point(i).x,point(i).y);await page.mouse.up();await page.keyboard.up('Shift');}
  const result=await response;assert.equal(result.status(),200,await result.text());const receipt=await result.json();
  assert.deepEqual(result.request().postDataJSON().replayClicks,['choice-d2']);
  const privateContext=core.projectPreview.verifyPrivateFocus(project.id,{id:owner,canCreateProject:true},receipt.privateFocus);
  assert.match(privateContext.properties.text,/On d2 the knight attacks neither g8 nor d7/);
  await page.getByRole('status',{name:'Verified project focus (read-only evidence)'}).waitFor();
  if(process.env.MERLIN_REAL_OPENCHESS_QA_SCREENSHOT_DIR)await page.screenshot({path:join(process.env.MERLIN_REAL_OPENCHESS_QA_SCREENSHOT_DIR,mobile?'openchess-focus-mobile.png':'openchess-focus-desktop.png')});
  if(mobile){
   await page.getByRole('button',{name:'Voice input',exact:true}).click();
   const call=page.getByRole('region',{name:'Voice conversation'});await call.getByRole('button',{name:'Start rehearsal'}).click();
   await call.locator('details').waitFor({timeout:20000});await call.locator('summary').click();
   await call.getByText(/received a selected object and a speech segment/).waitFor({timeout:20000});
   assert.equal(await call.getByRole('button',{name:'Save as shared requirement'}).count(),0);
   await call.getByRole('button',{name:'End call'}).click();
  }
  // Exercise actual local lesson rules and focus invalidation, not a copied message.
  const invalidate=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/project-preview/invalidate'),{timeout:10000});
  await frame.getByRole('button',{name:'Show a hint'}).click();
  assert.equal((await invalidate).status(),200);await frame.locator('#feedback').getByText(/Hint: A fork uses/).waitFor();
  assert.equal(core.projectPreview.verifyPrivateFocus(project.id,{id:owner,canCreateProject:true},receipt.privateFocus),null);
  await frame.getByRole('button',{name:'Try again'}).click();
  await frame.getByRole('button',{name:'Nf6+, move knight to f6'}).click();
  await frame.getByRole('button',{name:'Try a different position →'}).click();
  await frame.getByRole('heading',{name:'A different board.'}).waitFor();
  await frame.getByRole('button',{name:'Nc3+, move knight to c3'}).click();
  await frame.getByRole('button',{name:'See your practice record →'}).click();
  await frame.getByRole('heading',{name:'Your practice record.'}).waitFor();
  assert.equal(store.getView(project.id,owner).requirements.length,0);
  if(process.env.MERLIN_REAL_OPENCHESS_QA_SCREENSHOT_DIR)await page.screenshot({path:join(process.env.MERLIN_REAL_OPENCHESS_QA_SCREENSHOT_DIR,mobile?'openchess-mobile.png':'openchess-desktop.png')});
  await page.getByRole('button',{name:'Close project preview'}).click();
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);await context.close();
  console.log('PASS '+(mobile?'mobile touch':'desktop Shift-drag')+' on actual OpenChess: wrong move -> circle dynamic feedback -> independently replayed exact receipt -> hint + correct move + transfer + practice record; no external request');
 }
}finally{await browser?.close();await web?.httpServer?.close();await core.stop();store.close();await rm(root,{recursive:true,force:true});await rm(staging,{recursive:true,force:true});}

