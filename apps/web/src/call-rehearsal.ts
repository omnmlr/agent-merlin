// Deliberately local deterministic UI rehearsal. No transport, mic, provider,
// audio playback, task dispatch, persistence or authorization capability.
export type CallPhase='idle'|'listening'|'thinking'|'speaking'|'quiet';
export type CallRehearsal={phase:CallPhase;muted:boolean;generation:number;};
export type CallAction={type:'join'|'hangup'|'mute'|'turn'|'interrupt'|'quiet'}|{type:'reply'|'drain';generation:number};
export const idleCall:CallRehearsal=Object.freeze({phase:'idle',muted:false,generation:0});
export function callReducer(state:CallRehearsal,action:CallAction):CallRehearsal{
  const next=(phase:CallPhase,muted=state.muted)=>({phase,muted,generation:state.generation+1});
  if(action.type==='join')return state.phase==='idle'?next('listening',false):state;
  if(action.type==='hangup')return state.phase==='idle'?state:next('idle',false);
  if(state.phase==='idle')return state;
  switch(action.type){
    case 'mute':return {...state,muted:!state.muted};
    case 'turn':return state.phase==='listening'&&!state.muted?next('thinking'):state;
    case 'reply':return state.phase==='thinking'&&state.generation===action.generation?{...state,phase:'speaking'}:state;
    case 'drain':return state.phase==='speaking'&&state.generation===action.generation?next('listening'):state;
    case 'interrupt':return state.phase==='speaking'||state.phase==='thinking'?next('listening'):state;
    case 'quiet':return state.phase==='quiet'?next('listening'):next('quiet');
    default:return state;
  }
}
export function callRehearsalAllowed(development:boolean,staging:boolean,publicFixture:boolean,search:string){
  const params=new URLSearchParams(search);
  return development&&!staging&&!publicFixture&&params.get('fixture')==='1'&&params.get('call-demo')==='1';
}
