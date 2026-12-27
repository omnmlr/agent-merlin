import { STREAM_RATE,STREAM_PACKET_BYTES,boundedPcm,validStreamId,streamFault,streamText } from './stream-types.ts';
import type { StreamRequest,StreamGrant,StreamEvent,StreamingVoiceProvider,StreamingVoiceTransport,StreamReplyRequest } from './stream-types.ts';
const MAGIC=[77,86,82,49] as const; // MVR1: MerLin Voice Reply, synthetic fixture protocol v1.
const MAX_TEXT_MESSAGE=16_384;const MAX_SEND_BUFFER=65_536;
/** Test-only normalized tagged binary frame. Unlike a real provider's raw audio socket, fixture frames carry exact reply identity. */
export function encodeFixtureReplyFrame(seq:number,replyId:string,pcm:Uint8Array):Uint8Array{
  if(!Number.isSafeInteger(seq)||seq<1||seq>0xffffffff||!validStreamId(replyId)||!boundedPcm(pcm))streamFault('invalid-stream-frame','Invalid synthetic reply frame.');
  const id=new TextEncoder().encode(replyId),bytes=new Uint8Array(9+id.byteLength+pcm.byteLength);bytes.set(MAGIC);new DataView(bytes.buffer).setUint32(4,seq);bytes[8]=id.byteLength;bytes.set(id,9);bytes.set(pcm,9+id.byteLength);return bytes;
}
export function decodeFixtureReplyFrame(raw:ArrayBuffer,sessionId:string):Extract<StreamEvent,{type:'reply-audio'}>{
  const bytes=new Uint8Array(raw),view=new DataView(raw);if(bytes.byteLength<12||bytes.byteLength>9+128+STREAM_PACKET_BYTES||!MAGIC.every((b,i)=>bytes[i]===b))streamFault('invalid-stream-frame','Invalid synthetic binary reply frame.');
  const seq=view.getUint32(4),length=bytes[8]!,start=9+length;if(!seq||length<1||length>128||start>=bytes.byteLength)streamFault('invalid-stream-frame','Invalid synthetic reply identity.');
  const replyId=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(9,start)),pcm=bytes.slice(start);if(!validStreamId(replyId)||!boundedPcm(pcm))streamFault('invalid-stream-frame','Invalid synthetic reply PCM.');return{type:'reply-audio',sessionId,seq,replyId,pcm};
}
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
function exact(v:Record<string,unknown>,keys:string[]){if(Object.keys(v).some(k=>!keys.includes(k)))streamFault('invalid-stream-event','Unexpected synthetic control field.');}
function eventFrom(v:unknown,sessionId:string):StreamEvent{
  if(!record(v)||v.sessionId!==sessionId||!Number.isSafeInteger(v.seq)||Number(v.seq)<1)streamFault('invalid-stream-event','Invalid synthetic event scope or sequence.');
  const seq=Number(v.seq),type=v.type;
  if(type==='speech-started'||type==='speech-resumed'){exact(v,['type','sessionId','seq','turnId']);if(!validStreamId(v.turnId))streamFault('invalid-stream-event','Invalid synthetic turn.');return{type,sessionId,seq,turnId:v.turnId};}
  if(type==='partial'||type==='eager'||type==='speech-final'){exact(v,['type','sessionId','seq','turnId','text','confidence']);if(!validStreamId(v.turnId)||!streamText(v.text)||(v.confidence!==undefined&&(typeof v.confidence!=='number'||!Number.isFinite(v.confidence)||v.confidence<0||v.confidence>1)))streamFault('invalid-stream-event','Invalid synthetic transcript.');return{type,sessionId,seq,turnId:v.turnId,text:v.text,...(v.confidence===undefined?{}:{confidence:v.confidence as number})};}
  if(type==='reply-started'||type==='reply-ended'){exact(v,['type','sessionId','seq','replyId']);if(!validStreamId(v.replyId))streamFault('invalid-stream-event','Invalid synthetic reply.');return{type,sessionId,seq,replyId:v.replyId};}
  return streamFault('invalid-stream-event','Unknown synthetic voice event.');
}
/** Runnable transport intentionally accepts only the owned local fixture URL. Not a Deepgram client, live mode, or token flow. */
export class LoopbackVoiceFixtureProvider implements StreamingVoiceProvider{
  readonly mode='fixture' as const;readonly #url:string;
  constructor(endpoint:string){let url:URL;try{url=new URL(endpoint);}catch{streamFault('invalid-fixture-endpoint','Use the explicitly local fixture URL.');}const port=Number(url.port);if(url.protocol!=='ws:'||url.hostname!=='127.0.0.1'||!Number.isSafeInteger(port)||port<1024||port>65535||url.pathname!=='/merlin-voice-fixture'||url.search||url.hash||url.username||url.password)streamFault('invalid-fixture-endpoint','Streaming fixture transport allows only an exact local loopback WebSocket.');this.#url=url.href;}
  open(request:StreamRequest,grant:StreamGrant,onEvent:(event:StreamEvent)=>void,signal:AbortSignal):Promise<StreamingVoiceTransport>{
    if(signal.aborted||request.mode!=='fixture'||grant.mode!=='fixture'||grant.sessionId!==request.sessionId||grant.projectId!==request.scope.projectId||grant.tenantId!==request.scope.tenantId||grant.actorId!==request.scope.actorId||grant.expiresAt<=Date.now())return Promise.reject(new Error('Invalid disposable fixture grant.'));
    return new Promise((resolve,reject)=>{
      const ws=new WebSocket(this.#url);ws.binaryType='arraybuffer';let ready=false,closed=false;
      const terminate=()=>{if(closed)return;closed=true;clearTimeout(timer);signal.removeEventListener('abort',abort);try{ws.close(1000,'fixture closed');}catch{};};
      const fail=(code:'disconnected'|'invalid-event'|'backpressure'|'provider-unavailable')=>{if(closed)return;terminate();if(ready)onEvent({type:'transport-error',sessionId:request.sessionId,code});else reject(new Error('Local streaming fixture connection unavailable.'));};
      const abort=()=>{terminate();if(!ready)reject(new Error('Streaming cancelled.'));};
      const timer=setTimeout(()=>fail('provider-unavailable'),5_000);signal.addEventListener('abort',abort,{once:true});
      const send=(payload:string|Uint8Array)=>{if(closed||signal.aborted||ws.readyState!==WebSocket.OPEN)streamFault('stream-disconnected','Local fixture disconnected.');const size=typeof payload==='string'?new TextEncoder().encode(payload).byteLength:payload.byteLength;if(size>MAX_TEXT_MESSAGE||ws.bufferedAmount+size>MAX_SEND_BUFFER)streamFault('stream-backpressure','Local fixture send buffer exceeded its bound.');if(typeof payload==='string')ws.send(payload);else{const copy=new Uint8Array(payload);try{ws.send(copy);}finally{copy.fill(0);}}};
      const control=(body:Record<string,unknown>)=>send(JSON.stringify({...body,sessionId:request.sessionId}));
      const transport:StreamingVoiceTransport={sendInput(pcm){if(!ready||!boundedPcm(pcm))streamFault('invalid-stream-frame','Invalid synthetic input PCM.');send(pcm);},finishInput(){control({type:'finish-input'});},requestReply(r:StreamReplyRequest){if(!validStreamId(r.replyId)||!validStreamId(r.turnId)||!streamText(r.text)||!r.text.trim())streamFault('invalid-stream-reply','Invalid approved synthetic reply.');control({type:'speak',...r});},interruptReply(replyId,playedMs){if(!validStreamId(replyId)||!Number.isSafeInteger(playedMs)||playedMs<0||playedMs>30_000)streamFault('invalid-stream-reply','Invalid synthetic playback offset.');control({type:'interrupt-reply',replyId,playedMs});},close:terminate};
      ws.onopen=()=>{try{send(JSON.stringify({type:'hello',sessionId:request.sessionId,grantId:grant.grantId,projectId:request.scope.projectId,tenantId:request.scope.tenantId,actorId:request.scope.actorId,mode:'fixture',sampleRate:STREAM_RATE,channels:1,encoding:'linear16',maxInputBytes:grant.limits.maxInputMs*32,maxReplyBytes:grant.limits.maxReplyMs*32,allowReplyAudio:grant.allowReplyAudio}));}catch{fail('provider-unavailable');}};
      ws.onmessage=message=>{if(closed)return;try{
        if(!ready){if(typeof message.data!=='string'||message.data.length>MAX_TEXT_MESSAGE)throw Error();const value:unknown=JSON.parse(message.data);if(!record(value)||value.type!=='ready'||value.sessionId!==request.sessionId||value.grantId!==grant.grantId||value.mode!=='fixture'||value.sampleRate!==STREAM_RATE)throw Error();exact(value,['type','sessionId','grantId','mode','sampleRate']);ready=true;clearTimeout(timer);resolve(transport);return;}
        if(message.data instanceof ArrayBuffer){const e=decodeFixtureReplyFrame(message.data,request.sessionId);try{onEvent(e);}finally{e.pcm.fill(0);new Uint8Array(message.data).fill(0);}return;}
        if(typeof message.data!=='string'||message.data.length>MAX_TEXT_MESSAGE)throw Error();onEvent(eventFrom(JSON.parse(message.data),request.sessionId));
      }catch{fail('invalid-event');}};
      ws.onerror=()=>fail('disconnected');ws.onclose=()=>fail('disconnected');
      if(signal.aborted)abort();
    });
  }
}
