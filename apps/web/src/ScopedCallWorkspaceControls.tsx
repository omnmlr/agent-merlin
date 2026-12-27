import {useEffect,useRef,useState} from 'react';
import type {RefObject} from 'react';
import {ScopedSyntheticCallClient} from '../../../packages/voice-runtime/src/scoped-call-client.ts';
import type {ScopedCallScope,ScopedCallSnapshot} from '../../../packages/voice-runtime/src/scoped-call-client.ts';
import {Icon} from './icons';
import type {PresenceState} from './presence';
import './call-rehearsal.css';

import {scopedWorkspaceCallPresence} from './scoped-call-workspace';

/** No Core route or microphone. The host is an isolated development test fixture,
 * not a service that is inferred to exist from a browser query. */
export function ScopedCallWorkspaceControls({projectId,generation,valid,stopRef,onPresence,onEnd}:{projectId:string;generation:number;valid:()=>boolean;stopRef:RefObject<(()=>void)|null>;onPresence:(p:PresenceState)=>void;onEnd:()=>void}){
  const [consented,setConsented]=useState(false);
  const [snapshot,setSnapshot]=useState<ScopedCallSnapshot|null>(null);
  const [failed,setFailed]=useState(false);
  const [started,setStarted]=useState(false);
  const clientRef=useRef<ScopedSyntheticCallClient|null>(null),alive=useRef(false),validRef=useRef(valid),presenceRef=useRef(onPresence);
  validRef.current=valid;presenceRef.current=onPresence;
  const endRef=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    alive.current=true;endRef.current?.focus({preventScroll:true});
    const stop=()=>{alive.current=false;clientRef.current?.revoke();clientRef.current=null;};
    stopRef.current=stop;
    return()=>{stop();if(stopRef.current===stop)stopRef.current=null;};
  },[stopRef]);
  const begin=()=>{
    if(!consented||started||clientRef.current||!alive.current||!validRef.current())return;
    setStarted(true);
    const scope:ScopedCallScope={projectId,tenantId:'workspace-fixture',actorId:'fixture-owner',sessionId:crypto.randomUUID(),sourceGeneration:generation};
    try{
      const client:ScopedSyntheticCallClient=new ScopedSyntheticCallClient({
        enabled:true,endpoint:'ws://127.0.0.1:'+window.location.port+'/merlin-scoped-call-fixture',scope,
        current:s=>alive.current&&validRef.current()&&s.projectId===projectId&&s.sessionId===scope.sessionId&&s.sourceGeneration===generation,
        onState:s=>{if(alive.current&&validRef.current()&&clientRef.current===client){setSnapshot(s);presenceRef.current(scopedWorkspaceCallPresence(s));}}
      });
      clientRef.current=client;
      void client.start({...scope,mode:'local-synthetic',confirmSyntheticInput:true,confirmAutomaticReply:true}).catch(()=>{
        if(alive.current&&clientRef.current===client){client.stop();setFailed(true);presenceRef.current({phase:'idle',label:'Fixture unavailable',detail:'Local synthetic start was not authorized.'});}
      });
    }catch{setFailed(true);presenceRef.current({phase:'idle',label:'Fixture unavailable',detail:'Local synthetic call could not start.'});}
  };
  const phase=failed?'error':snapshot?.phase??(started?'connecting':'consent');
  const client=clientRef.current;
  const pending=phase==='thinking'||phase==='speaking'||phase==='draining';
  const terminal=phase==='error'||phase==='interrupted'||phase==='closed';
  return <section className="call-rehearsal scoped-call-controls" aria-label="Local synthetic transport call" data-call-phase={phase} data-muted={String(snapshot?.muted??false)}>
    <div className="call-rehearsal-disclaimer">Local test transport · silent audio · no mic or agent</div>
    {!started&&<label className="scoped-call-consent"><input type="checkbox" checked={consented} onChange={e=>setConsented(e.target.checked)}/> Allow synthetic input and automatic silent reply playback</label>}
    {terminal&&<div className="scoped-call-terminal" role="status">{phase==='interrupted'?'Interrupted. End and reopen to start a fresh source.':phase==='error'?'Local fixture unavailable. No live call occurred.':'Local source ended.'}</div>}
    <div className="call-rehearsal-actions">
      {!started?<button type="button" disabled={!consented} onClick={begin}>Start local call</button>:!terminal&&<>
        <button type="button" disabled={!snapshot||phase==='connecting'} aria-pressed={snapshot?.muted??false} onClick={()=>client?.setMuted(!snapshot?.muted)}>{snapshot?.muted?'Enable input':'Mute input'}</button>
        {pending?<button type="button" onClick={()=>client?.interrupt()}>Interrupt</button>:<button type="button" disabled={phase!=='listening'||!!snapshot?.muted} onClick={()=>client?.sendSyntheticInput()}>Synthetic turn</button>}
      </>}
      <button type="button" ref={endRef} className="call-rehearsal-end" onClick={onEnd}><Icon name="stop" size={14}/>End</button>
    </div>
  </section>;
}
