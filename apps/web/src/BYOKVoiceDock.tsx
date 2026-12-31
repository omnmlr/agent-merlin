import {useEffect,useRef,useState} from 'react';
import {BrowserVoiceSession,browserVoicePlatform} from './browser-voice-session';
import type {BrowserVoiceSnapshot} from './browser-voice-session';
import type {PresenceState} from './presence';
import type {ModelSource} from './model-client';
import {Icon} from './icons';

type Props={
  mode:ModelSource;
  action?:React.ReactNode;
  valid:()=>boolean;
  respond:(text:string,signal:AbortSignal)=>Promise<{reply:string}>;
  cancel:(signal:AbortSignal)=>Promise<unknown>;
  recordDirection?:(text:string,clientEventId:string)=>Promise<void>;
  stopRef:React.MutableRefObject<(()=>void)|null>;
  onPresence:(state:PresenceState|null)=>void;onEnd:()=>void;
};
const phaseLabel=(s:BrowserVoiceSnapshot,mode:Props['mode']):PresenceState=>{
  const detail=mode==='provider'?'Connected AI model':mode==='local-cpu'?'Local CPU test model':'Local voice rehearsal';
  if(s.muted&&(s.phase==='paused'||s.phase==='listening'))return {phase:'idle',label:'Muted',detail};
  switch(s.phase){
    case 'connecting':return {phase:'waiting',label:'Connecting voice',detail};
    case 'listening':return {phase:'recording',label:'Listening',detail};
    case 'thinking':return {phase:'working',label:'Thinking',detail};
    case 'speaking':return {phase:'working',label:'Speaking',detail};
    case 'paused':return {phase:'waiting',label:'Call paused',detail};
    case 'closed':return {phase:'idle',label:'Call ended',detail:'Microphone off'};
    case 'error':return {phase:'waiting',label:'Voice unavailable',detail:'Microphone off'};
    default:return {phase:'idle',label:'Call ready',detail};
  }
};
export function BYOKVoiceDock(props:Props){
  const latest=useRef(props);latest.current=props;const session=useRef<BrowserVoiceSession|null>(null);const live=useRef(true);
  const [state,setState]=useState<BrowserVoiceSnapshot|null>(null);
  const [unsupported,setUnsupported]=useState(false);
  const directionAttempts=useRef(new Map<number,{id:string;status:'saving'|'saved'|'error'}>());
  const [,renderDirectionStatus]=useState(0);
  const recordDirection=async()=>{
    if(!state?.transcript||!latest.current.recordDirection||!latest.current.valid())return;
    const turn=state.turn,previous=directionAttempts.current.get(turn);
    if(previous?.status==='saving'||previous?.status==='saved')return;
    const current={id:previous?.id??'voice-'+crypto.randomUUID(),status:'saving' as 'saving'|'saved'|'error'};
    directionAttempts.current.set(turn,current);renderDirectionStatus(n=>n+1);
    try{await latest.current.recordDirection(state.transcript,current.id);current.status='saved';}
    catch{current.status='error';}
    if(live.current)renderDirectionStatus(n=>n+1);
  };
  const directionStatus=state?directionAttempts.current.get(state.turn)?.status:undefined;
  const stop=()=>{const active=session.current;session.current=null;active?.stop();};
  useEffect(()=>{
    live.current=true;props.stopRef.current=stop;
    // Never retain a browser speech session when the page is hidden or the
    // project scope changes. No recording on open, only the Start gesture.
    const hide=()=>{if(document.hidden&&session.current)stop();};
    document.addEventListener('visibilitychange',hide);window.addEventListener('pagehide',stop);
    return()=>{live.current=false;props.stopRef.current=null;stop();document.removeEventListener('visibilitychange',hide);window.removeEventListener('pagehide',stop);};
  },[]);
  const start=()=>{
    if(session.current||!latest.current.valid())return;
    const platform=browserVoicePlatform();if(!platform){setUnsupported(true);return;}
    const current=new BrowserVoiceSession({platform,valid:()=>live.current&&latest.current.valid(),
      respond:(text,signal)=>latest.current.respond(text,signal),cancel:signal=>latest.current.cancel(signal),
      onState:s=>{if(live.current){setState(s);latest.current.onPresence(phaseLabel(s,latest.current.mode));}}});
    session.current=current;current.start(true);
  };
  const end=()=>{stop();latest.current.onEnd();};
  return <section className={'buffered-call-dock'+(state?' call-active':'')} aria-label="Voice conversation">
    {!state?<div className="buffered-call-consent"><strong>{props.mode==='provider'?'Talk to Merlin':props.mode==='local-cpu'?'Talk to Merlin · local model':'Local voice rehearsal'}</strong>
      <p>{props.mode==='provider'?'Use your voice to ask Merlin about your work. Browser or device speech services may process your microphone audio and spoken replies; the final text and selected context go to your connected AI model and use its allowance.':props.mode==='local-cpu'?'Browser or device speech services may process microphone audio and spoken replies. Your final text and selected context use this host’s limited local CPU model, not Codex or a third-party model.':'Browser or device speech services may process your microphone audio and spoken replies. The local example supplies rehearsal replies, not real AI answers.'}</p>
      <div className="buffered-call-actions"><button className="button primary" type="button" onClick={start}><Icon name="mic" size={16}/> {props.mode==='fixture'?'Start rehearsal':'Start call'}</button><button className="text-button" type="button" onClick={end}>Not now</button></div>
      {unsupported&&<p role="status">This browser does not support speech recognition. Try a compatible browser.</p>}
    </div>:state.phase==='closed'||state.phase==='error'?<div className="buffered-call-actions"><span role="status">Call ended</span><button className="button secondary" type="button" onClick={end}>Close</button></div>:<>
      <div className="buffered-call-actions">
        <button className="icon-button call-mute" type="button" aria-label={state.muted?'Unmute microphone':'Mute microphone'} aria-pressed={state.muted} onClick={()=>session.current?.setMuted(!state.muted)}><Icon name="mic" size={18}/></button>
        {(state.phase==='thinking'||state.phase==='speaking')&&<button className="text-button" type="button" onClick={()=>void session.current?.interrupt()}>Interrupt</button>}
        {state.phase==='paused'&&!state.muted&&<button className="text-button" type="button" onClick={()=>session.current?.resume()}>Listen again</button>}
        {state.phase==='paused'&&state.reply&&<button className="text-button" type="button" onClick={()=>session.current?.replay()}>Replay reply</button>}
        <button className="button call-end" type="button" onClick={end}><Icon name="stop" size={14}/> End call</button>
      </div>
      {props.action}
      {props.recordDirection&&state.transcript&&<div className="buffered-call-actions voice-direction-controls">
        <button type="button" className="text-button" disabled={directionStatus==='saving'||directionStatus==='saved'} onClick={()=>void recordDirection()}>{directionStatus==='saving'?'Saving direction…':directionStatus==='saved'?'Direction recorded':directionStatus==='error'?'Retry recording direction':'Record spoken direction'}</button>
        <span className="fine-print">{directionStatus==='saved'?'Saved as a project note. No agent delivery or edit confirmed.':directionStatus==='error'?'Could not confirm saving. You can retry the same note.':'Save your last request as a project note, without object context.'}</span>
      </div>}
      {state.error&&<span className="call-save-error" role="status">{state.error}</span>}
      {(state.transcript||state.reply)&&<details className="buffered-transcript"><summary>Conversation</summary>{state.transcript&&<p><strong>You</strong> {state.transcript}</p>}{state.reply&&<p><strong>Merlin</strong> {state.reply}</p>}</details>}
    </>}
  </section>;
}
