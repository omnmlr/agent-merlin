import { StreamingVoiceSession,LoopbackVoiceFixtureProvider,BrowserStreamingReplyPlayback } from '../../src/index.ts';
import type { StreamConfirmation,StreamingSnapshot,ReviewedStreamUtterance } from '../../src/index.ts';
const tracks:MediaStreamTrack[]=[];const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getUserMedia=async constraints=>{const m=await original(constraints);tracks.push(...m.getTracks());return m;};
const scope={projectId:'voice-stream-project',tenantId:'fixture-tenant',actorId:'fixture-owner'},calls:string[]=[];let reviewed:ReviewedStreamUtterance|undefined;
const player=new BrowserStreamingReplyPlayback();const output=document.querySelector<HTMLOutputElement>('#status')!;
const render=(s:StreamingSnapshot)=>{output.value=s.phase+' / '+(s.speech?.state??'quiet')+' / '+(s.reply?.status??'no reply');};
const session=new StreamingVoiceSession({scope,limits:{maxSessionMs:12_000,maxInputMs:4_000,maxReplyMs:1_200,maxBufferedReplyMs:800,maxTurns:3},canUse:()=>true,playback:player,
 provider:new LoopbackVoiceFixtureProvider('ws://'+location.host+'/merlin-voice-fixture'),authority:{async authorize(r,c){calls.push('explicit-fixture-grant');if(r.mode!=='fixture'||c.mode!=='fixture')throw Error('Only explicit local fixture grants.');return{sessionId:r.sessionId,grantId:'browser-fixture-grant',projectId:r.scope.projectId,tenantId:r.scope.tenantId,actorId:r.scope.actorId,mode:'fixture',expiresAt:Date.now()+r.limits.maxSessionMs,limits:r.limits,allowReplyAudio:c.allowReplyAudio};}},onState:render});
const r=session.request();const confirmation:StreamConfirmation={sessionId:r.sessionId,projectId:scope.projectId,tenantId:scope.tenantId,actorId:scope.actorId,mode:'fixture',purpose:'streaming-transcription',selfRecorded:true,singleSpeaker:true,sendWhileSpeaking:true,allowReplyAudio:true};
const button=(id:string,fn:()=>void)=>document.querySelector<HTMLButtonElement>('#'+id)!.addEventListener('click',fn);
button('start',()=>{if(document.querySelector<HTMLInputElement>('#consent')!.checked)void session.start(confirmation);});
button('review',()=>{const d=session.snapshot().draft;if(d){reviewed=session.reviewFinal({sessionId:d.sessionId,turnId:d.turnId,sequence:d.sequence,text:d.text,confirm:true});calls.push('exact-private-review');}});
button('speak',()=>{if(reviewed){session.speakApprovedReply({sessionId:reviewed.sessionId,turnId:reviewed.turnId,text:'Synthetic reply requested explicitly by owner.',confirmPlayback:true});calls.push('explicit-reply');}});
button('finish',()=>session.finishListening());button('stop',()=>{session.stop();reviewed=undefined;});render(session.snapshot());
Object.assign(window,{streamFixture:{snapshot:()=>session.snapshot(),calls:()=>[...calls],tracks:()=>tracks.map(t=>t.readyState),reviewed:()=>reviewed?{...reviewed}:null}});
