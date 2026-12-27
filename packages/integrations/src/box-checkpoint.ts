/** Offline server-side handoff of already approved, Box-pinned artifacts.
 * No provider identifiers, source paths, prompts, additional authority or
 * execution are accepted from the caller. The existing sponsor workflow is
 * the sole transport, budget and immutable admission boundary. */
import {createHash} from 'node:crypto';
import {boundedId,invalid,IntegrationError,projectScope,type ProjectScope} from './http.ts';
import {SponsorWorkflows,type SponsorContext,type SponsorEvidence,type SponsorRecords,type CanonicalArtifact,type ArtifactPin} from './workflows.ts';

type MaybePromise<T>=T|Promise<T>;
export interface CheckpointReference {id:string;revision:number}
export interface ApprovedCheckpoint extends ProjectScope {
  id:string;revision:number;approvalId:string;status:'approved'|'revoked'|'superseded'|'proposed';
  artifact:CheckpointReference;requirements:readonly CheckpointReference[];evidence:readonly CheckpointReference[];
}
export interface CheckpointRequirement extends ProjectScope,CheckpointReference {
  status:'approved'|'revoked'|'superseded'|'proposed';approvalId:string;sha256:string;
}
export interface CheckpointEvidence extends ProjectScope,CheckpointReference {
  status:'verified'|'revoked'|'stale';sha256:string;
  artifact:CheckpointReference&{sha256:string};requirement:CheckpointReference;
}
export interface BoxCheckpointCatalog {
  checkpoint:(scope:Readonly<ProjectScope>,id:string,revision:number)=>MaybePromise<ApprovedCheckpoint|null>;
  requirement:(scope:Readonly<ProjectScope>,id:string,revision:number)=>MaybePromise<CheckpointRequirement|null>;
  evidence:(scope:Readonly<ProjectScope>,id:string,revision:number)=>MaybePromise<CheckpointEvidence|null>;
}
export type BoxCheckpointStage='prepare'|'archive'|'restore';
export interface BoxCheckpointConfig {
  scope:ProjectScope;workflow:SponsorWorkflows;catalog:BoxCheckpointCatalog;
  records:Pick<SponsorRecords,'artifact'|'artifactPin'>;
  /** Trusted host independently checks current project owner/agent delegation
   * for this exact checkpoint, and existing workflow policy checks every
   * artifact operation. Delegation is not created by a checkpoint. */
  authorize:(scope:Readonly<SponsorContext>,checkpoint:Readonly<CheckpointReference>,stage:BoxCheckpointStage)=>MaybePromise<boolean>;
}
export interface BoxCheckpointManifest extends ProjectScope {
  schema:1;kind:'merlin-box-checkpoint';checkpoint:CheckpointReference&{approvalId:string};
  artifact:CheckpointReference&{approvalId:string;sha256:string;size:number;pinId:string};
  requirements:readonly (CheckpointReference&{approvalId:string;sha256:string})[];
  evidence:readonly (CheckpointReference&{sha256:string;requirement:CheckpointReference})[];
  handoff:{summary:string;next:'review-approved-artifact';actionAuthority:'none'};
}
export interface PreparedBoxCheckpoint {
  manifest:BoxCheckpointManifest;bytes:Buffer;sha256:string;
  /** Candidate canonical approval descriptor; does not create an approval. */
  artifact:Omit<CanonicalArtifact,'approvalId'|'status'>;
}
const sha=(x:string|Uint8Array)=>createHash('sha256').update(x).digest('hex');
const same=(a:ProjectScope,b:ProjectScope)=>a.tenantId===b.tenantId&&a.projectId===b.projectId;
const maxManifestBytes=16*1024;
function revision(v:unknown){if(!Number.isSafeInteger(v)||Number(v)<0)invalid('box','Invalid checkpoint revision.');return Number(v);}
function digest(v:unknown){if(typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v))invalid('box','Invalid canonical checkpoint digest.');return v;}
function reference(v:CheckpointReference):CheckpointReference{
  if(!v)invalid('box','Missing checkpoint reference.');
  return {id:boundedId(v.id,'box','checkpoint reference'),revision:revision(v.revision)};
}
function sameRef(a:CheckpointReference,b:CheckpointReference){return a.id===b.id&&a.revision===b.revision;}
function list(v:readonly CheckpointReference[],limit:number){
  if(!Array.isArray(v)||v.length<1||v.length>limit)invalid('box','Invalid checkpoint reference count.');
  const refs=v.map(reference).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  if(new Set(refs.map(x=>x.id)).size!==refs.length)invalid('box','Duplicate checkpoint reference.');
  return refs;
}
function approved(v:unknown){if(v!=='approved')throw new IntegrationError('box','approval_required','Checkpoint record is not currently approved.');}
function missing():never{throw new IntegrationError('box','unavailable','Required canonical checkpoint record is missing.');}
function mismatch():never{throw new IntegrationError('box','integrity','Checkpoint canonical identity or digest did not validate.');}
function restricted():never{throw new IntegrationError('box','restricted','Checkpoint record is outside the admitted project scope.');}

export class BoxCheckpointHandoff {
  readonly #scope:Readonly<ProjectScope>;readonly #workflow:SponsorWorkflows;
  readonly #catalog:BoxCheckpointCatalog;readonly #records:BoxCheckpointConfig['records'];readonly #authorize:BoxCheckpointConfig['authorize'];
  constructor(config:BoxCheckpointConfig){
    const scope=projectScope(config.scope,'box');
    if(!(config.workflow instanceof SponsorWorkflows)||config.workflow.capabilities().mode!=='fixture'||
      !config.workflow.capabilities().box||typeof config.authorize!=='function'||
      typeof config.catalog?.checkpoint!=='function'||typeof config.catalog.requirement!=='function'||typeof config.catalog.evidence!=='function'||
      typeof config.records?.artifact!=='function'||typeof config.records.artifactPin!=='function')
      invalid('box','A configured offline Box workflow and trusted checkpoint catalog are required.');
    this.#scope=scope;this.#workflow=config.workflow;
    this.#catalog=Object.freeze({checkpoint:config.catalog.checkpoint.bind(config.catalog),requirement:config.catalog.requirement.bind(config.catalog),evidence:config.catalog.evidence.bind(config.catalog)});
    this.#records=Object.freeze({artifact:config.records.artifact.bind(config.records),artifactPin:config.records.artifactPin.bind(config.records)});
    this.#authorize=config.authorize;
  }
  #context(ctx:SponsorContext):Readonly<SponsorContext>{
    if(!same(projectScope(ctx,'box'),this.#scope))restricted();
    return Object.freeze({...this.#scope,actorId:boundedId(ctx.actorId,'box','actor'),requestId:boundedId(ctx.requestId,'box','request')});
  }
  async #allow(ctx:Readonly<SponsorContext>,ref:Readonly<CheckpointReference>,stage:BoxCheckpointStage){
    let allowed=false;try{allowed=await this.#authorize(ctx,ref,stage)===true;}catch{/* fail closed */}
    if(!allowed)throw new IntegrationError('box','approval_required','Checkpoint operation is not authorized.');
  }
  async #read<T extends ProjectScope>(ctx:Readonly<SponsorContext>,ref:Readonly<CheckpointReference>,stage:BoxCheckpointStage,fn:()=>MaybePromise<T|null>):Promise<T>{
    await this.#allow(ctx,ref,stage);
    let out:T|null;try{out=structuredClone(await fn());}catch{throw new IntegrationError('box','unavailable','Canonical checkpoint store could not be read.');}
    await this.#allow(ctx,ref,stage);
    if(!out)missing();if(!same(out,this.#scope))restricted();
    return out;
  }
  async #prepare(ctx:Readonly<SponsorContext>,ref:Readonly<CheckpointReference>,stage:BoxCheckpointStage):Promise<PreparedBoxCheckpoint>{
    const read=<T extends ProjectScope>(f:()=>MaybePromise<T|null>)=>this.#read(ctx,ref,stage,f);
    const c=await read(()=>this.#catalog.checkpoint(this.#scope,ref.id,ref.revision));
    if(!sameRef(c,ref))mismatch();approved(c.status);
    const approvalId=boundedId(c.approvalId,'box','checkpoint approval'),ar=reference(c.artifact);
    const reqs=list(c.requirements,8),evs=list(c.evidence,16);
    const a=await read(()=>this.#records.artifact(this.#scope,ar.id,ar.revision));
    if(a.artifactId!==ar.id||a.revision!==ar.revision)mismatch();approved(a.status);
    const pin=await read(()=>this.#records.artifactPin(this.#scope,ar.id,ar.revision));
    const artifactApproval=boundedId(a.approvalId,'box','artifact approval'),artifactHash=digest(a.sha256);
    if(!Number.isSafeInteger(a.size)||a.size<1||a.size>8*1024*1024)invalid('box','Artifact is outside checkpoint bounds.');
    if(pin.artifactId!==ar.id||pin.revision!==ar.revision||pin.approvalId!==artifactApproval||pin.sha256!==artifactHash||
      pin.size!==a.size||!pin.privateBox||!same(pin.privateBox,this.#scope)||pin.privateBox.id!==ar.id||
      pin.privateBox.revision!==ar.revision||pin.privateBox.sha256!==artifactHash||pin.privateBox.size!==a.size)mismatch();
    const pinId=boundedId(pin.pinId,'box','artifact pin');
    const requirements:BoxCheckpointManifest['requirements'][number][]=[];
    for(const r of reqs){
      const q=await read(()=>this.#catalog.requirement(this.#scope,r.id,r.revision));
      if(!sameRef(q,r))mismatch();approved(q.status);
      requirements.push({...r,approvalId:boundedId(q.approvalId,'box','requirement approval'),sha256:digest(q.sha256)});
    }
    const evidence:BoxCheckpointManifest['evidence'][number][]=[];
    for(const e of evs){
      const v=await read(()=>this.#catalog.evidence(this.#scope,e.id,e.revision));
      if(!sameRef(v,e)||v.status!=='verified'||!v.artifact||!sameRef(v.artifact,ar)||v.artifact.sha256!==artifactHash||
        !v.requirement||!reqs.some(r=>sameRef(r,v.requirement)))mismatch();
      evidence.push({...e,sha256:digest(v.sha256),requirement:reference(v.requirement)});
    }
    const manifest:BoxCheckpointManifest={tenantId:this.#scope.tenantId,projectId:this.#scope.projectId,schema:1,kind:'merlin-box-checkpoint',
      checkpoint:{...ref,approvalId},artifact:{...ar,approvalId:artifactApproval,sha256:artifactHash,size:a.size,pinId},
      requirements,evidence,handoff:{summary:'Restore the approved artifact at revision '+ar.revision+' and review '+requirements.length+' approved requirement reference(s) and '+evidence.length+' verified evidence reference(s).',next:'review-approved-artifact',actionAuthority:'none'}};
    const bytes=Buffer.from(JSON.stringify(manifest),'utf8');
    if(bytes.length>maxManifestBytes)throw new IntegrationError('box','too_large','Checkpoint manifest exceeds its bound.');
    const manifestHash=sha(bytes),artifactId='checkpoint-'+sha(JSON.stringify([this.#scope.tenantId,this.#scope.projectId,ref.id,ref.revision]));
    if(artifactId===ar.id)invalid('box','Checkpoint cannot reference itself.');
    return {manifest,bytes,sha256:manifestHash,artifact:{...this.#scope,artifactId,revision:ref.revision,kind:'checkpoint-manifest',filename:'checkpoint.json',mimeType:'application/json',sha256:manifestHash,size:bytes.length}};
  }
  async prepare(ctx:SponsorContext,input:CheckpointReference):Promise<PreparedBoxCheckpoint>{
    return this.#prepare(this.#context(ctx),Object.freeze(reference(input)),'prepare');
  }
  async #manifestApproval(ctx:Readonly<SponsorContext>,ref:Readonly<CheckpointReference>,stage:BoxCheckpointStage,p:PreparedBoxCheckpoint):Promise<CanonicalArtifact>{
    const a=await this.#read(ctx,ref,stage,()=>this.#records.artifact(this.#scope,p.artifact.artifactId,p.artifact.revision));
    approved(a.status);boundedId(a.approvalId,'box','manifest approval');
    if(a.artifactId!==p.artifact.artifactId||a.revision!==p.artifact.revision||a.sha256!==p.sha256||a.size!==p.bytes.length||
      a.kind!==p.artifact.kind||a.filename!==p.artifact.filename||a.mimeType!==p.artifact.mimeType)mismatch();
    return a;
  }
  #request(ctx:Readonly<SponsorContext>,ref:Readonly<CheckpointReference>,label:string):SponsorContext{
    return {...ctx,requestId:'checkpoint-'+sha(JSON.stringify([ctx.tenantId,ctx.projectId,ctx.requestId,ref.id,ref.revision,label]))};
  }
  async #stillCurrent(ctx:Readonly<SponsorContext>,ref:Readonly<CheckpointReference>,stage:BoxCheckpointStage,p:PreparedBoxCheckpoint,approvalId:string){
    const next=await this.#prepare(ctx,ref,stage);
    if(!next.bytes.equals(p.bytes))throw new IntegrationError('box','conflict','Checkpoint has changed; refresh its approved revision.');
    const approval=await this.#manifestApproval(ctx,ref,stage,next);
    if(approval.approvalId!==approvalId)throw new IntegrationError('box','conflict','Checkpoint manifest approval has changed.');
    await this.#allow(ctx,ref,stage);
  }
  /** Only an independently approved manifest canonical artifact is archived.
   * The manifest source is resolved by the existing trusted-artifact workflow. */
  async archive(ctx:SponsorContext,input:CheckpointReference):Promise<{manifestSha256:string;manifestPinId:string;evidence:SponsorEvidence}>{
    const c=this.#context(ctx),ref=Object.freeze(reference(input));
    const p=await this.#prepare(c,ref,'archive'),approval=await this.#manifestApproval(c,ref,'archive',p);
    await this.#stillCurrent(c,ref,'archive',p,approval.approvalId);
    const result=await this.#workflow.archiveTrustedArtifact(this.#request(c,ref,'manifest-archive'),{artifactId:p.artifact.artifactId,expectedRevision:p.artifact.revision});
    await this.#stillCurrent(c,ref,'archive',p,approval.approvalId);
    return {manifestSha256:p.sha256,manifestPinId:result.pinId,evidence:result.evidence};
  }
  /** Compare restored bytes with the independently generated current manifest.
   * Never parse untrusted provider JSON into executable instructions or paths. */
  async restore(ctx:SponsorContext,input:CheckpointReference):Promise<{manifest:BoxCheckpointManifest;manifestSha256:string;artifactBytes:Buffer;receipt:{manifest:SponsorEvidence;artifact:SponsorEvidence}}>{
    const c=this.#context(ctx),ref=Object.freeze(reference(input));
    const p=await this.#prepare(c,ref,'restore'),approval=await this.#manifestApproval(c,ref,'restore',p);
    await this.#stillCurrent(c,ref,'restore',p,approval.approvalId);
    const manifest=await this.#workflow.retrieveArtifact(this.#request(c,ref,'manifest-restore'),{artifactId:p.artifact.artifactId,expectedRevision:p.artifact.revision});
    if(!manifest.bytes.equals(p.bytes)||sha(manifest.bytes)!==p.sha256)mismatch();
    await this.#stillCurrent(c,ref,'restore',p,approval.approvalId);
    const a=p.manifest.artifact;
    const artifact=await this.#workflow.retrieveArtifact(this.#request(c,ref,'artifact-restore'),{artifactId:a.id,expectedRevision:a.revision});
    if(artifact.bytes.length!==a.size||sha(artifact.bytes)!==a.sha256)mismatch();
    await this.#stillCurrent(c,ref,'restore',p,approval.approvalId);
    return {manifest:p.manifest,manifestSha256:p.sha256,artifactBytes:artifact.bytes,receipt:{manifest:manifest.evidence,artifact:artifact.evidence}};
  }
}
