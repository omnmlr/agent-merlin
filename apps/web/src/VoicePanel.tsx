import { useEffect,useRef,useState } from 'react';
import { VoiceRuntimeError,VoiceSession } from '@merlin/voice-runtime';
import type { VoiceCapability,VoiceHost,VoicePhase,VoiceSnapshot } from '@merlin/voice-runtime';
import type { HttpWorkspace } from './api';
import { Icon } from './icons';
import { Modal } from './Modal';
import { Presence } from './Presence';
import {ReplyPanel} from './ReplyPanel';
import type {ReplyCapability} from './reply-capability';
import { voicePresentation } from './presence';
import type { VoicePresentation } from './presence';

type Route={kind:'checking'}|{kind:'local';reason:string}|{kind:'remote';cap:Extract<VoiceCapability,{enabled:true}>};
interface Props {
  projectId:string;client:HttpWorkspace|null;owner:boolean;online:boolean;existingDraft:string;compactExperience?:boolean;
  scopeValid:()=>boolean;onClose:()=>void;onPresence:(state:VoicePresentation|null)=>void;onUse:(text:string)=>boolean;
}
const capturePhases=new Set<VoicePhase>(['requesting-permission','recording','stopping','encoding']);
const transferPhases=new Set<VoicePhase>(['registering','granting','transcribing','reconciling','revoking']);
const phaseText:Record<VoicePhase,string>={
  idle:'Microphone is off','requesting-permission':'Requesting microphone permission',recording:'Recording your voice note',stopping:'Stopping microphone',encoding:'Preparing local preview',
  preview:'Review your recording',approved:'Take approved locally',registering:'Registering exact take',granting:'Granting scoped consent',transcribing:'Transcribing recorded voice',
  'transcript-ready':'Transcript ready',rejected:'Core rejected the operation',uncertain:'Operation outcome uncertain',reconciling:'Checking the original receipt',
  'complete-no-transcript':'Operation completed; transcript unavailable',revoking:'Revoking known consent',revoked:'Consent revoked',
  cancelled:'Recording cancelled','permission-denied':'Microphone permission denied',unavailable:'Microphone unavailable',error:'Recording could not be prepared',
};
function localHost(projectId:string):VoiceHost{
  const disabled=async()=>{throw new VoiceRuntimeError('provider-disabled','Voice transfer is disabled for this local recording.');};
  // A local recording never has an HTTP transport or a provider fallback.
  return {projectId,register:disabled,grant:disabled,transcribe:disabled,revoke:disabled,operation:disabled};
}
function duration(ms:number){const seconds=Math.max(0,ms)/1000;return seconds.toFixed(1)+' s';}
function size(bytes:number){return bytes<1024?bytes+' B':(bytes/1024).toFixed(1)+' KiB';}
function modeOf(route:Route):VoicePresentation['mode']{return route.kind==='remote'?route.cap.mode:route.kind==='checking'?'checking':'local';}

export function VoicePanel(props:Props){
  const {projectId,client,owner,online,existingDraft,onClose,onPresence}=props;
  const latest=useRef(props);latest.current=props;
  const [route,setRoute]=useState<Route>({kind:'checking'}),[snapshot,setSnapshot]=useState<VoiceSnapshot|null>(null);
  const [replyCapability,setReplyCapability]=useState<ReplyCapability|null>(null),[replyOpen,setReplyOpen]=useState(false);
  const sessionRef=useRef<VoiceSession|null>(null);
  const [discoveryRun,setDiscoveryRun]=useState(0),[forceLocal,setForceLocal]=useState(false);
  const [url,setUrl]=useState(''),[reviewed,setReviewed]=useState(false),[remoteAck,setRemoteAck]=useState(false);
  const warningRegion=useRef<HTMLDivElement>(null);
  const [closeWarning,setCloseWarning]=useState(false),[discardWarning,setDiscardWarning]=useState(false),[revocationAttempted,setRevocationAttempted]=useState(false);
  const [text,setText]=useState(''),[used,setUsed]=useState(false),[message,setMessage]=useState('');
  const phase=snapshot?.phase??'idle',take=snapshot?.take,transcript=snapshot?.transcript;
  const remoteAttempted=!!(snapshot?.requestId||snapshot?.consentId||snapshot?.providerDispatched);
  const recording=capturePhases.has(phase),pending=transferPhases.has(phase);
  const transferAllowed=route.kind==='remote'&&owner&&online&&latest.current.scopeValid();
  const compactPreview=!['preview','approved'].includes(phase);
  const hasAudio=!!take&&!['revoked','cancelled','permission-denied','unavailable','error','idle'].includes(phase);

  useEffect(()=>{
    const controller=new AbortController();
    let disposed=false,session:VoiceSession|null=null;
    const previous=sessionRef.current?.snapshot();
    setSnapshot(null);setRoute({kind:'checking'});setUrl('');setReviewed(false);setRemoteAck(false);setCloseWarning(false);
    setDiscardWarning(false);setRevocationAttempted(false);setText('');setUsed(false);setMessage(previous?.requestId?'Previous local voice session closed. Any admitted remote work is not undone.':'');
    const valid=()=>!disposed&&latest.current.client===client&&latest.current.projectId===projectId&&latest.current.owner===owner&&latest.current.scopeValid();
    const install=(chosen:Route,host:VoiceHost)=>{
      if(!valid())return;
      session=new VoiceSession({
        host,canApprove:()=>valid()&&chosen.kind==='remote'&&latest.current.owner&&latest.current.online,
        ...(chosen.kind==='remote'?{limits:chosen.cap.limits,expectedMode:chosen.cap.mode}:{}),
        onState:s=>{if(valid())setSnapshot(s);},
      });
      sessionRef.current=session;setRoute(chosen);setSnapshot(session.snapshot());
    };
    const local=(reason:string)=>install({kind:'local',reason},localHost(projectId));
    const discover=async()=>{
      if(forceLocal){local('You chose a local recording. No audio will be sent.');return;}
      if(!client){local('This standalone fixture has no authenticated transcription host.');return;}
      if(!owner){local('Only the authenticated workspace owner can approve transcription.');return;}
      if(!latest.current.online){local('Core is not connected. This take stays local.');return;}
      try{
        const host=client.voiceHost(projectId);
        const cap=await host.capabilities(controller.signal);
        if(!valid())return;
        if(!cap.enabled||!cap.deepgram){local('Transcription is not configured for this workspace.');return;}
        install({kind:'remote',cap},host);
      }catch{if(valid())local('Core did not confirm transcription availability. No provider fallback will be used.');}
    };
    void discover();
    return()=>{disposed=true;controller.abort();session?.dispose();if(sessionRef.current===session)sessionRef.current=null;};
  },[projectId,client,owner,discoveryRun,forceLocal]);
  // Only a current authenticated owner opening the contextual voice UI may
  // inspect reply capability. Generic Deepgram discovery is never authority.
  useEffect(()=>{
    const controller=new AbortController();setReplyCapability(null);setReplyOpen(false);
    if(!client||!owner||!online||!latest.current.scopeValid())return;
    const valid=()=>!controller.signal.aborted&&latest.current.client===client&&latest.current.projectId===projectId&&latest.current.owner&&latest.current.online&&latest.current.scopeValid();
    void client.replyCapability(projectId,controller.signal).then(cap=>{if(valid())setReplyCapability(cap);}).catch(()=>{/* no capability: no reply affordance */});
    return()=>controller.abort();
  },[projectId,client,owner,online]);
  useEffect(()=>{
    if(!replyOpen)onPresence({phase,mode:modeOf(route)});
  },[phase,route.kind,route.kind==='remote'?route.cap.mode:undefined,onPresence,replyOpen]);
  useEffect(()=>()=>onPresence(null),[onPresence]);
  useEffect(()=>{if(closeWarning||discardWarning)warningRegion.current?.scrollIntoView({block:'nearest',behavior:'auto'});},[closeWarning,discardWarning]);
  useEffect(()=>{
    if(!hasAudio){setUrl('');return;}
    try{setUrl(sessionRef.current?.previewUrl()??'');}catch{setUrl('');}
  },[take?.utteranceId,phase,hasAudio]);
  useEffect(()=>{
    if(transcript&&phase==='transcript-ready'){setText(transcript.transcript);setUsed(false);}
    else if(phase!=='transcript-ready'){setText('');setUsed(false);}
  },[transcript?.evidence.requestId,phase]);

  const operate=(fn:(s:VoiceSession)=>void|Promise<unknown>)=>{
    if(!latest.current.scopeValid()||!sessionRef.current){setMessage('Workspace changed; open a new voice note.');return;}
    setMessage('');
    try{
      const result=fn(sessionRef.current);
      if(result instanceof Promise)void result.catch(()=>{if(latest.current.scopeValid())setMessage('Voice action could not be confirmed. Inspect the current state.');});
    }catch(e){setMessage(e instanceof VoiceRuntimeError?e.message:'Voice action could not be confirmed. Inspect the current state.');}
  };
  const start=()=>{setReviewed(false);setRemoteAck(false);setUsed(false);setCloseWarning(false);setDiscardWarning(false);setRevocationAttempted(false);operate(s=>s.start());};
  const confirm=()=>{
    if(!reviewed||!take||!transferAllowed)return;
    operate(s=>s.confirm({utteranceId:take.utteranceId,sha256:take.sha256,selfRecorded:true,singleSpeaker:true,purpose:'deepgram-transcription'}));
  };
  const discard=()=>{
    if(remoteAttempted&&!remoteAck){setDiscardWarning(true);return;}
    operate(s=>s.discard(remoteAttempted?{acknowledgeRemoteState:true}:{}));
    setReviewed(false);setRemoteAck(false);setDiscardWarning(false);setCloseWarning(false);setText('');setUsed(false);setRevocationAttempted(false);
  };
  const close=()=>{
    if(remoteAttempted&&!remoteAck){setCloseWarning(true);return;}
    const session=sessionRef.current;
    if(session&&(recording||pending||phase==='preview'||phase==='approved'))try{session.cancel();}catch{/* dispose still releases local resources */}
    onClose();
  };
  const revoke=()=>{if(!transferAllowed||!snapshot?.consentId||revocationAttempted)return;setRevocationAttempted(true);operate(s=>s.revoke());};
  const use=()=>{
    if(!transcript||used||!text.trim()||phase!=='transcript-ready'||!transferAllowed||!latest.current.scopeValid())return;
    if(latest.current.onUse(text)){setUsed(true);setMessage('Added to the direction draft. Nothing was sent to Merlin.');}
    else setMessage('This text would exceed the direction limit or your workspace changed. Review and shorten it first.');
  };
  const presentation=voicePresentation({phase,mode:modeOf(route)});
  const remaining=Math.max(0,4000-existingDraft.length-(existingDraft?1:0));
  const audioPreview=hasAudio&&take?<section className="voice-section voice-preview" aria-label="Private recording preview">
      <div className="voice-section-top"><h3>Private take</h3><span>{duration(take.durationMs)} · {size(take.byteLength)}</span></div>
      {url&&<audio controls preload="metadata" src={url} aria-label="Local recording playback"/>}
      <div className="voice-take-meta"><span>16 kHz · mono · PCM WAV</span><span>{take.endedBy==='limit'?'Capture limit reached':'Stopped by you'}</span></div>
      {take.clippingRatio>0?<p className="error">{(take.clippingRatio*100).toFixed(1)}% clipping detected. Listen before approving; discard and record again if needed.</p>:<p className="fine-print">No clipping measured. Play the recording yourself before confirming.</p>}
      <details className="voice-detail"><summary>Exact recording details</summary><dl><dt>Take</dt><dd>{take.utteranceId}</dd><dt>Revision</dt><dd>{take.revision}</dd><dt>SHA-256</dt><dd><code>{take.sha256}</code></dd><dt>Samples</dt><dd>{take.sampleCount}</dd><dt>Peak</dt><dd>{Math.round(take.peak*100)}%</dd></dl></details>
    </section>:null;
  if(replyOpen&&replyCapability&&client&&owner&&online&&phase==='idle'&&latest.current.scopeValid())return <ReplyPanel client={client} capability={replyCapability} owner={owner} online={online} scopeValid={props.scopeValid} onClose={onClose} onBack={()=>setReplyOpen(false)} onPresence={onPresence}/>;
  return <Modal title="Voice input" onClose={close} className={props.compactExperience?"voice-modal voice-compact":"voice-modal"}>
    <div className={'voice-hero'+(pending||phase==='transcript-ready'||phase==='complete-no-transcript'||phase==='uncertain'?' voice-hero-compact':'')}>
      {!props.compactExperience&&<Presence state={presentation} level={phase==='recording'?snapshot?.progress.peak??0:0}/> }
      <div className="voice-current" role="status" aria-live="polite"><strong>{phaseText[phase]}</strong><span className={'voice-mode '+(route.kind==='remote'?'remote':'local')}><i/>{route.kind==='checking'?'Checking Core capabilities':route.kind==='local'?'Local only · no transcription':route.cap.mode==='fixture'?'Synthetic transcription · no live provider':'Deepgram via Core · recorded upload'}</span></div>
    </div>
    {route.kind==='checking'?<div className="voice-section"><p className="muted">Checking the authenticated workspace's configured voice capability. No microphone or provider request has started.</p><button className="button secondary full" onClick={()=>setForceLocal(true)}>Continue locally</button></div>:route.kind==='local'?<p className="voice-note-caption">{props.compactExperience?'Live voice is unavailable in this demo. You can still record a private local note.':<>{route.reason} Recordings remain private in this tab; closing discards local audio.</>}</p>:<p className="voice-note-caption">{phase==='transcript-ready'?'Review the recovered words before adding them to your direction. This never sends a prompt.':pending?'Your exact approved take is scoped to this Core request.':phase==='uncertain'?'An unknown outcome is not a safe retry. Inspect the existing receipt or revoke known consent.':<>Only your own single-speaker recording can be approved for this workspace's {route.cap.mode==='fixture'?'synthetic Deepgram path':'Deepgram transcription'}. Record, preview, confirm, then explicitly submit.</>}</p>}
    {phase==='idle'&&replyCapability&&client&&owner&&online&&latest.current.scopeValid()&&<button className="button secondary full reply-entry" onClick={()=>setReplyOpen(true)}><Icon name="play" size={16}/> {replyCapability.mode==='fixture'?'Speech reply (local fixture)':'Speech reply (Deepgram)'}</button>}
    {phase==='idle'&&snapshot&&<div className="voice-section"><button className="button primary full voice-record-button" onClick={start}><Icon name="mic" size={17}/> Record voice note</button><p className="fine-print">{props.compactExperience?'Mic starts only on Record. Up to '+Math.floor(snapshot.limits.maxDurationMs/1000)+'s; audio stays on this device.':<>Microphone access starts only when you press Record. Up to {Math.floor(snapshot.limits.maxDurationMs/1000)} seconds. No audio plays automatically.</>}</p>{route.kind==='local'&&client&&owner&&online&&<button className="text-button" onClick={()=>{setForceLocal(false);setDiscoveryRun(n=>n+1);}}>Check transcription availability</button>}</div>}
    {recording&&snapshot&&<div className="voice-section voice-capture">
      <div className="voice-time"><strong>{duration(snapshot.progress.durationMs)}</strong><span className="fine-print">of {duration(snapshot.limits.maxDurationMs)}</span></div>
      <div className="voice-level" role="meter" aria-label="Measured microphone peak" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(snapshot.progress.peak*100)}><span style={{width:Math.round(snapshot.progress.peak*100)+'%'}}/></div>
      {snapshot.progress.clippingRatio>0&&<p className="error">Clipping detected in the measured audio.</p>}
      <div className="voice-buttons">{phase==='recording'&&<button className="button primary" onClick={()=>operate(s=>s.stop())}><Icon name="stop" size={15}/> Stop recording</button>}<button className="button secondary" onClick={()=>operate(s=>s.cancel())}>Cancel recording</button></div>
      <p className="fine-print">Raw audio stays local. The level reflects actual captured samples.</p>
    </div>}
    {audioPreview&&(compactPreview?<details className="voice-retained"><summary>Private recording · {duration(take!.durationMs)} · {size(take!.byteLength)}</summary>{audioPreview}</details>:audioPreview)}
    {phase==='preview'&&route.kind==='remote'&&<div className="voice-section voice-consent">
      <label className="voice-check"><input type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)} disabled={!transferAllowed}/><span>I reviewed this exact recording of my own voice. It contains no other speaker.</span></label>
      <button className="button secondary full" disabled={!reviewed||!transferAllowed} onClick={confirm}>Confirm reviewed take</button>
      <p className="fine-print">Confirmation is local. It does not upload or grant Core consent yet.</p>
    </div>}
    {phase==='approved'&&<div className="voice-section voice-consent"><p className="muted">You approved this exact take locally. Nothing has been uploaded. Submit sends the reviewed PCM bytes to the scoped Core host for {route.kind==='remote'&&route.cap.mode==='fixture'?'synthetic':'Deepgram'} transcription.</p><button className="button primary full" disabled={!transferAllowed} onClick={()=>operate(s=>s.submit())}>Submit for transcription</button></div>}
    {pending&&<div className="voice-section"><div className="voice-pending"><span className="voice-pending-dot"/>{phaseText[phase]}…</div><p className="fine-print">This is an observed request state, not a completion estimate. Cancelling the browser request does not prove Core or the provider stopped.</p><button className="button secondary full" onClick={()=>operate(s=>s.cancel())}>{phase==='reconciling'?'Cancel receipt check':phase==='revoking'?'Cancel revocation request':'Cancel upload'}</button></div>}
    {phase==='transcript-ready'&&transcript&&<section className="voice-section voice-transcript" aria-label="Reviewed transcription">
      <div className="voice-section-top"><h3>Review the words</h3><span className="voice-source">{transcript.sourceMode==='fixture'?'Synthetic result':'Core-validated result'}</span></div>
      {transcript.transcript.trim()?<><label className="field"><span>Transcript draft</span><textarea aria-label="Reviewed transcript" value={text} onChange={e=>setText(e.target.value)} rows={4}/></label>
      <p className="fine-print">Edit the words before using them. This adds text to the existing direction, never submits a prompt. {remaining} characters available.</p><button className="button primary full" disabled={used||!text.trim()||text.length>remaining||!transferAllowed} onClick={use}>{used?'Added to direction':'Use in direction'}</button></>:<p className="muted">No words were recovered. There is no transcript to add.</p>}
      <details className="voice-detail"><summary>Timed transcript evidence</summary><p className="fine-print">Word confidence and acoustic labels are not identity verification.</p><div className="voice-words">{transcript.words.slice(0,40).map((w,i)=><div key={i}><span>{w.punctuatedWord??w.word}</span><code>{w.start.toFixed(2)}–{w.end.toFixed(2)} s · {Math.round(w.confidence*100)}%</code></div>)}</div></details>
    </section>}
    {phase==='uncertain'&&<div className="voice-section voice-caution"><strong>Do not repeat this take.</strong><p className="fine-print">{snapshot?.uncertainAt==='revoking'?'Consent revocation was not confirmed. Do not repeat it blindly. A transcription receipt check does not establish that revocation completed.':'Core may have admitted this recording or consumed provider resources. Cancelling or losing a response does not prove it stopped. A receipt check never resubmits transcription.'}</p>{snapshot?.providerDispatched&&snapshot.requestId&&<button className="button secondary full" disabled={!transferAllowed} onClick={()=>operate(s=>s.reconcile())}>Inspect original transcription receipt</button>}</div>}
    {phase==='complete-no-transcript'&&<div className="voice-section voice-caution">Core confirmed completion, but no private transcript was recovered. No text can be added; this UI will not invent a result or repeat the upload.</div>}
    {(phase==='permission-denied'||phase==='unavailable'||phase==='error')&&<p className="error">{phase==='permission-denied'?'Microphone access was denied. Check browser permissions before recording again.':phase==='unavailable'?'A secure browser microphone or PCM capture is unavailable.':'The local PCM recording could not be prepared. Discard it before trying again.'}</p>}
    {phase==='rejected'&&<p className="error">Core rejected this operation. It is not an approval to retry the same recording.</p>}
    {remoteAttempted&&snapshot&&<details className="voice-detail"><summary>Private transfer receipt</summary><dl>{snapshot.requestId&&<><dt>Request</dt><dd>{snapshot.requestId}</dd></>}{snapshot.consentId&&<><dt>Consent</dt><dd>{snapshot.consentId}</dd></>}{snapshot.consentExpiresAt&&<><dt>Expires</dt><dd>{snapshot.consentExpiresAt}</dd></>}{snapshot.operation&&<><dt>Core status</dt><dd>{snapshot.operation.status}</dd></>}</dl></details>}
    {remoteAttempted&&snapshot?.consentId&&!pending&&phase!=='revoked'&&<div className="voice-section"><button className="button secondary full" disabled={!transferAllowed||revocationAttempted} onClick={revoke}>Revoke this Core consent</button><p className="fine-print">Revocation does not erase earlier provider processing or text you chose to copy.</p></div>}
    {phase==='revoked'&&<p className="fine-print">Core confirmed consent revocation. Prior processing is not represented as erased.</p>}
    {phase!=='idle'&&!recording&&!pending&&<button className="text-button voice-discard" onClick={discard}>Discard local take</button>}
    {(closeWarning||discardWarning)&&<div className="voice-section voice-caution" role="alert" ref={warningRegion}><strong>Local cleanup only</strong><p>Closing or discarding removes this tab's recording and transcript. It does not undo an admitted Core request or previous provider processing.</p><label className="voice-check"><input type="checkbox" checked={remoteAck} onChange={e=>setRemoteAck(e.target.checked)}/><span>I understand remote work or consent may remain.</span></label><button className="button secondary full" disabled={!remoteAck} onClick={closeWarning?close:discard}>{closeWarning?(pending?'Cancel browser request and close':'Close and discard locally'):'Discard local recording'}</button><button className="text-button" onClick={()=>{setCloseWarning(false);setDiscardWarning(false);setRemoteAck(false);}}>Keep this note open</button></div>}
    {message&&<p role="status" className="voice-result">{message}</p>}
  </Modal>;
}
