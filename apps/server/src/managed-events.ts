import type { AgentEvent, SessionRecord } from '@agent-merlin/agent-adapters';
import { fail } from './errors.ts';
import { asObject, boolean, eventPayload, id, jsonObject, onlyKeys, str } from './validation.ts';
import type { JsonObject, ManagedAgentSnapshot } from './types.ts';

/** Exact events emitted by the supported adapter; no raw app-server messages.
 * An unknown future notification fails closed instead of becoming public data. */
const systemEvents: Readonly<Record<string, readonly string[]>>={
  'agent.session.created':['phase'],
  'agent.session.resumed':['phase'],
  'agent.turn.accepted':['submissionId','turnId'],
  'agent.turn.cancelRequested':['turnId'],
  'agent.turn.cancelAcknowledged':['turnId'],
  'agent.turn.cancelUncertain':['turnId'],
  'agent.submission.queued':['submissionId'],
  'agent.submission.steered':['submissionId','turnId'],
  'agent.submission.queueCancelled':['submissionId'],
  'agent.submission.rejected':['submissionId','operation'],
  'agent.submission.uncertain':['submissionId','turnId','operation'],
  'agent.approval.decisionSent':['approvalId','turnId','decision'],
  'agent.approval.expired':['approvalId','turnId'],
  'agent.approval.resolved':['approvalId','turnId'],
  'agent.connection.disconnected':[],
  'agent.authorization.changed':['reconnectRequired'],
};
const itemKeys=['turnId','itemId','itemType','stage','status','exitCode','durationMs','files','changeCount'] as const;
const agentEvents: Readonly<Record<string, readonly string[]>>={
  'agent.turn.usage':['turnId','threadTotalTokens'],
  'agent.turn.started':['turnId'],
  'agent.turn.completed':['turnId','status'],
  'agent.turn.failed':['turnId','status'],
  'agent.turn.interrupted':['turnId','status'],
  'agent.item.started':itemKeys,
  'agent.item.completed':itemKeys,
  'agent.message.delta':['turnId','itemId','characters'],
  'agent.approval.requested':['approvalId','turnId','itemId','method','expiresAt','canAccept'],
};
const phases=new Set(['idle','starting','running','cancel-requested','completed','failed','interrupted','disconnected','uncertain']);
const parseObservableId=(value:unknown,label:string):string=>{
  const v=str(value,label,180);
  if(/[\x00-\x1f\x7f]/.test(v))fail(400,'invalid_agent_identity','Observable identifier has control characters');
  return v;
};
function timestamp(value:unknown,label:string):string{
  const v=str(value,label,64);
  if(!Number.isFinite(Date.parse(v)))fail(400,'invalid_agent_timestamp','Invalid managed-agent timestamp');
  return v;
}

/** Never serialize SessionRecord itself: it contains the workspace paths,
 * home binding and queued prompt text. Extract only explicit fields. */
export function publicAgentSnapshot(record:SessionRecord,providerVerified:boolean):ManagedAgentSnapshot{
  if(record.schema!==1||record.provider!=='codex'||!['fixture','live'].includes(record.mode)||!phases.has(record.phase))
    fail(400,'invalid_agent_state','Unrecognized managed-agent record');
  if(!Array.isArray(record.queue)||record.queue.length>20)fail(400,'invalid_agent_state','Managed-agent queue exceeds allowed limit');
  const queue=record.queue.map(q=>{
    if(!['queued','dispatching','uncertain'].includes(q.status))fail(400,'invalid_agent_state','Unknown queued submission state');
    return {id:id(q.id,'submissionId'),status:q.status};
  });
  return {
    provider:'codex', mode:record.mode, sessionId:id(record.sessionId,'sessionId'),projectId:id(record.projectId,'projectId'),
    workerId:id(record.workerId,'workerId'),threadId:parseObservableId(record.threadId,'threadId'),
    activeTurnId:record.activeTurnId===null?null:parseObservableId(record.activeTurnId,'activeTurnId'),
    lastTurnId:record.lastTurnId===null?null:parseObservableId(record.lastTurnId,'lastTurnId'),
    phase:record.phase,queue,updatedAt:timestamp(record.updatedAt,'updatedAt'),
    providerVerified:record.mode==='live'&&providerVerified===true
  };
}

/** Guard the persisted public representation even at trusted-call boundaries:
 * a future integration cannot accidentally serialize private queued prompts. */
export function validateManagedSnapshot(raw:unknown):ManagedAgentSnapshot {
  const value=asObject(raw,'managed snapshot');
  onlyKeys(value,['provider','mode','sessionId','projectId','workerId','threadId','activeTurnId','lastTurnId','phase','queue','updatedAt','providerVerified'],'managed snapshot');
  if(value.provider!=='codex'||(value.mode!=='fixture'&&value.mode!=='live')||!phases.has(String(value.phase)))fail(400,'invalid_agent_state','Unrecognized managed-agent snapshot');
  if(!Array.isArray(value.queue)||value.queue.length>20)fail(400,'invalid_agent_state','Managed-agent queue exceeds allowed limit');
  const queue:ManagedAgentSnapshot['queue']=value.queue.map(rawEntry=>{
    const entry=asObject(rawEntry,'public queue entry');onlyKeys(entry,['id','status'],'public queue entry');
    if(entry.status!=='queued'&&entry.status!=='dispatching'&&entry.status!=='uncertain')fail(400,'invalid_agent_state','Unknown queued submission status');
    return {id:id(entry.id,'submissionId'),status:entry.status as ManagedAgentSnapshot['queue'][number]['status']};
  });
  const verified=boolean(value.providerVerified,'providerVerified');
  if(value.mode==='fixture'&&verified)fail(400,'invalid_agent_state','Synthetic fixtures cannot verify a live provider');
  return {
    provider:'codex',mode:value.mode,sessionId:id(value.sessionId,'sessionId'),projectId:id(value.projectId,'projectId'),workerId:id(value.workerId,'workerId'),
    threadId:parseObservableId(value.threadId,'threadId'),activeTurnId:value.activeTurnId===null?null:parseObservableId(value.activeTurnId,'activeTurnId'),
    lastTurnId:value.lastTurnId===null?null:parseObservableId(value.lastTurnId,'lastTurnId'),phase:value.phase as ManagedAgentSnapshot['phase'],
    queue,updatedAt:timestamp(value.updatedAt,'updatedAt'),providerVerified:verified
  };
}

export function normalizeManagedEvent(event:AgentEvent,snapshot:ManagedAgentSnapshot):{originId:string;source:'system'|'agent';type:string;payload:JsonObject}{
  const source=event.source; const type=event.type;
  if(source!=='agent'&&source!=='system')fail(400,'invalid_agent_source','Managed event source is not supported');
  const allowed=(source==='system'?systemEvents:agentEvents)[type];
  if(!Object.hasOwn(source==='system'?systemEvents:agentEvents,type)||!allowed)fail(400,'invalid_agent_event','Managed event type does not match its source');
  if(event.projectId!==snapshot.projectId)fail(400,'scope_mismatch','Managed event is for a different project');
  const originId=id(event.id,'adapterEventId');
  const payload=asObject(event.payload,'adapter event payload');
  onlyKeys(payload,['provider','mode','sessionId','threadId',...allowed],'adapter event payload');
  if(payload.provider!=='codex'||payload.mode!==snapshot.mode||payload.sessionId!==snapshot.sessionId||payload.threadId!==snapshot.threadId)
    fail(400,'scope_mismatch','Managed event does not match its session');
  // IDs are opaque adapter identifiers, not paths, credentials or arbitrary content.
  for(const key of ['turnId','itemId','submissionId','approvalId'])if(payload[key]!==undefined)parseObservableId(payload[key],key);
  const needsTurn=type.startsWith('agent.turn.')||type.startsWith('agent.item.')||type.startsWith('agent.approval.')||type==='agent.message.delta';
  if(needsTurn&&payload.turnId===undefined)fail(400,'invalid_agent_event','Observable turn ID is required');
  if(type==='agent.turn.usage'&&(payload.turnId!==snapshot.activeTurnId||
    typeof payload.threadTotalTokens!=='number'||!Number.isSafeInteger(payload.threadTotalTokens)||payload.threadTotalTokens<0))
    fail(400,'invalid_agent_event','Usage requires an exact active turn and a nonnegative cumulative token count');
  if(type.startsWith('agent.approval.')&&payload.approvalId===undefined)fail(400,'invalid_agent_event','Observable approval ID is required');
  if(type==='agent.turn.completed'||type==='agent.turn.failed'||type==='agent.turn.interrupted'){
    const expected=type.slice('agent.turn.'.length);
    if(payload.status!==expected||snapshot.phase!==expected||snapshot.lastTurnId!==payload.turnId||snapshot.activeTurnId!==null)
      fail(400,'invalid_agent_event','Terminal event is not supported by the persisted worker state');
  }
  if((type==='agent.turn.accepted'||type==='agent.submission.steered')&&
    (payload.submissionId===undefined||payload.turnId!==snapshot.activeTurnId||snapshot.phase!=='running'))
    fail(400,'invalid_agent_event','Submission admission does not match the confirmed running turn');
  if(type==='agent.submission.queued'&&(typeof payload.submissionId!=='string'||!snapshot.queue.some(q=>q.id===payload.submissionId&&q.status==='queued')))
    fail(400,'invalid_agent_event','Queued submission does not match the persisted provider queue');
  if(type==='agent.approval.requested'&&(payload.turnId!==snapshot.activeTurnId||payload.itemId===undefined||payload.method===undefined||payload.canAccept===undefined||payload.expiresAt===undefined))
    fail(400,'invalid_agent_event','Approval event lacks exact active operation metadata');
  if(payload.phase!==undefined&&!phases.has(String(payload.phase)))fail(400,'invalid_agent_event','Unknown session phase');
  if(payload.status!==undefined&&(typeof payload.status!=='string'||! /^[A-Za-z][A-Za-z_-]{0,64}$/.test(payload.status)))fail(400,'invalid_agent_event','Invalid observable status');
  if(payload.stage!==undefined&&!(payload.stage==='started'&&type==='agent.item.started'||payload.stage==='completed'&&type==='agent.item.completed'))fail(400,'invalid_agent_event','Invalid item event stage');
  if(payload.itemType!==undefined&&!['agentMessage','commandExecution','fileChange','mcpToolCall','dynamicToolCall','plan','webSearch'].includes(String(payload.itemType)))fail(400,'invalid_agent_event','Unsupported observable item type');
  if(payload.files!==undefined){
    if(!Array.isArray(payload.files)||payload.files.length>100)fail(400,'invalid_agent_event','Invalid changed file summary');
    for(const raw of payload.files){
      const file=asObject(raw,'changed file');onlyKeys(file,['path','kind'],'changed file');
      const path=str(file.path,'file path',2048); const kind=str(file.kind,'change kind',64);
      if(path.startsWith('/')||path.includes('\\')||path.split('/').includes('..')||/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path)||/[\x00-\x1f\x7f]/.test(path))fail(400,'invalid_agent_event','Changed path is not project relative');
      if(!/^[A-Za-z][A-Za-z_-]{0,64}$/.test(kind))fail(400,'invalid_agent_event','Invalid change kind');
    }
  }
  for(const key of ['exitCode','durationMs','changeCount','characters'])if(payload[key]!==undefined){
    const n=payload[key];if(typeof n!=='number'||!Number.isFinite(n)||Math.abs(n)>Number.MAX_SAFE_INTEGER||key!=='exitCode'&&n<0)fail(400,'invalid_agent_event','Invalid observable numeric field');
  }
  if(payload.method!==undefined&&!['item/commandExecution/requestApproval','item/fileChange/requestApproval'].includes(String(payload.method)))fail(400,'invalid_agent_event','Unsupported approval method');
  if(payload.expiresAt!==undefined)timestamp(payload.expiresAt,'expiresAt');
  if(payload.canAccept!==undefined)boolean(payload.canAccept,'canAccept');
  if(payload.reconnectRequired!==undefined)boolean(payload.reconnectRequired,'reconnectRequired');
  if(payload.operation!==undefined&&!['start','steer'].includes(String(payload.operation)))fail(400,'invalid_agent_event','Unsupported submission operation');
  if(payload.decision!==undefined&&!['accept','decline','cancel'].includes(String(payload.decision)))fail(400,'invalid_agent_event','Unsupported approval decision');
  const normalized=jsonObject({...payload,adapterEventId:originId,adapterTimestamp:timestamp(event.timestamp,'adapterTimestamp')});
  return {originId,source,type,payload:eventPayload(source,type,normalized)};
}
