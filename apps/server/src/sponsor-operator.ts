import { discoverGateway,GatewayClient,validateGatewayBaseUrl } from '@merlin/integrations';
import type { GatewayProvider,SponsorAuthorization,SponsorLimit,SponsorOperation,SponsorWorkflowsConfig } from '@merlin/integrations';
import type { Authenticator } from './types.ts';
import type { CoreStore } from './store.ts';
import type { SponsorHostConfig,SponsorHostProject } from './sponsor-host.ts';
import { fixtureBox,fixtureDeepgram,fixturePinecone } from './sponsor-operator-fixture.ts';
import { createFixtureCallResponder,createOpenRouterCallResponder,exactCallGateway } from './call-model.ts';
import type { OpenRouterCallConfig } from './call-model.ts';
import { sponsorTenant } from './sponsor-state.ts';
import { asObject,id,json,onlyKeys } from './validation.ts';
import { VOICE_CAPTURE_MAX_BYTES,VOICE_CAPTURE_MAX_MS } from './voice-ingress.ts';

export type SponsorOperatorMode='disabled'|'fixture'|'workos-staging';
const providers=['box','pinecone','deepgram'] as const;
const operations={box:['archive-artifact','retrieve-artifact'],pinecone:['index-approved-memory','search-approved-memory','readback-approved-memory'],deepgram:['transcribe-utterance','speak-reply']} as const;
const providerOperation:Readonly<Record<SponsorOperation,string>>=Object.freeze({'archive-artifact':'archive-upload','retrieve-artifact':'archive-download','index-approved-memory':'memory-upsert','search-approved-memory':'memory-search','readback-approved-memory':'memory-readback','transcribe-utterance':'transcribe-recorded','speak-reply':'synthesize-speech'});
const limitKeys=['maxOperations','maxBytes','maxRecords','maxAudioMs','maxSpeechChars'] as const;
const zero=():SponsorLimit=>({maxOperations:0,maxBytes:0,maxRecords:0,maxAudioMs:0,maxSpeechChars:0});
/** Intentionally small lifetime logical ceilings for the operator CLI. These
 * are not charges, provider balances, quotas or an inference price estimate. */
export const SPONSOR_OPERATOR_MAX_LIMITS=Object.freeze({
  box:Object.freeze({maxOperations:50,maxBytes:4*1024*1024,maxRecords:0,maxAudioMs:0,maxSpeechChars:0}),
  pinecone:Object.freeze({maxOperations:50,maxBytes:2*1024*1024,maxRecords:250,maxAudioMs:0,maxSpeechChars:0}),
  deepgram:Object.freeze({maxOperations:20,maxBytes:8*1024*1024,maxRecords:0,maxAudioMs:180_000,maxSpeechChars:6000})
});
const capsMax={artifactBytes:80*1024,audioBytes:VOICE_CAPTURE_MAX_BYTES,audioMs:VOICE_CAPTURE_MAX_MS,speechChars:600} as const;
type Caps=NonNullable<SponsorWorkflowsConfig['caps']>;
interface ConnectorOperator {
  gatewayBaseUrl?:string;operations:readonly SponsorOperation[];limits:SponsorLimit;
  folderId?:string;indexName?:string;model?:string;voice?:string;language?:string;
}
interface ProjectOperator {projectId:string;ownerId:string;tenantId:string;connectors:Readonly<Partial<Record<GatewayProvider,ConnectorOperator>>>;caps:Caps;callModel?:{provider:'fixture'}|OpenRouterCallConfig}
export interface SponsorOperatorSummary {
  mode:SponsorOperatorMode;validateOnly:boolean;configuredProjects:number;connectors:Readonly<Record<GatewayProvider,number>>;
  liveDispatchEnabled:boolean;providerQualification:'none'|'synthetic-only'|'not-verified';
}
export interface SponsorOperatorResult {host?:SponsorHostConfig;summary:SponsorOperatorSummary}
export interface SponsorOperatorContext {
  store:CoreStore;auth:Authenticator;
  /** Derived from the very same pinned WorkOS client/issuer/org allowlist as
   * createWorkOSStagingAuthenticator, never a request header or email. */
  stagingScopes?:readonly string[];
}
// A private attestation of the exact immutable, serving operator config.
// An arbitrary injected host/policy, clone, validate-only object or live
// configuration cannot advertise this finite synthetic reply capability.
const fixtureReplyAuthority=new WeakMap<SponsorHostConfig,{store:CoreStore;projects:ReadonlySet<string>}>();
const bufferedCallAuthority=new WeakMap<SponsorHostConfig,{store:CoreStore;projects:ReadonlySet<string>}>();
const liveReplyAuthority=new WeakMap<SponsorHostConfig,{store:CoreStore;projects:ReadonlySet<string>}>();
/** Only the serving, exact WorkOS operator resolution can advertise native buffered speech. */
export function hasOperatorLiveReplyCapability(config:SponsorHostConfig,projectId:string,store:CoreStore):boolean {
  const authority=liveReplyAuthority.get(config);
  return authority?.store===store&&authority.projects.has(projectId);
}
export function hasOperatorFixtureReplyCapability(config:SponsorHostConfig,projectId:string,store:CoreStore):boolean {
  const authority=fixtureReplyAuthority.get(config);
  return authority?.store===store&&authority.projects.has(projectId);
}
export function hasOperatorBufferedCallCapability(config:SponsorHostConfig,projectId:string,store:CoreStore):boolean {
  const authority=bufferedCallAuthority.get(config);
  return authority?.store===store&&authority.projects.has(projectId)===true;
}
const bad=(message:string):never=>{throw new Error('Sponsor operator config: '+message);};
function configured(value:unknown,name:string,pattern:RegExp):string{
  if(typeof value!=='string'||!pattern.test(value))return bad('invalid '+name);return value;
}
function bounded(value:unknown,name:string,min:number,max:number):number{
  if(!Number.isSafeInteger(value)||Number(value)<min||Number(value)>max)return bad('invalid bounded '+name);return Number(value);
}
function parseLimits(provider:GatewayProvider,raw:unknown,allowed:readonly SponsorOperation[]):SponsorLimit{
  const o=asObject(raw,'provider limits');onlyKeys(o,limitKeys,'provider limits');
  const max=SPONSOR_OPERATOR_MAX_LIMITS[provider],out=zero();
  for(const k of limitKeys)out[k]=bounded(o[k],provider+' '+k,0,max[k]);
  if(out.maxOperations===0||out.maxBytes===0||provider==='pinecone'&&out.maxRecords===0||allowed.includes('transcribe-utterance')&&out.maxAudioMs===0||allowed.includes('speak-reply')&&out.maxSpeechChars===0)
    bad('enabled operations need nonzero corresponding limits');
  return Object.freeze(out);
}
function parseCaps(raw:unknown):Caps{
  if(raw===undefined)return Object.freeze({...capsMax});
  const value=asObject(raw,'caps'),keys=Object.keys(capsMax) as (keyof Caps)[];onlyKeys(value,keys,'caps');
  const caps:Caps={...capsMax};for(const k of keys)if(value[k]!==undefined)caps[k]=bounded(value[k],k,1,capsMax[k]);
  return Object.freeze(caps);
}
/** JSON.parse normally discards duplicate keys. Reject ambiguous settings
 * first, even if repeated spellings use different JSON escape sequences. */
function parseJson(raw:string):unknown{
  if(!raw||Buffer.byteLength(raw)>64*1024)bad('JSON must be nonempty and at most 64 KiB');
  let parsed:unknown;try{parsed=JSON.parse(raw);}catch{bad('invalid JSON');}
  const stack:(Set<string>|null)[]=[];
  for(let i=0;i<raw.length;i++){
    const c=raw[i];
    if(c==='{')stack.push(new Set());else if(c==='[')stack.push(null);else if(c==='}'||c===']')stack.pop();
    else if(c==='"'){
      const start=i++;while(i<raw.length&&raw[i]!=='"'){if(raw[i]==='\\')i++;i++;}
      let next=i+1;while(/\s/.test(raw[next]??''))next++;
      if(raw[next]===':'){
        const keys=stack.at(-1),key=JSON.parse(raw.slice(start,i+1)) as string;
        if(!keys||keys.has(key))return bad('duplicate or ambiguous JSON key');keys.add(key);
      }
    }
  }
  return json(parsed,'sponsor operator config');
}
function parseConnector(provider:GatewayProvider,raw:unknown,mode:Exclude<SponsorOperatorMode,'disabled'>):ConnectorOperator{
  const input=asObject(raw,'connector');
  const common=['operations','limits',...(mode==='workos-staging'?['gatewayBaseUrl']:[])];
  onlyKeys(input,[...common,...(provider==='box'?['folderId']:provider==='pinecone'?['indexName']:['model','voice','language'])],'connector');
  const allow=(operations[provider] as readonly string[]).filter(op=>mode==='fixture'||op!=='readback-approved-memory');
  if(!Array.isArray(input.operations)||!input.operations.length||input.operations.length>allow.length||new Set(input.operations).size!==input.operations.length||input.operations.some(v=>typeof v!=='string'||!allow.includes(v)))
    bad('invalid or duplicate connector operation');
  const op=Object.freeze([...(input.operations as SponsorOperation[])]),limits=parseLimits(provider,input.limits,op);
  let gatewayBaseUrl:string|undefined;
  if(mode==='workos-staging'){
    // An exact operator-provided endpoint from previously reviewed Sprite
    // discovery is mandatory. No guessing, account lookup or automatic find.
    try{gatewayBaseUrl=validateGatewayBaseUrl(input.gatewayBaseUrl,provider);}catch{bad('invalid or missing exact Sprite connector endpoint');}
  }
  if(provider==='box'){
    const folderId=configured(input.folderId,'dedicated Box folder',/^[0-9]{1,30}$/);
    if(/^0+$/.test(folderId))bad('Box root is not a dedicated project folder');
    if(folderId.startsWith('0'))bad('Box folder must be a canonical nonzero numeric ID');
    return Object.freeze({gatewayBaseUrl,operations:op,limits,folderId});
  }
  if(provider==='pinecone')return Object.freeze({gatewayBaseUrl,operations:op,limits,indexName:configured(input.indexName,'Pinecone index',/^[a-z0-9](?:[a-z0-9-]{0,43}[a-z0-9])?$/)});
  const model=input.model===undefined?'nova-3':configured(input.model,'Deepgram model',/^[A-Za-z0-9-]{1,64}$/);
  const voice=input.voice===undefined?'aura-2-thalia-en':configured(input.voice,'Deepgram voice',/^[A-Za-z0-9-]{1,64}$/);
  const language=input.language===undefined?undefined:configured(input.language,'Deepgram language',/^[A-Za-z0-9-]{1,24}$/);
  return Object.freeze({gatewayBaseUrl,operations:op,limits,model,voice,language});
}
function parseProjects(raw:unknown,mode:Exclude<SponsorOperatorMode,'disabled'>,ctx:SponsorOperatorContext):readonly ProjectOperator[]{
  if(!Array.isArray(raw)||raw.length<1||raw.length>8)return bad('configure 1–8 exact existing projects');
  const stagingScopes=new Set(ctx.stagingScopes??[]),projects=new Set<string>(),boxFolders=new Set<string>(),endpointProviders=new Map<string,GatewayProvider>();
  return Object.freeze(raw.map(value=>{
    const item=asObject(value,'project binding');onlyKeys(item,['projectId','ownerId','tenantId','connectors','caps','callModel'],'project binding');
    const projectId=id(item.projectId,'projectId'),ownerId=id(item.ownerId,'ownerId'),tenantId=id(item.tenantId,'tenantId');
    if(projects.has(projectId))bad('duplicate project binding');projects.add(projectId);
    let scope:string|null;
    try{scope=ctx.store.projectScope(projectId);ctx.store.requireRole(projectId,ownerId,['owner']);}catch{return bad('project or current owner does not exist');}
    if(tenantId!==sponsorTenant(scope,ownerId))bad('project tenant does not match canonical scope');
    if(mode==='fixture'&&(scope!==null||ownerId!=='fixture-owner'))bad('fixture binding requires the configured local fixture owner and unscoped project');
    if(mode==='workos-staging'&&(!scope||!stagingScopes.has(scope)||!ownerId.startsWith(scope+':user_')||!/^user_[A-Za-z0-9_]{1,35}$/.test(ownerId.slice(scope.length+1))))
      bad('project is not bound to the pinned WorkOS staging tenant and owner identity');
    const rawConnectors=asObject(item.connectors,'project connectors');onlyKeys(rawConnectors,providers,'project connectors');
    if(!Object.keys(rawConnectors).length)bad('enabled project needs an explicit connector');
    const connectors:Partial<Record<GatewayProvider,ConnectorOperator>>={};
    for(const p of providers)if(Object.hasOwn(rawConnectors,p))connectors[p]=parseConnector(p,rawConnectors[p],mode);
    if(mode==='workos-staging')for(const provider of providers){
      const endpoint=connectors[provider]?.gatewayBaseUrl;if(!endpoint)continue;
      const existing=endpointProviders.get(endpoint);
      if(existing&&existing!==provider)bad('Ambiguous endpoint reused for different providers');
      endpointProviders.set(endpoint,provider);
    }
    if(mode==='workos-staging'&&connectors.box){
      const key=JSON.stringify([connectors.box.gatewayBaseUrl,connectors.box.folderId]);
      if(boxFolders.has(key))bad('live Box projects must use separate dedicated folders');boxFolders.add(key);
    }
    let callModel:ProjectOperator['callModel'];
    if(item.callModel!==undefined){
      const m=asObject(item.callModel,'call model');
      if(!connectors.deepgram?.operations.includes('transcribe-utterance')||!connectors.deepgram.operations.includes('speak-reply'))
        bad('call model requires both explicitly authorized Deepgram operations');
      if(mode==='fixture'){
        onlyKeys(m,['provider'],'call model');
        if(m.provider!=='fixture')bad('fixture call requires a synthetic response model');
        callModel=Object.freeze({provider:'fixture'});
      }else{
        onlyKeys(m,['provider','gatewayBaseUrl','model','confirmByok'],'call model');
        if(m.provider!=='openrouter'||m.confirmByok!==true)bad('call model requires explicitly configured OpenRouter BYOK');
        const model=configured(m.model,'OpenRouter model',/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.:-]{1,100}$/);
        let endpoint:string;try{endpoint=exactCallGateway(m.gatewayBaseUrl);}catch{return bad('invalid exact OpenRouter gateway');}
        if(Object.values(connectors).some(c=>c.gatewayBaseUrl===endpoint))bad('Call model gateway must be separate from sponsor gateways');
        callModel=Object.freeze({provider:'openrouter',gatewayBaseUrl:endpoint,model,confirmByok:true});
      }
    }
    return Object.freeze({projectId,ownerId,tenantId,connectors:Object.freeze(connectors),caps:parseCaps(item.caps),callModel});
  }));
}
async function native(provider:GatewayProvider,c:ConnectorOperator):Promise<GatewayClient>{
  // The official resolver validates configuredBaseUrl without invoking the
  // optional sprite-env finder or making any provider operation/health call.
  if(!c.gatewayBaseUrl)return bad('missing explicit gateway');
  const resolved=await discoverGateway(provider,undefined,c.gatewayBaseUrl);
  if(resolved.availability.state!=='connected-unverified'||resolved.gatewayBaseUrl!==c.gatewayBaseUrl)return bad('exact connector could not be resolved');
  return new GatewayClient(provider,resolved.gatewayBaseUrl);
}
/** Consumes only trusted operator environment at startup; never a web input.
 * No provider calls, secret lookup, connector account discovery or fallback. */
export async function resolveSponsorOperator(env:Readonly<Record<string,string|undefined>>,ctx:SponsorOperatorContext):Promise<SponsorOperatorResult>{
  const mode=env.MERLIN_SPONSOR_MODE??'disabled',raw=env.MERLIN_SPONSOR_CONFIG_JSON,validate=env.MERLIN_SPONSOR_VALIDATE_ONLY??'0';
  if(mode!=='disabled'&&mode!=='fixture'&&mode!=='workos-staging')return bad('invalid mode');
  if(validate!=='0'&&validate!=='1')bad('MERLIN_SPONSOR_VALIDATE_ONLY must be 0 or 1');
  const validateOnly=validate==='1';
  const counts={box:0,pinecone:0,deepgram:0};
  if(mode==='disabled'){
    if(raw!==undefined)bad('config must not be supplied while disabled');
    return {summary:{mode,validateOnly,configuredProjects:0,connectors:counts,liveDispatchEnabled:false,providerQualification:'none'}};
  }
  if(mode==='fixture'&&ctx.auth.mode!=='local-fixture'||mode==='workos-staging'&&(ctx.auth.mode!=='external'||ctx.auth.provider!=='workos-authkit-staging'))
    bad('sponsor mode must match exact authentication mode');
  if(raw===undefined)return bad('explicit bounded JSON configuration required');
  const input=asObject(parseJson(raw),'operator configuration');onlyKeys(input,mode==='fixture'?['version','projects']:['version','projects','allowLiveDispatch'],'operator configuration');
  if(input.version!==1)bad('unsupported configuration version');
  if(mode==='workos-staging'&&(typeof input.allowLiveDispatch!=='boolean'||!validateOnly&&input.allowLiveDispatch!==true))
    bad('staging serving requires explicit allowLiveDispatch=true; validate-only may use false');
  const bindings=parseProjects(input.projects,mode,ctx),projects:SponsorHostProject[]=[];
  for(const p of bindings){
    const connectors:SponsorWorkflowsConfig['connectors']={},limits={box:zero(),pinecone:zero(),deepgram:zero()};
    for(const provider of providers){
      const c=p.connectors[provider];if(!c)continue;counts[provider]++;limits[provider]=c.limits;
      if(provider==='box')connectors.box={folderId:c.folderId!,gateway:mode==='fixture'?fixtureBox(c.folderId!):await native(provider,c)};
      else if(provider==='pinecone')connectors.pinecone={indexName:c.indexName!,gateway:mode==='fixture'?fixturePinecone(p,c.indexName!):await native(provider,c)};
      else connectors.deepgram={model:c.model,voice:c.voice,language:c.language,gateway:mode==='fixture'?fixtureDeepgram():await native(provider,c)};
    }
    const callResponder=validateOnly||!p.callModel?undefined:p.callModel.provider==='fixture'?createFixtureCallResponder():createOpenRouterCallResponder(p.callModel);
    projects.push(Object.freeze({projectId:p.projectId,ownerId:p.ownerId,connectors:Object.freeze(connectors),limits:Object.freeze(limits),caps:p.caps,callResponder}));
  }
  const byProject=new Map(bindings.map(p=>[p.projectId,p]));
  const authorize=(a:Readonly<SponsorAuthorization>):boolean=>{
    // Validate-only is a non-dispatching configuration even if mistakenly
    // passed to a server. SponsorHost independently reauthenticates current
    // sessions/role and SponsorWorkflows rechecks exact canonical consent.
    if(validateOnly)return false;
    const p=byProject.get(a.projectId),c=p?.connectors[a.provider];
    if(!p||!c||a.actorId!==p.ownerId||a.tenantId!==p.tenantId||!c.operations.includes(a.operation))return false;
    if(ctx.store.role(p.projectId,p.ownerId)!=='owner'||sponsorTenant(ctx.store.projectScope(p.projectId),p.ownerId)!==p.tenantId)return false;
    if(a.stage==='provider'){
      const op=a.providerOperation;
      return !!op&&op.provider===a.provider&&op.operation===providerOperation[a.operation]&&op.scope?.projectId===p.projectId&&op.scope.tenantId===p.tenantId;
    }
    return (a.stage==='admit'||a.stage==='deliver')&&a.providerOperation===undefined;
  };
  const host:SponsorHostConfig=Object.freeze({mode:mode==='fixture'?'fixture':'live',projects:Object.freeze(projects),authorize});
  if(!validateOnly){
    bufferedCallAuthority.set(host,{store:ctx.store,projects:new Set(bindings.filter(p=>!!p.callModel).map(p=>p.projectId))});
    const authority={store:ctx.store,projects:new Set(bindings.filter(p=>p.connectors.deepgram?.operations.includes('speak-reply')===true).map(p=>p.projectId))};
    if(mode==='fixture')fixtureReplyAuthority.set(host,authority);
    else if(mode==='workos-staging'&&input.allowLiveDispatch===true)liveReplyAuthority.set(host,authority);
  }
  return {host,summary:{mode,validateOnly,configuredProjects:projects.length,connectors:Object.freeze(counts),liveDispatchEnabled:mode==='workos-staging'&&!validateOnly,providerQualification:mode==='fixture'?'synthetic-only':'not-verified'}};
}
