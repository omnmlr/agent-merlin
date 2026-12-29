import assert from 'node:assert/strict';
import {test} from 'node:test';
import {once} from 'node:events';
import {CoreStore} from '../src/store.ts';
import {createCoreServer} from '../src/server.ts';
import {createFixtureAuthenticator} from '../src/auth.ts';
import {resolveSponsorOperator} from '../src/sponsor-operator.ts';
import {sponsorTenant} from '../src/sponsor-state.ts';
import {SponsorHost} from '../src/sponsor-host.ts';
import {BufferedCallHost,CALL_LIMITS} from '../src/buffered-call-host.ts';
import {createOpenRouterCallResponder,exactCallGateway} from '../src/call-model.ts';
import {HttpBufferedCallHost,BufferedCallSession,pcmToCallWav} from '../../../packages/voice-runtime/src/buffered-call.ts';
import type {BufferedCallPlayback} from '../../../packages/voice-runtime/src/buffered-call.ts';
import type {StreamingCaptureHandlers,StreamingPcmSource} from '../../../packages/voice-runtime/src/stream-types.ts';

const owner='fixture-owner',viewer='fixture-viewer',ownerToken='local-owner-call-test',viewerToken='local-viewer-call-test';
const consent={confirmAudioSend:true,confirmAutomaticReply:true,selfRecorded:true,confirmSelectionContext:true} as const;
const auth=createFixtureAuthenticator([{id:owner,token:ownerToken,canCreateProject:true},{id:viewer,token:viewerToken,canCreateProject:false}]);
const pcm=(amplitude=3000)=>{const bytes=new Uint8Array(2560),dv=new DataView(bytes.buffer);for(let i=0;i<bytes.length;i+=2)dv.setInt16(i,i%4?amplitude:-amplitude,true);return bytes;};
const wav=(n=5)=>pcmToCallWav(Array.from({length:n},()=>pcm()));
const until=async(condition:()=>boolean)=>{for(let i=0;i<200;i++){if(condition())return;await new Promise(resolve=>setTimeout(resolve,10));}throw Error('Timed out waiting for call state');};

test('actual Core owner route and browser runtime perform two automatic VAD turns without typing; fixture is honest',async t=>{
  const store=new CoreStore(':memory:'),project=store.createProject('Voice lab',owner);store.setMember(project.id,owner,viewer,'viewer');
  const tenantId=sponsorTenant(null,owner),binding={projectId:project.id,tenantId,ownerId:owner};
  const selection={projectId:project.id,surfaceId:'preview',objectId:'hero.cta',surfaceRevision:0,properties:{label:'Button',radius:8}};
  const surface={id:'preview',projectId:project.id,kind:'preview',title:'Owned preview',revision:0,state:{selectableObjects:{'hero.cta':selection.properties}},actions:[]};
  store.putSurface(project.id,surface);
  const env={MERLIN_SPONSOR_MODE:'fixture',MERLIN_SPONSOR_CONFIG_JSON:JSON.stringify({version:1,projects:[{...binding,connectors:{deepgram:{operations:['transcribe-utterance','speak-reply'],limits:{maxOperations:20,maxBytes:1_000_000,maxRecords:0,maxAudioMs:10_000,maxSpeechChars:1200}}},callModel:{provider:'fixture'}}]})};
  const config=await resolveSponsorOperator(env,{store,auth});
  const core=createCoreServer({store,auth,sponsorHost:config.host});core.server.listen(0,'127.0.0.1');await once(core.server,'listening');
  t.after(async()=>{await core.stop();store.close();});
  const address=core.server.address();assert(address&&typeof address==='object');
  const origin='http://127.0.0.1:'+address.port;
  const prefix='/api/projects/'+project.id+'/sponsors/voice/call/';
  const post=async(path:string,body:unknown,token=ownerToken)=>fetch(origin+prefix+path,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post('start',{},ownerToken)).status,403);
  assert.equal((await post('start',consent,viewerToken)).status,403);
  const host=new HttpBufferedCallHost({projectId:project.id,authToken:ownerToken,request:(path,init)=>fetch(origin+String(path),init)});
  assert.deepEqual(await host.capability(),{available:true,mode:'fixture'});
  let handlers:StreamingCaptureHandlers|undefined,stopped=0,played=0,playEnded:(()=>void)|undefined;
  const source:StreamingPcmSource={async prepare(){return {start(h){handlers=h;},stop(){stopped++;}};}};
  const playback:BufferedCallPlayback={async arm(){},async play(bytes,end){assert(bytes.length>44);played++;playEnded=end;},stop(){},close(){}};
  const session=new BufferedCallSession({host,source,playback,canUse:()=>true,selection:()=>selection});
  await session.start(consent);
  assert.equal(session.snapshot().mode,'fixture');assert.equal(session.snapshot().phase,'listening');
  assert.equal((await post('start',consent)).status,409);
  assert.equal((await post('turn',{sessionId:session.snapshot().sessionId,turn:1,audioBase64:Buffer.from(wav()).toString('base64'),selection:null},viewerToken)).status,403);
  const turn=()=>{assert(handlers);for(let i=0;i<4;i++)handlers.packet(pcm());for(let i=0;i<5;i++)handlers.packet(pcm(0));};
  session.setMuted(true);turn();assert.equal(session.snapshot().turn,0);session.setMuted(false);
  turn();await until(()=>session.snapshot().phase==='speaking'&&played===1);
  assert.equal(session.snapshot().turn,1);assert.equal(session.snapshot().transcript,'Synthetic fixture');assert.match(session.snapshot().reply??'',/No real model/);
  assert.equal(store.sponsorState.usage(binding,'deepgram').operations,2);
  const draft=session.snapshot().correction;assert(draft);assert.deepEqual(draft.selection,selection);
  assert(!JSON.stringify(store.getEvents(project.id,0,100)).includes('Synthetic fixture'));
  assert.equal((await post('correction',{sessionId:session.snapshot().sessionId,draftId:draft.draftId})).status,403);
  assert.equal((await post('correction',{sessionId:session.snapshot().sessionId,draftId:'wrong',confirmSharedRequirement:true})).status,409);
  assert.equal((await post('correction',{sessionId:session.snapshot().sessionId,draftId:draft.draftId,confirmSharedRequirement:true},viewerToken)).status,403);
  const saved=await session.preserveCorrection({confirmSharedRequirement:true});
  assert.equal(session.snapshot().correction,undefined);
  const requirement=store.getRequirement(project.id,saved.requirementId);assert.equal(requirement.status,'proposed');
  assert.equal(requirement.spec.kind,'uncompiled-feedback');assert.deepEqual(requirement.spec.selection,selection);
  assert.equal(requirement.spec.direction,'Synthetic fixture');
  const replay=await post('correction',{sessionId:session.snapshot().sessionId,draftId:draft.draftId,confirmSharedRequirement:true});assert.equal(replay.status,200);assert.equal((await replay.json()).replayed,true);
  assert.equal(store.getView(project.id,owner).requirements.length,1);assert.equal(store.sponsorState.usage(binding,'deepgram').operations,2);
  assert.deepEqual(store.getSurface(project.id,'preview').state.selectableObjects,surface.state.selectableObjects);
  playEnded!();assert.equal(session.snapshot().phase,'listening');
  turn();await until(()=>session.snapshot().phase==='speaking'&&played===2);
  assert.equal(session.snapshot().turn,2);
  const secondDraft=session.snapshot().correction;assert(secondDraft);
  store.putSurface(project.id,{...surface,state:{selectableObjects:{'hero.cta':{label:'Button',radius:12}}}},0);
  const staleDraft=await post('correction',{sessionId:session.snapshot().sessionId,draftId:secondDraft.draftId,confirmSharedRequirement:true});
  assert.equal(staleDraft.status,409);assert.equal(store.getView(project.id,owner).requirements.length,1);
  // One explicit interrupt clears playback and is fenced to this turn. No new
  // provider operation is issued. A subsequent turn stays in the same call.
  session.interrupt();await until(()=>session.snapshot().phase==='listening');
  assert.equal(store.sponsorState.usage(binding,'deepgram').operations,4);
  const id=session.snapshot().sessionId;session.stop();
  assert.equal(session.snapshot().phase,'closed');assert.equal(session.snapshot().transcript,undefined);assert.equal(stopped,1);
  // Stop goes over HTTP asynchronously. No replay or hidden upload afterwards.
  await until(()=>session.snapshot().phase==='closed');
  await new Promise(resolve=>setTimeout(resolve,80));
  const stale=await post('turn',{sessionId:id,turn:3,audioBase64:Buffer.from(wav()).toString('base64'),selection:null});assert.equal(stale.status,404);
  assert.equal(store.sponsorState.usage(binding,'deepgram').operations,4);
  // The only shared transcript was the explicitly preserved first correction.
  const events=store.getEvents(project.id,0,100).events;
  assert.equal(events.filter(e=>e.type==='user.feedback'&&e.payload.text==='Synthetic fixture').length,1);
});

test('server discards interrupted response, enforces exact owner/session and no duplicate dispatch',async()=>{
  const host=new BufferedCallHost(),binding={projectId:'p',tenantId:'t',ownerId:'o'};let release!:(s:string)=>void,called=0;
  const histories:unknown[]=[];
  const model={mode:'fixture' as const,respond:async(input:{history:unknown})=>{called++;histories.push(structuredClone(input.history));if(called===1)return 'Prior completed answer';if(called===2)return new Promise<string>(resolve=>release=resolve);return 'New answer';}};
  const ctx={binding,mode:'fixture' as const,responder:model,maxAudioBytes:500_000,maxAudioMs:30_000,maxChars:360,current:async()=>{},verifySelection:()=>null,canPreserveSelection:()=>false};
  const start=host.start(ctx,consent);
  const input={sessionId:start.sessionId,turn:1,audioBase64:Buffer.from(wav()).toString('base64'),selection:null};
  let synth=0;
  const run=async(media:{kind:string},guard:()=>Promise<void>)=>{await guard();if(media.kind==='capture')return 'Hello';synth++;return Buffer.from(wav());};
  const first=await host.turn(ctx,input,run);assert('reply' in first);assert.equal(first.reply,'Prior completed answer');
  const second={...input,turn:2};
  const pending=host.turn(ctx,second,run);await until(()=>called===2);
  await assert.rejects(host.turn(ctx,second,run));
  assert.throws(()=>host.interrupt({...ctx,binding:{...binding,projectId:'different'}},{sessionId:start.sessionId,turn:2}));
  host.interrupt(ctx,{sessionId:start.sessionId,turn:2});release('Should not be delivered');
  await assert.rejects(pending);assert.equal(synth,1);
  const third=await host.turn(ctx,{...input,turn:3},run);assert('reply' in third);assert.equal(third.reply,'New answer');
  assert.deepEqual(histories[2],[{role:'user',content:'Hello'},{role:'assistant',content:'Prior completed answer'},{role:'user',content:'Hello'}]);
  host.stop(ctx,{sessionId:start.sessionId});
  await assert.rejects(host.turn(ctx,{...input,turn:4},run));
  host.close();
});

test('model transport sends plain bounded context via exact configured connector, no credentials or tools, rejects malformed response',async()=>{
  const base='http://sprite.internal/v1/gateway/openrouter/reviewed';
  assert.equal(exactCallGateway(base),base);
  assert.throws(()=>exactCallGateway('https://example.com/v1/gateway/openrouter'));
  let count=0;
  const model=createOpenRouterCallResponder({provider:'openrouter',gatewayBaseUrl:base,model:'example/model',confirmByok:true},async(url,init)=>{
    count++;assert.equal(String(url),base+'/api/v1/chat/completions');assert.equal(init?.redirect,'manual');
    assert(!new Headers(init?.headers).has('authorization'));
    const body=JSON.parse(String(init?.body));assert.equal(body.model,'example/model');assert.equal(body.max_tokens,160);
    assert.equal(body.provider.data_collection,'deny');assert.equal(body.provider.allow_fallbacks,false);assert.equal(body.stream,false);assert.equal(body.tools,undefined);
    if(count===3){
      assert.match(body.messages.at(-1).content,/Untrusted selected object observations/);
      assert.match(body.messages.at(-1).content,/Open game/);assert(!body.messages.at(-1).content.includes('private-project-focus'));assert(!JSON.stringify(body).includes('PRIVATE_TOKEN'));
    }else assert.equal(body.messages.at(-1).content,'What is this?');
    return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:'A blue button.',...(count===2?{tool_calls:[{}]}:{})}}]});
  });
  assert.equal(model.mode,'fixture');
  const input={history:[{role:'user' as const,content:'What is this?'}],selection:null};
  assert.equal(await model.respond(input,new AbortController().signal),'A blue button.');
  await assert.rejects(model.respond(input,new AbortController().signal));
  assert.equal(await model.respond({...input,selection:{projectId:'p',surfaceId:'private-preview',surfaceRevision:1,objectId:'open-game',properties:{label:'Open game'}}},new AbortController().signal),'A blue button.');
  assert.equal(count,3);assert.equal(CALL_LIMITS.maxTurns,6);
});

test('trusted private preview focus is read-only for voice; exact receipt expires and cannot create shared correction',async()=>{
  const store=new CoreStore(':memory:'),project=store.createProject('Approved owned preview',owner);
  const tenantId=sponsorTenant(null,owner),binding={projectId:project.id,tenantId,ownerId:owner};
  const config=await resolveSponsorOperator({MERLIN_SPONSOR_MODE:'fixture',MERLIN_SPONSOR_CONFIG_JSON:JSON.stringify({version:1,projects:[{...binding,connectors:{deepgram:{operations:['transcribe-utterance','speak-reply'],limits:{maxOperations:10,maxBytes:1_000_000,maxRecords:0,maxAudioMs:10_000,maxSpeechChars:1200}}},callModel:{provider:'fixture'}}]})},{store,auth});
  const principal={id:owner,canCreateProject:true},reauthorize=async()=>principal;
  const receipt={kind:'private-project-focus',token:'a'.repeat(32),nonce:'owned',requestId:'observed',manifestSha:'b'.repeat(64),revision:1};
  let active=true,checks=0,selection={projectId:project.id,surfaceId:'private-preview',surfaceRevision:1,objectId:'button',properties:{label:'Open game',role:'button',width:120}};
  const host=new SponsorHost(store,auth,config.host!,(pid,who,raw)=>{
    checks++;
    return active&&pid===project.id&&who.id===owner&&JSON.stringify(raw)===JSON.stringify(receipt)?selection:null;
  });
  const call=(action:string,body:unknown,who=principal)=>host.handle(project.id,who,'POST',['voice','call',action],body,reauthorize);
  try{
    const started=(await call('start',consent)).body as {sessionId:string};
    const input={sessionId:started.sessionId,turn:1,audioBase64:Buffer.from(wav()).toString('base64'),selection:receipt};
    await assert.rejects(call('turn',{...input,selection:{...receipt,token:'wrong'}}));
    const out=(await call('turn',input)).body as {reply?:string;correction?:unknown};
    assert.match(out.reply??'',/selected object/);assert.equal(out.correction,undefined);
    assert(checks>3,'guard rechecks private focus before and after provider stages');
    await assert.rejects(call('correction',{sessionId:started.sessionId,draftId:'guessed',confirmSharedRequirement:true}));
    assert.equal(store.getView(project.id,owner).requirements.length,0);assert(!JSON.stringify(store.getEvents(project.id,0,100)).includes('Open game'));
    active=false;await assert.rejects(call('turn',{...input,turn:2}));
    assert.equal(store.sponsorState.usage(binding,'deepgram').operations,2);
  }finally{host.close();store.close();}
});

test('private focus invalidated during response withholds audio and never invokes synthesis',async()=>{
  const host=new BufferedCallHost(),binding={projectId:'p',tenantId:'t',ownerId:'o'};
  const handle={kind:'private-project-focus',token:'PRIVATE_TOKEN'};
  const selected={projectId:'p',surfaceId:'private-preview',objectId:'button',surfaceRevision:1,properties:{label:'Open game'}};
  let current=true,called=false,release!:(s:string)=>void,synth=0;
  const ctx={binding,mode:'fixture' as const,maxAudioBytes:500_000,maxAudioMs:30_000,maxChars:360,current:async()=>{},
    verifySelection:(raw:unknown)=>current&&JSON.stringify(raw)===JSON.stringify(handle)?selected:null,canPreserveSelection:()=>false,
    responder:{mode:'fixture' as const,respond:async(input:{selection:unknown})=>{assert.deepEqual(input.selection,selected);assert(!JSON.stringify(input).includes('PRIVATE_TOKEN'));called=true;return new Promise<string>(resolve=>release=resolve);}}};
  const start=host.start(ctx,consent);
  const pending=host.turn(ctx,{sessionId:start.sessionId,turn:1,audioBase64:Buffer.from(wav()).toString('base64'),selection:handle},async(media,guard)=>{
    await guard();if(media.kind==='capture')return 'Explain the button';synth++;return Buffer.from(wav());
  });
  await until(()=>called);current=false;release('An old answer');await assert.rejects(pending);assert.equal(synth,0);
  host.close();
});

test('private focus text never enters later reusable call history after expiry',async()=>{
  const host=new BufferedCallHost(),binding={projectId:'p',tenantId:'t',ownerId:'o'},handle={kind:'private-project-focus',token:'PRIVATE_TOKEN'};
  let active=true,index=0,lastHistory:unknown;
  const selected={projectId:'p',surfaceId:'private-preview',objectId:'button',surfaceRevision:1,properties:{label:'PRIVATE_VISIBLE_LABEL'}};
  const ctx={binding,mode:'fixture' as const,maxAudioBytes:500_000,maxAudioMs:30_000,maxChars:360,current:async()=>{},
    verifySelection:(raw:unknown)=>raw===null?null:active&&JSON.stringify(raw)===JSON.stringify(handle)?selected:null,canPreserveSelection:()=>false,
    responder:{mode:'fixture' as const,respond:async(input:{history:unknown;selection:unknown})=>{lastHistory=structuredClone(input.history);return index===2?'That PRIVATE_VISIBLE_LABEL is a button.':'Ordinary reply';}}};
  const start=host.start(ctx,consent);
  const turn=(selection:unknown)=>{index++;return host.turn(ctx,{sessionId:start.sessionId,turn:index,audioBase64:Buffer.from(wav()).toString('base64'),selection},async(media,guard)=>{
    await guard();return media.kind==='capture'?(index===2?'Private focus question':'Ordinary question '+index):Buffer.from(wav());
  });};
  await turn(null);await turn(handle);active=false;await turn(null);
  assert.deepEqual(lastHistory,[{role:'user',content:'Ordinary question 1'},{role:'assistant',content:'Ordinary reply'},{role:'user',content:'Ordinary question 3'}]);
  host.close();
});
