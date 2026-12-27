import { useEffect, useRef } from 'react';
import { DOT_BASE_ALPHA, DOT_GREY, DOT_RADIUS, backgroundVariant, dotOpacity, gridSpacing, pixelRatio } from './background';
import type { BackgroundVariant } from './background';

type Point = {x:number;y:number};

/**
 * An inert renderer behind the trusted workspace, not a simulation of agent
 * progress. Field reacts to the pointer; Drift has a quiet organic current.
 * Both remain a true black, regular, tiny-dot grid at rest.
 */
export function MerlinBackground({variant,active=false}:{variant?:BackgroundVariant;active?:boolean}){
  const resolved=variant??backgroundVariant(window.location.search);
  const holder=useRef<HTMLDivElement>(null),canvas=useRef<HTMLCanvasElement>(null);
  const activeRef=useRef(active);
  useEffect(()=>{activeRef.current=active;},[active]);
  useEffect(()=>{
    const container=holder.current,element=canvas.current;
    if(!container||!element)return;
    const context=element.getContext('2d',{alpha:true});
    if(!context)return; // CSS static dot grid remains usable.
    const root=container.parentElement;
    if(!root)return;
    const motion=window.matchMedia('(prefers-reduced-motion: reduce)');
    let width=0,height=0,ratio=1,spacing=27,frame=0,lastFrame=-Infinity;
    let pointer:Point={x:0,y:0},pointerInside=false,pointerStrength=0,shift:Point={x:0,y:0};
    let pulse:{x:number;y:number;started:number}|undefined;
    let wasActive=activeRef.current, disposed=false;
    const origin=performance.now();
    // A single canvas and eight alpha buckets avoid needless layer
    // compositing or thousands of state changes per frame.
    const bins:Point[][]=Array.from({length:9},()=>[]);
    const setMotion=()=>{container.dataset.motion=motion.matches?'reduced':'animated';};
    const draw=(now:number)=>{
      if(width<=0||height<=0)return;
      const reduced=motion.matches;
      const targetStrength=pointerInside?1:0;
      if(!reduced){
        pointerStrength+=(targetStrength-pointerStrength)*0.12;
        if(Math.abs(targetStrength-pointerStrength)<0.005)pointerStrength=targetStrength;
      }else pointerStrength=0;
      const tx=!reduced&&resolved==='field'&&pointerInside?(pointer.x/width-0.5)*3.8:0;
      const ty=!reduced&&resolved==='field'&&pointerInside?(pointer.y/height-0.5)*3.8:0;
      shift.x+=(tx-shift.x)*0.12;shift.y+=(ty-shift.y)*0.12;
      if(reduced){shift={x:0,y:0};pulse=undefined;}
      if(activeRef.current&&!wasActive&&!reduced){
        // Actual foreground work, never a fabricated agent status.
        pulse={...(pointerInside?pointer:{x:width/2,y:height*0.62}),started:now};
      }
      wasActive=activeRef.current;
      if(pulse&&now-pulse.started>1050)pulse=undefined;
      const t=(now-origin)/1000;
      const state={variant:resolved,width,height,t,reducedMotion:reduced,
        pointer:resolved==='field'&&!reduced?{...pointer,strength:pointerStrength}:undefined,
        pulse:pulse?{x:pulse.x,y:pulse.y,age:now-pulse.started}:undefined};
      context.setTransform(ratio,0,0,ratio,0,0);
      context.clearRect(0,0,width,height);
      for(const bin of bins)bin.length=0;
      const anchorX=(width%spacing)*0.5+shift.x;
      const anchorY=(height%spacing)*0.5+shift.y;
      for(let y=anchorY-spacing;y<height+spacing;y+=spacing){
        for(let x=anchorX-spacing;x<width+spacing;x+=spacing){
          const a=dotOpacity(x,y,state);
          const bucket=Math.round((a-DOT_BASE_ALPHA)/(0.49-DOT_BASE_ALPHA)*8);
          bins[Math.max(0,Math.min(8,bucket))].push({x,y});
        }
      }
      bins.forEach((points,index)=>{
        if(!points.length)return;
        const a=DOT_BASE_ALPHA+(0.49-DOT_BASE_ALPHA)*index/8;
        context.fillStyle='rgba('+DOT_GREY+','+DOT_GREY+','+DOT_GREY+','+a+')';
        context.beginPath();
        for(const p of points){
          context.moveTo(p.x+DOT_RADIUS,p.y);
          context.arc(p.x,p.y,DOT_RADIUS,0,Math.PI*2);
        }
        context.fill();
      });
    };
    const tick=(now:number)=>{
      frame=0;
      if(disposed||motion.matches||document.hidden)return;
      // Idle: 12fps is sufficient for a slow current. Interaction: up to
      // 30fps. Canvas pixel density is capped for narrow/lower-power devices.
      const moving=resolved==='field'&&(pointerInside||pointerStrength>0.01||Math.abs(shift.x)+Math.abs(shift.y)>0.05);
      const cadence=(moving||pulse||activeRef.current)?33:83;
      if(now-lastFrame>=cadence){lastFrame=now;draw(now);}
      frame=requestAnimationFrame(tick);
    };
    const schedule=()=>{
      if(!disposed&&!motion.matches&&!document.hidden&&!frame)frame=requestAnimationFrame(tick);
    };
    const stop=()=>{if(frame){cancelAnimationFrame(frame);frame=0;}};
    const resize=()=>{
      const size=container.getBoundingClientRect();
      width=Math.max(0,Math.round(size.width));height=Math.max(0,Math.round(size.height));
      ratio=pixelRatio(window.devicePixelRatio);
      spacing=gridSpacing(width);
      element.width=Math.round(width*ratio);element.height=Math.round(height*ratio);
      draw(performance.now());
      if(width&&height)container.dataset.renderer='canvas';
    };
    const localPoint=(e:PointerEvent):Point=>{
      const bounds=container.getBoundingClientRect();
      return {x:Math.max(0,Math.min(width,e.clientX-bounds.left)),y:Math.max(0,Math.min(height,e.clientY-bounds.top))};
    };
    const move=(e:PointerEvent)=>{
      if(motion.matches||e.pointerType==='touch')return;
      pointer=localPoint(e);pointerInside=true;
    };
    const leave=()=>{pointerInside=false;};
    const press=(e:PointerEvent)=>{
      if(motion.matches||e.button!==0)return;
      const p=localPoint(e);pulse={...p,started:performance.now()};
    };
    const visibility=()=>{if(document.hidden)stop();else{draw(performance.now());schedule();}};
    const motionChange=()=>{stop();setMotion();draw(performance.now());schedule();};
    const observer=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(resize);
    observer?.observe(container);
    window.addEventListener('resize',resize);
    root.addEventListener('pointermove',move,{passive:true});
    root.addEventListener('pointerleave',leave,{passive:true});
    root.addEventListener('pointerdown',press,{passive:true});
    document.addEventListener('visibilitychange',visibility);
    motion.addEventListener('change',motionChange);
    setMotion();resize();schedule();
    return()=>{
      disposed=true;stop();observer?.disconnect();
      window.removeEventListener('resize',resize);
      root.removeEventListener('pointermove',move);root.removeEventListener('pointerleave',leave);root.removeEventListener('pointerdown',press);
      document.removeEventListener('visibilitychange',visibility);
      motion.removeEventListener('change',motionChange);
    };
  },[resolved]);
  return <div className="merlin-background" data-background={resolved} ref={holder} aria-hidden="true"><canvas ref={canvas} role="presentation"/></div>;
}
