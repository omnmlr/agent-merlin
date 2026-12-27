import { useCallback, useEffect, useRef, useState } from 'react';
import { HttpWorkspace, ApiError } from './api';
import { Icon } from './icons';
import { WorkspacePreviewControls } from './WorkspacePreview';
import type { WorkspacePreviewClient } from './preview-client';
import { canAcceptPreview, contextReasons, pendingApprovals, preferredSession, previewMatches, previewNeedsRefresh, sameApproval } from './managed';
import type { Agent, AgentList, Approval, ApprovalEvent, Decision, Operation } from './managed';
import type { Data, LinkStatus, Selection, WorkspaceSnapshot } from './types';

interface Props {
  client:HttpWorkspace|null; snapshot:WorkspaceSnapshot; status:LinkStatus; selection:Selection|null; visible:boolean;
  onClose:()=>void; onClear:()=>void; scopeGuard:()=>()=>boolean; onObservedState?:(agent:Agent|null)=>void;
  previewClient:WorkspacePreviewClient|null; refreshWorkspace:(projectId:string)=>Promise<void>;
}
function errorText(e:unknown){return e instanceof Error?e.message:'Managed request could not be confirmed.';}
const knownRejectedCodes=new Set(['live_operation_not_authorized','managed_workspace_claimed','turn_mismatch','managed_agent_detached','managed_scope_mismatch','managed_worker_not_found','managed_worker_unavailable','managed_approval_not_found','approval_digest_mismatch','approval_not_supported','stale_selection','unverified_selection','selection_required','approval_context_unavailable','approval_context_changed','approval_authorization_revoked','invalid_selection','forbidden','role_required']);
function rejected(e:unknown){return e instanceof ApiError&&knownRejectedCodes.has(e.code??'');}
const terminal=(a:Agent)=>!a.activeTurnId&&['idle','completed','failed','interrupted'].includes(a.phase);
const labels:Record<Operation,string>={submit:'Start turn',steer:'Steer active turn',queue:'Queue after turn',interrupt:'Request interrupt',advance:'Advance queue',detach:'Detach worker',resume:'Reattach session','cancel-queued':'Cancel queued submission'};

export function ManagedPanel(props:Props){
  const {client,snapshot,status,selection,visible,onClose,onClear,scopeGuard,onObservedState}=props;
  const projectId=snapshot.project.id, owner=snapshot.role==='owner', api=client&&owner?client:null;
  const latest=useRef(props);latest.current=props;
  const alive=useRef(true);
  const [list,setList]=useState<AgentList|null>(null),[sid,setSid]=useState(''),[worker,setWorker]=useState('');
  const [draft,setDraft]=useState(''),[message,setMessage]=useState(''),[error,setError]=useState('');
  const [refreshing,setRefreshing]=useState(false),[ready,setReady]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false);
  const [review,setReview]=useState<{approval:Approval;event:ApprovalEvent;readSeq:number}|null>(null);
  const [clock,setClock]=useState(Date.now());
  const reviewRegion=useRef<HTMLElement>(null);
  const running=useRef(false),fetchVersion=useRef(0);
  const valid=()=>alive.current&&latest.current.client===api&&latest.current.snapshot.role==='owner'&&latest.current.snapshot.project.id===projectId;
  const active=()=>valid()&&latest.current.status==='live'&&latest.current.visible;
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;fetchVersion.current++;};},[]);
  useEffect(()=>{
    fetchVersion.current++;running.current=false;
    setList(null);setSid('');setWorker('');setDraft('');setReview(null);setReady(false);setRefreshing(false);setBusy(false);setUncertain(false);setMessage('');setError('');
  },[api,projectId]);
  const refresh=useCallback(async()=>{
    if(!api||latest.current.status!=='live')return;
    const version=++fetchVersion.current;
    setRefreshing(true);setReady(false);
    try{
      const data=await api.listAgents(projectId);
      if(!alive.current||version!==fetchVersion.current||latest.current.client!==api||latest.current.snapshot.project.id!==projectId||latest.current.snapshot.role!=='owner'||latest.current.status!=='live')return;
      setList(data);setReady(true);
      setSid(current=>{
        const preferred=data.agents.find(a=>a.sessionId===current)||data.agents.find(a=>a.sessionId===preferredSession(projectId))||data.agents[0];
        if(preferred)preferredSession(projectId,preferred.sessionId);
        return preferred?.sessionId??'';
      });
      setWorker(current=>data.workers.some(w=>w.id===current)?current:data.workers[0]?.id??'');
    }catch(e){if(version===fetchVersion.current&&alive.current){setReady(false);setError(errorText(e));if(e instanceof ApiError&&(e.status===401||e.status===403||e.status===404)){setReview(null);setList(null);}}}
    finally{if(version===fetchVersion.current&&alive.current)setRefreshing(false);}
  },[api,projectId]);
  const agent=list?.agents.find(a=>a.sessionId===sid);
  useEffect(()=>{
    onObservedState?.(visible&&ready&&!refreshing&&status==='live'&&api?agent??null:null);
    return()=>onObservedState?.(null);
  },[visible,ready,refreshing,status,api,agent,onObservedState]);
  useEffect(()=>{
    if(review){const timer=setTimeout(()=>{const drawer=reviewRegion.current?.closest('.managed-panel');if(drawer)drawer.scrollTop=0;},30);return()=>clearTimeout(timer);}
  },[review]);
  const eventSeq=snapshot.events.reduce((max,e)=>['agent','system'].includes(e.source)&&e.type.startsWith('agent.')?Math.max(max,e.seq??0):max,0);
  useEffect(()=>{
    if(!api||status!=='live'||!visible){setReview(null);setReady(false);fetchVersion.current++;setRefreshing(false);return;}
    void refresh();
  },[api,status,visible,eventSeq,refresh]);
  useEffect(()=>{if(review){const timer=setInterval(()=>setClock(Date.now()),1000);return()=>clearInterval(timer);}},[review]);
  const canOperate=!!(api&&list?.enabled&&ready&&!refreshing&&!busy&&!uncertain&&status==='live'&&visible);
  const attached=!!(agent&&agent.connection==='attached'&&agent.mode===list?.mode);
  const currentTurn=attached&&agent?.phase==='running'?agent.activeTurnId:null;
  const workerConfigured=!!agent&&list?.workers.some(w=>w.id===agent.workerId&&w.mode===agent.mode);
  const pending=agent?pendingApprovals(snapshot.events,agent):[];
  const confirmAfter=async()=>{
    // Never use a historical idempotent receipt as current worker state.
    await refresh();
  };
  const transact=async(work:()=>Promise<void>)=>{
    if(!canOperate||running.current||!active())return;
    running.current=true;setBusy(true);setError('');setMessage('');
    try{await work();}
    catch(e){
      if(valid()){
        setError(errorText(e)+(rejected(e)?' Request rejected; no new action was sent.':' Outcome may be unknown. Inspect state before issuing another operation.'));
        if(!rejected(e))setUncertain(true);
        if(e instanceof ApiError&&(e.status===401||e.status===403||['approval_context_changed','approval_digest_mismatch','managed_approval_not_found'].includes(e.code??'')))setReview(null);
      }
    }finally{
      if(valid()){await confirmAfter();running.current=false;setBusy(false);}
    }
  };
  const open=()=>void transact(async()=>{
    if(!api||!worker||list?.agents.length)return;
    const created=await api.openAgent(projectId,crypto.randomUUID(),worker);
    if(!valid())return;
    preferredSession(projectId,created.sessionId);setSid(created.sessionId);setMessage('Session opened. No turn submitted.');
  });
  const selectSession=(value:string)=>{setSid(value);preferredSession(projectId,value);setReview(null);setDraft('');setMessage('');};
  const operation=(op:Operation,submissionId?:string)=>void transact(async()=>{
    if(!api||!agent)return;
    const selected=selection, unchanged=scopeGuard(), requestId=crypto.randomUUID();
    const isPrompt=op==='submit'||op==='steer'||op==='queue', args:Data={};
    if(isPrompt){
      const prompt=draft;if(!prompt.trim())return;
      if(!unchanged())throw new ApiError('Select the current object again.',409,'stale_selection');
      // Core validates the exact selected object and composes provider context
      // atomically with the private admission record. No public intent event or
      // client-generated prompt suffix is authoritative.
      args.prompt=prompt;args.selection=selected;
      if(op!=='submit'){if(!currentTurn)return;args.expectedTurnId=currentTurn;}
    }else if(op==='interrupt'){if(!currentTurn)return;args.expectedTurnId=currentTurn;}
    else if(op==='cancel-queued'){if(!submissionId)return;args.submissionId=submissionId;}
    if(!active())return;
    const result=await api.controlAgent(agent,op,requestId,args);
    if(!valid())return;
    if(result.submission&&!result.replayed)setDraft(v=>v===draft?'':v);
    if(result.replayed)setMessage('Historical receipt received. Current state is being checked.');
    else if(op==='interrupt')setMessage(result.result==='requested'?'Interrupt requested. Waiting for a provider-confirmed terminal turn.':result.result==='already-terminal'?'Turn was already terminal; inspecting state.':'Interrupt outcome uncertain; inspect state.');
    else if(result.submission)setMessage(({started:'Turn submitted.',steered:'Direction admitted to the exact turn.',queued:'Submission queued against the exact turn.'})[result.submission.disposition]+' Provider phase shown below.');
    else if(op==='resume')setMessage('Reattach receipt received. Checking reconciled session.');
    else if(op==='detach')setMessage('Worker detached. Last observed phase is not proof a turn has stopped.');
    else setMessage('Core confirmed '+labels[op].toLowerCase()+'. Checking current state.');
  });
  const inspect=async(event:ApprovalEvent)=>{
    if(!api||!agent||!canOperate||running.current)return;
    running.current=true;setBusy(true);setError('');setReview(null);
    const readSeq=snapshot.latestSeq??Math.max(0,...snapshot.events.map(e=>e.seq??0));
    try{
      const p=await api.getApproval(agent,event.approvalId);
      if(!active())return;
      const current=await api.getAgent(projectId,agent.sessionId);
      if(!active()||!previewMatches(p,event,current))throw new Error('Approval is no longer pending for this exact active turn.');
      setReview({approval:p,event,readSeq});setClock(Date.now());
    }catch(e){if(valid())setError(errorText(e));}
    finally{if(valid()){running.current=false;setBusy(false);}}
  };
  const approval=review?.approval;
  const matchingEvent=approval?pending.find(p=>p.approvalId===approval.approvalId):undefined;
  const instruction=approval?.context.status==='verified'?approval.context:undefined;
  const needsRefresh=!!(review&&agent&&previewNeedsRefresh(review.approval,review.readSeq,snapshot.events,snapshot.surfaces,agent));
  const reviewCurrent=!!(approval&&matchingEvent&&agent&&!needsRefresh&&previewMatches(approval,matchingEvent,agent,clock));
  const acceptSafe=!!(approval&&reviewCurrent&&canAcceptPreview(approval));
  const decide=(decision:Decision)=>void transact(async()=>{
    if(!api||!agent||!review||!reviewCurrent||decision==='accept'&&!acceptSafe)return;
    const shown=review.approval;
    const [current,p]=await Promise.all([api.getAgent(projectId,agent.sessionId),api.getApproval(agent,shown.approvalId)]);
    const recent=latest.current.snapshot;
    if(!active()||!sameApproval(shown,p)||!previewMatches(p,review.event,current)||previewNeedsRefresh(shown,review.readSeq,recent.events,recent.surfaces,current))
      throw new ApiError('Approval changed or expired. Review its current exact preview.',409,'approval_digest_mismatch');
    if(decision==='accept'&&!canAcceptPreview(p))throw new ApiError('Original context is no longer verified by Core.',409,'approval_context_unavailable');
    await api.decideApproval(current,p.approvalId,crypto.randomUUID(),shown.digest,decision);
    if(valid()){setReview(null);setMessage('Decision sent for the reviewed digest. Waiting for observed turn state.');}
  });
  return <aside className="activity-panel managed-panel" hidden={!visible} aria-label="Managed agents">
    <div className="panel-top"><h2>Managed agents</h2><button className="icon-button" aria-label="Close managed agents" onClick={onClose}><Icon name="close"/></button></div>
    {!client?<p className="muted">Standalone local canvas fixture. No managed worker is connected.</p>:!owner?<p className="muted">Read-only managed-agent controls. Only the Core workspace owner can manage sessions or review approvals.</p>:<>
      <p className="muted">{list?.mode==='fixture'?'Managed synthetic subprocess · no model inference.':list?.mode==='live'?'Operator-configured managed Codex worker.':'Core managed worker availability is checked before controls are enabled.'}</p>
      <button className="button secondary full" disabled={refreshing||busy||status!=='live'} onClick={()=>{setUncertain(false);setError('');void refresh();}}>{refreshing?'Checking state…':'Inspect current state'}</button>
      {status!=='live'&&<p className="fine-print">Core is {status}. Last observed state only; controls are paused.</p>}
      {uncertain&&<p className="error">Do not blindly retry this operation. Inspect current state first.</p>}
      {list&&!list.enabled&&<p className="muted">Managed workers are disabled on this Core.</p>}
      {list?.enabled&&!list.agents.length&&<div className="managed-section"><label className="field"><span>Configured worker</span><select aria-label="Configured worker" value={worker} onChange={e=>setWorker(e.target.value)}>{list.workers.map(w=><option key={w.id} value={w.id}>{w.id} · {w.mode}</option>)}</select></label>{!list.workers.length&&<p className="fine-print">No worker is configured for this workspace.</p>}<button className="button primary full" disabled={!canOperate||!worker} onClick={open}>Open managed session</button></div>}
      {agent&&<div className="managed-section">
        {list!.agents.length>1&&<label className="field"><span>Owned session</span><select aria-label="Select managed session" value={sid} onChange={e=>selectSession(e.target.value)} disabled={busy}>{list!.agents.map(a=><option key={a.sessionId} value={a.sessionId}>{a.workerId} · {a.sessionId}</option>)}</select></label>}
        <div className={'managed-status'+(review?' managed-status-compact':'')} aria-live="polite"><span className="tiny-label">{ready&&status==='live'?'Observed Core state':'Last received state'}</span><strong>{agent.connection==='attached'?agent.phase:agent.connection+' · last phase '+agent.phase}</strong><span className="fine-print">{agent.mode==='fixture'?'Synthetic · not live Codex':agent.providerVerified?'Provider operation verified':'Provider not verified'} · {agent.connection}</span></div>
        {!review&&<details className="managed-details"><summary>Session coordinates</summary><dl className="managed-identifiers"><dt>Session</dt><dd data-testid="managed-session">{agent.sessionId}</dd><dt>Thread</dt><dd data-testid="managed-thread">{agent.threadId}</dd><dt>Active turn</dt><dd data-testid="managed-turn">{agent.activeTurnId??'None'}</dd><dt>Last turn</dt><dd>{agent.lastTurnId??'None'}</dd></dl></details>}
        {!review&&agent.phase==='completed'&&<WorkspacePreviewControls client={props.previewClient} snapshot={snapshot}
          agent={canOperate&&attached?agent:null} status={status} visible={visible} refreshWorkspace={props.refreshWorkspace}/>}
        {(!review||needsRefresh)&&pending.length>0&&<div className="managed-approvals"><h3><span className="approval-pin"/> Approval waiting</h3><p className="fine-print">Review the exact requested operation before deciding.</p>{pending.map(p=><button key={p.approvalId} className="button secondary full" disabled={!canOperate||!attached||Date.parse(p.expiresAt)<=Date.now()} onClick={()=>void inspect(p)}>Review approval · {p.method.includes('command')?'command':'file change'}</button>)}</div>}
        {!review&&(!attached?<button className="button primary full" disabled={!canOperate||!workerConfigured} onClick={()=>operation('resume')}>Reattach session</button>:<>
          <div className="managed-scope"><span className="tiny-label">Instruction context</span>{selection?<><strong>{selection.objectId} · r{selection.surfaceRevision}</strong><span className="fine-print">{selection.surfaceId}</span><button className="text-button" onClick={onClear} disabled={busy}>Clear managed selection</button></>:<span className="fine-print">No object selected · workspace direction</span>}<p className="fine-print">Core verifies the exact selection; unregistered or stale objects are rejected. Context is not additional permission.</p></div>
          <label className="field"><span>Instruction for managed worker</span><textarea rows={3} aria-label="Managed instruction" maxLength={4000} value={draft} onChange={e=>setDraft(e.target.value)} disabled={busy}/></label>
          <div className="managed-buttons"><button className="button primary" disabled={!canOperate||!draft.trim()||!terminal(agent)||agent.queue.length>0} onClick={()=>operation('submit')}>Start turn</button><button className="button secondary" disabled={!canOperate||!draft.trim()||!currentTurn} onClick={()=>operation('steer')}>Steer active turn</button><button className="button secondary" disabled={!canOperate||!draft.trim()||!currentTurn||agent.queue.length>=20} onClick={()=>operation('queue')}>Queue after turn</button><button className="button secondary" disabled={!canOperate||!currentTurn} onClick={()=>operation('interrupt')}>Request interrupt</button></div>
          {agent.queue.length>0&&<div className="managed-queue"><h3>Queued submissions</h3>{agent.queue.map(q=><article key={q.id}><code>{q.id}</code><span>{q.status}</span>{q.status==='queued'&&<button className="button secondary" disabled={!canOperate} onClick={()=>operation('cancel-queued',q.id)}>Cancel queued submission</button>}</article>)}<button className="button secondary full" disabled={!canOperate||!terminal(agent)||agent.queue[0]?.status!=='queued'} onClick={()=>operation('advance')}>Advance queue</button></div>}
          <button className="text-button" disabled={!canOperate} onClick={()=>operation('detach')}>Detach worker</button>
        </>)}
        {review&&approval&&<section className="managed-review" aria-label="Managed approval review" ref={reviewRegion}><div className="panel-top"><h3>Exact approval preview</h3><button className="icon-button" aria-label="Close approval review" onClick={()=>setReview(null)}><Icon name="close"/></button></div>
          <h4>Original instruction</h4>{instruction?<><pre>{instruction.originalInstruction}</pre><h4>Canonical selection</h4>{instruction.selection?<div className="review-selection"><strong>{typeof instruction.selection.properties.label==='string'?instruction.selection.properties.label:instruction.selection.objectId} · r{instruction.selection.surfaceRevision}</strong><dl className="managed-identifiers"><dt>Surface</dt><dd>{instruction.selection.surfaceId}</dd><dt>Object</dt><dd>{instruction.selection.objectId}</dd><dt>Revision</dt><dd>{instruction.selection.surfaceRevision}</dd></dl><details className="canonical-properties"><summary>Exact canonical properties</summary><pre>{JSON.stringify(instruction.selection.properties,null,2)}</pre></details></div>:<pre>No selected object; workspace instruction.</pre>}<p className="fine-print">Verified from Core's private admission journal; owner-only.</p><details className="managed-details"><summary>Original admission coordinates</summary><dl className="managed-identifiers"><dt>Request</dt><dd>{instruction.requestId}</dd><dt>Submission</dt><dd>{instruction.submissionId}</dd><dt>Source</dt><dd>{instruction.sourceEventId}</dd><dt>Bound turn</dt><dd>{instruction.turnId}</dd></dl></details></>:<p className="error">{approval.context.status==='unavailable'?contextReasons[approval.context.reason]:'Original context unavailable.'} Acceptance is locked.</p>}
          <h4>Operation</h4><code>{approval.method}</code><pre>{JSON.stringify(approval.details,null,2)}</pre><details className="managed-details"><summary>Exact operation coordinates · {approval.digest.slice(0,10)}</summary><dl className="managed-identifiers"><dt>Project</dt><dd>{approval.projectId}</dd><dt>Session</dt><dd data-testid="managed-session">{approval.sessionId}</dd><dt>Thread</dt><dd data-testid="managed-thread">{approval.threadId}</dd><dt>Turn</dt><dd data-testid="managed-turn">{approval.turnId}</dd><dt>Item</dt><dd>{approval.itemId}</dd><dt>Digest</dt><dd>{approval.digest}</dd><dt>Expires</dt><dd>{approval.expiresAt}</dd></dl></details>
          {!acceptSafe&&<p className="error">{needsRefresh?'Approval context changed. Review the current digest before making a decision.':!reviewCurrent?'Approval is stale, detached or expired.':!instruction?'Core has not verified the original context.':'Core does not permit accepting this operation.'}</p>}
          <div className="managed-buttons managed-review-actions"><button className="button primary" disabled={!canOperate||!acceptSafe} onClick={()=>decide('accept')}>Accept exact operation</button><button className="button secondary" disabled={!canOperate||!reviewCurrent} onClick={()=>decide('decline')}>Decline</button><button className="button secondary" disabled={!canOperate||!reviewCurrent} onClick={()=>decide('cancel')}>Cancel approval</button></div>
        </section>}
      </div>}
      {message&&<p role="status" className="managed-receipt">{message}</p>}{error&&<p role="alert" className="error">{error}</p>}
    </>}
  </aside>;
}
