/** Local-only actual browser switch qualification, existing OpenChess plus benign second sample. */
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
 const core=createCoreServer({store,auth,projectPreviews:approvals,stagingWebDirectory:fileURLToPath(new URL('../dist-owner-review',import.meta.url))});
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
  const page=await context.newPage(),external=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));await context.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin===origin||['data:','blob:','about:'].includes(u.protocol))return r.continue();external.push(u.origin);return r.abort();});
  await page.goto(origin);await page.getByLabel('One-time review code').fill(code);await page.getByRole('button',{name:'Open Merlin'}).click();await page.getByRole('button',{name:'Open project',exact:true}).waitFor({timeout:15_000});
  async function choose(name){await page.locator('.project-button').click();await page.getByText('Approved projects',{exact:true}).waitFor();assert.equal(await page.getByRole('menuitem',{name:'New workspace'}).count(),0);await page.getByRole('menuitem',{name,exact:true}).click();await page.getByRole('button',{name:'Open project',exact:true}).waitFor();}
  await choose('OpenChess');await page.getByRole('button',{name:'Open project',exact:true}).click();
  const iframe=page.locator('iframe[title="Owned project preview"]'),frame=page.frameLocator('iframe[title="Owned project preview"]');
  await frame.getByRole('heading',{name:'Learn by doing.'}).waitFor();assert.equal(await frame.locator('.square').count(),64);
  const oldUri=await iframe.getAttribute('src');
  await choose('Local sample: Portfolio');assert.equal(await iframe.count(),0);assert.equal(await page.evaluate(async uri=>(await fetch(uri)).status,oldUri),403);
  await page.getByRole('button',{name:'Open project',exact:true}).click();await frame.getByRole('heading',{name:'Local sample: Portfolio'}).waitFor();
  await frame.getByRole('button',{name:'Open gallery'}).click();await frame.getByText('Gallery opened').waitFor();const sampleUri=await iframe.getAttribute('src');assert.notEqual(sampleUri,oldUri);
  await choose('OpenChess');assert.equal(await page.evaluate(async uri=>(await fetch(uri)).status,sampleUri),403);
  await page.getByRole('button',{name:'Open project',exact:true}).click();await frame.getByRole('heading',{name:'Learn by doing.'}).waitFor();assert.equal(await frame.locator('.square').count(),64);
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log('PASS '+(mobile?'mobile':'desktop')+' actual hosted private picker: exact original OpenChess -> independently approved benign sample -> OpenChess; each previous preview revoked, zero external traffic');
 }finally{await context?.close();await core.stop();store.close();if(proxy){proxy.closeAllConnections();await new Promise(r=>proxy.close(r));}await rm(root,{recursive:true,force:true});}
}}finally{await browser.close();}
