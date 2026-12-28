import type { VoicePhase,ReplyPhase } from '@merlin/voice-runtime';
import type { Agent } from './managed.ts';
import type { LinkStatus, WorkspaceEvent } from './types.ts';

export type PresencePhase='idle'|'waiting'|'recording'|'working'|'review'|'confirmed';
export interface PresenceState {phase:PresencePhase;label:string;detail:string}
export type VoicePresentation = {phase:VoicePhase;mode:'local'|'fixture'|'live'|'checking';kind?:'capture'}|{phase:ReplyPhase;mode:'fixture'|'live';kind:'reply'};
export function replyPresentation(phase:ReplyPhase,mode:'fixture'|'live'='fixture'):PresenceState {
 const detail=mode==='fixture'?'Local synthetic reply · silence, no inference':'Reviewed text · Deepgram buffered speech';
 switch(phase){
 case 'preparing':return {phase:'waiting',label:'Preparing review',detail};
 case 'review':case 'approved':return {phase:'review',label:'Review reply',detail};
 case 'registering':case 'granting':case 'speaking':return {phase:'working',label:mode==='fixture'?'Fixture processing':'Synthesizing reviewed text',detail};
 case 'playing':return {phase:'working',label:mode==='fixture'?'Playing fixture audio':'Playing approved speech',detail};
 case 'audio-ready':return {phase:'confirmed',label:mode==='fixture'?'Fixture audio ready':'Approved speech ready',detail};
 case 'uncertain':case 'revoke-unknown':return {phase:'waiting',label:'Outcome uncertain',detail:'Inspect the original receipt; no retry'};
 case 'reconciling':return {phase:'waiting',label:'Inspecting receipt',detail};
 case 'complete-no-audio':return {phase:'confirmed',label:'Receipt confirmed',detail:'Private audio unavailable'};
 case 'revoking':return {phase:'waiting',label:'Revoking consent',detail};
 case 'revoked':return {phase:'confirmed',label:'Consent revoked',detail};
 case 'scope-lost':case 'expired':case 'rejected':return {phase:'waiting',label:'Reply unavailable',detail};
 default:return {phase:'idle',label:'Speech reply',detail};
 }
}
export function voicePresentation(voice:VoicePresentation):PresenceState {
  if(voice.kind==='reply')return replyPresentation(voice.phase,voice.mode);
  const destination=voice.mode==='fixture'?'Synthetic transcription · no live provider':voice.mode==='live'?'Deepgram via Core':voice.mode==='checking'?'Checking Core capability':'Private local voice note';
  switch(voice.phase){
    case 'requesting-permission':return {phase:'waiting',label:'Microphone permission',detail:'Awaiting browser permission'};
    case 'recording':return {phase:'recording',label:'Recording',detail:'Private local audio'};
    case 'stopping':case 'encoding':return {phase:'waiting',label:'Preparing preview',detail:'Local PCM recording'};
    case 'preview':return {phase:'review',label:'Review recording',detail:'No audio uploaded'};
    case 'approved':return {phase:'review',label:'Take approved locally',detail:'Not yet uploaded'};
    case 'registering':return {phase:'working',label:'Registering recording',detail:destination};
    case 'granting':return {phase:'working',label:'Granting consent',detail:destination};
    case 'transcribing':return {phase:'working',label:'Transcribing',detail:destination};
    case 'transcript-ready':return {phase:'confirmed',label:'Transcript ready',detail:destination};
    case 'reconciling':return {phase:'waiting',label:'Inspecting receipt',detail:'Read-only Core check'};
    case 'uncertain':return {phase:'waiting',label:'Outcome uncertain',detail:'Do not repeat the upload'};
    case 'complete-no-transcript':return {phase:'waiting',label:'Transcript unavailable',detail:'Core confirmed operation only'};
    case 'revoking':return {phase:'waiting',label:'Revoking consent',detail:'Awaiting Core receipt'};
    case 'revoked':return {phase:'confirmed',label:'Consent revoked',detail:'Core receipt'};
    case 'permission-denied':case 'unavailable':case 'error':return {phase:'waiting',label:'Voice input unavailable',detail:'Microphone not active'};
    case 'rejected':return {phase:'waiting',label:'Voice operation rejected',detail:'No automatic retry'};
    case 'cancelled':return {phase:'idle',label:'Recording cancelled',detail:'Microphone off'};
    default:return {phase:voice.mode==='checking'?'waiting':'idle',label:'Voice note',detail:destination};
  }
}

type Observed={turnId:string;mode:'fixture'|'live';approvals:Set<string>;seq:number;interrupt?:'requested'|'uncertain'};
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
    if(['agent.turn.completed','agent.turn.failed','agent.turn.interrupted'].includes(e.type)){active.delete(key);continue;}
    if(['agent.turn.cancelRequested','agent.turn.cancelAcknowledged'].includes(e.type)){existing.interrupt='requested';continue;}
    if(e.type==='agent.turn.cancelUncertain'){existing.interrupt='uncertain';continue;}
    if(['agent.approval.decisionSent','agent.approval.resolved','agent.approval.expired'].includes(e.type)&&typeof p.approvalId==='string')existing.approvals.delete(p.approvalId);
  }
  return [...active.values()].sort((a,b)=>Number(b.approvals.size>0)-Number(a.approvals.size>0)||b.seq-a.seq)[0];
}
export function presenceState({events,status,recording,busy,confirmed,fixture,loading,managed,completed,voice}:{events:WorkspaceEvent[];status:LinkStatus;recording:boolean;busy:boolean;confirmed:boolean;fixture:boolean;loading:boolean;managed?:Agent|null;completed?:'fixture'|'live'|null;voice?:VoicePresentation|null}):PresenceState{
  if(voice)return voicePresentation(voice);
  if(recording)return {phase:'recording',label:'Recording',detail:'Local voice note'};
  if(loading||status==='connecting'||status==='reconnecting')return {phase:'waiting',label:status==='reconnecting'?'Reconnecting':'Connecting',detail:'Waiting for Core'};
  if(busy)return {phase:'working',label:'Working',detail:fixture?'Local action':'Core request'};
  const observed=status==='live'?observedWork(events):undefined;
  const active=managed&&managed.connection==='attached'&&status==='live'?managed:undefined;
  if(observed&&(!active||observed.turnId===active.activeTurnId)){
    const detail=observed.mode==='fixture'?'Synthetic worker · no inference':'Last reported worker state';
    if(observed.interrupt==='requested')return {phase:'waiting',label:'Interrupt requested',detail:'Awaiting terminal confirmation'};
    if(observed.interrupt==='uncertain')return {phase:'waiting',label:'Outcome uncertain',detail:'Inspect current worker state'};
    if(observed.approvals.size)return {phase:'review',label:'Approval pending',detail:observed.mode==='fixture'?'Synthetic worker · no inference':'Worker requested review'};
    return {phase:'working',label:'Turn observed active',detail};
  }
  if(active&&active.activeTurnId&&active.phase==='running')return {phase:'working',label:'Turn observed active',detail:active.mode==='fixture'?'Synthetic worker · no inference':'Worker state'};
  if(active&&['starting','cancel-requested','uncertain','disconnected'].includes(active.phase))
    return {phase:'waiting',label:active.phase==='cancel-requested'?'Interrupt requested':active.phase==='starting'?'Starting turn':'Worker state uncertain',detail:'Awaiting confirmation'};
  if(completed&&status==='live')return {phase:'confirmed',label:'Turn completed',detail:completed==='fixture'?'Synthetic worker · no inference':'Provider terminal event'};
  if(confirmed)return {phase:'confirmed',label:'Confirmed',detail:fixture?'Local receipt':'Core receipt'};
  if(status==='offline')return {phase:'waiting',label:'Offline',detail:'Core unavailable'};
  return {phase:'idle',label:'Standing by',detail:fixture?'Local fixture · no agent':'Canvas ready'};
}

/** Compact visual status: never confuses synthetic worker state with inference.
 * The exact underlying receipt label and description remain available to AT. */
export function compactPresenceLabel(state:PresenceState):string {
  if(state.label==='Standing by')return 'Ready';
  if(state.label==='Turn observed active')return state.detail.includes('Synthetic worker')?'Fixture working':'Working';
  if(state.label==='Approval pending')return state.detail.includes('Synthetic worker')?'Fixture review':'Review required';
  if(state.label==='Turn completed')return state.detail.includes('Synthetic worker')?'Fixture completed':'Completed';
  if(state.label==='Recording')return 'Recording';
  if(state.label==='Review recording')return 'Review recording';
  if(state.label==='Microphone permission')return 'Mic permission';
  if(state.label==='Preparing preview')return 'Preparing preview';
  if(state.label==='Working')return state.detail==='Local action'?'Local action':'Working';
  return state.label;
}
