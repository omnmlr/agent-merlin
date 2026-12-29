import { parseSelection } from '@merlin/protocol';
import { createHash } from 'node:crypto';
import { IntegrationError,SponsorBudget,SponsorWorkflows } from '@merlin/integrations';
import type { SponsorAuthorization,SponsorEvidence,SponsorLimit,SponsorPolicy,SponsorUsage,SponsorWorkflowsConfig,SponsorRecords,WorkflowAdmission } from '@merlin/integrations';
import { CoreError,fail } from './errors.ts';
import type { CoreStore } from './store.ts';
import { sponsorTenant } from './sponsor-state.ts';
import type { SponsorBinding,SponsorState } from './sponsor-state.ts';
import type { Authenticator,Principal,Selection } from './types.ts';
import { asObject,id,isObject,onlyKeys,protocolBoundary,revision,str } from './validation.ts';
import { hasOperatorFixtureReplyCapability,hasOperatorLiveReplyCapability,hasOperatorBufferedCallCapability } from './sponsor-operator.ts';
import { FIXTURE_REPLY_AUDIO_BYTES,FIXTURE_REPLY_AUDIO_MS } from './sponsor-operator-fixture.ts';
import { decodeVoiceCapture,voiceCaptureJsonLimit,VOICE_CAPTURE_MAX_BYTES,VOICE_CAPTURE_MAX_MS } from './voice-ingress.ts';
import { BufferedCallHost,CALL_LIMITS } from './buffered-call-host.ts';
import type { CallResponder } from './buffered-call-host.ts';
import { verifyCanonicalSelection } from './managed-lineage.ts';
import type { SponsorPreviewFixtureConfig,SponsorPreviewAdmission,PreviewArchiveInput } from './sponsor-preview-source.ts';

const HTTP_BYTES=80*1024;
const sha=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
type Providers='box'|'pinecone'|'deepgram';
const providers=['box','pinecone','deepgram'] as const;
type Reauthorize=()=>Promise<Principal>;
/** Optional trusted owner-only approved-project preview boundary. Its receipt
 * is never interpreted as a canonical shared surface or a write approval. */
export type TrustedPrivateFocusVerifier=(projectId:string,who:Principal,rawSelector:unknown)=>Selection|null;
export interface SponsorHostProject {
  projectId:string;ownerId:string;
  connectors:SponsorWorkflowsConfig['connectors'];
  limits:Readonly<Record<Providers,SponsorLimit>>;
  caps?:SponsorWorkflowsConfig['caps'];
  /** Trusted programmatic fixture only; never parsed from an HTTP body. */
  previewArchive?:SponsorPreviewFixtureConfig;
  /** Trusted serving operator supplies the explicitly enabled response transport. */
  callResponder?:CallResponder;
}
export interface SponsorHostConfig {
  mode:'fixture'|'live';
  projects:readonly SponsorHostProject[];
  /** Trusted host decision, called for every exact admit/provider/delivery.
   * No HTTP client can supply a connector or authorization policy. */
  authorize:SponsorPolicy;
  now?:()=>number;
}
interface HostProject {binding:SponsorBinding;connectors:SponsorWorkflowsConfig['connectors'];limits:Readonly<Record<Providers,SponsorLimit>>;caps:NonNullable<SponsorWorkflowsConfig['caps']>;fixtureReply:boolean;liveReply:boolean;callResponder?:CallResponder;previewArchive?:Readonly<SponsorPreviewFixtureConfig>}

class DurableBudget extends SponsorBudget {
  private readonly state:SponsorState;private readonly binding:SponsorBinding;private readonly limits:Readonly<Record<Providers,SponsorLimit>>;private readonly preview?:SponsorPreviewAdmission;
  constructor(state:SponsorState,binding:SponsorBinding,limits:Readonly<Record<Providers,SponsorLimit>>,preview?:SponsorPreviewAdmission){super(limits);this.state=state;this.binding=binding;this.limits=limits;this.preview=preview;}
  override reserve(provider:Providers,usage:SponsorUsage):void{this.state.reserve(this.binding,provider,usage,this.limits[provider],this.preview);}
  override usage():Record<Providers,SponsorUsage>{return {box:this.state.usage(this.binding,'box'),pinecone:this.state.usage(this.binding,'pinecone'),deepgram:this.state.usage(this.binding,'deepgram')};}
}
function bytes(value:unknown,max=HTTP_BYTES):Buffer{
  if(typeof value!=='string'||value.length>Math.ceil(max/3)*4||!value||value.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))
    fail(400,'invalid_bytes','Expected bounded canonical base64 bytes');
  const b=Buffer.from(value,'base64');
  if(!b.length||b.length>max||b.toString('base64')!==value)fail(400,'invalid_bytes','Expected bounded canonical base64 bytes');
  return b;
}
function digest(value:unknown):string{if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))fail(400,'invalid_digest','Expected SHA256 digest');return value;}
function fileName(value:unknown):string {
  const filename=str(value,'filename',160);
  if(/[\\/\x00-\x1f\x7f]/.test(filename)||filename==='.'||filename==='..')fail(400,'invalid_filename','Filename must not contain a path or control characters');
  return filename;
}
function mimeType(value:unknown):string{
  const text=str(value,'MIME type',100);if(!/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(text))fail(400,'invalid_mime','Invalid MIME type');return text;
}
function mapped(error:unknown):never{
  if(error instanceof CoreError)throw error;
  if(error instanceof IntegrationError){
    const status=({invalid_input:400,too_large:413,approval_required:403,restricted:403,unauthorized:403,conflict:409,integrity:409,expired:409,unavailable:503,invalid_response:502,upstream:502,transport:502,timeout:504} as const)[error.code]??502;
    // Known integration messages are bounded; no raw provider body/path.
    throw new CoreError(status,'sponsor_'+error.code,error.message);
  }
  fail(500,'sponsor_failed','Sponsor operation failed');
}
function copyConnectors(input:SponsorWorkflowsConfig['connectors']):SponsorWorkflowsConfig['connectors']{
  const c: SponsorWorkflowsConfig['connectors']={};
  const box=input.box,pinecone=input.pinecone,deepgram=input.deepgram;
  if(box)c.box=Object.freeze({gateway:box.gateway,folderId:box.folderId});
  if(pinecone)c.pinecone=Object.freeze({gateway:pinecone.gateway,indexName:pinecone.indexName});
  if(deepgram)c.deepgram=Object.freeze({gateway:deepgram.gateway,model:deepgram.model,voice:deepgram.voice,language:deepgram.language});
  return Object.freeze(c);
}
export class SponsorHost {
  #mode:'fixture'|'live';
  get mode(){return this.#mode;}
  private readonly core:CoreStore;
  #projects=new Map<string,HostProject>();
  #policy:SponsorPolicy;
  #now:()=>number;
  #state:SponsorState;
  #calls:BufferedCallHost;
  readonly #privateFocus?:TrustedPrivateFocusVerifier;
  constructor(core:CoreStore,auth:Authenticator,config:SponsorHostConfig,privateFocus?:TrustedPrivateFocusVerifier){
    this.core=core;const mode=config.mode;
    if(mode!=='fixture'&&mode!=='live')throw new Error('Explicit sponsor host mode required');
    if(mode==='fixture'&&auth.mode!=='local-fixture'||mode==='live'&&auth.mode!=='external')throw new Error('Sponsor host mode does not match authentication mode');
    if(typeof config.authorize!=='function')throw new Error('Sponsor host needs explicit operation authorization policy');
    this.#mode=mode;this.#policy=config.authorize;this.#now=config.now??Date.now;this.#state=core.sponsorState;this.#calls=new BufferedCallHost(this.#now);this.#privateFocus=privateFocus;
    for(const item of config.projects){
      const projectId=id(item.projectId,'project'),ownerId=id(item.ownerId,'owner'),projectScope=core.projectScope(projectId);
      if(this.mode==='live'&&!projectScope)throw new Error('Live sponsors need a verified tenant-scoped project');
      if(this.mode==='fixture'&&projectScope!==null)throw new Error('Synthetic sponsors require an unscoped local fixture project');
      const binding=Object.freeze({projectId,ownerId,tenantId:sponsorTenant(projectScope,ownerId)});
      this.#state.assertBinding(binding);
      if(this.#projects.has(projectId))throw new Error('Ambiguous sponsor configuration for project');
      const connectors=copyConnectors(item.connectors);
      const limits=Object.freeze(Object.fromEntries(providers.map(p=>[p,Object.freeze({...item.limits[p]})])) as Record<Providers,SponsorLimit>);
      const caps=Object.freeze({...item.caps,artifactBytes:Math.min(HTTP_BYTES,item.caps?.artifactBytes??HTTP_BYTES),audioBytes:Math.min(VOICE_CAPTURE_MAX_BYTES,item.caps?.audioBytes??VOICE_CAPTURE_MAX_BYTES),audioMs:Math.min(VOICE_CAPTURE_MAX_MS,item.caps?.audioMs??VOICE_CAPTURE_MAX_MS)});
      let previewArchive:Readonly<SponsorPreviewFixtureConfig>|undefined;
      if(item.previewArchive!==undefined){
        const source=item.previewArchive;
        if(mode!=='fixture'||!connectors.box||!source||!Array.isArray(source.approvedHtmlSha256)||source.approvedHtmlSha256.length<1||source.approvedHtmlSha256.length>16)
          throw new Error('Preview archive requires an exact configured local fixture Box connector');
        previewArchive=Object.freeze({workerId:id(source.workerId,'fixture worker'),approvedHtmlSha256:Object.freeze(source.approvedHtmlSha256.map(digest))});
      }
      const callResponder=item.callResponder;
      if(callResponder&&(callResponder.mode!==mode||!connectors.deepgram||typeof callResponder.respond!=='function'||!hasOperatorBufferedCallCapability(config,projectId,core)))
        throw Error('Conversational call requires the exact explicitly serving operator configuration.');
      const project={binding,connectors,limits,caps,callResponder,fixtureReply:mode==='fixture'&&hasOperatorFixtureReplyCapability(config,projectId,core),liveReply:mode==='live'&&hasOperatorLiveReplyCapability(config,projectId,core),previewArchive};
      // Construction validates exact mode/connector type and numeric policy,
      // without calling any provider or exposing a raw gateway.
      new SponsorWorkflows({scope:binding,mode:this.mode,connectors,budget:new SponsorBudget(limits),journal:{claim:()=>false},records:this.#state.records(binding),policy:()=>false,caps});
      this.#projects.set(projectId,project);
    }
  }
  #requireProject(projectId:string,who:Principal):HostProject{
    const p=this.#projects.get(projectId);
    if(!p)fail(503,'sponsor_disabled','No operator-configured sponsor host for this project');
    if(p.binding.ownerId!==who.id||this.core.projectScope(projectId)!==(who.authScope??null)||who.roleCeiling!==undefined&&who.roleCeiling!=='owner')fail(403,'forbidden','Current owner authorization required');
    this.#state.assertBinding(p.binding);return p;
  }
  async #fresh(p:HostProject,who:Principal,reauthorize:Reauthorize){
    const current=await reauthorize();
    if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
    this.#requireProject(p.binding.projectId,current);
  }
  voiceUploadLimit(projectId:string,who:Principal):number{const p=this.#requireProject(projectId,who);return voiceCaptureJsonLimit(p.caps.audioBytes);}
  capabilities(projectId:string,who:Principal){
    const p=this.#projects.get(projectId);
    if(!p)return {enabled:false,mode:'disabled',box:false,pinecone:false,deepgram:false};
    this.#requireProject(projectId,who);
    return {enabled:true,mode:this.mode,box:!!p.connectors.box,pinecone:!!p.connectors.pinecone,deepgram:!!p.connectors.deepgram,
      streamingSpeech:false,bufferedCall:!!p.callResponder,previewArchive:!!p.previewArchive,voiceCapture:{maxBytes:p.caps.audioBytes,maxDurationMs:p.caps.audioMs,maxJsonBytes:voiceCaptureJsonLimit(p.caps.audioBytes)},
      usage:new DurableBudget(this.#state,p.binding,p.limits).usage(),limits:p.limits};
  }
  /** Read-only exact operator capability. Neither a configured connector nor
   * an arbitrary policy grants UI authority. Disclosure is not consent,
   * provider verification, admission or a budget reservation. */
  #replyCapability(p:HostProject){
    if(!p.connectors.deepgram||!(this.mode==='fixture'?p.fixtureReply:p.liveReply))
      fail(403,'sponsor_reply_unavailable','No authorized buffered reply operation is configured');
    const usage=this.#state.usage(p.binding,'deepgram'),limit=p.limits.deepgram;
    const remaining={operations:Math.max(0,limit.maxOperations-usage.operations),bytes:Math.max(0,limit.maxBytes-usage.bytes),speechChars:Math.max(0,limit.maxSpeechChars-usage.speechChars)};
    const configuredMaxChars=p.caps.speechChars??600;
    // Core charges the actual serialized UTF-8 JSON request, not just raw
    // characters. Six bytes per scalar plus the fixed JSON envelope is a
    // conservative usable cap; later requests still check their exact body.
    const maxSubmitChars=remaining.operations<1?0:Math.min(configuredMaxChars,remaining.speechChars,Math.max(0,Math.floor((remaining.bytes-Buffer.byteLength(JSON.stringify({text:''})))/6)));
    // Exhausting the dispatch budget does not revoke a current owner's
    // authority over an already delivered private audio result or consent.
    // The stable envelope qualifies that result; submitAvailable separately
    // describes readiness for a NEW synthesis, never an admission grant.
    return {enabled:true,mode:this.mode,authority:this.mode==='fixture'?'operator-fixture-speak-reply-v1':'operator-native-speak-reply-v1',
      scope:{projectId:p.binding.projectId,tenantId:p.binding.tenantId,actorId:p.binding.ownerId},
      limits:{maxChars:configuredMaxChars,maxAudioBytes:this.mode==='fixture'?FIXTURE_REPLY_AUDIO_BYTES:2*1024*1024,maxAudioMs:this.mode==='fixture'?FIXTURE_REPLY_AUDIO_MS:60_000},
      configuredMaxChars,maxSubmitChars,submitAvailable:maxSubmitChars>0,remaining};
  }
  async #run<T extends {evidence:SponsorEvidence}>(p:HostProject,who:Principal,reauthorize:Reauthorize,requestId:string,operation:(workflows:SponsorWorkflows,ctx:{projectId:string;tenantId:string;actorId:string;requestId:string})=>Promise<T>,preview?:SponsorPreviewAdmission,voice?:{records:SponsorRecords;guard:()=>Promise<void>}):Promise<T>{
    const b=p.binding,ctx={projectId:b.projectId,tenantId:b.tenantId,actorId:b.ownerId,requestId};let claimed=false;
    const check=async()=>{await this.#fresh(p,who,reauthorize);await voice?.guard();};
    const journal={claim:async(a:Readonly<WorkflowAdmission>)=>{
      await check();
      if(a.requestId!==requestId||a.actorId!==who.id)return false;
      claimed=this.#state.claim(b,a,this.mode,preview);return claimed;
    }};
    const policy=async(a:Readonly<SponsorAuthorization>)=>{
      if(a.requestId!==requestId||a.actorId!==who.id||a.projectId!==b.projectId||a.tenantId!==b.tenantId)return false;
      await check();
      if(preview)this.#state.approvedPreview(b,preview);
      const allowed=await this.#policy(a);
      if(allowed!==true)return false;
      await check();
      if(preview)this.#state.approvedPreview(b,preview);
      return true;
    };
    const workflows=new SponsorWorkflows({scope:b,mode:this.mode,connectors:p.connectors,records:voice?.records??(preview?this.#state.previewRecords(b,preview):this.#state.records(b)),budget:new DurableBudget(this.#state,b,p.limits,preview),journal,policy,caps:p.caps,now:this.#now});
    try{
      const output=await operation(workflows,ctx);
      await check();
      if(!claimed)fail(409,'sponsor_outcome_uncertain','Missing sponsor admission');
      this.#state.complete(b,requestId,output.evidence,preview);
      return output;
    }catch(error){if(claimed)this.#state.uncertain(b,requestId);mapped(error);}
  }
  close(){this.#calls.close();}
  async handle(projectId:string,who:Principal,method:string,segments:readonly string[],raw:unknown,reauthorize:Reauthorize):Promise<{status:number;body:unknown}>{
    const path=segments.join('/');
    if(method==='GET'&&path==='')return {status:200,body:this.capabilities(projectId,who)};
    const p=this.#requireProject(projectId,who),b=p.binding;
    await this.#fresh(p,who,reauthorize);
    if(path==='voice/call/capability'&&method==='GET'){
      const usage=this.#state.usage(b,'deepgram'),limit=p.limits.deepgram;
      const available=!!p.callResponder&&p.caps.audioMs!>=80&&p.caps.audioBytes!>=2604&&limit.maxOperations-usage.operations>=2&&limit.maxAudioMs-usage.audioMs>=80&&limit.maxSpeechChars-usage.speechChars>0;
      return {status:200,body:{available,mode:available?this.mode:'disabled',transport:'buffered-http',limits:CALL_LIMITS}};
    }
    if(path.startsWith('voice/call/')&&method==='POST'){
      if(!p.callResponder)fail(503,'call_unavailable','No authorized conversation host is connected.');
      const available=()=>{const u=this.#state.usage(b,'deepgram'),l=p.limits.deepgram;return p.caps.audioMs!>=80&&p.caps.audioBytes!>=2604&&l.maxOperations-u.operations>=2&&l.maxAudioMs-u.audioMs>=80&&l.maxSpeechChars-u.speechChars>0;};
      const privateSelector=(raw:unknown)=>isObject(raw)&&raw.kind==='private-project-focus';
      const canonical=(raw:unknown)=>verifyCanonicalSelection(projectId,raw,s=>this.core.getSurface(projectId,s));
      const call={binding:b,mode:this.mode,responder:p.callResponder,maxAudioBytes:p.caps.audioBytes!,maxAudioMs:p.caps.audioMs!,maxChars:p.caps.speechChars??600,
        current:()=>this.#fresh(p,who,reauthorize),
        verifySelection:(raw:unknown)=>{
          if(!privateSelector(raw))return canonical(raw);
          const focus=this.#privateFocus?.(projectId,who,raw);
          if(!focus)fail(409,'call_focus_stale','The private preview focus is no longer current.');
          const selected=protocolBoundary(parseSelection,focus,'private project focus');
          if(selected.projectId!==projectId)fail(403,'call_focus_scope','The private preview focus belongs to another project.');
          return selected;
        },
        canPreserveSelection:(raw:unknown)=>!privateSelector(raw)&&canonical(raw)!==null};
      if(path==='voice/call/start'){if(!available())fail(403,'call_budget_exhausted','Call allowance exhausted.');return {status:201,body:this.#calls.start(call,raw)};}
      if(path==='voice/call/interrupt')return {status:200,body:this.#calls.interrupt(call,raw)};
      if(path==='voice/call/stop')return {status:200,body:this.#calls.stop(call,raw)};
      if(path==='voice/call/correction'){
        const result=this.#calls.preserveCorrection(call,raw,draft=>this.core.preserveReviewedVoiceCorrection(projectId,who.id,draft.draftId,draft.transcript,draft.selection));
        return {status:result.replayed?200:201,body:result};
      }
      if(path==='voice/call/turn'){
        if(!available())fail(403,'call_budget_exhausted','Call allowance exhausted.');
        const output=await this.#calls.turn(call,raw,async(media,guard,value)=>{
          if(media.kind==='capture'&&Buffer.isBuffer(value)){
            const out=await this.#run(p,who,reauthorize,media.requestId,(w,c)=>w.transcribeUtterance(c,{utteranceId:media.resourceId,expectedRevision:1,bytes:value}),undefined,{records:media.records,guard});
            return out.transcript.transcript;
          }
          if(media.kind==='reply'&&typeof value==='string'){
            const out=await this.#run(p,who,reauthorize,media.requestId,(w,c)=>w.speakReply(c,{replyId:media.resourceId,expectedRevision:1}),undefined,{records:media.records,guard});
            return out.audio;
          }
          fail(500,'call_media_invalid','Call media mismatch.');
        });
        return {status:200,body:output};
      }
      fail(404,'not_found','Not found');
    }
    if(method==='GET'){
      if(segments.length===3&&segments[0]==='voice'&&segments[1]==='replies'&&segments[2]==='capability')return {status:200,body:this.#replyCapability(p)};
      if(path==='artifacts/checkpoints'){if(!p.connectors.box)fail(503,'sponsor_disabled','Box archive is not configured');return {status:200,body:{checkpoints:this.#state.listCheckpoints(b,this.mode)}};}
      if(path==='memory/sources')return {status:200,body:{sources:this.#state.eligibleRequirements(b)}};
      if(segments.length===2&&segments[0]==='operations')return {status:200,body:{operation:this.#state.operation(b,id(segments[1],'requestId'))}};
      fail(404,'not_found','Not found');
    }
    if(method!=='POST')fail(404,'not_found','Not found');
    const body=asObject(raw);
    const ok=(value:unknown,status=200)=>({status,body:value});
    const requestId=()=>id(body.requestId,'requestId');
    const expected=()=>revision(body.expectedRevision,'expectedRevision');
    try{
      switch(path){
        case 'artifacts/checkpoints/prepare':{
          if(!p.connectors.box)fail(503,'sponsor_disabled','Box archive is not configured');
          onlyKeys(body,[]);
          return ok({candidate:this.#state.prepareCheckpoint(b,p.caps.artifactBytes!)});
        }
        case 'artifacts/checkpoints/approve':{
          if(!p.connectors.box)fail(503,'sponsor_disabled','Box archive is not configured');
          onlyKeys(body,['expectedProjectRevision','sha256','confirm']);
          return ok({checkpoint:this.#state.approveCheckpoint(b,this.mode,{expectedProjectRevision:revision(body.expectedProjectRevision,'expectedProjectRevision'),sha256:digest(body.sha256),confirm:body.confirm===true},p.caps.artifactBytes!)},201);
        }
        case 'artifacts/checkpoints/archive':
        case 'artifacts/checkpoints/retrieve':{
          if(!p.connectors.box)fail(503,'sponsor_disabled','Box archive is not configured');
          onlyKeys(body,['requestId','artifactId','expectedRevision']);
          const input={artifactId:id(body.artifactId,'artifactId'),expectedRevision:expected()},r=requestId();
          const source=this.#state.requireCheckpoint(b,input.artifactId,input.expectedRevision,this.mode);
          const archive=path==='artifacts/checkpoints/archive';
          if(source.summary.status!==(archive?'approved':'archived'))
            fail(409,'sponsor_checkpoint_unavailable','Checkpoint is not ready for that operation; do not repeat an archive with an uncertain result');
          // Use the exact owner-approved bytes privately bound to this checkpoint;
          // clients cannot supply data, a Box ID, a folder or a provider URL.
          const guard=async()=>{this.#state.requireCheckpoint(b,input.artifactId,input.expectedRevision,this.mode);};
          const records=this.#state.checkpointRecords(b,input.artifactId,input.expectedRevision,this.mode);
          if(archive){
            const out=await this.#run(p,who,reauthorize,r,(w,c)=>w.archiveArtifact(c,{...input,bytes:Buffer.from(source.content,'utf8')}),undefined,{guard,records});
            return ok({checkpoint:this.#state.requireCheckpoint(b,input.artifactId,input.expectedRevision,this.mode).summary,evidence:out.evidence});
          }
          const out=await this.#run(p,who,reauthorize,r,(w,c)=>w.retrieveArtifact(c,input),undefined,{guard,records});
          return ok({checkpoint:source.summary,bytesBase64:out.bytes.toString('base64'),evidence:out.evidence});
        }
        case 'artifacts/preview/prepare':
        case 'artifacts/preview/approve':{
          const config=p.previewArchive;
          if(this.mode!=='fixture'||!config)fail(403,'sponsor_preview_unavailable','No authorized fixture preview archive configured');
          const selectors:PreviewArchiveInput={expectedProjectRevision:revision(body.expectedProjectRevision,'expectedProjectRevision'),expectedSurfaceRevision:revision(body.expectedSurfaceRevision,'expectedSurfaceRevision'),manifestSha256:digest(body.manifestSha256),verificationId:id(body.verificationId,'verificationId')};
          if(path==='artifacts/preview/prepare'){
            onlyKeys(body,['expectedProjectRevision','expectedSurfaceRevision','manifestSha256','verificationId']);
            return ok({candidate:this.#state.preparePreview(b,config,selectors,p.caps.artifactBytes!)});
          }
          onlyKeys(body,['expectedProjectRevision','expectedSurfaceRevision','manifestSha256','verificationId','sourceFingerprint','confirm']);
          if(body.confirm!==true)fail(403,'sponsor_approval_required','Explicit owner approval of the exact preview descriptor required');
          return ok({artifact:this.#state.approvePreview(b,config,selectors,digest(body.sourceFingerprint),p.caps.artifactBytes!)},201);
        }
        case 'artifacts/preview/archive':
        case 'artifacts/preview/retrieve':
        case 'artifacts/preview/revoke':{
          const config=p.previewArchive;
          if(this.mode!=='fixture'||!config)fail(403,'sponsor_preview_unavailable','No authorized fixture preview archive configured');
          onlyKeys(body,path==='artifacts/preview/revoke'?['artifactId','expectedRevision','approvalId']:['requestId','artifactId','expectedRevision','approvalId']);
          const preview:SponsorPreviewAdmission={artifactId:id(body.artifactId,'artifactId'),revision:expected(),approvalId:id(body.approvalId,'approvalId'),config,maxBytes:p.caps.artifactBytes!};
          if(path==='artifacts/preview/revoke'){this.#state.revokePreview(b,preview);return ok({status:'revoked'});}
          const source=this.#state.approvedPreview(b,preview),input={artifactId:preview.artifactId,expectedRevision:preview.revision};
          if(path==='artifacts/preview/archive')return ok(await this.#run(p,who,reauthorize,requestId(),(w,c)=>w.archiveArtifact(c,{...input,bytes:source.bytes}),preview));
          const out=await this.#run(p,who,reauthorize,requestId(),(w,c)=>w.retrieveArtifact(c,input),preview);
          return ok({bytesBase64:out.bytes.toString('base64'),evidence:out.evidence});
        }
        case 'artifacts/approve':{
          onlyKeys(body,['surfaceId','expectedSurfaceRevision','filename','mimeType','bytesBase64']);
          const bts=bytes(body.bytesBase64,p.caps.artifactBytes);
          const artifact=this.#state.approveArtifact(b,{surfaceId:id(body.surfaceId,'surfaceId'),surfaceRevision:revision(body.expectedSurfaceRevision,'expectedSurfaceRevision'),filename:fileName(body.filename),mimeType:mimeType(body.mimeType),sha256:sha(bts),size:bts.length});
          return ok({artifact},201);
        }
        case 'artifacts/revoke':{
          onlyKeys(body,['artifactId','expectedRevision']);this.#state.revokeArtifact(b,id(body.artifactId,'artifactId'),expected());return ok({status:'revoked'});
        }
        case 'artifacts/archive':{
          onlyKeys(body,['requestId','artifactId','expectedRevision','bytesBase64']);
          const input={artifactId:id(body.artifactId,'artifactId'),expectedRevision:expected(),bytes:bytes(body.bytesBase64,p.caps.artifactBytes)};
          return ok(await this.#run(p,who,reauthorize,requestId(),(w,c)=>w.archiveArtifact(c,input)));
        }
        case 'artifacts/retrieve':{
          onlyKeys(body,['requestId','artifactId','expectedRevision']);
          const input={artifactId:id(body.artifactId,'artifactId'),expectedRevision:expected()};
          const out=await this.#run(p,who,reauthorize,requestId(),(w,c)=>w.retrieveArtifact(c,input));
          return ok({bytesBase64:out.bytes.toString('base64'),evidence:out.evidence});
        }
        case 'memory/approve':{
          onlyKeys(body,['requirementId','expectedRevision']);return ok({approval:this.#state.approveMemory(b,id(body.requirementId,'requirementId'),expected())},201);
        }
        case 'memory/revoke':{
          onlyKeys(body,['requirementId','expectedRevision']);this.#state.revokeMemory(b,id(body.requirementId,'requirementId'),expected());return ok({status:'revoked'});
        }
        case 'memory/index':{
          // One exact approved requirement revision per request. This permits
          // a single durable resource fence rather than overlapping batches.
          onlyKeys(body,['requestId','requirementId','expectedRevision']);
          const ref={kind:'correction' as const,sourceId:id(body.requirementId,'requirementId'),expectedRevision:expected()};
          return ok(await this.#run(p,who,reauthorize,requestId(),(w,c)=>w.indexApprovedMemory(c,[ref])));
        }
        case 'memory/readback':{
          if(this.mode!=='fixture')fail(403,'sponsor_readback_unavailable','Readback is synthetic fixture only');
          onlyKeys(body,['requestId','requirementId','expectedRevision','approvalId']);
          const ref={kind:'correction' as const,sourceId:id(body.requirementId,'requirementId'),expectedRevision:expected(),approvalId:id(body.approvalId,'approvalId')};
          return ok(await this.#run(p,who,reauthorize,requestId(),(w,c)=>w.readbackApprovedMemory(c,ref)));
        }
        case 'memory/search':{
          onlyKeys(body,['requestId','query','topK']);
          const topK=body.topK===undefined?5:revision(body.topK,'topK');
          const input={query:str(body.query,'query',4000),topK,kind:'correction' as const};
          return ok(await this.#run(p,who,reauthorize,requestId(),(w,c)=>w.searchApprovedMemory(c,input)));
        }
        case 'voice/captures/register':{
          onlyKeys(body,['utteranceId','revision','bytesBase64','selfRecorded']);
          if(body.selfRecorded!==true)fail(403,'sponsor_consent_required','Register only your own self-recorded single-speaker WAV');
          const {bytes:bts,durationMs}=decodeVoiceCapture(body.bytesBase64,p.caps.audioBytes,p.caps.audioMs);
          return ok({capture:this.#state.registerCapture(b,{utteranceId:id(body.utteranceId,'utteranceId'),revision:revision(body.revision),sha256:sha(bts),size:bts.length,durationMs})},201);
        }
        case 'voice/captures/transcribe':{
          onlyKeys(body,['requestId','utteranceId','expectedRevision','bytesBase64']);
          const {bytes:bts}=decodeVoiceCapture(body.bytesBase64,p.caps.audioBytes,p.caps.audioMs);
          const input={utteranceId:id(body.utteranceId,'utteranceId'),expectedRevision:expected(),bytes:bts};
          return ok(await this.#run(p,who,reauthorize,requestId(),(w,c)=>w.transcribeUtterance(c,input)));
        }
        case 'voice/replies/approve':{
          onlyKeys(body,['replyId','revision','text']);
          const reply=str(body.text,'reply',2000);
          if([...reply].length>(p.caps.speechChars??600))fail(413,'sponsor_speech_limit','Reply exceeds configured speech length');
          return ok({reply:this.#state.registerReply(b,{replyId:id(body.replyId,'replyId'),revision:revision(body.revision),text:reply})},201);
        }
        case 'voice/replies/speak':{
          onlyKeys(body,['requestId','replyId','expectedRevision']);
          const input={replyId:id(body.replyId,'replyId'),expectedRevision:expected()};
          const out=await this.#run(p,who,reauthorize,requestId(),async(w,c)=>{const reply=await w.speakReply(c,input);if(reply.audio.byteLength>2*1024*1024)fail(413,'sponsor_audio_limit','Speech response exceeds private HTTP output cap');return reply;});
          return ok({audioBase64:out.audio.toString('base64'),mimeType:out.mimeType,evidence:out.evidence});
        }
        case 'voice/consents/grant':{
          onlyKeys(body,['consentId','sha256','confirm']);if(body.confirm!==true)fail(403,'sponsor_consent_required','Explicit consent for this exact registered content is required');
          return ok({consent:this.#state.grantConsent(b,id(body.consentId,'consentId'),digest(body.sha256),this.#now())});
        }
        case 'voice/consents/revoke':{
          onlyKeys(body,['consentId']);this.#state.revokeConsent(b,id(body.consentId,'consentId'));return ok({status:'revoked'});
        }
        default:fail(404,'not_found','Not found');
      }
    }catch(error){mapped(error);}
  }
}
