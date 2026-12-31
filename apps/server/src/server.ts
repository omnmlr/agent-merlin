import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { capRole } from './auth.ts';
import { CoreError, fail } from './errors.ts';
import { counterFixtureActions, makeCounterFixture } from './fixtures.ts';
import { CoreStore } from './store.ts';
import { ManagedAgentManager } from './managed-agents.ts';
import { OrchestrationHost } from './orchestration-host.ts';
import type { OrchestrationConfig } from './orchestration-config.ts';
export type { OrchestrationConfig } from './orchestration-config.ts';
export type { WorkerCapability, WorkerRegistration, OwnerRequest } from './worker-capabilities.ts';
export type { WorkspaceStatus } from './orchestration-host.ts';
import { SponsorHost } from './sponsor-host.ts';
import { hasHostedOwnerBoxAuthority,hostedBoxRoute } from './hosted-owner-box.ts';
import { WorkspacePreviewHost } from './preview-host.ts';
import { ApprovedProjectRegistry } from './approved-project-registry.ts';
import { ProjectPreviewHost, type ProjectPreviewHostConfig } from './project-preview-host.ts';
import type { WorkspacePreviewHostConfig } from './preview-host.ts';
import { IntentEvidenceHost } from './intent-evidence-host.ts';
import type { IntentEvidenceHostConfig } from './intent-evidence-host.ts';
import { isVoiceCaptureUpload,VOICE_CAPTURE_MAX_JSON_BYTES } from './voice-ingress.ts';
import type { SponsorHostConfig } from './sponsor-host.ts';
import type { ManagedAgentsConfig, ManagedOperation } from './managed-agents.ts';
import { isMessageFixtureAction, makeMessageFixture, messageFixtureActions } from './message-fixture.ts';
import { asObject, id, MAX_BODY_BYTES, onlyKeys, revision, str, surface as parseSurface } from './validation.ts';
import type { Authenticator, Event, Principal, RegisteredAction, Role, Surface } from './types.ts';
import { parseOperationLookup } from './fixture-operation-receipt.ts';
import { FixtureIntelligenceHost } from './intelligence-fixture-host.ts';
import { StagingWeb } from './staging-web.ts';
import { OwnerDesignHost } from './owner-design-host.ts';
import type { OwnerDesignHostConfig } from './owner-design-host.ts';
import type { FixtureIntelligenceConfig } from './intelligence-fixture-host.ts';
import { OwnerModelHost } from './owner-model.ts';
import { verifyCanonicalSelection } from './managed-lineage.ts';

export interface CoreServerOptions {
  store:CoreStore;
  auth:Authenticator;
  actions?:ReadonlyMap<string,RegisteredAction>;
  allowedOrigins?:readonly string[];
  /** Explicit owner-only BYOK. No shared provider key. */
  ownerModel?: {enabled:true;fetch?:typeof fetch;localCpu?:boolean;localFetch?:typeof fetch;allowByok?:boolean};
  /** Explicit trusted operator configuration. Default OFF. */
  managedAgents?:ManagedAgentsConfig;
  /** Dedicated, opt-in owner scheduler. No generic prompt endpoints in this mode. */
  orchestration?:OrchestrationConfig;
  /** Explicit trusted sponsor host config. Default disabled. */
  sponsorHost?:SponsorHostConfig;
  /** Explicit scoped host-owned preview staging. Default disabled. */
  previewHost?:WorkspacePreviewHostConfig;
  /** Dedicated local approved project preview; no arbitrary website or worker access. */
  projectPreview?:ProjectPreviewHostConfig;
  /** Explicit operator-enrolled collection of owned immutable builds. */
  projectPreviews?:readonly ProjectPreviewHostConfig[];
  /** Explicit controlled local browser evidence. Default disabled. */
  intentEvidence?:IntentEvidenceHostConfig;
  /** Explicit fixed local synthetic fixture only. Default disabled. */
  intelligenceFixture?:FixtureIntelligenceConfig;
  /** Trusted, dedicated staging-only build directory. Default disabled. */
  stagingWebDirectory?:string;
  /** Closed structured document, explicit verified owner-only staging mode. */
  ownerDesign?:OwnerDesignHostConfig;
}

const ALL_ROLES=['owner','collaborator','viewer'] as const;
const STREAM_BUFFER_LIMIT=2*1024*1024;
const KEEPALIVE_MS=20_000;

function responseJSON(res:ServerResponse,status:number,body:unknown):void {
  if(res.headersSent) { res.end(); return; }
  res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');
  res.setHeader('Cache-Control','no-store');
  res.end(JSON.stringify(body));
}
function errorBody(err:unknown):{status:number;body:unknown} {
  if(err instanceof CoreError) return {status:err.status,body:{error:{code:err.code,message:err.message,...(err.details?{details:err.details}:{})}}};
  return {status:500,body:{error:{code:'internal_error',message:'The Core operation failed'}}};
}
function errorResponse(res:ServerResponse,err:unknown):void {
  if(res.headersSent){res.end();return;}
  const x=errorBody(err);responseJSON(res,x.status,x.body);
}
function secureHeaders(res:ServerResponse):void {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Cache-Control','no-store');
}
function singleHeader(value:string|string[]|undefined):string|undefined {return typeof value==='string'?value:undefined;}
function parseTarget(raw:string|undefined):URL {
  if(!raw?.startsWith('/')||raw.startsWith('//')) fail(400,'invalid_path','Request target is invalid');
  try {const url=new URL(raw,'http://merlin.local');if(url.origin!=='http://merlin.local'||raw.includes('\\'))fail(400,'invalid_path','Request target is invalid');return url;} catch{fail(400,'invalid_path','Request target is invalid');}
}
function decodePath(part:string):string {
  try { return decodeURIComponent(part); } catch { fail(400,'invalid_path','Request path has invalid encoding'); }
}
function unsignedParam(raw:string|null|undefined,fallback:number,label='after'):number {
  if(raw===null||raw===undefined) return fallback;
  if(!/^(?:0|[1-9][0-9]{0,15})$/.test(raw)) fail(400,'invalid_cursor',label+' must be a nonnegative safe integer');
  return revision(Number(raw),label);
}
function validateBodyHeaders(req:IncomingMessage,maxBytes:number):void{
  const type=singleHeader(req.headers['content-type'])?.split(';')[0]?.trim().toLowerCase();
  if(type!=='application/json')fail(415,'unsupported_media_type','Use application/json');
  const len=singleHeader(req.headers['content-length']);
  if(len!==undefined){
    if(!/^\d+$/.test(len))fail(400,'invalid_content_length','Invalid Content-Length');
    const size=Number(len);
    if(!Number.isSafeInteger(size)||size>maxBytes){req.resume();fail(413,'payload_too_large','Request exceeds byte limit');}
  }
}
async function readBody(req:IncomingMessage,maxBytes=MAX_BODY_BYTES):Promise<Record<string,unknown>> {
  validateBodyHeaders(req,maxBytes);
  if(req.aborted||req.destroyed)fail(400,'request_aborted','Request was aborted');
  const bytes=await new Promise<Buffer>((resolve,reject)=>{
    const chunks:Buffer[]=[];let size=0;let settled=false;
    const cleanup=()=>{req.off('data',onData);req.off('end',onEnd);req.off('error',onError);req.off('aborted',onAborted);};
    function onData(data:Buffer|string){
      if(settled)return;
      const chunk=Buffer.isBuffer(data)?data:Buffer.from(data);
      size+=chunk.length;
      if(size>maxBytes){
        settled=true;cleanup();req.resume();
        reject(new CoreError(413,'payload_too_large','Request exceeds byte limit'));return;
      }
      chunks.push(chunk);
    }
    function onEnd(){if(settled)return;settled=true;cleanup();resolve(Buffer.concat(chunks));}
    function onError(err:Error){if(settled)return;settled=true;cleanup();reject(err);}
    function onAborted(){onError(new CoreError(400,'request_aborted','Request was aborted'));}
    req.on('data',onData);req.once('end',onEnd);req.once('error',onError);req.once('aborted',onAborted);
  });
  try{return asObject(JSON.parse(bytes.toString('utf8')));}
  catch(err){if(err instanceof CoreError)throw err;fail(400,'invalid_json','Request body is not valid JSON');}
}

export function createCoreServer(options:CoreServerOptions) {
  const {store,auth}=options;
  if(options.orchestration&&(!options.managedAgents||options.sponsorHost||options.actions?.size))
    throw Error('Managed orchestration requires a dedicated Core and isolated worker bindings');
  if(options.stagingWebDirectory&&(options.managedAgents||options.previewHost||options.intentEvidence||options.intelligenceFixture||options.actions?.size))throw new Error('Private staging web hosts no managed/executable artifact or fixture authority');
  const stagingWeb=options.stagingWebDirectory?new StagingWeb(auth,options.stagingWebDirectory):null;
  if(options.intelligenceFixture&&(options.managedAgents||options.sponsorHost||options.previewHost||options.intentEvidence||options.actions?.size))throw new Error('Intelligence fixture requires a separate counter-only Core instance');
  if(options.ownerDesign&&!options.stagingWebDirectory)throw new Error('Owner structured design requires dedicated WorkOS staging web');
  if(options.ownerDesign&&(options.managedAgents||options.previewHost||options.intentEvidence||options.intelligenceFixture||options.actions?.size))
    throw new Error('Owner structured design cannot coexist with executable/fixture/custom action authority');
  const design=options.ownerDesign?new OwnerDesignHost(store,auth,options.ownerDesign):null;
  const fixtureMode=auth.mode==='local-fixture';
  const ownerModel=options.ownerModel?.enabled===true?new OwnerModelHost({fetch:options.ownerModel.fetch,localCpu:options.ownerModel.localCpu,localFetch:options.ownerModel.localFetch,allowByok:options.ownerModel.allowByok}):null;
  const agents=options.managedAgents;
  const bindings:ManagedAgentsConfig|undefined=!agents||!options.orchestration?agents:
    agents.mode==='fixture'?structuredClone(agents):{...agents,workers:structuredClone(agents.workers)};
  const managed=bindings?new ManagedAgentManager(store,auth,bindings):null;
  const registry=new Map<string,RegisteredAction>();
  if(fixtureMode) for(const [key,handler] of [...counterFixtureActions, ...messageFixtureActions]) registry.set(key,handler);
  for(const [key,handler] of options.actions??[]) {
    if(registry.has(key)) throw new Error('Duplicate server action ID: '+key);
    id(key,'action ID');
    if(!fixtureMode&&key.startsWith('fixture.')) throw new Error('Fixture handlers cannot be registered in external authentication mode');
    registry.set(key,handler);
  }
  const origins=new Set(options.allowedOrigins??(auth.browserOrigin?[auth.browserOrigin]:fixtureMode?['http://localhost:5173','http://127.0.0.1:5173']:[]));
  if(auth.browserOrigin&&(origins.size!==1||!origins.has(auth.browserOrigin)))throw new Error('Cookie authentication requires the exact configured same origin only');
  for(const o of origins) { const url=new URL(o); if(url.origin!==o||!['http:','https:'].includes(url.protocol)) throw new Error('allowedOrigins requires exact origins'); }
  const hostedReview=auth.mode==='external'&&auth.provider==='private-owner-review';
  if(options.projectPreview&&options.projectPreviews)throw Error('Choose one approved preview configuration form');
  const approvedConfigs=options.projectPreviews??(options.projectPreview?[options.projectPreview]:[]);
  if(hostedReview&&(!options.stagingWebDirectory||!approvedConfigs.length||(options.sponsorHost&&!hasHostedOwnerBoxAuthority(options.sponsorHost,store,auth,approvedConfigs))||options.ownerDesign||options.actions?.size))throw Error('Hosted owner review requires dedicated reviewed web and project, no unapproved sponsor or design authority');
  if(approvedConfigs.length&&(options.previewHost||(options.stagingWebDirectory&&!hostedReview)||options.intentEvidence||options.intelligenceFixture||options.managedAgents||options.orchestration||options.actions?.size))
    throw Error('Approved project preview needs a separate local Core with no executable worker, design or fixture authority');
  const projectPreview=approvedConfigs.length===1?new ProjectPreviewHost(store,auth,approvedConfigs[0]!):approvedConfigs.length?new ApprovedProjectRegistry(store,auth,approvedConfigs):null;
  const sponsors=(()=>{try{return options.sponsorHost?new SponsorHost(store,auth,options.sponsorHost,projectPreview?(projectId,who,raw)=>projectPreview.verifyPrivateFocus(projectId,who,raw):undefined):null;}catch(error){void projectPreview?.close();throw error;}})();
  const previews=options.previewHost?new WorkspacePreviewHost(store,auth,managed,options.previewHost):null;
  // Evidence uses only durable managed preview pins; no generic URL or file renderer.
  let intents:IntentEvidenceHost|null=null;
  try{if(options.intentEvidence){if(!previews)throw new Error('Intent evidence requires configured managed preview host');intents=new IntentEvidenceHost(store,auth,options.intentEvidence);}}catch(error){previews?.close();throw error;}
  let intelligence:FixtureIntelligenceHost|null=null;
  let orchestration:OrchestrationHost|null=null;
  const liveClosers=new Set<()=>void>();
  const wss=new WebSocketServer({noServer:true,maxPayload:16*1024,handleProtocols:protocols=>protocols.has('merlin.v0')?'merlin.v0':false});

  function allowedOrigin(req:IncomingMessage):boolean {
    const origin=singleHeader(req.headers.origin);
    if(origin===undefined)return req.headers.origin===undefined;
    if(origins.has(origin))return true;
    // The standalone local fixture serves no external traffic. Accept same-host
    // loopback origins for a local browser without needing to configure ephemeral ports.
    if(fixtureMode){
      try{const u=new URL(origin);return ['127.0.0.1','localhost','[::1]'].includes(u.hostname)&&u.host===req.headers.host&&u.origin===origin;}
      catch{return false;}
    }
    return false;
  }
  function cors(req:IncomingMessage,res:ServerResponse):void {
    if(!allowedOrigin(req))fail(403,'origin_denied','Origin is not allowed');
    if(req.headers.origin){
      res.setHeader('Access-Control-Allow-Origin',String(req.headers.origin));
      res.setHeader('Vary','Origin');
      res.setHeader('Access-Control-Allow-Credentials','true');
    }
  }
  async function authenticate(headers:Readonly<Record<string,string|string[]|undefined>>):Promise<Principal>{
    const result=await auth.authenticate(headers);
    if(!result) fail(401,'unauthenticated','Authentication required');
    id(result.id,'authenticated subject');
    if(result.authScope!==undefined)id(result.authScope,'authenticated tenant scope');
    if(result.roleCeiling!==undefined&&!ALL_ROLES.includes(result.roleCeiling))fail(401,'unauthenticated','Provider role is invalid');
    if(auth.provider&&(!result.authScope||!result.roleCeiling))fail(401,'unauthenticated','Provider scope is invalid');
    return result;
  }
  function requireProjectRole(projectId:string,who:Principal,roles:readonly Role[]):Role{
    if(store.projectScope(projectId)!==(who.authScope??null))fail(404,'project_not_found','Project not found');
    const acl=store.requireRole(projectId,who.id,ALL_ROLES);
    const effective=who.roleCeiling?capRole(acl,who.roleCeiling):acl;
    if(!roles.includes(effective))fail(403,'forbidden','This role cannot perform the action');
    return effective;
  }
  function assertRegistered(s:Surface):void {
    for(const d of s.actions) {
      const action=registry.get(d.id);
      if(!action||action.mutates!==d.mutates) fail(400,'unregistered_action','A surface references a missing or incompatible action handler');
    }
  }
  function registerSurface(projectId:string,value:unknown,expectedRevision:number|null=null){
    const s=parseSurface(value,projectId);assertRegistered(s);return store.putSurface(projectId,s,expectedRevision);
  }
  function requireFixture(projectId:string,who:Principal):void{
    if(!fixtureMode)fail(404,'not_found','Not found');
    requireProjectRole(projectId,who,['owner']);
  }
  function replay(projectId:string,from:number,send:(event:Event)=>boolean): number|null {
    let cursor=from;
    for(;;){
      const page=store.getEvents(projectId,cursor,500);
      for(const event of page.events){
        if(event.seq!==cursor+1||!send(event))return null;
        cursor=event.seq;
      }
      if(!page.hasMore)return cursor;
    }
  }
  /** Cookie-authenticated feeds must not continue emitting events on a revoked
   * or expired session. Coalesce concurrent commits by durable sequence, not by
   * holding an unbounded private event queue while provider checks are pending. */
  function revalidatedFeed(headers:Readonly<Record<string,string|string[]|undefined>>,who:Principal,projectId:string,initialCursor:number,send:(event:Event)=>boolean,close:()=>void){
    let cursor=initialCursor,stopped=false,running=false,dirty=false;
    const tick=()=>{
      dirty=true;if(stopped||running)return;running=true;
      void(async()=>{
        try{
          while(dirty&&!stopped){
            dirty=false;
            const nextWho=await authenticate(headers);
            if(stopped)return;
            if(nextWho.id!==who.id||nextWho.authScope!==who.authScope)throw new Error('Authentication identity changed');
            requireProjectRole(projectId,nextWho,ALL_ROLES);
            const next=replay(projectId,cursor,send);if(next===null){close();return;}cursor=next;
          }
        }catch{close();}finally{running=false;}
      })();
    };
    const unsubscribe=store.subscribe(event=>{if(event.projectId===projectId&&event.seq>cursor)tick();});
    return {tick,stop:()=>{stopped=true;unsubscribe();}};
  }
  function startSSE(req:IncomingMessage,res:ServerResponse,projectId:string,who:Principal,after:number):void {
    requireProjectRole(projectId,who,ALL_ROLES);
    store.getEvents(projectId,after,1); // cursor validation before committing headers
    res.statusCode=200;res.setHeader('Content-Type','text/event-stream; charset=utf-8');res.setHeader('Cache-Control','no-store');
    res.setHeader('Connection','keep-alive');res.setHeader('X-Accel-Buffering','no');res.flushHeaders();
    res.write(': merlin-live-v0\n\n');
    let closed=false;let unsub:()=>void=()=>{};let heartbeat:ReturnType<typeof setInterval>|undefined;
    const close=()=>{if(closed)return;closed=true;unsub();if(heartbeat)clearInterval(heartbeat);liveClosers.delete(close);if(!res.writableEnded)res.end();};
    liveClosers.add(close);res.once('close',close);req.once('aborted',close);
    const send=(event:Event):boolean=>{
      if(closed||res.destroyed||res.writableLength>STREAM_BUFFER_LIMIT){close();return false;}
      const ok=res.write('id: '+event.seq+'\nevent: merlin\ndata: '+JSON.stringify(event)+'\n\n');
      if(!ok&&res.writableLength>STREAM_BUFFER_LIMIT){close();return false;}
      return true;
    };
    const start=replay(projectId,after,send);
    if(start===null){close();return;}
    let cursor=start;
    // No await between replay and registration: this single-process store emits synchronously after commit.
    const feed=auth.reauthorizeStreams?revalidatedFeed(req.headers,who,projectId,cursor,send,close):null;
    unsub=feed?feed.stop:store.subscribe(event=>{
      if(event.projectId!==projectId||event.seq<=cursor)return;
      if(!store.role(projectId,who.id)||event.seq!==cursor+1||!send(event)){close();return;}
      cursor=event.seq;
    });
    heartbeat=setInterval(()=>{feed?.tick();if(!closed&&!res.write(': heartbeat\n\n')&&res.writableLength>STREAM_BUFFER_LIMIT)close();},feed?5000:KEEPALIVE_MS);heartbeat.unref();
  }

  const voiceContinue=new WeakSet<IncomingMessage>();
  const server:Server=createServer(async(req,res)=>{
    secureHeaders(res);
    let voiceUpload=false;
    try{
      stagingWeb?.assertIngress(req);
      if(previews&&await previews.serve(req,res))return;
      if(projectPreview){
        const addr=req.socket.remoteAddress,local=req.socket.localAddress;
        if(!hostedReview&&![addr,local].every(value=>value==='127.0.0.1'||value==='::1'||value==='::ffff:127.0.0.1'))
          fail(403,'project_preview_loopback_only','Approved local preview requires a loopback connection');
        if(await projectPreview.serve(req,res))return;
      }
      const url=parseTarget(req.url);const path=url.pathname;
      voiceUpload=isVoiceCaptureUpload(req.method,path);
      cors(req,res);
      if(req.method==='OPTIONS'){
        res.statusCode=204;res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type, Last-Event-ID');res.end();return;
      }
      if(req.method==='GET'&&path==='/health'){responseJSON(res,200,{ok:true,authMode:auth.mode,...(auth.provider?{authProvider:auth.provider}:{}),fixture:fixtureMode,managedAgentMode:managed?.mode()??'disabled'});return;}
      auth.assertRequest?.(req,false);
      if(await auth.handleAuth?.(req,res,url))return;
      if(auth.browserOrigin&&(url.searchParams.has('token')||url.searchParams.has('access_token')))fail(400,'unsafe_auth','Credentials must not be in URLs');
      if(stagingWeb?.serve(req,res,url))return;
      if(voiceUpload){
        // Refuse oversized declared bodies before any allocation or provider
        // check. The larger body ceiling is limited to these two exact paths.
        validateBodyHeaders(req,VOICE_CAPTURE_MAX_JSON_BYTES);
        if(url.search)fail(400,'invalid_path','Voice upload does not accept query parameters');
        const encoding=singleHeader(req.headers['content-encoding']);
        if(req.headers['content-encoding']!==undefined&&encoding!=='identity')fail(415,'unsupported_media_type','Voice upload requires uncompressed JSON');
      }
      // Ordinary cookie-authenticated POSTs complete bounded body ingestion
      // before authentication. Larger capture requests first authenticate and
      // enforce project OWNER permission, then reauthenticate after receipt.
      const prepared=auth.browserOrigin&&req.method==='POST'&&!voiceUpload?await readBody(req):null;
      const bodyOnce=async(maxBytes=MAX_BODY_BYTES)=>prepared??await readBody(req,maxBytes);
      const who=await authenticate(req.headers);
      if(req.method==='GET'&&path==='/api/whoami'){responseJSON(res,200,{principal:who,authMode:auth.mode,...(auth.provider?{authProvider:auth.provider}:{})});return;}
      if(path==='/api/projects'){
        if(req.method==='GET'){responseJSON(res,200,{projects:store.listProjects(who.id,who.authScope??null).map(p=>({...p,role:who.roleCeiling?capRole(p.role,who.roleCeiling):p.role}))});return;}
        if(req.method==='POST'){
          if(!who.canCreateProject)fail(403,'forbidden','This identity cannot create projects');
          const body=await bodyOnce();onlyKeys(body,['title']);
          responseJSON(res,201,{project:store.createProject(str(body.title,'title',140),who.id,who.authScope??null)});return;
        }
      }
      const parts=path.split('/');
      if(parts[1]!=='api'||parts[2]!=='projects'||!parts[3])fail(404,'not_found','Not found');
      const projectId=id(decodePath(parts[3]),'projectId');
      requireProjectRole(projectId,who,ALL_ROLES);
      if(req.method==='GET'&&parts.length===4){responseJSON(res,200,{...store.getView(projectId,who.id),role:requireProjectRole(projectId,who,ALL_ROLES)});return;}
      if(parts[4]==='events'&&parts.length===5){
        if(req.method==='GET'){
          const after=unsignedParam(url.searchParams.get('after'),0);
          const limit=unsignedParam(url.searchParams.get('limit'),500,'limit');
          responseJSON(res,200,store.getEvents(projectId,after,limit));return;
        }
        if(req.method==='POST'){
          requireProjectRole(projectId,who,['owner','collaborator']);
          const result=store.appendUserEvent(projectId,who.id,await bodyOnce());
          responseJSON(res,result.replayed?200:201,result);return;
        }
      }
      if(req.method==='GET'&&parts[4]==='stream'&&parts.length===5){
        const after=unsignedParam(url.searchParams.get('after')??singleHeader(req.headers['last-event-id']),0);
        startSSE(req,res,projectId,who,after);return;
      }
      if(req.method==='POST'&&parts[4]==='actions'&&parts.length===5){
        requireProjectRole(projectId,who,['owner','collaborator']);
        const body=await bodyOnce();
        if(Object.hasOwn(body,'fixtureBinding')){
          if(!fixtureMode)fail(403,'fixture_binding_disabled','Decision binding is restricted to local synthetic fixture');
          const current=await authenticate(req.headers);
          if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
          requireProjectRole(projectId,current,['owner']);
        }
        responseJSON(res,200,store.executeAction(projectId,who.id,body,registry,fixtureMode));return;
      }
      if(parts[4]==='operations'){
        if(!fixtureMode)fail(404,'not_found','Historical fixture receipts are not available in this mode');
        requireProjectRole(projectId,who,['owner']);
        if(req.method!=='GET'||parts.length!==6)fail(404,'not_found','Historical lookup is read-only');
        const requestId=id(decodePath(parts[5]!), 'requestId'),identity=parseOperationLookup(url.searchParams);
        const current=await authenticate(req.headers);
        if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
        requireProjectRole(projectId,current,['owner']);
        responseJSON(res,200,store.historicalFixtureOperation(projectId,current.id,requestId,identity));return;
      }
      if(req.method==='POST'&&parts[4]==='requirements'&&parts.length===5){
        requireProjectRole(projectId,who,['owner','collaborator']);
        responseJSON(res,201,store.proposeRequirement(projectId,who.id,await bodyOnce()));return;
      }
      if(req.method==='POST'&&parts[4]==='requirements'&&parts[5]&&parts[6]==='approve'&&parts.length===7){
        requireProjectRole(projectId,who,['owner']);
        const body=await bodyOnce();onlyKeys(body,[]);
        responseJSON(res,200,store.approveRequirement(projectId,who.id,id(decodePath(parts[5]),'requirementId')));return;
      }
      if(parts[4]==='model'){
        requireProjectRole(projectId,who,['owner']);
        if(url.search||parts.length!==6)fail(400,'model_invalid_path','Model requests do not accept query arguments.');
        if(req.method==='GET'&&parts[5]==='status'){
          responseJSON(res,200,ownerModel?ownerModel.status(projectId,who):{enabled:false,mode:'disabled',state:'disconnected',verified:false});return;
        }
        if(!ownerModel)fail(503,'model_disabled','Model connections are not enabled on this host.');
        if(req.method!=='POST')fail(404,'not_found','Not found');
        const raw=await bodyOnce(16_384);
        if(Buffer.byteLength(JSON.stringify(raw),'utf8')>16_384)fail(413,'payload_too_large','Model requests are limited to 16 KiB.');
        const reauthorize=async()=>{
          const current=await authenticate(req.headers);
          if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
          requireProjectRole(projectId,current,['owner']);
        };
        await reauthorize();
        if(parts[5]==='configure'){
          // Keys may only cross the authenticated same-origin HTTPS staging
          // boundary, or a local fixture's loopback connection.
          const isLoopback=[req.socket.remoteAddress,req.socket.localAddress].every(a=>a==='127.0.0.1'||a==='::1'||a==='::ffff:127.0.0.1');
          const secureOrigin=auth.browserOrigin?.startsWith('https://')===true;
          if(!secureOrigin&&!(fixtureMode&&isLoopback))fail(403,'model_secure_transport_required','Model connection requires HTTPS or a local loopback Core.');
          responseJSON(res,200,ownerModel.configure(projectId,who,raw));return;
        }
        if(parts[5]==='disconnect'){responseJSON(res,200,ownerModel.disconnect(projectId,who,raw));return;}
        if(parts[5]==='cancel'){responseJSON(res,200,ownerModel.cancel(projectId,who,raw));return;}
        const verify=(value:unknown)=>{
          if(value!==null&&typeof value==='object'&&'kind' in value&&value.kind==='private-project-focus')return projectPreview?.verifyPrivateFocus(projectId,who,value)??null;
          return verifyCanonicalSelection(projectId,value,surfaceId=>store.getSurface(projectId,surfaceId));
        };
        if(parts[5]==='confirm-action'){
          responseJSON(res,200,await ownerModel.confirmAction(projectId,who,raw,verify,reauthorize));return;
        }
        if(parts[5]==='reply'){
          const controller=new AbortController(),onClose=()=>{if(!res.writableEnded)controller.abort();};
          res.once('close',onClose);
          try{
            const result=await ownerModel.reply(projectId,who,raw,verify,reauthorize,controller.signal);
            responseJSON(res,200,result);
          }finally{res.off('close',onClose);}
          return;
        }
        fail(404,'not_found','Not found');
      }
      if(parts[4]==='design'){
        requireProjectRole(projectId,who,['owner']);
        if(!design){
          if(req.method==='GET'&&parts.length===5&&!url.search){responseJSON(res,200,{enabled:false,mode:'disabled'});return;}
          fail(503,'owner_design_disabled','Owner structured design is disabled');
        }
        const reauthorize=async()=>{
          const current=await authenticate(req.headers);
          if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
          requireProjectRole(projectId,current,['owner']);return current;
        };
        const raw=req.method==='POST'?await bodyOnce(4096):null;
        if(raw&&Buffer.byteLength(JSON.stringify(raw),'utf8')>4096)fail(413,'payload_too_large','Structured design requests are limited to 4 KiB');
        const result=await design.handle(projectId,who,req.method??'',parts.slice(5).map(decodePath),raw,url.searchParams,reauthorize);
        responseJSON(res,result.status,result.body);return;
      }
      if(parts[4]==='orchestration'){
        requireProjectRole(projectId,who,['owner']);
        if(!orchestration){
          if(req.method==='GET' && parts.length===5){responseJSON(res,200,{enabled:false,mode:'disabled'});return;}
          fail(503,'orchestration_disabled','Managed orchestration is disabled');
        }
        const reauthorize=async()=>{
          const current=await authenticate(req.headers);
          if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
          requireProjectRole(projectId,current,['owner']);return current;
        };
        const result=await orchestration.handle(projectId,who,req.method??'',parts.slice(5).map(decodePath),
          req.method==='POST'?await bodyOnce(8192):null,url.searchParams,reauthorize);
        responseJSON(res,result.status,result.body);return;
      }
      if(parts[4]==='intelligence'){
        requireProjectRole(projectId,who,['owner']);
        if(!intelligence){
          if(req.method==='GET'&&parts.length===5){responseJSON(res,200,{enabled:false,mode:'disabled'});return;}
          fail(503,'intelligence_disabled','Fixture intelligence is disabled');
        }
        if(url.search)fail(400,'invalid_query','Fixture intelligence does not accept query arguments');
        const reauthorize=async()=>{
          const current=await authenticate(req.headers);
          if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
          requireProjectRole(projectId,current,['owner']);return current;
        };
        const result=await intelligence.handle(projectId,who,req.method??'',parts.slice(5).map(decodePath),req.method==='POST'?await bodyOnce(4096):null,singleHeader(req.headers.authorization),reauthorize);
        responseJSON(res,200,result);return;
      }
      if(parts[4]==='intents'){
        requireProjectRole(projectId,who,['owner']);
        if(req.method==='GET'&&parts.length===5){responseJSON(res,200,intents?intents.capabilities(projectId,who):{enabled:false,mode:'disabled'});return;}
        if(!intents)fail(503,'intent_disabled','Browser evidence is disabled until explicitly configured');
        const reauthorize=async()=>{
          const current=await authenticate(req.headers);
          if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
          requireProjectRole(projectId,current,['owner']);return current;
        };
        const result=await intents.handle(projectId,who,req.method??'',parts.slice(5).map(decodePath),req.method==='POST'?await bodyOnce():null,reauthorize);
        responseJSON(res,result.status,result.body);return;
      }
      if(parts[4]==='project-preview'){
        requireProjectRole(projectId,who,['owner']);
        if(url.search)fail(400,'invalid_query','Project preview does not accept query arguments');
        if(req.method==='GET'&&parts.length===5){
          responseJSON(res,200,projectPreview?projectPreview.capabilities(projectId,who):{enabled:false,mode:'disabled'});return;
        }
        if(!projectPreview)fail(503,'project_preview_disabled','No approved local project build configured');
        if(req.method!=='POST'||parts.length!==6)fail(404,'not_found','Not found');
        const reauthorize=async()=>{
          const current=await authenticate(req.headers);
          if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
          requireProjectRole(projectId,current,['owner']);return current;
        };
        const raw=await bodyOnce(4096);
        if(Buffer.byteLength(JSON.stringify(raw),'utf8')>4096)fail(413,'payload_too_large','Project preview requests limited to 4 KiB');
        if(parts[5]==='open'){
          const result=await projectPreview.open(projectId,who,raw,req.headers,reauthorize);
          res.setHeader('Set-Cookie',result.cookie);responseJSON(res,200,result.body);return;
        }
        if(parts[5]==='render'){responseJSON(res,200,await projectPreview.render(projectId,who,raw,reauthorize));return;}
        if(parts[5]==='select'){responseJSON(res,200,await projectPreview.select(projectId,who,raw,reauthorize));return;}
        if(parts[5]==='focus'){responseJSON(res,200,await projectPreview.focus(projectId,who,raw,reauthorize));return;}
        if(parts[5]==='invalidate'){responseJSON(res,200,await projectPreview.invalidateRequest(projectId,who,raw,reauthorize));return;}
        if(parts[5]==='close'){responseJSON(res,200,await projectPreview.closeRequest(projectId,who,raw,reauthorize));return;}
        fail(404,'not_found','Not found');
      }
      if(parts[4]==='previews'){
        requireProjectRole(projectId,who,['owner']);
        if(req.method==='GET'&&parts.length===5){responseJSON(res,200,previews?previews.capabilities(projectId,who):{enabled:false,publishEnabled:false,mode:'disabled'});return;}
        if(!previews)fail(503,'preview_disabled','Workspace previews are disabled until explicitly configured');
        const reauthorize=async()=>{
          const current=await authenticate(req.headers);
          if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
          requireProjectRole(projectId,current,['owner']);return current;
        };
        if(req.method==='POST'&&parts.length===6&&parts[5]==='publish'){
          const result=await previews.publish(projectId,who,await bodyOnce(),reauthorize);responseJSON(res,result.replayed?200:201,result);return;
        }
        if(req.method==='POST'&&parts.length===6&&parts[5]==='session'){
          const ticket=await previews.issueFixtureTicket(projectId,who,await bodyOnce(),req.headers,reauthorize);
          res.setHeader('Set-Cookie',ticket.cookie);responseJSON(res,200,ticket.body);return;
        }
        fail(404,'not_found','Not found');
      }
      if(parts[4]==='sponsors'){
        requireProjectRole(projectId,who,['owner']);
        const sponsorSegments=parts.slice(5).map(decodePath);
        if(hostedReview&&options.sponsorHost&&(!hostedBoxRoute(req.method??'',sponsorSegments)||url.search))fail(403,'sponsor_route_denied','Only approved Box project checkpoint routes are permitted');
        if(req.method==='GET'&&sponsorSegments.length===3&&sponsorSegments[0]==='voice'&&['replies','call'].includes(sponsorSegments[1]!)&&sponsorSegments[2]==='capability'&&url.search)
          fail(400,'invalid_query','Reply capability does not accept query parameters');
        if(!sponsors){
          if(req.method==='GET'&&parts.length===5){responseJSON(res,200,{enabled:false,mode:'disabled',box:false,pinecone:false,deepgram:false});return;}
          fail(503,'sponsor_disabled','Sponsor host is disabled until explicitly configured');
        }
        const reauthorize=async()=>{
          const current=await authenticate(req.headers);
          if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
          requireProjectRole(projectId,current,['owner']);return current;
        };
        const uploadLimit=voiceUpload?sponsors.voiceUploadLimit(projectId,who):MAX_BODY_BYTES;
        if(voiceUpload){
          validateBodyHeaders(req,uploadLimit);
          if(voiceContinue.has(req)){voiceContinue.delete(req);res.writeContinue();}
        }
        const result=await sponsors.handle(projectId,who,req.method??'',sponsorSegments,req.method==='POST'?await bodyOnce(uploadLimit):null,reauthorize);
        responseJSON(res,result.status,result.body);return;
      }
      if(parts[4]==='agents'){
        if(req.method==='POST' && (orchestration||store.orchestration.enrolled(projectId)) &&
          !(parts[6]==='approvals' && parts[8]==='decide' && parts.length===9))
          fail(403,'scheduler_required','Use scoped owner orders for this managed workspace');
        // Project members can see bounded activity events, but the manager's
        // control/state/approval endpoints require the actual project owner.
        requireProjectRole(projectId,who,['owner']);
        const reauthorize=async()=>{
          const current=await authenticate(req.headers);
          if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
          requireProjectRole(projectId,current,['owner']);return current;
        };
        if(req.method==='GET'&&parts.length===5){
          responseJSON(res,200,managed?managed.list(projectId,who):{enabled:false,mode:'disabled',workers:[],agents:store.listManagedAgents(projectId).map(r=>({...r.snapshot,providerVerified:false,connection:'detached'}))});return;
        }
        if(req.method==='POST'&&parts.length===5){
          if(!managed)fail(503,'managed_agents_disabled','Managed agents are disabled until explicitly configured');
          const result=await managed.open(projectId,who,await bodyOnce(),reauthorize);
          responseJSON(res,result.httpStatus,result.body);return;
        }
        if(!parts[5])fail(404,'not_found','Not found');
        const sid=id(decodePath(parts[5]),'sessionId');
        if(req.method==='GET'&&parts.length===6){
          responseJSON(res,200,{agent:managed?managed.get(projectId,who,sid):{...store.getManagedAgent(projectId,sid).snapshot,providerVerified:false,connection:'detached'}});return;
        }
        if(!managed)fail(503,'managed_agents_disabled','Managed agents are disabled until explicitly configured');
        if(req.method==='POST'&&parts.length===7&&parts[6]==='resume'){
          const result=await managed.resume(projectId,who,sid,await bodyOnce(),reauthorize);
          responseJSON(res,result.httpStatus,result.body);return;
        }
        if(req.method==='POST'&&parts.length===7&&['submit','steer','queue','interrupt','advance','cancel-queued','detach'].includes(parts[6]??'')){
          const op=parts[6] as Exclude<ManagedOperation,'open'|'resume'|'approval'>;
          const result=await managed.control(projectId,who,sid,op,await bodyOnce(),reauthorize);
          responseJSON(res,result.httpStatus,result.body);return;
        }
        if(parts[6]==='approvals'&&parts[7]){
          const approvalId=id(decodePath(parts[7]),'approvalId');
          if(req.method==='GET'&&parts.length===8){responseJSON(res,200,{approval:managed.approval(projectId,who,sid,approvalId)});return;}
          if(req.method==='POST'&&parts[8]==='decide'&&parts.length===9){
            const result=await managed.decide(projectId,who,sid,approvalId,await bodyOnce(),reauthorize);
            responseJSON(res,result.httpStatus,result.body);return;
          }
        }
        fail(404,'not_found','Not found');
      }
      if(parts[4]==='members'&&parts.length===5){
        requireProjectRole(projectId,who,['owner']);
        if(req.method==='GET'){responseJSON(res,200,{members:store.listMembers(projectId)});return;}
        if(req.method==='POST'){
          const body=await bodyOnce();onlyKeys(body,['subjectId','role']);
          const subjectId=id(body.subjectId,'subjectId');
          if(auth.knownSubject&&!auth.knownSubject(subjectId))fail(400,'unknown_subject','Subject is not configured for this authentication mode');
          if(body.role!=='collaborator'&&body.role!=='viewer')fail(400,'invalid_role','Only collaborator or viewer may be granted');
          if(auth.canGrantMember){
            if(!await auth.canGrantMember(who,subjectId,body.role))fail(403,'membership_denied','Target is not an eligible member of the authenticated tenant');
            // Membership lookup is asynchronous; recheck the grantor before commit.
            const actor=await authenticate(req.headers);
            if(actor.id!==who.id||actor.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
            requireProjectRole(projectId,actor,['owner']);
          }
          responseJSON(res,200,{member:store.setMember(projectId,who.id,subjectId,body.role)});return;
        }
      }
      if(parts[4]==='fixture'){
        requireFixture(projectId,who);
        if(req.method==='POST'&&parts[5]==='bootstrap'&&parts.length===6){
          const body=await bodyOnce();onlyKeys(body,['surfaceId']);
          const sid=body.surfaceId===undefined?'local-counter':id(body.surfaceId,'surfaceId');
          try{
            const existing=store.getSurface(projectId,sid);
            if(existing.state.fixture!==true)fail(409,'surface_exists','Surface ID is already in use');
            responseJSON(res,200,{surface:existing,event:null,replayed:true,fixture:true});return;
          }catch(err){if(!(err instanceof CoreError)||err.code!=='surface_not_found')throw err;}
          responseJSON(res,201,{...registerSurface(projectId,makeCounterFixture(projectId,sid)),fixture:true});return;
        }
        if(req.method==='POST'&&parts[5]==='bootstrap-message'&&parts.length===6){
          const body=await bodyOnce();onlyKeys(body,['surfaceId']);
          const sid=body.surfaceId===undefined?'message-service':id(body.surfaceId,'surfaceId');
          try{
            const existing=store.getSurface(projectId,sid);
            if(existing.state.fixture!==true||existing.state.mode!=='synthetic_fixture'||!existing.actions.some(a=>isMessageFixtureAction(a.id))) fail(409,'surface_exists','Surface ID is already in use');
            responseJSON(res,200,{surface:existing,event:null,replayed:true,fixture:true});return;
          }catch(err){if(!(err instanceof CoreError)||err.code!=='surface_not_found')throw err;}
          responseJSON(res,201,{...registerSurface(projectId,makeMessageFixture(projectId,sid)),fixture:true});return;
        }
        if(req.method==='POST'&&parts[5]==='surfaces'&&parts.length===6){
          const body=await bodyOnce();
          const s=parseSurface(body,projectId);
          if(s.state.fixture!==true||s.actions.some(a=>!a.id.startsWith('fixture.')))fail(400,'fixture_only','Fixture registration requires explicitly labeled fixture state and fixture action IDs');
          if(s.actions.some(a=>isMessageFixtureAction(a.id)))fail(400,'fixture_only','Use the trusted message-service bootstrap for message fixture actions');
          responseJSON(res,201,{...registerSurface(projectId,s),fixture:true});return;
        }
        if(req.method==='POST'&&parts[5]==='sessions'&&parts.length===6){
          const body=await bodyOnce();
          if(typeof body.adapter!=='string'||!body.adapter.startsWith('fixture:'))fail(400,'fixture_only','Fixture session adapter must be identified as fixture:...');
          responseJSON(res,201,{...store.createSession(projectId,body),fixture:true});return;
        }
        if(req.method==='POST'&&parts[5]==='sessions'&&parts[6]&&parts[7]==='status'&&parts.length===8){
          const sid=id(decodePath(parts[6]),'sessionId');
          const body=await bodyOnce();
          if(!store.getSession(projectId,sid).adapter.startsWith('fixture:'))fail(403,'fixture_only','Cannot update a real agent session through a fixture endpoint');
          responseJSON(res,200,{...store.updateSession(projectId,sid,body),fixture:true});return;
        }
      }
      fail(404,'not_found','Not found');
    }catch(err){if(voiceUpload&&!req.complete&&!req.destroyed)req.resume();errorResponse(res,err);}
  });
  try{
    if(options.intelligenceFixture)intelligence=new FixtureIntelligenceHost(store,auth,options.intelligenceFixture,()=>server.address());
    if(options.orchestration&&bindings&&managed){
      orchestration=new OrchestrationHost(store,auth,managed,bindings,options.orchestration,options.previewHost,
        options.intentEvidence,previews&&intents?{previews,intents}:undefined);
      server.once('listening',()=>orchestration?.start());
    }
  }
  catch(error){previews?.close();throw error;}
  // Node ordinarily sends 100 Continue before running the request handler.
  // For the dedicated larger ingress, wait until owner/scope/config and the
  // declared length have actually been admitted. Preserve other endpoints'
  // ordinary Expect handling.
  server.on('checkContinue',(req,res)=>{
    let voice=false;try{voice=isVoiceCaptureUpload(req.method,parseTarget(req.url).pathname);}catch{/* request handler rejects malformed path */}
    if(voice)voiceContinue.add(req);else res.writeContinue();
    server.emit('request',req,res);
  });
  server.requestTimeout=20_000;server.headersTimeout=10_000;server.keepAliveTimeout=5000;

  function rejectUpgrade(socket:Duplex,status:number):void{
    const reason=status===401?'Unauthorized':status===403?'Forbidden':status===404?'Not Found':status===409?'Conflict':'Bad Request';
    if(!socket.destroyed)socket.end('HTTP/1.1 '+status+' '+reason+'\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  }
  server.on('upgrade',(req:IncomingMessage,socket:Duplex,head:Buffer)=>{
    socket.pause();
    void(async()=>{
      try{
        stagingWeb?.assertIngress(req);
        const url=parseTarget(req.url);
        if(url.pathname!=='/api/live')fail(404,'not_found','Not found');
        if(!allowedOrigin(req))fail(403,'origin_denied','Origin is not allowed');
        auth.assertRequest?.(req,true);
        if(url.searchParams.has('token')||url.searchParams.has('access_token'))fail(400,'unsafe_auth','Credentials must not be in URLs');
        const projectId=id(url.searchParams.get('projectId'),'projectId');
        const after=unsignedParam(url.searchParams.get('after'),0);
        const headers={...req.headers};
        const protocols=singleHeader(headers['sec-websocket-protocol'])?.split(',').map(p=>p.trim())??[];
        const bearer=protocols.filter(p=>p.startsWith('bearer.'));
        if(bearer.length){
          if(bearer.length!==1||headers.authorization||!protocols.includes('merlin.v0'))fail(400,'invalid_auth','Invalid websocket authentication');
          const encoded=bearer[0]!.slice(7);
          if(!/^[A-Za-z0-9_-]{1,684}$/.test(encoded))fail(400,'invalid_auth','Invalid websocket authentication');
          const bytes=Buffer.from(encoded,'base64url');
          if(bytes.toString('base64url')!==encoded)fail(400,'invalid_auth','Invalid websocket authentication');
          headers.authorization='Bearer '+bytes.toString('utf8');
        }
        const who=await authenticate(headers);
        requireProjectRole(projectId,who,ALL_ROLES);
        store.getEvents(projectId,after,1);
        wss.handleUpgrade(req,socket,head,(ws)=>{
          let closed=false;let unsub:()=>void=()=>{};let heartbeat:ReturnType<typeof setInterval>|undefined;
          const close=()=>{if(closed)return;closed=true;unsub();if(heartbeat)clearInterval(heartbeat);liveClosers.delete(close);if(ws.readyState===WebSocket.OPEN)ws.close(1000,'Stream closed');};
          liveClosers.add(close);ws.once('close',close);ws.once('error',close);
          ws.on('message',()=>ws.close(1008,'Use authenticated HTTP actions'));
          let alive=true;ws.on('pong',()=>{alive=true;});
          const send=(event:Event):boolean=>{
            if(closed||ws.readyState!==WebSocket.OPEN||ws.bufferedAmount>STREAM_BUFFER_LIMIT){close();return false;}
            ws.send(JSON.stringify(event),err=>{if(err)close();});
            return true;
          };
          const start=replay(projectId,after,send);
          if(start===null){close();return;}
          let cursor=start;
          const feed=auth.reauthorizeStreams?revalidatedFeed(headers,who,projectId,cursor,send,close):null;
          unsub=feed?feed.stop:store.subscribe(event=>{
            if(event.projectId!==projectId||event.seq<=cursor)return;
            if(!store.role(projectId,who.id)||event.seq!==cursor+1||!send(event)){close();return;}
            cursor=event.seq;
          });
          heartbeat=setInterval(()=>{if(!alive){ws.terminate();close();return;}feed?.tick();alive=false;ws.ping();},feed?5000:KEEPALIVE_MS);heartbeat.unref();
        });
      }catch(err){rejectUpgrade(socket,err instanceof CoreError?err.status:400);}
      finally{if(!socket.destroyed)socket.resume();}
    })();
  });

  return {
    server,registry:registry as ReadonlyMap<string,RegisteredAction>,store,registerSurface,managed,sponsors,previews,intents,projectPreview,
    async stop():Promise<void>{
      ownerModel?.close();
      sponsors?.close();
      await projectPreview?.close();
      await orchestration?.close();
      await intelligence?.close();
      await managed?.close();
      for(const close of [...liveClosers])close();
      for(const ws of wss.clients)ws.terminate();
      await new Promise<void>((resolve)=>wss.close(()=>resolve()));
      await new Promise<void>((resolve,reject)=>server.close(err=>err&&server.listening?reject(err):resolve()));
      previews?.close();
    }
  };
}
