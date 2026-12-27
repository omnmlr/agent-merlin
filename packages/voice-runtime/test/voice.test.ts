import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {VoiceSession,VoiceRuntimeError,HttpVoiceHost,VoiceHostError,encodeRecording,resampleMono,encodePcm16,canonicalBase64,MAX_CAPTURE_MS,MAX_WAV_BYTES,WAV_SAMPLE_RATE} from "../src/index.ts";
import type {VoiceHost,TakeRef,CaptureReceipt,RecordingSource,CaptureRun,MonoRecording,VoiceSnapshot,VoiceConfirmation} from "../src/index.ts";
function synthetic(seconds=.5,rate=48000,amplitude=.4):MonoRecording{
  const samples=Float32Array.from({length:Math.floor(seconds*rate)},(_,i)=>amplitude*Math.sin(2*Math.PI*440*i/rate));
  return {samples,sourceRate:rate,end:"user"};
}
const until=async(fn:()=>boolean)=>{for(let i=0;i<180;i++){if(fn())return;await new Promise(r=>setTimeout(r,5));}throw Error("Synthetic test did not settle.");};
function deferred<T>(){let resolve!:(v:T)=>void,reject!:(e:unknown)=>void;const promise=new Promise<T>((r,j)=>{resolve=r;reject=j;});return {promise,resolve,reject};}
class FixtureSource implements RecordingSource{
  begins=0;cancels=0;stops=0;private current?:ReturnType<typeof deferred<MonoRecording>>;
  async begin(signal:AbortSignal,onProgress?:Parameters<RecordingSource["begin"]>[1]):Promise<CaptureRun>{
    this.begins++;const d=deferred<MonoRecording>();this.current=d;
    const cancel=()=>{this.cancels++;d.reject(new VoiceRuntimeError("cancelled","synthetic cancel"));};
    signal.addEventListener("abort",cancel,{once:true});
    onProgress?.({durationMs:100,peak:.4,clippingRatio:0});
    return {result:d.promise,stop:()=>{this.stops++;d.resolve(synthetic());},cancel};
  }
}
const PROJECT="project-1",TENANT="tenant-1",ACTOR="owner-1",CONSENT="consent-1";
const digest=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");
const capture=(take:Readonly<TakeRef>):{capture:CaptureReceipt}=>({capture:{resourceId:take.utteranceId,revision:1,sha256:take.sha256,consentId:CONSENT,consentStatus:"pending",durationMs:take.durationMs,mimeType:"audio/wav"}});
const grant=()=>({consent:{consentId:CONSENT,status:"granted",expiresAt:new Date(Date.now()+600_000).toISOString()}});
const evidence=(take:Readonly<TakeRef>,rid:string,mode:"fixture"|"live"="fixture")=>({schema:1,eventId:"event-1",timestamp:new Date().toISOString(),
  projectId:PROJECT,tenantId:TENANT,actorId:ACTOR,requestId:rid,provider:"deepgram",operation:"transcribe-utterance",mode,
  result:mode==="fixture"?"synthetic-fixture":"provider-response-validated",refs:[{id:take.utteranceId,revision:1,sha256:take.sha256}],metrics:{}});
const transcript=(take:Readonly<TakeRef>,rid:string,mode:"fixture"|"live"="fixture")=>({transcript:{projectId:PROJECT,tenantId:TENANT,actorId:ACTOR,
  utteranceId:take.utteranceId,revision:1,sha256:take.sha256,consentIds:[CONSENT],transcript:"synthetic transcript",
  words:[{word:"synthetic",start:.01,end:.1,channel:0,confidence:.95,speaker:0},{word:"transcript",start:.1,end:.2,channel:0,confidence:.9,speaker:0}],
  mode:"prerecorded-http",sourceMode:mode,durationMs:take.durationMs,speakerLabels:"unverified-acoustic-labels"},evidence:evidence(take,rid,mode)});
function fixtureHost(overrides:Partial<VoiceHost>={}){
  const calls:string[]=[];let lastTake:TakeRef|undefined,lastId:string|undefined;
  const host:VoiceHost={
    projectId:PROJECT,
    async register(take,bytes){calls.push("register");lastTake={...take};assert.equal(digest(bytes),take.sha256);return capture(take);},
    async grant(receipt){calls.push("grant");assert.equal(receipt.sha256,lastTake?.sha256);return grant();},
    async transcribe(take,bytes,rid){calls.push("transcribe");lastId=rid;assert.equal(digest(bytes),take.sha256);return transcript(take,rid);},
    async revoke(id){calls.push("revoke");assert.equal(id,CONSENT);return {status:"revoked"};},
    async operation(rid){calls.push("operation");return {operation:{requestId:rid,status:"complete",provider:"deepgram",operation:"transcribe-utterance",mode:"fixture",evidence:evidence(lastTake!,rid)}}},
    ...overrides
  };
  return {host,calls,lastId:()=>lastId,lastTake:()=>lastTake};
}
function approval(s:VoiceSession):VoiceConfirmation{
  const take=s.snapshot().take!;return {utteranceId:take.utteranceId,sha256:take.sha256,selfRecorded:true,singleSpeaker:true,purpose:"deepgram-transcription"};
}
async function preview(s:VoiceSession){await s.start();assert.equal(s.snapshot().phase,"recording");s.stop();await until(()=>s.snapshot().phase==="preview");}
test("real standard PCM WAV header, signed quantization, digest and cap",async()=>{
  const bytes=encodePcm16(new Float32Array([-1,-.5,0,.5,1,NaN]));
  const b=Buffer.from(bytes);assert.equal(b.toString("ascii",0,4),"RIFF");assert.equal(b.readUInt32LE(4)+8,b.length);
  assert.equal(b.toString("ascii",8,12),"WAVE");assert.equal(b.toString("ascii",12,16),"fmt ");assert.equal(b.readUInt16LE(20),1);
  assert.equal(b.readUInt16LE(22),1);assert.equal(b.readUInt32LE(24),16000);assert.equal(b.readUInt16LE(34),16);
  assert.equal(b.toString("ascii",36,40),"data");assert.equal(b.readUInt32LE(40),12);
  assert.deepEqual(Array.from({length:6},(_,i)=>b.readInt16LE(44+i*2)),[-32768,-16384,0,16384,32767,0]);
  const r=await encodeRecording(synthetic(30,48000));assert.equal(r.byteLength,960044);assert.equal(r.durationMs,MAX_CAPTURE_MS);
  assert.equal(r.sha256,digest(r.bytes));assert.ok(r.byteLength<MAX_WAV_BYTES);
  assert.equal(canonicalBase64(r.bytes),Buffer.from(r.bytes).toString("base64"));
  assert.throws(()=>resampleMono(new Float32Array(48000*30+1),48000),/outside/);
  assert.throws(()=>encodePcm16(new Float32Array(16000*30+1)),/outside/);
});
test("rate conversion handles fractional 44.1 kHz and actual exported clipping metadata",async()=>{
  const r=await encodeRecording(synthetic(.75,44100));assert.equal(r.sampleRate,WAV_SAMPLE_RATE);
  assert.equal(r.durationMs,750);assert.equal(r.sampleCount,12000);assert.ok(r.peak>.3&&r.peak<.5);
  const clipped=await encodeRecording({samples:new Float32Array(160).fill(1),sourceRate:16000,end:"limit"});
  assert.equal(clipped.clippedSamples,160);assert.equal(clipped.clippingRatio,1);assert.equal(clipped.endedBy,"limit");
  assert.equal(resampleMono(new Float32Array([-.5,.5]),8000).length,4);
});
test("capture→local preview→explicit approval→explicit three-step submission, with no automatic dispatch",async(t)=>{
  const x=fixtureHost();const source=new FixtureSource();const phases:VoiceSnapshot["phase"][]=[];
  const s=new VoiceSession({host:x.host,source,canApprove:()=>true,onState:v=>phases.push(v.phase)});t.after(()=>s.dispose());
  assert.equal(source.begins,0);assert.deepEqual(x.calls,[]);
  await preview(s);assert.deepEqual(x.calls,[]);
  const url=s.previewUrl();const local=new Uint8Array(await (await fetch(url)).arrayBuffer());
  assert.equal(digest(local),s.snapshot().take?.sha256);
  assert.throws(()=>s.confirm({...approval(s),sha256:"0".repeat(64)}),/exact reviewed/);
  assert.throws(()=>s.confirm({...approval(s),singleSpeaker:false as true}),/containing no other speaker/);
  s.confirm(approval(s));assert.equal(s.snapshot().phase,"approved");assert.deepEqual(x.calls,[]);
  const result=await s.submit();
  assert.deepEqual(x.calls,["register","grant","transcribe"]);assert.equal(result.phase,"transcript-ready");
  assert.equal(result.transcript?.sourceMode,"fixture");assert.equal(result.transcript?.transcript,"synthetic transcript");
  assert.equal(result.transcript?.speakerLabels,"unverified-acoustic-labels");
  assert.ok(phases.includes("registering")&&phases.includes("granting")&&phases.includes("transcribing"));
  assert.ok(!("bytes" in result.take!));assert.equal(result.captureOrigin,"injected-source");
  await assert.rejects(s.submit(),/fresh explicitly approved/);
  assert.throws(()=>s.discard(),/local bytes only/);
  await s.revoke();assert.equal(s.snapshot().phase,"revoked");assert.equal(s.snapshot().transcript,undefined);
  await assert.rejects(fetch(url));s.discard({acknowledgeRemoteState:true});assert.equal(s.snapshot().phase,"idle");
});
test("permission denial, device failure and cancelled permission never upload",async()=>{
  for(const code of ["permission-denied","microphone-unavailable","microphone-lost"]){
    const x=fixtureHost(),s=new VoiceSession({host:x.host,canApprove:()=>true,source:{async begin(){throw new VoiceRuntimeError(code,"fixture denied")}}});
    await s.start();assert.equal(s.snapshot().phase,code==="permission-denied"?"permission-denied":"unavailable");assert.deepEqual(x.calls,[]);s.dispose();
  }
  const pending=deferred<CaptureRun>();let cleanup=0;
  const x=fixtureHost(),s=new VoiceSession({host:x.host,canApprove:()=>true,source:{begin:()=>pending.promise}});
  const start=s.start();s.cancel();pending.resolve({result:Promise.resolve(synthetic()),stop(){},cancel(){cleanup++;}});
  await start;assert.equal(s.snapshot().phase,"cancelled");assert.equal(cleanup,1);assert.deepEqual(x.calls,[]);s.dispose();
});
test("owner check and role loss prevent provider dispatch, local consent has no effect",async()=>{
  let owner=false;
  const x=fixtureHost(),s=new VoiceSession({host:x.host,source:new FixtureSource(),canApprove:()=>owner});
  await preview(s);assert.throws(()=>s.confirm(approval(s)),/owner/);owner=true;s.confirm(approval(s));owner=false;
  await assert.rejects(s.submit(),/owner/);assert.deepEqual(x.calls,[]);s.dispose();
  const y=fixtureHost(),z=new VoiceSession({host:{...y.host,async register(t,b,sig){const res=await y.host.register(t,b,sig);owner=false;return res;}},source:new FixtureSource(),canApprove:()=>owner});
  owner=true;await preview(z);z.confirm(approval(z));assert.equal((await z.submit()).phase,"rejected");assert.deepEqual(y.calls,["register"]);z.dispose();
});
test("bad capture digest prevents grant; bad transcript scope never released",async()=>{
  const x=fixtureHost(),s=new VoiceSession({host:{...x.host,async register(t){return {capture:{...capture(t).capture,sha256:"0".repeat(64)}}}},source:new FixtureSource(),canApprove:()=>true});
  await preview(s);s.confirm(approval(s));assert.equal((await s.submit()).phase,"uncertain");assert.deepEqual(x.calls,[]);
  await assert.rejects(s.submit(),/fresh/);s.dispose();
  const y=fixtureHost(),a=new VoiceSession({host:{...y.host,async transcribe(t,b,r){const v=await y.host.transcribe(t,b,r,new AbortController().signal) as ReturnType<typeof transcript>;v.transcript.projectId="wrong";return v;}},source:new FixtureSource(),canApprove:()=>true});
  await preview(a);a.confirm(approval(a));const bad=await a.submit();assert.equal(bad.phase,"uncertain");assert.equal(bad.transcript,undefined);
  assert.equal((await a.reconcile()).phase,"complete-no-transcript");assert.equal(a.snapshot().transcript,undefined);assert.equal(a.snapshot().operation?.status,"complete");a.dispose();
});
test("cancel in-flight transcription does not fabricate completion or retry; owner can reconcile and revoke",async(t)=>{
  const x=fixtureHost(),pending=deferred<unknown>();
  const host={...x.host,async transcribe(take:Readonly<TakeRef>,bytes:Uint8Array,rid:string,signal:AbortSignal){x.calls.push("transcribe");return pending.promise;}};
  const s=new VoiceSession({host,source:new FixtureSource(),canApprove:()=>true});t.after(()=>s.dispose());
  await preview(s);s.confirm(approval(s));const sending=s.submit();await until(()=>s.snapshot().phase==="transcribing");
  const requestId=s.snapshot().requestId!,ref=s.snapshot().take!;
  s.cancel();assert.equal(s.snapshot().phase,"uncertain");assert.equal(s.snapshot().uncertainAt,"transcribing");
  pending.resolve(transcript(ref,requestId));await sending;
  assert.equal(s.snapshot().transcript,undefined);assert.equal(s.snapshot().phase,"uncertain");
  await assert.rejects(s.submit(),/fresh/);assert.deepEqual(x.calls,["register","grant","transcribe"]);
  const reconciled=await s.reconcile();assert.equal(reconciled.phase,"complete-no-transcript");assert.equal(reconciled.transcript,undefined);
  await s.revoke();assert.equal(s.snapshot().phase,"revoked");assert.deepEqual(x.calls,["register","grant","transcribe","operation","revoke"]);
});
test("observer reentrant cancel before register and during grant never sends the next operation",async()=>{
  const x=fixtureHost();let s!:VoiceSession;
  s=new VoiceSession({host:x.host,source:new FixtureSource(),canApprove:()=>true,onState:v=>{if(v.phase==="registering")s.cancel();}});
  await preview(s);s.confirm(approval(s));assert.equal((await s.submit()).phase,"uncertain");assert.deepEqual(x.calls,[]);s.dispose();
  const y=fixtureHost();let v!:VoiceSession;
  v=new VoiceSession({host:y.host,source:new FixtureSource(),canApprove:()=>true,onState:q=>{if(q.phase==="granting")v.cancel();}});
  await preview(v);v.confirm(approval(v));assert.equal((await v.submit()).phase,"uncertain");assert.deepEqual(y.calls,["register"]);v.dispose();
});
test("same-origin HTTP contract sends exact reviewed bytes, consent and request IDs only, no provider URLs",async(t)=>{
  const calls:Array<{path:string;method:string;body:any;headers:Headers}>=[];
  let current:TakeRef|undefined,currentId:string|undefined;
  const request:typeof fetch=async(input,init)=>{
    const path=String(input);assert.ok(path.startsWith("/api/projects/project-1/sponsors/"));assert.equal(init?.credentials,"same-origin");assert.equal(init?.redirect,"error");
    const body=init?.body?JSON.parse(String(init.body)):null;const headers=init?.headers as Headers;
    assert.equal(headers.get("Authorization"),"Bearer fixture-private-bearer");
    assert.equal(headers.get("Content-Type"),"application/json");
    calls.push({path,method:init?.method??"",body,headers});
    let value:unknown;
    if(path.endsWith("/register")){
      assert.deepEqual(Object.keys(body).sort(),["bytesBase64","revision","selfRecorded","utteranceId"]);
      assert.equal(body.selfRecorded,true);assert.equal(body.revision,1);
      const bytes=Buffer.from(body.bytesBase64,"base64");assert.equal(bytes.toString("ascii",0,4),"RIFF");
      current={...s.snapshot().take!};assert.equal(digest(bytes),current.sha256);value=capture(current);
    }else if(path.endsWith("/grant")){
      assert.deepEqual(body,{consentId:CONSENT,sha256:current?.sha256,confirm:true});value=grant();
    }else if(path.endsWith("/transcribe")){
      assert.deepEqual(Object.keys(body).sort(),["bytesBase64","expectedRevision","requestId","utteranceId"]);
      assert.equal(body.utteranceId,current?.utteranceId);assert.equal(digest(Buffer.from(body.bytesBase64,"base64")),current?.sha256);
      currentId=body.requestId;value=transcript(current!,currentId!);
    }else throw Error("Unexpected fixture route");
    return new Response(JSON.stringify(value),{status:path.endsWith("/register")?201:200,headers:{"Content-Type":"application/json"}});
  };
  const host=new HttpVoiceHost(PROJECT,{token:"fixture-private-bearer",request});const s=new VoiceSession({host,source:new FixtureSource(),canApprove:()=>true});
  t.after(()=>s.dispose());await preview(s);s.confirm(approval(s));assert.equal((await s.submit()).phase,"transcript-ready");
  assert.equal(calls.length,3);assert.ok(!JSON.stringify(calls.map(c=>c.body)).includes("fixture-private-bearer"));
  assert.equal(s.snapshot().requestId,currentId);
});
test("HTTP response errors are sanitized, no automatic retry after unknown and no remote transcript copied on disposal",async()=>{
  let n=0;
  const host=new HttpVoiceHost(PROJECT,{request:async()=>{n++;return new Response(JSON.stringify({error:{code:"sponsor_outcome_uncertain",message:"PRIVATE_PROVIDER_DETAIL"}}),{status:409,headers:{"Content-Type":"application/json"}})}});
  const s=new VoiceSession({host,source:new FixtureSource(),canApprove:()=>true});await preview(s);s.confirm(approval(s));const r=await s.submit();
  assert.equal(r.phase,"uncertain");assert.equal(r.errorCode,"sponsor_outcome_uncertain");assert.doesNotMatch(JSON.stringify(r),/PRIVATE_PROVIDER_DETAIL/);
  await assert.rejects(s.submit(),/fresh/);assert.equal(n,1);s.dispose();assert.equal(s.snapshot().phase,"uncertain");
});

test("explicit capability discovery returns operator-tightened limits; recording honors them without provider probe",async()=>{
  let requests=0;
  const host=new HttpVoiceHost(PROJECT,{request:async(input,init)=>{
    requests++;assert.equal(String(input),"/api/projects/project-1/sponsors");assert.equal(init?.method,"GET");
    return new Response(JSON.stringify({enabled:true,mode:"fixture",deepgram:true,streamingSpeech:false,
      voiceCapture:{maxBytes:81920,maxDurationMs:2500,maxJsonBytes:Math.ceil(81920/3)*4+4096}}),{headers:{"Content-Type":"application/json"}});
  }});
  const caps=await host.capabilities();assert.equal(requests,1);assert.equal(caps.enabled,true);
  if(!caps.enabled)throw Error("Fixture caps unavailable");
  const x=fixtureHost(),src:RecordingSource={async begin(signal,progress,limits){
    assert.equal(limits?.maxDurationMs,2500);assert.equal(limits?.maxBytes,81920);
    const d=deferred<MonoRecording>();
    return {result:d.promise,stop(){d.resolve(synthetic(3));},cancel(){d.reject(new VoiceRuntimeError("cancelled","cancel"));}};
  }};
  const s=new VoiceSession({host:x.host,source:src,limits:caps.limits,expectedMode:caps.mode,canApprove:()=>true});
  await s.start();s.stop();await until(()=>s.snapshot().phase==="error");
  assert.equal(s.snapshot().errorCode,"capture-limit");assert.deepEqual(x.calls,[]);s.dispose();
});
test("expected provider mode mismatch does not disguise synthetic fixture as live",async()=>{
  const x=fixtureHost(),s=new VoiceSession({host:x.host,source:new FixtureSource(),canApprove:()=>true,expectedMode:"live"});
  await preview(s);s.confirm(approval(s));const r=await s.submit();assert.equal(r.phase,"uncertain");assert.equal(r.errorCode,"mode-mismatch");assert.equal(r.transcript,undefined);s.dispose();
});
