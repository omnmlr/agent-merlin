import {test} from 'node:test';
import assert from 'node:assert/strict';
import {callReducer,idleCall,callRehearsalAllowed} from '../src/call-rehearsal.ts';
test('rehearsal requires explicit local dev fixture and is excluded from public/staging',()=>{
  assert(callRehearsalAllowed(true,false,false,'?fixture=1&call-demo=1'));
  for(const args of [[false,false,false],[true,true,false],[true,false,true]] as const)
    assert(!callRehearsalAllowed(...args,'?fixture=1&call-demo=1'));
  assert(!callRehearsalAllowed(true,false,false,'?fixture=1'));
});
test('call transitions and stale scheduled replies cannot survive interruption or hangup',()=>{
  const listening=callReducer(idleCall,{type:'join'});
  const thinking=callReducer(listening,{type:'turn'});
  const speaking=callReducer(thinking,{type:'reply',generation:thinking.generation});
  assert.equal(speaking.phase,'speaking');
  const interrupted=callReducer(speaking,{type:'interrupt'});
  assert.equal(interrupted.phase,'listening');
  assert.equal(callReducer(interrupted,{type:'drain',generation:speaking.generation}),interrupted);
  const ended=callReducer(interrupted,{type:'hangup'});
  const next=callReducer(ended,{type:'join'});
  assert.equal(callReducer(next,{type:'reply',generation:thinking.generation}),next);
});
test('mute disables simulated user input and quiet clears queued response',()=>{
  const listening=callReducer(idleCall,{type:'join'});
  const muted=callReducer(listening,{type:'mute'});
  assert.equal(callReducer(muted,{type:'turn'}),muted);
  const thinking=callReducer(listening,{type:'turn'});
  const quiet=callReducer(thinking,{type:'quiet'});
  assert.equal(quiet.phase,'quiet');
  assert.equal(callReducer(quiet,{type:'reply',generation:thinking.generation}),quiet);
  assert.equal(callReducer(quiet,{type:'quiet'}).phase,'listening');
});
