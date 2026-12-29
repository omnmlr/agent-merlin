/** Actual local authenticated Core and rendered owner-reviewed fixture.
 * Layout/consent test only: never start the microphone or invoke a provider.
 * This is not the independent protected focus or live OpenChess gate. */
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {chromium} from 'playwright';
import {preview} from 'vite';
import {CoreStore,createCoreServer,createFixtureAuthenticator} from '@merlin/server';
import {resolveSponsorOperator} from '../../server/src/sponsor-operator.ts';
import {sponsorTenant} from '../../server/src/sponsor-state.ts';
async function port(){const s=createServer();s.listen(0,'127.0.0.1');await once(s,'listening');const a=s.address();await new Promise((yes,no)=>s.close(e=>e?no(e):yes()));return a.port;}
const output=process.env.MERLIN_UX_SCREENSHOTS;
if(output)await mkdir(output,{recursive:true});
const visible=(b,w,h,label)=>{assert(b,label+' missing');assert(b.x>=-.5&&b.y>=-.5&&b.x+b.width<=w+.5&&b.y+b.height<=h+.5,label+' clipped: '+JSON.stringify(b));};
const overlap=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
const staging=await mkdtemp(join(tmpdir(),'merlin-layout-private-'));
const store=new CoreStore(':memory:'),owner='fixture-owner',token='private-owner-'+randomUUID(),project=store.createProject('Owned project workspace',owner);
const auth=createFixtureAuthenticator([{id:owner,token,canCreateProject:true}]);
const binding={projectId:project.id,tenantId:sponsorTenant(null,owner),ownerId:owner};
const assets=[{path:'/index.html',bytes:Buffer.from('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:20px system-ui;padding:24px;}h1{font-size:35px}</style></head><body><h1>Opening drill</h1><button>Start exercise</button><p>Scroll here to review an opening.</p></body></html>')}];
const env={MERLIN_SPONSOR_MODE:'fixture',MERLIN_SPONSOR_CONFIG_JSON:JSON.stringify({version:1,projects:[{...binding,connectors:{deepgram:{operations:['transcribe-utterance','speak-reply'],limits:{maxOperations:20,maxBytes:1_000_000,maxRecords:0,maxAudioMs:30_000,maxSpeechChars:1200}}},callModel:{provider:'fixture'}}]})};
const config=await resolveSponsorOperator(env,{store,auth});
const webPort=await port(),origin='http://127.0.0.1:'+webPort;
const core=createCoreServer({store,auth,sponsorHost:config.host,projectPreview:{ownerId:owner,canvasOrigin:origin,stagingRoot:staging,allowReviewedScripts:false,allowPointBridge:false,
 approved:{projectId:project.id,surfaceId:'owned-site-preview',title:project.title,sourceCommit:'a'.repeat(40),entry:'/index.html',revision:1,projectRevision:project.revision,files:assets.map(f=>({path:f.path,sha256:createHash('sha256').update(f.bytes).digest('hex')}))},assets}});
let browser,web;
try{
 core.server.listen(0,'127.0.0.1');await once(core.server,'listening');const base='http://127.0.0.1:'+core.server.address().port;
 web=await preview({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,preview:{host:'127.0.0.1',port:webPort,strictPort:true,proxy:{'/api':{target:base,ws:true,changeOrigin:false},'/preview':{target:base,changeOrigin:false}}}});
 for(const [width,height] of [[320,568],[390,844],[844,390],[1440,900]]){
  browser=await chromium.launch({headless:true,chromiumSandbox:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),
  });
  const ctx=await browser.newContext({viewport:{width,height},hasTouch:width<=844,isMobile:width<=844,reducedMotion:'reduce',serviceWorkers:'block'});
  const external=[];
  await ctx.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin===origin||['blob:','data:','about:'].includes(u.protocol))return r.continue();external.push(u.origin);return r.abort()});
  const p=await ctx.newPage(),providerOperations=[],errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/sponsors/voice/'))providerOperations.push(r.url());});
  await p.goto(origin);
  await p.getByRole('button',{name:'Connection settings: Local fixture'}).click();
  await p.getByLabel('Local bearer token').fill(token);
  await p.getByRole('button',{name:'Connect to Core'}).click();
  await p.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();
  await p.getByRole('button',{name:'Open project',exact:true}).click();
  const frame=p.frameLocator('iframe[title="Owned project preview"]');await frame.getByRole('heading',{name:'Opening drill'}).waitFor();
  const locator=p.locator('iframe[title="Owned project preview"]');
  const close=p.getByRole('button',{name:'Close project preview'});
  const idleBox=await locator.boundingBox(),idleClose=await close.boundingBox();
  visible(idleBox,width,height,'Idle project frame');visible(idleClose,width,height,'Close project');
  assert(idleClose.width>=43.5&&idleClose.height>=43.5,'Close target should be 44 CSS pixels');
  if(output)await p.screenshot({path:join(output,width+'-owned.png')});
  await p.getByRole('button',{name:'Voice input',exact:true}).click();
  const call=p.getByRole('region',{name:'Voice conversation'});await call.getByRole('button',{name:'Start rehearsal'}).waitFor();
  const panel=await call.boundingBox(),previewBox=await locator.boundingBox();
  const closeBox=await close.boundingBox();
  visible(panel,width,height,'Voice consent');visible(previewBox,width,height,'Project frame during voice consent');visible(closeBox,width,height,'Close project during consent');
  assert(!overlap(panel,previewBox),'Voice consent must not cover project');
  assert(!overlap(panel,closeBox),'Voice consent must not cover close control');
  assert(previewBox.height>=140,'Short screens retain visible project content');
  assert.equal(previewBox.height,idleBox.height,'Opening voice must not resize exact reviewed viewport');
  assert.equal(previewBox.width,idleBox.width,'Opening voice must not resize exact reviewed viewport');
  assert.equal(await p.getByRole('textbox',{name:'Direction for Merlin'}).count(),0,'No text input needed to reach consent');
  if(output)await p.screenshot({path:join(output,width+'-owned-call.png')});
  await call.getByRole('button',{name:'Not now'}).click();
  await call.waitFor({state:'hidden'});
  assert.deepEqual(providerOperations,[],'No voice operation before explicit start');
  assert.deepEqual(errors,[]);assert.deepEqual(external,[],'No external traffic in this local test');
  console.log('PASS authenticated local fixture '+width+'×'+height+' consent, no project overlap, no voice operation');
  await ctx.close();
  await browser.close();browser=null;
 }
}finally{await browser?.close();await web?.httpServer?.close();await core.stop();store.close();await rm(staging,{recursive:true,force:true});}
