/** A private owned-bundle preview is not an arbitrary URL renderer. Its
 * access URI must match the exact Core-issued project/revision/digest. */
type Pin={projectId:string;revision:number;sha256:string};
export type PointBridge={protocol:'merlin.preview.point/v1';nonce:string;sourceEntrySha256:string;derivedEntrySha256:string};
export type OwnedPreviewAccess={uri:string;pin:Pin;expiresAt:number;scriptMode:'disabled'|'trusted-fixture';sourceCommit:string;pointBridge?:PointBridge};
export type PrivateProjectFocus={kind:'private-project-focus';token:string;nonce:string;requestId:string;manifestSha:string;revision:number};
export type PointHint={nonce:string;requestId:string;manifestSha:string;revision:number;x:number;y:number;viewport:{width:number;height:number};scroll:{x:number;y:number};target:{stableId:string|null;tag:string;role:string;text:string;rect:{x:number;y:number;width:number;height:number}};replayClicks?:string[]};
const obj=(v:unknown)=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const sha=(v:unknown,n:number):v is string=>typeof v==='string'&&new RegExp('^[0-9a-f]{'+n+'}$').test(v);
const projectKey=(id:string)=>{if(!/^[A-Za-z0-9_-]{1,128}$/.test(id))throw Error('Invalid project');return id;};
export function parseOwnedPreviewAccess(value:unknown,projectId:string):OwnedPreviewAccess{
  const r=obj(value),p=obj(r.pin),id=projectKey(projectId);
  const expiresAt=typeof r.expiresAt==='string'?Date.parse(r.expiresAt):NaN;
  if(p.projectId!==id||typeof p.revision!=='number'||!Number.isSafeInteger(p.revision)||p.revision<0||!sha(p.sha256,64)||
    typeof r.uri!=='string'||!r.uri.startsWith('/preview/'+id+'/'+p.revision+'/'+p.sha256+'/')||
    !Number.isFinite(expiresAt)||expiresAt<=Date.now()||expiresAt>Date.now()+125_000||
    !sha(r.sourceCommit,40)&&!sha(r.sourceCommit,64)||r.scriptMode!=='disabled'&&r.scriptMode!=='trusted-fixture')throw Error('Invalid project preview');
  const u=new URL(r.uri,'https://merlin.invalid');
  if(u.origin!=='https://merlin.invalid'||u.pathname!==r.uri||u.search||u.hash||u.pathname.includes('%')||u.pathname.includes('\\'))throw Error('Invalid project preview path');
  let pointBridge:PointBridge|undefined;
  if(r.pointBridge!==undefined){const b=obj(r.pointBridge);if(r.scriptMode!=='trusted-fixture'||b.protocol!=='merlin.preview.point/v1'||!sha(b.nonce,32)||!sha(b.sourceEntrySha256,64)||!sha(b.derivedEntrySha256,64))throw Error('Invalid preview bridge');pointBridge={protocol:b.protocol,nonce:b.nonce,sourceEntrySha256:b.sourceEntrySha256,derivedEntrySha256:b.derivedEntrySha256};}
  return {uri:r.uri,pin:{projectId:id,revision:p.revision,sha256:p.sha256},expiresAt,scriptMode:r.scriptMode,sourceCommit:r.sourceCommit,...(pointBridge?{pointBridge}:{})};
}
const bounded=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
const short=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length<=max;
export function parsePointHint(value:unknown,access:OwnedPreviewAccess):PointHint|null{
  const r=obj(value),v=obj(r.viewport),s=obj(r.scroll),t=obj(r.target),b=obj(t.rect);
  if(!access.pointBridge||r.type!=='merlin.preview.point/v1/hint'||r.nonce!==access.pointBridge.nonce||r.manifestSha!==access.pin.sha256||r.revision!==access.pin.revision||
    typeof r.requestId!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(r.requestId)||
    !bounded(v.width,240,1440)||!Number.isInteger(v.width)||!bounded(v.height,240,1080)||!Number.isInteger(v.height)||
    !bounded(r.x,0,v.width-0.001)||!bounded(r.y,0,v.height-0.001)||!bounded(s.x,0,100000)||!Number.isInteger(s.x)||!bounded(s.y,0,100000)||!Number.isInteger(s.y)||
    (t.stableId!==null&&(!short(t.stableId,128)||!t.stableId))||!short(t.tag,128)||!short(t.role,128)||!short(t.text,512)||
    !bounded(b.x,-100000,100000)||!bounded(b.y,-100000,100000)||!bounded(b.width,0.001,100000)||!bounded(b.height,0.001,100000))return null;
  if(r.replayClicks!==undefined&&(!Array.isArray(r.replayClicks)||r.replayClicks.length>16||r.replayClicks.some(v=>typeof v!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(v))))return null;
  return {nonce:access.pointBridge.nonce,requestId:r.requestId,manifestSha:access.pin.sha256,revision:access.pin.revision,x:r.x,y:r.y,viewport:{width:v.width,height:v.height},scroll:{x:s.x,y:s.y},target:{stableId:t.stableId,tag:t.tag,role:t.role,text:t.text,rect:{x:b.x,y:b.y,width:b.width,height:b.height}},...(Array.isArray(r.replayClicks)?{replayClicks:[...r.replayClicks] as string[]}:{})};
}
export type VerifiedProjectFocus={label:string;objectId:string;surfaceId:string;surfaceRevision:number;frameDigest:string;privateFocus:PrivateProjectFocus;rect:PointHint["target"]["rect"]};
function parseFocusReceipt(raw:unknown,access:OwnedPreviewAccess,hint:PointHint):VerifiedProjectFocus{
  const r=obj(raw),p=obj(r.previewPin),e=obj(r.evidence),v=obj(r.viewport),s=obj(r.scroll),selection=obj(e.selection),surface=obj(e.surface),properties=obj(selection.properties);
  if(r.requestId!==hint.requestId||p.projectId!==access.pin.projectId||p.revision!==access.pin.revision||p.sha256!==access.pin.sha256||r.sourceCommit!==access.sourceCommit||
     v.width!==hint.viewport.width||v.height!==hint.viewport.height||!bounded(s.x,Math.max(0,hint.scroll.x-1),hint.scroll.x+1)||!bounded(s.y,Math.max(0,hint.scroll.y-1),hint.scroll.y+1)||!sha(r.frameDigest,64)||
     selection.projectId!==access.pin.projectId||selection.surfaceId!==surface.id||selection.surfaceRevision!==access.pin.revision||surface.revision!==access.pin.revision||
     !short(selection.surfaceId,128)||!short(selection.objectId,128))throw Error('Unverified project focus');
  const f=obj(r.privateFocus);if(f.kind!=='private-project-focus'||!sha(f.token,32)||f.nonce!==hint.nonce||f.requestId!==hint.requestId||f.manifestSha!==hint.manifestSha||f.revision!==hint.revision)throw Error('Invalid private focus handle');
  const privateFocus:PrivateProjectFocus={kind:f.kind,token:f.token,nonce:hint.nonce,requestId:hint.requestId,manifestSha:hint.manifestSha,revision:hint.revision};
  const label=short(properties.label,512)&&properties.label.trim()?properties.label:short(properties.text,512)&&properties.text.trim()?properties.text:hint.target.text.trim()||hint.target.tag;
  return {label:label.slice(0,100),objectId:selection.objectId,surfaceId:selection.surfaceId,surfaceRevision:access.pin.revision,frameDigest:r.frameDigest,privateFocus,rect:{...hint.target.rect}};
}
export class OwnedProjectPreviewClient{
  readonly #token:string;readonly #request:typeof fetch;
  constructor(token:string,request:typeof fetch){this.#token=token;this.#request=request;}
  async #call(projectId:string,action:string,method:'GET'|'POST',signal?:AbortSignal,body:unknown={}){
    const headers=new Headers({Accept:'application/json',...(method==='POST'?{'Content-Type':'application/json'}:{})});
    if(this.#token)headers.set('Authorization','Bearer '+this.#token);
    const path='/api/projects/'+encodeURIComponent(projectKey(projectId))+'/project-preview'+action;
    const response=await this.#request(path,{method,headers,body:method==='POST'?JSON.stringify(body):undefined,credentials:'same-origin',cache:'no-store',redirect:'error',signal});
    if(!response.ok||!response.headers.get('content-type')?.includes('json'))throw Error('Project preview unavailable');
    return obj(await response.json());
  }
  async enabled(projectId:string,signal?:AbortSignal){try{const r=await this.#call(projectId,'','GET',signal);return r.enabled===true&&r.mode==='approved-local-site';}catch{return false;}}
  async open(projectId:string,signal?:AbortSignal){return parseOwnedPreviewAccess(await this.#call(projectId,'/open','POST',signal),projectId);}
  async focus(access:OwnedPreviewAccess,hint:PointHint,signal?:AbortSignal){return parseFocusReceipt(await this.#call(access.pin.projectId,'/focus','POST',signal,hint),access,hint);}
  async invalidate(access:OwnedPreviewAccess){if(!access.pointBridge)return;const r=await this.#call(access.pin.projectId,'/invalidate','POST',undefined,{nonce:access.pointBridge.nonce,manifestSha:access.pin.sha256,revision:access.pin.revision});if(r.invalidated!==true)throw Error('Project focus invalidation unconfirmed');}
  async close(projectId:string,signal?:AbortSignal){const r=await this.#call(projectId,'/close','POST',signal);if(r.closed!==true)throw Error('Project preview close unconfirmed');}
}
