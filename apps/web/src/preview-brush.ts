import {brushMotion,brushOpacity,BRUSH_LIFE_MS,BRUSH_MAX_POINTS,pixelRatio} from './background';
import type {BrushPoint} from './background';
type Point={x:number;y:number};
/** Original Merlin Background paint in a transparent, parent-owned layer.
 *  Selection hit testing is independent. No iframe scripts are needed. */
export function attachPreviewBrush(doc:Document){
 const motion=window.matchMedia('(prefers-reduced-motion: reduce)');
 const canvas=doc.createElement('canvas');canvas.setAttribute('aria-hidden','true');
 canvas.dataset.merlinBrush='true';canvas.style.cssText='position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2147483646';
 doc.body.append(canvas);const context=canvas.getContext('2d',{alpha:true});
 if(!context){canvas.remove();return null;}
 let width=0,height=0,ratio=1,frame=0,disposed=false,lastFrame=-Infinity;
 let stroke:BrushPoint[]=[],lastPoint:BrushPoint|undefined;
    const colors=[[36,110,249],[27,191,255],[68,149,250],[106,224,255]];
    const stamps=colors.map(rgb=>{
      const sprite=doc.createElement('canvas');sprite.width=128;sprite.height=128;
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

 const resize=()=>{const w=doc.documentElement.clientWidth,h=doc.documentElement.clientHeight;if(w===width&&h===height)return;width=w;height=h;ratio=pixelRatio(window.devicePixelRatio);canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);};
 const tick=(now:number)=>{frame=0;if(disposed)return;resize();if(now-lastFrame>=20||stroke.length===0){lastFrame=now;context.setTransform(ratio,0,0,ratio,0,0);context.clearRect(0,0,width,height);if(!motion.matches)paint(now);else stroke=[];}if(stroke.length)frame=requestAnimationFrame(tick);};
 const draw=(p:Point)=>{if(disposed||motion.matches)return;addPoint(p,performance.now());if(!frame)frame=requestAnimationFrame(tick);};
 return {enabled:()=>!motion.matches,begin:()=>{lastPoint=undefined;},draw,end:()=>{lastPoint=undefined;},dispose:()=>{disposed=true;if(frame)cancelAnimationFrame(frame);canvas.remove();}};
}
