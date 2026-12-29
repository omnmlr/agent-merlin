/** Real mobile workspace, reviewed owner-local HTML, direct touch circle over
 * a scrolled page, independent Chromium evidence and private voice context.
 * No live provider, arbitrary URL, source edit, or durable private focus. */
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {chromium} from 'playwright';
import {preview} from 'vite';
import {encodePcm16} from '@merlin/voice-runtime';
import {CoreStore,createCoreServer,createFixtureAuthenticator} from '@merlin/server';
import {resolveSponsorOperator} from '../../server/src/sponsor-operator.ts';
import {sponsorTenant} from '../../server/src/sponsor-state.ts';

async function port(){const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const a=s.address();assert(a&&typeof a==='object');await new Promise((yes,no)=>s.close(e=>e?no(e):yes()));return a.port;}
const root=await mkdtemp(join(tmpdir(),'merlin-owned-ui-')),fakeAudio=join(root,'tone-silence.wav');
const staging=await mkdtemp(join(tmpdir(),'merlin-owned-private-'));
await writeFile(fakeAudio,encodePcm16(Float32Array.from({length:16000*3},(_,i)=>i<16000*.9 ? .18*Math.sin(2*Math.PI*430*i/16000):0)));
const store=new CoreStore(':memory:'),owner='owned-ui-owner',token='private-owner-'+randomUUID(),project=store.createProject('Owned project workspace',owner);
const auth=createFixtureAuthenticator([{id:owner,token,canCreateProject:true}]);
const binding={projectId:project.id,tenantId:sponsorTenant(null,owner),ownerId:owner};
const assets=[
  {path:'/index.html',bytes:Buffer.from('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="site.css"></head><body><main aria-label="Opening practice"><button data-merlin-id="start">Start opening drill</button><button id="hint">Show hint</button><p id="msg">Hint hidden</p><footer>End of practice page<button data-merlin-id="review">Review tactic</button></footer></main><script src="site.js"></script></body></html>')},
  {path:'/site.css',bytes:Buffer.from('body{margin:0;font:16px system-ui}button{display:block;margin:20px;width:180px;height:44px;border-radius:8px}footer{margin-top:1000px;padding:20px}')},
  {path:'/site.js',bytes:Buffer.from("document.getElementById('hint').addEventListener('click',()=>document.getElementById('msg').textContent='Hint visible')")},
];
const env={MERLIN_SPONSOR_MODE:'fixture',MERLIN_SPONSOR_CONFIG_JSON:JSON.stringify({version:1,projects:[{...binding,connectors:{deepgram:{operations:['transcribe-utterance','speak-reply'],limits:{maxOperations:20,maxBytes:1_000_000,maxRecords:0,maxAudioMs:30_000,maxSpeechChars:1200}}},callModel:{provider:'fixture'}}]})};
const config=await resolveSponsorOperator(env,{store,auth});
const webPort=await port(),origin='http://127.0.0.1:'+webPort;
const core=createCoreServer({store,auth,sponsorHost:config.host,projectPreview:{ownerId:owner,canvasOrigin:origin,stagingRoot:staging,allowReviewedScripts:true,allowPointBridge:true,chromiumPath:process.env.CHROMIUM_PATH,
  approved:{projectId:project.id,surfaceId:'owned-site-preview',title:project.title,sourceCommit:'a'.repeat(40),entry:'/index.html',revision:1,projectRevision:project.revision,files:assets.map(f=>({path:f.path,sha256:createHash('sha256').update(f.bytes).digest('hex')}))},assets}});
let browser,web;
try{
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const base='http://127.0.0.1:'+core.server.address().port;
  web=await preview({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,preview:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':{target:base,ws:true,changeOrigin:false},'/preview':{target:base,changeOrigin:false}}}});
  browser=await chromium.launch({headless:true,chromiumSandbox:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-audio-capture='+fakeAudio]});
  const context=await browser.newContext({viewport:{width:390,height:760},hasTouch:true,isMobile:true,permissions:['microphone'],serviceWorkers:'block'});
  const external=[],errors=[];
  await context.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin===origin||['data:','blob:','about:'].includes(u.protocol))return r.continue();external.push(u.origin);return r.abort();});
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>assert(!r.url().includes(token)));
  await page.goto(origin);
  await page.getByRole('button',{name:'Connection settings: Local fixture'}).click();
  await page.getByLabel('Local bearer token').fill(token);
  await page.getByRole('button',{name:'Connect to Core'}).click();
  await page.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();
  await page.getByRole('button',{name:'Open project',exact:true}).click();
  const owned=page.frameLocator('iframe[title="Owned project preview"]');
  await owned.getByRole('button',{name:'Start opening drill'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Circle object',exact:true}).count(),0);
  assert.equal(await page.locator('iframe').evaluate(el=>el.contentDocument===null),true);
  // Real owned script and ordinary page scrolling are preserved.
  await owned.getByRole('button',{name:'Show hint'}).tap();
  await owned.getByText('Hint visible').waitFor();
  const frameBox=await page.locator('iframe[title="Owned project preview"]').boundingBox();assert(frameBox);
  const swipe=await context.newCDPSession(page),sx=frameBox.x+frameBox.width-30,sy=frameBox.y+frameBox.height-45;
  await swipe.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:sx,y:sy}]});
  for(let i=1;i<=10;i++)await swipe.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:sx,y:sy-i*18}]});
  await swipe.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await swipe.detach();
  await page.waitForTimeout(250);
  assert.ok(await owned.locator('body').evaluate(e=>e.ownerDocument.defaultView.scrollY>0),'native mobile swipe scrolls the actual owned page');
  const target=owned.getByRole('button',{name:'Review tactic'});await target.scrollIntoViewIfNeeded();
  assert.ok(await target.evaluate(e=>e.ownerDocument.defaultView.scrollY>0));
  const box=await target.boundingBox();assert(box);
  const cx=box.x+box.width/2,cy=box.y+box.height/2;
  const cdp=await context.newCDPSession(page),point=i=>({x:cx+20*Math.cos(i*2*Math.PI/20),y:cy+18*Math.sin(i*2*Math.PI/20)});
  const response=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/project-preview/focus'),{timeout:20000});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point(0)]});await page.waitForTimeout(450);
  for(let i=1;i<=20;i++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[point(i)]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();
  const verified=await response;assert.equal(verified.status(),200);
  const receipt=await verified.json();
  const focusChip=page.getByRole('status',{name:'Verified project focus (read-only evidence)'});
  await focusChip.getByText('Review tactic',{exact:true}).waitFor({timeout:10000});
  assert.equal(await page.getByRole('complementary',{name:'Selected object inspector'}).count(),0);
  assert.equal(core.projectPreview.verifyPrivateFocus(project.id,{id:owner,canCreateProject:true},receipt.privateFocus)?.properties.text,'Review tactic');
  assert(!await page.evaluate(t=>document.body.innerText.includes(t)||Object.values(localStorage).some(v=>v.includes(t)),receipt.privateFocus.token));
  // Real private call accepts the exact opaque focus handle for read-only
  // selected context; it cannot promote that private focus to a requirement.
  await page.getByRole('button',{name:'Voice input',exact:true}).click();
  const call=page.getByRole('region',{name:'Voice conversation'});
  await call.getByRole('button',{name:'Start rehearsal'}).click();
  await call.locator('details').waitFor({timeout:20000});await call.locator('summary').click();
  await call.getByText(/received a selected object and a speech segment/).waitFor({timeout:20000});
  assert.equal(await call.getByRole('button',{name:'Save as shared requirement'}).count(),0);
  assert.equal(store.getView(project.id,owner).requirements.length,0);
  // Scroll/ordinary interaction invalidates both visible focus and the
  // server's private context; a stale handle is unusable.
  const invalidated=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/project-preview/invalidate'),{timeout:10000});
  await owned.getByRole('button',{name:'Show hint'}).scrollIntoViewIfNeeded();
  assert.equal((await invalidated).status(),200);
  await focusChip.waitFor({state:'hidden'});
  assert.equal(core.projectPreview.verifyPrivateFocus(project.id,{id:owner,canCreateProject:true},receipt.privateFocus),null);
  await call.getByRole('button',{name:'End call'}).click();
  const closed=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/project-preview/close'),{timeout:10000});
  await page.getByRole('button',{name:'Close project preview'}).click();assert.equal((await closed).status(),200);
  await page.getByRole('region',{name:'Approved project preview'}).waitFor({state:'hidden'});
  // Same product entry point in a fresh desktop context. Real wheel input
  // scrolls the opaque reviewed page; Shift-drag must select an ordinary
  // semantic button without triggering its local click handler.
  const desktop=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
  await desktop.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin===origin||['data:','blob:','about:'].includes(u.protocol))return r.continue();external.push(u.origin);return r.abort();});
  const desk=await desktop.newPage();desk.on('pageerror',e=>errors.push(e.message));
  await desk.goto(origin);
  await desk.getByRole('button',{name:'Connection settings: Local fixture'}).click();
  await desk.getByLabel('Local bearer token').fill(token);
  await desk.getByRole('button',{name:'Connect to Core'}).click();
  await desk.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();
  await desk.getByRole('button',{name:'Open project',exact:true}).click();
  const df=desk.frameLocator('iframe[title="Owned project preview"]'),ordinary=df.getByRole('button',{name:'Show hint'});
  await ordinary.waitFor();
  const db=await desk.locator('iframe[title="Owned project preview"]').boundingBox();assert(db);
  await desk.mouse.move(db.x+db.width-35,db.y+db.height/2);await desk.mouse.wheel(0,500);await desk.waitForTimeout(250);
  assert.ok(await df.locator('body').evaluate(e=>e.ownerDocument.defaultView.scrollY>0),'desktop wheel scrolls actual page');
  await ordinary.scrollIntoViewIfNeeded();const ob=await ordinary.boundingBox();assert(ob);
  const dp=i=>({x:ob.x+ob.width/2+20*Math.cos(i*2*Math.PI/20),y:ob.y+ob.height/2+18*Math.sin(i*2*Math.PI/20)});
  const dresponse=desk.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/project-preview/focus'),{timeout:20000});
  await desk.keyboard.down('Shift');await desk.mouse.move(dp(0).x,dp(0).y);await desk.mouse.down();for(let i=1;i<=20;i++)await desk.mouse.move(dp(i).x,dp(i).y);await desk.mouse.up();await desk.keyboard.up('Shift');
  const dverified=await dresponse;assert.equal(dverified.status(),200);const dreceipt=await dverified.json();
  await desk.getByRole('status',{name:'Verified project focus (read-only evidence)'}).getByText('Show hint',{exact:true}).waitFor();
  assert.equal(await df.locator('#msg').innerText(),'Hint hidden','drawing did not click the app button');
  assert.equal(core.projectPreview.verifyPrivateFocus(project.id,{id:owner,canCreateProject:true},dreceipt.privateFocus)?.properties.text,'Show hint');
  const dclose=desk.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/project-preview/close'),{timeout:10000});
  await desk.getByRole('button',{name:'Close project preview'}).click();assert.equal((await dclose).status(),200);
  assert.equal(core.projectPreview.verifyPrivateFocus(project.id,{id:owner,canCreateProject:true},dreceipt.privateFocus),null);
  await desktop.close();
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log('PASS actual quiet mobile workspace -> owner-reviewed site -> direct scrolled circle -> independently verified private focus -> spoken contextual fixture turn -> invalidation, no synthetic correction authority');
}finally{await browser?.close();await web?.httpServer?.close();await core.stop();store.close();await rm(root,{recursive:true,force:true});await rm(staging,{recursive:true,force:true});}
