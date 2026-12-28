/** Actual owner workspace + actual scoped Core native-mode policy. The test
 * replaces the trusted host fetch BEFORE resolving native config; only an
 * in-process silent WAV response is possible. No gateway or provider network. */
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
import {workOSStagingScope} from '../../server/src/workos-auth.ts';
import {resolveSponsorOperator} from '../../server/src/sponsor-operator.ts';
import {sponsorTenant} from '../../server/src/sponsor-state.ts';
import {expandComposer} from './fixtures/aurora-ui.mjs';
const temp=await mkdtemp(join(tmpdir(),'merlin-native-reply-ui-')),scope=workOSStagingScope('client_replybrowser','https://fixture-workos.invalid','org_replybrowser'),owner=scope+':user_replyowner',viewer=scope+':user_replyviewer',token='reply-fixture-'+randomUUID(),viewToken='reply-viewer-'+randomUUID();
const store=new CoreStore(join(temp,'db.sqlite')),project=store.createProject('Reply fixture workspace',owner,scope),denial=store.createProject('Scope review workspace',owner,scope),capture=store.createProject('Capture only workspace',owner,scope);
store.setMember(project.id,owner,viewer,'viewer');
let downgraded=false;
// Synthetic external-auth identity, not a real WorkOS authentication proof.
const auth={mode:'external',provider:'workos-authkit-staging',async authenticate(headers){if(headers.authorization==='Bearer '+token)return {id:owner,authScope:scope,roleCeiling:downgraded?'viewer':'owner',canCreateProject:true};if(headers.authorization==='Bearer '+viewToken)return {id:viewer,authScope:scope,roleCeiling:'viewer',canCreateProject:false};return null;}};
const tenantId=sponsorTenant(scope,owner),binding=p=>({projectId:p.id,ownerId:owner,tenantId});
const limits={maxOperations:2,maxBytes:64000,maxRecords:0,maxAudioMs:0,maxSpeechChars:160};
const originalFetch=globalThis.fetch,gatewayCalls=[],gatewayBaseUrl='http://sprite.internal/v1/gateway/deepgram/synthetic-browser';
const pcm=Buffer.alloc(3244);pcm.write('RIFF');pcm.writeUInt32LE(pcm.length-8,4);pcm.write('WAVEfmt ',8);pcm.writeUInt32LE(16,16);pcm.writeUInt16LE(1,20);pcm.writeUInt16LE(1,22);pcm.writeUInt32LE(16000,24);pcm.writeUInt32LE(32000,28);pcm.writeUInt16LE(2,32);pcm.writeUInt16LE(16,34);pcm.write('data',36);pcm.writeUInt32LE(pcm.length-44,40);
const mockFetch=async(input,init)=>{const u=new URL(String(input));assert.equal(u.origin,'http://sprite.internal');assert.equal(u.pathname,new URL(gatewayBaseUrl).pathname+'/v1/speak');assert.equal(init.method,'POST');assert.equal(init.redirect,'manual');assert.equal(u.searchParams.get('mip_opt_out'),'true');assert.equal(u.searchParams.get('model'),'aura-2-luna-en');for(const k of ['authorization','cookie','api-key','x-api-key'])assert(!new Headers(init.headers).has(k));gatewayCalls.push(JSON.parse(String(init.body)).text);return new Response(new Uint8Array(pcm),{headers:{'content-type':'audio/wav'}});};
let operator;globalThis.fetch=mockFetch;try{operator=await resolveSponsorOperator({MERLIN_SPONSOR_MODE:'workos-staging',MERLIN_SPONSOR_CONFIG_JSON:JSON.stringify({version:1,allowLiveDispatch:true,projects:[{...binding(project),caps:{speechChars:80},connectors:{deepgram:{operations:['speak-reply'],limits,gatewayBaseUrl,voice:'aura-2-luna-en'}}},{...binding(denial),caps:{speechChars:80},connectors:{deepgram:{operations:['speak-reply'],limits,gatewayBaseUrl,voice:'aura-2-luna-en'}}},{...binding(capture),connectors:{deepgram:{operations:['transcribe-utterance'],limits:{...limits,maxAudioMs:3000},gatewayBaseUrl}}}]})},{store,auth,stagingScopes:[scope]});}finally{globalThis.fetch=originalFetch;}
assert.equal(operator.summary.providerQualification,'not-verified');assert.equal(operator.summary.liveDispatchEnabled,true);assert.equal(operator.host.mode,'live');assert.equal(operator.host.projects[0].connectors.deepgram.gateway.transportKind(),'native');assert.equal(gatewayCalls.length,0);
const core=createCoreServer({store,auth,sponsorHost:operator.host,allowedOrigins:['http://127.0.0.1:'+Number(process.env.MERLIN_REPLY_UI_PORT||4978)]});let web,browser,base,page;
const port=Number(process.env.MERLIN_REPLY_UI_PORT||4978),origin='http://127.0.0.1:'+port,wire=[],external=[],errors=[];let loseNext=false,lostStatus;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,what)=>{const stop=Date.now()+20000;while(!await fn()){if(Date.now()>stop)throw Error('Timed out '+what);await pause(40);}};
const screenshots=process.env.MERLIN_NATIVE_REPLY_UI_SCREENSHOTS;if(screenshots)await mkdir(screenshots,{recursive:true});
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
 const entry=p=>p.getByRole('button',{name:'Speech reply (Deepgram)',exact:true}),dialog=p=>p.getByRole('dialog',{name:'Speech reply'}),b=(p,name)=>dialog(p).getByRole('button',{name,exact:true});
 const posts=()=>wire.filter(w=>w.method==='POST');
 async function voice(p){if(!await p.getByRole('button',{name:'Voice input',exact:true}).isVisible())await expandComposer(p);await p.getByRole('button',{name:'Voice input',exact:true}).click();await p.getByRole('dialog',{name:'Voice input'}).waitFor();}
 async function reply(p){await voice(p);await entry(p).waitFor();await entry(p).click();await dialog(p).waitFor();await dialog(p).getByLabel('Owner-authored reply').waitFor();}
 async function review(p,text){await dialog(p).getByLabel('Owner-authored reply').fill(text);await b(p,'Review exact reply').click();await dialog(p).getByRole('region',{name:'Exact reviewed reply'}).waitFor();assert.equal(await dialog(p).locator('pre.reply-reviewed-text').textContent(),text);}
 async function confirm(p){const btn=b(p,'Confirm reviewed reply');assert(await btn.isDisabled());await dialog(p).getByRole('checkbox').check();await btn.click();await b(p,'Synthesize approved speech').waitFor();}
 async function closeReply(p){await dialog(p).getByRole('button',{name:'Close dialog'}).click();if(await b(p,'Close local reply').isVisible())await b(p,'Close local reply').click();await dialog(p).waitFor({state:'hidden'});}
 page=await newPage();await connect(page,token);await choose(page,project);await reply(page);
 const text='Owner reply: café and 🧙.';assert.equal(posts().length,0);assert.equal(await page.evaluate(()=>window.replyMedia().length),0);
 await review(page,text);assert.equal(posts().length,0);assert.equal(gatewayCalls.length,0);if(screenshots)await page.screenshot({path:join(screenshots,'reply-reviewed.png')});await confirm(page);assert.equal(posts().length,0);assert.equal(gatewayCalls.length,0);
 await b(page,'Synthesize approved speech').click();await b(page,'Play approved speech').waitFor();
 assert.deepEqual(posts().map(w=>w.path.slice(prefix(project).length)),['/voice/replies/approve','/voice/consents/grant','/voice/replies/speak']);assert.equal(posts()[0].body.text,text);assert.deepEqual(gatewayCalls,[text]);assert.equal(posts()[1].body.sha256,createHash('sha256').update(text).digest('hex'));assert.equal(await page.evaluate(()=>window.replyMedia().length),0);
 await dialog(page).getByText('100 ms · 3244 B',{exact:true}).waitFor();if(screenshots)await page.screenshot({path:join(screenshots,'reply-audio-ready.png')});await b(page,'Play approved speech').click();await until(()=>page.evaluate(()=>window.replyMedia().some(x=>x.kind==='ended'&&x.duration===.1&&x.time>=.09)),'actual PCM playback');assert.equal((await page.evaluate(()=>window.replyMedia().filter(x=>x.kind==='gesture')))[0].active,true);
 await b(page,'Revoke exact reply consent').click();await dialog(page).getByText('Core confirmed revocation. Prior processing is not erased.',{exact:true}).waitFor();assert.equal(posts().at(-1).path,prefix(project)+'/voice/consents/revoke');await closeReply(page);
 // Lose actual successfully committed response after real local synthesis.
 await reply(page);const lost='Another authored reply.';await review(page,lost);await confirm(page);loseNext=true;
 await b(page,'Synthesize approved speech').click();await b(page,'Inspect original reply receipt').waitFor();assert.equal(lostStatus,200);assert.equal(posts().filter(w=>w.path.endsWith('/voice/replies/speak')).length,2);assert.equal(await b(page,'Play approved speech').count(),0);
 const secondRequest=posts().filter(w=>w.path.endsWith('/voice/replies/speak')).at(-1).body.requestId;await b(page,'Inspect original reply receipt').click();await dialog(page).getByText('Core confirmed the operation, but private audio is unavailable. No new synthesis is performed.',{exact:true}).waitFor();assert(wire.some(w=>w.method==='GET'&&w.path.endsWith('/operations/'+secondRequest)));assert.equal(posts().filter(w=>w.path.endsWith('/voice/replies/speak')).length,2);
 const exhausted=(await capability(project)).data;assert.equal(exhausted.submitAvailable,false);assert.equal(exhausted.maxSubmitChars,0);await b(page,'Revoke exact reply consent').click();await dialog(page).getByText('Core confirmed revocation. Prior processing is not erased.',{exact:true}).waitFor();await closeReply(page);
 // Current role downgrade prevents speech after review; private UI closes.
 await choose(page,denial);await reply(page);await review(page,'Role-bound exact draft');await confirm(page);const count=posts().length;downgraded=true;await until(async()=>await dialog(page).getByText('Current owner authority unavailable',{exact:true}).count()>0,'lost owner authority');assert.equal(await dialog(page).locator('.reply-reviewed-text').count(),0);assert.equal(await b(page,'Synthesize approved speech').count(),0);assert.equal(posts().length,count);downgraded=false;await closeReply(page);
 await choose(page,capture);const denied=page.waitForResponse(r=>r.url().endsWith(prefix(capture)+'/voice/replies/capability'));await voice(page);assert.equal((await denied).status(),403);assert.equal(await entry(page).count(),0);
 const reads=wire.filter(w=>w.path.endsWith('/voice/replies/capability')).length;const v=await newPage({width:390,height:844});await connect(v,viewToken);await choose(v,project);await voice(v);await v.getByText('Local only · no transcription',{exact:true}).waitFor();assert.equal(await entry(v).count(),0);assert.equal(wire.filter(w=>w.path.endsWith('/voice/replies/capability')).length,reads);
 const local=await newPage();await local.goto(origin+'?fixture=1');await local.getByRole('button',{name:'Connection settings: Local fixture'}).waitFor();await voice(local);await local.getByText('Local only · no transcription',{exact:true}).waitFor();assert.equal(await entry(local).count(),0);assert.equal(wire.filter(w=>w.path.endsWith('/voice/replies/capability')).length,reads);
 assert.equal(posts().filter(w=>w.path.endsWith('/voice/replies/speak')).length,2);assert.deepEqual(gatewayCalls,[text,lost]);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 console.log('PASS actual authorized native-mode Core UI owner review, separate consent, intercepted exact connector request, native gesture silent PCM playback, revoke, lost response read-only reconciliation, exhaustion, downgrade/capture-only/viewer/standalone denial; zero external calls, zero real provider verification');
}catch(error){if(page){console.error('Actual synthetic media state:',await page.evaluate(()=>window.replyMedia?.()).catch(()=>[]));console.error('Reply status:',await page.locator('.voice-current').innerText().catch(()=>''));}throw error;}finally{globalThis.fetch=originalFetch;await browser?.close();await web?.close();await core.stop();store.close();await rm(temp,{recursive:true,force:true});}
