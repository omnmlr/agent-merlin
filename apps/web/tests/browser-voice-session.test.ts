import assert from 'node:assert/strict';
import test from 'node:test';
import {BrowserVoiceSession} from '../src/browser-voice-session.ts';
import type {Recognition,Utterance,VoicePlatform,BrowserVoiceSnapshot} from '../src/browser-voice-session.ts';
const flush=()=>new Promise<void>(resolve=>setTimeout(resolve,0));
/** Explicit test adapter: never contacts a browser service or model provider. */
class FakeRecognition implements Recognition {
  lang='';continuous=false;interimResults=false;started=false;aborted=false;
  onstart:Recognition['onstart']=null;onend:Recognition['onend']=null;onerror:Recognition['onerror']=null;onresult:Recognition['onresult']=null;
  start(){this.started=true;this.onstart?.();}
  abort(){this.aborted=true;}
  final(text:string){this.onresult?.({resultIndex:0,results:[{isFinal:true,0:{transcript:text}}]});}
  partial(text:string){this.onresult?.({resultIndex:0,results:[{isFinal:false,0:{transcript:text}}]});}
}
class FakeUtterance implements Utterance{
  lang='';rate=1;voice=null;onend:Utterance['onend']=null;onerror:Utterance['onerror']=null;
  public readonly text:string;
  constructor(text:string){this.text=text;}
}
function fixture(){
  let valid=true,cancelCount=0,speechCanceled=0;
  const recognitions:FakeRecognition[]=[],spoken:FakeUtterance[]=[],messages:string[]=[],states:BrowserVoiceSnapshot[]=[];
  const pending:Array<{resolve:(value:{reply:string})=>void;signal:AbortSignal}>=[];
  const platform:VoicePlatform={
    recognition:()=>{const r=new FakeRecognition();recognitions.push(r);return r;},
    utterance:text=>new FakeUtterance(text),speak:u=>spoken.push(u as FakeUtterance),cancelSpeech:()=>{speechCanceled++;},
    localVoice:()=>null,language:'en-NG',
  };
  const call=new BrowserVoiceSession({platform,valid:()=>valid,respond:(message,signal)=>new Promise(resolve=>{messages.push(message);pending.push({resolve,signal});}),
    cancel:async()=>{cancelCount++;},onState:s=>states.push(s),maxCallMs:60000});
  return {call,recognitions,spoken,messages,states,pending,invalidate:()=>{valid=false;},cancelCount:()=>cancelCount,speechCanceled:()=>speechCanceled};
}
test('no mic before consent; final speech alone drives two automatic spoken model turns and stops on hangup',async()=>{
  const f=fixture();f.call.start(false);assert.equal(f.recognitions.length,0);
  f.call.start(true);assert.equal(f.call.snapshot().phase,'listening');
  const initial=f.recognitions[0];initial.partial('interim');assert.deepEqual(f.messages,[]);
  initial.final('Tell me about my selected button');assert.equal(initial.aborted,true);
  assert.equal(f.call.snapshot().phase,'thinking');assert.deepEqual(f.messages,['Tell me about my selected button']);
  f.pending[0].resolve({reply:'The button needs a clearer label.'});await flush();
  assert.equal(f.call.snapshot().phase,'speaking');assert.equal(f.spoken[0].text,'The button needs a clearer label.');
  assert.equal(f.recognitions.length,1,'mic off during playback to avoid echo');
  f.spoken[0].onend?.();assert.equal(f.call.snapshot().phase,'listening');
  const r=f.recognitions[1];r.final('How?');f.pending[1].resolve({reply:'Use a descriptive action.'});await flush();
  assert.deepEqual(f.messages,['Tell me about my selected button','How?']);assert.equal(f.spoken.length,2);
  f.call.stop();assert.equal(f.call.snapshot().phase,'closed');assert.equal(f.call.snapshot().transcript,undefined);
  f.spoken[1].onend?.();assert.equal(f.recognitions.length,2,'no mic restart after stop');
});
test('mute closes capture, interrupt cancels pending model and drops late response, invalid scope stops',async()=>{
  const f=fixture();f.call.start(true);const r=f.recognitions[0];
  f.call.setMuted(true);assert.equal(r.aborted,true);r.final('must not send');assert.equal(f.messages.length,0);
  f.call.setMuted(false);f.recognitions[1].final('first');assert.equal(f.pending.length,1);
  await f.call.interrupt();assert.equal(f.pending[0].signal.aborted,true);assert.equal(f.cancelCount(),1);
  f.pending[0].resolve({reply:'stale reply'});await flush();assert.equal(f.spoken.length,0);assert.equal(f.call.snapshot().phase,'listening');
  f.invalidate();f.recognitions[2].final('must not send across workspace');assert.equal(f.call.snapshot().phase,'closed');assert.deepEqual(f.messages,['first']);
});
test('browser permission errors pause without fake success; explicit retry and replay are supported',async()=>{
  const f=fixture();f.call.start(true);f.recognitions[0].onerror?.({error:'not-allowed'});
  assert.equal(f.call.snapshot().phase,'paused');assert.match(f.call.snapshot().error!,/permission/i);assert.equal(f.messages.length,0);
  f.call.resume();f.recognitions[1].final('retry');f.pending[0].resolve({reply:'real transport output'});await flush();
  f.spoken[0].onerror?.();assert.equal(f.call.snapshot().phase,'paused');
  f.call.replay();assert.equal(f.spoken[1].text,'real transport output');assert.equal(f.messages.length,1);
  f.call.stop();assert.equal(f.call.snapshot().phase,'closed');
});
