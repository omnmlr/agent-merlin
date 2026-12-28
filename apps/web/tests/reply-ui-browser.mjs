/** Actual production app + actual authenticated resolver-produced Core fixture.
 * Silent PCM only; no model, live Deepgram, fabricated result or audio fallback. */
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {preview} from 'vite';
import {CoreStore} from '../../server/src/store.ts';
import {createCoreServer} from '../../server/src/server.ts';
import {createFixtureAuthenticator} from '../../server/src/auth.ts';
import {resolveSponsorOperator} from '../../server/src/sponsor-operator.ts';
import {sponsorTenant} from '../../server/src/sponsor-state.ts';
import {expandComposer} from './fixtures/aurora-ui.mjs';
const temp=await mkdtemp(join(tmpdir(),'merlin-reply-ui-')),owner='fixture-owner',viewer='fixture-viewer',token='reply-fixture-'+randomUUID(),viewToken='reply-viewer-'+randomUUID();
const store=new CoreStore(join(temp,'db.sqlite')),project=store.createProject('Reply fixture workspace',owner),denial=store.createProject('Scope review workspace',owner),capture=store.createProject('Capture only workspace',owner);
store.setMember(project.id,owner,viewer,'viewer');
const authBase=createFixtureAuthenticator([{id:owner,token,canCreateProject:true},{id:viewer,token:viewToken}]);let downgraded=false;
const auth={...authBase,async authenticate(headers){const p=await authBase.authenticate(headers);return p&&p.id===owner&&downgraded?{...p,roleCeiling:'viewer'}:p;}};
const tenantId=sponsorTenant(null,owner),binding=p=>({projectId:p.id,ownerId:owner,tenantId});
const limits={maxOperations:2,maxBytes:64000,maxRecords:0,maxAudioMs:0,maxSpeechChars:160};
const operator=await resolveSponsorOperator({MERLIN_SPONSOR_MODE:'fixture',MERLIN_SPONSOR_CONFIG_JSON:JSON.stringify({version:1,projects:[{...binding(project),caps:{speechChars:80},connectors:{deepgram:{operations:['speak-reply'],limits}}},{...binding(denial),caps:{speechChars:80},connectors:{deepgram:{operations:['speak-reply'],limits}}},{...binding(capture),connectors:{deepgram:{operations:['transcribe-utterance'],limits:{...limits,maxAudioMs:3000}}}}]})},{store,auth});
assert.equal(operator.summary.providerQualification,'synthetic-only');assert.equal(operator.summary.liveDispatchEnabled,false);assert.equal(operator.host.mode,'fixture');assert.equal(operator.host.projects[0].connectors.deepgram.gateway.transportKind(),'injected');
const core=createCoreServer({store,auth,sponsorHost:operator.host});let web,browser,base,page;
const port=Number(process.env.MERLIN_REPLY_UI_PORT||4978),origin='http://127.0.0.1:'+port,wire=[],external=[],errors=[];let loseNext=false,lostStatus;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,what)=>{const stop=Date.now()+20000;while(!await fn()){if(Date.now()>stop)throw Error('Timed out '+what);await pause(40);}};
const originalFetch=globalThis.fetch;const screenshots=process.env.MERLIN_REPLY_UI_SCREENSHOTS;if(screenshots)await mkdir(screenshots,{recursive:true});
try{
 core.server.listen(0,'127.0.0.1');await once(core.server,'listening');base='http://127.0.0.1:'+core.server.address().port;
 const prefix=p=>'/api/projects/'+p.id+'/sponsors';
 globalThis.fetch=(input,init)=>{const u=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);if(u.origin!==base){external.push(u.origin);throw Error('No external transport');}return originalFetch(input,init);};
 async function capability(p){const r=await fetch(base+prefix(p)+'/voice/replies/capability',{headers:{Authorization:'Bearer '+token}});return {status:r.status,data:await r.json()};}
 web=await preview({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,preview:{host:'127.0.0.1',port,strictPort:true,proxy:{'/api':{target:base,ws:true,changeOrigin:false}}}});
 browser=await chromium.launch({headless:true,chromiumSandbox:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--autoplay-policy=user-gesture-required']});
 async function newPage(viewport={width:1440,height:900}){
   const p=await browser.newPage({viewport});p.setDefaultTimeout(20000);p.on('pageerror',e=>errors.push(e.message));
   await p.addInitScript(()=>{const playback=[];Object.defineProperty(window,'replyMedia',{value:()=>playback.slice()});const create=document.createElement.bind(document);document.createElement=function(name,...args){const el=create(name,...args);if(name==='audio'){el.addEventListener('playing',()=>playback.push({kind:'playing',duration:el.duration}));el.addEventListener('ended',()=>playback.push({kind:'ended',duration:el.duration,time:el.currentTime}));}return el;};const real=HTMLMediaElement.prototype.play;HTMLMediaElement.prototype.play=function(...args){playback.push({kind:'gesture',active:navigator.userActivation.isActive});return real.apply(this,args);};});
   await p.route('**/*',async r=>{const req=r.request(),u=new URL(req.url());if(u.origin!==origin&&!['blob:','data:','about:'].includes(u.protocol)){external.push(u.origin);return r.abort();}
     if(u.pathname.includes('/sponsors')){const rec={path:u.pathname,method:req.method(),body:req.postDataJSON()};wire.push(rec);
       if(loseNext&&req.method()==='POST'&&u.pathname.endsWith('/voice/replies/speak')){loseNext=false;const response=await r.fetch({maxRedirects:0});lostStatus=response.status();await response.dispose();return r.abort('failed');}}
     return r.continue();});return p;
 }
 async function connect(p,t){await p.goto(origin);await p.getByRole('button',{name:'Connection settings: Local fixture'}).click();await p.getByLabel('Local bearer token').fill(t);await p.getByRole('button',{name:'Connect to Core'}).click();await p.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();}
 async function choose(p,target){if(await p.locator('.project-name').innerText()===target.title)return;await p.locator('.project-button').click();await p.getByRole('menuitem',{name:target.title,exact:true}).click();await p.waitForFunction(t=>document.querySelector('.project-name')?.textContent===t,target.title);await p.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();}
 const entry=p=>p.getByRole('button',{name:'Speech reply (local fixture)',exact:true}),dialog=p=>p.getByRole('dialog',{name:'Speech reply'}),b=(p,name)=>dialog(p).getByRole('button',{name,exact:true});
 const posts=()=>wire.filter(w=>w.method==='POST');
 async function voice(p){if(!await p.getByRole('button',{name:'Voice input',exact:true}).isVisible())await expandComposer(p);await p.getByRole('button',{name:'Voice input',exact:true}).click();await p.getByRole('dialog',{name:'Voice input'}).waitFor();}
 async function reply(p){await voice(p);await entry(p).waitFor();await entry(p).click();await dialog(p).waitFor();await dialog(p).getByLabel('Owner-authored reply').waitFor();}
 async function review(p,text){await dialog(p).getByLabel('Owner-authored reply').fill(text);await b(p,'Review exact reply').click();await dialog(p).getByRole('region',{name:'Exact reviewed reply'}).waitFor();assert.equal(await dialog(p).locator('pre.reply-reviewed-text').textContent(),text);}
 async function confirm(p){const btn=b(p,'Confirm reviewed reply');assert(await btn.isDisabled());await dialog(p).getByRole('checkbox').check();await btn.click();await b(p,'Synthesize fixture reply').waitFor();}
 async function closeReply(p){await dialog(p).getByRole('button',{name:'Close dialog'}).click();if(await b(p,'Close local reply').isVisible())await b(p,'Close local reply').click();await dialog(p).waitFor({state:'hidden'});}
 page=await newPage();await connect(page,token);await choose(page,project);await reply(page);
 const text='Owner reply: café and 🧙.';assert.equal(posts().length,0);assert.equal(await page.evaluate(()=>window.replyMedia().length),0);
 await review(page,text);assert.equal(posts().length,0);if(screenshots)await page.screenshot({path:join(screenshots,'reply-reviewed.png')});await confirm(page);assert.equal(posts().length,0);
 await b(page,'Synthesize fixture reply').click();await b(page,'Play fixture audio').waitFor();
 assert.deepEqual(posts().map(w=>w.path.slice(prefix(project).length)),['/voice/replies/approve','/voice/consents/grant','/voice/replies/speak']);assert.equal(posts()[0].body.text,text);assert.equal(posts()[1].body.sha256,createHash('sha256').update(text).digest('hex'));assert.equal(await page.evaluate(()=>window.replyMedia().length),0);
 await dialog(page).getByText('100 ms · 3244 B',{exact:true}).waitFor();if(screenshots)await page.screenshot({path:join(screenshots,'reply-audio-ready.png')});await b(page,'Play fixture audio').click();await until(()=>page.evaluate(()=>window.replyMedia().some(x=>x.kind==='ended'&&x.duration===.1&&x.time>=.09)),'actual PCM playback');assert.equal((await page.evaluate(()=>window.replyMedia().filter(x=>x.kind==='gesture')))[0].active,true);
 await b(page,'Revoke exact reply consent').click();await dialog(page).getByText('Core confirmed revocation. Prior processing is not erased.',{exact:true}).waitFor();assert.equal(posts().at(-1).path,prefix(project)+'/voice/consents/revoke');await closeReply(page);
 // Lose actual successfully committed response after real local synthesis.
 await reply(page);const lost='Another authored reply.';await review(page,lost);await confirm(page);loseNext=true;
 await b(page,'Synthesize fixture reply').click();await b(page,'Inspect original reply receipt').waitFor();assert.equal(lostStatus,200);assert.equal(posts().filter(w=>w.path.endsWith('/voice/replies/speak')).length,2);assert.equal(await b(page,'Play fixture audio').count(),0);
 const secondRequest=posts().filter(w=>w.path.endsWith('/voice/replies/speak')).at(-1).body.requestId;await b(page,'Inspect original reply receipt').click();await dialog(page).getByText('Core confirmed the operation, but private audio is unavailable. No new synthesis is performed.',{exact:true}).waitFor();assert(wire.some(w=>w.method==='GET'&&w.path.endsWith('/operations/'+secondRequest)));assert.equal(posts().filter(w=>w.path.endsWith('/voice/replies/speak')).length,2);
 const exhausted=(await capability(project)).data;assert.equal(exhausted.submitAvailable,false);assert.equal(exhausted.maxSubmitChars,0);await b(page,'Revoke exact reply consent').click();await dialog(page).getByText('Core confirmed revocation. Prior processing is not erased.',{exact:true}).waitFor();await closeReply(page);
 // Current role downgrade prevents speech after review; private UI closes.
 await choose(page,denial);await reply(page);await review(page,'Role-bound exact draft');await confirm(page);const count=posts().length;downgraded=true;await until(async()=>await dialog(page).getByText('Current owner authority unavailable',{exact:true}).count()>0,'lost owner authority');assert.equal(await dialog(page).locator('.reply-reviewed-text').count(),0);assert.equal(await b(page,'Synthesize fixture reply').count(),0);assert.equal(posts().length,count);downgraded=false;await closeReply(page);
 await choose(page,capture);const denied=page.waitForResponse(r=>r.url().endsWith(prefix(capture)+'/voice/replies/capability'));await voice(page);assert.equal((await denied).status(),403);assert.equal(await entry(page).count(),0);
 const reads=wire.filter(w=>w.path.endsWith('/voice/replies/capability')).length;const v=await newPage({width:390,height:844});await connect(v,viewToken);await choose(v,project);await voice(v);await v.getByText('Local only · no transcription',{exact:true}).waitFor();assert.equal(await entry(v).count(),0);assert.equal(wire.filter(w=>w.path.endsWith('/voice/replies/capability')).length,reads);
 const local=await newPage();await local.goto(origin+'?fixture=1');await local.getByRole('button',{name:'Connection settings: Local fixture'}).waitFor();await voice(local);await local.getByText('Local only · no transcription',{exact:true}).waitFor();assert.equal(await entry(local).count(),0);assert.equal(wire.filter(w=>w.path.endsWith('/voice/replies/capability')).length,reads);
 assert.equal(posts().filter(w=>w.path.endsWith('/voice/replies/speak')).length,2);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 console.log('PASS actual authorized Core local owner-authored review, separate consent/synthesis, native gesture silent PCM playback, revoke, lost response exact read-only reconciliation, exhaustion retains authority, downgrade/capture-only/viewer/standalone denial; zero external calls');
}catch(error){if(page){console.error('Actual synthetic media state:',await page.evaluate(()=>window.replyMedia?.()).catch(()=>[]));console.error('Reply status:',await page.locator('.voice-current').innerText().catch(()=>''));}throw error;}finally{globalThis.fetch=originalFetch;await browser?.close();await web?.close();await core.stop();store.close();await rm(temp,{recursive:true,force:true});}

// Run the separately labelled native-mode boundary with in-process synthetic transport.
await import('./native-reply-ui-browser.mjs');
