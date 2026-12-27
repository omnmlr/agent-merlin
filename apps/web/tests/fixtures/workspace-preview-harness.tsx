import React,{useEffect,useMemo,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {HttpWorkspace} from '../../src/api';
import {WorkspacePreview} from '../../src/WorkspacePreview';
import {WorkspacePreviewClient} from '../../src/preview-client';
import type {Agent} from '../../src/managed';
import type {LinkStatus,WorkspaceSnapshot} from '../../src/types';
import '../../src/styles.css';

interface Config {token:string;project:string;session:string|null}
type Loaded={config:Config;snapshot:WorkspaceSnapshot;agent:Agent|null};
const hooks=window as unknown as {previewFixtureAttach:(config:Config)=>void;previewFixtureRefresh:()=>Promise<void>;previewFixtureStatus:(s:LinkStatus)=>void};
function Harness(){
  const [config,setConfig]=useState<Config|null>(null),[loaded,setLoaded]=useState<Loaded|null>(null);
  const [status,setStatus]=useState<LinkStatus>('live'),[error,setError]=useState('');
  const current=useRef(config);current.current=config;
  const api=useMemo(()=>config?new HttpWorkspace(config.token):null,[config]);
  const client=useMemo(()=>config?new WorkspacePreviewClient(config.token):null,[config]);
  async function refresh(){
    if(!api||!config)return;
    const snapshot=await api.getProject(config.project);
    const agent=snapshot.role==='owner'&&config.session?await api.getAgent(config.project,config.session):null;
    if(current.current===config)setLoaded({config,snapshot,agent});
  }
  hooks.previewFixtureAttach=input=>{setConfig(input);setStatus('live');setError('');};
  hooks.previewFixtureRefresh=refresh;hooks.previewFixtureStatus=setStatus;
  useEffect(()=>{void refresh().catch(()=>{if(current.current===config)setError('Fixture refresh failed');});},[config]);
  return <main style={{maxWidth:960,margin:'20px auto',padding:'0 16px'}}>
    <span className="tiny-label">Standalone component integration fixture</span>
    <h1>Managed workspace publication</h1>
    {error&&<p role="alert">{error}</p>}
    {loaded?.config===config&&loaded&&client?<WorkspacePreview client={client} snapshot={loaded.snapshot} agent={loaded.agent}
      status={status} refreshWorkspace={async project=>{if(project===config?.project)await refresh();}}/>:<p>Choose synthetic context.</p>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<Harness/>);
