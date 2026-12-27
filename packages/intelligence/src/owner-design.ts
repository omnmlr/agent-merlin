/**
 * Read-only deterministic owner design agent contract. Produces an inert,
 * revision-bound structural proposal and reconciles an independently
 * committed exact receipt; never performs or grants a project mutation.
 * Only a future authenticated host may create/authorize/apply/lookup.
 */
import { compileIntent,verifyRequirement } from '@merlin/intent';
import type { ArtifactRef as IntentArtifactRef,Check,Choice,CompileInput,IntentRequirement,ReplayDriver,VerificationResult } from '@merlin/intent';
import { parseArtifactRef,parseEvent,parseId,parseJson,parseProject,parseSelection,parseSurface } from '@merlin/protocol';
import type { ArtifactRef,Event,Selection } from '@merlin/protocol';
import { check,digest } from './boundary.ts';

export type DesignDimension='width'|'height';
export interface OwnerDesignScope { projectId:string;tenantId:string;actorId:string }
export interface OwnerDesignPin { projectRevision:number;surfaceId:string;surfaceRevision:number;objectId:string;artifact:ArtifactRef }
export interface OwnerDesignChange { property:DesignDimension;before:number;after:number }
export interface OwnerDesignProposal {
  schema:'merlin.owner-design-proposal/v1';
  scope:OwnerDesignScope;
  pin:OwnerDesignPin;
  selectionDigest:string;
  captureDigest:string;
  requirement:IntentRequirement;
  change:OwnerDesignChange;
  preserves:Check[];
  proposalDigest:string;
  effect:'not-authorized-or-executed';
}
export type OwnerDesignPlan =
  {status:'proposed';proposal:OwnerDesignProposal}|
  {status:'clarification';question:string;choices:Choice[]}|
  {status:'rejected';code:string};
export interface CurrentOwnerDesign {
  scope:OwnerDesignScope;role:'owner';pin:OwnerDesignPin;
  /** Exact owner-selected baseline when reviewing; optional after commit. */
  selection?:Selection;
}
export interface ReviewedOwnerDesign {
  schema:'merlin.owner-design-review/v1';proposal:OwnerDesignProposal;approval:Event;reviewDigest:string;
  /** The host must now independently authorize/atomically apply; no capability is conveyed by this value. */
  effect:'not-authorized-or-executed';
}
export interface OwnerDesignAppliedReceipt {
  schema:'merlin.owner-design-receipt/v1';status:'applied';scope:OwnerDesignScope;requestId:string;
  proposalDigest:string;reviewDigest:string;approvalId:string;change:OwnerDesignChange;
  before:OwnerDesignPin;after:OwnerDesignPin;committedAt:string;
}
export interface OwnerDesignEvidenceHost {
  /** Trusted host reads actual owner membership/session and current project/surface/artifact. */
  current(signal:AbortSignal):Promise<CurrentOwnerDesign>;
  /** Read-only durable lookup. A missing receipt never authorizes a new attempt. */
  lookup(requestId:string,reviewDigest:string,signal:AbortSignal):Promise<unknown>;
  /** Independently resolve approved actual candidate bytes, in a sandbox; never expose act(). */
  isolate(pin:OwnerDesignPin,setupId:string,signal:AbortSignal):Promise<{driver:Pick<ReplayDriver,'reset'|'observe'>;close():Promise<void>|void}>;
}
export type OwnerDesignOutcome =
  {status:'verified';receipt:OwnerDesignAppliedReceipt;report:Extract<VerificationResult,{status:'passed'}>}|
  {status:'failed';receipt:OwnerDesignAppliedReceipt;report:Extract<VerificationResult,{status:'failed'}>}|
  {status:'uncertain';requestId:string;reason:'no-exact-receipt'|'pending-or-unknown'|'lookup-unavailable'}|
  {status:'blocked';reason:string};
const HASH=/^[a-f0-9]{64}$/;
const safeId=(value:unknown)=>parseId(value);
const sha=(value:unknown):value is string=>typeof value==='string'&&HASH.test(value);
const eq=(a:unknown,b:unknown)=>digest(a)===digest(b);
const object=(value:unknown):Record<string,unknown>=>{
  check(value!==null&&typeof value==='object'&&!Array.isArray(value),'invalid_design_object');
  return value as Record<string,unknown>;
};
const integer=(v:unknown,min=0,max=Number.MAX_SAFE_INTEGER):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const isDimension=(x:unknown):x is DesignDimension=>x==='width'||x==='height';
const date=(x:unknown):x is string=>typeof x==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(x)&&Number.isFinite(Date.parse(x));
function exactKeys(r:Record<string,unknown>,keys:readonly string[]){
  check(Object.keys(r).length===keys.length&&keys.every(k=>Object.hasOwn(r,k)),'invalid_design_fields');
}
function scopeOf(value:unknown):OwnerDesignScope{
  const s=object(parseJson(value));exactKeys(s,['projectId','tenantId','actorId']);
  return {projectId:safeId(s.projectId),tenantId:safeId(s.tenantId),actorId:safeId(s.actorId)};
}
function artifactOf(value:unknown):ArtifactRef{
  const a=parseArtifactRef(value);
  check(a.kind==='browser-bundle'&&sha(a.sha256)&&a.uri==='merlin://bundle/'+a.sha256,'unqualified_design_artifact');
  return a;
}
function pinOf(value:unknown):OwnerDesignPin{
  const p=object(parseJson(value));exactKeys(p,['projectRevision','surfaceId','surfaceRevision','objectId','artifact']);
  check(integer(p.projectRevision)&&integer(p.surfaceRevision),'invalid_design_revision');
  return {projectRevision:p.projectRevision,surfaceId:safeId(p.surfaceId),surfaceRevision:p.surfaceRevision,objectId:safeId(p.objectId),artifact:artifactOf(p.artifact)};
}
function intentPin(req:IntentRequirement):OwnerDesignPin{
  const s=req.spec.scope;
  check(s.kind==='preview'||s.kind==='document','unsupported_design_surface');
  return pinOf({projectRevision:s.projectRevision,surfaceId:s.surfaceId,surfaceRevision:s.surfaceRevision,objectId:s.objectId,artifact:s.artifact});
}
function boundedChange(checks:readonly Check[],target:string):{change:OwnerDesignChange;preserves:Check[]}|null{
  const changes=checks.filter(c=>c.role==='change');
  if(changes.length!==1)return null;
  const c=changes[0];
  if(!c||c.objectId!==target||!isDimension(c.property)||c.op!=='eq'||typeof c.baseline!=='number'||
    !Number.isFinite(c.baseline)||c.baseline<=0||c.baseline>4096||!integer(c.expected,16,1024)||c.expected===c.baseline)return null;
  const opposite=c.property==='width'?'height':'width';
  const preserves=checks.filter(x=>x.role!=='change');
  if(!preserves.some(x=>x.objectId===target&&x.property===opposite&&x.op==='eq'&&typeof x.baseline==='number'&&Number.isFinite(x.baseline)&&
    x.baseline>0&&x.expected===x.baseline))return null;
  return {change:{property:c.property,before:c.baseline,after:c.expected},preserves:structuredClone(preserves)};
}
const clarify=():OwnerDesignPlan=>({status:'clarification',question:'Choose one exact width or height from 16 to 1024 pixels, and say the other dimension must stay unchanged. Example: Set width to 180px and keep height.',choices:[]});
/** Trusted-host input only. Do not accept a browser-supplied measured Surface,
 * private correction event, role or protected requirement registry as fact. */
export function prepareOwnerDesignChange(scope:OwnerDesignScope,raw:CompileInput):OwnerDesignPlan{
  try{
    const s=scopeOf(scope),data=structuredClone(raw);
    const p=parseProject(data.project),surface=parseSurface(data.surface),selection=parseSelection(data.selection),obs=parseEvent(data.observation);
    parseEvent(data.correction);
    if(data.answer)parseEvent(data.answer);
    check(p.id===s.projectId&&surface.projectId===p.id&&selection.projectId===p.id&&selection.surfaceId===surface.id&&selection.surfaceRevision===surface.revision,'design_scope_mismatch');
    check((surface.kind==='preview'||surface.kind==='document')&&surface.artifact!==undefined,'unsupported_design_surface');
    const pin=pinOf({projectRevision:p.revision,surfaceId:surface.id,surfaceRevision:surface.revision,objectId:selection.objectId,artifact:surface.artifact});
    // v1 is a direct structural document edit, not replay of mutation steps.
    check(Array.isArray(obs.payload.steps)&&obs.payload.steps.length===0&&obs.payload.initialRevision===surface.revision,'design_requires_readonly_baseline');
    const compiled=compileIntent(data);
    if(compiled.status==='rejected')return {status:'rejected',code:compiled.code};
    if(compiled.status==='clarification'){
      const choices=compiled.choices.filter(c=>!c.preferences.length&&boundedChange(c.checks,pin.objectId)!==null);
      // Do not show unsupported alternatives as valid design actions.
      return choices.length===compiled.choices.length&&choices.length>0?{status:'clarification',question:compiled.question,choices:structuredClone(choices)}:clarify();
    }
    const req=compiled.requirement;
    check(eq(pin,intentPin(req))&&req.projectId===s.projectId&&req.status==='proposed'&&req.spec.replay.steps.length===0,'design_plan_binding');
    if(req.spec.preferences.length)return clarify();
    const edit=boundedChange(req.spec.checks,pin.objectId);
    if(!edit)return clarify();
    // Normalize display title only, not plan/correction/evidence identity.
    const requirement:IntentRequirement={...req,title:req.title.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,140)};
    const content={schema:'merlin.owner-design-proposal/v1' as const,scope:s,pin,selectionDigest:digest(selection),captureDigest:digest(data),
      requirement,change:edit.change,preserves:edit.preserves,effect:'not-authorized-or-executed' as const};
    const proposal:OwnerDesignProposal={...content,proposalDigest:digest(content)};
    return {status:'proposed',proposal:structuredClone(proposal)};
  }catch{return {status:'rejected',code:'invalid_or_stale_design_capture'};}
}
function approvedEnvelope(proposal:OwnerDesignProposal):OwnerDesignProposal {
  const p=structuredClone(parseJson(proposal) as unknown as OwnerDesignProposal);
  const {proposalDigest,...body}=p;
  check(p.schema==='merlin.owner-design-proposal/v1'&&p.effect==='not-authorized-or-executed'&&sha(proposalDigest)&&digest(body)===proposalDigest&&
    sha(p.selectionDigest)&&sha(p.captureDigest),'invalid_design_proposal');
  const s=scopeOf(p.scope),pin=pinOf(p.pin),r=p.requirement;
  check(r.status==='proposed'&&r.projectId===s.projectId&&p.requirement.id==='intent-'+p.requirement.spec.planHash&&sha(p.requirement.spec.planHash)&&eq(intentPin(r),pin)&&
    r.spec.format==='merlin.intent/v0'&&r.spec.replay.steps.length===0&&r.spec.replay.initialRevision===pin.surfaceRevision&&r.spec.preferences.length===0,'invalid_design_plan');
  const {planHash,...plan}=r.spec;
  check(digest({projectId:r.projectId,evidenceIds:r.evidenceIds,plan})===planHash,'invalid_design_plan_hash');
  const e=boundedChange(r.spec.checks,pin.objectId);
  check(e&&eq(e.change,p.change)&&eq(e.preserves,p.preserves),'invalid_design_change');
  return p;
}
function requireCurrent(value:CurrentOwnerDesign,scope:OwnerDesignScope):OwnerDesignPin{
  check(value&&value.role==='owner'&&eq(scopeOf(value.scope),scope),'design_owner_scope_changed');
  return pinOf(value.pin);
}
/** Records a received trusted owner decision as inert data. A hash is not
 * authorization. The real host must verify origin/session/role and atomically
 * admit exact reviewed plan+prior state when it later implements apply. */
export function reviewOwnerDesignChange(proposal:OwnerDesignProposal,current:CurrentOwnerDesign,rawApproval:Event):ReviewedOwnerDesign{
  const p=approvedEnvelope(proposal),pin=requireCurrent(current,p.scope);
  check(eq(pin,p.pin)&&current.selection!==undefined,'design_review_stale');
  const selection=parseSelection(current.selection);
  check(selection.projectId===p.scope.projectId&&selection.surfaceId===pin.surfaceId&&selection.objectId===pin.objectId&&
    selection.surfaceRevision===pin.surfaceRevision&&digest(selection)===p.selectionDigest,'design_review_selection_changed');
  const approval=parseEvent(rawApproval),payload=object(approval.payload);
  exactKeys(payload,['tenantId','actorId','proposalDigest','selectionDigest','decision']);
  const stamp=p.requirement.spec.captured,approvalTime=Date.parse(approval.timestamp),captureTime=Date.parse(stamp.timestamp);
  check(approval.source==='user'&&approval.type==='design.owner-approved'&&approval.projectId===p.scope.projectId&&
    payload.actorId===p.scope.actorId&&payload.tenantId===p.scope.tenantId&&payload.proposalDigest===p.proposalDigest&&
    payload.selectionDigest===p.selectionDigest&&payload.decision==='approve'&&!p.requirement.evidenceIds.includes(approval.id)&&
    (stamp.seq===undefined?approval.seq===undefined&&approvalTime>captureTime:
      approval.seq!==undefined&&approval.seq>stamp.seq&&approvalTime>=captureTime),'invalid_design_owner_approval');
  const body={schema:'merlin.owner-design-review/v1' as const,proposal:p,approval,effect:'not-authorized-or-executed' as const};
  return structuredClone({...body,reviewDigest:digest(body)});
}
function validReview(review:ReviewedOwnerDesign):ReviewedOwnerDesign{
  const r=structuredClone(parseJson(review) as unknown as ReviewedOwnerDesign);
  const {reviewDigest,...body}=r;
  check(r.schema==='merlin.owner-design-review/v1'&&r.effect==='not-authorized-or-executed'&&sha(reviewDigest)&&digest(body)===reviewDigest,'invalid_design_review');
  const p=approvedEnvelope(r.proposal),approval=parseEvent(r.approval),payload=object(approval.payload);
  exactKeys(payload,['tenantId','actorId','proposalDigest','selectionDigest','decision']);
  const stamp=p.requirement.spec.captured;
  check(approval.type==='design.owner-approved'&&approval.source==='user'&&approval.projectId===p.scope.projectId&&!p.requirement.evidenceIds.includes(approval.id)&&
    payload.actorId===p.scope.actorId&&payload.tenantId===p.scope.tenantId&&payload.proposalDigest===p.proposalDigest&&
    payload.selectionDigest===p.selectionDigest&&payload.decision==='approve'&&
    (stamp.seq===undefined?approval.seq===undefined&&Date.parse(approval.timestamp)>Date.parse(stamp.timestamp):
      approval.seq!==undefined&&approval.seq>stamp.seq&&Date.parse(approval.timestamp)>=Date.parse(stamp.timestamp)),'invalid_design_review_approval');
  return r;
}
function receiptOf(raw:unknown,review:ReviewedOwnerDesign,requestId:string):OwnerDesignAppliedReceipt{
  const v=object(parseJson(raw));
  exactKeys(v,['schema','status','scope','requestId','proposalDigest','reviewDigest','approvalId','change','before','after','committedAt']);
  const p=review.proposal,before=pinOf(v.before),after=pinOf(v.after);
  check(v.schema==='merlin.owner-design-receipt/v1'&&v.status==='applied'&&v.requestId===requestId&&eq(scopeOf(v.scope),p.scope)&&
    v.proposalDigest===p.proposalDigest&&v.reviewDigest===review.reviewDigest&&v.approvalId===review.approval.id&&eq(v.change,p.change)&&eq(before,p.pin)&&
    after.surfaceId===before.surfaceId&&after.objectId===before.objectId&&after.projectRevision>before.projectRevision&&
    after.surfaceRevision===before.surfaceRevision+1&&after.artifact.id===before.artifact.id&&after.artifact.kind===before.artifact.kind&&
    after.artifact.revision>before.artifact.revision&&after.artifact.sha256!==before.artifact.sha256&&date(v.committedAt)&&
    Date.parse(v.committedAt)>=Date.parse(review.approval.timestamp),'design_receipt_mismatch');
  return {schema:'merlin.owner-design-receipt/v1',status:'applied',scope:scopeOf(v.scope),requestId,proposalDigest:p.proposalDigest,
    reviewDigest:review.reviewDigest,approvalId:review.approval.id,change:structuredClone(p.change),before,after,committedAt:v.committedAt};
}
/** No apply(), generic action route, model or retry exists here. Only the
 * actual host can attest a durable receipt; the independent driver observes
 * the exact latest pinned rendered candidate without an action method. */
export async function reconcileOwnerDesignChange(input:ReviewedOwnerDesign,requestId:string,host:OwnerDesignEvidenceHost,signal=new AbortController().signal):Promise<OwnerDesignOutcome>{
  let r:ReviewedOwnerDesign,receipt:OwnerDesignAppliedReceipt;
  try{r=validReview(input);safeId(requestId);signal.throwIfAborted();requireCurrent(await host.current(signal),r.proposal.scope);signal.throwIfAborted();}
  catch{return {status:'blocked',reason:'invalid_review_or_owner_scope'};}
  let raw:unknown;
  try{raw=await host.lookup(requestId,r.reviewDigest,signal);signal.throwIfAborted();}
  catch{return {status:'uncertain',requestId,reason:'lookup-unavailable'};}
  if(raw===null||raw===undefined)return {status:'uncertain',requestId,reason:'no-exact-receipt'};
  try{
    const v=object(parseJson(raw));
    if(v.status==='pending'||v.status==='unknown'){
      check(v.requestId===requestId&&v.reviewDigest===r.reviewDigest&&eq(scopeOf(v.scope),r.proposal.scope),'design_receipt_mismatch');
      return {status:'uncertain',requestId,reason:'pending-or-unknown'};
    }
    receipt=receiptOf(v,r,requestId);
  }catch{return {status:'blocked',reason:'malformed_or_mismatched_receipt'};}
  let isolated:Awaited<ReturnType<OwnerDesignEvidenceHost['isolate']>>|undefined;
  try{
    const current=requireCurrent(await host.current(signal),r.proposal.scope);
    signal.throwIfAborted();
    if(!eq(current,receipt.after))return {status:'blocked',reason:'historical_receipt_not_current_candidate'};
    isolated=await host.isolate(receipt.after,r.proposal.requirement.spec.replay.setupId,signal);
    signal.throwIfAborted();
    // Deliberately no act() copied, even if host accidentally returns one.
    const readonlyDriver:ReplayDriver={reset:(setup,target,abort)=>isolated!.driver.reset(setup,target,abort),observe:abort=>isolated!.driver.observe(abort)};
    // This status is a local input to the existing verifier, based on the
    // validated trusted review+receipt. It does not register Core authority.
    const report=await verifyRequirement({...r.proposal.requirement,status:'approved'},
      {projectId:r.proposal.scope.projectId,surfaceId:receipt.after.surfaceId,projectRevision:receipt.after.projectRevision,
        initialRevision:receipt.after.surfaceRevision,artifact:receipt.after.artifact as IntentArtifactRef},readonlyDriver,{signal});
    signal.throwIfAborted();
    // A successful report also requires terminating its independent renderer.
    const finished=isolated;isolated=undefined;
    await finished.close();
    signal.throwIfAborted();
    const after=requireCurrent(await host.current(signal),r.proposal.scope);
    if(!eq(after,receipt.after))return {status:'blocked',reason:'current_candidate_changed_during_verification'};
    if(report.status==='passed'&&report.trace.length===0)return {status:'verified',receipt,report};
    if(report.status==='failed'&&report.trace.length===0)return {status:'failed',receipt,report};
    return {status:'blocked',reason:'independent_evidence_unavailable'};
  }catch{return {status:'blocked',reason:'scope_changed_or_evidence_unavailable'};}
  finally{try{await isolated?.close();}catch{/* No authority or retry on cleanup failure. */}}
}
