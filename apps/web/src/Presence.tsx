import {useEffect,useId,useRef,useState} from 'react';
import {mountPresence} from '@merlin/presence-visual';
import type {PresenceRenderer,PresenceState as ArtState} from '@merlin/presence-visual';
import type { PresenceState } from './presence';

/** Original code-native magical familiar fallback. Its little luminous body
 * is ambient art; state is only from actual Core/voice observations. */
export function Presence({state,visible=true,level=0}:{state:PresenceState;visible?:boolean;level?:number}){
  const artState:ArtState=state.phase==='recording'?'listening':state.phase==='working'?'working':state.phase==='review'?'approval':'idle';
  const current=useRef({state:artState,visible,level});current.current={state:artState,visible,level};
  const host=useRef<HTMLDivElement>(null),renderer=useRef<PresenceRenderer|null>(null);
  const [backend,setBackend]=useState<'fallback'|'webgl2'|'canvas2d'>('fallback');
  const [reduced,setReduced]=useState(false);
  useEffect(()=>{
    const node=host.current;if(!node)return;
    const media=window.matchMedia('(prefers-reduced-motion: reduce)');
    const motion=()=>setReduced(media.matches);motion();media.addEventListener('change',motion);
    let engine:PresenceRenderer|null=null;let observer:MutationObserver|undefined;
    try{
      engine=mountPresence(node,{state:current.current.state,layout:'compact',quality:'auto'});
      renderer.current=engine;engine.setVisible(current.current.visible);engine.setLevel(current.current.state==='listening'?current.current.level:0);
      const updateBackend=()=>{if(engine)setBackend(engine.metrics().renderer);};updateBackend();
      // The procedural package replaces its canvas on context loss. Reflect
      // the observed fallback backend rather than claiming WebGL stayed active.
      observer=new MutationObserver(updateBackend);observer.observe(node,{childList:true});
    }catch{node.replaceChildren();setBackend('fallback');}
    return()=>{observer?.disconnect();engine?.dispose();renderer.current=null;media.removeEventListener('change',motion);};
  },[]);
  useEffect(()=>{renderer.current?.setState(artState);renderer.current?.setLevel(artState==='listening'?level:0);renderer.current?.setVisible(visible);},[artState,level,visible]);
  const prefix=useId().replace(/[^a-zA-Z0-9]/g,'');
  const id=(name:string)=>prefix+name;
  const ref=(name:string)=>`url(#${id(name)})`;
  return <div className="presence" data-phase={state.phase} data-renderer={backend} data-motion={reduced?'reduced':'animated'} data-render-state={artState} aria-hidden="true" style={{visibility:visible?'visible':'hidden','--measured-level':state.phase==='recording'?Math.max(0,Math.min(1,level)):0} as React.CSSProperties}>
    <div className="presence-art" ref={host}/>
    {backend==='fallback'&&<svg className="wizard-fallback" viewBox="0 0 96 86" role="presentation" focusable="false">
      <defs>
        <linearGradient id={id('hood')} x1="0" y1="0" x2="1" y2="1"><stop stopColor="#79739b"/><stop offset=".42" stopColor="#302947"/><stop offset="1" stopColor="#141222"/></linearGradient>
        <linearGradient id={id('rim')} x1="0" y1="0" x2="1" y2="1"><stop stopColor="#ede4ff" stopOpacity=".86"/><stop offset=".5" stopColor="#b5a2e8" stopOpacity=".53"/><stop offset="1" stopColor="#5a4e80" stopOpacity=".65"/></linearGradient>
        <radialGradient id={id('aura')}><stop stopColor="#b6a4fa" stopOpacity=".44"/><stop offset="1" stopColor="#7e68ea" stopOpacity="0"/></radialGradient>
        <radialGradient id={id('core')} cx=".38" cy=".32" r=".76"><stop stopColor="#fffaff"/><stop offset=".32" stopColor="#d8d5ff"/><stop offset=".66" stopColor="#8980e8"/><stop offset=".87" stopColor="#7662bd" stopOpacity=".8"/><stop offset="1" stopColor="#24173e" stopOpacity=".9"/></radialGradient>
        <linearGradient id={id('spell')} x1="0" y1="0" x2="1" y2="1"><stop stopColor="#65d4fc"/><stop offset=".4" stopColor="#c5a0fb"/><stop offset=".8" stopColor="#f4a9c7"/><stop offset="1" stopColor="#f6e9bd"/></linearGradient>
      </defs>
      <g className="wizard-float">
        <ellipse className="wizard-glow" cx="47" cy="57" rx="35" ry="29" fill={ref('aura')}/>
        <path d="M37 36Q18 43 25 65L35 69Q39 76 48 75Q57 76 64 68L73 63Q76 49 58 36Z" fill={ref('hood')} stroke={ref('rim')} strokeWidth=".6"/>
        <path d="M30 68Q34 76 39 77Q42 78 43 72M54 72Q57 79 62 75L66 67" fill="#514666" stroke="#afa2d2" strokeWidth=".65" strokeLinecap="round"/>
        <path d="M31 45Q20 49 21 55Q25 61 31 57M65 45Q76 48 75 55Q73 60 67 57" fill={ref('hood')} stroke={ref('rim')} strokeWidth=".6"/>
        <circle className="wizard-body" cx="48" cy="57" r="17" fill={ref('core')} stroke="#e8d9ff" strokeWidth=".7"/>
        <circle className="wizard-spell" cx="48" cy="57" r="16.4" fill={ref('spell')} opacity=".10"/>
        <path d="M36 57Q37 46 48 44" fill="none" stroke="#fff" strokeOpacity=".86" strokeWidth="1.15" strokeLinecap="round"/>
        <path d="M38 64Q49 68 58 59" stroke="#e7daff" strokeOpacity=".55" strokeWidth=".8" fill="none" strokeLinecap="round"/>
        <ellipse cx="48" cy="32" rx="17" ry="12" fill="#12101f" stroke="#8e82b4" strokeWidth=".45"/>
        <path d="M29 31Q25 35 18 34Q25 39 44 39Q67 40 77 29Q69 33 62 30Q60 20 57 11Q55 6 45 6Q51 10 43 16L35 23Z" fill={ref('hood')} stroke={ref('rim')} strokeWidth=".9" strokeLinejoin="round"/>
        <path d="M20 34Q48 41 74 30" fill="none" stroke="#d6c5fb" strokeOpacity=".66" strokeWidth=".7" strokeLinecap="round"/>
        <path d="M33 31Q48 35 62 29" fill="none" stroke="#b3a1e3" strokeOpacity=".7" strokeWidth="1.2"/>
        <path d="M47 17l1.6 4 3.7.8-3 2.4.4 3.8-2.7-2-3.1 2 .6-3.8-3.1-2.4 4-.8Z" fill="#eaddff" stroke="#f8edff" strokeWidth=".45"/>
        <path d="M41 39q2.2-1.9 4.6 0m5.4 0q2.5-1.9 4.4 0" stroke="#f2e7ff" strokeWidth="1.55" strokeLinecap="round" fill="none"/>
        <g className="wizard-sparks" fill="#ede7ff"><path d="M16 49l1.3 3.1 3.1 1.1-3.1 1.1L16 58l-1-3.7-3.4-1.1 3.4-1.1z" opacity=".75"/><path d="M79 41l.9 2.5 2.5.8-2.5.8-.9 2.4-.8-2.4-2.4-.8 2.4-.8z" opacity=".62"/><circle cx="76" cy="66" r=".8"/><circle cx="24" cy="26" r=".7"/></g>
      </g>
    </svg>}
  </div>;
}
