import test from 'node:test';
import assert from 'node:assert/strict';
import {ProviderConversation} from '../src/provider-conversation.ts';
const scope={projectId:'p',tenantId:'t',actorId:'owner',sessionId:'call',sourceGeneration:1};
function fixture(){
 let now=1000,allowed=true,sequence=0;
 const boundary=new ProviderConversation({scope,confirmSynthetic:true,current:()=>allowed,clock:()=>now});
 const send=(payload:unknown)=>boundary.receive({scope,sequence:++sequence,payload:payload instanceof Uint8Array?payload:JSON.stringify(payload)});
 const drain=()=>{const events=[];for(let e=boundary.take(scope);e;e=boundary.take(scope))events.push(e);return events;};
 const start=()=>{send({type:'Welcome',request_id:'fixture'});send({type:'SettingsApplied'});};
 const user=()=>{send({type:'UserStartedSpeaking'});send({type:'ConversationText',role:'user',content:'Synthetic draft'});};
 const reply=()=>{send({type:'AgentThinking',content:'private reasoning'});send({type:'ConversationText',role:'assistant',content:'Synthetic reply'});send({type:'AgentStartedSpeaking'});send(new Uint8Array(320));};
 return {boundary,send,drain,start,user,reply,revoke:()=>{allowed=false;},advance:(ms:number)=>{now+=ms;},seq:()=>sequence};
}
test('typed projection suppresses diagnostic reasoning, preserves drafts and distinguishes wire completion from playback',()=>{
 const f=fixture();f.start();f.user();f.reply();f.send({type:'AgentAudioDone'});
 assert.equal(f.boundary.snapshot().phase,'draining');
 assert.equal(f.boundary.playbackDrained(scope,1),false);
 const events=f.drain();assert.deepEqual(events.map(e=>e.kind),['status','status','user-draft','status','assistant-text','status','audio','status']);
 assert(!JSON.stringify(events).includes('private reasoning'));assert.equal(f.boundary.playbackDrained(scope,1),true);
 assert.equal(f.boundary.snapshot().phase,'listening');
});
test('barge-in clears queued text/audio and blocks all later untagged frames',()=>{
 const f=fixture();f.start();f.user();f.reply();f.send({type:'UserStartedSpeaking'});
 f.send(new Uint8Array(320));f.send({type:'AgentAudioDone'});
 const events=f.drain();assert.deepEqual(events.map(e=>e.kind),['interrupt']);assert.equal(f.boundary.snapshot().phase,'interrupted');
});
test('foreign scope/generation and replay cannot release or alter the current call; sequence gaps fail closed',()=>{
 const f=fixture();f.start();f.boundary.receive({scope:{...scope,sourceGeneration:2},sequence:99,payload:'{}'});
 f.boundary.receive({scope,sequence:1,payload:'{}'});assert.equal(f.boundary.snapshot().phase,'listening');
 assert.equal(f.boundary.take({...scope,actorId:'other'}),undefined);
 f.boundary.receive({scope,sequence:f.seq()+2,payload:'{}'});assert.equal(f.boundary.snapshot().phase,'error');assert.deepEqual(f.drain(),[]);
});
test('scope revoked before release, idle limits, unsupported calls and malformed audio clear all queued output',()=>{
 const f=fixture();f.start();f.user();f.reply();f.revoke();assert.deepEqual(f.drain(),[]);assert.equal(f.boundary.snapshot().phase,'closed');
 const g=fixture();g.start();g.advance(10000);assert.equal(g.boundary.snapshot().phase,'closed');
 for(const payload of [{type:'FunctionCallRequest',functions:[{name:'execute'}]},{type:'UpdateThink'},new Uint8Array(3),new Uint8Array(25602)]){
   const h=fixture();h.start();h.user();h.reply();h.send(payload);assert.equal(h.boundary.snapshot().phase,'error');assert.deepEqual(h.drain(),[]);
 }
});

test('empty audio done, oversized controls, conflicting finals and queued audio backpressure fail closed',()=>{
 for(const payload of [{type:'AgentAudioDone'},{type:'Warning',content:'x'.repeat(17000)},{type:'ConversationText',role:'user',content:'different'}]){
   const f=fixture();f.start();f.user();f.send({type:'AgentStartedSpeaking'});f.send(payload);
   assert.equal(f.boundary.snapshot().phase,'error');assert.deepEqual(f.drain(),[]);
 }
 const f=fixture();f.start();f.user();f.send({type:'AgentStartedSpeaking'});f.send(new Uint8Array(25600));f.send(new Uint8Array(2));assert.equal(f.boundary.snapshot().phase,'error');assert.deepEqual(f.drain(),[]);
});
