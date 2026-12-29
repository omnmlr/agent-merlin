import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseOwnedPreviewAccess,parsePointHint,OwnedProjectPreviewClient} from '../src/owned-project-client.ts';
const projectId='fixture-project',sha='a'.repeat(64),nonce='b'.repeat(32);
const access={uri:'/preview/'+projectId+'/1/'+sha+'/index.html',pin:{projectId,revision:1,sha256:sha},expiresAt:new Date(Date.now()+100_000).toISOString(),scriptMode:'trusted-fixture',sourceCommit:'c'.repeat(40),pointBridge:{protocol:'merlin.preview.point/v1',nonce,sourceEntrySha256:'d'.repeat(64),derivedEntrySha256:'e'.repeat(64)}};
const hint={type:'merlin.preview.point/v1/hint',nonce,requestId:'request-one',manifestSha:sha,revision:1,x:100,y:150,viewport:{width:390,height:640},scroll:{x:0,y:200},target:{stableId:null,tag:'button',role:'button',text:'Owned control',rect:{x:10,y:100,width:180,height:60}}};
test('private preview accepts only exact owner project and local pin, including reviewed derivative',()=>{
 const verified=parseOwnedPreviewAccess(access,projectId);assert.equal(verified.uri,access.uri);assert.equal(verified.pointBridge?.nonce,nonce);
 for(const value of [{...access,uri:'https://third-party.invalid/'},{...access,uri:access.uri+'?token=fake'},{...access,uri:access.uri.replace('index.html','%2e%2e/outside.html')},{...access,pin:{...access.pin,projectId:'another'}},{...access,expiresAt:new Date(Date.now()-100).toISOString()},{...access,scriptMode:'disabled'}])assert.throws(()=>parseOwnedPreviewAccess(value,projectId));
 assert(parsePointHint(hint,verified),'ordinary owned button may have no declared stable id');
 assert.deepEqual(parsePointHint({...hint,replayClicks:['choice-d2','control-hint']},verified)?.replayClicks,['choice-d2','control-hint']);
 assert.equal(parsePointHint({...hint,replayClicks:['x\"']},verified),null);
 assert.equal(parsePointHint({...hint,replayClicks:Array(17).fill('choice-d2')},verified),null);
 for(const raw of [{...hint,nonce:'0'.repeat(32)},{...hint,revision:2},{...hint,x:400},{...hint,viewport:{width:2000,height:640}},{...hint,target:null}])assert.equal(parsePointHint(raw,verified),null);
});
test('private focus receipt must match request, current exact asset and independent evidence',async()=>{
 const verified=parseOwnedPreviewAccess(access,projectId),p=parsePointHint(hint,verified);assert(p);
 let wrong=false;
 const client=new OwnedProjectPreviewClient('private-fixture-token',async(path,init)=>{assert.equal(String(path),'/api/projects/'+projectId+'/project-preview/focus');assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer private-fixture-token');assert.deepEqual(JSON.parse(String(init?.body)),p);
  return Response.json({requestId:wrong?'another':p.requestId,previewPin:access.pin,sourceCommit:access.sourceCommit,viewport:p.viewport,scroll:p.scroll,frameDigest:'f'.repeat(64),evidence:{surface:{id:'owned',revision:1},selection:{projectId,surfaceId:'owned',objectId:'review',surfaceRevision:1,properties:{text:'Owned control'}}},privateFocus:{kind:'private-project-focus',token:'f'.repeat(32),nonce,requestId:p.requestId,manifestSha:sha,revision:1}});});
 assert.equal((await client.focus(verified,p)).privateFocus.token,'f'.repeat(32));wrong=true;await assert.rejects(client.focus(verified,p));
});
