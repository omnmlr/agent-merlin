import { BrowserStreamingPcmSource } from './stream-pcm.ts';
import { BrowserStreamingReplyPlayback } from './stream-playback.ts';
import { STREAM_FORMAT,STREAM_PACKET_BYTES,DEFAULT_STREAM_LIMITS,normalizeStreamLimits,checkedStreamId,validStreamId,boundedPcm,streamBytes,streamText,streamFault } from './stream-types.ts';
import type { StreamScope,StreamMode,StreamLimits,StreamRequest,StreamConfirmation,StreamGrant,StreamAuthority,StreamEvent,StreamingVoiceProvider,StreamingVoiceTransport,StreamingPcmSource,StreamingCapture,StreamingReplyPlayback,PrivateStreamDraft,ReviewedStreamUtterance,PlaybackState } from './stream-types.ts';
import { VoiceRuntimeError } from './wav.ts';
export type StreamingPhase='idle'|'authorizing'|'permission'|'connecting'|'listening'|'input-ended'|'closed'|'denied'|'error'|'uncertain';
export interface StreamingSnapshot {
  sessionId:string;scope:StreamScope;mode:StreamMode;phase:StreamingPhase;limits:Readonly<StreamLimits>;captureActive:boolean;replyAudioAllowed:boolean;remoteStatus:'not-contacted'|'connecting'|'connected'|'local-closed'|'uncertain';
  inputBytes:number;receivedReplyBytes:number;wireReplyBytes:number;inputPackets:number;replyPackets:number;turnCount:number;interruptedReplies:number;ignoredReplyPackets:number;
  speech?:{turnId:string;state:'active'|'eager'|'final';text?:string;confidence?:number};
  /** Private view only, not a shared event, stored message or model/tool command. */
  draft?:PrivateStreamDraft;reviewed:boolean;
  reply?:{replyId:string;turnId:string;status:'requested'|'playing'|'draining'};playback:PlaybackState;
  errorCode?:string;closeReason?:'owner-stop'|'scope-changed'|'session-limit'|'grant-expired'|'capture-failed'|'transport-failed'|'authorization-failed'|'permission-denied'|'playback-failed'|'disposed';
}
export interface StreamingVoiceOptions {scope:StreamScope;provider:StreamingVoiceProvider;authority:StreamAuthority;canUse:()=>boolean;limits?:Readonly<StreamLimits>;source?:StreamingPcmSource;playback?:StreamingReplyPlayback;onState?:(snapshot:StreamingSnapshot)=>void;}
const zeroPlayback:PlaybackState={bufferedMs:0,playedMs:0,scheduledChunks:0,stoppedChunks:0};
const uuid=()=>{if(!globalThis.crypto?.randomUUID)streamFault('secure-context-required','Secure randomness required.');return globalThis.crypto.randomUUID();};
const errCode=(e:unknown)=>e instanceof VoiceRuntimeError?e.code:'stream-unavailable';
function abortable<T>(promise:Promise<T>,signal:AbortSignal,late?:(value:T)=>void):Promise<T>{return new Promise<T>((resolve,reject)=>{let settled=false;const abort=()=>{if(settled)return;settled=true;signal.removeEventListener('abort',abort);reject(new VoiceRuntimeError('cancelled','Streaming cancelled.'));};signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();promise.then(value=>{if(settled){try{late?.(value);}catch{}return;}settled=true;signal.removeEventListener('abort',abort);resolve(value);},error=>{if(settled)return;settled=true;signal.removeEventListener('abort',abort);reject(error);});});}
const active=(p:StreamingPhase)=>p==='listening'||p==='input-ended';
const confidenceValid=(x:unknown)=>x===undefined||typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1;
function matchingGrant(g:StreamGrant,r:StreamRequest,c:StreamConfirmation):Readonly<StreamGrant>{
  if(!g||g.sessionId!==r.sessionId||g.projectId!==r.scope.projectId||g.tenantId!==r.scope.tenantId||g.actorId!==r.scope.actorId||g.mode!==r.mode||!validStreamId(g.grantId)||g.allowReplyAudio!==c.allowReplyAudio||!Number.isSafeInteger(g.expiresAt)||g.expiresAt<=Date.now()||g.expiresAt>Date.now()+r.limits.maxSessionMs+1_000)streamFault('invalid-stream-grant','No exact bounded stream grant.');
  const limits=normalizeStreamLimits(g.limits);for(const k of Object.keys(limits) as (keyof StreamLimits)[])if(limits[k]>r.limits[k])streamFault('invalid-stream-grant','Grant exceeds the explicitly reviewed stream limits.');
  if(g.expiresAt>Date.now()+limits.maxSessionMs+1000)streamFault('invalid-stream-grant','Grant expiry exceeds its own session limit.');return Object.freeze({...g,limits});
}
/** An opt-in private audio channel, not a model or agent dispatcher. Single use; reconnect requires a new grant. */
export class StreamingVoiceSession {
  readonly #request:StreamRequest;readonly #authority:StreamAuthority;readonly #provider:StreamingVoiceProvider;readonly #canUse:()=>boolean;readonly #source:StreamingPcmSource;readonly #player:StreamingReplyPlayback;
  #state:StreamingSnapshot;#listeners=new Set<(s:StreamingSnapshot)=>void>();#controller?:AbortController;#capture?:StreamingCapture;#transport?:StreamingVoiceTransport;#grant?:Readonly<StreamGrant>;
  #timer?:ReturnType<typeof setTimeout>;#expiry?:ReturnType<typeof setTimeout>;#generation=0;#lastSeq=0;#turns=new Set<string>();#review?:ReviewedStreamUtterance;#replyBytes=0;#replyEnded=false;#replyUsed=new Set<string>();#retiredReplies=new Set<string>();#transportTouched=false;#playbackArmed=false;#started=false;
  constructor(options:StreamingVoiceOptions){
    const scope=Object.freeze({projectId:checkedStreamId(options.scope?.projectId,'project'),tenantId:checkedStreamId(options.scope?.tenantId,'tenant'),actorId:checkedStreamId(options.scope?.actorId,'actor')});
    if(options.provider.mode!=='fixture'&&options.provider.mode!=='live')streamFault('invalid-stream-mode','The stream provider mode must be explicit.');
    this.#request=Object.freeze({sessionId:uuid(),scope,mode:options.provider.mode,limits:normalizeStreamLimits(options.limits??DEFAULT_STREAM_LIMITS),format:STREAM_FORMAT});
    this.#provider=options.provider;this.#authority=options.authority;this.#canUse=options.canUse;this.#source=options.source??new BrowserStreamingPcmSource();this.#player=options.playback??new BrowserStreamingReplyPlayback();if(options.onState)this.#listeners.add(options.onState);
    this.#state={sessionId:this.#request.sessionId,scope,mode:this.#request.mode,limits:this.#request.limits,phase:'idle',captureActive:false,replyAudioAllowed:false,remoteStatus:'not-contacted',inputBytes:0,receivedReplyBytes:0,wireReplyBytes:0,inputPackets:0,replyPackets:0,turnCount:0,interruptedReplies:0,ignoredReplyPackets:0,reviewed:false,playback:{...zeroPlayback}};
  }
  request():StreamRequest{return structuredClone(this.#request);}
  snapshot():StreamingSnapshot{return structuredClone({...this.#state,playback:this.#player.snapshot()});}
  subscribe(listener:(snapshot:StreamingSnapshot)=>void):()=>void{this.#listeners.add(listener);try{listener(this.snapshot());}catch{}return()=>this.#listeners.delete(listener);}
  #publish(){const s=this.snapshot();for(const listener of [...this.#listeners])try{listener(structuredClone(s));}catch{/* private view cannot own transport */}}
  #set(p:Partial<StreamingSnapshot>){Object.assign(this.#state,p);this.#publish();}
  #owner():boolean{try{return this.#canUse()===true;}catch{return false;}}
  #guard(generation=this.#generation):boolean{if(generation!==this.#generation||this.#controller?.signal.aborted)return false;if(!this.#owner()){this.stop('scope-changed');return false;}if(this.#grant&&Date.now()>=this.#grant.expiresAt){this.stop('grant-expired');return false;}return true;}
  async start(c:StreamConfirmation){
    const r=this.#request;
    if(this.#started||this.#state.phase!=='idle')streamFault('stream-not-reusable','Start a new stream with a fresh grant.');
    if(!c||c.sessionId!==r.sessionId||c.projectId!==r.scope.projectId||c.tenantId!==r.scope.tenantId||c.actorId!==r.scope.actorId||c.mode!==r.mode||c.purpose!=='streaming-transcription'||c.selfRecorded!==true||c.singleSpeaker!==true||c.sendWhileSpeaking!==true||typeof c.allowReplyAudio!=='boolean')streamFault('stream-confirmation-required','Explicit exact live recording confirmation is required before opening microphone or socket.');
    if(!this.#owner())streamFault('stream-owner-required','Current owner permission is required.');
    this.#started=true;const gen=++this.#generation,controller=new AbortController();this.#controller=controller;const signal=controller.signal,startedAt=Date.now();
    this.#timer=setTimeout(()=>this.stop('session-limit'),r.limits.maxSessionMs);const decision=Object.freeze({...c});this.#set({phase:'authorizing',replyAudioAllowed:c.allowReplyAudio});if(!this.#guard(gen))return;
    // Unlock output during the explicit owner gesture, but do not play audio or open any transport yet.
    const armed=c.allowReplyAudio?this.#player.arm(signal,id=>this.#drained(id)).then(()=>true,()=>false):Promise.resolve(true);
    try{
      if(!this.#guard(gen))return;const grant=matchingGrant(await abortable(this.#authority.authorize(this.request(),decision,signal),signal),r,decision);
      if(!this.#guard(gen))return;this.#grant=grant;if(this.#timer)clearTimeout(this.#timer);const remaining=grant.limits.maxSessionMs-(Date.now()-startedAt);if(remaining<=0){this.stop('session-limit');return;}this.#timer=setTimeout(()=>this.stop('session-limit'),remaining);this.#expiry=setTimeout(()=>this.stop('grant-expired'),Math.max(1,grant.expiresAt-Date.now()));
      if(!await abortable(armed,signal))streamFault('stream-playback-unavailable','Reply audio could not be unlocked.');
      if(!this.#guard(gen))return;this.#playbackArmed=decision.allowReplyAudio;this.#set({phase:'permission',limits:grant.limits});if(!this.#guard(gen))return;
      const prepared=await abortable(this.#source.prepare(signal,grant.limits),signal,late=>late.stop());if(!this.#guard(gen)){prepared.stop();return;}this.#capture=prepared;
      this.#set({phase:'connecting'});if(!this.#guard(gen))return;this.#transportTouched=true;this.#state.remoteStatus='connecting';
      const transport=await abortable(this.#provider.open({...this.request(),limits:grant.limits},structuredClone(grant),event=>this.#event(gen,event),signal),signal,late=>late.close());
      if(!this.#guard(gen)){transport.close();return;}this.#transport=transport;this.#set({phase:'listening',captureActive:true,remoteStatus:'connected'});
      if(!this.#guard(gen))return;prepared.start({packet:bytes=>this.#input(gen,bytes),ended:reason=>{if(!this.#guard(gen))return;if(reason==='limit')this.finishListening();else this.#fail('capture-failed',reason==='device-lost'?'microphone-lost':'stream-capture-unavailable');}});
    }catch(error){if(gen!==this.#generation||signal.aborted)return;const code=errCode(error),reason=this.#transportTouched?'transport-failed':code==='permission-denied'?'permission-denied':code==='stream-playback-unavailable'?'playback-failed':this.snapshot().phase==='authorizing'?'authorization-failed':'capture-failed';this.#shutdown(this.#transportTouched?'uncertain':code==='permission-denied'?'denied':'error',reason,code);}
  }
  #input(gen:number,pcm:Uint8Array){
    if(!this.#guard(gen)||this.#state.phase!=='listening'||!this.#state.captureActive)return;
    if(!boundedPcm(pcm)||this.#state.inputBytes+pcm.byteLength>streamBytes(this.#state.limits.maxInputMs)){this.#fail('capture-failed','stream-input-limit');return;}
    const copy=new Uint8Array(pcm);try{if(!this.#transport)streamFault('stream-disconnected','Voice transport disconnected.');this.#transport.sendInput(copy);this.#state.inputBytes+=copy.byteLength;this.#state.inputPackets++;this.#publish();if(this.#state.inputBytes>=streamBytes(this.#state.limits.maxInputMs))this.finishListening();}
    catch{this.#fail('transport-failed','stream-input-uncertain');}finally{copy.fill(0);}
  }
  finishListening(){if(!this.#guard()||this.#state.phase!=='listening')return;try{this.#capture?.stop();}catch{this.#fail('capture-failed','stream-capture-stop-failed');return;}this.#capture=undefined;this.#set({phase:'input-ended',captureActive:false});if(!this.#guard())return;try{this.#transport?.finishInput();}catch{this.#fail('transport-failed','stream-finish-uncertain');}}
  #event(gen:number,e:StreamEvent){
    const raw=e?.type==='reply-audio'&&e.pcm instanceof Uint8Array?e.pcm:undefined;
    if(!this.#guard(gen)||!active(this.#state.phase)){raw?.fill(0);return;}
    if(!e||e.sessionId!==this.#request.sessionId){raw?.fill(0);this.#fail('transport-failed','invalid-stream-event');return;}
    if(e.type==='reply-audio'){if(!boundedPcm(e.pcm)||this.#state.wireReplyBytes+e.pcm.byteLength>streamBytes(this.#state.limits.maxReplyMs)){raw?.fill(0);this.#fail('transport-failed','stream-reply-wire-limit');return;}this.#state.wireReplyBytes+=e.pcm.byteLength;}
    if(e.type==='transport-error'){this.#fail('transport-failed',e.code);return;}
    if(!Number.isSafeInteger(e.seq)||e.seq<=0){raw?.fill(0);this.#fail('transport-failed','invalid-stream-sequence');return;}
    // Duplicate or reordered events do not reopen a draft or replay audio.
    if(e.seq<=this.#lastSeq){raw?.fill(0);return;}
    if(e.seq!==this.#lastSeq+1){raw?.fill(0);this.#fail('transport-failed','stream-event-gap');return;}this.#lastSeq=e.seq;
    if(e.type==='speech-started'){
      if(!validStreamId(e.turnId)||this.#turns.has(e.turnId)||this.#turns.size>=this.#state.limits.maxTurns){this.#fail('transport-failed','invalid-stream-turn');return;}
      // Barge-in overrides buffered output locally first. Provider interrupt acknowledgement is not required to stop playback.
      this.#cancelReply('barge-in');if(!this.#guard(gen))return;this.#turns.add(e.turnId);this.#review=undefined;this.#set({speech:{turnId:e.turnId,state:'active'},draft:undefined,reviewed:false,turnCount:this.#turns.size});return;
    }
    if(e.type==='partial'||e.type==='eager'||e.type==='speech-resumed'||e.type==='speech-final'){
      const current=this.#state.speech;if(!current||current.turnId!==e.turnId||current.state==='final'){this.#fail('transport-failed','invalid-stream-turn');return;}
      if(e.type==='speech-resumed'){this.#set({speech:{turnId:e.turnId,state:'active'}});return;}
      if(!streamText(e.text)||!confidenceValid(e.confidence)){this.#fail('transport-failed','invalid-stream-transcript');return;}
      const text=e.text;if(e.type!=='speech-final'){this.#set({speech:{turnId:e.turnId,state:e.type==='eager'?'eager':'active',text,...(e.confidence===undefined?{}:{confidence:e.confidence})}});return;}
      if(!text.trim()){this.#set({speech:{turnId:e.turnId,state:'final'}});return;}
      const draft:PrivateStreamDraft={sessionId:e.sessionId,turnId:e.turnId,sequence:e.seq,text,mode:this.#state.mode,...(e.confidence===undefined?{}:{confidence:e.confidence})};this.#set({speech:{turnId:e.turnId,state:'final'},draft,reviewed:false});return;
    }
    if(e.type==='reply-started'||e.type==='reply-audio'||e.type==='reply-ended'){
      if(!validStreamId(e.replyId)){raw?.fill(0);this.#fail('transport-failed','invalid-stream-reply');return;}
      const reply=this.#state.reply;if(!reply||reply.replyId!==e.replyId){raw?.fill(0);if(!this.#retiredReplies.has(e.replyId)){this.#fail('transport-failed','unsolicited-stream-reply');return;}if(e.type==='reply-audio'){this.#state.ignoredReplyPackets++;this.#publish();}return;}
      if(e.type==='reply-started'){if(reply.status!=='requested'){this.#fail('transport-failed','invalid-stream-reply');return;}this.#set({reply:{...reply,status:'playing'}});return;}
      if(e.type==='reply-ended'){if(reply.status==='requested'||this.#replyEnded){this.#fail('transport-failed','invalid-stream-reply');return;}this.#replyEnded=true;if(this.#replyBytes===0)this.#state.errorCode='reply-empty';this.#set({reply:{...reply,status:'draining'}});if(this.#player.snapshot().bufferedMs===0)this.#drained(e.replyId);return;}
      try{if(reply.status!=='playing'||this.#replyEnded||!boundedPcm(e.pcm)||this.#replyBytes+e.pcm.byteLength>streamBytes(this.#state.limits.maxReplyMs)||this.#state.receivedReplyBytes+e.pcm.byteLength>streamBytes(this.#state.limits.maxReplyMs)){this.#cancelReply('reply-limit');return;}
        this.#player.enqueue(e.replyId,e.pcm,this.#state.limits.maxBufferedReplyMs);this.#replyBytes+=e.pcm.byteLength;this.#state.receivedReplyBytes+=e.pcm.byteLength;this.#state.replyPackets++;this.#publish();
      }catch{this.#cancelReply('reply-buffer-limit');}finally{if(e.pcm instanceof Uint8Array)e.pcm.fill(0);}return;
    }
    this.#fail('transport-failed','invalid-stream-event');
  }
  /** Exact private owner review. This returns a draft only; no prompt/action/model dispatch exists. */
  reviewFinal(confirm:{sessionId:string;turnId:string;sequence:number;text:string;confirm:true}):ReviewedStreamUtterance{
    if(!this.#guard()||!active(this.#state.phase)||this.#state.reviewed)streamFault('stream-review-unavailable','No current unreviewed final.');const d=this.#state.draft;
    if(!d||confirm?.confirm!==true||confirm.sessionId!==d.sessionId||confirm.turnId!==d.turnId||confirm.sequence!==d.sequence||confirm.text!==d.text)streamFault('stream-review-mismatch','Review the exact current final transcript.');
    const review:ReviewedStreamUtterance={...d,projectId:this.#request.scope.projectId,tenantId:this.#request.scope.tenantId,actorId:this.#request.scope.actorId,reviewed:true};this.#review=review;this.#set({reviewed:true});if(!this.#guard()||!this.#review)streamFault('stream-review-unavailable','Owner scope changed during review.');return structuredClone(review);
  }
  /** Host/UI explicitly requests approved speech for the reviewed current turn. Never inferred from model text. */
  speakApprovedReply(input:{sessionId:string;turnId:string;text:string;confirmPlayback:true}):string{
    const review=this.#review;if(!this.#guard()||!active(this.#state.phase)||!this.#playbackArmed||!this.#state.replyAudioAllowed||!review||this.#state.reply||this.#replyUsed.has(review.turnId)||!input||input.confirmPlayback!==true||input.sessionId!==review.sessionId||input.turnId!==review.turnId||!streamText(input.text)||!input.text.trim()||this.#state.receivedReplyBytes>=streamBytes(this.#state.limits.maxReplyMs))streamFault('stream-reply-not-authorized','A current reviewed turn and explicit playback request are required.');
    const replyId=uuid();this.#replyUsed.add(review.turnId);this.#replyBytes=0;this.#replyEnded=false;this.#set({reply:{replyId,turnId:review.turnId,status:'requested'}});if(!this.#guard()||this.snapshot().reply?.replyId!==replyId)return replyId;
    try{if(!this.#transport)streamFault('stream-disconnected','Voice transport disconnected.');this.#transport.requestReply({replyId,turnId:review.turnId,text:input.text});}catch{this.#fail('transport-failed','stream-reply-uncertain');}return replyId;
  }
  #drained(id:string){if(this.#state.reply?.replyId===id&&this.#replyEnded){this.#retiredReplies.add(id);this.#player.stop(id);this.#set({reply:undefined});}}
  #cancelReply(reason:string){const reply=this.#state.reply;if(!reply)return;let offset=0;try{offset=this.#player.stop(reply.replyId);}catch{this.#fail('transport-failed','stream-playback-stop-failed');return;}this.#retiredReplies.add(reply.replyId);this.#state.reply=undefined;this.#state.interruptedReplies++;if(reason!=='barge-in'&&reason!=='owner-stop')this.#state.errorCode=reason;this.#publish();
    // Stop local nodes and invalidate reply ID before a may-fail transport effect.
    try{this.#transport?.interruptReply(reply.replyId,Math.max(0,Math.min(this.#state.limits.maxReplyMs,Math.round(offset))));}catch{this.#fail('transport-failed','stream-interrupt-uncertain');}}
  stopReply(){if(this.#guard())this.#cancelReply('owner-stop');}
  #fail(reason:'capture-failed'|'transport-failed',code:string){this.#shutdown(this.#transportTouched?'uncertain':'error',reason,code);}
  stop(reason:NonNullable<StreamingSnapshot['closeReason']>='owner-stop'){if(['closed','denied','error','uncertain'].includes(this.#state.phase))return;this.#shutdown('closed',reason);}
  #shutdown(phase:StreamingPhase,reason:NonNullable<StreamingSnapshot['closeReason']>,code?:string){
    ++this.#generation;const reply=this.#state.reply;if(reply){try{this.#player.stop(reply.replyId);}catch{}this.#state.interruptedReplies++;}try{this.#player.close();}catch{}this.#controller?.abort();try{this.#capture?.stop();}catch{}this.#capture=undefined;try{this.#transport?.close();}catch{}this.#transport=undefined;this.#grant=undefined;if(this.#timer)clearTimeout(this.#timer);if(this.#expiry)clearTimeout(this.#expiry);
    this.#review=undefined;this.#state={...this.#state,phase,captureActive:false,reply:undefined,speech:undefined,draft:undefined,reviewed:false,remoteStatus:this.#transportTouched?(phase==='uncertain'?'uncertain':'local-closed'):'not-contacted',closeReason:reason,errorCode:code};this.#publish();
  }
  dispose(){this.stop('disposed');this.#listeners.clear();}
}
