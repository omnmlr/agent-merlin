import { VoiceRuntimeError } from './wav.ts';
export const STREAM_RATE=16_000;
export const STREAM_PACKET_MS=80;
export const STREAM_PACKET_BYTES=2*STREAM_RATE*STREAM_PACKET_MS/1000;
export const STREAM_MAX_TEXT=4096;
export type StreamMode='fixture'|'live';
export type StreamScope=Readonly<{projectId:string;tenantId:string;actorId:string}>;
export interface StreamLimits {maxSessionMs:number;maxInputMs:number;maxReplyMs:number;maxBufferedReplyMs:number;maxTurns:number;}
export const DEFAULT_STREAM_LIMITS:Readonly<StreamLimits>=Object.freeze({maxSessionMs:60_000,maxInputMs:30_000,maxReplyMs:15_000,maxBufferedReplyMs:800,maxTurns:6});
export const STREAM_FORMAT=Object.freeze({encoding:'linear16' as const,sampleRate:STREAM_RATE,channels:1 as const,packetMs:STREAM_PACKET_MS});
export function streamFault(code:string,message:string):never{throw new VoiceRuntimeError(code,message);}
export function validStreamId(value:unknown):value is string{return typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);}
export function checkedStreamId(value:unknown,label='stream identifier'):string{if(!validStreamId(value))return streamFault('invalid-stream-scope',`Invalid ${label}.`);return value;}
function integer(x:unknown,min:number,max:number):x is number{return typeof x==='number'&&Number.isSafeInteger(x)&&x>=min&&x<=max;}
export function normalizeStreamLimits(input:Readonly<StreamLimits>=DEFAULT_STREAM_LIMITS):Readonly<StreamLimits>{
  if(!input||!integer(input.maxSessionMs,80,60_000)||!integer(input.maxInputMs,80,Math.min(input.maxSessionMs,30_000))||
     !integer(input.maxReplyMs,80,Math.min(input.maxSessionMs,30_000))||!integer(input.maxBufferedReplyMs,80,Math.min(input.maxReplyMs,1_000))||!integer(input.maxTurns,1,8))
    return streamFault('invalid-stream-limits','Streaming limits must be explicit and within the bounded voice budget.');
  return Object.freeze({maxSessionMs:input.maxSessionMs,maxInputMs:input.maxInputMs,maxReplyMs:input.maxReplyMs,maxBufferedReplyMs:input.maxBufferedReplyMs,maxTurns:input.maxTurns});
}
export function streamBytes(ms:number):number{return ms*STREAM_RATE*2/1000;}
export function boundedPcm(value:unknown,max=STREAM_PACKET_BYTES):value is Uint8Array{return value instanceof Uint8Array&&value.byteLength>0&&value.byteLength<=max&&value.byteLength%2===0;}
export function streamText(value:unknown):value is string{return typeof value==='string'&&value.length<=STREAM_MAX_TEXT&& !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);}
export interface StreamRequest{sessionId:string;scope:StreamScope;mode:StreamMode;limits:Readonly<StreamLimits>;format:typeof STREAM_FORMAT;}
/** This is an explicit user decision before requesting the microphone or opening a socket. */
export interface StreamConfirmation {sessionId:string;projectId:string;tenantId:string;actorId:string;mode:StreamMode;purpose:'streaming-transcription';selfRecorded:true;singleSpeaker:true;sendWhileSpeaking:true;allowReplyAudio:boolean;}
/** A real authorized host would issue this only after owner, device and budget policy. Fixture grants are explicitly synthetic. */
export interface StreamGrant {sessionId:string;grantId:string;projectId:string;tenantId:string;actorId:string;mode:StreamMode;expiresAt:number;limits:Readonly<StreamLimits>;allowReplyAudio:boolean;}
export interface StreamAuthority {authorize(request:StreamRequest,confirmation:StreamConfirmation,signal:AbortSignal):Promise<StreamGrant>;}
export type StreamEvent=
  |{type:'speech-started';sessionId:string;seq:number;turnId:string}
  |{type:'partial'|'eager';sessionId:string;seq:number;turnId:string;text:string;confidence?:number}
  |{type:'speech-resumed';sessionId:string;seq:number;turnId:string}
  |{type:'speech-final';sessionId:string;seq:number;turnId:string;text:string;confidence?:number}
  |{type:'reply-started';sessionId:string;seq:number;replyId:string}
  |{type:'reply-audio';sessionId:string;seq:number;replyId:string;pcm:Uint8Array}
  |{type:'reply-ended';sessionId:string;seq:number;replyId:string}
  |{type:'transport-error';sessionId:string;code:'disconnected'|'invalid-event'|'backpressure'|'provider-unavailable'};
export interface StreamReplyRequest{replyId:string;turnId:string;text:string;}
/** No model/tool methods. An implementation is an authenticated audio-only host transport. */
export interface StreamingVoiceTransport {
  sendInput(pcm:Uint8Array):void;
  finishInput():void;
  requestReply(request:StreamReplyRequest):void;
  interruptReply(replyId:string,playedMs:number):void;
  close():void;
}
export interface StreamingVoiceProvider {readonly mode:StreamMode;open(request:StreamRequest,grant:StreamGrant,onEvent:(event:StreamEvent)=>void,signal:AbortSignal):Promise<StreamingVoiceTransport>;}
export interface StreamingCaptureHandlers{packet(pcm:Uint8Array):void;ended(reason:'limit'|'device-lost'|'capture-error'):void;}
export interface StreamingCapture {start(handlers:StreamingCaptureHandlers):void;stop():void;}
export interface StreamingPcmSource {prepare(signal:AbortSignal,limits:Readonly<StreamLimits>):Promise<StreamingCapture>;}
export interface PlaybackState{replyId?:string;bufferedMs:number;playedMs:number;scheduledChunks:number;stoppedChunks:number;}
export interface StreamingReplyPlayback {
  arm(signal:AbortSignal,onDrain:(replyId:string)=>void):Promise<void>;
  enqueue(replyId:string,pcm:Uint8Array,maxBufferedMs:number):void;
  /** Stop audible and buffered nodes synchronously; the returned offset is best effort actual elapsed playback. */
  stop(replyId?:string):number;
  snapshot():PlaybackState;
  close():void;
}
export interface PrivateStreamDraft{sessionId:string;turnId:string;sequence:number;text:string;confidence?:number;mode:StreamMode;}
export interface ReviewedStreamUtterance extends PrivateStreamDraft{projectId:string;tenantId:string;actorId:string;reviewed:true;}
