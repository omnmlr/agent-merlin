import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseLocalReplyCapability,sameReplyAuthority} from '../src/reply-capability.ts';
const known={enabled:true,mode:'fixture',authority:'operator-fixture-speak-reply-v1',scope:{projectId:'fixture-project',tenantId:'fixture:owner-hash',actorId:'owner'},limits:{maxChars:80,maxAudioBytes:3244,maxAudioMs:100},configuredMaxChars:80,maxSubmitChars:60,submitAvailable:true,remaining:{operations:2,bytes:1000,speechChars:100}};
test('exact local fixture reply capability validates only bound scope and stable envelope',()=>{
 const v=parseLocalReplyCapability(known,'fixture-project');assert.equal(v.scope.actorId,'owner');
 for(const x of [{...known,mode:'live'},{...known,deepgram:true},{enabled:true,mode:'fixture',deepgram:true},{...known,authority:'generic'},{...known,scope:{...known.scope,projectId:'other'}},{...known,scope:{projectId:'fixture-project',actorId:'owner'}},{...known,limits:{...known.limits,maxAudioMs:101}},{...known,maxSubmitChars:81},{...known,submitAvailable:false},{...known,remaining:{...known.remaining,operations:0}}])assert.throws(()=>parseLocalReplyCapability(x,'fixture-project'));
});
test('exhaustion closes new submission, not authority for exact delivered audio',()=>{
 const a=parseLocalReplyCapability(known,'fixture-project'),b=parseLocalReplyCapability({...known,submitAvailable:false,maxSubmitChars:0,remaining:{operations:0,bytes:998,speechChars:0}},'fixture-project');
 assert(sameReplyAuthority(a,b));assert(!b.submitAvailable);assert(!sameReplyAuthority(a,parseLocalReplyCapability({...known,scope:{...known.scope,tenantId:'fixture:different'}},'fixture-project')));
});
