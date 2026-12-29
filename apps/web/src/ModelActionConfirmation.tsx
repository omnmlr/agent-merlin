import {useEffect,useRef,useState} from 'react';
import type {ModelClient,ModelActionProposal,ModelActionReceipt} from './model-client.ts';

/** A model proposal is inert. This visible owner choice calls the one-use
 * confirmation endpoint; the parent renders a highlight only after matching
 * the receipt against the current private focus. */
export function ModelActionConfirmation({client,proposal,onConfirmed,onDismiss,valid=()=>true}:{client:ModelClient;proposal:ModelActionProposal;onConfirmed:(receipt:ModelActionReceipt)=>void;onDismiss:()=>void;valid?:()=>boolean}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[expired,setExpired]=useState(()=>proposal.expiresAt<=Date.now());
  const pending=useRef<AbortController|null>(null),current=useRef({onConfirmed,onDismiss,valid});current.current={onConfirmed,onDismiss,valid};
  useEffect(()=>{
    setExpired(proposal.expiresAt<=Date.now());setError('');setBusy(false);
    const timer=setTimeout(()=>setExpired(true),Math.max(0,proposal.expiresAt-Date.now()));
    return()=>{clearTimeout(timer);pending.current?.abort();pending.current=null;};
  },[client,proposal.id,proposal.expiresAt]);
  const confirm=async()=>{
    if(pending.current||expired||Date.now()>=proposal.expiresAt||!current.current.valid())return;
    const controller=new AbortController();pending.current=controller;setBusy(true);setError('');
    try{
      const receipt=await client.confirmAction(proposal.id,controller.signal);
      if(!controller.signal.aborted&&current.current.valid()){current.current.onConfirmed(receipt);current.current.onDismiss();}
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Could not highlight this object.');}
    finally{if(pending.current===controller){pending.current=null;if(!controller.signal.aborted)setBusy(false);}}
  };
  return <section aria-label="Suggested preview action" style={{display:'grid',gap:8,marginTop:8,padding:10,border:'1px solid rgba(132,161,194,.28)',borderRadius:12}}>
    <span className="tiny-label">Suggested action</span>
    <strong>Highlight {proposal.label}</strong>
    {expired?<small className="muted">Select it and ask again.</small>:<div style={{display:'flex',gap:8}}><button type="button" className="button primary" aria-label="Confirm selected object highlight" disabled={busy||!valid()} onClick={()=>void confirm()}>{busy?'Confirming…':'Highlight'}</button><button type="button" className="button secondary" onClick={onDismiss}>Dismiss</button></div>}
    {error&&<small role="alert" className="error">{error}</small>}
    {expired&&<button type="button" className="text-button" onClick={onDismiss}>Dismiss</button>}
  </section>;
}
