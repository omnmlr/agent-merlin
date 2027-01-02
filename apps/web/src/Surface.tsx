import { useState } from 'react';
import type { ReactNode } from 'react';
import { WORKSPACE_PREVIEW_ID } from './preview-client';
import type { ActionDescriptor, Data, Selection, Surface } from './types';
import { asData, stringOf } from './types';
import { Icon } from './icons';
import { PreviewFrame, trustedPreviewPath } from './preview';
import type { PreviewMode } from './preview';

type ActionFn = (surface: Surface, actionId: string, input:Data)=>void;

function ActionControl({action,onRun,busy}:{action:ActionDescriptor;onRun:(input:Data)=>void;busy:boolean}){
  const properties=asData(action.inputSchema.properties);
  const required=Array.isArray(action.inputSchema.required)? action.inputSchema.required.map(String):[];
  const [values,setValues]=useState<Data>({});
  const entries=Object.entries(properties).slice(0,20);
  const supported=entries.every(([,schema])=>['string','number','integer','boolean'].includes(stringOf(asData(schema).type)) || Array.isArray(asData(schema).enum));
  const submit=(event:React.FormEvent)=>{
    event.preventDefault();
    const input:Data={};
    entries.forEach(([key,schema])=>{
      const p=asData(schema);const value=values[key];
      if(typeof value!=='undefined') input[key]=value;
      else if(p.type==='boolean'&&required.includes(key))input[key]=false;
      else if(Array.isArray(p.enum)&&required.includes(key)&&p.enum.length)input[key]=p.enum[0];
    });
    if(required.some(k=>!(k in input)))return;
    onRun(input);
  };
  if(!supported)return <div className="action-unsupported"><strong>{action.label}</strong><span>Complex input needs a specialized surface.</span></div>;
  return <form className="action-form" onSubmit={submit}>
    {entries.map(([key,schema])=>{
      const p=asData(schema); const title=stringOf(p.title,key);
      const value=values[key];
      return <label className="field" key={key}><span>{title}</span>
        {Array.isArray(p.enum)?<select value={String(value??p.enum[0]??'')} onChange={e=>{const candidate=p.enum as unknown[]; const found=candidate.find(v=>String(v)===e.target.value);setValues(v=>({...v,[key]:found??e.target.value}));}} required={required.includes(key)}>{p.enum.map(option=><option key={String(option)} value={String(option)}>{String(option)}</option>)}</select>
        :p.type==='boolean'?<input type="checkbox" checked={Boolean(value)} onChange={e=>setValues(v=>({...v,[key]:e.target.checked}))}/>
        :<input type={p.type==='number'||p.type==='integer'?'number':'text'} value={String(value??'')} min={typeof p.minimum==='number'?p.minimum:undefined} max={typeof p.maximum==='number'?p.maximum:undefined} maxLength={typeof p.maxLength==='number'?Math.min(p.maxLength,2000):2000} step={p.type==='integer'?1:'any'} required={required.includes(key)} onChange={e=>setValues(v=>({...v,[key]:e.target.value===''?undefined:p.type==='number'||p.type==='integer'?Number(e.target.value):e.target.value}))}/>}
      </label>;
    })}
    <button className="button secondary" type="submit" disabled={busy}>{action.label}</button>
  </form>;
}

function Simulator({surface,onSelect,onAction,busy,selection}:{surface:Surface;onSelect:(selection:Selection,quiet?:boolean)=>void;onAction:ActionFn;busy:boolean;selection:Selection|null}){
  const state=asData(surface.state); const turns=Array.isArray(state.turns)?state.turns.slice(-30):[];
  const report=asData(state.report); const checks=Array.isArray(report.checks)?report.checks:[];
  const [message,setMessage]=useState('');
  const has=(actionId:string)=>surface.actions.some(a=>a.id===actionId);
  const choose=(turn:Data,index:number)=>{
    const objectId=stringOf(turn.id,'turn-'+index);
    const actual=asData(turn.actual);const expected=asData(turn.expected);
    onSelect({projectId:surface.projectId,surfaceId:surface.id,objectId,surfaceRevision:surface.revision,properties:{
      label:'Message case',input:stringOf(turn.input),actualReply:stringOf(actual.reply),expectedReply:stringOf(expected.reply),
      actualReservation:actual.reservation??null,expectedReservation:expected.reservation??null,pass:turn.pass??null
    }});
  };
  const send=(event:React.FormEvent)=>{
    event.preventDefault();
    if(!message.trim()||busy)return;
    onAction(surface,'fixture.send-message',{message:message.trim()});setMessage('');
  };
  return <div className="simulator">
    <div className="sim-intro"><div><div className="tiny-label">Interactive test surface</div><h3>{surface.title}</h3></div><span className="small-chip">{state.mode==='synthetic_fixture'?'Synthetic fixture':'Observed state'}</span></div>
    <div className="sim-states"><div><span>Actual reservation</span><strong>{state.actualReservation===null?'None':String(state.actualReservation??'Unknown')}</strong></div><div><span>Expected reservation</span><strong>{state.expectedReservation===null?'None':String(state.expectedReservation??'Unknown')}</strong></div></div>
    <div className="sim-turns" aria-live="polite">
      {!turns.length&&<p className="muted">Send a message to test actual versus expected behavior.</p>}
      {turns.map((entry,index)=>{const turn=asData(entry),actual=asData(turn.actual),expected=asData(turn.expected);const key=stringOf(turn.id,'turn-'+index);return <button type="button" key={key} className={'sim-turn'+(selection?.objectId===key?' selected':'')} onClick={()=>choose(turn,index)} aria-label={'Inspect message '+stringOf(turn.input)}>
        <div className="sim-turn-top"><strong>{stringOf(turn.input,'Message')}</strong><span className={turn.pass===true?'good':turn.pass===false?'bad':'muted'}>{turn.pass===true?'Pass':turn.pass===false?'Mismatch':'Unverified'}</span></div>
        <div><span>Actual</span><p>{stringOf(actual.reply,'No observed reply')}</p></div><div><span>Expected</span><p>{stringOf(expected.reply,'No expected reply')}</p></div>
      </button>})}
    </div>
    {has('fixture.send-message')&&<form className="sim-compose" onSubmit={send}><input aria-label="Synthetic test message" placeholder="Try RESERVE CAMERA or CANCEL" value={message} onChange={e=>setMessage(e.target.value)} maxLength={240}/><button className="button primary" disabled={busy||!message.trim()}>Send</button></form>}
    <div className="sim-actions">{has('fixture.reset')&&<button className="button secondary" disabled={busy} onClick={()=>onAction(surface,'fixture.reset',{})}>Reset fixture</button>}{has('fixture.run-regression')&&<button className="button secondary" disabled={busy} onClick={()=>onAction(surface,'fixture.run-regression',{})}>Run checks</button>}</div>
    {typeof report.passed==='boolean'&&<div className="test-report"><div className="tiny-label">Regression report</div><strong className={report.passed?'good':'bad'}>{report.passed?'All checks passed':'Checks found a mismatch'}</strong>{checks.map((c,index)=>{const check=asData(c);return <p key={stringOf(check.id,String(index))}>{check.pass===true?'✓':'×'} {stringOf(check.title,'Check '+(index+1))}</p>})}</div>}
    {surface.actions.filter(a=>!['fixture.send-message','fixture.reset','fixture.run-regression'].includes(a.id)).map(action=><ActionControl key={action.id} action={action} busy={busy} onRun={input=>onAction(surface,action.id,input)}/>)}
  </div>;
}
export function SurfaceContent({surface,mode,selection,onSelect,onAction,onClearSelection,busy,fixture=false}:{
  surface:Surface;mode:PreviewMode;selection:Selection|null;onSelect:(selection:Selection,quiet?:boolean)=>void;onAction:ActionFn;busy:boolean;fixture?:boolean;onClearSelection?:()=>void
}){
  if(surface.id===WORKSPACE_PREVIEW_ID)return <div className="empty-surface"><h3>Preview unavailable</h3><p>This publication requires the protected managed preview renderer.</p></div>;
  if(surface.kind==='preview')return <PreviewFrame surface={surface} mode={mode} selection={selection} onSelect={onSelect} onAction={onAction} onClearSelection={onClearSelection} localFixture={fixture&&surface.state.mode==='local-fixture'}/>;
  if(surface.kind==='simulator')return <Simulator surface={surface} onSelect={onSelect} onAction={onAction} busy={busy} selection={selection}/>;
  if(surface.kind==='document')return <div className="surface-document"><span className="tiny-label">Document</span><p>{stringOf(surface.state.text,'No document content has been published.')}</p>{surface.actions.map(action=><ActionControl key={action.id} action={action} busy={busy} onRun={input=>onAction(surface,action.id,input)}/>)}</div>;
  if(surface.kind==='media'){
    const uri=surface.artifact&&trustedPreviewPath(surface.artifact.uri);
    if(!uri)return <div className="empty-surface"><h3>Media unavailable</h3><p>Waiting for a trusted, isolated artifact.</p></div>;
    return <div className="media-surface"><video controls preload="metadata" src={uri} aria-label={surface.title}/>{surface.actions.map(action=><ActionControl key={action.id} action={action} busy={busy} onRun={input=>onAction(surface,action.id,input)}/>)}</div>;
  }
  return <div className="generic-surface"><div className="tiny-label">{surface.kind==='tool'?'Registered tool':'Observed state'}</div><h3>{surface.title}</h3>
    {Object.entries(surface.state).slice(0,16).map(([key,value])=><div className="data-pair" key={key}><span>{key}</span><code>{typeof value==='string'?value:JSON.stringify(value)?.slice(0,500)}</code></div>)}
    {surface.actions.map(action=><ActionControl key={action.id} action={action} busy={busy} onRun={input=>onAction(surface,action.id,input)}/>)}
    {!surface.actions.length&&<p className="muted">No actions registered for this surface.</p>}
  </div>;
}

export interface Position { x:number; y:number }
export function SurfaceCard({surface,mode,selection,onSelect,onAction,onClearSelection,busy,fixture,focused,onFocus,position,onMove,content,collapsed}:{
  surface:Surface;mode:PreviewMode;selection:Selection|null;onSelect:(selection:Selection,quiet?:boolean)=>void;onAction:ActionFn;busy:boolean;fixture:boolean;onClearSelection?:()=>void;focused:boolean;onFocus:()=>void;position:Position;onMove:(position:Position)=>void;content?:ReactNode;collapsed?:boolean;
}){
  const [drag,setDrag]=useState<{x:number;y:number;originX:number;originY:number;minX:number;maxX:number;minY:number;maxY:number}|null>(null);
  const begin=(e:React.PointerEvent<HTMLButtonElement>)=>{
    if(focused||e.button!==0)return;
    const card=e.currentTarget.closest('.surface-card');const stage=card?.closest('.canvas-stage');
    if(!card||!stage)return;
    const a=card.getBoundingClientRect(),b=stage.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({x:e.clientX,y:e.clientY,originX:position.x,originY:position.y,minX:Math.min(position.x,position.x+b.left-a.left+10),maxX:Math.max(position.x,position.x+b.right-a.right-10),minY:Math.min(position.y,position.y+b.top-a.top+10),maxY:Math.max(position.y,position.y+b.bottom-a.bottom-10)});
  };
  const move=(e:React.PointerEvent<HTMLButtonElement>)=>{if(!drag)return;onMove({x:Math.round(Math.max(drag.minX,Math.min(drag.maxX,drag.originX+e.clientX-drag.x))),y:Math.round(Math.max(drag.minY,Math.min(drag.maxY,drag.originY+e.clientY-drag.y)))});};
  const keyboardMove=(e:React.KeyboardEvent<HTMLButtonElement>)=>{
    if(focused||!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key))return;
    e.preventDefault();const dx=e.key==='ArrowLeft'?-12:e.key==='ArrowRight'?12:0,dy=e.key==='ArrowUp'?-12:e.key==='ArrowDown'?12:0;
    const card=e.currentTarget.closest('.surface-card'),stage=card?.closest('.canvas-stage');
    if(!card||!stage)return;
    const a=card.getBoundingClientRect(),b=stage.getBoundingClientRect();
    if(a.left+dx<b.left+6||a.right+dx>b.right-6||a.top+dy<b.top+6||a.bottom+dy>b.bottom-6)return;
    onMove({x:position.x+dx,y:position.y+dy});
  };
  const isSelected=selection?.surfaceId===surface.id;
  return <article className={'surface-card '+surface.kind+(focused?' focused':'')+(isSelected?' active':'')+(drag?' dragging':'')+(collapsed?' collapsed':'')} data-surface={surface.id} style={focused?undefined:{transform:'translate('+position.x+'px,'+position.y+'px)'}}>
    <header className="surface-header">
      <button className="surface-drag" aria-label={'Move '+surface.title+' with pointer or arrow keys'} onPointerDown={begin} onPointerMove={move} onPointerUp={()=>setDrag(null)} onPointerCancel={()=>setDrag(null)} onLostPointerCapture={()=>setDrag(null)} onKeyDown={keyboardMove} title="Move surface (drag or arrow keys)"><span className="surface-dot"/><span>{surface.title}</span></button>
      <span className="surface-revision" title={'Surface revision '+surface.revision}>r{surface.revision}</span>
      <button className="icon-button focus-button" onClick={onFocus} aria-label={collapsed!==undefined?(collapsed?'Restore website':'Minimize website'):focused?'Exit surface focus':'Focus '+surface.title} aria-expanded={collapsed!==undefined?!collapsed:undefined} title={collapsed!==undefined?(collapsed?'Restore website':'Minimize website'):focused?'Exit focus':'Focus surface'}><Icon name={collapsed!==undefined?(collapsed?'focus':'minus'):focused?'collapse':'focus'} size={15}/></button>
    </header>
    <div className="surface-content" hidden={collapsed===true}>{content??<SurfaceContent surface={surface} mode={mode} selection={selection} onSelect={onSelect} onAction={onAction} onClearSelection={onClearSelection} busy={busy} fixture={fixture}/>}</div>
  </article>;
}
