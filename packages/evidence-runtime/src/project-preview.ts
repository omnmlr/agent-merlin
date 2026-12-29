import { randomUUID } from 'node:crypto';
import { parseId, parseRevision } from '@merlin/protocol';
import type { Candidate } from '@merlin/intent';
import { PinnedBundle, sha256, type Asset } from './bundle.js';
import { ChromiumEvidenceRuntime, type Viewport } from './runtime.js';

/** This input belongs to the operator's reviewed local build registration,
 * never an HTTP request or an agent instruction. No paths on the host, URLs,
 * shell commands, provider credentials, or arbitrary browser code enter it. */
export interface ApprovedProjectOutput {
  projectId: string;
  surfaceId: string;
  title: string;
  sourceCommit: string;
  entry: string;
  revision: number;
  projectRevision: number;
  files: readonly { path: string; sha256: string }[];
}
export interface ProjectPreviewFrame {
  pin: Candidate;
  sourceCommit: string;
  viewport: Viewport;
  frameDigest: string;
  png: Uint8Array;
}
type Guard = () => boolean | Promise<boolean>;
type SelectionRequest = {frameDigest:string; x:number; y:number};
const digest = (s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
function requireThat(value:unknown,msg:string):asserts value { if(!value) throw Error(msg); }

/** Accept only reviewed files with exact byte hashes. A source commit label
 * is recorded provenance, not proof of Git authenticity: host must verify
 * commit/build identity before constructing this object. */
export function admitProjectOutput(approved:ApprovedProjectOutput,assets:readonly Asset[]) {
  requireThat(typeof approved.sourceCommit==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(approved.sourceCommit),'Invalid source revision');
  parseId(approved.projectId);parseId(approved.surfaceId);parseRevision(approved.projectRevision);parseRevision(approved.revision);
  requireThat(typeof approved.title==='string'&&approved.title.length>0&&approved.title.length<=140,'Invalid preview title');
  requireThat(approved.files.length>0&&approved.files.length<=128&&approved.files.length===assets.length,'Unexpected output file count');
  const hashes=new Map<string,string>();
  for(const file of approved.files){
    requireThat(typeof file.path==='string'&&digest(file.sha256)&&!hashes.has(file.path),'Invalid or duplicate approved file');
    hashes.set(file.path,file.sha256);
  }
  let total=0;
  const copied:Asset[]=assets.map(asset=>{
    requireThat(asset.bytes instanceof Uint8Array&&asset.bytes.byteLength<=8*1024*1024,'Invalid preview file size');
    total+=asset.bytes.byteLength;requireThat(total<=16*1024*1024,'Preview byte limit');
    requireThat(hashes.has(asset.path),'Unapproved preview output');
    const bytes=Buffer.from(asset.bytes);
    requireThat(sha256(bytes)===hashes.get(asset.path),'Approved output digest mismatch');
    hashes.delete(asset.path);
    return {path:asset.path,bytes};
  });
  requireThat(!hashes.size,'Missing approved output');
  const bundle=new PinnedBundle(approved.entry,copied);
  const pin:Candidate={projectId:approved.projectId,projectRevision:approved.projectRevision,surfaceId:approved.surfaceId,
    initialRevision:approved.revision,artifact:bundle.artifact('project-preview-'+bundle.digest,approved.revision)};
  return {bundle,pin,sourceCommit:approved.sourceCommit,title:approved.title};
}

type Output=ReturnType<typeof admitProjectOutput>;
/** One private owner-scoped render/point session. The host maps an active
 * authenticated owner/project to one instance and reauthorizes each call,
 * including before returning private frame bytes. Fixed local viewport,
 * exact pinned bundle; no credentialed or arbitrary remote browsing.
 * This class supplies evidence, not edit, deploy, or correction authority. */
export class ProjectPreviewSession {
  #output:Output;
  #guard:Guard;
  #driver:ChromiumEvidenceRuntime;
  #chromiumPath:string|undefined;
  #scroll:{x:number;y:number}|undefined;
  #replayClicks:readonly string[];
  #viewport:Viewport;
  #ready=false;
  #busy=false;
  #closed=false;
  #frameDigest:string|null=null;
  constructor(config:{approved:ApprovedProjectOutput;assets:readonly Asset[];viewport:Viewport;authorizeOwner:Guard;chromiumPath?:string;scroll?:{x:number;y:number};replayClicks?:readonly string[]}){
    requireThat(typeof config.authorizeOwner==='function','Owner authorization required');
    this.#guard=config.authorizeOwner;
    this.#viewport=structuredClone(config.viewport);
    this.#output=admitProjectOutput(config.approved,config.assets);
    this.#chromiumPath=config.chromiumPath;this.#scroll=config.scroll?structuredClone(config.scroll):undefined;this.#replayClicks=[...(config.replayClicks??[])];
    this.#driver=this.#newDriver();
  }
  #newDriver(){
    const output=this.#output;
    return new ChromiumEvidenceRuntime({setupId:'project-preview',projectId:output.pin.projectId,surfaceId:output.pin.surfaceId,
      title:output.title,bundle:output.bundle,pin:output.pin,viewport:this.#viewport,
      ...(this.#chromiumPath?{chromiumPath:this.#chromiumPath}:{}),...(this.#scroll?{scroll:this.#scroll}:{}),replayClicks:this.#replayClicks});
  }
  async #authorize(){
    requireThat(!this.#closed&&await this.#guard(),'Current project owner authorization required');
    requireThat(!this.#closed,'Preview session closed');
  }
  async #run<T>(fn:()=>Promise<T>):Promise<T>{
    requireThat(!this.#busy&&!this.#closed,'Preview unavailable or busy');
    this.#busy=true;
    try{
      await this.#authorize();
      const result=await fn();
      await this.#authorize();
      return result;
    }catch(error){
      // A failed/uncertain capture can't leave a recent frame usable.
      this.#frameDigest=null;
      this.#ready=false;
      await this.#driver.close();
      throw error;
    }finally{this.#busy=false;}
  }
  async render():Promise<ProjectPreviewFrame>{
    return this.#run(async()=>{
      if(!this.#ready){this.#driver=this.#newDriver();await this.#driver.reset(this.#driver.setupId,this.#output.pin);this.#ready=true;}
      const shot=await this.#driver.snapshot(true);
      requireThat(shot.png&&shot.pngDigest,'Actual preview image unavailable');
      this.#frameDigest=shot.pngDigest;
      return {pin:structuredClone(this.#output.pin),sourceCommit:this.#output.sourceCommit,viewport:structuredClone(this.#viewport),
        frameDigest:shot.pngDigest,png:new Uint8Array(shot.png)};
    });
  }
  /** CSS px in the rendered image, not page/document or screen coordinates.
   * Dynamic or changed images fail rather than binding a neighboring object.
   * Fresh screenshot and point are verified before a canonical observation
   * and baseline anchors are handed to the host's existing approval path. */
  async select(request:SelectionRequest){
    const {frameDigest,x,y}=request;
    requireThat(digest(frameDigest)&&Number.isFinite(x)&&Number.isFinite(y)&&x>=0&&y>=0&&x<this.#viewport.width&&y<this.#viewport.height,'Invalid point');
    return this.#run(async()=>{
      requireThat(this.#ready&&this.#frameDigest===frameDigest,'Stale or missing preview frame');
      const before=await this.#driver.snapshot(true);
      requireThat(before.pngDigest===frameDigest,'Preview changed since rendering');
      const logicalId='point-'+randomUUID();
      await this.#driver.captureAt(logicalId,{x,y});
      const evidence=await this.#driver.captureObservation(logicalId);
      const after=await this.#driver.snapshot(true);
      requireThat(after.pngDigest===frameDigest,'Preview changed while selecting');
      const result={frameDigest,sourceCommit:this.#output.sourceCommit,evidence,anchors:this.#driver.anchors()};
      this.#frameDigest=null; // one frame, one selection; render again to select
      this.#ready=false;await this.#driver.close();
      return result;
    });
  }
  async close(){
    this.#closed=true;this.#ready=false;this.#frameDigest=null;
    await this.#driver.close();
  }
}
