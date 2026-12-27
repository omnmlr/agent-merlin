/** Actual production Aurora + Core + real local registered synthetic output
 * + isolated evidence Chromium. No arbitrary URL/selector, model, provider,
 * fake capture or forged measurement. */
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {preview} from 'vite';
import {chromium} from 'playwright';
import {CoreStore,createCoreServer,createFixtureAuthenticator} from '@merlin/server';
import {workspaceAction,sessionCoordinates} from './fixtures/aurora-ui.mjs';
const port=Number(process.env.MERLIN_EVIDENCE_UI_PORT||4974),origin='http://127.0.0.1:'+port;
const dir=await mkdtemp(join(tmpdir(),'merlin-evidence-ui-')),workspaceRoot=join(dir,'workspace'),stateDirectory=join(dir,'state');
await mkdir(workspaceRoot,{mode:0o700});
const owner='fixture-owner',viewerId='fixture-viewer',token='evidence-fixture-'+randomUUID(),viewerToken='evidence-viewer-'+randomUUID();
let downgraded=false;
const authBase=createFixtureAuthenticator([{id:owner,token,canCreateProject:true},{id:viewerId,token:viewerToken}]);
const auth={...authBase,async authenticate(headers){const p=await authBase.authenticate(headers);return p&&p.id===owner&&downgraded?{...p,roleCeiling:'viewer'}:p;}};
const store=new CoreStore(join(dir,'db.sqlite')),project=store.createProject('Measured synthetic fixture',owner),other=store.createProject('Other empty workspace',owner);
store.setMember(project.id,owner,viewerId,'viewer');const digest=v=>createHash('sha256').update(v).digest('hex');
// Reviewed deterministic pages only. Core evidence host executes no worker
// scripts after publication, only actual static HTML isolated measurements.
const html=(w,tray,semantic=true,last='')=>`<!doctype html><html><head><style>body{margin:0;font-family:system-ui,sans-serif;background:#f4f0e5;color:#283521}section{padding:24px}button{display:block;width:${w}px;height:32px;background:#284c37;border:0;color:white;border-radius:5px}aside{width:${tray}px;height:24px;margin-top:8px;background:#d9e2cd}</style></head><body><section aria-label="Purchase"><h1>Studio purchase</h1><button ${semantic?'data-merlin-id="buy"':''}>Buy</button><aside data-merlin-id="sidebar">Summary</aside><p>Registered synthetic geometry fixture ${last}</p></section></body></html>`;
const outputs=[html(130,200),html(160,200),html(160,180),html(160,200,false),html(160,200,true,'final')];
const fake=fileURLToPath(new URL('../../../packages/agent-adapters/test/fixtures/fake-codex.mjs',import.meta.url)),marker='writeFileSync(join(process.cwd(),"preview.html"), "<!doctype html><title>Synthetic preview</title><button>Fixture only</button>");';
const original=await readFile(fake,'utf8');assert.equal(original.split(marker).length,2);
const worker=join(dir,'evidence-fixture.mjs');await writeFile(worker,original.replace(marker,'writeFileSync(join(process.cwd(),"preview.html"), '+JSON.stringify(outputs)+'[Number(turn.id.split("-").at(-1))-1] ?? '+JSON.stringify(outputs[0])+');'),{mode:0o600});
const core=createCoreServer({store,auth,managedAgents:{mode:'fixture',stateDirectory,workers:[{projectId:project.id,workerId:'fixture-worker',workspaceRoot,command:process.execPath,args:[worker],fixtureEnv:{FIXTURE_STATE_PATH:join(stateDirectory,'provider.json'),FIXTURE_TRACE_PATH:join(stateDirectory,'trace.jsonl')},requestTimeoutMs:2500,approvalTimeoutMs:5000}]},previewHost:{stagingRoot:join(dir,'staging'),canvasOrigin:origin},intentEvidence:{mode:'fixture',...(process.env.CHROMIUM_PATH?{chromiumPath:process.env.CHROMIUM_PATH}:{}),projects:[{projectId:project.id,ownerId:owner,workerId:'fixture-worker',viewport:{width:768,height:480},approvedHtmlSha256:outputs.map(digest),semanticTargets:[{semanticId:'buy',objectId:'cta'},{semanticId:'sidebar',objectId:'tray',protect:['width']}]}]}});
let web,browser,page;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,label,ms=30000)=>{const deadline=Date.now()+ms;while(!await fn()){if(Date.now()>deadline)throw Error('Timed out '+label);await pause(50);}};
const wires=[],errors=[],external=[];let base;
try{
 core.server.listen(0,'127.0.0.1');await once(core.server,'listening');base='http://127.0.0.1:'+core.server.address().port;
 const prefix='/api/projects/'+project.id,ep=prefix+'/intents';
 async function request(path,body,authToken=token){const r=await fetch(base+path,{headers:{Authorization:'Bearer '+authToken,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});return {status:r.status,data:await r.json()};}
 web=await preview({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,preview:{host:'127.0.0.1',port,strictPort:true,proxy:{'/api':{target:base,ws:true,changeOrigin:false},'/preview':{target:base,changeOrigin:false}}}});
 browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
 async function newPage(viewport={width:1440,height:900}){const p=await browser.newPage({viewport});p.setDefaultTimeout(30000);p.on('pageerror',e=>errors.push(e.message));await p.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin!==origin&&!['data:','blob:','about:'].includes(u.protocol)){external.push(u.origin);return r.abort();}if(u.pathname.includes('/intents'))wires.push({path:u.pathname,method:r.request().method(),body:r.request().postDataJSON()});return r.continue();});return p;}
 async function connect(p,t){await p.goto(origin);await p.getByRole('button',{name:'Connection settings: Local fixture'}).click();await p.getByLabel('Local bearer token').fill(t);await p.getByRole('button',{name:'Connect to Core'}).click();await p.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();}
 async function choose(p,title){if(await p.locator('.project-name').innerText()===title)return;await p.locator('.project-button').click();await p.getByRole('menuitem',{name:title,exact:true}).click();await p.waitForFunction(t=>document.querySelector('.project-name')?.textContent===t,title);await p.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();}
 const agents=p=>p.locator('aside[aria-label="Managed agents"]:visible'),panel=p=>p.getByRole('complementary',{name:'Measured evidence',exact:true}),evidence=p=>p.getByRole('button',{name:'Review measured evidence',exact:true}),btn=(p,name)=>panel(p).getByRole('button',{name,exact:true});
 const posts=(suffix)=>wires.filter(w=>w.method==='POST'&&w.path.endsWith(suffix));
 let sid;
 async function publish(p,revision){
   if(await panel(p).isVisible())await btn(p,'Close measured evidence').click();
   await workspaceAction(p,'Show managed agents');const box=agents(p);
   if(!sid){await box.getByRole('button',{name:'Open managed session'}).click();await sessionCoordinates(box);sid=await box.getByTestId('managed-session').innerText();}
   const previous=(await request(prefix+'/agents/'+sid)).data.agent.lastTurnId;
   await box.getByLabel('Managed instruction').fill('Build registered synthetic candidate '+revision);const start=box.getByRole('button',{name:'Start turn',exact:true});await until(()=>start.isEnabled(),'worker start');await start.click();
   await until(async()=>{const s=(await request(prefix+'/agents/'+sid)).data.agent;return s.phase==='completed'&&s.lastTurnId&&s.lastTurnId!==previous;},'new actual completed turn');
   const publish=box.getByRole('button',{name:'Publish completed preview',exact:true});await until(()=>publish.isEnabled(),'actual completed candidate');await publish.click();
   await p.locator('[data-surface="workspace-preview"] iframe[title="Managed worker preview · r'+revision+'"]').waitFor();assert.equal(await box.count(),1);assert.equal(await p.locator('button[aria-label="Close managed agents"]:visible').count(),1);await box.getByRole('button',{name:'Close managed agents',exact:true}).click();
   await evidence(p).waitFor();await evidence(p).click();await panel(p).waitFor();
   const visibleProject=(await request(prefix)).data.project.revision;await panel(p).getByText(new RegExp('Project r'+visibleProject+' · registered')).waitFor();
 }
 async function capture(p){await panel(p).getByLabel('Registered evidence target').selectOption('buy');await btn(p,'Capture selected object').click();await panel(p).getByRole('region',{name:'Measured capture'}).waitFor();}
 async function compile(p,t){await panel(p).getByLabel('Measured correction').fill(t);await btn(p,'Compile captured correction').click();await panel(p).getByRole('region',{name:'Compiled correction'}).waitFor();}
 async function approve(p){await until(()=>btn(p,'Approve exact requirement').isEnabled(),'exact owner approval');await btn(p,'Approve exact requirement').click();await panel(p).getByRole('region',{name:'Approved measured plan'}).waitFor();}
 async function verify(p,status){await until(()=>btn(p,'Verify current preview').isEnabled(),'explicit verification available');const before=posts('/verify').length;await btn(p,'Verify current preview').click();await until(()=>posts('/verify').length>before,'verify POST');const result=panel(p).getByRole('region',{name:'Measured verification result'});await result.getByRole('heading',{name:status,exact:true}).waitFor();return result;}
 page=await newPage();await connect(page,token);await choose(page,project.title);await publish(page,0);
 assert.equal(posts('/capture').length,0);assert.equal(posts('/verify').length,0);
 // Clarification is explicitly selected, never auto-answered or auto-approved.
 await capture(page);assert(await panel(page).getByText('130',{exact:true}).count()>0);await compile(page,'Make it wider');
 await panel(page).getByRole('heading',{name:'Clarification needed'}).waitFor();assert(await btn(page,'Confirm exact clarification').isDisabled());assert.equal(posts('/answer').length,0);
 const option=panel(page).getByRole('group',{name:'Clarification choices'}).getByRole('button').first();await option.click();assert.equal(posts('/answer').length,0);await btn(page,'Confirm exact clarification').click();await panel(page).getByText('Proposed · not approved',{exact:true}).waitFor();assert.equal(posts('/approve').length,0);
 await btn(page,'New capture').click();await capture(page);await compile(page,'Set width to 160px');await panel(page).getByText('Proposed · not approved',{exact:true}).waitFor();assert.equal(posts('/approve').length,0);
 const beforeApproval=(await request(prefix)).data.requirements.find(r=>r.spec?.correction?.text==='Set width to 160px');assert.equal(beforeApproval.status,'proposed');
 await approve(page);assert.equal(posts('/approve').length,1);assert.equal(posts('/verify').length,0);
 const baseline=await verify(page,'Failed');assert(await baseline.getByText('130',{exact:true}).count()>=1);
 const firstReport=(await request(prefix+'/events?after=0')).data.events.filter(e=>e.type==='intent.verificationRecorded').at(-1);assert.equal(firstReport.payload.status,'failed');
 await publish(page,1);assert(await panel(page).getByText('Historical candidate · r0',{exact:true}).isVisible());const fixed=await verify(page,'Passed');assert(await fixed.getByText('160',{exact:true}).count()>=1);assert(await fixed.getByText('200',{exact:true}).count()>=1);
 await publish(page,2);const regressed=await verify(page,'Failed');assert(await regressed.getByText('180',{exact:true}).count()>=1);assert(await regressed.getByText('Preserve',{exact:true}).count()>=1);
 await publish(page,3);await verify(page,'Blocked · missing or invalid evidence');
 // Restore immutable historical report through owner UI, not a public summary.
 await panel(page).getByText('Retained evidence and plans',{exact:true}).click();await panel(page).getByLabel('Previous verification').selectOption(firstReport.payload.verificationId);await btn(page,'Load retained report').click();await panel(page).getByText('Historical candidate · r0',{exact:true}).waitFor();
 await publish(page,4);await btn(page,'New capture').click();await capture(page);await compile(page,'Make it cleaner');await panel(page).getByText('Proposed · not approved',{exact:true}).waitFor();await approve(page);const subjective=await verify(page,'Owner review required');assert(await subjective.getByText('Preferences requiring human judgment',{exact:true}).isVisible());
 assert.equal(posts('/review').length,0);await btn(page,'Reject subjective review').click();await subjective.getByRole('heading',{name:'Failed',exact:true}).waitFor();assert(await subjective.getByText('The owner rejected the subjective result.',{exact:true}).isVisible());
 const second=await verify(page,'Owner review required');assert(await second.getByRole('button',{name:'Approve subjective review'}).isEnabled());await btn(page,'Approve subjective review').click();await second.getByRole('heading',{name:'Passed',exact:true}).waitFor();assert(await second.getByText(/exact separate owner review/).isVisible());
 // A new project hides history and closes private evidence. Reopening uses
 // explicit retained receipt fetch rather than client-cached proof.
 await choose(page,other.title);assert.equal(await panel(page).count(),0);assert.equal(await evidence(page).count(),0);
 await choose(page,project.title);await evidence(page).click();await panel(page).waitFor();assert.equal(await panel(page).getByRole('region',{name:'Measured capture'}).count(),0);
 const ownerPosts=wires.filter(w=>w.method==='POST').length;
 const viewer=await newPage({width:390,height:844});await connect(viewer,viewerToken);await choose(viewer,project.title);await viewer.getByText('Preview access closed',{exact:true}).waitFor();assert.equal(await evidence(viewer).count(),0);assert.equal(await panel(viewer).count(),0);assert.equal(wires.filter(w=>w.method==='POST').length,ownerPosts);
 // No evidence API probe in the standalone local canvas, even with the
 // actual Core process listening elsewhere on this origin.
 const local=await newPage();const readCount=wires.length;await local.goto(origin+'?fixture=1');await local.getByRole('button',{name:'Connection settings: Local fixture'}).waitFor();await local.frameLocator('iframe').getByRole('button',{name:'Explore collection'}).waitFor();assert.equal(await evidence(local).count(),0);assert.equal(wires.length,readCount);
 // All true verification receipts came from the exact measured fixture.
 const summaries=(await request(prefix+'/events?after=0')).data.events;
 assert(!summaries.some(e=>['intent.observed','intent.corrected','intent.verified'].includes(e.type)));
 assert(!JSON.stringify(summaries.filter(e=>e.type.startsWith('intent.'))).includes('checks'));
 assert.equal(posts('/capture').length,3);assert.equal(posts('/answer').length,1);assert.equal(posts('/approve').length,2);assert.equal(posts('/review').length,2);assert.equal(posts('/verify').length,6);
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 console.log(JSON.stringify({mode:'synthetic_fixture',actualOwnerUI:true,explicitCaptureCorrectionClarificationApproval:true,baselineFailure:true,fixedPass:true,protectedRegressionFailure:true,missingEvidenceBlocked:true,subjectiveRejectedAndApproved:true,historicalRestore:true,viewerDenied:true,scopeSwitchCleared:true,standaloneNoEvidenceRequests:true,externalRequests:0},null,2));
}catch(error){if(page){console.error('Visible panels',await page.locator('aside:visible').evaluateAll(a=>a.map(e=>({label:e.getAttribute('aria-label'),cls:e.className,buttons:e.querySelectorAll('button').length}))).catch(()=>[]));await page.screenshot({path:'/tmp/merlin-evidence-ui-failed.png'}).catch(()=>{});}throw error;}finally{await browser?.close();await web?.close();await core.stop();store.close();await rm(dir,{recursive:true,force:true});}
