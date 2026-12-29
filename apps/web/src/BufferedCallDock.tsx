import {useEffect,useRef,useState} from 'react';
import {BufferedCallSession,HttpBufferedCallHost} from '@merlin/voice-runtime';
import type {BufferedCallHost} from '@merlin/voice-runtime';
import type {Selection} from './types';
import type {PrivateProjectFocus} from './owned-project-client';
import type {PresenceState} from './presence';
import {Icon} from './icons';

type Options=ConstructorParameters<typeof BufferedCallSession>[0];
type State=Parameters<NonNullable<Options['onState']>>[0];
type Props={
  host:HttpBufferedCallHost;mode:'live'|'fixture';valid:()=>boolean;selection:()=>Selection|PrivateProjectFocus|null;
  stopRef:React.MutableRefObject<(()=>void)|null>;onPresence:(state:PresenceState|null)=>void;onEnd:()=>void;onCorrection:(requirementId:string)=>void|Promise<void>;
};
function callPresence(state:State,mode:Props['mode']):PresenceState{
  const detail=mode==='live'?'Voice conversation':'Local voice rehearsal';
  switch(state.phase){
    case 'connecting':return {phase:'waiting',label:'Connecting voice',detail};
    case 'listening':return {phase:state.muted?'idle':'recording',label:state.muted?'Muted':'Listening',detail};
    case 'thinking':return {phase:'working',label:'Thinking',detail};
    case 'speaking':return {phase:'working',label:'Speaking',detail};
    case 'error':return {phase:'waiting',label:'Voice unavailable',detail:'Microphone stopped'};
    case 'closed':return {phase:'idle',label:'Call ended',detail:'Microphone off'};
    default:return {phase:'idle',label:'Call ready',detail};
  }
}
/** Private owner call UI: no microphone access until the explicit Start action.
 * Keeps the page and selected workspace context available during the call. */
export function BufferedCallDock(props:Props){
  const latest=useRef(props);latest.current=props;
  const session=useRef<BufferedCallSession|null>(null);
  const alive=useRef(true);
  const [state,setState]=useState<State|null>(null);
  const [started,setStarted]=useState(false),[failure,setFailure]=useState(false),[saving,setSaving]=useState(false),[saveError,setSaveError]=useState(false);
  const startButton=useRef<HTMLButtonElement>(null);
  const stop=()=>{const current=session.current;session.current=null;if(current)void current.stop();};
  useEffect(()=>{
    alive.current=true;props.stopRef.current=stop;startButton.current?.focus({preventScroll:true});
    return()=>{alive.current=false;props.stopRef.current=null;stop();};
  },[props.host]);
  const end=()=>{stop();latest.current.onEnd();};
  const start=()=>{
    if(session.current||started||!latest.current.valid())return;
    setStarted(true);
    const actual=props.host;
    const host:BufferedCallHost={
      projectId:actual.projectId,capability:s=>actual.capability(s),
      start:async(c,s)=>{const grant=await actual.start(c,s);if(grant.mode!==props.mode){void actual.stop(grant.sessionId,AbortSignal.timeout(2000)).catch(()=>{});throw Error('Voice mode changed');}return grant;},
      turn:(id,turn,bytes,selection,signal)=>actual.turn(id,turn,bytes,selection,signal),
      interrupt:(id,turn,s)=>actual.interrupt(id,turn,s),stop:(id,s)=>actual.stop(id,s),
      preserveCorrection:(id,draft,confirmation,s)=>actual.preserveCorrection(id,draft,confirmation,s)
    };
    const current=new BufferedCallSession({
      host,canUse:()=>alive.current&&latest.current.valid(),
      selection:()=>latest.current.selection(),onState:next=>{
        if(!alive.current||!latest.current.valid())return;
        setState(next);latest.current.onPresence(callPresence(next,latest.current.mode));
      }
    });
    session.current=current;
    // Direct user gesture; no typing, browser mic prompt or audio playback is
    // initiated before this explicit selection and own-voice consent.
    try{void Promise.resolve(current.start({confirmAudioSend:true,confirmAutomaticReply:true,selfRecorded:true,confirmSelectionContext:true})).catch(()=>{if(alive.current){stop();setFailure(true);latest.current.onPresence({phase:'waiting',label:'Voice unavailable',detail:'Microphone off'});}});}
    catch{stop();setFailure(true);latest.current.onPresence({phase:'waiting',label:'Voice unavailable',detail:'Microphone off'});}
  };
  useEffect(()=>setSaveError(false),[state?.correction?.draftId]);
  const preserve=async()=>{
    const current=session.current;if(!current||!state?.correction||saving||!latest.current.valid())return;
    setSaving(true);setSaveError(false);
    try{const receipt=await current.preserveCorrection({confirmSharedRequirement:true});if(alive.current&&session.current===current&&latest.current.valid())await latest.current.onCorrection(receipt.requirementId);}
    catch{if(alive.current&&session.current===current)setSaveError(true);}
    finally{if(alive.current)setSaving(false);}
  };
  const terminal=failure||state?.phase==='closed'||state?.phase==='error';
  return <section className={'buffered-call-dock'+(started?' call-active':'')} aria-label="Voice conversation">
    {!started?<div className="buffered-call-consent">
      <strong>{props.mode==='live'?'Talk to Merlin':'Local voice rehearsal'}</strong>
      <p>{props.mode==='live'?'Your mic audio and selected objects go to the configured services for spoken replies. Use your own voice. Calls last up to one minute.':'A private local test of your mic and selected objects; no external inference. Up to one minute.'}</p>
      <div className="buffered-call-actions"><button type="button" ref={startButton} className="button primary" onClick={start}><Icon name="mic" size={16}/> {props.mode==='live'?'Start call':'Start rehearsal'}</button><button type="button" className="text-button" onClick={end}>Not now</button></div>
    </div>:terminal?<div className="buffered-call-actions"><span role="status">{failure||state?.phase==='error'?'Voice unavailable':'Call ended'}</span><button type="button" className="button secondary" onClick={end}>Close</button></div>:<>
      <div className="buffered-call-actions">
        <button type="button" className="icon-button call-mute" aria-label={state?.muted?'Unmute microphone':'Mute microphone'} aria-pressed={state?.muted===true} disabled={!session.current||!state||state.phase==='connecting'} onClick={()=>session.current?.setMuted(!state?.muted)}><Icon name="mic" size={18}/></button>
        {state?.phase==='speaking'&&<button type="button" className="text-button" onClick={()=>session.current?.interrupt()}>Interrupt</button>}
        <button type="button" className="button call-end" onClick={end}><Icon name="stop" size={14}/> End call</button>
      </div>
      {state?.correction&&<button type="button" className="save-call-direction" disabled={saving||saveError} onClick={()=>void preserve()}>{saving?'Saving…':'Save as shared requirement'} <Icon name="check" size={13}/></button>}
      {saveError&&<span className="call-save-error" role="status">Save not confirmed. Check requirements.</span>}
      {(state?.transcript||state?.reply)&&<details className="buffered-transcript"><summary>Conversation</summary>{state.transcript&&<p><strong>You</strong> {state.transcript}</p>}{state.reply&&<p><strong>Merlin</strong> {state.reply}</p>}</details>}
    </>}
  </section>;
}
