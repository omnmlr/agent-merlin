import { createHash, randomUUID } from 'node:crypto';
import type { CanonicalReply, CanonicalUtterance, SpeechConsent, SponsorRecords } from '@merlin/integrations';
import { fail } from './errors.ts';
import type { SponsorBinding } from './sponsor-state.ts';
import { asObject, fingerprint, id, jsonObject, onlyKeys, revision } from './validation.ts';
import { decodeVoiceCapture } from './voice-ingress.ts';
import type { Selection } from './types.ts';

const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
export const CALL_LIMITS=Object.freeze({maxCallMs:60_000,maxCaptureMs:30_000,maxTurnMs:8_000,maxTurns:6,maxReplyChars:360,maxReplyAudioBytes:512*1024});
export type CallHistory=readonly Readonly<{role:'user'|'assistant';content:string}>[];
export interface CallResponder {
  readonly mode:'fixture'|'live';
  respond(input:Readonly<{history:CallHistory;selection:Selection|null}>,signal:AbortSignal):Promise<string>;
}
export interface PreparedCallMedia {
  readonly records:SponsorRecords;
  readonly resourceId:string;
  readonly requestId:string;
  readonly kind:'capture'|'reply';
}
type Binding=Readonly<SponsorBinding>;
export type VoiceCorrectionDraft=Readonly<{draftId:string;turn:number;transcript:string;selection:Selection}>;
type CallState={id:string;binding:Binding;expiresAt:number;turn:number;generation:number;inputMs:number;completedTurn?:number;correction?:VoiceCorrectionDraft;history:{role:'user'|'assistant';content:string}[];running:Map<number,AbortController>;timer?:ReturnType<typeof setTimeout>};
interface Context {
  binding:Binding; mode:'fixture'|'live'; responder:CallResponder; maxAudioBytes:number;maxAudioMs:number;maxChars:number;
  current:()=>Promise<void>;verifySelection:(value:unknown)=>Selection|null;canPreserveSelection:(value:unknown)=>boolean;
}
const same=(a:Binding,b:Binding)=>a.projectId===b.projectId&&a.tenantId===b.tenantId&&a.ownerId===b.ownerId;
const scope=(b:Binding)=>({projectId:b.projectId,tenantId:b.tenantId});
const nonempty=(v:unknown,max:number):v is string=>typeof v==='string'&&v.trim().length>0&&[...v].length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v);

/** Derive exact, ephemeral resource consents from the explicit single-speaker
 * call grant. No unreviewed generic approval and no persisted transcript/text.
 * SponsorWorkflows still checks the exact digests and durable dispatch fence. */
function mediaRecords(b:Binding,expiresAt:number,kind:'capture'|'reply',value:Buffer|string,durationMs=0):PreparedCallMedia {
  const resourceId=randomUUID(),requestId=randomUUID(),consentId=randomUUID(),base=scope(b),digest=sha(value);
  const consent:SpeechConsent={...base,consentId,subjectId:b.ownerId,resourceId,revision:1,sha256:digest,
    purpose:kind==='capture'?'recorded-transcription':'buffered-speech-reply',status:'granted',expiresAt:new Date(expiresAt).toISOString()};
  const capture:CanonicalUtterance|null=kind==='capture'&&Buffer.isBuffer(value)?{...base,utteranceId:resourceId,revision:1,actorId:b.ownerId,sha256:digest,size:value.length,mimeType:'audio/wav',durationMs,participantIds:[b.ownerId],consentIds:[consentId]}:null;
  const reply:CanonicalReply|null=kind==='reply'&&typeof value==='string'?{...base,replyId:resourceId,revision:1,actorId:b.ownerId,approvalId:randomUUID(),status:'approved',text:value,consentId}:null;
  const matches=(s:{projectId:string;tenantId:string})=>s.projectId===b.projectId&&s.tenantId===b.tenantId;
  const records:SponsorRecords={artifact:()=>null,artifactPin:()=>null,insertArtifactPin:()=>false,memory:()=>null,
    utterance:(s,r)=>matches(s)&&r===resourceId?capture:null,reply:(s,r)=>matches(s)&&r===resourceId?reply:null,
    consent:(s,r)=>matches(s)&&r===consentId?consent:null};
  return {resourceId,requestId,kind,records};
}

/** A short, opt-in, conversational call. The Sprite connector is HTTP; the
 * browser sends only completed voice-activity segments, not continuous PCM.
 * Each provider operation is still fenced and charged by SponsorHost. */
export class BufferedCallHost {
  #calls=new Map<string,CallState>();
  #now:()=>number;
  constructor(now=Date.now){this.#now=now;}
  #drop(s:CallState){clearTimeout(s.timer);this.#calls.delete(s.id);s.generation++;for(const c of s.running.values())c.abort();s.history.length=0;s.correction=undefined;}
  close(){for(const s of this.#calls.values())this.#drop(s);}
  #prune(){for(const s of this.#calls.values())if(s.expiresAt<=this.#now())this.#drop(s);}
  start(ctx:Context,raw:unknown){
    this.#prune();const body=asObject(raw);onlyKeys(body,['confirmAudioSend','confirmAutomaticReply','selfRecorded','confirmSelectionContext']);
    if(body.confirmAudioSend!==true||body.confirmAutomaticReply!==true||body.selfRecorded!==true||body.confirmSelectionContext!==true)
      fail(403,'call_consent_required','Choose to share your own speech and selected object context for this call and hear automatic replies.');
    if([...this.#calls.values()].some(s=>same(s.binding,ctx.binding)))fail(409,'call_already_active','End the current call first.');
    if(this.#calls.size>=8)fail(503,'call_capacity','Call capacity reached.');
    const s:CallState={id:randomUUID(),binding:Object.freeze({...ctx.binding}),expiresAt:this.#now()+CALL_LIMITS.maxCallMs,turn:0,generation:0,inputMs:0,history:[],running:new Map()};
    this.#calls.set(s.id,s);
    // Wall deadline clears all transient text and invalidates late provider results.
    s.timer=setTimeout(()=>{if(this.#calls.get(s.id)===s)this.#drop(s);},CALL_LIMITS.maxCallMs);s.timer.unref();
    return {sessionId:s.id,expiresAt:s.expiresAt,mode:ctx.mode,transport:'buffered-http',limits:{...CALL_LIMITS,maxCaptureMs:Math.min(CALL_LIMITS.maxCaptureMs,ctx.maxAudioMs),maxTurnMs:Math.min(CALL_LIMITS.maxTurnMs,ctx.maxAudioMs,Math.floor((ctx.maxAudioBytes-44)/32)),maxReplyChars:Math.min(CALL_LIMITS.maxReplyChars,ctx.maxChars)}};
  }
  #get(ctx:Context,raw:unknown):CallState {
    this.#prune();const s=this.#calls.get(id(raw,'sessionId'));
    if(!s||!same(s.binding,ctx.binding))fail(404,'call_unavailable','No active call for this workspace.');
    return s;
  }
  interrupt(ctx:Context,raw:unknown){
    const b=asObject(raw);onlyKeys(b,['sessionId','turn']);const s=this.#get(ctx,b.sessionId),n=revision(b.turn,'turn');
    if(n>s.turn)fail(409,'call_turn_changed','Call turn changed.');
    if(n===s.turn){s.generation++;s.running.get(n)?.abort();if(s.completedTurn===n&&s.history.at(-1)?.role==='assistant')s.history.pop();if(s.correction?.turn===n)s.correction=undefined;}
    return {sessionId:s.id,turn:n,status:'interrupted'};
  }
  stop(ctx:Context,raw:unknown){
    const b=asObject(raw);onlyKeys(b,['sessionId']);const s=this.#get(ctx,b.sessionId);this.#drop(s);return {sessionId:s.id,status:'closed'};
  }
  preserveCorrection<T>(ctx:Context,raw:unknown,save:(draft:VoiceCorrectionDraft)=>T):T{
    const b=asObject(raw);onlyKeys(b,['sessionId','draftId','confirmSharedRequirement']);
    if(b.confirmSharedRequirement!==true)fail(403,'call_review_required','Choose to save this exact spoken direction to the shared project.');
    const s=this.#get(ctx,b.sessionId),draft=s.correction;
    if(!draft||draft.draftId!==id(b.draftId,'draftId')||draft.turn!==s.turn)fail(409,'call_correction_stale','The spoken direction is no longer current.');
    if(!ctx.canPreserveSelection(draft.selection)||!ctx.verifySelection(draft.selection))fail(409,'call_correction_stale','This focus is not a canonical shared project selection.');
    // No provider call, action or approval. The existing Core reviewed
    // requirement store makes the exact feedback and proposal atomic.
    return save(draft);
  }
  async turn(ctx:Context,raw:unknown,run:(media:PreparedCallMedia,guard:()=>Promise<void>,value:Buffer|string)=>Promise<string|Buffer>){
    const b=asObject(raw);onlyKeys(b,['sessionId','turn','audioBase64','selection']);
    const s=this.#get(ctx,b.sessionId),n=revision(b.turn,'turn');
    if(n!==s.turn+1||n>CALL_LIMITS.maxTurns||s.running.size>=2||s.running.has(s.turn)&&!s.running.get(s.turn)?.signal.aborted)
      fail(409,'call_turn_changed','Wait for, interrupt or end the current turn.');
    const rawSelector=structuredClone(b.selection??null),selection=ctx.verifySelection(rawSelector);
    const selectionHash=selection?fingerprint(jsonObject(selection)):null,canPreserve=!!selection&&ctx.canPreserveSelection(rawSelector);
    const decoded=decodeVoiceCapture(b.audioBase64,ctx.maxAudioBytes,Math.min(CALL_LIMITS.maxTurnMs,ctx.maxAudioMs));
    if(decoded.durationMs>CALL_LIMITS.maxCaptureMs-s.inputMs){decoded.bytes.fill(0);fail(413,'call_input_limit','Call speech limit reached.');}
    // Claim before any await: the same turn can never dispatch twice.
    s.turn=n;s.correction=undefined;s.inputMs+=decoded.durationMs;const generation=++s.generation,controller=new AbortController();s.running.set(n,controller);
    const guard=async()=>{
      await ctx.current();
      if(this.#calls.get(s.id)!==s||s.generation!==generation||controller.signal.aborted||s.expiresAt<=this.#now())
        fail(409,'call_interrupted','Call turn ended.');
      // Revalidate exact canonical selection at every meaningful stage.
      if(selection){
        const current=ctx.verifySelection(rawSelector);
        if(!current||fingerprint(jsonObject(current))!==selectionHash||ctx.canPreserveSelection(rawSelector)!==canPreserve)
          fail(409,'call_focus_stale','The verified selected object or private focus changed.');
      }
    };
    let audio:Buffer|undefined;
    try{
      await guard();
      const captured=mediaRecords(s.binding,s.expiresAt,'capture',decoded.bytes,decoded.durationMs);
      const transcript=await run(captured,guard,decoded.bytes);
      await guard();
      if(typeof transcript==='string'&&!transcript.trim())return {sessionId:s.id,turn:n,status:'no-speech',mode:ctx.mode};
      if(!nonempty(transcript,2000))fail(502,'call_transcript_invalid','Speech service did not return a usable transcription.');
      const history:CallHistory=[...s.history.slice(-8),{role:'user',content:transcript}];
      const reply=await ctx.responder.respond({history,selection},controller.signal);
      await guard();
      if(!nonempty(reply,Math.min(CALL_LIMITS.maxReplyChars,ctx.maxChars)))fail(502,'call_reply_invalid','The model did not return a usable short answer.');
      const spoken=mediaRecords(s.binding,s.expiresAt,'reply',reply);
      const out=await run(spoken,guard,reply);
      if(!Buffer.isBuffer(out))fail(502,'call_audio_invalid','Speech reply was not usable.');
      audio=out;
      await guard();
      if(audio.length>CALL_LIMITS.maxReplyAudioBytes)fail(502,'call_audio_invalid','Speech reply exceeds the call limit.');
      // Only completed turns join private in-memory context. Never auto-execute
      // a model instruction or treat conversation as approval to alter a project.
      // A private-focus reply may quote measured private observations. Never
      // reintroduce it through a later generic history once its handle expires.
      // Only canonical shared or unselected turns enter reusable call history.
      if(!selection||canPreserve){
        s.history=[...history,{role:'assistant' as const,content:reply}].slice(-8);
        s.completedTurn=n;
      }
      if(selection&&canPreserve)s.correction=Object.freeze({draftId:randomUUID(),turn:n,transcript,selection:structuredClone(selection)});
      return {sessionId:s.id,turn:n,status:'reply',mode:ctx.mode,transcript,reply,mimeType:'audio/wav',audioBase64:audio.toString('base64'),...(s.correction?{correction:s.correction}:{})};
    }finally{decoded.bytes.fill(0);audio?.fill(0);s.running.delete(n);}
  }
}
