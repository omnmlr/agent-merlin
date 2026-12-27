/**
 * Real Chromium + loopback HTTP, real synthetic child builder. A minimal
 * trusted host harness polls its actual canonical Surface, then swaps the
 * sandboxed iframe to that immutable pin. This is not wired into Core/Canvas.
 */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {PreviewPublisher,makePreviewSurface,openLoopbackPreview} from '../src/index.ts';
const root=mkdtempSync(join(tmpdir(),'merlin-preview-browser-'));
const build=join(root,'build');
const output=resolve(process.env.MERLIN_PREVIEW_SCREENSHOTS||join(root,'screenshots'));
const builder=fileURLToPath(new URL('./synthetic-builder.mjs',import.meta.url));
const expectFiles=['index.html','assets/site.css','assets/site.js','assets/field.svg'];
function execute(revision){
  const result=spawnSync(process.execPath,[builder,build,revision],{encoding:'utf8',timeout:10_000});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout.trim()).files,expectFiles);
}
const sandboxShell=`<!doctype html><html><head><meta charset="utf-8"><title>Merlin preview harness</title><style>body{background:#0c1417;color:#e4e7e4;font:14px system-ui;margin:0;padding:18px}header{display:flex;justify-content:space-between;align-items:center;max-width:1120px;margin:0 auto 12px}.brand{letter-spacing:.1em;font-weight:700}.meta{color:#afc8c9}iframe{display:block;margin:auto;border:1px solid #405156;border-radius:12px;background:#f8f3e8;width:min(1100px,100%);height:680px}</style></head><body><header><span class="brand">MERLIN / WORKSPACE</span><span class="meta" id="revision">Connecting…</span></header><iframe title="Isolated generated site" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe><script>
let last='';async function update(){const res=await fetch('/demo/surface',{cache:'no-store'});if(!res.ok)return;const s=await res.json();if(last!==s.artifact.uri){last=s.artifact.uri;document.querySelector('iframe').src=last;document.querySelector('#revision').textContent='Synthetic worker · r'+s.revision+' · '+s.artifact.sha256.slice(0,12)}}update();setInterval(update,100);
</script></body></html>`;
let server,browser,surface,privateReads=0;
try{
  execute('before');
  const publisher=new PreviewPublisher(root);
  publisher.registerProject({projectId:'merlin-demo',relativeBuildDirectory:'build',allowScripts:true});
  const r0=publisher.publish({projectId:'merlin-demo',revision:0,requiredFiles:expectFiles});
  surface=makePreviewSurface(publisher,r0.pin,{surfaceId:'generated-site',title:'Synthetic worker site'});
  server=await openLoopbackPreview({
    publisher,
    authorize:(_request,pin)=>pin.projectId==='merlin-demo' && publisher.lookup(pin)!==undefined,
    other(req,res){
      if(req.method==='GET'&&req.url==='/demo'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(sandboxShell);}
      if(req.method==='GET'&&req.url==='/demo/surface'){res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(surface));}
      if(req.url==='/demo/private.svg')privateReads++;
      res.statusCode=404;res.end('not found');
    }
  });
  mkdirSync(output,{recursive:true});
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width:1200,height:800},deviceScaleFactor:1});
  const errors=[];const external=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
    const u=new URL(route.request().url());
    if(u.origin===server.origin||['data:','about:'].includes(u.protocol))return route.continue();
    external.push(u.origin);return route.abort();
  });
  await page.goto(server.origin+'/demo');
  const frame=page.frameLocator('iframe');
  const cta=frame.getByRole('button',{name:/Save this issue/});
  const heading=frame.getByRole('heading',{name:'A little room to breathe.'});
  const image=frame.getByRole('img',{name:'Abstract mountain, sun and water illustration'});
  await cta.waitFor();
  await page.getByText(/Synthetic worker · r0/).waitFor();
  await image.evaluate(async img=>{if(!img.complete)await new Promise((yes,no)=>{img.addEventListener('load',yes,{once:true});img.addEventListener('error',no,{once:true});});});
  assert.ok(await image.evaluate(img=>img.naturalWidth>0));
  const inspect=()=>cta.evaluate(el=>({color:getComputedStyle(el).backgroundColor,radius:getComputedStyle(el).borderRadius}));
  assert.deepEqual(await inspect(),{color:'rgb(168, 84, 53)',radius:'2px'});
  assert.equal(await heading.innerText(),'A little room\nto breathe.');
  await cta.click();
  await frame.getByText('Saved locally',{exact:true}).waitFor();
  assert.equal(await page.locator('iframe').evaluate(el=>el.contentDocument===null),true);
  // Sandbox forbids same-origin credential/storage access.
  assert.equal(await cta.evaluate(()=>{try{localStorage.getItem('merlin-secret-fixture');return false;}catch{return true;}}),true);
  // CSP blocks a same-origin non-preview subresource, independently of
  // the parent harness authorization. Browser must never hit the handler.
  await cta.evaluate(el=>new Promise(resolve=>{
    const probe=document.createElement('img');
    probe.onload=()=>{probe.remove();resolve('loaded');};probe.onerror=()=>{probe.remove();resolve('blocked');};
    probe.src='/demo/private.svg';el.append(probe);
  })).then(value=>assert.equal(value,'blocked'));
  assert.equal(privateReads,0);
  await page.screenshot({path:join(output,'before.png')});
  // A real subprocess rewrites the build; host publication chooses a new revision.
  execute('after');
  const r1=publisher.publish({projectId:'merlin-demo',revision:1,requiredFiles:expectFiles});
  assert.notEqual(r0.pin.sha256,r1.pin.sha256);
  surface=makePreviewSurface(publisher,r1.pin,{surfaceId:'generated-site',title:'Synthetic worker site'});
  await page.getByText(/Synthetic worker · r1/).waitFor();
  await page.waitForFunction(uri=>document.querySelector('iframe')?.getAttribute('src')===uri,r1.artifact.uri);
  await page.waitForFunction(()=>document.querySelector('iframe')?.contentDocument===null);
  // The iframe gets replaced when Surface points to the new exact pin.
  await frame.getByText('Not saved yet',{exact:true}).waitFor();
  assert.deepEqual(await inspect(),{color:'rgb(23, 100, 168)',radius:'22px'});
  assert.equal(await heading.innerText(),'A little room\nto breathe.');
  assert.ok(await image.evaluate(img=>img.complete&&img.naturalWidth>0));
  await cta.click();await frame.getByText('Saved locally',{exact:true}).waitFor();
  await page.screenshot({path:join(output,'after.png')});
  const historical=await fetch(server.origin+r0.artifact.uri.replace('index.html','assets/site.css'));
  assert.equal(historical.status,200);assert.match(await historical.text(),/#a85435/);
  assert.deepEqual(external,[]);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({mode:'synthetic_fixture_only',before:r0.pin,after:r1.pin,
    beforeStyle:{color:'rgb(168, 84, 53)',radius:'2px'},afterStyle:{color:'rgb(23, 100, 168)',radius:'22px'},
    preservedHeading:true,localButtonWorks:true,imagesLoaded:true,sandboxDeniedStorage:true,
    cspDeniedNonPreviewPath:true,externalRequests:external.length,
    historicalBytesRemain:true,screenshotOutput:process.env.MERLIN_PREVIEW_SCREENSHOTS?output:'temporary (removed)'},null,2));
}finally{await browser?.close();await server?.close();rmSync(root,{recursive:true,force:true});}
