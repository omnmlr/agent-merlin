import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parsePublicRepository} from '../src/public-repository.ts';
import {parseModelReply} from '../src/model-client.ts';
const source={kind:'open-public-repository',repository:'omnmlr/open-chess',commit:'a'.repeat(40),readme:'# Actual public repository',freshness:'live'};
test('public repository action requires fixed repository, commit, valid source and explicit freshness',()=>{
 assert.deepEqual(parsePublicRepository(source),source);
 for(const broken of [{repository:'owner/private'},{commit:'javascript:alert(1)'},{freshness:'imaginary'},{readme:''},{readme:'a'.repeat(10001)}])assert.equal(parsePublicRepository({...source,...broken}),null);
});
test('typed model response preserves valid public repository action only',()=>{
 const r={reply:'I opened the public repo.',partial:false,provider:'local-cpu',model:'merlin-local',remainingAttempts:10,source:'local-cpu'};
 assert.deepEqual(parseModelReply({...r,workspaceAction:source}).workspaceAction,source);
 assert.equal(parseModelReply({...r,workspaceAction:{...source,repository:'private'}}).workspaceAction,undefined);
});
