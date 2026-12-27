/** Actual local WebSocket, sandboxed Chromium and actual silent Web Audio queue.
 * No fake microphone, provider, public endpoint, storage, or agent. */
import {build} from 'vite';
import {chromium} from 'playwright';
import {WebSocketServer,WebSocket} from 'ws';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
const root=dirname(dirname(fileURLToPath(import.meta.url))),tmp=await mkdtemp(join(tmpdir(),'merlin-scoped-call-'));let server,wss,browser;
const observed={connections:0,controls:[],closed:0,errors:[],drains:0};
const packet=()=>Array.from(new Uint8Array(2560));
let current;
try{
 const out=join(tmp,'build');
 await build({root,logLevel:'warn',build:{outDir:out,emptyOutDir:true,rollupOptions:{input:join(root,'test/scoped-call-browser/index.html')}}});
 server=createServer(async(req,res)=>{try{const u=new URL(req.url,'http://127.0.0.1'),p=resolve(out,'.'+u.pathname);if(relative(out,p).startsWith('..'+sep)||p===out||!(await stat(p)).isFile()){res.writeHead(404).end();return;}res.writeHead(200,{'Content-Type':p.endsWith('.js')?'text/javascript':'text/html','Cache-Control':'no-store'});res.end(await readFile(p));}catch{res.writeHead(404).end();}});
 await new Promise((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',yes);});
 const origin='http://127.0.0.1:'+server.address().port;
 wss=new WebSocketServer({noServer:true,maxPayload:16_384,perMessageDeflate:false});
 server.on('upgrade',(req,socket,head)=>{if(req.url!=='/merlin-scoped-call-fixture'||req.headers.origin!==origin){socket.destroy();return;}wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws));});
 wss.on('connection',ws=>{
  observed.connections++;let scope,seq=0,turn=0;
  const emit=(kind,extra={})=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({kind,scope,sequence:++seq,turn,...extra}));};
  current={emit,ws};
  ws.on('close',()=>observed.closed++);ws.on('error',e=>observed.errors.push(e.message));
  ws.on('message',(data,binary)=>{try{
   assert(!binary);const msg=JSON.parse(data.toString());observed.controls.push(msg.type);
   if(msg.type==='start'){assert(!scope);scope=msg.scope;assert.equal(msg.mode,'local-synthetic');assert.equal(msg.confirmSyntheticInput,true);assert.equal(msg.confirmAutomaticReply,true);assert.equal(scope.projectId,'local-voice-test');assert.equal(scope.tenantId,'fixture-tenant');assert.equal(scope.actorId,'fixture-owner');assert.equal(scope.sessionId,'scoped-call-'+scope.sourceGeneration);emit('status',{phase:'listening'});return;}
   assert.deepEqual(msg.scope,scope);
   if(msg.type==='synthetic-input'){
    turn++;emit('status',{phase:'listening'});emit('user-draft',{text:'Synthetic fixture draft.'});emit('status',{phase:'thinking'});emit('assistant-text',{text:'Synthetic reply; delivery unverified.',delivery:'unverified'});emit('status',{phase:'speaking'});
    for(let i=0;i<8;i++)emit('audio',{pcm:packet()});
    if(scope.sourceGeneration===2)emit('status',{phase:'draining'});
    return;
   }
   if(msg.type==='playback-drained'){assert.equal(msg.turn,turn);assert.equal(scope.sourceGeneration,2);observed.drains++;emit('status',{phase:'listening'});return;}
   assert.fail('Unknown local synthetic command');
  }catch(e){observed.errors.push(String(e));ws.close(1011,'fixture assertion');}});
 });
 const executablePath=process.env.CHROMIUM_PATH;assert(executablePath,'Require qualified sandbox Chrome');
 browser=await chromium.launch({executablePath,headless:true,chromiumSandbox:true,args:['--enable-automation','--disable-background-networking']});
 const cdp=await browser.newBrowserCDPSession(),{arguments:argv}=await cdp.send('Browser.getBrowserCommandLine');
 assert.deepEqual(argv.filter(a=>/^--(?:no-sandbox|disable-setuid-sandbox|disable-namespace-sandbox|disable-seccomp-filter-sandbox)(?:=|$)/.test(a)),[]);
 const external=[],errors=[],websockets=[];
 const context=await browser.newContext();
 await context.route('**/*',r=>{const u=r.request().url();if(u.startsWith(origin+'/'))return r.continue();external.push(u);return r.abort();});
 await context.addInitScript(()=>{window.micAttempts=0;if(navigator.mediaDevices)Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:()=>{window.micAttempts++;throw Error('forbidden');}});});
 async function pageFor(g){
  const p=await context.newPage();p.on('pageerror',e=>errors.push(e.message));p.on('websocket',w=>websockets.push(w.url()));
  await p.goto(origin+'/test/scoped-call-browser/index.html?g='+g);
  await p.waitForFunction(()=>window.scopedCallFixture);
  await p.click('#start');assert.equal(await p.evaluate(()=>window.scopedCallFixture.denials()),1);
  assert.equal(observed.connections,g-1);
  await p.check('#consent');await p.click('#start');await p.waitForFunction(()=>window.scopedCallFixture.snapshot().phase==='listening');return p;
 }
 const snap=p=>p.evaluate(()=>window.scopedCallFixture.snapshot());
 const a=await pageFor(1);
 await a.click('#mute');await a.click('#pulse');assert.equal(observed.controls.filter(x=>x==='synthetic-input').length,0);
 await a.click('#mute');await a.click('#pulse');await a.waitForFunction(()=>window.scopedCallFixture.snapshot().playback.scheduledChunks===8);
 assert((await snap(a)).playback.bufferedMs>0);await a.click('#interrupt');
 await a.waitForFunction(()=>window.scopedCallFixture.snapshot().phase==='interrupted');
 let s=await snap(a);assert.equal(s.playback.bufferedMs,0);assert(s.playback.stoppedChunks>=1);assert(s.freshSourceRequired);assert.equal(s.replyText,undefined);
 const stopped=s.playback.stoppedChunks;await a.click('#pulse');assert.equal(observed.controls.filter(x=>x==='synthetic-input').length,1);
 const b=await pageFor(2);await b.click('#pulse');await b.waitForFunction(()=>window.scopedCallFixture.snapshot().phase==='draining');assert.equal(observed.drains,0);
 await b.waitForFunction(()=>window.scopedCallFixture.snapshot().phase==='listening');assert.equal(observed.drains,1);
 s=await snap(b);assert.equal(s.playback.scheduledChunks,8);assert.equal(s.playback.bufferedMs,0);assert.equal(s.replyTextDelivery,'unverified');
 await b.click('#pulse');await b.waitForFunction(()=>window.scopedCallFixture.snapshot().playback.scheduledChunks===16);await b.click('#revoke');
 await b.waitForFunction(()=>window.scopedCallFixture.snapshot().phase==='closed');s=await snap(b);assert.equal(s.playback.bufferedMs,0);assert.equal(s.replyText,undefined);assert(s.playback.stoppedChunks>=1);
 const c=await pageFor(3);await c.click('#pulse');await c.waitForFunction(()=>window.scopedCallFixture.snapshot().playback.scheduledChunks===8);const oldScope=(await snap(c)).scope;
 current.emit('audio',{scope:{...oldScope,sourceGeneration:2},pcm:packet()});
 await c.waitForFunction(()=>window.scopedCallFixture.snapshot().phase==='error');s=await snap(c);assert.equal(s.playback.scheduledChunks,8);assert.equal(s.playback.bufferedMs,0);assert(s.playback.stoppedChunks>=1);
 const d=await pageFor(4);await d.click('#pulse');await d.waitForFunction(()=>window.scopedCallFixture.snapshot().playback.scheduledChunks===8);current.ws.close();
 await d.waitForFunction(()=>window.scopedCallFixture.snapshot().phase==='closed');s=await snap(d);assert.equal(s.playback.bufferedMs,0);assert.equal(s.userDraft,undefined);assert(s.playback.stoppedChunks>=1);
 for(const p of [a,b,c,d]){assert.equal(await p.evaluate(()=>window.micAttempts),0);assert.equal(await p.evaluate(()=>localStorage.length+sessionStorage.length),0);}
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);assert.deepEqual(observed.errors,[]);assert.equal(observed.connections,4);assert.equal(observed.drains,1);
 assert(websockets.every(url=>url==='ws://127.0.0.1:'+server.address().port+'/merlin-scoped-call-fixture'));await context.close();
 console.log(JSON.stringify({mode:'local-synthetic',actualLoopbackWebSocket:true,actualWebAudioScheduled:true,scheduledSilentPackets:40,firstInterruptedStoppedChunks:stopped,drainAcknowledgements:observed.drains,mutedInputPrevented:true,staleGenerationRejected:true,revokeAndDisconnectStopped:true,explicitConsent:true,connections:observed.connections,micAttempts:0,externalRequests:external.length,agentMessages:0,pass:true},null,2));
}finally{await browser?.close();if(wss){for(const ws of wss.clients)ws.terminate();await new Promise(r=>wss.close(r));}if(server)await new Promise(r=>server.close(r));await rm(tmp,{recursive:true,force:true});}
