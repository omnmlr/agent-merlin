import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Authenticator, Principal } from './types.ts';
import { fail } from './errors.ts';
const SESSION='__Host-merlin-owner-review', TOKEN=/^[A-Za-z0-9_-]{43}$/, CODE=/^[A-Za-z0-9_-]{22,43}$/;
export const REVIEW_MAX_MS=10*60_000;
const MAX_ATTEMPTS=5, MAX_CODE_BODY=256;
const sha=(value:string)=>createHash('sha256').update(value).digest();
const match=(a:Buffer,b:Buffer)=>a.length===b.length&&timingSafeEqual(a,b);
type Headers=Readonly<Record<string,string|string[]|undefined>>;
const hostedOwnerAuthorities=new WeakMap<Authenticator,Readonly<ReturnType<typeof hostedReviewIdentity>>>();
/** Only the actual hosted owner authenticator factory can grant this identity. */
export function hostedOwnerAuthority(auth:Authenticator){return hostedOwnerAuthorities.get(auth);}
export function hostedReviewIdentity(reviewId:string){
  if(!/^[a-f0-9]{32}$/.test(reviewId))throw Error('Explicit random review identity required');
  const authScope='mreview:'+reviewId;
  return {id:authScope+':owner',authScope,roleCeiling:'owner' as const,canCreateProject:false};
}
function exactHttps(value:string){
  const url=new URL(value);
  if(url.origin!==value||url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error('Exact HTTPS private review origin required');
  return url;
}
function cookie(headers:Headers):string|null{
  const raw=headers.cookie;if(typeof raw!=='string'||raw.length>8192)return null;
  const found=raw.split(';').map(v=>v.trim()).filter(v=>v.startsWith(SESSION+'='));
  const value=found.length===1?found[0]!.slice(SESSION.length+1):'';return TOKEN.test(value)?value:null;
}
function setCookie(value:string,seconds:number){return `${SESSION}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${seconds}`;}
function redirect(response:ServerResponse){response.statusCode=303;response.setHeader('Location','/');response.setHeader('Cache-Control','no-store');response.end();}
async function readCode(req:IncomingMessage){
  if(req.headers['content-type']!=='application/json'||req.headers['content-encoding']!==undefined||req.headers['transfer-encoding']!==undefined)fail(400,'invalid_review_login','Invalid sign-in request');
  const length=req.headers['content-length'];if(typeof length!=='string'||!/^\d{1,3}$/.test(length)||Number(length)>MAX_CODE_BODY||Number(length)<2)fail(400,'invalid_review_login','Invalid sign-in request');
  const chunks:Buffer[]=[];let size=0;
  for await(const chunk of req){const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);size+=bytes.length;if(size>MAX_CODE_BODY)fail(400,'invalid_review_login','Invalid sign-in request');chunks.push(bytes);}
  if(size!==Number(length))fail(400,'invalid_review_login','Invalid sign-in request');
  let decoded:unknown;try{decoded=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{fail(400,'invalid_review_login','Invalid sign-in request');}
  if(!decoded||typeof decoded!=='object'||Array.isArray(decoded)||Object.keys(decoded).length!==1||!('code' in decoded)||typeof decoded.code!=='string'||!CODE.test(decoded.code))fail(401,'unauthenticated','Review code was not accepted');
  return decoded.code;
}
/** Separate short-session owner identity. No fixture bearer fallback, no OAuth
 * token, no project creation or member grants; the trusted operator enrolls
 * a bounded set of private approved workspaces. The owner supplies a one-time high-entropy
 * code through HTTPS; only its hash is configured and only session hashes
 * remain in process memory. Restart needs a newly prepared code. */
export function createHostedOwnerReviewAuthenticator(config:{origin:string;reviewId:string;codeSha256:string;expiresAt:number;codeExpiresAt:number},now=Date.now):Authenticator&{revoke():void}{
  const origin=exactHttps(config.origin), principal=hostedReviewIdentity(config.reviewId), start=now();
  if(!/^[a-f0-9]{64}$/.test(config.codeSha256)||!Number.isSafeInteger(config.expiresAt)||!Number.isSafeInteger(config.codeExpiresAt)||config.expiresAt<=start||config.expiresAt-start>REVIEW_MAX_MS||config.codeExpiresAt<=start||config.codeExpiresAt>config.expiresAt||config.codeExpiresAt-start>5*60_000)throw Error('Explicit bounded review admission required');
  let codeHash:Buffer|null=Buffer.from(config.codeSha256,'hex'), sessionHash:Buffer|null=null, attempts=0;
  const revoke=()=>{codeHash?.fill(0);codeHash=null;sessionHash?.fill(0);sessionHash=null;};
  function authenticate(headers:Headers):Principal|null{
    if(headers.authorization!==undefined||now()>=config.expiresAt)return null;
    const value=cookie(headers);return value&&sessionHash&&match(sha(value),sessionHash)?{...principal}:null;
  }
  function assertRequest(req:IncomingMessage,upgrade:boolean){
    const hostCount=req.rawHeaders.filter((v,i)=>i%2===0&&v.toLowerCase()==='host').length;
    if(hostCount!==1||req.headers.host!==origin.host)fail(403,'review_host_denied','Use the configured private review origin');
    if(req.headers.authorization!==undefined)fail(401,'unauthenticated','Use the private owner session');
    const requestedOrigin=req.headers.origin;
    if(upgrade||!['GET','HEAD','OPTIONS'].includes(req.method??'')){
      if(requestedOrigin!==config.origin||(req.headers['sec-fetch-site']!==undefined&&req.headers['sec-fetch-site']!=='same-origin'))fail(403,'csrf_denied','Same-origin request required');
    }else if(requestedOrigin!==undefined&&requestedOrigin!==config.origin)fail(403,'origin_denied','Origin is not allowed');
  }
  async function handleAuth(req:IncomingMessage,res:ServerResponse,url:URL){
    if(!url.pathname.startsWith('/auth/'))return false;
    assertRequest(req,false);
    if(url.search||req.url!==url.pathname)fail(400,'invalid_review_login','Review authentication does not accept URL parameters');
    if(req.method==='GET'&&url.pathname==='/auth/login'){redirect(res);return true;}
    if(req.method==='POST'&&url.pathname==='/auth/login'){
      // Bound attempts before async body read. Consume code synchronously before
      // minting a session; concurrent/replayed requests cannot issue another.
      if(!codeHash||now()>=config.codeExpiresAt||now()>=config.expiresAt||attempts>=MAX_ATTEMPTS)fail(401,'unauthenticated','Review code was not accepted');
      attempts++;const code=await readCode(req);
      if(!codeHash||now()>=config.codeExpiresAt||now()>=config.expiresAt||!match(sha(code),codeHash))fail(401,'unauthenticated','Review code was not accepted');
      codeHash.fill(0);codeHash=null;
      const value=randomBytes(32).toString('base64url');sessionHash=sha(value);
      const remaining=Math.floor((config.expiresAt-now())/1000);
      if(remaining<1){revoke();fail(401,'unauthenticated','Review time has ended');}
      res.setHeader('Set-Cookie',setCookie(value,remaining));redirect(res);return true;
    }
    if(req.method==='POST'&&url.pathname==='/auth/logout'){
      if(authenticate(req.headers))revoke();
      res.setHeader('Set-Cookie',setCookie('',0));redirect(res);return true;
    }
    fail(404,'not_found','Not found');
  }
  const auth:Authenticator&{revoke():void}={mode:'external',provider:'private-owner-review',browserOrigin:config.origin,reauthorizeStreams:true,knownSubject:value=>value===principal.id,canGrantMember:async()=>false,authenticate,assertRequest,handleAuth,revoke};
  hostedOwnerAuthorities.set(auth,Object.freeze({...principal}));
  return Object.freeze(auth);
}
