import type { ManagedOrder, ObservedTurn, ReviewedPlan } from '@merlin/intelligence';
import { approvedReference } from './orchestration-state.ts';
import { fail } from './errors.ts';
import type { CoreStore } from './store.ts';
import { asObject, fingerprint, id, jsonObject, onlyKeys, revision, str } from './validation.ts';

/** Closed vocabulary. An extension must supply a reviewed template and a
 * supported output authority, then opt individual workers into it. */
const templates = {
  website: 'Check the website in this workspace. Inspect the local entry page and its primary control. Report concrete findings.',
  audit: 'Review the local project for build and accessibility regressions. Report findings without editing files.',
  rebuild: 'Rebuild the current local static page as preview.html. Preserve the approved behavior and layout.',
  revise: 'Apply only this approved layout change to preview.html.',
} as const;
const boundary = ' Stay in this project. Do not access credentials, use the network, publish, message anyone or request broader permissions.';
export type WorkerCapability = keyof typeof templates;
export interface WorkerRegistration {
  workerId:string; resource:string; capabilities:readonly WorkerCapability[];
}
type Task={workerId?:string;capability:'website'|'audit'|'rebuild';after?:string[]};
export interface OwnerRequest {
  requestId:string;
  seq:number;
  expectedProjectRevision:number;
  direction:
    | ({kind:'start'} & Task)
    | ({kind:'replace'|'queue';observed:ObservedTurn} & Task)
    | {kind:'queue';workerId:string;capability:'revise';observed:ObservedTurn;review:ReviewedPlan;after?:string[]}
    | {kind:'steer';observed:ObservedTurn;directive:'report'|'finish'}
    | {kind:'interrupt'|'discard';observed:ObservedTurn}
    | {kind:'cancel';jobId:string}
    | {kind:'resume';sessionId:string;threadId:string}
    | {kind:'accept';observed:ObservedTurn;publicationEventId:string|null};
}
type Mode='fixture'|'live';
type Context={mode:Mode;projectId:string;actorId:string;workers:readonly WorkerRegistration[];store:CoreStore};

export function workerCatalog(workers:readonly WorkerRegistration[],mode:Mode,canPublish:boolean) {
  return {tools:[],workers:workers.map(w=>{
    if(!Array.isArray(w.capabilities)||!w.capabilities.length||new Set(w.capabilities).size!==w.capabilities.length||
      w.capabilities.some(k=>!Object.hasOwn(templates,k) || (['revise','rebuild'].includes(k)&&!canPublish) ||
        (k==='website' && mode==='fixture' && !canPublish))) throw Error('unsupported_worker_capability');
    return {workerId:id(w.workerId,'worker'),resource:id(w.resource,'resource'),skills:[...w.capabilities]};
  })};
}

function observed(raw:unknown):ObservedTurn{
  const x=asObject(raw,'observed turn');
  onlyKeys(x,['jobId','sessionId','threadId','turnId']);
  return {jobId:id(x.jobId,'jobId'),sessionId:id(x.sessionId,'sessionId'),
    threadId:str(x.threadId,'threadId',180),turnId:str(x.turnId,'turnId',180)};
}

function approvedChange(ctx:Context, raw:unknown) {
  const {store,actorId,projectId}=ctx;
  const expected=asObject(raw,'review');
  const review=approvedReference(store,projectId,actorId,id(expected.requirementId,'requirementId'));
  if(fingerprint(jsonObject(expected))!==fingerprint(jsonObject(review)))
    fail(409,'stale_selection','Supply the exact approved plan and measured selection');
  const {requirement}=store.approvedIntent(projectId,actorId,review.requirementId);
  const checks=requirement.spec.checks;
  if(!Array.isArray(checks)||!checks.length||checks.length>16)
    fail(422,'unsupported_plan','This worker requires a bounded numeric layout plan');
  // No transcript, DOM label, selectors, user strings, prose preferences or
  // worker values become instructions. The verifier retains the full plan.
  const directives=checks.map(item=>{
    const c=asObject(item);
    if(!['width','height'].includes(String(c.property)) || !['change','preserve','guard'].includes(String(c.role)) ||
      c.op!=='eq'||typeof c.expected!=='number'||!Number.isFinite(c.expected)||c.expected<0||c.expected>4096)
      fail(422,'unsupported_plan','Only exact approved width and height constraints are supported');
    return {objectId:id(c.objectId,'objectId'),property:c.property,role:c.role,px:c.expected};
  });
  if(!directives.some(c=>c.objectId===review.objectId && c.role==='change')||
    directives.some(c=>c.objectId!==review.objectId && c.role==='change'))
    fail(422,'unsupported_plan','The change must be on the selected object');
  return {review,instruction:templates.revise+' '+JSON.stringify(directives)+boundary};
}

function resolveWorker(workers:readonly WorkerRegistration[],capability:WorkerCapability,requested:unknown) {
  const workerId=requested===undefined?undefined:id(requested,'workerId');
  const matches=workers.filter(w=>w.capabilities.includes(capability) && (!workerId||workerId===w.workerId));
  if(!matches.length)fail(422,'unsupported_capability','No authorized worker has this capability');
  if(matches.length!==1)fail(409,'choose_worker','Choose one of the registered workers');
  return matches[0]!.workerId;
}

function direction(ctx:Context,raw:unknown):ManagedOrder['direction'] {
  const d=asObject(raw,'direction'),kind=d.kind;
  if(kind==='cancel') {onlyKeys(d,['kind','jobId']);return {kind,jobId:id(d.jobId,'jobId')};}
  if(kind==='resume') {
    onlyKeys(d,['kind','sessionId','threadId']);
    return {kind,sessionId:id(d.sessionId,'sessionId'),threadId:str(d.threadId,'threadId',180)};
  }
  if(kind==='interrupt'||kind==='discard') {onlyKeys(d,['kind','observed']);return {kind,observed:observed(d.observed)};}
  if(kind==='accept'){
    onlyKeys(d,['kind','observed','publicationEventId']);
    return {kind,observed:observed(d.observed),publicationEventId:d.publicationEventId===null?null:id(d.publicationEventId,'publicationEventId')};
  }
  if(kind==='steer'){
    onlyKeys(d,['kind','observed','directive']);
    if(d.directive!=='finish' && d.directive!=='report')fail(400,'invalid_directive','Use report or finish');
    const instruction=ctx.mode==='fixture'?d.directive:
      (d.directive==='finish'?'Finish the current check and summarize the observed results.':'Report the current checkpoint and continue the same work.')+boundary;
    return {kind,instruction,observed:observed(d.observed)};
  }
  if(kind!=='start' && kind!=='queue' && kind!=='replace')fail(400,'invalid_direction','Unknown owner direction');
  const cap=d.capability;
  if(cap!=='audit' && cap!=='website' && cap!=='revise' && cap!=='rebuild')
    fail(422,'unsupported_capability','Choose a registered project capability');
  onlyKeys(d,['kind','capability','workerId','after',...(kind!=='start'?['observed']:[]),...(cap==='revise'?['review']:[])]);
  if(d.after!==undefined && (!Array.isArray(d.after)||d.after.length>32))fail(400,'invalid_dependencies','Use at most 32 task references');
  const after=Array.isArray(d.after)?d.after.map(x=>id(x,'dependency')):[];
  const workerId=resolveWorker(ctx.workers,cap,d.workerId);
  const output=ctx.mode==='fixture' && cap!=='audit'?'preview' as const:'checkpoint' as const;
  if(cap==='revise'){
    if(kind!=='queue'||ctx.mode!=='fixture'||!d.workerId)fail(400,'review_required','Queue a review on its exact original worker');
    return {kind,skill:cap,workerId,output,after,observed:observed(d.observed),...approvedChange(ctx,d.review)};
  }
  // The synthetic audit deliberately stays active for interruption tests.
  const instruction=ctx.mode==='fixture' && cap==='audit'?'hold':templates[cap]+boundary;
  const base={workerId,skill:cap,output,after,instruction};
  if(kind==='start')return {kind,...base};
  return {kind,observed:observed(d.observed),...base};
}

export function ownerOrder(ctx:Context,raw:unknown):ManagedOrder {
  const body=asObject(raw);
  onlyKeys(body,['requestId','seq','expectedProjectRevision','direction']);
  return {projectId:ctx.projectId,actorId:ctx.actorId,id:id(body.requestId,'requestId'),seq:revision(body.seq,'seq'),
    expectedProjectRevision:revision(body.expectedProjectRevision,'expectedProjectRevision'),direction:direction(ctx,body.direction)};
}

/** Conversational suggestions are read-only. Sending the exact typed order
 * is a separate owner decision. There is no fuzzy command fallback. */
export function interpret(workers:readonly WorkerRegistration[],raw:unknown) {
  const r=asObject(raw);
  onlyKeys(r,['channel','final','text']);
  if((r.channel!=='text'&&r.channel!=='voice')||r.final!==true)
    fail(400,'final_required','Only final text or voice can be interpreted');
  const message=str(r.text,'text',140).trim().toLowerCase().replace(/[?.!]$/,'');
  if(message==='what are the workers doing' || message==='status')return {kind:'status'} as const;
  if(message==='check the website'){
    const workerId=resolveWorker(workers,'website',undefined);
    return {kind:'proposal',direction:{kind:'start',capability:'website',workerId}} as const;
  }
  return {kind:'clarify',question:'Which project task or current selection should I use?'} as const;
}
