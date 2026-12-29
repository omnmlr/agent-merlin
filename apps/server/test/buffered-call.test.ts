import assert from 'node:assert/strict';
import {test} from 'node:test';
import {once} from 'node:events';
import {CoreStore} from '../src/store.ts';
import {createCoreServer} from '../src/server.ts';
import {createFixtureAuthenticator} from '../src/auth.ts';
import {resolveSponsorOperator} from '../src/sponsor-operator.ts';
import {sponsorTenant} from '../src/sponsor-state.ts';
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
  const session=new BufferedCallSession({host,source,playback,canUse:()=>true});
  await session.start(consent);
  assert.equal(session.snapshot().mode,'fixture');assert.equal(session.snapshot().phase,'listening');
  assert.equal((await post('start',consent)).status,409);
  assert.equal((await post('turn',{sessionId:session.snapshot().sessionId,turn:1,audioBase64:Buffer.from(wav()).toString('base64'),selection:null},viewerToken)).status,403);
  const turn=()=>{assert(handlers);for(let i=0;i<4;i++)handlers.packet(pcm());for(let i=0;i<5;i++)handlers.packet(pcm(0));};
  session.setMuted(true);turn();assert.equal(session.snapshot().turn,0);session.setMuted(false);
  turn();await until(()=>session.snapshot().phase==='speaking'&&played===1);
  assert.equal(session.snapshot().turn,1);assert.equal(session.snapshot().transcript,'Synthetic fixture');assert.match(session.snapshot().reply??'',/No real model/);
  assert.equal(store.sponsorState.usage(binding,'deepgram').operations,2);
  playEnded!();assert.equal(session.snapshot().phase,'listening');
  turn();await until(()=>session.snapshot().phase==='speaking'&&played===2);
  assert.equal(session.snapshot().turn,2);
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
  assert(!JSON.stringify(store.getEvents(project.id,0,100)).includes('Synthetic fixture'));
});

test('server discards interrupted response, enforces exact owner/session and no duplicate dispatch',async()=>{
  const host=new BufferedCallHost(),binding={projectId:'p',tenantId:'t',ownerId:'o'};let release!:(s:string)=>void,called=0;
  const model={mode:'fixture' as const,respond:async()=>{called++;return new Promise<string>(resolve=>release=resolve);}};
  const ctx={binding,mode:'fixture' as const,responder:model,maxAudioBytes:500_000,maxAudioMs:30_000,maxChars:360,current:async()=>{},verifySelection:()=>null};
  const start=host.start(ctx,consent);
  const input={sessionId:start.sessionId,turn:1,audioBase64:Buffer.from(wav()).toString('base64'),selection:null};
  let synth=0;
  const run=async(media:{kind:string},guard:()=>Promise<void>)=>{await guard();if(media.kind==='capture')return 'Hello';synth++;return Buffer.from(wav());};
  const pending=host.turn(ctx,input,run);await until(()=>called===1);
  await assert.rejects(host.turn(ctx,input,run));
  assert.throws(()=>host.interrupt({...ctx,binding:{...binding,projectId:'different'}},{sessionId:start.sessionId,turn:1}));
  host.interrupt(ctx,{sessionId:start.sessionId,turn:1});release('Should not be delivered');
  await assert.rejects(pending);assert.equal(synth,0);
  host.stop(ctx,{sessionId:start.sessionId});
  await assert.rejects(host.turn(ctx,{...input,turn:2},run));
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
    assert.equal(body.messages.at(-1).content,'What is this?');
    return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:'A blue button.',...(count===2?{tool_calls:[{}]}:{})}}]});
  });
  assert.equal(model.mode,'fixture');
  const input={history:[{role:'user' as const,content:'What is this?'}],selection:null};
  assert.equal(await model.respond(input,new AbortController().signal),'A blue button.');
  await assert.rejects(model.respond(input,new AbortController().signal));
  assert.equal(count,2);assert.equal(CALL_LIMITS.maxTurns,6);
});
