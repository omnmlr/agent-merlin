/** Fixed script for a reviewed owner-controlled local derivative only. A
 * potentially mutable iframe emits a read-only hint, not canonical evidence.
 * No credentials, source edits, arbitrary selectors, network, or generic
 * host command execution. The parent must validate source window, opaque
 * origin, nonce, request and exact pin; the server independently replays. */
export function pointHintBridge(origin:string,replayClickIds:readonly string[]=[]) {
  return `(()=>{'use strict';const PARENT=${JSON.stringify(origin)},PROTO='merlin.preview.point/v1';const safe=(v)=>typeof v==='string'&&v.length<=512?v.replace(/\\s+/g,' ').trim():null;
  const stable=e=>{const v=e.getAttribute('data-merlin-id');return v&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v)&&!['constructor','prototype','__proto__'].includes(v)?v:null;};
  const role=e=>safe(e.getAttribute('role'))||({BUTTON:'button',A:e.hasAttribute('href')?'link':'',INPUT:({checkbox:'checkbox',radio:'radio',button:'button',submit:'button',range:'slider'}[e.getAttribute('type')||'text']||'textbox'),TEXTAREA:'textbox',SELECT:'combobox',MAIN:'main',NAV:'navigation',ASIDE:'complementary',ARTICLE:'article',SECTION:'region',HEADER:'banner',FOOTER:'contentinfo',FORM:'form',H1:'heading',H2:'heading',H3:'heading',H4:'heading',H5:'heading',H6:'heading',IMG:'img'})[e.tagName]||'';
  const hint=(x,y)=>{
    const clicked=document.elementFromPoint(x,y);if(!clicked)return null;
    let target=clicked;while(target&&!stable(target)&&!role(target))target=target.parentElement;
    if(!target){target=clicked;while(target&&!['P','SPAN','DIV','LI','LABEL'].includes(target.tagName))target=target.parentElement;}
    if(!target||target===document.body||target===document.documentElement||target.closest('input,textarea,select,[contenteditable="true"]'))return null;
    const rect=target.getBoundingClientRect();if(rect.width<=0||rect.height<=0)return null;
    // Do not read field values, inputs, credential elements or full DOM.
    const text=safe(target.textContent);if(text===null||/[<>]|(?:javascript|vbscript|data):/i.test(text))return null;
    return {stableId:stable(target),tag:target.tagName.toLowerCase(),role:role(target),text,rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}};
  };
  let armed=null,stroke=null,hold=null,svg=null,line=null,suppress=0,hasHint=false;const replayIds=new Set(${JSON.stringify(replayClickIds)});const replayClicks=[];let replayUnavailable=false;
  const validPin=q=>q&&typeof q.nonce==='string'&&/^[a-f0-9]{32}$/.test(q.nonce)&&typeof q.manifestSha==='string'&&/^[a-f0-9]{64}$/.test(q.manifestSha)&&Number.isSafeInteger(q.revision)&&q.revision>=0;
  const emit=(q,x,y)=>{
    if(!validPin(q)||typeof q.requestId!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(q.requestId)||!Number.isFinite(x)||!Number.isFinite(y)||x<0||y<0||x>=innerWidth||y>=innerHeight)return;
    const target=hint(x,y);hasHint=!!target;
    parent.postMessage({type:PROTO+'/hint',nonce:q.nonce,requestId:q.requestId,manifestSha:q.manifestSha,revision:q.revision,x,y,
      viewport:{width:innerWidth,height:innerHeight},scroll:{x:Math.round(scrollX),y:Math.round(scrollY)},target:replayUnavailable?null:target,...(replayIds.size?{replayClicks:[...replayClicks]}:{})},PARENT);
  };
  addEventListener('message',e=>{
    if(e.source!==parent||e.origin!==PARENT)return;const q=e.data;
    if(!validPin(q))return;
    if(q.type===PROTO+'/arm'){hasHint=false;armed={nonce:q.nonce,manifestSha:q.manifestSha,revision:q.revision};return;}
    if(q.type===PROTO)emit(q,q.x,q.y);
  });
  const invalidate=()=>{
    if(hasHint&&armed){hasHint=false;parent.postMessage({type:PROTO+'/invalidate',...armed},PARENT);}
  };
  const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  const remove=()=>{if(hold)clearTimeout(hold);hold=null;stroke=null;if(svg)svg.remove();svg=null;line=null;};
  const begin=(type,p)=>{
    remove();stroke={type,active:true,points:[p],start:Date.now(),scrollX,scrollY};
    svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('aria-hidden','true');svg.setAttribute('data-merlin-ink','');svg.style.cssText='position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483647;overflow:hidden';
    line=document.createElementNS('http://www.w3.org/2000/svg','polyline');line.setAttribute('fill','none');line.setAttribute('stroke','#45bfff');line.setAttribute('stroke-width','4');line.setAttribute('stroke-linecap','round');line.setAttribute('stroke-linejoin','round');line.style.filter='drop-shadow(0 0 5px #007dff)';svg.append(line);document.body.append(svg);
  };
  const append=p=>{
    if(!stroke?.active||Date.now()-stroke.start>8000||scrollX!==stroke.scrollX||scrollY!==stroke.scrollY){remove();return;}
    const points=stroke.points;if(points.length>=256){remove();return;}
    if(distance(points[points.length-1],p)>=2)points.push(p);
    line?.setAttribute('points',points.map(a=>a.x+','+a.y).join(' '));
  };
  const finish=p=>{
    if(!stroke?.active){remove();return;}append(p);if(!stroke)return;
    const points=stroke.points,start=points[0],end=points[points.length-1];let length=0;
    for(let i=1;i<points.length;i++)length+=distance(points[i-1],points[i]);
    const minX=Math.min(...points.map(a=>a.x)),maxX=Math.max(...points.map(a=>a.x)),minY=Math.min(...points.map(a=>a.y)),maxY=Math.max(...points.map(a=>a.y));
    const closed=points.length>=8&&length>=100&&maxX-minX>=28&&maxY-minY>=28&&distance(start,end)<=Math.min(36,length*.24);
    suppress=Date.now()+450;
    const q=armed&&{...armed,requestId:Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('')};remove();
    if(q&&closed)emit(q,(minX+maxX)/2,(minY+maxY)/2);
  };
  const stop=e=>{if(e.cancelable)e.preventDefault();e.stopImmediatePropagation();};
  const blocked=e=>e.target instanceof Element&&!!e.target.closest('input,textarea,select,[contenteditable="true"]');
  // Ordinary mouse clicks and wheel scrolling retain normal behavior.
  addEventListener('pointerdown',e=>{if(!armed||e.pointerType==='touch'||e.button!==0||!e.shiftKey||blocked(e))return;stop(e);begin('pointer',{x:e.clientX,y:e.clientY});},true);
  addEventListener('pointermove',e=>{if(stroke?.type!=='pointer')return;stop(e);append({x:e.clientX,y:e.clientY});},true);
  addEventListener('pointerup',e=>{if(stroke?.type!=='pointer')return;stop(e);finish({x:e.clientX,y:e.clientY});},true);
  addEventListener('pointercancel',()=>{if(stroke?.type==='pointer')remove();},true);
  // Touch is passive until a deliberate 330 ms stationary hold. An ordinary
  // tap/swipe cancels the candidate, leaving native scroll/click unchanged.
  addEventListener('touchstart',e=>{
    if(!armed||e.touches.length!==1||blocked(e)){remove();return;}
    const t=e.touches[0],p={x:t.clientX,y:t.clientY};remove();
    stroke={type:'touch',active:false,points:[p],start:Date.now(),scrollX,scrollY,identifier:t.identifier};
    hold=setTimeout(()=>{if(stroke?.type==='touch'&&!stroke.active){const ident=stroke.identifier;begin('touch',p);stroke.identifier=ident;}},330);
  },{passive:true,capture:true});
  addEventListener('touchmove',e=>{
    if(stroke?.type!=='touch')return;
    const t=[...e.touches].find(t=>t.identifier===stroke.identifier);if(!t||e.touches.length!==1){remove();return;}
    const p={x:t.clientX,y:t.clientY};
    if(!stroke.active){if(distance(stroke.points[0],p)>9)remove();return;}
    if(!e.cancelable){remove();return;}stop(e);append(p);
  },{passive:false,capture:true});
  addEventListener('touchend',e=>{
    if(stroke?.type!=='touch')return;
    const t=[...e.changedTouches].find(t=>t.identifier===stroke.identifier);
    if(!stroke.active||!t){remove();return;}stop(e);finish({x:t.clientX,y:t.clientY});
  },{passive:false,capture:true});
  addEventListener('touchcancel',remove,true);
  addEventListener('contextmenu',e=>{if(stroke?.active)stop(e);},true);
  addEventListener('click',e=>{
    if(Date.now()<suppress){stop(e);return;}invalidate();
    if(replayIds.size&&e.isTrusted){const b=e.target instanceof Element?e.target.closest('button'):null;
      if(b&&!b.disabled){const id=stable(b);if(replayIds.has(id)&&replayClicks.length<16)replayClicks.push(id);else replayUnavailable=true;}
    }
    const link=e.target instanceof Element?e.target.closest('a[href]'):null;
    // This is a single reviewed entry, not a browser/navigation tool.
    if(link&&!String(link.getAttribute('href')||'').startsWith('#'))stop(e);
  },true);
  addEventListener('scroll',()=>{if(stroke)remove();invalidate();},{passive:true,capture:true});
  addEventListener('blur',remove,true);
  addEventListener('resize',()=>{remove();invalidate();},true);
  addEventListener('pagehide',invalidate,true);
  // Only invalidate an outstanding focus once when ordinary app DOM changes.
  // Ink's own transient SVG mutations do not invalidate a just-emitted hint.
  const ink=e=>e instanceof Element&&(e.hasAttribute('data-merlin-ink')||!!e.closest('[data-merlin-ink]'));
  if('MutationObserver' in window)new MutationObserver(records=>{
    if(hasHint&&records.some(r=>!ink(r.target)&&(r.type!=='childList'||[...r.addedNodes,...r.removedNodes].some(n=>!ink(n)))))invalidate();
  }).observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});
  })();`;
}
