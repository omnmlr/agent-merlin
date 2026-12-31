/** Dedicated HTTPS owner-review UI, exact approved OpenChess, injected speech events and model transport. No real provider calls, physical microphone, or deployment. */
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
const localFixture=process.env.MERLIN_TEST_LOCAL_CPU_FIXTURE==='1';
const sha=b=>createHash('sha256').update(b).digest('hex');
const original=process.env.MERLIN_REAL_OPENCHESS_APPROVED_DIR, pin=process.env.MERLIN_REAL_OPENCHESS_MANIFEST_SHA256;
assert(original&&pin);assert.equal(sha(await readFile(join(original,'review-manifest.json'))),pin);
const port=async()=>{const s=tcpServer();s.listen(0,'127.0.0.1');await once(s,'listening');const p=s.address().port;await new Promise(r=>s.close(r));return p;};
const browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath:process.env.CHROMIUM_PATH});
try{for(const mobile of [true,false]){
 const root=await mkdtemp(join(tmpdir(),'merlin-multi-https-browser-')),staging=join(root,'staging'),sample=join(root,'sample');
 await mkdir(staging,{mode:0o700});await mkdir(sample,{mode:0o700});
 const html='<html><head></head><body><h1>Local sample: Portfolio</h1><button id="open" type="button">Open gallery</button><p id="status">Gallery closed</p><script>document.getElementById("open").addEventListener("click",()=>document.getElementById("status").textContent="Gallery opened");</script></body></html>';
 const manifest=JSON.stringify({version:1,sourceCommit:'b'.repeat(40),entry:'/index.html',revision:1,files:[{path:'/index.html',sha256:sha(html)}],replayClickIds:[]});
 await writeFile(join(sample,'index.html'),html,{mode:0o600});await writeFile(join(sample,'review-manifest.json'),manifest,{mode:0o600});
 const webPort=await port(),origin='https://127.0.0.1:'+webPort,code=randomBytes(24).toString('base64url'),reviewId=randomBytes(16).toString('hex'),start=Date.now();
 const owner=hostedReviewIdentity(reviewId),auth=createHostedOwnerReviewAuthenticator({origin,reviewId,codeSha256:sha(code),expiresAt:start+600_000,codeExpiresAt:start+180_000});
 const store=new CoreStore(':memory:');
 const parsed=parseHostedApprovedProjects({version:2,stagingRoot:staging,projects:[{title:'OpenChess',bundleDirectory:original,manifestSha256:pin},{title:'Local sample: Portfolio',bundleDirectory:sample,manifestSha256:sha(manifest)}]},v=>String(v));
 const approvals=enrollHostedApprovedProjects({store,auth,owner,projects:parsed.projects,staging:parsed.staging,origin,chromiumPath:process.env.CHROMIUM_PATH});
 const modelCalls=[],key='synthetic-hosted-voice-key';
 const modelFetch=async(url,init)=>{
   assert.equal(String(url),localFixture?'http://127.0.0.1:18081/v1/chat/completions':'https://openrouter.ai/api/v1/chat/completions');
   assert.equal(new Headers(init.headers).get('authorization'),localFixture?null:'Bearer '+key);
   const body=JSON.parse(String(init.body));modelCalls.push(body);
   if(modelCalls.length===2)return new Response('{"error":"synthetic temporary outage"}',{status:429,headers:{'content-type':'application/json'}});
   const content=modelCalls.length===1?JSON.stringify({reply:'I can highlight that exact feedback.',action:'highlight-selection'}):'The voice connection recovered.';
   return new Response(JSON.stringify({...(localFixture?{model:'merlin-local'}:{}),choices:[{finish_reason:'stop',message:{role:'assistant',content}}]}),{headers:{'content-type':'application/json'}});
 };
 const core=createCoreServer({store,auth,projectPreviews:approvals,stagingWebDirectory:fileURLToPath(new URL('../dist-owner-review',import.meta.url)),ownerModel:localFixture?{enabled:true,localCpu:true,allowByok:false,localFetch:modelFetch}:{enabled:true,fetch:modelFetch}});
 let proxy,context;
 try{
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const corePort=core.server.address().port;
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',join(root,'key.pem'),'-out',join(root,'cert.pem')],{stdio:'ignore'});
  proxy=tlsServer({key:await readFile(join(root,'key.pem')),cert:await readFile(join(root,'cert.pem'))},(req,res)=>{
   const up=request({host:'127.0.0.1',port:corePort,path:req.url,method:req.method,headers:req.headers},incoming=>{res.writeHead(incoming.statusCode,incoming.headers);incoming.pipe(res);});
   up.on('error',()=>res.destroy());res.on('close',()=>up.destroy());req.pipe(up);
  });
  proxy.on('upgrade',(req,socket,head)=>{
   const up=request({host:'127.0.0.1',port:corePort,path:req.url,method:req.method,headers:req.headers});
   up.on('upgrade',(incoming,upsocket,uphead)=>{
    socket.write('HTTP/1.1 '+incoming.statusCode+' '+incoming.statusMessage+'\r\n');
    for(let i=0;i<incoming.rawHeaders.length;i+=2)socket.write(incoming.rawHeaders[i]+': '+incoming.rawHeaders[i+1]+'\r\n');
    socket.write('\r\n');if(uphead.length)socket.write(uphead);if(head.length)upsocket.write(head);socket.pipe(upsocket);upsocket.pipe(socket);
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
  const page=await context.newPage(),external=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));await context.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin===origin||['data:','blob:','about:'].includes(u.protocol))return r.continue();external.push(u.origin);return r.abort();});
  await page.goto(origin);await page.getByLabel('One-time review code').fill(code);await page.getByRole('button',{name:'Open Merlin'}).click();await page.getByRole('button',{name:'Open project',exact:true}).waitFor({timeout:15_000});
  await page.locator('.project-button').click();await page.getByRole('menuitem',{name:'OpenChess',exact:true}).click();
  await page.getByRole('button',{name:'Open project',exact:true}).waitFor();
  // Start from a microphone gesture with no key: show model setup, not a misleading local voice panel.
  await page.getByRole('button',{name:'Voice input',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'AI model'});await dialog.waitFor();
  assert.deepEqual(await page.evaluate(()=>window.__cycleVoice.state()),{active:false,spoken:[]});
  assert.equal(modelCalls.length,0);
  if(localFixture){
    assert.deepEqual(await dialog.getByLabel('Model provider').locator('option').allTextContents(),['Local CPU model']);
    assert.equal(await dialog.getByLabel('Model API key').count(),0);
    assert.equal(await dialog.getByRole('button',{name:'Connect model'}).isDisabled(),true);
    await dialog.getByLabel("I agree to use this host's compute resources for local model replies.").check();
  }else{
    await dialog.getByLabel('Model ID').fill('example/model');
    await dialog.getByLabel('Model API key').fill(key);
    await dialog.getByLabel('Allow my messages and selected object details to be sent to this provider.').check();
    await dialog.getByLabel('I understand my provider may charge my account for replies.').check();
  }
  await dialog.getByRole('button',{name:'Connect model'}).click();
  await dialog.getByRole('button',{name:'Disconnect'}).waitFor();
  await dialog.getByRole('button',{name:'Close dialog'}).click();
  const project=store.listProjects(owner.id,owner.authScope).find(p=>p.title==='OpenChess');
  const initialRevision=project.revision;
  assert.equal(modelCalls.length,0);
      await page.getByRole('button',{name:'Open project',exact:true}).click();
      const frame=page.frameLocator('iframe[title="Owned project preview"]');
      await frame.getByRole('heading',{name:'Learn by doing.'}).waitFor();
      const wrong=frame.getByRole('button',{name:'Nd2, move knight to d2'});
      await wrong.scrollIntoViewIfNeeded();
      if(mobile)await wrong.tap();else await wrong.click();
      const feedback=frame.locator('#feedback');await feedback.getByText(/On d2 the knight attacks neither g8 nor d7/).waitFor();
      await feedback.scrollIntoViewIfNeeded();
      await page.waitForTimeout(160);
      const b=await feedback.boundingBox();assert(b);
      const center={x:b.x+b.width/2,y:b.y+b.height/2},point=i=>({x:center.x+20*Math.cos(i*2*Math.PI/24),y:center.y+18*Math.sin(i*2*Math.PI/24)});
      const focusResponse=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/project-preview/focus'),{timeout:30000});
      if(mobile){const cdp=await context.newCDPSession(page);await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point(0)]});await page.waitForTimeout(450);for(let i=1;i<=24;i++)await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[point(i)]});await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();}
      else{await page.keyboard.down('Shift');await page.mouse.move(point(0).x,point(0).y);await page.mouse.down();for(let i=1;i<=24;i++)await page.mouse.move(point(i).x,point(i).y);await page.mouse.up();await page.keyboard.up('Shift');}
      const response=await focusResponse;assert.equal(response.status(),200,await response.text());
      const receipt=await response.json();
      const f=page.getByRole('status',{name:'Verified project focus (read-only evidence)'});await f.waitFor();
      const iframe=page.locator('iframe[title="Owned project preview"]');
      await page.getByRole('button',{name:'Voice input',exact:true}).click();
      const dock=page.getByRole('region',{name:'Voice conversation'});
      await dock.getByRole('button',{name:'Start rehearsal'}).waitFor();
      assert(await f.isVisible(),'Opening call must preserve exact selected focus');
      assert.deepEqual(await page.evaluate(()=>window.__cycleVoice.state()),{active:false,spoken:[]});
      await dock.getByRole('button',{name:'Start rehearsal'}).click();
      await page.waitForFunction(()=>window.__cycleVoice.state().active);
      await page.evaluate(()=>window.__cycleVoice.final('Highlight this feedback, please.'));
      await page.waitForFunction(()=>window.__cycleVoice.state().spoken.length===1);
      assert.equal(modelCalls.length,1);
      assert.match(JSON.stringify(modelCalls[0]),/On d2 the knight attacks neither g8 nor d7/);
      assert(!JSON.stringify(modelCalls[0]).includes(receipt.privateFocus.token),'Provider receives observations, not private authority token');
      const action=dock.getByRole('region',{name:'Suggested preview action'});
      await action.waitFor();
      assert.equal(await page.getByTestId('confirmed-project-highlight').count(),0);
      await action.getByRole('button',{name:'Confirm selected object highlight'}).click();
      await page.getByTestId('confirmed-project-highlight').waitFor();
      assert.equal(store.getProject(project.id).revision,initialRevision);
      assert.equal(store.getView(project.id,owner.id).requirements.length,0);
      const note=dock.getByRole('button',{name:'Record spoken direction',exact:true});
      await note.click();await dock.getByRole('button',{name:'Direction recorded'}).waitFor();
      const saved=store.getEvents(project.id,0,500).events.filter(e=>e.type==='user.direction');
      assert.equal(saved.length,1);assert.deepEqual(saved[0].payload,{text:'Highlight this feedback, please.'});
      const activity=page.getByRole('complementary',{name:'Activity'});
      await activity.getByText('Highlight this feedback, please.',{exact:true}).waitFor();
      await activity.getByRole('button',{name:'Close panel'}).click();
      assert.equal(await dock.getByRole('button',{name:'Direction recorded'}).isDisabled(),true);
      assert.equal(store.getProject(project.id).revision,initialRevision);
      await page.evaluate(()=>window.__cycleVoice.end());
      await page.waitForFunction(()=>window.__cycleVoice.state().active);
      await page.evaluate(()=>window.__cycleVoice.final('What now?'));
      await dock.getByText('Merlin could not reply. Check the model connection and try again.').waitFor();
      assert.equal(modelCalls.length,2);
      await dock.getByRole('button',{name:'End call'}).click();
      await dock.waitFor({state:'hidden'});
      assert.equal((await page.evaluate(()=>window.__cycleVoice.state())).active,false);
      // Provider failure must not strand the user in an unusable local VoicePanel.
      await page.getByRole('button',{name:'Voice input',exact:true}).click();
      await dock.getByRole('button',{name:'Start rehearsal'}).click();
      await page.waitForFunction(()=>window.__cycleVoice.state().active);
      await page.evaluate(()=>window.__cycleVoice.final('Try again please'));
      await page.waitForFunction(()=>window.__cycleVoice.state().spoken.at(-1)==='The voice connection recovered.');
      assert.equal(modelCalls.length,3);
      await dock.getByRole('button',{name:'End call'}).click();
      await dock.waitFor({state:'hidden'});
      assert.equal((await page.evaluate(()=>window.__cycleVoice.state())).active,false);
      await page.getByRole('button',{name:'Sign out',exact:true}).click();
      await page.getByLabel('One-time review code').waitFor();
      assert.equal(await page.evaluate(async()=> (await fetch('/api/whoami')).status),401);
      assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
      console.log('PASS '+(mobile?'mobile':'desktop')+' hosted owner auth, '+(localFixture?'local-only injected model':'BYOK injected model')+', exact approved OpenChess, no mic before consent, contextual synthetic response, explicit real highlight + durable idempotent note, provider error recovery, sign-out, zero external requests');
 }finally{await context?.close();await core.stop();store.close();if(proxy){proxy.closeAllConnections();await new Promise(r=>proxy.close(r));}await rm(root,{recursive:true,force:true});}
}}finally{await browser.close();}
