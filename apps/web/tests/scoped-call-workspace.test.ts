import test from 'node:test';
import assert from 'node:assert/strict';
import {scopedWorkspaceCallAllowed,scopedWorkspaceCallPresence} from '../src/scoped-call-workspace.ts';
import type {ScopedCallSnapshot,ScopedCallPhase} from '../../../packages/voice-runtime/src/scoped-call-client.ts';
const location={protocol:'http:',hostname:'127.0.0.1',port:'4969',search:'?fixture=1&call-demo=1&call-transport=1'};
test('transport entry requires explicit private development capability, fixture and exact loopback',()=>{
 assert(scopedWorkspaceCallAllowed(true,false,false,'1',location));
 assert(!scopedWorkspaceCallAllowed(false,false,false,'1',location));
 assert(!scopedWorkspaceCallAllowed(true,true,false,'1',location));
 assert(!scopedWorkspaceCallAllowed(true,false,true,'1',location));
 assert(!scopedWorkspaceCallAllowed(true,false,false,undefined,location));
 for(const change of [{search:'?fixture=1&call-demo=1'},{search:'?call-demo=1&call-transport=1'},{hostname:'localhost'},{hostname:'example.com'},{protocol:'https:'},{port:'80'}]){
   assert(!scopedWorkspaceCallAllowed(true,false,false,'1',{...location,...change}));
 }
});
test('presence states never imply microphone, live model or agent execution',()=>{
 const scope={projectId:'p',tenantId:'t',actorId:'a',sessionId:'s',sourceGeneration:1};const playback={bufferedMs:0,playedMs:0,scheduledChunks:0,stoppedChunks:0};
 for(const phase of ['idle','connecting','listening','thinking','speaking','draining','interrupted','error','closed'] as ScopedCallPhase[]){
   const snap:ScopedCallSnapshot={mode:'local-synthetic',scope,playback,phase,turn:0,muted:false,syntheticPulses:0,replyPackets:0,ignoredFrames:0,freshSourceRequired:false};
   const p=scopedWorkspaceCallPresence(snap);assert.notEqual(p.phase,'recording');assert(!/live agent|live call connected|microphone active/i.test(p.label));assert(p.label.length<28);
 }
 assert.equal(scopedWorkspaceCallPresence(null).label,'Consent required');
});
