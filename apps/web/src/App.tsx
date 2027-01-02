import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { HttpWorkspace, ApiError } from './api';
import { MerlinBackground } from './Background';
import { Presence } from './Presence';
import { observedWork,presenceState,compactPresenceLabel } from './presence';
import type { VoicePresentation, PresenceState } from './presence';
import { Modal } from './Modal';
import { BoxCheckpointPanel } from './BoxCheckpointPanel';
import { VoicePanel } from './VoicePanel';
import { BufferedCallDock } from './BufferedCallDock';
import {BYOKVoiceDock} from './BYOKVoiceDock';
import {PublicVoiceDock} from './PublicVoiceDock';
import {PublicRepository} from './PublicRepository';
import {parsePublicRepository,parsePublicPreviewEdit,type PublicRepositoryAction,type PublicPreviewSelection,type PublicPreviewEdit} from './public-repository';
import {browserVoicePlatform} from './browser-voice-session';
import {ModelClient} from './model-client';
import type {ModelStatus,ModelSource,ModelActionProposal,ModelActionReceipt} from './model-client';
import {ModelActionConfirmation} from './ModelActionConfirmation';
import {ModelSettings} from './ModelSettings';
import type {HttpBufferedCallHost} from '@merlin/voice-runtime';
import { callReducer, idleCall, callRehearsalAllowed } from './call-rehearsal';
import { CallRehearsalControls, callRehearsalPresence } from './CallRehearsalControls';
import { ScopedCallWorkspaceControls } from './ScopedCallWorkspaceControls';
import { scopedWorkspaceCallAllowed, scopedWorkspaceCallPresence } from './scoped-call-workspace';
import { christmasIntent } from './christmas';
import { ChristmasDecor, ChristmasSweater } from './ChristmasDecor';
import { WorkspacePreviewFrame } from './WorkspacePreview';
import { OwnedProjectPreviewFrame } from './OwnedProjectPreviewFrame';
import type {OwnedProjectPreviewClient,PrivateProjectFocus} from './owned-project-client';
import { currentWorkspacePreview, previewKey, WORKSPACE_PREVIEW_ID } from './preview-client';
import type { Agent } from './managed';
import { ManagedPanel } from './ManagedPanel';
import { storedCursor, rememberCursor } from './managed';
import { FixtureWorkspace, PUBLIC_OPENCHESS_ID } from './fixture';
import { Icon } from './icons';
import { SurfaceCard } from './Surface';
import type { Position } from './Surface';
import type { PreviewMode } from './preview';
import type { Data, LinkStatus, Project, Requirement, Selection, Surface, WorkspaceClient, WorkspaceEvent, WorkspaceSnapshot } from './types';
import { asData, finiteOf, stringOf } from './types';
import { authoritativeMutation,evolveWorkspace as evolve,feedbackForSelection,isCanonicalStateEvent,mergeRequirement,requirementContext,uniqueEvents } from './workspace-events';

import {OwnerDesignClient,OWNER_DESIGN_SURFACE} from './owner-design-client';
import type {DesignCapability} from './owner-design-client';
import {OwnerDesignPanel,StructuredDesignSurface} from './OwnerDesignPanel';
type Panel = 'activity'|'requirements'|'agents'|'design'|'checkpoints'|null;
// Public static builds never probe Core or surface a local credential field.
const OWNER_REVIEW=import.meta.env.MODE==='owner-review';
const STAGING=import.meta.env.MODE==='staging'||OWNER_REVIEW;
const PUBLIC_LIVE_DEMO=import.meta.env.MODE==='public-live-demo';
const PUBLIC_FIXTURE=!STAGING&&(PUBLIC_LIVE_DEMO||import.meta.env.VITE_MERLIN_PUBLIC_FIXTURE==='1');
function formatError(error: unknown) { return error instanceof Error?error.message:'Unexpected error. Try again.'; }
function toHex(color:unknown):string{
  const text=stringOf(color);
  if(/^#[a-f0-9]{6}$/i.test(text))return text;
  const match=text.match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/);
  return match?'#'+match.slice(1).map(v=>Math.min(255,Number(v)).toString(16).padStart(2,'0')).join(''):'#153b32';
}
function usePositions(projectId:string|undefined){
  const [positions,setPositions]=useState<Record<string,Position>>({});
  useEffect(()=>{
    if(!projectId){setPositions({});return;}
    try{
      const stored=JSON.parse(localStorage.getItem('merlin-layout-'+projectId)||'{}') as Record<string,Position>;
      const safe=Object.fromEntries(Object.entries(stored).slice(0,100).filter(([,v])=>Number.isFinite(v?.x)&&Number.isFinite(v?.y)&&Math.abs(v.x)<500&&Math.abs(v.y)<500));
      setPositions(safe);
    }catch{setPositions({});}
  },[projectId]);
  const move=(id:string,position:Position)=>setPositions(previous=>{
    const next={...previous,[id]:position};
    if(projectId)try{localStorage.setItem('merlin-layout-'+projectId,JSON.stringify(next));}catch{/* localStorage optional */}
    return next;
  });
  const reset=()=>{setPositions({});if(projectId)try{localStorage.removeItem('merlin-layout-'+projectId);}catch{/* optional */}};
  return {positions,move,reset};
}
function Inspector({selection,surface,busy,onClear,onApply,onPropose,onClose,feedback}:{selection:Selection;surface:Surface;busy:boolean;onClear:()=>void;onApply:(input:Data)=>void;onPropose:()=>void;onClose:()=>void;feedback:WorkspaceEvent|undefined}){
  const [color,setColor]=useState(()=>toHex(selection.properties.color));
  const [radius,setRadius]=useState(()=>finiteOf(selection.properties.radius));
  const editable=surface.actions.some(a=>a.id==='preview.set-style')&&['hero.cta','hero.heading','hero.card'].includes(selection.objectId);
  const isRadius=selection.objectId!=='hero.heading';
  useEffect(()=>{setColor(toHex(selection.properties.color));setRadius(finiteOf(selection.properties.radius));},[selection.objectId,selection.surfaceRevision]);
  const label=stringOf(selection.properties.label,selection.objectId);
  return <aside className="inspector" aria-label="Selected object inspector"><div className="panel-top"><span className="tiny-label"><span className="selection-mark"/> Selected object</span><button className="icon-button" aria-label="Close inspector" title="Close inspector" onClick={onClose}><Icon name="close" size={16}/></button></div><h2>{label}</h2><p className="selection-id">{selection.objectId} · r{selection.surfaceRevision}</p>
    {editable&&<div className="style-controls">
      <label className="field"><span>Color</span><div className="color-field"><input type="color" value={color} aria-label="Selected object color" onChange={e=>setColor(e.target.value)}/><code>{color.toUpperCase()}</code></div></label>
      {isRadius&&<label className="field"><span>Corner radius <code>{radius}px</code></span><input aria-label="Corner radius" type="range" min="0" max="60" value={radius} onChange={e=>setRadius(Number(e.target.value))}/></label>}
      <button className="button primary full" disabled={busy} onClick={()=>onApply({objectId:selection.objectId,color,...(isRadius?{radius}:{})})}>Apply to preview <Icon name="arrow" size={14} style={{transform:'rotate(90deg)'}}/></button>
    </div>}
    {!editable&&Object.entries(selection.properties).filter(([key])=>key!=='label').slice(0,14).map(([key,value])=><div className="data-pair" key={key}><span>{key}</span><code>{typeof value==='string'?value:JSON.stringify(value)}</code></div>)}
    <div className="inspector-note"><Icon name="pointer" size={15}/><p>Direction is linked to this exact object and revision.</p></div>
    {feedback&&<button className="button secondary full" disabled={busy} onClick={onPropose}>Preserve feedback as requirement</button>}
    <button className="text-button" onClick={onClear}>Clear selection</button>
  </aside>;
}
function eventDescription(event:WorkspaceEvent):string{
  const p=asData(event.payload);const selection=asData(p.selection);
  if(event.type==='user.selection')return 'Selected '+stringOf(selection.objectId,stringOf(p.objectId,'an object'));
  if(event.type==='user.feedback'||event.type==='user.direction')return stringOf(p.text,stringOf(p.direction,'Direction recorded'));
  if(event.type==='surface.updated')return stringOf(p.actionId,'Surface updated');
  if(event.type.startsWith('requirement.'))return stringOf(asData(p.requirement).title,event.type.replaceAll('.',' '));
  return stringOf(p.message,stringOf(p.summary,event.type.replaceAll('.',' ')));
}
function ActivityPanel({panel,events,requirements,surfaces,fixture,onClose,onApprove,busy,canApprove}:{panel:'activity'|'requirements';events:WorkspaceEvent[];requirements:Requirement[];surfaces:Surface[];fixture:boolean;onClose:()=>void;onApprove:(requirement:Requirement)=>void;busy:boolean;canApprove:boolean}){
  return <aside className="activity-panel" aria-label={panel==='requirements'?'Requirements':'Activity'}><div className="panel-top"><h2>{panel==='requirements'?'Requirements':'Activity'}</h2><button className="icon-button" aria-label="Close panel" onClick={onClose}><Icon name="close"/></button></div>
    <p className="muted">{fixture?'Local fixture events only. No live agent is connected.':'Observable events received from Core. No private model reasoning.'}</p>
    {panel==='requirements'?
      <div className="requirement-list">{requirements.length===0&&<div className="drawer-empty"><Icon name="lock" size={22}/><p>No preserved requirements yet. Select an object and record feedback to propose one.</p></div>}{requirements.map(r=><article key={r.id} className="requirement-card"><div className="tiny-label">{r.status}</div><strong>{r.title}</strong><span>{r.evidenceIds.length} linked evidence {r.evidenceIds.length===1?'item':'items'}</span><span className="fine-print">{r.spec.kind==='uncompiled-feedback'?'Direction only · not an executable check yet.':'Requirement received from workspace.'}</span>{requirementContext(r,surfaces)&&<span className="fine-print">{requirementContext(r,surfaces)}</span>}{r.status==='proposed'&&canApprove&&<button className="button secondary" disabled={busy} onClick={()=>onApprove(r)}>Approve direction</button>}</article>)}</div>
      : <div className="event-list">{events.length===0&&<div className="drawer-empty"><Icon name="activity" size={22}/><p>No events yet. Interact with a surface or send direction to get started.</p></div>}{[...events].reverse().map(e=><article className="event-row" key={e.id}><span className={'event-source '+e.source}/><div><div className="event-meta"><span>{e.source}</span><time dateTime={e.timestamp}>{new Date(e.timestamp).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}</time></div><p>{eventDescription(e)}</p><small>{e.type}{typeof e.seq==='number'?' · #'+e.seq:''}</small></div></article>)}</div>}
  </aside>;
}

export function App({onStagingSignOut,stagingIdentity}:{onStagingSignOut?:()=>void;stagingIdentity?:{id:string;scope:string;role:'owner'|'collaborator'|'viewer';canCreateProject?:boolean}}={}){
  const fixture=useMemo(()=>STAGING?null:new FixtureWorkspace(typeof localStorage!=='undefined'?localStorage:undefined,PUBLIC_LIVE_DEMO),[]);
  const [client,setClient]=useState<WorkspaceClient|null>(null);
  const [projects,setProjects]=useState<Project[]>([]);
  const [snapshot,setSnapshot]=useState<WorkspaceSnapshot|null>(null);
  const [status,setStatus]=useState<LinkStatus>('connecting');
  const [mode,setMode]=useState<PreviewMode>(PUBLIC_FIXTURE||STAGING?'interact':'inspect');
  const [selection,setSelection]=useState<Selection|null>(null);
  const [focused,setFocused]=useState<string|null>(null);
  const [publicCollapsed,setPublicCollapsed]=useState(false);
  const [publicRepo,setPublicRepo]=useState<PublicRepositoryAction|null>(null);
  const [publicRepoLoading,setPublicRepoLoading]=useState(false);
  const publicFocus=useRef<PublicPreviewSelection|null>(null);
  const [publicEdit,setPublicEdit]=useState<PublicPreviewEdit|null>(null);
  const openPublicAction=(value:unknown)=>{if(!PUBLIC_LIVE_DEMO)return false;const edit=parsePublicPreviewEdit(value);if(edit){const focus=publicFocus.current;if(focus&&focus.id===edit.id&&focus.label===edit.label&&focus.nonce===edit.nonce){setPublicEdit(edit);return true;}return false;}const action=parsePublicRepository(value);if(!action)return false;publicFocus.current=null;setPublicEdit(null);setPublicRepo(action);setPublicCollapsed(false);setComposerOpen(false);setModelTextReply(null);return true;};
  const openPublicManual=async()=>{if(!PUBLIC_LIVE_DEMO||publicRepoLoading)return;const run=epoch.current;setPublicRepoLoading(true);setError('');try{const response=await fetch('/api/public/openchess',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(10000)});const action=parsePublicRepository(await response.json());if(!response.ok||!action)throw Error();if(run===epoch.current)openPublicAction(action);}catch{if(run===epoch.current)setError('Could not open OpenChess. Try again.');}finally{setPublicRepoLoading(false);}};
  const [inspectorOpen,setInspectorOpen]=useState(false);
  const [panel,setPanel]=useState<Panel>(null);
  const [projectMenu,setProjectMenu]=useState(false);
  const [connectOpen,setConnectOpen]=useState(false);
  const [createOpen,setCreateOpen]=useState(false);
  const [voiceOpen,setVoiceOpen]=useState(false);
  const [voiceChecking,setVoiceChecking]=useState(false);
  const [bufferedCall,setBufferedCall]=useState<{host:HttpBufferedCallHost;mode:'live'|'fixture'}|null>(null);
  const [bufferedPresence,setBufferedPresence]=useState<PresenceState|null>(null);
  const [byokVoice,setByokVoice]=useState<{client:ModelClient;mode:ModelSource}|null>(null);
  const [modelOpen,setModelOpen]=useState(false);
  const [modelStatus,setModelStatus]=useState<ModelStatus|null>(null);
  const [modelTextReply,setModelTextReply]=useState<{text:string;mode:ModelSource}|null>(null);
  const [actionProposal,setActionProposal]=useState<{client:ModelClient;proposal:ModelActionProposal;focus:PrivateProjectFocus;epoch:number}|null>(null);
  const [highlightFocus,setHighlightFocus]=useState<PrivateProjectFocus|null>(null);
  const actionProposalRef=useRef(actionProposal);actionProposalRef.current=actionProposal;
  const [modelSending,setModelSending]=useState(false);
  const modelPending=useRef<{controller:AbortController;client:ModelClient}|null>(null);
  const cancelModelText=()=>{const pending=modelPending.current;modelPending.current=null;
    if(pending){pending.controller.abort();void pending.client.cancel(AbortSignal.timeout(5000)).catch(()=>{});}setModelSending(false);};
  const bufferedStop=useRef<(()=>void)|null>(null);
  const voiceLink=useRef<LinkStatus>('connecting');voiceLink.current=status;
  const [call,sendCall]=useReducer(callReducer,idleCall);
  const [scopedCallOpen,setScopedCallOpen]=useState(false);
  const [scopedCallPresence,setScopedCallPresence]=useState<PresenceState|null>(null);
  const scopedCallStop=useRef<(()=>void)|null>(null);
  const scopedCallPin=useRef<{client:WorkspaceClient;projectId:string;epoch:number;generation:number}|null>(null);
  const scopedCallGeneration=useRef(0);
  const [christmas,setChristmas]=useState(false);
  const [christmasAnnouncement,setChristmasAnnouncement]=useState('');
  const [composerOpen,setComposerOpen]=useState(false);
  const [toolsOpen,setToolsOpen]=useState(false);
  const [inputMode,setInputMode]=useState<'keyboard'|'pointer'>('keyboard');
  const [voicePresence,setVoicePresence]=useState<VoicePresentation|null>(null);
  const [recentReceipt,setRecentReceipt]=useState(false);
  const [observedAgent,setObservedAgent]=useState<Agent|null>(null);
  const [completedTurn,setCompletedTurn]=useState<'fixture'|'live'|null>(null);
  const [token,setToken]=useState('');
  const [newTitle,setNewTitle]=useState('');
  const [direction,setDirection]=useState('');
  const directionRef=useRef(direction);directionRef.current=direction;
  const [receipt,setReceipt]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [connectionBusy,setConnectionBusy]=useState(false);
  const [workspaceChanging,setWorkspaceChanging]=useState(false);
  const [feedback,setFeedback]=useState<WorkspaceEvent|undefined>();
  const [initialLoading,setInitialLoading]=useState(true);
  const epoch=useRef(0);
  // A deliberate selection change wins over a late action receipt.
  const selectionEpoch=useRef(0);
  const snapRef=useRef<WorkspaceSnapshot|null>(null);
  const latestClient=useRef<WorkspaceClient|null>(null);
  const voiceScope=useRef<{client:WorkspaceClient;projectId:string;epoch:number;role:WorkspaceSnapshot['role']}|null>(null);
  const composer=useRef<HTMLTextAreaElement>(null);
  const presenceButton=useRef<HTMLButtonElement>(null);
  const toolsRef=useRef<HTMLDivElement>(null);
  const toolsButton=useRef<HTMLButtonElement>(null);
  const drafts=useRef(new Map<string,string>());
  const projectMenuRef=useRef<HTMLDivElement>(null);
  const {positions,move,reset}=usePositions(snapshot?.project.id);
  const isFixture=client?.mode==='fixture';
  const festive=isFixture&&christmas;
  const setHoliday=(on:boolean)=>{setChristmas(on);setChristmasAnnouncement(on?'Christmas mode on.':'Christmas mode off.');};
  const callAllowed=isFixture&&callRehearsalAllowed(import.meta.env.DEV,STAGING,PUBLIC_FIXTURE,window.location.search);
  const scopedCallAllowed=import.meta.env.DEV&&isFixture&&scopedWorkspaceCallAllowed(import.meta.env.DEV,STAGING,PUBLIC_FIXTURE,import.meta.env.VITE_MERLIN_SCOPED_CALL_FIXTURE,window.location);
  const scopedCallActive=scopedCallAllowed&&scopedCallOpen;
  const simulatedCallActive=callAllowed&&!scopedCallAllowed&&call.phase!=='idle';
  const callActive=!!bufferedCall||!!byokVoice||scopedCallActive||simulatedCallActive;
  const modelClient=useMemo(()=>client instanceof HttpWorkspace&&snapshot?.role==='owner'&&status==='live'?client.modelClient(snapshot.project.id):PUBLIC_LIVE_DEMO&&client?.mode==='fixture'&&snapshot?.project.id?new ModelClient(snapshot.project.id===PUBLIC_OPENCHESS_ID?'public-openchess':'public-demo','',(input,init)=>globalThis.fetch(input,init)):null,[client,snapshot?.project.id,snapshot?.role,status]);
  useEffect(()=>{
    setModelOpen(false);setModelStatus(null);setModelTextReply(null);setActionProposal(null);setHighlightFocus(null);cancelModelText();
    if(!modelClient)return;
    const controller=new AbortController();
    void modelClient.status(controller.signal).then(result=>{if(!controller.signal.aborted)setModelStatus(result);}).catch(()=>{});
    return()=>{controller.abort();const pending=modelPending.current;if(pending&&pending.client===modelClient){modelPending.current=null;pending.controller.abort();void pending.client.cancel(AbortSignal.timeout(5000)).catch(()=>{});}};
  },[modelClient]);
  const scopedCallValid=()=>{const p=scopedCallPin.current;return !!p&&p.client.mode==='fixture'&&latestClient.current===p.client&&epoch.current===p.epoch&&snapRef.current?.project.id===p.projectId&&scopedWorkspaceCallAllowed(import.meta.env.DEV,STAGING,PUBLIC_FIXTURE,import.meta.env.VITE_MERLIN_SCOPED_CALL_FIXTURE,window.location);};
  const closeScopedCall=()=>{scopedCallPin.current=null;scopedCallStop.current?.();scopedCallStop.current=null;setScopedCallOpen(false);setScopedCallPresence(null);};
  const openScopedCall=()=>{if(!scopedCallAllowed||!client||!snapshot||busy||snapshot.project.id!==snapRef.current?.project.id)return;scopedCallPin.current={client,projectId:snapshot.project.id,epoch:epoch.current,generation:++scopedCallGeneration.current};setScopedCallPresence(null);setComposerOpen(false);setScopedCallOpen(true);};
  const modelMode=modelStatus?.enabled&&(modelStatus.state==='ready'||modelStatus.state==='configured'||modelStatus.state==='error')&&(modelStatus.source==='provider'||modelStatus.source==='fixture'||modelStatus.source==='local-cpu')?modelStatus.source:null;
  const modelUsable=!!modelClient&&!!modelMode;
  const previewClient=useMemo(()=>client instanceof HttpWorkspace?client.workspacePreview():null,[client]);
  const ownedPreviewClient=useMemo(()=>client instanceof HttpWorkspace?client.ownedProjectPreview():null,[client]);
  const [ownedDiscovery,setOwnedDiscovery]=useState<{client:OwnedProjectPreviewClient;projectId:string;revision:number;enabled:boolean}|null>(null);
  const [ownedOpen,setOwnedOpen]=useState<{client:OwnedProjectPreviewClient;projectId:string;revision:number}|null>(null);
  const [ownedBridge,setOwnedBridge]=useState(false),privateFocus=useRef<PrivateProjectFocus|null>(null);
  const ownedProjectCurrent=()=>!!ownedOpen&&ownedOpen.client===ownedPreviewClient&&latestClient.current===client&&snapRef.current?.project.id===ownedOpen.projectId&&snapRef.current?.project.revision===ownedOpen.revision&&snapRef.current?.role==='owner'&&voiceLink.current==='live';
  const samePrivateFocus=(a:PrivateProjectFocus|null,b:PrivateProjectFocus|null)=>!!a&&!!b&&a.token===b.token&&a.nonce===b.nonce&&a.requestId===b.requestId&&a.manifestSha===b.manifestSha&&a.revision===b.revision;
  const currentActionValid=()=>!!actionProposal&&actionProposalRef.current===actionProposal&&actionProposal.client===modelClient&&actionProposal.epoch===epoch.current&&ownedProjectCurrent()&&samePrivateFocus(privateFocus.current,actionProposal.focus)&&Date.now()<actionProposal.proposal.expiresAt;
  const presentAction=(proposal:ModelActionProposal|undefined,focus:PrivateProjectFocus|null,sourceClient:ModelClient,run:number)=>{
    if(proposal&&focus&&run===epoch.current&&ownedProjectCurrent()&&samePrivateFocus(focus,privateFocus.current))setActionProposal({client:sourceClient,proposal,focus,epoch:run});
  };
  const confirmHighlight=(receipt:ModelActionReceipt)=>{
    const f=privateFocus.current;
    if(!currentActionValid()||!f||receipt.kind!=='highlight-selection'||receipt.id!==actionProposal?.proposal.id||receipt.focusRequestId!==f.requestId||receipt.manifestSha!==f.manifestSha||receipt.revision!==f.revision||receipt.nonce!==f.nonce)return;
    setHighlightFocus(f);setActionProposal(null);
  };
  const ownedAvailable=!!snapshot&&!!ownedPreviewClient&&ownedDiscovery?.client===ownedPreviewClient&&ownedDiscovery.projectId===snapshot.project.id&&ownedDiscovery.revision===snapshot.project.revision&&ownedDiscovery.enabled&&status==='live'&&snapshot.role==='owner';
  const ownedActive=!!ownedOpen&&ownedAvailable&&ownedProjectCurrent();
  useEffect(()=>{
    setOwnedOpen(null);setOwnedBridge(false);privateFocus.current=null;setActionProposal(null);setHighlightFocus(null);setOwnedDiscovery(null);
    if(!ownedPreviewClient||status!=='live'||snapshot?.role!=='owner')return;
    const controller=new AbortController(),projectId=snapshot.project.id,revision=snapshot.project.revision;
    void ownedPreviewClient.enabled(projectId,controller.signal).then(enabled=>{if(!controller.signal.aborted)setOwnedDiscovery({client:ownedPreviewClient,projectId,revision,enabled});});
    return()=>controller.abort();
  },[ownedPreviewClient,status,snapshot?.project.id,snapshot?.project.revision,snapshot?.role]);
  const boxClient=useMemo(()=>client instanceof HttpWorkspace&&snapshot?.role==='owner'?client.boxCheckpoint(snapshot.project.id):null,[client,snapshot?.project.id,snapshot?.role]);
  const [boxCapability,setBoxCapability]=useState<{client:NonNullable<typeof boxClient>;mode:'fixture'|'live'}|null>(null);
  useEffect(()=>{
    setBoxCapability(null);
    if(!boxClient||status!=='live'||workspaceChanging)return;
    const controller=new AbortController();
    void boxClient.mode(controller.signal).then(mode=>{if(mode&&!controller.signal.aborted)setBoxCapability({client:boxClient,mode});});
    return()=>controller.abort();
  },[boxClient,status,workspaceChanging]);
  const boxMode=boxCapability?.client===boxClient&&status==='live'&&!workspaceChanging?boxCapability.mode:null;
  const boxValid=()=>!!boxClient&&latestClient.current===client&&snapRef.current?.project.id===boxClient.projectId&&snapRef.current?.role==='owner'&&voiceLink.current==='live';
  const scopedStatus:LinkStatus=workspaceChanging?'connecting':status;
  const [designDiscovery,setDesignDiscovery]=useState<{client:OwnerDesignClient;cap:DesignCapability}|null>(null);
  const [designSelected,setDesignSelected]=useState(false),[designBusy,setDesignBusy]=useState(false);
  const designStatusRef=useRef(scopedStatus);designStatusRef.current=scopedStatus;
  const designClient=useMemo(()=>STAGING&&client instanceof HttpWorkspace&&snapshot?.role==='owner'&&stagingIdentity?.role==='owner'?new OwnerDesignClient({projectId:snapshot.project.id,tenantId:stagingIdentity.scope,actorId:stagingIdentity.id}):null,[client,snapshot?.project.id,snapshot?.role,stagingIdentity?.id,stagingIdentity?.scope,stagingIdentity?.role]);
  const designRef=useRef(designClient);designRef.current=designClient;
  const designScopeValid=()=>!!designClient&&designRef.current===designClient&&latestClient.current===client&&snapRef.current?.project.id===designClient.scope.projectId&&snapRef.current?.role==='owner'&&designStatusRef.current==='live';
  const designCap=designClient&&designDiscovery?.client===designClient&&designDiscovery.cap.enabled?designDiscovery.cap:null;
  const designAvailable=!!designCap&&scopedStatus==='live';
  const refreshDesign=useCallback(async()=>{
    if(!designClient||!designScopeValid())throw new Error('Current staging owner scope is unavailable.');
    const run=epoch.current;
    try{const cap=await designClient.capability();if(epoch.current!==run||!designScopeValid())throw new Error('Owner design scope changed.');setDesignDiscovery({client:designClient,cap});return cap;}
    catch(error){if(epoch.current===run&&designRef.current===designClient)setDesignDiscovery(null);throw error;}
  },[client,designClient]);
  useEffect(()=>{setDesignDiscovery(null);setDesignSelected(false);setDesignBusy(false);setPanel(old=>old==='design'?null:old);},[designClient]);
  useEffect(()=>{if(!designClient||scopedStatus!=='live')return;void refreshDesign().catch(()=>{/* exact owner capability unavailable */});},[designClient,scopedStatus,snapshot?.surfaces.find(s=>s.id===OWNER_DESIGN_SURFACE)?.revision,refreshDesign]);
  useEffect(()=>{if(!designCap)setPanel(old=>old==='design'?null:old);},[designCap]);

  const clearSelection=()=>{selectionEpoch.current++;setSelection(null);setInspectorOpen(false);setFeedback(undefined);};
  const closeVoice=()=>{voiceScope.current=null;bufferedStop.current?.();bufferedStop.current=null;setBufferedCall(null);setByokVoice(null);setActionProposal(null);setBufferedPresence(null);setVoiceChecking(false);setVoiceOpen(false);setVoicePresence(null);};
  const currentVoiceScope=()=>{const scope=voiceScope.current;return !!scope&&scope.epoch===epoch.current&&latestClient.current===scope.client&&snapRef.current?.project.id===scope.projectId&&snapRef.current?.role===scope.role;};
  const publicDemoScope=()=>PUBLIC_LIVE_DEMO&&voiceScope.current?.client.mode==='fixture'&&voiceLink.current==='fixture';
  const currentBufferedScope=()=>currentVoiceScope()&&((voiceScope.current?.role==='owner'&&voiceLink.current==='live')||publicDemoScope());
  useEffect(()=>{
    const scope=voiceScope.current;
    if((voiceOpen||bufferedCall||byokVoice||voiceChecking)&&(!scope||scope.epoch!==epoch.current||scope.client!==client||scope.projectId!==snapshot?.project.id||scope.role!==snapshot?.role||(!!bufferedCall||!!byokVoice)&&status!=='live'&&!publicDemoScope()))closeVoice();
  },[voiceOpen,bufferedCall,byokVoice,voiceChecking,client,snapshot?.project.id,snapshot?.role,status]);
  const clearContext=()=>{publicFocus.current=null;setPublicEdit(null);setPublicRepo(null);setPublicCollapsed(false);setOwnedOpen(null);setOwnedBridge(false);privateFocus.current=null;setActionProposal(null);setHighlightFocus(null);closeScopedCall();setChristmas(false);setChristmasAnnouncement('');sendCall({type:'hangup'});closeVoice();setModelOpen(false);cancelModelText();setModelTextReply(null);clearSelection();setDesignSelected(false);setPanel(old=>old==='design'?null:old);setFocused(null);setProjectMenu(false);setToolsOpen(false);setComposerOpen(false);setReceipt('');setError('');};
  const install=async(next:WorkspaceClient,prefer?:string)=>{
    if(STAGING&&next.mode!=='api')throw new Error('WorkOS staging requires its authenticated Core session.');
    if(PUBLIC_FIXTURE&&next.mode!=='fixture')throw new Error('This public build is a standalone local demonstration.');
    const run=++epoch.current;closeVoice();setWorkspaceChanging(true);
    try{
      const list=await next.listProjects();
      const target=list.find(p=>p.id===prefer)||list[0];
      const data=target?await next.getProject(target.id):null;
      if(run!==epoch.current)return;
      drafts.current.clear();setDirection('');latestClient.current=next;snapRef.current=data;setClient(next);setProjects(list);setSnapshot(data);setStatus(next.mode==='fixture'?'fixture':'connecting');setBusy(false);clearContext();
    }finally{if(run===epoch.current)setWorkspaceChanging(false);}
  };
  useEffect(()=>{
    let cancelled=false;
    const boot=async()=>{
      const wantsFixture=!STAGING&&(PUBLIC_FIXTURE||new URLSearchParams(window.location.search).get('fixture')==='1');
      if(!wantsFixture)try{await install(new HttpWorkspace());if(!cancelled)setInitialLoading(false);return;}catch(e){if(cancelled)return;if(STAGING){setError('The verified staging workspace is unavailable. Sign in again or reload.');setInitialLoading(false);return;}setReceipt(e instanceof ApiError&&e.status===401?'Core requires authentication. Showing a clearly local fixture.':'Core is not connected. Showing a clearly local fixture.');}
      if(!cancelled&&fixture){try{await install(fixture,PUBLIC_LIVE_DEMO?PUBLIC_OPENCHESS_ID:PUBLIC_FIXTURE&&new URLSearchParams(window.location.search).get('fixture')!=='1'?'local-empty':undefined);}catch(e){setError(formatError(e));}setInitialLoading(false);}
    };
    void boot();return()=>{cancelled=true;epoch.current++;};
  },[]);
  useEffect(()=>{snapRef.current=snapshot;},[snapshot]);
  useEffect(()=>{
    if(!client||!snapshot?.project.id)return;
    const projectId=snapshot.project.id;
    let active=true,refreshTimer:ReturnType<typeof setTimeout>|undefined;
    const refresh=()=>{
      if(refreshTimer)clearTimeout(refreshTimer);
      refreshTimer=setTimeout(()=>void client.getProject(projectId).then(data=>{
        if(active&&snapRef.current?.project.id===projectId)setSnapshot(previous=>previous&&previous.project.id===projectId&&(data.latestSeq??0)>=(previous.latestSeq??0)?{...data,events:uniqueEvents([...data.events,...previous.events])}:previous);
      }).catch(()=>{/* replay/reconnect handles availability */}),120);
    };
    const baseline=snapshot.latestSeq??Math.max(0,...snapshot.events.map(e=>e.seq??0));
    const cursor=client.mode==='api'?storedCursor(projectId,baseline):baseline;
    if(client.mode==='api')rememberCursor(projectId,cursor);
    const stop=client.subscribe(projectId,cursor,event=>{
      if(!active)return;
      if(client.mode==='api'&&event.seq!==undefined)rememberCursor(projectId,event.seq);
      setSnapshot(old=>old?.project.id===event.projectId?(event.seq!==undefined&&event.seq<=baseline?{...old,events:uniqueEvents([...old.events,event])}:evolve(old,event)):old);
      if((event.seq??Infinity)>baseline&&isCanonicalStateEvent(event)&&!authoritativeMutation(event))refresh();
    },s=>{if(active)setStatus(s);});
    return()=>{active=false;stop();if(refreshTimer)clearTimeout(refreshTimer);};
  },[client,snapshot?.project.id]);
  useEffect(()=>{
    if(!projectMenu)return;
    const outside=(event:PointerEvent)=>{if(!projectMenuRef.current?.contains(event.target as Node))setProjectMenu(false);};
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')setProjectMenu(false);};
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[projectMenu]);
  useEffect(()=>{
    if(selection&&snapshot?.project.id===selection.projectId){
      const surface=snapshot.surfaces.find(s=>s.id===selection.surfaceId);
      if(!surface||surface.revision!==selection.surfaceRevision){setSelection(null);setInspectorOpen(false);setFeedback(undefined);}
    }
  },[snapshot?.surfaces,selection]);
  const selectedSurface=snapshot?.surfaces.find(s=>s.id===selection?.surfaceId);
  const selectedCurrent=selection&&selection.projectId===snapshot?.project.id&&selectedSurface?.revision===selection.surfaceRevision?selection:null;
  const boundFeedback=feedbackForSelection(selectedCurrent,feedback);
  const voiceSelection=useRef<Selection|null>(null);voiceSelection.current=selectedCurrent;
  const safeReceipt=(message:string)=>{setReceipt(message);setError('');};
  const switchProject=async(id:string)=>{
    if(!client)return;
    if(snapshot)drafts.current.set(snapshot.project.id,direction);
    const previousPreview=ownedOpen&&ownedProjectCurrent()?ownedOpen:null;
    const run=++epoch.current;clearContext();setBusy(true);setWorkspaceChanging(true);
    try{if(previousPreview)await previousPreview.client.close(previousPreview.projectId,AbortSignal.timeout(2500)).catch(()=>{/* private ticket expires and owner guards remain */});if(run!==epoch.current)return;const next=await client.getProject(id);if(run===epoch.current){snapRef.current=next;setSnapshot(next);setDirection(drafts.current.get(id)||'');}}
    catch(e){if(run===epoch.current)setError(formatError(e));}
    finally{if(run===epoch.current){setBusy(false);setWorkspaceChanging(false);}}
  };
  // Only a fresh, matching, canonical snapshot may refresh a published surface.
  // Late publication/ticket responses never pick a different project or auth scope.
  const refreshWorkspace=useCallback(async(projectId:string)=>{
    const active=client, run=epoch.current;
    if(!(active instanceof HttpWorkspace)||latestClient.current!==active||snapRef.current?.project.id!==projectId||workspaceChanging)throw new Error('Workspace changed.');
    const current=()=>latestClient.current===active&&epoch.current===run&&snapRef.current?.project.id===projectId;
    try{
      const fresh=await active.getProject(projectId);
      if(!current())throw new Error('Workspace changed.');
      setSnapshot(old=>current()&&old?.project.id===projectId&&(fresh.latestSeq??0)>=(old.latestSeq??0)?{...fresh,events:uniqueEvents([...fresh.events,...old.events])}:old);
    }catch(error){
      if(current()&&error instanceof ApiError&&[401,403,404].includes(error.status))setSnapshot(old=>old?.project.id===projectId?{...old,role:undefined}:old);
      throw error;
    }
  },[client,workspaceChanging]);
  const selectObject=useCallback((next:Selection,quiet=false)=>{
    if(!client||snapRef.current?.project.id!==next.projectId)return;
    const current=snapRef.current.surfaces.find(s=>s.id===next.surfaceId);
    if(!current||current.revision!==next.surfaceRevision){setError('That surface changed. Select the object again.');return;}
    const selectionRun=++selectionEpoch.current;setSelection(next);setInspectorOpen(!quiet&&panel!=='agents');setFeedback(undefined);setError('');
    void client.appendEvent(next.projectId,'user.selection',{selection:next}).then(event=>{if(latestClient.current===client)setSnapshot(old=>old?.project.id===next.projectId?evolve(old,event):old);}).catch(e=>{if(latestClient.current===client&&selectionEpoch.current===selectionRun&&snapRef.current?.project.id===next.projectId)setError(formatError(e));});
  },[client,panel]);
  const applyAction=useCallback(async(surface:Surface,actionId:string,input:Data)=>{
    if(!client||snapRef.current?.project.id!==surface.projectId)return;
    const active=client;
    const selectedAtStart=selection;const selectionRun=selectionEpoch.current;const inspectorWasOpen=inspectorOpen;
    setBusy(true);setError('');
    try{
      const changed=await active.applyAction({id:crypto.randomUUID(),projectId:surface.projectId,surfaceId:surface.id,actionId,expectedRevision:surface.revision,input});
      if(snapRef.current?.project.id!==surface.projectId||latestClient.current!==active)return;
      if(changed){
        setSnapshot(old=>old?.project.id===surface.projectId?{...old,surfaces:old.surfaces.map(s=>s.id===changed.id&&s.revision<=changed.revision?changed:s)}:old);
        // The event stream can publish the new revision before the action
        // receipt. Restore only this exact user's own selected object, at
        // the revision that Core/fixture actually committed.
        const latestRevision=snapRef.current?.surfaces.find(s=>s.id===changed.id)?.revision;
        if(actionId==='preview.set-style'&&selectionEpoch.current===selectionRun&&
           selectedAtStart?.projectId===changed.projectId&&selectedAtStart.surfaceId===changed.id&&
           selectedAtStart.objectId===input.objectId&&selectedAtStart.surfaceRevision===surface.revision&&
           changed.revision===surface.revision+1&&latestRevision!==undefined&&latestRevision<=changed.revision){
          const actualStyle=asData(asData(changed.state.styles)[selectedAtStart.objectId]);
          if(typeof actualStyle.color==='string'){
            setSelection({...selectedAtStart,surfaceRevision:changed.revision,properties:{
              ...selectedAtStart.properties,color:actualStyle.color,
              ...(typeof actualStyle.radius==='number'?{radius:actualStyle.radius}:{}),
            }});
            if(inspectorWasOpen)setInspectorOpen(true);
            setFeedback(undefined);
          }
        }
      }else{
        const next=await active.getProject(surface.projectId);
        if(latestClient.current===active&&snapRef.current?.project.id===surface.projectId)setSnapshot(next);
      }
      safeReceipt(active.mode==='fixture'?'Applied to the local fixture.':'Action confirmed by Core.');
    }catch(e){
      setError(formatError(e));
      if(e instanceof ApiError&&e.status===409){
        try{const fresh=await active.getProject(surface.projectId);if(snapRef.current?.project.id===surface.projectId&&latestClient.current===active)setSnapshot(fresh);}catch{/* original conflict visible */}
      }
    }finally{setBusy(false);}
  },[client,selection,inspectorOpen]);
  const askModel=async(event:React.FormEvent)=>{
    event.preventDefault();
    if(!modelUsable||!modelClient||!modelMode||!client||!snapshot||busy||modelSending||callActive||!direction.trim())return;
    if(selection&&!selectedCurrent){setError('Select the current object again.');return;}
    const active=client,projectId=snapshot.project.id,run=epoch.current,role=snapshot.role,draft=direction;
    const valid=()=>latestClient.current===active&&epoch.current===run&&snapRef.current?.project.id===projectId&&snapRef.current?.role===role&&((role==='owner'&&voiceLink.current==='live')||(PUBLIC_LIVE_DEMO&&active.mode==='fixture'&&voiceLink.current==='fixture'));
    const controller=new AbortController(),pending={controller,client:modelClient};
    modelPending.current=pending;setModelSending(true);setError('');setModelTextReply(null);setActionProposal(null);
    try{
      const focus=ownedProjectCurrent()?privateFocus.current:null;
      const answer=await modelClient.reply(draft.trim(),PUBLIC_LIVE_DEMO?publicFocus.current:focus??selectedCurrent,controller.signal);
      if(modelPending.current!==pending||!valid()||controller.signal.aborted||answer.source!==modelMode)return;
      presentAction(answer.proposal,focus,modelClient,run);
      const opened=PUBLIC_LIVE_DEMO&&openPublicAction(answer.workspaceAction);
      if(!opened)setModelTextReply({text:answer.reply+(answer.partial?' (Response incomplete.)':''),mode:answer.source});setDirection(current=>current===draft?'':current);
      void modelClient.status().then(value=>{if(valid())setModelStatus(value);}).catch(()=>{});
    }catch{if(modelPending.current===pending&&valid()&&!controller.signal.aborted){setError('Merlin could not reply. Check the AI model connection.');void modelClient.status().then(value=>{if(valid())setModelStatus(value);}).catch(()=>{});}}
    finally{if(modelPending.current===pending){modelPending.current=null;setModelSending(false);}}
  };
  const submitDirection=async(event:React.FormEvent)=>{
    event.preventDefault();
    if(!client||!snapshot||!direction.trim()||busy)return;
    // Only a direct, whole-utterance local presentation command can consume input.
    // Never intercept object-bound feedback or an active Core workspace.
    const holiday=isFixture&&!selection?christmasIntent(direction):null;
    if(holiday==='on'||holiday==='off'&&festive){setHoliday(holiday==='on');setDirection('');setReceipt('');setError('');closeComposer();return;}
    if(selection&&!selectedCurrent){setError('That selection is stale. Select again before directing the agent.');return;}
    const active=client,projectId=snapshot.project.id,text=direction.trim(),draft=direction;
    const selectedAtStart=selectedCurrent,selectionRun=selectionEpoch.current,workspaceRun=epoch.current;
    const type=selectedAtStart?'user.feedback':'user.direction';
    const isWorkspace=()=>latestClient.current===active&&epoch.current===workspaceRun&&snapRef.current?.project.id===projectId;
    const isContext=()=>isWorkspace()&&selectionEpoch.current===selectionRun&&(!selectedAtStart||
      snapRef.current?.surfaces.find(s=>s.id===selectedAtStart.surfaceId)?.revision===selectedAtStart.surfaceRevision);
    setBusy(true);setError('');
    try{
      const sent=await active.appendEvent(projectId,type,{text,...(selectedAtStart?{selection:selectedAtStart}:{})});
      if(!isWorkspace())return;
      // Even when selection A has been replaced by B, preserve A's committed
      // feedback in activity. Never offer A's evidence as a correction for B.
      setSnapshot(old=>old?.project.id===projectId?evolve(old,sent):old);
      if(!isContext())return;
      if(directionRef.current===draft){setDirection('');setComposerOpen(false);}
      setFeedback(feedbackForSelection(selectedAtStart,sent)?sent:undefined);
      safeReceipt(active.mode==='fixture'?'Direction recorded locally. No agent is connected.':'Direction recorded by Core; agent delivery is not yet confirmed.');
    }catch(e){if(isContext())setError(formatError(e));}finally{if(isWorkspace())setBusy(false);}
  };
  const propose=async()=>{
    if(!client||!selectedCurrent||!feedback||!boundFeedback||!snapshot)return;
    const active=client,projectId=snapshot.project.id,selectionRun=selectionEpoch.current,workspaceRun=epoch.current;
    const isWorkspace=()=>latestClient.current===active&&epoch.current===workspaceRun&&snapRef.current?.project.id===projectId;
    const isContext=()=>isWorkspace()&&selectionEpoch.current===selectionRun&&
      snapRef.current?.surfaces.find(s=>s.id===boundFeedback.selection.surfaceId)?.revision===boundFeedback.selection.surfaceRevision;
    setBusy(true);setError('');
    try{
      const text=boundFeedback.direction;
      const title=text.replace(/\s+/g,' ').trim().slice(0,137);
      const requirement=await active.proposeRequirement(projectId,title,{kind:'uncompiled-feedback',direction:text,selection:boundFeedback.selection},[feedback.id]);
      if(!isWorkspace())return;
      setSnapshot(old=>old?.project.id===projectId?{...old,requirements:mergeRequirement(old.requirements,requirement)}:old);
      if(!isContext())return;
      setPanel('requirements');setInspectorOpen(false);setFeedback(undefined);safeReceipt('Requirement proposed. An executable check has not been compiled.');
    }catch(e){if(isContext())setError(formatError(e));}finally{if(isWorkspace())setBusy(false);}
  };
  const approve=async(requirement:Requirement)=>{
    if(!client||client.mode==='api'&&snapshot?.role!=='owner')return;setBusy(true);
    try{
      const approved=await client.approveRequirement(requirement.projectId,requirement.id);
      setSnapshot(old=>old?.project.id===approved.projectId?{...old,requirements:old.requirements.map(r=>r.id===approved.id?approved:r)}:old);
      safeReceipt('Direction approved; verification remains separate.');
    }catch(e){setError(formatError(e));}finally{setBusy(false);}
  };
  const create=async(event:React.FormEvent)=>{
    event.preventDefault();if(!client||!newTitle.trim()||stagingIdentity?.canCreateProject===false)return;setBusy(true);
    try{const p=await client.createProject(newTitle.trim());setProjects(previous=>[...previous,p]);setNewTitle('');setCreateOpen(false);await switchProject(p.id);}
    catch(e){setError(formatError(e));}finally{setBusy(false);}
  };
  const connect=async(event:React.FormEvent)=>{
    event.preventDefault();if(STAGING)return;setConnectionBusy(true);setError('');
    try{await install(new HttpWorkspace(token.trim()),snapshot?.project.id);setToken('');setConnectOpen(false);setReceipt('');}
    catch(e){setError(formatError(e));}finally{setConnectionBusy(false);}
  };
  const newFixture=async()=>{if(STAGING||!fixture)return;setToken('');setConnectionBusy(true);try{await install(fixture);setConnectOpen(false);safeReceipt('Using the local synthetic fixture.');}catch(e){setError(formatError(e));}finally{setConnectionBusy(false);}};
  const closePanel=()=>setPanel(null);
  const closeComposer=()=>{setComposerOpen(false);requestAnimationFrame(()=>presenceButton.current?.focus({preventScroll:true}));};
  // Returning focus is essential for keyboard users. Do not decorate a
  // mouse/touch-opened or dismissed character with a permanent focus ring.
  useEffect(()=>{
    const pointer=()=>setInputMode('pointer'),keyboard=()=>setInputMode('keyboard');
    document.addEventListener('pointerdown',pointer,true);document.addEventListener('keydown',keyboard,true);
    return()=>{document.removeEventListener('pointerdown',pointer,true);document.removeEventListener('keydown',keyboard,true);};
  },[]);
  const endCall=()=>{closeScopedCall();sendCall({type:'hangup'});requestAnimationFrame(()=>presenceButton.current?.focus({preventScroll:true}));};
  const openComposer=()=>{if(callActive)return;setComposerOpen(true);setToolsOpen(false);setProjectMenu(false);};
  const openVoiceInput=async()=>{if(!snapshot||!client||voiceOpen||callActive||voiceChecking||modelSending)return;setToolsOpen(false);setProjectMenu(false);const scope={client,projectId:snapshot.project.id,epoch:epoch.current,role:snapshot.role};voiceScope.current=scope;
    if(PUBLIC_LIVE_DEMO){
      if(!modelClient||client.mode!=='fixture'){closeVoice();setError('The AI is still connecting. Please try again.');return;}

      setVoiceChecking(true);
      try{const model=await modelClient.status();if(voiceScope.current!==scope||!currentBufferedScope())return;setModelStatus(model);if(model.remainingAttempts){setComposerOpen(false);setBufferedPresence(null);setByokVoice({client:modelClient,mode:'local-cpu'});}else{closeVoice();setError('Voice and chat are at capacity. You can still open OpenChess.');}}catch{closeVoice();setError('The model is unavailable. Try again later.');}finally{setVoiceChecking(false);}return;
    }
    if(client instanceof HttpWorkspace&&snapshot.role==='owner'&&status==='live'){
      setVoiceChecking(true);
      try{const host=client.bufferedCallHost(scope.projectId),capability=await host.capability();if(voiceScope.current!==scope||!currentBufferedScope())return;
        if(capability.available&&capability.mode==='live'){setComposerOpen(false);setBufferedPresence(null);setBufferedCall({host,mode:'live'});return;}
        if(modelClient&&(browserVoicePlatform()||OWNER_REVIEW)){
          const model=await modelClient.status().catch(()=>null);
          if(voiceScope.current!==scope||!currentBufferedScope())return;
          if(model){setModelStatus(model);
            const connected=model.enabled&&(model.state==='ready'||model.state==='configured'||model.state==='error')&&!!model.remainingAttempts;
            if(connected&&browserVoicePlatform()&&(model.source==='provider'||model.source==='fixture'||model.source==='local-cpu')){
              setComposerOpen(false);setBufferedPresence(null);setError('');setByokVoice({client:modelClient,mode:model.source});return;
            }
            // The private review cannot silently fall back to a local voice
            // fixture or an unavailable transcription service. Explain the
            // missing prerequisite before touching the microphone.
            if(OWNER_REVIEW&&model.enabled&&!connected&&model.state!=='busy'){
              closeVoice();setComposerOpen(false);setModelOpen(true);return;
            }
            if(OWNER_REVIEW&&model.enabled&&model.state==='busy'){
              closeVoice();setError('Merlin is already replying. Wait for the current request to finish.');return;
            }
            if(OWNER_REVIEW&&connected){
              closeVoice();setComposerOpen(true);setError('Browser voice is unavailable here. Try a browser with speech recognition and playback, or type your question below.');return;
            }
          }
        }
        if(capability.available&&capability.mode==='fixture'&&!OWNER_REVIEW){setComposerOpen(false);setBufferedPresence(null);setBufferedCall({host,mode:'fixture'});return;}
      }catch{/* No live call is claimed when capability is unavailable. */}
      finally{if(voiceScope.current===scope)setVoiceChecking(false);}
    }
    if(voiceScope.current===scope&&currentVoiceScope()){
      if(OWNER_REVIEW){closeVoice();setError('Voice conversation is not connected in this private review.');return;}
      setVoiceOpen(true);
    }
  };
  useEffect(()=>{if(composerOpen&&!voiceOpen&&!connectOpen&&!createOpen&&!modelOpen)requestAnimationFrame(()=>composer.current?.focus({preventScroll:true}));},[composerOpen,voiceOpen,connectOpen,createOpen,modelOpen]);
  useEffect(()=>{
    const keyboard=(e:KeyboardEvent)=>{
      if(e.defaultPrevented||voiceOpen||connectOpen||createOpen||modelOpen)return;
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();openComposer();}
      if(e.key==='Escape'&&composerOpen&&!toolsOpen&&!projectMenu){e.preventDefault();closeComposer();}
    };
    document.addEventListener('keydown',keyboard);return()=>document.removeEventListener('keydown',keyboard);
  },[composerOpen,voiceOpen,connectOpen,createOpen,modelOpen,toolsOpen,projectMenu]);
  useEffect(()=>{
    if(!toolsOpen)return;
    const outside=(e:PointerEvent)=>{if(!toolsRef.current?.contains(e.target as Node))setToolsOpen(false);};
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();setToolsOpen(false);toolsButton.current?.focus();}};
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);};
  },[toolsOpen]);
  const closeInspector=()=>{selectionEpoch.current++;setInspectorOpen(false);};
  const openOwnedPreview=()=>{if(!ownedAvailable||!ownedPreviewClient||!snapshot)return;clearSelection();setPanel(null);setFocused(null);setOwnedBridge(false);privateFocus.current=null;setActionProposal(null);setHighlightFocus(null);setOwnedOpen({client:ownedPreviewClient,projectId:snapshot.project.id,revision:snapshot.project.revision});setToolsOpen(false);};
  const closeOwnedPreview=()=>{if(ownedOpen&&ownedProjectCurrent())void ownedOpen.client.close(ownedOpen.projectId).catch(()=>{/* ticket expires and scope is still checked */});setOwnedOpen(null);setOwnedBridge(false);privateFocus.current=null;setActionProposal(null);setHighlightFocus(null);setToolsOpen(false);};
  const openPanel=(value:Panel)=>{setPanel(old=>old===value?null:value);closeInspector();setToolsOpen(false);};
  const scopeGuard=()=>{
    const currentClient=client, currentProject=snapshot?.project.id, currentSelection=selectedCurrent, generation=epoch.current, selectedGeneration=selectionEpoch.current;
    return ()=>latestClient.current===currentClient&&epoch.current===generation&&snapRef.current?.project.id===currentProject&&snapRef.current?.role==='owner'&&
      selectionEpoch.current===selectedGeneration&&(!currentSelection||snapRef.current?.surfaces.find(s=>s.id===currentSelection.surfaceId)?.revision===currentSelection.surfaceRevision);
  };
  // Adapt only to a committed, validated static preview in the current owner scope.
  // The user can exit focus to find every other canvas surface; historical loads do not steal focus.
  const canonicalPreview=useMemo(()=>{try{return snapshot?currentWorkspacePreview(snapshot):null;}catch{return null;}},[snapshot]);
  const pin=canonicalPreview?previewKey(canonicalPreview.pin):null;
  const seenPreview=useRef<{project:string;pin:string|null;client:WorkspaceClient|null}|null>(null);
  useEffect(()=>{
    if(!snapshot||workspaceChanging)return;
    const previous=seenPreview.current;
    seenPreview.current={project:snapshot.project.id,pin,client};
    if(previous?.project===snapshot.project.id&&previous.client===client&&pin&&previous.pin!==pin&&snapshot.role==='owner'&&status==='live'){
      setFocused(value=>value===null||value===WORKSPACE_PREVIEW_ID?WORKSPACE_PREVIEW_ID:value);
    }
  },[snapshot?.project.id,snapshot?.role,pin,client,status,workspaceChanging]);
  const allSurfaces=useMemo(()=>[...(snapshot?.surfaces||[])].sort((a,b)=>Number(b.id===WORKSPACE_PREVIEW_ID)-Number(a.id===WORKSPACE_PREVIEW_ID)),[snapshot?.surfaces]);
  const visible=PUBLIC_LIVE_DEMO?[]:focused?allSurfaces.filter(s=>s.id===focused):PUBLIC_FIXTURE?allSurfaces.filter(s=>s.id!=='forme-notes'):allSurfaces;
  useEffect(()=>{
    if(!receipt||error){setRecentReceipt(false);return;}
    setRecentReceipt(true);const timer=setTimeout(()=>setRecentReceipt(false),1900);return()=>clearTimeout(timer);
  },[receipt,error]);
  useEffect(()=>{if(!receipt||error)return;const timer=setTimeout(()=>setReceipt(current=>current===receipt?'':current),5500);return()=>clearTimeout(timer);},[receipt,error]);
  const terminalEvent=snapshot?.events.slice().reverse().find(e=>e.source==='agent'&&e.type==='agent.turn.completed'&&e.payload.provider==='codex'&&typeof e.payload.adapterEventId==='string'&&['fixture','live'].includes(String(e.payload.mode)));
  useEffect(()=>{
    if(!terminalEvent||status!=='live'||Date.now()-Date.parse(terminalEvent.timestamp)>3500){setCompletedTurn(null);return;}
    setCompletedTurn(terminalEvent.payload.mode as 'fixture'|'live');
    const timer=setTimeout(()=>setCompletedTurn(null),1600);return()=>clearTimeout(timer);
  },[terminalEvent?.id,status,snapshot?.project.id]);
  const approvalWaiting=status==='live'&&!!observedWork(snapshot?.events||[])?.approvals.size;
  const baseWorkPresence=presenceState({events:snapshot?.events||[],status,recording:false,voice:voicePresence,busy:busy||connectionBusy||designBusy||modelSending,confirmed:recentReceipt,fixture:isFixture,loading:initialLoading,managed:observedAgent,completed:completedTurn});
  const workPresence:PresenceState=PUBLIC_LIVE_DEMO&&modelUsable?{...baseWorkPresence,detail:modelSending?'Local AI is thinking':'Workspace · local AI'}:baseWorkPresence;
  const presence:PresenceState=bufferedCall||byokVoice?(bufferedPresence??{phase:'idle',label:'Call ready',detail:bufferedCall?.mode==='live'||byokVoice?.mode==='provider'||byokVoice?.mode==='local-cpu'?'Voice conversation':'Local rehearsal'}):voiceChecking?{phase:'waiting' as const,label:'Checking voice',detail:'Microphone off'}:scopedCallActive?(scopedCallPresence??scopedWorkspaceCallPresence(null)):simulatedCallActive?callRehearsalPresence(call):workPresence;
  const selectDesign=()=>{if(!designAvailable||!designScopeValid())return;clearSelection();setDesignSelected(true);setPanel('design');setToolsOpen(false);setComposerOpen(false);};
  const actionAffordance=actionProposal&&currentActionValid()?<ModelActionConfirmation key={actionProposal.proposal.id} client={actionProposal.client} proposal={actionProposal.proposal} valid={currentActionValid} onConfirmed={confirmHighlight} onDismiss={()=>setActionProposal(null)}/>:null;
  const drawer=panel??(inspectorOpen&&selectedCurrent?'selection':'none');
  const headerStatus=isFixture?'Local fixture':status==='live'?'Core connected':status==='reconnecting'?'Reconnecting':status==='connecting'?'Connecting':'Offline';
  return <div className="app-shell" data-hosted-owner-review={stagingIdentity?.canCreateProject===false?'true':undefined} data-canvas={visible.length===0&&!ownedActive&&!publicRepo?'idle':'active'} data-public-repository={publicRepo?'true':undefined} data-quiet-experience={PUBLIC_FIXTURE||STAGING||ownedActive?'true':undefined} data-drawer={drawer} data-presence={presence.phase} data-composer={composerOpen?'expanded':'compact'} data-input-mode={inputMode} data-call-rehearsal={scopedCallActive||simulatedCallActive?'true':undefined} data-buffered-call={bufferedCall||byokVoice?'true':undefined} data-scoped-call={scopedCallActive?'true':undefined} data-christmas={festive?'true':undefined}>
    <span className="sr-only" role="status">{christmasAnnouncement}</span>
    <header className="app-header">
      <div className="workspace-identity">
        <div className="project-selector" ref={projectMenuRef}><button className="project-button" aria-expanded={projectMenu} aria-haspopup="menu" onClick={()=>{setToolsOpen(false);setProjectMenu(v=>!v);}}><span className="project-name">{snapshot?.project.title||'Workspace'}</span><Icon name="chevron" size={14}/></button>
          {projectMenu&&<div className="project-menu" role="menu" aria-label="Switch workspace"><div className="tiny-label">{OWNER_REVIEW?'Approved projects':'Workspaces'}</div>{projects.map(p=><button role="menuitem" key={p.id} onClick={()=>void switchProject(p.id)}>{p.title}{snapshot?.project.id===p.id&&<Icon name="check" size={15}/>}</button>)}{!OWNER_REVIEW&&stagingIdentity?.canCreateProject!==false&&<button role="menuitem" onClick={()=>{setProjectMenu(false);setCreateOpen(true);}}><Icon name="plus" size={15}/> New workspace</button>}</div>}
        </div>
      </div>
      <div className="header-actions">{STAGING?<><span className={'connection-chip '+status} role="status"><span className="connection-dot"/><span>{headerStatus}</span></span><button className="button secondary" type="button" aria-label="Sign out" onClick={()=>{closeVoice();cancelModelText();if(modelClient&&modelStatus?.enabled)void modelClient.disconnect(AbortSignal.timeout(3000)).catch(()=>{}).finally(()=>onStagingSignOut?.());else onStagingSignOut?.();}}>Sign out</button></>:PUBLIC_FIXTURE?<span className="connection-chip fixture public-fixture-status" role="status" aria-label={PUBLIC_LIVE_DEMO?'Public demo with local AI':'Local fixture'} title={PUBLIC_LIVE_DEMO?'Public workspace; real local AI, no managed agent':'Interactive example, not connected to an agent'}><span className="connection-dot"/><span>{PUBLIC_LIVE_DEMO?'Live demo':'Demo'}</span></span>:<button className={'connection-chip '+(isFixture?'fixture':status)} onClick={()=>{setToolsOpen(false);setError('');setConnectOpen(true);}} aria-label={'Connection settings: '+headerStatus}><span className="connection-dot"/><span>{headerStatus}</span></button>}
        <div className="workspace-tools" ref={toolsRef}><button ref={toolsButton} className="tool-trigger" aria-label="Workspace options" aria-expanded={toolsOpen} aria-controls="workspace-options" title="Workspace options" onClick={()=>{setProjectMenu(false);setToolsOpen(v=>!v);}}><Icon name="layers" size={19}/></button>
          <div id="workspace-options" className="workspace-menu" role="group" aria-label="Workspace options" hidden={!toolsOpen}>
            <span className="tiny-label">Workspace</span>
            {festive&&<button className="workspace-option" aria-label="Turn Christmas mode off" onClick={()=>{setHoliday(false);setToolsOpen(false);toolsButton.current?.focus();}}><span>Turn Christmas mode off</span></button>}
            <button className="workspace-option" aria-label="Show managed agents" aria-pressed={panel==='agents'} onClick={()=>openPanel('agents')}><Icon name="activity" size={17}/><span>Agents</span>{approvalWaiting&&<span className="option-alert"/>}</button>
            {boxMode&&<button className="workspace-option" aria-label="Show project checkpoints" aria-pressed={panel==='checkpoints'} onClick={()=>openPanel('checkpoints')}><Icon name="document"/><span>{boxMode==='live'?'Box checkpoints':'Checkpoint rehearsal'}</span></button>}
            <button className="workspace-option" aria-label="Show activity" aria-pressed={panel==='activity'} onClick={()=>openPanel('activity')}><Icon name="activity"/><span>Activity</span></button>
            <button className="workspace-option" aria-label="Show requirements" aria-pressed={panel==='requirements'} onClick={()=>openPanel('requirements')}><Icon name="lock"/><span>Requirements</span></button>
            {!PUBLIC_LIVE_DEMO&&modelClient&&modelStatus?.enabled&&<button className="workspace-option" aria-label="AI model settings" onClick={()=>{closeVoice();cancelModelText();setToolsOpen(false);setComposerOpen(false);setModelOpen(true);}}><Icon name="activity"/><span>AI model</span></button>}
            {designAvailable&&<button className="workspace-option" aria-label={designCap?.design?'Review structured design':'Create structured design'} aria-pressed={panel==='design'} onClick={()=>{clearSelection();setDesignSelected(false);setComposerOpen(false);openPanel('design');}}><Icon name="document" size={17}/><span>{designCap?.design?'Design':'Create design'}</span></button>}
            {ownedAvailable&&<button className="workspace-option" aria-label={ownedActive?'Close approved project':'Open approved project'} onClick={ownedActive?closeOwnedPreview:openOwnedPreview}><Icon name={ownedActive?'close':'document'}/><span>{ownedActive?'Close project':'Open project'}</span></button>}
            {ownedActive&&<button className="workspace-option" aria-label="Inspect project objects" onClick={()=>{setToolsOpen(false);safeReceipt(ownedBridge?'Hold and circle. On desktop, Shift-drag.':'Object selection is not connected to this preview.');}}><Icon name="pointer"/><span>Inspect objects</span></button>}
            {!PUBLIC_LIVE_DEMO&&visible.length>0&&!ownedActive&&<><span className="tiny-label options-rule">Canvas</span>{PUBLIC_FIXTURE&&<span className="gesture-hint">Hold and circle an object. On desktop, Shift-drag.</span>}{PUBLIC_FIXTURE&&allSurfaces.some(s=>s.id==='forme-notes')&&<button className="workspace-option" aria-label="Show design notes" onClick={()=>{setFocused('forme-notes');setToolsOpen(false);}}><Icon name="document"/><span>Design notes</span></button>}<button className="workspace-option" aria-label="Inspect objects" aria-pressed={mode==='inspect'} onClick={()=>{setMode('inspect');setToolsOpen(false);}}><Icon name="pointer"/><span>Inspect objects</span>{mode==='inspect'&&<Icon name="check" size={13}/>}</button>
            <button className="workspace-option" aria-label="Interact with preview" aria-pressed={mode==='interact'} onClick={()=>{setMode('interact');clearSelection();setToolsOpen(false);}}><Icon name="hand"/><span>Interact with preview</span>{mode==='interact'&&<Icon name="check" size={13}/>}</button>
            <button className="workspace-option" aria-label="Reset surface arrangement" onClick={()=>{reset();setFocused(null);setToolsOpen(false);}}><Icon name="layers"/><span>Arrange surfaces</span></button></>}
          </div>
        </div>
      </div>
    </header>
    <main className="workspace">
      <MerlinBackground variant="field" active={presence.phase==='working'||presence.phase==='recording'}/>
      {festive&&<ChristmasDecor/>}
      <section className={'canvas-stage'+(focused?' focus-mode':'')+(visible.length===0&&!ownedActive&&!publicRepo?' empty':'')} aria-label="Merlin canvas">
        {initialLoading?<div className="empty-canvas"><h1 className="sr-only">Opening workspace.</h1></div>
        :ownedActive&&ownedOpen?<OwnedProjectPreviewFrame client={ownedOpen.client} projectId={ownedOpen.projectId} projectRevision={ownedOpen.revision} valid={ownedProjectCurrent} onClose={closeOwnedPreview} onBridgeAvailable={setOwnedBridge} highlightFocus={highlightFocus} onPrivateFocus={value=>{privateFocus.current=value;setHighlightFocus(null);setActionProposal(null);}}/>
        :PUBLIC_LIVE_DEMO&&publicRepo?<PublicRepository action={publicRepo} edit={publicEdit} onSelection={value=>{publicFocus.current=value;setPublicEdit(null);}} collapsed={publicCollapsed} onToggle={()=>{publicFocus.current=null;setPublicEdit(null);setPublicCollapsed(v=>!v);}} onClose={()=>{publicFocus.current=null;setPublicEdit(null);setPublicRepo(null);}}/>
        :visible.length===0?<div className="empty-canvas"><h1 className="sr-only">Empty canvas</h1>{PUBLIC_LIVE_DEMO&&<div className="public-first-action"><p>{publicRepoLoading?'Opening the workspace…':'Try saying “Open OpenChess”'}</p><button type="button" className="example-link" disabled={publicRepoLoading} onClick={()=>void openPublicManual()}>{publicRepoLoading?'Opening OpenChess…':'Open OpenChess'} <Icon name="arrow" size={15}/></button></div>}{ownedAvailable&&<button type="button" className="example-link" onClick={openOwnedPreview}>Open project <Icon name="arrow" size={15} style={{transform:'rotate(90deg)'}}/></button>}{OWNER_REVIEW&&!ownedAvailable&&snapshot&&<span role="status" className="tiny-label">{ownedDiscovery?'No reviewed build available':'Opening workspace…'}</span>}{STAGING&&!OWNER_REVIEW&&stagingIdentity?.canCreateProject!==false&&client&&projects.length===0&&<button className="button primary" onClick={()=>setCreateOpen(true)}>Create workspace</button>}{!PUBLIC_LIVE_DEMO&&isFixture&&projects.some(p=>p.id==='local-forme')&&<button className="example-link" onClick={()=>void switchProject('local-forme')}>Open interactive example <Icon name="arrow" size={15} style={{transform:'rotate(90deg)'}}/></button>}</div>
        : <div className="surface-layout">{visible.map(surface=><SurfaceCard key={surface.id} surface={surface} mode={mode} selection={selectedCurrent} onSelect={selectObject} onClearSelection={clearSelection} onAction={(s,a,i)=>void applyAction(s,a,i)} busy={busy} fixture={isFixture} focused={focused===surface.id} collapsed={PUBLIC_LIVE_DEMO&&surface.id==='openchess-public-website'?publicCollapsed:undefined} onFocus={()=>PUBLIC_LIVE_DEMO&&surface.id==='openchess-public-website'?setPublicCollapsed(v=>!v):setFocused(v=>v===surface.id?null:surface.id)} position={positions[surface.id]||{x:0,y:0}} onMove={position=>move(surface.id,position)} content={PUBLIC_LIVE_DEMO&&surface.id==='openchess-public-website'?<iframe title="OpenChess live public website" className="preview-frame" src="https://openchess.omnmlr.me/" sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" allow="camera 'none'; microphone 'none'; geolocation 'none'"/>:STAGING&&surface.id===OWNER_DESIGN_SURFACE?<StructuredDesignSurface surface={surface} selectable={designAvailable&&designCap?.design?.pin.surfaceRevision===surface.revision&&designCap?.design?.pin.artifact.sha256===surface.artifact?.sha256} selected={designSelected&&panel==='design'} onSelect={selectDesign}/>:surface.id===WORKSPACE_PREVIEW_ID&&snapshot?<WorkspacePreviewFrame client={previewClient} snapshot={snapshot} status={scopedStatus}/>:undefined}/>)}</div>}
      </section>
      {inspectorOpen&&selectedCurrent&&selectedSurface&&<Inspector selection={selectedCurrent} surface={selectedSurface} busy={busy} feedback={boundFeedback?feedback:undefined} onClear={clearSelection} onClose={closeInspector} onApply={input=>void applyAction(selectedSurface,'preview.set-style',input)} onPropose={()=>void propose()}/>}
      {(panel==='activity'||panel==='requirements')&&<ActivityPanel panel={panel} events={snapshot?.events||[]} requirements={snapshot?.requirements||[]} surfaces={snapshot?.surfaces||[]} fixture={isFixture} canApprove={isFixture||snapshot?.role==='owner'} onClose={closePanel} busy={busy} onApprove={r=>void approve(r)}/>}
      {panel==='checkpoints'&&boxMode&&boxClient&&<BoxCheckpointPanel key={boxClient.projectId} client={boxClient} mode={boxMode} valid={boxValid} onClose={closePanel}/>}
      {snapshot&&<ManagedPanel key={snapshot.project.id} visible={panel==='agents'} snapshot={snapshot} client={client instanceof HttpWorkspace?client:null} status={scopedStatus} selection={selectedCurrent} onClose={closePanel} onClear={clearSelection} scopeGuard={scopeGuard} previewClient={previewClient} refreshWorkspace={refreshWorkspace} onObservedState={setObservedAgent}/>}
      {designClient&&designCap&&snapshot&&client instanceof HttpWorkspace&&<OwnerDesignPanel key={'structured:'+snapshot.project.id} client={designClient} workspace={client} cap={designCap} visible={panel==='design'&&designAvailable} selected={designSelected} onSelect={selectDesign} onClose={closePanel} scopeValid={designScopeValid} refreshCapability={refreshDesign} refreshWorkspace={()=>refreshWorkspace(designClient.scope.projectId)} onBusy={setDesignBusy}/>}
      {selectedCurrent&&!inspectorOpen&&!composerOpen&&panel===null&&<div className="quiet-selection" aria-label="Selected object"><button type="button" aria-label="Open selected object details" onClick={()=>setInspectorOpen(true)}><Icon name="pointer" size={15}/><span>{stringOf(selectedCurrent.properties.label,selectedCurrent.objectId).slice(0,55)}</span><Icon name="chevron" size={13}/></button><button className="icon-button" type="button" aria-label="Clear selection" onClick={clearSelection}><Icon name="close" size={14}/></button></div>}
      <div className="composer-zone" aria-label="Merlin controls">
        {receipt&&!error&&<div className="receipt" role="status"><Icon name="check" size={14}/>{receipt}<button className="icon-button" aria-label="Dismiss receipt" onClick={()=>setReceipt('')}><Icon name="close" size={13}/></button></div>}
        {error&&!connectOpen&&!createOpen&&<div className="receipt error-receipt" role="alert">{error}<button className="icon-button" aria-label="Dismiss error" onClick={()=>setError('')}><Icon name="close" size={14}/></button></div>}
        {approvalWaiting&&panel!=='agents'&&<button className="approval-callout" onClick={()=>{setPanel('agents');closeInspector();}}><span className="approval-pin"/> Review waiting approval <Icon name="arrow" size={13} style={{transform:'rotate(90deg)'}}/></button>}
        <div className="command-dock presence-dock" data-open={composerOpen?'true':'false'}>
          <button type="button" ref={presenceButton} className="presence-trigger" aria-label={bufferedCall||byokVoice?'Voice conversation status':scopedCallActive?'Local transport call status':callActive?'Call rehearsal status':composerOpen?'Collapse presence':'Open Merlin controls'} aria-expanded={composerOpen} aria-disabled={callActive||undefined} aria-keyshortcuts="Control+K Meta+K" title={composerOpen?'Return to compact presence':'Speak or type · Ctrl/⌘ K'} onClick={composerOpen?closeComposer:openComposer}><Presence state={presence} visible={!voiceOpen||PUBLIC_FIXTURE}/>{festive&&!voiceOpen&&<ChristmasSweater/>}{!composerOpen&&direction&&<span className="draft-pin" title="Unsent draft"/>}</button>
          {!composerOpen&&!callActive&&<button type="button" className="direct-voice-button" aria-label="Voice input" title={isFixture?'Voice input':'Speak to Merlin'} disabled={!snapshot||!client||voiceOpen||voiceChecking||modelSending} onClick={openVoiceInput}><Icon name="mic" size={18}/></button>}
          {!composerOpen?<div className="presence-caption compact-caption" role="status" aria-label="Merlin presence" data-state={presence.label} title={presence.label+' · '+presence.detail}><strong>Merlin</strong><span className="presence-status-line"><Icon name={presence.phase==='recording'?'mic':presence.phase==='review'?'lock':presence.phase==='confirmed'?'check':'activity'} size={12}/>{compactPresenceLabel(presence)}{direction&&<span className="sr-only"> · Draft kept</span>}</span><span className="sr-only">{presence.label} · {presence.detail}</span></div>:<form className="composer" aria-label="Merlin direction" onSubmit={modelUsable?askModel:submitDirection}>
          <div className="composer-top"><div className="presence-caption" role="status" aria-label="Merlin presence" data-state={presence.label} title={presence.detail}><strong>Merlin</strong><span className="presence-status-line">{compactPresenceLabel(presence)}</span><span className="sr-only">{presence.label} · {presence.detail}</span></div><button type="button" className="icon-button composer-collapse" aria-label="Collapse Merlin controls" aria-expanded="true" onClick={closeComposer}><Icon name="minus" size={19}/></button></div>
          {selectedCurrent&&<div className="composer-context"><span className="selection-pill"><Icon name="pointer" size={13}/>{stringOf(selectedCurrent.properties.label,selectedCurrent.objectId).slice(0,55)} · r{selectedCurrent.surfaceRevision}<button type="button" className="icon-button" aria-label="Clear composer selection" onClick={clearSelection}><Icon name="close" size={13}/></button></span></div>}
          <div className="composer-main">
          <textarea rows={2} ref={composer} value={direction} maxLength={4000} aria-label="Direction for Merlin" placeholder={modelUsable?'Ask Merlin':selectedCurrent?'What should change here?':'What shall we work on?'} onChange={e=>setDirection(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.form?.requestSubmit();}}}/>
          <button type="button" className="icon-button mic-button" aria-label="Voice input" title="Voice input" disabled={!snapshot||!client||voiceChecking||modelSending} onClick={openVoiceInput}><Icon name="mic" size={22}/></button>
          <button type="submit" className="send-button" aria-label={modelUsable?'Ask Merlin':'Submit direction'} disabled={busy||modelSending||!direction.trim()||!snapshot}><Icon name="send" size={24}/></button></div>
          <div className="composer-foot">{modelUsable?modelSending?'Merlin is thinking…':modelMode==='fixture'?'Local rehearsal':modelMode==='local-cpu'?(PUBLIC_LIVE_DEMO?'Local AI · workspace':'Local CPU test model'):'Model conversation':isFixture?'Preview only':'Not sent yet'}
          {modelUsable&&modelSending?<button className="text-button" type="button" onClick={cancelModelText}>Cancel</button>:modelUsable&&direction.trim()&&<button className="text-button" type="button" disabled={busy} onClick={submitDirection}>Record direction</button>}</div>
          {actionAffordance}
          {modelTextReply&&<div className="model-text-reply" role="status" style={{display:'flex',alignItems:'flex-start',justifyContent:'space-between',gap:8,padding:10,border:'1px solid #345263',borderRadius:12,maxHeight:128,overflowY:'auto',overflowWrap:'anywhere'}}><span>{modelTextReply.mode==='fixture'?'Rehearsal: ':modelTextReply.mode==='local-cpu'?'Local model: ':''}{modelTextReply.text}</span><button className="icon-button" type="button" aria-label="Dismiss Merlin reply" onClick={()=>setModelTextReply(null)}><Icon name="close" size={13}/></button></div>}
          {scopedCallAllowed?<button type="button" className="call-rehearsal-entry" onClick={openScopedCall}>Open local transport call</button>:callAllowed&&<button type="button" className="call-rehearsal-entry" onClick={()=>{setComposerOpen(false);sendCall({type:'join'});}}>Start local call rehearsal</button>}
        </form>}
        {bufferedCall&&<BufferedCallDock host={bufferedCall.host} mode={bufferedCall.mode} valid={currentBufferedScope} selection={()=>ownedProjectCurrent()?privateFocus.current:voiceSelection.current} stopRef={bufferedStop} onPresence={setBufferedPresence} onCorrection={async()=>{const scope=voiceScope.current;if(!scope||!currentBufferedScope())return;await refreshWorkspace(scope.projectId);if(voiceScope.current===scope&&currentBufferedScope()){setInspectorOpen(false);setPanel('requirements');safeReceipt('Direction saved for review.');}}} onEnd={()=>{closeVoice();requestAnimationFrame(()=>presenceButton.current?.focus({preventScroll:true}));}}/>}
        {byokVoice&&PUBLIC_LIVE_DEMO&&<PublicVoiceDock projectId={byokVoice.client.projectId} valid={currentBufferedScope} stopRef={bufferedStop} onPresence={setBufferedPresence} onWorkspaceOpen={openPublicAction} previewSelection={()=>publicFocus.current} onCapacity={()=>{void byokVoice.client.status().then(setModelStatus).catch(()=>{});}} onEnd={closeVoice}/>}
        {byokVoice&&!PUBLIC_LIVE_DEMO&&<BYOKVoiceDock mode={byokVoice.mode} valid={currentBufferedScope} action={actionAffordance}
          respond={async(text,signal)=>{if(!currentBufferedScope()||modelClient!==byokVoice.client)throw Error('Workspace changed.');
            const focus=ownedProjectCurrent()?privateFocus.current:null,run=epoch.current,scope=voiceScope.current;
            const current=()=>voiceScope.current===scope&&currentBufferedScope();
            setActionProposal(null);
            const response=await byokVoice.client.reply(text,focus??voiceSelection.current,signal).finally(()=>{void byokVoice.client.status().then(value=>{if(current()&&!signal.aborted)setModelStatus(value);}).catch(()=>{});});
            if(!current()||signal.aborted||response.source!==byokVoice.mode)throw Error('Model session changed.');
            presentAction(response.proposal,focus,byokVoice.client,run);
            return {reply:response.reply+(response.partial?' The answer was cut off.':'')};}}
          cancel={signal=>byokVoice.client.cancel(signal)}
          recordDirection={OWNER_REVIEW?async(text,eventId)=>{
            const scope=voiceScope.current;
            if(!scope||!currentBufferedScope()||!(scope.client instanceof HttpWorkspace))throw Error('Workspace changed.');
            const saved=await scope.client.appendEvent(scope.projectId,'user.direction',{text},eventId);
            if(saved.payload.text!==text)throw Error('Direction receipt did not match.');
            if(voiceScope.current!==scope||!currentBufferedScope())return;
            setSnapshot(old=>old?.project.id===scope.projectId?evolve(old,saved):old);
            setPanel('activity');safeReceipt('Direction recorded by Core; agent delivery is not yet confirmed.');
          }:undefined}
          stopRef={bufferedStop} onPresence={setBufferedPresence}
          onEnd={()=>{closeVoice();requestAnimationFrame(()=>presenceButton.current?.focus({preventScroll:true}));}}/>}
        {simulatedCallActive&&<CallRehearsalControls call={call} send={sendCall} onEnd={endCall}/>}
        {scopedCallActive&&scopedCallPin.current&&<ScopedCallWorkspaceControls key={scopedCallPin.current.generation} projectId={scopedCallPin.current.projectId} generation={scopedCallPin.current.generation} valid={scopedCallValid} stopRef={scopedCallStop} onPresence={setScopedCallPresence} onEnd={endCall}/>}
        </div>
      </div>
    </main>
    {!STAGING&&!PUBLIC_FIXTURE&&connectOpen&&<Modal title="Connect Merlin" onClose={()=>{setToken('');setConnectOpen(false);setError('');}}><p className="muted">Use the same-origin Core service. For local development, enter its explicitly configured fixture bearer token. The token is held only in this tab's memory.</p><form onSubmit={connect}><label className="field"><span>Local bearer (optional)</span><input value={token} type="password" autoComplete="off" aria-label="Local bearer token" placeholder="Leave empty for a signed-in session" onChange={e=>setToken(e.target.value)}/></label><button className="button primary full" disabled={connectionBusy}>Connect to Core</button></form><button className="button secondary full" disabled={connectionBusy} onClick={()=>void newFixture()}>Use local fixture instead</button>{error&&<p role="alert" className="error">{error}</p>}</Modal>}
    {createOpen&&stagingIdentity?.canCreateProject!==false&&<Modal title="New workspace" onClose={()=>{setCreateOpen(false);setNewTitle('');setError('');}}><form onSubmit={create}><label className="field"><span>Workspace name</span><input aria-label="Workspace name" value={newTitle} maxLength={140} required onChange={e=>setNewTitle(e.target.value)} placeholder="Give your workspace a name"/></label><button className="button primary full" disabled={busy||!newTitle.trim()}>Create workspace</button></form>{error&&<p role="alert" className="error">{error}</p>}</Modal>}
    {modelOpen&&modelClient&&modelStatus&&<Modal title="AI model" onClose={()=>setModelOpen(false)}><ModelSettings client={modelClient} status={modelStatus} onStatus={setModelStatus}/></Modal>}
    {voiceOpen&&snapshot&&voiceScope.current&&voiceScope.current.client===client&&voiceScope.current.epoch===epoch.current&&voiceScope.current.projectId===snapshot.project.id&&voiceScope.current.role===snapshot.role&&<VoicePanel
      projectId={voiceScope.current.projectId}
      client={voiceScope.current.client instanceof HttpWorkspace?voiceScope.current.client:null}
      owner={snapshot.project.id===voiceScope.current.projectId&&snapshot.role==='owner'}
      online={status==='live'} existingDraft={direction} compactExperience={PUBLIC_FIXTURE}
      scopeValid={()=>{const scope=voiceScope.current;return !!scope&&scope.epoch===epoch.current&&latestClient.current===scope.client&&snapRef.current?.project.id===scope.projectId&&snapRef.current?.role===scope.role;}}
      onClose={closeVoice} onPresence={setVoicePresence}
      onUse={text=>{
        const scope=voiceScope.current;
        if(!scope||scope.epoch!==epoch.current||latestClient.current!==scope.client||snapRef.current?.project.id!==scope.projectId||snapRef.current?.role!==scope.role||!text.trim())return false;
        const joined=direction?direction+'\n'+text:text;
        if(joined.length>4000)return false;
        setDirection(joined);return true;
      }}/>}
  </div>;
}
