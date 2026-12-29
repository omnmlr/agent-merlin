import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Data, Surface, Selection } from './types';
import { asData, stringOf } from './types';
import { acceptsFixtureChoiceReceipt, validFixtureChoiceIds, acceptsInkReceipt, isFixtureInkObject, pinInk, sameInkScope, type InkPin } from './inkContext';

export type PreviewMode = 'inspect' | 'interact';
const QUIET_PREVIEW=import.meta.env.VITE_MERLIN_PUBLIC_FIXTURE==='1'||import.meta.env.MODE==='staging';

// Original, self-contained synthetic website fixture. No external resources or user data.
function fixtureDocument(channel: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${channel}'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'">
  <style>
    *{box-sizing:border-box}html{color-scheme:light}body{margin:0;background:#f4f1e9;color:#17251e;font-family:Arial,Helvetica,sans-serif;font-size:14px}button{font:inherit;cursor:pointer;color:inherit}button:focus-visible,[tabindex]:focus-visible{outline:3px solid #ae7138;outline-offset:3px}
    header{display:flex;align-items:center;justify-content:space-between;padding:23px 32px;border-bottom:1px solid #d8d9cb;gap:16px}.wordmark{font-weight:900;letter-spacing:-.075em;font-size:28px;white-space:nowrap}.menu{display:flex;gap:18px;align-items:center}.menu button,.bag{border:0;background:transparent;padding:8px 0;font-size:12px}.menu button.active{border-bottom:1px solid #375849}.bag{white-space:nowrap;font-variant-numeric:tabular-nums}.eyebrow{font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:#536859;font-weight:800}
    .hero{display:grid;grid-template-columns:1fr 1.02fr;gap:20px;padding:28px 32px 22px;align-items:center;min-height:336px}
    h1{font-family:Georgia,'Times New Roman',serif;font-size:clamp(38px,6vw,70px);letter-spacing:-.075em;line-height:.96;font-weight:400;margin:18px 0 14px;color:#17251e}h1 em{font-weight:400}p{color:#506256;line-height:1.7;margin:0 0 22px;font-size:13px;max-width:250px}.cta{border:0;background:#153b32;color:#fff;font-size:12px;font-weight:700;padding:14px 19px;display:inline-flex;align-items:center;justify-content:center;gap:20px;border-radius:7px;min-height:42px}.cta span{font-size:16px;font-weight:400}.cta svg{width:15px;height:15px;flex-shrink:0;stroke:currentColor;fill:none;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
    .product{height:284px;border-radius:14px;background:#d8dfcb;position:relative;display:grid;place-items:center;overflow:hidden;isolation:isolate}.product:before{content:"";position:absolute;inset:0;background:radial-gradient(ellipse at 62% 32%,#fff9 0%,#e9efdd00 54%),linear-gradient(144deg,#fff0 60%,#18251911 60%);z-index:-2}.shadow{width:70%;height:22%;position:absolute;bottom:12%;background:#293b2b40;filter:blur(15px);transform:rotate(-10deg);border-radius:50%;z-index:-1}
    .vase{width:42%;height:66%;max-width:153px;position:relative;background:linear-gradient(90deg,#627f61 0%,#879f75 22%,#a8b698 49%,#849b72 76%,#526e57 100%);border-radius:27% 27% 39% 35% / 19% 20% 27% 27%;box-shadow:inset -8px -14px 20px #304b3a25, inset 7px 0 15px #e2e9d040;transform:rotate(-9deg);margin-top:18px}.vase::before{content:"";position:absolute;width:48%;height:20%;left:26%;top:-12%;border-radius:30%;background:linear-gradient(90deg,#527053,#9eb18a 45%,#526e57);box-shadow:inset 0 8px 8px #2c453d42}.vase::after{content:"";position:absolute;width:48%;height:14%;left:26%;top:-15%;border-radius:50%;background:#304f3d;box-shadow:inset 0 -3px 5px #9bb28d80}
    .product-caption{position:absolute;bottom:14px;left:16px;right:16px;display:flex;justify-content:space-between;font-size:10px;color:#34463b;font-weight:600;letter-spacing:.02em}.tag{position:absolute;top:13px;left:15px;padding:6px 8px;background:#f7f6edb5;border-radius:3px;font-size:9px;font-weight:700}
    footer{display:flex;align-items:center;justify-content:space-between;border-top:1px solid #d8d9cb;margin:0 32px;padding:16px 0;font-size:10px;color:#54645a}.subpage{min-height:335px;padding:38px 32px}.subpage h1{max-width:600px}.catalog{display:grid;grid-template-columns:1fr 1fr;gap:16px}.catalog-card{padding:20px;background:#e0e4d5;border-radius:12px;display:flex;flex-direction:column;min-height:130px;justify-content:space-between}.catalog-card button{align-self:start}.small{color:#506256;font-size:11px}.hidden{display:none!important}
    [data-merlin-selected=true]{outline:1.5px solid #2ba9ff!important;box-shadow:0 0 16px #2ba9ff65;outline-offset:4px;position:relative;z-index:2}.inspect [data-object]{cursor:crosshair}.inspect [data-object]:hover{outline:1px solid #bd7c47;outline-offset:3px}
    .ink-layer{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2147483000;overflow:hidden}.ink-layer.armed{pointer-events:auto;touch-action:none;cursor:crosshair}.ink-layer:focus{outline:none}.ink-trace{fill:none;stroke:#74dcff;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round;filter:drop-shadow(0 0 5px #249dff)}.ink-primer{fill:none;stroke:#74dcff;stroke-width:2;filter:drop-shadow(0 0 5px #159fff)}.direct-drawing{user-select:none;-webkit-touch-callout:none}.ink-haze{fill:none;stroke:#269cff;stroke-width:10;stroke-linecap:round;stroke-linejoin:round;opacity:.19;filter:blur(5px)}@media(prefers-reduced-motion:reduce){.ink-haze{display:none}}
    @media(max-width:500px){header{padding:18px 18px;gap:7px}.menu{gap:10px}.menu button,.bag{font-size:11px}.wordmark{font-size:24px}.hero{grid-template-columns:1fr;padding:24px 18px;gap:24px}.hero p{max-width:none}.product{height:220px}h1{font-size:46px}.vase{max-width:125px}footer{margin:0 18px}.subpage{padding:30px 18px}.catalog{grid-template-columns:1fr}}
  </style></head><body tabindex="-1">
  <header><span class="wordmark">forme.</span><nav class="menu" aria-label="Shop navigation"><button data-page="home">Home</button><button data-page="collection">Collection</button><button data-page="about">About</button></nav><button class="bag" data-action="reset" aria-label="Empty bag">Bag&nbsp;<span id="count">0</span></button></header>
  <main>
    <section class="hero" data-screen="home"><div><span class="eyebrow">Designed to stay</span><h1 tabindex="0" data-object="hero.heading">Objects for<br><em>slow living.</em></h1><p>Thoughtful forms, honest materials and a little more stillness in the everyday.</p><button class="cta" data-object="hero.cta" data-page="collection">Explore collection <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 15 15 5M7 5h8v8"/></svg></button></div><div class="product" tabindex="0" aria-label="Fictional ceramic vessel product image" data-object="hero.card"><div class="tag">01 / STUDIO</div><div class="shadow"></div><div class="vase"></div><div class="product-caption"><span>The Grove Vessel</span><span>Material study</span></div></div></section>
    <section class="subpage hidden" data-screen="collection"><span class="eyebrow">Objects / Collection</span><h1>Considered essentials.</h1><div class="catalog"><div class="catalog-card"><div><strong>The Grove Vessel</strong><p class="small">Fictional object · $48</p></div><button class="cta" data-action="add">Add to bag <span>+</span></button></div><div class="catalog-card"><div><strong>The Studio Bowl</strong><p class="small">Fictional object · $32</p></div><button class="cta" data-action="add">Add to bag <span>+</span></button></div></div></section>
    <section class="subpage hidden" data-screen="about"><span class="eyebrow">Our studio</span><h1>Make less.<br>Keep better.</h1><p>Forme is a fictional design shop used to demonstrate an interactive canvas. All actions are local and no checkout or purchase exists.</p><button class="cta" data-page="home">Back to home <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 15 15 5M7 5h8v8"/></svg></button></section>
  </main><footer><span>01 — The everyday, considered.</span><span>FORME / STUDY</span></footer>
  <svg class="ink-layer" tabindex="-1" aria-hidden="true" aria-label="Draw a circle to select an object"><polyline class="ink-haze"/><polyline class="ink-trace"/><circle class="ink-primer" r="8" opacity="0"/></svg>
  <script nonce="${channel}">
    (() => {
      const channel = '${channel}'; let mode = 'inspect'; let selected = '';
      const known = new Set(['hero.cta','hero.heading','hero.card']);
      const post = (type,payload={}) => parent.postMessage({merlin:channel,type,payload},'*');
      const select = object => {
        const key = object.getAttribute('data-object');
        if(!known.has(key)) return;
        const css=getComputedStyle(object);
        post('select',{objectId:key,properties:{label:object.getAttribute('aria-label')||object.innerText.trim().slice(0,120),color:key==='hero.heading'?css.color:css.backgroundColor,radius:parseFloat(css.borderRadius)||0,role:object.tagName.toLowerCase()}});
      };
      // This bridge belongs ONLY to our self-contained fixture. Nothing reads
      // an arbitrary iframe or promotes drawing into a mutation.
      const ink=document.querySelector('.ink-layer'),lines=Array.from(ink.querySelectorAll('polyline'));
      const reduced=matchMedia('(prefers-reduced-motion: reduce)');
      let armed=false,revision=-1,inkToken='',consumedToken='',stroke=null,trail=[],fade=0;
       let directToken='',directConsumed='',directStroke=null,suppressClickUntil=0,holdTimer=0;
       const primer=ink.querySelector('.ink-primer');
      let choiceToken='',choiceIds=new Set();
      const path=points=>{const p=points.map(v=>v.x+','+v.y).join(' ');lines.forEach(l=>l.setAttribute('points',p));};
      const clear=()=>{clearTimeout(fade);stroke=null;trail=[];path([]);};
      const finish=(status,object)=>{consumedToken=inkToken;clear();armed=false;ink.classList.remove('armed');ink.setAttribute('aria-hidden','true');if(object){const key=object.getAttribute('data-object');const css=getComputedStyle(object);post('ink-select',{revision,inkToken,objectId:key,properties:{label:object.getAttribute('aria-label')||object.innerText.trim().slice(0,120),color:key==='hero.heading'?css.color:css.backgroundColor,radius:parseFloat(css.borderRadius)||0,role:object.tagName.toLowerCase()}});}else post('ink-cancel',{revision,inkToken,status});};
      const visible=()=>Array.from(document.querySelectorAll('[data-object]')).filter(el=>known.has(el.dataset.object)).map(el=>({el,rect:el.getBoundingClientRect()})).filter(({rect:r})=>r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight);
      const inside=(p,points)=>{let hit=false;for(let i=0,j=points.length-1;i<points.length;j=i++){const a=points[i],b=points[j];if((a.y>p.y)!==(b.y>p.y)&&p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)hit=!hit;}return hit;};
      const point=e=>({x:e.clientX,y:e.clientY});
       // Hold with one finger (or Shift-drag with mouse) to select. Normal taps
       // and scrolling remain native; the gesture never requests mutations.
       const directReady=()=>!armed&&!!directToken&&directToken!==directConsumed&&revision>=0;
       const directTargets=()=>Array.from(document.querySelectorAll('[data-object]')).filter(el=>known.has(el.dataset.object)).map(el=>({el,rect:el.getBoundingClientRect()})).filter(({rect:r})=>r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight);
       const showPrimer=p=>{primer.setAttribute('cx',p.x);primer.setAttribute('cy',p.y);primer.setAttribute('opacity','1');document.body.classList.add('direct-drawing');};
       const startDirect=(p,id,active=false)=>{clear();clearTimeout(holdTimer);directStroke={id,startedAt:performance.now(),active,revision,token:directToken,points:[p],targets:directTargets()};if(active){showPrimer(p);path([p]);}else{const candidate=directStroke;holdTimer=setTimeout(()=>{if(directStroke===candidate&&directReady()){candidate.active=true;showPrimer(p);}},330);}};
       const cancelDirect=(suppress=false)=>{clearTimeout(holdTimer);if(suppress)suppressClickUntil=performance.now()+500;directStroke=null;primer.setAttribute('opacity','0');document.body.classList.remove('direct-drawing');path([]);};
       const moveDirect=p=>{
         if(!directStroke)return false;
         const s=directStroke;
         if(!s.active){if(Math.hypot(p.x-s.points[0].x,p.y-s.points[0].y)>10&&performance.now()-s.startedAt<330){cancelDirect();return false;}if(performance.now()-s.startedAt<330)return false;s.active=true;}
         if(s.points.length>=256){cancelDirect(true);return true;}
         const last=s.points.at(-1);if(Math.hypot(p.x-last.x,p.y-last.y)>=2){primer.setAttribute('opacity','0');s.points.push(p);path(s.points);}
         return true;
       };
       const endDirect=p=>{
         const s=directStroke;if(!s)return;if(!s.active){cancelDirect();return;}
         cancelDirect(true);
         if(!directReady()||s.revision!==revision||s.token!==directToken)return;
         const points=[...s.points,p],current=directTargets();
         const stale=s.targets.length!==current.length||s.targets.some((t,i)=>t.el!==current[i].el||['left','top','width','height'].some(k=>Math.abs(t.rect[k]-current[i].rect[k])>1));
         const closed=points.length>=9&&Math.hypot(points[0].x-points.at(-1).x,points[0].y-points.at(-1).y)<=32;
         const hits=!closed||stale?[]:current.filter(({rect:r})=>inside({x:(Math.max(0,r.left)+Math.min(innerWidth,r.right))/2,y:(Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2},points));
         directConsumed=directToken;
         if(hits.length!==1){post('direct-ink-cancel',{revision,inkToken:directToken,status:stale?'stale':hits.length?'ambiguous':'incomplete'});return;}
         const object=hits[0].el,key=object.getAttribute('data-object'),css=getComputedStyle(object);
         post('direct-ink-select',{revision,inkToken:directToken,objectId:key,properties:{label:object.getAttribute('aria-label')||object.innerText.trim().slice(0,120),color:key==='hero.heading'?css.color:css.backgroundColor,radius:parseFloat(css.borderRadius)||0,role:object.tagName.toLowerCase()}});
       };
       document.addEventListener('touchstart',e=>{if(!directReady()||e.touches.length!==1){cancelDirect();return;}const t=e.changedTouches[0];startDirect(point(t),t.identifier);},{passive:true});
       document.addEventListener('touchmove',e=>{if(!directStroke||e.touches.length!==1){cancelDirect();return;}const t=e.changedTouches[0];if(t.identifier!==directStroke.id)return;if(moveDirect(point(t))){if(e.cancelable)e.preventDefault();else cancelDirect(true);}},{passive:false});
       document.addEventListener('touchend',e=>{const t=e.changedTouches[0];if(directStroke&&t.identifier===directStroke.id){const active=directStroke.active,held=performance.now()-directStroke.startedAt>=330;endDirect(point(t));if(!active&&held)cancelDirect(true);if((active||held)&&e.cancelable)e.preventDefault();}},{passive:false});
       document.addEventListener('touchcancel',()=>cancelDirect());
       document.addEventListener('contextmenu',e=>{if(directStroke&&performance.now()-directStroke.startedAt>=330)e.preventDefault();});
       document.addEventListener('pointerdown',e=>{if(directReady()&&e.isPrimary&&e.pointerType==='mouse'&&e.button===0&&e.shiftKey){e.preventDefault();startDirect(point(e),e.pointerId,true);}});
       document.addEventListener('pointermove',e=>{if(directStroke?.id===e.pointerId&&e.pointerType==='mouse'&&directStroke.active&&e.buttons===1){e.preventDefault();moveDirect(point(e));}});
       document.addEventListener('pointerup',e=>{if(directStroke?.id===e.pointerId&&e.pointerType==='mouse'){e.preventDefault();endDirect(point(e));}});
       document.addEventListener('pointercancel',e=>{if(e.pointerType==='mouse')cancelDirect();});
       window.addEventListener('blur',()=>cancelDirect());

      document.addEventListener('pointermove',e=>{
        if(armed||directStroke||reduced.matches||!e.isPrimary)return;
        if(e.pointerType==='touch'&&e.buttons===0)return;
        trail.push(point(e));trail=trail.slice(-14);path(trail);
        clearTimeout(fade);fade=setTimeout(()=>{trail=[];path([]);},125);
      },{passive:true});
      ink.addEventListener('pointerdown',e=>{
        if(!armed||stroke||!e.isPrimary||e.button!==0)return;
        e.preventDefault();ink.focus({preventScroll:true});ink.setPointerCapture(e.pointerId);
        stroke={id:e.pointerId,revision,inkToken,points:[point(e)],targets:visible()};path(stroke.points);
      });
      ink.addEventListener('pointermove',e=>{
        if(!stroke||e.pointerId!==stroke.id)return;
        const p=point(e),last=stroke.points.at(-1);
        if(Math.hypot(p.x-last.x,p.y-last.y)<3)return;
        if(stroke.points.length>=256){finish('cancelled');return;}
        stroke.points.push(p);path(stroke.points);
      });
      ink.addEventListener('pointerup',e=>{
        if(!stroke||e.pointerId!==stroke.id)return;
        const start=stroke,points=[...stroke.points,point(e)];
        if(start.revision!==revision||start.inkToken!==inkToken||points.length<9||Math.hypot(points[0].x-points.at(-1).x,points[0].y-points.at(-1).y)>24){finish('incomplete');return;}
        const current=visible();
        if(start.targets.length!==current.length||start.targets.some((t,i)=>t.el!==current[i].el||['left','top','width','height'].some(k=>Math.abs(t.rect[k]-current[i].rect[k])>1))){finish('stale');return;}
        const hits=current.filter(({rect:r})=>inside({x:r.left+r.width/2,y:r.top+r.height/2},points));
        if(hits.length!==1){finish(hits.length?'ambiguous':'empty');return;}
        finish('selected',hits[0].el);
      });
      ink.addEventListener('pointercancel',()=>{if(armed)finish('cancelled');});
      ink.addEventListener('lostpointercapture',()=>{if(stroke)finish('cancelled');});
      window.addEventListener('resize',()=>{if(stroke)finish('stale');if(directStroke)cancelDirect(true);});
      document.addEventListener('scroll',()=>{if(stroke)finish('stale');if(directStroke)cancelDirect();},{passive:true,capture:true});
      document.addEventListener('keydown',e=>{if(e.key==='Escape'&&armed){e.preventDefault();finish('cancelled');}else if(e.key==='Escape'&&directStroke){e.preventDefault();cancelDirect(true);}});
      document.addEventListener('click',event=>{
         if(performance.now()<suppressClickUntil){event.preventDefault();return;}
        const object=event.target.closest('[data-object]');
        if(mode==='inspect'&&object){event.preventDefault();select(object);return;}
        const button=event.target.closest('button');
        if(!button)return;event.preventDefault();
        if(button.dataset.page)post('action',{actionId:'preview.navigate',input:{page:button.dataset.page}});
        if(button.dataset.action==='add')post('action',{actionId:'preview.add',input:{}});
        if(button.dataset.action==='reset')post('action',{actionId:'preview.reset',input:{}});
      });
      document.addEventListener('keydown',event=>{
        if(mode==='inspect'&&(event.key==='Enter'||event.key===' ')&&event.target.matches('[data-object]')){event.preventDefault();select(event.target);}
      });
      window.addEventListener('message',event=>{
        if(event.source!==parent||event.data?.merlin!==channel)return;
        const data=event.data.payload||{};
        // Explicit host-side accessible selection is a separate, read-only
        // request to this controlled fixture. Never map coordinates or forward clicks.
        if(event.data.type==='fixture.choices'){
          if(mode!=='inspect'||armed||data.revision!==revision||typeof data.token!=='string'||!/^[0-9a-f-]{36}$/.test(data.token))return;
          choiceToken=data.token;choiceIds=new Set(visible().map(({el})=>el.dataset.object));
          post('fixture.choices-result',{revision,token:choiceToken,ids:[...choiceIds]});return;
        }
        if(event.data.type==='fixture.pick'){
          if(mode!=='inspect'||armed||data.revision!==revision||!choiceToken||data.token!==choiceToken||!choiceIds.has(data.objectId))return;
          const token=choiceToken;choiceToken='';choiceIds.clear();
          const target=visible().find(({el})=>el.dataset.object===data.objectId)?.el;
          if(!target){post('fixture.pick-result',{revision,token,objectId:data.objectId,stale:true});return;}
          const key=target.dataset.object,css=getComputedStyle(target);
          post('fixture.pick-result',{revision,token,objectId:key,properties:{label:target.getAttribute('aria-label')||target.innerText.trim().slice(0,120),color:key==='hero.heading'?css.color:css.backgroundColor,radius:parseFloat(css.borderRadius)||0,role:target.tagName.toLowerCase()}});return;
        }
        if(event.data.type!=='render')return;
        const nextRevision=Number.isSafeInteger(data.revision)?data.revision:-1;
         const nextDirect=typeof data.directToken==='string'?data.directToken:'';
         if(nextDirect!==directToken||nextRevision!==revision){cancelDirect();directToken=nextDirect;}
        const nextToken=typeof data.inkToken==='string'?data.inkToken:'';
        const nextArmed=data.ink===true&&data.mode==='inspect'&&nextRevision>=0&&!!nextToken&&nextToken!==consumedToken;
        const entering=nextArmed&&(!armed||inkToken!==nextToken);
        if(nextRevision!==revision||nextArmed||data.mode!=='inspect'){choiceToken='';choiceIds.clear();}
        if(nextRevision!==revision||nextArmed!==armed||inkToken!==nextToken)clear();
        revision=nextRevision;inkToken=nextToken;armed=nextArmed;ink.classList.toggle('armed',armed);ink.setAttribute('aria-hidden',String(!armed));
        if(entering)ink.focus({preventScroll:true});
        mode=data.mode==='interact'?'interact':'inspect';selected=known.has(data.selected)?data.selected:'';
        document.body.classList.toggle('inspect',mode==='inspect');
        const screen=['home','collection','about'].includes(data.screen)?data.screen:'home';
        document.querySelectorAll('[data-screen]').forEach(el=>el.classList.toggle('hidden',el.dataset.screen!==screen));
        document.querySelectorAll('.menu [data-page]').forEach(el=>el.classList.toggle('active',el.dataset.page===screen));
        document.querySelector('#count').textContent=String(Math.max(0,Math.min(99,Number(data.count)||0)));
        document.querySelectorAll('[data-object]').forEach(el=>{
          const key=el.dataset.object;
          const style=data.styles?.[key]||{};
          const color=typeof style.color==='string'&&/^#[a-f0-9]{6}$/i.test(style.color)?style.color:'';
          if(color){if(key==='hero.heading')el.style.color=color;else el.style.backgroundColor=color;}
          if(typeof style.radius==='number'&&Number.isFinite(style.radius))el.style.borderRadius=Math.max(0,Math.min(60,style.radius))+'px';
          el.dataset.merlinSelected=String(key===selected);
        });
        post('fixture.rendered',{revision});
      });
      post('ready');
    })();
  </script></body></html>`;
}

export function trustedPreviewPath(uri: string): string | undefined {
  // Protected /preview/ pins require WorkspacePreviewFrame's exact canonical
  // validation and ticket. They may never fall back to this scripted renderer.
  // Other explicitly designated artifact routes remain opaque-origin sandboxed.
  if (!uri.startsWith('/') || uri.startsWith('//')) return;
  try {
    const url = new URL(uri, 'https://merlin.invalid');
    if (url.origin !== 'https://merlin.invalid' || !/^\/api\/artifacts\//.test(url.pathname) || url.search || url.hash) return;
    return url.pathname;
  } catch { return; }
}

function safeProperties(raw: unknown): Data {
  const source = asData(raw);
  const entries = Object.entries(source).slice(0,32).filter(([key,value]) =>
    /^[A-Za-z0-9._-]{1,64}$/.test(key) && (typeof value === 'string' && value.length<512 || typeof value==='number'&&Number.isFinite(value) || typeof value==='boolean' || value===null));
  return Object.fromEntries(entries);
}
type FixtureChoice={pin:InkPin;ids:string[]|null;chosen?:string};
const choiceLabels:Record<string,string>={'hero.cta':'Explore collection button','hero.heading':'Objects for slow living heading','hero.card':'The Grove Vessel image'};
export function PreviewFrame({surface,mode,selection,onSelect,onAction,onClearSelection,localFixture=false}:{
  surface:Surface; mode:PreviewMode; selection:Selection|null; onSelect:(selection:Selection,quiet?:boolean)=>void;
  onAction:(surface:Surface,actionId:string,input:Data)=>void; onClearSelection?:()=>void; localFixture?:boolean;
}) {
  const iframe = useRef<HTMLIFrameElement>(null);
   const gestureHintId=useMemo(()=>`gesture-${crypto.randomUUID()}`,[]);
  const inkButton = useRef<HTMLButtonElement>(null);
  const [inkPin,setInkPinState]=useState<InkPin|null>(null);
  const activeInk=useRef<InkPin|null>(null);
  const setInkPin=(pin:InkPin|null)=>{activeInk.current=pin;setInkPinState(pin);};
  const scope={projectId:surface.projectId,surfaceId:surface.id,revision:surface.revision};
  const [inkStatus,setInkStatus]=useState('');
   const [directGeneration,setDirectGeneration]=useState(0);
   const directPin=useMemo(()=>QUIET_PREVIEW&&localFixture?pinInk(scope,crypto.randomUUID()):null,[surface.projectId,surface.id,surface.revision,localFixture,directGeneration]);
   const directConsumed=useRef<string|null>(null);
  const [choices,setChoicesState]=useState<FixtureChoice|null>(null);
  const choicesRef=useRef<FixtureChoice|null>(null);
  const setChoices=(value:FixtureChoice|null)=>{choicesRef.current=value;setChoicesState(value);};
  const ink=localFixture&&mode==='inspect'&&sameInkScope(inkPin,scope);
   useEffect(()=>{if(mode!=='interact'||!inkStatus)return;const timer=setTimeout(()=>setInkStatus(''),2400);return()=>clearTimeout(timer);},[mode,inkStatus]);
  useLayoutEffect(()=>{setInkPin(null);setChoices(null);setInkStatus('');},[surface.projectId,surface.id,surface.revision,mode,localFixture]);
  useEffect(()=>{
    if(!ink)return;
    // Escape also works when keyboard focus is still on the host toolbar.
    const cancel=(event:KeyboardEvent)=>{
      if(event.key!=='Escape')return;
      event.preventDefault();setInkPin(null);setInkStatus('No single object selected.');inkButton.current?.focus({preventScroll:true});
    };
    window.addEventListener('keydown',cancel);
    return()=>window.removeEventListener('keydown',cancel);
  },[ink]);
  const channel = useMemo(()=>crypto.randomUUID().replaceAll('-',''),[surface.projectId,surface.id,localFixture]);
  const document = useMemo(()=>localFixture ? fixtureDocument(channel) : undefined,[channel,localFixture]);
  const [rendered,setRendered]=useState('');
  const renderedKey=channel+':'+surface.revision;
  const fixtureDomReady=localFixture&&rendered===renderedKey;
  const path = surface.artifact ? trustedPreviewPath(surface.artifact.uri) : undefined;
  const requestChoices=(swallowed=false)=>{
    if(!localFixture||mode!=='inspect'||activeInk.current||!iframe.current?.contentWindow)return;
    if(!fixtureDomReady){setInkStatus('Opening preview…');return;}
    if(swallowed)onClearSelection?.();
    const pin=pinInk(scope,crypto.randomUUID());setChoices({pin,ids:null});
    setInkStatus(swallowed?'Preview did not receive that click. Choose an object or try again.':'Choose a visible object.');
    iframe.current.contentWindow.postMessage({merlin:channel,type:'fixture.choices',payload:{revision:scope.revision,token:pin.token}},'*');
  };
  const pickChoice=(id:string)=>{
    const current=choicesRef.current;
    if(!localFixture||mode!=='inspect'||activeInk.current||!current||!sameInkScope(current.pin,scope)||current.chosen||!current.ids?.includes(id)||!isFixtureInkObject(id)||!iframe.current?.contentWindow)return;
    setChoices({...current,chosen:id});
    iframe.current.contentWindow.postMessage({merlin:channel,type:'fixture.pick',payload:{revision:scope.revision,token:current.pin.token,objectId:id}},'*');
  };
  const sync = () => {
    const frame = iframe.current?.contentWindow;
    if (!frame) return;
    if (localFixture) {
      frame.postMessage({merlin:channel,type:'render',payload:{
        mode,revision:surface.revision,ink,inkToken:ink?inkPin?.token:'',directToken:directPin?.token??'',selected:selection?.projectId===surface.projectId&&selection.surfaceId===surface.id&&selection.surfaceRevision===surface.revision?selection.objectId:'',
        screen:surface.state.screen,count:surface.state.count,styles:surface.state.styles,
      }},'*');
    } else {
      // An explicitly registered preview can implement the same nonce-bound bridge.
      // Non-bridged previews still work as isolated, interactive sites.
      frame.postMessage({merlin:channel,type:'host.initialize',payload:{mode,surfaceId:surface.id,revision:surface.revision}},'*');
    }
  };
  useEffect(()=>{
    const listen=(event:MessageEvent)=>{
      if(event.source!==iframe.current?.contentWindow || event.origin!=='null') return;
      const data=asData(event.data);
      if(data.merlin!==channel || typeof data.type!=='string')return;
      if(data.type==='ready'){sync();return;}
      const payload=asData(data.payload);
      if(localFixture&&data.type==='fixture.rendered'){if(payload.revision===scope.revision)setRendered(renderedKey);return;}
      if(localFixture&&(data.type==='fixture.choices-result'||data.type==='fixture.pick-result')){
        const current=choicesRef.current;
        if(mode!=='inspect'||activeInk.current||!current||!acceptsFixtureChoiceReceipt(current.pin,scope,payload))return;
        if(data.type==='fixture.choices-result'){
          if(current.ids!==null||!validFixtureChoiceIds(payload.ids))return;
          setChoices({...current,ids:payload.ids});
          if(!payload.ids.length)setInkStatus('No registered object is fully visible. Scroll the preview and choose again.');
          return;
        }
        if(!current.chosen||payload.objectId!==current.chosen||!isFixtureInkObject(payload.objectId))return;
        setChoices(null);
        if(payload.stale===true){setInkStatus('View changed; choose again.');return;}
        setInkStatus('Object selected. Review in the inspector.');
        onSelect({projectId:scope.projectId,surfaceId:scope.surfaceId,surfaceRevision:scope.revision,objectId:payload.objectId,properties:safeProperties(payload.properties)});return;
      }
      if(localFixture&&(data.type==='direct-ink-select'||data.type==='direct-ink-cancel')){
          if(ink||!acceptsInkReceipt(directPin,scope,payload)||directConsumed.current===directPin?.token)return;
          directConsumed.current=directPin?.token??null;setDirectGeneration(n=>n+1);
          if(data.type==='direct-ink-select'&&isFixtureInkObject(payload.objectId)){
            setInkStatus('');onSelect({projectId:scope.projectId,surfaceId:scope.surfaceId,surfaceRevision:scope.revision,objectId:payload.objectId,properties:safeProperties(payload.properties)},true);
          }else setInkStatus('Circle one object');return;
       }
       if(localFixture&&data.type==='ink-cancel'&&ink&&acceptsInkReceipt(activeInk.current,scope,payload)){
        setInkPin(null);inkButton.current?.focus({preventScroll:true});setInkStatus(payload.status==='ambiguous'?'Circle one visible object at a time.':payload.status==='stale'?'View changed; please draw again.':'No single object selected.');return;
      }
      if(localFixture&&data.type==='ink-select'){
        if(!ink||!acceptsInkReceipt(activeInk.current,scope,payload)||!isFixtureInkObject(payload.objectId))return;
        setInkPin(null);inkButton.current?.focus({preventScroll:true});setInkStatus('Object selected. Review in the inspector.');
        onSelect({projectId:surface.projectId,surfaceId:surface.id,objectId:stringOf(payload.objectId),surfaceRevision:surface.revision,properties:safeProperties(payload.properties)});return;
      }
      if(data.type==='select'&&mode==='inspect'&&!activeInk.current){
        if(localFixture)setChoices(null);
        const objectId=stringOf(payload.objectId);
        if(!/^[A-Za-z0-9._:-]{1,128}$/.test(objectId))return;
        onSelect({projectId:surface.projectId,surfaceId:surface.id,objectId,surfaceRevision:surface.revision,properties:safeProperties(payload.properties)});
      }
      // Generated live previews never request arbitrary mutating actions. The
      // known local fixture's action allowlist is the only auto-action bridge.
      if(localFixture&&data.type==='action'){
        const actionId=stringOf(payload.actionId);
        if(!['preview.navigate','preview.add','preview.reset'].includes(actionId)||!surface.actions.some(a=>a.id===actionId))return;
        const input=asData(payload.input);
        if(actionId==='preview.navigate'&&!['home','collection','about'].includes(stringOf(input.page)))return;
        onAction(surface,actionId,actionId==='preview.navigate'?{page:input.page}:{});
      }
    };
    window.addEventListener('message',listen); sync();
    return()=>window.removeEventListener('message',listen);
  },[surface,mode,selection,channel,localFixture,onSelect,onAction,ink,inkPin?.token,directPin?.token]);
  if(!document&&!path) return <div className="empty-surface"><span className="tiny-label">Preview unavailable</span><h3>Waiting for a trusted artifact.</h3><p>This surface needs an isolated, same-origin preview endpoint. No external URL is automatically opened.</p></div>;
  const frame=<iframe ref={iframe} title={surface.title+' — isolated preview'} className="preview-frame" aria-describedby={QUIET_PREVIEW&&localFixture&&mode==='interact'?gestureHintId:undefined} sandbox="allow-scripts" referrerPolicy="no-referrer" onClick={localFixture&&mode==='inspect'?event=>{if(event.nativeEvent.isTrusted&&event.target===iframe.current&&!activeInk.current)requestChoices(true);}:undefined} srcDoc={document} src={document?undefined:path} onLoad={sync}/>;
  if(!localFixture)return frame;
  return <div className="fixture-ink-wrap" data-ink-active={ink} data-preview-dom-ready={fixtureDomReady} data-quiet={QUIET_PREVIEW?'true':undefined}>{mode==='inspect'&&<div className="fixture-ink-tools"><button ref={inkButton} type="button" disabled={!fixtureDomReady} aria-pressed={ink} onClick={()=>{setChoices(null);if(!ink)onClearSelection?.();setInkPin(ink?null:pinInk(scope,crypto.randomUUID()));setInkStatus(ink?'Circle cancelled.':'Draw a closed circle around one object; Escape or this button cancels.');}}>{ink?'Cancel circle':'Circle object'}</button>{!ink&&<button type="button" disabled={!fixtureDomReady} onClick={()=>{if(choices){setChoices(null);setInkStatus('');}else requestChoices();}} aria-expanded={!!choices}>{choices?'Close choices':'Choose object'}</button>}<span role="status" className="fixture-ink-status">{inkStatus}</span></div>}{!ink&&choices&&<div className="fixture-ink-choices" role="group" aria-label="Visible preview objects">{choices.ids===null?<span role="status">Finding visible objects…</span>:choices.ids.map(id=><button type="button" key={id} onClick={()=>pickChoice(id)} disabled={!!choices.chosen}>{choiceLabels[id]}</button>)}</div>}{frame}{QUIET_PREVIEW&&mode==='interact'&&<span id={gestureHintId} className="gesture-helper"><span className="touch-gesture">Hold, then circle</span><span className="mouse-gesture">Shift-drag to circle</span></span>}{QUIET_PREVIEW&&mode==='interact'&&inkStatus&&<span role="status" className="direct-ink-message">{inkStatus}</span>}</div>;
}
