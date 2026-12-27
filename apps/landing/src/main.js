import {mountPresence,APPROVED_ARTWORK_URL} from '@merlin/presence-visual';
import {mountDataField} from './data-field.js';

const hero=document.querySelector('#hero-art'),host=document.querySelector('#merlin-presence');
const button=document.querySelector('#motion-control'),label=document.querySelector('#motion-label');
const media=matchMedia('(prefers-reduced-motion: reduce)');
let manual=false,lowPower=false,disposed=false,presence=null;
const scenes=[];
const observer=new MutationObserver(()=>{
  const canvas=host.querySelector('canvas[data-merlin-presence=hero]');
  host.dataset.mounted=String(canvas?.dataset.artwork==='ready');
  if(canvas?.dataset.performancePaused==='true'&&!manual&&!media.matches)reportLowPower();
});
function apply(){
  const stopped=manual||lowPower||media.matches;
  hero.dataset.motionMode=media.matches?'reduced-motion':lowPower?'performance-paused':manual?'manual-paused':'running';
  hero.dataset.paused=String(stopped);
  button.disabled=media.matches;button.setAttribute('aria-pressed',String(stopped));
  label.textContent=media.matches?'Reduced motion':lowPower?'Resume motion · low-power pause':manual?'Resume motion':'Pause motion';
  button.title=lowPower?'Motion paused to keep the site responsive. Resume when you want.':'';
  for(const scene of scenes)scene.pause(stopped);
  presence?.setVisible(!(manual||lowPower));
}
function reportLowPower(){if(disposed||lowPower||manual||media.matches)return;lowPower=true;apply();}
try{
  const fallback=host.querySelector('.presence-fallback');
  // Use the exact shared canonical URL in the script as well as the HTML
  // no-JS source. The image is never recolored or imitated.
  fallback.src=APPROVED_ARTWORK_URL;
  observer.observe(host,{attributes:true,subtree:true,attributeFilter:['data-artwork','data-performance-paused']});
  presence=mountPresence(host,{layout:'hero',state:'idle',quality:'auto'});
}catch{host.dataset.mounted='false';}
scenes.push(mountDataField(document.querySelector('#data-field'),hero,{onLowPower:reportLowPower}));
scenes.push(mountDataField(document.querySelector('#memory-field'),document.querySelector('.memory-section'),{mode:'memory',onLowPower:reportLowPower}));
button.addEventListener('click',()=>{
  if(media.matches)return;
  if(lowPower){lowPower=false;manual=false;}else manual=!manual;
  apply();
});
media.addEventListener('change',apply);
apply();

// A small, physical depth response on the actual product screenshot only.
// No fabricated application state or simulated provider activity.
const shot=document.querySelector('#workspace-shot');
const captureButtons=[...shot.querySelectorAll('[data-show-workspace]')];
function chooseCapture(name){
  for(const picture of shot.querySelectorAll('[data-workspace-state]'))picture.hidden=picture.dataset.workspaceState!==name;
  for(const control of captureButtons)control.setAttribute('aria-pressed',String(control.dataset.showWorkspace===name));
}
for(const control of captureButtons)control.addEventListener('click',()=>chooseCapture(control.dataset.showWorkspace));

function tilt(e){
  if(media.matches||manual||lowPower||e.pointerType==='touch'||innerWidth<761)return;
  const r=shot.getBoundingClientRect(),x=(e.clientX-r.left)/r.width*2-1,y=(e.clientY-r.top)/r.height*2-1;
  shot.style.setProperty('--shot-rx',(-y*1.6).toFixed(2)+'deg');shot.style.setProperty('--shot-ry',(x*1.8).toFixed(2)+'deg');
}
function resetTilt(){shot.style.setProperty('--shot-rx','0deg');shot.style.setProperty('--shot-ry','0deg');}
shot.addEventListener('pointermove',tilt,{passive:true});shot.addEventListener('pointerleave',resetTilt);
window.addEventListener('pagehide',e=>{
  if(e.persisted)return;disposed=true;observer.disconnect();media.removeEventListener('change',apply);
  for(const scene of scenes)scene.dispose();presence?.dispose();
  shot.removeEventListener('pointermove',tilt);shot.removeEventListener('pointerleave',resetTilt);
},{once:true});
