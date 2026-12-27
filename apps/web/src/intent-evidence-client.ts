/** Owner-private local evidence client. Never represents a static preview pin
 * as measured browser evidence, and never authorizes an arbitrary action. */
import {parseArtifactRef,parseEvent,parseProject,parseRequirement,parseSelection,parseSurface} from '@merlin/protocol';
import {ApiError,HttpWorkspace} from './api.ts';
import {currentWorkspacePreview,previewKey,WORKSPACE_PREVIEW_ID} from './preview-client.ts';
import type {CanonicalWorkspacePreview,PreviewPin} from './preview-client.ts';
import type {ArtifactRef,Data,Project,Requirement,Selection,Surface,WorkspaceEvent,WorkspaceSnapshot} from './types.ts';
import {asData} from './types.ts';

const invalid=(message='Core returned inconsistent measured evidence.'):never=>{throw new ApiError(message,502,'intent_ui_protocol_invalid');};
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(v);
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const revision=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const text=(v:unknown,max=2048):v is string=>typeof v==='string'&&v.length<=max&&v.trim().length>0;
const exact=(v:Data,keys:string[],optional:string[]=[])=>keys.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>keys.includes(k)||optional.includes(k));
const obj=(v:unknown):Data=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Data:invalid();
function canonical(v:unknown):string {if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';if(v!==null&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical((v as Data)[k])).join(',')+'}';return JSON.stringify(v)??'undefined';}
const same=(a:unknown,b:unknown)=>canonical(a)===canonical(b);
function parse<T>(f:(v:unknown)=>T,v:unknown):T{try{return f(v);}catch{return invalid();}}
function scopedEvent(raw:unknown,projectId:string,source:WorkspaceEvent['source'],type:string){const e=parse(parseEvent,raw);if(e.projectId!==projectId||e.source!==source||e.type!==type||e.seq===undefined)return invalid();return e;}
function mustId(value:unknown):string{return id(value)?value:invalid();}
function mustDigest(value:unknown):string{return digest(value)?value:invalid();}
function mustRevision(value:unknown):number{return revision(value)?value:invalid();}
function mustText(value:unknown,max=2048):string{return text(value,max)?value:invalid();}
function list<T>(v:unknown,max:number,parser:(v:unknown)=>T):T[]{if(!Array.isArray(v)||v.length>max)return invalid();return v.map(parser);}
function abort(signal?:AbortSignal){if(signal?.aborted)throw new DOMException('Evidence context changed','AbortError');}

export type Scalar=string|number|boolean|null;
function scalar(v:unknown):Scalar {if(v===null||typeof v==='boolean'||typeof v==='string'&&v.length<=2048||typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=Number.MAX_SAFE_INTEGER)return v;return invalid();}
export type EvidenceTarget={objectId:string;property:string};
export type RegisteredTarget={semanticId:string;objectId:string;protect:string[]};
export type Viewport={width:number;height:number};
export type EvidenceCapabilities={enabled:false;mode:'disabled'}|{enabled:true;mode:'fixture';viewport:Viewport;semanticTargets:RegisteredTarget[]};
export type CaptureTarget={kind:'semantic';semanticId:string}|{kind:'coordinate';x:number;y:number};
function viewport(raw:unknown):Viewport{const v=obj(raw);if(!exact(v,['width','height'])||!revision(v.width)||v.width<240||v.width>1920||!revision(v.height)||v.height<240||v.height>1440)return invalid();return {width:v.width,height:v.height};}
const property=(v:unknown):string=>typeof v==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(v)&&!['constructor','prototype'].includes(v)?v:invalid();
export function parseEvidenceCapabilities(raw:unknown):EvidenceCapabilities{
  const v=obj(raw);if(v.enabled===false&&v.mode==='disabled'&&exact(v,['enabled','mode']))return {enabled:false,mode:'disabled'};
  if(v.enabled!==true||v.mode!=='fixture'||!exact(v,['enabled','mode','viewport','semanticTargets','capture','replay','humanReview'])||v.capture!=='measured-static-preview'||v.replay!=='isolated-chromium'||v.humanReview!=='exact-owner-review-replay')return invalid();
  const semanticTargets=list(v.semanticTargets,8,raw=>{const a=obj(raw);if(!exact(a,['semanticId','objectId','protect']))return invalid();const protect=list(a.protect,8,property);if(new Set(protect).size!==protect.length)return invalid();return {semanticId:mustId(a.semanticId),objectId:mustId(a.objectId),protect};});
  if(new Set(semanticTargets.map(t=>t.semanticId)).size!==semanticTargets.length||new Set(semanticTargets.map(t=>t.objectId)).size!==semanticTargets.length)return invalid();
  return {enabled:true,mode:'fixture',viewport:viewport(v.viewport),semanticTargets};
}
export interface EvidenceScope {project:Project;preview:CanonicalWorkspacePreview}
export function evidenceScope(snapshot:WorkspaceSnapshot|null):EvidenceScope|null {if(!snapshot||snapshot.role!=='owner')return null;try{const preview=currentWorkspacePreview(snapshot);return preview?{project:snapshot.project,preview}:null;}catch{return null;}}
export interface EvidenceSource {project:Project;pin:PreviewPin;staticArtifact:ArtifactRef;htmlSha256:string;lineage:Data;publicationEventId:string;candidate:{projectId:string;projectRevision:number;surfaceId:string;initialRevision:number;artifact:ArtifactRef};}
function source(raw:unknown,projectId:string):EvidenceSource {
  const s=obj(raw),p=obj(s.pin),c=obj(s.candidate),l=obj(s.lineage);
  if(!exact(s,['project','pin','staticArtifact','htmlSha256','lineage','publicationEventId','candidate'])||!exact(p,['projectId','revision','sha256'])||!exact(c,['projectId','projectRevision','surfaceId','initialRevision','artifact'])||!exact(l,['provider','mode','workerId','sessionId','threadId','turnId','acceptedEventId','fileEventId','completedEventId','htmlSha256'])||l.provider!=='codex'||l.mode!=='fixture')return invalid();
  const project=parse(parseProject,s.project),pin={projectId:mustId(p.projectId),revision:mustRevision(p.revision),sha256:mustDigest(p.sha256)},staticArtifact=parse(parseArtifactRef,s.staticArtifact),artifact=parse(parseArtifactRef,c.artifact),htmlSha256=mustDigest(s.htmlSha256);
  const candidate={projectId:mustId(c.projectId),projectRevision:mustRevision(c.projectRevision),surfaceId:mustId(c.surfaceId),initialRevision:mustRevision(c.initialRevision),artifact};
  const lineageKeys=['workerId','sessionId','threadId','turnId','acceptedEventId','fileEventId','completedEventId'];
  if(lineageKeys.some(k=>!id(l[k]))||new Set([l.acceptedEventId,l.fileEventId,l.completedEventId]).size!==3||project.id!==projectId||pin.projectId!==projectId||candidate.projectId!==projectId||candidate.projectRevision!==project.revision||candidate.surfaceId!==WORKSPACE_PREVIEW_ID||pin.revision!==candidate.initialRevision||staticArtifact.revision!==pin.revision||artifact.revision!==pin.revision||staticArtifact.kind!=='static-preview-manifest'||staticArtifact.sha256!==pin.sha256||!/^preview-[a-f0-9]{64}$/.test(staticArtifact.id)||staticArtifact.uri!=='/preview/'+previewKey(pin)+'/preview.html'||artifact.kind!=='browser-bundle'||!digest(artifact.sha256)||artifact.uri!=='merlin://bundle/'+artifact.sha256||artifact.sha256===pin.sha256||artifact.sha256===htmlSha256||htmlSha256===pin.sha256||l.htmlSha256!==htmlSha256)return invalid();
  return {project,pin,staticArtifact,htmlSha256,lineage:l,publicationEventId:mustId(s.publicationEventId),candidate};
}
export function sourceMatches(scope:EvidenceScope|null,source:EvidenceSource,projectRevision=source.project.revision):boolean {
  return !!scope&&scope.project.id===source.project.id&&scope.project.revision===projectRevision&&previewKey(scope.preview.pin)===previewKey(source.pin)&&same(scope.preview.surface.artifact,source.staticArtifact)&&same(scope.preview.lineage,source.lineage);
}
export interface EvidenceCapture {captureId:string;source:EvidenceSource;viewport:Viewport;setupId:string;surface:Surface;selection:Selection;observation:WorkspaceEvent;protected:EvidenceTarget[];replayed:boolean}
export function parseCapture(raw:unknown,projectId:string):EvidenceCapture {
  const v=obj(raw);if(!exact(v,['captureId','source','viewport','setupId','surface','selection','observation','protected','replayed'])||typeof v.replayed!=='boolean')return invalid();
  const s=source(v.source,projectId),surface=parse(parseSurface,v.surface),selection=parse(parseSelection,v.selection),observation=scopedEvent(v.observation,projectId,'system','intent.observed'),objects=obj(surface.state.objects),setupId=mustId(v.setupId),o=observation.payload;
  if(surface.projectId!==projectId||surface.id!==WORKSPACE_PREVIEW_ID||surface.kind!=='preview'||surface.revision!==s.pin.revision||surface.actions.length!==0||!same(surface.artifact,s.candidate.artifact)||selection.projectId!==projectId||selection.surfaceId!==surface.id||selection.surfaceRevision!==surface.revision||!Object.hasOwn(objects,selection.objectId)||!same(selection.properties,objects[selection.objectId])||o.objectId!==selection.objectId||o.projectRevision!==s.project.revision||o.surfaceId!==surface.id||o.surfaceRevision!==surface.revision||!same(o.artifact,s.candidate.artifact)||!same(o.objects,objects)||o.setupId!==setupId||o.initialRevision!==surface.revision||o.status!=='completed'||!Array.isArray(o.steps)||o.steps.length!==0)return invalid();
  for(const props of Object.values(objects)){for(const [key,value] of Object.entries(obj(props))){property(key);scalar(value);}}
  const protectedTargets=list(v.protected,64,raw=>{const p=obj(raw);if(!exact(p,['objectId','property']))return invalid();const objectId=mustId(p.objectId),field=property(p.property);if(!Object.hasOwn(obj(objects[objectId]),field))return invalid();return {objectId,property:field};});
  return {captureId:mustId(v.captureId),source:s,viewport:viewport(v.viewport),setupId,surface,selection,observation,protected:protectedTargets,replayed:v.replayed};
}
export interface MeasuredCheck extends EvidenceTarget {role:'change'|'preserve'|'guard';op:'eq'|'gte'|'lte';baseline:Scalar;expected:Scalar}
export interface MeasuredCheckResult extends MeasuredCheck {actual:Scalar;passed:boolean}
function check(raw:unknown,result=false):MeasuredCheck|MeasuredCheckResult {const v=obj(raw);if(!exact(v,['objectId','property','role','op','baseline','expected',...(result?['actual','passed']:[])])||!['change','preserve','guard'].includes(String(v.role))||!['eq','gte','lte'].includes(String(v.op)))return invalid();const c:MeasuredCheck={objectId:mustId(v.objectId),property:property(v.property),role:v.role as MeasuredCheck['role'],op:v.op as MeasuredCheck['op'],baseline:scalar(v.baseline),expected:scalar(v.expected)};if(!result)return c;const actual=scalar(v.actual);if(typeof v.passed!=='boolean')return invalid();const passed=c.op==='eq'?same(actual,c.expected):typeof actual==='number'&&typeof c.expected==='number'&&(c.op==='gte'?actual>=c.expected:actual<=c.expected);if(v.passed!==passed)return invalid();return {...c,actual,passed};}
export interface MeasuredPlan {requirement:Requirement;planHash:string;checks:MeasuredCheck[];preferences:string[];text:string}
function plan(raw:unknown,capture:EvidenceCapture,status:'approved'|'proposed'):MeasuredPlan {
  const r=parse(parseRequirement,raw),spec=r.spec,scope=obj(spec.scope),correction=obj(spec.correction),replay=obj(spec.replay);
  if(r.projectId!==capture.source.project.id||r.status!==status||spec.format!=='merlin.intent/v0'||scope.surfaceId!==capture.surface.id||scope.kind!=='preview'||scope.objectId!==capture.selection.objectId||scope.projectRevision!==capture.source.project.revision||scope.surfaceRevision!==capture.source.pin.revision||!same(scope.artifact,capture.source.candidate.artifact)||correction.observationId!==capture.observation.id||correction.channel!=='text'||replay.setupId!==capture.setupId||replay.initialRevision!==capture.source.pin.revision||!Array.isArray(replay.steps)||replay.steps.length!==0||r.evidenceIds[0]!==capture.observation.id||r.evidenceIds.length<2||r.evidenceIds.length>3)return invalid();
  const checks=list(spec.checks,256,v=>check(v) as MeasuredCheck),preferences=list(spec.preferences,16,v=>mustText(v));
  return {requirement:r,planHash:mustDigest(spec.planHash),checks,preferences,text:mustText(correction.text,140)};
}
export interface EvidenceChoice{id:string;label:string}
export type CorrectionResult={status:'clarification';question:string;choices:EvidenceChoice[]}|{status:'rejected';code:string;message:string}|{status:'proposed';plan:MeasuredPlan;projectRevision:number;event:WorkspaceEvent};
export interface CorrectionReceipt {captureId:string;correction:WorkspaceEvent;answer?:WorkspaceEvent;result:CorrectionResult;replayed:boolean}
export function parseCorrection(raw:unknown,capture:EvidenceCapture,expected?:{text?:string;choiceId?:string;correctionId?:string}):CorrectionReceipt {
  const v=obj(raw),projectId=capture.source.project.id;if(v.captureId!==capture.captureId||typeof v.replayed!=='boolean'||!exact(v,['captureId','correction','result','replayed'],['answer','proposal']))return invalid();
  const correction=scopedEvent(v.correction,projectId,'user','intent.corrected'),p=correction.payload;
  if(p.observationId!==capture.observation.id||p.channel!=='text'||!text(p.text,140)||expected?.text!==undefined&&p.text!==expected.text||expected?.correctionId!==undefined&&correction.id!==expected.correctionId)return invalid();
  const answer=v.answer===undefined?undefined:scopedEvent(v.answer,projectId,'user','intent.answered');
  if(answer&&(answer.payload.correctionId!==correction.id||!digest(answer.payload.choiceId))||expected?.choiceId!==undefined&&answer?.payload.choiceId!==expected.choiceId)return invalid();
  const result=obj(v.result);let parsed:CorrectionResult;
  if(result.status==='clarification'&&!v.proposal&&!answer){const choices=list(result.choices,64,r=>{const c=obj(r);return {id:mustDigest(c.id),label:mustText(c.label)};});if(!choices.length||new Set(choices.map(c=>c.id)).size!==choices.length)return invalid();parsed={status:'clarification',question:mustText(result.question),choices};}
  else if(result.status==='rejected'&&!v.proposal){parsed={status:'rejected',code:mustText(result.code,100),message:mustText(result.message)};}
  else if(result.status==='proposed'){
    const proposal=obj(v.proposal);if(!exact(proposal,['requirement','event','projectRevision']))return invalid();
    const measured=plan(proposal.requirement,capture,'proposed'),event=scopedEvent(proposal.event,projectId,'merlin','requirement.proposed'),projectRevision=mustRevision(proposal.projectRevision);
    if(!same(proposal.requirement,result.requirement)||!same(event.payload.requirement,measured.requirement)||!same(measured.requirement.evidenceIds,[capture.observation.id,correction.id,...(answer?[answer.id]:[])])||measured.text!==p.text||projectRevision<=capture.source.project.revision)return invalid();
    parsed={status:'proposed',plan:measured,event,projectRevision};
  }else return invalid();
  return {captureId:capture.captureId,correction,...(answer?{answer}:{}),result:parsed,replayed:v.replayed};
}
export interface ApprovedEvidence {capture:EvidenceCapture;plan:MeasuredPlan;proposalEventId:string;approvalEventId:string}
export interface VerificationReceipt {verificationId:string;requirementId:string;captureId:string;approvalEventId:string;requestId:string;source:EvidenceSource;report:EvidenceReport;event:WorkspaceEvent;review?:{verificationId:string;reviewEventId:string;reviewId:string;decision:'approve'|'reject'};replayed:boolean}
export type EvidenceReport = {status:'blocked';code:string;message:string}|{status:'passed';checks:MeasuredCheckResult[];human:'not_required'|'approved';reviewEventId?:string}|{status:'failed';checks:MeasuredCheckResult[];reason:'measurement'|'human_rejection';reviewEventId?:string}|{status:'needs_review';checks:MeasuredCheckResult[];reviewId:string;preferences:string[]};
function verification(raw:unknown,approved:ApprovedEvidence,expectedId?:string,expectedSource?:EvidenceScope,expectedReview?:{verificationId:string;reviewId:string;decision:'approve'|'reject'}):VerificationReceipt {
  const v=obj(raw),projectId=approved.capture.source.project.id,r=obj(v.report),s=source(v.source,projectId),verificationId=mustId(v.verificationId);
  if(!exact(v,['verificationId','requirementId','approvalEventId','captureId','requestId','source','report','event','replayed'],['review'])||typeof v.replayed!=='boolean'||expectedId!==undefined&&verificationId!==expectedId||v.requirementId!==approved.plan.requirement.id||v.captureId!==approved.capture.captureId||v.approvalEventId!==approved.approvalEventId||s.pin.revision<approved.capture.source.pin.revision||expectedSource&&!sourceMatches(expectedSource,s)||!Array.isArray(r.trace)||r.trace.length!==0)return invalid();
  let report:EvidenceReport,review:VerificationReceipt['review'];
  if(v.review!==undefined){const b=obj(v.review);if(!exact(b,['verificationId','reviewEventId','reviewId','decision'])||b.decision!=='approve'&&b.decision!=='reject')return invalid();review={verificationId:mustId(b.verificationId),reviewEventId:mustId(b.reviewEventId),reviewId:mustDigest(b.reviewId),decision:b.decision};}
  if(expectedReview&&(!review||review.verificationId!==expectedReview.verificationId||review.reviewId!==expectedReview.reviewId||review.decision!==expectedReview.decision))return invalid();
  if(r.status==='blocked'){report={status:'blocked',code:mustText(r.code,100),message:mustText(r.message)};}
  else {
    if(r.requirementId!==v.requirementId||!same(r.candidate,s.candidate)||r.surfaceRevision!==s.pin.revision)return invalid();
    const checks=list(r.checks,256,v=>check(v,true) as MeasuredCheckResult);
    if(!same(checks.map(({actual:_,passed:__,...c})=>c),approved.plan.checks))return invalid();
    const all=checks.every(c=>c.passed);
    if(r.status==='passed'&&all&&(r.human==='not_required'&&!review&&!approved.plan.preferences.length||r.human==='approved'&&review?.decision==='approve'&&r.reviewEventId===review.reviewEventId))report={status:'passed',checks,human:r.human,...(review?{reviewEventId:review.reviewEventId}:{})};
    else if(r.status==='failed'&&(r.reason==='measurement'&&!all||r.reason==='human_rejection'&&review?.decision==='reject'&&r.reviewEventId===review.reviewEventId))report={status:'failed',checks,reason:r.reason,...(review&&r.reviewEventId===review.reviewEventId?{reviewEventId:review.reviewEventId}:{})};
    else if(r.status==='needs_review'&&all&&!review&&same(r.preferences,approved.plan.preferences)&&approved.plan.preferences.length)report={status:'needs_review',checks,reviewId:mustDigest(r.reviewId),preferences:approved.plan.preferences};
    else return invalid();
  }
  const event=scopedEvent(v.event,projectId,'system','intent.verified'),expected={verificationId,requirementId:v.requirementId,approvalEventId:v.approvalEventId,captureId:v.captureId,source:v.source,report:v.report,...(review?{review:v.review}:{})};
  if(!same(event.payload,expected))return invalid();
  return {verificationId,requirementId:approved.plan.requirement.id,approvalEventId:approved.approvalEventId,captureId:approved.capture.captureId,requestId:mustId(v.requestId),source:s,report,event,...(review?{review}:{}),replayed:v.replayed};
}
export const isMeasuredRequirement=(r:Requirement)=>r.spec.format==='merlin.intent/v0';
export function evidenceError(e:unknown):string {
  if(e instanceof ApiError){if(e.status===401||e.status===403&&['forbidden','role_required'].includes(e.code??''))return 'Current owner authorization is unavailable. Private evidence is closed.';
    if(e.status===409)return 'Source, project, observation or admission changed. Inspect the exact current workspace; do not blindly repeat.';
    if(e.status===503)return 'Measured fixture evidence is not configured or available.';
    if(e.status===404)return 'The requested private evidence receipt was not found.';
    if(e.status===403)return 'Core did not authorize these exact fixture bytes or operation.';
    if(e.status===502)return e.message;
    if(e.status===429)return 'Evidence host retention or request limit reached.';
    if(e.status===400)return 'Core rejected the exact evidence input.';}
  return 'The operation could not be confirmed. Inspect retained receipts before trying again.';
}
export class IntentEvidenceClient {
  #workspace:HttpWorkspace;#token:string;#request:typeof fetch;
  constructor(token='',request:typeof fetch=(a,b)=>globalThis.fetch(a,b)){this.#token=token;this.#request=request;this.#workspace=new HttpWorkspace(token,(a,b)=>request(a,{...b,redirect:'error'}));}
  async #call(projectId:string,path:string,body:Data|undefined,signal?:AbortSignal){
    if(!id(projectId))throw new ApiError('Invalid project.',400);abort(signal);
    const headers=new Headers({Accept:'application/json'});if(this.#token)headers.set('Authorization','Bearer '+this.#token);if(body)headers.set('Content-Type','application/json');
    const r=await this.#request('/api/projects/'+encodeURIComponent(projectId)+'/intents'+path,{credentials:'same-origin',cache:'no-store',redirect:'error',headers,signal,...(body?{method:'POST',body:JSON.stringify(body)}:{})});
    const data:unknown=r.headers.get('content-type')?.includes('json')?await r.json():undefined;abort(signal);
    if(!r.ok){const code=asData(asData(data).error).code;throw new ApiError('Core evidence HTTP '+r.status,r.status,typeof code==='string'?code:undefined);}
    if(data===undefined)return invalid();return data;
  }
  async capabilities(projectId:string,signal?:AbortSignal){return parseEvidenceCapabilities(await this.#call(projectId,'',undefined,signal));}
  async #own(projectId:string,signal?:AbortSignal){abort(signal);const s=await this.#workspace.getProject(projectId);abort(signal);if(s.role!=='owner')throw new ApiError('Current owner required.',403,'forbidden');return s;}
  async #fresh(scope:EvidenceScope,signal?:AbortSignal){const s=await this.#own(scope.project.id,signal),current=evidenceScope(s);if(!current||!same(current,scope))throw new ApiError('Exact current source changed.',409,'stale_intent_source');return s;}
  async #freshSource(source:EvidenceSource,revision=source.project.revision,signal?:AbortSignal){const snapshot=await this.#own(source.project.id,signal);if(!sourceMatches(evidenceScope(snapshot),source,revision))throw new ApiError('Exact source changed.',409,'stale_intent_source');return snapshot;}
  #pin(scope:EvidenceScope){return {expectedProjectRevision:scope.project.revision,expectedSurfaceRevision:scope.preview.pin.revision,manifestSha256:scope.preview.pin.sha256};}
  async capture(scope:EvidenceScope,target:CaptureTarget,signal?:AbortSignal){await this.#fresh(scope,signal);const c=await this.capabilities(scope.project.id,signal);if(!c.enabled||target.kind==='semantic'&&!c.semanticTargets.some(t=>t.semanticId===target.semanticId)||target.kind==='coordinate'&&(!Number.isFinite(target.x)||!Number.isFinite(target.y)||target.x<0||target.y<0||target.x>=c.viewport.width||target.y>=c.viewport.height))throw new ApiError('Current target or host missing.',409);const data=obj(await this.#call(scope.project.id,'/capture',{requestId:crypto.randomUUID(),...this.#pin(scope),target},signal));const cap=parseCapture(data.capture,scope.project.id);if(!sourceMatches(scope,cap.source)||cap.replayed||!same(cap.viewport,c.viewport)||target.kind==='semantic'&&cap.selection.objectId!==c.semanticTargets.find(t=>t.semanticId===target.semanticId)?.objectId)return invalid();return cap;}
  async getCapture(projectId:string,captureId:string,signal?:AbortSignal){await this.#own(projectId,signal);const c=parseCapture(obj(await this.#call(projectId,'/captures/'+encodeURIComponent(mustId(captureId)),undefined,signal)).capture,projectId);if(c.captureId!==captureId)return invalid();return c;}
  async getCorrection(capture:EvidenceCapture,signal?:AbortSignal){await this.#own(capture.source.project.id,signal);try{return parseCorrection(await this.#call(capture.source.project.id,'/captures/'+encodeURIComponent(capture.captureId)+'/correction',undefined,signal),capture);}catch(e){if(e instanceof ApiError&&e.status===404&&e.code==='intent_correction_not_found')return null;throw e;}}
  async correct(capture:EvidenceCapture,text:string,signal?:AbortSignal){await this.#freshSource(capture.source,undefined,signal);if(!text.trim()||text.length>140)throw new ApiError('Enter a correction of at most 140 characters.',400);return parseCorrection(await this.#call(capture.source.project.id,'/correct',{requestId:crypto.randomUUID(),captureId:capture.captureId,text},signal),capture,{text});}
  async answer(capture:EvidenceCapture,correction:CorrectionReceipt,choiceId:string,signal?:AbortSignal){await this.#freshSource(capture.source,undefined,signal);if(correction.captureId!==capture.captureId||correction.result.status!=='clarification'||!correction.result.choices.some(c=>c.id===choiceId))throw new ApiError('Choose a current clarification.',409);return parseCorrection(await this.#call(capture.source.project.id,'/answer',{requestId:crypto.randomUUID(),captureId:capture.captureId,choiceId},signal),capture,{choiceId,correctionId:correction.correction.id});}
  async approve(capture:EvidenceCapture,correction:CorrectionReceipt,signal?:AbortSignal){const p=correction.result;if(p.status!=='proposed'||correction.captureId!==capture.captureId)throw new ApiError('Current measured proposal required.',409);const snap=await this.#freshSource(capture.source,p.projectRevision,signal);if(!same(snap.requirements.find(r=>r.id===p.plan.requirement.id),p.plan.requirement))return invalid('Current canonical proposal is not available.');const data=obj(await this.#call(capture.source.project.id,'/requirements/'+encodeURIComponent(p.plan.requirement.id)+'/approve',{requestId:crypto.randomUUID(),planHash:p.plan.planHash},signal)),approved=plan(data.requirement,capture,'approved'),event=scopedEvent(data.event,capture.source.project.id,'user','requirement.approved');if(!same(approved.requirement,{...p.plan.requirement,status:'approved'})||!same(event.payload.requirement,approved.requirement)||typeof data.replayed!=='boolean')return invalid();return {capture,plan:approved,proposalEventId:p.event.id,approvalEventId:event.id};}
  async getApproved(projectId:string,requirementId:string,signal?:AbortSignal):Promise<ApprovedEvidence>{const snapshot=await this.#own(projectId,signal),data=obj(await this.#call(projectId,'/requirements/'+encodeURIComponent(mustId(requirementId)),undefined,signal)),capture=parseCapture(data.capture,projectId),p=plan(data.requirement,capture,'approved');if(p.requirement.id!==requirementId||!same(snapshot.requirements.find(r=>r.id===requirementId),p.requirement))return invalid();return {capture,plan:p,proposalEventId:mustId(data.proposalEventId),approvalEventId:mustId(data.approvalEventId)};}
  async verify(scope:EvidenceScope,approved:ApprovedEvidence,signal?:AbortSignal){const snap=await this.#fresh(scope,signal);if(approved.capture.source.project.id!==scope.project.id||!same(snap.requirements.find(r=>r.id===approved.plan.requirement.id),approved.plan.requirement))throw new ApiError('Exact approved plan required.',409);const req=crypto.randomUUID(),v=verification(obj(await this.#call(scope.project.id,'/verify',{requestId:req,requirementId:approved.plan.requirement.id,...this.#pin(scope)},signal)).verification,approved,undefined,scope);if(v.replayed||v.requestId!==req)return invalid();return v;}
  async getVerification(projectId:string,verificationId:string,approved:ApprovedEvidence,signal?:AbortSignal){await this.#own(projectId,signal);return verification(obj(await this.#call(projectId,'/verifications/'+encodeURIComponent(mustId(verificationId)),undefined,signal)).verification,approved,verificationId);}
  async review(v:VerificationReceipt,approved:ApprovedEvidence,decision:'approve'|'reject',signal?:AbortSignal){if(v.report.status!=='needs_review'||v.requirementId!==approved.plan.requirement.id)throw new ApiError('Current subjective result required.',409);await this.#freshSource(v.source,undefined,signal);const current=await this.getVerification(v.source.project.id,v.verificationId,approved,signal);if(current.report.status!=='needs_review'||!same(current.report,v.report)||!same(current.source,v.source))throw new ApiError('Review changed.',409);const req=crypto.randomUUID(),reviewId=current.report.reviewId;const val=verification(obj(await this.#call(v.source.project.id,'/verifications/'+encodeURIComponent(v.verificationId)+'/review',{requestId:req,reviewId,decision},signal)).verification,approved,undefined,undefined,{verificationId:v.verificationId,reviewId,decision});if(val.replayed||val.requestId!==req||!same(val.source,current.source))return invalid();return val;}
}
