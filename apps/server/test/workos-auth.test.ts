import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import type { IncomingMessage,ServerResponse } from 'node:http';
import { createServer as httpsServer,request as httpsRequest } from 'node:https';
import { createHash,randomUUID } from 'node:crypto';
import { spawn,execFileSync } from 'node:child_process';
import { mkdtemp,rm,mkdir,readFile,writeFile,symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { generateKeyPair,exportJWK,SignJWT,jwtVerify,decodeJwt } from 'jose';
import type { JWTPayload } from 'jose';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { createWorkOSStagingAuthenticator } from '../src/workos-auth.ts';
import { createCoreServer } from '../src/server.ts';
import { CoreStore } from '../src/store.ts';
import { fingerprint,jsonObject } from '../src/validation.ts';
import { createLocalPreviewReadHost } from '../experiments/local-preview-read-host.ts';

const appOrigin='https://merlin-staging.example.invalid';
const clientId='client_merlin_mock';
const issuer='https://api.workos.com/user_management/'+clientId;
const apiKey='sk_test_'+'x'.repeat(24); // deliberately unusable synthetic credential
const orgA='org_alpha',orgB='org_beta',userA='user_alpha',userB='user_beta';
const cfg={clientId,apiKey,expectedIssuer:issuer,appOrigin,organizationIds:[orgA,orgB],
  roleMap:{'merlin-owner':'owner','merlin-editor':'collaborator','merlin-reader':'viewer'} as const};
const keyPair=await generateKeyPair('RS256');
const wrongKey=await generateKeyPair('RS256');
const jwk={...await exportJWK(keyPair.publicKey),kid:'mock-key',alg:'RS256',use:'sig'};
type Identity={user:string;org:string;sid:string;role:string;status:string;impersonator?:boolean};
type KnownResponse={status:number;data:any};
const sessionName='__Host-merlin-session',flowName='__Host-merlin-login';
const cookieFor=(token:string)=>sessionName+'='+token;
const responseList=(data:unknown[],after:string|null=null)=>Response.json({object:'list',data,list_metadata:{before:null,after}});
const hashed=(value:string)=>createHash('sha256').update(value).digest('base64url');
const getCookie=(r:Response,name:string)=>r.headers.getSetCookie().find(v=>v.startsWith(name+'='))?.split(';')[0]??'';

async function openFixture(dbPath=':memory:',stagingWebDirectory?:string,designChromium?:string){
  let time=Date.parse('2026-12-27T06:00:00.000Z');
  const seconds=()=>Math.floor(time/1000);
  const alpha:Identity={user:userA,org:orgA,sid:'session_alpha_a',role:'merlin-owner',status:'active'};
  const beta:Identity={user:userA,org:orgB,sid:'session_alpha_b',role:'merlin-owner',status:'active'};
  const editor:Identity={user:userB,org:orgA,sid:'session_beta_a',role:'merlin-editor',status:'active'};
  const identities=[alpha,beta,editor];
  let exchangeToken:string|undefined;
  let exchangeIdentity=alpha;
  let expectedChallenge:string|undefined;
  let outage=false,brokenList=false,exchanges=0,providerChecks=0,jwksRequests=0,revokes=0;
  let onMembership:(()=>void)|undefined;
  async function mint(identity:Identity,overrides:Partial<JWTPayload>&Record<string,unknown>={},badSignature=false){
    const payload:JWTPayload={iss:issuer,client_id:clientId,sub:identity.user,sid:identity.sid,org_id:identity.org,role:identity.role,iat:seconds(),exp:seconds()+240,...overrides};
    return new SignJWT(payload).setProtectedHeader({alg:'RS256',kid:'mock-key'}).sign(badSignature?wrongKey.privateKey:keyPair.privateKey);
  }
  const providerFetch:typeof fetch=async(input,init)=>{
    // All real-provider endpoints are mocked here, not contacted. Assert exact
    // origin, no redirects, and that credentials never travel to JWKS.
    const url=new URL(typeof input==='string'||input instanceof URL?input:input.url);
    assert.equal(url.origin,'https://api.workos.com');assert.equal(init?.redirect,'error');
    if(url.pathname==='/sso/jwks/'+clientId){jwksRequests++;assert.equal(new Headers(init?.headers).get('authorization'),null);return Response.json({keys:[jwk]});}
    assert.equal(new Headers(init?.headers).get('authorization'),'Bearer '+apiKey);
    if(outage)return Response.json({error:'synthetic failure'},{status:503});
    if(url.pathname==='/user_management/authenticate'){
      exchanges++;assert.equal(init?.method,'POST');
      const raw=JSON.parse(String(init?.body));
      assert.equal(raw.grant_type,'authorization_code');assert.equal(raw.client_id,clientId);assert.equal(raw.client_secret,apiKey);
      assert.equal(raw.code,'synthetic_code');assert.equal(hashed(raw.code_verifier),expectedChallenge);
      const token=exchangeToken??await mint(exchangeIdentity);
      return Response.json({access_token:token,refresh_token:'not-stored-synthetic',user:{id:exchangeIdentity.user,email:'synthetic@example.invalid'}});
    }
    if(url.pathname==='/user_management/sessions/revoke'){
      revokes++;const raw=JSON.parse(String(init?.body));const known=identities.find(x=>x.sid===raw.session_id);
      if(!known)return Response.json({}, {status:404});
      known.status='revoked';return new Response(null,{status:204});
    }
    providerChecks++;
    if(brokenList)return Response.json({unexpected:true});
    const sessionMatch=/^\/user_management\/users\/([^/]+)\/sessions$/.exec(url.pathname);
    if(sessionMatch){
      const rows=identities.filter(x=>x.user===sessionMatch[1]).map(x=>({object:'session',id:x.sid,user_id:x.user,organization_id:x.org,status:x.status,ended_at:x.status==='active'?null:new Date(time).toISOString(),expires_at:new Date(time+3600_000).toISOString(),impersonator:x.impersonator?{reason:'synthetic'}:null}));
      return responseList(rows);
    }
    if(url.pathname==='/user_management/organization_memberships'){
      onMembership?.();
      const rows=identities.filter(x=>x.user===url.searchParams.get('user_id')&&x.org===url.searchParams.get('organization_id')).map(x=>({object:'organization_membership',organization_id:x.org,user_id:x.user,status:x.status==='inactive'?'inactive':'active',role:{slug:x.role}}));
      return responseList(rows);
    }
    throw new Error('Unexpected mock API endpoint');
  };
  const auth=createWorkOSStagingAuthenticator(cfg,{fetch:providerFetch,now:()=>new Date(time)});
  const store=new CoreStore(dbPath);
  const core=createCoreServer({store,auth,stagingWebDirectory,...(designChromium?{ownerDesign:{mode:'workos-staging-structured' as const,chromiumPath:designChromium}}:{})});
  core.server.listen(0,'127.0.0.1');await once(core.server,'listening');
  const address=core.server.address();assert(address&&typeof address==='object');
  const port=address.port;const base='http://127.0.0.1:'+port;
  async function raw(path:string,options:RequestInit={}):Promise<Response>{
    const headers=new Headers(options.headers);
    if(!stagingWebDirectory)return fetch(base+path,{...options,headers,redirect:'manual',signal:options.signal??AbortSignal.timeout(5000)});
    // The real localhost HTTP test emulates the expected Host header from a
    // trusted TLS ingress. Undici fetch intentionally substitutes its own
    // URL host; the raw local HTTP client preserves the observed exact one.
    if(!headers.has('host'))headers.set('host',new URL(appOrigin).host);
    const method=options.method??'GET',body=options.body;
    if(body!==undefined&&body!==null&&typeof body!=='string')throw Error('Test uses only string bodies');
    if(typeof body==='string')headers.set('content-length',String(Buffer.byteLength(body)));
    return await new Promise<Response>((resolve,reject)=>{
      const request=httpRequest({hostname:'127.0.0.1',port,path,method,headers:Object.fromEntries(headers),signal:options.signal??AbortSignal.timeout(5000)},response=>{
        const chunks:Buffer[]=[];response.on('data',chunk=>chunks.push(chunk));response.once('error',reject);
        response.once('end',()=>{
          const h=new Headers();
          for(let i=0;i<response.rawHeaders.length;i+=2)h.append(response.rawHeaders[i]!,response.rawHeaders[i+1]!);
          const status=response.statusCode??500,bytes=Buffer.concat(chunks);
          resolve(new Response(method==='HEAD'||[204,205,304].includes(status)?null:new Uint8Array(bytes),{status,headers:h}));
        });
      });
      request.once('error',reject);request.end(body??undefined);
    });
  }
  async function req(path:string,cookie:string|null,body?:unknown,headers:Record<string,string>={}):Promise<KnownResponse>{
    const method=body===undefined?'GET':'POST';
    const response=await raw(path,{method,headers:{...(cookie?{cookie}:{}),...(body===undefined?{}:{origin:appOrigin,'content-type':'application/json'}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,data:await response.json()};
  }
  async function startLogin(org=orgA,transport=raw){
    const r=await transport('/auth/login?organizationId='+org);
    assert.equal(r.status,303);const url=new URL(r.headers.get('location')!);assert.equal(url.origin,'https://api.workos.com');
    assert.equal(url.pathname,'/user_management/authorize');assert.equal(url.searchParams.get('provider'),'authkit');
    assert.equal(url.searchParams.get('redirect_uri'),appOrigin+'/auth/callback');assert.equal(url.searchParams.get('organization_id'),org);
    assert.equal(url.searchParams.get('code_challenge_method'),'S256');
    expectedChallenge=url.searchParams.get('code_challenge')!;
    const flow=getCookie(r,flowName);assert(flow);
    assert.match(r.headers.getSetCookie()[0]!,/; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=300$/);
    return {r,flow,state:url.searchParams.get('state')!};
  }
  const callback=(flow:string,state:string,transport=raw)=>transport('/auth/callback?code=synthetic_code&state='+encodeURIComponent(state),{headers:{cookie:flow}});
  async function login(identity:Identity=alpha,transport=raw){
    exchangeIdentity=identity;const f=await startLogin(identity.org,transport);
    const r=await callback(f.flow,f.state,transport);assert.equal(r.status,303);assert.equal(r.headers.get('location'),appOrigin+'/');
    const c=getCookie(r,sessionName);assert(c);
    return c;
  }
  const principal=async(c:string)=>{const r=await req('/api/whoami',c);assert.equal(r.status,200);return r.data.principal;};
  const project=async(c:string,title='Synthetic tenant project')=>{const r=await req('/api/projects',c,{title});assert.equal(r.status,201);return r.data.project.id as string;};
  const close=async()=>{await core.stop();store.close();};
  return {auth,store,core,base,alpha,beta,editor,mint,raw,req,startLogin,callback,login,principal,project,close,
    now:()=>new Date(time),setClock:(delta:number)=>{time+=delta;},setOutage:(v:boolean)=>{outage=v;},setBrokenList:(v:boolean)=>{brokenList=v;},
    setExchangeToken:(v:string|undefined)=>{exchangeToken=v;},setExchangeIdentity:(v:Identity)=>{exchangeIdentity=v;},
    setMembershipHook:(hook:(()=>void)|undefined)=>{onMembership=hook;},
    counts:()=>({exchanges,providerChecks,jwksRequests,revokes})};
}
const projectPath=(id:string,suffix='')=>'/api/projects/'+id+suffix;

test('AuthKit one-time PKCE/state exchange establishes only a short Secure HttpOnly cookie; identity is immutable ID',async()=>{
  const x=await openFixture();
  try{
    const empty=await x.req('/api/whoami',null);assert.equal(empty.status,401);
    const f=await x.startLogin();
    const mismatched=await x.callback(f.flow,'z'.repeat(43));assert.equal(mismatched.status,400);assert.equal(x.counts().exchanges,0);
    const cookieMismatch=await x.callback(flowName+'='+'a'.repeat(43),f.state);assert.equal(cookieMismatch.status,400);assert.equal(x.counts().exchanges,0);
    const races=await Promise.all([x.callback(f.flow,f.state),x.callback(f.flow,f.state)]);
    assert.deepEqual(races.map(r=>r.status).sort(),[303,400]);assert.equal(x.counts().exchanges,1);
    const good=races.find(r=>r.status===303)!;
    assert.equal(good.headers.get('location'),appOrigin+'/');
    const secure=good.headers.getSetCookie().find(v=>v.startsWith(sessionName+'='))!;
    assert.match(secure,/; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=240$/);
    assert(!good.headers.getSetCookie().join(' ').includes('not-stored-synthetic'));
    const principal=await x.principal(getCookie(good,sessionName));
    assert.equal(principal.roleCeiling,'owner');assert.equal(principal.canCreateProject,true);
    assert(principal.id.endsWith(':'+orgA+':'+userA));assert(principal.authScope.endsWith(':'+orgA));assert(!JSON.stringify(principal).includes('email'));
    assert.equal((await x.callback(f.flow,f.state)).status,400);
    assert.equal(x.counts().exchanges,1);
  }finally{await x.close();}
});

test('AuthKit login rejects expired state, unknown organization, duplicate state, and open redirect; wrong-org callback denied',async()=>{
  const x=await openFixture();
  try{
    for(const path of ['/auth/login?returnTo=https://attacker.invalid','/auth/login?organizationId=org_unknown','/auth/login?organizationId='+orgA+'&organizationId='+orgB])assert.equal((await x.raw(path)).status,400);
    const f=await x.startLogin();
    assert.equal((await x.raw('/auth/callback?state='+f.state+'&state='+f.state+'&code=synthetic_code',{headers:{cookie:f.flow}})).status,400);
    x.setClock(301000);assert.equal((await x.callback(f.flow,f.state)).status,400);assert.equal(x.counts().exchanges,0);
    const other=await x.startLogin(orgA);x.setExchangeIdentity(x.beta);
    const mismatch=await x.callback(other.flow,other.state);assert.equal(mismatch.status,401);assert.equal(getCookie(mismatch,sessionName),'');
    assert.equal((await x.callback(other.flow,other.state)).status,400);
    assert.equal(x.counts().exchanges,1);
  }finally{await x.close();}
});

test('JOSE rejects invalid signature, stale/future/overlong token, wrong issuer/client/audience, missing or unknown claims',async()=>{
  const x=await openFixture();
  try{
    const now=Date.parse('2026-12-27T06:00:00.000Z')/1000;
    const cases=[
      await x.mint(x.alpha,{},true),
      await x.mint(x.alpha,{exp:now-1,iat:now-200}),
      await x.mint(x.alpha,{iat:now+1,exp:now+240}),
      await x.mint(x.alpha,{exp:now+301}),
      await x.mint(x.alpha,{iss:'https://attacker.invalid'}),
      await x.mint(x.alpha,{client_id:'client_other'}),
      await x.mint(x.alpha,{aud:'unexpected'}),
      await x.mint(x.alpha,{role:'unknown-role'}),
      await x.mint(x.alpha,{org_id:'org_unknown'}),
      await x.mint(x.alpha,{sub:'user@example.invalid'}),
      await x.mint(x.alpha,{sid:undefined}),
      await x.mint(x.alpha,{impersonator:{id:'user_impersonator'}}),
      await x.mint(x.alpha,{act:{sub:'user_impersonator'}}),
      await new SignJWT({sub:userA,iss:issuer,exp:now+240}).setProtectedHeader({alg:'HS256',kid:'mock-key'}).sign(new Uint8Array(32)),
    ];
    const initial=x.counts().providerChecks;
    for(const token of cases)assert.equal((await x.req('/api/whoami',cookieFor(token))).status,401);
    assert.equal(x.counts().providerChecks,initial);
    const valid=await x.mint(x.alpha);
    assert.equal((await x.req('/api/whoami',cookieFor(await x.mint(x.alpha,{sid:x.beta.sid})))).status,401);
    assert.equal((await x.req('/api/whoami',cookieFor(await x.mint(x.alpha,{sid:'session_unknown'})))).status,401);
    assert.equal((await x.req('/api/whoami',cookieFor(valid))).status,200);
    assert.equal((await x.req('/api/whoami',cookieFor(valid)+'; '+cookieFor(valid))).status,401);
    assert.equal((await x.req('/api/whoami',null,undefined,{authorization:'Bearer '+valid})).status,401);
    x.setClock(241000);assert.equal((await x.req('/api/whoami',cookieFor(valid))).status,401);
  }finally{await x.close();}
});

test('Verified tenant scope and local project membership both required; no email identity or cross-organization grants',async()=>{
  const x=await openFixture();
  try{
    const a=await x.login(x.alpha),b=await x.login(x.beta),editor=await x.login(x.editor);
    const pa=await x.principal(a),pb=await x.principal(b),pe=await x.principal(editor);
    assert.notEqual(pa.id,pb.id);assert.notEqual(pa.authScope,pb.authScope);
    const p1=await x.project(a),p2=await x.project(b);
    assert.equal(x.store.projectScope(p1),pa.authScope);
    assert.deepEqual((await x.req('/api/projects',a)).data.projects.map((p:any)=>p.id),[p1]);
    assert.deepEqual((await x.req('/api/projects',b)).data.projects.map((p:any)=>p.id),[p2]);
    assert.equal((await x.req(projectPath(p1),b)).status,404);
    assert.equal((await x.req(projectPath(p1),editor)).status,404);
    assert.equal((await x.req(projectPath(p1,'/members'),a,{subjectId:pb.id,role:'viewer'})).status,403);
    assert.equal((await x.req(projectPath(p1,'/members'),a,{subjectId:'someone@example.invalid',role:'viewer'})).status,400);
    assert.equal((await x.req(projectPath(p1,'/members'),a,{subjectId:pa.authScope+':user_unknown',role:'viewer'})).status,403);
    assert.equal((await x.req(projectPath(p1,'/members'),a,{subjectId:pe.id,role:'collaborator'})).status,200);
    assert.equal((await x.req(projectPath(p1),editor)).data.role,'collaborator');
    assert.equal((await x.req(projectPath(p1,'/agents'),editor)).status,403);
    assert.equal((await x.req('/api/projects',editor,{title:'Denied'})).status,403);
    // Deliberately seed trusted local test ACL to simulate an accidental grant
    // from legacy data; HTTP tenant boundary must still reject it.
    x.store.setMember(p1,pa.id,pb.id,'collaborator');
    assert.equal((await x.req(projectPath(p1),b)).status,404);
    assert.deepEqual((await x.req('/api/projects',b)).data.projects.map((p:any)=>p.id),[p2]);
    const legacy=x.store.createProject('Legacy fixture',pa.id);
    assert.equal((await x.req(projectPath(legacy.id),a)).status,404);
    assert.equal((await x.req(projectPath(p1,'/fixture/bootstrap'),a,{})).status,404);
  }finally{await x.close();}
});

test('Every request checks active WorkOS session and current primary role; role ceiling protects existing owner and managed endpoints',async()=>{
  const x=await openFixture();
  try{
    const a=await x.login(x.alpha);const p=await x.project(a);
    const base=projectPath(p);
    assert.equal((await x.req(base+'/agents',a)).status,200);
    assert.equal((await x.req(base+'/agents',a,{requestId:'123',workerId:'anything'})).status,503); // disabled, not invoked
    x.alpha.role='merlin-reader';
    assert.equal((await x.principal(a)).roleCeiling,'viewer');
    assert.equal((await x.req(base,a)).data.role,'viewer');assert.equal((await x.req('/api/projects',a)).data.projects[0].role,'viewer');
    for(const endpoint of ['/agents','/members'])assert.equal((await x.req(base+endpoint,a)).status,403);
    assert.equal((await x.req(base+'/agents',a,{requestId:'123',workerId:'anything'})).status,403);
    assert.equal((await x.req(base+'/events',a,{type:'user.direction',payload:{text:'Denied'}})).status,403);
    assert.equal((await x.req('/api/projects',a,{title:'Denied'})).status,403);
    // A newly elevated current role cannot exceed old signed token ceiling.
    const oldReader=await x.mint(x.alpha);x.alpha.role='merlin-owner';
    assert.equal((await x.principal(cookieFor(oldReader))).roleCeiling,'viewer');
    x.alpha.status='revoked';assert.equal((await x.req(base,a)).status,401);
    x.alpha.status='inactive';assert.equal((await x.req(base,a)).status,401);
    x.alpha.status='active';x.alpha.impersonator=true;assert.equal((await x.req(base,a)).status,401);
    x.alpha.impersonator=false;x.alpha.role='unmapped';assert.equal((await x.req(base,a)).status,401);
    x.alpha.role='merlin-owner';x.setOutage(true);assert.equal((await x.req(base,a)).status,503);
    x.setOutage(false);x.setBrokenList(true);assert.equal((await x.req(base,a)).status,503);
  }finally{await x.close();}
});

test('Cookie mutation and logout require exact origin; revocation is checked after logout',async()=>{
  const x=await openFixture();
  try{
    const a=await x.login();
    const postHeaders={cookie:a,'content-type':'application/json'};
    for(const h of [{},{origin:'https://attacker.invalid'},{origin:'null'},{origin:appOrigin,'sec-fetch-site':'cross-site'}] as Record<string,string>[]){
      const r=await x.raw('/api/projects',{method:'POST',headers:{...postHeaders,...h},body:JSON.stringify({title:'Denied'})});
      assert.equal(r.status,403);
    }
    const p=await x.project(a);
    assert.equal((await x.raw('/auth/logout',{method:'POST',headers:{cookie:a}})).status,403);
    assert.equal((await x.raw('/auth/logout',{method:'POST',headers:{cookie:a,origin:'https://attacker.invalid'}})).status,403);
    assert.equal(x.counts().revokes,0);
    assert.equal((await x.raw('/auth/logout',{method:'GET',headers:{cookie:a}})).status,404);
    const r=await x.raw('/auth/logout',{method:'POST',headers:{cookie:a,origin:appOrigin,'sec-fetch-site':'same-origin'}});
    assert.equal(r.status,303);assert.equal(r.headers.get('location'),appOrigin+'/');
    assert.match(r.headers.getSetCookie()[0]!,/^__Host-merlin-session=; .*Max-Age=0$/);
    assert.equal(x.counts().revokes,1);assert.equal((await x.req(projectPath(p),a)).status,401);
    // When provider-side revocation cannot be confirmed, clear the local
    // browser cookie but explicitly report failure instead of pretending that
    // a stolen copy of the provider token is invalid.
    x.alpha.status='active';const again=await x.login();x.setOutage(true);
    const failed=await x.raw('/auth/logout',{method:'POST',headers:{cookie:again,origin:appOrigin}});
    assert.equal(failed.status,503);assert.match(failed.headers.getSetCookie()[0]!,/^__Host-merlin-session=; .*Max-Age=0$/);
    assert.equal(x.counts().revokes,1);
  }finally{await x.close();}
});

test('WS and SSE require scoped session and recheck provider before delivering post-revocation events',async()=>{
  const x=await openFixture();
  try{
    const a=await x.login(),p=await x.project(a),b=await x.login(x.beta);
    const wsUrl=x.base.replace('http:','ws:')+'/api/live?projectId='+p+'&after=1';
    const denied=(cookie:string,origin?:string)=>new Promise<number>((resolve,reject)=>{
      const ws=new WebSocket(wsUrl,['merlin.v0'],{headers:{cookie,...(origin?{origin}:{})}});
      const timeout=setTimeout(()=>{ws.terminate();reject(new Error('Unexpected websocket auth result'));},1500);timeout.unref();
      ws.once('unexpected-response',(_req,res)=>{clearTimeout(timeout);res.resume();ws.terminate();resolve(res.statusCode??0);});
      ws.once('error',()=>{});ws.once('open',()=>{clearTimeout(timeout);ws.terminate();reject(new Error('Unexpected websocket admission'));});
    });
    assert.equal(await denied(b,appOrigin),404);assert.equal(await denied(a),403);
    assert.equal(await denied(a,'https://attacker.invalid'),403);
    const ws=new WebSocket(wsUrl,['merlin.v0'],{headers:{cookie:a,origin:appOrigin}});
    const messages:string[]=[];ws.on('message',data=>messages.push(String(data)));
    await once(ws,'open');
    const sse=await x.raw(projectPath(p,'/stream?after=1'),{headers:{cookie:a},signal:AbortSignal.timeout(5000)});
    assert.equal(sse.status,200);assert(sse.body);const reader=sse.body.getReader();
    assert(Buffer.from((await reader.read()).value!).toString().includes('merlin-live-v0'));
    // Deliver a real committed event while authorized, then revoke.
    const first=x.store.appendInternalEvent(p,'system','test.authorized',{value:'first'});
    const wsEvent=await new Promise<any>((resolve,reject)=>{const timeout=setTimeout(()=>reject(new Error('WS data timeout')),2000);ws.once('message',data=>{clearTimeout(timeout);resolve(JSON.parse(String(data)));});});
    assert.equal(wsEvent.id,first.id);
    const chunk=await reader.read();assert(Buffer.from(chunk.value!).toString().includes(first.id));
    x.alpha.status='revoked';const closed=once(ws,'close');
    const second=x.store.appendInternalEvent(p,'system','test.revoked',{value:'denied'});
    await closed;assert(!messages.some(m=>m.includes(second.id)));
    const end=await reader.read();assert.equal(end.done,true);reader.releaseLock();
    assert.equal((await x.req(projectPath(p,'/events'),a)).status,401);
  }finally{await x.close();}
});

test('Schema v2 migration retains legacy projects unscoped and persists exact WorkOS tenant scope',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'merlin-workos-migration-'));const dbPath=join(dir,'state.sqlite');
  try{
    const db=new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE projects(id TEXT PRIMARY KEY,title TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0,latest_seq INTEGER NOT NULL DEFAULT 0);
     CREATE TABLE memberships(project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,subject_id TEXT NOT NULL,role TEXT NOT NULL,PRIMARY KEY(project_id,subject_id));
     INSERT INTO projects(id,title) VALUES('old-project','Old fixture');
     INSERT INTO memberships VALUES('old-project','old-user','owner'); PRAGMA user_version=2;`);db.close();
    const x=await openFixture(dbPath);let pid:string;let who:any;
    try{
      assert.equal(x.store.projectScope('old-project'),null);
      const c=await x.login();who=await x.principal(c);pid=await x.project(c);
      assert.equal(x.store.projectScope(pid),who.authScope);assert.equal(x.store.listProjects('old-user').length,1);
    }finally{await x.close();}
    const reopened=new CoreStore(dbPath);
    try{assert.equal(reopened.projectScope(pid!),who.authScope);assert.equal(reopened.projectScope('old-project'),null);assert.deepEqual(reopened.listProjects(who.id,who.authScope).map(row=>row.id),[pid!]);}finally{reopened.close();}
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('Staging configuration rejects real-production credentials, non-HTTPS/cross-origin setup, ambiguous role mappings',()=>{
  assert.throws(()=>createWorkOSStagingAuthenticator({...cfg,apiKey:'sk_live_'+'x'.repeat(24)}),/staging client/);
  assert.throws(()=>createWorkOSStagingAuthenticator({...cfg,appOrigin:'http://example.invalid'}),/HTTPS/);
  assert.throws(()=>createWorkOSStagingAuthenticator({...cfg,successPath:'//attacker.invalid'}),/safe app path/);
  assert.throws(()=>createWorkOSStagingAuthenticator({...cfg,organizationIds:[]}),/organization IDs/);
  assert.throws(()=>createWorkOSStagingAuthenticator({...cfg,roleMap:{untrusted:'superuser' as 'owner'}}),/role ceilings/);
  const store=new CoreStore(':memory:');try{assert.throws(()=>createCoreServer({store,auth:createWorkOSStagingAuthenticator(cfg),allowedOrigins:[appOrigin,'https://another.invalid']}),/same origin/);}finally{store.close();}
});

test('Actual Core CLI boots with explicit WorkOS staging configuration, no live calls and managed mode disabled',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'merlin-workos-cli-'));
  const child=spawn(process.execPath,['--experimental-strip-types',new URL('../src/index.ts',import.meta.url).pathname],{
    env:{...process.env,MERLIN_AUTH_MODE:'workos-staging',MERLIN_HOST:'127.0.0.1',MERLIN_PORT:'0',MERLIN_DB_PATH:join(dir,'staging.sqlite'),MERLIN_WORKOS_CLIENT_ID:clientId,MERLIN_WORKOS_API_KEY:apiKey,MERLIN_WORKOS_EXPECTED_ISSUER:issuer,MERLIN_WORKOS_APP_ORIGIN:appOrigin,MERLIN_WORKOS_ORGANIZATION_IDS:orgA,MERLIN_WORKOS_ROLE_MAP:JSON.stringify(cfg.roleMap),MERLIN_WORKOS_SUCCESS_PATH:'/',MERLIN_ALLOWED_ORIGINS:appOrigin,MERLIN_MANAGED_AGENT_MODE:'disabled',MERLIN_OWNER_TOKEN:undefined,MERLIN_COLLABORATOR_TOKEN:undefined,MERLIN_VIEWER_TOKEN:undefined},stdio:['ignore','pipe','pipe'],
  });
  const done=once(child,'exit');let out='';child.stdout!.on('data',c=>{out+=String(c);});
  try{
    const end=Date.now()+3500;while(!out.match(/listening on [^:]+:(\d+)/)&&Date.now()<end){if(child.exitCode!==null)break;await new Promise(r=>setTimeout(r,20));}
    const port=out.match(/listening on [^:]+:(\d+)/)?.[1];assert(port,'CLI did not start');
    const health=await fetch('http://127.0.0.1:'+port+'/health');
    assert.deepEqual(await health.json(),{ok:true,authMode:'external',authProvider:'workos-authkit-staging',fixture:false,managedAgentMode:'disabled'});
    assert.equal((await fetch('http://127.0.0.1:'+port+'/api/whoami')).status,401);
  }finally{if(child.exitCode===null)child.kill('SIGTERM');await done;await rm(dir,{recursive:true,force:true});}
});


async function stagingBuild(directory:string,mode='workos-staging'){
  await mkdir(join(directory,'assets'));
  const files={
    'index.html':'<!doctype html><meta name="merlin-build" content="workos-staging"><div id="root"></div><script type="module" src="/assets/app.js"></script>',
    'assets/app.js':'document.title="Synthetic stage";',
    'assets/app.css':'body{color:#000}',
  };
  const entries=await Promise.all(Object.entries(files).map(async([path,content])=>{
    await writeFile(join(directory,path),content);
    return {path,size:Buffer.byteLength(content),sha256:createHash('sha256').update(content).digest('hex')};
  }));
  await writeFile(join(directory,'staging-manifest.json'),JSON.stringify({version:1,mode,files:entries}));
  return files;
}
test('private staging static entrypoint preserves exact same-origin WorkOS mock auth and tenant authority, never serves a caller path',async()=>{
  const root=await mkdtemp(join(tmpdir(),'merlin-staging-static-'));let x:Awaited<ReturnType<typeof openFixture>>|undefined;
  try{
    const files=await stagingBuild(root);
    x=await openFixture(':memory:',root);
    const counts=x.counts();
    const page=await x.raw('/?fixture=1');
    assert.equal(page.status,200);assert.equal(await page.text(),files['index.html']);
    assert.equal(page.headers.get('cache-control'),'no-store');
    assert.match(page.headers.get('content-security-policy')??'',/frame-ancestors 'none'/);
    assert.match(page.headers.get('content-security-policy')??'',/connect-src 'self' wss:\/\/merlin-staging\.example\.invalid/);
    assert.deepEqual(x.counts(),counts,'Static assets never invoke provider authentication');
    const js=await x.raw('/assets/app.js');assert.equal(js.status,200);assert.equal(await js.text(),files['assets/app.js']);
    const head=await x.raw('/assets/app.js',{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');assert.equal(Number(head.headers.get('content-length')),Buffer.byteLength(files['assets/app.js']));
    for(const path of ['/assets/secret.txt','/assets/','/fonts/.env'])assert.equal((await x.raw(path)).status,404);
    assert.equal((await x.raw('/assets/%61pp.js')).status,400);
    assert.equal((await x.raw('/?access_token=synthetic')).status,400);
    assert.equal((await x.raw('/',{headers:{host:'wrong.example.invalid','x-forwarded-host':new URL(appOrigin).host}})).status,403);
    assert.equal((await x.raw('/api/whoami',{headers:{host:'wrong.example.invalid'}})).status,403);
    assert.equal((await x.raw('/auth/login?organizationId='+orgA,{headers:{host:'wrong.example.invalid'}})).status,403);
    assert.equal((await x.raw('/',{headers:{authorization:'Bearer synthetic'}})).status,401);
    assert.equal((await x.req('/api/whoami',null)).status,401);
    assert.equal((await x.req('/api/projects',null)).status,401);
    // The exact existing state+PKCE, signed-cookie mock test flow remains
    // in Core, not a new browser identity or an application bypass.
    const cookie=await x.login();const who=await x.principal(cookie);
    assert.equal(who.roleCeiling,'owner');
    const project=await x.project(cookie);
    assert.equal((await x.req('/api/projects/'+project,cookie)).status,200);
    assert.equal((await x.req('/api/projects',cookie,{title:'Denied origin'},{origin:'https://wrong.example.invalid'})).status,403);
    const logout=await x.raw('/auth/logout',{method:'POST',headers:{origin:appOrigin,cookie}});
    assert.equal(logout.status,303);assert.equal((await x.req('/api/whoami',cookie)).status,401);
    await writeFile(join(root,'assets/app.js'),'unexpected new contents');
    assert.equal(await (await x.raw('/assets/app.js')).text(),files['assets/app.js'],'Serves only startup snapshot, not changed files');
  }finally{await x?.close();await rm(root,{recursive:true,force:true});}
});
test('staging static startup denies fixture auth, nonstage build, unpinned/tampered files and symlinks',async()=>{
  const roots=await Promise.all(Array.from({length:4},()=>mkdtemp(join(tmpdir(),'merlin-staging-invalid-'))));
  try{
    const [good,bad,tampered,linked]=roots as [string,string,string,string];
    await stagingBuild(good);await stagingBuild(bad,'fixture');await stagingBuild(tampered);await stagingBuild(linked);
    await writeFile(join(tampered,'assets/app.js'),'changed');
    await rm(join(linked,'assets/app.js'));await symlink(join(good,'assets/app.js'),join(linked,'assets/app.js'));
    const store=new CoreStore(':memory:');
    try{
      const auth=createWorkOSStagingAuthenticator(cfg,{fetch:async()=>{throw Error('No provider request expected');}});
      for(const dir of [bad,tampered,linked])assert.throws(()=>createCoreServer({store,auth,stagingWebDirectory:dir}));
      const {createFixtureAuthenticator}=await import('../src/auth.ts');
      assert.throws(()=>createCoreServer({store,auth:createFixtureAuthenticator([{id:'fixture-owner',token:'synthetic-staging-token'}]),stagingWebDirectory:good}),/WorkOS staging/);
      await writeFile(join(good,'unexpected.txt'),'do not serve');
      assert.throws(()=>createCoreServer({store,auth,stagingWebDirectory:good}),/Unexpected staging output/);
    }finally{store.close();}
  }finally{await Promise.all(roots.map(root=>rm(root,{recursive:true,force:true})));}
});

test('Owner structured design is disabled by default and exact owner-only typed creation cannot inject executable markup or actions',async()=>{
  const disabled=await openFixture();
  try{
    const a=await disabled.login(),p=await disabled.project(a);
    assert.deepEqual((await disabled.req(projectPath(p,'/design'),a)).data,{enabled:false,mode:'disabled'});
    assert.equal((await disabled.req(projectPath(p,'/design'),a,{})).status,503);
  }finally{await disabled.close();}
  // The config refers to a regular executable; no browser operation occurs in
  // this ordinary admission test. Actual independent Chromium is tested below.
  const rejectedStore=new CoreStore(':memory:');
  try{
    const {createFixtureAuthenticator}=await import('../src/auth.ts');
    const local=createFixtureAuthenticator([{id:'fixture-owner',token:'synthetic-owner-local-test'}]);
    assert.throws(()=>createCoreServer({store:rejectedStore,auth:local,ownerDesign:{mode:'workos-staging-structured',chromiumPath:process.execPath}}),/WorkOS staging/);
  }finally{rejectedStore.close();}
  const stage=await mkdtemp(join(tmpdir(),'merlin-design-stage-'));await stagingBuild(stage);
  const x=await openFixture(':memory:',stage,process.execPath);
  try{
    const a=await x.login(),b=await x.login(x.beta),editor=await x.login(x.editor),p=await x.project(a),base=projectPath(p,'/design');
    const initial=await x.req(base,a);assert.equal(initial.status,200);assert.equal(initial.data.design,null);
    const payload={requestId:'design-create',expectedProjectRevision:0,heading:'Owner catalogue',buttonText:'Explore collection',width:148,height:44};
    for(const bad of [{...payload,html:'<script>irrelevant</script>'},{...payload,heading:'<script>irrelevant</script>'},{...payload,width:0},{...payload,width:148.5},{...payload,expectedProjectRevision:99},{...payload,actionId:'unknown'}])
      assert((await x.req(base,a,bad)).status>=400);
    assert.equal((await x.req(base,null,payload)).status,401);
    assert.equal((await x.req(base,b,payload)).status,404);
    assert.equal((await x.raw(base,{method:'POST',headers:{cookie:a,'content-type':'application/json',origin:'https://incorrect.invalid'},body:JSON.stringify(payload)})).status,403);
    const created=await x.req(base,a,payload);assert.equal(created.status,201,JSON.stringify(created.data));
    const state=created.data.state;
    assert.equal(state.document.heading,payload.heading);assert.equal(state.document.width,148);assert.equal(state.pin.surfaceRevision,0);assert.equal(state.project.revision,1);
    assert.equal(state.pin.artifact.kind,'browser-bundle');assert.match(state.pin.artifact.sha256,/^[a-f0-9]{64}$/);
    assert.deepEqual(state.surface.actions,[]);
    assert.equal(state.surface.state.renderedMeasurements,false);
    assert.deepEqual((await x.req(base+'/local-suggestion',a)).data,{available:false});
    assert.equal((await x.req(base+'/local-suggestion',a,{instruction:'Set width to 180 pixels'})).status,409);
    assert.equal((await x.req(base+'/local-suggestion',b)).status,404);
    assert.equal((await x.req(base+'/local-suggestion',b,{instruction:'Read foreign project'})).status,404);
    assert.equal((await x.req(base+'/local-suggestion',null)).status,401);
    const replay=await x.req(base,a,payload);assert.equal(replay.status,200);assert.equal(replay.data.replayed,true);assert.deepEqual(replay.data.state,state);
    assert.equal((await x.req(base,a,{...payload,width:216})).status,409);
    assert.equal((await x.req(base,a,{...payload,requestId:'different-create'})).status,409);
    assert.equal((await x.req(projectPath(p,'/events'),a,{type:'design.owner-approved',payload:{decision:'approve'}})).status,400);
    assert.notEqual((await x.req(projectPath(p,'/actions'),a,{id:'bypass',projectId:p,surfaceId:state.surface.id,actionId:'design.apply',expectedRevision:0,input:{width:216}})).status,200);
    const other=await x.principal(editor),grant=await x.req(projectPath(p,'/members'),a,{subjectId:other.id,role:'collaborator'});assert.equal(grant.status,200);
    assert.equal((await x.req(base,editor)).status,403);
    assert.equal((await x.req(base+'/proposals',editor,{...payload,objectId:'cta'})).status,403);
    assert.equal((await x.req(base,b)).status,404);
    const view=await x.req(projectPath(p),a);
    assert.equal(view.data.surfaces.length,1);assert.deepEqual(view.data.surfaces[0].artifact,state.pin.artifact);
    assert.equal(view.data.events.filter((e:any)=>e.type==='surface.created').length,1);
    x.alpha.role='merlin-reader';assert.equal((await x.req(base,a)).status,403);
    x.alpha.role='merlin-owner';x.alpha.status='revoked';assert.equal((await x.req(base,a)).status,401);
  }finally{await x.close();await rm(stage,{recursive:true,force:true});}
});

if(process.env.MERLIN_OWNER_DESIGN_TEST_CHROMIUM)test('Owner structured design browser: actual measured proposal, exact atomic owner approval, restart receipt and independent verification',async()=>{
  const browser=process.env.MERLIN_OWNER_DESIGN_TEST_CHROMIUM!;
  const dir=await mkdtemp(join(tmpdir(),'merlin-owner-design-')),db=join(dir,'state.sqlite');
  const staging=join(dir,'web');await mkdir(staging);await stagingBuild(staging);
  let x=await openFixture(db,staging,browser);
  let closed=false;
  try{
    let a=await x.login(),b=await x.login(x.beta);
    const p=await x.project(a,'My actual owner-created structured design'),base=projectPath(p,'/design');
    const init={requestId:'create-actual',expectedProjectRevision:0,heading:'Explore collections',buttonText:'Explore collection',width:148,height:44};
    const made=await x.req(base,a,init);assert.equal(made.status,201,JSON.stringify(made.data));
    let state=made.data.state;
    const direction=(requestId:string,text:string,selected=state)=>({requestId,expectedProjectRevision:selected.pin.projectRevision,expectedSurfaceRevision:selected.pin.surfaceRevision,artifactSha256:selected.pin.artifact.sha256,objectId:'cta',instruction:text});
    const invalid=await x.req(base+'/proposals',a,{...direction('invalid','Set width to 180px and keep height'),objectId:'arbitrary'});
    assert.equal(invalid.status,400);
    assert.equal((await x.req(base+'/proposals',b,direction('foreign','Set width to 180px and keep height'))).status,404);
    const unsupported=await x.req(base+'/proposals',a,direction('unsupported','Make the button red'));
    assert.equal(unsupported.status,201,JSON.stringify(unsupported.data));assert.notEqual(unsupported.data.plan.status,'proposed');
    // Revoke current provider authority precisely at post-browser recheck;
    // no durable proposal survives this lost session/role.
    let checks=0;
    x.setMembershipHook(()=>{if(++checks===3)x.alpha.role='merlin-reader';});
    const lost=await x.req(base+'/proposals',a,direction('revoked-during-capture','Set width to 190px and keep height'));
    x.setMembershipHook(undefined);x.alpha.role='merlin-owner';
    assert.equal(lost.status,403,JSON.stringify(lost.data));assert.equal(checks,3);
    assert.equal((await x.req(base+'/proposals/requests/revoked-during-capture',a)).data.status,'unknown');
    assert.equal((await x.req(base,a)).data.design.pin.projectRevision,state.pin.projectRevision);
    const firstInput=direction('measure-original','Set width to 180px and keep height');
    const first=await x.req(base+'/proposals',a,firstInput);assert.equal(first.status,201,JSON.stringify(first.data));assert.equal(first.data.plan.status,'proposed',JSON.stringify(first.data.plan));
    const prop=first.data.plan.proposal;
    assert.equal(prop.effect,'not-authorized-or-executed');assert.deepEqual(prop.change,{property:'width',before:148,after:180});
    assert.equal(first.data.selection.properties.width,148);assert.equal(first.data.selection.properties.height,44);
    assert(prop.preserves.some((c:any)=>c.property==='height'&&c.expected===44));
    assert.equal((await x.req(base,a)).data.design.pin.projectRevision,state.pin.projectRevision);
    const previous=await x.req(base+'/proposals/requests/measure-original',a);assert.deepEqual(previous.data.plan,first.data.plan);assert.equal(previous.data.replayed,true);
    const same=await x.req(base+'/proposals',a,firstInput);assert.equal(same.status,200);assert.deepEqual(same.data.plan,first.data.plan);
    assert.equal((await x.req(base+'/proposals',a,{...firstInput,instruction:'Set width to 220px and keep height'})).status,409);
    const sibling=await x.req(base+'/proposals',a,direction('measure-sibling','Set width to 210px and keep height'));assert.equal(sibling.data.plan.status,'proposed',JSON.stringify(sibling.data));
    const approve=base+'/proposals/'+prop.proposalDigest+'/approve',decision={requestId:'owner-approve-width',selectionDigest:prop.selectionDigest,decision:'approve'};
    assert.equal((await x.req(approve,a,{...decision,selectionDigest:'a'.repeat(64)})).status,409);
    assert.equal((await x.req(approve,a,{...decision,decision:'auto'})).status,400);
    assert.equal((await x.req(approve,a,{...decision,review:{fake:true}})).status,400);
    x.alpha.role='merlin-reader';assert.equal((await x.req(approve,a,decision)).status,403);x.alpha.role='merlin-owner';
    const results=await Promise.all([x.req(approve,a,decision),x.req(approve,a,decision)]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,201],JSON.stringify(results));
    const receipt=results[0]!.data.receipt;assert.deepEqual(receipt,results[1]!.data.receipt);
    const initialArtifactPath=base+'/artifacts/0/'+receipt.before.artifact.sha256;
    const originalBytes=await x.req(initialArtifactPath,a);assert.equal(originalBytes.status,200);
    const oldHtml=Buffer.from(originalBytes.data.contentBase64,'base64');
    assert.equal(createHash('sha256').update(oldHtml).digest('hex'),originalBytes.data.rawHtmlSha256);
    assert(!oldHtml.toString('utf8').includes('<script'));assert.equal(originalBytes.data.document.width,148);
    assert.equal((await x.req(initialArtifactPath,b)).status,404);

    assert.equal(receipt.schema,'merlin.owner-design-receipt/v1');assert.equal(receipt.status,'applied');assert.equal(receipt.after.surfaceRevision,1);
    assert.equal(receipt.after.projectRevision,receipt.before.projectRevision+1);assert.equal(receipt.before.artifact.sha256,state.pin.artifact.sha256);
    assert.notEqual(receipt.after.artifact.sha256,receipt.before.artifact.sha256);assert.equal(receipt.after.artifact.id,receipt.before.artifact.id);
    assert.equal((await x.req(approve,a,{...decision,requestId:'double-effect'})).status,409);
    const stale=sibling.data.plan.proposal;assert.equal((await x.req(base+'/proposals/'+stale.proposalDigest+'/approve',a,{requestId:'stale-approve',selectionDigest:stale.selectionDigest,decision:'approve'})).status,409);
    // Lost response reconciliation is a read-only exact request + known
    // proposal/selection lookup; no new approval dispatch.
    const history=base+'/receipts/'+decision.requestId+'?proposalDigest='+prop.proposalDigest+'&selectionDigest='+prop.selectionDigest;
    assert.deepEqual((await x.req(history,a)).data.receipt,receipt);
    const unknown=await x.req(history.replace(prop.selectionDigest,'a'.repeat(64)),a);assert.equal(unknown.data.status,'unknown');assert.equal(unknown.data.receipt,undefined);
    assert.equal((await x.req(history,b)).status,404);
    const view=await x.req(projectPath(p),a);assert.equal(view.data.events.filter((e:any)=>e.type==='surface.updated').length,1);
    assert(!JSON.stringify(view.data.events).includes(firstInput.instruction));
    assert(!JSON.stringify(view.data.events).includes(prop.selectionDigest));
    const verifyPath=base+'/receipts/'+decision.requestId+'/verify';
    let verified=await x.req(verifyPath,a,{reviewDigest:receipt.reviewDigest});
    assert.equal(verified.status,200,JSON.stringify(verified.data));assert.equal(verified.data.status,'verified',JSON.stringify(verified.data));
    assert.equal(verified.data.report.status,'passed');assert.deepEqual(verified.data.report.trace,[]);
    assert(verified.data.report.checks.some((c:any)=>c.property==='width'&&c.actual===180&&c.passed));
    assert(verified.data.report.checks.some((c:any)=>c.property==='height'&&c.actual===44&&c.passed));

    // Restart the actual persistent store, reauthenticate through the same
    // signed mock WorkOS flow and verify canonical immutable bytes again.
    await x.close();closed=true;x=await openFixture(db,staging,browser);closed=false;
    a=await x.login();b=await x.login(x.beta);
    assert.deepEqual((await x.req(history,a)).data.receipt,receipt);
    state=(await x.req(base,a)).data.design;assert.equal(state.document.width,180);assert.equal(state.document.height,44);assert.deepEqual(state.pin,receipt.after);
    verified=await x.req(verifyPath,a,{reviewDigest:receipt.reviewDigest});assert.equal(verified.data.status,'verified',JSON.stringify(verified.data));
    const second=await x.req(base+'/proposals',a,direction('measure-height','Set height to 72px and keep width'));assert.equal(second.data.plan.status,'proposed',JSON.stringify(second.data));
    const hp=second.data.plan.proposal,r2=await x.req(base+'/proposals/'+hp.proposalDigest+'/approve',a,{requestId:'owner-approve-height',selectionDigest:hp.selectionDigest,decision:'approve'});
    assert.equal(r2.status,201,JSON.stringify(r2.data));
    const changed=(await x.req(base,a)).data.design;assert.equal(changed.document.width,180);assert.equal(changed.document.height,72);
    assert.equal((await x.req(base+'/receipts/owner-approve-height/verify',a,{reviewDigest:r2.data.receipt.reviewDigest})).data.status,'verified');
    assert.deepEqual((await x.req(history,a)).data.receipt,receipt);
    const historicArtifact=await x.req(initialArtifactPath,a);assert.deepEqual(historicArtifact.data,originalBytes.data);
    assert.equal((await x.req(base+'/artifacts/0/'+'a'.repeat(64),a)).status,404);
    assert.equal((await x.req(verifyPath,a,{reviewDigest:receipt.reviewDigest})).data.status,'blocked');
    x.alpha.status='revoked';assert.equal((await x.req(history,a)).status,401);assert.equal((await x.req(base,a)).status,401);
  }finally{if(!closed)await x.close();await rm(dir,{recursive:true,force:true});}
});

test('protected Preview mock HTTPS uses verified owner session, pinned workload and one-use exact read, with rechecks',async()=>{
  const x=await openFixture();
  const dir=await mkdtemp(join(tmpdir(),'merlin-local-preview-'));
  const closes:(()=>Promise<void>)[]=[];
  const deny=()=>{throw new Error('TEST_READ_DENIED');};
  function need(value:unknown):asserts value {if(!value)deny();}
  const shape=(value:unknown,keys:string[])=>{
    need(value!==null&&typeof value==='object'&&!Array.isArray(value));
    const row=value as Record<string,unknown>;
    need(Object.keys(row).sort().join('|')===keys.slice().sort().join('|'));
    return row;
  };
  type Input={projectId:string;expectedRevision:number};
  function input(raw:unknown):Input {
    const v=shape(raw,['projectId','expectedRevision']);
    need(typeof v.projectId==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v.projectId));
    need(typeof v.expectedRevision==='number'&&Number.isSafeInteger(v.expectedRevision)&&v.expectedRevision>=0);
    return {projectId:v.projectId,expectedRevision:v.expectedRevision};
  }
  async function body(req:IncomingMessage):Promise<unknown>{
    need(req.headers['content-type']==='application/json');
    const chunks:Buffer[]=[];let size=0;
    for await(const part of req){const buf=Buffer.from(part as Uint8Array);size+=buf.length;need(size<=8192);chunks.push(buf);}
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  }
  function send(res:ServerResponse,status:number,data:unknown){
    res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});
    res.end(JSON.stringify(data));
  }
  async function listen(host:string,handler:(req:IncomingMessage,res:ServerResponse)=>Promise<void>){
    // Two independently generated self-signed test-only certificates, each
    // explicitly trusted only by its matching local HTTPS client. No TLS bypass.
    const key=join(dir,host+'.key'),cert=join(dir,host+'.pem');
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-sha256','-days','1',
      '-subj','/CN='+host,'-addext','subjectAltName=DNS:'+host,'-keyout',key,'-out',cert],{stdio:'ignore'});
    const pem=await readFile(cert);
    const server=httpsServer({key:await readFile(key),cert:pem,minVersion:'TLSv1.2'},(req,res)=>{
      void (async()=>{try{need(req.headers.host===host);await handler(req,res);}catch{if(!res.headersSent)send(res,403,{error:'TEST_READ_DENIED'});else res.destroy();}})();
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    closes.push(()=>new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve())));
    const address=server.address();need(address&&typeof address==='object');
    const port=address.port;
    const raw=async(path:string,options:RequestInit={},ca:Buffer=pem):Promise<Response>=>{
      const headers=new Headers(options.headers);headers.set('host',host);
      need(options.body===undefined||options.body===null||typeof options.body==='string');
      if(typeof options.body==='string')headers.set('content-length',String(Buffer.byteLength(options.body)));
      return new Promise<Response>((resolve,reject)=>{
        const req=httpsRequest({hostname:'127.0.0.1',port,servername:host,ca,method:options.method??'GET',path,
          headers:Object.fromEntries(headers),agent:false,signal:AbortSignal.timeout(5000)},res=>{
          const chunks:Buffer[]=[];res.on('data',part=>chunks.push(part));res.once('error',reject);
          res.once('end',()=>{
            const h=new Headers();for(let i=0;i<res.rawHeaders.length;i+=2)h.append(res.rawHeaders[i]!,res.rawHeaders[i+1]!);
            resolve(new Response(new Uint8Array(Buffer.concat(chunks)),{status:res.statusCode!,headers:h}));
          });
        });req.once('error',reject);req.end(options.body??undefined);
      });
    };
    return {raw,pem};
  }
  try{
    const hostKey=await generateKeyPair('RS256'),readKey=await generateKeyPair('RS256');
    const pin={owner:'mock-owner',project:'mock-merlin',deployment:'mock-pinned-revision',environment:'preview'};
    const hostIssuer='https://test-workload.mock.invalid',opIssuer='https://test-bff.mock.invalid';
    const op='test-only-project-metadata-read';
    const sec=()=>Math.floor(x.now().getTime()/1000);
    const digest=(v:unknown)=>fingerprint(jsonObject(v));
    const inputDigest=(v:Input)=>digest({operation:op,...v});
    const pending=new Map<string,string>(),used=new Set<string>();
    type Facts={actor:string;tenant:string;cookieFingerprint:string};
    type Wire={workload:string;proof:string;input:Input};
    let finalizations=0;
    const freshTime=(v:JWTPayload)=>{
      need(typeof v.iat==='number'&&Number.isSafeInteger(v.iat)&&v.iat<=sec());
      need(typeof v.exp==='number'&&Number.isSafeInteger(v.exp)&&v.exp>sec()&&v.exp>v.iat&&v.exp-v.iat<=20);
    };
    async function workload(overrides:JWTPayload={}){
      return new SignJWT({...pin,...overrides}).setProtectedHeader({alg:'RS256',typ:'JWT'})
        .setIssuer(hostIssuer).setAudience('test-local-core-workload').setSubject('test-review-host')
        .setIssuedAt(sec()).setExpirationTime(sec()+20).sign(hostKey.privateKey);
    }
    async function proof(phase:'prepare'|'finalize',id:string,host:string,v:Input,facts:Facts){
      return new SignJWT({phase,operation:op,hostHash:hashed(host),inputHash:inputDigest(v),...facts})
        .setProtectedHeader({alg:'RS256',typ:'JWT'}).setIssuer(opIssuer).setAudience('test-local-core-read')
        .setSubject(facts.actor).setJti(id).setIssuedAt(sec()).setExpirationTime(sec()+10).sign(readKey.privateKey);
    }
    const core=await listen('core-preview.mock.invalid',async(req,res)=>{
      need(req.method==='POST'&&(req.url==='/prepare'||req.url==='/finalize')&&!req.headers.cookie&&!req.headers.authorization);
      const w=shape(await body(req),['workload','proof','input']);
      need(typeof w.workload==='string'&&typeof w.proof==='string');
      const v=input(w.input),phase=req.url==='/prepare'?'prepare':'finalize';
      const host=(await jwtVerify(w.workload,hostKey.publicKey,{issuer:hostIssuer,audience:'test-local-core-workload',subject:'test-review-host',
        algorithms:['RS256'],typ:'JWT',currentDate:x.now(),requiredClaims:['exp','iat']})).payload;
      freshTime(host);need(Object.entries(pin).every(([k,value])=>host[k]===value));
      const p=(await jwtVerify(w.proof,readKey.publicKey,{issuer:opIssuer,audience:'test-local-core-read',algorithms:['RS256'],typ:'JWT',
        currentDate:x.now(),requiredClaims:['exp','iat','sub','jti']})).payload;
      freshTime(p);
      need(p.phase===phase&&p.operation===op&&p.hostHash===hashed(w.workload)&&p.inputHash===inputDigest(v));
      need(typeof p.jti==='string'&&typeof p.actor==='string'&&p.sub===p.actor&&typeof p.tenant==='string'&&
        typeof p.cookieFingerprint==='string'&&p.cookieFingerprint.length===43);
      const binding=digest({id:p.jti,operation:op,hostHash:p.hostHash,inputHash:p.inputHash,actor:p.actor,tenant:p.tenant,cookieFingerprint:p.cookieFingerprint});
      // Actual independent owner ACL + tenant + revision. No extra data returned
      // by preparation, and no await between final local checks and metadata.
      need(x.store.projectScope(v.projectId)===p.tenant&&x.store.role(v.projectId,p.actor)==='owner');
      const project=x.store.getProject(v.projectId);need(project.revision===v.expectedRevision);
      if(phase==='prepare'){
        need(!used.has(p.jti)&&used.size<64);used.add(p.jti);pending.set(p.jti,binding);
        send(res,200,{ready:true});return;
      }
      need(pending.get(p.jti)===binding);pending.delete(p.jti);finalizations++;
      send(res,200,{id:project.id,title:project.title,revision:project.revision});
    });
    const post=(raw:typeof core.raw,path:string,value:unknown,cookie?:string,extra:Record<string,string>={})=>
      raw(path,{method:'POST',headers:{'content-type':'application/json',...(cookie?{cookie,origin:appOrigin}:{}),...extra},body:JSON.stringify(value)});
    let holdPrepare:()=>void=()=>{},holdRelease:()=>void=()=>{};
    let changeWire:((phase:string,w:Wire)=>Wire|Promise<Wire>)=(_phase,w)=>w;
    let captured:Wire|undefined;
    const hostTokens=new Map<string,string>();
    const transport=async({phase,requestId,input:v,authority:a}:{phase:'prepare'|'finalize';requestId:string;input:Input;authority:Facts})=>{
      let host=hostTokens.get(requestId);
      if(phase==='prepare'){host=await workload();hostTokens.set(requestId,host);}
      need(host);
      const w=await changeWire(phase,{workload:host,proof:await proof(phase,requestId,host,v,a),input:v});
      if(phase==='finalize'){captured=w;hostTokens.delete(requestId);}
      const r=await post(core.raw,'/'+phase,w);need(r.status===200);
      const result=await r.json() as unknown;
      if(phase==='prepare')holdPrepare();else holdRelease();
      return result;
    };
    assert.throws(()=>createLocalPreviewReadHost({auth:x.auth,transport}));
    const bff=await listen(new URL(appOrigin).hostname,createLocalPreviewReadHost({enabled:true,auth:x.auth,transport}));
    // Real local HTTPS PKCE callback uses same existing signed synthetic
    // provider fixture; no redirect is followed to an actual external endpoint.
    const cookie=await x.login(x.alpha,bff.raw),a=await x.principal(cookie);
    const before=x.store.createProject('Synthetic Preview title',a.id,a.authScope);
    const v={projectId:before.id,expectedRevision:before.revision},seq=x.store.latestSeq(before.id);
    const check=()=>post(bff.raw,'/test/read',v,cookie);
    async function denied(r:Response){assert.equal(r.status,403);assert.deepEqual(await r.json(),{error:'TEST_READ_DENIED'});}
    // TLS trust is real, including rejection of the other self-signed cert.
    await assert.rejects(bff.raw('/test/read',{},core.pem));
    await denied(await post(bff.raw,'/test/read',v));
    await denied(await post(bff.raw,'/test/read',v,cookie,{origin:'https://foreign.mock.invalid'}));
    await denied(await post(core.raw,'/prepare',{input:v}));
    await denied(await post(bff.raw,'/test/unknown',v,cookie));
    await denied(await post(bff.raw,'/test/read',{...v,actor:a.id},cookie));
    await denied(await post(bff.raw,'/test/read',v,cookie,{authorization:'Bearer synthetic-browser-claim'}));
    const calls=x.counts().providerChecks;
    const good=await check();assert.equal(good.status,200);assert.deepEqual(await good.json(),before);
    assert.equal(x.counts().providerChecks-calls,6); // session+membership at each of 3 gates
    assert.equal(finalizations,1);assert.deepEqual(x.store.getProject(before.id),before);assert.equal(x.store.latestSeq(before.id),seq);need(captured);
    await denied(await post(core.raw,'/finalize',captured));assert.equal(finalizations,1);
    // Correctly signed but foreign workload pin, changed input and invalid proof.
    changeWire=async(phase,w)=>phase==='prepare'?{...w,workload:await workload({deployment:'wrong'})}:w;
    await denied(await check());
    changeWire=(phase,w)=>phase==='finalize'?{...w,input:{...v,expectedRevision:v.expectedRevision+1}}:w;
    await denied(await check());
    changeWire=async(phase,w)=>phase==='prepare'?{...w,proof:await new SignJWT(decodeJwt(w.proof))
      .setProtectedHeader({alg:'RS256',typ:'JWT'}).sign(wrongKey.privateKey)}:w;
    await denied(await check());changeWire=(_phase,w)=>w;
    // Provider owner in another org, or local collaborator, cannot read.
    const betaCookie=await x.login(x.beta,bff.raw);
    await denied(await post(bff.raw,'/test/read',v,betaCookie));
    x.editor.role='merlin-owner';const editorCookie=await x.login(x.editor,bff.raw),editor=await x.principal(editorCookie);
    x.store.setMember(before.id,a.id,editor.id,'collaborator');
    // setMember is fixture setup; refresh the expected revision if it changed.
    v.expectedRevision=x.store.getProject(before.id).revision;
    await denied(await post(bff.raw,'/test/read',v,editorCookie));
    await denied(await post(bff.raw,'/test/read',{...v,expectedRevision:v.expectedRevision+1},cookie));
    assert.equal(finalizations,1);
    // Role/session/outage changes after preparation block Core data release.
    holdPrepare=()=>{x.alpha.role='merlin-reader';};await denied(await check());x.alpha.role='merlin-owner';
    holdPrepare=()=>{x.alpha.status='revoked';};await denied(await check());x.alpha.status='active';
    holdPrepare=()=>{x.setOutage(true);};await denied(await check());x.setOutage(false);
    holdPrepare=()=>{x.setClock(21000);};await denied(await check());x.setClock(-21000);
    // Controlled fixture evolution during the hold, not an effect of the read.
    holdPrepare=()=>{x.store.setMember(before.id,a.id,editor.id,'viewer');};await denied(await check());
    holdPrepare=()=>{};v.expectedRevision=x.store.getProject(before.id).revision;
    const initial=x.store.getProject(before.id),initialSeq=x.store.latestSeq(before.id);
    assert.equal(finalizations,1);
    // A completed synthetic read is still not permission to release it to a
    // browser whose membership has been lost before the final recheck.
    holdRelease=()=>{x.alpha.role='merlin-reader';};await denied(await check());x.alpha.role='merlin-owner';
    assert.equal(finalizations,2);holdRelease=()=>{};
    const final=await check();assert.equal(final.status,200);assert.deepEqual(await final.json(),initial);
    assert.deepEqual(x.store.getProject(before.id),initial);
    assert.equal(x.store.latestSeq(before.id),initialSeq);assert(initialSeq>=seq);
  }finally{
    for(const close of closes.reverse())await close();
    await x.close();await rm(dir,{recursive:true,force:true});
  }
});
