import { VoiceHostError,parseRevoke } from './host.ts';
import type { ConsentReceipt,SponsorMode } from './host.ts';
import { VoiceRuntimeError } from './wav.ts';
import { DEFAULT_REPLY_LIMITS,makeReplyDraft,normalizeReplyLimits,parseReplyAudio,parseReplyConsent,parseReplyOperation,parseReplyReceipt,validReplyId } from './reply-contract.ts';
import type { ReplyAudioMeta,ReplyConfirmation,ReplyDraft,ReplyEvidence,ReplyHost,ReplyLimits,ReplyOperation,ReplyReceipt,ReplyScope } from './reply-contract.ts';
import { BrowserReplyPlayback } from './reply-playback.ts';
import type { ReplyPlayback } from './reply-playback.ts';

export type ReplyPhase='idle'|'preparing'|'review'|'approved'|'registering'|'granting'|'speaking'|'audio-ready'|'playing'|'rejected'|'uncertain'|'reconciling'|'complete-no-audio'|'revoking'|'revoked'|'revoke-unknown'|'expired'|'cancelled'|'scope-lost'|'disposed';
export interface ReplySnapshot {
  scope:Readonly<ReplyScope>;mode:SponsorMode;phase:ReplyPhase;limits:Readonly<ReplyLimits>;
  /** Private owner-local text only. Never send snapshots to analytics/shared state. */
  draft?:Readonly<ReplyDraft>;consentId?:string;consentExpiresAt?:string;requestId?:string;
  /** Means request was dispatched, NOT confirmed provider execution. */
  providerDispatched:boolean;uncertainAt?:ReplyPhase;errorCode?:string;operation?:Readonly<ReplyOperation>;
  audio?:Readonly<ReplyAudioMeta>;evidence?:Readonly<ReplyEvidence>;revocation:'none'|'revoked'|'unknown';
}
export interface ReplySessionOptions {
  host:ReplyHost;scope:Readonly<ReplyScope>;mode:SponsorMode;
  /** UI guard, not authorization. Must verify the exact active owner, tenant,
   * project and source mode. Call refreshAuthority/dispose on role/scope change. */
  isCurrentOwner:(scope:Readonly<ReplyScope>,mode:SponsorMode)=>boolean;
  limits?:Readonly<ReplyLimits>;playback?:ReplyPlayback;onState?:(snapshot:ReplySnapshot)=>void;
}
const fault=(code:string,message:string):never=>{throw new VoiceRuntimeError(code,message);};
const inSubmit=(phase:ReplyPhase)=>phase==='registering'||phase==='granting'||phase==='speaking';
const errCode=(error:unknown)=>error instanceof VoiceRuntimeError?error.code:'reply-unconfirmed';

/** One immutable remote attempt per session. Edit locally before submit; once a
 * remote mutation begins it cannot be restarted. Reconciliation is read-only. */
export class ReplySession{
  readonly #host:ReplyHost;readonly #scope:Readonly<ReplyScope>;readonly #mode:SponsorMode;
  readonly #owner:ReplySessionOptions['isCurrentOwner'];readonly #limits:Readonly<ReplyLimits>;
  readonly #player:ReplyPlayback;readonly #onState?:ReplySessionOptions['onState'];
  #phase:ReplyPhase='idle';#draft?:Readonly<ReplyDraft>;#receipt?:Readonly<ReplyReceipt>;#grant?:Readonly<ConsentReceipt>;
  #requestId?:string;#dispatched=false;#uncertainAt?:ReplyPhase;#error?:string;
  #operation?:Readonly<ReplyOperation>;#audio?:Readonly<ReplyAudioMeta>;#evidence?:Readonly<ReplyEvidence>;#bytes?:Uint8Array;
  #revocation:ReplySnapshot['revocation']='none';#generation=0;#abort?:AbortController;
  #playGen=0;#expiryTimer?:ReturnType<typeof setTimeout>;#scopeTimer?:ReturnType<typeof setInterval>;
  constructor(options:ReplySessionOptions){
    const s=options.scope;
    if(!s||!validReplyId(s.projectId)||!validReplyId(s.tenantId)||!validReplyId(s.actorId)||options.host.projectId!==s.projectId||
      (options.mode!=='fixture'&&options.mode!=='live')||typeof options.isCurrentOwner!=='function')
      fault('invalid-reply-scope','An exact owner/project/tenant and mode are required.');
    this.#scope=Object.freeze({projectId:s.projectId,tenantId:s.tenantId,actorId:s.actorId});this.#host=options.host;this.#mode=options.mode;this.#owner=options.isCurrentOwner;
    this.#limits=normalizeReplyLimits(options.limits??DEFAULT_REPLY_LIMITS);this.#player=options.playback??new BrowserReplyPlayback();this.#onState=options.onState;
  }
  snapshot():ReplySnapshot{
    return {scope:this.#scope,mode:this.#mode,phase:this.#phase,limits:this.#limits,draft:this.#draft,
      consentId:this.#receipt?.consentId,consentExpiresAt:this.#grant?.expiresAt,requestId:this.#requestId,
      providerDispatched:this.#dispatched,uncertainAt:this.#uncertainAt,errorCode:this.#error,operation:this.#operation,
      audio:this.#audio,evidence:this.#evidence,revocation:this.#revocation};
  }
  #emit(){try{this.#onState?.(this.snapshot());}catch{/* UI observer cannot change authority or outcomes. */}}
  #set(phase:ReplyPhase,error?:string){this.#phase=phase;this.#error=error;this.#emit();}
  #authorized():boolean{try{return this.#host.projectId===this.#scope.projectId&&this.#owner(this.#scope,this.#mode)===true;}catch{return false;}}
  #stopSound(){
    ++this.#playGen;try{this.#player.stop();}catch{/* local player failure cannot grant authority */}
    if(this.#scopeTimer!==undefined)clearInterval(this.#scopeTimer);this.#scopeTimer=undefined;
  }
  #dropAudio(){
    this.#stopSound();this.#bytes?.fill(0);this.#bytes=undefined;this.#audio=undefined;
    if(this.#expiryTimer!==undefined)clearTimeout(this.#expiryTimer);this.#expiryTimer=undefined;
  }
  #abortCurrent(){++this.#generation;this.#abort?.abort();this.#abort=undefined;}
  #forgetPrivate(){this.#dropAudio();this.#draft=undefined;this.#receipt=undefined;this.#grant=undefined;this.#evidence=undefined;this.#operation=undefined;this.#requestId=undefined;}
  refreshAuthority():boolean{
    if(this.#phase==='disposed'||this.#phase==='scope-lost')return false;
    if(!this.#authorized()){
      if(inSubmit(this.#phase)||this.#phase==='revoking')this.#uncertainAt=this.#phase;
      this.#abortCurrent();this.#forgetPrivate();this.#set('scope-lost','owner-scope-changed');return false;
    }
    if(this.#grant&&Date.parse(this.#grant.expiresAt)<=Date.now()&&(this.#phase==='audio-ready'||this.#phase==='playing')){
      this.#dropAudio();this.#set('expired','consent-expired');
    }
    return true;
  }
  #requireOwner(){if(!this.refreshAuthority())fault('owner-scope-changed','Current owner scope is required.');}
  #begin():{generation:number;signal:AbortSignal}{
    this.#abortCurrent();this.#abort=new AbortController();return {generation:this.#generation,signal:this.#abort.signal};
  }
  #current(generation:number){return generation===this.#generation&&this.refreshAuthority()&&generation===this.#generation;}
  #checkGrant(){
    if(!this.#grant||Date.parse(this.#grant.expiresAt)<=Date.now())fault('consent-expired','Exact reply consent expired.');
  }
  #armExpiry(){
    if(this.#expiryTimer!==undefined)clearTimeout(this.#expiryTimer);
    const remaining=Date.parse(this.#grant!.expiresAt)-Date.now();
    this.#expiryTimer=setTimeout(()=>{this.#expiryTimer=undefined;this.refreshAuthority();},Math.max(0,remaining));
    // Keep a browser timer without holding a Node test process alive.
    (this.#expiryTimer as unknown as {unref?:()=>void})?.unref?.();
  }
  async review(text:string):Promise<Readonly<ReplyDraft>>{
    this.#requireOwner();
    if(!['idle','preparing','review','approved'].includes(this.#phase))return fault('reply-attempt-closed','Create a new separately reviewed reply; this attempt cannot be repeated.');
    const {generation}=this.#begin();this.#draft=undefined;this.#set('preparing');
    try{
      const draft=await makeReplyDraft(text,this.#limits);
      if(!this.#current(generation))return fault('reply-stale','Local review was superseded.');
      this.#draft=draft;this.#set('review');return draft;
    }catch(error){if(this.#current(generation))this.#set('idle',errCode(error));throw error;}
  }
  confirm(c:Readonly<ReplyConfirmation>):void{
    this.#requireOwner();const d=this.#draft,s=this.#scope;
    if(this.#phase!=='review'||!d||!c||c.projectId!==s.projectId||c.tenantId!==s.tenantId||c.actorId!==s.actorId||c.mode!==this.#mode||
      c.replyId!==d.replyId||c.revision!==d.revision||c.text!==d.text||c.sha256!==d.sha256||c.purpose!=='buffered-speech-reply'||c.approvedExactText!==true||c.sendForSynthesis!==true)
      fault('reply-confirmation-required','Confirm this exact displayed text and its send-for-synthesis consent.');
    this.#set('approved');
  }
  async submit():Promise<void>{
    this.#requireOwner();const draft=this.#draft;
    if(this.#phase!=='approved'||!draft)return fault('reply-confirmation-required','Review and explicitly confirm exact reply text before sending.');
    const {generation,signal}=this.#begin();
    let stage:ReplyPhase='registering';
    try{
      this.#set(stage);
      if(!this.#current(generation))return;
      const raw=await this.#host.approveReply(draft,signal);
      if(!this.#current(generation))return;
      this.#receipt=parseReplyReceipt(raw,draft);stage='granting';this.#set(stage);
      if(!this.#current(generation))return;
      const consent=await this.#host.grantReply(this.#receipt,signal);
      if(!this.#current(generation))return;
      this.#grant=parseReplyConsent(consent,this.#receipt,Date.now());this.#checkGrant();
      this.#requestId=globalThis.crypto.randomUUID();stage='speaking';this.#set(stage);
      if(!this.#current(generation))return;
      this.#checkGrant();this.#dispatched=true;
      const pending=this.#host.speakReply(draft,this.#requestId,signal);this.#emit();
      const response=await pending;
      if(!this.#current(generation))return;
      const output=await parseReplyAudio(response,this.#scope,draft,this.#receipt,this.#requestId,this.#mode,this.#limits);
      if(!this.#current(generation)){output.bytes.fill(0);return;}
      if(Date.parse(this.#grant.expiresAt)<=Date.now()){
        output.bytes.fill(0);this.#evidence=output.evidence;this.#operation=Object.freeze({requestId:this.#requestId,status:'complete',mode:this.#mode,evidence:output.evidence});
        this.#set('expired','consent-expired');return;
      }
      this.#audio=output.audio;this.#bytes=output.bytes;this.#evidence=output.evidence;
      this.#operation=Object.freeze({requestId:this.#requestId,status:'complete',mode:this.#mode,evidence:output.evidence});
      this.#armExpiry();this.#set('audio-ready');
    }catch(error){
      if(!this.#current(generation))return;
      this.#dropAudio();this.#uncertainAt=stage;
      // Even a downstream 4xx cannot prove no provider execution once speech
      // was dispatched; Core can reject delivery after the work has occurred.
      const definite=!this.#dispatched&&error instanceof VoiceHostError&&error.outcome==='rejected';
      this.#set(definite?'rejected':'uncertain',errCode(error));
    }
  }
  async reconcile():Promise<void>{
    this.#requireOwner();const d=this.#draft,r=this.#receipt,requestId=this.#requestId;
    if(!d||!r||!this.#dispatched||!requestId||!['uncertain','revoke-unknown','revoked','complete-no-audio'].includes(this.#phase))
      return fault('reply-reconcile-unavailable','No uncertain exact speech request is available for read-only reconciliation.');
    const {generation,signal}=this.#begin(),previous=this.#phase;
    this.#set('reconciling');
    try{
      if(!this.#current(generation))return;
      const response=await this.#host.operation(requestId,signal);
      if(!this.#current(generation))return;
      this.#operation=parseReplyOperation(response,this.#scope,d,r,requestId,this.#mode,this.#limits);
      if(this.#operation.status==='complete')this.#evidence=this.#operation.evidence??undefined;
      // Receipt lookup never returns the original private audio bytes.
      this.#set(this.#revocation==='revoked'?'revoked':this.#revocation==='unknown'?'revoke-unknown':
        this.#operation.status==='complete'?'complete-no-audio':'uncertain');
    }catch(error){
      if(this.#current(generation))this.#set(previous==='revoked'||previous==='revoke-unknown'?previous:'uncertain',errCode(error));
    }
  }
  async play():Promise<void>{
    this.#requireOwner();
    if(this.#phase!=='audio-ready'||!this.#bytes||this.#revocation!=='none')return fault('reply-audio-unavailable','No validated current reply is available for explicit playback.');
    this.#checkGrant();const generation=++this.#playGen;
    const done=(error?:string)=>{if(generation!==this.#playGen||this.#phase!=='playing')return;this.#stopSound();if(this.refreshAuthority()&&this.#phase==='playing')this.#set('audio-ready',error);};
    this.#set('playing');
    if(generation!==this.#playGen||!this.refreshAuthority()||this.snapshot().phase!=='playing'||!this.#bytes)return;
    this.#scopeTimer=setInterval(()=>this.refreshAuthority(),200);
    (this.#scopeTimer as unknown as {unref?:()=>void})?.unref?.();
    try{await this.#player.play(this.#bytes,()=>done(),()=>done('playback-error'));}
    catch(error){done(errCode(error));}
  }
  stopPlayback():void{
    if(this.#phase!=='playing')return;
    this.#stopSound();if(this.refreshAuthority()&&this.#phase==='playing')this.#set('audio-ready');
  }
  cancel():void{
    if(this.#phase==='disposed'||this.#phase==='scope-lost'||this.#phase==='revoked'||this.#phase==='revoking')return;
    if(this.#phase==='uncertain'||this.#phase==='revoke-unknown')return;
    const was=this.#phase;this.#abortCurrent();this.#dropAudio();
    if(inSubmit(was)||was==='reconciling'){this.#uncertainAt=was;this.#set(this.#revocation==='revoked'?'revoked':this.#revocation==='unknown'?'revoke-unknown':'uncertain','cancelled-locally');}
    else if(this.#operation?.status==='complete')this.#set('complete-no-audio','cancelled-locally');
    else {if(!this.#receipt)this.#draft=undefined;this.#set('cancelled');}
  }
  async revoke():Promise<void>{
    this.#requireOwner();const r=this.#receipt;
    if(!r||this.#revocation==='revoked'||this.#phase==='revoking')return fault('reply-consent-unavailable','No known current reply consent is available for revocation.');
    if(inSubmit(this.#phase))this.#uncertainAt=this.#phase;
    const {generation,signal}=this.#begin();this.#dropAudio();this.#set('revoking');
    try{
      if(!this.#current(generation))return;
      parseRevoke(await this.#host.revoke(r.consentId,signal));
      if(!this.#current(generation))return;
      this.#revocation='revoked';this.#set('revoked');
    }catch(error){if(this.#current(generation)){this.#revocation='unknown';this.#set('revoke-unknown',errCode(error));}}
  }
  dispose():void{
    if(this.#phase==='disposed')return;
    this.#abortCurrent();this.#forgetPrivate();this.#set('disposed');
  }
}
