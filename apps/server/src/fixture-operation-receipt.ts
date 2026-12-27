import { asObject,id,onlyKeys,revision,str } from './validation.ts';
import { fail } from './errors.ts';
import type { ActionReceipt,ManagedOperationResponse } from './types.ts';

/** A trusted local-fixture client binds its explicit decision to this exact
 * revision and scope. A decision hash is correlation, not authorization. */
export interface FixtureDecisionBinding {
  expectedProjectRevision:number;
  jobId:string;
  decisionFingerprint:string;
  /** Null for an unopened worker or a registered surface action. */
  expectedThreadId:string|null;
}
export type FixtureOperationKind='managed'|'action';
export interface FixtureOperationBindingRecord {
  projectId:string;actorId:string;requestId:string;kind:FixtureOperationKind;operation:string;requestFingerprint:string;
  fixtureBinding:FixtureDecisionBinding;
  workerId?:string;sessionId?:string|null;threadId?:string|null;expectedTurnId?:string|null;
  surfaceId?:string;actionId?:string;expectedSurfaceRevision?:number;
}
export interface FixtureManagedAdmission {fixtureBinding:FixtureDecisionBinding;workerId:string;expectedTurnId?:string}
export type OperationLookupIdentity={kind:FixtureOperationKind;requestFingerprint:string;jobId?:string;decisionFingerprint?:string};
export type HistoricalOperationReceipt =
  | {status:'unknown';kind:FixtureOperationKind;requestId:string}
  | {status:'complete';kind:'action';requestId:string;projectId:string;actorId:string;historical:true;outcome:'applied';requestFingerprint:string;binding:FixtureOperationBindingRecord|null;receipt:ActionReceipt}
  | {status:'complete';kind:'managed';requestId:string;projectId:string;actorId:string;historical:true;outcome:'accepted'|'rejected';operation:string;sessionId:string|null;requestFingerprint:string;binding:FixtureOperationBindingRecord|null;receipt:ManagedOperationResponse};

export function operationFingerprint(value:unknown,label='fingerprint'):string {
  if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))fail(400,'invalid_operation_fingerprint',label+' must be an exact lowercase SHA-256');return value;
}
export function parseFixtureDecisionBinding(raw:unknown):FixtureDecisionBinding {
  const o=asObject(raw,'fixtureBinding');onlyKeys(o,['expectedProjectRevision','jobId','decisionFingerprint','expectedThreadId'],'fixtureBinding');
  const expectedThreadId=o.expectedThreadId===null?null:str(o.expectedThreadId,'expectedThreadId',180);
  if(expectedThreadId!==null&&/[\x00-\x1f\x7f]/.test(expectedThreadId))fail(400,'invalid_fixture_binding','Invalid expected thread identity');
  return {expectedProjectRevision:revision(o.expectedProjectRevision,'expectedProjectRevision'),jobId:id(o.jobId,'jobId'),decisionFingerprint:operationFingerprint(o.decisionFingerprint,'decisionFingerprint'),expectedThreadId};
}
export function parseOperationLookup(query:URLSearchParams):OperationLookupIdentity {
  const keys=[...query.keys()];if(keys.some(k=>!['kind','fingerprint','jobId','decisionFingerprint'].includes(k))||new Set(keys).size!==keys.length)fail(400,'invalid_operation_lookup','Lookup needs exact unique identity fields');
  const kind=query.get('kind');if(kind!=='managed'&&kind!=='action')fail(400,'invalid_operation_kind','Select managed or action receipt domain');
  const requestFingerprint=operationFingerprint(query.get('fingerprint'));
  const jobId=query.get('jobId'),decisionFingerprint=query.get('decisionFingerprint');
  if((jobId===null)!==(decisionFingerprint===null))fail(400,'invalid_fixture_binding','Provide both job and decision fingerprint, or neither for legacy operation');
  return {kind,requestFingerprint,...(jobId!==null?{jobId:id(jobId,'jobId'),decisionFingerprint:operationFingerprint(decisionFingerprint,'decisionFingerprint')}:{})};
}
/** Only the explicitly recognized pre-effect Core/adapter errors can be
 * classified as a definitive historical rejection. Unknown transport state
 * never enters this list. Shared with managed admission exception handling. */
export const MANAGED_PRE_EFFECT_REJECTIONS=Object.freeze([
  'turn_mismatch','managed_workspace_claimed','managed_agent_detached','managed_scope_mismatch','managed_worker_not_found','managed_worker_unavailable','managed_state_not_private','managed_state_not_isolated','managed_workspace_not_isolated','managed_writer_locked','managed_approval_not_found','approval_digest_mismatch','approval_not_supported','approval_context_unavailable','approval_context_changed','approval_authorization_revoked'
]);
