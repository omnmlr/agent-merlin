import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAgent, parseAgentList, parseApproval, promptReceipt, managedEvent, pendingApprovals, previewMatches, canAcceptPreview, sameApproval, previewNeedsRefresh } from '../src/managed.ts';
import type { Agent } from '../src/managed.ts';
import type { WorkspaceEvent, Selection, Surface } from '../src/types.ts';

const a:Agent={provider:'codex',mode:'fixture',projectId:'project',sessionId:'session',workerId:'worker',threadId:'thread',activeTurnId:'turn',lastTurnId:'turn',phase:'running',queue:[],updatedAt:'2030-01-01T00:00:00Z',providerVerified:false,connection:'attached'};
const event=(type:string,payload:Record<string,unknown>,seq=1):WorkspaceEvent=>({id:'event-'+seq,projectId:a.projectId,timestamp:a.updatedAt,source:'system',type,seq,payload:{provider:a.provider,mode:a.mode,sessionId:a.sessionId,threadId:a.threadId,adapterEventId:'adapter-'+seq,...payload}});
const selection:Selection={projectId:a.projectId,surfaceId:'surface',objectId:'object',surfaceRevision:4,properties:{label:'Exact object'}};
const surface:Surface={projectId:a.projectId,id:'surface',kind:'tool',title:'Test',revision:4,state:{},actions:[]};
const context={status:'verified',originalInstruction:'  Original instruction\n',selection,requestId:'request',submissionId:'submission',sourceEventId:'source',turnId:'turn'};
const expiresAt='2030-01-01T00:01:00Z';
const raw={projectId:a.projectId,sessionId:a.sessionId,threadId:a.threadId,turnId:'turn',itemId:'item',
    approvalId:'approval',method:'item/commandExecution/requestApproval',digest:'a'.repeat(64),details:{command:'echo synthetic',cwd:'/tmp/test'},expiresAt,adapterCanAccept:true,canAccept:true,context};
const requested=event('agent.approval.requested',{approvalId:raw.approvalId,turnId:raw.turnId,itemId:raw.itemId,method:raw.method,expiresAt,canAccept:true});
test('managed API validates project, session, mode and exact submit receipts',()=>{
  assert.deepEqual(parseAgent(a,a.projectId,a.sessionId),a);
  assert.throws(()=>parseAgent(a,'foreign'));
  assert.throws(()=>parseAgent({...a,providerVerified:true},a.projectId));
  assert.throws(()=>parseAgent({...a,connection:'bogus'},a.projectId));
  assert.throws(()=>parseAgent({...a,queue:[{id:'x',status:'queued'},{id:'x',status:'queued'}]},a.projectId));
  assert.throws(()=>parseAgentList({enabled:true,mode:'fixture',workers:[{id:'w',mode:'live'}],agents:[]},a.projectId));
  assert.throws(()=>promptReceipt({disposition:'steered',submissionId:'s',turnId:'old'},'steer','turn'));
  assert.throws(()=>promptReceipt({disposition:'started',submissionId:'s',turnId:'new'},'queue','turn'));
  assert.deepEqual(promptReceipt({disposition:'queued',submissionId:'s',turnId:null},'queue','turn'),{disposition:'queued',submissionId:'s',turnId:null});
});
test('Core approval preview validates authoritative original instruction and canonical scope, not local event inference',()=>{
  const parsed=parseApproval(raw,a,raw.approvalId);
  assert.deepEqual(parsed.context,context);
  assert(canAcceptPreview(parsed));
  assert(previewMatches(parsed,pendingApprovals([requested],a)[0],a,Date.parse(a.updatedAt)));
  for(const patch of [
    {digest:'short'}, {threadId:'other'}, {context:undefined}, {adapterCanAccept:undefined},
    {context:{...context,selection:undefined}},{context:{...context,turnId:'other'}},
    {context:{...context,selection:{...selection,projectId:'foreign'}}},
    {context:{...context,originalInstruction:''}},{context:{...context,sourceEventId:''}},
    {context:{status:'unavailable',reason:'ambiguous_turn'}},{adapterCanAccept:false},
    {method:'item/fileChange/requestApproval'}, {details:{command:'echo x'}},
  ])assert.throws(()=>parseApproval({...raw,...patch},a,raw.approvalId));
  assert(!previewMatches(parsed,pendingApprovals([requested],a)[0],{...a,activeTurnId:'new'},Date.parse(a.updatedAt)));
  assert(!previewMatches(parsed,pendingApprovals([requested],a)[0],{...a,connection:'detached'},Date.parse(a.updatedAt)));
  assert(!previewMatches(parsed,pendingApprovals([requested],a)[0],a,Date.parse(expiresAt)));
  assert.deepEqual(pendingApprovals([{...requested,source:'user'}],a),[]);
  assert.deepEqual(pendingApprovals([requested,event('agent.approval.decisionSent',{approvalId:raw.approvalId,turnId:raw.turnId},2)],a),[]);
});
test('effective capability can be denied while event reports raw adapter acceptance; old reviews invalidate',()=>{
  const parsed=parseApproval(raw,a,raw.approvalId);
  const unavailable=parseApproval({...raw,canAccept:false,context:{status:'unavailable',reason:'stale_selection'},digest:'b'.repeat(64)},a,raw.approvalId);
  assert(previewMatches(unavailable,pendingApprovals([requested],a)[0],a,Date.parse(a.updatedAt)));
  assert(!canAcceptPreview(unavailable));
  assert(!sameApproval(parsed,unavailable));
  assert(!sameApproval(parsed,{...parsed,details:{command:'other',cwd:'/tmp/test'}}));
  assert(sameApproval(parsed,structuredClone(parsed)));
  assert(!previewNeedsRefresh(parsed,1,[requested],[surface],a));
  assert(previewNeedsRefresh(parsed,1,[requested],[{...surface,revision:5}],a));
  assert(previewNeedsRefresh(parsed,1,[requested,event('agent.submission.steered',{turnId:'turn',submissionId:'other'},2)],[surface],a));
  assert(previewNeedsRefresh(parsed,1,[requested,event('agent.turn.accepted',{turnId:'turn',submissionId:'submission'},2)],[surface],a));
  assert(!previewNeedsRefresh(parsed,1,[requested,{...event('agent.turn.accepted',{turnId:'turn',submissionId:'submission'},2),source:'user'}],[surface],a));
  assert(!managedEvent({...requested,payload:{...requested.payload,mode:'live'}},a));
});
