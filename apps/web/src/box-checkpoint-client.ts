type Mode='fixture'|'live';
export type Checkpoint={projectId:string;artifactId:string;revision:number;filename:string;sha256:string;size:number;mode:Mode;status:'approved'|'archived'|'uncertain'};
export type Candidate=Omit<Checkpoint,'mode'|'status'>&{content:string};
const obj=(value:unknown):Record<string,unknown>=>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid checkpoint response');
  return value as Record<string,unknown>;
};
const sha=async(bytes:Uint8Array<ArrayBuffer>)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
function descriptor(value:unknown,projectId:string){
  const v=obj(value);
  if(v.projectId!==projectId||typeof v.sha256!=='string'||!/^[a-f0-9]{64}$/.test(v.sha256)||
    v.artifactId!=='box-checkpoint-'+v.sha256||typeof v.revision!=='number'||!Number.isSafeInteger(v.revision)||v.revision<0||
    typeof v.size!=='number'||!Number.isSafeInteger(v.size)||v.size<1||v.size>81920||
    v.filename!=='merlin-checkpoint-r'+v.revision+'.json')throw Error('Invalid checkpoint identity');
  return {projectId,artifactId:v.artifactId as string,sha256:v.sha256,revision:v.revision,size:v.size,filename:v.filename as string};
}
function checkpoint(value:unknown,projectId:string,mode:Mode):Checkpoint{
  const v=obj(value);
  if(v.mode!==mode||(v.status!=='approved'&&v.status!=='archived'&&v.status!=='uncertain'))throw Error('Invalid checkpoint status');
  return {...descriptor(v,projectId),mode,status:v.status};
}
function same(a:Pick<Checkpoint,'artifactId'|'revision'|'sha256'|'size'>,b:Pick<Checkpoint,'artifactId'|'revision'|'sha256'|'size'>){
  return a.artifactId===b.artifactId&&a.revision===b.revision&&a.sha256===b.sha256&&a.size===b.size;
}
function evidence(value:unknown,c:Checkpoint,requestId:string,operation:'archive-artifact'|'retrieve-artifact'){
  const v=obj(value),m=obj(v.metrics),refs=v.refs;
  if(v.schema!==1||v.mode!==c.mode||v.provider!=='box'||v.projectId!==c.projectId||v.requestId!==requestId||v.operation!==operation||
    v.result!==(c.mode==='live'?'provider-response-validated':'synthetic-fixture')||
    !Array.isArray(refs)||refs.length!==1||obj(refs[0]).id!==c.artifactId||obj(refs[0]).revision!==c.revision||obj(refs[0]).sha256!==c.sha256||
    m.bytes!==c.size||m[operation==='archive-artifact'?'metadataVerified':'digestVerified']!==true)throw Error('Checkpoint receipt did not verify');
}
export class BoxCheckpointClient{
  readonly projectId:string;
  private readonly token:string;
  private readonly request:typeof fetch;
  constructor(projectId:string,token:string,request:typeof fetch){
    this.projectId=projectId;this.token=token;this.request=request;
  }
  private async call(path:string,body?:unknown,signal?:AbortSignal){
    const headers=new Headers({Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'})});
    if(this.token)headers.set('Authorization','Bearer '+this.token);
    const response=await this.request('/api/projects/'+encodeURIComponent(this.projectId)+'/sponsors'+path,{credentials:'same-origin',cache:'no-store',redirect:'error',headers,signal,
      method:body===undefined?'GET':'POST',...(body===undefined?{}:{body:JSON.stringify(body)})});
    if(!response.ok)throw Error(response.status===409?'Checkpoint changed or needs reconciliation. Refresh before making another request.':'Box checkpoint request did not complete.');
    return obj(await response.json());
  }
  async mode(signal?:AbortSignal):Promise<Mode|null>{
    try{const r=await this.call('',undefined,signal);return r.enabled===true&&r.box===true&&(r.mode==='live'||r.mode==='fixture')?r.mode:null;}catch{return null;}
  }
  async list(mode:Mode,signal?:AbortSignal){
    const r=await this.call('/artifacts/checkpoints',undefined,signal);
    if(!Array.isArray(r.checkpoints)||r.checkpoints.length>50)throw Error('Invalid checkpoint list');
    return r.checkpoints.map(v=>checkpoint(v,this.projectId,mode));
  }
  async prepare(signal?:AbortSignal):Promise<Candidate>{
    const v=obj((await this.call('/artifacts/checkpoints/prepare',{},signal)).candidate),c=descriptor(v,this.projectId);
    if(typeof v.content!=='string')throw Error('Missing checkpoint content');
    const bytes=new TextEncoder().encode(v.content);
    if(bytes.length!==c.size||await sha(bytes)!==c.sha256)throw Error('Checkpoint preview integrity failed');
    return {...c,content:v.content};
  }
  async approve(c:Candidate,mode:Mode,signal?:AbortSignal){
    const r=checkpoint((await this.call('/artifacts/checkpoints/approve',{expectedProjectRevision:c.revision,sha256:c.sha256,confirm:true},signal)).checkpoint,this.projectId,mode);
    if(!same(c,r))throw Error('Checkpoint approval did not match preview');
    return r;
  }
  async archive(c:Checkpoint,signal?:AbortSignal){
    const requestId=crypto.randomUUID(),r=await this.call('/artifacts/checkpoints/archive',{requestId,artifactId:c.artifactId,expectedRevision:c.revision},signal);
    const out=checkpoint(r.checkpoint,this.projectId,c.mode);
    if(!same(c,out)||out.status!=='archived')throw Error('Archive receipt did not match checkpoint');
    evidence(r.evidence,out,requestId,'archive-artifact');
    return out;
  }
  async retrieve(c:Checkpoint,signal?:AbortSignal){
    const requestId=crypto.randomUUID(),r=await this.call('/artifacts/checkpoints/retrieve',{requestId,artifactId:c.artifactId,expectedRevision:c.revision},signal);
    const out=checkpoint(r.checkpoint,this.projectId,c.mode);
    if(!same(c,out)||out.status!=='archived')throw Error('Recovery response did not match checkpoint');
    evidence(r.evidence,out,requestId,'retrieve-artifact');
    if(typeof r.bytesBase64!=='string'||r.bytesBase64.length>109228||!/^[A-Za-z0-9+/]+={0,2}$/.test(r.bytesBase64))throw Error('Invalid checkpoint file');
    const bytes=Uint8Array.from(atob(r.bytesBase64),v=>v.charCodeAt(0));
    if(bytes.byteLength!==c.size||await sha(bytes)!==c.sha256)throw Error('Recovered checkpoint integrity failed');
    return bytes;
  }
}
