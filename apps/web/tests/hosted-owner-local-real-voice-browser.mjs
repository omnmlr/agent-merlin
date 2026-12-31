/** Actual local CPU owner-review voice path over localhost HTTPS on a synthetic reviewed QA page. The pinned loopback llama-server is real; only physical speech events/playback are simulated. No provider calls, no Fly wake. */
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer as tcpServer} from 'node:net';
import {createServer as tlsServer} from 'node:https';
import {request} from 'node:http';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright';
import {CoreStore,createCoreServer} from '@merlin/server';
import {createHostedOwnerReviewAuthenticator,hostedReviewIdentity} from '../../server/src/owner-review-auth.ts';
import {parseHostedApprovedProjects,enrollHostedApprovedProjects} from '../../server/src/owner-review-projects.ts';
assert.equal(process.env.MERLIN_REAL_LOCAL_CPU_TEST,'1','Enable the approved local runtime QA explicitly.');
const sha=b=>createHash('sha256').update(b).digest('hex');
const port=async()=>{const s=tcpServer();s.listen(0,'127.0.0.1');await once(s,'listening');const p=s.address().port;await new Promise(r=>s.close(r));return p;};
const browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath:process.env.CHROMIUM_PATH});
try{for(const mobile of [true,false]){
 const root=await mkdtemp(join(tmpdir(),'merlin-multi-https-browser-')),staging=join(root,'staging'),sample=join(root,'sample');
 await mkdir(staging,{mode:0o700});await mkdir(sample,{mode:0o700});
 const html='<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:20px;font-family:Arial}#feedback{display:block;padding:12px;width:240px;border:1px solid #555}</style></head><body><h1>Owner QA sample</h1><p id="feedback" data-merlin-id="review-feedback">The demonstration panel needs more space above the button.</p></body></html>';
 const manifest=JSON.stringify({version:1,sourceCommit:'b'.repeat(40),entry:'/index.html',revision:1,files:[{path:'/index.html',sha256:sha(html)}],replayClickIds:[]});
 await writeFile(join(sample,'index.html'),html,{mode:0o600});await writeFile(join(sample,'review-manifest.json'),manifest,{mode:0o600});
 const webPort=await port(),origin='https://127.0.0.1:'+webPort,code=randomBytes(24).toString('base64url'),reviewId=randomBytes(16).toString('hex'),start=Date.now();
 const owner=hostedReviewIdentity(reviewId),auth=createHostedOwnerReviewAuthenticator({origin,reviewId,codeSha256:sha(code),expiresAt:start+600_000,codeExpiresAt:start+180_000});
 const store=new CoreStore(':memory:');
 const parsed=parseHostedApprovedProjects({version:2,stagingRoot:staging,projects:[{title:'Local sample: Owner QA',bundleDirectory:sample,manifestSha256:sha(manifest)}]},v=>String(v));
 const approvals=enrollHostedApprovedProjects({store,auth,owner,projects:parsed.projects,staging:parsed.staging,origin,chromiumPath:process.env.CHROMIUM_PATH});
 const core=createCoreServer({store,auth,projectPreviews:approvals,stagingWebDirectory:fileURLToPath(new URL('../dist-owner-review',import.meta.url)),ownerModel:{enabled:true,localCpu:true,allowByok:false}});
 let proxy,context;
 try{
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const corePort=core.server.address().port;
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',join(root,'key.pem'),'-out',join(root,'cert.pem')],{stdio:'ignore'});
  proxy=tlsServer({key:await readFile(join(root,'key.pem')),cert:await readFile(join(root,'cert.pem'))},(req,res)=>{
   const up=request({host:'127.0.0.1',port:corePort,path:req.url,method:req.method,headers:req.headers},incoming=>{res.writeHead(incoming.statusCode,incoming.headers);incoming.pipe(res);});
   up.on('error',()=>res.destroy());res.on('close',()=>up.destroy());req.pipe(up);
  });
  proxy.on('upgrade',(req,socket,head)=>{
   socket.on('error',()=>socket.destroy());
   const up=request({host:'127.0.0.1',port:corePort,path:req.url,method:req.method,headers:req.headers});
   up.on('upgrade',(incoming,upsocket,uphead)=>{
    socket.write('HTTP/1.1 '+incoming.statusCode+' '+incoming.statusMessage+'\r\n');
    for(let i=0;i<incoming.rawHeaders.length;i+=2)socket.write(incoming.rawHeaders[i]+': '+incoming.rawHeaders[i+1]+'\r\n');
    socket.write('\r\n');if(uphead.length)socket.write(uphead);if(head.length)upsocket.write(head);socket.on('error',()=>upsocket.destroy());upsocket.on('error',()=>socket.destroy());socket.pipe(upsocket);upsocket.pipe(socket);
   });up.on('error',()=>socket.destroy());up.end();
  });
  proxy.listen(webPort,'127.0.0.1');await once(proxy,'listening');
  context=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:900},isMobile:mobile,hasTouch:mobile,ignoreHTTPSErrors:true,serviceWorkers:'block',reducedMotion:'reduce'});
      await context.addInitScript(()=>{
        if(window.top!==window)return;
        const captures=[],spoken=[];
        class Recognition{constructor(){this.active=false;captures.push(this);}start(){this.active=true;this.onstart?.();}abort(){this.active=false;}}
        class Utterance{constructor(text){this.text=text;}}
        Object.defineProperty(window,'SpeechRecognition',{value:Recognition,configurable:true});
        Object.defineProperty(window,'SpeechSynthesisUtterance',{value:Utterance,configurable:true});
        Object.defineProperty(window,'speechSynthesis',{configurable:true,value:{getVoices:()=>[],speak:u=>spoken.push(u),cancel:()=>{}}});
        window.__cycleVoice={state:()=>({active:captures.at(-1)?.active??false,spoken:spoken.map(u=>u.text)}),
          final:text=>{const r=captures.at(-1);if(!r?.active)throw Error('Test capture is not active');r.onresult?.({resultIndex:0,results:[{isFinal:true,0:{transcript:text}}]});},
          end:()=>spoken.at(-1)?.onend?.()};
      });
  const page=await context.newPage(),external=[],errors=[],replies=[];
  page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/model/reply'))replies.push(r);});
  page.on('pageerror',e=>errors.push(e.message));await context.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin===origin||['data:','blob:','about:'].includes(u.protocol))return r.continue();external.push(u.origin);return r.abort();});
  await page.goto(origin);await page.getByLabel('One-time review code').fill(code);await page.getByRole('button',{name:'Open Merlin'}).click();await page.getByRole('button',{name:'Open project',exact:true}).waitFor({timeout:15_000});
  // Start from a microphone gesture with no key: show model setup, not a misleading local voice panel.
  await page.getByRole('button',{name:'Voice input',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'AI model'});await dialog.waitFor();
  assert.deepEqual(await page.evaluate(()=>window.__cycleVoice.state()),{active:false,spoken:[]});
  assert.equal(replies.length,0);
  assert.deepEqual(await dialog.getByLabel('Model provider').locator('option').allTextContents(),['Local CPU model']);
  assert.equal(await dialog.getByLabel('Model API key').count(),0);
  assert.equal(await dialog.getByRole('button',{name:'Connect model'}).isDisabled(),true);
  await dialog.getByLabel("I agree to use this host's compute resources for local model replies.").check();
  await dialog.getByRole('button',{name:'Connect model'}).click();
  await dialog.getByRole('button',{name:'Disconnect'}).waitFor();
  await dialog.getByRole('button',{name:'Close dialog'}).click();
  const project=store.listProjects(owner.id,owner.authScope).find(p=>p.title==='Local sample: Owner QA');
  const initialRevision=project.revision;
  assert.equal(replies.length,0);
      await page.getByRole('button',{name:'Open project',exact:true}).click();
      const frame=page.frameLocator('iframe[title="Owned project preview"]');
      await frame.getByRole('heading',{name:'Owner QA sample'}).waitFor();
      await page.getByRole('button',{name:'Voice input',exact:true}).click();
      const dock=page.getByRole('region',{name:'Voice conversation'});
      await dock.getByRole('button',{name:'Start call'}).waitFor();
      await dock.getByText(/limited local CPU model, not Codex or a third-party model/).waitFor();
      assert.deepEqual(await page.evaluate(()=>window.__cycleVoice.state()),{active:false,spoken:[]});
      assert.equal(replies.length,0);
      await dock.getByRole('button',{name:'Start call'}).click();
      await page.waitForFunction(()=>window.__cycleVoice.state().active);
      const feedback=frame.locator('#feedback');
      await feedback.getByText('The demonstration panel needs more space above the button.').waitFor();
      await feedback.scrollIntoViewIfNeeded();await page.waitForTimeout(160);
      const b=await feedback.boundingBox();assert(b);
      const center={x:b.x+b.width/2,y:b.y+b.height/2},point=i=>({x:center.x+20*Math.cos(i*2*Math.PI/24),y:center.y+18*Math.sin(i*2*Math.PI/24)});
      const focusResponse=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/project-preview/focus'),{timeout:30000});
      if(mobile){const cdp=await context.newCDPSession(page);await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point(0)]});await page.waitForTimeout(450);for(let i=1;i<=24;i++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[point(i)]});await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();}
      else{await page.keyboard.down('Shift');await page.mouse.move(point(0).x,point(0).y);await page.mouse.down();for(let i=1;i<=24;i++)await page.mouse.move(point(i).x,point(i).y);await page.mouse.up();await page.keyboard.up('Shift');}
      const response=await focusResponse;assert.equal(response.status(),200,await response.text());
      const receipt=await response.json();
      const f=page.getByRole('status',{name:'Verified project focus (read-only evidence)'});await f.waitFor();
      const utterance='Explain this selected feedback in one short sentence.';
      const firstResponse=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/model/reply'),{timeout:35000});
      const inferenceStarted=Date.now();
      await page.evaluate(text=>window.__cycleVoice.final(text),utterance);
      const first=await firstResponse;assert.equal(first.status(),200,await first.text());
      const answer=await first.json(),elapsedMs=Date.now()-inferenceStarted;
      console.log(JSON.stringify({step:'first-model-reply',viewport:mobile?'mobile':'desktop',elapsedMs,source:answer.source,reply:answer.reply}));
      assert.equal(answer.source,'local-cpu');assert.equal(answer.provider,'local-cpu');assert.equal(answer.model,'merlin-local');assert.equal(answer.remainingAttempts,11);
      assert.ok(typeof answer.reply==='string'&&answer.reply.trim().length>0);
      assert.equal(replies.length,1);assert.deepEqual(first.request().postDataJSON(),{message:utterance,selection:receipt.privateFocus});
      await page.waitForFunction(()=>window.__cycleVoice.state().spoken.length===1,undefined,{timeout:35000});
      const voiceOne=await page.evaluate(()=>window.__cycleVoice.state());assert.equal(voiceOne.active,false);
      const normalize=text=>text.replace(/\s+/g,' ').trim();
      assert.ok(voiceOne.spoken[0].startsWith(normalize(answer.reply).slice(0,1100)),'Playback receives actual model response');
      const modelStatus=await page.evaluate(async projectId=>(await fetch('/api/projects/'+projectId+'/model/status')).json(),project.id);
      assert.equal(modelStatus.verified,true);assert.equal(modelStatus.source,'local-cpu');assert.equal(modelStatus.remainingAttempts,11);
      console.log(JSON.stringify({step:'playback-confirmed',viewport:mobile?'mobile':'desktop'}));
      assert.equal(await page.getByTestId('confirmed-project-highlight').count(),0,'No visual action auto-executes');
      // User can wait for the audio to finish before recording their explicit note.
      await page.evaluate(()=>window.__cycleVoice.end());await page.waitForFunction(()=>window.__cycleVoice.state().active);
      const note=dock.getByRole('button',{name:'Record spoken direction',exact:true});await note.click();await dock.getByRole('button',{name:'Direction recorded'}).waitFor();
      const saved=store.getEvents(project.id,0,500).events.filter(e=>e.type==='user.direction');
      assert.equal(saved.length,1);assert.deepEqual(saved[0].payload,{text:utterance});
      const activity=page.getByRole('complementary',{name:'Activity'});
      await activity.getByText(utterance,{exact:true}).waitFor();console.log(JSON.stringify({step:'note-confirmed',viewport:mobile?'mobile':'desktop'}));await activity.getByRole('button',{name:'Close panel'}).click();
      assert(await dock.getByRole('button',{name:'Direction recorded'}).isDisabled());
      assert.equal(store.getProject(project.id).revision,initialRevision);assert.equal(store.getView(project.id,owner.id).requirements.length,0);
      const clear=page.getByRole('button',{name:'Clear project focus'});
      if(mobile){await clear.waitFor();await clear.click({timeout:3000});}
      else if(await clear.isVisible())await clear.click({timeout:3000});
      // Desktop's side drawer may already have invalidated focus by changing
      // the actual reviewed viewport. Mobile retains the exact viewport and
      // must expose the clear button even with the extra voice-note controls.
      await clear.waitFor({state:'hidden'});
      console.log(JSON.stringify({step:'focus-cleared-with-note-controls',viewport:mobile?'mobile':'desktop'}));
      const secondResponse=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/model/reply'),{timeout:35000});
      const secondStarted=Date.now();
      await page.evaluate(()=>window.__cycleVoice.final('In one sentence, how does a chess knight move?'));
      const second=await secondResponse;assert.equal(second.status(),200,await second.text());
      const next=await second.json(),secondElapsedMs=Date.now()-secondStarted;
      assert.equal(second.request().postDataJSON().selection,undefined,'No stale point evidence crosses into the second turn');
      assert.equal(next.source,'local-cpu');assert.equal(next.provider,'local-cpu');assert.equal(next.model,'merlin-local');assert.equal(next.remainingAttempts,10);
      assert.ok(typeof next.reply==='string'&&next.reply.trim().length>0);
      await page.waitForFunction(()=>window.__cycleVoice.state().spoken.length===2);
      const voiceTwo=await page.evaluate(()=>window.__cycleVoice.state());assert.equal(voiceTwo.active,false);assert.ok(voiceTwo.spoken[1].startsWith(normalize(next.reply).slice(0,1100)));
      assert.equal(replies.length,2);await dock.getByRole('button',{name:'End call'}).click();await dock.waitFor({state:'hidden'});assert.equal((await page.evaluate(()=>window.__cycleVoice.state())).active,false);
      console.log(JSON.stringify({viewport:mobile?'mobile':'desktop',actualLocalInference:true,firstReply:answer.reply,elapsedMs,secondReply:next.reply,secondElapsedMs,verified:true,remainingAttempts:next.remainingAttempts,syntheticReviewedPageFocus:true,spokenFromActualReplies:true,physicalSpeechSimulated:true,durableNote:true,unconfirmedActionNotExecuted:true,externalRequests:external.length}));
      await page.getByRole('button',{name:'Sign out',exact:true}).click();
      await page.getByLabel('One-time review code').waitFor();
      assert.equal(await page.evaluate(async()=> (await fetch('/api/whoami')).status),401);
      assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
      console.log('PASS '+(mobile?'mobile':'desktop')+' actual pinned local CPU inference through private HTTPS browser, synthetic reviewed page focus, two spoken replies (synthetic speech only), durable note, sign-out, zero external requests');
 }catch(e){console.error('QA failed',mobile?'mobile':'desktop',e);throw e;}finally{await context?.close();await core.stop();store.close();if(proxy){proxy.closeAllConnections();await new Promise(r=>proxy.close(r));}await rm(root,{recursive:true,force:true});}
}}finally{await browser.close();}
