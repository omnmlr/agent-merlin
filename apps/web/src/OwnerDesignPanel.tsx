import {useEffect,useRef,useState} from 'react';
import {Icon} from './icons';
import type {HttpWorkspace} from './api';
import type {Surface} from './types';
import {OWNER_DESIGN_OBJECT,readDesignSurface,sameDesignPin,validDesignText,validDesignDimension,validDesignInstruction,OwnerDesignError} from './owner-design-client';
import type {OwnerDesignClient,DesignCapability,DesignState,DesignDocument,ProposalAttempt,ProposalResponse,ApprovalAttempt,DesignReceipt,VerificationOutcome,DesignCheck,DesignResultCheck} from './owner-design-client';

/** Actual typed Core document only. Never decode or execute historical artifact HTML. */
export function StructuredDesignSurface({surface,selectable,selected,onSelect}:{surface:Surface;selectable:boolean;selected:boolean;onSelect:()=>void}){
 let parsed;try{parsed=readDesignSurface(surface,surface.projectId);}catch{return <div className="empty-surface"><p>Structured document unavailable.</p></div>;}
 const doc=parsed.document;
 return <section className="structured-design-surface" aria-label="Actual structured document"><div className="structured-design-label"><span>Structured document</span><span>r{surface.revision} · typed values</span></div><div className="structured-design-scroll"><div className="structured-design-document"><h2>{doc.heading}</h2><button type="button" data-owner-design-object={OWNER_DESIGN_OBJECT} aria-label={selectable?'Select primary button: '+doc.buttonText:doc.buttonText} disabled={!selectable} aria-pressed={selectable?selected:undefined} style={{width:doc.width,height:doc.height}} onClick={selectable?onSelect:undefined}>{doc.buttonText}</button></div></div></section>;
}
function Checks({checks,measured=false}:{checks:(DesignCheck|DesignResultCheck)[];measured?:boolean}){
 return <div className="owner-design-checks" role="list" aria-label={measured?'Independently measured checks':'Reviewed preservation checks'}>{checks.map((c,i)=>{const result='actual' in c?c:undefined;return <article className={'owner-design-check'+(result?result.passed?' good':' bad':'')} role="listitem" key={c.objectId+':'+c.property+':'+i}><div><strong>{c.objectId} · {c.property}</strong><span className="tiny-label">{result?result.passed?'Passed':'Failed':c.role}</span></div><code>Expected {String(c.expected)}{result?' · Observed '+String(result.actual):' · Baseline '+String(c.baseline)}</code></article>;})}</div>;
}
interface Props{client:OwnerDesignClient;workspace:HttpWorkspace;cap:Extract<DesignCapability,{enabled:true}>;visible:boolean;selected:boolean;onSelect:()=>void;onClose:()=>void;scopeValid:()=>boolean;refreshCapability:()=>Promise<DesignCapability>;refreshWorkspace:()=>Promise<void>;onBusy:(busy:boolean)=>void;}
const isDenied=(e:unknown)=>e instanceof OwnerDesignError&&[401,403,404].includes(e.status);
type PendingKind='create'|'proposal'|'approval'|null;
export function OwnerDesignPanel(props:Props){
 const {client,workspace,cap,visible,selected,onSelect,onClose}=props;
 const latest=useRef(props);latest.current=props;
 const active=useRef(true),running=useRef<AbortController|null>(null);
 const [heading,setHeading]=useState(''),[buttonText,setButtonText]=useState(''),[width,setWidth]=useState('148'),[height,setHeight]=useState('44'),[instruction,setInstruction]=useState('');
 const [attempt,setAttempt]=useState<ProposalAttempt|null>(null),[proposal,setProposal]=useState<ProposalResponse|null>(null),[approval,setApproval]=useState<ApprovalAttempt|null>(null),[receipt,setReceipt]=useState<DesignReceipt|null>(null),[outcome,setOutcome]=useState<VerificationOutcome|null>(null);
 const [reviewed,setReviewed]=useState(false),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[uncertain,setUncertain]=useState<PendingKind>(null);
 const [localAvailable,setLocalAvailable]=useState(false);
 const current=cap.design;
 useEffect(()=>{setLocalAvailable(false);if(!visible||!selected||!current)return;const c=new AbortController();void client.localAvailable(c.signal).then(v=>{if(!c.signal.aborted)setLocalAvailable(v);}).catch(()=>{});return()=>c.abort();},[client,visible,selected,current?.pin.artifact.sha256]);
 const alive=()=>active.current&&latest.current.client===client&&latest.current.scopeValid();
 useEffect(()=>{active.current=true;return()=>{active.current=false;running.current?.abort();running.current=null;latest.current.onBusy(false);};},[]);
 const permitted=visible&&alive()&&!busy&&!running.current;
 const proposed=proposal?.plan.status==='proposed'?proposal.plan.proposal:null;
 const currentProposal=!!proposed&&!!current&&sameDesignPin(current.pin,proposed.pin);
 const currentReceipt=!!receipt&&!!current&&sameDesignPin(current.pin,receipt.after);
 const reset=()=>{setAttempt(null);setProposal(null);setApproval(null);setReceipt(null);setOutcome(null);setReviewed(false);setInstruction('');setError('');setNotice('');setUncertain(null);};
 const transact=(label:string,mutation:PendingKind,work:(signal:AbortSignal,ok:()=>boolean,mark:()=>void)=>Promise<void>)=>{
   if(!permitted)return;
   const controller=new AbortController();running.current=controller;setBusy(label);latest.current.onBusy(true);setError('');setNotice('');
   const ok=()=>alive()&&!controller.signal.aborted&&running.current===controller;let dispatched=false,observed=false;
   const mark=()=>{dispatched=true;};
   void(async()=>{
     try{await work(controller.signal,ok,mark);observed=ok();}
     catch(e){if(ok()){
       if(isDenied(e)){reset();setError('Current owner authorization is unavailable. Private design controls are closed.');try{await latest.current.refreshCapability();}catch{/* no fallback */}}
       else {setError(e instanceof OwnerDesignError&&e.status===409?'Exact source or admission changed. Inspect current design before further action.':'The exact operation could not be confirmed. Inspect retained evidence; do not repeat.');if(mutation&&dispatched)setUncertain(mutation);else if(mutation==='proposal')setAttempt(null);else if(mutation==='approval')setApproval(null);}
     }}finally{if(running.current===controller){running.current=null;if(active.current){if(dispatched&&!observed&&!alive()&&mutation)setUncertain(mutation);setBusy('');latest.current.onBusy(false);}}}
   })();
 };
 async function refreshExact(){const c=await latest.current.refreshCapability();if(!c.enabled)throw new OwnerDesignError(403,'design_disabled');return c;}
 async function refreshPublic(){try{await latest.current.refreshWorkspace();await refreshExact();}catch{if(alive())setError('Receipt retained; current document refresh unavailable. Inspect current design before further action.');}}
 const create=()=>{
   if(!permitted||current||uncertain||!validDesignText(heading)||!validDesignText(buttonText)||!validDesignDimension(+width)||!validDesignDimension(+height))return;
   const document:DesignDocument={schema:'merlin.structured-design/v1',heading,buttonText,width:+width,height:+height};
   transact('Creating exact structured document…','create',async(signal,ok,mark)=>{
     const snap=await workspace.getProject(client.scope.projectId),c=await refreshExact();if(!ok())return;if(snap.role!=='owner'||c.design)throw new OwnerDesignError(409,'design_changed');
     mark();await client.create(crypto.randomUUID(),snap.project.revision,document,signal);if(!ok())return;setNotice('Core confirmed creation. Loading the canonical document.');setUncertain(null);await refreshPublic();
   });
 };
 const suggestLocal=()=>{
   if(!permitted||!selected||!current||uncertain||proposal||!localAvailable||!validDesignInstruction(instruction))return;
   const a={requestId:crypto.randomUUID(),state:current,instruction};
   transact('Generating a bounded offline draft…',null,async(signal,ok)=>{
     const c=await refreshExact();if(!ok())return;if(!c.design||!sameDesignPin(c.design.pin,a.state.pin))throw new OwnerDesignError(409,'stale_design');
     setLocalAvailable(false);
     const draft=await client.localSuggestion(a,signal);if(ok()){
       if(draft){setInstruction(draft);setNotice('Offline model draft only. Review and adjust the correction, then measure it separately. Nothing changed.');}
       else setNotice('The offline model could not confidently suggest one dimension. Write an exact correction.');
       setLocalAvailable(await client.localAvailable(signal));
     }
   });
 };
 const makeProposal=()=>{
   if(!permitted||!selected||!current||uncertain||proposal||!validDesignInstruction(instruction))return;
   const selectedState=current,text=instruction,requestId=crypto.randomUUID();
   const a={requestId,state:selectedState,instruction:text};setAttempt(a);
   transact('Independently measuring selected button…','proposal',async(signal,ok,mark)=>{
     const c=await refreshExact();if(!ok())return;if(!c.design||!sameDesignPin(c.design.pin,selectedState.pin))throw new OwnerDesignError(409,'stale_design');
     mark();const p=await client.propose(a,signal);if(ok()){setProposal(p);setReviewed(false);setUncertain(null);setNotice(p.plan.status==='proposed'?'Measured proposal ready for review. Nothing changed.':'No change was approved or applied.');}
   });
 };
 const inspectProposal=()=>{if(!attempt||uncertain!=='proposal')return;const a=attempt;transact('Looking up exact recorded proposal…',null,async(signal,ok)=>{const p=await client.lookupProposal(a,signal);if(ok()){if(!p){setNotice('No exact retained proposal was confirmed. This request has not been repeated.');return;}setProposal(p);setUncertain(null);setReviewed(false);setNotice('Historical proposal loaded. No new measurement or change was made.');}});};
 const approve=()=>{
   if(!permitted||!currentProposal||!reviewed||!proposal||proposal.plan.status!=='proposed'||approval||uncertain)return;
   const a:ApprovalAttempt={requestId:crypto.randomUUID(),review:{...proposal,plan:proposal.plan}};setApproval(a);
   transact('Recording exact owner approval…','approval',async(signal,ok,mark)=>{
     const c=await refreshExact();if(!ok())return;if(!c.design||!sameDesignPin(c.design.pin,a.review.plan.proposal.pin))throw new OwnerDesignError(409,'stale_design');
     mark();const r=await client.approve(a,signal);if(ok()){setReceipt(r);setUncertain(null);setOutcome(null);setNotice('Core confirmed the exact applied edit. Verification has not run.');await refreshPublic();}
   });
 };
 const inspectReceipt=()=>{if(!approval||uncertain!=='approval')return;const a=approval;transact('Looking up original approval receipt…',null,async(signal,ok)=>{const r=await client.lookupReceipt(a,signal);if(ok()){if(!r){setNotice('Exact applied receipt is unknown. No mutation was repeated.');return;}setReceipt(r);setUncertain(null);setOutcome(null);setNotice('Retained applied receipt loaded. Verification is separate.');await refreshPublic();}});};
 const verify=()=>{if(!permitted||!approval||!receipt||!currentReceipt||uncertain)return;const a=approval,r=receipt;transact('Remeasuring exact applied candidate…',null,async(signal,ok)=>{const c=await refreshExact();if(!ok())return;if(!c.design||!sameDesignPin(c.design.pin,r.after)){setOutcome({status:'blocked',reason:'historical_receipt_not_current_candidate'});return;}const result=await client.verify(a,r,signal);if(ok()){setOutcome(result);setNotice('Core returned independent evidence for this exact candidate.');}});};
 const inspectCurrent=()=>transact('Inspecting current document…',null,async(_signal,ok)=>{await latest.current.refreshWorkspace();const c=await refreshExact();if(!ok())return;if(uncertain==='create'&&c.design){setUncertain(null);setNotice('Current typed document loaded; the original creation receipt remains unconfirmed.');}else setNotice('Current design read from Core. No mutation was repeated.');});
 if(!visible)return <aside className="activity-panel owner-design-panel" aria-label="Owner design" hidden/>;
 return <aside className="activity-panel owner-design-panel" aria-label="Owner design"><div className="panel-top"><h2>Design</h2><button className="icon-button" aria-label="Close owner design" onClick={onClose}><Icon name="close"/></button></div>
  <span className="tiny-label">Private staging · structured design</span>
  {busy&&<p role="status" className="voice-pending"><span className="voice-pending-dot"/>{busy}</p>}{error&&<p role="alert" className="error">{error}</p>}{notice&&<p className="voice-result" role="status">{notice}</p>}
  {!current?<section className="owner-design-section" aria-label="Create structured design"><h3>Create a document</h3><label className="field"><span>Heading</span><input aria-label="Design heading" value={heading} maxLength={80} onChange={e=>setHeading(e.target.value)} disabled={!!busy||!!uncertain}/></label><label className="field"><span>Primary button text</span><input aria-label="Design button text" value={buttonText} maxLength={80} onChange={e=>setButtonText(e.target.value)} disabled={!!busy||!!uncertain}/></label><div className="owner-design-dimensions"><label className="field"><span>Width (px)</span><input type="number" min="16" max="1024" aria-label="Design width" disabled={!!busy||!!uncertain} value={width} onChange={e=>setWidth(e.target.value)}/></label><label className="field"><span>Height (px)</span><input type="number" min="16" max="1024" aria-label="Design height" disabled={!!busy||!!uncertain} value={height} onChange={e=>setHeight(e.target.value)}/></label></div><button className="button primary full" disabled={!permitted||!!uncertain||!validDesignText(heading)||!validDesignText(buttonText)||!validDesignDimension(+width)||!validDesignDimension(+height)} onClick={create}>Create structured document</button></section>
  :<section className="owner-design-section" aria-label="Current structured design"><div className="owner-design-row"><strong>Current document · r{current.pin.surfaceRevision}</strong><span className="tiny-label">Project r{current.project.revision}</span></div><span className="fine-print">Typed values · {current.document.width} × {current.document.height} CSS px</span>{!selected&&!proposal&&!uncertain&&<button className="button secondary full" onClick={onSelect}>Select primary button</button>}
   {selected&&!proposal&&!uncertain&&<><div className="owner-design-selection"><Icon name="pointer" size={15}/> Primary button · {current.pin.objectId} · r{current.pin.surfaceRevision}</div><label className="field"><span>Exact correction</span><textarea aria-label="Design correction" value={instruction} rows={3} maxLength={400} onChange={e=>setInstruction(e.target.value)} placeholder="Set width to 180px and keep height" disabled={!!busy}/></label><button className="button primary full" disabled={!permitted||!validDesignInstruction(instruction)} onClick={makeProposal}>Measure and propose</button>{localAvailable&&<button className="button secondary full" disabled={!permitted||!validDesignInstruction(instruction)} onClick={suggestLocal}>Draft with offline model</button>}</>}
  </section>}
  {uncertain==='create'&&<p className="fine-print">Creation receipt unavailable. Inspect only; do not create a second document.</p>}
  {uncertain==='proposal'&&<button className="button secondary full" disabled={!permitted} onClick={inspectProposal}>Inspect original proposal</button>}
  {uncertain==='approval'&&<button className="button secondary full" disabled={!permitted} onClick={inspectReceipt}>Inspect original approval receipt</button>}
  {proposal&&<section className="owner-design-section" aria-label="Measured design selection"><span className="tiny-label">Measured selection · r{proposal.selection.surfaceRevision}</span><strong>{proposal.selection.objectId}</strong><code>{String(proposal.selection.properties.width)} × {String(proposal.selection.properties.height)} CSS px</code><p className="fine-print">Owner correction: {attempt?.instruction}</p>
    {proposal.plan.status==='clarification'&&<><h3>Clarification needed</h3><p>{proposal.plan.question}</p>{proposal.plan.choices.map((label,i)=><p key={i} className="fine-print">{label}</p>)}<button className="button secondary full" disabled={!permitted} onClick={()=>{setProposal(null);setAttempt(null);setReviewed(false);}}>Write a new explicit correction</button></>}
    {proposal.plan.status==='rejected'&&<><p className="error">No bounded plan: {proposal.plan.code}</p><button className="button secondary full" disabled={!permitted} onClick={()=>{setProposal(null);setAttempt(null);setReviewed(false);}}>Write a new explicit correction</button></>}
    {proposed&&<><div className="owner-design-change"><span className="tiny-label">Proposed single edit</span><strong>{proposed.change.property}: {proposed.change.before}px → {proposed.change.after}px</strong></div><Checks checks={proposed.preserves}/><details className="voice-detail"><summary>Exact review binding</summary><dl><dt>Proposal digest</dt><dd><code>{proposed.proposalDigest}</code></dd><dt>Selection digest</dt><dd><code>{proposed.selectionDigest}</code></dd><dt>Baseline bundle</dt><dd><code>{proposed.pin.artifact.sha256}</code></dd></dl></details>
      {!approval&&!receipt&&<>{!currentProposal&&<p className="error">The source changed. This proposal is historical and cannot be applied.</p>}<label className="voice-check"><input type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)} disabled={!permitted||!currentProposal}/><span>I reviewed this exact dimension change and retained checks.</span></label><button className="button primary full" disabled={!permitted||!reviewed||!currentProposal||!!uncertain} onClick={approve}>Approve exact dimension edit</button><button className="text-button" disabled={!permitted||!!uncertain} onClick={reset}>Discard proposal</button></>}
    </>}
  </section>}
  {receipt&&<section className="owner-design-section" aria-label="Applied design receipt"><span className="tiny-label">Applied receipt · not automatically verified</span><strong>Revision {receipt.before.surfaceRevision} → {receipt.after.surfaceRevision}</strong><p className="fine-print">{currentReceipt?'Current exact candidate':'Historical candidate'} · {receipt.change.property} {receipt.change.after}px</p><details className="voice-detail"><summary>Exact receipt pins</summary><dl><dt>Request</dt><dd>{receipt.requestId}</dd><dt>Review digest</dt><dd><code>{receipt.reviewDigest}</code></dd><dt>After bundle</dt><dd><code>{receipt.after.artifact.sha256}</code></dd></dl></details><button className="button primary full" disabled={!permitted||!currentReceipt||!!uncertain} onClick={verify}>Verify current design independently</button></section>}
  {outcome&&<section className="owner-design-section" aria-label="Independent design result"><h3 className={outcome.status==='verified'?'good':outcome.status==='failed'?'bad':''}>{outcome.status==='verified'?'Verified':outcome.status==='failed'?'Failed':outcome.status==='blocked'?'Blocked':'Uncertain'}</h3>{'checks' in outcome?<><p className="fine-print">Independent sandbox measurements · r{outcome.receipt.after.surfaceRevision}{currentReceipt?' · current':' · historical'}</p><Checks checks={outcome.checks} measured/></>:<p className="fine-print">{outcome.reason}. No success from missing evidence.</p>}</section>}
  {receipt&&!uncertain&&<button className="text-button" disabled={!permitted} onClick={reset}>Start a new explicit review</button>}
  <button className="text-button" disabled={!permitted} onClick={inspectCurrent}>Inspect current design</button>
 </aside>;
}
