/** Managed worker HTTP receipts are not inference. Validate scope before rendering
 * or issuing any operation. Only Core can authorize a managed request. */
import { parseSelection } from '@merlin/protocol';
import { asData } from './types.ts';
import type { Data, Selection, Surface, WorkspaceEvent } from './types.ts';
export type Mode='fixture'|'live';
export type Phase='idle'|'starting'|'running'|'cancel-requested'|'completed'|'failed'|'interrupted'|'disconnected'|'uncertain';
export interface Agent {
  provider:'codex';mode:Mode;sessionId:string;projectId:string;workerId:string;threadId:string;
  activeTurnId:string|null;lastTurnId:string|null;phase:Phase;queue:{id:string;status:'queued'|'dispatching'|'uncertain'}[];
  updatedAt:string;providerVerified:boolean;connection:'attached'|'detached'|'lost';
}
export interface AgentList {enabled:boolean;mode:Mode|'disabled';workers:{id:string;mode:Mode}[];agents:Agent[]}
export type Operation='submit'|'steer'|'queue'|'interrupt'|'advance'|'cancel-queued'|'detach'|'resume';
export type Decision='accept'|'decline'|'cancel';
export interface Approval {
  approvalId:string;digest:string;projectId:string;sessionId:string;threadId:string;turnId:string;itemId:string;
  method:'item/commandExecution/requestApproval'|'item/fileChange/requestApproval';
  details:Data;expiresAt:string;adapterCanAccept:boolean;canAccept:boolean;context:ApprovalContext;
}
export interface ApprovalEvent {approvalId:string;turnId:string;itemId:string;method:string;expiresAt:string;canAccept:boolean}
export interface VerifiedContext {status:'verified';originalInstruction:string;selection:Selection|null;requestId:string;submissionId:string;sourceEventId:string;turnId:string}
export type ApprovalContext=VerifiedContext|{status:'unavailable';reason:'missing_admission'|'ambiguous_turn'|'stale_selection'|'unverified_approval'};
export const contextReasons:Record<Extract<ApprovalContext,{status:'unavailable'}>['reason'],string>={
  missing_admission:'Core cannot verify a unique admitted instruction for this turn.',
  ambiguous_turn:'More than one instruction or admission may relate to this turn.',
  stale_selection:'The originally selected object or its revision is no longer current.',
  unverified_approval:'Core cannot verify this pending approval against its private journal.',
};
const invalid=()=>{throw new Error('Core returned invalid or mismatched managed-agent data.');};
function id(v:unknown):string {if(typeof v!=='string'||!v||v.length>512||/[\u0000-\u001f]/.test(v))return invalid();return v;}
function date(v:unknown):string{const s=id(v);if(!Number.isFinite(Date.parse(s)))return invalid();return s;}
function one<T extends string>(v:unknown,values:readonly T[]):T{if(!values.includes(v as T))return invalid();return v as T;}
function bool(v:unknown):boolean{if(typeof v!=='boolean')return invalid();return v;}
function nullableId(v:unknown){return v===null?null:id(v);}
export function parseAgent(value:unknown,projectId:string,sessionId?:string):Agent{
  const a=asData(value);
  if(a.projectId!==projectId||sessionId!==undefined&&a.sessionId!==sessionId||a.provider!=='codex'||!Array.isArray(a.queue)||a.queue.length>20)return invalid();
  const mode=one(a.mode,['fixture','live']),connection=one(a.connection,['attached','detached','lost']);
  const verified=bool(a.providerVerified);
  if(verified&&(mode==='fixture'||connection!=='attached'))return invalid();
  const queue=a.queue.map(v=>{const q=asData(v);return {id:id(q.id),status:one(q.status,['queued','dispatching','uncertain'])};});
  if(new Set(queue.map(q=>q.id)).size!==queue.length)return invalid();
  return {provider:'codex',mode,sessionId:id(a.sessionId),projectId,workerId:id(a.workerId),threadId:id(a.threadId),activeTurnId:nullableId(a.activeTurnId),lastTurnId:nullableId(a.lastTurnId),
    phase:one(a.phase,['idle','starting','running','cancel-requested','completed','failed','interrupted','disconnected','uncertain']),queue,updatedAt:date(a.updatedAt),providerVerified:verified,connection};
}
export function parseAgentList(value:unknown,projectId:string):AgentList{
  const a=asData(value),enabled=bool(a.enabled),mode=one(a.mode,['fixture','live','disabled']);
  if(!Array.isArray(a.workers)||!Array.isArray(a.agents)||a.workers.length>100||a.agents.length>100||enabled===(mode==='disabled'))return invalid();
  const workers=a.workers.map(v=>{const w=asData(v);return {id:id(w.id),mode:one(w.mode,['fixture','live'])};});
  const agents=a.agents.map(v=>parseAgent(v,projectId));
  if(workers.some(w=>w.mode!==mode)||new Set(workers.map(w=>w.id)).size!==workers.length||new Set(agents.map(s=>s.sessionId)).size!==agents.length)return invalid();
  return {enabled,mode,workers,agents};
}
function approvalContext(raw:unknown,projectId:string,turnId:string):ApprovalContext{
  const c=asData(raw);
  if(c.status==='unavailable'){
    if(Object.keys(c).some(k=>k!=='status'&&k!=='reason'))return invalid();
    return {status:'unavailable',reason:one(c.reason,['missing_admission','ambiguous_turn','stale_selection','unverified_approval'])};
  }
  if(c.status!=='verified'||c.turnId!==turnId||typeof c.originalInstruction!=='string'||!c.originalInstruction.trim()||c.originalInstruction.length>24000||
    Object.keys(c).some(k=>!['status','originalInstruction','selection','requestId','submissionId','sourceEventId','turnId'].includes(k)))return invalid();
  let selection:Selection|null=null;
  if(c.selection!==null){
    try{selection=parseSelection(c.selection);}catch{return invalid();}
    if(selection.projectId!==projectId)return invalid();
  }
  return {status:'verified',originalInstruction:c.originalInstruction,selection,requestId:id(c.requestId),submissionId:id(c.submissionId),sourceEventId:id(c.sourceEventId),turnId};
}
export function parseApproval(value:unknown,a:Agent,approvalId:string):Approval{
  const v=asData(value),details=asData(v.details);
  if(v.projectId!==a.projectId||v.sessionId!==a.sessionId||v.threadId!==a.threadId||v.approvalId!==approvalId||
  typeof v.digest!=='string'||!/^[a-f0-9]{64}$/.test(v.digest)||v.details===null||typeof v.details!=='object'||Array.isArray(v.details))return invalid();
  const turnId=id(v.turnId),method=one(v.method,['item/commandExecution/requestApproval','item/fileChange/requestApproval']),context=approvalContext(v.context,a.projectId,turnId);
  const adapterCanAccept=bool(v.adapterCanAccept),canAccept=bool(v.canAccept);
  if(canAccept&&(!adapterCanAccept||context.status!=='verified'||method!=='item/commandExecution/requestApproval'||
     typeof details.command!=='string'||!details.command.trim()||typeof details.cwd!=='string'||!details.cwd.trim()))return invalid();
  return {projectId:a.projectId,sessionId:a.sessionId,threadId:a.threadId,approvalId,digest:v.digest,turnId,itemId:id(v.itemId),
    method,details,expiresAt:date(v.expiresAt),adapterCanAccept,canAccept,context};
}
export function promptReceipt(value:unknown,operation:'submit'|'steer'|'queue',expectedTurnId:string|null){
  const v=asData(value),disposition=one(v.disposition,['started','steered','queued']),turnId=nullableId(v.turnId);
  if(disposition!==({submit:'started',steer:'steered',queue:'queued'} as const)[operation]||
    operation==='submit'&&!turnId||operation==='steer'&&turnId!==expectedTurnId||operation==='queue'&&turnId!==null)return invalid();
  return {disposition,turnId,submissionId:id(v.submissionId)};
}
export function managedEvent(e:WorkspaceEvent,a:Agent){
  const p=e.payload;
  return e.projectId===a.projectId&&['agent','system'].includes(e.source)&&e.type.startsWith('agent.')&&p.provider==='codex'&&p.mode===a.mode&&
    p.sessionId===a.sessionId&&p.threadId===a.threadId&&typeof p.adapterEventId==='string';
}
export function pendingApprovals(events:WorkspaceEvent[],a:Agent):ApprovalEvent[]{
  const pending=new Map<string,ApprovalEvent>();
  for(const e of [...events].sort((a,b)=>(a.seq??0)-(b.seq??0))){
    if(!managedEvent(e,a))continue;
    const p=e.payload;
    if(typeof p.approvalId!=='string')continue;
    if(e.type==='agent.approval.requested'&&typeof p.turnId==='string'&&typeof p.itemId==='string'&&typeof p.method==='string'&&typeof p.expiresAt==='string'&&typeof p.canAccept==='boolean')
      pending.set(p.approvalId,{approvalId:p.approvalId,turnId:p.turnId,itemId:p.itemId,method:p.method,expiresAt:p.expiresAt,canAccept:p.canAccept});
    else if(['agent.approval.decisionSent','agent.approval.expired','agent.approval.resolved'].includes(e.type))pending.delete(p.approvalId);
  }
  return [...pending.values()].filter(p=>p.turnId===a.activeTurnId);
}
export function previewMatches(p:Approval,e:ApprovalEvent,a:Agent,now=Date.now()){
  return a.projectId===p.projectId&&a.sessionId===p.sessionId&&a.threadId===p.threadId&&a.connection==='attached'&&a.phase==='running'&&a.activeTurnId===p.turnId&&p.approvalId===e.approvalId&&
    p.turnId===e.turnId&&p.itemId===e.itemId&&p.method===e.method&&p.expiresAt===e.expiresAt&&p.adapterCanAccept===e.canAccept&&Date.parse(p.expiresAt)>now;
}
/** Local evidence can only invalidate a previously fetched Core preview; it
 * can never prove original instruction lineage or enable an approval. */
export function previewNeedsRefresh(p:Approval,readSeq:number,events:WorkspaceEvent[],surfaces:Surface[],a:Agent){
  if(p.context.status==='verified'&&p.context.selection){
    const s=p.context.selection;
    if(!surfaces.some(v=>v.projectId===s.projectId&&v.id===s.surfaceId&&v.revision===s.surfaceRevision))return true;
  }
  return events.some(e=>(e.seq??0)>readSeq&&managedEvent(e,a)&&e.payload.turnId===p.turnId&&
    ['agent.turn.accepted','agent.submission.steered','agent.submission.uncertain','agent.approval.resolved','agent.approval.expired','agent.approval.decisionSent'].includes(e.type));
}
export function canAcceptPreview(p:Approval){
  return p.canAccept&&p.adapterCanAccept&&p.context.status==='verified'&&p.context.turnId===p.turnId;
}
/** Compare the exact reviewed Core digest and displayed content. Do not
 * quietly substitute a new digest or private context for an older preview. */
export function sameApproval(shown:Approval,current:Approval){
  return shown.digest===current.digest&&JSON.stringify(shown)===JSON.stringify(current);
}
export function storedCursor(projectId:string,latest:number):number{
  try{const value=sessionStorage.getItem('merlin-core-cursor:'+projectId),n=Number(value);
    if(value!==null&&Number.isSafeInteger(n)&&n>=0&&n<=latest&&latest-n<=2000)return n;
  }catch{/* optional */}
  return latest;
}
export function rememberCursor(projectId:string,seq:number){
  try{sessionStorage.setItem('merlin-core-cursor:'+projectId,String(seq));}catch{/* optional */}
}
export function preferredSession(projectId:string,id?:string):string|null{
  try{const key='merlin-managed-session:'+projectId;if(id)sessionStorage.setItem(key,id);return sessionStorage.getItem(key);}catch{return null;}
}
