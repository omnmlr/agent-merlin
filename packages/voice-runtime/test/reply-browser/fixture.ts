import { ReplySession,HttpReplyHost,BrowserReplyPlayback } from '../../src/index.ts';
import type { ReplyDraft,ReplySnapshot } from '../../src/index.ts';
const scope={projectId:'fixture-project',tenantId:'fixture-tenant',actorId:'fixture-owner'} as const;
const audio=document.querySelector<HTMLAudioElement>('#reply-audio')!;
let draft:Readonly<ReplyDraft>|undefined;
let snap:ReplySnapshot;
const session=new ReplySession({host:new HttpReplyHost(scope.projectId),scope,mode:'fixture',isCurrentOwner:()=>true,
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
Object.assign(window,{replyFixture:{snapshot:()=>snap,audio:()=>({paused:audio.paused,src:audio.getAttribute('src'),currentTime:audio.currentTime,duration:audio.duration,readyState:audio.readyState})}});
