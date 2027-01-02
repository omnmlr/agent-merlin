import {useEffect,useRef,useState} from 'react';
import type {PublicRepositoryAction,PublicPreviewSelection,PublicPreviewEdit,PreviewID} from './public-repository';
import {Icon} from './icons';
import {attachPreviewBrush} from './preview-brush';
import './public-repository.css';
const selector='[data-preview-id]',ids=['explore','research','arena','connect'];
type Point={x:number;y:number};
function visible(e:HTMLElement){const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.top<e.ownerDocument.documentElement.clientHeight&&r.bottom>0;}
function hit(doc:Document,p:Point[]):HTMLElement|null{
 const last=p[p.length-1],first=p[0];if(!last||!first)return null;
 if(Math.max(...p.map(x=>Math.hypot(x.x-first.x,x.y-first.y)))<8)return doc.elementFromPoint(last.x,last.y)?.closest<HTMLElement>(selector)||null;
 const xs=p.map(x=>x.x),ys=p.map(x=>x.y),b={l:Math.min(...xs),r:Math.max(...xs),t:Math.min(...ys),b:Math.max(...ys)};
 const cx=(b.l+b.r)/2,cy=(b.t+b.b)/2;
 return Array.from(doc.querySelectorAll<HTMLElement>(selector)).filter(visible).map(e=>{const r=e.getBoundingClientRect(),o=Math.max(0,Math.min(r.right,b.r)-Math.max(r.left,b.l))*Math.max(0,Math.min(r.bottom,b.b)-Math.max(r.top,b.t));return {e,score:o/(r.width*r.height)-.001*Math.hypot(cx-(r.left+r.right)/2,cy-(r.top+r.bottom)/2)};}).filter(a=>a.score>0).sort((a,b)=>b.score-a.score)[0]?.e||null;
}
export function PublicRepository({action,edit,onSelection,collapsed,onToggle,onClose}:{action:PublicRepositoryAction;edit:PublicPreviewEdit|null;onSelection:(value:PublicPreviewSelection|null)=>void;collapsed:boolean;onToggle:()=>void;onClose:()=>void}){
 const [view,setView]=useState<'website'|'live'|'source'>('website'),[notice,setNotice]=useState(''),[selectEnabled,setSelectEnabled]=useState(true);
 const frame=useRef<HTMLIFrameElement>(null),cleanup=useRef<(()=>void)|undefined>(undefined),selected=useRef<PublicPreviewSelection|null>(null);
 const edits=useRef<Partial<Record<PreviewID,string|null>>>({}),listeners=useRef(onSelection),enabled=useRef(selectEnabled);
 listeners.current=onSelection;enabled.current=selectEnabled;
 const update=(value:PublicPreviewSelection|null)=>{selected.current=value;listeners.current(value);};
 const paint=(doc:Document)=>{for(const item of Array.from(doc.querySelectorAll<HTMLElement>(selector))){
 const key=item.dataset.previewId as PreviewID;
 if(key in edits.current){const change=edits.current[key];if(change===null){item.hidden=true;item.style.display='none';}else if(typeof change==='string')item.textContent=change;}
 item.style.outline=selected.current?.id===key&&visible(item)?'2px solid #76d8ff':'';item.style.outlineOffset='5px';item.style.borderRadius='4px';
 }};
 const bind=()=>{
 cleanup.current?.();const doc=frame.current?.contentDocument;if(!doc?.body)return;
 paint(doc);if(!doc.querySelector(selector)){setNotice('Editable source unavailable. Open the live site instead.');return;}
 const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('style','position:fixed;inset:0;width:100%;height:100%;z-index:2147483647;pointer-events:none;overflow:visible');
 const line=doc.createElementNS('http://www.w3.org/2000/svg','polyline');line.setAttribute('stroke','#72dfff');line.setAttribute('stroke-width','3');line.setAttribute('fill','none');line.setAttribute('stroke-linecap','round');line.setAttribute('stroke-linejoin','round');svg.append(line);doc.body.append(svg);
 const brush=attachPreviewBrush(doc);
 let points:Point[]=[],active:number|null=null;const point=(e:PointerEvent)=>({x:e.clientX,y:e.clientY});
 const down=(e:PointerEvent)=>{if(!enabled.current||e.button!==0)return;active=e.pointerId;points=[point(e)];line.setAttribute('points','');brush?.begin();brush?.draw(point(e));if(e.pointerType==='mouse')e.preventDefault();try{doc.body.setPointerCapture(active);}catch{}};
 const move=(e:PointerEvent)=>{if(e.pointerId!==active){if(enabled.current&&e.pointerType==='mouse'&&brush?.enabled())brush.draw(point(e));return;}points.push(point(e));if(brush?.enabled()){brush.draw(point(e));line.setAttribute('points','');}else line.setAttribute('points',points.map(p=>p.x+','+p.y).join(' '));if(e.pointerType==='mouse')e.preventDefault();};
 const up=(e:PointerEvent)=>{if(e.pointerId!==active)return;points.push(point(e));const t=hit(doc,points);active=null;points=[];line.setAttribute('points','');brush?.end();const id=t?.dataset.previewId as PreviewID,label=t?.textContent?.trim();if(t&&ids.includes(id)&&label){update({kind:'public-preview-selection',id,label,nonce:crypto.randomUUID()});setNotice('Selected '+label+'. Say what you want to change.');}else{update(null);setNotice('Circle or tap a navigation link.');}paint(doc);};
 const cancel=()=>{active=null;points=[];line.setAttribute('points','');brush?.end();};
 const click=(e:MouseEvent)=>{if(e.target instanceof doc.defaultView!.Element&&(e.target as Element).closest('a'))e.preventDefault();};
 const leave=()=>brush?.end();doc.addEventListener('pointerleave',leave,true);doc.addEventListener('pointerdown',down,true);doc.addEventListener('pointermove',move,true);doc.addEventListener('pointerup',up,true);doc.addEventListener('pointercancel',cancel,true);doc.addEventListener('click',click,true);
 if(enabled.current)doc.body.style.touchAction='none';
 cleanup.current=()=>{doc.removeEventListener('pointerleave',leave,true);doc.removeEventListener('pointerdown',down,true);doc.removeEventListener('pointermove',move,true);doc.removeEventListener('pointerup',up,true);doc.removeEventListener('pointercancel',cancel,true);doc.removeEventListener('click',click,true);svg.remove();brush?.dispose();};
 };
 useEffect(()=>()=>cleanup.current?.(),[]);
 useEffect(()=>{const doc=frame.current?.contentDocument;if(doc?.body)doc.body.style.touchAction=selectEnabled?'none':'auto';},[selectEnabled]);
 useEffect(()=>{if(!edit||view!=='website'||collapsed)return;const focus=selected.current,doc=frame.current?.contentDocument;if(!focus||!doc||edit.nonce!==focus.nonce||edit.id!==focus.id||edit.label!==focus.label)return;
 const target=Array.from(doc.querySelectorAll<HTMLElement>(selector)).find(e=>e.dataset.previewId===edit.id&&visible(e)&&e.textContent?.trim()===focus.label);if(!target){setNotice('The selected link changed. Select it again.');update(null);return;}
 edits.current[edit.id]=edit.operation==='remove'?null:edit.newLabel!;update(null);paint(doc);
 setNotice(edit.operation==='remove'?focus.label+' removed in preview':focus.label+' renamed to '+edit.newLabel+' in preview');
 },[edit,view,collapsed]);
 const switchView=(value:typeof view)=>{update(null);setNotice('');setView(value);};
 return <article className="public-repository" aria-label="OpenChess public repository">
 <header className="public-repository-header"><div className="public-repository-name"><span className="public-repository-dot"/><strong>OpenChess</strong><a href={'https://github.com/omnmlr/open-chess/tree/'+action.commit} target="_blank" rel="noreferrer" title={'View repository commit '+action.commit}>{action.commit.slice(0,7)}</a></div>
 <div className="public-repository-tools">{!collapsed&&<div className="public-repository-tabs" role="group" aria-label="OpenChess view"><button type="button" aria-pressed={view==='website'} onClick={()=>switchView('website')}>Preview</button><button type="button" aria-pressed={view==='live'} onClick={()=>switchView('live')}>Live site</button><button type="button" aria-pressed={view==='source'} onClick={()=>switchView('source')}>Source</button></div>}
 <button type="button" className="icon-button" title={collapsed?'Expand OpenChess':'Minimize OpenChess'} aria-label={collapsed?'Expand OpenChess':'Minimize OpenChess'} onClick={()=>{update(null);onToggle();}}><Icon name={collapsed?'arrow':'minus'} size={16}/></button>
 <button type="button" className="icon-button" title="Close OpenChess" aria-label="Close OpenChess" onClick={()=>{update(null);onClose();}}><Icon name="close" size={16}/></button></div></header>
 {!collapsed&&<div className="public-repository-content" data-editable={view==='website'||undefined}>
 {view==='website'&&<><div className="public-preview-tools"><span>Editable preview · local changes</span><button type="button" aria-pressed={selectEnabled} onClick={()=>{setSelectEnabled(v=>!v);if(selectEnabled){update(null);const doc=frame.current?.contentDocument;if(doc)paint(doc);}}}><Icon name="pointer" size={13}/>{selectEnabled?'Select / circle':'Scroll'}</button><span className="public-preview-notice" role="status">{notice||'Circle or tap a navigation link'}</span>{Object.keys(edits.current).length>0&&<button type="button" onClick={()=>{edits.current={};update(null);setNotice('');if(frame.current)frame.current.src='/openchess-preview/index.html';}}>Reset</button>}</div>
 <iframe ref={frame} onLoad={bind} title="OpenChess editable website preview" className="preview-frame" src="/openchess-preview/index.html" sandbox="allow-same-origin" referrerPolicy="no-referrer" allow="camera 'none'; microphone 'none'; geolocation 'none'"/></>}
 {view==='live'&&<iframe title="OpenChess live public website" className="preview-frame" src="https://openchess.omnmlr.me/" sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" allow="camera 'none'; microphone 'none'; geolocation 'none'"/>}
 {view==='source'&&<section className="public-repository-source"><div className="public-repository-source-heading"><strong>README.md</strong><span>{action.freshness==='live'?'Fetched from public GitHub':'Saved source snapshot'}</span><a href={'https://github.com/omnmlr/open-chess/blob/'+action.commit+'/README.md'} target="_blank" rel="noreferrer">View original ↗</a></div><pre>{action.readme}</pre></section>}</div>}
 </article>;
}
