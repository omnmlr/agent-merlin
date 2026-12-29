// Real built app and real authenticated loopback Core; external Box is an
// explicitly synthetic transport. The app must not claim native evidence.
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {preview} from 'vite';
import {CoreStore} from '../../server/src/store.ts';
import {createCoreServer} from '../../server/src/server.ts';
import {createFixtureAuthenticator} from '../../server/src/auth.ts';
import {resolveSponsorOperator} from '../../server/src/sponsor-operator.ts';
import {sponsorTenant} from '../../server/src/sponsor-state.ts';
const dir=await mkdtemp(join(tmpdir(),'merlin-box-ui-')),owner='fixture-owner',viewer='checkpoint-viewer',token='checkpoint-'+randomUUID(),viewToken='viewer-'+randomUUID();
const store=new CoreStore(join(dir,'core.sqlite')),project=store.createProject('Checkpoint workshop',owner);
store.setMember(project.id,owner,viewer,'viewer');
const auth=createFixtureAuthenticator([{id:owner,token,canCreateProject:true},{id:viewer,token:viewToken}]);
const limits={maxOperations:4,maxBytes:80000,maxRecords:0,maxAudioMs:0,maxSpeechChars:0};
const operator=await resolveSponsorOperator({MERLIN_SPONSOR_MODE:'fixture',MERLIN_SPONSOR_CONFIG_JSON:JSON.stringify({version:1,projects:[
  {projectId:project.id,ownerId:owner,tenantId:sponsorTenant(null,owner),connectors:{box:{folderId:'42',operations:['archive-artifact','retrieve-artifact'],limits}}}
]})},{store,auth});
assert.equal(operator.host.projects[0].connectors.box.gateway.transportKind(),'injected');
const core=createCoreServer({store,auth,sponsorHost:operator.host});
let browser,web,page;
const port=Number(process.env.MERLIN_BOX_BROWSER_PORT||4989),origin='http://127.0.0.1:'+port,wire=[],errors=[],external=[];
const posts=()=>wire.filter(v=>v.method==='POST');
try{
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');
  const base='http://127.0.0.1:'+core.server.address().port;
  web=await preview({root:fileURLToPath(new URL('../',import.meta.url)),configFile:false,preview:{host:'127.0.0.1',port,strictPort:true,proxy:{'/api':{target:base,ws:true,changeOrigin:false}}}});
  browser=await chromium.launch({headless:true,chromiumSandbox:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  const open=async(viewport={width:1440,height:900})=>{
    const p=await browser.newPage({viewport,acceptDownloads:true});p.setDefaultTimeout(15000);p.on('pageerror',e=>errors.push(e.message));
    await p.route('**/*',async r=>{
      const u=new URL(r.request().url());
      if(u.origin!==origin&&!['blob:','data:','about:'].includes(u.protocol)){external.push(u.origin);return r.abort();}
      if(u.pathname.includes('/sponsors/artifacts/checkpoints'))wire.push({method:r.request().method(),path:u.pathname,body:r.request().postDataJSON()});
      return r.continue();
    });
    return p;
  };
  const connect=async(p,t)=>{await p.goto(origin);await p.getByRole('button',{name:'Connection settings: Local fixture'}).click();await p.getByLabel('Local bearer token').fill(t);await p.getByRole('button',{name:'Connect to Core'}).click();await p.getByRole('button',{name:'Connection settings: Core connected'}).waitFor();};
  const show=async(p)=>{await p.getByRole('button',{name:'Workspace options'}).click();await p.getByRole('button',{name:'Show project checkpoints'}).click();await p.getByRole('heading',{name:'Checkpoint rehearsal'}).waitFor();};
  page=await open();await connect(page,token);await show(page);
  const box=page.getByRole('complementary',{name:'Project checkpoints'});
  await box.getByRole('button',{name:'Prepare checkpoint'}).click();
  const reviewed=box.locator('pre');await reviewed.waitFor();
  const content=await reviewed.textContent();assert.equal(JSON.parse(content).project.title,project.title);
  assert.equal(posts().length,1);
  await box.getByRole('button',{name:'Approve this file for archive'}).click();
  await box.getByRole('button',{name:'Run local archive'}).waitFor();
  assert.equal(posts().filter(v=>v.path.endsWith('/archive')).length,0);
  await box.getByRole('button',{name:'Run local archive'}).click();
  await box.getByRole('button',{name:'Recover and verify'}).waitFor();
  assert.equal(posts().filter(v=>v.path.endsWith('/archive')).length,1);
  const archive=posts().find(v=>v.path.endsWith('/archive')).body;
  assert.deepEqual(Object.keys(archive).sort(),['artifactId','expectedRevision','requestId']);
  assert.equal(archive.artifactId,'box-checkpoint-'+createHash('sha256').update(content).digest('hex'));
  const download=page.waitForEvent('download');await box.getByRole('button',{name:'Recover and verify'}).click();
  const file=await download,bytes=await readFile(await file.path());
  assert.equal(bytes.toString('utf8'),content);
  await box.getByText('Local rehearsal recovery matched.').waitFor();
  await box.getByRole('button',{name:'Close checkpoints'}).click();
  // New mobile owner browser independently recovers existing receipt.
  const mobile=await open({width:390,height:844});await connect(mobile,token);await show(mobile);
  const mobileBox=mobile.getByRole('complementary',{name:'Project checkpoints'});
  await mobileBox.getByRole('button',{name:'Recover and verify'}).waitFor();
  const bounds=await mobileBox.boundingBox();assert(bounds&&bounds.x>=0&&bounds.x+bounds.width<=390);
  const viewerPage=await open({width:390,height:844});await connect(viewerPage,viewToken);
  await viewerPage.getByRole('button',{name:'Workspace options'}).click();
  assert.equal(await viewerPage.getByRole('button',{name:'Show project checkpoints'}).count(),0);
  assert.equal(posts().filter(v=>v.path.endsWith('/archive')).length,1);
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log('PASS built desktop/mobile app -> reviewed checkpoint -> explicit approval -> synthetic archive -> verified downloaded JSON; new owner browser receipt recovery and viewer denial; zero external calls.');
}finally{await browser?.close();await web?.close();await core.stop();store.close();await rm(dir,{recursive:true,force:true});}
