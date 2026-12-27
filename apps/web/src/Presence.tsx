import {useEffect,useRef,useState} from 'react';
import {mountPresence,APPROVED_ARTWORK_URL} from '@merlin/presence-visual';
import type {PresenceRenderer,PresenceState as ArtState} from '@merlin/presence-visual';
import type {PresenceState} from './presence';

/** The visual familiar uses the exact approved blue artwork, not a second
 * character. Its animation reflects actual Core/voice states only. */
export function Presence({state,visible=true,level=0}:{state:PresenceState;visible?:boolean;level?:number}){
  const artState:ArtState=state.phase==='recording'?'listening':state.phase==='working'?'working':state.phase==='review'?'approval':'idle';
  const current=useRef({state:artState,visible,level});current.current={state:artState,visible,level};
  const host=useRef<HTMLDivElement>(null),renderer=useRef<PresenceRenderer|null>(null);
  const [backend,setBackend]=useState<'fallback'|'webgl2'|'canvas2d'>('fallback');
  const [artwork,setArtwork]=useState<'loading'|'ready'|'error'>('loading');
  const [reduced,setReduced]=useState(false);
  useEffect(()=>{
    const node=host.current;if(!node)return;
    const media=window.matchMedia('(prefers-reduced-motion: reduce)');
    const motion=()=>setReduced(media.matches);motion();media.addEventListener('change',motion);
    let engine:PresenceRenderer|null=null;let observer:MutationObserver|undefined;
    try{
      engine=mountPresence(node,{state:current.current.state,layout:'compact',quality:'auto'});
      renderer.current=engine;engine.setVisible(current.current.visible);engine.setLevel(current.current.state==='listening'?current.current.level:0);
      const update=()=>{if(!engine)return;const m=engine.metrics();setBackend(m.renderer);setArtwork(m.artworkReady?'ready':m.artworkError?'error':'loading');};update();
      observer=new MutationObserver(update);observer.observe(node,{childList:true,subtree:true,attributes:true,attributeFilter:['data-artwork']});
    }catch{node.replaceChildren();setBackend('fallback');setArtwork('error');}
    return()=>{observer?.disconnect();engine?.dispose();renderer.current=null;media.removeEventListener('change',motion);};
  },[]);
  useEffect(()=>{renderer.current?.setState(artState);renderer.current?.setLevel(artState==='listening'?level:0);renderer.current?.setVisible(visible);},[artState,level,visible]);
  return <div className="presence" data-phase={state.phase} data-renderer={backend} data-artwork={artwork} data-motion={reduced?'reduced':'animated'} data-render-state={artState} aria-hidden="true" style={{visibility:visible?'visible':'hidden'}}>
    <div className="presence-art" ref={host}/>
    {artwork!=='ready'&&<img className="approved-wizard-fallback" src={APPROVED_ARTWORK_URL} alt="" draggable={false}/>}
  </div>;
}
