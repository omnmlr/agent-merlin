/** Actual browser -> same-origin Core -> synthetic subprocess. No provider
 * credentials, network model calls, public deployment or real commands. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp,mkdir,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { CoreStore,createCoreServer,createFixtureAuthenticator } from '@merlin/server';
const tmp=await mkdtemp(join(tmpdir(),'merlin-managed-browser-'));
const workspaceRoot=join(tmp,'workspace'),stateDirectory=join(tmp,'private-state'),db=join(tmp,'core.sqlite'),tracePath=join(stateDirectory,'trace.jsonl');
await mkdir(workspaceRoot,{mode:0o700});
const owner='owner-fixture-'+randomUUID(),collab='collab-fixture-'+randomUUID();
const auth=createFixtureAuthenticator([{id:'fixture-owner',token:owner,canCreateProject:true},{id:'fixture-collaborator',token:collab}]);
let store=new CoreStore(db);
const project=store.createProject('Managed synthetic demonstration','fixture-owner');
store.setMember(project.id,'fixture-owner','fixture-collaborator','collaborator');
const config={mode:'fixture',stateDirectory,workers:[{projectId:project.id,workerId:'fixture-worker',workspaceRoot,
  command:process.execPath,args:[fileURLToPath(new URL('../../../packages/agent-adapters/test/fixtures/fake-codex.mjs',import.meta.url))],
  fixtureEnv:{FIXTURE_STATE_PATH:join(stateDirectory,'synthetic.json'),FIXTURE_TRACE_PATH:tracePath},
  requestTimeoutMs:3000,approvalTimeoutMs:120000}]};
let core,base,port,web,browser;
const prefix='/api/projects/'+project.id;
async function openCore(){
  core=createCoreServer({store,auth,managedAgents:config});core.server.listen(port??0,'127.0.0.1');await once(core.server,'listening');
  port=core.server.address().port;base='http://127.0.0.1:'+port;
}
async function request(path,body,token=owner){
  const r=await fetch(base+path,{headers:{authorization:'Bearer '+token,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});
  const data=await r.json();assert(r.ok,'Core rejected test request HTTP '+r.status+' '+JSON.stringify(data));return data;
}
const until=async(fn,label,ms=12000)=>{const start=Date.now();for(;;){if(await fn())return;if(Date.now()-start>ms)throw new Error('Timed out: '+label);await new Promise(res=>setTimeout(res,50));}};
const webPort=Number(process.env.MERLIN_MANAGED_BROWSER_PORT??4825),url='http://127.0.0.1:'+webPort;
let page,agentRoute;
const errors=[];
async function browserPage(token){
  const p=await browser.newPage({viewport:{width:1440,height:900}});
  p.setDefaultTimeout(15000);
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',r=>{const u=new URL(r.request().url());return u.origin===url||['data:','blob:','about:'].includes(u.protocol)?r.continue():r.abort();});
  await p.goto(url);
  await p.getByRole('button',{name:'Connection settings: Local fixture'}).click();
  await p.getByLabel('Local bearer token').fill(token);
  await p.getByRole('button',{name:'Connect to Core'}).click();
  await p.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();
  await p.getByRole('button',{name:'Show managed agents'}).click();
  return p;
}
const panel=()=>page.getByRole('complementary',{name:'Managed agents'});
const button=(label)=>panel().getByRole('button',{name:label,exact:true});
const state=()=>request(agentRoute).then(r=>r.agent);
const phase=async value=>{await until(async()=> (await state()).phase===value,'Core phase '+value);await until(async()=>(await panel().locator('.managed-status strong').innerText()).toLowerCase()===value,'visible phase '+value);};
const operate=async(label,prompt)=>{
  if(prompt!==undefined)await panel().getByLabel('Managed instruction').fill(prompt);
  await until(()=>button(label).isEnabled(),label+' enabled');
  await button(label).click();
};
const trace=async()=> (await readFile(tracePath,'utf8')).trim().split('\n').map(JSON.parse);
try {
  await openCore();
  await request(prefix+'/fixture/bootstrap-message',{});
  web=await preview({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,
    preview:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':{target:base,ws:true,changeOrigin:false}}}});
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
  page=await browserPage(owner);
  await operate('Open managed session');
  await panel().getByTestId('managed-session').waitFor();
  const sid=await panel().getByTestId('managed-session').innerText(),thread=await panel().getByTestId('managed-thread').innerText();
  agentRoute=prefix+'/agents/'+sid;
  await phase('idle');
  assert.equal((await state()).providerVerified,false);

  // Exact scope: a real selected simulator turn is passed to the actual
  // subprocess, but the raw direction is not shared in public events.
  await panel().getByRole('button',{name:'Close managed agents'}).click();
  await page.getByRole('textbox',{name:'Synthetic test message'}).fill('RESERVE CAMERA');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await page.getByRole('button',{name:'Inspect message RESERVE CAMERA',exact:true}).click();
  await page.getByRole('button',{name:'Show managed agents'}).click();
  await panel().getByText('r1',{exact:false}).first().waitFor();
  const instruction='Review the selected synthetic reservation';
  await operate('Start turn',instruction);
  await phase('completed');
  const publicEvents=(await request(prefix+'/events?after=0')).events;
  const intent=publicEvents.find(e=>e.type==='user.managed-intent'&&e.payload.selection);
  assert(intent);assert.equal(intent.payload.selection.surfaceRevision,1);assert.equal(intent.payload.selection.projectId,project.id);
  assert(!JSON.stringify(publicEvents).includes(instruction));
  const startInput=(await trace()).find(e=>e.method==='turn/start').params.input[0].text;
  assert(startInput.startsWith(instruction));assert(startInput.includes(JSON.stringify(intent.payload.selection)));
  await button('Clear managed selection').click();
  console.log('PASS exact selected revision handoff; raw prompt stays out of public event stream');

  await operate('Start turn','hold');await phase('running');
  const first=(await state()).activeTurnId;
  await operate('Queue after turn','queued synthetic follow-up');
  await panel().getByRole('heading',{name:'Queued submissions'}).waitFor();
  await operate('Cancel queued submission');
  await until(async()=>(await state()).queue.length===0,'queue cancellation');
  await operate('Steer active turn','finish');await phase('completed');
  assert.equal((await state()).lastTurnId,first);
  await operate('Start turn','hold');await phase('running');
  const second=(await state()).activeTurnId;
  assert.notEqual(first,second);
  await operate('Request interrupt');await phase('interrupted');
  assert.equal((await state()).lastTurnId,second);
  console.log('PASS actual start, steer, queue, cancellation and provider-confirmed interruption');

  // Delay browser POST after capturing its exact expectedTurnId. Another
  // owner client completes the old turn and starts a new one in Core.
  await operate('Start turn','hold');await phase('running');
  const oldTurn=(await state()).activeTurnId;
  let release, capturedResolve;
  const captured=new Promise(r=>capturedResolve=r),gate=new Promise(r=>release=r);
  const routeHandler=async route=>{const body=route.request().postDataJSON();capturedResolve(body);await gate;await route.continue();};
  await page.route('**/agents/*/steer',routeHandler);
  await operate('Steer active turn','wrong-turn direction');
  const body=await captured;assert.equal(body.expectedTurnId,oldTurn);
  await request(agentRoute+'/steer',{requestId:randomUUID(),expectedTurnId:oldTurn,prompt:'finish'});
  await until(async()=>(await state()).phase==='completed','old turn completed');
  await request(agentRoute+'/submit',{requestId:randomUUID(),prompt:'hold'});
  await until(async()=>(await state()).phase==='running','new turn running');
  const newTurn=(await state()).activeTurnId;
  assert.notEqual(newTurn,oldTurn);release();
  await panel().getByRole('alert').waitFor();
  assert.match(await panel().getByRole('alert').innerText(),/turn|Turn/);
  await page.unroute('**/agents/*/steer',routeHandler);
  assert.equal((await state()).activeTurnId,newTurn);
  assert(!(await trace()).some(e=>e.method==='turn/steer'&&e.params.input?.[0]?.text==='wrong-turn direction'));
  console.log('PASS stale-turn browser post refused before subprocess RPC');

  // Reopen the same DB and private fixture directory on the same port.
  // Loss of Core is NOT a terminal event; attachment must be explicit.
  await core.stop();store.close();core=null;store=new CoreStore(db);await openCore();
  await until(async()=>(await panel().locator('.managed-status strong').innerText()).toLowerCase().startsWith('detached · last phase '),'detached state shown after restart',20000);
  assert.equal(await panel().getByTestId('managed-session').innerText(),sid);
  assert.equal(await panel().getByTestId('managed-thread').innerText(),thread);
  assert.equal((await state()).activeTurnId,newTurn);
  assert.equal(await button('Start turn').count(),0);
  await operate('Reattach session');await phase('running');
  assert.equal((await state()).activeTurnId,newTurn);
  await operate('Steer active turn','finish');await phase('completed');
  console.log('PASS process restart, explicit reattach with same thread/session/turn and subsequent steering');

  // Owner-only approval and exact digest review. The fixture may use its
  // locally observed unique instruction; a clean browser has no such context.
  await operate('Start turn','approve');await phase('running');
  await panel().getByRole('button',{name:'Review approval · command'}).click();
  const review=panel().getByRole('region',{name:'Managed approval review'});
  await review.getByText('echo synthetic-approval',{exact:false}).waitFor();
  assert(await review.getByText('approve',{exact:true}).count());
  assert.match(await review.innerText(),/[a-f0-9]{64}/);
  await until(()=>button('Accept exact operation').isEnabled(),'matching fixture context');
  const fresh=await browserPage(owner);
  const freshPanel=fresh.getByRole('complementary',{name:'Managed agents'});
  await freshPanel.getByRole('button',{name:'Review approval · command'}).click();
  const freshReview=freshPanel.getByRole('region',{name:'Managed approval review'});
  await freshReview.getByText('Original instruction and selection cannot be uniquely recovered in this tab.').waitFor();
  assert.equal(await freshReview.getByRole('button',{name:'Accept exact operation'}).isEnabled(),false);
  const member=await browserPage(collab);
  await member.getByText('Read-only managed-agent controls.',{exact:false}).waitFor();
  assert.equal(await member.getByRole('button',{name:'Review approval · command'}).count(),0);
  await member.close();await fresh.close();
  await button('Accept exact operation').click();await phase('completed');
  // Independent Core audit must include the one-time reviewed decision.
  const audited=(await request(prefix+'/events?after=0')).events;
  assert(audited.some(e=>e.type==='agent.approval.decisionSent'&&e.payload.decision==='accept'));
  console.log('PASS scoped approval preview, clean-tab acceptance blocked, collaborator controls unavailable, one-time fixture decision');
  const cursorKey='merlin-core-cursor:'+project.id,sessionKey='merlin-managed-session:'+project.id;
  const memo=await page.evaluate(({cursorKey,sessionKey})=>({seq:Number(sessionStorage.getItem(cursorKey)),sid:sessionStorage.getItem(sessionKey)}),{cursorKey,sessionKey});
  assert(Number.isSafeInteger(memo.seq)&&memo.seq>0);assert.equal(memo.sid,sid);
  assert.equal(await page.evaluate(token=>JSON.stringify(sessionStorage).includes(token),owner),false);
  assert.equal(await page.evaluate(()=>JSON.stringify(sessionStorage).includes('echo synthetic-approval')),false);
  await page.setViewportSize({width:390,height:844});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const box=await panel().boundingBox();assert(box&&box.x>=0&&box.x+box.width<=390);
  await page.getByRole('button',{name:'Show managed agents'}).click();
  await page.reload();
  await page.getByRole('button',{name:'Connection settings: Local fixture'}).click();
  await page.getByLabel('Local bearer token').fill(owner);
  await page.getByRole('button',{name:'Connect to Core'}).click();
  await page.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();
  await page.getByRole('button',{name:'Show managed agents'}).click();
  await panel().getByTestId('managed-session').waitFor();
  assert.equal(await panel().getByTestId('managed-session').innerText(),sid);
  assert.equal(await panel().getByTestId('managed-thread').innerText(),thread);
  assert(await page.evaluate(({cursorKey,seq})=>Number(sessionStorage.getItem(cursorKey))>=seq,{cursorKey,seq:memo.seq}));
  assert.equal((await trace()).filter(e=>e.method==='thread/start').length,1);
  console.log('PASS opaque session/cursor across authenticated reload, mobile layout, no stored auth or command');
  assert.deepEqual(errors,[]);
  const screenshot=process.env.MERLIN_MANAGED_SCREENSHOT;
  if(screenshot)await page.screenshot({path:screenshot});
  console.log('PASS managed browser end-to-end');
}catch(e){
  if(page){const body=await page.locator('body').innerText().catch(()=>'');console.error('Visible UI:',body.slice(-4500).replaceAll(owner,'[redacted]').replaceAll(collab,'[redacted]'));}
  throw e;
}finally{
  await browser?.close();await web?.httpServer?.close();if(core){await core.stop();store.close();}
  await rm(tmp,{recursive:true,force:true});
}
