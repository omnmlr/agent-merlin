import { test } from 'node:test';
import assert from 'node:assert/strict';
import { observedWork,presenceState } from '../src/presence.ts';
import type { WorkspaceEvent } from '../src/types.ts';
import type { Agent } from '../src/managed.ts';

const event=(type:string,seq:number,payload:Record<string,unknown>={},source:WorkspaceEvent['source']='system'):WorkspaceEvent=>
  ({id:'e-'+seq,projectId:'project',timestamp:'2026-12-27T00:00:00Z',source,type,seq,payload:{provider:'codex',mode:'fixture',sessionId:'session',threadId:'thread',adapterEventId:'adapter-'+seq,turnId:'turn',...payload}});
const idle={events:[] as WorkspaceEvent[],status:'live' as const,recording:false,busy:false,confirmed:false,fixture:false,loading:false};
const started=event('agent.turn.started',1);
test('presence never treats user data or a missing trusted adapter event as an active turn',()=>{
  assert.equal(presenceState(idle).phase,'idle');
  assert.equal(observedWork([{...started,source:'user'}]),undefined);
  assert.equal(observedWork([{...started,payload:{...started.payload,adapterEventId:null}}]),undefined);
  const active=presenceState({...idle,events:[started]});
  assert.equal(active.phase,'working');assert.match(active.detail,/Synthetic worker · no inference/);
  assert.equal(presenceState({...idle,events:[started],status:'reconnecting'}).phase,'waiting');
  assert.equal(presenceState({...idle,events:[started,event('agent.session.detached',2)]}).phase,'idle');
  assert.equal(presenceState({...idle,events:[started,event('agent.connection.disconnected',2)]}).phase,'idle');
});
test('approval and interruption are waiting states, and completion never claims the task succeeded',()=>{
  const approval=event('agent.approval.requested',2,{approvalId:'approval'},'agent');
  assert.equal(presenceState({...idle,events:[started,approval]}).phase,'review');
  assert.equal(presenceState({...idle,events:[started,approval,event('agent.approval.resolved',3,{approvalId:'approval'})]}).phase,'working');
  const interrupt=event('agent.turn.cancelRequested',3);
  assert.equal(presenceState({...idle,events:[started,approval,interrupt]}).label,'Interrupt requested');
  assert.equal(presenceState({...idle,events:[started,event('agent.turn.cancelUncertain',2)]}).label,'Outcome uncertain');
  assert.equal(presenceState({...idle,events:[started,event('agent.turn.interrupted',2)]}).phase,'idle');
  assert.equal(presenceState({...idle,events:[started,event('agent.turn.completed',2)],completed:'fixture'}).label,'Turn completed');
});
test('recording, Core request and explicit managed observation drive actual presentation only',()=>{
  assert.equal(presenceState({...idle,recording:true}).phase,'recording');
  assert.equal(presenceState({...idle,busy:true}).detail,'Core request');
  assert.equal(presenceState({...idle,confirmed:true}).label,'Confirmed');
  const agent:Agent={provider:'codex',mode:'fixture',projectId:'project',sessionId:'session',workerId:'worker',threadId:'thread',activeTurnId:'turn',lastTurnId:'turn',phase:'running',queue:[],updatedAt:'2026-12-27T00:00:00Z',providerVerified:false,connection:'attached'};
  assert.equal(presenceState({...idle,managed:agent}).phase,'working');
  assert.equal(presenceState({...idle,managed:{...agent,connection:'detached'}}).phase,'idle');
  assert.equal(presenceState({...idle,managed:{...agent,phase:'cancel-requested'}}).phase,'waiting');
  assert.equal(presenceState({...idle,fixture:true,status:'fixture'}).detail,'Local fixture · no agent');
});

test('actual voice phases map to honest presence, never fake streaming or an agent prompt',()=>{
  for(const [voice,expected] of [
    [{phase:'requesting-permission',mode:'local'},'Microphone permission'],
    [{phase:'recording',mode:'local'},'Recording'],
    [{phase:'preview',mode:'fixture'},'Review recording'],
    [{phase:'approved',mode:'fixture'},'Take approved locally'],
    [{phase:'transcribing',mode:'fixture'},'Transcribing'],
    [{phase:'transcript-ready',mode:'fixture'},'Transcript ready'],
    [{phase:'uncertain',mode:'live'},'Outcome uncertain'],
    [{phase:'complete-no-transcript',mode:'fixture'},'Transcript unavailable'],
  ] as const)assert.equal(presenceState({...idle,voice}).label,expected);
  assert.match(presenceState({...idle,voice:{phase:'transcribing',mode:'fixture'}}).detail,/no live provider/);
  assert.equal(presenceState({...idle,voice:{phase:'approved',mode:'live'}}).detail,'Not yet uploaded');
});
