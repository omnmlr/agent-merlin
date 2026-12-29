import { BrowserStreamingPcmSource } from './stream-pcm.ts';
import { DEFAULT_STREAM_LIMITS,STREAM_PACKET_BYTES,STREAM_RATE,streamText,validStreamId } from './stream-types.ts';
import type { StreamingCapture,StreamingPcmSource } from './stream-types.ts';
import { canonicalBase64,VoiceRuntimeError } from './wav.ts';
import { inspectReplyWav } from './reply-contract.ts';
import { assertProjectId,VoiceHostError } from './host.ts';

export type BufferedCallPhase='idle'|'connecting'|'listening'|'thinking'|'speaking'|'closed'|'error';
export type BufferedCallMode='fixture'|'live';
export interface BufferedCallConfirmation {confirmAudioSend:true;confirmAutomaticReply:true;selfRecorded:true;confirmSelectionContext:true}
export interface BufferedCallLimits {maxCallMs:number;maxCaptureMs:number;maxTurnMs:number;maxTurns:number;maxReplyChars:number;maxReplyAudioBytes:number}
export interface BufferedCallGrant {sessionId:string;expiresAt:number;mode:BufferedCallMode;transport:'buffered-http';limits:BufferedCallLimits}
export interface BufferedCallCorrection {draftId:string;turn:number;transcript:string;selection:{projectId:string;surfaceId:string;objectId:string;surfaceRevision:number;properties:Record<string,unknown>}}
export interface BufferedCallSnapshot {correction?:BufferedCallCorrection;phase:BufferedCallPhase;mode?:BufferedCallMode;sessionId?:string;turn:number;transcript?:string;reply?:string;error?:string;muted:boolean}
interface TurnReply {sessionId:string;turn:number;mode:BufferedCallMode;status:'reply'|'no-speech';transcript?:string;reply?:string;mimeType?:string;audioBase64?:string;correction?:unknown}
export interface BufferedCallHost {
  readonly projectId:string;
  capability(signal?:AbortSignal):Promise<{available:boolean;mode:BufferedCallMode|'disabled'}>;
  start(confirmation:BufferedCallConfirmation,signal:AbortSignal):Promise<BufferedCallGrant>;
  turn(sessionId:string,turn:number,bytes:Uint8Array,selection:unknown,signal:AbortSignal):Promise<TurnReply>;
  preserveCorrection(sessionId:string,draftId:string,confirmation:{confirmSharedRequirement:true},signal:AbortSignal):Promise<{requirementId:string}>;
  interrupt(sessionId:string,turn:number,signal:AbortSignal):Promise<void>;
  stop(sessionId:string,signal:AbortSignal):Promise<void>;
}
const object=(v:unknown):Record<string,unknown>|null=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;
const number=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const err=(code:string):never=>{throw new VoiceRuntimeError(code,'Conversation is unavailable.');};
const checkMode=(v:unknown):v is BufferedCallMode=>v==='fixture'||v==='live';

function grant(raw:unknown):BufferedCallGrant {
  const r=object(raw),l=object(r?.limits);
  if(!r||!validStreamId(r.sessionId)||!number(r.expiresAt,Date.now()+1,Date.now()+61_000)||!checkMode(r.mode)||r.transport!=='buffered-http'||!l||
    !number(l.maxCallMs,100,60_000)||!number(l.maxCaptureMs,80,30_000)||!number(l.maxTurnMs,80,Math.min(l.maxCaptureMs,8000))||
    !number(l.maxTurns,1,6)||!number(l.maxReplyChars,1,360)||!number(l.maxReplyAudioBytes,46,512*1024))return err('invalid-call-grant');
  return {sessionId:r.sessionId,mode:r.mode,expiresAt:r.expiresAt,transport:'buffered-http',limits:{maxCallMs:l.maxCallMs,maxCaptureMs:l.maxCaptureMs,maxTurnMs:l.maxTurnMs,maxTurns:l.maxTurns,maxReplyChars:l.maxReplyChars,maxReplyAudioBytes:l.maxReplyAudioBytes}};
}
export class HttpBufferedCallHost implements BufferedCallHost {
  readonly projectId:string;#token?:string;#request:typeof fetch;
  constructor(options:{projectId:string;authToken?:string;request?:typeof fetch}){
    this.projectId=assertProjectId(options.projectId);this.#token=options.authToken;this.#request=options.request??((i,o)=>globalThis.fetch(i,o));
  }
  async #call(path:string,body:unknown|null,signal=new AbortController().signal):Promise<unknown> {
    const headers=new Headers({Accept:'application/json',...(body===null?{}:{'Content-Type':'application/json'})});
    if(this.#token)headers.set('Authorization','Bearer '+this.#token);
    const r=await this.#request('/api/projects/'+encodeURIComponent(this.projectId)+'/sponsors/voice/call/'+path,{headers,method:body===null?'GET':'POST',body:body===null?undefined:JSON.stringify(body),credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(62_000)])});
    if(!r.body)return err('call-unavailable');
    const reader=r.body.getReader(),decoder=new TextDecoder();let text='',bytes=0;
    try{for(;;){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.length;if(bytes>740_000){await reader.cancel();return err('call-response-limit');}text+=decoder.decode(chunk.value,{stream:true});}text+=decoder.decode();}finally{reader.releaseLock();}
    const value=JSON.parse(text) as unknown;
    if(!r.ok){const code=object(object(value)?.error)?.code;throw new VoiceHostError(typeof code==='string'&&/^[a-z0-9_]{1,64}$/.test(code)?code:'call_unavailable',r.status);}
    return value;
  }
  async capability(signal?:AbortSignal){
    try{const c=object(await this.#call('capability',null,signal));
      if(c?.available===true&&checkMode(c.mode)&&c.transport==='buffered-http')return {available:true,mode:c.mode};
    }catch{/* No request to any provider and no synthetic fallback. */}
    return {available:false,mode:'disabled' as const};
  }
  async start(c:BufferedCallConfirmation,s:AbortSignal){return grant(await this.#call('start',c,s));}
  async turn(sessionId:string,turn:number,bytes:Uint8Array,selection:unknown,signal:AbortSignal){
    const r=object(await this.#call('turn',{sessionId,turn,audioBase64:canonicalBase64(bytes),selection:selection??null},signal));
    if(!r||r.sessionId!==sessionId||r.turn!==turn||!checkMode(r.mode)||(r.status!=='reply'&&r.status!=='no-speech'))return err('invalid-call-response');
    return r as unknown as TurnReply;
  }
  async preserveCorrection(sessionId:string,draftId:string,c:{confirmSharedRequirement:true},signal:AbortSignal){
    if(c?.confirmSharedRequirement!==true||!validStreamId(draftId))return err('call-review-required');
    const r=object(await this.#call('correction',{sessionId,draftId,confirmSharedRequirement:true},signal));
    const requirement=object(r?.requirement);
    if(!requirement||requirement.id!=='voice-'+draftId||requirement.projectId!==this.projectId||
      !['proposed','approved'].includes(String(requirement.status)))return err('invalid-call-response');
    return {requirementId:String(requirement.id)};
  }
  async interrupt(sessionId:string,turn:number,s:AbortSignal){const r=object(await this.#call('interrupt',{sessionId,turn},s));if(r?.sessionId!==sessionId||r.turn!==turn||r.status!=='interrupted')err('invalid-call-response');}
  async stop(sessionId:string,s:AbortSignal){const r=object(await this.#call('stop',{sessionId},s));if(r?.sessionId!==sessionId||r.status!=='closed')err('invalid-call-response');}
}

export interface BufferedCallPlayback {
  arm():Promise<void>;play(bytes:Uint8Array,onEnd:()=>void):Promise<void>;stop():void;close():void;
}
/** One WebAudio context is unlocked by the user's call-start gesture. Subsequent
 * replies need no second click, and barge-in stops existing playback immediately. */
export class BrowserBufferedCallPlayback implements BufferedCallPlayback {
  #context?:AudioContext;#node?:AudioBufferSourceNode;#generation=0;
  async arm(){
    if(typeof AudioContext==='undefined'||!globalThis.isSecureContext)err('call-audio-unavailable');
    this.#context=new AudioContext();
    try{await this.#context.resume();}catch{return err('call-audio-unavailable');}
  }
  async play(bytes:Uint8Array,onEnd:()=>void){
    const c=this.#context;if(!c||c.state!=='running')return err('call-audio-unavailable');
    this.stop();const generation=this.#generation;
    const buffer=await c.decodeAudioData(new Uint8Array(bytes).buffer);
    if(generation!==this.#generation)return;
    const node=c.createBufferSource();this.#node=node;node.buffer=buffer;node.connect(c.destination);
    node.onended=()=>{if(generation===this.#generation){this.stop();onEnd();}};node.start();
  }
  stop(){this.#generation++;const n=this.#node;this.#node=undefined;if(n){n.onended=null;try{n.stop();}catch{}try{n.disconnect();}catch{}}}
  close(){this.stop();const c=this.#context;this.#context=undefined;if(c)void c.close().catch(()=>{});}
}
export interface BufferedCallOptions {
  host:BufferedCallHost;canUse:()=>boolean;selection?:()=>unknown;onState?:(s:BufferedCallSnapshot)=>void;
  source?:StreamingPcmSource;playback?:BufferedCallPlayback;
}
export function pcmToCallWav(packets:readonly Uint8Array[]):Uint8Array {
  const length=packets.reduce((sum,p)=>sum+p.length,0);
  if(!length||length%2||length>STREAM_RATE*2*8)return err('invalid-call-audio');
  const out=new Uint8Array(44+length),v=new DataView(out.buffer),tag=(p:number,t:string)=>{for(let i=0;i<t.length;i++)out[p+i]=t.charCodeAt(i);};
  tag(0,'RIFF');v.setUint32(4,length+36,true);tag(8,'WAVEfmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,STREAM_RATE,true);v.setUint32(28,STREAM_RATE*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);tag(36,'data');v.setUint32(40,length,true);
  let pos=44;for(const p of packets){out.set(p,pos);pos+=p.length;}return out;
}
function stable(v:unknown):string {
  if(Array.isArray(v))return '['+v.map(stable).join(',')+']';
  const o=object(v);if(o)return '{'+Object.keys(o).sort().map(k=>JSON.stringify(k)+':'+stable(o[k])).join(',')+'}';
  return JSON.stringify(v)??'null';
}
function correction(raw:unknown,selection:unknown,projectId:string,turn:number,transcript:string):BufferedCallCorrection|undefined{
  if(raw===undefined)return undefined;
  const d=object(raw),s=object(d?.selection);
  if(!d||!validStreamId(d.draftId)||d.turn!==turn||d.transcript!==transcript||!s||s.projectId!==projectId||
    !validStreamId(s.surfaceId)||!validStreamId(s.objectId)||!number(s.surfaceRevision,0,Number.MAX_SAFE_INTEGER)||!object(s.properties)||
    stable(d.selection)!==stable(selection))return err('invalid-call-correction');
  return {draftId:d.draftId,turn,transcript,selection:structuredClone(s) as BufferedCallCorrection['selection']};
}
const level=(bytes:Uint8Array)=>{const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let total=0;for(let i=0;i<bytes.length;i+=2){const n=v.getInt16(i,true)/32768;total+=n*n;}return Math.sqrt(total/(bytes.length/2));};
/** Browser-local energy VAD with a small pre-roll. Only bounded segments with
 * sustained speech are uploaded. The device's echo cancellation is used, but
 * physical microphone/acoustic quality is device-dependent. */
export class BufferedCallSession {
  readonly #options:BufferedCallOptions;readonly #source:StreamingPcmSource;readonly #playback:BufferedCallPlayback;
  #state:BufferedCallSnapshot={phase:'idle',turn:0,muted:false};
  #control=new AbortController();#admission?:BufferedCallGrant;#capture?:StreamingCapture;#turnControl?:AbortController;
  #timer?:ReturnType<typeof setTimeout>;#generation=0;#turnSent=false;#pendingInterrupt?:Promise<void>;
  #pre:Uint8Array[]=[];#speech:Uint8Array[]=[];#loud=0;#quiet=0;#active=false;
  #listeners=new Set<(s:BufferedCallSnapshot)=>void>();#preserving=false;
  constructor(options:BufferedCallOptions){this.#options=options;this.#source=options.source??new BrowserStreamingPcmSource();this.#playback=options.playback??new BrowserBufferedCallPlayback();if(options.onState)this.#listeners.add(options.onState);}
  snapshot(){return structuredClone(this.#state);}
  subscribe(listener:(s:BufferedCallSnapshot)=>void){this.#listeners.add(listener);listener(this.snapshot());return ()=>this.#listeners.delete(listener);}
  #set(value:Partial<BufferedCallSnapshot>){Object.assign(this.#state,value);for(const l of this.#listeners)try{l(this.snapshot());}catch{}}
  #current(){try{return !this.#control.signal.aborted&&this.#options.canUse()===true;}catch{return false;}}
  async start(c:BufferedCallConfirmation){
    if(this.#state.phase!=='idle'||c?.confirmAudioSend!==true||c.confirmAutomaticReply!==true||c.selfRecorded!==true||c.confirmSelectionContext!==true||!this.#current())return err('call-consent-required');
    this.#set({phase:'connecting'});
    // Arm playback synchronously on the user's original click before yielding.
    const armed=this.#playback.arm().then(()=>true,()=>false);
    try{
      const g=grant(await this.#options.host.start(c,this.#control.signal));this.#admission=g;
      if(!this.#current()){void this.#options.host.stop(g.sessionId,AbortSignal.timeout(2000)).catch(()=>{});return;}
      if(!await armed)throw Error();
      const cap=await this.#source.prepare(this.#control.signal,{...DEFAULT_STREAM_LIMITS,maxSessionMs:g.limits.maxCallMs,maxInputMs:g.limits.maxCaptureMs});
      if(!this.#current()){cap.stop();return;}this.#capture=cap;
      this.#set({phase:'listening',sessionId:g.sessionId,mode:g.mode});
      this.#timer=setTimeout(()=>this.stop(),Math.max(1,g.expiresAt-Date.now()));
      cap.start({packet:p=>this.#packet(p),ended:reason=>reason==='limit'?this.stop():this.#fail('microphone-unavailable')});
    }catch{if(this.#current())this.#fail('call-unavailable');}
  }
  #clear(){for(const p of [...this.#pre,...this.#speech])p.fill(0);this.#pre=[];this.#speech=[];this.#active=false;this.#loud=0;this.#quiet=0;}
  setMuted(value:boolean){if(!this.#current()||!this.#admission)return;this.#clear();this.#set({muted:value});}
  #interrupt(){
    const g=this.#admission;if(!g||!['thinking','speaking'].includes(this.#state.phase))return;
    this.#generation++;this.#playback.stop();
    this.#turnControl?.abort();this.#turnControl=undefined;
    if(this.#turnSent){
      const promise=this.#options.host.interrupt(g.sessionId,this.#state.turn,this.#control.signal);
      this.#pendingInterrupt=promise;
      void promise.catch(()=>{if(this.#current())this.#fail('call-interrupt-unconfirmed');});
      this.#turnSent=false;
    }
    this.#set({phase:'listening',reply:undefined,correction:undefined});
  }
  interrupt(){if(this.#current())this.#interrupt();}
  #packet(p:Uint8Array){
    if(!this.#current()){this.stop();return;}if(!this.#admission||this.#state.muted||!p.length||p.length%2||p.length>STREAM_PACKET_BYTES)return;
    const threshold=this.#state.phase==='speaking'?0.034:0.014;
    const loud=level(p)>=threshold;
    if(!this.#active){
      this.#pre.push(new Uint8Array(p));if(this.#pre.length>4)this.#pre.shift()?.fill(0);
      this.#loud=loud?this.#loud+1:0;
      if(this.#loud>=(this.#state.phase==='speaking'?3:2)){
        this.#interrupt();this.#speech=this.#pre;this.#pre=[];this.#active=true;this.#quiet=0;
      }else return;
    }else{this.#speech.push(new Uint8Array(p));this.#quiet=loud?0:this.#quiet+1;}
    const limit=Math.floor(this.#admission.limits.maxTurnMs/80);
    if(this.#quiet>=5||this.#speech.length>=limit){
      const parts=this.#speech;this.#speech=[];this.#clear();
      if(parts.length<3){for(const x of parts)x.fill(0);return;}
      // Drop at most one packet if the grant is not an exact packet multiple.
      const real=parts.slice(0,Math.max(1,limit));const wav=pcmToCallWav(real);for(const x of parts)x.fill(0);
      void this.#submit(wav);
    }
  }
  async #submit(bytes:Uint8Array){
    const g=this.#admission;if(!g||!this.#current()){bytes.fill(0);return;}
    if(this.#state.turn>=g.limits.maxTurns){bytes.fill(0);this.stop();return;}
    const n=this.#state.turn+1,generation=++this.#generation;const c=new AbortController();this.#turnControl=c;this.#turnSent=false;
    this.#set({phase:'thinking',transcript:undefined,reply:undefined,correction:undefined});
    try{
      if(this.#pendingInterrupt){const old=this.#pendingInterrupt;await old;if(this.#pendingInterrupt===old)this.#pendingInterrupt=undefined;}
      if(!this.#current()||generation!==this.#generation)return;
      const selection=this.#options.selection?.()??null;
      this.#turnSent=true;this.#set({turn:n});
      const r=await this.#options.host.turn(g.sessionId,n,bytes,selection,AbortSignal.any([this.#control.signal,c.signal]));
      if(!this.#current()||generation!==this.#generation||c.signal.aborted)return;
      if(r.sessionId!==g.sessionId||r.mode!==g.mode||r.turn!==n)return err('invalid-call-response');
      if(r.status==='no-speech'){this.#turnSent=false;this.#set({phase:'listening'});return;}
      if(r.status!=='reply'||!streamText(r.transcript)||!streamText(r.reply)||[...r.reply].length>g.limits.maxReplyChars||r.mimeType!=='audio/wav'||typeof r.audioBase64!=='string'||r.audioBase64.length>Math.ceil(g.limits.maxReplyAudioBytes/3)*4)return err('invalid-call-response');
      const binary=atob(r.audioBase64);if(btoa(binary)!==r.audioBase64)return err('invalid-call-response');
      const audio=Uint8Array.from(binary,x=>x.charCodeAt(0));
      try{inspectReplyWav(audio,{maxChars:g.limits.maxReplyChars,maxAudioBytes:g.limits.maxReplyAudioBytes,maxAudioMs:30_000});
        this.#set({phase:'speaking',transcript:r.transcript,reply:r.reply,correction:correction(r.correction,selection,this.#options.host.projectId,n,r.transcript)});
        await this.#playback.play(audio,()=>{if(this.#current()&&generation===this.#generation){this.#turnSent=false;this.#set({phase:'listening'});}});
      }finally{audio.fill(0);}
    }catch{if(this.#current()&&generation===this.#generation&&!c.signal.aborted)this.#fail('call-turn-unavailable');}
    finally{bytes.fill(0);if(this.#turnControl===c)this.#turnControl=undefined;}
  }
  async preserveCorrection(c:{confirmSharedRequirement:true}):Promise<{requirementId:string}>{
    const g=this.#admission,draft=this.#state.correction;
    if(c?.confirmSharedRequirement!==true||!g||!draft||!this.#current()||this.#preserving)return err('call-review-required');
    this.#preserving=true;
    try{
      const result=await this.#options.host.preserveCorrection(g.sessionId,draft.draftId,c,this.#control.signal);
      if(result.requirementId!=='voice-'+draft.draftId)return err('invalid-call-response');
      if(this.#state.correction?.draftId===draft.draftId)this.#set({correction:undefined});
      return result;
    }finally{this.#preserving=false;}
  }
  #fail(code:string){this.stop();this.#set({phase:'error',error:code});}
  stop(){
    if(this.#control.signal.aborted)return;this.#control.abort();this.#generation++;clearTimeout(this.#timer);this.#turnControl?.abort();this.#capture?.stop();this.#playback.close();this.#clear();
    const g=this.#admission;this.#admission=undefined;if(g)void this.#options.host.stop(g.sessionId,AbortSignal.timeout(2500)).catch(()=>{});
    this.#set({phase:'closed',transcript:undefined,reply:undefined,correction:undefined});
  }
}
