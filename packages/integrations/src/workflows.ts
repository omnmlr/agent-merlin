/**
 * Trusted host composition of the three sponsor adapters. No provider URL,
 * credential, arbitrary approval, selected folder, or model is accepted from a
 * caller. The host must authenticate the actor, supply current canonical
 * records and persist the journal/immutable pins before enabling live mode.
 */
import {createHash} from 'node:crypto';
import {BoxArchive,BOX_UPLOAD_LIMIT,type BoxArtifact} from './box.ts';
import {PineconeMemory,type MemoryKind} from './pinecone.ts';
import {DeepgramSpeech,DEEPGRAM_AUDIO_LIMIT,type TimedWord} from './deepgram.ts';
import {assertGatewayTransport,type GatewayClient} from './gateway.ts';
import {boundedId,boundedText,invalid,IntegrationError,projectScope,type ProviderOperation,type ProjectScope} from './http.ts';

type Sponsor='box'|'pinecone'|'deepgram';
export type SponsorMode='fixture'|'live';
export type SponsorOperation='archive-artifact'|'retrieve-artifact'|'index-approved-memory'|'search-approved-memory'|'readback-approved-memory'|'transcribe-utterance'|'speak-reply';
export type ApprovalStatus='approved'|'proposed'|'superseded'|'revoked';
export interface SponsorContext extends ProjectScope {actorId:string;requestId:string}
export interface CanonicalArtifact extends ProjectScope {
  artifactId:string;revision:number;approvalId:string;status:ApprovalStatus;
  kind:string;filename:string;mimeType:string;sha256:string;size:number;
}
export interface ArtifactPin extends ProjectScope {
  artifactId:string;revision:number;approvalId:string;pinId:string;sha256:string;size:number;
  /** Private server-side descriptor; NEVER publish this field in an event/UI. */
  privateBox:BoxArtifact;
}
export interface CanonicalMemory extends ProjectScope {
  kind:MemoryKind;sourceId:string;revision:number;approvalId:string;status:ApprovalStatus;title:string;body:string;
}
export interface MemorySourceRef {kind:MemoryKind;sourceId:string;expectedRevision:number}
export interface CanonicalUtterance extends ProjectScope {
  utteranceId:string;revision:number;actorId:string;sha256:string;size:number;mimeType:string;
  /** Host-measured duration, not a value asserted by the browser/model. */
  durationMs:number;participantIds:readonly string[];consentIds:readonly string[];
}
export interface CanonicalReply extends ProjectScope {
  replyId:string;revision:number;actorId:string;approvalId:string;status:ApprovalStatus;text:string;consentId:string;
}
export interface SpeechConsent extends ProjectScope {
  consentId:string;subjectId:string;resourceId:string;revision:number;sha256:string;
  purpose:'recorded-transcription'|'buffered-speech-reply';status:'granted'|'revoked';expiresAt:string;
}
type MaybePromise<T>=T|Promise<T>;
/** Only trusted host implementations may supply these records. Do not bind
 * these methods to request-body data or provider search results. */
export interface SponsorRecords {
  artifact:(scope:Readonly<ProjectScope>,artifactId:string,revision:number)=>MaybePromise<CanonicalArtifact|null>;
  artifactPin:(scope:Readonly<ProjectScope>,artifactId:string,revision:number)=>MaybePromise<ArtifactPin|null>;
  /** Atomic insert-if-absent; never overwrite a pinned revision. */
  insertArtifactPin:(pin:Readonly<ArtifactPin>)=>MaybePromise<boolean>;
  memory:(scope:Readonly<ProjectScope>,kind:MemoryKind,sourceId:string)=>MaybePromise<CanonicalMemory|null>;
  utterance:(scope:Readonly<ProjectScope>,utteranceId:string)=>MaybePromise<CanonicalUtterance|null>;
  reply:(scope:Readonly<ProjectScope>,replyId:string)=>MaybePromise<CanonicalReply|null>;
  consent:(scope:Readonly<ProjectScope>,consentId:string)=>MaybePromise<SpeechConsent|null>;
}
export interface WorkflowAdmission extends SponsorContext {
  operation:SponsorOperation;provider:Sponsor;fingerprint:string;
  /** A side-effecting artifact/audio revision fence. Atomically reserve with request ID. */
  resourceFence?:string;
}
export interface SponsorJournal {
  /** Atomically reserve globally unique (tenantId, projectId, requestId).
   * Also reserve the optional resourceFence for the same project; false on duplicates,
   * even pending or uncertain. Releasing a fence requires explicit host reconciliation. */
  claim:(request:Readonly<WorkflowAdmission>)=>MaybePromise<boolean>;
}
export interface SponsorAuthorization extends WorkflowAdmission {
  stage:'admit'|'provider'|'deliver';resourceIds:readonly string[];providerOperation?:Readonly<ProviderOperation>;
  audioMs?:number;speechChars?:number;
}
export type SponsorPolicy=(operation:Readonly<SponsorAuthorization>)=>MaybePromise<boolean>;
/** Metrics are logical authorized adapter operations (not raw network calls or
 * a monetary estimate). Adapter GETs can retry; provider POSTs never do. */
export interface SponsorLimit {
  maxOperations:number;maxBytes:number;maxRecords:number;maxAudioMs:number;maxSpeechChars:number;
}
export interface SponsorUsage {operations:number;bytes:number;records:number;audioMs:number;speechChars:number}
const zero=():SponsorUsage=>({operations:0,bytes:0,records:0,audioMs:0,speechChars:0});
const limitsKeys=['maxOperations','maxBytes','maxRecords','maxAudioMs','maxSpeechChars'] as const;
const usageKeys=['operations','bytes','records','audioMs','speechChars'] as const;
/** A process-local fail-closed ceiling. Live deployments must additionally
 * enforce a durable expenditure policy and provider billing limits. */
export class SponsorBudget {
  #limits:Readonly<Record<Sponsor,SponsorLimit>>;
  #used:Record<Sponsor,SponsorUsage>={box:zero(),pinecone:zero(),deepgram:zero()};
  constructor(limits:Readonly<Record<Sponsor,SponsorLimit>>) {
    const out={} as Record<Sponsor,SponsorLimit>;
    for(const p of ['box','pinecone','deepgram'] as const){
      const v=limits?.[p];
      if(!v||limitsKeys.some(k=>!Number.isSafeInteger(v[k])||v[k]<0))invalid(p,'Explicit nonnegative sponsor operation limits are required.');
      out[p]=Object.freeze({...v});
    }
    this.#limits=Object.freeze(out);
  }
  usage():Record<Sponsor,SponsorUsage>{return structuredClone(this.#used);}
  /** Synchronous reservation is atomic in this process, including concurrent
   * workflows. Never refund on uncertain provider results. */
  reserve(provider:Sponsor,usage:SponsorUsage):void {
    if(!Object.hasOwn(this.#used,provider)||usageKeys.some(k=>!Number.isSafeInteger(usage[k])||usage[k]<0))invalid(provider,'Invalid sponsor usage reservation.');
    const next={...this.#used[provider]};
    for(let i=0;i<usageKeys.length;i++){
      const k=usageKeys[i]!,limit=limitsKeys[i]!;
      next[k]+=usage[k];
      if(!Number.isSafeInteger(next[k])||next[k]>this.#limits[provider][limit])throw new IntegrationError(provider,'approval_required','Sponsor operation ceiling exhausted; no provider call was made.');
    }
    this.#used[provider]=next;
  }
}
/** Fixture/localhost use only; use an atomic durable database journal for a
 * real application. Live constructor explicitly refuses this journal. */
export class FixtureSponsorJournal implements SponsorJournal {
  #claims=new Set<string>();#fences=new Set<string>();#limit:number;
  constructor(limit=2048){if(!Number.isSafeInteger(limit)||limit<1||limit>100000)invalid('box','Invalid journal capacity.');this.#limit=limit;}
  claim(request:Readonly<WorkflowAdmission>):boolean {
    const key=JSON.stringify([request.tenantId,request.projectId,request.requestId]);
    const fence=request.resourceFence===undefined?undefined:JSON.stringify([request.tenantId,request.projectId,request.resourceFence]);
    if(this.#claims.has(key)||(fence!==undefined&&this.#fences.has(fence)))return false;
    if(this.#claims.size>=this.#limit)throw new IntegrationError(request.provider,'approval_required','Fixture operation journal is full.');
    this.#claims.add(key);if(fence!==undefined)this.#fences.add(fence);return true;
  }
}
export interface SponsorEvidence extends ProjectScope {
  schema:1;eventId:string;timestamp:string;actorId:string;requestId:string;
  provider:Sponsor;operation:SponsorOperation;mode:SponsorMode;
  /** In-process fixtures are never presented as a verified live connector. */
  result:'synthetic-fixture'|'provider-response-validated';
  refs:readonly {id:string;revision:number;approvalId?:string;sha256?:string}[];
  metrics:Readonly<Record<string,string|number|boolean>>;
}
export interface CanonicalTimedTranscript extends ProjectScope {
  utteranceId:string;revision:number;actorId:string;sha256:string;consentIds:readonly string[];
  transcript:string;words:readonly TimedWord[];
  /** These are acoustic cluster labels, not identities or proof of consent. */
  speakerLabels:'unverified-acoustic-labels';
  mode:'prerecorded-http';sourceMode:SponsorMode;durationMs:number;
}
/** Host-owned immutable source: only canonical approval identity is accepted,
 * never a path, URL, file selector or bytes from an untrusted caller. */
export type TrustedArtifactRef=Readonly<ProjectScope & {artifactId:string;revision:number;approvalId:string;sha256:string;size:number}>;
export interface TrustedArtifactChunk extends TrustedArtifactRef {offset:number;bytes:Uint8Array;eof:boolean}
export interface TrustedArtifactSource {
  /** Explicit whole-object read limit, no greater than 8 MiB. */
  maxBytes:number;
  readChunk:(ref:TrustedArtifactRef,offset:number,length:number,signal:AbortSignal)=>MaybePromise<TrustedArtifactChunk>;
}
const TRUSTED_CHUNK_BYTES=256*1024, TRUSTED_SOURCE_MAX_BYTES=8*1024*1024;
function readTrustedChunk(source:TrustedArtifactSource,ref:TrustedArtifactRef,offset:number,length:number,signal:AbortSignal):Promise<TrustedArtifactChunk> {
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(new IntegrationError('box','unavailable','Trusted artifact source could not be read.'));
    if(signal.aborted){fail();return;}
    signal.addEventListener('abort',fail,{once:true});
    Promise.resolve().then(()=>source.readChunk(ref,offset,length,signal)).then(resolve,fail)
      .finally(()=>signal.removeEventListener('abort',fail));
  });
}
export interface SponsorWorkflowsConfig {
  scope:ProjectScope;mode:SponsorMode;
  connectors:{
    box?:{gateway:GatewayClient;folderId:string};
    pinecone?:{gateway:GatewayClient;indexName:string};
    deepgram?:{gateway:GatewayClient;model?:string;voice?:string;language?:string};
  };
  policy:SponsorPolicy;budget:SponsorBudget;journal:SponsorJournal;records:SponsorRecords;
  /** hard per-workflow limits, independently of the process ceiling */
  caps?:{artifactBytes?:number;audioBytes?:number;audioMs?:number;speechChars?:number};
  now?:()=>number;
  /** Explicit offline host experiment; rejected for live mode. No Core route. */
  trustedArtifactSource?:TrustedArtifactSource;
}
type Admission=Readonly<WorkflowAdmission>&{readonly resourceIds:readonly string[]};
const sha=(data:string|Uint8Array)=>createHash('sha256').update(data).digest('hex');
function sameScope(a:ProjectScope,b:ProjectScope){return a.projectId===b.projectId&&a.tenantId===b.tenantId;}
function rev(v:unknown,p:Sponsor):number{if(!Number.isSafeInteger(v)||Number(v)<0)invalid(p,'Invalid canonical revision.');return Number(v);}
function hash(v:unknown,p:Sponsor):string{if(typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v))invalid(p,'Invalid canonical digest.');return v;}
function size(v:unknown,p:Sponsor,max:number):number{if(!Number.isSafeInteger(v)||Number(v)<1)invalid(p,'Invalid canonical content length.');if(Number(v)>max)throw new IntegrationError(p,'too_large','Canonical content exceeds workflow cap.');return Number(v);}
function approved(status:ApprovalStatus,p:Sponsor){if(status!=='approved')throw new IntegrationError(p,'approval_required','The canonical record is not currently approved.');}
function memoryKind(v:unknown):MemoryKind{if(v!=='asset'&&v!=='correction'&&v!=='tool')invalid('pinecone','Invalid memory kind.');return v;}
function unavailable(p:Sponsor):never {throw new IntegrationError(p,'unavailable','The required native connector is not configured. No fallback or simulated success.');}
function restricted(p:Sponsor):never {throw new IntegrationError(p,'restricted','Canonical resource does not belong to this authenticated project or actor.');}
function stale(p:Sponsor):never {throw new IntegrationError(p,'conflict','Canonical revision changed; refresh the resource before retrying.');}
function boundedCap(value:number|undefined,defaultValue:number,max:number,p:Sponsor):number{const n=value??defaultValue;if(!Number.isSafeInteger(n)||n<1||n>max)invalid(p,'Invalid hard workflow cap.');return n;}
function stableArtifact(a:CanonicalArtifact){return JSON.stringify([a.artifactId,a.revision,a.approvalId,a.status,a.kind,a.filename,a.mimeType,a.sha256,a.size]);}
function stableMemory(a:CanonicalMemory){return JSON.stringify([a.kind,a.sourceId,a.revision,a.approvalId,a.status,a.title,a.body]);}
function canonicalPin(p:ArtifactPin){return JSON.stringify([p.tenantId,p.projectId,p.artifactId,p.revision,p.approvalId,p.pinId,p.sha256,p.size,p.privateBox.id,p.privateBox.kind,p.privateBox.revision,p.privateBox.uri,p.privateBox.boxFileId,p.privateBox.folderId,p.privateBox.projectId,p.privateBox.tenantId,p.privateBox.name,p.privateBox.size,p.privateBox.sha256]);}
const stableUtterance=(u:CanonicalUtterance)=>JSON.stringify([u.utteranceId,u.revision,u.actorId,u.sha256,u.size,u.mimeType,u.durationMs,u.participantIds,u.consentIds]);
const stableReply=(r:CanonicalReply)=>JSON.stringify([r.replyId,r.revision,r.actorId,r.approvalId,r.status,r.text,r.consentId]);

export class SponsorWorkflows {
  #scope:Readonly<ProjectScope>;#mode:SponsorMode;#connectors:Readonly<SponsorWorkflowsConfig['connectors']>;
  #policy:SponsorPolicy;#budget:SponsorBudget;#journal:SponsorJournal;#records:SponsorRecords;#now:()=>number;
  #caps:Required<NonNullable<SponsorWorkflowsConfig['caps']>>;
  #pinsBusy=new Set<string>();
  #source?:Readonly<TrustedArtifactSource>;
  #sourceBusy=false;
  constructor(config:SponsorWorkflowsConfig){
    this.#scope=projectScope(config.scope,'box');
    const mode=config.mode;
    if(mode!=='fixture'&&mode!=='live')invalid('box','Explicit sponsor workflow mode required.');
    if(typeof config.policy!=='function'||!(config.budget instanceof SponsorBudget)||typeof config.journal?.claim!=='function'||!config.records)invalid('box','Missing trusted sponsor host dependencies.');
    if(mode==='live'&&config.journal instanceof FixtureSponsorJournal)invalid('box','Live workflows require a durable host admission journal.');
    // Read each connector once, copy exact scalar configuration, and qualify
    // the same gateway reference that will actually be dispatched. Borrowed
    // nested objects or getters must not be able to swap transport/account
    // routing after the fixed mode is checked.
    const supplied=config.connectors,connectors:SponsorWorkflowsConfig['connectors']={};
    const expected=mode==='live'?'native':'injected';
    const box=supplied?.box;
    if(box!==undefined){
      const gateway=box?.gateway,folderId=box?.folderId;
      assertGatewayTransport(gateway,'box',expected);
      if(typeof folderId!=='string')invalid('box','Invalid connector folder configuration.');
      connectors.box=Object.freeze({gateway,folderId});
    }
    const pinecone=supplied?.pinecone;
    if(pinecone!==undefined){
      const gateway=pinecone?.gateway,indexName=pinecone?.indexName;
      assertGatewayTransport(gateway,'pinecone',expected);
      if(typeof indexName!=='string')invalid('pinecone','Invalid connector index configuration.');
      connectors.pinecone=Object.freeze({gateway,indexName});
    }
    const deepgram=supplied?.deepgram;
    if(deepgram!==undefined){
      const gateway=deepgram?.gateway,model=deepgram?.model,voice=deepgram?.voice,language=deepgram?.language;
      assertGatewayTransport(gateway,'deepgram',expected);
      if([model,voice,language].some(v=>v!==undefined&&typeof v!=='string'))invalid('deepgram','Invalid connector model configuration.');
      connectors.deepgram=Object.freeze({gateway,model,voice,language});
    }
    this.#mode=mode;this.#connectors=Object.freeze(connectors);
    this.#policy=config.policy;this.#budget=config.budget;this.#journal=config.journal;this.#records=config.records;this.#now=config.now??Date.now;
    this.#caps={artifactBytes:boundedCap(config.caps?.artifactBytes,8*1024*1024,BOX_UPLOAD_LIMIT-4096,'box'),
      audioBytes:boundedCap(config.caps?.audioBytes,2*1024*1024,DEEPGRAM_AUDIO_LIMIT,'deepgram'),
      audioMs:boundedCap(config.caps?.audioMs,60_000,180_000,'deepgram'),
      speechChars:boundedCap(config.caps?.speechChars,600,2000,'deepgram')};
    const source=config.trustedArtifactSource;
    if(source!==undefined){
      if(mode!=='fixture'||!source||typeof source.readChunk!=='function'||
        !Number.isSafeInteger(source.maxBytes)||source.maxBytes<1||source.maxBytes>Math.min(TRUSTED_SOURCE_MAX_BYTES,this.#caps.artifactBytes))
        invalid('box','Trusted artifact source is a bounded explicit fixture-only capability.');
      this.#source=Object.freeze({maxBytes:source.maxBytes,readChunk:source.readChunk.bind(source)});
    }
  }
  /** No discovery or health probes; missing connectors fail offline. */
  capabilities(){return {mode:this.#mode,box:!!this.#connectors.box,pinecone:!!this.#connectors.pinecone,deepgram:!!this.#connectors.deepgram,streamingSpeech:false};}
  #connector<P extends Sponsor>(p:P):NonNullable<SponsorWorkflowsConfig['connectors'][P]>{
    const connector=this.#connectors[p];
    if(!connector)unavailable(p);
    assertGatewayTransport(connector.gateway,p,this.#mode==='live'?'native':'injected');
    return connector;
  }
  #scopeCheck(record:ProjectScope,p:Sponsor){if(!sameScope(record,this.#scope))restricted(p);}
  async #allow(a:Admission,stage:'admit'|'provider'|'deliver',providerOperation?:Readonly<ProviderOperation>,usage?:Partial<SponsorUsage>){
    let allowed=false;
    try{allowed=(await this.#policy(Object.freeze({...a,stage,...(providerOperation?{providerOperation:Object.freeze({...providerOperation,scope:this.#scope})}:{}),...(usage?.audioMs?{audioMs:usage.audioMs}:{}),...(usage?.speechChars?{speechChars:usage.speechChars}:{})})))===true;}
    catch{/* fail closed with no callback error leakage */}
    if(!allowed)throw new IntegrationError(a.provider,'approval_required','Sponsor operation was not authorized by the host.');
  }
  async #admit(ctx:SponsorContext,p:Sponsor,operation:SponsorOperation,ids:readonly string[],fingerprintInput:unknown,resourceRevision?:number):Promise<Admission>{
    this.#scopeCheck(projectScope(ctx,p),p);
    const actorId=boundedId(ctx.actorId,p,'actor'),requestId=boundedId(ctx.requestId,p,'request');
    const resourceIds=Object.freeze(ids.map(x=>boundedId(x,p,'resource')));
    const a=Object.freeze({...this.#scope,actorId,requestId,provider:p,operation,resourceIds,fingerprint:sha(JSON.stringify([operation,fingerprintInput])),...(resourceRevision===undefined?{}:{resourceFence:sha(JSON.stringify([operation,resourceIds,resourceRevision]))})});
    await this.#allow(a,'admit');
    this.#connector(p);
    return a;
  }
  /** Claim only after authenticating and validating canonical content. A bad
   * candidate must not poison a valid artifact/audio revision's admission. */
  async #claim(a:Admission):Promise<void>{
    let claimed=false;
    try{claimed=(await this.#journal.claim(a))===true;}catch{throw new IntegrationError(a.provider,'approval_required','Sponsor admission journal unavailable; nothing was sent.');}
    if(!claimed)throw new IntegrationError(a.provider,'conflict','Operation ID or resource revision has already been admitted; reconcile before issuing a new request.');
  }
  #gate(a:Admission,allowedOps:readonly string[],revalidate:()=>MaybePromise<void>,extra:Partial<SponsorUsage>={}){
    return async(op:Readonly<ProviderOperation>)=>{
      if(op.provider!==a.provider||!op.scope||!sameScope(op.scope,this.#scope)||!allowedOps.includes(op.operation))restricted(a.provider);
      await this.#allow(a,'provider',op,extra);
      await revalidate();
      // Re-confirm the same qualified immutable transport after asynchronous
      // host policy/record checks, just before the adapter's outbound dispatch.
      this.#connector(a.provider);
      this.#budget.reserve(a.provider,{operations:1,bytes:op.bytes??0,records:op.count??0,audioMs:extra.audioMs??0,speechChars:extra.speechChars??0});
      return true;
    };
  }
  async #read<T>(p:Sponsor,lookup:()=>MaybePromise<T>):Promise<T>{
    try{return await lookup();}
    catch{throw new IntegrationError(p,'unavailable','Canonical host store is unavailable; reconcile before repeating a side effect.');}
  }
  #evidence(a:Admission,refs:SponsorEvidence['refs'],metrics:SponsorEvidence['metrics']):SponsorEvidence{
    return {...this.#scope,schema:1,eventId:sha(JSON.stringify([a.tenantId,a.projectId,a.requestId,a.operation])),timestamp:new Date(this.#now()).toISOString(),
      actorId:a.actorId,requestId:a.requestId,provider:a.provider,operation:a.operation,mode:this.#mode,
      result:this.#mode==='fixture'?'synthetic-fixture':'provider-response-validated',refs,metrics};
  }
  async #artifact(id:string,revision:number):Promise<CanonicalArtifact>{
    const a=await this.#read('box',()=>this.#records.artifact(this.#scope,id,revision));
    if(!a)throw new IntegrationError('box','unavailable','Canonical artifact is not available.');
    this.#scopeCheck(a,'box');if(a.artifactId!==id||a.revision!==revision)stale('box');
    approved(a.status,'box');boundedId(a.approvalId,'box','approval');boundedId(a.kind,'box','kind');
    hash(a.sha256,'box');size(a.size,'box',this.#caps.artifactBytes);
    return structuredClone(a);
  }
  #assertPin(pin:ArtifactPin,a:CanonicalArtifact){
    this.#scopeCheck(pin,'box');
    if(pin.artifactId!==a.artifactId||pin.revision!==a.revision||pin.approvalId!==a.approvalId||pin.sha256!==a.sha256||pin.size!==a.size||
      pin.privateBox.id!==a.artifactId||pin.privateBox.kind!==a.kind||pin.privateBox.revision!==a.revision||pin.privateBox.sha256!==a.sha256||pin.privateBox.size!==a.size||
      !sameScope(pin.privateBox,this.#scope)||pin.privateBox.folderId!==this.#connectors.box?.folderId)
      throw new IntegrationError('box','integrity','Pinned artifact does not match canonical approval.');
    boundedId(pin.pinId,'box','pin');
  }
  /** Read a larger approved immutable local artifact through a trusted host
   * chunk source. This does not enable Box's upstream resumable upload API:
   * bytes remain strictly bounded and the existing direct archive/pin path
   * admits exactly one provider POST only after complete validation. */
  async archiveTrustedArtifact(ctx:SponsorContext,input:{artifactId:string;expectedRevision:number}):Promise<{pinId:string;evidence:SponsorEvidence}>{
    const source=this.#source;
    if(!source)throw new IntegrationError('box','unavailable','Trusted artifact source is not configured.');
    const id=boundedId(input.artifactId,'box','artifact'),revision=rev(input.expectedRevision,'box');
    // Admission before reading the canonical record or any private bytes.
    const initial=await this.#admit(ctx,'box','archive-artifact',[id],[id,revision,'trusted-source'],revision);
    const fixedCtx:SponsorContext=Object.freeze({...this.#scope,actorId:initial.actorId,requestId:initial.requestId});
    if(this.#sourceBusy)throw new IntegrationError('box','conflict','Another trusted artifact source read is in progress.');
    this.#sourceBusy=true;
    let bytes:Buffer|undefined;
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),15_000);
    try{
      const canonical=await this.#artifact(id,revision);
      size(canonical.size,'box',source.maxBytes);
      if(await this.#read('box',()=>this.#records.artifactPin(this.#scope,id,revision)))throw new IntegrationError('box','conflict','Artifact revision is already pinned; retrieve instead.');
      const a=await this.#admit(fixedCtx,'box','archive-artifact',[id],[id,revision,canonical.sha256],revision);
      const ref:TrustedArtifactRef=Object.freeze({...this.#scope,artifactId:id,revision,approvalId:canonical.approvalId,sha256:canonical.sha256,size:canonical.size});
      const current=async()=>{
        if(controller.signal.aborted)throw new IntegrationError('box','unavailable','Trusted artifact source read expired.');
        await this.#allow(a,'admit');
        if(stableArtifact(await this.#artifact(id,revision))!==stableArtifact(canonical))stale('box');
        await this.#allow(a,'admit');
        if(controller.signal.aborted)throw new IntegrationError('box','unavailable','Trusted artifact source read expired.');
      };
      bytes=Buffer.alloc(ref.size);
      for(let offset=0;offset<ref.size;){
        await current();
        const n=Math.min(TRUSTED_CHUNK_BYTES,ref.size-offset);
        const chunk=await readTrustedChunk(source,ref,offset,n,controller.signal);
        const payload=chunk?.bytes;
        if(!chunk||!sameScope(chunk,ref)||chunk.artifactId!==id||chunk.revision!==revision||chunk.approvalId!==ref.approvalId||
          chunk.sha256!==ref.sha256||chunk.size!==ref.size||chunk.offset!==offset||
          !(payload instanceof Uint8Array)||payload.byteLength!==n||chunk.eof!==(offset+n===ref.size))
          throw new IntegrationError('box','integrity','Trusted artifact chunk does not match the immutable source.');
        // Copy before awaiting a policy callback; never keep a mutable source view.
        bytes.set(payload,offset);
        await current();
        offset+=n;
      }
      if(sha(bytes)!==ref.sha256)throw new IntegrationError('box','integrity','Trusted artifact bytes differ from the approved canonical digest.');
      await current();
      // Existing archive method checks canonical scope/digest, consumes the
      // durable request/revision fence and reserves actual provider budget.
      // It also verifies immutable metadata and pin readback after dispatch.
      return await this.archiveArtifact(fixedCtx,{artifactId:id,expectedRevision:revision,bytes});
    }finally{clearTimeout(timer);controller.abort();bytes?.fill(0);this.#sourceBusy=false;}
  }
  async archiveArtifact(ctx:SponsorContext,input:{artifactId:string;expectedRevision:number;bytes:Uint8Array}):Promise<{pinId:string;evidence:SponsorEvidence}>{
    const id=boundedId(input.artifactId,'box','artifact'),revision=rev(input.expectedRevision,'box');
    if(!(input.bytes instanceof Uint8Array))invalid('box','Expected artifact bytes.');
    size(input.bytes.byteLength,'box',this.#caps.artifactBytes);
    const bytes=Buffer.from(input.bytes),digest=sha(bytes);
    const a=await this.#admit(ctx,'box','archive-artifact',[id],[id,revision,digest],revision);
    const canonical=await this.#artifact(id,revision);
    if(canonical.sha256!==digest||canonical.size!==bytes.byteLength)throw new IntegrationError('box','integrity','Artifact bytes differ from the approved canonical digest.');
    const ensure=async()=>{if(stableArtifact(await this.#artifact(id,revision))!==stableArtifact(canonical))stale('box');};
    const c=this.#connector('box');
    const adapter=new BoxArchive(c.gateway,{scope:this.#scope,folderId:c.folderId,authorize:this.#gate(a,['archive-upload'],ensure)});
    const lock=JSON.stringify([id,revision]);if(this.#pinsBusy.has(lock))throw new IntegrationError('box','conflict','Another archive operation is in progress.');
    this.#pinsBusy.add(lock);
    try{
      if(await this.#read('box',()=>this.#records.artifactPin(this.#scope,id,revision)))throw new IntegrationError('box','conflict','Artifact revision is already pinned; retrieve instead.');
      await this.#claim(a);
      const box=await adapter.upload({id,kind:canonical.kind,revision,filename:canonical.filename,mimeType:canonical.mimeType,bytes});
      await ensure();
      const pin:ArtifactPin={...this.#scope,artifactId:id,revision,approvalId:canonical.approvalId,pinId:sha(JSON.stringify([this.#scope.tenantId,this.#scope.projectId,id,revision,canonical.approvalId,digest])),sha256:digest,size:bytes.byteLength,privateBox:box};
      this.#assertPin(pin,canonical);
      if(!await this.#read('box',()=>this.#records.insertArtifactPin(structuredClone(pin))))throw new IntegrationError('box','conflict','Pin was not committed; reconcile the remote upload without repeating it.');
      const stored=await this.#read('box',()=>this.#records.artifactPin(this.#scope,id,revision));
      if(!stored||canonicalPin(stored)!==canonicalPin(pin))throw new IntegrationError('box','integrity','Immutable pin readback failed; reconcile the upload.');
      await this.#allow(a,'deliver');await ensure();
      return {pinId:pin.pinId,evidence:this.#evidence(a,[{id,revision,approvalId:canonical.approvalId,sha256:digest}],{pinId:pin.pinId,bytes:bytes.length,metadataVerified:true})};
    }finally{this.#pinsBusy.delete(lock);}
  }
  async retrieveArtifact(ctx:SponsorContext,input:{artifactId:string;expectedRevision:number}):Promise<{bytes:Buffer;evidence:SponsorEvidence}>{
    const id=boundedId(input.artifactId,'box','artifact'),revision=rev(input.expectedRevision,'box');
    const a=await this.#admit(ctx,'box','retrieve-artifact',[id],[id,revision]);
    const canonical=await this.#artifact(id,revision),record=await this.#read('box',()=>this.#records.artifactPin(this.#scope,id,revision));
    if(!record)throw new IntegrationError('box','unavailable','No immutable pin for this approved revision.');
    const pin=structuredClone(record);this.#assertPin(pin,canonical);
    const ensure=async()=>{const current=await this.#artifact(id,revision),p=await this.#read('box',()=>this.#records.artifactPin(this.#scope,id,revision));if(stableArtifact(current)!==stableArtifact(canonical)||!p||canonicalPin(p)!==canonicalPin(pin))stale('box');};
    const c=this.#connector('box');
    const adapter=new BoxArchive(c.gateway,{scope:this.#scope,folderId:c.folderId,authorize:this.#gate(a,['archive-download'],ensure)});
    await this.#claim(a);
    const bytes=await adapter.download(pin.privateBox);await this.#allow(a,'deliver');await ensure();
    return {bytes,evidence:this.#evidence(a,[{id,revision,approvalId:canonical.approvalId,sha256:canonical.sha256}],{pinId:pin.pinId,bytes:bytes.length,digestVerified:true})};
  }
  async #memory(kind:MemoryKind,id:string):Promise<CanonicalMemory|null>{
    const r=await this.#read('pinecone',()=>this.#records.memory(this.#scope,kind,id));
    if(!r)return null;
    this.#scopeCheck(r,'pinecone');if(r.kind!==kind||r.sourceId!==id)restricted('pinecone');
    rev(r.revision,'pinecone');boundedId(r.approvalId,'pinecone','approval');
    boundedText(r.title,'pinecone',512,'title');boundedText(r.body,'pinecone',12000,'summary');
    return structuredClone(r);
  }
  async indexApprovedMemory(ctx:SponsorContext,refs:readonly MemorySourceRef[]):Promise<{evidence:SponsorEvidence}>{
    if(!Array.isArray(refs)||refs.length<1||refs.length>16)invalid('pinecone','Index batch must contain 1–16 canonical references.');
    const keys=refs.map(r=>({kind:memoryKind(r.kind),sourceId:boundedId(r.sourceId,'pinecone','source'),expectedRevision:rev(r.expectedRevision,'pinecone')}));
    if(new Set(keys.map(r=>JSON.stringify([r.kind,r.sourceId]))).size!==keys.length)invalid('pinecone','Duplicate canonical memory reference.');
    const a=await this.#admit(ctx,'pinecone','index-approved-memory',keys.map(k=>k.sourceId),keys);
    const canonical:CanonicalMemory[]=[];
    for(const k of keys){const r=await this.#memory(k.kind,k.sourceId);if(!r||r.revision!==k.expectedRevision)stale('pinecone');approved(r.status,'pinecone');canonical.push(r);}
    const ensure=async()=>{for(const r of canonical){const c=await this.#memory(r.kind,r.sourceId);if(!c||stableMemory(c)!==stableMemory(r))stale('pinecone');}};
    const c=this.#connector('pinecone'),adapter=new PineconeMemory(c.gateway,{scope:this.#scope,indexName:c.indexName,authorize:this.#gate(a,['memory-upsert'],ensure)});
    await this.#claim(a);
    const receipt=await adapter.upsert(canonical.map(r=>({kind:r.kind,sourceId:r.sourceId,revision:r.revision,title:r.title,body:r.body,approved:true})));
    await this.#allow(a,'deliver');await ensure();
    return {evidence:this.#evidence(a,canonical.map(r=>({id:r.sourceId,revision:r.revision,approvalId:r.approvalId})),{upsertedCount:receipt.upsertedCount,freshness:receipt.freshness})};
  }
  /** One explicit read of a currently approved correction. Fixture only:
   * a missing document is not evidence of failure or success of an earlier write. */
  async readbackApprovedMemory(ctx:SponsorContext,ref:MemorySourceRef&{approvalId:string}):Promise<{evidence:SponsorEvidence}>{
    if(this.#mode!=='fixture')restricted('pinecone');
    const kind=memoryKind(ref.kind),sourceId=boundedId(ref.sourceId,'pinecone','source'),
      revision=rev(ref.expectedRevision,'pinecone'),approvalId=boundedId(ref.approvalId,'pinecone','approval');
    if(kind!=='correction')restricted('pinecone');
    const r=await this.#memory(kind,sourceId);
    if(!r||r.revision!==revision||r.approvalId!==approvalId)stale('pinecone');
    approved(r.status,'pinecone');
    const a=await this.#admit(ctx,'pinecone','readback-approved-memory',[sourceId],[kind,sourceId,revision,approvalId,sha(stableMemory(r))]);
    const ensure=async()=>{const c=await this.#memory(kind,sourceId);if(!c||stableMemory(c)!==stableMemory(r))stale('pinecone');};
    const c=this.#connector('pinecone'),adapter=new PineconeMemory(c.gateway,{scope:this.#scope,indexName:c.indexName,authorize:this.#gate(a,['memory-readback'],ensure)});
    await ensure();await this.#claim(a);
    const receipt=await adapter.verifyReadback([{kind,sourceId,revision,title:r.title,body:r.body,approved:true}]);
    await this.#allow(a,'deliver');await ensure();
    return {evidence:this.#evidence(a,[{id:sourceId,revision,approvalId}],{
      observed:receipt.observedIds.length===1,notObserved:receipt.notObservedIds.length===1,freshness:receipt.freshness
    })};
  }
  /** Provider rankings are hints. Release canonical approved bodies only after
   * identity, current revision and exact title/body checks; never release stale,
   * superseded, revoked, missing or tampered search documents. */
  async searchApprovedMemory(ctx:SponsorContext,input:{query:string;topK?:number;kind?:MemoryKind}):Promise<{hits:readonly (CanonicalMemory&{score:number})[];evidence:SponsorEvidence}>{
    const query=boundedText(input.query,'pinecone',4000,'query'),topK=input.topK??5,kind=input.kind===undefined?undefined:memoryKind(input.kind);
    if(!Number.isSafeInteger(topK)||topK<1||topK>20)invalid('pinecone','Invalid search count.');
    const a=await this.#admit(ctx,'pinecone','search-approved-memory',[],[sha(query),topK,kind]);
    const c=this.#connector('pinecone'),adapter=new PineconeMemory(c.gateway,{scope:this.#scope,indexName:c.indexName,authorize:this.#gate(a,['memory-search'],()=>{})});
    await this.#claim(a);
    const proposed=await adapter.search(query,{topK,kind});
    const hits:(CanonicalMemory&{score:number})[]=[];const seen=new Set<string>();
    for(const hit of proposed){
      const id=boundedId(hit.sourceId,'pinecone','source'),key=JSON.stringify([hit.kind,id]);
      const r=await this.#memory(hit.kind,id);
      if(!r||r.status!=='approved'||r.revision!==hit.revision||r.title!==hit.title||r.body!==hit.body||seen.has(key))continue;
      seen.add(key);hits.push({...r,score:hit.score});
    }
    await this.#allow(Object.freeze({...a,resourceIds:Object.freeze(hits.map(h=>h.sourceId))}),'deliver');
    // Recheck immediately before delivery, including while other lookups were pending.
    for(let i=hits.length-1;i>=0;i--){const h=hits[i]!,r=await this.#memory(h.kind,h.sourceId);if(!r||stableMemory(r)!==stableMemory(h))hits.splice(i,1);}
    return {hits,evidence:this.#evidence(a,hits.map(h=>({id:h.sourceId,revision:h.revision,approvalId:h.approvalId})),{candidateCount:proposed.length,acceptedCount:hits.length,rejectedCount:proposed.length-hits.length,canonicalReadback:true})};
  }
  async #consent(cid:string,purpose:SpeechConsent['purpose'],resourceId:string,revision:number,digest:string,subjectId:string){
    const c=await this.#read('deepgram',()=>this.#records.consent(this.#scope,boundedId(cid,'deepgram','consent')));
    if(!c)throw new IntegrationError('deepgram','approval_required','Required speaker or listener consent is missing.');
    this.#scopeCheck(c,'deepgram');
    if(c.consentId!==cid||c.subjectId!==subjectId||c.resourceId!==resourceId||c.revision!==revision||c.sha256!==digest||c.purpose!==purpose||c.status!=='granted')
      throw new IntegrationError('deepgram','approval_required','Consent does not authorize this exact participant and content.');
    if(!Number.isFinite(Date.parse(c.expiresAt))||Date.parse(c.expiresAt)<=this.#now())throw new IntegrationError('deepgram','expired','Speech consent expired.');
  }
  async #utterance(id:string,a:Admission):Promise<CanonicalUtterance>{
    const raw=await this.#read('deepgram',()=>this.#records.utterance(this.#scope,id));if(!raw)throw new IntegrationError('deepgram','unavailable','Recorded utterance is unavailable.');
    const r=structuredClone(raw);this.#scopeCheck(r,'deepgram');if(r.utteranceId!==id||r.actorId!==a.actorId)restricted('deepgram');
    rev(r.revision,'deepgram');hash(r.sha256,'deepgram');size(r.size,'deepgram',this.#caps.audioBytes);size(r.durationMs,'deepgram',this.#caps.audioMs);
    if(!Array.isArray(r.participantIds)||r.participantIds.length<1||r.participantIds.length>8||!r.participantIds.includes(r.actorId)||new Set(r.participantIds).size!==r.participantIds.length||
      !Array.isArray(r.consentIds)||r.consentIds.length!==r.participantIds.length||new Set(r.consentIds).size!==r.consentIds.length)invalid('deepgram','Every known participant requires distinct bound consent.');
    for(let i=0;i<r.participantIds.length;i++)await this.#consent(r.consentIds[i]!,'recorded-transcription',id,r.revision,r.sha256,boundedId(r.participantIds[i],'deepgram','participant'));
    return structuredClone(r);
  }
  async transcribeUtterance(ctx:SponsorContext,input:{utteranceId:string;expectedRevision:number;bytes:Uint8Array}):Promise<{transcript:CanonicalTimedTranscript;evidence:SponsorEvidence}>{
    const id=boundedId(input.utteranceId,'deepgram','utterance'),revision=rev(input.expectedRevision,'deepgram');
    if(!(input.bytes instanceof Uint8Array))invalid('deepgram','Expected recorded bytes.');
    size(input.bytes.length,'deepgram',this.#caps.audioBytes);const bytes=Buffer.from(input.bytes),digest=sha(bytes);
    const a=await this.#admit(ctx,'deepgram','transcribe-utterance',[id],[id,revision,digest],revision);
    const r=await this.#utterance(id,a);if(r.revision!==revision)stale('deepgram');
    if(r.sha256!==digest||r.size!==bytes.length)throw new IntegrationError('deepgram','integrity','Recorded bytes differ from consented content.');
    const ensure=async()=>{if(stableUtterance(await this.#utterance(id,a))!==stableUtterance(r))stale('deepgram');};
    const c=this.#connector('deepgram'),adapter=new DeepgramSpeech(c.gateway,{...c,scope:this.#scope,authorize:this.#gate(a,['transcribe-recorded'],ensure,{audioMs:r.durationMs})});
    await this.#claim(a);
    const t=await adapter.transcribe({bytes,mimeType:r.mimeType,diarize:r.participantIds.length>1});
    if(t.words.length>5000||Buffer.byteLength(t.transcript)>32_000||t.words.some(w=>w.end*1000>r.durationMs+1000||Buffer.byteLength(w.word)>256||
      (w.punctuatedWord!==undefined&&Buffer.byteLength(w.punctuatedWord)>256)))throw new IntegrationError('deepgram','invalid_response','Transcript timing/content exceeds the validated recording envelope.');
    const labels=new Set(t.words.flatMap(w=>w.speaker===undefined?[]:[w.channel+':'+w.speaker]));
    if(labels.size>r.participantIds.length)throw new IntegrationError('deepgram','integrity','Unresolved additional acoustic speakers; no transcript released.');
    await this.#allow(a,'deliver');await ensure();
    const transcript:CanonicalTimedTranscript={...this.#scope,utteranceId:id,revision,actorId:a.actorId,sha256:digest,consentIds:[...r.consentIds],transcript:t.transcript,words:t.words,mode:t.mode,sourceMode:this.#mode,durationMs:r.durationMs,speakerLabels:'unverified-acoustic-labels'};
    return {transcript,evidence:this.#evidence(a,[{id,revision,sha256:digest}],{wordCount:t.words.length,durationMs:r.durationMs,consentCount:r.consentIds.length,mode:t.mode,speakerIdentityVerified:false,...(t.requestId&&t.requestId.length<=256?{providerRequestHash:sha(t.requestId)}:{})})};
  }
  async #reply(id:string,a:Admission):Promise<CanonicalReply>{
    const raw=await this.#read('deepgram',()=>this.#records.reply(this.#scope,id));
    if(!raw)throw new IntegrationError('deepgram','unavailable','Approved speech reply is unavailable.');
    const r=structuredClone(raw);this.#scopeCheck(r,'deepgram');if(r.replyId!==id||r.actorId!==a.actorId)restricted('deepgram');
    rev(r.revision,'deepgram');approved(r.status,'deepgram');boundedId(r.approvalId,'deepgram','approval');
    boundedText(r.text,'deepgram',8000,'reply');if([...r.text].length>this.#caps.speechChars)throw new IntegrationError('deepgram','too_large','Approved reply exceeds speech cap.');
    await this.#consent(r.consentId,'buffered-speech-reply',id,r.revision,sha(r.text),a.actorId);
    return structuredClone(r);
  }
  async speakReply(ctx:SponsorContext,input:{replyId:string;expectedRevision:number}):Promise<{audio:Buffer;mimeType:'audio/wav';evidence:SponsorEvidence}>{
    const id=boundedId(input.replyId,'deepgram','reply'),revision=rev(input.expectedRevision,'deepgram');
    const a=await this.#admit(ctx,'deepgram','speak-reply',[id],[id,revision],revision);
    const r=await this.#reply(id,a);if(r.revision!==revision)stale('deepgram');
    const ensure=async()=>{if(stableReply(await this.#reply(id,a))!==stableReply(r))stale('deepgram');};
    const c=this.#connector('deepgram'),adapter=new DeepgramSpeech(c.gateway,{...c,scope:this.#scope,authorize:this.#gate(a,['synthesize-speech'],ensure,{speechChars:[...r.text].length})});
    await this.#claim(a);
    const result=await adapter.speak(r.text);await this.#allow(a,'deliver');await ensure();
    return {audio:result.bytes,mimeType:result.mimeType,evidence:this.#evidence(a,[{id,revision,approvalId:r.approvalId,sha256:sha(r.text)}],{audioSha256:sha(result.bytes),audioBytes:result.bytes.length,characters:[...r.text].length,mode:result.mode})};
  }
}
