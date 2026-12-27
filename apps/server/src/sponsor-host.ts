import { createHash } from 'node:crypto';
import { IntegrationError,SponsorBudget,SponsorWorkflows } from '@merlin/integrations';
import type { SponsorAuthorization,SponsorEvidence,SponsorLimit,SponsorPolicy,SponsorUsage,SponsorWorkflowsConfig,WorkflowAdmission } from '@merlin/integrations';
import { CoreError,fail } from './errors.ts';
import type { CoreStore } from './store.ts';
import { sponsorTenant } from './sponsor-state.ts';
import type { SponsorBinding,SponsorState } from './sponsor-state.ts';
import type { Authenticator,Principal } from './types.ts';
import { asObject,id,onlyKeys,revision,str } from './validation.ts';

const HTTP_BYTES=80*1024;
const sha=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
type Providers='box'|'pinecone'|'deepgram';
const providers=['box','pinecone','deepgram'] as const;
type Reauthorize=()=>Promise<Principal>;
export interface SponsorHostProject {
  projectId:string;ownerId:string;
  connectors:SponsorWorkflowsConfig['connectors'];
  limits:Readonly<Record<Providers,SponsorLimit>>;
  caps?:SponsorWorkflowsConfig['caps'];
}
export interface SponsorHostConfig {
  mode:'fixture'|'live';
  projects:readonly SponsorHostProject[];
  /** Trusted host decision, called for every exact admit/provider/delivery.
   * No HTTP client can supply a connector or authorization policy. */
  authorize:SponsorPolicy;
  now?:()=>number;
}
interface HostProject {binding:SponsorBinding;connectors:SponsorWorkflowsConfig['connectors'];limits:Readonly<Record<Providers,SponsorLimit>>;caps:NonNullable<SponsorWorkflowsConfig['caps']>}

class DurableBudget extends SponsorBudget {
  private readonly state:SponsorState;private readonly binding:SponsorBinding;private readonly limits:Readonly<Record<Providers,SponsorLimit>>;
  constructor(state:SponsorState,binding:SponsorBinding,limits:Readonly<Record<Providers,SponsorLimit>>){super(limits);this.state=state;this.binding=binding;this.limits=limits;}
  override reserve(provider:Providers,usage:SponsorUsage):void{this.state.reserve(this.binding,provider,usage,this.limits[provider]);}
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
/** This first HTTP slice measures actual PCM mono WAV frames, never trusts
 * client-reported durations. Other codecs need a trusted decoder first. */
function wavDuration(b:Buffer):number{
  if(b.length<44||b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE'||b.readUInt32LE(4)+8!==b.length)
    fail(400,'invalid_audio','Expected complete PCM WAV recording');
  let pos=12,rate=0,frameBytes=0,dataBytes=-1;
  while(pos+8<=b.length){
    const name=b.toString('ascii',pos,pos+4),length=b.readUInt32LE(pos+4);pos+=8;
    if(pos+length>b.length)fail(400,'invalid_audio','Truncated WAV chunk');
    if(name==='fmt '){
      if(rate||length!==16||b.readUInt16LE(pos)!==1||b.readUInt16LE(pos+2)!==1||b.readUInt16LE(pos+14)!==16)
        fail(400,'invalid_audio','Expected mono 16-bit PCM WAV');
      rate=b.readUInt32LE(pos+4);frameBytes=b.readUInt16LE(pos+12);
      if(rate<8000||rate>48000||frameBytes!==2||b.readUInt32LE(pos+8)!==rate*frameBytes)fail(400,'invalid_audio','Invalid WAV sample rate or frame size');
    } else if(name==='data'){
      if(dataBytes!==-1)fail(400,'invalid_audio','Duplicate WAV data chunk');dataBytes=length;
    }
    pos+=length+(length%2);
  }
  if(pos!==b.length||!rate||dataBytes<=0||dataBytes%frameBytes!==0)fail(400,'invalid_audio','Invalid WAV frame data');
  return Math.ceil((dataBytes/frameBytes)/rate*1000);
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
  constructor(core:CoreStore,auth:Authenticator,config:SponsorHostConfig){
    this.core=core;const mode=config.mode;
    if(mode!=='fixture'&&mode!=='live')throw new Error('Explicit sponsor host mode required');
    if(mode==='fixture'&&auth.mode!=='local-fixture'||mode==='live'&&auth.mode!=='external')throw new Error('Sponsor host mode does not match authentication mode');
    if(typeof config.authorize!=='function')throw new Error('Sponsor host needs explicit operation authorization policy');
    this.#mode=mode;this.#policy=config.authorize;this.#now=config.now??Date.now;this.#state=core.sponsorState;
    for(const item of config.projects){
      const projectId=id(item.projectId,'project'),ownerId=id(item.ownerId,'owner'),projectScope=core.projectScope(projectId);
      if(this.mode==='live'&&!projectScope)throw new Error('Live sponsors need a verified tenant-scoped project');
      if(this.mode==='fixture'&&projectScope!==null)throw new Error('Synthetic sponsors require an unscoped local fixture project');
      const binding=Object.freeze({projectId,ownerId,tenantId:sponsorTenant(projectScope,ownerId)});
      this.#state.assertBinding(binding);
      if(this.#projects.has(projectId))throw new Error('Ambiguous sponsor configuration for project');
      const connectors=copyConnectors(item.connectors);
      const limits=Object.freeze(Object.fromEntries(providers.map(p=>[p,Object.freeze({...item.limits[p]})])) as Record<Providers,SponsorLimit>);
      const caps=Object.freeze({...item.caps,artifactBytes:Math.min(HTTP_BYTES,item.caps?.artifactBytes??HTTP_BYTES),audioBytes:Math.min(HTTP_BYTES,item.caps?.audioBytes??HTTP_BYTES)});
      const project={binding,connectors,limits,caps};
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
  capabilities(projectId:string,who:Principal){
    const p=this.#projects.get(projectId);
    if(!p)return {enabled:false,mode:'disabled',box:false,pinecone:false,deepgram:false};
    this.#requireProject(projectId,who);
    return {enabled:true,mode:this.mode,box:!!p.connectors.box,pinecone:!!p.connectors.pinecone,deepgram:!!p.connectors.deepgram,
      streamingSpeech:false,usage:new DurableBudget(this.#state,p.binding,p.limits).usage(),limits:p.limits};
  }
  async #run<T extends {evidence:SponsorEvidence}>(p:HostProject,who:Principal,reauthorize:Reauthorize,requestId:string,operation:(workflows:SponsorWorkflows,ctx:{projectId:string;tenantId:string;actorId:string;requestId:string})=>Promise<T>):Promise<T>{
    const b=p.binding,ctx={projectId:b.projectId,tenantId:b.tenantId,actorId:b.ownerId,requestId};let claimed=false;
    const check=async()=>this.#fresh(p,who,reauthorize);
    const journal={claim:async(a:Readonly<WorkflowAdmission>)=>{
      await check();
      if(a.requestId!==requestId||a.actorId!==who.id)return false;
      claimed=this.#state.claim(b,a,this.mode);return claimed;
    }};
    const policy=async(a:Readonly<SponsorAuthorization>)=>{
      if(a.requestId!==requestId||a.actorId!==who.id||a.projectId!==b.projectId||a.tenantId!==b.tenantId)return false;
      await check();
      const allowed=await this.#policy(a);
      if(allowed!==true)return false;
      await check();
      return true;
    };
    const workflows=new SponsorWorkflows({scope:b,mode:this.mode,connectors:p.connectors,records:this.#state.records(b),budget:new DurableBudget(this.#state,b,p.limits),journal,policy,caps:p.caps,now:this.#now});
    try{
      const output=await operation(workflows,ctx);
      await check();
      if(!claimed)fail(409,'sponsor_outcome_uncertain','Missing sponsor admission');
      this.#state.complete(b,requestId,output.evidence);
      return output;
    }catch(error){if(claimed)this.#state.uncertain(b,requestId);mapped(error);}
  }
  async handle(projectId:string,who:Principal,method:string,segments:readonly string[],raw:unknown,reauthorize:Reauthorize):Promise<{status:number;body:unknown}>{
    const path=segments.join('/');
    if(method==='GET'&&path==='')return {status:200,body:this.capabilities(projectId,who)};
    const p=this.#requireProject(projectId,who),b=p.binding;
    await this.#fresh(p,who,reauthorize);
    if(method==='GET'){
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
        case 'memory/search':{
          onlyKeys(body,['requestId','query','topK']);
          const topK=body.topK===undefined?5:revision(body.topK,'topK');
          const input={query:str(body.query,'query',4000),topK,kind:'correction' as const};
          return ok(await this.#run(p,who,reauthorize,requestId(),(w,c)=>w.searchApprovedMemory(c,input)));
        }
        case 'voice/captures/register':{
          onlyKeys(body,['utteranceId','revision','bytesBase64','selfRecorded']);
          if(body.selfRecorded!==true)fail(403,'sponsor_consent_required','Register only your own self-recorded single-speaker WAV');
          const bts=bytes(body.bytesBase64,p.caps.audioBytes),durationMs=wavDuration(bts);
          if(durationMs>(p.caps.audioMs??60_000))fail(413,'sponsor_audio_limit','Recording exceeds configured duration');
          return ok({capture:this.#state.registerCapture(b,{utteranceId:id(body.utteranceId,'utteranceId'),revision:revision(body.revision),sha256:sha(bts),size:bts.length,durationMs})},201);
        }
        case 'voice/captures/transcribe':{
          onlyKeys(body,['requestId','utteranceId','expectedRevision','bytesBase64']);
          const bts=bytes(body.bytesBase64,p.caps.audioBytes);wavDuration(bts);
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
