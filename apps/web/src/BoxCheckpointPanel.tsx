import {useEffect,useRef,useState} from 'react';
import {BoxCheckpointClient,type Candidate,type Checkpoint} from './box-checkpoint-client';
import {Icon} from './icons';
import './box-checkpoint.css';

export function BoxCheckpointPanel({client,mode,onClose,valid}:{client:BoxCheckpointClient;mode:'fixture'|'live';onClose:()=>void;valid:()=>boolean}){
  const [items,setItems]=useState<Checkpoint[]>([]),[candidate,setCandidate]=useState<Candidate|null>(null),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[message,setMessage]=useState('');
  const current=useRef(new AbortController()),inFlight=useRef(false),validRef=useRef(valid);validRef.current=valid;
  useEffect(()=>{
    current.current=new AbortController();const signal=current.current.signal;
    void client.list(mode,signal).then(v=>{if(!signal.aborted&&validRef.current())setItems(v);}).catch(()=>{if(!signal.aborted&&validRef.current())setError('Checkpoint list unavailable.');});
    return()=>current.current.abort();
  },[client,mode]);
  async function run(task:(signal:AbortSignal,isCurrent:()=>boolean)=>Promise<void>){
    if(inFlight.current||!validRef.current())return;
    const signal=current.current.signal,isCurrent=()=>!signal.aborted&&validRef.current();
    if(!isCurrent())return;
    inFlight.current=true;setBusy(true);setError('');setMessage('');
    try{await task(signal,isCurrent);}
    catch(e){if(isCurrent())setError(e instanceof Error?e.message:'Checkpoint request failed.');}
    finally{if(isCurrent()){setBusy(false);inFlight.current=false;}}
  }
  const refresh=async(signal:AbortSignal,isCurrent:()=>boolean)=>{const v=await client.list(mode,signal);if(isCurrent())setItems(v);};
  const prepare=()=>void run(async(signal,isCurrent)=>{const v=await client.prepare(signal);if(isCurrent())setCandidate(v);});
  const approve=()=>void run(async(signal,isCurrent)=>{
    if(!candidate)return;
    const result=await client.approve(candidate,mode,signal);
    if(!isCurrent())return;
    // Approval and archive are deliberately separate, explicit actions. An
    // interrupted approval never triggers an asynchronous upload.
    setCandidate(null);setMessage(result.status==='archived'?'Already archived.':result.status==='uncertain'?'Existing archive needs reconciliation.':'Checkpoint approved.');await refresh(signal,isCurrent);
  });
  const archive=(c:Checkpoint)=>void run(async(signal,isCurrent)=>{
    try{const out=await client.archive(c,signal);if(isCurrent())setMessage(out.mode==='live'?'Saved to Box. Ready to verify recovery.':'Saved in local archive rehearsal.');}
    finally{if(isCurrent())await refresh(signal,isCurrent);}
  });
  const retrieve=(c:Checkpoint)=>void run(async(signal,isCurrent)=>{
    const bytes=await client.retrieve(c,signal);if(!isCurrent())return;
    // Recovery is an inert JSON download, never executed or imported into Core.
    const url=URL.createObjectURL(new Blob([bytes],{type:'application/json'})),link=document.createElement('a');
    link.href=url;link.download=c.filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    setMessage(c.mode==='live'?'Recovered from Box. SHA-256 matched.':'Local rehearsal recovery matched.');
  });
  return <aside className="activity-panel box-checkpoint-panel" aria-label="Project checkpoints">
    <div className="panel-top"><h2>{mode==='live'?'Box checkpoints':'Checkpoint rehearsal'}</h2><button className="icon-button" aria-label="Close checkpoints" onClick={onClose}><Icon name="close"/></button></div>
    <p className="muted">Save approved project directions and artifact fingerprints. Recover the exact same file later.</p>
    {message&&<p className="box-checkpoint-result" role="status">{message}</p>}
    {error&&<p role="alert" className="box-checkpoint-error">{error}</p>}
    <button type="button" className="button primary full" disabled={busy} onClick={prepare}>{candidate?'Refresh preview':'Prepare checkpoint'}</button>
    {candidate&&<section className="box-checkpoint-review" aria-label="Review exact checkpoint"><h3>{candidate.filename}</h3><small>{candidate.size} bytes · project revision {candidate.revision}</small><pre>{candidate.content}</pre><button type="button" className="button secondary full" disabled={busy} onClick={approve}>Approve this file for archive</button><button type="button" className="text-button" disabled={busy} onClick={()=>setCandidate(null)}>Cancel</button></section>}
    <div className="box-checkpoint-list">{items.map(c=><article className="requirement-card" key={c.artifactId}><strong>{c.filename}</strong><span>{c.size} bytes · {c.status==='archived'?'Archived':c.status==='uncertain'?'Check archive status with operator':'Ready to archive'}</span>
    {c.status==='approved'&&<button type="button" className="button secondary" disabled={busy} onClick={()=>archive(c)}>{mode==='live'?'Save to Box':'Run local archive'}</button>}
    {c.status==='archived'&&<button type="button" className="button secondary" disabled={busy} onClick={()=>retrieve(c)}>Recover and verify</button>}</article>)}</div>
    <button type="button" className="text-button" disabled={busy} onClick={()=>void run(refresh)}>Refresh checkpoints</button>
  </aside>;
}
