import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseLocalReplyCapability,parseReplyCapability,sameReplyAuthority} from '../src/reply-capability.ts';
const known={enabled:true,mode:'fixture',authority:'operator-fixture-speak-reply-v1',scope:{projectId:'fixture-project',tenantId:'fixture:owner-hash',actorId:'owner'},limits:{maxChars:80,maxAudioBytes:3244,maxAudioMs:100},configuredMaxChars:80,maxSubmitChars:60,submitAvailable:true,remaining:{operations:2,bytes:1000,speechChars:100}};
test('exact local fixture reply capability validates only bound scope and stable envelope',()=>{
 const v=parseLocalReplyCapability(known,'fixture-project');assert.equal(v.scope.actorId,'owner');
 for(const x of [{...known,mode:'live'},{...known,deepgram:true},{enabled:true,mode:'fixture',deepgram:true},{...known,authority:'generic'},{...known,scope:{...known.scope,projectId:'other'}},{...known,scope:{projectId:'fixture-project',actorId:'owner'}},{...known,limits:{...known.limits,maxAudioMs:101}},{...known,maxSubmitChars:81},{...known,submitAvailable:false},{...known,remaining:{...known.remaining,operations:0}}])assert.throws(()=>parseLocalReplyCapability(x,'fixture-project'));
});
test('exhaustion closes new submission, not authority for exact delivered audio',()=>{
 const a=parseLocalReplyCapability(known,'fixture-project'),b=parseLocalReplyCapability({...known,submitAvailable:false,maxSubmitChars:0,remaining:{operations:0,bytes:998,speechChars:0}},'fixture-project');
 assert(sameReplyAuthority(a,b));assert(!b.submitAvailable);assert(!sameReplyAuthority(a,parseLocalReplyCapability({...known,scope:{...known.scope,tenantId:'fixture:different'}},'fixture-project')));
});

test('native reply needs exact native operator authority and the complete bounded WAV envelope; fixture cannot be relabelled',()=>{
 const native={...known,mode:'live',authority:'operator-native-speak-reply-v1',limits:{...known.limits,maxAudioBytes:2*1024*1024,maxAudioMs:60000}};
 const v=parseReplyCapability(native,'fixture-project');assert.equal(v.mode,'live');assert.equal(v.authority,'operator-native-speak-reply-v1');
 assert.throws(()=>parseLocalReplyCapability(native,'fixture-project'));
 assert(!sameReplyAuthority(v,parseLocalReplyCapability(known,'fixture-project')));
 for(const x of [{...native,authority:known.authority},{...native,mode:'fixture'},{...native,limits:known.limits},{...native,limits:{...native.limits,maxAudioBytes:2*1024*1024+1}},{...native,scope:{...native.scope,projectId:'foreign'}},{...native,remaining:{...native.remaining,operations:0}},{...native,submitAvailable:false}])assert.throws(()=>parseReplyCapability(x,'fixture-project'));
});
