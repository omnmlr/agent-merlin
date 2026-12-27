// Compiled staging app + actual Core AuthKit adapter behind a loopback TLS
// ingress; all provider paths mocked. A temporary NSS DB trusts only the
// synthetic CA; browser TLS checks and sandbox remain enabled. Never touches
// a live account, system trust store, public listener or external provider.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { connect } from 'node:net';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdtemp,mkdir,writeFile,readFile,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { generateKeyPair,exportJWK,SignJWT } from 'jose';
import { CoreStore,createCoreServer,createWorkOSStagingAuthenticator,workOSStagingScope } from '@merlin/server';
const temp=await mkdtemp(join(tmpdir(),'merlin-stage-browser-tls-')),home=join(temp,'home'),db=join(home,'.pki','nssdb');
const store=new CoreStore(join(temp,'state.sqlite'));let core,proxy,browser,page,corePort=0,loginLocation,loseApproval=false,lostStatus;
const sockets=new Set(),wire=[],external=[],errors=[];
try{
  await mkdir(db,{recursive:true,mode:0o700});
  const ca=join(temp,'ca.pem'),caKey=join(temp,'ca-key.pem'),crt=join(temp,'server.pem'),keyPath=join(temp,'server-key.pem'),csr=join(temp,'server.csr'),ext=join(temp,'ext.cnf');
  const run=(command,args)=>execFileSync(command,args,{stdio:'ignore'});
  run('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-sha256','-subj','/CN=Merlin synthetic browser test CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign','-keyout',caKey,'-out',ca]);
  run('openssl',['req','-newkey','rsa:2048','-nodes','-subj','/CN=127.0.0.1','-keyout',keyPath,'-out',csr]);
  await writeFile(ext,'[leaf]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n');
  run('openssl',['x509','-req','-in',csr,'-CA',ca,'-CAkey',caKey,'-CAcreateserial','-days','1','-sha256','-extfile',ext,'-extensions','leaf','-out',crt]);
  run('certutil',['-N','--empty-password','-d','sql:'+db]);
  run('certutil',['-A','-d','sql:'+db,'-n','Merlin synthetic test CA','-t','C,,','-i',ca]);
  // One private test ingress preserving the actual browser Host, Origin,
  // Cookie, Location and Set-Cookie; no rewriting or broad service routing.
  proxy=httpsServer({key:await readFile(keyPath),cert:await readFile(crt)},(req,res)=>{
    const upstream=request({host:'127.0.0.1',port:corePort,path:req.url,method:req.method,headers:req.headers},response=>{if(loseApproval&&req.method==='POST'&&/\/design\/proposals\/[a-f0-9]{64}\/approve$/.test(req.url)){loseApproval=false;lostStatus=response.statusCode;res.writeHead(response.statusCode,response.rawHeaders);res.flushHeaders();response.resume();response.once('end',()=>{res.write(' ');res.destroy();});return;}if(req.url==='/auth/login'&&response.statusCode===303)loginLocation=response.headers.location;res.writeHead(response.statusCode,response.rawHeaders);response.pipe(res);});
    upstream.on('error',()=>res.destroy());req.pipe(upstream);
  });
  proxy.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
  proxy.on('upgrade',(req,socket,head)=>{
    const upstream=connect({host:'127.0.0.1',port:corePort},()=>{
      upstream.write(req.method+' '+req.url+' HTTP/1.1\r\n'+req.rawHeaders.reduce((out,value,index)=>out+(index%2===0?value+': ':value+'\r\n'),'')+'\r\n');
      if(head.length)upstream.write(head);socket.pipe(upstream).pipe(socket);
    });upstream.on('error',()=>socket.destroy());socket.on('error',()=>upstream.destroy());socket.on('close',()=>upstream.destroy());
  });
  proxy.listen(0,'127.0.0.1');await once(proxy,'listening');
  const origin='https://127.0.0.1:'+proxy.address().port;
  const clientId='client_stage_browser',issuer='https://api.workos.com/user_management/'+clientId,organizationId='org_stage_browser',user='user_stage_browser',sid='session_stage_browser';
  const pair=await generateKeyPair('RS256'),key={...await exportJWK(pair.publicKey),kid:'synthetic-stage-key',alg:'RS256',use:'sig'};
  const now=Math.floor(Date.now()/1000),token=await new SignJWT({iss:issuer,client_id:clientId,sub:user,sid,org_id:organizationId,role:'admin',iat:now,exp:now+240}).setProtectedHeader({alg:'RS256',kid:key.kid}).sign(pair.privateKey);
  let active=true,membershipRole='admin',providerFixtureCalls=0,challenge='',exchanges=0,logoutCalls=0,mockedHostedReturnCount=0;
  const list=data=>Response.json({object:'list',data,list_metadata:{after:null,before:null}});
  const auth=createWorkOSStagingAuthenticator({clientId,apiKey:'sk_test_'+'b'.repeat(24),expectedIssuer:issuer,appOrigin:origin,organizationIds:[organizationId],roleMap:{admin:'owner',reader:'viewer'}},{
    fetch:async(input,init)=>{
      const url=new URL(String(input));assert.equal(url.origin,'https://api.workos.com');assert.equal(init?.redirect,'error');providerFixtureCalls++;
      if(url.pathname==='/sso/jwks/'+clientId)return Response.json({keys:[key]});
      if(url.pathname==='/user_management/authenticate'){
        const body=JSON.parse(init.body);assert.equal(body.code,'synthetic_stage_code');assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'),challenge);
        active=true;exchanges++;return Response.json({access_token:token,user:{id:user}});
      }
      if(url.pathname==='/user_management/sessions/revoke'){logoutCalls++;active=false;return new Response(null,{status:204});}
      if(url.pathname==='/user_management/users/'+user+'/sessions')
        return list([{object:'session',id:sid,user_id:user,organization_id:organizationId,status:active?'active':'revoked',ended_at:active?null:new Date().toISOString(),expires_at:new Date(Date.now()+600000).toISOString(),impersonator:null}]);
      if(url.pathname==='/user_management/organization_memberships')return list([{object:'organization_membership',organization_id:organizationId,user_id:user,status:'active',role:{slug:membershipRole}}]);
      throw Error('Unexpected synthetic-only provider request');
    }
  });
  const scope=workOSStagingScope(clientId,issuer,organizationId);
  const project=store.createProject('Private staging browser project',scope+':'+user,scope);
  assert(process.env.CHROMIUM_PATH,'Use a reviewed absolute Chromium path for both browsers');
  core=createCoreServer({store,auth,ownerDesign:{mode:'workos-staging-structured',chromiumPath:process.env.CHROMIUM_PATH},stagingWebDirectory:fileURLToPath(new URL('../dist-staging',import.meta.url))});
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');corePort=core.server.address().port;
  core.server.on('request',req=>wire.push({method:req.method,path:req.url}));
  browser=await chromium.launch({headless:true,chromiumSandbox:true,env:{HOME:home,PATH:process.env.PATH??'',LANG:'C.UTF-8'},...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  const context=await browser.newContext();page=await context.newPage();
  page.setDefaultTimeout(12000);page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin&&!['blob:','data:','about:'].includes(url.protocol)){external.push(url.origin);return route.abort();}
    return route.continue();
  });
  async function syntheticHostedReturn(){
    loginLocation=undefined;
    await page.evaluate(async()=>{await fetch('/auth/login',{redirect:'manual',credentials:'same-origin'});});
    assert(loginLocation,'Expected actual Core authorization redirect');
    const url=new URL(loginLocation);
    assert.equal(url.origin,'https://api.workos.com');assert.equal(url.pathname,'/user_management/authorize');
    assert.equal(url.searchParams.get('organization_id'),organizationId);assert.equal(url.searchParams.get('redirect_uri'),origin+'/auth/callback');assert.equal(url.searchParams.get('code_challenge_method'),'S256');
    challenge=url.searchParams.get('code_challenge');mockedHostedReturnCount++;
    await page.goto(origin+'/auth/callback?code=synthetic_stage_code&state='+encodeURIComponent(url.searchParams.get('state')));
  }
  await page.goto(origin+'/?fixture=1');
  await page.getByRole('link',{name:'Sign in to Merlin'}).waitFor();
  assert.equal(await page.getByRole('link',{name:'Sign in to Merlin'}).getAttribute('href'),'/auth/login');
  assert.equal(await page.getByLabel('Local bearer token').count(),0);
  assert.equal(await page.getByLabel('Merlin canvas').count(),0);
  assert.equal(wire.filter(x=>x.path==='/api/projects'||x.path.includes('/design')).length,0);assert.equal(providerFixtureCalls,0);
  // Stop at the local auth initiation; never follow any external Location.
  // This emulates only the hosted test return while preserving the actual
  // secure cookie, Core one-time state and signed mock exchange over HTTPS.
  await syntheticHostedReturn();
  try{await page.getByRole('button',{name:'Private staging browser project'}).waitFor();}catch(error){
    console.error(JSON.stringify({path:new URL(page.url()).pathname,body:(await page.locator('body').innerText()).slice(0,300),wire:wire.map(x=>({method:x.method,path:x.path.split('?')[0]})),mockedHostedReturnCount,exchanges,providerFixtureCalls,errors,cookieNames:(await context.cookies(origin)).map(c=>({name:c.name,secure:c.secure,httpOnly:c.httpOnly}))}));throw error;
  }
  await page.getByRole('button',{name:'Sign out',exact:true}).waitFor();
  assert.equal(mockedHostedReturnCount,1);assert.equal(exchanges,1);assert(providerFixtureCalls>0);
  assert.equal(await page.getByLabel('Local bearer token').count(),0);
  assert.equal(await page.evaluate(()=>document.cookie.includes('__Host-merlin-session')),false);
  const session=(await context.cookies(origin)).find(c=>c.name==='__Host-merlin-session');
  assert(session?.secure&&session.httpOnly&&session.sameSite==='Lax');
  const apiPath='/api/projects/'+project.id+'/design';
  const posts=()=>wire.filter(item=>item.method==='POST'&&item.path.startsWith(apiPath));
  const approvalPosts=()=>posts().filter(item=>item.path.endsWith('/approve'));
  const panel=page.getByRole('complementary',{name:'Owner design'});
  const document=page.getByRole('region',{name:'Actual structured document'});
  const button=document.locator('[data-owner-design-object="cta"]');
  const dims=async()=>button.evaluate(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height}));
  const shots=process.env.MERLIN_OWNER_DESIGN_SCREENSHOTS;
  async function shot(name){if(shots){await mkdir(shots,{recursive:true});await page.screenshot({path:join(shots,name+'.png')});}}
  await page.getByRole('button',{name:'Workspace options',exact:true}).click();
  await page.getByRole('button',{name:'Create structured design',exact:true}).click();
  await panel.getByLabel('Design heading').fill('Owner catalogue');
  await panel.getByLabel('Design button text').fill('Explore collection');
  await panel.getByRole('button',{name:'Create structured document'}).click();
  await button.waitFor();assert.deepEqual(await dims(),{width:148,height:44});
  assert.equal(await page.getByRole('region',{name:'Independent design result'}).count(),0);
  await page.getByRole('button',{name:'Select primary button: Explore collection'}).click();
  await panel.getByLabel('Design correction').fill('Make the button red');
  await panel.getByRole('button',{name:'Measure and propose'}).click();
  const selection=panel.getByRole('region',{name:'Measured design selection'});
  await selection.waitFor();
  assert.match(await selection.innerText(),/148 × 44 CSS px/);
  assert.equal(await panel.getByRole('button',{name:'Approve exact dimension edit'}).count(),0);
  await panel.getByRole('button',{name:'Write a new explicit correction'}).click();
  async function propose(text,expected){
    await panel.getByLabel('Design correction').fill(text);
    await panel.getByRole('button',{name:'Measure and propose'}).click();
    const approve=panel.getByRole('button',{name:'Approve exact dimension edit'});
    await approve.waitFor();
    assert.match(await selection.innerText(),expected);
    assert.equal(await approve.isEnabled(),false);
    await panel.getByLabel('I reviewed this exact dimension change and retained checks.').check();
    assert.equal(await approve.isEnabled(),true);
    return approve;
  }
  const receipt=panel.getByRole('region',{name:'Applied design receipt'});
  const evidence=panel.getByRole('region',{name:'Independent design result'});
  const approve=await propose('Set width to 180px and keep height',/width: 148px → 180px/);await shot('review');
  assert.deepEqual(await dims(),{width:148,height:44});
  await approve.click();await receipt.waitFor();
  await panel.getByRole('button',{name:'Verify current design independently'}).waitFor();
  assert.equal(await evidence.count(),0);
  await panel.getByRole('button',{name:'Verify current design independently'}).click();
  await evidence.getByRole('heading',{name:'Verified',exact:true}).waitFor();
  assert.match(await evidence.innerText(),/Observed 180/);assert.match(await evidence.innerText(),/Observed 44/);
  assert.deepEqual(await dims(),{width:180,height:44});await shot('verified-width');
  await panel.getByRole('button',{name:'Start a new explicit review'}).click();
  const approve2=await propose('Set height to 72px and keep width',/height: 44px → 72px/);
  loseApproval=true;await approve2.click();
  await panel.getByRole('button',{name:'Inspect original approval receipt'}).waitFor();
  assert.equal(lostStatus,201);assert.equal(approvalPosts().length,2);
  await panel.getByRole('button',{name:'Inspect original approval receipt'}).click();
  await receipt.waitFor();
  assert.equal(approvalPosts().length,2);
  await panel.getByRole('button',{name:'Verify current design independently'}).click();
  await evidence.getByRole('heading',{name:'Verified',exact:true}).waitFor();
  assert.match(await evidence.innerText(),/Observed 72/);assert.match(await evidence.innerText(),/Observed 180/);
  assert.deepEqual(await dims(),{width:180,height:72});await shot('verified-height');
  await panel.getByRole('button',{name:'Start a new explicit review'}).click();
  const approve3=await propose('Set width to 220px and keep height',/width: 180px → 220px/);
  membershipRole='reader';
  await approve3.click();
  await page.getByRole('complementary',{name:'Owner design'}).waitFor({state:'hidden'});
  assert.equal(approvalPosts().length,2);
  assert.equal(wire.filter(item=>item.method==='POST'&&/\/(actions|events|managed)(?:\/|$)/.test(item.path)).length,0);
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({stagingHttps:true,syntheticSignedAuth:true,ownerReview:true,unsupportedNoApproval:true,measuredWidth:180,preservedHeight:44,measuredHeight:72,preservedWidth:180,lostApprovalReadOnly:true,approvalPosts:2,currentRoleDenial:true,providerNetworkCalls:0,externalBrowserRequests:0,nonDesignMutations:0}));
}catch(error){
  if(page)console.error(JSON.stringify({body:(await page.locator('body').innerText()).slice(0,4500),wire:wire.map(x=>({method:x.method,path:x.path.split('?')[0]})),lostStatus,errors}));
  throw error;
}finally{
  await browser?.close();for(const socket of sockets)socket.destroy();if(proxy?.listening)await new Promise(r=>proxy.close(r));
  await core?.stop();store.close();await rm(temp,{recursive:true,force:true});
}
