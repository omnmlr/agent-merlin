import {mountLightForm} from './light-form.js';
import {mountPresence} from '@merlin/presence-visual';
import {mountJourney} from './journey.js';

const comparison=document.querySelector('#compare');
const stage=document.querySelector('#proof-stage');
const status=document.querySelector('#compare-status');
const revisionButtons=[...document.querySelectorAll('.revision-button')];
function updateComparison(value){
  const amount=Math.max(0,Math.min(100,Math.round(Number(value)||0)));
  stage.style.setProperty('--compare',amount+'%');
  stage.dataset.split=String(amount>0&&amount<100);
  comparison.value=String(amount);
  const message=amount===0?'Showing revision 1':amount===100?'Showing revision 0':`Comparing ${amount}% original · ${100-amount}% updated`;
  status.textContent=message;comparison.setAttribute('aria-valuetext',message);
  for(const button of revisionButtons){
    const active=button.dataset.revision==='0'?amount===100:amount===0;
    button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
  }
}
comparison.addEventListener('input',()=>updateComparison(comparison.value));
for(const button of revisionButtons)button.addEventListener('click',()=>updateComparison(button.dataset.revision==='0'?100:0));
updateComparison(comparison.value);

const canvas=document.querySelector('#light-form'),host=document.querySelector('#hero-art');
const motionButton=document.querySelector('#motion-control'),motionLabel=document.querySelector('#motion-label');
let paused=false;
const journey=mountJourney({canvases:[...document.querySelectorAll('#chapter-orbit,#closing-constellation')],card:document.querySelector('.proof-figure')});
const presenceHost=document.querySelector('#merlin-presence');
let presence=null;
try{
  // A shared original visual entity. The public landing has no live session.
  // Always idle; the preview workspace owns any synthetic interactions.
  presence=mountPresence(presenceHost,{layout:'hero',state:'idle',quality:'low'});
  presenceHost.dataset.mounted='true';
}catch{
  // No WebGL/Canvas support: retain the authored SVG fallback.
  presenceHost.dataset.mounted='false';
}
const renderer=mountLightForm(canvas,host,state=>{
  paused=state.paused;host.dataset.paused=String(state.paused);
  host.dataset.motionMode=!state.available?'unavailable':state.reduced?'reduced-motion':state.performance?'performance-paused':state.paused?'manual-paused':'running';
  presence?.setVisible(!state.paused||state.reduced);
  journey.pause(state.paused&&!state.reduced);
  motionButton.disabled=!state.available||state.reduced;
  motionButton.setAttribute('aria-pressed',String(state.paused));
  motionLabel.textContent=!state.available?'Static artwork':state.reduced?'Reduced motion':state.performance?'Resume motion · low-power pause':state.paused?'Resume motion':'Pause motion';
  motionButton.title=state.performance?'Motion paused to keep this page responsive. Resume when you want.':'';
});
motionButton.addEventListener('click',()=>renderer.pause(!paused));
window.addEventListener('pagehide',event=>{if(!event.persisted){renderer.dispose();presence?.dispose();journey.dispose();}},{once:true});
