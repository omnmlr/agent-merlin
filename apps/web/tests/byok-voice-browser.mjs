/** Real Chromium workspace and authenticated Core model endpoints. Speech
 * events and provider responses are explicitly injected test adapters; this
 * does not claim physical microphone or external model-provider validation. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {chromium} from 'playwright';
import {preview} from 'vite';
import {CoreStore,createCoreServer,createFixtureAuthenticator} from '@merlin/server';
const owner='test-owner',token='voice-ui-'+randomUUID(),key='synthetic-no-real-provider-key';
const store=new CoreStore(':memory:');
const project=store.createProject('BYOK voice workspace',owner);
const auth=createFixtureAuthenticator([{id:owner,token,canCreateProject:true}]);
const modelCalls=[];
const core=createCoreServer({store,auth,ownerModel:{enabled:true,fetch:async(url,init)=>{
  assert.equal(String(url),'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(new Headers(init.headers).get('authorization'),'Bearer '+key);
  const request=JSON.parse(String(init.body));modelCalls.push(request);
  return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:'Local model rehearsal answer '+modelCalls.length}}]}),{headers:{'content-type':'application/json'}});
}}});
let browser,web;
try{
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const coreOrigin='http://127.0.0.1:'+core.server.address().port;
  const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const port=s.address().port;await new Promise((yes,no)=>s.close(e=>e?no(e):yes()));
  const origin='http://127.0.0.1:'+port;
  const boot=await fetch(coreOrigin+'/api/projects/'+project.id+'/fixture/bootstrap-message',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:'{}'});
  assert.equal(boot.status,201);
  web=await preview({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,preview:{host:'127.0.0.1',port,strictPort:true,proxy:{'/api':{target:coreOrigin,ws:true,changeOrigin:false}}}});
  // The local trusted-only fixture may use the preinstalled lambda browser.
  // CI continues to use the protected sandboxed Chromium executable.
  const trustedFixture=process.env.MERLIN_LOCAL_CHROME_FIXTURE==='1';
  const errors=[],external=[];
  for(const [name,viewport] of [['desktop',{width:1440,height:900}],['mobile',{width:390,height:844}]]){
    browser=await chromium.launch({headless:true,chromiumSandbox:!trustedFixture,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),...(trustedFixture?{args:['--no-sandbox','--single-process','--disable-dev-shm-usage']}: {})});
    const ctx=await browser.newContext({viewport,isMobile:name==='mobile',hasTouch:name==='mobile'});
    await ctx.addInitScript(()=>{
      const captures=[],spoken=[];
      class Recognition{
        constructor(){this.active=false;captures.push(this);}
        start(){this.active=true;this.onstart?.();}
        abort(){this.active=false;}
      }
      class Utterance{constructor(text){this.text=text;}}
      Object.defineProperty(window,'SpeechRecognition',{value:Recognition,configurable:true});
      Object.defineProperty(window,'SpeechSynthesisUtterance',{value:Utterance,configurable:true});
      Object.defineProperty(window,'speechSynthesis',{configurable:true,value:{getVoices:()=>[],speak:u=>spoken.push(u),cancel:()=>{}}});
      window.__nativeVoiceTest={
        snapshots:()=>({captures:captures.map(r=>r.active),spoken:spoken.map(u=>u.text)}),
        final:text=>{const r=captures.at(-1);if(!r?.active)throw Error('Test microphone inactive');r.onresult?.({resultIndex:0,results:[{isFinal:true,0:{transcript:text}}]});},
        end:()=>spoken.at(-1)?.onend?.()
      };
    });
    await ctx.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin===origin||['blob:','data:','about:'].includes(u.protocol))return r.continue();external.push(u.origin);return r.abort();});
    const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{assert(!r.url().includes(key));assert(!r.url().includes(token));});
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
    await dialog.getByRole('button',{name:'Close dialog',exact:true}).click();
    await page.getByRole('textbox',{name:'Synthetic test message'}).fill('OPENCHESS BOARD');
    await page.getByRole('button',{name:'Send',exact:true}).click();
    await page.getByRole('button',{name:'Inspect message OPENCHESS BOARD'}).last().click();
    await page.getByRole('button',{name:'Close inspector'}).click();
    const before=modelCalls.length;
    await page.getByRole('button',{name:'Voice input',exact:true}).click();
    const dock=page.getByRole('region',{name:'Voice conversation'});
    await dock.getByRole('button',{name:'Start rehearsal'}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.__nativeVoiceTest.snapshots()),{captures:[],spoken:[]});
    assert.equal(modelCalls.length,before);
    await dock.getByRole('button',{name:'Start rehearsal'}).click();
    await page.waitForFunction(()=>window.__nativeVoiceTest.snapshots().captures.at(-1)===true);
    await page.evaluate(()=>window.__nativeVoiceTest.final('What does this selected object say?'));
    await page.waitForFunction(()=>window.__nativeVoiceTest.snapshots().spoken.length===1);
    assert.equal(modelCalls.length,before+1);
    assert.match(JSON.stringify(modelCalls.at(-1)),/OPENCHESS BOARD/);
    await page.evaluate(()=>window.__nativeVoiceTest.end());
    await page.waitForFunction(()=>window.__nativeVoiceTest.snapshots().captures.length===2&&window.__nativeVoiceTest.snapshots().captures.at(-1));
    await page.getByRole('button',{name:'Mute microphone'}).click();
    assert.equal((await page.evaluate(()=>window.__nativeVoiceTest.snapshots())).captures.at(-1),false);
    await page.getByRole('button',{name:'Unmute microphone'}).click();
    await page.evaluate(()=>window.__nativeVoiceTest.final('What do you recommend?'));
    await page.waitForFunction(()=>window.__nativeVoiceTest.snapshots().spoken.length===2);
    assert.equal(modelCalls.length,before+2);
    await page.getByRole('button',{name:'End call'}).click();
    await dock.waitFor({state:'hidden'});
    assert((await page.evaluate(()=>window.__nativeVoiceTest.snapshots())).captures.every(c=>!c));
    // Typing is optional: same authenticated endpoint, no mock browser route.
    await page.getByRole('button',{name:'Open Merlin controls'}).click();
    await page.getByRole('textbox',{name:'Direction for Merlin'}).fill('What should I do next?');
    await page.getByRole('button',{name:'Ask Merlin',exact:true}).click();
    await page.getByText('Rehearsal: Local model rehearsal answer '+(before+3),{exact:true}).waitFor();
    assert.equal(modelCalls.length,before+3);
    await page.getByRole('button',{name:'Workspace options'}).click();
    await page.getByRole('button',{name:'AI model settings'}).click();
    await dialog.getByRole('button',{name:'Disconnect'}).click();
    await dialog.getByRole('button',{name:'Connect model'}).waitFor();
    await browser.close();browser=undefined;
  }
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log('PASS desktop and mobile actual workspace/Core BYOK speech and text flow; explicit injected speech + model test transport, no external speech/provider calls');
}finally{await browser?.close();await web?.httpServer?.close();await core.stop();store.close();}
