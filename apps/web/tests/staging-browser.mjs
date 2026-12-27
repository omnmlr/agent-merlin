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
const store=new CoreStore(':memory:');let core,proxy,browser,corePort=0,loginLocation;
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
    const upstream=request({host:'127.0.0.1',port:corePort,path:req.url,method:req.method,headers:req.headers},response=>{if(req.url==='/auth/login'&&response.statusCode===303)loginLocation=response.headers.location;res.writeHead(response.statusCode,response.rawHeaders);response.pipe(res);});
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
  let active=true,providerFixtureCalls=0,challenge='',exchanges=0,logoutCalls=0,mockedHostedReturnCount=0;
  const list=data=>Response.json({object:'list',data,list_metadata:{after:null,before:null}});
  const auth=createWorkOSStagingAuthenticator({clientId,apiKey:'sk_test_'+'b'.repeat(24),expectedIssuer:issuer,appOrigin:origin,organizationIds:[organizationId],roleMap:{admin:'owner'}},{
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
      if(url.pathname==='/user_management/organization_memberships')return list([{object:'organization_membership',organization_id:organizationId,user_id:user,status:'active',role:{slug:'admin'}}]);
      throw Error('Unexpected synthetic-only provider request');
    }
  });
  const scope=workOSStagingScope(clientId,issuer,organizationId);
  store.createProject('Private staging browser project',scope+':'+user,scope);
  core=createCoreServer({store,auth,stagingWebDirectory:fileURLToPath(new URL('../dist-staging',import.meta.url))});
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');corePort=core.server.address().port;
  core.server.on('request',req=>wire.push({method:req.method,path:req.url}));
  browser=await chromium.launch({headless:true,chromiumSandbox:true,env:{HOME:home,PATH:process.env.PATH??'',LANG:'C.UTF-8'},...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  const context=await browser.newContext(),page=await context.newPage();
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
  assert.equal(wire.filter(x=>x.path==='/api/projects').length,0);assert.equal(providerFixtureCalls,0);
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
  const posted=await page.evaluate(async()=>{const r=await fetch('/api/projects',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({title:'Synthetic TLS owner project'})});return r.status;});
  assert.equal(posted,201);
  active=false;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await page.getByRole('link',{name:'Sign in to Merlin'}).waitFor();
  assert.equal(await page.getByLabel('Merlin canvas').count(),0);
  // Stop at the local auth initiation; never follow any external Location.
  // This emulates only the hosted test return while preserving the actual
  // secure cookie, Core one-time state and signed mock exchange over HTTPS.
  await syntheticHostedReturn();
  await page.getByRole('button',{name:'Sign out',exact:true}).waitFor();
  await page.getByRole('button',{name:'Sign out',exact:true}).click();
  await page.getByRole('link',{name:'Sign in to Merlin'}).waitFor();
  assert.equal(logoutCalls,1);assert(!(await context.cookies(origin)).some(c=>c.name==='__Host-merlin-session'));
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({stagingBuild:true,signedOutNoFallback:true,syntheticBrowserPkceCookie:true,privateProjectRead:true,exactHttpsOwnerMutation:true,revocationUnmounted:true,logoutRevoked:true,providerNetworkCalls:0,externalBrowserRequests:0,localTestTlsQualified:true,remoteTlsIngressQualified:false}));
}finally{
  await browser?.close();for(const socket of sockets)socket.destroy();if(proxy?.listening)await new Promise(r=>proxy.close(r));
  await core?.stop();store.close();await rm(temp,{recursive:true,force:true});
}
