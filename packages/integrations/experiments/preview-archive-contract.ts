/** Offline contract proof only. Not exported, not a Core route or approval
 * implementation. Host must obtain currentIntentPreview/getIntentVerification/
 * approvedIntent using its actual current owner authority before projecting. */
import {createHash} from 'node:crypto';
import {boundedId,IntegrationError,invalid,projectScope,type ProjectScope} from '../src/http.ts';
import type {CanonicalArtifact} from '../src/workflows.ts';
const hash=(x:string|Uint8Array)=>createHash('sha256').update(x).digest('hex');
const ENTRY='preview.html',SURFACE='workspace-preview',MAX=512*1024;
type Maybe<T>=T|Promise<T>;
type Ref={id:string;kind:string;revision:number;sha256:string;uri:string};
type Pin={projectId:string;revision:number;sha256:string};
type Lineage={provider:'codex';mode:'fixture';workerId:string;sessionId:string;threadId:string;turnId:string;acceptedEventId:string;completedEventId:string;fileEventId:string};
type Candidate={projectId:string;projectRevision:number;surfaceId:string;initialRevision:number;artifact:Ref};
export interface PreviewArchiveInput {
  expectedProjectRevision:number;expectedSurfaceRevision:number;manifestSha256:string;verificationId:string;
}
export interface CurrentPreviewProjection extends ProjectScope {
  mode:'fixture';ownerId:string;projectRevision:number;
  stored:{ownerId:string;eventId:string;lineage:Lineage;htmlBytes:Uint8Array;
    published:{pin:Pin;artifact:Ref;manifest:{version:1;entrypoint:string;scriptMode:'disabled';files:readonly {path:string;bytes:number;sha256:string}[]}};
    surface:{id:string;projectId:string;kind:string;revision:number;artifact:Ref}};
  verification:{ownerId:string;verificationId:string;requirementId:string;approvalEventId:string;captureId:string;
    source:{project:{id:string;revision:number};pin:Pin;staticArtifact:Ref;htmlSha256:string;lineage:Lineage;publicationEventId:string;candidate:Candidate};
    event:{id:string;projectId:string;type:'intent.verified';source:'system'};eventSha256:string;
    report:{status:'passed'|'failed'|'needs_review'|'blocked';human?:'not_required'|'approved';reviewEventId?:string;requirementId?:string;candidate?:Candidate};
    review?:{reviewEventId:string;decision:'approve'|'reject'};
    /** Host projection from separately checked approvedIntent; not provider/user JSON. */
    currentApproval:{status:'approved'|'revoked'|'superseded';requirementId:string;approvalEventId:string;captureId:string}};
}
export interface PreviewArchiveDescriptor {
  schema:1;mode:'fixture';ownerId:string;sourceFingerprint:string;
  artifact:Omit<CanonicalArtifact,'approvalId'|'status'>;
  source:{surfaceId:string;projectRevision:number;surfaceRevision:number;staticArtifactId:string;manifestSha256:string;
    htmlSha256:string;browserBundleSha256:string;lineageSha256:string;publicationEventId:string;
    requirementId:string;approvalEventId:string;captureId:string;verificationId:string;verificationEventId:string;verificationEventSha256:string;reviewEventId:string|null};
}
export interface PreviewArchiveApproval extends CanonicalArtifact {ownerId:string;sourceFingerprint:string}
export interface PreviewArchiveFixtureConfig {
  mode:'fixture';scope:ProjectScope;ownerId:string;workerId:string;allowHtmlSha256:readonly string[];
  /** Current host owner gate; no role inference from actor ID alone. */
  authorize:(actorId:string,scope:Readonly<ProjectScope>)=>Maybe<boolean>;
  readCurrent:(input:Readonly<PreviewArchiveInput>,scope:Readonly<ProjectScope>,ownerId:string)=>Maybe<CurrentPreviewProjection>;
  readApproval:(artifactId:string,revision:number,scope:Readonly<ProjectScope>,ownerId:string)=>Maybe<PreviewArchiveApproval|null>;
}
function fail():never{throw new IntegrationError('box','integrity','Preview archive source or approval differs from the verified fixture.');}
function denied():never{throw new IntegrationError('box','approval_required','Exact current fixture owner and separate archive approval required.');}
function digest(v:unknown):string{if(typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v))invalid('box','Invalid preview archive digest.');return v;}
function rev(v:unknown):number{if(!Number.isSafeInteger(v)||Number(v)<0)invalid('box','Invalid preview archive revision.');return Number(v);}
function id(v:unknown){return boundedId(v,'box','preview archive identity');}
function sameScope(a:ProjectScope,b:ProjectScope){return a.projectId===b.projectId&&a.tenantId===b.tenantId;}
function pinMatches(p:Pin,projectId:string,revision:number,sha256:string){return !!p&&p.projectId===projectId&&p.revision===revision&&p.sha256===sha256;}
function refMatches(a:Ref|undefined,b:Ref){return !!a&&a.id===b.id&&a.kind===b.kind&&a.revision===b.revision&&a.sha256===b.sha256&&a.uri===b.uri;}
function candidateMatches(a:Candidate|undefined,b:Candidate){return !!a&&a.projectId===b.projectId&&a.projectRevision===b.projectRevision&&a.surfaceId===b.surfaceId&&a.initialRevision===b.initialRevision&&refMatches(a.artifact,b.artifact);}
function lineage(l:Lineage){
  if(!l||l.provider!=='codex'||l.mode!=='fixture')fail();
  return {provider:'codex',mode:'fixture',workerId:id(l.workerId),sessionId:id(l.sessionId),threadId:id(l.threadId),turnId:id(l.turnId),acceptedEventId:id(l.acceptedEventId),completedEventId:id(l.completedEventId),fileEventId:id(l.fileEventId)};
}
function request(r:PreviewArchiveInput):Readonly<PreviewArchiveInput>{
  if(!r||Object.keys(r).some(k=>!['expectedProjectRevision','expectedSurfaceRevision','manifestSha256','verificationId'].includes(k)))invalid('box','Only fixed preview archive selectors are allowed.');
  return Object.freeze({expectedProjectRevision:rev(r.expectedProjectRevision),expectedSurfaceRevision:rev(r.expectedSurfaceRevision),manifestSha256:digest(r.manifestSha256),verificationId:id(r.verificationId)});
}
/** Synchronous projection validator; production authority remains the
 * fixture Core's current owner/source transaction and explicit grant. */
export function deriveCurrentPreviewArchive(config:{mode:'fixture';scope:ProjectScope;ownerId:string;workerId:string;allowHtmlSha256:readonly string[]},input:PreviewArchiveInput,p:CurrentPreviewProjection):{descriptor:PreviewArchiveDescriptor;bytes:Buffer}{
    if(config.mode!=='fixture'||!Array.isArray(config.allowHtmlSha256)||config.allowHtmlSha256.length<1||config.allowHtmlSha256.length>16)invalid('box','Explicit fixture-only archive configuration required.');
    const scope=projectScope(config.scope,'box'),owner=id(config.ownerId),worker=id(config.workerId),allowed=new Set(config.allowHtmlSha256.map(digest)),r=request(input);
    if(!p||p.mode!=='fixture'||!sameScope(p,scope)||p.ownerId!==owner||p.projectRevision!==r.expectedProjectRevision)fail();
    const s=p.stored,v=p.verification;
    if(!s||!v||s.ownerId!==owner||v.ownerId!==owner||!(s.htmlBytes instanceof Uint8Array)||s.htmlBytes.length<1||s.htmlBytes.length>MAX||
      !s.published||!s.surface||!v.source||!v.event||!v.currentApproval||!v.report)fail();
    const bytes=Buffer.from(s.htmlBytes),htmlSha256=hash(bytes),projectId=scope.projectId,revision=r.expectedSurfaceRevision;
    const l=lineage(s.lineage),lineageSha256=hash(JSON.stringify(l));
    if(l.workerId!==worker||!allowed.has(htmlSha256))denied();
    // Same conservative refusal as the reviewed evidence host; exact registry,
    // not a sanitizer. No arbitrary user HTML or executing the archived bytes.
    if(/<\s*\/?\s*(?:script|iframe|object|embed|applet|base|link|audio|video|form|svg|math)\b|\bon[a-z0-9_-]+\s*=|javascript\s*:|<\s*meta\b[^>]*http-equiv/i.test(bytes.toString('utf8')))denied();
    const manifest={version:1,entrypoint:ENTRY,scriptMode:'disabled',files:[{path:ENTRY,bytes:bytes.length,sha256:htmlSha256}]};
    const manifestSha256=hash(JSON.stringify(manifest));
    if(manifestSha256!==r.manifestSha256||JSON.stringify(s.published.manifest)!==JSON.stringify(manifest)||
      !pinMatches(s.published.pin,projectId,revision,manifestSha256))fail();
    const staticArtifact:Ref={id:'preview-'+hash(JSON.stringify([projectId,revision,manifestSha256])),kind:'static-preview-manifest',revision,sha256:manifestSha256,uri:'/preview/'+projectId+'/'+revision+'/'+manifestSha256+'/'+ENTRY};
    if(!refMatches(s.published.artifact,staticArtifact)||s.surface.id!==SURFACE||s.surface.projectId!==projectId||s.surface.kind!=='preview'||s.surface.revision!==revision||!refMatches(s.surface.artifact,staticArtifact))fail();
    // Existing PinnedBundle v1 format, fixed single reviewed entrypoint.
    const browserBundleSha256=hash(JSON.stringify({format:'merlin.browser-bundle/v1',entry:'/'+ENTRY,files:[['/'+ENTRY,'text/html; charset=utf-8',bytes.length,htmlSha256]]}));
    const browserArtifact:Ref={id:'managed-browser-'+hash(JSON.stringify([projectId,SURFACE])),kind:'browser-bundle',revision,sha256:browserBundleSha256,uri:'merlin://bundle/'+browserBundleSha256};
    const expectedCandidate:Candidate={projectId,projectRevision:r.expectedProjectRevision,surfaceId:SURFACE,initialRevision:revision,artifact:browserArtifact};
    const e=v.source;
    if(v.verificationId!==r.verificationId||v.event.projectId!==projectId||v.event.type!=='intent.verified'||v.event.source!=='system'||
      !e.project||e.project.id!==projectId||e.project.revision!==r.expectedProjectRevision||!pinMatches(e.pin,projectId,revision,manifestSha256)||
      !refMatches(e.staticArtifact,staticArtifact)||e.htmlSha256!==htmlSha256||e.publicationEventId!==s.eventId||
      hash(JSON.stringify(lineage(e.lineage)))!==lineageSha256||!candidateMatches(e.candidate,expectedCandidate)||
      v.currentApproval.status!=='approved'||v.currentApproval.requirementId!==v.requirementId||v.currentApproval.approvalEventId!==v.approvalEventId||
      v.currentApproval.captureId!==v.captureId||v.report.status!=='passed'||v.report.requirementId!==v.requirementId||!candidateMatches(v.report.candidate,expectedCandidate))fail();
    if(v.report.human==='approved'){
      if(!v.review||v.review.decision!=='approve'||v.review.reviewEventId!==v.report.reviewEventId)fail();
    }else if(v.report.human!=='not_required'||v.review!==undefined||v.report.reviewEventId!==undefined)fail();
    const source:PreviewArchiveDescriptor['source']={surfaceId:SURFACE,projectRevision:r.expectedProjectRevision,surfaceRevision:revision,staticArtifactId:staticArtifact.id,manifestSha256,htmlSha256,browserBundleSha256,lineageSha256,publicationEventId:id(s.eventId),
      requirementId:id(v.requirementId),approvalEventId:id(v.approvalEventId),captureId:id(v.captureId),verificationId:id(v.verificationId),verificationEventId:id(v.event.id),verificationEventSha256:digest(v.eventSha256),reviewEventId:v.review?id(v.review.reviewEventId):null};
    const sourceFingerprint=hash(JSON.stringify({...scope,ownerId:owner,source}));
    const artifact:PreviewArchiveDescriptor['artifact']={...scope,artifactId:'preview-html-'+sourceFingerprint,revision,kind:'managed-preview-html',filename:ENTRY,mimeType:'text/html',sha256:htmlSha256,size:bytes.length};
    return {descriptor:{schema:1,mode:'fixture',ownerId:owner,sourceFingerprint,artifact,source},bytes};
}

export class PreviewArchiveFixture {
  readonly #scope:Readonly<ProjectScope>;readonly #owner:string;readonly #worker:string;readonly #allowed:Set<string>;
  readonly #authorize:PreviewArchiveFixtureConfig['authorize'];readonly #read:PreviewArchiveFixtureConfig['readCurrent'];readonly #approval:PreviewArchiveFixtureConfig['readApproval'];
  constructor(c:PreviewArchiveFixtureConfig){
    if(c.mode!=='fixture'||!Array.isArray(c.allowHtmlSha256)||c.allowHtmlSha256.length<1||c.allowHtmlSha256.length>16||
      typeof c.authorize!=='function'||typeof c.readCurrent!=='function'||typeof c.readApproval!=='function')invalid('box','Explicit fixture-only trusted archive configuration required.');
    this.#scope=projectScope(c.scope,'box');this.#owner=id(c.ownerId);this.#worker=id(c.workerId);this.#allowed=new Set(c.allowHtmlSha256.map(digest));
    this.#authorize=c.authorize;this.#read=c.readCurrent;this.#approval=c.readApproval;
  }
  async #check(actor:string){
    let allowed=false;try{allowed=actor===this.#owner&&await this.#authorize(actor,this.#scope)===true;}catch{/* fail closed */}
    if(!allowed)denied();
  }
  async #current(actor:string,r:Readonly<PreviewArchiveInput>):Promise<{descriptor:PreviewArchiveDescriptor;bytes:Buffer}>{
    await this.#check(actor);
    let p:CurrentPreviewProjection;try{p=structuredClone(await this.#read(r,this.#scope,this.#owner));}catch{throw new IntegrationError('box','unavailable','Trusted current preview projection unavailable.');}
    await this.#check(actor);
    const derived=deriveCurrentPreviewArchive({mode:'fixture',scope:this.#scope,ownerId:this.#owner,workerId:this.#worker,allowHtmlSha256:[...this.#allowed]},r,p);
    await this.#check(actor);
    return derived;
  }
  /** Candidate metadata only; never grant approval and never return raw HTML. */
  async prepare(actor:string,input:PreviewArchiveInput){return (await this.#current(actor,request(input))).descriptor;}
  /** Trusted-host-only source proof; current explicit grant must come from
   * separate canonical state and is rechecked against fresh source bytes. */
  async readApproved(actor:string,input:PreviewArchiveInput,approvalId:string):Promise<{descriptor:PreviewArchiveDescriptor;bytes:Buffer}>{
    const r=request(input),approvedId=id(approvalId),first=await this.#current(actor,r),a=first.descriptor.artifact;
    const checkApproval=async()=>{
      await this.#check(actor);
      let grant:PreviewArchiveApproval|null;try{grant=structuredClone(await this.#approval(a.artifactId,a.revision,this.#scope,this.#owner));}catch{throw new IntegrationError('box','unavailable','Trusted archive approval unavailable.');}
      await this.#check(actor);
      if(!grant||grant.ownerId!==this.#owner||grant.approvalId!==approvedId||grant.status!=='approved'||!sameScope(grant,a)||
        grant.sourceFingerprint!==first.descriptor.sourceFingerprint||grant.artifactId!==a.artifactId||grant.revision!==a.revision||grant.kind!==a.kind||
        grant.sha256!==a.sha256||grant.size!==a.size||grant.filename!==a.filename||grant.mimeType!==a.mimeType)denied();
    };
    await checkApproval();
    const current=await this.#current(actor,r);
    if(current.descriptor.sourceFingerprint!==first.descriptor.sourceFingerprint||!current.bytes.equals(first.bytes))fail();
    await checkApproval();
    return current;
  }
}
