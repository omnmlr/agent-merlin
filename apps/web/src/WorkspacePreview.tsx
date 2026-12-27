import {useEffect,useRef,useState} from 'react';
import type { Agent } from './managed';
import type { LinkStatus, WorkspaceSnapshot } from './types';
import {
  candidateKey,currentWorkspacePreview,previewErrorMessage,previewKey,publicationCandidate,
  type CanonicalWorkspacePreview,type PreviewAccess,type PreviewCapabilities,type WorkspacePreviewClient,
} from './preview-client';

interface PreviewContext {
  /** Memoize for the current authenticated client; bearer is held privately. */
  client:WorkspacePreviewClient|null;
  /** Canonical Core snapshot ONLY; never synthesize from a chat or worker event. */
  snapshot:WorkspaceSnapshot;
  status:LinkStatus;
  /** Hidden controls/frames do not obtain tickets or admit mutations. */
  visible?:boolean;
}
export interface WorkspacePreviewControlsProps extends PreviewContext {
  /** Current observed selected managed session, null when state is stale. */
  agent:Agent|null;
  /** Host refreshes authoritative project/surface state; MUST scope to this ID.
   * A historical publish receipt is never passed to the parent as a surface. */
  refreshWorkspace:(projectId:string)=>void|Promise<void>;
}
type CapabilityState={client:WorkspacePreviewClient;projectId:string;cap:PreviewCapabilities|null;error:string};
type OperationState={client:WorkspacePreviewClient;key:string;busy:boolean;message:string;error:string;uncertain:boolean};
const emptyOperation={busy:false,message:'',error:'',uncertain:false};

/** Contextual action for the owner. Shows only a candidate evidenced by the
 * public accepted/file/completed turn; Core privately verifies it on Publish.
 */
export function WorkspacePreviewControls({client,snapshot,agent,status,visible=true,refreshWorkspace}:WorkspacePreviewControlsProps){
  const project=snapshot.project.id,owner=snapshot.role==='owner',active=!!client&&owner&&status==='live'&&visible;
  const [capState,setCapState]=useState<CapabilityState|null>(null);
  const [operation,setOperation]=useState<OperationState|null>(null);
  const [inspectCount,setInspectCount]=useState(0);
  const cap=active&&capState?.client===client&&capState.projectId===project?capState.cap:null;
  const check=publicationCandidate(snapshot,agent,cap);
  const key=check.candidate?candidateKey(check.candidate):'';
  // Save exact scope on every render; an old async response must not update a
  // different project, role, managed session, candidate or authenticated client.
  const latest=useRef({client,project,active,key});
  latest.current={client,project,active,key};
  const mutation=useRef<{client:WorkspacePreviewClient;project:string;key:string;abort:AbortController}|null>(null);
  const scopeCurrent=(expectedClient:WorkspacePreviewClient,expectedKey:string)=>
    latest.current.active&&latest.current.client===expectedClient&&latest.current.project===project&&latest.current.key===expectedKey;
  const ownerCurrent=(expectedClient:WorkspacePreviewClient)=>latest.current.active&&latest.current.client===expectedClient&&latest.current.project===project;
  useEffect(()=>{
    setCapState(null);
    if(!active||!client)return;
    const controller=new AbortController();
    client.capabilities(project,controller.signal).then(cap=>{
      if(!controller.signal.aborted&&ownerCurrent(client))setCapState({client,projectId:project,cap,error:''});
    }).catch(error=>{
      if(!controller.signal.aborted&&ownerCurrent(client))setCapState({client,projectId:project,cap:null,error:previewErrorMessage(error)});
    });
    return()=>controller.abort();
  },[client,project,active,inspectCount]);
  useEffect(()=>{
    const op=mutation.current;
    if(op&&(!active||op.client!==client||op.project!==project||op.key!==key)){op.abort.abort();mutation.current=null;}
    return()=>{
      // Cleanup both scope switch and unmount; aborting a request does not
      // prove that Core did not already commit it.
      const current=mutation.current;
      if(current){current.abort.abort();mutation.current=null;}
    };
  },[client,project,active,key]);
  const state=active&&key&&operation?.client===client&&operation.key===key?operation:emptyOperation;
  // A failed/uncertain attempt is never blindly retried; a new candidate must
  // be observed or the parent may supply an explicit operation reconciliation.
  const canPublish=!!(active&&check.candidate&&key&&!state.busy&&!state.error&&!state.message&&!mutation.current);

  async function publish(){
    if(!canPublish||!client||!check.candidate||!scopeCurrent(client,key))return;
    const submitted=check.candidate,controller=new AbortController(),requestId=crypto.randomUUID();
    mutation.current={client,project,key,abort:controller};
    setOperation({client,key,busy:true,message:'',error:'',uncertain:false});
    try{
      const receipt=await client.publish(submitted,requestId,controller.signal);
      // Receipt is evidence, not canonical current view; only reload the
      // project, including when an exact historical replay was returned.
      if(!controller.signal.aborted&&scopeCurrent(client,key)){
        setOperation({client,key,busy:true,message:receipt.replayed?'Historical receipt confirmed. Checking current workspace.':'Exact publication committed. Refreshing current workspace.',error:'',uncertain:false});
      }
    }catch(error){
      if(!controller.signal.aborted&&scopeCurrent(client,key)){
        const message=previewErrorMessage(error);
        setOperation({client,key,busy:true,message:'',error:message,uncertain:true});
      }
    }finally{
      if(!controller.signal.aborted&&ownerCurrent(client)){
        try{await refreshWorkspace(project);}catch{
          if(scopeCurrent(client,key))setOperation({client,key,busy:true,message:'',error:'Current workspace could not be rechecked. Do not repeat the publication.',uncertain:true});
        }
      }
      if(mutation.current?.abort===controller)mutation.current=null;
      if(!controller.signal.aborted&&scopeCurrent(client,key))setOperation(current=>current?.client===client&&current.key===key?{...current,busy:false}:current);
    }
  }
  if(!visible)return null;
  return <section className="managed-section workspace-preview-controls" aria-label="Managed workspace publication">
    <div className="managed-scope">
      <span className="tiny-label">Workspace preview</span>
      <strong>Render completed output</strong>
      {!client?<p className="fine-print">Connect to Core to view managed workspace output.</p>:!owner?<p className="fine-print">This action requires the current workspace owner.</p>:status!=='live'?<p className="fine-print">Core is {status}. Publication is paused.</p>:capState?.client===client&&capState.projectId===project&&capState.error?<p className="error">{capState.error}</p>:!cap?<p className="fine-print">Checking preview host…</p>:check.candidate?<>
        <span className="small-chip">Synthetic fixture · no live inference</span>
        <dl className="managed-identifiers">
          <dt>Session</dt><dd>{check.candidate.sessionId}</dd>
          <dt>Turn</dt><dd>{check.candidate.turnId}</dd>
          <dt>Revision</dt><dd>{check.candidate.expectedRevision===null?'First publication':`r${check.candidate.expectedRevision} → r${check.candidate.expectedRevision+1}`}</dd>
        </dl>
        <p className="fine-print">Core will recheck the completed turn, admission and captured HTML bytes. A preview is not a successful model run.</p>
      </>:<p className="fine-print">{check.reason}</p>}
      {state.message&&<p className="managed-receipt" role="status">{state.message}</p>}
      {state.error&&<p className="error" role="alert">{state.error}{state.uncertain?' Do not blindly resubmit this turn.':''}</p>}
      <button type="button" className="button primary full" disabled={!canPublish} onClick={()=>void publish()}>{state.busy?'Checking exact publication…':'Publish completed preview'}</button>
      {active&&<button type="button" className="text-button" onClick={()=>{setInspectCount(n=>n+1);void (async()=>{try{await refreshWorkspace(project);}catch{/* Core refresh remains unverified */}})();}}>Inspect current workspace</button>}
    </div>
  </section>;
}
type FrameState={
  client:WorkspacePreviewClient;signature:string;access?:PreviewAccess;error?:string
};
/** Mount this in the workspace-preview surface; not the generic arbitrary
 * ArtifactRef renderer. It embeds only the current canonical static pin. */
export function WorkspacePreviewFrame({client,snapshot,status,visible=true,evidenceAction}:PreviewContext&{evidenceAction?:React.ReactNode}){
  const project=snapshot.project.id;
  let current:CanonicalWorkspacePreview|null=null,invalid=false;
  try{current=currentWorkspacePreview(snapshot);}catch{invalid=true;}
  const active=!!client&&snapshot.role==='owner'&&status==='live'&&visible&&!!current&&!invalid;
  const signature=current?JSON.stringify(current.surface):'';
  const [frame,setFrame]=useState<FrameState|null>(null);
  const [retry,setRetry]=useState(0);
  const latest=useRef({client,signature,active});latest.current={client,signature,active};
  useEffect(()=>{
    setFrame(null);
    if(!active||!client||!current)return;
    const controller=new AbortController();
    const matches=()=>!controller.signal.aborted&&latest.current.active&&latest.current.client===client&&latest.current.signature===signature;
    let expiry:ReturnType<typeof setTimeout>|undefined;
    client.openCurrentFrame(current.surface,project,controller.signal).then(access=>{
      if(!matches())return;
      setFrame({client,signature,access});
      if(access.expiresAt!==null){
        expiry=setTimeout(()=>{if(matches())setFrame({client,signature,error:'Preview access expired. Reopen the exact current publication.'});},Math.max(0,access.expiresAt-Date.now()));
      }
    }).catch(error=>{if(matches())setFrame({client,signature,error:previewErrorMessage(error)});});
    return()=>{controller.abort();if(expiry!==undefined)clearTimeout(expiry);};
  },[client,project,active,signature,retry]);
  // Render-side scope check prevents displaying stale content before effects
  // have had a chance to clean up after a project/auth or revision switch.
  const matching=active&&frame?.client===client&&frame.signature===signature?frame:null;
  if(!visible)return null;
  if(invalid)return <div className="empty-surface" role="alert"><h3>Preview unavailable</h3><p>Current Core preview is inconsistent.</p></div>;
  if(!current)return <div className="empty-surface"><h3>No published worker preview</h3><p>Publish the exact completed fixture output from managed controls.</p></div>;
  const ready=matching?.access&&previewKey(matching.access.pin)===previewKey(current.pin)&&matching.access.uri===current.uri&&
    (matching.access.expiresAt===null||matching.access.expiresAt>Date.now());
  return <section className="workspace-preview-frame" aria-label="Protected workspace preview">
    <div className="managed-scope">
      <div className="preview-provenance-label"><span className="tiny-label"><span className="preview-pin-dot"/> Published synthetic output · r{current.pin.revision}</span><span className="fine-print">Static · no object editing</span>{active&&evidenceAction}</div>
      <details className="preview-provenance"><summary>Exact publication</summary><dl className="managed-identifiers"><dt>Turn</dt><dd>{current.lineage.turnId}</dd><dt>Manifest</dt><dd>{current.pin.sha256}</dd><dt>HTML</dt><dd>{current.lineage.htmlSha256}</dd></dl><p className="fine-print">No live inference or privileged object-selection bridge.</p></details>
    </div>
    {!active?<div className="empty-surface"><h3>Preview access closed</h3><p>Current Core owner authorization and connection are required.</p></div>:matching?.error?<div className="empty-surface" role="alert"><h3>Preview unavailable</h3><p>{matching.error}</p><button className="button secondary" onClick={()=>setRetry(n=>n+1)}>Reopen current preview</button></div>:!ready?<div className="empty-surface" aria-live="polite"><p>Verifying protected preview access…</p></div>:
      <iframe key={previewKey(current.pin)} className="preview-frame" title={`Managed worker preview · r${current.pin.revision}`} sandbox="" referrerPolicy="no-referrer" src={matching!.access!.uri}/>}
  </section>;
}
/** Standalone composition for the local demo. Canvas can mount Controls in the
 * contextual panel and Frame in its canonical workspace-preview surface. */
export function WorkspacePreview(props:WorkspacePreviewControlsProps){
  return <div className="workspace-preview"><WorkspacePreviewControls {...props}/><WorkspacePreviewFrame {...props}/></div>;
}
