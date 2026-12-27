import { STREAM_RATE, STREAM_PACKET_BYTES, boundedPcm, validStreamId, streamText, streamBytes } from './stream-types.ts';
import type { StreamScope, StreamingReplyPlayback } from './stream-types.ts';

/** Offline protocol qualification only; does not accept credentials or a provider URL. */
export function fixedCallFixtureSettings() {
  return {
    type: 'Settings', mip_opt_out: true,
    audio: {input: {encoding:'linear16', sample_rate:STREAM_RATE},
      output:{encoding:'linear16', sample_rate:STREAM_RATE, container:'none'}},
    agent:{language:'en',listen:{provider:{type:'deepgram',model:'flux-general-en',version:'v2',eot_threshold:0.8}},
      think:{provider:{type:'open_ai',model:'gpt-5.4-mini',temperature:0.5},
        prompt:'Conversation only. Respond with brief spoken answers. Never execute actions or claim work was performed.'},
      speak:{provider:{type:'deepgram',model:'aura-2-draco-en'}}}
  } as const;
}
export type CallFixturePhase='idle'|'connecting'|'listening'|'thinking'|'speaking'|'draining'|'closed'|'error';
export interface CallFixtureConfirmation extends StreamScope {
  sessionId:string; mode:'local-call-fixture'; confirmAudioSend:true; confirmAutomaticReply:true;
}
export interface CallFixtureDraft {sessionId:string;turn:number;text:string;}
export interface CallFixtureSnapshot {
  mode:'local-call-fixture';phase:CallFixturePhase;turn:number;inputBytes:number;wireReplyBytes:number;
  replyPackets:number;interruptedReplies:number;ignoredReplyPackets:number;draft?:CallFixtureDraft;
  replyText?:string;replyDelivery?:'not-verified'|'audio-drained'|'interrupted';reason?:string;
}
export interface CallFixtureOptions {
  endpoint:string;sessionId:string;scope:StreamScope;canUse:()=>boolean;playback:StreamingReplyPlayback;
  /** Lower test bounds permitted. These are local session bounds, not provider quotas. */
  sessionMs?:number;idleMs?:number;
}
const MAX_CONTROL=16384, MAX_SEND=65536, MAX_INPUT=streamBytes(30_000), MAX_OUTPUT=streamBytes(15_000), MAX_TURNS=8, MAX_BUFFER_MS=800;
const record=(x:unknown):x is Record<string,unknown> => !!x && typeof x==='object' && !Array.isArray(x);
function safeText(x:unknown):x is string{return streamText(x)&&x.trim().length>0;}
function requireFixtureEndpoint(endpoint:string):string {
  const url=new URL(endpoint), port=Number(url.port);
  if(url.protocol!=='ws:'||url.hostname!=='127.0.0.1'||!Number.isInteger(port)||port<1024||port>65535||
    url.pathname!=='/merlin-call-fixture'||url.search||url.hash||url.username||url.password) throw Error('Only the local call fixture is allowed.');
  return url.href;
}
function bound(v:number,min:number,max:number){if(!Number.isSafeInteger(v)||v<min||v>max)throw Error('Invalid fixture bound.');return v;}
/** Single-use, audio-only loopback call. It deliberately has no generic control, tools,
 * persistent history, automatic action, model transport, credential, or microphone support. */
export class LoopbackCallFixtureSession {
  readonly #url:string;readonly #id:string;readonly #scope:StreamScope;readonly #owner:()=>boolean;
  readonly #playback:StreamingReplyPlayback;readonly #duration:number;readonly #idle:number;
  #state:CallFixtureSnapshot={mode:'local-call-fixture',phase:'idle',turn:0,inputBytes:0,wireReplyBytes:0,replyPackets:0,interruptedReplies:0,ignoredReplyPackets:0};
  #ws?:WebSocket;#abort=new AbortController();#timer?:ReturnType<typeof setInterval>;#startAt=0;#lastActivity=0;
  #welcomed=false;#applied=false;#userFinal=false;#replyEnded=false;#replyStarted=false;#reviewed=false;
  #replyId?:string;#replyBytes=0;#stopReceiving=false;#started=false;
  constructor(options:CallFixtureOptions){
    this.#url=requireFixtureEndpoint(options.endpoint);
    if(!validStreamId(options.sessionId)||!validStreamId(options.scope.projectId)||!validStreamId(options.scope.tenantId)||!validStreamId(options.scope.actorId))throw Error('Invalid call scope.');
    this.#id=options.sessionId;this.#scope=Object.freeze({...options.scope});this.#owner=options.canUse;this.#playback=options.playback;
    this.#duration=bound(options.sessionMs??60000,100,60000);this.#idle=bound(options.idleMs??10000,50,Math.min(10000,this.#duration));
  }
  snapshot():CallFixtureSnapshot{this.#guard();return structuredClone(this.#state);}
  #current(){try{return this.#owner()===true;}catch{return false;}}
  #guard():boolean{
    if(this.#state.phase==='closed'||this.#state.phase==='error'||this.#state.phase==='idle')return false;
    if(!this.#current()){this.#end('closed','owner-scope-lost');return false;}
    const now=Date.now();
    if(now-this.#startAt>=this.#duration){this.#end('closed','session-limit');return false;}
    if(now-this.#lastActivity>=this.#idle){this.#end('closed','idle-limit');return false;}
    return true;
  }
  async start(c:CallFixtureConfirmation):Promise<void>{
    if(this.#started||this.#state.phase!=='idle')throw Error('A fresh fixture session is required.');
    if(!c||c.mode!=='local-call-fixture'||c.sessionId!==this.#id||c.projectId!==this.#scope.projectId||
      c.tenantId!==this.#scope.tenantId||c.actorId!==this.#scope.actorId||c.confirmAudioSend!==true||
      c.confirmAutomaticReply!==true||!this.#current())throw Error('Exact owner confirmation is required.');
    this.#started=true;this.#state.phase='connecting';this.#startAt=this.#lastActivity=Date.now();
    this.#timer=setInterval(()=>{this.#guard();},Math.min(100,this.#idle));
    try {
      await this.#playback.arm(this.#abort.signal,id=>this.#drained(id));
      if(!this.#guard()){try{this.#playback.close();}catch{}return;}
      const ws=new WebSocket(this.#url);this.#ws=ws;ws.binaryType='arraybuffer';
      ws.onmessage=e=>{if(!this.#guard())return;try{this.#event(e.data);}catch{this.#end('error','invalid-provider-event');}};
      ws.onerror=()=>this.#end('error','transport-error');ws.onclose=()=>this.#end('closed','transport-closed');
    }catch{this.#end('error','connection-failed');}
  }
  #send(payload:string|Uint8Array):boolean {
    if(!this.#guard())return false;
    const ws=this.#ws;
    const size=typeof payload==='string'?new TextEncoder().encode(payload).length:payload.byteLength;
    if(!ws||ws.readyState!==WebSocket.OPEN||size>MAX_CONTROL||ws.bufferedAmount+size>MAX_SEND){this.#end('error','send-backpressure');return false;}
    try{ws.send(payload);return true;}catch{this.#end('error','send-uncertain');return false;}
  }
  sendInput(pcm:Uint8Array):void{
    if(!this.#guard())return;
    if(!this.#applied||!boundedPcm(pcm)||this.#state.inputBytes+pcm.length>MAX_INPUT){this.#end('error','input-bound');return;}
    const copy=new Uint8Array(pcm);
    try{if(this.#send(copy)){this.#state.inputBytes+=copy.length;}}finally{copy.fill(0);}
  }
  #event(data:unknown){
    if(data instanceof ArrayBuffer){this.#audio(new Uint8Array(data));return;}
    if(typeof data!=='string'||data.length>MAX_CONTROL)throw Error();
    const value:unknown=JSON.parse(data);if(!record(value)||typeof value.type!=='string')throw Error();
    // Only these explicit provider-shaped events have local semantics.
    if(value.type==='Welcome'){if(this.#welcomed||this.#applied||!validStreamId(value.request_id))throw Error();this.#welcomed=true;
      if(this.#send(JSON.stringify(fixedCallFixtureSettings())))this.#lastActivity=Date.now();return;}
    if(value.type==='SettingsApplied'){
      if(!this.#welcomed||this.#applied)throw Error();this.#applied=true;this.#state.phase='listening';this.#lastActivity=Date.now();return;}
    if(!this.#applied)throw Error();
    if(value.type==='Error'){this.#end('error','provider-error');return;}
    if(value.type==='Warning'||value.type==='LatencyReport'||value.type==='AgentThinking')return; // never publish raw diagnostics or reasoning
    if(value.type==='UserStartedSpeaking'){
      if(this.#state.turn>0&&!this.#userFinal&&this.#state.phase==='listening')return; // duplicate start in same pending turn
      if(this.#state.turn>=MAX_TURNS){this.#end('closed','turn-limit');return;}
      if(this.#replyId){this.#playback.stop(this.#replyId);this.#state.interruptedReplies++;this.#state.replyDelivery='interrupted';}
      this.#stopReceiving=!!this.#replyId||this.#stopReceiving;this.#replyId=undefined;this.#replyStarted=false;this.#replyEnded=false;
      this.#state.turn++;this.#state.draft=undefined;this.#state.replyText=undefined;this.#reviewed=false;this.#userFinal=false;
      this.#state.phase='listening';this.#lastActivity=Date.now();return;
    }
    if(value.type==='ConversationText'){
      if(!safeText(value.content)||!this.#state.turn)throw Error();
      if(value.role==='user'){
        if(this.#userFinal){if(this.#state.draft?.text===value.content)return;throw Error();}
        if(this.#state.phase!=='listening')throw Error();
        this.#userFinal=true;this.#state.draft={sessionId:this.#id,turn:this.#state.turn,text:value.content};this.#state.phase='thinking';
      }else if(value.role==='assistant'){
        if(this.#stopReceiving&&!this.#replyStarted)return;
        if(!this.#userFinal)throw Error(); // untagged late assistant text after interruption
        if(this.#state.replyText!==undefined){if(this.#state.replyText===value.content)return;throw Error();}
        this.#state.replyText=value.content;
        // Assistant text may describe audio the user never heard. It is not an action or review.
        this.#state.replyDelivery=this.#replyEnded&&!this.#replyId?'audio-drained':'not-verified';
      }else throw Error();
      this.#lastActivity=Date.now();return;
    }
    if(value.type==='AgentStartedSpeaking'){
      if(!this.#userFinal||this.#replyStarted||this.#replyEnded||this.#state.phase!=='thinking')throw Error();
      this.#stopReceiving=false;this.#replyStarted=true;this.#replyId='call-reply-'+this.#state.turn;this.#replyBytes=0;
      this.#state.phase='speaking';this.#state.replyDelivery='not-verified';this.#lastActivity=Date.now();return;
    }
    if(value.type==='AgentAudioDone'){
      if(this.#stopReceiving&&!this.#replyId)return; // late done after interruption
      if(!this.#replyStarted||this.#replyEnded||!this.#replyId||this.#replyBytes===0)throw Error();
      this.#replyEnded=true;this.#state.phase='draining';this.#lastActivity=Date.now();
      if(this.#playback.snapshot().bufferedMs===0)this.#drained(this.#replyId);return;
    }
    // Unexpected model/tool/function, settings-update, injection, or generic messages fail closed.
    throw Error();
  }
  #audio(pcm:Uint8Array){
    try{
      if(!this.#applied||pcm.length===0||pcm.length%2!==0||pcm.length>streamBytes(MAX_BUFFER_MS)||
        this.#state.wireReplyBytes+pcm.length>MAX_OUTPUT)throw Error();
      this.#state.wireReplyBytes+=pcm.length;
      if(this.#stopReceiving){this.#state.ignoredReplyPackets++;return;}
      if(!this.#replyId||this.#state.phase!=='speaking'||this.#replyEnded)throw Error();
      for(let i=0;i<pcm.length;i+=STREAM_PACKET_BYTES){
        if(!this.#guard())return;
        const chunk=pcm.subarray(i,Math.min(i+STREAM_PACKET_BYTES,pcm.length));
        this.#playback.enqueue(this.#replyId,chunk,MAX_BUFFER_MS);this.#state.replyPackets++;this.#replyBytes+=chunk.length;
      }
      this.#lastActivity=Date.now();
    }finally{pcm.fill(0);}
  }
  #drained(id:string){
    if(!this.#guard()||id!==this.#replyId||!this.#replyEnded)return;
    this.#replyId=undefined;this.#state.phase='listening';this.#state.replyDelivery='audio-drained';
  }
  reviewFinal(c:CallFixtureDraft & {confirm:true}):CallFixtureDraft & StreamScope & {reviewed:true} {
    if(!this.#guard()||this.#reviewed||!c||c.confirm!==true||!this.#state.draft||
      c.sessionId!==this.#state.draft.sessionId||c.turn!==this.#state.draft.turn||c.text!==this.#state.draft.text)throw Error('Exact current owner review required.');
    this.#reviewed=true;return {...this.#state.draft,...this.#scope,reviewed:true};
  }
  stop(){this.#end('closed','owner-stop');}
  #end(phase:'closed'|'error',reason:string){
    if(this.#state.phase==='closed'||this.#state.phase==='error')return;
    this.#state.phase=phase;this.#state.reason=reason;this.#state.draft=undefined;this.#state.replyText=undefined;
    this.#state.replyDelivery=undefined;this.#replyId=undefined;this.#stopReceiving=true;this.#reviewed=true;
    clearInterval(this.#timer);this.#abort.abort();try{this.#playback.stop();}catch{}try{this.#playback.close();}catch{}
    try{this.#ws?.close(1000,'local fixture ended');}catch{}
  }
}
