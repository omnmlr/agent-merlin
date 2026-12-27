import { useEffect, useRef } from 'react';
import { DOT_BASE_ALPHA, DOT_GREY, DOT_RADIUS, backgroundVariant, dotOpacity, gridSpacing, pixelRatio, brushMotion, brushOpacity, BRUSH_LIFE_MS, BRUSH_MAX_POINTS } from './background';
import type { BackgroundVariant,BrushPoint } from './background';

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
    let wasActive=activeRef.current, disposed=false,lastMovement=-Infinity,touchId:number|null=null;
    let stroke:BrushPoint[]=[],lastPoint:BrushPoint|undefined;
    // Original lightweight, soft brush masks. Pre-render once, then sample
    // motion with a small bounded history. No texture downloads or large GPU buffers.
    const colors=[[36,110,249],[27,191,255],[68,149,250],[106,224,255]];
    const stamps=colors.map(rgb=>{
      const sprite=document.createElement('canvas');sprite.width=128;sprite.height=128;
      const g=sprite.getContext('2d');if(!g)return sprite;
      const gradient=g.createRadialGradient(64,64,0,64,64,64),[r,b,c]=rgb;
      gradient.addColorStop(0,`rgba(${r},${b},${c},.22)`);gradient.addColorStop(.25,`rgba(${r},${b},${c},.13)`);
      gradient.addColorStop(.55,`rgba(${r},${b},${c},.044)`);gradient.addColorStop(1,`rgba(${r},${b},${c},0)`);
      g.fillStyle=gradient;g.fillRect(0,0,128,128);return sprite;
    });
    const addPoint=(p:Point,now:number)=>{
      const next=brushMotion(lastPoint,p.x,p.y,now);if(!next.length)return;
      stroke=[...stroke,...next].slice(-BRUSH_MAX_POINTS);lastPoint=next.at(-1);
    };
    const paint=(now:number)=>{
      stroke=stroke.filter(point=>now-point.time<BRUSH_LIFE_MS);
      // Glowing soft paint follows the physical swipe. Fast motion elongates
      // the brush and the hue rolls only with actual distance travelled.
      for(const point of stroke){
        const fade=brushOpacity(now-point.time);if(!fade)continue;
        const radius=(width<600?33:46)*(1-.12*Math.min(point.speed,1.7));
        context.save();context.globalAlpha=fade*.66;context.translate(point.x,point.y);context.rotate(point.angle);
        context.scale(1+point.speed*.28,1);const mask=stamps[Math.floor(point.hue/23)%stamps.length];
        context.drawImage(mask,-radius,-radius,radius*2,radius*2);context.restore();
      }
      // The stream resolves into short luminous pixel fragments. A deterministic
      // cross-stream offset is sampled from the travelled distance, not randomness.
      context.save();context.lineCap='round';
      for(let i=0;i<stroke.length;i++){
        const b=stroke[i],age=now-b.time,fade=brushOpacity(age);
        if(!fade)continue;
        const core=Math.pow(Math.max(0,1-age/680),1.25),side=Math.sin(b.hue*.83)*(.8+age*.009);
        const px=b.x-Math.sin(b.angle)*side,py=b.y+Math.cos(b.angle)*side;
        context.fillStyle=`rgba(77,190,255,${fade*.63})`;
        const size=1.8+Math.max(0,1.4-b.speed)*.8;
        context.fillRect(Math.round(px),Math.round(py),size,size);
        if(core>.28){
          context.fillStyle=`rgba(160,231,255,${core*.82})`;
          context.fillRect(Math.round(b.x),Math.round(b.y),2.2,2.2);
          const a=stroke[i-1];if(a&&b.linked&&i%3!==0&&b.time-a.time<=210&&Math.hypot(b.x-a.x,b.y-a.y)<36){
            context.beginPath();context.moveTo(a.x,a.y);context.lineTo(b.x,b.y);context.strokeStyle=`rgba(54,163,255,${core*.27})`;context.lineWidth=1.5;context.stroke();
          }
        }
      }
      context.restore();
    };
    const origin=performance.now();
    // A single canvas and eight alpha buckets avoid needless layer
    // compositing or thousands of state changes per frame.
    const bins:Point[][]=Array.from({length:9},()=>[]);
    const setMotion=()=>{container.dataset.motion=motion.matches?'reduced':'animated';};
    const draw=(now:number)=>{
      if(width<=0||height<=0)return;
      const reduced=motion.matches;
      const targetStrength=pointerInside&&now-lastMovement<210?1:0;
      if(!reduced){
        pointerStrength+=(targetStrength-pointerStrength)*0.12;
        if(Math.abs(targetStrength-pointerStrength)<0.005)pointerStrength=targetStrength;
      }else pointerStrength=0;
      const tx=!reduced&&resolved==='field'&&pointerInside&&now-lastMovement<210?(pointer.x/width-0.5)*3.8:0;
      const ty=!reduced&&resolved==='field'&&pointerInside&&now-lastMovement<210?(pointer.y/height-0.5)*3.8:0;
      shift.x+=(tx-shift.x)*0.12;shift.y+=(ty-shift.y)*0.12;
      if(reduced){shift={x:0,y:0};pulse=undefined;stroke=[];lastPoint=undefined;}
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
      // A faint straight neutral lattice and brighter intersection dots are
      // genuinely visible on black, including reduced-motion displays.
      context.beginPath();context.strokeStyle='rgba(180,180,180,.082)';context.lineWidth=1;
      for(let x=anchorX-spacing;x<width+spacing;x+=spacing){const q=Math.floor(x)+.5;context.moveTo(q,0);context.lineTo(q,height);}
      for(let y=anchorY-spacing;y<height+spacing;y+=spacing){const q=Math.floor(y)+.5;context.moveTo(0,q);context.lineTo(width,q);}
      context.stroke();
      if(!reduced&&resolved==='field')paint(now);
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
      const moving=resolved==='field'&&(stroke.length>0||pointerStrength>0.01||now-lastMovement<210||Math.abs(shift.x)+Math.abs(shift.y)>0.05);
      const cadence=(moving||pulse||activeRef.current)?(width<600?33:20):83;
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
    const eligible=(e:PointerEvent)=>!motion.matches&&e.isPrimary!==false&&!(e.target instanceof Element&&e.target.closest('button,input,textarea,select,summary,.inspector,.activity-panel,.modal,.surface-card'));
    const move=(e:PointerEvent)=>{
      if(!eligible(e)||e.pointerType==='touch'&&touchId!==e.pointerId){lastPoint=undefined;pointerInside=false;return;}
      const now=performance.now();pointer=localPoint(e);pointerInside=true;lastMovement=now;
      if(resolved==='field'){
        const samples=e.getCoalescedEvents?.()??[];
        if(samples.length){for(let i=0;i<samples.length;i++){const sample=samples[i],age=Math.max(0,e.timeStamp-sample.timeStamp);addPoint(localPoint(sample),now-age);}}
        else addPoint(pointer,now);
      }
    };
    const leave=()=>{pointerInside=false;lastPoint=undefined;};
    const press=(e:PointerEvent)=>{
      if(!eligible(e)||e.button!==0)return;
      if(e.pointerType==='touch'){touchId=e.pointerId;lastPoint=undefined;}
      const p=localPoint(e),now=performance.now();pulse={...p,started:now};pointer=p;pointerInside=true;lastMovement=now;
      if(resolved==='field')addPoint(p,now);
    };
    const end=(e:PointerEvent)=>{if(touchId===e.pointerId){touchId=null;leave();}};
    const visibility=()=>{if(document.hidden){stop();stroke=[];lastPoint=undefined;pointerInside=false;touchId=null;}else{draw(performance.now());schedule();}};
    const motionChange=()=>{stop();setMotion();draw(performance.now());schedule();};
    const observer=typeof ResizeObserver==='undefined'?undefined:new ResizeObserver(resize);
    observer?.observe(container);
    window.addEventListener('resize',resize);
    root.addEventListener('pointermove',move,{passive:true});
    root.addEventListener('pointerleave',leave,{passive:true});
    root.addEventListener('pointerdown',press,{passive:true});
    root.addEventListener('pointerup',end,{passive:true});root.addEventListener('pointercancel',end,{passive:true});
    document.addEventListener('visibilitychange',visibility);
    motion.addEventListener('change',motionChange);
    setMotion();resize();schedule();
    return()=>{
      disposed=true;stop();observer?.disconnect();
      window.removeEventListener('resize',resize);
      root.removeEventListener('pointermove',move);root.removeEventListener('pointerleave',leave);root.removeEventListener('pointerdown',press);root.removeEventListener('pointerup',end);root.removeEventListener('pointercancel',end);
      document.removeEventListener('visibilitychange',visibility);
      motion.removeEventListener('change',motionChange);
    };
  },[resolved]);
  return <div className="merlin-background" data-background={resolved} ref={holder} aria-hidden="true"><canvas ref={canvas} role="presentation"/></div>;
}
