import type {ScopedCallSnapshot} from '../../../packages/voice-runtime/src/scoped-call-client.ts';
import type {PresenceState} from './presence';

/** Explicitly gated, same-origin local test host only. A query alone never enables a socket. */
export function scopedWorkspaceCallAllowed(development:boolean,staging:boolean,publicFixture:boolean,flag:string|undefined,location:Pick<Location,'protocol'|'hostname'|'port'|'search'>){
  const q=new URLSearchParams(location.search),port=Number(location.port);
  return development&&!staging&&!publicFixture&&flag==='1'&&location.protocol==='http:'&&location.hostname==='127.0.0.1'&&Number.isSafeInteger(port)&&port>=1024&&port<=65535&&q.get('fixture')==='1'&&q.get('call-demo')==='1'&&q.get('call-transport')==='1';
}
export function scopedWorkspaceCallPresence(snapshot:ScopedCallSnapshot|null):PresenceState{
  const detail='Local synthetic transport · silent PCM · no microphone, model or agent';
  if(!snapshot)return {phase:'idle',label:'Consent required',detail};
  switch(snapshot.phase){
    case 'connecting':return {phase:'working',label:'Fixture connecting',detail};
    case 'listening':return {phase:'idle',label:snapshot.muted?'Input muted':'Fixture input ready',detail};
    case 'thinking':return {phase:'working',label:'Fixture processing',detail};
    case 'speaking':return {phase:'working',label:'Silent playback',detail};
    case 'draining':return {phase:'working',label:'Playback draining',detail};
    case 'interrupted':return {phase:'idle',label:'Call interrupted',detail:'Local source ended. A fresh explicitly consented source is required.'};
    case 'error':return {phase:'idle',label:'Fixture unavailable',detail:'Local synthetic transport ended; no live call occurred.'};
    case 'closed':return {phase:'idle',label:'Fixture call ended',detail};
    default:return {phase:'idle',label:'Consent required',detail};
  }
}
