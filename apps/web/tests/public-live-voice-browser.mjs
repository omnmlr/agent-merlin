/** Actual Chromium public-demo audio graph and decode regression. Build public-live-demo first.
 * Microphone samples and provider responses are deterministic test adapters;
 * no physical microphone, remote STT/TTS, or model service is used. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { chromium } from 'playwright';
import { makeDemo,validVoiceWav } from '../../../infra/public-demo/server.mjs';
function outputWav(){
 const len=16000*2, wav=Buffer.alloc(44+len*2);
 wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
 for(let i=0;i<len;i++)wav.writeInt16LE(Math.round(8000*Math.sin(2*Math.PI*400*i/16000)),44+2*i);
 return wav;
}
const tmp=mkdtempSync(join(tmpdir(),'voice-browser-'));
const budget=join(tmp,'budget');writeFileSync(budget,'0');
const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise((resolve,reject)=>probe.close(e=>e?reject(e):resolve()));
const origin='http://127.0.0.1:'+port;
let captures=0, responses=0;
const server=makeDemo({origin,staticRoot:fileURLToPath(new URL('../dist-public-live-demo',import.meta.url)),budgetFile:budget,limit:8,voice:{open:async()=>({transcribe:async wav=>{assert(validVoiceWav(wav));assert(wav.some((v,i)=>i>44&&v!==0));captures++;await new Promise(r=>setTimeout(r,450));return 'Synthetic voice test.'},speak:async text=>{assert.equal(text,'Fixture reply for browser decoding.');responses++;return outputWav();}})},complete:async()=>({reply:'Fixture reply for browser decoding.'}),readOpenChess:async()=>({kind:'open-public-repository',repository:'omnmlr/open-chess',commit:'a'.repeat(40),readme:'# Local browser fixture',freshness:'snapshot'})});
server.listen(port,'127.0.0.1');await once(server,'listening');
let browser;
try {
 browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox','--disable-dev-shm-usage','--autoplay-policy=no-user-gesture-required','--use-gl=angle','--use-angle=swiftshader']});
 for (const [name, viewport] of [['desktop',{width:1440,height:900}],['mobile',{width:390,height:844}]]) {
  const ctx=await browser.newContext({viewport,hasTouch:name==='mobile',isMobile:name==='mobile'});
  await ctx.route('https://openchess.omnmlr.me/**',r=>r.fulfill({status:200,contentType:'text/html',body:'<h1>Local layout fixture</h1>'}));
  await ctx.addInitScript(()=>{
    if(window.top!==window)return;
    const observation={getUserMediaCount:0,detached:null,started:0,ended:0};
    Object.defineProperty(window,'__voiceObservation',{value:observation});
    const decode=AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData=async function(buf,...args){const decoded=await decode.call(this,buf,...args);observation.detached=buf.byteLength===0;return decoded;};
    const create=AudioContext.prototype.createBufferSource;
    AudioContext.prototype.createBufferSource=function(...args){const source=create.apply(this,args);const original=source.start;source.start=function(...args){observation.started++;return original.apply(this,args);};source.addEventListener('ended',()=>observation.ended++);return source;};
    // Test microphone adapter only: native WebAudio MediaStream emitted from
    // deterministic oscillator, never recorded voice or external provider.
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>{
      observation.getUserMediaCount++;
      const context=new AudioContext();const dest=context.createMediaStreamDestination();
      const oscillator=context.createOscillator(),gain=context.createGain();
      oscillator.connect(gain);gain.connect(dest);oscillator.frequency.value=260;gain.gain.value=0;
      oscillator.start();await context.resume();
      const now=context.currentTime;gain.gain.setValueAtTime(0,now);gain.gain.setValueAtTime(.15,now+.25);gain.gain.setValueAtTime(0,now+1.2);
      dest.stream.getTracks()[0].addEventListener('ended',()=>void context.close().catch(()=>{}));
      return dest.stream;
    }});
  });
  const page=await ctx.newPage();
  const errs=[];page.on('pageerror',e=>errs.push(e.message));
  await page.goto(origin);
  await page.getByText('Try saying “Open OpenChess”',{exact:true}).waitFor();
  if(process.env.MERLIN_QA_SHOTS)await page.screenshot({path:join(process.env.MERLIN_QA_SHOTS,name+'-welcome.png')});
  await page.getByRole('button',{name:'Voice input',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.__voiceObservation.getUserMediaCount),0);
  const dock=page.getByRole('region',{name:'Voice conversation'});
  await dock.getByRole('button',{name:'Start call',exact:true}).click();
  await page.locator('[data-state="Hearing you"]').waitFor({timeout:10000});
  assert(await page.locator('.public-voice-meter span[data-on=true]').count()>0);
  try{await page.locator('[data-state="Thinking"]').waitFor({timeout:10000});}catch(e){console.log('DEBUG',await page.locator('body').innerText(),captures,responses,await page.evaluate(()=>window.__voiceObservation));throw e;}
  await page.locator('[data-state="Speaking"]').waitFor({timeout:10000});
  const stopReply=dock.getByRole('button',{name:'Stop reply',exact:true});
  assert(await stopReply.isEnabled(),'Stop reply is labeled and actionable while speaking');
  const endCall=dock.getByRole('button',{name:'End call',exact:true});
  const before=await endCall.boundingBox();
  const state=await page.evaluate(()=>window.__voiceObservation);
  assert.equal(state.detached,true,'real decodeAudioData detached the input');
  assert.equal(state.started,1,'actual AudioBufferSource playback started');
  await page.locator('[data-state="Listening"]').waitFor({timeout:10000});
  assert.equal((await page.evaluate(()=>window.__voiceObservation)).ended,1,'playback ended');
  assert(await stopReply.isDisabled(),'No reply to interrupt while listening');
  await page.getByRole('button',{name:'Open OpenChess',exact:true}).click();
  const frame=page.locator('iframe[title="OpenChess live public website"]');
  await frame.waitFor();
  await dock.getByText('Conversation',{exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.buffered-transcript[open]')&&document.querySelector('.public-repository iframe')?.getBoundingClientRect().height>=300);
  await page.waitForTimeout(400); // wait for canvas position transition to settle
  const transcriptHeight=Math.round((await frame.boundingBox()).height);
  assert(transcriptHeight>=300,'full website remains visible alongside open transcript: '+transcriptHeight);
  console.log(name,'active call with open transcript iframe:',transcriptHeight);
  await dock.getByText('Conversation',{exact:true}).click();
  const after=await endCall.boundingBox();assert(before&&after&&Math.abs(before.x-after.x)<2,'End call stays anchored across speaking and listening');
  await dock.getByRole('button',{name:'Mute microphone',exact:true}).click();
  assert(await dock.locator('.public-mute-slash').isVisible());
  if(process.env.MERLIN_QA_SHOTS)await page.screenshot({path:join(process.env.MERLIN_QA_SHOTS,name+'-muted.png')});
  await dock.getByRole('button',{name:'Unmute microphone',exact:true}).click();
  assert.equal(await page.locator('.call-save-error').count(),0,'no false playback error');
  await dock.getByRole('button',{name:'End call',exact:true}).click();
  await dock.waitFor({state:'hidden'});
  assert.deepEqual(errs,[]);
  console.log('PASS',name,JSON.stringify(state));
  await ctx.close();
 }
 assert.equal(captures,2);assert.equal(responses,2);
 console.log('PASS actual browser audio graph, nonzero capture, same-origin WAV submission, WebAudio buffer detachment and reply playback');
}finally{await browser?.close();await new Promise(resolve=>server.close(resolve));rmSync(tmp,{recursive:true,force:true});}
