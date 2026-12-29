import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { IncomingMessage, IncomingHttpHeaders, ServerResponse } from 'node:http';
import { admitProjectOutput, ProjectPreviewSession, type ApprovedProjectOutput, type Asset } from '@merlin/evidence-runtime';
import { PreviewPublisher, createPreviewHandler, type PreviewPin, type PreviewHandler, type PublishedPreview } from '@merlin/workspace-preview';
import { fail } from './errors.ts';
import type { CoreStore } from './store.ts';
import type { Authenticator, Principal } from './types.ts';
import { asObject, onlyKeys } from './validation.ts';

export interface ProjectPreviewHostConfig {
  /** Dedicated host-owned private directory, not a checkout or HTTP input. */
  stagingRoot:string;
  canvasOrigin:string;
  ownerId:string;
  approved:ApprovedProjectOutput;
  assets:readonly Asset[];
  /** Explicit operator review of the exact app's local JS. Off by default. */
  allowReviewedScripts?:boolean;
  chromiumPath?:string;
}
type Reauthorize=()=>Promise<Principal>;
const COOKIE='merlin-project-preview',TTL=120_000;
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const same=(a:PreviewPin,b:PreviewPin)=>a.projectId===b.projectId&&a.revision===b.revision&&a.sha256===b.sha256;
const prefix=(pin:PreviewPin)=>'/preview/'+pin.projectId+'/'+pin.revision+'/'+pin.sha256+'/';
function readCookie(headers:IncomingHttpHeaders){
  const raw=headers.cookie;if(typeof raw!=='string'||raw.length>8192)return null;
  const values=raw.split(';').map(s=>s.trim()).filter(s=>s.startsWith(COOKIE+'='));
  return values.length===1&&/^[A-Za-z0-9_-]{43}$/.test(values[0]!.slice(COOKIE.length+1))?values[0]!.slice(COOKIE.length+1):null;
}
/** Explicit, single local owner project. Actual immutable HTML/asset bytes
 * served by the existing sandbox/CSP publisher. No arbitrary URL, path or
 * tool execution admission, no live model or source correction authority. */
export class ProjectPreviewHost {
  #store:CoreStore;#auth:Authenticator;#config:ProjectPreviewHostConfig;
  #root:string;#published:PublishedPreview;#handler:PreviewHandler;
  #ticket:{digest:string;authorization:string;expiresAt:number}|null=null;
  #session:ProjectPreviewSession|null=null;
  #busy=false;#closed=false;
  #timer:ReturnType<typeof setTimeout>|undefined;
  constructor(store:CoreStore,auth:Authenticator,config:ProjectPreviewHostConfig){
    if(auth.mode!=='local-fixture')throw Error('Approved local project preview is disabled outside explicit local owner mode');
    const origin=new URL(config.canvasOrigin);
    if(origin.origin!==config.canvasOrigin||origin.username||origin.password||origin.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(origin.hostname))
      throw Error('Approved site preview requires exact loopback origin');
    if(!isAbsolute(config.stagingRoot)||realpathSync(config.stagingRoot)!==config.stagingRoot||!lstatSync(config.stagingRoot).isDirectory()||
      (lstatSync(config.stagingRoot).mode&0o077)!==0)throw Error('Preview staging must be an existing canonical private directory');
    const rel=relative(realpathSync(process.cwd()),config.stagingRoot),reverse=relative(config.stagingRoot,realpathSync(process.cwd()));
    if(rel===''||!rel.startsWith('..'+sep)&&rel!=='..'||!reverse.startsWith('..'+sep)&&reverse!=='..')throw Error('Approved preview staging must be separate from Core checkout');
    this.#store=store;this.#auth=auth;
    const admitted=admitProjectOutput(config.approved,config.assets);
    if(!/^\/[A-Za-z0-9_/-]+\.html$/.test(config.approved.entry))throw Error('Project preview needs explicit HTML entry');
    const approved=structuredClone(config.approved);
    const assets=approved.files.map(f=>({path:f.path,bytes:admitted.bundle.resource(f.path)!.bytes}));
    this.#config={...config,approved,assets};
    this.#current(approved.projectId,{id:config.ownerId,canCreateProject:false});
    this.#root=mkdtempSync(join(config.stagingRoot,'approved-site-'));
    try{
      const publisher=new PreviewPublisher(this.#root);
      const output=join(this.#root,'output');mkdirSync(output,{mode:0o700});
      // All paths were validated by PinnedBundle and exact reviewed hashes.
      for(const file of assets){
        const target=join(output,file.path.slice(1));
        mkdirSync(dirname(target),{recursive:true,mode:0o700});
        writeFileSync(target,file.bytes,{mode:0o600,flag:'wx'});
      }
      publisher.registerProject({projectId:approved.projectId,relativeBuildDirectory:'output',entrypoint:approved.entry.slice(1),allowScripts:config.allowReviewedScripts===true});
      this.#published=publisher.publish({projectId:approved.projectId,revision:approved.revision,requiredFiles:approved.files.map(f=>f.path.slice(1))});
      this.#handler=createPreviewHandler({publisher,origin:config.canvasOrigin,authorize:(request,pin)=>this.#authorize(request,pin)});
    }catch(error){rmSync(this.#root,{recursive:true,force:true});throw error;}
  }
  #current(projectId:string,who:Principal){
    if(this.#closed||this.#config.approved.projectId!==projectId||this.#config.ownerId!==who.id||
      this.#store.projectScope(projectId)!==(who.authScope??null)||who.roleCeiling&&who.roleCeiling!=='owner')
      fail(404,'project_preview_unavailable','Approved preview is not available');
    this.#store.requireRole(projectId,who.id,['owner']);
    if(this.#store.getProject(projectId).revision!==this.#config.approved.projectRevision)
      fail(409,'stale_project_preview','Project changed; register a newly reviewed output');
  }
  async #fresh(projectId:string,who:Principal,reauthorize:Reauthorize){
    const current=await reauthorize();
    if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
    this.#current(projectId,current);
    return true;
  }
  async #authorize(req:IncomingMessage,pin:PreviewPin){
    const value=readCookie(req.headers),ticket=this.#ticket;
    if(!ticket||!value||ticket.expiresAt<=Date.now()||hash(value)!==ticket.digest||!same(pin,this.#published.pin))return false;
    const who=await this.#auth.authenticate({authorization:ticket.authorization});
    if(!who)return false;
    this.#current(pin.projectId,who);
    return true;
  }
  #expiry(){
    if(this.#timer)clearTimeout(this.#timer);
    this.#timer=setTimeout(()=>{void this.#closeFrame();this.#ticket=null;},TTL);this.#timer.unref();
  }
  async #closeFrame(){const s=this.#session;this.#session=null;await s?.close();}
  serve(req:IncomingMessage,res:ServerResponse){return this.#handler(req,res);}
  capabilities(projectId:string,who:Principal){
    if(this.#config.approved.projectId!==projectId||this.#config.ownerId!==who.id)return {enabled:false,mode:'disabled'};
    this.#current(projectId,who);
    return {enabled:true,mode:'approved-local-site'};
  }
  async open(projectId:string,who:Principal,raw:unknown,headers:IncomingHttpHeaders,reauthorize:Reauthorize){
    const body=asObject(raw);onlyKeys(body,[]);
    await this.#fresh(projectId,who,reauthorize);
    if(typeof headers.authorization!=='string')fail(401,'unauthenticated','Configured owner bearer required');
    const token=randomBytes(32).toString('base64url'),expiresAt=Date.now()+TTL;
    this.#ticket={digest:hash(token),authorization:headers.authorization,expiresAt};this.#expiry();
    const {artifact,pin,manifest}=this.#published;
    return {cookie:COOKIE+'='+token+'; Path='+prefix(pin)+'; HttpOnly; SameSite=Strict; Max-Age=120',
      body:{uri:artifact.uri,pin,expiresAt:new Date(expiresAt).toISOString(),scriptMode:manifest.scriptMode,sourceCommit:this.#config.approved.sourceCommit}};
  }
  async render(projectId:string,who:Principal,raw:unknown,reauthorize:Reauthorize){
    const input=asObject(raw);onlyKeys(input,['width','height']);
    const {width,height}=input;
    if(typeof width!=='number'||typeof height!=='number'||!Number.isInteger(width)||!Number.isInteger(height)||width<240||width>1440||height<240||height>1080)
      fail(400,'invalid_viewport','Use a bounded CSS viewport');
    await this.#fresh(projectId,who,reauthorize);
    if(this.#busy)fail(409,'project_preview_busy','Preview is busy');
    this.#busy=true;
    try{
      await this.#closeFrame();
      const {approved,assets,chromiumPath}=this.#config;
      // Use the actual approved bytes. Evidence capture is a fresh offline
      // browser replay, not an arbitrary opaque iframe's mutable state.
      this.#session=new ProjectPreviewSession({approved,assets,viewport:{width,height},
        authorizeOwner:()=>this.#fresh(projectId,who,reauthorize),...(chromiumPath?{chromiumPath}:{})});
      const {png,...frame}=await this.#session.render();
      if(png.byteLength>2*1024*1024)fail(413,'preview_image_too_large','Use a smaller viewport');
      this.#expiry();
      return {...frame,pngBase64:Buffer.from(png).toString('base64')};
    }catch(error){await this.#closeFrame();throw error;}finally{this.#busy=false;}
  }
  async select(projectId:string,who:Principal,raw:unknown,reauthorize:Reauthorize){
    const input=asObject(raw);onlyKeys(input,['frameDigest','x','y']);
    const {frameDigest,x,y}=input;
    if(typeof frameDigest!=='string'||!/^[a-f0-9]{64}$/.test(frameDigest)||typeof x!=='number'||typeof y!=='number'||!Number.isFinite(x)||!Number.isFinite(y))
      fail(400,'invalid_preview_point','Expected exact rendered frame and CSS point');
    await this.#fresh(projectId,who,reauthorize);
    if(this.#busy)fail(409,'project_preview_busy','Preview is busy');
    if(!this.#session)fail(409,'project_preview_capture_required','Capture this approved project frame first');
    this.#busy=true;
    try{
      const result=await this.#session.select({frameDigest,x,y});
      await this.#fresh(projectId,who,reauthorize);
      return result;
    }catch(error){await this.#closeFrame();throw error;}finally{this.#busy=false;}
  }
  async closeRequest(projectId:string,who:Principal,raw:unknown,reauthorize:Reauthorize){
    const body=asObject(raw);onlyKeys(body,[]);
    await this.#fresh(projectId,who,reauthorize);this.#ticket=null;await this.#closeFrame();return {closed:true};
  }
  async close(){
    this.#closed=true;this.#ticket=null;
    if(this.#timer)clearTimeout(this.#timer);
    await this.#closeFrame();rmSync(this.#root,{recursive:true,force:true});
  }
}
