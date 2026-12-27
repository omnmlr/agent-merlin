/** Workspace UI + actual loopback scoped synthetic host. No Core, provider or microphone. */
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {build,preview} from 'vite';
import {WebSocketServer,WebSocket} from 'ws';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url)),tmp=await mkdtemp(join(tmpdir(),'merlin-scoped-workspace-'));
process.env.VITE_MERLIN_SCOPED_CALL_FIXTURE='1';
let web,publicWeb,stagingWeb,wss,browser;
const seen={connections:0,closed:0,controls:[],errors:[],drains:0,generations:[]};
const packet=()=>Array.from(new Uint8Array(2560));
let active;
try{
 // Vite documents NODE_ENV=development plus build mode development as a DEV build.
 // This retains the real import.meta.env.DEV guard; no defines or source changes.
 process.env.NODE_ENV='development';
 const devOut=join(tmp,'dev');
 await build({root,configFile:false,mode:'development',logLevel:'warn',build:{outDir:devOut,emptyOutDir:true}});
 web=await preview({root,configFile:false,mode:'development',build:{outDir:devOut},preview:{host:'127.0.0.1',port:4969,strictPort:true}});
 const origin='http://127.0.0.1:4969';
 assert((await fetch(origin+'/?fixture=1',{signal:AbortSignal.timeout(7000)})).ok,'Compiled local dev fixture HTTP ready');
 wss=new WebSocketServer({noServer:true,maxPayload:16384,perMessageDeflate:false});
 web.httpServer.on('upgrade',(req,socket,head)=>{if(req.url!=='/merlin-scoped-call-fixture'||req.headers.origin!==origin){socket.destroy();return;}wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws));});
 wss.on('connection',ws=>{
   seen.connections++;let scope,seq=0,turn=0;
   const emit=(kind,extra={})=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({kind,scope,sequence:++seq,turn,...extra}));};
   active={ws,emit};ws.on('close',()=>seen.closed++);ws.on('error',e=>seen.errors.push(e.message));
   ws.on('message',(data,binary)=>{try{
     assert(!binary);const m=JSON.parse(data.toString());seen.controls.push(m.type);
     if(m.type==='start'){assert(!scope);scope=m.scope;assert.equal(m.mode,'local-synthetic');assert(m.confirmSyntheticInput&&m.confirmAutomaticReply);assert(['local-forme','local-empty'].includes(scope.projectId));assert.equal(scope.tenantId,'workspace-fixture');assert.equal(scope.actorId,'fixture-owner');assert(scope.sessionId&&scope.sourceGeneration>0);seen.generations.push(scope.sourceGeneration);emit('status',{phase:'listening'});return;}
     assert.deepEqual(m.scope,scope);
     if(m.type==='synthetic-input'){turn++;emit('status',{phase:'listening'});emit('user-draft',{text:'Synthetic fixture draft.'});emit('status',{phase:'thinking'});emit('assistant-text',{text:'Unverified synthetic reply.',delivery:'unverified'});emit('status',{phase:'speaking'});for(let k=0;k<8;k++)emit('audio',{pcm:packet()});if(scope.sourceGeneration===2&&turn===1)emit('status',{phase:'draining'});return;}
     if(m.type==='playback-drained'){assert.equal(scope.sourceGeneration,2);assert.equal(m.turn,1);seen.drains++;emit('status',{phase:'listening'});return;}
     assert.fail('Unexpected command');
   }catch(e){seen.errors.push(String(e));ws.close(1011,'fixture assertion');}});
 });
 const path=process.env.CHROMIUM_PATH;assert(path,'Qualified sandbox Chrome required');
 browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath:path,args:['--enable-automation','--disable-background-networking']});
 const cdp=await browser.newBrowserCDPSession(),{arguments:argv}=await cdp.send('Browser.getBrowserCommandLine');
 assert.deepEqual(argv.filter(a=>/^--(?:no-sandbox|disable-setuid-sandbox|disable-namespace-sandbox|disable-seccomp-filter-sandbox)(?:=|$)/.test(a)),[]);
 const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 const errors=[],external=[],api=[],sockets=[];
 await context.route('**/*',r=>{const u=new URL(r.request().url());if(u.protocol==='data:'||u.protocol==='blob:')return r.continue();if(![origin,'http://127.0.0.1:4970'].includes(u.origin)){external.push(u.origin);return r.abort();}if(u.pathname.startsWith('/api/')){api.push(u.pathname);return r.abort();}return r.continue();});
 await context.addInitScript(()=>{
   window.scopedQa={mic:0,starts:0,stops:0};if(navigator.mediaDevices)Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:()=>{window.scopedQa.mic++;throw Error('forbidden');}});
   const start=AudioBufferSourceNode.prototype.start,stop=AudioBufferSourceNode.prototype.stop;
   AudioBufferSourceNode.prototype.start=function(...args){window.scopedQa.starts++;return Reflect.apply(start,this,args);};
   AudioBufferSourceNode.prototype.stop=function(...args){window.scopedQa.stops++;return Reflect.apply(stop,this,args);};
 });
 const page=await context.newPage();page.on('pageerror',e=>{errors.push(e.message);console.error('Fixture page error:',e.message);});page.on('requestfailed',r=>{const u=new URL(r.url());if(u.origin===origin)console.error('Local resource failure:',u.pathname,r.failure()?.errorText);});page.on('websocket',ws=>sockets.push(ws.url()));
 const open=()=>page.getByRole('button',{name:'Open Merlin controls'}).click();
 const transport=()=>page.getByRole('region',{name:'Local synthetic transport call'});
 const phase=async p=>{await page.waitForFunction(expected=>document.querySelector('.scoped-call-controls')?.getAttribute('data-call-phase')===expected,p);};
 const stats=()=>page.evaluate(()=>window.scopedQa);
 async function startCall(expectedConnections){
   await open();await page.getByRole('button',{name:'Open local transport call'}).click();await transport().waitFor();
   assert.equal(await page.getByRole('textbox',{name:'Direction for Merlin'}).count(),0);
   assert.equal(await transport().getAttribute('data-call-phase'),'consent');
   assert(await transport().getByRole('button',{name:'Start local call'}).isDisabled());
   assert.equal(seen.connections,expectedConnections);
   await transport().getByRole('checkbox').check();await transport().getByRole('button',{name:'Start local call'}).click();await phase('listening');
   assert.match(await page.getByRole('status',{name:'Merlin presence'}).innerText(),/Fixture input ready/);
 }
 await page.goto(origin+'/?fixture=1',{waitUntil:'domcontentloaded'});await open();assert.equal(await page.getByRole('button',{name:'Open local transport call'}).count(),0);
 await page.goto(origin+'/?fixture=1&call-demo=1',{waitUntil:'domcontentloaded'});await open();assert.equal(await page.getByRole('button',{name:'Open local transport call'}).count(),0);assert.equal(await page.getByRole('button',{name:'Start local call rehearsal'}).count(),1);
 await page.goto(origin+'/?fixture=1&call-demo=1&call-transport=1',{waitUntil:'domcontentloaded'});await startCall(0);
 const beforeStorage=await page.evaluate(()=>JSON.stringify(Object.entries(localStorage)));
 await transport().getByRole('button',{name:'Mute input'}).click();assert(await transport().getByRole('button',{name:'Synthetic turn'}).isDisabled());
 await transport().getByRole('button',{name:'Enable input'}).click();await transport().getByRole('button',{name:'Synthetic turn'}).click();await phase('speaking');await page.waitForFunction(()=>window.scopedQa.starts>=8);
 assert.match(await page.getByRole('status',{name:'Merlin presence'}).innerText(),/Silent playback/);
 const firstStop=(await stats()).stops;await transport().getByRole('button',{name:'Interrupt'}).click();await phase('interrupted');assert((await stats()).stops>firstStop);
 await transport().getByRole('button',{name:'End'}).press('Enter');await page.getByRole('button',{name:'Open Merlin controls'}).waitFor();assert.equal(await transport().count(),0);
 assert.equal(await page.evaluate(()=>JSON.stringify(Object.entries(localStorage))),beforeStorage);
 await startCall(1);
 await transport().getByRole('button',{name:'Synthetic turn'}).click();await phase('draining');assert.equal(seen.drains,0);await phase('listening');assert.equal(seen.drains,1);
 await transport().getByRole('button',{name:'Synthetic turn'}).click();await phase('speaking');await page.waitForFunction(()=>window.scopedQa.starts>=24);
 const disconnectStop=(await stats()).stops;active.ws.close();await phase('closed');assert((await stats()).stops>disconnectStop);
 await transport().getByRole('button',{name:'End'}).click();await page.getByRole('button',{name:'Open Merlin controls'}).waitFor();
 await startCall(2);await transport().getByRole('button',{name:'Synthetic turn'}).click();await phase('speaking');await page.waitForFunction(()=>window.scopedQa.starts>=32);
 const switchStop=(await stats()).stops;await page.locator('.project-button').click();await page.getByRole('menuitem',{name:'Untitled workspace'}).click();await page.getByRole('heading',{name:'Empty canvas'}).waitFor();await transport().waitFor({state:'detached'});assert((await stats()).stops>switchStop);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.equal((await stats()).mic,0);
 assert.deepEqual(seen.generations,[1,2,3]);assert.equal(seen.connections,3);assert.equal(seen.drains,1);
 await page.waitForTimeout(100);assert.equal(seen.closed,3);assert.deepEqual(seen.errors,[]);
 // Even a build with the opt-in variable supplied cannot show this capability publicly.
 process.env.NODE_ENV='production';
 process.env.VITE_MERLIN_PUBLIC_FIXTURE='1';
 const out=join(tmp,'public');await build({root,configFile:false,logLevel:'warn',mode:'production',build:{outDir:out,emptyOutDir:true}});
 publicWeb=await preview({root,configFile:false,build:{outDir:out},preview:{host:'127.0.0.1',port:4970,strictPort:true}});
 await page.goto('http://127.0.0.1:4970/?fixture=1&call-demo=1&call-transport=1',{waitUntil:'domcontentloaded'});await open();
 assert.equal(await page.getByRole('button',{name:'Open local transport call'}).count(),0);assert.equal(await page.getByRole('button',{name:'Start local call rehearsal'}).count(),0);
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(api,[]);assert.equal(sockets.length,3);assert(sockets.every(u=>u==='ws://127.0.0.1:4969/merlin-scoped-call-fixture'));
 // Production staging uses the repository's real staging build config;
 // provide only the synthetic signed-out response expected by the UI.
 delete process.env.VITE_MERLIN_PUBLIC_FIXTURE;
 const stagingOut=join(tmp,'staging');await build({root,mode:'staging',logLevel:'warn',build:{outDir:stagingOut,emptyOutDir:true}});
 stagingWeb=await preview({root,configFile:false,mode:'staging',build:{outDir:stagingOut},preview:{host:'127.0.0.1',port:4971,strictPort:true}});
 const stagingContext=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 const stagingRequests=[],stagingSockets=[];
 await stagingContext.route('**/*',r=>{const u=new URL(r.request().url());if(u.protocol==='data:'||u.protocol==='blob:')return r.continue();if(u.origin!=='http://127.0.0.1:4971'){stagingRequests.push(u.origin);return r.abort();}if(u.pathname==='/api/whoami')return r.fulfill({status:401,contentType:'application/json',body:'{"error":{"code":"unauthenticated"}}'});if(u.pathname.startsWith('/api/')){stagingRequests.push(u.pathname);return r.abort();}return r.continue();});
 const stagingPage=await stagingContext.newPage();stagingPage.on('websocket',ws=>stagingSockets.push(ws.url()));
 await stagingPage.goto('http://127.0.0.1:4971/?fixture=1&call-demo=1&call-transport=1',{waitUntil:'domcontentloaded'});
 await stagingPage.getByRole('link',{name:'Sign in to Merlin'}).waitFor();
 assert.equal(await stagingPage.locator('meta[name="merlin-build"]').getAttribute('content'),'workos-staging');
 assert.equal(await stagingPage.getByRole('button',{name:'Open Merlin controls'}).count(),0);assert.equal(await stagingPage.getByRole('region',{name:'Local synthetic transport call'}).count(),0);
 assert.deepEqual(stagingSockets,[]);assert.deepEqual(stagingRequests,[]);await stagingContext.close();
 console.log(JSON.stringify({workspaceScopedTransport:true,actualLoopbackSockets:seen.connections,measuredWebAudioStops:true,explicitConsent:true,mutedInputPrevented:true,drainAckBeforeListening:seen.drains,interruptDisconnectAndProjectSwitch:true,publicBuildNoEntry:true,stagingBuildSignedOutNoEntry:true,unarmedNoSocket:true,noMicProviderCore:true,externalRequests:external.length,pass:true}));
 await context.close();
}finally{
 await browser?.close();if(wss){for(const s of wss.clients)s.terminate();await new Promise(r=>wss.close(r));}
 if(web)await new Promise(r=>web.httpServer.close(r));if(stagingWeb)await new Promise(r=>stagingWeb.httpServer.close(r));if(publicWeb)await new Promise(r=>publicWeb.httpServer.close(r));await rm(tmp,{recursive:true,force:true});
}
