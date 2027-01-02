import {useEffect,useRef,useState} from 'react';
import {encodePcm16,resampleMono} from '@merlin/voice-runtime';
import {Icon} from './icons';
import {decodePublicVoiceAudio} from './public-voice-audio';
import type {PresenceState} from './presence';
import type {PublicPreviewSelection} from './public-repository';

type Phase='ready'|'connecting'|'listening'|'thinking'|'speaking'|'error'|'exhausted';
type Props={projectId:string;valid:()=>boolean;stopRef:React.MutableRefObject<(()=>void)|null>;onPresence:(s:PresenceState|null)=>void;onEnd:()=>void;onCapacity:()=>void;onWorkspaceOpen?:(action:unknown)=>void;previewSelection?:()=>PublicPreviewSelection|null};
type Run={context:AudioContext;stream?:MediaStream;source?:MediaStreamAudioSourceNode;processor?:ScriptProcessorNode;gain?:GainNode;player?:AudioBufferSourceNode;controller?:AbortController;phase:Phase;muted:boolean;stopped:boolean;pre:Float32Array[];frames:Float32Array[];total:number;quiet:number;loud:number;generation:number;lastMeter:number;capturing:boolean};
const level=(a:Float32Array)=>{let power=0;for(const v of a)power+=v*v;return Math.sqrt(power/a.length);};
const MAX_TURN_SECONDS=30;
const meterLevels=(rms:number)=>Math.max(0,Math.min(7,Math.round(Math.sqrt(rms)*18)));
const clear=(r:Run)=>{for(const f of [...r.pre,...r.frames])f.fill(0);r.pre=[];r.frames=[];r.total=0;r.quiet=0;r.loud=0;};
const stopPlayer=(r:Run)=>{const p=r.player;r.player=undefined;if(p){p.onended=null;try{p.stop();}catch{}try{p.disconnect();}catch{}}};
const closeRun=(r:Run)=>{if(r.stopped)return;r.stopped=true;r.generation++;r.controller?.abort();stopPlayer(r);clear(r);if(r.processor)r.processor.onaudioprocess=null;try{r.source?.disconnect();r.processor?.disconnect();r.gain?.disconnect();}catch{}for(const t of r.stream?.getTracks()??[])t.stop();void r.context.close().catch(()=>{});};
export function PublicVoiceDock(props:Props){
  const latest=useRef(props);latest.current=props;
  const run=useRef<Run|null>(null);const mounted=useRef(true);
  const [phase,setPhase]=useState<Phase>('ready'),[muted,setMuted]=useState(false),[message,setMessage]=useState(''),[transcript,setTranscript]=useState(''),[reply,setReply]=useState(''),[meter,setMeter]=useState(0),[capturing,setCapturing]=useState(false);
  const current=(r:Run)=>mounted.current&&run.current===r&&!r.stopped&&latest.current.valid();
  const show=(r:Run,p:Phase)=>{if(!current(r))return;r.phase=p;setPhase(p);if(p!=='listening'||r.muted){r.capturing=false;r.lastMeter=0;setCapturing(false);setMeter(0);}latest.current.onPresence({phase:p==='listening'&&!r.muted?'recording':p==='thinking'||p==='speaking'?'working':p==='connecting'||p==='error'?'waiting':'idle',label:r.muted&&p==='listening'?'Muted':p==='listening'&&r.capturing?'Hearing you':({ready:'Call ready',connecting:'Connecting',listening:'Listening',thinking:'Thinking',speaking:'Speaking',error:'Voice paused',exhausted:'Microphone off'})[p],detail:p==='listening'&&!r.muted?(r.capturing?'Voice detected':'Microphone active'):'Voice conversation'});};
  const updateMeter=(r:Run,rms:number,detected:boolean)=>{
    const next=meterLevels(rms);if(next!==r.lastMeter){r.lastMeter=next;setMeter(next);}
    if(r.capturing!==detected){r.capturing=detected;setCapturing(detected);show(r,'listening');}
  };
  const stop=()=>{const r=run.current;run.current=null;if(r)closeRun(r);};
  useEffect(()=>{mounted.current=true;props.stopRef.current=stop;const hide=()=>{if(document.hidden&&run.current){stop();latest.current.onEnd();}};document.addEventListener('visibilitychange',hide);window.addEventListener('pagehide',stop);return()=>{mounted.current=false;props.stopRef.current=null;stop();document.removeEventListener('visibilitychange',hide);window.removeEventListener('pagehide',stop);};},[]);
  const release=(r:Run)=>{clear(r);if(current(r))show(r,'listening');};
  const submit=async(r:Run)=>{
    if(!current(r)||r.phase!=='listening'||r.muted||!r.frames.length)return;
    const n=Math.min(r.total,Math.floor(r.context.sampleRate*MAX_TURN_SECONDS)),samples=new Float32Array(n);let offset=0;
    for(const f of r.frames){const count=Math.min(f.length,n-offset);if(count>0)samples.set(f.subarray(0,count),offset);offset+=count;if(offset>=n)break;}clear(r);
    const c=new AbortController();r.controller=c;const generation=++r.generation;show(r,'thinking');setMessage('');
    const valid=()=>current(r)&&generation===r.generation&&!c.signal.aborted;
    try{
      const wav=encodePcm16(resampleMono(samples,r.context.sampleRate));samples.fill(0);
      const selection=latest.current.previewSelection?.();
      const response=await fetch('/api/projects/'+encodeURIComponent(latest.current.projectId)+'/model/voice',{method:'POST',headers:{'Content-Type':'audio/wav','X-Merlin-Voice-Consent':'own-voice-v1',...(selection?{'X-Merlin-Preview-Selection':encodeURIComponent(JSON.stringify(selection))}:{})},body:new Uint8Array(wav),signal:c.signal,credentials:'same-origin',redirect:'error',cache:'no-store'});wav.fill(0);
      if(!valid())return;
      const value=await response.json();
      if(!valid())return;
      latest.current.onCapacity();
      if(!response.ok){if(response.status===429){stop();setPhase('exhausted');setMessage('Voice is at capacity. You can still open OpenChess.');latest.current.onPresence({phase:'waiting',label:'Microphone off',detail:'Voice paused'});return;}throw Error(typeof value?.error?.message==='string'?value.error.message:'Voice turn failed.');}
      if(value.status==='no-speech'){setMessage('Didn’t catch that. Try again.');release(r);return;}
      if(value.status!=='reply'||typeof value.transcript!=='string'||typeof value.reply!=='string')throw Error('Could not read the reply.');
      setTranscript(value.transcript);setReply(value.reply);
      if(value.workspaceAction!==undefined)latest.current.onWorkspaceOpen?.(value.workspaceAction);
      if(typeof value.audioBase64!=='string'){setMessage('Audio unavailable. Reply in conversation.');release(r);return;}
      const audio=Uint8Array.from(atob(value.audioBase64),ch=>ch.charCodeAt(0));const buffer=await decodePublicVoiceAudio(audio,bytes=>r.context.decodeAudioData(bytes));
      if(!valid())return;
      const player=r.context.createBufferSource();r.player=player;player.buffer=buffer;player.connect(r.context.destination);show(r,'speaking');
      player.onended=()=>{if(valid()){stopPlayer(r);release(r);}};
      player.start();
    }catch(e){if(valid()){setMessage('Reply failed. Try again.');release(r);}}finally{samples.fill(0);if(r.controller===c)r.controller=undefined;}
  };
  const start=async()=>{
    if(run.current||!latest.current.valid())return;
    setMessage('');setMuted(false);setPhase('connecting');latest.current.onPresence({phase:'waiting',label:'Connecting',detail:'Microphone permission'});
    let r:Run|undefined;
    try{
      if(!navigator.mediaDevices?.getUserMedia||typeof AudioContext==='undefined')throw Error('Open this page in a browser with microphone access.');
      const context=new AudioContext();
      r={context,phase:'connecting',muted:false,stopped:false,pre:[],frames:[],total:0,quiet:0,loud:0,generation:0,lastMeter:0,capturing:false};run.current=r;
      // Both calls originate from the explicit Start call gesture. No Web
      // Speech API dependency and no hidden audio capture.
      const resumed=context.resume().then(()=>true,()=>false);
      const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
      if(!current(r)){for(const t of stream.getTracks())t.stop();return;}r.stream=stream;if(!await resumed)throw Error("Audio could not start.");
      if(!current(r))return;
      r.source=context.createMediaStreamSource(stream);
      r.processor=context.createScriptProcessor(2048,1,1);r.gain=context.createGain();r.gain.gain.value=0;
      const active=r;
      r.processor.onaudioprocess=e=>{
        if(!current(active)||active.phase!=='listening'||active.muted)return;
        const src=e.inputBuffer.getChannelData(0),rms=level(src),loud=rms>=0.012,ms=src.length/active.context.sampleRate*1000;
        updateMeter(active,rms,loud||active.frames.length>0);
        if(!active.frames.length){
          active.pre.push(new Float32Array(src));let total=active.pre.reduce((a,f)=>a+f.length,0);
          while(total>active.context.sampleRate*.35&&active.pre.length>1){const old=active.pre.shift()!;total-=old.length;old.fill(0);}
          active.loud=loud?active.loud+ms:0;
          if(active.loud>=Math.max(65,ms)){active.frames=active.pre;active.pre=[];active.total=active.frames.reduce((a,f)=>a+f.length,0);active.quiet=0;}
          return;
        }
        active.frames.push(new Float32Array(src));active.total+=src.length;active.quiet=loud?0:active.quiet+ms;
        if(active.quiet>=850||active.total>=active.context.sampleRate*MAX_TURN_SECONDS){if(active.total>=active.context.sampleRate*.3)void submit(active);else clear(active);}
      };
      r.source.connect(r.processor);r.processor.connect(r.gain);r.gain.connect(context.destination);
      for(const t of stream.getAudioTracks())t.addEventListener('ended',()=>{if(current(active)){stop();setPhase('error');setMessage('Microphone disconnected. Try again.');}},{once:true});
      show(r,'listening');
    }catch(e){
      if(r&&!current(r))return;
      stop();
      if(mounted.current&&latest.current.valid()){setPhase('error');const name=e instanceof Error?e.name:'';setMessage(name==='NotAllowedError'||name==='SecurityError'?'Microphone is blocked. Allow it in this site’s browser permissions, then retry.':e instanceof Error&&e.message.startsWith('Open this')?e.message:'Microphone is unavailable. Try again.');latest.current.onPresence({phase:'waiting',label:'Microphone off',detail:'Voice paused'});}
    }
  };
  const toggle=()=>{const r=run.current;if(!r||!current(r))return;r.muted=!r.muted;setMuted(r.muted);for(const t of r.stream?.getAudioTracks()??[])t.enabled=!r.muted;clear(r);show(r,r.phase);};
  const interrupt=()=>{const r=run.current;if(!r||!current(r))return;r.generation++;r.controller?.abort();r.controller=undefined;stopPlayer(r);release(r);};
  const end=()=>{stop();latest.current.onEnd();};
  return <section className={'buffered-call-dock public-voice-dock'+(phase==='ready'?'':' call-active')} aria-label="Voice conversation" data-turn={phase}>
    {phase==='ready'?<div className="public-consent-inline"><span>Voice transcribed by Deepgram.</span><div className="buffered-call-actions"><button className="button primary" onClick={()=>void start()}><Icon name="mic" size={16}/> Start call</button><button type="button" className="icon-button" onClick={end} title="Not now" aria-label="Not now"><Icon name="close" size={15}/></button></div></div>
    :<><div className="buffered-call-actions">
      <div className="public-meter-slot">{phase==='listening'&&!muted&&<div className="public-voice-meter" aria-label={capturing?'Voice detected':'Microphone active'} title={capturing?'Voice detected':'Microphone active'}>{Array.from({length:7},(_,i)=><span key={i} data-on={i<meter}/>)}</div>}</div>
      {phase==='error'?<button className="button secondary" onClick={()=>{stop();void start();}}>Try again</button>:<button type="button" className="icon-button call-mute" aria-label={muted?'Unmute microphone':'Mute microphone'} title={muted?'Unmute microphone':'Mute microphone'} aria-pressed={muted} disabled={phase==='connecting'||phase==='exhausted'} onClick={toggle}><Icon name="mic" size={18}/>{muted&&<span className="public-mute-slash" aria-hidden="true"/>}</button>}
      <button type="button" className="public-stop-turn" disabled={phase!=='thinking'&&phase!=='speaking'} onClick={interrupt}><Icon name="stop" size={13}/>Stop reply</button>
      <button type="button" className="icon-button call-end public-end-call" aria-label="End call" title="End call" onClick={end}><svg aria-hidden="true" viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 13c0-4.2 3.8-6.6 9-6.6s9 2.4 9 6.6v2a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-2.5a13 13 0 0 0-8 0V15a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" fill="currentColor" stroke="none"/></svg></button></div>
    {message&&<span className="call-save-error" role="status">{message}</span>}{(transcript||reply)&&<details className="buffered-transcript"><summary>Conversation</summary><p><strong>You</strong> {transcript}</p><p><strong>Merlin</strong> {reply}</p></details>}</>}
  </section>;
}
