import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { ReplySession,HttpReplyHost,inspectReplyWav,DEFAULT_REPLY_LIMITS,encodePcm16,VoiceHostError } from '../src/index.ts';
import type { ReplyDraft,ReplyReceipt,ReplyHost,ReplyScope,ReplyPlayback,ReplyConfirmation,ReplyLimits,SponsorMode } from '../src/index.ts';
const scope:ReplyScope={projectId:'fixture-project',tenantId:'fixture-tenant',actorId:'fixture-owner'};
const digest=(x:Uint8Array|string)=>createHash('sha256').update(x).digest('hex');
const wav=encodePcm16(Float32Array.from({length:1600},(_,i)=>.3*Math.sin(2*Math.PI*220*i/16000)));
const text='  Approved precise text: café, 你好, 🧙.\n';
const consentId='consent-fixture',approvalId='approval-fixture';
const grant=()=>({consent:{consentId,status:'granted',expiresAt:new Date(Date.now()+600_000).toISOString()}});
const receipt=(d:Readonly<ReplyDraft>)=>({reply:{resourceId:d.replyId,revision:d.revision,sha256:d.sha256,consentId,approvalId,consentStatus:'pending'}});
const makeEvidence=(d:Readonly<ReplyDraft>,requestId:string,mode:SponsorMode='fixture',bytes=wav)=>({
  ...scope,schema:1,eventId:'fixture-event',timestamp:new Date().toISOString(),requestId,provider:'deepgram',operation:'speak-reply',mode,
  result:mode==='fixture'?'synthetic-fixture':'provider-response-validated',refs:[{id:d.replyId,revision:d.revision,sha256:d.sha256,approvalId}],
  metrics:{audioSha256:digest(bytes),audioBytes:bytes.byteLength,characters:d.characters,mode:'buffered-http'}
});
const makeAudio=(d:Readonly<ReplyDraft>,requestId:string,bytes=wav)=>({audioBase64:Buffer.from(bytes).toString('base64'),mimeType:'audio/wav',evidence:makeEvidence(d,requestId,'fixture',bytes)});
class Playback implements ReplyPlayback{
  calls=0;stops=0;ended?:()=>void;error?:()=>void;fail=false;bytes?:Uint8Array;
  async play(bytes:Uint8Array,ended:()=>void,error:()=>void){++this.calls;this.bytes=bytes.slice();this.ended=ended;this.error=error;if(this.fail)throw new Error('synthetic playback blocked');}
  stop(){++this.stops;this.bytes=undefined;}
}
type Hook=(...args:any[])=>Promise<unknown>;
function setup(options:{overrides?:Partial<Record<'approveReply'|'grantReply'|'speakReply'|'operation'|'revoke',Hook>>;mode?:SponsorMode;limits?:ReplyLimits}={}){
  let owner=true;const calls:string[]=[],player=new Playback();let draft:Readonly<ReplyDraft>|undefined;
  const host:ReplyHost={
    projectId:scope.projectId,
    async approveReply(d,signal){calls.push('approve');draft=d;return options.overrides?.approveReply?options.overrides.approveReply(d,signal):receipt(d);},
    async grantReply(r,signal){calls.push('grant');return options.overrides?.grantReply?options.overrides.grantReply(r,signal):grant();},
    async speakReply(d,id,signal){calls.push('speak');return options.overrides?.speakReply?options.overrides.speakReply(d,id,signal):makeAudio(d,id);},
    async operation(id,signal){calls.push('operation');return options.overrides?.operation?options.overrides.operation(id,draft,signal):{operation:{requestId:id,status:'complete',provider:'deepgram',operation:'speak-reply',mode:'fixture',evidence:makeEvidence(draft!,id)}};},
    async revoke(id,signal){calls.push('revoke');return options.overrides?.revoke?options.overrides.revoke(id,signal):{status:'revoked'};}
  };
  const session=new ReplySession({host,scope,mode:options.mode??'fixture',limits:options.limits,isCurrentOwner:()=>owner,playback:player});
  return {session,host,calls,player,setOwner:()=>{owner=false;},draft:()=>draft};
}
const confirmation=(d:Readonly<ReplyDraft>,mode:SponsorMode='fixture'):ReplyConfirmation=>({...scope,replyId:d.replyId,revision:d.revision,text:d.text,sha256:d.sha256,mode,purpose:'buffered-speech-reply',approvedExactText:true,sendForSynthesis:true});
async function ready(s:ReplySession){const d=await s.review(text);s.confirm(confirmation(d));await s.submit();return d;}
test('exact private UTF-8 review and separate confirmation; fixed route sequence, never auto-play',async(t)=>{
  const h=setup();t.after(()=>h.session.dispose());
  const d=await h.session.review(text);
  assert.equal(d.text,text);assert.equal(d.sha256,digest(text));assert.equal(d.characters,[...text].length);
  assert.equal(h.session.snapshot().phase,'review');assert.deepEqual(h.calls,[]);
  await assert.rejects(h.session.submit(),/Confirm|confirm/);
  for(const bad of [{...confirmation(d),text:text.trim()},{...confirmation(d),sha256:'0'.repeat(64)},{...confirmation(d),actorId:'someone-else'},{...confirmation(d),mode:'live'}]){
    assert.throws(()=>h.session.confirm(bad as ReplyConfirmation));
  }
  assert.deepEqual(h.calls,[]);h.session.confirm(confirmation(d));assert.deepEqual(h.calls,[]);
  await h.session.submit();assert.deepEqual(h.calls,['approve','grant','speak']);
  const s=h.session.snapshot();assert.equal(s.phase,'audio-ready');assert.equal(s.evidence?.result,'synthetic-fixture');assert.equal(s.audio?.sha256,digest(wav));assert.equal(s.audio?.durationMs,100);
  assert.equal(s.audio?.sampleRate,16000);assert.equal(h.player.calls,0);assert(!JSON.stringify(s).includes('audioBase64'));
  await h.session.play();assert.equal(h.session.snapshot().phase,'playing');assert.equal(h.player.calls,1);
  h.session.stopPlayback();assert.equal(h.session.snapshot().phase,'audio-ready');
  await h.session.play();h.player.ended!();assert.equal(h.session.snapshot().phase,'audio-ready');assert.equal(h.player.calls,2);
  await assert.rejects(h.session.submit());assert.deepEqual(h.calls,['approve','grant','speak']);
});
test('editing after approval invalidates the exact old text and never sends',async(t)=>{
  const h=setup();t.after(()=>h.session.dispose());
  const d=await h.session.review(text);h.session.confirm(confirmation(d));const e=await h.session.review(text+'changed');
  assert.notEqual(e.replyId,d.replyId);assert.throws(()=>h.session.confirm(confirmation(d)));await assert.rejects(h.session.submit());assert.deepEqual(h.calls,[]);
});
test('oversize, empty, bidi-control, lone surrogate, tighter caps, invalid scope fail closed',async(t)=>{
  const h=setup({limits:{...DEFAULT_REPLY_LIMITS,maxChars:10}});t.after(()=>h.session.dispose());
  for(const value of [' ','12345678901','abc\u202edef','abc\u0000def','bad\ud800'])await assert.rejects(h.session.review(value));
  assert.deepEqual(h.calls,[]);
  assert.throws(()=>new ReplySession({host:h.host,scope:{...scope,projectId:'different'},mode:'fixture',isCurrentOwner:()=>true}));
});
test('receipt digest/approval and expired grant prevent synthesis',async(t)=>{
  for(const bad of [
    {approveReply:async(d:ReplyDraft)=>({reply:{...receipt(d).reply,sha256:'0'.repeat(64)}})},
    {grantReply:async()=>({consent:{consentId,status:'granted',expiresAt:new Date(Date.now()-1000).toISOString()}})},
    {grantReply:async()=>({consent:{...grant().consent,consentId:'other'}})},
  ]){
    const h=setup({overrides:bad});t.after(()=>h.session.dispose());await ready(h.session);
    assert.equal(h.session.snapshot().phase,'uncertain');assert(!h.calls.includes('speak'));assert.equal(h.player.calls,0);
  }
});
test('cross-scope, stale revision, fake fixture/live label or altered evidence fails before playback',async(t)=>{
  const mutators=[
    (r:any)=>{r.evidence.tenantId='other';},(r:any)=>{r.evidence.actorId='other';},(r:any)=>{r.evidence.projectId='other';},
    (r:any)=>{r.evidence.requestId='other';},(r:any)=>{r.evidence.refs[0].revision=2;},(r:any)=>{r.evidence.refs[0].approvalId='other';},
    (r:any)=>{r.evidence.refs[0].sha256='0'.repeat(64);},(r:any)=>{r.evidence.mode='live';r.evidence.result='provider-response-validated';},
    (r:any)=>{r.evidence.metrics.audioSha256='0'.repeat(64);},(r:any)=>{r.evidence.metrics.audioBytes--;},(r:any)=>{r.evidence.metrics.characters++;},
    (r:any)=>{r.evidence.metrics.mode='streaming';},(r:any)=>{r.mimeType='audio/mp3';},(r:any)=>{r.audioBase64+='=';}
  ];
  for(const mutate of mutators){
    const h=setup({overrides:{speakReply:async(d,id)=>{const r=makeAudio(d,id);mutate(r);return r;}}});t.after(()=>h.session.dispose());await ready(h.session);
    assert.equal(h.session.snapshot().phase,'uncertain');assert.equal(h.session.snapshot().audio,undefined);assert.equal(h.player.calls,0);await assert.rejects(h.session.play());
  }
  const h=setup({mode:'live'});t.after(()=>h.session.dispose());const d=await h.session.review(text);h.session.confirm(confirmation(d,'live'));await h.session.submit();assert.equal(h.session.snapshot().phase,'uncertain');
});
test('RIFF PCM validation covers actual 24kHz synth, wrong sizes, codec, channels, sample rate, duration and data integrity',()=>{
  const v=new DataView(wav.buffer,wav.byteOffset,wav.byteLength);
  assert.equal(inspectReplyWav(wav).durationMs,100);
  const at24=wav.slice(),d=new DataView(at24.buffer);d.setUint32(24,24000,true);d.setUint32(28,48000,true);
  assert.equal(inspectReplyWav(at24).sampleRate,24000);
  const edits=[(x:DataView)=>x.setUint32(4,0xffffffff,true),(x:DataView)=>x.setUint16(20,3,true),(x:DataView)=>x.setUint16(22,2,true),
    (x:DataView)=>x.setUint32(24,96000,true),(x:DataView)=>x.setUint16(34,8,true),(x:DataView)=>x.setUint32(40,3,true)];
  for(const edit of edits){const b=wav.slice();edit(new DataView(b.buffer));assert.throws(()=>inspectReplyWav(b));}
  assert.throws(()=>inspectReplyWav(wav.slice(0,-2)));assert.throws(()=>inspectReplyWav(wav,{...DEFAULT_REPLY_LIMITS,maxAudioMs:99}));
  assert.throws(()=>inspectReplyWav(wav,{...DEFAULT_REPLY_LIMITS,maxAudioBytes:wav.length-1}));
  assert.equal(v.getUint32(24,true),16000);
});
test('remote uncertainty after dispatch, no resubmit, GET exact matching receipt resolves complete without audio',async(t)=>{
  const h=setup({overrides:{speakReply:async()=>{throw new VoiceHostError('transport');}}});t.after(()=>h.session.dispose());await ready(h.session);
  const uncertain=h.session.snapshot();assert.equal(uncertain.phase,'uncertain');assert.equal(uncertain.providerDispatched,true);assert.ok(uncertain.requestId);
  await assert.rejects(h.session.submit());await assert.rejects(h.session.review(text));await h.session.reconcile();
  assert.equal(h.session.snapshot().phase,'complete-no-audio');assert.equal(h.session.snapshot().audio,undefined);assert.equal(h.session.snapshot().operation?.requestId,uncertain.requestId);
  assert.deepEqual(h.calls,['approve','grant','speak','operation']);await assert.rejects(h.session.play());
});
test('pending, uncertain, 404 or mismatched GET cannot fabricate completion or replay',async(t)=>{
  for(const item of ['pending','uncertain','missing','mismatch']){
    const h=setup({overrides:{speakReply:async()=>{throw new VoiceHostError('transport');},operation:async(id,d)=>{
      if(item==='missing')throw new VoiceHostError('not_found',404,'rejected');
      return {operation:{requestId:item==='mismatch'?'wrong':id,status:item==='mismatch'?'complete':item,provider:'deepgram',operation:'speak-reply',mode:'fixture',evidence:item==='mismatch'?makeEvidence(d,id):null}};
    }}});t.after(()=>h.session.dispose());await ready(h.session);await h.session.reconcile();
    assert.equal(h.session.snapshot().phase,'uncertain');assert.equal(h.session.snapshot().audio,undefined);assert.deepEqual(h.calls,['approve','grant','speak','operation']);
  }
});
test('remote revoke during synthesis aborts and discards a late response, never replays or claims remote cancellation',async(t)=>{
  let resolve!:(raw:unknown)=>void,called!:(value:void)=>void;
  const started=new Promise<void>(r=>called=r);
  let wire:unknown,signal:AbortSignal|undefined;
  const h=setup({overrides:{speakReply:async(d,id,s)=>{wire=makeAudio(d,id);signal=s;called();return new Promise(r=>resolve=r);}}});t.after(()=>h.session.dispose());
  const d=await h.session.review(text);h.session.confirm(confirmation(d));const p=h.session.submit();await started;
  await h.session.revoke();assert.equal(signal?.aborted,true);assert.equal(h.session.snapshot().phase,'revoked');resolve(wire);await p;
  assert.equal(h.session.snapshot().audio,undefined);assert.deepEqual(h.calls,['approve','grant','speak','revoke']);assert.equal(h.player.calls,0);
  await h.session.reconcile();assert.equal(h.session.snapshot().phase,'revoked');assert.equal(h.session.snapshot().operation?.status,'complete');
});
test('unknown revoke discards all audio and permits only explicit reconciliation/revoke, never playback',async(t)=>{
  const h=setup({overrides:{revoke:async()=>{throw new VoiceHostError('transport');}}});t.after(()=>h.session.dispose());await ready(h.session);await h.session.play();await h.session.revoke();
  assert.equal(h.session.snapshot().phase,'revoke-unknown');assert.equal(h.session.snapshot().audio,undefined);assert.equal(h.player.bytes,undefined);
  await assert.rejects(h.session.play());await h.session.reconcile();assert.equal(h.session.snapshot().phase,'revoke-unknown');
});
test('owner loss aborts before next mutation, clears private state and cannot resurrect late receipt',async(t)=>{
  let release!:(raw:unknown)=>void;let d!:Readonly<ReplyDraft>;let signal!:AbortSignal;
  const h=setup({overrides:{approveReply:async(draft,s)=>{d=draft;signal=s;return new Promise(r=>release=r);}}});t.after(()=>h.session.dispose());
  const review=await h.session.review(text);h.session.confirm(confirmation(review));const p=h.session.submit();h.setOwner();h.session.refreshAuthority();assert.equal(signal.aborted,true);release(receipt(d));await p;
  assert.equal(h.session.snapshot().phase,'scope-lost');assert.equal(h.session.snapshot().draft,undefined);assert.deepEqual(h.calls,['approve']);
  await assert.rejects(h.session.review(text));
});
test('local cancel while registering is unresolved and cannot trigger another mutation',async(t)=>{
  let release!:(raw:unknown)=>void;
  const h=setup({overrides:{approveReply:async(d)=>new Promise(r=>{release=()=>r(receipt(d));})}});t.after(()=>h.session.dispose());const d=await h.session.review(text);h.session.confirm(confirmation(d));const p=h.session.submit();
  h.session.cancel();assert.equal(h.session.snapshot().phase,'uncertain');release(null);await p;assert.deepEqual(h.calls,['approve']);await assert.rejects(h.session.reconcile());await assert.rejects(h.session.submit());
});
test('playback error does not retry, owner loss stops and clears actual local playback',async(t)=>{
  const h=setup();t.after(()=>h.session.dispose());await ready(h.session);h.player.fail=true;await h.session.play();
  assert.equal(h.session.snapshot().phase,'audio-ready');assert.equal(h.player.calls,1);h.player.fail=false;await h.session.play();h.setOwner();h.session.refreshAuthority();
  assert.equal(h.session.snapshot().phase,'scope-lost');assert.equal(h.session.snapshot().audio,undefined);assert.equal(h.player.bytes,undefined);await assert.rejects(h.session.play());
});
test('exact same-origin existing HTTP routes and bodies, no unexpected vendor calls',async(t)=>{
  let d:ReplyDraft;const calls:{path:string;method:string;body:unknown}[]=[];
  const request:typeof fetch=async(input,init)=>{
    const path=String(input),method=init?.method??'',b=init?.body?JSON.parse(String(init.body)):null;
    assert.equal(init?.credentials,'same-origin');assert.equal(init?.redirect,'error');assert.equal(init?.cache,'no-store');assert.deepEqual(new Headers(init?.headers).get('authorization'),null);
    calls.push({path,method,body:b});
    let out:unknown;
    if(path.endsWith('/voice/replies/approve')){d={...b,sha256:digest(b.text),characters:[...b.text].length,utf8Bytes:Buffer.byteLength(b.text)};out=receipt(d);}
    else if(path.endsWith('/voice/consents/grant'))out=grant();
    else if(path.endsWith('/voice/replies/speak'))out=makeAudio(d,b.requestId);
    else if(path.endsWith('/voice/consents/revoke'))out={status:'revoked'};
    else throw new Error('unexpected request');
    return new Response(JSON.stringify(out),{headers:{'Content-Type':'application/json'}});
  };
  const host=new HttpReplyHost(scope.projectId,{request}),player=new Playback();
  const session=new ReplySession({host,scope,mode:'fixture',isCurrentOwner:()=>true,playback:player});t.after(()=>session.dispose());
  const draft=await ready(session);assert.equal(session.snapshot().phase,'audio-ready');await session.revoke();
  const prefix='/api/projects/'+scope.projectId+'/sponsors';
  assert.deepEqual(calls,[
    {path:prefix+'/voice/replies/approve',method:'POST',body:{replyId:draft.replyId,revision:1,text}},
    {path:prefix+'/voice/consents/grant',method:'POST',body:{consentId,sha256:draft.sha256,confirm:true}},
    {path:prefix+'/voice/replies/speak',method:'POST',body:{requestId:session.snapshot().requestId,replyId:draft.replyId,expectedRevision:1}},
    {path:prefix+'/voice/consents/revoke',method:'POST',body:{consentId}}
  ]);assert.equal(player.calls,0);
});
