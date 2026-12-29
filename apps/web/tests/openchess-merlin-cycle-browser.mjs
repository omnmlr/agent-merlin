/** Combined actual reviewed OpenChess page + authenticated local Merlin Core.
 * Uses injected speech events, model reply and Box transport explicitly: no
 * physical microphone, live inference, or native account operation claimed.
 * Run only with the operator's separately reviewed, exact pinned bundle. */
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {chromium} from 'playwright';
import {preview} from 'vite';
import {CoreStore,createCoreServer,createFixtureAuthenticator} from '@merlin/server';
import {resolveApprovedProjectPreview} from '../../server/src/project-preview-operator.ts';
import {resolveSponsorOperator} from '../../server/src/sponsor-operator.ts';
import {sponsorTenant} from '../../server/src/sponsor-state.ts';

const dir=process.env.MERLIN_REAL_OPENCHESS_APPROVED_DIR;
const digest=process.env.MERLIN_REAL_OPENCHESS_MANIFEST_SHA256;
assert(dir&&digest,'Supply separately reviewed and pinned OpenChess bundle');
assert.equal(createHash('sha256').update(await readFile(join(dir,'review-manifest.json'))).digest('hex'),digest);
const out=process.env.MERLIN_UX_SCREENSHOTS;
if(out)await mkdir(out,{recursive:true});
async function port(){
  const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');
  const a=s.address();assert(a&&typeof a==='object');
  await new Promise((resolve,reject)=>s.close(e=>e?reject(e):resolve()));
  return a.port;
}
const scratch=await mkdtemp(join(tmpdir(),'merlin-cycle-'));
let browser;
try{
  for(const mobile of [true,false]){
    const staging=await mkdtemp(join(scratch,'private-preview-'));
    const store=new CoreStore(':memory:'),owner='fixture-owner',key='local-fixture-not-a-real-key',token='merlin-cycle-'+randomUUID();
    const project=store.createProject('OpenChess',owner),initialRevision=project.revision;
    const auth=createFixtureAuthenticator([{id:owner,token,canCreateProject:true}]);
    const binding={projectId:project.id,tenantId:sponsorTenant(null,owner),ownerId:owner};
    const webPort=await port(),origin='http://127.0.0.1:'+webPort;
    const approved=resolveApprovedProjectPreview({MERLIN_APPROVED_PREVIEW_DIR:dir,MERLIN_APPROVED_PREVIEW_MANIFEST_SHA256:digest,
      MERLIN_APPROVED_PREVIEW_PROJECT_ID:project.id,MERLIN_APPROVED_PREVIEW_PROJECT_REVISION:String(initialRevision),
      MERLIN_APPROVED_PREVIEW_CANVAS_ORIGIN:origin,MERLIN_APPROVED_PREVIEW_STAGING_ROOT:staging,CHROMIUM_PATH:process.env.CHROMIUM_PATH},{store,auth});
    assert(approved);
    const sponsor=await resolveSponsorOperator({MERLIN_SPONSOR_MODE:'fixture',MERLIN_SPONSOR_CONFIG_JSON:JSON.stringify({version:1,projects:[
      {...binding,connectors:{box:{folderId:'42',operations:['archive-artifact','retrieve-artifact'],limits:{maxOperations:6,maxBytes:81920,maxRecords:0,maxAudioMs:0,maxSpeechChars:0}}}}
    ]})},{store,auth});
    const modelCalls=[];
    const core=createCoreServer({store,auth,projectPreview:approved,sponsorHost:sponsor.host,
      ownerModel:{enabled:true,fetch:async(url,init)=>{
        assert.equal(String(url),'https://openrouter.ai/api/v1/chat/completions');
        assert.equal(new Headers(init.headers).get('Authorization'),'Bearer '+key);
        modelCalls.push(JSON.parse(String(init.body)));
        const answer={reply:'I can highlight that exact feedback.',action:'highlight-selection'};
        return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(answer)}}]}),{headers:{'content-type':'application/json'}});
      }}});
    let web,context;
    try{
      core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const base='http://127.0.0.1:'+core.server.address().port;
      web=await preview({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,preview:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':{target:base,ws:true,changeOrigin:false},'/preview':{target:base,changeOrigin:false}}}});
      browser=await chromium.launch({headless:true,chromiumSandbox:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
      const viewport=mobile?{width:390,height:844}:{width:1440,height:900};
      context=await browser.newContext({viewport,isMobile:mobile,hasTouch:mobile,reducedMotion:'reduce',serviceWorkers:'block',acceptDownloads:true});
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
      const page=await context.newPage(),external=[],errors=[],actions=[];
      page.on('pageerror',e=>errors.push(e.message));
      page.on('request',r=>{
        assert(!r.url().includes(key)&&!r.url().includes(token),'No credentials in URLs');
        if(r.method()==='POST'&&r.url().endsWith('/model/confirm-action'))actions.push(r.url());
      });
      await context.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin===origin||['data:','blob:','about:'].includes(u.protocol))return r.continue();external.push(u.origin);return r.abort();});
      await page.goto(origin);
      await page.getByRole('button',{name:'Connection settings: Local fixture'}).click();
      await page.getByLabel('Local bearer token').fill(token);
      await page.getByRole('button',{name:'Connect to Core'}).click();
      await page.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();
      await page.getByRole('button',{name:'Workspace options'}).click();
      await page.getByRole('button',{name:'AI model settings'}).click();
      const dialog=page.getByRole('dialog',{name:'AI model'});
      await dialog.getByLabel('Model ID').fill('example/model');
      await dialog.getByLabel('Model API key').fill(key);
      await dialog.getByLabel('Allow my messages and selected object details to be sent to this provider.').check();
      await dialog.getByLabel('I understand my provider may charge my account for replies.').check();
      await dialog.getByRole('button',{name:'Connect model'}).click();
      await dialog.getByRole('button',{name:'Disconnect'}).waitFor();
      await dialog.getByRole('button',{name:'Close dialog'}).click();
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
      const before=await iframe.boundingBox();
      await page.getByRole('button',{name:'Voice input',exact:true}).click();
      const dock=page.getByRole('region',{name:'Voice conversation'});
      await dock.getByRole('button',{name:'Start rehearsal'}).waitFor();
      const after=await iframe.boundingBox();assert.equal(after.width,before.width);assert.equal(after.height,before.height);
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
      const proposalBox=await action.boundingBox(),proposalFrame=await iframe.boundingBox();
      assert(proposalBox&&proposalFrame&&proposalBox.y+proposalBox.height<=proposalFrame.y+.5,'Review controls must not obscure the rendered project');
      if(out)await page.screenshot({path:join(out,mobile?'integrated-proposal-mobile.png':'integrated-proposal-desktop.png')});
      assert.equal(await page.getByTestId('confirmed-project-highlight').count(),0,'Proposal is inert before approval');
      assert.equal(actions.length,0,'No confirmation request before approval');
      const confirm=action.getByRole('button',{name:'Confirm selected object highlight'});
      await confirm.click();
      const highlight=page.getByTestId('confirmed-project-highlight');
      await highlight.waitFor();assert.equal(actions.length,1,'Exactly one owner confirmation request');
      const ring=await highlight.boundingBox();assert(ring&&ring.width>0&&ring.height>0);
      const focusBox=await f.boundingBox(),frameBox=await iframe.boundingBox();
      assert(focusBox&&frameBox&&focusBox.y+focusBox.height<=frameBox.y+3,'Selection label belongs above, not on top of, the product');
      assert.equal(store.getProject(project.id).revision,initialRevision);
      assert.equal(store.getView(project.id,owner).requirements.length,0,'Visual projection is non-mutating');
      if(out)await page.screenshot({path:join(out,mobile?'integrated-openchess-mobile.png':'integrated-openchess-desktop.png')});
      await page.evaluate(()=>window.__cycleVoice.end());
      await page.waitForFunction(()=>window.__cycleVoice.state().active);
      await dock.getByRole('button',{name:'End call'}).click();
      await dock.waitFor({state:'hidden'});
      assert.equal((await page.evaluate(()=>window.__cycleVoice.state())).active,false);
      // Native lesson interaction invalidates the focus and local highlight.
      await frame.getByRole('button',{name:'Show a hint'}).click();
      await frame.locator('#feedback').getByText(/Hint: A fork uses/).waitFor();
      await highlight.waitFor({state:'hidden'});
      await page.getByRole('button',{name:'Close project preview'}).click();
      // The Box operation is expressly separate and visibly a rehearsal.
      await page.getByRole('button',{name:'Workspace options'}).click();
      await page.getByRole('button',{name:'Show project checkpoints'}).click();
      const box=page.getByRole('complementary',{name:'Project checkpoints'});
      await box.getByRole('button',{name:'Prepare checkpoint'}).click();
      const previewed=box.locator('pre');await previewed.waitFor();
      const bytes=await previewed.textContent();assert.equal(JSON.parse(bytes).project.title,'OpenChess');
      await box.getByRole('button',{name:'Approve this file for archive'}).click();
      await box.getByRole('button',{name:'Run local archive'}).click();
      const download=page.waitForEvent('download');
      await box.getByRole('button',{name:'Recover and verify'}).click();
      const result=await download;assert.equal((await readFile(await result.path())).toString('utf8'),bytes);
      await box.getByText('Local rehearsal recovery matched.').waitFor();
      assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
      console.log('PASS '+(mobile?'mobile':'desktop')+' actual pinned OpenChess page -> selected feedback -> BYOK voice fixture -> confirmed highlight -> Box fixture exact recovery; no external access');
    }finally{await context?.close();await browser?.close();browser=null;await web?.httpServer?.close();await core.stop();store.close();}
  }
}finally{await browser?.close();await rm(scratch,{recursive:true,force:true});}
