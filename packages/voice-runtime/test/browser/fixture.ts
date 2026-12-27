// Browser harness uses the real browser microphone API with Chromium's explicit
// deterministic fake-media flags; Core responses here are synthetic only.
import { VoiceSession,HttpVoiceHost,sha256Hex } from "../../src/index.ts";
import type { VoiceSnapshot,VoiceCaptureLimits,VoiceSession as SessionType } from "../../src/index.ts";
const project="fixture-project",actor="fixture-owner",tenant="fixture-tenant",consentId="fixture-consent";
let s:SessionType,recordedBytes:string|null=null;
const calls:Array<{route:string;bytes:number}>=[];
const tracks:MediaStreamTrack[]=[];
const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
navigator.mediaDevices.getUserMedia=async constraints=>{const stream=await original(constraints);tracks.push(...stream.getTracks());return stream;};
let preview:string|null=null;
const audio=document.querySelector<HTMLAudioElement>("#preview")!;
const output=document.querySelector<HTMLOutputElement>("#phase")!;
function json(value:unknown,status=200){return new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json"}});}
const request:typeof fetch=async (input,init)=>{
  const route=String(input);if(!route.startsWith("/api/projects/fixture-project/sponsors/"))throw Error("Unexpected fixture route");
  const body=JSON.parse(String(init?.body)) as Record<string,unknown>;
  const take=s.snapshot().take;
  if(!take)throw Error("Missing capture");
  const base64=typeof body.bytesBase64==="string"?body.bytesBase64:"";
  const bytes=Uint8Array.from(atob(base64),x=>x.charCodeAt(0));
  calls.push({route,bytes:bytes.length});
  if(route.endsWith("/register")){
    if(body.selfRecorded!==true||body.utteranceId!==take.utteranceId||await sha256Hex(bytes)!==take.sha256)throw Error("Capture bytes/digest mismatch");
    recordedBytes=base64;
    return json({capture:{resourceId:take.utteranceId,revision:1,sha256:take.sha256,consentId,consentStatus:"pending",durationMs:take.durationMs,mimeType:"audio/wav"}},201);
  }
  if(route.endsWith("/grant")){
    if(body.consentId!==consentId||body.sha256!==take.sha256||body.confirm!==true)throw Error("Consent mismatch");
    return json({consent:{consentId,status:"granted",expiresAt:new Date(Date.now()+600_000).toISOString()}});
  }
  if(route.endsWith("/transcribe")){
    if(base64!==recordedBytes||body.utteranceId!==take.utteranceId||body.expectedRevision!==1||typeof body.requestId!=="string")throw Error("Transcription binding mismatch");
    return json({transcript:{projectId:project,tenantId:tenant,actorId:actor,utteranceId:take.utteranceId,revision:1,sha256:take.sha256,
      consentIds:[consentId],transcript:"synthetic fixture only",words:[{word:"synthetic",start:0,end:.1,confidence:1,channel:0,speaker:0}],
      mode:"prerecorded-http",sourceMode:"fixture",durationMs:take.durationMs,speakerLabels:"unverified-acoustic-labels"},
      evidence:{schema:1,projectId:project,tenantId:tenant,actorId:actor,eventId:"fixture-event",timestamp:new Date().toISOString(),
       requestId:body.requestId,provider:"deepgram",operation:"transcribe-utterance",mode:"fixture",result:"synthetic-fixture",refs:[{id:take.utteranceId,revision:1,sha256:take.sha256}],metrics:{}}});
  }
  throw Error("Unexpected fixture operation");
};
const render=(snap:VoiceSnapshot)=>{
  output.value=snap.phase;
  if(snap.phase==="preview"){preview=s.previewUrl();audio.src=preview;}
};
function make(limits?:VoiceCaptureLimits){
  s?.dispose();
  calls.length=0;recordedBytes=null;preview=null;audio.removeAttribute("src");
  s=new VoiceSession({host:new HttpVoiceHost(project,{request}),limits,expectedMode:"fixture",canApprove:()=>true,onState:render});
  render(s.snapshot());
}
make();
const button=(id:string,fn:()=>void)=>document.querySelector<HTMLButtonElement>("#"+id)!.addEventListener("click",fn);
button("record",()=>{void s.start();});button("stop",()=>s.stop());
button("confirm",()=>{const take=s.snapshot().take!;s.confirm({utteranceId:take.utteranceId,sha256:take.sha256,selfRecorded:true,singleSpeaker:true,purpose:"deepgram-transcription"});});
button("send",()=>{void s.submit();});button("cancel",()=>s.cancel());button("discard",()=>{s.discard({acknowledgeRemoteState:true});audio.removeAttribute("src");});
button("short",()=>make({maxBytes:MAX_SHORT_BYTES,maxDurationMs:500}));
const MAX_SHORT_BYTES=16_044;
Object.assign(window,{voiceFixture:{
  snapshot:()=>s.snapshot(),calls:()=>structuredClone(calls),trackStates:()=>tracks.map(x=>x.readyState),
  audioPaused:()=>audio.paused,preview:()=>preview,
  previewBytes:async()=>{if(!preview)throw Error("No local preview");const data=new Uint8Array(await (await fetch(preview)).arrayBuffer());
    const view=new DataView(data.buffer);let max=0,nonzero=0;for(let i=44;i<data.length;i+=2){const level=Math.abs(view.getInt16(i,true));if(level)nonzero++;max=Math.max(max,level);}
    return {sha256:await sha256Hex(data),length:data.length,rate:view.getUint32(24,true),channels:view.getUint16(22,true),bits:view.getUint16(34,true),
      format:view.getUint16(20,true),tag:String.fromCharCode(...data.slice(0,4)),nonzero,max};
  }
}});
