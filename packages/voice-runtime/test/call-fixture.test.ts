import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {setTimeout as wait} from 'node:timers/promises';
import {LoopbackCallFixtureSession,fixedCallFixtureSettings,STREAM_PACKET_BYTES} from '../src/index.ts';
import type {CallFixtureOptions,StreamingReplyPlayback,PlaybackState} from '../src/index.ts';
// The already-locked 'ws' fixture dependency is also used by stream-browser.mjs.
const {WebSocketServer}=createRequire(import.meta.url)('ws');
const scope={projectId:'p',tenantId:'test',actorId:'owner'};
const confirmation={...scope,sessionId:'fixture-call',mode:'local-call-fixture' as const,confirmAudioSend:true as const,confirmAutomaticReply:true as const};
const pcm=()=>new Uint8Array(STREAM_PACKET_BYTES).fill(17);
class Player implements StreamingReplyPlayback {
  private drainFn?:(id:string)=>void;id?:string;bufferedMs=0;playedMs=0;chunks=0;stops=0;closes=0;arms=0;badBuffer=false;
  async arm(_signal:AbortSignal,onDrain:(id:string)=>void){this.arms++;this.drainFn=onDrain;}
  enqueue(id:string,b:Uint8Array,max:number){assert(b.some(n=>n===17));assert(b.length<=STREAM_PACKET_BYTES);if(this.badBuffer||this.bufferedMs+b.length/32>max)throw Error('backpressure');this.id=id;this.bufferedMs+=b.length/32;this.chunks++;}
  stop(){this.stops++;const m=this.playedMs;this.bufferedMs=0;this.playedMs=0;this.id=undefined;return m;}
  snapshot():PlaybackState{return{replyId:this.id,bufferedMs:this.bufferedMs,playedMs:this.playedMs,scheduledChunks:this.chunks,stoppedChunks:this.stops};}
  drain(){const id=this.id;this.bufferedMs=0;if(id)this.drainFn?.(id);}
  close(){this.closes++;this.stop();}
}
async function until(pred:()=>boolean,what='condition'){const end=Date.now()+2500;while(!pred()){if(Date.now()>end)throw Error('Timed out: '+what);await wait(5);}}
async function setup(options:Partial<CallFixtureOptions>={}) {
  const server=createServer();const wss=new WebSocketServer({server,path:'/merlin-call-fixture',maxPayload:65536});
  let socket:any,connections=0,closed=0,owner=true;const controls:unknown[]=[];const audio:Buffer[]=[];
  const player=new Player();
  wss.on('connection',(ws:any)=>{connections++;socket=ws;ws.on('close',()=>closed++);
    ws.on('message',(raw:Buffer,binary:boolean)=>{if(binary)audio.push(Buffer.from(raw));else{controls.push(JSON.parse(raw.toString()));ws.send(JSON.stringify({type:'SettingsApplied'}));}});
    ws.send(JSON.stringify({type:'Welcome',request_id:'local-fixture'}));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const addr=server.address();assert(addr&&typeof addr!=='string');
  const endpoint='ws://127.0.0.1:'+addr.port+'/merlin-call-fixture';
  const call=new LoopbackCallFixtureSession({endpoint,sessionId:'fixture-call',scope,canUse:()=>owner,playback:player,sessionMs:3000,idleMs:1500,...options});
  const emit=(v:unknown)=>socket.send(JSON.stringify(v));
  const bytes=(b=pcm())=>socket.send(b);
  const start=async()=>{await call.start(confirmation);await until(()=>call.snapshot().phase==='listening','settings acknowledged');};
  const user=async(text:string)=>{
    emit({type:'UserStartedSpeaking'});emit({type:'ConversationText',role:'user',content:text});
    await until(()=>call.snapshot().draft?.text===text,'transcript');
  };
  const close=async()=>{call.stop();for(const s of wss.clients)s.terminate();await new Promise<void>(resolve=>wss.close(()=>resolve()));await new Promise<void>(resolve=>server.close(()=>resolve()));};
  return{call,player,controls,audio,endpoint,start,user,emit,bytes,close,revoke:()=>{owner=false;},connections:()=>connections,closed:()=>closed};
}
test('loopback only, exact owner consent before any connection or playback',async()=>{
  assert.throws(()=>new LoopbackCallFixtureSession({endpoint:'wss://agent.deepgram.com/v1/agent/converse',sessionId:'fixture-call',scope,canUse:()=>true,playback:new Player()}),/local call fixture/);
  const f=await setup();try{
    await assert.rejects(f.call.start({...confirmation,actorId:'other'}),/confirmation/);assert.equal(f.connections(),0);assert.equal(f.player.arms,0);
    await f.start();assert.equal(f.connections(),1);assert.deepEqual(f.controls,[fixedCallFixtureSettings()]);
    const settings=JSON.stringify(f.controls);assert(!/token|functions|endpoint|credential/i.test(settings));assert(settings.includes('aura-2-draco-en'));
    await assert.rejects(f.call.start(confirmation),/fresh/);
  }finally{await f.close();}
});
test('actual socket automatic synthetic reply, duplicate final is not a second turn, explicit review remains separate',async()=>{
  const f=await setup();try{
    await f.start();f.call.sendInput(pcm());await until(()=>f.audio.length===1,'PCM transferred');
    assert.deepEqual(f.audio[0],Buffer.from(pcm()));await f.user('Show me the button.');
    f.emit({type:'ConversationText',role:'user',content:'Show me the button.'});
    f.emit({type:'AgentThinking',content:'never expose raw reasoning'});
    f.emit({type:'ConversationText',role:'assistant',content:'I can describe it.'});
    f.emit({type:'AgentStartedSpeaking'});f.bytes();f.emit({type:'AgentAudioDone'});
    await until(()=>f.call.snapshot().phase==='draining','audio done');assert.equal(f.player.chunks,1);
    assert.equal(f.call.snapshot().replyDelivery,'not-verified');assert.equal(f.call.snapshot().draft?.turn,1);assert(!JSON.stringify(f.call.snapshot()).includes('raw reasoning'));
    const d=f.call.snapshot().draft!;
    assert.throws(()=>f.call.reviewFinal({...d,text:'mutated',confirm:true}));
    assert.deepEqual(f.call.reviewFinal({...d,confirm:true}),{...scope,...d,reviewed:true});
    assert.throws(()=>f.call.reviewFinal({...d,confirm:true}));
    f.player.drain();assert.equal(f.call.snapshot().phase,'listening');assert.equal(f.call.snapshot().replyDelivery,'audio-drained');
    // Nothing beyond fixed settings and PCM ever leaves the socket.
    assert.equal(f.controls.length,1);
    f.call.stop();assert.equal(f.call.snapshot().draft,undefined);assert.equal(f.call.snapshot().replyText,undefined);
  }finally{await f.close();}
});
test('barge-in clears audible queue immediately, ignores late untagged output until new response',async()=>{
 const f=await setup();try{
   await f.start();await f.user('First turn.');
   f.emit({type:'AgentStartedSpeaking'});f.bytes();
   await until(()=>f.player.chunks===1,'queued output');
   f.emit({type:'UserStartedSpeaking'});await until(()=>f.call.snapshot().turn===2,'interruption');
   assert.equal(f.player.bufferedMs,0);assert.equal(f.call.snapshot().interruptedReplies,1);
   f.bytes();f.emit({type:'AgentAudioDone'});f.emit({type:'ConversationText',role:'user',content:'Wait, second turn.'});
   await until(()=>f.call.snapshot().draft?.turn===2,'new final');
   assert.equal(f.call.snapshot().ignoredReplyPackets,1);assert.equal(f.player.chunks,1);
   f.emit({type:'AgentStartedSpeaking'});f.bytes();f.emit({type:'ConversationText',role:'assistant',content:'Yes, I am listening.'});f.emit({type:'AgentAudioDone'});
   await until(()=>f.call.snapshot().phase==='draining','second reply');assert.equal(f.player.chunks,2);
   f.player.drain();assert.equal(f.call.snapshot().phase,'listening');
 }finally{await f.close();}
});
test('out-of-order provider events and function requests stop without dispatch or private disclosure',async()=>{
 for(const event of [{type:'AgentStartedSpeaking'},{type:'FunctionCallRequest',functions:[{name:'execute',arguments:'private'}]},
  {type:'UpdateThink',think:{provider:{model:'other'}}},{type:'ConversationText',role:'assistant',content:'unexpected'}]){
   const f=await setup();try{await f.start();f.emit(event);await until(()=>f.call.snapshot().phase==='error','unsupported provider event');assert.equal(f.call.snapshot().reason,'invalid-provider-event');assert.equal(f.controls.length,1);assert(!JSON.stringify(f.call.snapshot()).includes('private'));}finally{await f.close();}
 }
});
test('revoked owner, idle and deadline close independently and clear the transient draft',async()=>{
 const f=await setup();try{await f.start();await f.user('Private draft.');f.revoke();await until(()=>f.call.snapshot().phase==='closed','role check');assert.equal(f.call.snapshot().reason,'owner-scope-lost');assert.equal(f.call.snapshot().draft,undefined);await until(()=>f.closed()===1,'closed socket');}
 finally{await f.close();}
 const idle=await setup({idleMs:250,sessionMs:1000});try{await idle.start();for(let i=0;i<6;i++){idle.call.sendInput(pcm());await wait(50);}await until(()=>idle.call.snapshot().phase==='closed','idle');assert.equal(idle.call.snapshot().reason,'idle-limit');}finally{await idle.close();}
 const deadline=await setup({sessionMs:250,idleMs:250});try{await deadline.start();await until(()=>deadline.call.snapshot().phase==='closed','deadline');assert.equal(deadline.call.snapshot().reason,'session-limit');}finally{await deadline.close();}
});
test('PCM backpressure, conflicting final and malformed audio fail closed',async()=>{
 const f=await setup();try{await f.start();await f.user('First.');f.emit({type:'ConversationText',role:'user',content:'Conflicting.'});await until(()=>f.call.snapshot().phase==='error');assert.equal(f.call.snapshot().draft,undefined);}finally{await f.close();}
 const g=await setup();try{await g.start();await g.user('Voice.');g.player.badBuffer=true;g.emit({type:'AgentStartedSpeaking'});g.bytes();await until(()=>g.call.snapshot().phase==='error');assert.equal(g.player.bufferedMs,0);}finally{await g.close();}
 const h=await setup();try{await h.start();h.bytes(new Uint8Array(3));await until(()=>h.call.snapshot().phase==='error');assert.equal(h.player.chunks,0);}finally{await h.close();}
});
test('empty output cannot claim playback drained and owner snapshot checks scope immediately',async()=>{
 const f=await setup();try{
   await f.start();await f.user('No empty audio.');
   f.emit({type:'AgentStartedSpeaking'});f.emit({type:'AgentAudioDone'});
   await until(()=>f.call.snapshot().phase==='error');
   assert.equal(f.call.snapshot().replyDelivery,undefined);
 }finally{await f.close();}
 const g=await setup();try{
   await g.start();await g.user('Owner-only draft.');g.revoke();
   assert.equal(g.call.snapshot().phase,'closed');assert.equal(g.call.snapshot().draft,undefined);
 }finally{await g.close();}
});
