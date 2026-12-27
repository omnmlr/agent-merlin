/**
 * Original second act: a projected 3D constellation, driven by the visitor's
 * scroll position. Decorative only; no remote assets or fake agent activity.
 */
const TAU=Math.PI*2,clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
const curves=[{a:1.38,b:.63,tilt:.57,axis:.2},{a:1.32,b:.72,tilt:-.56,axis:1.65},{a:1.04,b:.84,tilt:1.16,axis:2.15}];
export function orbitPoint(index,t,scroll=0,time=0){
  const c=curves[index];if(!c||![t,scroll,time].every(Number.isFinite))throw new RangeError('Invalid orbit point');
  const v=TAU*t,phase=scroll*.75+time*.08,rx=c.a*Math.cos(v),ry=c.b*Math.sin(v);
  const tilt=c.tilt+.24*Math.sin(scroll*2.1+c.axis),z=ry*Math.sin(tilt),y=ry*Math.cos(tilt);
  const yaw=c.axis+phase,cy=Math.cos(yaw),sy=Math.sin(yaw);
  return[rx*cy+z*sy,y+.1*Math.cos(v*2+scroll),-rx*sy+z*cy];
}
export function orbitProjection(p,w,h,scroll=0){
  const a=-.20+clamp(scroll,-1,1)*.28,x=p[0],y=p[1]*Math.cos(a)-p[2]*Math.sin(a),z=p[1]*Math.sin(a)+p[2]*Math.cos(a);
  const pers=5/(5-z),s=Math.min(w*.28,h*.43);
  return[w*.5+x*s*pers,h*.5-y*s*pers,z];
}
function constellation(ctx,w,h,scroll,time,compact){
  ctx.clearRect(0,0,w,h);
  const n=compact?54:86;
  ctx.globalCompositeOperation='lighter';
  for(let c=0;c<curves.length;c++){
    const ps=[];
    for(let i=0;i<=n;i++)ps.push(orbitProjection(orbitPoint(c,i/n,scroll,time),w,h,scroll));
    for(let i=1;i<ps.length;i++){
      const a=ps[i-1],b=ps[i],depth=clamp((b[2]+1.6)/3.2,0,1);
      ctx.strokeStyle='rgba('+(c===1?'172,173,235':'205,216,241')+','+(.034+depth*.24)+')';
      ctx.lineWidth=.4+depth*.7;ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);ctx.stroke();
    }
    for(let i=0;i<3;i++){
      const t=((time*.023*(c+1)+i*.323+c*.19)%1+1)%1;
      const [x,y,z]=orbitProjection(orbitPoint(c,t,scroll,time),w,h,scroll),d=clamp((z+1.6)/3.2,.18,1),r=(1.05+1.5*d);
      const glow=ctx.createRadialGradient(x,y,0,x,y,8+5*d);
      glow.addColorStop(0,'rgba(221,228,255,'+(.30*d)+')');glow.addColorStop(1,'rgba(158,157,241,0)');
      ctx.fillStyle=glow;ctx.fillRect(x-15,y-15,30,30);
      ctx.fillStyle='rgba(224,233,255,'+(.38+d*.5)+')';ctx.beginPath();ctx.arc(x,y,r,0,TAU);ctx.fill();
    }
  }
  ctx.globalCompositeOperation='source-over';
}
export function mountJourney({canvases,card}){
  const media=matchMedia('(prefers-reduced-motion: reduce)');
  let reduced=media.matches,paused=false,disposed=false,scheduled=0,stamp=0,time=0,turn=0,frames=0;
  let pointer=null;
  const scenes=canvases.map(canvas=>({canvas,ctx:canvas.getContext('2d'),inView:false,w:0,h:0,compact:false}));
  const canAnimate=()=>!disposed&&!reduced&&!paused&&document.visibilityState==='visible'&&(scenes.some(s=>s.inView)||cardInView);
  let cardInView=false;
  function resize(){
    for(const s of scenes){
      if(!s.ctx)continue;
      const r=s.canvas.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,1.5);
      s.w=r.width;s.h=r.height;s.compact=wIsCompact();
      s.canvas.width=Math.max(1,Math.round(r.width*dpr));s.canvas.height=Math.max(1,Math.round(r.height*dpr));
      s.ctx.setTransform(dpr,0,0,dpr,0,0);
    }
    draw(true);wake();
  }
  function wIsCompact(){return innerWidth<761;}
  function progress(el){
    const r=el.getBoundingClientRect();
    return clamp((innerHeight*.5-(r.top+r.height*.5))/Math.max(innerHeight*.72,r.height*.65),-1,1);
  }
  function draw(still=false){
    for(const s of scenes){
      if(!s.ctx||(!s.inView&&!still))continue;
      const p=reduced?0:progress(s.canvas);
      constellation(s.ctx,s.w,s.h,p,time,s.compact);
      s.canvas.dataset.frames=String(++frames);
      s.canvas.dataset.scroll=p.toFixed(3);
    }
    if(card){
      const r=card.getBoundingClientRect(),enter=clamp((r.top-innerHeight*.2)/(innerHeight*.72),0,1);
      const editing=card.matches(':focus-within')||!!pointer?.controls;
      const x=reduced||paused||editing||wIsCompact()?0:(enter*5+(pointer?pointer.y*1.65:0));
      const y=reduced||paused||editing||wIsCompact()?0:(pointer?pointer.x*-2.1:enter*-2.7);
      card.style.setProperty('--depth-x',x.toFixed(2)+'deg');
      card.style.setProperty('--depth-y',y.toFixed(2)+'deg');
      card.style.setProperty('--depth-ypos',reduced||paused||wIsCompact()? '0px':(enter*11).toFixed(1)+'px');
      if(pointer){card.style.setProperty('--reflection-x',((pointer.x+1)*50).toFixed(1)+'%');card.style.setProperty('--reflection-y',((pointer.y+1)*50).toFixed(1)+'%');}
    }
  }
  function tick(t){
    scheduled=0;if(!canAnimate())return;
    if(!stamp||t-stamp>=42){
      time+=stamp?Math.min(.10,(t-stamp)/1000):.04;stamp=t;turn++;draw();
    }
    wake();
  }
  function stop(){if(scheduled)cancelAnimationFrame(scheduled);scheduled=0;stamp=0;}
  function wake(){if(canAnimate()){if(!scheduled)scheduled=requestAnimationFrame(tick);}else stop();}
  const observer=new IntersectionObserver(entries=>{
    for(const e of entries){
      const s=scenes.find(q=>q.canvas===e.target);
      if(s)s.inView=e.isIntersecting;
      else if(e.target===card)cardInView=e.isIntersecting;
    }
    if(!canAnimate())draw(true);
    wake();
  },{rootMargin:'35px'});
  for(const s of scenes)observer.observe(s.canvas);
  if(card)observer.observe(card);
  const size=new ResizeObserver(resize);for(const s of scenes)size.observe(s.canvas);
  const onMedia=()=>{reduced=media.matches;if(reduced){time=0;draw(true);}wake();};
  const onScroll=()=>{if(reduced||paused) return;wake();};
  const onMove=e=>{
    if(e.pointerType==='touch'||reduced||paused)return;
    const r=card.getBoundingClientRect();
    pointer={x:clamp((e.clientX-r.left)/r.width*2-1,-1,1),y:clamp((e.clientY-r.top)/r.height*2-1,-1,1),controls:!!e.target.closest('.proof-controls,a,button,input')};
    wake();
  };
  const onLeave=()=>{pointer=null;wake();};
  const onVisibility=()=>wake();
  media.addEventListener('change',onMedia);document.addEventListener('visibilitychange',onVisibility);
  window.addEventListener('scroll',onScroll,{passive:true});
  card?.addEventListener('pointermove',onMove,{passive:true});card?.addEventListener('pointerleave',onLeave);
  resize();
  return{pause(next){paused=Boolean(next);if(paused){stop();draw(true);}else wake();},dispose(){
    disposed=true;stop();observer.disconnect();size.disconnect();
    media.removeEventListener('change',onMedia);document.removeEventListener('visibilitychange',onVisibility);
    window.removeEventListener('scroll',onScroll);card?.removeEventListener('pointermove',onMove);card?.removeEventListener('pointerleave',onLeave);
  }};
}
