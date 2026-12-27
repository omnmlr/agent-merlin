import {mountPresence,type PresenceRenderer,type PresenceState,type PresenceQuality, type PresenceOptions} from '../src/index.ts';
declare global {interface Window{lumenDemo:{
  states:(state:PresenceState)=>void;level:(value:number)=>void;visible:(value:boolean)=>void;
  metrics:()=>ReturnType<PresenceRenderer['metrics']>[];dispose:()=>void;
}}}
const query=new URLSearchParams(location.search);
const backend=query.get('backend')==='canvas2d'?'canvas2d':'auto';
const quality=(query.get('quality')??'auto') as PresenceQuality;
const setup:PresenceOptions={state:'working',quality,backend};
if(query.get('static')==='1')setup.reducedMotion=true;
const get=(id:string)=>document.getElementById(id)!;
const single=query.get('single');
let renderers:PresenceRenderer[];
if(single==='compact'||single==='hero'){
  document.body.classList.add('benchmark');
  const el=get(single==='compact'?'compact88':'lumen');
  document.body.append(el);
  el.classList.add('benchmark-figure');
  if(single==='compact'){
    const size=Math.max(40,Math.min(88,Number(query.get('size')??88)||88));
    el.style.width=size+'px';el.style.height=(size===88?76:size)+'px';
  }
  renderers=[mountPresence(el,{...setup,layout:single})];
}else{
  renderers=[
    mountPresence(get('lumen'),{...setup,layout:'hero'}),
    mountPresence(get('compact40'),{...setup,layout:'compact'}),
    mountPresence(get('compact64'),{...setup,layout:'compact'}),
    mountPresence(get('compact88'),{...setup,layout:'compact'}),
  ];
}
const labels:Record<PresenceState,string>={idle:'Idle',listening:'Listening',working:'Working',approval:'Approval'};
const setState=(state:PresenceState)=>{
  for(const r of renderers)r.setState(state);
  get('state-name').textContent=labels[state];
  for(const button of document.querySelectorAll<HTMLButtonElement>('[data-state]'))button.setAttribute('aria-pressed',String(button.dataset.state===state));
};
for(const button of document.querySelectorAll<HTMLButtonElement>('[data-state]'))button.addEventListener('click',()=>setState(button.dataset.state as PresenceState));
window.lumenDemo={states:setState,level:value=>renderers.forEach(r=>r.setLevel(value)),visible:value=>renderers.forEach(r=>r.setVisible(value)),
  metrics:()=>renderers.map(r=>r.metrics()),dispose:()=>renderers.forEach(r=>r.dispose())};
