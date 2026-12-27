import { BrowserStreamingReplyPlayback } from './stream-playback.ts';
import { boundedPcm, STREAM_PACKET_BYTES, streamBytes, streamText, validStreamId } from './stream-types.ts';
import type { PlaybackState, StreamScope, StreamingReplyPlayback } from './stream-types.ts';

/** Browser consumer of a trusted host's *already typed* synthetic call events.
 * This is never instantiated by Core or the app. No provider URL, credentials,
 * real microphone, arbitrary transport commands, model/action execution or text persistence. */
export interface ScopedCallScope extends StreamScope {sessionId:string;sourceGeneration:number}
export interface ScopedCallConfirmation extends ScopedCallScope {
  mode:'local-synthetic';confirmSyntheticInput:true;confirmAutomaticReply:true;
}
export type ScopedCallPhase='idle'|'connecting'|'listening'|'thinking'|'speaking'|'draining'|'interrupted'|'closed'|'error';
export interface ScopedCallSnapshot {
  mode:'local-synthetic';phase:ScopedCallPhase;scope:ScopedCallScope;turn:number;muted:boolean;
  syntheticPulses:number;replyPackets:number;ignoredFrames:number;playback:PlaybackState;
  userDraft?:string;replyText?:string;replyTextDelivery?:'unverified';reason?:string;freshSourceRequired:boolean;
}
export interface ScopedCallClientOptions {
  /** The caller explicitly opts in; absent/false leaves playback and socket unopened. */
  enabled?:boolean;endpoint:string;scope:ScopedCallScope;current:(scope:ScopedCallScope)=>boolean;
  playback?:StreamingReplyPlayback;onState?:(snapshot:ScopedCallSnapshot)=>void;
}
const MAX_WIRE=16_384,MAX_BUFFER=800,MAX_OUTPUT=streamBytes(15_000),MAX_TURNS=8,MAX_PULSES=375;
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const scopeKeys=['projectId','tenantId','actorId','sessionId','sourceGeneration'];
const validScope=(s:unknown):s is ScopedCallScope=>record(s)&&exact(s,scopeKeys)&&
 [s.projectId,s.tenantId,s.actorId,s.sessionId].every(validStreamId)&&Number.isSafeInteger(s.sourceGeneration)&&Number(s.sourceGeneration)>0;
const same=(a:unknown,b:ScopedCallScope)=>validScope(a)&&scopeKeys.every(k=>a[k as keyof ScopedCallScope]===b[k as keyof ScopedCallScope]);
const scoped=(s:ScopedCallScope)=>({projectId:s.projectId,tenantId:s.tenantId,actorId:s.actorId,sessionId:s.sessionId,sourceGeneration:s.sourceGeneration});
const terminal=(p:ScopedCallPhase)=>p==='closed'||p==='error'||p==='interrupted';
function fixtureEndpoint(raw:string){
  const url=new URL(raw);
  if(url.protocol!=='ws:'||url.hostname!=='127.0.0.1'||!Number.isSafeInteger(Number(url.port))||Number(url.port)<1024||
    url.pathname!=='/merlin-scoped-call-fixture'||url.search||url.hash||url.username||url.password)throw Error('Only the scoped local synthetic call fixture is allowed.');
  return url.href;
}
function safeText(v:unknown):v is string{return streamText(v)&&v.trim().length>0;}

/** A fresh source generation is required after interruption, stop or revocation.
 * The trusted synthetic host stamps a contiguous event sequence on its typed
 * events and splits audio into <=80ms silent packets. It never forwards provider JSON. */
export class ScopedSyntheticCallClient{
  readonly #enabled:boolean;readonly #endpoint:string;readonly #scope:ScopedCallScope;readonly #current:(s:ScopedCallScope)=>boolean;
  readonly #player:StreamingReplyPlayback;readonly #onState?:ScopedCallClientOptions['onState'];
  #state:Omit<ScopedCallSnapshot,'playback'>;#ws?:WebSocket;#abort=new AbortController();#timer?:ReturnType<typeof setInterval>;
  #startAt=0;#last=0;#sequence=0;#replyId?:string;#replyBytes=0;#wireBytes=0;#drainSent=false;
  constructor(options:ScopedCallClientOptions){
    if(!validScope(options.scope))throw Error('Exact local source scope required.');
    this.#enabled=options.enabled===true;this.#endpoint=fixtureEndpoint(options.endpoint);
    this.#scope=Object.freeze(scoped(options.scope));this.#current=options.current;
    this.#player=options.playback??new BrowserStreamingReplyPlayback();this.#onState=options.onState;
    this.#state={mode:'local-synthetic',phase:'idle',scope:this.#scope,turn:0,muted:false,syntheticPulses:0,replyPackets:0,ignoredFrames:0,freshSourceRequired:false};
  }
  snapshot():ScopedCallSnapshot{if(this.#state.phase!=='idle'&&!terminal(this.#state.phase))this.#guard();return structuredClone({...this.#state,playback:this.#player.snapshot()});}
  #publish(){try{this.#onState?.(structuredClone({...this.#state,playback:this.#player.snapshot()}));}catch{/* a UI observer cannot own transport */}}
  #isCurrent(){try{return this.#current(this.#scope)===true;}catch{return false;}}
  #guard(){
    if(terminal(this.#state.phase)||this.#state.phase==='idle')return false;
    if(!this.#isCurrent()){this.#end('closed','revoked');return false;}
    const now=Date.now();
    if(now-this.#startAt>=60_000||now-this.#last>=10_000){this.#end('closed','local-limit');return false;}
    return true;
  }
  async start(c:ScopedCallConfirmation){
    if(!this.#enabled||this.#state.phase!=='idle'||!record(c)||!exact(c,[...scopeKeys,'mode','confirmSyntheticInput','confirmAutomaticReply'])||
      !same(scoped(c as ScopedCallConfirmation),this.#scope)||c.mode!=='local-synthetic'||c.confirmSyntheticInput!==true||c.confirmAutomaticReply!==true||!this.#isCurrent())
      throw Error('Explicit exact local synthetic call consent required.');
    this.#state.phase='connecting';this.#startAt=this.#last=Date.now();
    this.#timer=setInterval(()=>{this.#guard();},50);this.#publish();
    if(!this.#guard())return;
    try{
      await this.#player.arm(this.#abort.signal,id=>this.#drained(id));
      if(!this.#guard()){this.#player.close();return;}
      const ws=new WebSocket(this.#endpoint);this.#ws=ws;
      ws.onopen=()=>{if(this.#guard())this.#send({type:'start',mode:'local-synthetic',confirmSyntheticInput:true,confirmAutomaticReply:true});};
      ws.onmessage=e=>{if(!this.#guard())return;try{this.#receive(e.data);}catch{this.#end('error','invalid-scoped-frame');}};
      ws.onerror=()=>this.#end('error','transport-error');ws.onclose=()=>this.#end('closed','disconnected');
    }catch{this.#end('error','connection-failed');}
  }
  #send(body:{type:'start';mode:'local-synthetic';confirmSyntheticInput:true;confirmAutomaticReply:true}|{type:'synthetic-input'}|{type:'playback-drained';turn:number}){
    if(!this.#guard())return false;
    try{
      const ws=this.#ws,payload=JSON.stringify({...body,scope:this.#scope});
      if(!ws||ws.readyState!==WebSocket.OPEN||ws.bufferedAmount+payload.length>MAX_WIRE)throw Error();
      ws.send(payload);return true;
    }catch{this.#end('error','transport-error');return false;}
  }
  setMuted(muted:boolean){if(typeof muted!=='boolean'||!this.#guard())return false;this.#state.muted=muted;this.#publish();return true;}
  /** A pulse is a fixed synthetic-input request, never microphone bytes. */
  sendSyntheticInput(){
    if(!this.#guard()||this.#state.muted||this.#state.phase!=='listening'||this.#state.syntheticPulses>=MAX_PULSES)return false;
    if(!this.#send({type:'synthetic-input'}))return false;
    this.#state.syntheticPulses++;this.#publish();return true;
  }
  interrupt(){
    if(!this.#guard()||!['thinking','speaking','draining'].includes(this.#state.phase))return false;
    this.#end('interrupted','fresh-source-required');return true;
  }
  stop(){this.#end('closed','owner-stop');}
  revoke(){this.#end('closed','revoked');}
  #receive(raw:unknown){
    if(typeof raw!=='string'||raw.length>MAX_WIRE)throw Error();
    const f:unknown=JSON.parse(raw);if(!record(f)||!same(f.scope,this.#scope)||!Number.isSafeInteger(f.sequence)||Number(f.sequence)<1||
      !Number.isSafeInteger(f.turn)||Number(f.turn)<0||Number(f.turn)>MAX_TURNS||typeof f.kind!=='string')throw Error();
    const seq=Number(f.sequence),turn=Number(f.turn),base=['kind','scope','sequence','turn'];
    if(seq<=this.#sequence){this.#state.ignoredFrames++;this.#publish();return;}
    if(seq!==this.#sequence+1)throw Error();this.#sequence=seq;
    switch(f.kind){
      case 'status':
        if(!exact(f,[...base,'phase']))throw Error();
        if(f.phase==='listening'){
          const initial=this.#state.phase==='connecting'&&turn===0;
          const next=this.#state.phase==='listening'&&turn===this.#state.turn+1;
          const drained=this.#state.phase==='draining'&&this.#drainSent&&turn===this.#state.turn;
          if(!initial&&!next&&!drained)throw Error();
          if(next){this.#state.turn=turn;this.#state.userDraft=undefined;this.#state.replyText=undefined;this.#state.replyTextDelivery=undefined;this.#replyBytes=0;this.#drainSent=false;}
          if(drained)this.#replyId=undefined;
          this.#state.phase='listening';
        }else{
          if(turn!==this.#state.turn||turn===0)throw Error();
          if(f.phase==='thinking'&&this.#state.phase==='listening'&&this.#state.userDraft)this.#state.phase='thinking';
          else if(f.phase==='speaking'&&this.#state.phase==='thinking'){
            this.#state.phase='speaking';this.#replyId='local-reply-'+this.#scope.sourceGeneration+'-'+turn;
          }else if(f.phase==='draining'&&this.#state.phase==='speaking'&&this.#replyBytes>0&&this.#replyId){
            this.#state.phase='draining';
            if(this.#player.snapshot().bufferedMs===0)this.#drained(this.#replyId);
          }else throw Error();
        }
        break;
      case 'user-draft':
        if(!exact(f,[...base,'text'])||turn!==this.#state.turn||turn===0||this.#state.phase!=='listening'||this.#state.userDraft||!safeText(f.text))throw Error();
        this.#state.userDraft=f.text;break;
      case 'assistant-text':
        if(!exact(f,[...base,'text','delivery'])||f.delivery!=='unverified'||turn!==this.#state.turn||!['thinking','speaking','draining'].includes(this.#state.phase)||this.#state.replyText||!safeText(f.text))throw Error();
        this.#state.replyText=f.text;this.#state.replyTextDelivery='unverified';break;
      case 'audio':{
        // This fixture can only carry explicitly synthetic silence. Host chunks are bounded
        // and scope, generation, turn & sequence checked before scheduling any Web Audio.
        if(!exact(f,[...base,'pcm'])||turn!==this.#state.turn||this.#state.phase!=='speaking'||!this.#replyId||
          !Array.isArray(f.pcm)||!f.pcm.length||f.pcm.length>STREAM_PACKET_BYTES||f.pcm.length%2||!f.pcm.every(b=>b===0)||
          this.#wireBytes+f.pcm.length>MAX_OUTPUT)throw Error();
        const pcm=Uint8Array.from(f.pcm);if(!boundedPcm(pcm))throw Error();
        try{this.#player.enqueue(this.#replyId,pcm,MAX_BUFFER);this.#wireBytes+=pcm.length;this.#replyBytes+=pcm.length;this.#state.replyPackets++;}
        finally{pcm.fill(0);}
        break;
      }
      case 'interrupt':
        if(!exact(f,[...base,'requireFreshSource'])||f.requireFreshSource!==true||turn!==this.#state.turn||
          !['thinking','speaking','draining'].includes(this.#state.phase))throw Error();
        this.#end('interrupted','fresh-source-required');return;
      default:throw Error();
    }
    this.#last=Date.now();this.#publish();
  }
  #drained(id:string){
    if(!this.#guard()||id!==this.#replyId||this.#state.phase!=='draining'||this.#drainSent||this.#player.snapshot().bufferedMs!==0)return;
    this.#drainSent=true;
    if(this.#send({type:'playback-drained',turn:this.#state.turn}))this.#publish();
    // Remain draining until the exact host's later listening status.
  }
  #end(phase:'closed'|'error'|'interrupted',reason:string){
    if(terminal(this.#state.phase))return;
    this.#state.phase=phase;this.#state.reason=reason;this.#state.freshSourceRequired=true;this.#state.muted=true;
    this.#state.userDraft=undefined;this.#state.replyText=undefined;this.#state.replyTextDelivery=undefined;this.#replyId=undefined;
    clearInterval(this.#timer);
    // Stop every local scheduled/audible node before a transport close or observer.
    try{this.#player.stop();}catch{}this.#abort.abort();try{this.#player.close();}catch{}
    try{this.#ws?.close(1000,'local synthetic call ended');}catch{}
    this.#publish();
  }
}
