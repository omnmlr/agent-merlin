import {clamp,fitArtwork,interpolateState,mix,particleBudget,stateFor,STATE_NAMES,type PresenceLayout,type PresenceQuality,type PresenceState,type ResolvedQuality} from './geometry.ts';
export type {PresenceLayout,PresenceQuality,PresenceState} from './geometry.ts';

/** Exact user-approved PNG is canonical. This delivery derivative is lossless,
 * decoded RGBA equals every canonical source pixel (including transparent RGB). */
export const APPROVED_ARTWORK_SHA256='a76e4ab8e27265f780d4d65a81be1b6735bf8b96a70c0ff4301cf9cd4f5caa8c';
export const DELIVERY_ARTWORK_SHA256='e13216d0e29af8f77ddbbc783fed2a8d4784515faff75fffa7039c854f395863';
export const APPROVED_ARTWORK_URL=new URL('../assets/merlin-approved-blue.webp',import.meta.url).href;
export interface PresenceOptions {
 state?:PresenceState;
 layout?:PresenceLayout;
 quality?:PresenceQuality;
 reducedMotion?:boolean;
 /** Retained API: this renderer uses Canvas2D by design, never a shader recreation. */
 backend?:'auto'|'canvas2d';
}
export interface PresenceMetrics {
 renderer:'webgl2'|'canvas2d';layout:PresenceLayout;quality:ResolvedQuality;state:PresenceState;
 reducedMotion:boolean;visible:boolean;framesRendered:number;scheduled:boolean;
 width:number;height:number;pixels:number;dpr:number;lastFrameCpuMs:number;p95FrameCpuMs:number;observedFrameHz:number;
 fallbackReason:'none'|'forced'|'webgl-unavailable'|'webgl-initialization-failed'|'context-loss';
 /** Legacy geometric counters remain zero: this is approved bitmap composition. */
 meshVertices:number;filamentVertices:number;particles:number;drawCalls:number;bufferBytes:number;raySteps:number;interiorSamples:number;
 artworkReady:boolean;artworkError:boolean;artworkSha256:string;performancePaused:boolean;
}
export interface PresenceRenderer {
 setState(state:PresenceState):void;
 /** Real host-measured normalized level, never synthesized outside listening. */
 setLevel(level:number):void;
 setVisible(visible:boolean):void;
 metrics():PresenceMetrics;
 dispose():void;
}
const MAX_SIDE=2048,MAX_PIXELS=420_000,MAX_COMPACT_PIXELS=90_000;
const valid=(v:unknown,values:readonly unknown[])=>values.includes(v);
export function pixelSize(width:number,height:number,dpr:number,quality:ResolvedQuality,layout:PresenceLayout){
 if(!Number.isFinite(width)||!Number.isFinite(height)||width<1||height<1)return {width:1,height:1,dpr:1};
 const maxDpr=layout==='compact'?(quality==='high'?2:1.75):(quality==='high'?1.5:1);
 const limit=layout==='compact'?MAX_COMPACT_PIXELS:quality==='high'?MAX_PIXELS:220_000;
 const scale=Math.max(Number.MIN_VALUE,Math.min(Math.max(.5,Number.isFinite(dpr)?dpr:1),maxDpr,MAX_SIDE/width,MAX_SIDE/height,Math.sqrt(limit/(width*height))));
 return {width:Math.max(1,Math.min(MAX_SIDE,Math.floor(width*scale))),height:Math.max(1,Math.min(MAX_SIDE,Math.floor(height*scale))),dpr:scale};
}
const cachedImages=new WeakMap<Document,Promise<HTMLImageElement>>();
function loadArtwork(doc:Document):Promise<HTMLImageElement>{
 const existing=cachedImages.get(doc);if(existing)return existing;
 const promise=new Promise<HTMLImageElement>((resolve,reject)=>{
  const image=doc.createElement('img');
  image.decoding='async';image.alt='';
  image.onload=()=>{
   if(image.naturalWidth!==1216||image.naturalHeight!==1293){reject(Error('Approved character dimensions mismatch'));return;}
   resolve(image);
  };
  image.onerror=()=>reject(Error('Approved character failed to load'));
  image.src=APPROVED_ARTWORK_URL;
 });
 cachedImages.set(doc,promise);
 // A transient load failure can be retried on a later intentional mount.
 void promise.catch(()=>{if(cachedImages.get(doc)===promise)cachedImages.delete(doc);});
 return promise;
}
function chooseQuality(options:PresenceOptions,layout:PresenceLayout,win:Window):ResolvedQuality{
 if(options.quality&&options.quality!=='auto')return options.quality;
 const nav=win.navigator as Navigator&{connection?:{saveData?:boolean};deviceMemory?:number};
 return layout==='compact'||(nav.hardwareConcurrency||2)<=4||(nav.deviceMemory??8)<=4||nav.connection?.saveData||win.matchMedia('(pointer:coarse)').matches?'low':'high';
}
const fraction=(n:number)=>n-Math.floor(n);
const seed=(n:number)=>fraction(Math.sin(n*127.1+37.4)*43758.5453);
export function mountPresence(container:HTMLElement,options:PresenceOptions={}):PresenceRenderer{
 const doc=container.ownerDocument,win=doc.defaultView;if(!win)throw Error('Presence requires a browser document');
 const layout=options.layout??'compact';
 let state=options.state??'idle';
 if(!valid(layout,['hero','compact'])||!STATE_NAMES.includes(state)||options.quality!==undefined&&!valid(options.quality,['auto','high','low','static'])||options.backend!==undefined&&!valid(options.backend,['auto','canvas2d']))throw Error('Invalid presence options');
 const quality=chooseQuality(options,layout,win);
 const media=win.matchMedia('(prefers-reduced-motion: reduce)');
 let reduced=options.reducedMotion??media.matches,disposed=false,hostVisible=true,intersecting=true,sized=false,performancePaused=false,assetError=false;
 let image:HTMLImageElement|undefined;
 const canvas=doc.createElement('canvas');
 canvas.setAttribute('aria-hidden','true');canvas.setAttribute('role','presentation');canvas.dataset.merlinPresence=layout;
 canvas.dataset.artwork='loading';canvas.style.cssText='display:block;width:100%;height:100%;pointer-events:none;user-select:none;touch-action:none;';
 const context=canvas.getContext('2d',{alpha:true});if(!context)throw Error('No supported presence Canvas2D context');
 const ctx=context;
 // Cache the exact aspect-preserving source raster once per actual display
 // resolution: each animated frame is only one small bitmap composite.
 const raster=doc.createElement('canvas');
 const rasterContext=raster.getContext('2d',{alpha:true});if(!rasterContext)throw Error('No presence raster context');
 const rasterCtx=rasterContext;
 let dpr=1,framesRendered=0,scheduled:number|null=null,lastDraw=0,lastTimestamp=0,slowFrames=0;
 let times:number[]=[],intervals:number[]=[];
 let target=stateFor(state),appearance=target,time=1.7,phase=.18,level=0,aimX=0,aimY=0,offsetX=0,offsetY=0,hovered=false,hoverAmount=0,particles=0,drawCalls=0;
 const budget=particleBudget(quality,layout);
 const pointerHost=container.parentElement??container;
 const canDraw=()=>!disposed&&!!image&&sized&&hostVisible&&intersecting&&doc.visibilityState!=='hidden';
 const canAnimate=()=>canDraw()&&!reduced&&quality!=='static'&&!performancePaused;
 function stop(){if(scheduled!==null)win!.cancelAnimationFrame(scheduled);scheduled=null;lastDraw=0;lastTimestamp=0;slowFrames=0;}
 function remember(list:number[],value:number){list.push(value);if(list.length>100)list.shift();}
 function rebuildRaster(){
  if(!image||!sized)return;
  const fitted=fitArtwork(canvas.width,canvas.height,image.naturalWidth,image.naturalHeight);
  raster.width=fitted.width;raster.height=fitted.height;
  rasterCtx.clearRect(0,0,raster.width,raster.height);
  rasterCtx.imageSmoothingEnabled=true;rasterCtx.imageSmoothingQuality='high';
  rasterCtx.globalAlpha=1;rasterCtx.globalCompositeOperation='source-over';
  rasterCtx.drawImage(image,0,0,raster.width,raster.height);
 }
 function render(ts:number,dt:number,still=false){
  if(!canDraw())return;
  const start=win!.performance.now();
  if(still){appearance=target;offsetX=0;offsetY=0;hoverAmount=0;}
  else {
   appearance=interpolateState(appearance,target,dt);time+=dt;phase+=dt*appearance.speed;
   const settle=1-Math.exp(-dt*6);offsetX=mix(offsetX,aimX,settle);offsetY=mix(offsetY,aimY,settle);hoverAmount=mix(hoverAmount,hovered?1:0,settle);
  }
  if(lastDraw&&ts>=lastDraw&&ts-lastDraw<300)remember(intervals,ts-lastDraw);
  const w=canvas.width,h=canvas.height,minimum=Math.min(w,h);
  const motion=still?0:Math.sin(time*1.7)*appearance.bob*minimum*.018;
  const dx=still?0:offsetX*minimum*.018,dy=still?0:offsetY*minimum*.012;
  const scale=1+hoverAmount*.012;
  const rw=raster.width*scale,rh=raster.height*scale;
  const x=(w-rw)*.5+dx,y=(h-rh)*.5+dy+motion;
  ctx.clearRect(0,0,w,h);ctx.globalCompositeOperation='source-over';
  // All added art sits *behind* the approved image, primarily around its
  // existing lower pixel tail. No hue filter, face replacement, or distortion.
  const count=Math.max(2,Math.round(budget*appearance.density));particles=count;
  drawCalls=0;
  for(let i=0;i<count;i++){
   const p=fraction(seed(i+1)+(still?0:phase*.23)),depth=.35+seed(i+17)*.65;
   const sway=(seed(i+31)-.5)*.28*(.2+p*.8);
   const px=x+rw*(.52+sway+Math.sin(p*4+seed(i+57)*5)*.022)+dx*(1-depth)*.5;
   const py=y+rh*(.78+p*.22)+dy*(1-depth)*.5;
   const sz=Math.max(.75,minimum*(layout==='compact'?.012:.0065)*(.7+depth*.8)*(1+appearance.level*.35));
   const fade=Math.sin(Math.PI*(.08+p*.90))*(.47+depth*.53);
   ctx.globalAlpha=clamp(appearance.brightness*fade*.78,0,1);
   ctx.fillStyle='rgb('+Math.round(appearance.red)+','+Math.round(appearance.green)+','+Math.round(appearance.blue)+')';
   ctx.fillRect(Math.round(px-sz/2),Math.round(py-sz/2),Math.max(1,Math.round(sz)),Math.max(1,Math.round(sz)));drawCalls++;
  }
  // Canonical artwork remains untouched: only uniform translation/scale.
  ctx.globalAlpha=1;ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='low';
  ctx.drawImage(raster,x,y,rw,rh);drawCalls++;
  // Measured listening level adds a tiny cyan pixel accent outside the hood,
  // never a fake waveform and never alters the source art.
  if(appearance.level>0){
   const sz=Math.max(1,minimum*.012),glow=appearance.level;
   ctx.globalAlpha=.45+.45*glow;ctx.fillStyle='#72ECFF';
   ctx.fillRect(Math.round(x+rw*.88),Math.round(y+rh*.77),Math.max(1,Math.round(sz)),Math.max(1,Math.round(sz)));drawCalls++;
  }
  ctx.globalAlpha=1;
  remember(times,win!.performance.now()-start);lastDraw=ts;framesRendered++;
 }
 function animate(ts:number){
  scheduled=null;if(!canAnimate()){stop();return;}
  const maxHz=quality==='high'?30:state==='working'||state==='listening'?24:20;
  if(lastDraw===0||ts-lastDraw>=1000/maxHz-1.3){
   const interval=lastDraw?ts-lastDraw:0;
   slowFrames=interval>100?slowFrames+1:0;
   const dt=lastTimestamp?clamp((ts-lastTimestamp)/1000,0,.12):1/maxHz;
   lastTimestamp=ts;render(ts,dt);
   // Heavy contention must not consume the whole main thread indefinitely.
   // Keep the already rendered pose, state changes still redraw statically.
   if(slowFrames>=8){performancePaused=true;canvas.dataset.performancePaused='true';stop();return;}
  }
  if(canAnimate())scheduled=win!.requestAnimationFrame(animate);
 }
 function wake(still=false){
  if(!canDraw()){stop();return;}
  if(!canAnimate()){stop();if(still)render(win!.performance.now(),0,true);}
  else if(scheduled===null){if(still)render(win!.performance.now(),0,true);scheduled=win!.requestAnimationFrame(animate);}
 }
 function resize(){
  if(disposed)return;
  const rect=container.getBoundingClientRect();sized=rect.width>=1&&rect.height>=1;
  if(!sized){stop();return;}
  const p=pixelSize(rect.width,rect.height,win!.devicePixelRatio,quality,layout);
  if(canvas.width!==p.width||canvas.height!==p.height){canvas.width=p.width;canvas.height=p.height;dpr=p.dpr;rebuildRaster();}
  wake(true);
 }
 function onPointer(event:PointerEvent){
  if(reduced||performancePaused||event.pointerType==='touch')return;
  const bounds=pointerHost.getBoundingClientRect();if(!bounds.width||!bounds.height)return;
  aimX=clamp((event.clientX-bounds.left)/bounds.width*2-1,-1,1);
  aimY=clamp((event.clientY-bounds.top)/bounds.height*2-1,-1,1);hovered=true;
 }
 function onLeave(){aimX=0;aimY=0;hovered=false;}
 function onMedia(){if(options.reducedMotion!==undefined)return;reduced=media.matches;onLeave();wake(true);}
 function onVisibility(){wake(true);}
 container.appendChild(canvas);
 const resizeObserver=new ResizeObserver(resize);resizeObserver.observe(container);
 const intersectionObserver=new IntersectionObserver(entries=>{const entry=entries.find(e=>e.target===container);if(entry){intersecting=entry.isIntersecting;wake(true);}}, {threshold:0});intersectionObserver.observe(container);
 media.addEventListener('change',onMedia);doc.addEventListener('visibilitychange',onVisibility);win.addEventListener('resize',resize,{passive:true});
 pointerHost.addEventListener('pointermove',onPointer,{passive:true});pointerHost.addEventListener('pointerleave',onLeave,{passive:true});
 resize();
 void loadArtwork(doc).then(loaded=>{
  if(disposed)return;image=loaded;canvas.dataset.artwork='ready';rebuildRaster();wake(true);
 }).catch(()=>{if(disposed)return;assetError=true;canvas.dataset.artwork='error';stop();});
 return {
  setState(next){if(!STATE_NAMES.includes(next))throw Error('Invalid presence state');if(disposed||state===next)return;state=next;level=0;target=stateFor(state);wake(true);},
  setLevel(next){if(disposed)return;level=clamp(Number.isFinite(next)?next:0,0,1);if(state==='listening'){target=stateFor(state,level);if(!canAnimate())wake(true);}},
  setVisible(value){if(disposed)return;const next=Boolean(value);if(next&&!hostVisible){performancePaused=false;delete canvas.dataset.performancePaused;}hostVisible=next;wake(true);},
  metrics(){
   const sorted=[...times].sort((a,b)=>a-b),avg=intervals.length?intervals.reduce((a,b)=>a+b,0)/intervals.length:0;
   return {renderer:'canvas2d',layout,quality,state,reducedMotion:reduced,visible:canDraw(),framesRendered,scheduled:scheduled!==null,width:canvas.width,height:canvas.height,pixels:canvas.width*canvas.height,dpr,
    lastFrameCpuMs:times.at(-1)??0,p95FrameCpuMs:sorted[Math.min(sorted.length-1,Math.floor(sorted.length*.95))]??0,observedFrameHz:avg?1000/avg:0,
    fallbackReason:options.backend==='canvas2d'?'forced':'none',meshVertices:0,filamentVertices:0,raySteps:0,interiorSamples:0,particles,drawCalls,bufferBytes:(canvas.width*canvas.height+raster.width*raster.height)*4,
    artworkReady:!!image,artworkError:assetError,artworkSha256:APPROVED_ARTWORK_SHA256,performancePaused};
  },
  dispose(){if(disposed)return;disposed=true;stop();resizeObserver.disconnect();intersectionObserver.disconnect();media.removeEventListener('change',onMedia);doc.removeEventListener('visibilitychange',onVisibility);win!.removeEventListener('resize',resize);pointerHost.removeEventListener('pointermove',onPointer);pointerHost.removeEventListener('pointerleave',onLeave);canvas.remove();raster.width=raster.height=1;image=undefined;times=[];intervals=[];},
 };
}
