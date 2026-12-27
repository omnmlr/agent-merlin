import { createPublicKey, verify as verifySignature, type KeyObject, type JsonWebKey } from "node:crypto";
import { boundedId, isRecord, invalid, IntegrationError, parseJson, projectScope, requestBounded, type FetchLike, type ProjectScope } from "./http.ts";
import type { Availability } from "./gateway.ts";

export interface VerifiedSession {
  readonly userId:string; readonly sessionId:string; readonly organizationId?:string;
  readonly permissions:readonly string[]; readonly role?:string; readonly expiresAt:number; readonly impersonated:boolean;
}
// Brand sessions at runtime; plain request-body JSON cannot authorize itself.
const verifiedSessions = new WeakSet<object>();
function denied(code:"unauthorized"|"expired"="unauthorized"):never {
  throw new IntegrationError("workos",code,code==="expired"?"Session token expired.":"Invalid session token.",{status:401});
}
function stringClaim(v:unknown):v is string {return typeof v==="string"&&v.length>0&&v.length<=256;}
function parseSegment(v:string):Record<string,unknown> {
  if(!/^[A-Za-z0-9_-]+$/.test(v)) denied();
  try {
    const bytes=Buffer.from(v,"base64url");
    if(bytes.toString("base64url")!==v) denied();
    const result:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
    if(!isRecord(result)) denied();
    return result;
  } catch {denied();}
}
function isNumericDate(v:unknown):v is number {return typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;}
export interface WorkOsConfig {
  clientId:string;
  // Optional override for explicitly configured alternate issuer modes.
  expectedIssuer?:string;
  audience?:string;
  // Only if a trusted WorkOS custom auth domain serves JWKS.
  allowedJwksOrigin?:string;
  keyCacheMs?:number;
  fetch?:FetchLike;
  now?:()=>number;
}
export class WorkOsSessionVerifier {
  #config:WorkOsConfig; #fetch:FetchLike; #now:()=>number;
  #metadata?:{issuer:string;jwksUrl:string};
  #keys=new Map<string,KeyObject>(); #keyTime=0; #loading?:Promise<void>; #verified=false;
  constructor(config:WorkOsConfig) {
    if(!/^client_[A-Za-z0-9_-]{1,128}$/.test(config.clientId)) invalid("workos","Invalid WorkOS application client ID.");
    if(config.keyCacheMs!==undefined&&(!Number.isSafeInteger(config.keyCacheMs)||config.keyCacheMs<1000||config.keyCacheMs>600000)) invalid("workos","Invalid JWKS lifetime.");
    if(config.expectedIssuer&&!this.#validHttps(config.expectedIssuer)) invalid("workos","Expected issuer must be HTTPS.");
    if(config.allowedJwksOrigin) {
      const validated=this.#validHttps(config.allowedJwksOrigin);
      if(!validated||validated.origin!==config.allowedJwksOrigin) invalid("workos","JWKS origin must be an exact HTTPS origin.");
    }
    if(config.audience!==undefined&&!stringClaim(config.audience)) invalid("workos","Invalid expected audience.");
    this.#config={...config};this.#fetch=config.fetch??fetch;this.#now=config.now??Date.now;
  }
  availability():Availability {
    return {provider:"workos",state:this.#verified?"verified":"connected-unverified",message:this.#verified?"A signed session has been verified.":"Authentication configured; no signed session verified."};
  }
  #validHttps(value:unknown):URL|undefined {
    if(typeof value!=="string"||value.length>1024)return undefined;
    try { const u=new URL(value);return u.protocol==="https:"&&!u.username&&!u.password&&!u.hash&&!u.search?u:undefined; }catch{return undefined;}
  }
  async #publicJson(url:string):Promise<unknown> {
    // Public metadata and keys only. No provider secret or user token is sent.
    try { const result=await requestBounded("workos",this.#fetch,url,{timeoutMs:5000,maxBytes:256*1024,retryReads:true}); return parseJson(result.bytes,"workos"); }
    catch {throw new IntegrationError("workos","unavailable","Session verification is temporarily unavailable.",{status:503,retryable:true});}
  }
  async #load():Promise<void> {
    if(this.#loading)return this.#loading;
    const load=async()=>{
      if(!this.#metadata) {
        const discovery=await this.#publicJson("https://api.workos.com/user_management/"+this.#config.clientId+"/.well-known/openid-configuration");
        if(!isRecord(discovery)||!this.#validHttps(discovery.issuer)) throw new IntegrationError("workos","unavailable","Invalid WorkOS OIDC metadata.",{status:503});
        const jwks=this.#validHttps(discovery.jwks_uri);
        if(!jwks||![ "https://api.workos.com",this.#config.allowedJwksOrigin].includes(jwks.origin)) throw new IntegrationError("workos","unavailable","Untrusted WorkOS JWKS origin.",{status:503});
        this.#metadata={issuer:this.#config.expectedIssuer??(discovery.issuer as string),jwksUrl:jwks.href};
      }
      const data=await this.#publicJson(this.#metadata.jwksUrl);
      if(!isRecord(data)||!Array.isArray(data.keys)||data.keys.length>64) throw new IntegrationError("workos","unavailable","Malformed WorkOS JWKS.",{status:503});
      const keys=new Map<string,KeyObject>();
      for(const jwk of data.keys) {
        if(!isRecord(jwk)||jwk.kty!=="RSA"||(jwk.alg!==undefined&&jwk.alg!=="RS256")||(jwk.use!==undefined&&jwk.use!=="sig")||
          (jwk.key_ops!==undefined&&(!Array.isArray(jwk.key_ops)||!jwk.key_ops.includes("verify")))||!stringClaim(jwk.kid)||typeof jwk.n!=="string"||typeof jwk.e!=="string")continue;
        if(keys.has(jwk.kid)) throw new IntegrationError("workos","unavailable","Ambiguous WorkOS signing key.",{status:503});
        try {
          const key=createPublicKey({key:{kty:"RSA",n:jwk.n,e:jwk.e} as JsonWebKey,format:"jwk"});
          if(key.asymmetricKeyType!=="rsa"||(key.asymmetricKeyDetails?.modulusLength??0)<2048)continue;
          keys.set(jwk.kid,key);
        }catch {/* ignore unsupported public JWK */}
      }
      if(keys.size===0) throw new IntegrationError("workos","unavailable","No supported WorkOS signing keys.",{status:503});
      this.#keys=keys;this.#keyTime=this.#now();
    };
    const promise=load();this.#loading=promise;
    try{await promise;}finally{this.#loading=undefined;}
  }
  async verifyAccessToken(token:string):Promise<VerifiedSession> {
    if(typeof token!=="string"||token.length>8192)denied();
    const parts=token.split(".");
    if(parts.length!==3||parts.some(p=>!p||!/^[A-Za-z0-9_-]+$/.test(p)))denied();
    const [head,payload,sig]=parts as [string,string,string];
    const h=parseSegment(head);
    if(h.alg!=="RS256"||!stringClaim(h.kid)||h.crit!==undefined||h.jku!==undefined||h.x5u!==undefined||h.b64!==undefined)denied();
    const claims=parseSegment(payload);
    const now=this.#now();
    if(this.#keys.size===0||now-this.#keyTime>(this.#config.keyCacheMs??300000))await this.#load();
    else if(!this.#keys.has(h.kid)&&now-this.#keyTime>30000)await this.#load();
    const key=this.#keys.get(h.kid);
    const signature=Buffer.from(sig,"base64url");
    if(!key||signature.toString("base64url")!==sig)denied();
    let valid=false;
    try{valid=verifySignature("RSA-SHA256",Buffer.from(head+"."+payload),key,signature);}catch{denied();}
    if(!valid||claims.iss!==this.#metadata?.issuer||claims.client_id!==this.#config.clientId)denied();
    if(this.#config.audience!==undefined&&!(claims.aud===this.#config.audience||(Array.isArray(claims.aud)&&claims.aud.includes(this.#config.audience))))denied();
    if(!stringClaim(claims.sub)||!stringClaim(claims.sid)||!isNumericDate(claims.exp)||!isNumericDate(claims.iat))denied();
    const seconds=Math.floor(this.#now()/1000);
    if(claims.exp<=seconds-5)denied("expired");
    if(claims.iat>seconds+5||claims.exp<=claims.iat||(claims.nbf!==undefined&&(!isNumericDate(claims.nbf)||claims.nbf>seconds+5)))denied();
    if(claims.org_id!==undefined&&!stringClaim(claims.org_id))denied();
    if(claims.permissions!==undefined&&(!Array.isArray(claims.permissions)||claims.permissions.length>256||!claims.permissions.every(stringClaim)))denied();
    const session:VerifiedSession=Object.freeze({
      userId:claims.sub,sessionId:claims.sid,
      ...(typeof claims.org_id==="string"?{organizationId:claims.org_id}:{}),
      ...(typeof claims.role==="string"?{role:claims.role}:{}),
      permissions:Object.freeze(Array.isArray(claims.permissions)?[...claims.permissions] as string[]:[]),
      expiresAt:claims.exp,impersonated:claims.act!==undefined
    });
    verifiedSessions.add(session);this.#verified=true;
    return session;
  }
  async verifyAuthorizationHeader(header:string|undefined):Promise<VerifiedSession>{
    if(typeof header!=="string"||!/^Bearer [A-Za-z0-9_.-]+$/.test(header))denied();
    return this.verifyAccessToken(header.slice(7));
  }
}
export type ProjectRole="owner"|"collaborator"|"viewer";
export type ProjectAccessAction="read"|"edit"|"approve"|"manage";
export interface ProjectMembership {role:ProjectRole;userId:string;tenantId:string;projectId:string}
export type MembershipLookup=(query:Readonly<{userId:string;tenantId:string;projectId:string}>)=>Promise<ProjectMembership|undefined>|ProjectMembership|undefined;
const permissionsByAction:Record<ProjectAccessAction,string>={read:"merlin:project:read",edit:"merlin:project:edit",approve:"merlin:requirements:approve",manage:"merlin:project:manage"};
export async function authorizeProject(
  session:VerifiedSession,scope:ProjectScope,action:ProjectAccessAction,lookup:MembershipLookup,
  options:{requiredOrgPermission?:string; now?:()=>number}={}
):Promise<ProjectMembership>{
  const deny=()=>{throw new IntegrationError("workos","restricted","Project access denied.",{status:403});};
  if(!session||!verifiedSessions.has(session))denied();
  if(session.expiresAt<=Math.floor((options.now??Date.now)()/1000))denied("expired");
  const project=projectScope(scope,"workos");
  // Personal tenants are keyed on the authenticated WorkOS user ID.
  // Organizational tenants are keyed on the selected, signed org_id.
  if(project.tenantId!==(session.organizationId??session.userId))deny();
  if(!Object.hasOwn(permissionsByAction,action))deny();
  if(session.impersonated&&action!=="read")deny();
  if(session.organizationId&&!session.permissions.includes(options.requiredOrgPermission??permissionsByAction[action]))deny();
  const query=Object.freeze({userId:session.userId,tenantId:project.tenantId,projectId:project.projectId});
  const membership=await lookup(query);
  if(!membership||membership.userId!==query.userId||membership.projectId!==query.projectId||membership.tenantId!==query.tenantId||
      !["owner","collaborator","viewer"].includes(membership.role))deny();
  if(action==="edit"&&membership!.role==="viewer")deny();
  if((action==="approve"||action==="manage")&&membership!.role!=="owner")deny();
  return Object.freeze({...membership!});
}

