import {workspaceAction,expandComposer,sessionCoordinates,reviewCoordinates} from './fixtures/aurora-ui.mjs';
/** Actual Nocturne browser -> Core -> bounded inert Deepgram fixture.
 * Chromium's explicit fake microphone plays an original test tone. No real
 * microphone, provider, secrets, audible playback or external network. */
import assert from 'node:assert/strict';
import { createHash,randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp,mkdir,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { encodePcm16 } from '@merlin/voice-runtime';
import { GatewayClient } from '@merlin/integrations';
import { CoreStore,createCoreServer,createFixtureAuthenticator } from '@merlin/server';

const tmp=await mkdtemp(join(tmpdir(),'merlin-voice-ui-browser-'));
const fakeAudio=join(tmp,'synthetic-microphone.wav');
await writeFile(fakeAudio,encodePcm16(Float32Array.from({length:32000},(_,i)=>.3*Math.sin(2*Math.PI*440*i/16000))));
const db=join(tmp,'core.sqlite'),store=new CoreStore(db);
const ownerId='fixture-owner',collabId='fixture-collaborator';
const owner='voice-owner-fixture-'+randomUUID(),member='voice-member-fixture-'+randomUUID();
const auth=createFixtureAuthenticator([{id:ownerId,token:owner,canCreateProject:true},{id:collabId,token:member}]);
const project=store.createProject('Voice-enabled synthetic workspace',ownerId),other=store.createProject('Local-only workspace',ownerId);
store.setMember(project.id,ownerId,collabId,'collaborator');
const hash=b=>createHash('sha256').update(b).digest('hex');
const providerBase='http://sprite.internal/v1/gateway/deepgram/synthetic';
const providerCalls=[];
let waitForProvider=false,providerEntered,providerRelease;
const providerGate=new Promise(r=>providerRelease=r);
const providerStart=new Promise(r=>providerEntered=r);
const fixtureTranscript='Synthetic voice note from reviewed PCM.';
const gateway=new GatewayClient('deepgram',providerBase,async (url,init)=>{
  // Inert, finite synthetic transport. Unknown destinations fail closed.
  assert(url.startsWith(providerBase+'/v1/listen?'));assert.equal(init?.method,'POST');assert.equal(init?.redirect,'manual');
  assert.equal(new URL(url).searchParams.get('mip_opt_out'),'true');
  const headers=new Headers(init.headers);assert.equal(headers.get('content-type'),'audio/wav');
  for(const key of ['authorization','api-key','x-api-key','cookie'])assert(!headers.has(key));
  assert(init.body instanceof Uint8Array);
  const b=Buffer.from(init.body);assert.equal(b.subarray(0,4).toString(),'RIFF');assert.equal(b.subarray(8,12).toString(),'WAVE');
  assert.equal(b.readUInt16LE(20),1);assert.equal(b.readUInt16LE(22),1);assert.equal(b.readUInt32LE(24),16000);assert.equal(b.readUInt16LE(34),16);
  assert(b.subarray(44).some(v=>v!==0),'actual fake-device samples nonzero');
  providerCalls.push({sha256:hash(b),size:b.length});
  if(waitForProvider){providerEntered();await providerGate;}
  return Response.json({metadata:{request_id:'SYNTHETIC_PRIVATE_PROVIDER_ID'},results:{channels:[{alternatives:[{
    transcript:fixtureTranscript,words:[{word:'Synthetic',start:.01,end:.06,confidence:.95,speaker:0},{word:'voice note',start:.07,end:.12,confidence:.9,speaker:0},{word:'from reviewed PCM',start:.13,end:.23,confidence:.94,speaker:0}]
  }]}]}});
});
const limit={maxOperations:20,maxBytes:4_000_000,maxRecords:100,maxAudioMs:30000,maxSpeechChars:1000};
const core=createCoreServer({store,auth,sponsorHost:{mode:'fixture',projects:[{projectId:project.id,ownerId,connectors:{deepgram:{gateway}},
  limits:{box:limit,pinecone:limit,deepgram:limit},caps:{audioMs:10000,audioBytes:400000}}],authorize:async a=>a.actorId===ownerId}});
let web,browser,page;
const port=Number(process.env.MERLIN_VOICE_UI_BROWSER_PORT||4922),origin='http://127.0.0.1:'+port;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,label,ms=15000)=>{const deadline=Date.now()+ms;while(!await fn()){if(Date.now()>deadline)throw Error('Timed out: '+label);await pause(40);}};
const external=[],errors=[],wire=[];
try{
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const base='http://127.0.0.1:'+core.server.address().port;
  const prefix='/api/projects/'+project.id,sponsor=prefix+'/sponsors';
  async function request(path,body,token=owner){
    const r=await fetch(base+path,{headers:{authorization:'Bearer '+token,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});
    return {status:r.status,data:await r.json()};
  }
  web=await preview({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,preview:{host:'127.0.0.1',port,strictPort:true,proxy:{'/api':{target:base,ws:true,changeOrigin:false}}}});
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-audio-capture='+fakeAudio]});
  async function newPage(viewport={width:1440,height:900}){
    const context=await browser.newContext({permissions:['microphone'],viewport});
    // Observe actual fake-device track lifecycle only; do not replace capture.
    await context.addInitScript(()=>{
      const tracks=[];
      Object.defineProperty(window,'__voiceTestTracks',{value:()=>tracks.map(t=>t.readyState)});
      const media=navigator.mediaDevices,original=media?.getUserMedia?.bind(media);
      if(original)media.getUserMedia=async(...args)=>{const stream=await original(...args);tracks.push(...stream.getTracks());return stream;};
    });
    await context.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin===origin||['blob:','data:','about:'].includes(u.protocol))return r.continue();external.push(r.request().url());return r.abort();});
    const p=await context.newPage();p.setDefaultTimeout(15000);p.on('pageerror',e=>errors.push(e.message));
    p.on('request',r=>{
      const u=new URL(r.url());
      if(u.pathname.includes('/sponsors')&&r.method()==='POST'){
        const body=r.postDataJSON()??{};const {bytesBase64,...rest}=body;
        wire.push({path:u.pathname,body:rest,...(bytesBase64?{sha256:hash(Buffer.from(bytesBase64,'base64')),size:Buffer.from(bytesBase64,'base64').length}:{})});
      }
      assert(!r.url().includes(owner)&&!r.url().includes(member),'no bearer URL');
    });
    return p;
  }
  async function connect(p,t){
    await p.goto(origin);
    await p.getByRole('button',{name:'Connection settings: Local fixture'}).click();
    await p.getByLabel('Local bearer token').fill(t);
    await p.getByRole('button',{name:'Connect to Core'}).click();
    await p.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();
  }
  async function choose(p,title){
    if((await p.locator('.project-name').innerText())===title)return;
    await p.locator('.project-button').click();
    await p.getByRole('menuitem',{name:title}).click();await p.waitForFunction(t=>document.querySelector('.project-name')?.textContent===t,title);
  }
  const dialog=p=>p.getByRole('dialog',{name:'Voice input'});
  const open=async p=>{await expandComposer(p);await p.getByRole('button',{name:'Voice input',exact:true}).click();const d=dialog(p);await d.waitFor();return d;};
  async function record(p,d){
    await d.getByRole('button',{name:'Record voice note'}).click();
    await d.getByText('Recording your voice note',{exact:true}).waitFor();
    await p.waitForFunction(()=>Number.parseFloat(document.querySelector('.voice-time strong')?.textContent||'0')>=.35);
    await d.getByRole('button',{name:'Stop recording',exact:true}).click();
    await d.getByRole('region',{name:'Private recording preview'}).waitFor();
    const player=d.getByLabel('Local recording playback');await player.waitFor();
    const pcm=await player.evaluate(async el=>{
      const bytes=new Uint8Array(await (await fetch(el.src)).arrayBuffer()),view=new DataView(bytes.buffer);
      const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
      return {url:el.src,paused:el.paused,tag:new TextDecoder().decode(bytes.slice(0,4)),rate:view.getUint32(24,true),bits:view.getUint16(34,true),channels:view.getUint16(22,true),sha,size:bytes.length,nonzero:bytes.slice(44).some(n=>n!==0)};
    });
    assert.equal(pcm.paused,true);assert.equal(pcm.tag,'RIFF');assert.equal(pcm.rate,16000);assert.equal(pcm.bits,16);assert.equal(pcm.channels,1);assert(pcm.nonzero);
    assert((await p.evaluate(()=>window.__voiceTestTracks())).every(s=>s==='ended'));
    return pcm;
  }
  async function approve(d){await d.getByLabel('I reviewed this exact recording of my own voice. It contains no other speaker.').check();await d.getByRole('button',{name:'Confirm reviewed take'}).click();await d.getByText('Take approved locally',{exact:true}).waitFor();}
  const closeRemote=async d=>{await d.getByRole('button',{name:'Close dialog'}).click();await d.getByText('Local cleanup only',{exact:true}).waitFor();await d.getByLabel('I understand remote work or consent may remain.').check();await d.getByRole('button',{name:'Close and discard locally'}).click();await d.waitFor({state:'hidden'});};
  page=await newPage();await connect(page,owner);await choose(page,project.title);
  await expandComposer(page);await page.getByLabel('Direction for Merlin').fill('Existing draft');
  let d=await open(page);
  await d.getByText('Synthetic transcription · no live provider',{exact:true}).waitFor();
  await d.getByText('Up to 10 seconds.',{exact:false}).waitFor();
  assert.equal((await page.evaluate(()=>window.__voiceTestTracks())).length,0,'opening does not start mic');
  const pcm=await record(page,d);
  assert.equal(wire.length,0);assert.equal(providerCalls.length,0);
  await d.getByText('Exact recording details',{exact:true}).click();
  assert(await d.getByText(pcm.sha,{exact:true}).count());
  if(process.env.MERLIN_VOICE_SCREENSHOTS){await mkdir(process.env.MERLIN_VOICE_SCREENSHOTS,{recursive:true});await d.screenshot({path:join(process.env.MERLIN_VOICE_SCREENSHOTS,'voice-private-review.png')});}
  await approve(d);assert.equal(wire.length,0);assert.equal(providerCalls.length,0,'confirmation is local only');
  await d.getByRole('button',{name:'Submit for transcription'}).click();
  await d.getByRole('region',{name:'Reviewed transcription'}).waitFor();
  assert.equal(await d.getByRole('textbox',{name:'Reviewed transcript',exact:true}).inputValue(),fixtureTranscript);
  assert.equal(await page.getByLabel('Direction for Merlin').inputValue(),'Existing draft');
  assert.deepEqual(wire.slice(0,3).map(e=>e.path.slice(sponsor.length)),['/voice/captures/register','/voice/consents/grant','/voice/captures/transcribe']);
  assert.equal(wire[0].sha256,pcm.sha);assert.equal(wire[2].sha256,pcm.sha);assert.equal(providerCalls[0].sha256,pcm.sha);
  assert.equal(wire[0].size,pcm.size);assert.equal(wire[2].size,pcm.size);
  assert.equal(wire[1].body.sha256,pcm.sha);assert.equal(wire[1].body.confirm,true);
  await d.getByRole('textbox',{name:'Reviewed transcript',exact:true}).fill('Reviewed synthetic note');
  await d.getByRole('button',{name:'Use in direction'}).click();
  await d.getByText('Added to the direction draft. Nothing was sent to Merlin.',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('Direction for Merlin').inputValue(),'Existing draft\nReviewed synthetic note');
  const events=(await request(prefix+'/events?after=0')).data.events;
  assert(!events.some(e=>e.type==='user.direction'||e.type==='user.feedback'));
  assert(!JSON.stringify(events).includes(fixtureTranscript));
  assert(!JSON.stringify(events).includes('SYNTHETIC_PRIVATE_PROVIDER_ID'));
  assert.equal(await page.evaluate(({owner,fixtureTranscript})=>[localStorage,sessionStorage].some(s=>JSON.stringify(s).includes(owner)||JSON.stringify(s).includes(fixtureTranscript)||JSON.stringify(s).includes('blob:')),{owner,fixtureTranscript}),false);
  if(process.env.MERLIN_VOICE_SCREENSHOTS)await d.screenshot({path:join(process.env.MERLIN_VOICE_SCREENSHOTS,'voice-reviewed-transcript.png')});
  await d.getByRole('button',{name:'Revoke this Core consent'}).click();
  await d.getByText('Consent revoked',{exact:true}).waitFor();
  assert.equal(wire.at(-1).body.consentId,wire[1].body.consentId);
  await closeRemote(d);
  assert.equal(await page.evaluate(async src=>{try{await fetch(src);return false;}catch{return true;}},pcm.url),true);
  console.log('PASS actual fake-device PCM, exact reviewed byte hash, separate local confirmation/upload, private transcript and explicit draft use without dispatch, revocation/disposal');

  // A real provider-path request is held in the inert fixture. Cancel aborts
  // only the browser wait, never claims rollback or permits resubmitting it.
  d=await open(page);await d.getByText('Synthetic transcription · no live provider',{exact:true}).waitFor();
  await record(page,d);await approve(d);waitForProvider=true;
  await d.getByRole('button',{name:'Submit for transcription'}).click();await providerStart;
  // Escape during a pending remote action cannot use a stale idle callback
  // or silently close it; the user can remain in the dialog and cancel.
  await page.keyboard.press('Escape');await d.getByText('Local cleanup only',{exact:true}).waitFor();
  assert.equal(await d.isVisible(),true);
  await d.getByRole('button',{name:'Keep this note open'}).click();
  await d.getByRole('button',{name:'Cancel upload',exact:true}).click();
  await d.getByText('Operation outcome uncertain',{exact:true}).waitFor();
  assert.equal(await d.getByRole('button',{name:'Submit for transcription'}).count(),0);
  assert.equal(await d.getByRole('button',{name:'Use in direction'}).count(),0);
  providerRelease();
  const sent=wire.findLast(e=>e.path.endsWith('/voice/captures/transcribe'));
  await until(async()=>{
    const r=await request(sponsor+'/operations/'+sent.body.requestId);
    return r.status===200&&r.data.operation.status==='complete';
  },'actual Core completion after browser wait aborted');
  await d.getByRole('button',{name:'Inspect original transcription receipt'}).click();
  await d.getByText('Operation completed; transcript unavailable',{exact:true}).waitFor();
  assert.equal(await d.getByRole('button',{name:'Use in direction'}).count(),0);
  assert.equal(providerCalls.length,2,'receipt check does not repeat provider POST');
  await d.getByRole('button',{name:'Revoke this Core consent'}).click();await d.getByText('Consent revoked',{exact:true}).waitFor();await closeRemote(d);
  console.log('PASS browser cancel preserves unknown outcome; actual Core receipt reconciles without fabricating lost transcript; no repeat; exact revoke');

  // Stale capability request cannot cross workspace boundaries after dismiss.
  let releaseDiscovery,capturedDiscovery;
  const staleGate=new Promise(r=>releaseDiscovery=r),staleArrived=new Promise(r=>capturedDiscovery=r);
  const delayed=async route=>{capturedDiscovery();await staleGate;try{await route.continue();}catch{/* closed request */}};
  await page.route(origin+sponsor,delayed);
  d=await open(page);await staleArrived;
  await d.getByRole('button',{name:'Close dialog'}).click();await d.waitFor({state:'hidden'});
  await choose(page,other.title);d=await open(page);
  await d.getByText('Local only · no transcription',{exact:true}).waitFor();
  releaseDiscovery();await page.unroute(origin+sponsor,delayed);await pause(300);
  assert.equal(await d.getByText('Synthetic transcription · no live provider',{exact:true}).count(),0);
  await d.getByRole('button',{name:'Record voice note'}).click();await d.getByText('Recording your voice note',{exact:true}).waitFor();
  await d.getByRole('button',{name:'Close dialog'}).click();await d.waitFor({state:'hidden'});
  await until(async()=>(await page.evaluate(()=>window.__voiceTestTracks())).every(s=>s==='ended'),'stale capture released mic');
  assert.equal(providerCalls.length,2);
  console.log('PASS stale capability ignored across project change and closing recording releases real fake-device tracks');

  const standalone=await newPage({width:390,height:844});await standalone.goto(origin+'?fixture=1');
  await standalone.getByRole('button',{name:'Connection settings: Local fixture'}).waitFor();const local=await open(standalone);
  await local.getByText('Local only · no transcription',{exact:true}).waitFor();await record(standalone,local);
  assert.equal(await local.getByRole('button',{name:'Confirm reviewed take'}).count(),0);
  assert.equal(await local.getByRole('button',{name:'Submit for transcription'}).count(),0);
  assert.equal(await standalone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  const bounds=await local.boundingBox();assert(bounds&&bounds.x>=0&&bounds.x+bounds.width<=390);
  if(process.env.MERLIN_VOICE_SCREENSHOTS)await local.screenshot({path:join(process.env.MERLIN_VOICE_SCREENSHOTS,'voice-mobile-local.png')});
  await local.getByRole('button',{name:'Close dialog'}).click();await local.waitFor({state:'hidden'});await standalone.close();
  const collab=await newPage();await connect(collab,member);await choose(collab,project.title);
  let capabilityCalls=0;collab.on('request',r=>{if(r.url()===origin+sponsor)capabilityCalls++;});
  const readOnly=await open(collab);await readOnly.getByText('Local only · no transcription',{exact:true}).waitFor();
  assert.equal(capabilityCalls,0);assert.equal(await readOnly.getByRole('button',{name:'Confirm reviewed take'}).count(),0);
  await readOnly.getByRole('button',{name:'Close dialog'}).click();await collab.close();
  assert.equal(providerCalls.length,2);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log('PASS standalone/mobile and collaborator local-only voice; no external requests or browser errors');
}catch(e){
  if(page){const text=await page.locator('body').innerText().catch(()=>'');console.error('Observed UI:',text.slice(-4200).replaceAll(owner,'[redacted]').replaceAll(member,'[redacted]'));}
  throw e;
}finally{providerRelease?.();await browser?.close();await web?.httpServer?.close();await core.stop();store.close();await rm(tmp,{recursive:true,force:true});}
