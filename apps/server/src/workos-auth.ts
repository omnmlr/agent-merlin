import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { CoreError, fail } from './errors.ts';
import type { Authenticator, Principal, Role } from './types.ts';
import { capRole } from './auth.ts';

const API = 'https://api.workos.com';
const SESSION_COOKIE = '__Host-merlin-session';
const LOGIN_COOKIE = '__Host-merlin-login';
const TOKEN_MAX = 3072;
const ACCESS_SECONDS = 300;
const STATE_SECONDS = 300;
const MAX_STATES = 1000;
const MAX_API_BYTES = 2 * 1024 * 1024;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const providerId = (value: unknown, prefix: string): value is string =>
  typeof value === 'string' && value.length <= 40 && value.startsWith(prefix) && /^[A-Za-z0-9_]+$/.test(value) && value.length > prefix.length;
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

export interface WorkOSStagingConfig {
  /** Explicit staging only; use an environment's staging credentials. */
  clientId: string;
  apiKey: string;
  /** Operator-pinned exact issuer, independently obtained from WorkOS discovery/config. */
  expectedIssuer: string;
  /** Exact HTTPS same-origin frontend/API ingress, e.g. https://staging.example.invalid */
  appOrigin: string;
  /** Fixed app path after login/logout; no request-supplied redirect destinations. */
  successPath?: string;
  /** Explicitly enrolled WorkOS organizations, not domains or emails. */
  organizationIds: readonly string[];
  /** Primary organization role slug -> maximum local project privilege. */
  roleMap: Readonly<Record<string, Role>>;
}
type Headers = Readonly<Record<string, string | string[] | undefined>>;
interface Claims { userId: string; sessionId: string; organizationId: string; role: Role; exp: number }
interface LoginState { state: string; verifier: string; organizationId: string; expires: number }
interface ProviderList { data: unknown[]; next: string | null }
interface WorkOSDependencies { fetch?: typeof fetch; now?: () => Date }

function safeEqual(a: string,b: string):boolean {
  const x=Buffer.from(a), y=Buffer.from(b);
  return x.length===y.length&&timingSafeEqual(x,y);
}
function randomToken():string { return randomBytes(32).toString('base64url'); }
function sha256(value:string):string {return createHash('sha256').update(value).digest('base64url');}
function failProvider():never {fail(503,'auth_provider_unavailable','Authentication provider verification is unavailable');}
function readCookie(headers:Headers,name:string):string|null {
  const raw=headers.cookie;
  if(typeof raw!=='string'||raw.length>8192)return null;
  const matches=raw.split(';').map(x=>x.trim()).filter(x=>x.startsWith(name+'='));
  return matches.length===1 ? matches[0]!.slice(name.length+1) : null;
}
function cookie(name:string,value:string,maxAge:number):string {
  return name+'='+value+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+maxAge;
}
function oneParam(url:URL,name:string):string|null {
  const entries=url.searchParams.getAll(name);
  if(entries.length>1)fail(400,'invalid_auth_request','Duplicate authentication parameter');
  return entries[0]??null;
}
function redirect(res:ServerResponse,target:string):void {
  res.statusCode=303;res.setHeader('Location',target);res.end();
}
function exactHttps(value:string,originOnly=false):URL {
  let url:URL;
  try{url=new URL(value);}catch{throw new Error('Invalid authentication URL configuration');}
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||(originOnly?url.href!==value+'/':(url.href!==value&&url.origin!==value)))
    throw new Error('Authentication URLs require canonical HTTPS values without credentials, query or fragment');
  if(originOnly&&url.origin!==value)throw new Error('Authentication origin must be exact');
  return url;
}

/** Exact same immutable scoped identity namespace used by AuthKit and operator configuration. */
export function workOSStagingScope(clientId:string,expectedIssuer:string,organizationId:string):string {
  const namespace=createHash('sha256').update(clientId+'\0'+expectedIssuer).digest('hex').slice(0,32);
  return 'wos:'+namespace+':'+organizationId;
}

/**
 * AuthKit BFF for one staging process. The provider API key is never sent to a
 * browser. No refresh token storage, provider SDK session-unsealing or custom
 * JWT cryptography: JOSE checks the signature and registered claims.
 */
export function createWorkOSStagingAuthenticator(config:WorkOSStagingConfig,deps:WorkOSDependencies={}):Authenticator {
  const {clientId,apiKey,expectedIssuer,appOrigin}=config;
  if(!providerId(clientId,'client_')||!/^sk_test_[A-Za-z0-9_-]{16,240}$/.test(apiKey))throw new Error('Configure an explicit WorkOS staging client and sk_test API key');
  exactHttps(expectedIssuer); exactHttps(appOrigin,true);
  const successPath=config.successPath??'/';
  if(!/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]*$/.test(successPath)||successPath.startsWith('/auth/')||successPath.startsWith('/api/')||successPath==='/auth'||successPath==='/api')
    throw new Error('WorkOS success path must be a fixed safe app path');
  const successURL=appOrigin+successPath;
  const orgs=new Set(config.organizationIds);
  if(!orgs.size||orgs.size!==config.organizationIds.length||[...orgs].some(x=>!providerId(x,'org_')))throw new Error('Configure explicit unique staging organization IDs');
  const roleMap=new Map<string,Role>(Object.entries(config.roleMap));
  if(!roleMap.size||[...roleMap].some(([key,value])=>!/^[-A-Za-z0-9_]{1,64}$/.test(key)||!['owner','collaborator','viewer'].includes(value)))throw new Error('Configure exact WorkOS role ceilings');
  const fetcher=deps.fetch??fetch;
  const now=deps.now??(()=>new Date());
  const seconds=()=>Math.floor(now().getTime()/1000);
  // Namespace includes pinned issuer and application; organizations have distinct
  // principal IDs even for one WorkOS user with memberships in both.
  const scope=(org:string)=>workOSStagingScope(clientId,expectedIssuer,org);
  const subject=(org:string,user:string)=>scope(org)+':'+user;
  const loginStates=new Map<string,LoginState>();
  const keysURL=new URL('/sso/jwks/'+clientId,API);
  const jwks=createRemoteJWKSet(keysURL,{
    timeoutDuration:3000, cooldownDuration:30000, cacheMaxAge:300000,
    [customFetch]:async(input,init)=> {
      if(String(input)!==keysURL.href)throw new Error('Unexpected JWKS endpoint');
      return fetcher(input,{...init,redirect:'error'});
    },
  });

  async function provider(path:string, body?:Record<string,unknown>, expectBody=true):Promise<unknown>{
    let response:Response;
    try{
      response=await fetcher(new URL(path,API),{
        method:body===undefined?'GET':'POST',
        headers:{Authorization:'Bearer '+apiKey,Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'})},
        ...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(4000),
      });
    }catch{failProvider();}
    if(!response.ok) {
      if(response.status===400||response.status===401||response.status===403||response.status===404)fail(401,'unauthenticated','Authentication could not be verified');
      failProvider();
    }
    if(!expectBody)return null;
    const len=Number(response.headers.get('content-length')??0);
    if(len>MAX_API_BYTES||!response.body||!response.headers.get('content-type')?.toLowerCase().startsWith('application/json'))failProvider();
    const reader=response.body.getReader();const chunks:Uint8Array[]=[];let size=0;
    try {
      for(;;){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>MAX_API_BYTES){void reader.cancel().catch(()=>{});failProvider();}chunks.push(next.value);}
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    }catch{failProvider();}
    finally{reader.releaseLock();}
  }
  function page(value:unknown):ProviderList {
    const row=record(value);const meta=record(row?.list_metadata);
    if(!row||row.object!=='list'||!Array.isArray(row.data)||row.data.length>100||!meta||!(meta.after===null||typeof meta.after==='string'&&meta.after.length<=256&&meta.after.length>0))failProvider();
    return {data:row.data,next:meta.after};
  }
  // Session listing is paginated. Bound the number of pages and fail closed if
  // not found, rather than treating an incomplete response as non-revoked.
  async function currentSession(c:Claims):Promise<boolean>{
    const base='/user_management/users/'+c.userId+'/sessions';
    const seen=new Set<string>();let after:string|null=null;
    for(let i=0;i<5;i++){
      const q=new URLSearchParams({limit:'100'});if(after)q.set('after',after);
      const list=page(await provider(base+'?'+q));
      const matches=list.data.map(record).filter(row=>row?.id===c.sessionId);
      if(matches.length>1)return false;
      if(matches.length===1){
        const row=matches[0]!;
        return row.object==='session'&&row.user_id===c.userId&&row.organization_id===c.organizationId&&row.status==='active'&&row.ended_at===null&&row.impersonator==null&&typeof row.expires_at==='string'&&Date.parse(row.expires_at)>now().getTime();
      }
      if(!list.next)return false;
      if(seen.has(list.next))failProvider();
      seen.add(list.next);after=list.next;
    }
    return false;
  }
  async function currentMembership(org:string,user:string):Promise<Role|null>{
    const q=new URLSearchParams({organization_id:org,user_id:user,limit:'100'});
    const list=page(await provider('/user_management/organization_memberships?'+q));
    // One membership per org/user; do not infer authority from unexpected pagination or duplicates.
    if(list.next||list.data.length!==1)return null;
    const row=record(list.data[0]);const role=record(row?.role);
    if(!row||row.object!=='organization_membership'||row.organization_id!==org||row.user_id!==user||row.status!=='active'||typeof role?.slug!=='string')return null;
    return roleMap.get(role.slug)??null;
  }
  async function verifyToken(token:string):Promise<Claims|null>{
    if(token.length>TOKEN_MAX||!/^[-A-Za-z0-9_]+\.[-A-Za-z0-9_]+\.[-A-Za-z0-9_]+$/.test(token))return null;
    try{
      const {payload,protectedHeader}=await jwtVerify(token,jwks,{
        issuer:expectedIssuer,algorithms:['RS256'],requiredClaims:['exp','iat','sub','sid','org_id','client_id','role','iss'],currentDate:now(),
      });
      if(!protectedHeader.kid||protectedHeader.jku!==undefined||protectedHeader.x5u!==undefined||protectedHeader.jwk!==undefined)return null;
      const {sub,sid,org_id,client_id,role,exp,iat}=payload;
      // AuthKit uses client_id rather than aud by default. Reject custom
      // audience/impersonation modes until explicitly designed and qualified.
      if(client_id!==clientId||payload.aud!==undefined||payload.impersonator!=null||payload.act!==undefined||!providerId(sub,'user_')||!providerId(sid,'session_')||
        !providerId(org_id,'org_')||!orgs.has(org_id)||typeof role!=='string'||!Number.isSafeInteger(exp)||!Number.isSafeInteger(iat)||
        typeof exp!=='number'||typeof iat!=='number'||iat>seconds()||exp<=seconds()||exp<=iat||exp-iat>ACCESS_SECONDS)return null;
      const ceiling=roleMap.get(role);if(!ceiling)return null;
      return {userId:sub,sessionId:sid,organizationId:org_id,role:ceiling,exp};
    }catch{return null;}
  }
  async function verifySession(token:string):Promise<{principal:Principal;claims:Claims}|null>{
    const claims=await verifyToken(token);if(!claims)return null;
    const [sessionActive,currentRole]=await Promise.all([currentSession(claims),currentMembership(claims.organizationId,claims.userId)]);
    if(!sessionActive||!currentRole||claims.exp<=seconds())return null;
    const roleCeiling=capRole(claims.role,currentRole);
    return {claims,principal:{id:subject(claims.organizationId,claims.userId),authScope:scope(claims.organizationId),roleCeiling,canCreateProject:roleCeiling==='owner'}};
  }
  function requestCheck(req:IncomingMessage,upgrade:boolean):void{
    const origin=req.headers.origin;
    // All cookie-authenticated mutations and WS upgrades require exact origin.
    // No token-in-URL, no bearer fallback, and no cross-origin cookie mutation.
    if(upgrade||!['GET','HEAD','OPTIONS'].includes(req.method??'')){
      if(origin!==appOrigin||(req.headers['sec-fetch-site']!==undefined&&req.headers['sec-fetch-site']!=='same-origin'))fail(403,'csrf_denied','Same-origin request required');
    }
    if(req.headers.authorization!==undefined)fail(401,'unauthenticated','Use the secure WorkOS session cookie');
  }
  async function handleAuth(req:IncomingMessage,res:ServerResponse,url:URL):Promise<boolean>{
    if(!url.pathname.startsWith('/auth/'))return false;
    requestCheck(req,false);
    if(req.method==='GET'&&url.pathname==='/auth/login'){
      if([...url.searchParams.keys()].some(x=>x!=='organizationId'))fail(400,'invalid_auth_request','Unexpected login parameter');
      const organizationId=oneParam(url,'organizationId')??(orgs.size===1?[...orgs][0]!:null);
      if(!organizationId||!orgs.has(organizationId))fail(400,'invalid_organization','Select an enrolled staging organization');
      const t=seconds();for(const [key,item] of loginStates)if(item.expires<=t)loginStates.delete(key);
      const prior=readCookie(req.headers,LOGIN_COOKIE);if(prior)loginStates.delete(prior);
      if(loginStates.size>=MAX_STATES)fail(429,'login_limit','Too many pending sign-ins; try again shortly');
      const state=randomToken(),flow=randomToken(),verifier=randomToken();
      loginStates.set(flow,{state,verifier,organizationId,expires:t+STATE_SECONDS});
      const destination=new URL('/user_management/authorize',API);
      destination.search=new URLSearchParams({provider:'authkit',response_type:'code',client_id:clientId,redirect_uri:appOrigin+'/auth/callback',organization_id:organizationId,state,code_challenge:sha256(verifier),code_challenge_method:'S256'}).toString();
      res.setHeader('Set-Cookie',cookie(LOGIN_COOKIE,flow,STATE_SECONDS));
      redirect(res,destination.href);return true;
    }
    if(req.method==='GET'&&url.pathname==='/auth/callback'){
      // One-time state consumption occurs synchronously before network exchange.
      const flow=readCookie(req.headers,LOGIN_COOKIE);const state=oneParam(url,'state');
      const pending=flow&&TOKEN.test(flow)?loginStates.get(flow):undefined;
      if(!flow||!pending||!state||!TOKEN.test(state)||!safeEqual(pending.state,state)||pending.expires<=seconds())
        fail(400,'invalid_auth_state','Sign-in state is invalid or expired');
      loginStates.delete(flow);res.setHeader('Set-Cookie',cookie(LOGIN_COOKIE,'',0));
      if(url.searchParams.has('error'))fail(401,'unauthenticated','Sign-in did not complete');
      const code=oneParam(url,'code');
      if(!code||code.length>512||/[^A-Za-z0-9_-]/.test(code))fail(400,'invalid_auth_request','Authorization code is invalid');
      const response=record(await provider('/user_management/authenticate',{grant_type:'authorization_code',client_id:clientId,client_secret:apiKey,code,code_verifier:pending.verifier}));
      const token=response?.access_token;const user=record(response?.user);
      if(typeof token!=='string')fail(401,'unauthenticated','Authentication could not be verified');
      const verified=await verifySession(token);
      if(!verified||verified.claims.organizationId!==pending.organizationId||user?.id!==verified.claims.userId||response?.impersonator!=null)
        fail(401,'unauthenticated','Authentication could not be verified');
      res.setHeader('Set-Cookie',[cookie(LOGIN_COOKIE,'',0),cookie(SESSION_COOKIE,token,verified.claims.exp-seconds())]);
      redirect(res,successURL);return true;
    }
    if(req.method==='POST'&&url.pathname==='/auth/logout'){
      if(url.search)fail(400,'invalid_auth_request','Unexpected logout parameter');
      // Clear local cookie even if the provider is temporarily unreachable.
      res.setHeader('Set-Cookie',[cookie(SESSION_COOKIE,'',0),cookie(LOGIN_COOKIE,'',0)]);
      const flow=readCookie(req.headers,LOGIN_COOKIE);if(flow)loginStates.delete(flow);
      const token=readCookie(req.headers,SESSION_COOKIE);const claims=token?await verifyToken(token):null;
      if(claims)await provider('/user_management/sessions/revoke',{session_id:claims.sessionId},false);
      redirect(res,successURL);return true;
    }
    fail(404,'not_found','Not found');
  }
  return {
    mode:'external',provider:'workos-authkit-staging',browserOrigin:appOrigin,reauthorizeStreams:true,
    assertRequest:requestCheck,handleAuth,
    async authenticate(headers){
      if(headers.authorization!==undefined)return null;
      const token=readCookie(headers,SESSION_COOKIE);if(!token)return null;
      try{return (await verifySession(token))?.principal??null;}
      catch(err){if(err instanceof CoreError&&err.status===401)return null;throw err;}
    },
    async canGrantMember(actor,subjectId,role){
      if(actor.roleCeiling!=='owner'||!actor.authScope||!subjectId.startsWith(actor.authScope+':'))return false;
      const org=actor.authScope.split(':')[2];const user=subjectId.slice(actor.authScope.length+1);
      if(!providerId(org,'org_')||!orgs.has(org)||!providerId(user,'user_')||actor.authScope!==scope(org)||subjectId!==subject(org,user))return false;
      const current=await currentMembership(org,user);
      return current!==null&&capRole(current,role)===role;
    },
  };
}
