import { canonicalBase64,MAX_CAPTURE_MS,MAX_WAV_BYTES,MIME_TYPE,VoiceRuntimeError,normalizeCaptureLimits } from "./wav.ts";
import type { CaptureMetadata,VoiceCaptureLimits } from "./wav.ts";
import type { ReplyDraft,ReplyReceipt,ReplyHost } from "./reply-contract.ts";
export interface TakeRef extends CaptureMetadata {utteranceId:string;revision:1;}
export interface CaptureReceipt {resourceId:string;revision:number;sha256:string;consentId:string;consentStatus:"pending";durationMs:number;mimeType:"audio/wav";}
export interface ConsentReceipt {consentId:string;status:"granted";expiresAt:string;}
export interface TimedWord {word:string;punctuatedWord?:string;start:number;end:number;confidence:number;channel:number;speaker?:number;}
export type SponsorMode="fixture"|"live";
export type VoiceCapability=
  {enabled:false;mode:"disabled";deepgram:false;limits:null}|
  {enabled:true;mode:SponsorMode;deepgram:boolean;limits:Readonly<VoiceCaptureLimits>};
export interface VoiceEvidence {eventId:string;timestamp:string;requestId:string;mode:SponsorMode;result:"synthetic-fixture"|"provider-response-validated";}
export interface VoiceTranscript {
  projectId:string;tenantId:string;utteranceId:string;revision:number;actorId:string;sha256:string;
  consentIds:readonly string[];transcript:string;words:readonly TimedWord[];
  mode:"prerecorded-http";sourceMode:SponsorMode;durationMs:number;speakerLabels:"unverified-acoustic-labels";
  evidence:VoiceEvidence;
}
export interface VoiceOperation {requestId:string;status:"pending"|"complete"|"uncertain";mode:SponsorMode;evidence:VoiceEvidence|null;}
/** Raw response boundary. The session validates every receipt even for injected
 * hosts; only the application's trusted Core enforces real project ownership. */
export interface VoiceHost {
  readonly projectId:string;
  register(take:Readonly<TakeRef>,bytes:Uint8Array,signal:AbortSignal):Promise<unknown>;
  grant(receipt:Readonly<CaptureReceipt>,signal:AbortSignal):Promise<unknown>;
  transcribe(take:Readonly<TakeRef>,bytes:Uint8Array,requestId:string,signal:AbortSignal):Promise<unknown>;
  revoke(consentId:string,signal:AbortSignal):Promise<unknown>;
  operation(requestId:string,signal:AbortSignal):Promise<unknown>;
}
export class VoiceHostError extends VoiceRuntimeError {
  readonly status?:number;readonly outcome:"rejected"|"unknown";
  constructor(code:string,status?:number,outcome:"rejected"|"unknown"="unknown"){
    super(code,outcome==="rejected"?"Core rejected the voice operation.":"Voice operation outcome is not confirmed.");this.name="VoiceHostError";this.status=status;this.outcome=outcome;
  }
}
const obj=(x:unknown):Record<string,unknown>|null=>typeof x==="object"&&x!==null&&!Array.isArray(x)?x as Record<string,unknown>:null;
const id=(x:unknown):x is string=>typeof x==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,179}$/.test(x);
const num=(x:unknown):x is number=>typeof x==="number"&&Number.isFinite(x);
const int=(x:unknown):x is number=>num(x)&&Number.isSafeInteger(x);
const mode=(x:unknown):x is SponsorMode=>x==="fixture"||x==="live";
const date=(x:unknown):x is string=>typeof x==="string"&&x.length<=64&&Number.isFinite(Date.parse(x));
const bounded=(x:unknown,max:number):x is string=>typeof x==="string"&&new TextEncoder().encode(x).byteLength<=max;
function invalid():never{throw new VoiceHostError("invalid-receipt");}
export function assertProjectId(value:string):string{
  if(!id(value))throw new VoiceRuntimeError("invalid-project","A valid scoped Core project is required.");
  return value;
}
export function parseCapability(raw:unknown):VoiceCapability{
  const c=obj(raw);
  if(c?.enabled===false&&c.mode==="disabled"&&c.deepgram===false)return {enabled:false,mode:"disabled",deepgram:false,limits:null};
  const l=obj(c?.voiceCapture);
  if(!c||c.enabled!==true||!mode(c.mode)||typeof c.deepgram!=="boolean"||c.streamingSpeech!==false||
    !l||!int(l.maxBytes)||!int(l.maxDurationMs)||!int(l.maxJsonBytes)||
    l.maxBytes>MAX_WAV_BYTES||l.maxDurationMs>MAX_CAPTURE_MS||l.maxJsonBytes!==Math.ceil(l.maxBytes/3)*4+4096)invalid();
  const limits=normalizeCaptureLimits({maxBytes:l.maxBytes,maxDurationMs:l.maxDurationMs,maxJsonBytes:l.maxJsonBytes});
  return {enabled:true,mode:c.mode,deepgram:c.deepgram,limits};
}
export function parseCapture(raw:unknown,take:Readonly<TakeRef>):CaptureReceipt{
  const c=obj(obj(raw)?.capture);
  if(!c||c.resourceId!==take.utteranceId||c.revision!==take.revision||c.sha256!==take.sha256||
    !id(c.consentId)||c.consentStatus!=="pending"||c.durationMs!==take.durationMs||c.mimeType!==MIME_TYPE)invalid();
  return {resourceId:take.utteranceId,revision:take.revision,sha256:take.sha256,consentId:c.consentId,
    consentStatus:"pending",durationMs:take.durationMs,mimeType:MIME_TYPE};
}
export function parseConsent(raw:unknown,capture:Readonly<CaptureReceipt>):ConsentReceipt{
  const c=obj(obj(raw)?.consent);
  if(!c||c.consentId!==capture.consentId||c.status!=="granted"||!date(c.expiresAt))invalid();
  return {consentId:capture.consentId,status:"granted",expiresAt:c.expiresAt};
}
function parseEvidence(raw:unknown,projectId:string,take:Readonly<TakeRef>,requestId:string,
  sourceMode:SponsorMode,tenantId?:string,actorId?:string):VoiceEvidence{
  const e=obj(raw);
  if(!e||e.schema!==1||e.projectId!==projectId||!id(e.tenantId)||!id(e.actorId)||e.requestId!==requestId||
    (tenantId!==undefined&&e.tenantId!==tenantId)||(actorId!==undefined&&e.actorId!==actorId)||
    e.provider!=="deepgram"||e.operation!=="transcribe-utterance"||e.mode!==sourceMode||
    e.result!==(sourceMode==="fixture"?"synthetic-fixture":"provider-response-validated")||!id(e.eventId)||!date(e.timestamp)||
    !Array.isArray(e.refs)||e.refs.length!==1)invalid();
  const ref=obj(e.refs[0]);
  if(!ref||ref.id!==take.utteranceId||ref.revision!==take.revision||ref.sha256!==take.sha256)invalid();
  return {eventId:e.eventId,timestamp:e.timestamp,requestId,mode:sourceMode,
    result:sourceMode==="fixture"?"synthetic-fixture":"provider-response-validated"};
}
export function parseTranscript(raw:unknown,projectId:string,take:Readonly<TakeRef>,receipt:Readonly<CaptureReceipt>,requestId:string):VoiceTranscript{
  const root=obj(raw),t=obj(root?.transcript);
  if(!t||t.projectId!==projectId||!id(t.tenantId)||!id(t.actorId)||t.utteranceId!==take.utteranceId||t.revision!==take.revision||
    t.sha256!==take.sha256||!Array.isArray(t.consentIds)||t.consentIds.length!==1||t.consentIds[0]!==receipt.consentId||
    t.durationMs!==take.durationMs||t.mode!=="prerecorded-http"||!mode(t.sourceMode)||t.speakerLabels!=="unverified-acoustic-labels"||
    !bounded(t.transcript,32_000)||!Array.isArray(t.words)||t.words.length>5000||(t.transcript.trim()&&!t.words.length))invalid();
  const words:TimedWord[]=[];let last=-1;const labels=new Set<number>();
  for(const item of t.words){
    const w=obj(item);
    if(!w||!bounded(w.word,256)||!num(w.start)||!num(w.end)||w.start<0||w.end<w.start||
      w.start<last||w.end*1000>take.durationMs+1000||!num(w.confidence)||w.confidence<0||w.confidence>1||
      !int(w.channel)||w.channel!==0||(w.punctuatedWord!==undefined&&!bounded(w.punctuatedWord,256))||
      (w.speaker!==undefined&&(!int(w.speaker)||w.speaker<0)))invalid();
    last=w.start;
    if(w.speaker!==undefined)labels.add(w.speaker);
    words.push({word:w.word,start:w.start,end:w.end,confidence:w.confidence,channel:w.channel,
      ...(w.punctuatedWord!==undefined?{punctuatedWord:w.punctuatedWord}:{}),...(w.speaker!==undefined?{speaker:w.speaker}:{})});
  }
  if(labels.size>1)invalid();
  const evidence=parseEvidence(root?.evidence,projectId,take,requestId,t.sourceMode,t.tenantId,t.actorId);
  return {projectId,tenantId:t.tenantId,actorId:t.actorId,utteranceId:take.utteranceId,revision:take.revision,sha256:take.sha256,
    consentIds:[receipt.consentId],transcript:t.transcript,words,mode:"prerecorded-http",sourceMode:t.sourceMode,
    durationMs:take.durationMs,speakerLabels:"unverified-acoustic-labels",evidence};
}
export function parseOperation(raw:unknown,projectId:string,take:Readonly<TakeRef>,requestId:string):VoiceOperation{
  const o=obj(obj(raw)?.operation);
  if(!o||o.requestId!==requestId||o.provider!=="deepgram"||o.operation!=="transcribe-utterance"||!mode(o.mode)||
    (o.status!=="pending"&&o.status!=="uncertain"&&o.status!=="complete"))invalid();
  if(o.status==="complete"){
    return {requestId,status:o.status,mode:o.mode,evidence:parseEvidence(o.evidence,projectId,take,requestId,o.mode)};
  }
  if(o.evidence!==null)invalid();
  return {requestId,status:o.status,mode:o.mode,evidence:null};
}
export function parseRevoke(raw:unknown):void {if(obj(raw)?.status!=="revoked")invalid();}
const MAX_RESPONSE_BYTES=4*1024*1024;
async function boundedJson(response:Response):Promise<unknown>{
  if(!response.headers.get("content-type")?.toLowerCase().includes("json")||!response.body)invalid();
  const reader=response.body.getReader(),decoder=new TextDecoder();let size=0,result="";
  try{
    while(true){
      const next=await reader.read();if(next.done)break;
      size+=next.value.byteLength;if(size>MAX_RESPONSE_BYTES){await reader.cancel();invalid();}
      result+=decoder.decode(next.value,{stream:true});
    }
    result+=decoder.decode();
    return JSON.parse(result) as unknown;
  }catch(error){if(error instanceof VoiceHostError)throw error;invalid();}
  finally{reader.releaseLock();}
}
export class HttpVoiceHost implements VoiceHost,ReplyHost{
  readonly projectId:string;
  readonly #request:typeof fetch;
  readonly #token?:string;
  readonly #base:string;
  constructor(projectId:string,options:{token?:string;request?:typeof fetch}={}){
    this.projectId=assertProjectId(projectId);this.#token=options.token;this.#request=options.request??((input,init)=>globalThis.fetch(input,init));
    this.#base="/api/projects/"+encodeURIComponent(this.projectId)+"/sponsors";
  }
  async #call(path:string,body:unknown|null,signal:AbortSignal):Promise<unknown>{
    if(signal.aborted)throw new VoiceHostError("cancelled");
    try{
      const headers=new Headers({Accept:"application/json",...(body!==null?{"Content-Type":"application/json"}:{})});
      if(this.#token)headers.set("Authorization","Bearer "+this.#token);
      const response=await this.#request(this.#base+path,{method:body!==null?"POST":"GET",headers,
        credentials:"same-origin",redirect:"error",cache:"no-store",signal:AbortSignal.any([signal,AbortSignal.timeout(150_000)]),
        ...(body!==null?{body:JSON.stringify(body)}:{})});
      const raw=await boundedJson(response);
      if(!response.ok){
        const c=obj(obj(raw)?.error)?.code;
        const code=typeof c==="string"&&/^[a-z0-9_]{1,64}$/.test(c)?c:"core_rejected";
        const outcome=[400,401,403,404,413,422].includes(response.status)?"rejected":"unknown";
        throw new VoiceHostError(code,response.status,outcome);
      }
      return raw;
    }catch(error){if(error instanceof VoiceHostError)throw error;throw new VoiceHostError(signal.aborted?"cancelled":"transport");}
  }
  /** Explicit read-only discovery; no provider probe or inference. */
  async capabilities(signal=new AbortController().signal):Promise<VoiceCapability>{return parseCapability(await this.#call("",null,signal));}
  register(take:Readonly<TakeRef>,bytes:Uint8Array,signal:AbortSignal){
    return this.#call("/voice/captures/register",{utteranceId:take.utteranceId,revision:take.revision,bytesBase64:canonicalBase64(bytes),selfRecorded:true},signal);
  }
  grant(receipt:Readonly<CaptureReceipt>,signal:AbortSignal){
    return this.#call("/voice/consents/grant",{consentId:receipt.consentId,sha256:receipt.sha256,confirm:true},signal);
  }
  transcribe(take:Readonly<TakeRef>,bytes:Uint8Array,requestId:string,signal:AbortSignal){
    if(!id(requestId))invalid();
    return this.#call("/voice/captures/transcribe",{requestId,utteranceId:take.utteranceId,expectedRevision:take.revision,bytesBase64:canonicalBase64(bytes)},signal);
  }
  approveReply(draft:Readonly<ReplyDraft>,signal:AbortSignal){
    return this.#call("/voice/replies/approve",{replyId:draft.replyId,revision:draft.revision,text:draft.text},signal);
  }
  grantReply(receipt:Readonly<ReplyReceipt>,signal:AbortSignal){
    return this.#call("/voice/consents/grant",{consentId:receipt.consentId,sha256:receipt.sha256,confirm:true},signal);
  }
  speakReply(draft:Readonly<ReplyDraft>,requestId:string,signal:AbortSignal){
    if(!id(requestId))invalid();
    return this.#call("/voice/replies/speak",{requestId,replyId:draft.replyId,expectedRevision:draft.revision},signal);
  }
  revoke(consentId:string,signal:AbortSignal){if(!id(consentId))invalid();return this.#call("/voice/consents/revoke",{consentId},signal);}
  operation(requestId:string,signal:AbortSignal){if(!id(requestId))invalid();return this.#call("/operations/"+encodeURIComponent(requestId),null,signal);}
}
