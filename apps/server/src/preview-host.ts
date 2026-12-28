import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { lstatSync,mkdirSync,mkdtempSync,readdirSync,realpathSync,renameSync,rmSync,unlinkSync,writeFileSync } from 'node:fs';
import type { IncomingHttpHeaders,IncomingMessage,ServerResponse } from 'node:http';
import { isAbsolute,join,relative,resolve,sep } from 'node:path';
import { PreviewPublisher,createPreviewHandler,makePreviewSurface } from '@merlin/workspace-preview';
import type { PreviewHandler,PreviewPin,PublishedPreview } from '@merlin/workspace-preview';
import type { Authenticator,Principal } from './types.ts';
import type { CoreStore } from './store.ts';
import type { ManagedAgentManager } from './managed-agents.ts';
import { CoreError,fail } from './errors.ts';
import { asObject,fingerprint,id,jsonObject,onlyKeys,revision,str } from './validation.ts';
import { MANAGED_PREVIEW_ENTRYPOINT,MANAGED_PREVIEW_SURFACE_ID } from './preview-contract.ts';
import type { ManagedPreviewReceipt } from './preview-contract.ts';

export interface WorkspacePreviewHostConfig {
  /** Operator-owned, private root outside Core checkout and managed workspace. */
  stagingRoot:string;
  /** Exact Canvas origin serving both app and /preview/ through trusted ingress. */
  canvasOrigin:string;
}
type Reauthorize=()=>Promise<Principal>;
type PreviewTicket={pin:PreviewPin;ownerId:string;headers:{authorization:string};expiresAt:number;timer:ReturnType<typeof setTimeout>};
const TICKET_COOKIE='merlin-fixture-preview';
const TICKET_MS=120_000,MAX_TICKETS=128;
const sha=(data:string|Uint8Array)=>createHash('sha256').update(data).digest('hex');
function within(root:string,target:string):boolean{
  const rel=relative(root,target);return rel===''||!(rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel));
}
function isolated(a:string,b:string){return !within(a,b)&&!within(b,a);}
function privateDirectory(path:string):void{
  const info=lstatSync(path);
  if(realpathSync(path)!==path||!info.isDirectory()||info.isSymbolicLink()||(info.mode&0o077)!==0)
    throw new Error('Preview staging must be a canonical private directory (0700)');
}
function samePin(a:PreviewPin,b:PreviewPin){return a.projectId===b.projectId&&a.revision===b.revision&&a.sha256===b.sha256;}
function pinPath(pin:PreviewPin){return '/preview/'+pin.projectId+'/'+pin.revision+'/'+pin.sha256+'/';}
function parseDigest(value:unknown):string{if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))fail(400,'invalid_digest','Expected exact preview manifest SHA256');return value;}
function fixtureCookie(headers:IncomingHttpHeaders):string|null{
  const raw=headers.cookie;if(typeof raw!=='string'||raw.length>8192)return null;
  const values=raw.split(';').map(x=>x.trim()).filter(x=>x.startsWith(TICKET_COOKIE+'='));
  if(values.length!==1)return null;
  const value=values[0]!.slice(TICKET_COOKIE.length+1);return /^[A-Za-z0-9_-]{43}$/.test(value)?value:null;
}

/** A single explicit fixture publication path. External auth can serve
 * retained scoped pins after independent verification, not publish live work. */
export class WorkspacePreviewHost {
  #store:CoreStore;#auth:Authenticator;#managed:ManagedAgentManager|null;#root:string;#instance:string;
  #origin:string;#secureCookie:boolean;#publisher:PreviewPublisher;#serve:PreviewHandler;
  #registered=new Map<string,string>();#tickets=new Map<string,PreviewTicket>();
  constructor(store:CoreStore,auth:Authenticator,managed:ManagedAgentManager|null,config:WorkspacePreviewHostConfig){
    this.#store=store;this.#auth=auth;this.#managed=managed;
    const origin=new URL(config.canvasOrigin);
    if(origin.origin!==config.canvasOrigin||origin.username||origin.password||!['http:','https:'].includes(origin.protocol))
      throw new Error('Configure an exact Canvas origin for previews');
    if(auth.mode==='local-fixture'&&!['localhost','127.0.0.1','[::1]'].includes(origin.hostname))
      throw new Error('Synthetic preview tickets are loopback-only');
    if(auth.mode==='external'&&origin.protocol!=='https:')throw new Error('External preview authorization requires HTTPS Canvas origin');
    this.#origin=origin.origin;this.#secureCookie=origin.protocol==='https:';
    if(!isAbsolute(config.stagingRoot))throw new Error('Preview staging needs an absolute private path');
    this.#root=resolve(config.stagingRoot);
    managed?.assertPreviewStagingIsolation(this.#root);
    if(!isolated(this.#root,realpathSync(process.cwd())))throw new Error('Preview staging must be separate from Core checkout');
    mkdirSync(this.#root,{recursive:true,mode:0o700});privateDirectory(this.#root);
    this.#instance=mkdtempSync(join(this.#root,'merlin-preview-'));privateDirectory(this.#instance);
    try{
      this.#publisher=new PreviewPublisher(this.#instance);
      // Rehydrate exact immutable stored bytes. A mismatch is a startup
      // failure, never a silent replacement from current workspace files.
      for(const stored of this.#store.listManagedPreviewPins()){
        const pin=stored.published.pin,artifact=stored.surface.artifact;
        if(stored.surface.projectId!==pin.projectId||
          stored.surface.id!==MANAGED_PREVIEW_SURFACE_ID||stored.surface.revision!==pin.revision||!artifact||
          fingerprint(jsonObject(artifact))!==fingerprint(jsonObject(stored.published.artifact))||
          fingerprint(jsonObject(stored.surface.state.lineage))!==fingerprint(jsonObject({...stored.lineage,htmlSha256:sha(stored.htmlBytes)})))
            throw new Error('Stored preview pin is inconsistent');
        const restored=this.#stage(pin.projectId,pin.revision,stored.htmlBytes);
        if(fingerprint(jsonObject(restored))!==fingerprint(jsonObject(stored.published)))throw new Error('Stored preview bytes do not restore exact manifest');
      }
      this.#serve=createPreviewHandler({publisher:this.#publisher,origin:this.#origin,authorize:(request,pin)=>this.#authorizePreview(request,pin)});
      if(auth.mode==='local-fixture'&&managed?.mode()==='fixture')managed.enableFixturePreviewCapture();
    }catch(error){rmSync(this.#instance,{recursive:true,force:true});throw error;}
  }
  #stage(projectId:string,revision:number,bytes:Buffer):PublishedPreview{
    privateDirectory(this.#instance);
    let directory=this.#registered.get(projectId);
    if(!directory){
      id(projectId,'projectId');
      const name='project-'+sha(projectId).slice(0,32);
      directory=join(this.#instance,name);mkdirSync(directory,{mode:0o700});privateDirectory(directory);
      this.#publisher.registerProject({projectId,relativeBuildDirectory:name,entrypoint:MANAGED_PREVIEW_ENTRYPOINT,allowScripts:false});
      this.#registered.set(projectId,directory);
    }
    privateDirectory(directory);
    // The publisher scans only this host-owned staging directory. Do not
    // allow unknown entries or ever register the managed worker workspace.
    if(readdirSync(directory).some(entry=>entry!==MANAGED_PREVIEW_ENTRYPOINT))throw new Error('Unexpected preview staging entry');
    const temp=join(directory,'staging-'+randomUUID()),dest=join(directory,MANAGED_PREVIEW_ENTRYPOINT);
    try{writeFileSync(temp,bytes,{flag:'wx',mode:0o600});renameSync(temp,dest);}
    finally{try{unlinkSync(temp);}catch{/* already renamed */}}
    if(readdirSync(directory).length!==1)throw new Error('Unexpected preview staging contents');
    return this.#publisher.publish({projectId,revision,requiredFiles:[MANAGED_PREVIEW_ENTRYPOINT]});
  }
  #currentOwner(projectId:string,principal:Principal):void{
    if(this.#store.projectScope(projectId)!==(principal.authScope??null)||this.#auth.mode==='external'&&!principal.authScope)
      fail(404,'project_not_found','Project not found');
    this.#store.requireRole(projectId,principal.id,['owner']);
    if(principal.roleCeiling!==undefined&&principal.roleCeiling!=='owner')fail(403,'forbidden','Current owner authorization required');
  }
  async #fresh(projectId:string,who:Principal,reauthorize:Reauthorize){
    const current=await reauthorize();
    if(current.id!==who.id||current.authScope!==who.authScope)fail(401,'unauthenticated','Authentication identity changed');
    this.#currentOwner(projectId,current);
  }
  #prune(){const now=Date.now();for(const [key,t] of this.#tickets)if(t.expiresAt<=now){clearTimeout(t.timer);this.#tickets.delete(key);}}
  async #authorizePreview(req:IncomingMessage,pin:PreviewPin):Promise<boolean>{
    this.#prune();
    let who:Principal|null=null;
    if(this.#auth.mode==='external'||req.headers.authorization!==undefined){
      // Existing external/WorkOS Authenticator performs signature, session,
      // tenant and current provider membership verification on every asset.
      who=await this.#auth.authenticate(req.headers);
    }else{
      const token=fixtureCookie(req.headers),ticket=token?this.#tickets.get(sha(token)):undefined;
      if(!ticket||!samePin(ticket.pin,pin)||ticket.expiresAt<=Date.now())return false;
      // Fixture-only ephemeral ticket rechecks the original configured local
      // bearer identity. No token/credential is stored in SQLite or URLs.
      who=await this.#auth.authenticate(ticket.headers);
      if(!who||who.id!==ticket.ownerId)return false;
    }
    if(!who)return false;
    this.#currentOwner(pin.projectId,who);
    return this.#store.hasManagedPreviewPin(pin.projectId,who.id,pin)&&!!this.#publisher.lookup(pin);
  }
  serve(req:IncomingMessage,res:ServerResponse):Promise<boolean>{return this.#serve(req,res);}
  capabilities(projectId:string,who:Principal){
    this.#currentOwner(projectId,who);
    return {enabled:true,publishEnabled:this.#auth.mode==='local-fixture'&&this.#managed?.mode()==='fixture',mode:this.#auth.mode==='local-fixture'?'fixture':'serve-only'};
  }
  async publish(projectId:string,who:Principal,raw:unknown,reauthorize:Reauthorize):Promise<ManagedPreviewReceipt>{
    const body=asObject(raw);onlyKeys(body,['requestId','sessionId','expectedTurnId','expectedRevision']);
    const requestId=id(body.requestId,'requestId'),sessionId=id(body.sessionId,'sessionId'),turnId=str(body.expectedTurnId,'expectedTurnId',180);
    if(/[\x00-\x1f\x7f]/.test(turnId))fail(400,'invalid_turn','Invalid expected turn ID');
    const expectedRevision=body.expectedRevision===null?null:revision(body.expectedRevision,'expectedRevision');
    await this.#fresh(projectId,who,reauthorize);
    if(this.#auth.mode!=='local-fixture'||this.#managed?.mode()!=='fixture')fail(503,'preview_fixture_only','Only the configured synthetic worker can publish a preview');
    const input={projectId,ownerId:who.id,requestId,sessionId,turnId,expectedRevision};
    const first=this.#store.prepareManagedPreview(input);
    if(first.replay){
      if(!this.#publisher.lookup(first.replay.pin))fail(503,'preview_storage_unavailable','Exact existing preview pin cannot be restored');
      return first.replay;
    }
    return this.#managed.withCompletedFixturePreview(projectId,who,sessionId,turnId,reauthorize,captured=>{
      const prepared=this.#store.prepareManagedPreview(input);
      if(prepared.replay)return prepared.replay;
      if(!isolated(this.#root,captured.workspaceRoot)||!isolated(this.#root,captured.privateStateRoot))
        fail(503,'preview_staging_unsafe','Preview staging must be separate from worker workspace and private session storage');
      this.#store.orchestration.authorizePublication(projectId,who.id,captured.lineage,captured.bytes);
      try{
        const published=this.#stage(projectId,prepared.revision,captured.bytes);
        const base=makePreviewSurface(this.#publisher,published.pin,{surfaceId:MANAGED_PREVIEW_SURFACE_ID,title:'Managed worker preview'});
        const surface={...base,state:{...base.state,lineage:{...captured.lineage,htmlSha256:sha(captured.bytes)}}};
        return this.#store.commitManagedPreview({...input,lineage:captured.lineage,published,surface,htmlBytes:captured.bytes});
      }catch(error){
        if(error instanceof CoreError)throw error;
        fail(409,'preview_publication_failed','Exact preview snapshot could not be safely published; do not substitute a different revision');
      }
    });
  }
  async issueFixtureTicket(projectId:string,who:Principal,raw:unknown,headers:IncomingHttpHeaders,reauthorize:Reauthorize){
    if(this.#auth.mode!=='local-fixture')fail(404,'not_found','External auth uses its existing verified session cookie');
    const body=asObject(raw);onlyKeys(body,['revision','sha256']);
    const pin:PreviewPin={projectId,revision:revision(body.revision,'revision'),sha256:parseDigest(body.sha256)};
    await this.#fresh(projectId,who,reauthorize);
    const pinned=this.#publisher.lookup(pin);
    if(!pinned||!this.#store.hasManagedPreviewPin(projectId,who.id,pin))fail(404,'preview_not_found','Exact preview pin not found');
    if(typeof headers.authorization!=='string')fail(401,'unauthenticated','Configured local fixture bearer authentication required');
    this.#prune();if(this.#tickets.size>=MAX_TICKETS)fail(429,'preview_ticket_limit','Too many active preview access tickets');
    const token=randomBytes(32).toString('base64url'),expiresAt=Date.now()+TICKET_MS;
    const key=sha(token),timer=setTimeout(()=>this.#tickets.delete(key),TICKET_MS);timer.unref();
    this.#tickets.set(key,{pin,ownerId:who.id,headers:{authorization:headers.authorization},expiresAt,timer});
    const cookie=TICKET_COOKIE+'='+token+'; Path='+pinPath(pin)+'; HttpOnly; SameSite=Strict; Max-Age='+TICKET_MS/1000+(this.#secureCookie?'; Secure':'');
    return {cookie,body:{uri:pinned.artifact.uri,expiresAt:new Date(expiresAt).toISOString()}};
  }
  close():void{for(const ticket of this.#tickets.values())clearTimeout(ticket.timer);this.#tickets.clear();rmSync(this.#instance,{recursive:true,force:true});}
}
