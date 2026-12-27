import { useEffect,useRef } from 'react';
import { Icon } from './icons';
import type { CallRehearsal,CallAction } from './call-rehearsal';
import type { PresenceState } from './presence';
import './call-rehearsal.css';

export function callRehearsalPresence(call:CallRehearsal):PresenceState{
  const detail='Local simulated call · no microphone or audio';
  switch(call.phase){
    case 'listening':return {phase:call.muted?'idle':'recording',label:call.muted?'Muted rehearsal':'Listening rehearsal',detail};
    case 'thinking':return {phase:'working',label:'Thinking rehearsal',detail};
    case 'speaking':return {phase:'working',label:'Speaking rehearsal',detail};
    case 'quiet':return {phase:'idle',label:'Quiet rehearsal',detail};
    default:return {phase:'idle',label:'Ready',detail};
  }
}
export function CallRehearsalControls({call,send,onEnd}:{call:CallRehearsal;send:(action:CallAction)=>void;onEnd:()=>void}){
  const endRef=useRef<HTMLButtonElement>(null);
  const sendRef=useRef(send);sendRef.current=send;
  useEffect(()=>{endRef.current?.focus({preventScroll:true});},[]);
  useEffect(()=>{
    if(call.phase!=='thinking'&&call.phase!=='speaking')return;
    const generation=call.generation;
    const timer=setTimeout(()=>sendRef.current({type:call.phase==='thinking'?'reply':'drain',generation}),call.phase==='thinking'?800:4000);
    return()=>clearTimeout(timer);
  },[call.phase,call.generation]);
  const replyPending=call.phase==='speaking'||call.phase==='thinking';
  return <section className="call-rehearsal" aria-label="Local call rehearsal" data-call-phase={call.phase}>
    <div className="call-rehearsal-disclaimer">Simulated call · no mic or audio</div>
    <div className="call-rehearsal-actions">
      <button type="button" aria-pressed={call.muted} onClick={()=>send({type:'mute'})}><Icon name="mic" size={15}/>{call.muted?'Unmute':'Mute'}</button>
      <button type="button" aria-pressed={call.phase==='quiet'} onClick={()=>send({type:'quiet'})}>{call.phase==='quiet'?'Resume':'Quiet'}</button>
      {replyPending?<button type="button" onClick={()=>send({type:'interrupt'})}>Interrupt</button>:<button type="button" disabled={call.phase!=='listening'||call.muted} onClick={()=>send({type:'turn'})}>Simulate turn</button>}
      <button type="button" ref={endRef} className="call-rehearsal-end" onClick={onEnd}><Icon name="stop" size={14}/>End</button>
    </div>
  </section>;
}
