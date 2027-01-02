import {useState} from 'react';
import type {PublicRepositoryAction} from './public-repository';
import {Icon} from './icons';
import './public-repository.css';
export function PublicRepository({action,collapsed,onToggle,onClose}:{action:PublicRepositoryAction;collapsed:boolean;onToggle:()=>void;onClose:()=>void}){
  const [view,setView]=useState<'website'|'source'>('website');
  return <article className="public-repository" aria-label="OpenChess public repository">
    <header className="public-repository-header">
      <div className="public-repository-name" title="Live website preview and public repository README; Merlin cannot inspect or edit page elements."><span className="public-repository-dot"/><strong>OpenChess</strong><a href={'https://github.com/omnmlr/open-chess/tree/'+action.commit} target="_blank" rel="noreferrer" title={'View commit '+action.commit}>{action.commit.slice(0,7)}</a></div>
      <div className="public-repository-tools">
        {!collapsed&&<div className="public-repository-tabs" role="group" aria-label="OpenChess view"><button type="button" aria-pressed={view==='website'} onClick={()=>setView('website')}>Website</button><button type="button" aria-pressed={view==='source'} onClick={()=>setView('source')}>Source</button></div>}
        <button type="button" className="icon-button" title={collapsed?'Expand OpenChess':'Minimize OpenChess'} aria-label={collapsed?'Expand OpenChess':'Minimize OpenChess'} onClick={onToggle}><Icon name={collapsed?'arrow':'minus'} size={16}/></button>
        <button type="button" className="icon-button" title="Close OpenChess" aria-label="Close OpenChess" onClick={onClose}><Icon name="close" size={16}/></button>
      </div>
    </header>
    {!collapsed&&<div className="public-repository-content">
      <iframe title="OpenChess live public website" className="preview-frame" hidden={view!=='website'} src="https://openchess.omnmlr.me/" sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" allow="camera 'none'; microphone 'none'; geolocation 'none'"/>
      {view==='source'&&<section className="public-repository-source"><div className="public-repository-source-heading"><strong>README.md</strong><span>{action.freshness==='live'?'Fetched from public GitHub':'Saved source snapshot'}</span><a href={'https://github.com/omnmlr/open-chess/blob/'+action.commit+'/README.md'} target="_blank" rel="noreferrer">View original ↗</a></div><pre>{action.readme}</pre></section>}
    </div>}
  </article>;
}
