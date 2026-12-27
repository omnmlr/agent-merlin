import { VoiceHostError } from './host.ts';
import { VoiceRuntimeError,sha256Hex } from './wav.ts';
import type { SponsorMode,ConsentReceipt,VoiceEvidence } from './host.ts';
export const MAX_REPLY_AUDIO_BYTES=2*1024*1024;
export const MAX_REPLY_AUDIO_MS=60_000;
export const MAX_REPLY_TEXT_UNITS=2000;
export interface ReplyScope {projectId:string;tenantId:string;actorId:string;}
export interface ReplyLimits {maxChars:number;maxAudioBytes:number;maxAudioMs:number;}
export const DEFAULT_REPLY_LIMITS:Readonly<ReplyLimits>=Object.freeze({maxChars:160,maxAudioBytes:MAX_REPLY_AUDIO_BYTES,maxAudioMs:MAX_REPLY_AUDIO_MS});
export interface ReplyDraft {replyId:string;revision:1;text:string;sha256:string;characters:number;utf8Bytes:number;}
export interface ReplyConfirmation extends ReplyScope {
  replyId:string;revision:1;text:string;sha256:string;mode:SponsorMode;
  purpose:'buffered-speech-reply';approvedExactText:true;sendForSynthesis:true;
}
export interface ReplyReceipt {resourceId:string;revision:1;sha256:string;consentId:string;consentStatus:'pending';approvalId:string;}
export interface ReplyAudioMeta {mimeType:'audio/wav';byteLength:number;sha256:string;sampleRate:number;channels:1;bitsPerSample:16;durationMs:number;}
export interface ReplyEvidence extends VoiceEvidence {audioSha256:string;audioBytes:number;characters:number;approvalId:string;}
export interface ReplyOperation {requestId:string;status:'pending'|'complete'|'uncertain';mode:SponsorMode;evidence:ReplyEvidence|null;}
export interface ReplyHost {
  readonly projectId:string;
  approveReply(draft:Readonly<ReplyDraft>,signal:AbortSignal):Promise<unknown>;
  grantReply(receipt:Readonly<ReplyReceipt>,signal:AbortSignal):Promise<unknown>;
  speakReply(draft:Readonly<ReplyDraft>,requestId:string,signal:AbortSignal):Promise<unknown>;
  revoke(consentId:string,signal:AbortSignal):Promise<unknown>;
  operation(requestId:string,signal:AbortSignal):Promise<unknown>;
}
const obj=(x:unknown):Record<string,unknown>|null=>typeof x==='object'&&x!==null&&!Array.isArray(x)?x as Record<string,unknown>:null;
export const validReplyId=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,179}$/.test(x);
const digest=(x:unknown):x is string=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const integer=(x:unknown,min:number,max:number):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=min&&x<=max;
const date=(x:unknown):x is string=>typeof x==='string'&&x.length<=64&&Number.isFinite(Date.parse(x));
export function replyInvalid():never{throw new VoiceHostError('invalid-reply-receipt');}
export function normalizeReplyLimits(l:Readonly<ReplyLimits>=DEFAULT_REPLY_LIMITS):Readonly<ReplyLimits>{
  if(!l||!integer(l.maxChars,1,MAX_REPLY_TEXT_UNITS)||!integer(l.maxAudioBytes,46,MAX_REPLY_AUDIO_BYTES)||!integer(l.maxAudioMs,1,MAX_REPLY_AUDIO_MS))
    throw new VoiceRuntimeError('invalid-reply-limits','Buffered reply limits must be within the Core safety envelope.');
  return Object.freeze({...l});
}
export async function makeReplyDraft(text:string,limits:Readonly<ReplyLimits>):Promise<Readonly<ReplyDraft>>{
  if(typeof text!=='string'||!text.trim()||text.length>MAX_REPLY_TEXT_UNITS||[...text].length>limits.maxChars||
    /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\uD800-\uDFFF]/u.test(text.replace(/[\t\n\r]/g,'')))
    throw new VoiceRuntimeError('invalid-reply-text','Review a nonempty bounded reply with no hidden control characters.');
  const bytes=new TextEncoder().encode(text);
  if(bytes.length>8000||!globalThis.crypto?.randomUUID)throw new VoiceRuntimeError('invalid-reply-text','Reply requires a secure browser context and bounded exact text.');
  return Object.freeze({replyId:globalThis.crypto.randomUUID(),revision:1,text,sha256:await sha256Hex(bytes),characters:[...text].length,utf8Bytes:bytes.length});
}
export function parseReplyReceipt(raw:unknown,draft:Readonly<ReplyDraft>):Readonly<ReplyReceipt>{
  const r=obj(obj(raw)?.reply);
  if(!r||r.resourceId!==draft.replyId||r.revision!==draft.revision||r.sha256!==draft.sha256||!validReplyId(r.consentId)||r.consentStatus!=='pending'||!validReplyId(r.approvalId))return replyInvalid();
  return Object.freeze({resourceId:draft.replyId,revision:draft.revision,sha256:draft.sha256,consentId:r.consentId,consentStatus:'pending',approvalId:r.approvalId});
}
export function parseReplyConsent(raw:unknown,receipt:Readonly<ReplyReceipt>,now:number):Readonly<ConsentReceipt>{
  const c=obj(obj(raw)?.consent);
  // Core issues a 10-minute grant. Permit bounded response clock skew only.
  if(!c||c.consentId!==receipt.consentId||c.status!=='granted'||!date(c.expiresAt)||Date.parse(c.expiresAt)<=now||Date.parse(c.expiresAt)>now+660_000)return replyInvalid();
  return Object.freeze({consentId:receipt.consentId,status:'granted',expiresAt:c.expiresAt});
}
export function parseReplyEvidence(raw:unknown,scope:Readonly<ReplyScope>,draft:Readonly<ReplyDraft>,receipt:Readonly<ReplyReceipt>,requestId:string,mode:SponsorMode,limits:Readonly<ReplyLimits>):Readonly<ReplyEvidence>{
  const e=obj(raw),m=obj(e?.metrics),ref=Array.isArray(e?.refs)&&e.refs.length===1?obj(e.refs[0]):null;
  if(!e||e.schema!==1||e.projectId!==scope.projectId||e.tenantId!==scope.tenantId||e.actorId!==scope.actorId||e.requestId!==requestId||
    e.provider!=='deepgram'||e.operation!=='speak-reply'||e.mode!==mode||e.result!==(mode==='fixture'?'synthetic-fixture':'provider-response-validated')||!validReplyId(e.eventId)||!date(e.timestamp)||
    !ref||ref.id!==draft.replyId||ref.revision!==draft.revision||ref.sha256!==draft.sha256||ref.approvalId!==receipt.approvalId||
    !m||m.mode!=='buffered-http'||m.characters!==draft.characters||!integer(m.audioBytes,46,limits.maxAudioBytes)||!digest(m.audioSha256))return replyInvalid();
  return Object.freeze({eventId:e.eventId,timestamp:e.timestamp,requestId,mode,result:mode==='fixture'?'synthetic-fixture':'provider-response-validated',
    audioSha256:m.audioSha256,audioBytes:m.audioBytes,characters:draft.characters,approvalId:receipt.approvalId});
}
export function parseReplyOperation(raw:unknown,scope:Readonly<ReplyScope>,draft:Readonly<ReplyDraft>,receipt:Readonly<ReplyReceipt>,requestId:string,mode:SponsorMode,limits:Readonly<ReplyLimits>):Readonly<ReplyOperation>{
  const o=obj(obj(raw)?.operation);
  if(!o||o.requestId!==requestId||o.provider!=='deepgram'||o.operation!=='speak-reply'||o.mode!==mode||
    (o.status!=='pending'&&o.status!=='uncertain'&&o.status!=='complete'))return replyInvalid();
  if(o.status==='complete')return Object.freeze({requestId,status:'complete',mode,evidence:parseReplyEvidence(o.evidence,scope,draft,receipt,requestId,mode,limits)});
  if(o.evidence!==null)return replyInvalid();
  return Object.freeze({requestId,status:o.status,mode,evidence:null});
}
function decodeReplyBase64(x:unknown,max:number):Uint8Array{
  // Enforce a bound and canonical padding before allocating decoded data.
  if(typeof x!=='string'||x.length<4||x.length>Math.ceil(max/3)*4||x.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(x))return replyInvalid();
  try{
    const str=atob(x);
    if(str.length<46||str.length>max||btoa(str)!==x)return replyInvalid();
    const out=new Uint8Array(str.length);for(let i=0;i<str.length;i++)out[i]=str.charCodeAt(i);
    return out;
  }catch{return replyInvalid();}
}
/** Accept complete buffered RIFF PCM only. Unknown codecs, ambiguous layouts,
 * trailing payloads and streaming sentinel lengths are deliberately refused. */
export function inspectReplyWav(bytes:Uint8Array,limits:Readonly<ReplyLimits>=DEFAULT_REPLY_LIMITS):Omit<ReplyAudioMeta,'sha256'>{
  if(!(bytes instanceof Uint8Array)||bytes.length<46||bytes.length>limits.maxAudioBytes)return replyInvalid();
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const tag=(p:number)=>String.fromCharCode(bytes[p]!,bytes[p+1]!,bytes[p+2]!,bytes[p+3]!);
  if(tag(0)!=='RIFF'||tag(8)!=='WAVE'||v.getUint32(4,true)!==bytes.length-8)return replyInvalid();
  let pos=12,rate=0,data=0,extras=0,fmtSeen=false,dataSeen=false;
  const ancillary=new Set<string>();
  while(pos<bytes.length){
    if(pos+8>bytes.length)return replyInvalid();
    const kind=tag(pos),size=v.getUint32(pos+4,true),start=pos+8,end=start+size,next=end+(size%2);
    if(next>bytes.length||(size%2&&bytes[end]!==0))return replyInvalid();
    if(kind==='fmt '){
      if(fmtSeen||dataSeen||(size!==16&&size!==18)||(size===18&&v.getUint16(start+16,true)!==0))return replyInvalid();
      rate=v.getUint32(start+4,true);
      if(v.getUint16(start,true)!==1||v.getUint16(start+2,true)!==1||rate<8000||rate>48000||v.getUint32(start+8,true)!==rate*2||v.getUint16(start+12,true)!==2||v.getUint16(start+14,true)!==16)return replyInvalid();
      fmtSeen=true;
    }else if(kind==='data'){
      if(!fmtSeen||dataSeen||size<2||size%2)return replyInvalid();
      dataSeen=true;data=size;
    }else if(kind==='JUNK'||kind==='LIST'||kind==='fact'){
      extras+=size+8;if(extras>65_536||ancillary.has(kind))return replyInvalid();ancillary.add(kind);
    }else return replyInvalid();
    pos=next;
  }
  if(!fmtSeen||!dataSeen||!rate||data*500/rate>limits.maxAudioMs)return replyInvalid();
  return {mimeType:'audio/wav',byteLength:bytes.byteLength,sampleRate:rate,channels:1,bitsPerSample:16,durationMs:Math.ceil(data*500/rate)};
}
export async function parseReplyAudio(raw:unknown,scope:Readonly<ReplyScope>,draft:Readonly<ReplyDraft>,receipt:Readonly<ReplyReceipt>,requestId:string,mode:SponsorMode,limits:Readonly<ReplyLimits>):Promise<{bytes:Uint8Array;audio:Readonly<ReplyAudioMeta>;evidence:Readonly<ReplyEvidence>}>{
  const r=obj(raw);if(!r||r.mimeType!=='audio/wav')return replyInvalid();
  const evidence=parseReplyEvidence(r.evidence,scope,draft,receipt,requestId,mode,limits);
  const bytes=decodeReplyBase64(r.audioBase64,limits.maxAudioBytes);
  try{
    if(bytes.length!==evidence.audioBytes)return replyInvalid();
    const meta=inspectReplyWav(bytes,limits),sha256=await sha256Hex(bytes);
    if(sha256!==evidence.audioSha256)return replyInvalid();
    return {bytes,audio:Object.freeze({...meta,sha256}),evidence};
  }catch(error){bytes.fill(0);throw error;}
}
