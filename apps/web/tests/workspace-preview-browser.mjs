// Actual React + Vite + Chromium + Core-managed synthetic app-server.
// No mock HTTP receipts, provider requests, secrets in URLs or external sites.
import assert from 'node:assert/strict';
import {createServer as createNetServer} from 'node:net';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createServer as createViteServer} from 'vite';
import {chromium} from 'playwright';
import {openPreviewCoreFixture} from './fixtures/workspace-preview-core.mjs';
const probe=createNetServer();
probe.listen(0,'127.0.0.1');await once(probe,'listening');
const address=probe.address();assert(address&&typeof address!=='string');const port=address.port;
await new Promise((yes,no)=>probe.close(e=>e?no(e):yes()));
const origin='http://127.0.0.1:'+port,root=fileURLToPath(new URL('../',import.meta.url));
const f=await openPreviewCoreFixture(origin);
let vite,browser;
try{
  vite=await createViteServer({root,configFile:false,server:{host:'127.0.0.1',port,strictPort:true,hmr:false,
    proxy:{'/api':{target:f.base,changeOrigin:false},'/preview':{target:f.base,changeOrigin:false}}}});
  await vite.listen();
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width:1200,height:900},deviceScaleFactor:1});
  page.setDefaultTimeout(8_000);
  const postings=[],previewRequests=[],external=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin&&!['data:','about:','blob:'].includes(url.protocol)){external.push(url.origin);return route.abort();}
    if(url.pathname.endsWith('/previews/publish'))postings.push(request.postDataJSON());
    if(url.pathname.startsWith('/preview/')){
      const headers=await request.allHeaders();previewRequests.push({method:request.method(),path:url.pathname,query:url.search,bearer:'authorization' in headers});
    }
    return route.continue();
  });
  await page.goto(origin+'/tests/fixtures/workspace-preview-harness.html');
  await page.waitForFunction(()=>typeof window.previewFixtureAttach==='function');
  const attach=config=>page.evaluate(c=>window.previewFixtureAttach(c),config);
  const refresh=()=>page.evaluate(()=>window.previewFixtureRefresh());
  const ownerConfig={token:f.token,project:f.project.id,session:f.session.sessionId};
  await attach(ownerConfig);
  const publish=page.getByRole('button',{name:'Publish completed preview'});
  await publish.waitFor();assert.equal(await publish.isDisabled(),true);
  assert.equal(postings.length,0);
  const r0=await f.completed();await refresh();
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Publish completed preview'&&!b.disabled));
  assert.equal(postings.length,0); // completed agent output is NOT auto-published.
  await publish.click();
  const frame=page.frameLocator('iframe');
  await frame.getByRole('heading',{name:'Fixture only'}).waitFor();
  await frame.getByRole('button',{name:'Rendered '+r0.agent.lastTurnId}).waitFor();
  const iframe=page.locator('iframe');
  const uri0=await iframe.getAttribute('src');assert(uri0?.startsWith('/preview/'+f.project.id+'/0/'));
  assert.equal(await iframe.getAttribute('sandbox'),'');
  assert.equal(await iframe.evaluate(el=>el.contentDocument===null),true);
  assert.equal(postings.length,1);assert.deepEqual(Object.keys(postings[0]).sort(),['expectedRevision','expectedTurnId','requestId','sessionId'].sort());
  assert.equal(postings[0].expectedRevision,null);
  if(process.env.MERLIN_PREVIEW_SCREENSHOTS){
    await mkdir(process.env.MERLIN_PREVIEW_SCREENSHOTS,{recursive:true});
    await page.screenshot({path:join(process.env.MERLIN_PREVIEW_SCREENSHOTS,'core-preview-before.png')});
  }
  const r1=await f.completed('second build');await refresh();
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Publish completed preview'&&!b.disabled));
  await publish.click();
  await frame.getByRole('button',{name:'Rendered '+r1.agent.lastTurnId}).waitFor();
  const uri1=await iframe.getAttribute('src');assert(uri1?.startsWith('/preview/'+f.project.id+'/1/'));assert.notEqual(uri1,uri0);
  assert.equal(postings.length,2);assert.equal(postings[1].expectedRevision,0);
  const earlier=await fetch(f.base+uri0,{headers:{Authorization:'Bearer '+f.token}});
  assert.equal(earlier.status,200);assert.match(await earlier.text(),new RegExp('Rendered '+r0.agent.lastTurnId));
  if(process.env.MERLIN_PREVIEW_SCREENSHOTS)await page.screenshot({path:join(process.env.MERLIN_PREVIEW_SCREENSHOTS,'core-preview-after.png')});
  await page.evaluate(()=>window.previewFixtureStatus('reconnecting'));await page.getByText('Preview access closed',{exact:true}).waitFor();assert.equal(await iframe.count(),0);
  await page.evaluate(()=>window.previewFixtureStatus('live'));await frame.getByRole('button',{name:'Rendered '+r1.agent.lastTurnId}).waitFor();
  // Hold a real ticket response in transit while switching project. Even if
  // the server already issued a scoped cookie, the old iframe must stay gone.
  await page.evaluate(()=>window.previewFixtureStatus('reconnecting'));await page.getByText('Preview access closed',{exact:true}).waitFor();
  let signalTicket,releaseTicket,finishTicket;
  const issued=new Promise(resolve=>{signalTicket=resolve;});
  const release=new Promise(resolve=>{releaseTicket=resolve;});
  const done=new Promise(resolve=>{finishTicket=resolve;});
  const delayedTicket=async route=>{
    try {const response=await route.fetch();signalTicket(response.status());await release;await route.fulfill({response});}
    catch { /* browser aborted the superseded request */ }finally{finishTicket();}
  };
  await page.route('**/previews/session',delayedTicket);
  await page.evaluate(()=>window.previewFixtureStatus('live'));
  assert.equal(await Promise.race([issued,new Promise(resolve=>setTimeout(()=>resolve(0),5000))]),200);
  await attach({token:f.token,project:f.other.id,session:null});
  await page.getByText('No published worker preview',{exact:true}).waitFor();assert.equal(await iframe.count(),0);
  releaseTicket();await done;await page.unroute('**/previews/session',delayedTicket);
  assert.equal(await iframe.count(),0);
  await attach({token:f.viewerToken,project:f.project.id,session:null});
  await page.getByText('Preview access closed',{exact:true}).waitFor();assert.equal(await iframe.count(),0);
  assert.equal(await publish.isDisabled(),true);
  assert.equal(postings.length,2);
  assert.ok(previewRequests.some(r=>r.method==='HEAD'&&r.path===uri0));
  assert.ok(previewRequests.some(r=>r.method==='GET'&&r.path===uri1));
  assert.ok(previewRequests.every(r=>!r.bearer&&!r.query),'preview document and HEAD requests never carry bearer or query');
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({mode:'synthetic_fixture_only',actualIframe:true,revision0:uri0.split('/')[3],revision1:uri1.split('/')[3],
    explicitPublications:postings.length,immutableHistoricalHtml:true,ownerGate:true,staleProjectAndRoleClosed:true,delayedTicketDidNotRestoreOldFrame:true,
    noBearerPreviewRequests:true,externalRequests:0},null,2));
}finally{await browser?.close();await vite?.close();await f.close();}
