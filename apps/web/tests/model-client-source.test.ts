import assert from 'node:assert/strict';
import test from 'node:test';
import {parseModelStatus,parseModelReply,ModelClient} from '../src/model-client.ts';
const local={enabled:true,mode:'owner-byok',state:'configured',verified:false,localAvailable:true,byokAvailable:false,source:'local-cpu',provider:'local-cpu',model:'merlin-local',expiresAt:Date.now()+600_000,remainingAttempts:12};
test('local-only availability is explicit and legacy remote status remains compatible',()=>{
  const localDisconnected=parseModelStatus({enabled:true,mode:'owner-byok',state:'disconnected',verified:false,localAvailable:true,byokAvailable:false,source:'local-cpu'});
  assert.equal(localDisconnected.localAvailable,true);assert.equal(localDisconnected.byokAvailable,false);
  const old=parseModelStatus({enabled:true,mode:'owner-byok',state:'disconnected',verified:false,source:'provider'});
  assert.equal(old.byokAvailable,true);assert.equal(old.localAvailable,false);
  assert.equal(parseModelStatus(local).source,'local-cpu');
  assert.equal(parseModelStatus({...local,state:'ready',verified:true}).verified,true);
  for(const changed of [{localAvailable:false},{provider:'openrouter'},{source:'provider'},{model:'other-local'},{remainingAttempts:21}])assert.throws(()=>parseModelStatus({...local,...changed}));
  assert.throws(()=>parseModelStatus({...local,source:'fixture',verified:true}));
  const injected=parseModelStatus({...local,source:'fixture'});
  assert.equal(injected.source,'fixture');assert.equal(injected.verified,false);
  assert.throws(()=>parseModelStatus({...local,source:'fixture',localAvailable:false}));
  assert.throws(()=>parseModelStatus({enabled:false,mode:'disabled',state:'disconnected',verified:false,localAvailable:true,byokAvailable:false}));
});
test('local inference reply is distinct from remote or rehearsal and cannot relabel a provider',()=>{
  const reply={reply:'A local response.',partial:false,source:'local-cpu',provider:'local-cpu',model:'merlin-local',remainingAttempts:11};
  assert.equal(parseModelReply(reply).source,'local-cpu');
  assert.throws(()=>parseModelReply({...reply,provider:'openai'}));
  assert.equal(parseModelReply({...reply,source:'fixture'}).source,'fixture');
  assert.throws(()=>parseModelReply({...reply,source:'provider'}));
  assert.throws(()=>parseModelReply({...reply,model:'other-local'}));
});
test('local model configure sends only exact consent and no API key or provider-sharing approval',async()=>{
  const requests:unknown[]=[];
  const client=new ModelClient('project-1','',async(url,init)=>{
    assert.equal(String(url),'/api/projects/project-1/model/configure');
    assert.equal(init?.credentials,'same-origin');assert.equal(new Headers(init?.headers).get('authorization'),null);
    requests.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(local),{headers:{'content-type':'application/json'}});
  });
  await client.configure({provider:'local-cpu',model:'merlin-local',confirmLocalCompute:true});
  assert.deepEqual(requests,[{provider:'local-cpu',model:'merlin-local',confirmLocalCompute:true}]);
});
