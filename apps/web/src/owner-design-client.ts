/** Browser-safe boundary for the separate, deterministic staging owner design
 * contract. No generic action, executable artifact, provider or agent route. */
import {parseArtifactRef,parseId,parseJson,parseProject,parseRequirement,parseSelection,parseSurface} from '@merlin/protocol';
import type {ArtifactRef,JsonValue,Project,Requirement,Selection,Surface} from '@merlin/protocol';
export const OWNER_DESIGN_SURFACE='owner-structured-design-v1',OWNER_DESIGN_OBJECT='cta';
const MODE='workos-staging-structured';
const LIMITS={minDimension:16,maxDimension:1024,maxProposals:64,maxCommits:32,maxText:80,maxInstruction:400} as const;
export type DesignDocument={schema:'merlin.structured-design/v1';heading:string;buttonText:string;width:number;height:number};
export type DesignScope={projectId:string;tenantId:string;actorId:string};
export type DesignPin={projectRevision:number;surfaceId:string;surfaceRevision:number;objectId:string;artifact:ArtifactRef};
export type DesignState={document:DesignDocument;project:Project;surface:Surface;pin:DesignPin};
export type DesignCapability={enabled:false;mode:'disabled'}|{enabled:true;mode:typeof MODE;limits:typeof LIMITS;design:DesignState|null};
export type DesignChange={property:'width'|'height';before:number;after:number};
type Scalar=string|number|boolean|null;
export type DesignCheck={objectId:string;property:string;role:'change'|'preserve'|'guard';op:'eq'|'gte'|'lte';baseline:Scalar;expected:Scalar};
export type DesignResultCheck=DesignCheck&{actual:Scalar;passed:boolean};
export type DesignProposal={schema:'merlin.owner-design-proposal/v1';scope:DesignScope;pin:DesignPin;selectionDigest:string;captureDigest:string;requirement:Requirement;change:DesignChange;preserves:DesignCheck[];proposalDigest:string;effect:'not-authorized-or-executed'};
export type DesignPlan={status:'proposed';proposal:DesignProposal}|{status:'clarification';question:string;choices:string[]}|{status:'rejected';code:string};
export type ProposalResponse={requestId:string;plan:DesignPlan;selection:Selection;replayed:boolean};
export type ProposalAttempt={requestId:string;state:DesignState;instruction:string};
export type ApprovalAttempt={requestId:string;review:ProposalResponse&{plan:{status:'proposed';proposal:DesignProposal}}};
export type DesignReceipt={schema:'merlin.owner-design-receipt/v1';status:'applied';scope:DesignScope;requestId:string;proposalDigest:string;reviewDigest:string;approvalId:string;change:DesignChange;before:DesignPin;after:DesignPin;committedAt:string};
export type VerificationOutcome={status:'verified'|'failed';receipt:DesignReceipt;checks:DesignResultCheck[]}|{status:'blocked'|'uncertain';reason:string};
export class OwnerDesignError extends Error { readonly status:number;readonly code:string;constructor(status:number,code:string,message='Exact owner design operation unavailable.'){super(message);this.status=status;this.code=code;} }
const invalid=():never=>{throw new OwnerDesignError(502,'invalid_design_response','Core returned inconsistent structured design evidence.');};
const obj=(x:unknown):Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)?x as Record<string,unknown>:invalid();
const exact=(x:Record<string,unknown>,keys:string[])=>Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const integer=(x:unknown,min=0,max=Number.MAX_SAFE_INTEGER):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=min&&x<=max;
const hex=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const msg=(x:unknown,max=2048):x is string=>typeof x==='string'&&x.length<=max&&x.trim().length>0;
const id=(x:unknown)=>{try{return parseId(x);}catch{return invalid();}};
function parse<T>(f:(x:unknown)=>T,value:unknown){try{return f(value);}catch{return invalid();}}
function stable(v:JsonValue):string {if(v===null||typeof v!=='object')return JSON.stringify(v);if(Array.isArray(v))return '['+v.map(stable).join(',')+']';return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k]!)).join(',')+'}';}
const canonical=(v:unknown)=>stable(parseJson(v));
const equal=(a:unknown,b:unknown)=>canonical(a)===canonical(b);
async function digest(raw:unknown){const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(raw)));return [...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('');}
const scalar=(x:unknown):Scalar=>x===null||typeof x==='boolean'||typeof x==='string'&&x.length<=2048||typeof x==='number'&&Number.isFinite(x)&&Math.abs(x)<=Number.MAX_SAFE_INTEGER?x:invalid();
const safeDate=(x:unknown):x is string=>typeof x==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(x)&&Number.isFinite(Date.parse(x));
export const validDesignText=(v:unknown):v is string=>typeof v==='string'&&v===v.trim()&&v.length>=1&&v.length<=80&&!/[\x00-\x1f\x7f<>]/.test(v)&&!/^(?:javascript|vbscript|data):/i.test(v);
export const validDesignDimension=(v:unknown):v is number=>integer(v,16,1024);
export const validDesignInstruction=(v:unknown):v is string=>msg(v,400)&&!/[\x00-\x1f\x7f<>]/.test(v);
export function parseDesignDocument(raw:unknown):DesignDocument {
 const o=obj(raw);if(!exact(o,['schema','heading','buttonText','width','height'])||o.schema!=='merlin.structured-design/v1'||!validDesignText(o.heading)||!validDesignText(o.buttonText)||!validDesignDimension(o.width)||!validDesignDimension(o.height))return invalid();
 return {schema:o.schema,heading:o.heading,buttonText:o.buttonText,width:o.width,height:o.height};
}
function artifact(raw:unknown):ArtifactRef {const a=parse(parseArtifactRef,raw);if(a.id!==OWNER_DESIGN_SURFACE||a.kind!=='browser-bundle'||!hex(a.sha256)||a.uri!=='merlin://bundle/'+a.sha256)return invalid();return a;}
function pin(raw:unknown):DesignPin {const p=obj(raw),a=artifact(p.artifact);if(!exact(p,['projectRevision','surfaceId','surfaceRevision','objectId','artifact'])||!integer(p.projectRevision)||p.surfaceId!==OWNER_DESIGN_SURFACE||!integer(p.surfaceRevision)||p.objectId!==OWNER_DESIGN_OBJECT||a.revision!==p.surfaceRevision)return invalid();return {projectRevision:p.projectRevision,surfaceId:p.surfaceId,surfaceRevision:p.surfaceRevision,objectId:p.objectId,artifact:a};}
export const sameDesignPin=(a:DesignPin,b:DesignPin)=>equal(a,b);
function scope(raw:unknown,expected:DesignScope):DesignScope {const s=obj(raw);if(!exact(s,['projectId','tenantId','actorId'])||id(s.projectId)!==expected.projectId||id(s.tenantId)!==expected.tenantId||id(s.actorId)!==expected.actorId)return invalid();return expected;}
export function readDesignSurface(raw:unknown,projectId:string):{surface:Surface;document:DesignDocument} {
 const s=parse(parseSurface,raw),state=s.state,d=parseDesignDocument(state.structuredDesign),a=artifact(s.artifact);
 if(s.id!==OWNER_DESIGN_SURFACE||s.projectId!==projectId||s.kind!=='preview'||s.actions.length!==0||s.revision!==a.revision||!exact(state,['structuredDesign','objects','renderedMeasurements'])||state.renderedMeasurements!==false||!equal(state.objects,{cta:{width:d.width,height:d.height,text:d.buttonText},heading:{text:d.heading}}))return invalid();return {surface:s,document:d};
}
export function parseDesignState(raw:unknown,projectId:string):DesignState {
 const x=obj(raw),d=parseDesignDocument(x.document),p=parse(parseProject,x.project),v=readDesignSurface(x.surface,projectId),a=pin(x.pin);
 if(!exact(x,['document','project','surface','pin'])||p.id!==projectId||p.revision!==a.projectRevision||!equal(d,v.document)||v.surface.revision!==a.surfaceRevision||!equal(v.surface.artifact,a.artifact))return invalid();return {document:d,project:p,surface:v.surface,pin:a};
}
export function parseDesignCapability(raw:unknown,projectId:string):DesignCapability {
 const x=obj(raw);if(x.enabled===false&&x.mode==='disabled'&&exact(x,['enabled','mode']))return {enabled:false,mode:'disabled'};
 if(x.enabled!==true||x.mode!==MODE||!exact(x,['enabled','mode','limits','design'])||!equal(x.limits,LIMITS))return invalid();return {enabled:true,mode:MODE,limits:LIMITS,design:x.design===null?null:parseDesignState(x.design,projectId)};
}
function check(raw:unknown,result=false):DesignCheck|DesignResultCheck {
 const c=obj(raw);if(!exact(c,['objectId','property','role','op','baseline','expected',...(result?['actual','passed']:[])])||!['cta','heading'].includes(String(c.objectId))||typeof c.property!=='string'||!/^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(c.property)||!['change','preserve','guard'].includes(String(c.role))||!['eq','gte','lte'].includes(String(c.op)))return invalid();
 const out:DesignCheck={objectId:id(c.objectId),property:c.property,role:c.role as DesignCheck['role'],op:c.op as DesignCheck['op'],baseline:scalar(c.baseline),expected:scalar(c.expected)};
 if(!result)return out;const actual=scalar(c.actual),passed=out.op==='eq'?equal(actual,out.expected):typeof actual==='number'&&typeof out.expected==='number'&&(out.op==='gte'?actual>=out.expected:actual<=out.expected);if(c.passed!==passed)return invalid();return {...out,actual,passed};
}
function checks(raw:unknown,result=false){if(!Array.isArray(raw)||raw.length>256)return invalid();return raw.map(v=>check(v,result));}
function change(raw:unknown,document:DesignDocument):DesignChange {const c=obj(raw);if(!exact(c,['property','before','after'])||c.property!=='width'&&c.property!=='height'||c.before!==document[c.property]||!validDesignDimension(c.after)||c.after===c.before)return invalid();return {property:c.property,before:c.before,after:c.after};}
export async function parseDesignProposalResponse(raw:unknown,expected:DesignScope,attempt:ProposalAttempt):Promise<ProposalResponse> {
 const x=obj(raw),v=obj(x.plan),s=parse(parseSelection,x.selection),state=attempt.state;
 if(!exact(x,['requestId','plan','selection','replayed'])||x.requestId!==attempt.requestId||typeof x.replayed!=='boolean'||s.projectId!==expected.projectId||s.surfaceId!==OWNER_DESIGN_SURFACE||s.objectId!==OWNER_DESIGN_OBJECT||s.surfaceRevision!==state.pin.surfaceRevision||s.properties.width!==state.document.width||s.properties.height!==state.document.height)return invalid();
 let plan:DesignPlan;
 if(v.status==='clarification'&&exact(v,['status','question','choices'])&&msg(v.question)&&Array.isArray(v.choices)&&v.choices.length<=64){
   // Clarification is inert: display labels only. Never authorize a choice;
   // the owner submits a new explicit typed instruction with a new request ID.
   const choices=v.choices.map(c=>{const choice=obj(c);if(!msg(choice.label))return invalid();return choice.label;});plan={status:'clarification',question:v.question,choices};
 }else if(v.status==='rejected'&&exact(v,['status','code'])&&msg(v.code,100))plan={status:'rejected',code:v.code};
 else if(v.status==='proposed'&&exact(v,['status','proposal'])){
   const p=obj(v.proposal),r=parse(parseRequirement,p.requirement),sp=r.spec,sc=obj(sp.scope),co=obj(sp.correction),rep=obj(sp.replay),pPin=pin(p.pin);
   if(!exact(p,['schema','scope','pin','selectionDigest','captureDigest','requirement','change','preserves','proposalDigest','effect'])||p.schema!=='merlin.owner-design-proposal/v1'||p.effect!=='not-authorized-or-executed'||!hex(p.proposalDigest)||!hex(p.selectionDigest)||!hex(p.captureDigest)||!sameDesignPin(pPin,state.pin))return invalid();
   scope(p.scope,expected);const c=change(p.change,state.document),fixed=checks(p.preserves) as DesignCheck[],all=checks(sp.checks) as DesignCheck[];
   if(r.projectId!==expected.projectId||r.status!=='proposed'||sp.format!=='merlin.intent/v0'||!hex(sp.planHash)||r.id!=='intent-'+sp.planHash||!exact(sp,['format','captured','scope','correction','replay','checks','preferences','dependsOn','planHash'])||
      sc.kind!=='preview'||!equal(sc,{...state.pin,kind:'preview'})||co.channel!=='text'||co.text!==attempt.instruction||!Array.isArray(rep.steps)||rep.steps.length!==0||rep.initialRevision!==state.pin.surfaceRevision||!Array.isArray(sp.preferences)||sp.preferences.length!==0||!Array.isArray(sp.dependsOn)||r.evidenceIds.length!==2||co.observationId!==r.evidenceIds[0])return invalid();
   const changed=all.filter(z=>z.role==='change'),rest=all.filter(z=>z.role!=='change'),opp=c.property==='width'?'height':'width';
   if(changed.length!==1||!equal(changed[0],{objectId:OWNER_DESIGN_OBJECT,property:c.property,role:'change',op:'eq',baseline:c.before,expected:c.after})||!equal(rest,fixed)||!fixed.some(z=>z.objectId===OWNER_DESIGN_OBJECT&&z.property===opp&&z.op==='eq'&&z.baseline===state.document[opp]&&z.expected===state.document[opp]))return invalid();
   for(const [objectId,property] of [['heading','text'],['cta','text'],['cta','color'],['cta','backgroundColor']])if(!fixed.some(z=>z.objectId===objectId&&z.property===property&&z.op==='eq'&&equal(z.baseline,z.expected)))return invalid();
   const {proposalDigest,...body}=p,{planHash,...replayPlan}=sp;
   if(await digest(s)!==p.selectionDigest||await digest(body)!==proposalDigest||await digest({projectId:r.projectId,evidenceIds:r.evidenceIds,plan:replayPlan})!==planHash)return invalid();
   plan={status:'proposed',proposal:{schema:p.schema,scope:expected,pin:pPin,selectionDigest:p.selectionDigest,captureDigest:p.captureDigest,requirement:r,change:c,preserves:fixed,proposalDigest:p.proposalDigest,effect:p.effect}};
 }else return invalid();
 return {requestId:attempt.requestId,plan,selection:s,replayed:x.replayed};
}
export function parseDesignReceipt(raw:unknown,expected:DesignScope,a:ApprovalAttempt):DesignReceipt {
 const x=obj(raw),p=a.review.plan.proposal,b=pin(x.before),after=pin(x.after);
 if(!exact(x,['schema','status','scope','requestId','proposalDigest','reviewDigest','approvalId','change','before','after','committedAt'])||x.schema!=='merlin.owner-design-receipt/v1'||x.status!=='applied'||x.requestId!==a.requestId||x.proposalDigest!==p.proposalDigest||!hex(x.reviewDigest)||!safeDate(x.committedAt)||!equal(x.change,p.change)||!sameDesignPin(b,p.pin)||after.surfaceRevision!==b.surfaceRevision+1||after.projectRevision<=b.projectRevision||after.artifact.sha256===b.artifact.sha256)return invalid();scope(x.scope,expected);
 return {schema:x.schema,status:x.status,scope:expected,requestId:a.requestId,proposalDigest:p.proposalDigest,reviewDigest:x.reviewDigest,approvalId:id(x.approvalId),change:p.change,before:b,after,committedAt:x.committedAt};
}
export function parseDesignOutcome(raw:unknown,expected:DesignScope,a:ApprovalAttempt,receipt:DesignReceipt):VerificationOutcome {
 const x=obj(raw);
 if(x.status==='blocked'&&exact(x,['status','reason'])&&msg(x.reason,128))return {status:'blocked',reason:x.reason};
 if(x.status==='uncertain'&&exact(x,['status','requestId','reason'])&&x.requestId===a.requestId&&msg(x.reason,128))return {status:'uncertain',reason:x.reason};
 if(!exact(x,['status','receipt','report'])||x.status!=='verified'&&x.status!=='failed'||!equal(parseDesignReceipt(x.receipt,expected,a),receipt))return invalid();
 const r=obj(x.report),p=a.review.plan.proposal,expectedChecks=p.requirement.spec.checks,candidate={projectId:expected.projectId,projectRevision:receipt.after.projectRevision,surfaceId:OWNER_DESIGN_SURFACE,initialRevision:receipt.after.surfaceRevision,artifact:receipt.after.artifact};
 if(r.requirementId!==p.requirement.id||r.surfaceRevision!==receipt.after.surfaceRevision||!equal(r.candidate,candidate)||!Array.isArray(r.trace)||r.trace.length!==0)return invalid();
 const observed=checks(r.checks,true) as DesignResultCheck[];if(!equal(observed.map(({actual:_,passed:__,...c})=>c),expectedChecks))return invalid();
 if(x.status==='verified'&&(r.status!=='passed'||r.human!=='not_required'||!observed.every(c=>c.passed))||x.status==='failed'&&(r.status!=='failed'||r.reason!=='measurement'||observed.every(c=>c.passed)))return invalid();
 return {status:x.status,receipt,checks:observed};
}
export class OwnerDesignClient {
 readonly scope:DesignScope;readonly request:typeof fetch;
 constructor(scope:DesignScope,request:typeof fetch=(a,b)=>globalThis.fetch(a,b)){id(scope.projectId);id(scope.tenantId);id(scope.actorId);this.scope=scope;this.request=request;}
 private async call(path='',body?:Record<string,unknown>,signal?:AbortSignal){
  signal?.throwIfAborted();const response=await this.request('/api/projects/'+encodeURIComponent(this.scope.projectId)+'/design'+path,{credentials:'same-origin',cache:'no-store',redirect:'error',signal,headers:{accept:'application/json',...(body?{'content-type':'application/json'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  const data=response.headers.get('content-type')?.includes('json')?await response.json():undefined;signal?.throwIfAborted();
  if(!response.ok){const e=data&&typeof data==='object'?data.error:undefined;throw new OwnerDesignError(response.status,typeof e?.code==='string'?e.code:'design_http_error');}if(data===undefined)return invalid();return data as unknown;
 }
 async localAvailable(signal?:AbortSignal){const r=obj(await this.call('/local-suggestion',undefined,signal));if(!exact(r,['available'])||typeof r.available!=='boolean')return invalid();return r.available;}
 async localSuggestion(a:ProposalAttempt,signal?:AbortSignal){
  const p=a.state.pin;
  if(!validDesignInstruction(a.instruction))return invalid();
  const x=obj(await this.call('/local-suggestion',{expectedProjectRevision:p.projectRevision,expectedSurfaceRevision:p.surfaceRevision,artifactSha256:p.artifact.sha256,objectId:OWNER_DESIGN_OBJECT,instruction:a.instruction},signal)),d=obj(x.draft);
  if(!exact(x,['model','draft','effect'])||x.model!=='Qwen2.5-1.5B-Instruct-Q4_K_M'||x.effect!=='not-authorized-or-executed')return invalid();
  if(d.kind==='clarify'&&exact(d,['kind']))return null;
  if(!exact(d,['kind','value'])||(d.kind!=='width'&&d.kind!=='height')||!validDesignDimension(d.value))return invalid();
  return 'Set '+d.kind+' to '+String(d.value)+'px and keep '+(d.kind==='width'?'height':'width');
 }
 async capability(signal?:AbortSignal){return parseDesignCapability(await this.call('',undefined,signal),this.scope.projectId);}
 async create(requestId:string,expectedProjectRevision:number,document:DesignDocument,signal?:AbortSignal){id(requestId);const d=parseDesignDocument(document),raw=obj(await this.call('',{requestId,expectedProjectRevision,heading:d.heading,buttonText:d.buttonText,width:d.width,height:d.height},signal)),state=parseDesignState(raw.state,this.scope.projectId);if(!exact(raw,['state','replayed'])||raw.replayed!==false||!equal(state.document,d)||state.project.revision!==expectedProjectRevision+1||state.pin.surfaceRevision!==0)return invalid();return state;}
 async propose(a:ProposalAttempt,signal?:AbortSignal){const p=a.state.pin;if(!validDesignInstruction(a.instruction))return invalid();id(a.requestId);const result=await parseDesignProposalResponse(await this.call('/proposals',{requestId:a.requestId,expectedProjectRevision:p.projectRevision,expectedSurfaceRevision:p.surfaceRevision,artifactSha256:p.artifact.sha256,objectId:OWNER_DESIGN_OBJECT,instruction:a.instruction},signal),this.scope,a);if(result.replayed)return invalid();return result;}
 async lookupProposal(a:ProposalAttempt,signal?:AbortSignal){const x=obj(await this.call('/proposals/requests/'+encodeURIComponent(a.requestId),undefined,signal));if(x.status==='unknown'&&exact(x,['status','requestId'])&&x.requestId===a.requestId)return null;const p=await parseDesignProposalResponse(x,this.scope,a);if(!p.replayed)return invalid();return p;}
 async approve(a:ApprovalAttempt,signal?:AbortSignal){const p=a.review.plan.proposal,x=obj(await this.call('/proposals/'+p.proposalDigest+'/approve',{requestId:a.requestId,selectionDigest:p.selectionDigest,decision:'approve'},signal));if(!exact(x,['receipt','replayed','verification'])||x.verification!=='not-run'||x.replayed!==false)return invalid();return parseDesignReceipt(x.receipt,this.scope,a);}
 async lookupReceipt(a:ApprovalAttempt,signal?:AbortSignal){const p=a.review.plan.proposal,query=new URLSearchParams({proposalDigest:p.proposalDigest,selectionDigest:p.selectionDigest}),x=obj(await this.call('/receipts/'+encodeURIComponent(a.requestId)+'?'+query,undefined,signal));if(x.status==='unknown'&&exact(x,['status','requestId'])&&x.requestId===a.requestId)return null;if(x.status!=='applied'||!exact(x,['status','receipt']))return invalid();return parseDesignReceipt(x.receipt,this.scope,a);}
 async verify(a:ApprovalAttempt,receipt:DesignReceipt,signal?:AbortSignal){return parseDesignOutcome(await this.call('/receipts/'+encodeURIComponent(a.requestId)+'/verify',{reviewDigest:receipt.reviewDigest},signal),this.scope,a,receipt);}
}
