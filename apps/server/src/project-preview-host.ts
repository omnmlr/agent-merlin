import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { IncomingMessage, IncomingHttpHeaders, ServerResponse } from 'node:http';
import { admitProjectOutput, ProjectPreviewSession, type ApprovedProjectOutput, type Asset } from '@merlin/evidence-runtime';
import { PreviewPublisher, createPreviewHandler, type PreviewPin, type PreviewHandler, type PublishedPreview } from '@merlin/workspace-preview';
import { fail } from './errors.ts';
import { parseSelection,type Selection } from '@merlin/protocol';
import type { CoreStore } from './store.ts';
import type { Authenticator, Principal } from './types.ts';
import { asObject, onlyKeys } from './validation.ts';
import { pointHintBridge } from './project-preview-point.ts';
import { inlineReviewedSite } from './project-preview-inline.ts';

export interface ProjectPreviewHostConfig {
  /** Dedicated host-owned private directory, not a checkout or HTTP input. */
  stagingRoot:string;
  canvasOrigin:string;
  ownerId:string;
  /** Required only for the independently authenticated hosted owner review. */
  ownerScope?:string;
  approved:ApprovedProjectOutput;
  assets:readonly Asset[];
  /** Explicit operator review of the exact app's local JS. Off by default. */
  allowReviewedScripts?:boolean;
  /** Derive a private copy with fixed read-only point-hint bridge. */
  allowPointBridge?:boolean;
  chromiumPath?:string;
  /** Exact reviewed local button vocabulary; only private offline replay. */
  replayClickIds?:readonly string[];
}
type Reauthorize=()=>Promise<Principal>;
export type PrivateProjectFocusHandle={kind:'private-project-focus';token:string;nonce:string;requestId:string;manifestSha:string;revision:number};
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
  #ticket:{digest:string;authorization:string|null;expiresAt:number;nonce:string|null;seen:Set<string>}|null=null;
  #session:ProjectPreviewSession|null=null;
  #busy=false;#closed=false;
  #pointSourceHash:string|null=null;
  #focusReceipt:{handle:PrivateProjectFocusHandle;selection:Selection;expiresAt:number}|null=null;
  #focusGeneration=0;
  #timer:ReturnType<typeof setTimeout>|undefined;
  constructor(store:CoreStore,auth:Authenticator,config:ProjectPreviewHostConfig){
    const hosted=auth.mode==='external'&&auth.provider==='private-owner-review';
    if(auth.mode!=='local-fixture'&&!hosted)throw Error('Approved preview is disabled outside explicit supported owner mode');
    const origin=new URL(config.canvasOrigin);
    if(origin.origin!==config.canvasOrigin||origin.username||origin.password||(hosted?origin.protocol!=='https:'||auth.browserOrigin!==config.canvasOrigin||!config.ownerScope:origin.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(origin.hostname)||config.ownerScope!==undefined))
      throw Error('Approved site preview requires exact configured private owner origin');
    if(!isAbsolute(config.stagingRoot)||realpathSync(config.stagingRoot)!==config.stagingRoot||!lstatSync(config.stagingRoot).isDirectory()||
      (lstatSync(config.stagingRoot).mode&0o077)!==0)throw Error('Preview staging must be an existing canonical private directory');
    const rel=relative(realpathSync(process.cwd()),config.stagingRoot),reverse=relative(config.stagingRoot,realpathSync(process.cwd()));
    if(rel===''||!rel.startsWith('..'+sep)&&rel!=='..'||!reverse.startsWith('..'+sep)&&reverse!=='..')throw Error('Approved preview staging must be separate from Core checkout');
    this.#store=store;this.#auth=auth;
    const admitted=admitProjectOutput(config.approved,config.assets);
    if(!/^\/[A-Za-z0-9_/-]+\.html$/.test(config.approved.entry))throw Error('Project preview needs explicit HTML entry');
    const approved=structuredClone(config.approved);
    const assets=approved.files.map(f=>({path:f.path,bytes:admitted.bundle.resource(f.path)!.bytes}));
    if(config.allowPointBridge&&!config.allowReviewedScripts)throw Error('Point bridge requires exact reviewed script mode');
    const replayClickIds=[...(config.replayClickIds??[])];
    if(replayClickIds.length>64||new Set(replayClickIds).size!==replayClickIds.length||replayClickIds.some(v=>typeof v!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(v))||replayClickIds.length&&!config.allowPointBridge)throw Error('Invalid reviewed local click replay vocabulary');
    this.#config={...config,approved,assets,replayClickIds};
    this.#current(approved.projectId,{id:config.ownerId,canCreateProject:false,...(config.ownerScope?{authScope:config.ownerScope,roleCeiling:'owner' as const}:{})});
    this.#root=mkdtempSync(join(config.stagingRoot,'approved-site-'));
    try{
      const publisher=new PreviewPublisher(this.#root);
      const output=join(this.#root,'output');mkdirSync(output,{mode:0o700});
      // All paths were validated by PinnedBundle and exact reviewed hashes.
      let servedAssets=assets;
      if(config.allowPointBridge){
        const entry=assets.find(f=>f.path===approved.entry)!;
        const html=new TextDecoder('utf-8',{fatal:true}).decode(entry.bytes);
        if((html.match(/<\/body\s*>/gi)??[]).length!==1)throw Error('Reviewed bridge derivative requires exactly one body close');
        const bridgePath=approved.entry.slice(0,approved.entry.lastIndexOf('/')+1)+'merlin-point-bridge.js';
        if(assets.some(a=>a.path===bridgePath))throw Error('Bridge asset path already exists');
        this.#pointSourceHash=hash(entry.bytes.toString('utf8'));
        const bridge=pointHintBridge(config.canvasOrigin,replayClickIds);
        const htmlBytes=inlineReviewedSite(approved.entry,assets,bridge);
        servedAssets=assets.map(f=>f.path===approved.entry?{path:f.path,bytes:htmlBytes}:f).concat({path:bridgePath,bytes:Buffer.from(bridge,'utf8')});
      }
      for(const file of servedAssets){
        const target=join(output,file.path.slice(1));
        mkdirSync(dirname(target),{recursive:true,mode:0o700});
        writeFileSync(target,file.bytes,{mode:0o600,flag:'wx'});
      }
      publisher.registerProject({projectId:approved.projectId,relativeBuildDirectory:'output',entrypoint:approved.entry.slice(1),allowScripts:config.allowReviewedScripts===true});
      this.#published=publisher.publish({projectId:approved.projectId,revision:approved.revision,requiredFiles:servedAssets.map(f=>f.path.slice(1))});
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
    const who=await this.#auth.authenticate(this.#auth.provider==='private-owner-review'?req.headers:{authorization:ticket.authorization??undefined});
    if(!who)return false;
    this.#current(pin.projectId,who);
    return true;
  }
  #invalidateFocus(){this.#focusReceipt=null;this.#focusGeneration++;}
  #expiry(){
    if(this.#timer)clearTimeout(this.#timer);
    this.#timer=setTimeout(()=>{void this.#closeFrame();this.#ticket=null;this.#invalidateFocus();},TTL);this.#timer.unref();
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
    const hosted=this.#auth.provider==='private-owner-review';
    if(hosted?headers.authorization!==undefined:typeof headers.authorization!=='string')fail(401,'unauthenticated','Configured private owner authentication required');
    this.#invalidateFocus();
    const token=randomBytes(32).toString('base64url'),expiresAt=Date.now()+TTL;
    const nonce=this.#config.allowPointBridge?randomBytes(16).toString('hex'):null;
    this.#ticket={digest:hash(token),authorization:hosted?null:headers.authorization as string,expiresAt,nonce,seen:new Set()};this.#expiry();
    const {artifact,pin,manifest}=this.#published;
    return {cookie:COOKIE+'='+token+'; Path='+prefix(pin)+'; HttpOnly; SameSite=Strict; Max-Age=120'+(hosted?'; Secure':''),
      body:{uri:artifact.uri,pin,expiresAt:new Date(expiresAt).toISOString(),scriptMode:manifest.scriptMode,sourceCommit:this.#config.approved.sourceCommit,
        ...(nonce?{pointBridge:{protocol:'merlin.preview.point/v1',nonce,sourceEntrySha256:this.#pointSourceHash,derivedEntrySha256:manifest.files.find(f=>f.path===manifest.entrypoint)!.sha256}}:{})}};
  }
  async render(projectId:string,who:Principal,raw:unknown,reauthorize:Reauthorize){
    const input=asObject(raw);onlyKeys(input,['width','height']);
    const {width,height}=input;
    if(typeof width!=='number'||typeof height!=='number'||!Number.isInteger(width)||!Number.isInteger(height)||width<240||width>1440||height<240||height>1080)
      fail(400,'invalid_viewport','Use a bounded CSS viewport');
    await this.#fresh(projectId,who,reauthorize);
    if(this.#busy)fail(409,'project_preview_busy','Preview is busy');
    this.#busy=true;this.#invalidateFocus();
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
  /** The iframe report is an untrusted read-only hint. Reproduce the approved
   * source (not its derivative or arbitrary current page) with an exact initial
   * viewport and scroll, then require matching independent geometry/identity. */
  async focus(projectId:string,who:Principal,raw:unknown,reauthorize:Reauthorize){
    const input=asObject(raw);onlyKeys(input,['nonce','requestId','manifestSha','revision','x','y','viewport','scroll','target','replayClicks']);
    const {nonce,requestId,manifestSha,revision,x,y}=input;
    const viewport=asObject(input.viewport),scroll=asObject(input.scroll),target=asObject(input.target);
    onlyKeys(viewport,['width','height']);onlyKeys(scroll,['x','y']);onlyKeys(target,['stableId','tag','role','text','rect']);
    const rect=asObject(target.rect);onlyKeys(rect,['x','y','width','height']);
    const goodNumber=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
    const goodInt=(value:unknown,min:number,max:number):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max;
    const {width,height}=viewport,{x:sx,y:sy}=scroll;
    if(typeof requestId!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(requestId)||typeof nonce!=='string'||nonce.length!==32||
      manifestSha!==this.#published.pin.sha256||revision!==this.#published.pin.revision||
      !goodInt(width,240,1440)||!goodInt(height,240,1080)||!goodInt(sx,0,100000)||!goodInt(sy,0,100000)||
      !goodNumber(x)||!goodNumber(y)||x<0||y<0||x>=width||y>=height||
      ![rect.x,rect.y,rect.width,rect.height].every(goodNumber)||typeof target.tag!=='string'||target.tag.length>128||
      ['input','textarea','select'].includes(target.tag)||typeof target.role!=='string'||target.role.length>128||typeof target.text!=='string'||target.text.length>512||
      target.stableId!==null&&(typeof target.stableId!=='string'||target.stableId.length>128))
      fail(400,'invalid_project_preview_hint','Invalid bounded point hint');
    const replayIds=this.#config.replayClickIds??[];
    const replayClicks=input.replayClicks??[];
    if(!Array.isArray(replayClicks)||replayClicks.length>16||replayClicks.some(v=>typeof v!=='string'||!replayIds.includes(v))||replayIds.length>0&&!Array.isArray(input.replayClicks))
      fail(400,'invalid_project_preview_history','Unapproved local interaction history');
    await this.#fresh(projectId,who,reauthorize);
    const ticket=this.#ticket;
    if(!this.#config.allowPointBridge||!ticket?.nonce||ticket.nonce!==nonce||ticket.expiresAt<=Date.now())
      fail(409,'stale_project_preview_hint','Open the exact reviewed project preview again');
    if(this.#busy)fail(409,'project_preview_busy','Preview is busy');
    if(ticket.seen.has(requestId)||ticket.seen.size>=64)fail(409,'project_preview_hint_replayed','Point hint already used or session limit reached');
    ticket.seen.add(requestId);this.#busy=true;this.#invalidateFocus();const generation=this.#focusGeneration;
    let session:ProjectPreviewSession|undefined;
    try{
      const {approved,assets,chromiumPath}=this.#config;
      session=new ProjectPreviewSession({approved,assets,viewport:{width,height},scroll:{x:sx,y:sy},replayClicks:replayClicks as string[],
        authorizeOwner:()=>this.#fresh(projectId,who,reauthorize),...(chromiumPath?{chromiumPath}:{})});
      const frame=await session.render(),result=await session.select({frameDigest:frame.frameDigest,x,y});
      const properties=result.evidence.selection.properties,anchor=result.anchors.find(a=>a.objectId===result.evidence.selection.objectId)?.fingerprint;
      if(!anchor||anchor.tag!==target.tag||anchor.role!==target.role||anchor.stableId!==target.stableId||properties.text!==target.text||
        !(['x','y','width','height'] as const).every(k=>typeof properties[k]==='number'&&typeof rect[k]==='number'&&Math.abs(properties[k]-rect[k])<=1))
        fail(409,'preview_point_mismatch','Current visible target does not match independent reviewed replay');
      await this.#fresh(projectId,who,reauthorize);
      if(this.#ticket!==ticket||ticket.expiresAt<=Date.now()||this.#focusGeneration!==generation)fail(409,'stale_project_preview_hint','Preview session changed');
      const privateFocus:PrivateProjectFocusHandle={kind:'private-project-focus',token:randomBytes(16).toString('hex'),nonce:ticket.nonce,requestId,manifestSha:this.#published.pin.sha256,revision:this.#published.pin.revision};
      // Owner-private read-only selected context. Explicitly omit form values,
      // raw DOM, href, checked/focus state, source paths, screenshots and auth.
      const safeKeys=['x','y','width','height','visible','inViewport','text','role','fontSize','fontWeight','opacity','effectiveOpacity','color','backgroundColor','display','paddingTop','paddingRight','paddingBottom','paddingLeft'];
      const safeProperties=Object.fromEntries(safeKeys.filter(k=>Object.hasOwn(properties,k)).map(k=>[k,properties[k]]));
      if(anchor.name&&anchor.name.length<=512)safeProperties.label=anchor.name;
      const selection=parseSelection({...result.evidence.selection,properties:safeProperties});
      this.#focusReceipt={handle:privateFocus,selection,expiresAt:Math.min(ticket.expiresAt,Date.now()+30_000)};
      return {requestId,previewPin:this.#published.pin,scroll:{x:sx,y:sy},viewport:{width,height},...result,evidence:{...result.evidence,selection:{...result.evidence.selection,properties:{...result.evidence.selection.properties,...(safeProperties.label?{label:safeProperties.label}:{})}}},privateFocus:structuredClone(privateFocus)};
    }finally{await session?.close();this.#busy=false;}
  }
  /** Private, read-only focus for a separately authorized voice session.
   * Called only by a trusted host after authenticating the same current owner.
   * Not a Core surface, not durable, never a shared correction authority. */
  verifyPrivateFocus(projectId:string,who:Principal,rawSelection:unknown):Selection|null{
    try{
      this.#current(projectId,who);
      const receipt=this.#focusReceipt,ticket=this.#ticket;
      if(!receipt||!ticket||receipt.expiresAt<=Date.now()||ticket.expiresAt<=Date.now()||ticket.nonce!==receipt.handle.nonce)return null;
      const input=asObject(rawSelection);onlyKeys(input,['kind','token','nonce','requestId','manifestSha','revision']);
      if(Object.keys(input).length!==6||!Object.entries(receipt.handle).every(([key,value])=>input[key]===value))return null;
      return structuredClone(receipt.selection);
    }catch{return null;}
  }
  async invalidateRequest(projectId:string,who:Principal,raw:unknown,reauthorize:Reauthorize){
    const body=asObject(raw);onlyKeys(body,['nonce','manifestSha','revision']);
    await this.#fresh(projectId,who,reauthorize);
    const ticket=this.#ticket;
    if(!ticket||!ticket.nonce||ticket.nonce!==body.nonce||body.manifestSha!==this.#published.pin.sha256||body.revision!==this.#published.pin.revision)
      fail(409,'stale_project_preview_hint','Preview session changed');
    this.#invalidateFocus();return {invalidated:true};
  }
  async closeRequest(projectId:string,who:Principal,raw:unknown,reauthorize:Reauthorize){
    const body=asObject(raw);onlyKeys(body,[]);
    await this.#fresh(projectId,who,reauthorize);this.#ticket=null;this.#invalidateFocus();await this.#closeFrame();return {closed:true};
  }
  async close(){
    this.#closed=true;this.#ticket=null;this.#invalidateFocus();
    if(this.#timer)clearTimeout(this.#timer);
    await this.#closeFrame();rmSync(this.#root,{recursive:true,force:true});
  }
}
