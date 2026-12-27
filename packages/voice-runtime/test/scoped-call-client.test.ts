import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {setTimeout as wait} from 'node:timers/promises';
import {ScopedSyntheticCallClient} from '../src/scoped-call-client.ts';
import type {ScopedCallConfirmation,ScopedCallScope} from '../src/scoped-call-client.ts';
import type {StreamingReplyPlayback,PlaybackState} from '../src/stream-types.ts';
import {STREAM_PACKET_BYTES} from '../src/stream-types.ts';
const {WebSocketServer}=createRequire(import.meta.url)('ws');
const scope:ScopedCallScope={projectId:'p',tenantId:'t',actorId:'owner',sessionId:'local-scoped',sourceGeneration:2};
const consent:ScopedCallConfirmation={...scope,mode:'local-synthetic',confirmSyntheticInput:true,confirmAutomaticReply:true};
const silent=()=>Array.from(new Uint8Array(STREAM_PACKET_BYTES));
class Playback implements StreamingReplyPlayback{
  id?:string;chunks=0;stopped=0;buffered=0;armed=0;closed=0;drainFn?:(id:string)=>void;
  async arm(_signal:AbortSignal,onDrain:(id:string)=>void){this.armed++;this.drainFn=onDrain;}
  enqueue(id:string,pcm:Uint8Array,max:number){assert(pcm.every(b=>b===0));assert(this.buffered+pcm.length/32<=max);this.id=id;this.chunks++;this.buffered+=pcm.length/32;}
  stop(){this.id=undefined;if(this.buffered)this.stopped++;this.buffered=0;return 0;}
  snapshot():PlaybackState{return{replyId:this.id,bufferedMs:this.buffered,playedMs:0,scheduledChunks:this.chunks,stoppedChunks:this.stopped};}
  close(){this.closed++;this.stop();}
  drain(){const id=this.id;this.buffered=0;if(id)this.drainFn?.(id);}
}
async function until(fn:()=>boolean){const end=Date.now()+2500;while(!fn()){if(Date.now()>end)throw Error('Timed out');await wait(5);}}
async function setup(enabled=true){
 const server=createServer(),wss=new WebSocketServer({server,path:'/merlin-scoped-call-fixture',maxPayload:16_384});
 let socket:any,seq=0,connections=0,closed=0,owner=true;const received:any[]=[];const player=new Playback();
 wss.on('connection',(ws:any)=>{socket=ws;connections++;ws.on('close',()=>closed++);ws.on('message',(b:Buffer)=>received.push(JSON.parse(b.toString())));});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const a=server.address();assert(a&&typeof a!=='string');
 const endpoint='ws://127.0.0.1:'+a.port+'/merlin-scoped-call-fixture';
 const client=new ScopedSyntheticCallClient({enabled,endpoint,scope,playback:player,current:()=>owner});
 const emit=(kind:string,turn:number,extra:Record<string,unknown>={})=>socket.send(JSON.stringify({kind,scope,turn,sequence:++seq,...extra}));
 const start=async()=>{await client.start(consent);await until(()=>received.length>0);emit('status',0,{phase:'listening'});await until(()=>client.snapshot().phase==='listening');};
 const thinking=async()=>{emit('status',1,{phase:'listening'});emit('user-draft',1,{text:'Synthetic draft.'});emit('status',1,{phase:'thinking'});await until(()=>client.snapshot().phase==='thinking');};
 const reply=async()=>{await thinking();emit('assistant-text',1,{text:'Synthetic response.',delivery:'unverified'});emit('status',1,{phase:'speaking'});emit('audio',1,{pcm:silent()});await until(()=>player.chunks===1);};
 const close=async()=>{client.stop();for(const ws of wss.clients)ws.terminate();await new Promise<void>(r=>wss.close(()=>r()));await new Promise<void>(r=>server.close(()=>r()));};
 return{client,player,received,emit,start,thinking,reply,close,connections:()=>connections,closed:()=>closed,revoke:()=>{owner=false;},drop:()=>socket.close(),endpoint};
}
test('disabled and inexact consent open neither socket nor playback',async()=>{
 const f=await setup(false);try{await assert.rejects(f.client.start(consent),/consent/);assert.equal(f.connections(),0);assert.equal(f.player.armed,0);}finally{await f.close();}
 const g=await setup();try{await assert.rejects(g.client.start({...consent,sourceGeneration:1}),/consent/);assert.throws(()=>new ScopedSyntheticCallClient({enabled:true,endpoint:'wss://agent.deepgram.com/v1',scope,current:()=>true}),/local synthetic/);assert.equal(g.connections(),0);assert.equal(g.player.armed,0);}finally{await g.close();}
});
test('real loopback, explicit mute/input, typed status, local drain acknowledgement and host completion',async()=>{
 const f=await setup();try{await f.start();assert.deepEqual(f.received[0],{type:'start',mode:'local-synthetic',confirmSyntheticInput:true,confirmAutomaticReply:true,scope});
  assert.equal(f.client.setMuted(true),true);assert.equal(f.client.sendSyntheticInput(),false);assert.equal(f.client.setMuted(false),true);assert.equal(f.client.sendSyntheticInput(),true);await until(()=>f.received.length===2);assert.deepEqual(f.received[1],{type:'synthetic-input',scope});
  await f.reply();f.emit('status',1,{phase:'draining'});await until(()=>f.client.snapshot().phase==='draining');assert.equal(f.received.length,2);assert.equal(f.client.snapshot().replyTextDelivery,'unverified');
  f.player.drain();await until(()=>f.received.length===3);assert.deepEqual(f.received[2],{type:'playback-drained',scope,turn:1});assert.equal(f.client.snapshot().phase,'draining');
  f.emit('status',1,{phase:'listening'});await until(()=>f.client.snapshot().phase==='listening');
  f.client.stop();assert.equal(f.client.snapshot().userDraft,undefined);assert.equal(f.client.snapshot().replyText,undefined);assert.equal(f.client.snapshot().freshSourceRequired,true);await until(()=>f.closed()===1);
 }finally{await f.close();}
});
test('explicit and host interruption stop queue, retire source, block late events',async()=>{
 for(const host of [false,true]){
  const f=await setup();try{await f.start();await f.reply();assert(f.player.buffered>0);
   if(host)f.emit('interrupt',1,{requireFreshSource:true});else assert(f.client.interrupt());
   await until(()=>f.client.snapshot().phase==='interrupted');assert.equal(f.player.buffered,0);assert.equal(f.player.stopped,1);
   assert.equal(f.client.snapshot().freshSourceRequired,true);assert.equal(f.client.snapshot().replyText,undefined);
   await assert.rejects(f.client.start(consent),/consent/);assert.equal(f.player.chunks,1);assert(!f.client.sendSyntheticInput());await until(()=>f.closed()===1);
  }finally{await f.close();}
 }
});
test('stale/foreign generations, invalid PCM and sequence gaps close without scheduling',async()=>{
 for(const extra of [{scope:{...scope,sourceGeneration:1}},{scope:{...scope,actorId:'foreign'}},{pcm:[1,2]},{sequence:20},{pcm:[0]}]){
  const f=await setup();try{await f.start();await f.thinking();f.emit('status',1,{phase:'speaking'});f.emit('audio',1,{pcm:silent(),...extra});await until(()=>f.client.snapshot().phase==='error');assert.equal(f.player.chunks,0);assert.equal(f.player.buffered,0);assert.equal(f.client.snapshot().userDraft,undefined);}finally{await f.close();}
 }
});
test('duplicate current-frame sequence never repeats PCM; revoke or disconnect stops queue',async()=>{
 for(const revoke of [false,true]){
  const f=await setup();try{await f.start();await f.reply();f.emit('audio',1,{pcm:silent(),sequence:5});await until(()=>f.client.snapshot().ignoredFrames===1);assert.equal(f.player.chunks,1);
   if(revoke)f.revoke();else f.drop();await until(()=>f.client.snapshot().phase==='closed');assert.equal(f.player.buffered,0);assert.equal(f.client.snapshot().replyText,undefined);assert.equal(f.player.stopped,1);
  }finally{await f.close();}
 }
});
