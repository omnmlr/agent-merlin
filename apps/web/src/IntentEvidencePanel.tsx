import {useEffect,useRef,useState} from 'react';
import {ApiError} from './api';
import {Icon} from './icons';
import {evidenceError,evidenceScope,isMeasuredRequirement,sourceMatches} from './intent-evidence-client';
import type {ApprovedEvidence,CaptureTarget,CorrectionReceipt,EvidenceCapabilities,EvidenceCapture,EvidenceSource,IntentEvidenceClient,MeasuredCheck,MeasuredCheckResult,MeasuredPlan,VerificationReceipt} from './intent-evidence-client';
import type {LinkStatus,WorkspaceSnapshot} from './types';
import {asData,stringOf} from './types';

interface Props {client:IntentEvidenceClient;snapshot:WorkspaceSnapshot;cap:Extract<EvidenceCapabilities,{enabled:true}>;status:LinkStatus;visible:boolean;onClose:()=>void;refreshWorkspace:(projectId:string)=>Promise<void>}
const safeId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(v);
const display=(v:unknown)=>v===null?'None':typeof v==='string'?v:String(v);
const comparison={eq:'=',gte:'≥',lte:'≤'};
function SourceDetails({source}:{source:EvidenceSource}){return <details className="evidence-details"><summary>Exact static and browser pins</summary><dl className="managed-identifiers"><dt>Project</dt><dd>{source.project.id}</dd><dt>Project r</dt><dd>{source.project.revision}</dd><dt>Surface r</dt><dd>{source.pin.revision}</dd><dt>Manifest</dt><dd>{source.pin.sha256}</dd><dt>HTML</dt><dd>{source.htmlSha256}</dd><dt>Bundle</dt><dd>{source.candidate.artifact.sha256}</dd><dt>Turn</dt><dd>{stringOf(source.lineage.turnId)}</dd><dt>Publication</dt><dd>{source.publicationEventId}</dd></dl><p className="fine-print">The retained HTML, static manifest and independent browser-bundle digest identify different evidence.</p></details>}
function Checks({checks,measured=false}:{checks:(MeasuredCheck|MeasuredCheckResult)[];measured?:boolean}){
  if(!checks.length)return <p className="fine-print">No objective checks in this plan. Subjective preferences require a distinct owner review.</p>;
  return <div className="evidence-checks" role="list" aria-label={measured?'Observed checks':'Proposed checks'}>{checks.map((c,i)=>{const actual='actual' in c?c:undefined;return <article className={'evidence-check '+(actual?actual.passed?'check-pass':'check-fail':'')} role="listitem" key={c.objectId+':'+c.property+':'+i}><div><span className="tiny-label">{c.role==='preserve'?'Preserve':c.role==='guard'?'Guard':'Change'}</span>{actual&&<strong className={actual.passed?'good':'bad'}>{actual.passed?'Passed':'Failed'}</strong>}</div><strong>{c.objectId} · {c.property}</strong><div className="evidence-values"><span>Baseline <b>{display(c.baseline)}</b></span><span>Expected <b>{comparison[c.op]} {display(c.expected)}</b></span>{actual&&<span>Observed <b>{display(actual.actual)}</b></span>}</div></article>})}</div>;
}
function Plan({plan}:{plan:MeasuredPlan}){return <div className="evidence-plan"><h3>{plan.requirement.title}</h3><p className="fine-print">Original correction: <strong>{plan.text}</strong></p><Checks checks={plan.checks}/>{plan.preferences.length>0&&<div className="evidence-preferences"><span className="tiny-label">Human preferences</span>{plan.preferences.map((p,i)=><p key={i}>{p}</p>)}</div>}<details className="evidence-details"><summary>Exact plan hash</summary><code>{plan.planHash}</code></details></div>}

/** Contextual, scoped view. Measurements and approvals are distinct explicit
 * user operations; switching workspace never adopts a late private response. */
export function IntentEvidencePanel(props:Props){
 const {client,snapshot,cap,status,visible,onClose}=props,projectId=snapshot.project.id,current=evidenceScope(snapshot);
 const latest=useRef(props);latest.current=props;
 const alive=useRef(true),running=useRef<AbortController|null>(null);
 const [capture,setCapture]=useState<EvidenceCapture|null>(null),[correction,setCorrection]=useState<CorrectionReceipt|null>(null),[approved,setApproved]=useState<ApprovedEvidence|null>(null),[report,setReport]=useState<VerificationReceipt|null>(null);
 const [target,setTarget]=useState(''),[coordinate,setCoordinate]=useState(false),[x,setX]=useState(''),[y,setY]=useState('');
 const [draft,setDraft]=useState(''),[choice,setChoice]=useState(''),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[uncertain,setUncertain]=useState(false);
 const [captureId,setCaptureId]=useState(''),[requirementId,setRequirementId]=useState(''),[verificationId,setVerificationId]=useState('');
 const aliveScope=()=>alive.current&&latest.current.client===client&&latest.current.snapshot.project.id===projectId&&latest.current.snapshot.role==='owner'&&latest.current.status==='live';
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;running.current?.abort();running.current=null;};},[]);
 const active=visible&&status==='live'&&snapshot.role==='owner'&&!!current;
 const proposed=correction?.result.status==='proposed'?correction.result:null;
 const clarification=correction?.result.status==='clarification'?correction.result:null;
 const captureCurrent=!!capture&&sourceMatches(current,capture.source);
 const proposalCurrent=!!capture&&!!proposed&&sourceMatches(current,capture.source,proposed.projectRevision)&&snapshot.requirements.some(r=>r.id===proposed.plan.requirement.id&&r.status==='proposed'&&r.spec.planHash===proposed.plan.planHash);
 const approvedCurrent=!!approved&&snapshot.requirements.some(r=>r.id===approved.plan.requirement.id&&r.status==='approved'&&r.spec.planHash===approved.plan.planHash);
 const reportCurrent=!!report&&sourceMatches(current,report.source);
 const allowed=active&&!busy&&!uncertain;
 const summaries=snapshot.events.filter(e=>e.projectId===projectId&&e.source==='system');
 const previousCaptures=new Map<string,number>();for(const e of summaries)if(e.type==='intent.captureRecorded'&&safeId(e.payload.captureId)&&typeof e.payload.surfaceRevision==='number')previousCaptures.set(e.payload.captureId,e.payload.surfaceRevision);
 const previousReports=new Map<string,{requirementId:string;revision:number}>();for(const e of summaries)if(e.type==='intent.verificationRecorded'&&safeId(e.payload.verificationId)&&safeId(e.payload.requirementId)&&typeof e.payload.surfaceRevision==='number')previousReports.set(e.payload.verificationId,{requirementId:e.payload.requirementId,revision:e.payload.surfaceRevision});
 const plans=snapshot.requirements.filter(r=>isMeasuredRequirement(r)&&r.status==='approved');
 const currentTarget:CaptureTarget|null=coordinate?x.trim()!==''&&y.trim()!==''&&Number.isFinite(+x)&&Number.isFinite(+y)&&+x>=0&&+y>=0&&+x<cap.viewport.width&&+y<cap.viewport.height?{kind:'coordinate',x:+x,y:+y}:null:cap.semanticTargets.some(s=>s.semanticId===target)?{kind:'semantic',semanticId:target}:null;
 function reset(){setCapture(null);setCorrection(null);setApproved(null);setReport(null);setDraft('');setChoice('');setNotice('');setError('');}
 function transact(label:string,mutation:boolean,work:(signal:AbortSignal,ok:()=>boolean)=>Promise<void>,allowUncertain=false,clearUncertain=allowUncertain){
   if(!active||running.current||uncertain&&!allowUncertain||!aliveScope())return;
   const controller=new AbortController();running.current=controller;setBusy(label);setError('');setNotice('');
   const ok=()=>aliveScope()&&!controller.signal.aborted&&running.current===controller;
   void (async()=>{
     try{await work(controller.signal,ok);if(ok()&&clearUncertain)setUncertain(false);}
     catch(e){if(ok()){
       setError(evidenceError(e));
       if(mutation&&(!(e instanceof ApiError)||e.status>=500))setUncertain(true);
       if(e instanceof ApiError&&(e.status===401||e.status===403&&['forbidden','role_required'].includes(e.code??''))){reset();setError('Current owner authorization is unavailable. Private evidence is closed.');}
     }}finally{
       if(ok()){try{await latest.current.refreshWorkspace(projectId);}catch{if(ok())setError(previous=>previous||'Current workspace could not be refreshed. Inspect Core before another operation.');}}
       if(running.current===controller)running.current=null;if(aliveScope()&&!controller.signal.aborted)setBusy('');
     }
   })();
 }
 const take=()=>{
   if(!allowed||!currentTarget||!current)return;
   const intended=current,selected=currentTarget;
   transact('Measuring exact preview…',true,async(signal,ok)=>{const result=await client.capture(intended,selected,signal);if(ok()){reset();setCapture(result);setNotice('Object measured in isolated Chromium. No correction or approval has been submitted.');}});
 };
 const compile=()=>{if(!allowed||!captureCurrent||!capture||!draft.trim()||correction)return;
   const c=capture,input=draft;
   transact('Compiling captured correction…',true,async(signal,ok)=>{const r=await client.correct(c,input,signal);if(ok()){setCorrection(r);setChoice('');setNotice(r.result.status==='proposed'?'Exact proposal returned. Approval is a separate decision.':r.result.status==='clarification'?'Choose an exact alternative. Nothing is approved.':'Core did not compile a plan.');}});
 };
 const answer=()=>{if(!allowed||!captureCurrent||!capture||!correction||!clarification||!clarification.choices.some(c=>c.id===choice))return;
   const c=capture,r=correction,ch=choice;transact('Recording exact clarification…',true,async(signal,ok)=>{const next=await client.answer(c,r,ch,signal);if(ok()){setCorrection(next);setChoice('');setNotice(next.result.status==='proposed'?'Clarification recorded. Review the exact proposed plan.':'No approved measured plan.');}});
 };
 const approve=()=>{if(!allowed||!capture||!correction||!proposalCurrent)return;
   const c=capture,r=correction;transact('Approving reviewed plan…',true,async(signal,ok)=>{const a=await client.approve(c,r,signal);if(ok()){setApproved(a);setReport(null);setNotice('Exact requirement approved. No verification or managed action has run.');}});
 };
 const verify=()=>{if(!allowed||!approved||!approvedCurrent||!current)return;const a=approved,pin=current;
   transact('Measuring candidate independently…',true,async(signal,ok)=>{const r=await client.verify(pin,a,signal);if(ok()){setReport(r);setNotice('Core returned a private verification receipt.');}});
 };
 const decide=(decision:'approve'|'reject')=>{if(!allowed||!report||!reportCurrent||!approved||!approvedCurrent||report.report.status!=='needs_review')return;
   const r=report,a=approved;transact('Recording owner review and rechecking…',true,async(signal,ok)=>{const next=await client.review(r,a,decision,signal);if(ok()){setReport(next);setNotice('Core returned the fresh result for this exact owner decision.');}});
 };
 const restoreCapture=()=>{if(!captureId||!previousCaptures.has(captureId))return;const selected=captureId;
   transact('Loading private capture…',false,async(signal,ok)=>{const c=await client.getCapture(projectId,selected,signal),r=await client.getCorrection(c,signal);let a:ApprovedEvidence|null=null;const proposal=r?.result.status==='proposed'?r.result:null;if(proposal&&latest.current.snapshot.requirements.some(q=>q.id===proposal.plan.requirement.id&&q.status==='approved'))a=await client.getApproved(projectId,proposal.plan.requirement.id,signal);if(ok()){reset();setCapture(c);setCorrection(r);setApproved(a);setDraft(r?stringOf(r.correction.payload.text):'');setNotice('Retained private capture loaded. The original observation is historical if its source changed.');}},true);
 };
 const restorePlan=()=>{if(!plans.some(r=>r.id===requirementId))return;const selected=requirementId;
   transact('Loading approved authority…',false,async(signal,ok)=>{const a=await client.getApproved(projectId,selected,signal),r=await client.getCorrection(a.capture,signal);if(ok()){reset();setCapture(a.capture);setCorrection(r);setApproved(a);setNotice('Retained approved plan loaded. Verification still needs an explicit action.');}},true);
 };
 const restoreReport=()=>{const summary=previousReports.get(verificationId);if(!summary)return;const selected=verificationId;
   transact('Loading private result…',false,async(signal,ok)=>{const a=await client.getApproved(projectId,summary.requirementId,signal),r=await client.getVerification(projectId,selected,a,signal);if(ok()){reset();setCapture(a.capture);setApproved(a);setReport(r);setNotice('Retained report loaded, not a new measurement.');}},true);
 };
 if(!visible)return <aside hidden className="activity-panel evidence-panel" aria-label="Measured evidence"/>;
 return <aside className="activity-panel evidence-panel" aria-label="Measured evidence">
  <div className="panel-top"><h2>Evidence</h2><button className="icon-button" aria-label="Close measured evidence" onClick={onClose}><Icon name="close"/></button></div>
  <span className="tiny-label evidence-mode">Measured synthetic fixture · no inference</span>
  {current?<div className="evidence-current"><strong>Current preview · r{current.preview.pin.revision}</strong><span className="fine-print">Project r{current.project.revision} · registered {cap.viewport.width} × {cap.viewport.height} CSS px · isolated</span></div>:<p className="error">No current canonical preview is available.</p>}
  {busy&&<p className="evidence-progress" role="status">{busy}<span className="approval-pin"/></p>}
  {error&&<p className="error" role="alert">{error}</p>}{uncertain&&<p className="fine-print">A request may already be admitted. Load the retained original capture, authority or result from history instead of repeating it.</p>}
  {notice&&<p className="evidence-receipt" role="status">{notice}</p>}
  <details className="evidence-details evidence-history"><summary>Retained evidence and plans</summary>
    <div className="evidence-section"><label className="field"><span>Previous capture</span><select aria-label="Previous capture" value={captureId} onChange={e=>setCaptureId(e.target.value)} disabled={!!busy}><option value="">Choose measured capture</option>{[...previousCaptures].reverse().map(([id,rev])=><option key={id} value={id}>r{rev} · {id.slice(0,8)}</option>)}</select></label><button className="button secondary full" disabled={!active||!!busy||!previousCaptures.has(captureId)} onClick={restoreCapture}>Load retained capture</button>
    <label className="field"><span>Approved measured plan</span><select aria-label="Approved measured plan" value={requirementId} onChange={e=>setRequirementId(e.target.value)} disabled={!!busy}><option value="">Choose approved plan</option>{plans.map(r=><option key={r.id} value={r.id}>{r.title}</option>)}</select></label><button className="button secondary full" disabled={!active||!!busy||!plans.some(r=>r.id===requirementId)} onClick={restorePlan}>Load approved plan</button>
    <label className="field"><span>Previous verification</span><select aria-label="Previous verification" value={verificationId} onChange={e=>setVerificationId(e.target.value)} disabled={!!busy}><option value="">Choose retained report</option>{[...previousReports].reverse().map(([id,r])=><option key={id} value={id}>r{r.revision} · {id.slice(0,8)}</option>)}</select></label><button className="button secondary full" disabled={!active||!!busy||!previousReports.has(verificationId)} onClick={restoreReport}>Load retained report</button>
    <button className="text-button" disabled={!active||!!busy} onClick={()=>transact('Inspecting current workspace…',false,async()=>{await latest.current.refreshWorkspace(projectId);},true,false)}>Inspect current workspace</button></div>
  </details>
  {!capture?<section className="evidence-section" aria-label="Capture exact object"><h3>What should be measured?</h3><p className="fine-print">Select a registered object. Core measures its properties from the exact retained preview; this is not the generic canvas selection.</p>
    {!coordinate&&<label className="field"><span>Registered object</span><select aria-label="Registered evidence target" value={target} onChange={e=>setTarget(e.target.value)} disabled={!!busy}><option value="">Select object…</option>{cap.semanticTargets.map(t=><option key={t.semanticId} value={t.semanticId}>{t.semanticId} · {t.objectId}{t.protect.length?' (protected)':''}</option>)}</select></label>}
    <button type="button" className="text-button" onClick={()=>setCoordinate(v=>!v)} disabled={!!busy}>{coordinate?'Use registered object':'Use CSS viewport coordinate'}</button>
    {coordinate&&<div className="evidence-coordinate"><label className="field"><span>X (CSS pixels)</span><input aria-label="Evidence coordinate X" type="number" min="0" max={cap.viewport.width-1} value={x} onChange={e=>setX(e.target.value)}/></label><label className="field"><span>Y (CSS pixels)</span><input aria-label="Evidence coordinate Y" type="number" min="0" max={cap.viewport.height-1} value={y} onChange={e=>setY(e.target.value)}/></label></div>}
    <button className="button primary full" disabled={!allowed||!currentTarget} onClick={take}>Capture selected object</button>
  </section>:<section className="evidence-section" aria-label="Measured capture"><div className="evidence-row"><span className="tiny-label">Measured object · r{capture.source.pin.revision}</span><button className="text-button" disabled={!allowed} onClick={reset}>New capture</button></div><h3>{stringOf(capture.selection.properties.text,capture.selection.objectId)}</h3><span className="fine-print">{capture.selection.objectId} · captured project r{capture.source.project.revision}</span><div className="evidence-properties">{Object.entries(capture.selection.properties).filter(([k])=>['width','height','x','y','text','role','color','backgroundColor','borderRadius','visible','fontSize'].includes(k)).slice(0,9).map(([k,v])=><div key={k}><span>{k}</span><strong>{display(v)}</strong></div>)}</div>{capture.protected.length>0&&<p className="fine-print">Protected properties: {capture.protected.map(p=>p.objectId+'.'+p.property).join(', ')}.</p>}<SourceDetails source={capture.source}/>
    {!captureCurrent&&!correction&&!approved&&<p className="error">The captured source is no longer current. Take a new measurement before correcting it.</p>}
    {!correction&&!approved&&<><label className="field"><span>Correction ({draft.length}/140)</span><textarea aria-label="Measured correction" rows={3} maxLength={140} value={draft} onChange={e=>setDraft(e.target.value)} disabled={!!busy||!captureCurrent} placeholder="Set width to 160px"/></label><button className="button primary full" disabled={!allowed||!captureCurrent||!draft.trim()} onClick={compile}>Compile captured correction</button></>}
  </section>}
  {correction&&!approved&&<section className="evidence-section" aria-label="Compiled correction"><span className="tiny-label">Typed correction</span><p className="evidence-correction">{stringOf(correction.correction.payload.text)}</p>
    {clarification&&<><h3>Clarification needed</h3><p>{clarification.question}</p><div className="evidence-choices" role="group" aria-label="Clarification choices">{clarification.choices.map(c=><button className={'evidence-choice '+(choice===c.id?'selected':'')} type="button" aria-pressed={choice===c.id} key={c.id} onClick={()=>setChoice(c.id)} disabled={!allowed||!captureCurrent}>{c.label}</button>)}</div><button className="button primary full" disabled={!allowed||!captureCurrent||!choice} onClick={answer}>Confirm exact clarification</button></>}
    {correction.result.status==='rejected'&&<p className="error">No plan compiled: {correction.result.message}</p>}
    {proposed&&<><span className="tiny-label">Proposed · not approved</span><Plan plan={proposed.plan}/>{!proposalCurrent&&<p className="fine-print">The exact current proposal or its source needs rechecking. Approval is paused.</p>}<button className="button primary full" disabled={!allowed||!proposalCurrent} onClick={approve}>Approve exact requirement</button><p className="fine-print">This approves the checks, not a managed command or a successful result.</p></>}
  </section>}
  {approved&&<section className="evidence-section" aria-label="Approved measured plan"><span className="tiny-label">Owner-approved · not automatically verified</span><Plan plan={approved.plan}/><p className="fine-print">Baseline r{approved.capture.source.pin.revision}. Verify the independently measured current candidate r{current?.preview.pin.revision??'?'}. New publication does not run a check automatically.</p><button className="button primary full" disabled={!allowed||!approvedCurrent} onClick={verify}>Verify current preview</button></section>}
  {report&&<section className="evidence-section evidence-result" aria-label="Measured verification result"><span className="tiny-label">{reportCurrent?'Exact current candidate':'Historical candidate'} · r{report.source.pin.revision}</span><h3 className={report.report.status==='passed'?'good':report.report.status==='failed'?'bad':''}>{report.report.status==='passed'?'Passed':report.report.status==='failed'?'Failed':report.report.status==='needs_review'?'Owner review required':'Blocked · missing or invalid evidence'}</h3><SourceDetails source={report.source}/>
    {report.report.status==='blocked'?<p className="error">{report.report.message} ({report.report.code}). No success is established.</p>:<><Checks checks={report.report.checks} measured/>{report.report.status==='failed'&&<p className="fine-print">{report.report.reason==='human_rejection'?'The owner rejected the subjective result.':'At least one independently observed measurement failed.'}</p>}{report.report.status==='passed'&&<p className="fine-print">{report.report.human==='approved'?'Measured checks passed with an exact separate owner review.':'Objective checks passed on the pinned candidate; no human preference was required.'}</p>}</>}
    {report.report.status==='needs_review'&&<><div className="evidence-preferences"><span className="tiny-label">Preferences requiring human judgment</span>{report.report.preferences.map((p,i)=><p key={i}>{p}</p>)}</div><details className="evidence-details"><summary>Exact review ID</summary><code>{report.report.reviewId}</code></details><p className="fine-print">Inspect the actual current preview. A decision records a separate owner judgment and reruns the same exact objective checks. An owner decision cannot override failed measurements.</p><div className="managed-buttons"><button className="button primary" disabled={!allowed||!reportCurrent||!approvedCurrent} onClick={()=>decide('approve')}>Approve subjective review</button><button className="button secondary" disabled={!allowed||!reportCurrent||!approvedCurrent} onClick={()=>decide('reject')}>Reject subjective review</button></div></>}
  </section>}
 </aside>;
}
