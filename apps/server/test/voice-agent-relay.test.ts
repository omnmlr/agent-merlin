import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {WebSocket,WebSocketServer} from 'ws';
import {OfflineVoiceAgentRelay} from '../src/voice-agent-relay.ts';
import type {LocalVoiceAgentTransport} from '../src/voice-agent-relay.ts';
import {fixedCallFixtureSettings} from '../../../packages/voice-runtime/src/call-fixture.ts';
import {STREAM_PACKET_BYTES} from '../../../packages/voice-runtime/src/stream-types.ts';

const scope={projectId:'p',tenantId:'t',actorId:'owner',sessionId:'call',sourceGeneration:1};
const confirmation={...scope,mode:'local-synthetic' as const,confirmAudioSend:true as const,confirmAutomaticReply:true as const};
const marker=()=>new Uint8Array(STREAM_PACKET_BYTES).fill(17);
async function until(pred:()=>boolean){const deadline=Date.now()+2500;while(!pred()){if(Date.now()>deadline)throw Error('Timeout');await sleep(5);}}
async function fixture(){
 const server=createServer();const wss=new WebSocketServer({server,maxPayload:65536});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const addr=server.address();assert(addr&&typeof addr==='object');
 const endpoint='ws://127.0.0.1:'+addr.port;
 let socket:WebSocket|undefined,client:WebSocket|undefined,connections=0,closed=0,frames=0,owner=true,now=1000,buffer=0;
 const controls:unknown[]=[];const input:Buffer[]=[];
 wss.on('connection',ws=>{connections++;socket=ws;ws.on('close',()=>closed++);
  ws.on('message',(raw,binary)=>{
   const b=Buffer.isBuffer(raw)?raw:Buffer.from(raw as ArrayBuffer);
   if(binary)input.push(Buffer.from(b));
   else {const value=JSON.parse(b.toString());controls.push(value);if(value.type==='Settings')ws.send(JSON.stringify({type:'SettingsApplied'}));}
  });
 });
 const transport:LocalVoiceAgentTransport={kind:'local-synthetic',
  open(h){client=new WebSocket(endpoint,{maxPayload:65536});client.on('message',(raw,binary)=>{const b=Buffer.isBuffer(raw)?raw:Buffer.from(raw as ArrayBuffer);h.frame(binary?new Uint8Array(b):b.toString());frames++;});client.on('error',()=>h.failed());client.on('close',()=>h.closed());},
  send(p){assert(client?.readyState===WebSocket.OPEN);client.send(p);},
  bufferedBytes(){return buffer+(client?.bufferedAmount??0);},close(){client?.terminate();}
 };
 const opts={enabled:true as const,scope,confirmation,current:()=>owner,transport,clock:()=>now};
 let relay:OfflineVoiceAgentRelay|undefined;
 const open=async()=>{relay=new OfflineVoiceAgentRelay(opts);await until(()=>connections===1);return relay;};
 const emit=(v:object)=>socket!.send(JSON.stringify(v));
 const emitAudio=()=>socket!.send(Buffer.alloc(STREAM_PACKET_BYTES));
 const connect=async()=>{const r=await open();emit({type:'Welcome',request_id:'fixture'});await until(()=>r.snapshot().phase==='listening');return r;};
 const reply=async()=>{emit({type:'UserStartedSpeaking'});emit({type:'ConversationText',role:'user',content:'Synthetic requested change'});emit({type:'AgentThinking',content:'private diagnostic'});emit({type:'ConversationText',role:'assistant',content:'Synthetic response only'});emit({type:'AgentStartedSpeaking'});socket!.send(Buffer.alloc(STREAM_PACKET_BYTES));await until(()=>relay!.snapshot().queuedAudioBytes===STREAM_PACKET_BYTES);};
 const drain=()=>{const out=[];for(let e=relay!.take(scope);e;e=relay!.take(scope))out.push(e);return out;};
 return {opts,open,connect,emit,emitAudio,reply,drain,controls,input,connections:()=>connections,closed:()=>closed,frames:()=>frames,advance:(ms:number)=>{now+=ms;},revoke:()=>{owner=false;},backpressure:()=>{buffer=65536;},
  async close(){relay?.revoke();for(const ws of wss.clients)ws.terminate();await new Promise<void>(resolve=>wss.close(()=>resolve()));await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}
test('real loopback handshake sends nothing before Welcome, only fixed Settings then exact synthetic marker',async()=>{
 const f=await fixture();try{
  assert.throws(()=>new OfflineVoiceAgentRelay({...f.opts,confirmation:{...confirmation,actorId:'wrong'}}));
  assert.equal(f.connections(),0);
  const r=await f.open();assert.equal(r.sendSyntheticInput(scope,marker()),false);assert.deepEqual(f.controls,[]);
  f.emit({type:'Welcome',request_id:'fixture'});await until(()=>r.snapshot().phase==='listening');
  assert.deepEqual(f.controls,[fixedCallFixtureSettings()]);
  assert.equal(r.sendSyntheticInput({...scope,sessionId:'other'},marker()),false);
  assert.equal(r.sendSyntheticInput(scope,marker()),true);await until(()=>f.input.length===1);assert.deepEqual(f.input[0],Buffer.from(marker()));
  assert(!/functions|endpoint|authorization|token/i.test(JSON.stringify(f.controls)));
  await f.reply();f.emit({type:'AgentAudioDone'});await until(()=>r.snapshot().phase==='draining');
  assert.equal(r.playbackDrained(scope,1),false);
  const events=f.drain();assert(events.some(e=>e.kind==='user-draft'));assert(events.some(e=>e.kind==='audio'));assert(!JSON.stringify(events).includes('private diagnostic'));
  assert.equal(r.playbackDrained(scope,1),true);assert.equal(r.snapshot().phase,'listening');
  assert.equal(r.hangup(scope),true);await until(()=>f.closed()===1);assert.equal(r.snapshot().wireClosed,true);
 }finally{await f.close();}
});
test('barge-in destroys source, clears queued audio and fences old output (no implicit reconnect)',async()=>{
 const f=await fixture();try{
  const r=await f.connect();await f.reply();f.emit({type:'UserStartedSpeaking'});f.emit({type:'AgentAudioDone'});
  await until(()=>r.snapshot().wireClosed);await until(()=>f.closed()===1);
  assert.equal(r.snapshot().phase,'interrupted');assert.equal(r.snapshot().reason,'fresh-source-required');
  assert.deepEqual(f.drain().map(e=>e.kind),['interrupt']);
  assert.equal(r.sendSyntheticInput(scope,marker()),false);assert.equal(f.connections(),1);
 }finally{await f.close();}
});
test('owner scope loss before release destroys socket, clears queued draft/audio, never dispatches tools',async()=>{
 const f=await fixture();try{const r=await f.connect();await f.reply();f.revoke();assert.equal(r.take(scope),undefined);await until(()=>f.closed()===1);assert.equal(r.snapshot().phase,'closed');}finally{await f.close();}
 const g=await fixture();try{const r=await g.connect();g.emit({type:'FunctionCallRequest',functions:[{name:'execute'}]});await until(()=>r.snapshot().wireClosed);assert.deepEqual(g.controls,[fixedCallFixtureSettings()]);assert.equal(r.take(scope),undefined);assert.equal(r.snapshot().phase,'error');}finally{await g.close();}
});
test('bounded send, non-synthetic samples, idle, and fixed KeepAlive do not extend session',async()=>{
 const f=await fixture();try{const r=await f.connect();f.backpressure();assert.equal(r.sendSyntheticInput(scope,marker()),false);assert.equal(r.snapshot().reason,'output-bound');await until(()=>f.closed()===1);}finally{await f.close();}
 const g=await fixture();try{const r=await g.connect();assert.equal(r.sendSyntheticInput(scope,new Uint8Array(STREAM_PACKET_BYTES)),false);assert.equal(r.snapshot().reason,'input-bound');}finally{await g.close();}
 const h=await fixture();try{const r=await h.connect();h.advance(5000);await until(()=>h.controls.length===2);assert.deepEqual(h.controls[1],{type:'KeepAlive'});h.advance(5000);await until(()=>r.snapshot().wireClosed);assert.equal(r.snapshot().phase,'closed');}finally{await h.close();}
});

test('real loopback early AgentThinking and resumed utterance remain listening until confirmed user text',async()=>{
 const f=await fixture();try{
  const r=await f.connect();f.drain();let n=f.frames();
  f.emit({type:'UserStartedSpeaking'});f.emit({type:'AgentThinking',content:'unconfirmed private draft'});
  await until(()=>f.frames()>=n+2);
  assert.equal(r.snapshot().phase,'listening');assert.equal(r.snapshot().turn,1);assert.equal(r.snapshot().queuedAudioBytes,0);
  assert.deepEqual(f.drain().map(e=>e.kind),['status']);
  n=f.frames();f.emit({type:'UserStartedSpeaking'});f.emit({type:'AgentThinking',content:'another speculative thought'});
  await until(()=>f.frames()>=n+2);assert.equal(r.snapshot().phase,'listening');assert.equal(r.snapshot().turn,1);
  assert.deepEqual(f.drain(),[]);assert.equal(r.snapshot().wireClosed,false);
  f.emit({type:'ConversationText',role:'user',content:'Confirmed full synthetic sentence',conversational_behavior:'default'});
  f.emit({type:'ConversationText',role:'assistant',content:'Confirmed turn response'});f.emit({type:'AgentStartedSpeaking'});
  await until(()=>r.snapshot().phase==='speaking');
  const events=f.drain();assert.deepEqual(events.map(e=>e.kind),['user-draft','status','assistant-text','status']);
  assert(!JSON.stringify(events).includes('private draft'));assert(!JSON.stringify(events).includes('speculative thought'));
  f.emit({type:'UserStartedSpeaking'});await until(()=>r.snapshot().wireClosed);assert.equal(r.snapshot().reason,'fresh-source-required');
  assert.deepEqual(f.drain().map(e=>e.kind),['interrupt']);
 }finally{await f.close();}
});
test('preconfirmation assistant text, speaking, tool, partial and nonstandard text events fail closed',async()=>{
 const cases=[
  {type:'ConversationText',role:'assistant',content:'Unconfirmed model output'},
  {type:'AgentStartedSpeaking'},
  {type:'FunctionCallRequest',functions:[{name:'execute'}]},
  {type:'ConversationText',role:'user',content:'Partial',is_final:false},
  {type:'ConversationText',role:'user',content:'Not standard',conversational_behavior:'backchannel'},
 ];
 for(const bad of cases){
  const f=await fixture();try{const r=await f.connect();f.emit({type:'UserStartedSpeaking'});f.emit({type:'AgentThinking',content:'speculative'});f.emit(bad);
   await until(()=>r.snapshot().wireClosed);assert.equal(r.snapshot().phase,'error');assert.equal(r.take(scope),undefined);assert.deepEqual(f.controls,[fixedCallFixtureSettings()]);
  }finally{await f.close();}
 }
});
test('raw provider PCM during speculative window is never released',async()=>{
 const f=await fixture();try{
  const r=await f.connect();f.emit({type:'UserStartedSpeaking'});f.emit({type:'AgentThinking',content:'speculative'});
  f.emitAudio();await until(()=>r.snapshot().wireClosed);assert.equal(r.snapshot().phase,'error');assert.equal(r.snapshot().queuedAudioBytes,0);
  assert.deepEqual(f.drain(),[]);
 }finally{await f.close();}
});
test('early thinking without active turn fails, and speculative events do not renew consent/idle',async()=>{
 const f=await fixture();try{const r=await f.connect();f.emit({type:'AgentThinking',content:'unsolicited'});await until(()=>r.snapshot().wireClosed);assert.equal(r.snapshot().phase,'error');}finally{await f.close();}
 const g=await fixture();try{
  const r=await g.connect();let n=g.frames();g.emit({type:'UserStartedSpeaking'});await until(()=>g.frames()>=n+1);
  g.advance(9000);n=g.frames();g.emit({type:'AgentThinking',content:'speculative'});await until(()=>g.frames()>=n+1);
  assert.equal(r.snapshot().phase,'listening');g.advance(1000);await until(()=>r.snapshot().wireClosed);assert.equal(r.snapshot().phase,'closed');
 }finally{await g.close();}
 const h=await fixture();try{
  const r=await h.connect();let n=h.frames();h.emit({type:'UserStartedSpeaking'});h.emit({type:'AgentThinking',content:'speculative'});await until(()=>h.frames()>=n+2);
  h.revoke();assert.equal(r.take(scope),undefined);await until(()=>r.snapshot().wireClosed);assert.equal(r.snapshot().phase,'closed');
 }finally{await h.close();}
});
