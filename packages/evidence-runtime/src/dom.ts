import type { MeasuredObject } from './identity.js';

/** Executed in a CDP isolated world, not the page's JavaScript realm.
 * Accessible-name subset is intentionally conservative (not a full ARIA implementation).
 */
export function measureDOM(point?:{x:number;y:number}):{objects:MeasuredObject[]; hit:number|null} {
  const plain=(v:string|null|undefined)=> (v??'').replace(/\s+/g,' ').trim();
  const safe=(v:string|null|undefined)=>{const s=plain(v);return s.length>512||/[\u0000-\u001f]|<\/?[a-z][^>]*>|^\s*(?:javascript|vbscript|data):/i.test(s)?null:s;};
  const norm=(x:string|null)=>x??'';
  const stable=(e:Element)=>{const s=e.getAttribute('data-merlin-id');return s&&/^[A-Za-z0-9][A-Za-z0-9_:.@/-]{0,159}$/.test(s)&&!['constructor','prototype','__proto__'].includes(s)?s:null;};
  const role=(e:Element)=>plain(e.getAttribute('role'))||({BUTTON:'button',A:e.hasAttribute('href')?'link':'',INPUT:({checkbox:'checkbox',radio:'radio',button:'button',submit:'button',range:'slider'}[e.getAttribute('type')??'text']??'textbox'),TEXTAREA:'textbox',SELECT:'combobox',MAIN:'main',NAV:'navigation',ASIDE:'complementary',ARTICLE:'article',SECTION:'region',HEADER:'banner',FOOTER:'contentinfo',FORM:'form',H1:'heading',H2:'heading',H3:'heading',H4:'heading',H5:'heading',H6:'heading',IMG:'img'} as Record<string,string>)[e.tagName]||'';
  const label=(e:Element)=>{
    const refs=plain(e.getAttribute('aria-labelledby')).split(' ').filter(Boolean);
    if(refs.length){
      const labels=refs.map(id=>{const matches=[...document.querySelectorAll('[id]')].filter(x=>x.id===id);return matches.length===1?safe(matches[0]!.textContent):null;});
      if(labels.some(x=>!x))return '';
      return labels.join(' ');
    }
    if(e.hasAttribute('aria-label'))return norm(safe(e.getAttribute('aria-label')));
    if(e instanceof HTMLInputElement||e instanceof HTMLTextAreaElement||e instanceof HTMLSelectElement){
      if(e.labels?.length)return norm(safe([...e.labels].map(x=>x.textContent).join(' ')));
      if(e instanceof HTMLInputElement&&['submit','button'].includes(e.type))return norm(safe(e.value));
      return '';
    }
    if(e instanceof HTMLImageElement)return norm(safe(e.alt));
    return norm(safe(e.textContent));
  };
  const context=(e:Element)=>{
    const out:string[]=[];
    for(let p=e.parentElement;p&&out.length<16;p=p.parentElement){
      const key=stable(p);
      if(key)out.push('id:'+key);
      const r=role(p);
      if(['region','main','navigation','complementary','article','form','group','listitem','dialog'].includes(r)){
        const heading=[...p.children].find(c=>/^H[1-6]$/.test(c.tagName));
        const title=p.hasAttribute('aria-label')||p.hasAttribute('aria-labelledby')?label(p):heading?label(heading):'';
        if(title)out.push('landmark:'+r+':'+title);
      }
    }
    return [...new Set(out)];
  };
  const elements=[...document.querySelectorAll('body *')];
  if(elements.length>8000)throw Error('DOM size exceeds limit');
  const eligible=elements.filter(e=>stable(e)||e.hasAttribute('data-merlin-id')||role(e)||['P','SPAN','DIV','LI','LABEL'].includes(e.tagName));
  if(eligible.length>2000)throw Error('Projection candidate limit');
  let hit:number|null=null;
  const clicked=point?document.elementFromPoint(point.x,point.y):null;
  if(clicked){let target:Element|null=clicked;while(target&&!stable(target)&&!role(target))target=target.parentElement; if(!target){target=clicked;while(target&&!eligible.includes(target))target=target.parentElement;} if(target&&eligible.includes(target))hit=eligible.indexOf(target);}
  return {hit,objects:eligible.map((e,index)=>{
    const r=e.getBoundingClientRect(),s=getComputedStyle(e);
    const tag=e.tagName.toLowerCase();
    const cssNum=(v:string)=>Number.isFinite(parseFloat(v))?parseFloat(v):null;
    const href=e instanceof HTMLAnchorElement?safe(e.getAttribute('href')):null;
    let effectiveOpacity=1;for(let parent:Element|null=e;parent;parent=parent.parentElement)effectiveOpacity*=Number(getComputedStyle(parent).opacity);
    const visible=r.width>0&&r.height>0&&s.display!=='none'&&s.visibility==='visible'&&effectiveOpacity>0;
    const inViewport=visible&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight;
    return {index,fingerprint:{stableId:stable(e),tag,role:role(e),name:label(e),context:context(e),href},
      properties:{x:r.x,y:r.y,width:r.width,height:r.height,visible,inViewport,focused:document.activeElement===e,enabled:!e.matches(':disabled,[aria-disabled="true"]'),
        text:safe(e.textContent),role:role(e),fontSize:cssNum(s.fontSize),fontWeight:cssNum(s.fontWeight),opacity:cssNum(s.opacity),effectiveOpacity,
        color:safe(s.color),backgroundColor:safe(s.backgroundColor),display:s.display,
        paddingTop:cssNum(s.paddingTop),paddingRight:cssNum(s.paddingRight),paddingBottom:cssNum(s.paddingBottom),paddingLeft:cssNum(s.paddingLeft),
        value:e instanceof HTMLInputElement&&['password','file'].includes(e.type)?null:e instanceof HTMLInputElement||e instanceof HTMLTextAreaElement||e instanceof HTMLSelectElement?safe(e.value):null,
        checked:e instanceof HTMLInputElement&&['checkbox','radio'].includes(e.type)?e.checked:null}};
  })};
}
