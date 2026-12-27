import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {WebSocket} from 'ws';
import {openLocalCallHost} from '../src/local-call-host.ts';
import {CoreStore} from '../src/store.ts';
import {createFixtureAuthenticator} from '../src/auth.ts';
import {fixedCallFixtureSettings} from '../../../packages/voice-runtime/src/call-fixture.ts';
import {STREAM_PACKET_BYTES} from '../../../packages/voice-runtime/src/stream-types.ts';

const marker=()=>Buffer.alloc(STREAM_PACKET_BYTES,17);
async function until(p:()=>boolean){const deadline=Date.now()+2500;while(!p()){if(Date.now()>deadline)throw Error('Timeout');await sleep(5);}}
async function setup(bounds:{sessionMs?:number;idleMs?:number}={}){
  const store=new CoreStore(':memory:');const project=store.createProject('Local call synthetic','owner');
  store.setMember(project.id,'owner','viewer','viewer');
  const owner='local-fixture-owner-credential',viewer='local-fixture-viewer-credential';
  const sourceAuth=createFixtureAuthenticator([{id:'owner',token:owner},{id:'viewer',token:viewer}]);
  let consent=true,valid=true;
  const auth={...sourceAuth,authenticate:(h:Parameters<typeof sourceAuth.authenticate>[0])=>valid?sourceAuth.authenticate(h):null};
  // The underlying fixture's contract is synchronous; the type exposes the
  // union shared with external authenticators.
  const confirmation={sessionId:'fixture-call',projectId:project.id,tenantId:'local-fixture',actorId:'owner',
    mode:'local-call-fixture' as const,confirmAudioSend:true as const,confirmAutomaticReply:true as const};
  const host=await openLocalCallHost({enabled:true,auth,store,confirmation,currentConsent:()=>consent,sessionMs:2000,idleMs:800,...bounds});
  const sockets:WebSocket[]=[];
  function client(token=owner,origin=host.origin){
    const ws=new WebSocket(host.endpoint,{origin,headers:{authorization:'Bearer '+token}});
    // Capture first frame before open callback resolves.
    const events:(Record<string,unknown>|Buffer)[]=[];
    ws.on('message',(b,binary)=>{const buf=Buffer.isBuffer(b)?b:Buffer.from(b as ArrayBuffer);events.push(binary?Buffer.from(buf):JSON.parse(buf.toString()));});
    ws.on('error',()=>{});sockets.push(ws);return{ws,events};
  }
  async function connect(){const socket=client();await once(socket.ws,'open');await until(()=>socket.events.length===1);return socket;}
  async function begin(){const socket=await connect();socket.ws.send(JSON.stringify(fixedCallFixtureSettings()));await until(()=>socket.events.length===2);return socket;}
  async function close(){for(const ws of sockets)ws.terminate();await host.close();store.close();}
  return {host,store,auth,confirmation,client,connect,begin,owner,viewer,close,revoke:()=>{consent=false;},revokeAuth:()=>{valid=false;}};
}
function types(values:(Record<string,unknown>|Buffer)[]){return values.map(v=>Buffer.isBuffer(v)?'PCM':v.type);}
test('dedicated fixture HTTP unavailable, wrong origin, viewer and missing owner auth fail before release',async()=>{
 const f=await setup();try{
  assert.equal((await fetch(f.host.origin+'/')).status,404);
  for(const [token,origin] of [[f.owner,'http://localhost:1234'],[f.viewer,f.host.origin],['wrong',f.host.origin]]){
    const c=f.client(token,origin);await until(()=>c.ws.readyState===WebSocket.CLOSED);assert.equal(c.events.length,0);
  }
  const c=await f.begin();assert.deepEqual(types(c.events),['Welcome','SettingsApplied']);
  const another=f.client();await until(()=>another.ws.readyState===WebSocket.CLOSED);assert.equal(another.events.length,0);
 }finally{await f.close();}
});
test('fixed synthetic input marker produces typed reply and bounded silence; hangup closes one-use host',async()=>{
 const f=await setup();try{
  const c=await f.begin();c.ws.send(marker());
  await until(()=>types(c.events).includes('AgentAudioDone'));
  assert.deepEqual(types(c.events),['Welcome','SettingsApplied','UserStartedSpeaking','ConversationText','ConversationText','AgentStartedSpeaking','PCM','PCM','AgentAudioDone']);
  const pcm=c.events.filter(Buffer.isBuffer);assert.equal(pcm.length,2);assert(pcm.every(b=>b.length===STREAM_PACKET_BYTES&&b.every(v=>v===0)));
  assert.equal((c.events[3] as Record<string,unknown>).content,'Synthetic input marker 1.');
  c.ws.close();await until(()=>c.ws.readyState===WebSocket.CLOSED);
  const second=f.client();await until(()=>second.ws.readyState===WebSocket.CLOSED);assert.equal(second.events.length,0);
 }finally{await f.close();}
});
test('interruption invalidates queued synthetic reply before release and starts a new turn',async()=>{
 const f=await setup();try{
  const c=await f.begin();c.ws.send(marker());await until(()=>types(c.events).includes('AgentStartedSpeaking'));
  c.ws.send(marker());await until(()=>types(c.events).includes('AgentAudioDone'));
  const events=types(c.events);
  assert.equal(events.filter(x=>x==='UserStartedSpeaking').length,2);
  assert.equal(events.filter(x=>x==='PCM').length,2);
  assert.equal(events.filter(x=>x==='AgentAudioDone').length,1);
  assert.equal((c.events.find(v=>!Buffer.isBuffer(v)&&v.content==='Synthetic input marker 2.') as Record<string,unknown>).role,'user');
 }finally{await f.close();}
});
test('consent and current owner auth rechecked before every release and timer closes idle revocation',async()=>{
 for(const revoke of ['revoke','revokeAuth'] as const){
  const f=await setup();try{
   const c=await f.begin();c.ws.send(marker());await until(()=>types(c.events).includes('AgentStartedSpeaking'));
   f[revoke]();await until(()=>c.ws.readyState===WebSocket.CLOSED);
   assert.equal(types(c.events).filter(x=>x==='PCM'||x==='AgentAudioDone').length,0);
  }finally{await f.close();}
 }
});
test('rejects generic settings/tools and non-synthetic input; independent idle and duration cutoffs',async()=>{
 const messages=[{type:'Settings',agent:{think:{provider:{endpoint:'other'}}}},{type:'FunctionCallRequest',functions:[]}];
 for(const message of messages){const f=await setup();try{const c=await f.connect();c.ws.send(JSON.stringify(message));await until(()=>c.ws.readyState===WebSocket.CLOSED);assert.deepEqual(types(c.events),['Welcome']);}finally{await f.close();}}
 const f=await setup();try{const c=await f.begin();c.ws.send(Buffer.alloc(STREAM_PACKET_BYTES));await until(()=>c.ws.readyState===WebSocket.CLOSED);assert.deepEqual(types(c.events),['Welcome','SettingsApplied']);}finally{await f.close();}
 for(const bounds of [{idleMs:200},{sessionMs:200,idleMs:200}]){const h=await setup(bounds);try{const c=await h.begin();await until(()=>c.ws.readyState===WebSocket.CLOSED);assert.deepEqual(types(c.events),['Welcome','SettingsApplied']);}finally{await h.close();}}
});
