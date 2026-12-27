import { ReplySession,HttpReplyHost,BrowserReplyPlayback } from '../../src/index.ts';
import type { ReplyDraft,ReplySnapshot,ReplyScope } from '../../src/index.ts';
interface Bootstrap {scope:ReplyScope;token:string;}
const bootstrap=(window as Window&{replyCoreBootstrap?:Bootstrap}).replyCoreBootstrap;
if(!bootstrap)throw Error('Local fixture bootstrap required');
delete (window as Window&{replyCoreBootstrap?:Bootstrap}).replyCoreBootstrap;
const scope=Object.freeze({...bootstrap.scope});
const audio=document.querySelector<HTMLAudioElement>('#reply-audio')!;
let draft:Readonly<ReplyDraft>|undefined,snap:ReplySnapshot;
const mediaEvents:{type:string;currentTime:number;duration:number;src:string|null}[]=[];
const playbackBytes:{byteLength:number;nonzeroSamples:number;url:string}[]=[];
const playbackChecks:Promise<void>[]=[];
for(const type of ['playing','timeupdate','ended'] as const){
  audio.addEventListener(type,()=>{
    const src=audio.getAttribute('src');
    mediaEvents.push({type,currentTime:audio.currentTime,duration:audio.duration,src});
    if(type==='playing'&&src?.startsWith('blob:')){
      // Test-only inspection of already local private audio, never an upload.
      playbackChecks.push(fetch(src).then(r=>r.arrayBuffer()).then(b=>{
        const v=new DataView(b);let nonzeroSamples=0;
        for(let i=44;i<b.byteLength;i+=2)if(v.getInt16(i,true)!==0)nonzeroSamples++;
        playbackBytes.push({byteLength:b.byteLength,nonzeroSamples,url:src});
      }));
    }
  });
}
const session=new ReplySession({host:new HttpReplyHost(scope.projectId,{token:bootstrap.token}),scope,mode:'fixture',isCurrentOwner:()=>true,
  playback:new BrowserReplyPlayback(audio),onState:s=>{snap=s;document.querySelector('#phase')!.textContent=s.phase;}});
snap=session.snapshot();
document.querySelector('#review')!.addEventListener('click',async()=>{draft=await session.review(document.querySelector<HTMLTextAreaElement>('#draft')!.value);});
document.querySelector('#confirm')!.addEventListener('click',()=>{
  if(draft)session.confirm({...scope,replyId:draft.replyId,revision:draft.revision,text:draft.text,sha256:draft.sha256,mode:'fixture',purpose:'buffered-speech-reply',approvedExactText:true,sendForSynthesis:true});
});
document.querySelector('#send')!.addEventListener('click',()=>void session.submit());
document.querySelector('#play')!.addEventListener('click',()=>void session.play());
document.querySelector('#stop')!.addEventListener('click',()=>session.stopPlayback());
document.querySelector('#revoke')!.addEventListener('click',()=>void session.revoke());
document.querySelector('#dispose')!.addEventListener('click',()=>session.dispose());
Object.assign(window,{replyCoreFixture:{snapshot:()=>snap,audio:()=>({paused:audio.paused,src:audio.getAttribute('src')}),
  mediaEvents:()=>mediaEvents.slice(),verifiedBytes:async()=>{await Promise.all(playbackChecks);return playbackBytes.slice();}}});
