import type { LinkStatus, WorkspaceEvent } from './types.ts';

export type PresencePhase='idle'|'waiting'|'recording'|'working'|'review'|'confirmed';
export interface PresenceState {phase:PresencePhase;label:string;detail:string}
type Observed={turnId:string;mode:'fixture'|'live';approvals:Set<string>;seq:number};
/** Presence is an ambient presentation of observed events, not a prediction
 * or an inference that an unknown worker is connected. */
export function observedWork(events:WorkspaceEvent[]) {
  const active=new Map<string,Observed>();
  for(const e of [...events].sort((a,b)=>(a.seq??0)-(b.seq??0))){
    const p=e.payload;
    if(!['agent','system'].includes(e.source)||p.provider!=='codex'||!['fixture','live'].includes(String(p.mode))||
       typeof p.sessionId!=='string'||typeof p.threadId!=='string')continue;
    const key=p.sessionId+'\u0000'+p.threadId,existing=active.get(key);
    if(e.type==='agent.session.detached'){active.delete(key);continue;}
    if(typeof p.adapterEventId!=='string')continue;
    if(['agent.connection.disconnected','agent.authorization.changed','agent.session.resumed','agent.session.created'].includes(e.type)){
      active.delete(key);continue;
    }
    if(typeof p.turnId!=='string')continue;
    if(['agent.turn.started','agent.turn.accepted'].includes(e.type)){
      if(!existing||existing.turnId!==p.turnId)active.set(key,{turnId:p.turnId,mode:p.mode as Observed['mode'],approvals:new Set(),seq:e.seq??0});
      continue;
    }
    if(e.type==='agent.approval.requested'&&typeof p.approvalId==='string'){
      const current=existing?.turnId===p.turnId?existing:{turnId:p.turnId,mode:p.mode as Observed['mode'],approvals:new Set<string>(),seq:e.seq??0};
      current.approvals.add(p.approvalId);active.set(key,current);continue;
    }
    if(!existing||existing.turnId!==p.turnId)continue;
    if(['agent.turn.completed','agent.turn.failed','agent.turn.interrupted','agent.turn.cancelUncertain'].includes(e.type)){active.delete(key);continue;}
    if(['agent.approval.decisionSent','agent.approval.resolved','agent.approval.expired'].includes(e.type)&&typeof p.approvalId==='string')existing.approvals.delete(p.approvalId);
  }
  return [...active.values()].sort((a,b)=>Number(b.approvals.size>0)-Number(a.approvals.size>0)||b.seq-a.seq)[0];
}
export function presenceState({events,status,recording,busy,confirmed,fixture,loading}:{events:WorkspaceEvent[];status:LinkStatus;recording:boolean;busy:boolean;confirmed:boolean;fixture:boolean;loading:boolean}):PresenceState{
  if(recording)return {phase:'recording',label:'Recording',detail:'Local voice note'};
  if(loading||status==='connecting'||status==='reconnecting')return {phase:'waiting',label:status==='reconnecting'?'Reconnecting':'Connecting',detail:'Waiting for Core'};
  if(busy)return {phase:'working',label:'Working',detail:fixture?'Local action':'Core request'};
  const observed=status==='live'?observedWork(events):undefined;
  if(observed){
    if(observed.approvals.size)return {phase:'review',label:'Approval pending',detail:observed.mode==='fixture'?'Synthetic worker · no inference':'Worker requested review'};
    return {phase:'working',label:'Turn observed active',detail:observed.mode==='fixture'?'Synthetic worker · no inference':'Last reported worker state'};
  }
  if(confirmed)return {phase:'confirmed',label:'Confirmed',detail:fixture?'Local receipt':'Core receipt'};
  if(status==='offline')return {phase:'waiting',label:'Offline',detail:'Core unavailable'};
  return {phase:'idle',label:'Standing by',detail:fixture?'Local fixture · no agent':'Canvas ready'};
}
