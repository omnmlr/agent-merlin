/** Original procedural three-dimensional pixel field. Coordinates are actual
 * 3D geometry projected into Canvas 2D; the approved character is separate
 * bitmap artwork. This scene is decorative, not telemetry or model activity. */
const TAU=Math.PI*2;
const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
const mix=(a,b,t)=>a+(b-a)*t;
const fract=n=>n-Math.floor(n);
const seed=n=>fract(Math.sin(n*127.1+71.3)*43758.5453);
export function persistentLag(samples,delta){return delta>100?Math.min(8,samples+1):Math.max(0,samples-1);}
export function streamPoint(side,lane,t){
  if(![-1,1].includes(side)||!Number.isInteger(lane)||lane<0||!Number.isFinite(t)||t<0||t>1)throw new RangeError('Invalid stream coordinate');
  const phase=lane*.78,spread=(lane%7-3)*.12;
  const fade=Math.sin(t*Math.PI);
  return[
    side*((3.1+lane*.045)*Math.pow(1-t,1.4)+.27*Math.sin(TAU*t+phase)*fade),
    -.94+spread*(1-t)+.43*Math.sin(Math.PI*t)*Math.cos(phase)+.19*t,
    2.7-3.8*t+.37*Math.sin(t*TAU+phase)*fade
  ];
}
export function portalPoint(layer,t,time=0){
  if(!Number.isInteger(layer)||layer<0||![t,time].every(Number.isFinite))throw new RangeError('Invalid portal coordinate');
  const r=1.37+.185*layer,a=t*TAU+time*.13*(layer%2?1:-1);
  const x=r*Math.cos(a),y=r*.48*Math.sin(a)+.11,z=-1.22+.24*Math.cos(a*2+layer*.73);
  const yaw=.19+.14*Math.sin(layer*.61+time*.16),pitch=.18*Math.cos(layer*.7);
  return[x*Math.cos(yaw)+z*Math.sin(yaw),y*Math.cos(pitch)-z*Math.sin(pitch),-x*Math.sin(yaw)+z*Math.cos(yaw)+y*Math.sin(pitch)];
}
export function project3D(p,{w,h,yaw=0,pitch=.16,mode='hero',compact=false,progress=0}){
  if(!Array.isArray(p)||p.length!==3||!p.every(Number.isFinite)||![w,h,yaw,pitch,progress].every(Number.isFinite)||w<=0||h<=0)throw new RangeError('Invalid projection');
  const cy=Math.cos(yaw),sy=Math.sin(yaw),cx=Math.cos(pitch),sx=Math.sin(pitch);
  const rx=p[0]*cy+p[2]*sy,rz=-p[0]*sy+p[2]*cy;
  const ry=p[1]*cx-rz*sx,depth=p[1]*sx+rz*cx;
  const perspective=5.4/Math.max(1.4,5.4-depth);
  const scale=mode==='memory'?Math.min(w*(compact?.18:.13),h*(compact?.20:.38)):Math.min(w*(compact?.23:.155),h*.42);
  const centerX=mode==='memory'&&!compact?w*.76:w*.5;
  const centerY=mode==='memory'&&compact?h*.75:mode==='memory'?h*.51:h*.49+progress*h*.055;
  return[centerX+rx*scale*perspective,centerY-ry*scale*perspective,depth,perspective];
}
function line(ctx,points,v,color,width=.7){
  ctx.beginPath();for(let i=0;i<points.length;i++){const [x,y]=project3D(points[i],v);if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);}
  ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke();
}
const blue=(a)=>'rgba(31,105,255,'+a+')';
const cyan=(a)=>'rgba(70,222,255,'+a+')';
function drawHero(ctx,v,time,quality){
  const {w,h,compact,progress}=v;
  ctx.clearRect(0,0,w,h);
  const [ax,ay]=project3D([0,-.78,-.9],v);
  // Restrained cobalt light at the convergence point. Black remains black.
  const light=ctx.createRadialGradient(ax,ay,0,ax,ay,Math.min(w*.39,h*.72));
  light.addColorStop(0,'rgba(15,82,255,.14)');light.addColorStop(.27,'rgba(11,54,182,.063)');light.addColorStop(1,'rgba(0,0,0,0)');
  ctx.fillStyle=light;ctx.fillRect(0,0,w,h);
  // Ground plane, with lines vanishing into perspective rather than a flat grid.
  for(let x=-6;x<=6;x+=compact?.8:.58)line(ctx,[[x,-1.1,-5],[x,-1.1,3.2]],v,blue(.19),.7);
  for(let z=-4.4;z<=3.2;z+=compact?.65:.48)line(ctx,[[-6,-1.1,z],[6,-1.1,z]],v,blue(.075+.085*clamp((z+4.4)/7.6,0,1)),.7);
  const units=[];
  const layers=quality==='low'?5:8,ringCount=quality==='low'?42:74;
  // Discrete, rotating data rings behind Merlin, not continuous ribbons.
  for(let l=0;l<layers;l++)for(let i=0;i<ringCount;i++){
    const t=i/ringCount;
    if(seed(i+l*131)<.16)continue;
    const wave=(Math.sin(t*TAU*3-time*.6+l*.6)+1)/2;
    const p=portalPoint(l,t,time+progress*2.1);
    units.push({p,size:.9+1.5*wave,alpha:.13+.28*wave+.065*seed(i+l*9),hot:seed(i+l*77)>.9,halo:false});
  }
  const laneCount=quality==='low'?10:19,lanePixels=quality==='low'?20:31;
  // Coherent streaming pixels, entering from both sides with a distinct
  // perspective flow into the same focal area. Disconnected from agent events.
  for(const side of [-1,1])for(let lane=0;lane<laneCount;lane++){
    const step=1/lanePixels,drift=time*(.052+seed(lane+9)*.065)+seed(lane+side*21);
    if(lane%3===0){
      const points=Array.from({length:20},(_,i)=>streamPoint(side,lane,i/19));
      line(ctx,points,v,blue(.12),.8);
    }
    for(let i=0;i<lanePixels;i++){
      const t=fract(i*step+drift);
      const p=streamPoint(side,lane,t),u=seed(lane*397+i*7);
      const pulse=.30+.70*Math.pow(Math.sin(t*5.6+time*.55+lane*.7),2);
      units.push({p,size:.85+u*2.4+(lane%5===0?.45:0),alpha:(.25+u*.53)*pulse,hot:u>.8,halo:u>.94});
    }
  }
  // A restrained set of original stars in depth helps the black stage read
  // as a spatial environment without building a dense texture.
  const stars=quality==='low'?42:84;
  for(let i=0;i<stars;i++){
    const p=[(seed(i+581)-.5)*7.3,(seed(i+601)-.5)*3.1,(seed(i+622)-.6)*5.0];
    units.push({p,size:.5+seed(i+641),alpha:.12+seed(i+660)*.24,hot:seed(i+662)>.9,halo:false});
  }
  units.sort((a,b)=>a.p[2]-b.p[2]);
  for(const o of units){
    const [x,y,z,scale]=project3D(o.p,v),s=clamp(o.size*scale,.55,4.8),a=o.alpha*(.56+.44*clamp((z+3.8)/6.5,0,1));
    if(o.halo){ctx.fillStyle=blue(a*.12);ctx.fillRect(x-s*1.9,y-s*1.9,s*3.8,s*3.8);}
    ctx.fillStyle=o.hot?cyan(a):blue(a);
    ctx.fillRect(x-s*.5,y-s*.5,s,s);
  }
  // A small dotted focal mark under the exact approved wizard.
  for(let i=0;i<28;i++){
    const a=i/28*TAU,p=[.72*Math.cos(a),-.98,-.6+.36*Math.sin(a)];
    const [x,y]=project3D(p,v);ctx.fillStyle=cyan(.40+.18*Math.sin(a*3+time));ctx.fillRect(x-1,y-1,2,2);
  }
  return units.length;
}
export function cubePoint(i,n,assembly,time){
  if(!Number.isInteger(i)||!Number.isInteger(n)||n<2||i<0||i>=n**3||![assembly,time].every(Number.isFinite))throw new RangeError('Invalid cube coordinate');
  const x=i%n,y=Math.floor(i/n)%n,z=Math.floor(i/(n*n));
  const g=[(x/(n-1)-.5)*2,(y/(n-1)-.5)*2,(z/(n-1)-.5)*2];
  const scatter=[(seed(i*13+91)-.5)*3.5,(seed(i*19+97)-.5)*3.6,(seed(i*23+101)-.5)*3.3];
  const k=clamp(assembly,0,1),q=g.map((v,j)=>mix(scatter[j],v,k));
  const a=time*.17+.42,yaw=Math.cos(a),sy=Math.sin(a),pitch=.25;
  const rx=q[0]*yaw+q[2]*sy,rz=-q[0]*sy+q[2]*yaw;
  return[rx,q[1]*Math.cos(pitch)-rz*Math.sin(pitch),q[1]*Math.sin(pitch)+rz*Math.cos(pitch)];
}
function drawMemory(ctx,v,time,quality){
  const {w,h,progress}=v;ctx.clearRect(0,0,w,h);
  const n=quality==='low'?7:9,points=[],assembly=clamp(.93-.37*Math.max(0,-progress),.50,1);
  const [x,y]=project3D([0,0,0],v);
  const glow=ctx.createRadialGradient(x,y,0,x,y,Math.min(w*.26,h*.6));
  glow.addColorStop(0,'rgba(24,89,245,.12)');glow.addColorStop(1,'rgba(0,0,0,0)');ctx.fillStyle=glow;ctx.fillRect(0,0,w,h);
  for(let i=0;i<n**3;i++){
    const a=i%n,b=Math.floor(i/n)%n,c=Math.floor(i/(n*n));
    if(![a,b,c].some(v=>v===0||v===n-1)&&seed(i)<.82)continue;
    const p=cubePoint(i,n,assembly,time+progress*3);
    points.push({p,hot:seed(i*17)>.81,alpha:.21+.62*seed(i+91),size:1.1+seed(i*19+1)*1.55});
  }
  // Cube edges are projected from the same actual corner coordinates as
  // the animated points: a readable lattice, not a flat scatterplot.
  if(assembly>.70){
    const at=(x,y,z)=>cubePoint(x+y*n+z*n*n,n,assembly,time+progress*3);
    ctx.setLineDash([2,5]);
    for(const y of [0,n-1])for(const z of [0,n-1])line(ctx,[at(0,y,z),at(n-1,y,z)],v,blue(.32),.9);
    for(const x of [0,n-1])for(const z of [0,n-1])line(ctx,[at(x,0,z),at(x,n-1,z)],v,blue(.32),.9);
    for(const x of [0,n-1])for(const y of [0,n-1])line(ctx,[at(x,y,0),at(x,y,n-1)],v,blue(.32),.9);
    ctx.setLineDash([]);
  }
  points.sort((a,b)=>a.p[2]-b.p[2]);
  for(const o of points){
    const [x,y,z,p]=project3D(o.p,v),s=clamp(o.size*p,.7,3.4),a=o.alpha*clamp((z+2.1)/3.3,.20,1);
    ctx.fillStyle=o.hot?cyan(a):blue(a);ctx.fillRect(x-s*.5,y-s*.5,s,s);
  }
  return points.length;
}
export function mountDataField(canvas,host,{mode='hero',onLowPower=()=>{}}={}){
  const ctx=canvas.getContext('2d',{alpha:true});
  if(!ctx)return {pause(){},dispose(){}};
  const media=matchMedia('(prefers-reduced-motion: reduce)');
  let paused=false,disposed=false,visible=false,scheduled=0,w=0,h=0,compact=false,time=.85,last=0,frames=0,lag=0,slow=0,adaptive=false,aimX=0,aimY=0,px=0,py=0;
  function progress(){const r=host.getBoundingClientRect();return media.matches?0:clamp((innerHeight*.5-(r.top+r.height*.5))/Math.max(innerHeight*.8,r.height),-1,1);}
  function paint(){
    if(!w||!h||disposed)return;
    if(!paused&&!media.matches){px=mix(px,aimX,.075);py=mix(py,aimY,.075);}
    const p=progress(),quality=compact||adaptive?'low':'high',v={w,h,yaw:.14+px*.23+p*.11,pitch:.15+py*.085,compact,progress:p,mode};
    const count=mode==='memory'?drawMemory(ctx,v,time,quality):drawHero(ctx,v,time,quality);
    canvas.dataset.ready='true';canvas.dataset.frames=String(++frames);canvas.dataset.quality=quality;
    canvas.dataset.points=String(count);canvas.dataset.camera=v.yaw.toFixed(3);canvas.dataset.scroll=p.toFixed(3);
  }
  function stop(){if(scheduled)cancelAnimationFrame(scheduled);scheduled=0;last=0;}
  function canRun(){return!disposed&&!paused&&!media.matches&&visible&&document.visibilityState==='visible';}
  function wake(){if(canRun()){if(!scheduled)scheduled=requestAnimationFrame(tick);}else stop();}
  function tick(ts){
    scheduled=0;if(!canRun())return;
    if(!last){last=ts;paint();}
    else if(ts-last>=33){
      const delta=ts-last;lag=persistentLag(lag,delta);
      if(lag>=8){stop();onLowPower();return;}
      if(!adaptive&&!compact){slow=delta>58?slow+1:Math.max(0,slow-1);if(slow>=4)adaptive=true;}
      time+=Math.min(.085,delta/1000);last=ts;paint();
    }
    wake();
  }
  function size(){
    const r=canvas.getBoundingClientRect();w=Math.max(1,Math.round(r.width));h=Math.max(1,Math.round(r.height));compact=w<680;
    const dpr=Math.min(devicePixelRatio||1,compact?1.45:1.6,Math.sqrt((compact?450000:950000)/(w*h)));
    canvas.width=Math.max(1,Math.round(w*dpr));canvas.height=Math.max(1,Math.round(h*dpr));ctx.setTransform(dpr,0,0,dpr,0,0);paint();wake();
  }
  function move(e){if(paused||media.matches||e.pointerType==='touch')return;const r=host.getBoundingClientRect();aimX=clamp((e.clientX-r.left)/Math.max(1,r.width)*2-1,-1,1);aimY=clamp((e.clientY-r.top)/Math.max(1,r.height)*2-1,-1,1);}
  function leave(){aimX=0;aimY=0;}
  function viewportChange(){stop();lag=0;wake();}
  const resize=new ResizeObserver(size);resize.observe(canvas);
  const intersection=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;wake();},{threshold:.01,rootMargin:'12px'});intersection.observe(host);
  host.addEventListener('pointermove',move,{passive:true});host.addEventListener('pointerleave',leave);
  document.addEventListener('visibilitychange',viewportChange);media.addEventListener('change',viewportChange);
  size();
  return{pause(value){paused=Boolean(value);stop();lag=0;if(!paused){aimX=px;aimY=py;wake();}},dispose(){disposed=true;stop();resize.disconnect();intersection.disconnect();host.removeEventListener('pointermove',move);host.removeEventListener('pointerleave',leave);document.removeEventListener('visibilitychange',viewportChange);media.removeEventListener('change',viewportChange);}};
}
