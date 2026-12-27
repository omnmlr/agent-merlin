import {createServer} from 'node:http';
import type {IncomingMessage} from 'node:http';
import {WebSocket,WebSocketServer} from 'ws';
import {isDeepStrictEqual} from 'node:util';
import {capRole} from './auth.ts';
import type {Authenticator} from './types.ts';
import type {CoreStore} from './store.ts';
import {VOICE_CAPTURE_MAX_BYTES,VOICE_CAPTURE_MAX_MS} from './voice-ingress.ts';
import {fixedCallFixtureSettings} from '../../../packages/voice-runtime/src/call-fixture.ts';
import type {CallFixtureConfirmation} from '../../../packages/voice-runtime/src/call-fixture.ts';
import {STREAM_PACKET_BYTES,streamBytes,validStreamId} from '../../../packages/voice-runtime/src/stream-types.ts';

const PATH='/merlin-call-fixture',MAX_CONTROL=16384,MAX_QUEUE=4,MAX_TURNS=8;
const MAX_INPUT=Math.min(VOICE_CAPTURE_MAX_BYTES,streamBytes(VOICE_CAPTURE_MAX_MS));
const MAX_OUTPUT=streamBytes(15_000),MAX_SEND=65536;

/** Dedicated synthetic test listener. Not mounted in Core or staging; no
 * external authentication, production media, provider credentials or actions.
 * Trusted callers explicitly supply a current consent check, not client claims. */
export interface LocalCallHostConfig {
  enabled:true;
  auth:Authenticator;
  store:CoreStore;
  confirmation:CallFixtureConfirmation;
  currentConsent:()=>boolean;
  sessionMs?:number;
  idleMs?:number;
}
function bound(value:number,min:number,max:number){
  if(!Number.isSafeInteger(value)||value<min||value>max)throw Error('Invalid local fixture limit.');
  return value;
}
export async function openLocalCallHost(config:LocalCallHostConfig) {
  const c=Object.freeze({...config.confirmation});
  if(config.enabled!==true||config.auth.mode!=='local-fixture'||config.auth.provider!==undefined||
     !c||c.mode!=='local-call-fixture'||c.confirmAudioSend!==true||c.confirmAutomaticReply!==true||
     ![c.sessionId,c.projectId,c.tenantId,c.actorId].every(validStreamId)||
     typeof config.currentConsent!=='function')throw Error('Explicit local fixture owner consent is required.');
  const duration=bound(config.sessionMs??60000,100,60000),idle=bound(config.idleMs??10000,50,Math.min(duration,10000));
  // No HTTP page, routes, dispatch, or connection to an upstream.
  const server=createServer((_req,res)=>{res.writeHead(404,{'cache-control':'no-store'});res.end();});
  const wss=new WebSocketServer({noServer:true,maxPayload:MAX_CONTROL,perMessageDeflate:false});
  let origin='',consumed=false,stopped=false,active:WebSocket|undefined,finishActive:(()=>void)|undefined;
  const currentConsent=config.currentConsent,auth=config.auth,store=config.store;
  const headersOf=(req:IncomingMessage)=>Object.freeze({...req.headers});
  async function authorized(headers:ReturnType<typeof headersOf>) {
    try{
      if(stopped||currentConsent()!==true)return false;
      // This dedicated fixture accepts only the existing synchronous local
      // authenticator. Do not hold sockets open while external auth is pending.
      const principal=auth.authenticate(headers);
      if(principal instanceof Promise){void principal.catch(()=>{});return false;}
      return !stopped&&currentConsent()===true&&!!principal&&principal.id===c.actorId&&
        (principal.authScope??null)===store.projectScope(c.projectId)&&
        (principal.authScope??'local-fixture')===c.tenantId&&
        store.role(c.projectId,c.actorId)==='owner'&&
        (principal.roleCeiling===undefined||capRole('owner',principal.roleCeiling)==='owner');
    }catch{return false;}
  }
  server.on('upgrade',(req,socket,head)=>{
    socket.on('error',()=>socket.destroy());
    const reject=()=>socket.destroy();
    void (async()=>{
      if(stopped||consumed||req.url!==PATH||req.headers.host!==new URL(origin).host||
        req.headers.origin!==origin||req.socket.remoteAddress!=='127.0.0.1')return reject();
      const headers=headersOf(req);
      if(!await authorized(headers)||stopped||consumed||socket.destroyed)return reject();
      consumed=true;
      wss.handleUpgrade(req,socket,head,ws=>{
        if(stopped){ws.terminate();return;}
        active=ws;
        let alive=true,started=false,turn=0,inBytes=0,outBytes=0,generation=0,pending=0;
        const began=Date.now();let last=began;
        let replyTimer:ReturnType<typeof setTimeout>|undefined;
        const finish=()=>{
          if(!alive)return;
          alive=false;generation++;clearTimeout(replyTimer);clearInterval(watch);
          // Terminate to avoid delivering queued private data after revocation.
          ws.terminate();
        };
        finishActive=finish;
        const guard=async()=>{
          if(!alive||Date.now()-began>=duration||Date.now()-last>=idle||
            !await authorized(headers)||!alive||Date.now()-began>=duration||Date.now()-last>=idle){finish();return false;}
          return true;
        };
        const send=async(value:Record<string,unknown>|Buffer,expected=generation)=>{
          if(!await guard()||expected!==generation)return false;
          const payload=Buffer.isBuffer(value)?value:JSON.stringify(value);
          const bytes=Buffer.isBuffer(payload)?payload.length:Buffer.byteLength(payload);
          if(ws.readyState!==WebSocket.OPEN||ws.bufferedAmount+bytes>MAX_SEND){finish();return false;}
          try{ws.send(payload,err=>{if(err)finish();});return true;}catch{finish();return false;}
        };
        const watch=setInterval(()=>{void guard();},Math.min(idle,100));
        ws.on('error',finish);ws.on('close',finish);
        let queue=Promise.resolve();
        ws.on('message',(data,binary)=>{
          if(!alive||++pending>MAX_QUEUE){finish();return;}
          queue=queue.then(async()=>{
            if(!await guard())return;
            const b=Buffer.isBuffer(data)?data:undefined;
            if(!b){finish();return;}
            try{
              if(!started){
                if(binary||!isDeepStrictEqual(JSON.parse(b.toString('utf8')),fixedCallFixtureSettings())){finish();return;}
                started=true;last=Date.now();await send({type:'SettingsApplied'});return;
              }
              // Explicitly a fixture marker, not an actual recording. No raw
              // microphone support. Each marker is one complete synthetic turn;
              // during a response it is a deterministic interruption.
              if(!binary||b.length!==STREAM_PACKET_BYTES||!b.every(v=>v===17)||
                inBytes+b.length>MAX_INPUT||turn>=MAX_TURNS){finish();return;}
              inBytes+=b.length;last=Date.now();generation++;clearTimeout(replyTimer);
              const epoch=generation;turn++;
              if(!await send({type:'UserStartedSpeaking'},epoch))return;
              if(!await send({type:'ConversationText',role:'user',content:'Synthetic input marker '+turn+'.'},epoch))return;
              if(!await send({type:'ConversationText',role:'assistant',content:'Synthetic reply marker '+turn+'.'},epoch))return;
              if(!await send({type:'AgentStartedSpeaking'},epoch))return;
              const emitPacket=async(index:number)=>{
                if(epoch!==generation||!alive)return;
                if(outBytes+STREAM_PACKET_BYTES>MAX_OUTPUT){finish();return;}
                // Fixed silence: neither real speech nor synthesized user audio.
                const pcm=Buffer.alloc(STREAM_PACKET_BYTES);
                if(!await send(pcm,epoch))return;
                outBytes+=pcm.length;
                if(index===2)await send({type:'AgentAudioDone'},epoch);
                else if(alive&&epoch===generation)replyTimer=setTimeout(()=>{void emitPacket(index+1);},80);
              };
              replyTimer=setTimeout(()=>{void emitPacket(1);},80);
            }catch{finish();}finally{b.fill(0);}
          }).catch(finish).finally(()=>{pending--;});
        });
        void send({type:'Welcome',request_id:'local-call-fixture'});
      });
    })().catch(reject);
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const address=server.address();
  if(!address||typeof address==='string')throw Error('Local fixture listener unavailable.');
  origin='http://127.0.0.1:'+address.port;
  return Object.freeze({origin,endpoint:'ws://127.0.0.1:'+address.port+PATH,async close(){
    if(stopped)return;
    stopped=true;finishActive?.();active?.terminate();
    await new Promise<void>(resolve=>wss.close(()=>resolve()));
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }});
}
