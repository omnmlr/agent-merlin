import { BrowserMicSource } from "./capture.ts";
import type { RecordingSource,CaptureRun,CaptureProgress } from "./capture.ts";
import { encodeRecording,metadata,VoiceRuntimeError,normalizeCaptureLimits,DEFAULT_CAPTURE_LIMITS } from "./wav.ts";
import type { EncodedRecording,MonoRecording,VoiceCaptureLimits } from "./wav.ts";
import { assertProjectId,parseCapture,parseConsent,parseTranscript,parseOperation,parseRevoke,VoiceHostError } from "./host.ts";
import type { VoiceHost,TakeRef,CaptureReceipt,ConsentReceipt,VoiceTranscript,VoiceOperation,SponsorMode } from "./host.ts";
export type VoicePhase="idle"|"requesting-permission"|"recording"|"stopping"|"encoding"|"preview"|"approved"|
  "registering"|"granting"|"transcribing"|"transcript-ready"|"rejected"|"uncertain"|"reconciling"|"complete-no-transcript"|
  "revoking"|"revoked"|"cancelled"|"permission-denied"|"unavailable"|"error";
export interface VoiceSnapshot {
  projectId:string;
  phase:VoicePhase;
  captureOrigin:"browser-microphone"|"injected-source";
  progress:CaptureProgress;
  limits:Readonly<VoiceCaptureLimits>;
  take?:TakeRef;
  consentId?:string;
  consentExpiresAt?:string;
  requestId?:string;
  providerDispatched:boolean;
  errorCode?:string;
  uncertainAt?:VoicePhase;
  operation?:VoiceOperation;
  /** Never broadcast to shared events/storage. Only the authorized local UI. */
  transcript?:VoiceTranscript;
}
export interface VoiceConfirmation {
  utteranceId:string;sha256:string;
  selfRecorded:true;singleSpeaker:true;purpose:"deepgram-transcription";
}
export interface VoiceSessionOptions {
  host:VoiceHost;
  /** UI role assertion for usability only; Core enforces actual ownership on every call. */
  canApprove:()=>boolean;
  /** Optional tighter operator limits from explicit Core capability discovery. */
  limits?:Readonly<VoiceCaptureLimits>;
  expectedMode?:SponsorMode;
  source?:RecordingSource;
  onState?:(snapshot:VoiceSnapshot)=>void;
}
const inCapture=new Set<VoicePhase>(["requesting-permission","recording","stopping","encoding"]);
const inSend=new Set<VoicePhase>(["registering","granting","transcribing"]);
const remotePhase=new Set<VoicePhase>(["registering","granting","transcribing","reconciling","revoking"]);
const zero:CaptureProgress={durationMs:0,peak:0,clippingRatio:0};
function refused(code:string,message:string):never{throw new VoiceRuntimeError(code,message);}
const errorCode=(error:unknown):string=>error instanceof VoiceRuntimeError?error.code:"capture-unavailable";
const uuid=():string=>{
  if(!globalThis.crypto?.randomUUID)return refused("secure-context-required","Secure browser context is required.");
  return globalThis.crypto.randomUUID();
};
/** Private, per-project, in-memory controller. No persistent audio or tokens,
 * no auto microphone activation, provider submission, retry, or prompt dispatch. */
export class VoiceSession {
  readonly #host:VoiceHost;
  readonly #mayApprove:()=>boolean;
  readonly #source:RecordingSource;
  readonly #projectId:string;
  readonly #origin:VoiceSnapshot["captureOrigin"];
  readonly #limits:Readonly<VoiceCaptureLimits>;
  readonly #expectedMode?:SponsorMode;
  readonly #listeners=new Set<(s:VoiceSnapshot)=>void>();
  #state:VoiceSnapshot;
  #run:CaptureRun|undefined;
  #controller:AbortController|undefined;
  #generation=0;
  #disposed=false;
  #recording:EncodedRecording|undefined;
  #receipt:CaptureReceipt|undefined;
  #grant:ConsentReceipt|undefined;
  #approvalDigest:string|undefined;
  #previewUrl:string|undefined;
  #remoteAttempted=false;
  #revocationAttempted=false;
  constructor(options:VoiceSessionOptions){
    this.#host=options.host;this.#projectId=assertProjectId(options.host.projectId);
    this.#mayApprove=options.canApprove;this.#source=options.source??new BrowserMicSource();
    this.#origin=options.source?"injected-source":"browser-microphone";
    this.#limits=normalizeCaptureLimits(options.limits??DEFAULT_CAPTURE_LIMITS);
    this.#expectedMode=options.expectedMode;
    this.#state=this.#blank();
    if(options.onState)this.#listeners.add(options.onState);
  }
  #blank():VoiceSnapshot{return {projectId:this.#projectId,phase:"idle",captureOrigin:this.#origin,progress:{...zero},limits:{...this.#limits},providerDispatched:false};}
  #ready():void{if(this.#disposed)refused("disposed","This voice session was closed.");}
  #owner():void{
    let ok=false;try{ok=this.#mayApprove()===true;}catch{}
    if(!ok)refused("owner-required","Only the verified project owner may approve a voice upload.");
  }
  #active(generation:number){return !this.#disposed&&generation===this.#generation;}
  #update(patch:Partial<VoiceSnapshot>):void{
    this.#state={...this.#state,...patch};
    for(const handler of this.#listeners){try{handler(this.snapshot());}catch{/* UI cannot alter lifecycle */}}
  }
  snapshot():VoiceSnapshot{return structuredClone(this.#state);}
  subscribe(listener:(snapshot:VoiceSnapshot)=>void):()=>void{
    this.#ready();this.#listeners.add(listener);
    try{listener(this.snapshot());}catch{}
    return ()=>{this.#listeners.delete(listener);};
  }
  #releaseAudio(){
    if(this.#previewUrl){URL.revokeObjectURL(this.#previewUrl);this.#previewUrl=undefined;}
    if(this.#recording){this.#recording.bytes.fill(0);this.#recording=undefined;}
    this.#approvalDigest=undefined;
  }
  #captureFailure(error:unknown,generation:number):void{
    if(!this.#active(generation))return;
    const code=errorCode(error);
    this.#controller?.abort();this.#run?.cancel();this.#run=undefined;this.#controller=undefined;this.#releaseAudio();
    const phase=code==="permission-denied"?"permission-denied":code==="cancelled"?"cancelled":
      ["capture-unavailable","no-microphone","microphone-unavailable","microphone-lost","secure-context-required"].includes(code)?"unavailable":"error";
    this.#update({phase,errorCode:code});
  }
  async start():Promise<void>{
    this.#ready();
    if(this.#state.phase!=="idle")refused("invalid-state","Discard the previous take before recording another.");
    const generation=++this.#generation,controller=new AbortController();
    this.#controller=controller;this.#state=this.#blank();
    this.#update({phase:"requesting-permission"});
    try{
      if(!this.#active(generation))return;
      const run=await this.#source.begin(controller.signal,progress=>{
        if(!this.#active(generation)||!inCapture.has(this.#state.phase))return;
        const {durationMs,peak,clippingRatio}=progress;
        if(Number.isFinite(durationMs)&&Number.isFinite(peak)&&Number.isFinite(clippingRatio))
          this.#update({progress:{durationMs:Math.max(0,Math.min(this.#limits.maxDurationMs,durationMs)),peak:Math.max(0,Math.min(1,peak)),clippingRatio:Math.max(0,Math.min(1,clippingRatio))}});
      },this.#limits);
      if(!this.#active(generation)){void run.result.catch(()=>{});run.cancel();return;}
      this.#run=run;this.#update({phase:"recording"});
      void run.result.then(raw=>this.#finalize(raw,generation),error=>this.#captureFailure(error,generation));
    }catch(error){this.#captureFailure(error,generation);}
  }
  stop():void{
    this.#ready();
    const run=this.#run,generation=this.#generation;
    if(this.#state.phase!=="recording"||!run)refused("invalid-state","No active microphone recording to stop.");
    this.#update({phase:"stopping"});
    try{if(this.#active(generation))run.stop();}catch(error){this.#captureFailure(error,generation);}
  }
  async #finalize(raw:MonoRecording,generation:number):Promise<void>{
    if(!this.#active(generation)){raw.samples.fill(0);return;}
    this.#run=undefined;this.#controller=undefined;this.#update({phase:"encoding"});
    try{
      if(!this.#active(generation))return;
      const recording=await encodeRecording(raw);
      if(!this.#active(generation)){recording.bytes.fill(0);return;}
      if(recording.byteLength>this.#limits.maxBytes||recording.durationMs>this.#limits.maxDurationMs){
        recording.bytes.fill(0);throw new VoiceRuntimeError("capture-limit","Recording exceeded configured Core capture limits.");
      }
      const take:TakeRef={...metadata(recording),utteranceId:uuid(),revision:1};
      this.#recording=recording;
      this.#update({phase:"preview",take,progress:{durationMs:take.durationMs,peak:take.peak,clippingRatio:take.clippingRatio}});
    }catch(error){this.#captureFailure(error,generation);}
    finally{raw.samples.fill(0);}
  }
  /** A private local audio source for a UI's user-triggered Play control.
   * Blob URL is revoked on cancel/discard/dispose. No automatic playback. */
  previewUrl():string{
    this.#ready();
    const recording=this.#recording;
    if(!recording||!this.#state.take)refused("invalid-state","There is no local take to preview.");
    if(!this.#previewUrl)this.#previewUrl=URL.createObjectURL(new Blob([new Uint8Array(recording.bytes)],{type:recording.mimeType}));
    return this.#previewUrl;
  }
  /** A separate, explicit human decision. Confirming does not send anything. */
  confirm(input:Readonly<VoiceConfirmation>):void{
    this.#ready();this.#owner();
    const take=this.#state.take;
    if(this.#state.phase!=="preview"||!take||!this.#recording||input?.utteranceId!==take.utteranceId||input.sha256!==take.sha256||
       input.selfRecorded!==true||input.singleSpeaker!==true||input.purpose!=="deepgram-transcription")
      refused("confirmation-mismatch","Confirm this exact reviewed recording of yourself, containing no other speaker, before upload.");
    this.#approvalDigest=take.sha256;this.#update({phase:"approved"});
  }
  /** Explicit submit only; one sequence per take. A failed or cancelled send
   * never resets to approved and never automatically repeats provider work. */
  async submit():Promise<VoiceSnapshot>{
    this.#ready();this.#owner();
    const take=this.#state.take,recording=this.#recording;
    if(this.#state.phase!=="approved"||!take||!recording||this.#approvalDigest!==take.sha256||this.#remoteAttempted)
      refused("invalid-state","A fresh explicitly approved take is required.");
    const ref=Object.freeze({...take});
    const requestId=uuid(),generation=++this.#generation,controller=new AbortController();
    const signal=controller.signal;
    this.#controller=controller;this.#remoteAttempted=true;
    this.#update({phase:"registering",requestId,errorCode:undefined});
    let phase:VoicePhase="registering";
    try{
      if(!this.#active(generation))return this.snapshot();
      this.#owner();
      if(!this.#active(generation))return this.snapshot();
      const registered=await this.#host.register(ref,new Uint8Array(recording.bytes),signal);
      if(!this.#active(generation))return this.snapshot();
      this.#receipt=parseCapture(registered,ref);
      const receipt=this.#receipt;
      phase="granting";this.#update({phase,consentId:receipt.consentId});
      if(!this.#active(generation))return this.snapshot();
      this.#owner();
      if(!this.#active(generation))return this.snapshot();
      const grant=await this.#host.grant(Object.freeze({...receipt}),signal);
      if(!this.#active(generation))return this.snapshot();
      this.#grant=parseConsent(grant,receipt);
      this.#update({consentExpiresAt:this.#grant.expiresAt});
      if(!this.#active(generation))return this.snapshot();
      // Core remains authoritative for expiry; refuse known past expiry locally.
      if(Date.parse(this.#grant.expiresAt)<=Date.now())throw new VoiceRuntimeError("consent-expired","Consent expired before transcription.");
      this.#owner();
      if(!this.#active(generation))return this.snapshot();
      phase="transcribing";this.#update({phase,providerDispatched:true});
      if(!this.#active(generation))return this.snapshot();
      const response=await this.#host.transcribe(ref,new Uint8Array(recording.bytes),requestId,signal);
      if(!this.#active(generation))return this.snapshot();
      const transcript=parseTranscript(response,this.#projectId,ref,receipt,requestId);
      if(this.#expectedMode!==undefined&&transcript.sourceMode!==this.#expectedMode)throw new VoiceHostError("mode-mismatch");
      this.#controller=undefined;
      this.#update({phase:"transcript-ready",transcript});
    }catch(error){
      if(this.#active(generation)){
        this.#controller=undefined;
        // Once transcription was dispatched even a denial may follow actual
        // provider consumption, e.g. revoked consent during the response.
        // Do not present a transport/admission failure as a safe retry.
        const knownReject=phase!=="transcribing"&&
          ((error instanceof VoiceHostError&&error.outcome==="rejected")||
            (error instanceof VoiceRuntimeError&&["owner-required","consent-expired"].includes(error.code)));
        this.#update({phase:knownReject?"rejected":"uncertain",errorCode:errorCode(error),
          ...(knownReject?{}:{uncertainAt:phase})});
      }
    }
    return this.snapshot();
  }
  /** Aborting the browser request does not prove Core/provider stopped. */
  cancel():void{
    this.#ready();
    const phase=this.#state.phase;
    if(inCapture.has(phase)){
      ++this.#generation;this.#controller?.abort();this.#run?.cancel();this.#run=undefined;this.#controller=undefined;
      this.#releaseAudio();this.#update({phase:"cancelled",errorCode:"cancelled",take:undefined});return;
    }
    if(remotePhase.has(phase)){
      ++this.#generation;this.#controller?.abort();this.#controller=undefined;
      this.#update({phase:"uncertain",uncertainAt:phase,errorCode:"cancelled"});return;
    }
    if(phase==="preview"||phase==="approved"){
      this.#releaseAudio();this.#update({phase:"cancelled",take:undefined,errorCode:"cancelled"});return;
    }
    refused("invalid-state","No pending capture or upload to cancel.");
  }
  /** Explicit reconciliation only. Core returns evidence, not lost private
   * transcript text; even confirmed completion must not fabricate a transcript. */
  async reconcile():Promise<VoiceSnapshot>{
    this.#ready();this.#owner();
    const {phase,take,requestId,providerDispatched}=this.#state;
    if(phase!=="uncertain"||!take||!requestId||!providerDispatched)refused("invalid-state","No uncertain submitted transcription to reconcile.");
    const signal=new AbortController(),generation=++this.#generation;this.#controller=signal;
    this.#update({phase:"reconciling"});
    try{
      if(!this.#active(generation))return this.snapshot();
      const raw=await this.#host.operation(requestId,signal.signal);
      if(this.#active(generation)){
        const operation=parseOperation(raw,this.#projectId,take,requestId);
        if(this.#expectedMode!==undefined&&operation.mode!==this.#expectedMode)throw new VoiceHostError("mode-mismatch");
        this.#controller=undefined;
        this.#update({phase:operation.status==="complete"?"complete-no-transcript":"uncertain",operation,errorCode:undefined});
      }
    }catch(error){
      if(this.#active(generation)){this.#controller=undefined;this.#update({phase:"uncertain",errorCode:errorCode(error)});}
    }
    return this.snapshot();
  }
  /** Opt-in revocation of a known exact Core consent. No repeat on ambiguity. */
  async revoke():Promise<VoiceSnapshot>{
    this.#ready();this.#owner();
    if(inSend.has(this.#state.phase))this.cancel();
    if(this.#state.phase==="reconciling")this.cancel();
    const receipt=this.#receipt;
    if(!receipt||this.#revocationAttempted||!this.#remoteAttempted||this.#state.phase==="revoked")
      refused("invalid-state","No unreconciled known consent to revoke.");
    const generation=++this.#generation,controller=new AbortController();this.#controller=controller;
    this.#revocationAttempted=true;
    this.#update({phase:"revoking",transcript:undefined});
    try{
      if(!this.#active(generation))return this.snapshot();
      parseRevoke(await this.#host.revoke(receipt.consentId,controller.signal));
      if(this.#active(generation)){
        this.#controller=undefined;this.#releaseAudio();this.#update({phase:"revoked",errorCode:undefined,consentExpiresAt:undefined});
      }
    }catch(error){
      if(this.#active(generation)){this.#controller=undefined;this.#update({phase:"uncertain",uncertainAt:"revoking",errorCode:errorCode(error)});}
    }
    return this.snapshot();
  }
  /** Only local cleanup. Existing remote consent/operation is not deleted.
   * Caller must explicitly acknowledge any attempted remote action. */
  discard(options:{acknowledgeRemoteState?:boolean}={}):void{
    this.#ready();
    if(inCapture.has(this.#state.phase)||remotePhase.has(this.#state.phase))refused("invalid-state","Stop or cancel pending work first.");
    if(this.#remoteAttempted&&options.acknowledgeRemoteState!==true)refused("remote-state-exists","Discard removes local bytes only; explicitly acknowledge any existing Core consent or operation.");
    ++this.#generation;this.#releaseAudio();this.#receipt=undefined;this.#grant=undefined;
    this.#remoteAttempted=false;this.#revocationAttempted=false;
    this.#state=this.#blank();this.#update({});
  }
  dispose():void{
    if(this.#disposed)return;
    this.#disposed=true;++this.#generation;this.#controller?.abort();this.#run?.cancel();this.#releaseAudio();
    this.#run=undefined;this.#controller=undefined;this.#listeners.clear();
    if(remotePhase.has(this.#state.phase))this.#state={...this.#state,phase:"uncertain",uncertainAt:this.#state.phase,errorCode:"closed",transcript:undefined};
    else if(this.#remoteAttempted)this.#state={...this.#state,transcript:undefined,...(this.#state.phase==="transcript-ready"?{phase:"complete-no-transcript" as const}:{})};
    else this.#state={...this.#blank(),phase:"cancelled"};
  }
}
