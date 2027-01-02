import {createServer} from 'node:http';
import {readFileSync,writeFileSync,readdirSync,lstatSync,renameSync} from 'node:fs';
import {resolve,join,relative,extname} from 'node:path';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {parsePreviewSelection,previewEditResponse} from './public-preview-edit.mjs';
import {createOpenChessReader,requestsOpenChess,openChessReply} from './openchess-repository.mjs';

const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.woff2':'font/woff2','.woff':'font/woff','.json':'application/json','.txt':'text/plain','.ico':'image/x-icon','.mp3':'audio/mpeg','.glb':'model/gltf-binary'};
const BASES=['/api/projects/public-openchess/model/','/api/projects/public-demo/model/'];
const MAX_REQUESTS=24;
const MAX_VOICE_BYTES=960044;
export function validVoiceWav(b){
  return Buffer.isBuffer(b)&&b.length>=46&&b.length<=MAX_VOICE_BYTES&&b.length%2===0&&
    b.toString('ascii',0,4)==='RIFF'&&b.readUInt32LE(4)===b.length-8&&
    b.toString('ascii',8,16)==='WAVEfmt '&&b.readUInt32LE(16)===16&&b.readUInt16LE(20)===1&&b.readUInt16LE(22)===1&&
    b.readUInt32LE(24)===16000&&b.readUInt32LE(28)===32000&&b.readUInt16LE(32)===2&&b.readUInt16LE(34)===16&&
    b.toString('ascii',36,40)==='data'&&b.readUInt32LE(40)===b.length-44;
}
export function makeDemo({origin,staticRoot,budgetFile,complete,voice=null,limit=MAX_REQUESTS,readOpenChess=createOpenChessReader()}){
  const host=new URL(origin).host,root=resolve(staticRoot),files=new Map();
  // Enumerate only the dedicated published build; no dynamic filesystem access or symlinks.
  function walk(dir){
    for(const name of readdirSync(dir)){const p=join(dir,name),st=lstatSync(p);
      if(st.isSymbolicLink())throw Error('Public build must not have symlinks');
      if(st.isDirectory())walk(p);
      else if(st.isFile()&&MIME[extname(name)])files.set('/'+relative(root,p).split('/').map(encodeURIComponent).join('/'),[p,MIME[extname(name)]]);
    }
  }walk(root);
  if(!files.has('/index.html'))throw Error('Missing public demo build');
  // A launch must be explicitly provisioned with a budget file. Never silently reset on restart.
  function used(){const text=readFileSync(budgetFile,'utf8').trim();if(!/^\d{1,4}$/.test(text))throw Error('Invalid demo budget');return Number(text);}
  used();
  let busy=false, verified=false;
  function remain(){return Math.max(0,limit-used());}
  function reserve(){const n=used();if(n>=limit)return false;const temp=budgetFile+'.next';writeFileSync(temp,String(n+1)+'\n',{mode:0o600});renameSync(temp,budgetFile);return true;}
  const state=()=>({enabled:true,mode:'owner-byok',state:busy?'busy':remain()?'ready':'error',verified,source:'local-cpu',provider:'local-cpu',localAvailable:true,byokAvailable:false,model:'merlin-local',expiresAt:Date.now()+365*86400000,remainingAttempts:Math.min(20,remain())});
  function contextFor(base){return base===BASES[0]?'The open public project is OpenChess (github.com/omnmlr/open-chess), tagline Give your AI a chess brain. It is a free open-source chess connector for supported AI assistants. Stockfish analyzes completed games, practice positions, and legal moves; assistants explain results. It offers game reviews, public chess history, practice, lessons, and opening/endgame study. The user can view its actual public website at openchess.omnmlr.me. You have project documentation context only; cannot inspect live page elements, modify the website, call Stockfish, or access accounts.':'The user is in their own workspace. You have no access to external files, websites or tools unless explicitly provided as text.';}
  const answerFor=(base,text,signal)=>complete([{role:'system',content:'You are Merlin, a helpful AI workspace assistant. '+contextFor(base)+' Answer in 1-2 short sentences. Be honest about limitations. Do not claim to perform actions.'},{role:'user',content:text}],signal);
  const respond=async(base,text,signal,selection)=>{
    const edit=previewEditResponse(text,selection);if(edit)return edit;
    if(requestsOpenChess(text)){
      try{const workspaceAction=await readOpenChess();return {reply:openChessReply(workspaceAction),workspaceAction};}
      catch{return {reply:'I could not retrieve the public OpenChess repository. Please try again.'};}
    }
    return answerFor(base,text,signal);
  };
  const server=createServer(async(req,res)=>{
    const json=(code,data)=>{res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));};
    const err=(code,message)=>json(code,{error:{message}});
    try{
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');
      res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; frame-src 'self' https://openchess.omnmlr.me; object-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
      res.setHeader('Permissions-Policy','microphone=(self), camera=(), geolocation=()');
      if(req.headers.host!==host||req.headers.authorization)return err(403,'Use the public demo URL.');
      if(req.headers.origin&&req.headers.origin!==origin)return err(403,'Same-origin request required.');
      if(req.url==='/api/public/openchess'&&req.method==='GET'){try{return json(200,await readOpenChess());}catch{return err(503,'Could not open OpenChess. Try again.');}}
      const BASE=BASES.find(base=>req.url?.startsWith(base));
      if(BASE&&req.url===BASE+'status'&&req.method==='GET')return json(200,state());
      if(BASE&&req.url===BASE+'cancel'&&req.method==='POST'&&req.headers.origin===origin)return json(200,state()); // Client disconnect handles its own active request; never cancels another visitor.
      if(BASE&&req.url===BASE+'voice-status'&&req.method==='GET')return json(200,{available:!!voice,remainingAttempts:remain()});
      if(BASE&&req.url===BASE+'voice'&&req.method==='POST'){
        if(!voice)return err(503,'Voice service is unavailable.');
        if(req.headers.origin!==origin||req.headers['content-type']!=='audio/wav'||req.headers['x-merlin-voice-consent']!=='own-voice-v1'||req.headers['content-encoding'])return err(403,'Microphone consent and same-origin WAV are required.');
        if(req.headers['content-length']&&Number(req.headers['content-length'])>MAX_VOICE_BYTES)return err(413,'Voice turn is too long.');
        if(busy)return err(409,'Merlin is answering a request. Try again shortly.');
        const chunks=[];let size=0;
        for await(const part of req){size+=part.length;if(size>MAX_VOICE_BYTES)return err(413,'Voice turn is too long.');chunks.push(part);}
        const bytes=Buffer.concat(chunks);
        if(!validVoiceWav(bytes))return err(400,'Invalid microphone audio.');
        if(busy)return err(409,'Merlin is answering a request. Try again shortly.');
        if(!reserve())return err(429,'Public AI capacity is used up.');
        busy=true;const controller=new AbortController();const abort=()=>controller.abort();res.once('close',abort);
        try{
          const speech=await voice.open();if(controller.signal.aborted)return;
          const transcript=(await speech.transcribe(bytes)).trim().slice(0,2000);bytes.fill(0);
          if(controller.signal.aborted)return;
          if(!transcript)return json(200,{status:'no-speech',remainingAttempts:remain()});
          let selection=null;try{selection=parsePreviewSelection(JSON.parse(decodeURIComponent(req.headers['x-merlin-preview-selection']||'null')));}catch{}
          const answer=await respond(BASE,transcript,controller.signal,selection);
          if(typeof answer.reply!=='string'||!answer.reply.trim()||answer.reply.length>8000)throw Error('Invalid response');
          const reply=answer.reply.trim().slice(0,1000);if(controller.signal.aborted)return;
          let audioBase64=null;
          try{const audio=await speech.speak(reply);if(audio.length<=2*1024*1024)audioBase64=audio.toString('base64');audio.fill(0);}catch{/* retain the genuine text if synthesis is unavailable */}
          verified=true;if(!res.destroyed)json(200,{status:'reply',transcript,reply,audioBase64,remainingAttempts:remain(),transcription:'deepgram',speech:audioBase64?'deepgram':'unavailable',...(answer.workspaceAction?{workspaceAction:answer.workspaceAction}:{})});
        }catch{if(!res.destroyed)err(503,'Voice turn failed. Try again.');}
        finally{bytes.fill(0);res.off('close',abort);busy=false;}
        return;
      }
      if(BASE&&req.url===BASE+'reply'&&req.method==='POST'){
        if(req.headers.origin!==origin||req.headers['content-type']!=='application/json'||req.headers['content-encoding'])return err(403,'Same-origin JSON required.');
        if(req.headers['content-length']&&Number(req.headers['content-length'])>4096)return err(413,'Message is too long.');
        if(busy)return err(409,'Merlin is answering someone else. Try again shortly.');
        const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>4096)return err(413,'Message is too long.');chunks.push(c);}
        let data;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return err(400,'Invalid message.');}
        if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(k=>!['message','selection'].includes(k))||typeof data.message!=='string'||!data.message.trim()||data.message.length>2000)return err(400,'Enter a message up to 2,000 characters.');
        if(busy)return err(409,'Merlin is answering someone else. Try again shortly.');
        if(!reserve())return err(429,'Public AI capacity is used up. You can still explore the interactive workspace.');
        busy=true;
        const controller=new AbortController();const abort=()=>controller.abort();res.once('close',abort);
        try{
          const answer=await respond(BASE,data.message.trim(),controller.signal,data.selection);
          if(typeof answer.reply!=='string'||!answer.reply.trim()||answer.reply.length>8000)throw Error('Invalid response');
          verified=true;if(!res.destroyed)json(200,{reply:answer.reply,partial:!!answer.partial,provider:'local-cpu',source:'local-cpu',model:'merlin-local',remainingAttempts:Math.min(20,remain()),...(answer.workspaceAction?{workspaceAction:answer.workspaceAction}:{})});
        }catch{if(!res.destroyed)err(503,'The local model could not answer. Please try again later.');}
        finally{res.off('close',abort);busy=false;}return;
      }
      if(!['GET','HEAD'].includes(req.method))return err(404,'Not found.');
      const requestPath=req.url?.split('?')[0];const path=requestPath==='/'?'/index.html':requestPath;const entry=files.get(path);
      if(!entry)return err(404,'Not found.');
      const bytes=readFileSync(entry[0]);
      if(path==='/openchess-preview/index.html'){
        res.setHeader('X-Frame-Options','SAMEORIGIN');
        res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; media-src 'none'; frame-src 'none'; object-src 'none'; frame-ancestors 'self'; form-action 'none'; base-uri 'none'");
      }
      res.writeHead(200,{'content-type':entry[1],'content-length':bytes.length,'cache-control':path==='/index.html'?'no-cache':'public, max-age=3600'});res.end(req.method==='HEAD'?undefined:bytes);
    }catch{if(!res.headersSent&&!res.destroyed)err(503,'Public demo temporarily unavailable.');else res.end();}
  });
  server.requestTimeout=45000;server.headersTimeout=10000;server.maxRequestsPerSocket=50;
  return server;
}
export function localCompletion({binary,model,libdir}){
  let child=null,stopping=null,idle;
  function stop(){clearTimeout(idle);if(child){child.kill('SIGTERM');}}
  async function ready(signal){
    clearTimeout(idle);if(stopping)await stopping;
    if(!child){
      const proc=spawn(binary,['-m',model,'--host','127.0.0.1','--port','18082','--alias','merlin-local','-t','1','-tb','1','-c','2048','-np','1','-ngl','0','-b','128','-ub','64'],{env:{PATH:'/usr/bin:/bin',LD_LIBRARY_PATH:libdir},stdio:'ignore'});
      child=proc;
      proc.on('error',()=>{if(child===proc)child=null;});
      proc.on('exit',()=>{if(child===proc)child=null;stopping=null;});
    }
    for(let i=0;i<25;i++){if(signal.aborted)throw Error('Cancelled');try{const r=await fetch('http://127.0.0.1:18082/health',{signal:AbortSignal.timeout(800)});if(r.ok)return;}catch{}await new Promise(r=>setTimeout(r,400));}
    throw Error('Model unavailable');
  }
  const complete=async(messages,abort)=>{
    const signal=AbortSignal.any([abort,AbortSignal.timeout(30000)]);
    try{await ready(signal);
      const r=await fetch('http://127.0.0.1:18082/v1/chat/completions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:'merlin-local',messages,temperature:0,max_tokens:96,stream:false}),signal,redirect:'error'});
      if(!r.ok)throw Error('Model unavailable');const txt=await r.text();if(txt.length>32768)throw Error('Invalid response');
      const c=JSON.parse(txt).choices?.[0];if(c?.message?.role!=='assistant'||c.message.tool_calls||!['stop','length'].includes(c.finish_reason)||typeof c.message.content!=='string')throw Error('Invalid reply');
      return {reply:c.message.content.trim(),partial:c.finish_reason==='length'};
    }finally{idle=setTimeout(stop,15000);idle.unref();}
  };
  return {complete,stop};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [origin,staticRoot,budgetFile,binary,model,libdir]=process.argv.slice(2);
  if(!origin||!staticRoot||!budgetFile||!binary||!model||!libdir)throw Error('Explicit isolated public demo config required');
  const runtime=localCompletion({binary,model,libdir});
  // Native voice is deliberately opt-in by an operator-provisioned marker on
  // this isolated service, not a public configuration or provider-key route.
  let voice=null;
  try{if(readFileSync(join(resolve(staticRoot),'..','native-voice-enabled'),'utf8').trim()==='approved-existing-credits'){
    const adapter=await import('./native-voice.bundle.mjs');voice=await adapter.nativeVoice();
  }}catch{/* unavailable; no provider fallback */}
  const server=makeDemo({origin,staticRoot,budgetFile,complete:runtime.complete,voice});

  server.listen(8081,'0.0.0.0',()=>console.log('Public sample workspace online; local CPU budget enforced.'));
  const end=()=>{runtime.stop();server.closeAllConnections();server.close(()=>process.exit(0));};
  process.on('SIGTERM',end);process.on('SIGINT',end);
}
