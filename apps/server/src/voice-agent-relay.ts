import {ProviderConversation} from './provider-conversation.ts';
import type {ConversationScope} from './provider-conversation.ts';
import {fixedCallFixtureSettings} from '../../../packages/voice-runtime/src/call-fixture.ts';
import {STREAM_PACKET_BYTES,streamBytes} from '../../../packages/voice-runtime/src/stream-types.ts';
import {VOICE_CAPTURE_MAX_BYTES,VOICE_CAPTURE_MAX_MS} from './voice-ingress.ts';

/** Trusted host-injected fixture IO only. No URL, provider authentication,
 * browser-supplied Settings, microphone, model call or arbitrary controls. */
export interface LocalVoiceAgentTransport {
  readonly kind:'local-synthetic';
  open(handlers:Readonly<{frame(payload:string|Uint8Array):void;closed():void;failed():void}>):void;
  send(payload:string|Uint8Array):void;
  bufferedBytes():number;
  close():void;
}
export interface VoiceAgentRelayConfirmation extends ConversationScope {
  mode:'local-synthetic';confirmAudioSend:true;confirmAutomaticReply:true;
}
export interface VoiceAgentRelayOptions {
  enabled:true;
  scope:ConversationScope;
  confirmation:VoiceAgentRelayConfirmation;
  current:(scope:ConversationScope)=>boolean;
  transport:LocalVoiceAgentTransport;
  clock?:()=>number;
}
const INPUT_LIMIT=Math.min(VOICE_CAPTURE_MAX_BYTES,streamBytes(VOICE_CAPTURE_MAX_MS));
const SEND_LIMIT=65_536;
type EndReason='transport-error'|'transport-closed'|'hangup'|'revoked'|'input-bound'|'output-bound'|'fresh-source-required'|'boundary-ended';
function same(a:ConversationScope,b:ConversationScope){return !!a&&!!b&&a.sessionId===b.sessionId&&a.projectId===b.projectId&&a.tenantId===b.tenantId&&a.actorId===b.actorId&&a.sourceGeneration===b.sourceGeneration;}
/** A single-use host admission. Deliberately never instantiated by Core. */
export class OfflineVoiceAgentRelay {
  readonly #scope:ConversationScope;readonly #transport:LocalVoiceAgentTransport;readonly #boundary:ProviderConversation;readonly #clock:()=>number;
  #timer?:ReturnType<typeof setInterval>;#wireClosed=false;#settingsSent=false;#seq=0;#inputBytes=0;#lastSend:number;
  #reason?:EndReason;
  constructor(options:VoiceAgentRelayOptions){
    const c=options.confirmation;
    if(options.enabled!==true||options.transport?.kind!=='local-synthetic'||!same(c,options.scope)||
      c.mode!=='local-synthetic'||c.confirmAudioSend!==true||c.confirmAutomaticReply!==true)throw Error('Explicit scoped synthetic relay consent required.');
    this.#scope=Object.freeze({...options.scope});this.#transport=options.transport;this.#clock=options.clock??Date.now;
    // Verifies current owner+consent before any transport is opened.
    this.#boundary=new ProviderConversation({scope:this.#scope,current:options.current,confirmSynthetic:true,clock:this.#clock});
    this.#lastSend=this.#clock();
    this.#timer=setInterval(()=>this.#tick(),50);
    try{
      this.#transport.open(Object.freeze({
        frame:(payload:string|Uint8Array)=>this.#frame(payload),
        closed:()=>this.#unexpected('transport-closed'),
        failed:()=>this.#unexpected('transport-error')
      }));
    }catch{this.#end('transport-error');}
  }
  #stopWire(){
    if(this.#wireClosed)return;this.#wireClosed=true;clearInterval(this.#timer);
    try{this.#transport.close();}catch{/* No private transport diagnostics. */}
  }
  #end(reason:EndReason){
    this.#reason=reason;this.#boundary.close();this.#stopWire();
  }
  #unexpected(reason:'transport-error'|'transport-closed'){if(!this.#wireClosed)this.#end(reason);}
  #state(){
    const state=this.#boundary.snapshot();
    if(state.phase==='interrupted'){this.#reason='fresh-source-required';this.#stopWire();}
    else if((state.phase==='closed'||state.phase==='error')&&!this.#wireClosed){this.#reason='boundary-ended';this.#stopWire();}
    return state;
  }
  #send(payload:string|Uint8Array):boolean {
    this.#state();if(this.#wireClosed)return false;
    try{
      const queued=this.#transport.bufferedBytes(),n=typeof payload==='string'?Buffer.byteLength(payload,'utf8'):payload.length;
      if(!Number.isSafeInteger(queued)||queued<0||queued+n>SEND_LIMIT){this.#end('output-bound');return false;}
      this.#transport.send(payload);this.#lastSend=this.#clock();return true;
    }catch{this.#end('transport-error');return false;}
  }
  #frame(payload:string|Uint8Array){
    if(this.#wireClosed)return;
    // ProviderConversation is the strict semantic, lifetime and owner gate.
    this.#boundary.receive({scope:this.#scope,sequence:++this.#seq,payload});
    const phase=this.#state().phase;
    if(this.#wireClosed)return;
    if(!this.#settingsSent&&typeof payload==='string'&&phase==='connecting'){
      // Only a validated Welcome can cause this exact fixed Settings message.
      try{
        if(JSON.parse(payload).type==='Welcome'){
          this.#settingsSent=true;
          this.#send(JSON.stringify(fixedCallFixtureSettings()));
        }
      }catch{this.#end('transport-error');}
    }
  }
  #tick(){
    const phase=this.#state().phase;
    if(this.#wireClosed)return;
    // Deepgram documents fixed KeepAlive text controls during audio inactivity;
    // they do not renew the owner/consent or semantic idle deadline.
    try{if(phase!=='connecting'&&this.#clock()-this.#lastSend>=5000)this.#send('{"type":"KeepAlive"}');}catch{this.#end('transport-error');}
  }
  /** Only the exact known fixture marker, never a real microphone recording. */
  sendSyntheticInput(scope:ConversationScope,pcm:Uint8Array):boolean {
    if(!same(scope,this.#scope))return false;
    const phase=this.#state().phase;
    if(this.#wireClosed||phase==='connecting')return false;
    if(!(pcm instanceof Uint8Array)||pcm.length!==STREAM_PACKET_BYTES||!pcm.every(v=>v===17)||this.#inputBytes+pcm.length>INPUT_LIMIT){this.#end('input-bound');return false;}
    // Transport owns a fresh buffer, never a caller's mutable view.
    const sent=this.#send(new Uint8Array(pcm));if(sent)this.#inputBytes+=pcm.length;return sent;
  }
  snapshot(){const state=this.#state();return Object.freeze({...state,mode:'local-synthetic' as const,inputBytes:this.#inputBytes,wireClosed:this.#wireClosed,reason:this.#reason});}
  take(scope:ConversationScope){this.#state();const event=this.#boundary.take(scope);this.#state();return event;}
  playbackDrained(scope:ConversationScope,turn:number){this.#state();const ok=this.#boundary.playbackDrained(scope,turn);this.#state();return ok;}
  hangup(scope:ConversationScope){if(!same(scope,this.#scope))return false;this.#end('hangup');return true;}
  revoke(){this.#end('revoked');}
}
