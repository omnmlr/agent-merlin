/**
 * MERLIN / Light study 01
 * Original mathematical silk-ribbon sculpture. No shaders, geometry, textures,
 * code, or models imported from another project. The static fallback is also
 * original. The image is artistic atmosphere, not a live agent visualization.
 */
const PI=Math.PI,TAU=2*PI;
const anchor=[-.02,-1.03,.08];
const bands=[
  {width:.47,twist:1.27,phase:.14,tint:[216,223,239],points:[anchor,[-.58,-.45,.65],[-.46,.46,.77],[.35,1.22,-.23],[1.09,.83,-.32],[.93,.12,.55],[.18,-.6,.44],anchor]},
  {width:.36,twist:-1.06,phase:.91,tint:[222,226,239],points:[anchor,[-.72,-.46,-.51],[-1.32,.19,-.19],[-1.03,.64,.47],[-.24,.6,.77],[.5,.23,-.19],[.73,-.37,-.5],anchor]},
  {width:.4,twist:1.1,phase:-.59,tint:[192,204,228],points:[anchor,[-.14,-.32,.42],[.53,.14,.91],[1.42,.34,.08],[1.36,.82,-.38],[.82,.9,-.42],[.32,.17,-.68],anchor]},
  {width:.26,twist:1.56,phase:.23,tint:[237,238,244],points:[anchor,[.23,-.27,-.49],[-.24,.48,.16],[.29,.74,.67],[.77,.21,.06],[.17,-.56,.34],anchor]},
];
const mix=(a,b,t)=>a+(b-a)*t;
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
const len=(v)=>Math.hypot(...v)||1;
const unit=v=>{const n=len(v);return v.map(x=>x/n)};
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const subtract=(a,b)=>a.map((v,i)=>v-b[i]);
const wrapPoint=(points,i)=>points[clamp(i,0,points.length-1)];
function catmull(points,t) {
  const k=clamp(t,0,1)*(points.length-1),n=Math.min(Math.floor(k),points.length-2),f=k-n,f2=f*f,f3=f2*f;
  const a=wrapPoint(points,n-1),b=points[n],c=points[n+1],d=wrapPoint(points,n+2);
  return b.map((_,i)=>.5*((2*b[i])+(-a[i]+c[i])*f+(2*a[i]-5*b[i]+4*c[i]-d[i])*f2+(-a[i]+3*b[i]-3*c[i]+d[i])*f3));
}
function ribbonSection(band,t) {
  const p=catmull(band.points,t),tangent=unit(subtract(catmull(band.points,Math.min(1,t+.002)),catmull(band.points,Math.max(0,t-.002))));
  const normal=unit(cross(tangent,[.15,.07,1])),binormal=unit(cross(tangent,normal)),twist=t*TAU*band.twist+band.phase+.38*Math.sin(t*TAU);
  const width=band.width*Math.pow(Math.max(0,Math.sin(t*PI)),.72)*(.82+.18*Math.cos(t*TAU-1.1));
  return{p,n:normal.map((x,i)=>x*Math.cos(twist)+binormal[i]*Math.sin(twist)),width};
}
/** Point on a folded, tapered ribbon; pure and deterministic for QA. */
export function ribbonPoint(bandIndex,t,v) {
  const band=bands[bandIndex];if(!band||!Number.isFinite(t)||!Number.isFinite(v)||t<0||t>1||Math.abs(v)>1)throw new RangeError('Invalid ribbon coordinate');
  const {p,n,width}=ribbonSection(band,t);
  return p.map((x,i)=>x+n[i]*width*v);
}
function seeded(seed){let n=seed>>>0;return()=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return n/4294967296;};}
export function buildGeometry(compact=false){
  const random=seeded(0x4d45524c),samples=compact?74:106,count=compact?23:35;
  const strips=bands.map((band,index)=>{
    const sections=Array.from({length:samples+1},(_,i)=>ribbonSection(band,i/samples));
    const strands=Array.from({length:count},(_,j)=>{
      const v=j/(count-1)*2-1;
      return {v,edge:j===0||j===count-1,points:sections.map(({p,n,width})=>p.map((x,i)=>x+n[i]*width*v))};
    });
    return{index,tint:band.tint,strands};
  });
  const particles=Array.from({length:compact?230:440},()=>{
    const band=Math.floor(random()*bands.length),t=random(),v=random()*2-1;
    return {p:ribbonPoint(band,t,v),size:.3+Math.pow(random(),3)*1.12,alpha:.12+random()*.48,phase:random()*TAU};
  });
  const stars=Array.from({length:compact?26:58},()=>({x:random(),y:random(),size:.25+random()*.65,alpha:.1+random()*.38}));
  return{strips,particles,stars};
}
/** A camera projection with controlled parallax; no arbitrary scene resources. */
function makeProjector(view){
  const {w,h,time=0,px=0,py=0,compact=false}=view;
  const yaw=-.22+.075*Math.sin(time*.30)+px*.13,pitch=.075+py*.07;
  const cy=Math.cos(yaw),sy=Math.sin(yaw),cp=Math.cos(pitch),sp=Math.sin(pitch);
  const breath=1+.018*Math.sin(time*.55),wave=.023*Math.sin(time*.7);
  const scale=compact?Math.min(w*.28,h*.335):Math.min(w*.259,h*.277);
  const centerX=w*.5,centerY=h*.49;
  return p=>{
    const x=p[0]*breath,y=p[1]+wave*(.8+p[2]*.2),z=p[2];
    const rx=x*cy+z*sy,rz=-x*sy+z*cy;
    const ry=y*cp-rz*sp,depth=y*sp+rz*cp;
    const perspective=4.4/(4.4-depth);
    return[centerX+rx*scale*perspective,centerY-ry*scale*perspective,depth,perspective];
  };
}
export function projectPoint(p,view){return makeProjector(view)(p);}
function path(ctx,points,project,reverse=false){
  if(reverse){for(let i=points.length-1;i>=0;i--){const [x,y]=project(points[i]);ctx.lineTo(x,y);}return;}
  for(let i=0;i<points.length;i++){const [x,y]=project(points[i]);if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);}
}
const rgba=(rgb,a)=>'rgba('+rgb.join(',')+','+a+')';
function drawLight(ctx,geometry,view){
  const project=makeProjector(view);
  const {w,h,compact,time}=view;
  ctx.clearRect(0,0,w,h);ctx.globalCompositeOperation='source-over';
  const [ax,ay]=project(anchor);
  // Ambient pearlescent light, never a solid gradient-filled ball.
  const aura=ctx.createRadialGradient(ax,ay,3,ax,ay,Math.min(w,h)*.38);
  aura.addColorStop(0,'rgba(163,175,204,.19)');aura.addColorStop(.2,'rgba(143,160,195,.085)');aura.addColorStop(1,'rgba(125,142,173,0)');
  ctx.fillStyle=aura;ctx.fillRect(0,0,w,h);
  for(const star of geometry.stars){
    ctx.fillStyle=rgba([202,212,235],star.alpha*.68);ctx.fillRect(star.x*w,star.y*h,star.size,star.size);
  }
  // A broad, finely woven current intersects the anchor and recedes into
  // black at either side. The individual streamlines are generated locally.
  ctx.globalCompositeOperation='lighter';
  const flowCount=compact?12:27;
  for(let j=0;j<flowCount;j++){
    const v=j/(flowCount-1)-.5;ctx.beginPath();
    const start=ax-w*.75,finish=ax+w*.85;
    const wave=ctx.createLinearGradient(start,ay,finish,ay);
    wave.addColorStop(0,'rgba(160,176,213,0)');wave.addColorStop(.35,'rgba(192,203,227,.018)');
    wave.addColorStop(.49,rgba([223,230,245],.085+(.18*(1-Math.abs(v)*2))));
    wave.addColorStop(.62,'rgba(184,196,224,.032)');wave.addColorStop(1,'rgba(146,161,194,0)');
    ctx.strokeStyle=wave;ctx.lineWidth=j===Math.floor(flowCount/2)?.9:.48;
    for(let k=0;k<=100;k++){
      const s=k/100,x=mix(start,finish,s),q=(x-ax)/w,spread=1-Math.exp(-q*q*23);
      const y=ay+Math.sin(q*5+time*.11)*h*.082+v*spread*h*.15+q*q*h*.16;
      if(k===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);
    }ctx.stroke();
  }
  // Tapered glass-like surfaces and silver fibers. Multiple transparent
  // surfaces are intentionally visible through one another.
  for(const strip of geometry.strips){
    const first=strip.strands[0],last=strip.strands.at(-1);
    const sheen=ctx.createLinearGradient(ax-w*.15,ay+h*.1,ax+w*.22,ay-h*.45);
    sheen.addColorStop(0,rgba(strip.tint,.16));sheen.addColorStop(.22,rgba(strip.tint,.027));sheen.addColorStop(.56,rgba(strip.tint,.086));sheen.addColorStop(.78,rgba(strip.tint,.028));sheen.addColorStop(1,rgba(strip.tint,.046));
    ctx.globalCompositeOperation='source-over';ctx.beginPath();path(ctx,first.points,project);path(ctx,last.points,project,true);ctx.closePath();
    ctx.fillStyle=sheen;ctx.fill();
    ctx.globalCompositeOperation='lighter';
    // One gradient per ribbon rather than one per filament. Projector uses
    // precomputed camera coefficients, so per-vertex rotation avoids trig.
    const gradient=ctx.createLinearGradient(ax,ay+h*.08,ax+w*.07,ay-h*.50);
    gradient.addColorStop(0,rgba(strip.tint,.47));
    gradient.addColorStop(.17,rgba(strip.tint,.28));
    gradient.addColorStop(.40,rgba(strip.tint,.12));
    gradient.addColorStop(.64,rgba(strip.tint,.38));
    gradient.addColorStop(.88,rgba(strip.tint,.19));
    gradient.addColorStop(1,rgba(strip.tint,.025));
    ctx.strokeStyle=gradient;
    for(let j=0;j<strip.strands.length;j++){
      const strand=strip.strands[j],v=Math.abs(strand.v);
      ctx.globalAlpha=strand.edge?.96:.26+.40*Math.pow(v,2)+.06*Math.sin(j*1.7+strip.index);
      ctx.lineWidth=strand.edge?1.15:.68;
      ctx.beginPath();path(ctx,strand.points,project);ctx.stroke();
    }
    ctx.globalAlpha=1;
    // Specular highlights follow only a few selected surface creases. Layered
    // wide low-alpha strokes are cheaper than per-frame shadow-blur filters.
    for(const fraction of [.08,.83]){
      const strand=strip.strands[Math.floor((strip.strands.length-1)*fraction)];
      const segment=strand.points.slice(Math.floor(strand.points.length*.14),Math.floor(strand.points.length*.67));
      const from=project(segment[0]),to=project(segment.at(-1));
      const highlight=ctx.createLinearGradient(from[0],from[1],to[0],to[1]);
      highlight.addColorStop(0,rgba(strip.tint,0));highlight.addColorStop(.28,rgba(strip.tint,.10));highlight.addColorStop(.53,rgba([245,248,255],.27));highlight.addColorStop(.74,rgba(strip.tint,.09));highlight.addColorStop(1,rgba(strip.tint,0));
      ctx.strokeStyle=highlight;ctx.globalAlpha=.13;ctx.lineWidth=5.7;ctx.beginPath();path(ctx,segment,project);ctx.stroke();
      ctx.globalAlpha=.91;ctx.lineWidth=1.45;ctx.beginPath();path(ctx,segment,project);ctx.stroke();ctx.globalAlpha=1;
    }
  }
  // Surface-bound points give the sculpture a delicately particulate texture.
  for(const p of geometry.particles){
    const [x,y,depth]=project(p.p),alpha=p.alpha*1.38*(.77+.23*Math.sin(time*.7+p.phase))*(.66+.26*clamp((depth+1)/2,0,1));
    ctx.fillStyle=rgba([223,230,247],alpha);ctx.fillRect(x-p.size*.5,y-p.size*.5,p.size,p.size);
  }
  // Tiny convergence flare at the sculpture's original anchor.
  const glow=ctx.createRadialGradient(ax,ay,0,ax,ay,Math.min(w,h)*.14);
  glow.addColorStop(0,'rgba(254,254,255,.95)');glow.addColorStop(.025,'rgba(230,237,255,.69)');glow.addColorStop(.065,'rgba(205,219,249,.27)');
  glow.addColorStop(.23,'rgba(174,190,227,.065)');glow.addColorStop(1,'rgba(160,175,213,0)');
  ctx.fillStyle=glow;ctx.fillRect(ax-w*.17,ay-h*.17,w*.34,h*.34);
  const streak=ctx.createLinearGradient(ax-w*.15,ay,ax+w*.16,ay);
  streak.addColorStop(0,'rgba(215,226,250,0)');streak.addColorStop(.46,'rgba(215,226,250,.12)');streak.addColorStop(.5,'rgba(254,254,255,.83)');streak.addColorStop(.54,'rgba(215,226,250,.12)');streak.addColorStop(1,'rgba(215,226,250,0)');
  ctx.strokeStyle=streak;ctx.lineWidth=.9;ctx.beginPath();ctx.moveTo(ax-w*.15,ay+h*.028);ctx.lineTo(ax+w*.16,ay-h*.025);ctx.stroke();
  ctx.globalCompositeOperation='source-over';
  return [ax,ay];
}
// Persistent slow *presented frame cadence*, not one isolated scheduling stall.
export function persistentLag(samples,deltaMs){
  return deltaMs>100?Math.min(8,samples+1):Math.max(0,samples-1);
}
export function mountLightForm(canvas,host,onState=()=>{}){
  const ctx=canvas.getContext('2d',{alpha:true});if(!ctx){onState({available:false,paused:true,reduced:false,performance:false});return{pause(){},dispose(){}};}
  const media=window.matchMedia('(prefers-reduced-motion: reduce)');
  let userPaused=false,performancePaused=false,lagFrames=0,visible=true,disposed=false,frame=0,last=0,elapsed=.65,w=0,h=0,compact=false,geometry,pointerX=0,pointerY=0,aimX=0,aimY=0,frames=0,slowFrames=0,detailReduced=false;
  const paused=()=>userPaused||performancePaused||media.matches;
  const notify=()=>onState({available:true,paused:paused(),reduced:media.matches,performance:performancePaused});
  function paint(){
    if(disposed||!geometry||!w||!h)return;
    if(!paused()){pointerX=mix(pointerX,aimX,.055);pointerY=mix(pointerY,aimY,.055);}
    const [ax,ay]=drawLight(ctx,geometry,{w,h,time:elapsed,px:pointerX,py:pointerY,compact});
    host.style.setProperty('--presence-x',ax+'px');host.style.setProperty('--presence-y',ay+'px');
    canvas.dataset.frames=String(++frames);host.dataset.ready='true';
  }
  function stop(){if(frame)cancelAnimationFrame(frame);frame=0;last=0;}
  function schedule(){if(!frame&&!disposed&&!paused()&&visible&&document.visibilityState==='visible')frame=requestAnimationFrame(tick);}
  function tick(now){
    frame=0;if(disposed||paused()||!visible||document.visibilityState!=='visible'){last=0;return;}
    if(!last){last=now;paint();}
    else if(now-last>=30){
      const dt=now-last;
      lagFrames=persistentLag(lagFrames,dt);
      if(lagFrames>=8){
        performancePaused=true;stop();notify();return; // preserve the last good pose, don't paint another costly frame
      }
      if(!compact&&!detailReduced){
        slowFrames=dt>58?slowFrames+1:Math.max(0,slowFrames-1);
        if(slowFrames>=4){geometry=buildGeometry(true);detailReduced=true;canvas.dataset.detail='reduced';}
      }
      elapsed+=Math.min(.09,dt/1000);last=now;paint();
    }
    schedule();
  }
  function size(){
    if(disposed)return;
    const rect=host.getBoundingClientRect();w=Math.max(1,Math.round(rect.width));h=Math.max(1,Math.round(rect.height));
    const dpr=Math.min(window.devicePixelRatio||1,1.7),tier=w<680||h<465;
    if(!geometry||tier!==compact){compact=tier;geometry=buildGeometry(compact||detailReduced);canvas.dataset.detail=compact||detailReduced?"reduced":"full";}
    canvas.width=Math.ceil(w*dpr);canvas.height=Math.ceil(h*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);paint();schedule();
  }
  function motionChange(){stop();lagFrames=0;notify();schedule();}
  function pointer(event){if(paused()||!visible||event.pointerType==='touch')return;const rect=host.getBoundingClientRect();aimX=clamp((event.clientX-rect.left)/Math.max(1,rect.width)*2-1,-1,1);aimY=clamp((event.clientY-rect.top)/Math.max(1,rect.height)*2-1,-1,1);}
  const resize=new ResizeObserver(size);resize.observe(host);
  const intersection=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;if(visible)schedule();else stop();},{threshold:.025});intersection.observe(host);
  media.addEventListener('change',motionChange);document.addEventListener('visibilitychange',motionChange);
  window.addEventListener('pointermove',pointer,{passive:true});
  size();notify();
  return{pause(value){
    userPaused=Boolean(value);
    if(!userPaused){
      // Explicit user choice: resume from the same pose, discard timing
      // backlog, allow the device to be reassessed with the retained detail.
      performancePaused=false;lagFrames=0;slowFrames=0;aimX=pointerX;aimY=pointerY;
    }
    motionChange();
  },dispose(){disposed=true;stop();resize.disconnect();intersection.disconnect();
    media.removeEventListener('change',motionChange);document.removeEventListener('visibilitychange',motionChange);window.removeEventListener('pointermove',pointer);}};
}
