import {useEffect,useRef,useState} from 'react';
import {ReplySession} from '@merlin/voice-runtime';
import type {ReplySnapshot,ReplyPhase} from '@merlin/voice-runtime';
import type {HttpWorkspace} from './api';
import {Modal} from './Modal';
import {Presence} from './Presence';
import {Icon} from './icons';
import {replyPresentation} from './presence';
import type {VoicePresentation} from './presence';
import {sameReplyAuthority,sameReplyScope} from './reply-capability';
import type {ReplyCapability} from './reply-capability';

interface Props {client:HttpWorkspace;capability:ReplyCapability;owner:boolean;online:boolean;scopeValid:()=>boolean;onClose:()=>void;onBack:()=>void;onPresence:(state:VoicePresentation|null)=>void}
const pending=new Set<ReplyPhase>(['registering','granting','speaking','reconciling','revoking']);
const MAX_AUTH_AGE=9000;
const states:Record<ReplyPhase,string>={idle:'Review a reply',preparing:'Preparing exact review',review:'Review exact text',approved:'Approved locally',registering:'Registering approved text',granting:'Granting exact consent',speaking:'Processing local fixture','audio-ready':'Fixture audio ready',playing:'Playing fixture audio',rejected:'Core rejected the reply',uncertain:'Outcome uncertain',reconciling:'Checking original receipt','complete-no-audio':'Completed · audio unavailable',revoking:'Revoking exact consent',revoked:'Consent revoked','revoke-unknown':'Revocation uncertain',expired:'Consent expired',cancelled:'Reply cancelled','scope-lost':'Current owner authority unavailable',disposed:'Local reply closed'};

/** Owner-authored local pilot, not a generated assistant response. Private
 * reply text/receipts never enter shared activity, storage or analytics. */
export function ReplyPanel(props:Props){
 const {client,capability,onClose,onBack,onPresence}=props,projectId=capability.scope.projectId,mode=capability.mode,fixture=mode==='fixture';
 const latest=useRef(props);latest.current=props;
 const session=useRef<ReplySession|null>(null),live=useRef(false),fresh=useRef<{cap:ReplyCapability;at:number}|null>(null);
 const refreshRef=useRef<(()=>Promise<ReplyCapability|null>)|null>(null),operation=useRef(false);
 const [cap,setCap]=useState<ReplyCapability|null>(null),[snapshot,setSnapshot]=useState<ReplySnapshot|null>(null);
 const [text,setText]=useState(''),[editing,setEditing]=useState(true),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[attempted,setAttempted]=useState(false),[closeWarning,setCloseWarning]=useState(false),[notice,setNotice]=useState('');
 const phase=snapshot?.phase??'idle',draft=snapshot?.draft,characters=[...text].length;
 const valid=()=>live.current&&latest.current.client===client&&latest.current.owner&&latest.current.online&&latest.current.scopeValid()&&sameReplyAuthority(latest.current.capability,capability);
 const current=()=>{const x=fresh.current;return valid()&&x&&Date.now()-x.at<=MAX_AUTH_AGE?x.cap:null;};
 useEffect(()=>{
   live.current=true;fresh.current=null;let ended=false,request:Promise<ReplyCapability|null>|null=null;
   const controller=new AbortController(),host=client.replyHost(projectId);
   const reply=new ReplySession({host,scope:capability.scope,mode,limits:capability.limits,isCurrentOwner:(scope,mode)=>{
      const c=current();return !!c&&mode===c.mode&&sameReplyScope(scope,c.scope);
    },onState:value=>{if(!ended&&live.current)setSnapshot(value);}});session.current=reply;setSnapshot(reply.snapshot());
   const deny=()=>{fresh.current=null;setCap(null);setText('');setEditing(true);setConfirmed(false);reply.refreshAuthority();setNotice('Current exact reply authority is unavailable. No further action was authorized.');};
   const refresh=()=>{
     if(ended)return Promise.resolve(null);
     if(request)return request;
     request=Promise.resolve().then(async()=>{
       try{
         if(!valid()||reply.snapshot().phase==='scope-lost'){if(!ended)deny();return null;}
         const next=await client.replyCapability(projectId,controller.signal);
         if(ended)return null;
         if(!valid()||reply.snapshot().phase==='scope-lost'||!sameReplyAuthority(capability,next)){deny();return null;}
         fresh.current={cap:next,at:Date.now()};setCap(next);return next;
       }catch{if(!ended)deny();return null;}
       finally{request=null;}
     });return request;
   };
   refreshRef.current=refresh;void refresh();const timer=setInterval(()=>void refresh(),3500);
   return()=>{ended=true;live.current=false;fresh.current=null;clearInterval(timer);controller.abort();refreshRef.current=null;reply.dispose();if(session.current===reply)session.current=null;};
 },[client,projectId,capability]);
 useEffect(()=>{if(!props.owner||!props.online||!props.scopeValid()){fresh.current=null;session.current?.refreshAuthority();setCap(null);setText('');setEditing(true);setConfirmed(false);}},[props.owner,props.online,props.scopeValid]);
 useEffect(()=>{onPresence({phase,mode,kind:'reply'});},[phase,onPresence,mode]);
 const blocked=busy||pending.has(phase)||!cap||!snapshot||!current();
 const canReview=!blocked&&cap?.submitAvailable&&editing&&!attempted&&!!text.trim()&&characters<=cap.maxSubmitChars;
 const canConfirm=!blocked&&cap?.submitAvailable&&!editing&&phase==='review'&&!!draft&&draft.characters<=cap.maxSubmitChars&&confirmed;
 const canSubmit=!blocked&&cap?.submitAvailable&&!editing&&phase==='approved'&&!!draft&&draft.characters<=cap.maxSubmitChars&&!attempted;
 const perform=async(action:(s:ReplySession,c:ReplyCapability)=>void|Promise<void>,refresh=false)=>{
   const s=session.current;if(operation.current||!s||!valid())return;
   operation.current=true;setBusy(true);setNotice('');
   try{const c=refresh?await refreshRef.current?.():current();if(!c||session.current!==s||!valid())return;await action(s,c);}
   catch{if(valid())setNotice('This exact reply operation was not confirmed. Inspect its displayed state; no automatic retry.');}
   finally{operation.current=false;if(live.current)setBusy(false);}
 };
 const review=()=>{if(!canReview)return;const value=text;void perform(async(s,c)=>{if(!c.submitAvailable||[...value].length>c.maxSubmitChars)return;await s.review(value);if(valid()){setEditing(false);setConfirmed(false);}});};
 const confirm=()=>{if(!canConfirm||!draft)return;const d=draft;void perform((s,c)=>{if(!c.submitAvailable||d.characters>c.maxSubmitChars)return;s.confirm({...c.scope,replyId:d.replyId,revision:d.revision,text:d.text,sha256:d.sha256,mode,purpose:'buffered-speech-reply',approvedExactText:true,sendForSynthesis:true});});};
 const submit=()=>{if(!canSubmit||!draft)return;const d=draft;void perform(async(s,c)=>{if(!c.submitAvailable||d.characters>c.maxSubmitChars){setNotice('The current new-reply budget no longer covers this exact text. Nothing was submitted.');return;}setAttempted(true);await s.submit();},true);};
 const play=()=>{const s=session.current;if(!s||blocked||phase!=='audio-ready'||!current())return;
   // Preserve the native user activation: no network or async yield before play.
   void s.play().catch(()=>{if(valid())setNotice('Local audio could not be played. No speech was retried.');});
 };
 const stop=()=>session.current?.stopPlayback();
 const reconcile=()=>{if(!snapshot?.requestId||!snapshot.providerDispatched||blocked)return;void perform(s=>s.reconcile(),true);};
 const revoke=()=>{if(!snapshot?.consentId||blocked||snapshot.revocation!=='none')return;void perform(s=>s.revoke(),true);};
 const cancel=()=>{session.current?.cancel();setNotice('Local operation cancelled. Any admitted remote work is not undone.');};
 const close=()=>{if(phase==='playing')stop();if(attempted){setCloseWarning(true);return;}onClose();};
 const presentation=replyPresentation(phase,mode),canReconcile=!!snapshot?.requestId&&snapshot.providerDispatched&&['uncertain','revoke-unknown','complete-no-audio'].includes(phase);
 const canRevoke=!!snapshot?.consentId&&snapshot.revocation==='none'&&!pending.has(phase)&&phase!=='scope-lost';
 return <Modal title="Speech reply" onClose={close} className="voice-modal reply-modal">
   <div className="voice-hero voice-hero-compact"><Presence state={presentation}/><div className="voice-current" role="status"><strong>{!fixture&&phase==='speaking'?'Synthesizing reviewed text':!fixture&&phase==='audio-ready'?'Approved speech ready':!fixture&&phase==='playing'?'Playing approved speech':states[phase]}</strong><span className={'voice-mode '+(fixture?'local':'remote')}><i/>{fixture?'Local synthetic fixture · silence only':'Deepgram via Core · reviewed text only'}</span></div></div>
   {!cap&&<p className="fine-print">{phase==='scope-lost'?'Exact current owner authority was lost. Local private audio and approval state have been cleared.':'Checking the exact authorized reply capability.'}</p>}
   {cap&&phase==='idle'&&<p className="fine-print">{fixture?'Review text you authored. This fixture returns a 100 ms silent recording, not generated speech.':'Review text you authored. Explicit synthesis sends only that text to the configured Deepgram connector; it may consume credits. This is not a live call or an agent-generated response.'}</p>}
   {cap&&editing&&!attempted&&['idle','preparing','review','approved'].includes(phase)&&<section className="voice-section" aria-label="Author reply"><label className="field"><span>Owner-authored reply</span><textarea aria-label="Owner-authored reply" rows={4} value={text} maxLength={2000} disabled={blocked||!cap.submitAvailable} onChange={e=>{setText(e.target.value);setConfirmed(false);}} placeholder="Write exact words to review"/></label><p className="fine-print">{characters}/{cap.maxSubmitChars} characters currently available</p><button className="button primary full" disabled={!canReview} onClick={review}>Review exact reply</button></section>}
   {cap&&!editing&&draft&&<section className="voice-section" aria-label="Exact reviewed reply"><div className="voice-section-top"><h3>Exact text</h3><span>{draft.characters} characters</span></div><pre className="reply-reviewed-text">{draft.text}</pre><details className="voice-detail"><summary>Exact private review</summary><dl><dt>Reply</dt><dd>{draft.replyId} · r{draft.revision}</dd><dt>SHA-256</dt><dd><code>{draft.sha256}</code></dd><dt>Purpose</dt><dd>{fixture?'Buffered fixture synthesis':'Buffered Deepgram synthesis'}</dd></dl></details>
     {!attempted&&['review','approved'].includes(phase)&&<button className="text-button" disabled={blocked} onClick={()=>{setText(draft.text);setEditing(true);setConfirmed(false);}}>Edit before approval</button>}
     {!attempted&&phase==='review'&&<><label className="voice-check"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={blocked||!cap.submitAvailable}/><span>{fixture?'I authored and reviewed this exact text and consent to send it for local synthetic synthesis.':'I authored and reviewed this exact text and consent to send it to Deepgram for speech synthesis.'}</span></label><button className="button secondary full" disabled={!canConfirm} onClick={confirm}>Confirm reviewed reply</button><p className="fine-print">Confirmation stays local. Nothing is sent yet.</p></>}
     {!attempted&&phase==='approved'&&<><p className="fine-print">Exact text approved locally. Submit is a separate action.</p><button className="button primary full" disabled={!canSubmit} onClick={submit}>{fixture?'Synthesize fixture reply':'Synthesize approved speech'}</button></>}
   </section>}
   {cap&&!cap.submitAvailable&&!attempted&&<p className="fine-print">Current synthesis budget is unavailable. No new reply can be sent.</p>}
   {pending.has(phase)&&<section className="voice-section"><p className="voice-pending"><span className="voice-pending-dot"/>{states[phase]}…</p>{phase!=='revoking'&&<button className="button secondary full" onClick={cancel}>Cancel local operation</button>}</section>}
   {snapshot?.audio&&['audio-ready','playing'].includes(phase)&&<section className="voice-section" aria-label={fixture?'Validated fixture audio':'Validated approved speech'}><div className="voice-section-top"><h3>{fixture?'Validated local audio':'Validated buffered speech'}</h3><span>{snapshot.audio.durationMs} ms · {snapshot.audio.byteLength} B</span></div><p className="fine-print">{fixture?'Actual validated silent PCM WAV. Playback is explicit; there is no spoken reply.':'Validated buffered PCM WAV returned by the scoped Core. Play only when ready; nothing plays automatically.'}</p>{phase==='playing'?<button className="button secondary full" onClick={stop}><Icon name="stop" size={16}/> Stop playback</button>:<button className="button primary full" disabled={blocked} onClick={play}><Icon name="play" size={16}/> {fixture?'Play fixture audio':'Play approved speech'}</button>}</section>}
   {['uncertain','revoke-unknown'].includes(phase)&&<section className="voice-section voice-caution"><strong>Do not repeat this reply.</strong><p className="fine-print">Core may already have admitted work. Inspect the original receipt only. Missing private audio cannot be replayed.</p></section>}
   {phase==='complete-no-audio'&&<p className="voice-caution">Core confirmed the operation, but private audio is unavailable. No new synthesis is performed.</p>}
   {canReconcile&&<button className="button secondary full" disabled={blocked} onClick={reconcile}>Inspect original reply receipt</button>}
   {canRevoke&&<button className="button secondary full" disabled={blocked} onClick={revoke}>Revoke exact reply consent</button>}
   {phase==='revoked'&&<p className="fine-print">Core confirmed revocation. Prior processing is not erased.</p>}
   {attempted&&snapshot&&<details className="voice-detail"><summary>Private reply receipt</summary><dl>{snapshot.requestId&&<><dt>Request</dt><dd>{snapshot.requestId}</dd></>}{snapshot.consentId&&<><dt>Consent</dt><dd>{snapshot.consentId}</dd></>}{snapshot.audio&&<><dt>Audio SHA-256</dt><dd>{snapshot.audio.sha256}</dd></>}{snapshot.operation&&<><dt>Receipt status</dt><dd>{snapshot.operation.status}</dd></>}</dl></details>}
   {!attempted&&<button className="text-button voice-discard" disabled={busy||pending.has(phase)} onClick={onBack}>Back to voice recording</button>}
   {closeWarning&&<section className="voice-section voice-caution" role="alert"><strong>Local cleanup only</strong><p className="fine-print">Closing discards this tab's private text and audio; it does not revoke consent or undo admitted work. Inspect or revoke first if needed.</p><div className="voice-buttons"><button className="button secondary" onClick={()=>setCloseWarning(false)}>Keep reply open</button><button className="button primary" onClick={onClose}>Close local reply</button></div></section>}
   {notice&&<p className="voice-result" role="status">{notice}</p>}
 </Modal>;
}
