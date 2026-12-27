import {CanvasEngine} from './canvas.ts';
import {GLEngine,type DrawMetrics,type Engine} from './gl.ts';
import {clamp,interpolateState,stateFor,STATE_NAMES,type PresenceLayout,type PresenceQuality,type PresenceState,type ResolvedQuality} from './geometry.ts';

export type {PresenceLayout,PresenceQuality,PresenceState} from './geometry.ts';
export interface PresenceOptions {
  state?:PresenceState;
  layout?:PresenceLayout;
  quality?:PresenceQuality;
  /** Override system preference only for an explicit accessible host setting. */
  reducedMotion?:boolean;
  /** Force fallback for low-power hosts or verification. */
  backend?:'auto'|'canvas2d';
}
export interface PresenceMetrics extends DrawMetrics {
  renderer:'webgl2'|'canvas2d';
  layout:PresenceLayout;
  quality:ResolvedQuality;
  state:PresenceState;
  reducedMotion:boolean;
  visible:boolean;
  framesRendered:number;
  scheduled:boolean;
  width:number;
  height:number;
  pixels:number;
  dpr:number;
  lastFrameCpuMs:number;
  p95FrameCpuMs:number;
  observedFrameHz:number;
  fallbackReason:'none'|'forced'|'webgl-unavailable'|'webgl-initialization-failed'|'context-loss';
}
export interface PresenceRenderer {
  setState(state:PresenceState):void;
  /** A real host-measured normalized listening level. Never used outside listening. */
  setLevel(level:number):void;
  setVisible(visible:boolean):void;
  metrics():PresenceMetrics;
  dispose():void;
}
const valid=(v:unknown,options:readonly unknown[])=>options.includes(v);
const MAX_PIXELS=420_000;
const MAX_SIDE=2048;
export function pixelSize(width:number,height:number,dpr:number,quality:ResolvedQuality,layout:PresenceLayout):{width:number;height:number;dpr:number}{
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<1||height<1)return {width:1,height:1,dpr:1};
  const maxDpr=layout==='compact'?(quality==='high'?2:1.75):(quality==='high'?1.5:1);
  const scale=Math.max(Number.MIN_VALUE,Math.min(Math.max(.5,Number.isFinite(dpr)?dpr:1),maxDpr,MAX_SIDE/width,MAX_SIDE/height,Math.sqrt((layout==='compact'?90_000:quality==='high'?MAX_PIXELS:220_000)/(width*height))));
  return {width:Math.max(1,Math.min(MAX_SIDE,Math.floor(width*scale))),height:Math.max(1,Math.min(MAX_SIDE,Math.floor(height*scale))),dpr:scale};
}
function chooseQuality(options:PresenceOptions,layout:PresenceLayout,win:Window):ResolvedQuality{
  if(options.quality&&options.quality!=='auto')return options.quality;
  const nav=win.navigator as Navigator & {connection?:{saveData?:boolean};deviceMemory?:number};
  const limited=(nav.hardwareConcurrency||2)<=4||(nav.deviceMemory??8)<=4||nav.connection?.saveData||win.matchMedia('(pointer:coarse)').matches;
  return layout==='compact'||limited?'low':'high';
}
export function mountPresence(container:HTMLElement,options:PresenceOptions={}):PresenceRenderer{
  const doc=container.ownerDocument,win=doc.defaultView;
  if(!win)throw Error('Presence requires a browser document');
  const layout=options.layout??'compact';
  let state=options.state??'idle';
  if(!valid(layout,['hero','compact'])||!STATE_NAMES.includes(state)||
     options.quality!==undefined&&!valid(options.quality,['auto','high','low','static'])||
     options.backend!==undefined&&!valid(options.backend,['auto','canvas2d']))throw Error('Invalid presence options');
  const quality=chooseQuality(options,layout,win);
  const media=win.matchMedia('(prefers-reduced-motion: reduce)');
  let reduced=options.reducedMotion??media.matches;
  let disposed=false,hostVisible=true,intersecting=true,sized=false;
  let canvas:HTMLCanvasElement,engine:Engine;
  let fallbackReason:PresenceMetrics['fallbackReason']='none';
  let shape=stateFor(state),target=shape,level=0,phase=.29,time=2.7;
  let dpr=1,framesRendered=0,scheduled:number|null=null,lastDraw=0,lastTimestamp=0;
  let times:number[]=[],intervals:number[]=[];
  const newCanvas=()=>{
    const c=doc.createElement('canvas');
    c.setAttribute('aria-hidden','true');c.setAttribute('role','presentation');c.dataset.merlinPresence=layout;
    c.style.cssText='display:block;width:100%;height:100%;pointer-events:none;user-select:none;touch-action:none;';
    return c;
  };
  const setEngine=(forceCanvas=false)=>{
    canvas=newCanvas();
    if(!forceCanvas&&options.backend!=='canvas2d'){
      try{
        const gl=canvas.getContext('webgl2',{alpha:true,antialias:true,premultipliedAlpha:true,preserveDrawingBuffer:false,
          depth:false,stencil:false,powerPreference:'low-power',failIfMajorPerformanceCaveat:false});
        if(gl){engine=new GLEngine(gl,quality,layout);canvas.addEventListener('webglcontextlost',onContextLoss,false);}
        else {fallbackReason='webgl-unavailable';}
      }catch{
        fallbackReason='webgl-initialization-failed';
      }
    }else if(!forceCanvas){fallbackReason='forced';}
    // A canvas that attempted WebGL may not offer a 2D context; use a new node.
    if(!engine!||forceCanvas){
      canvas=newCanvas();
      const ctx=canvas.getContext('2d',{alpha:true});
      if(!ctx)throw Error('No supported presence canvas context');
      engine=new CanvasEngine(ctx,quality,layout);
    }
    container.appendChild(canvas);
  };
  const shouldAnimate=()=>!disposed&&sized&&hostVisible&&intersecting&&doc.visibilityState!=='hidden'&&!reduced&&quality!=='static';
  const canDraw=()=>!disposed&&sized&&hostVisible&&intersecting&&doc.visibilityState!=='hidden';
  function stop():void{if(scheduled!==null)win!.cancelAnimationFrame(scheduled);scheduled=null;lastTimestamp=0;lastDraw=0;}
  function remember(list:number[],v:number){list.push(v);if(list.length>100)list.shift();}
  function render(ts:number,dt:number,still=false):void{
    if(!canDraw())return;
    if(still){shape=target;}
    else {shape=interpolateState(shape,target,dt);time+=dt;phase+=dt*shape.flow;}
    if(lastDraw&&ts>=lastDraw&&ts-lastDraw<300)remember(intervals,ts-lastDraw);
    const start=win!.performance.now();engine.draw(time,phase,shape,dpr);remember(times,win!.performance.now()-start);
    lastDraw=ts;framesRendered++;
  }
  function animate(ts:number):void{
    scheduled=null;if(!shouldAnimate()){stop();return;}
    const maxHz=layout==='compact'?(state==='working'||state==='listening'?30:24)
      : engine.kind==='canvas2d'?(quality==='low'?18:24)
      : quality==='low'?30:state==='working'||state==='listening'?60:30;
    const enough=lastDraw===0||ts-lastDraw>=1000/maxHz-1.3;
    if(enough){
      const dt=lastTimestamp?clamp((ts-lastTimestamp)/1000,0,.1):1/maxHz;
      lastTimestamp=ts;render(ts,dt);
    }
    if(shouldAnimate())scheduled=win!.requestAnimationFrame(animate);
  }
  function wake(drawStill=false):void{
    if(!canDraw()){stop();return;}
    if(!shouldAnimate()){
      stop();if(drawStill)render(win!.performance.now(),0,true);
    }else if(scheduled===null){
      if(drawStill)render(win!.performance.now(),0,true);
      scheduled=win!.requestAnimationFrame(animate);
    }
  }
  function resize():void{
    if(disposed)return;
    const rect=container.getBoundingClientRect();
    sized=rect.width>=1&&rect.height>=1;
    if(!sized){stop();return;}
    const p=pixelSize(rect.width,rect.height,win!.devicePixelRatio,quality,layout);
    if(canvas.width!==p.width||canvas.height!==p.height){canvas.width=p.width;canvas.height=p.height;dpr=p.dpr;}
    wake(true);
  }
  function onContextLoss(event:Event):void{
    event.preventDefault();
    if(disposed||engine.kind!=='webgl2')return;
    stop();canvas.removeEventListener('webglcontextlost',onContextLoss);engine.dispose();canvas.remove();
    fallbackReason='context-loss';setEngine(true);resize();
  }
  function onMedia():void{
    if(options.reducedMotion!==undefined)return;
    reduced=media.matches;wake(true);
  }
  function onVisibility():void{wake(true);}
  setEngine();
  const resizeObserver=new ResizeObserver(resize);resizeObserver.observe(container);
  const intersectionObserver=new IntersectionObserver(entries=>{
    const current=entries.find(e=>e.target===container);if(!current)return;
    intersecting=current.isIntersecting;wake(true);
  },{threshold:0});intersectionObserver.observe(container);
  media.addEventListener('change',onMedia);doc.addEventListener('visibilitychange',onVisibility);
  win.addEventListener('resize',resize,{passive:true});
  resize();
  return {
    setState(next){
      if(!STATE_NAMES.includes(next))throw Error('Invalid presence state');
      if(disposed||state===next)return;
      level=0;state=next;target=stateFor(state,level);wake(true);
    },
    setLevel(next){
      if(disposed)return;
      level=clamp(Number.isFinite(next)?next:0,0,1);
      if(state==='listening'){target=stateFor(state,level);if(!shouldAnimate())wake(true);}
    },
    setVisible(value){if(disposed)return;hostVisible=Boolean(value);wake(true);},
    metrics(){
      const sorted=[...times].sort((a,b)=>a-b);
      const average=intervals.length?intervals.reduce((a,b)=>a+b,0)/intervals.length:0;
      return {renderer:engine.kind,layout,quality,state,reducedMotion:reduced,visible:canDraw(),framesRendered,scheduled:scheduled!==null,width:canvas.width,height:canvas.height,pixels:canvas.width*canvas.height,dpr,
        lastFrameCpuMs:times.at(-1)??0,p95FrameCpuMs:sorted[Math.min(sorted.length-1,Math.floor(sorted.length*.95))]??0,observedFrameHz:average?1000/average:0,fallbackReason,...engine.counts()};
    },
    dispose(){
      if(disposed)return;
      disposed=true;stop();resizeObserver.disconnect();intersectionObserver.disconnect();
      media.removeEventListener('change',onMedia);doc.removeEventListener('visibilitychange',onVisibility);win!.removeEventListener('resize',resize);
      canvas.removeEventListener('webglcontextlost',onContextLoss);engine.dispose();canvas.remove();
      times=[];intervals=[];
    },
  };
}
