import type { Selection } from './types.ts';
import {parsePublicWorkspaceAction,type PublicWorkspaceAction,type PublicPreviewSelection} from './public-repository.ts';
import type { PrivateProjectFocus } from './owned-project-client.ts';
export type RemoteModelProvider='openrouter'|'openai'|'gemini';
export type ModelProvider=RemoteModelProvider|'local-cpu';
export type ModelSource='provider'|'fixture'|'local-cpu';
export type ModelSelection=Selection|PrivateProjectFocus|PublicPreviewSelection;
export type ModelStatus={enabled:boolean;mode:'owner-byok'|'disabled';state:'disconnected'|'configured'|'ready'|'busy'|'error';verified:boolean;source?:ModelSource;provider?:ModelProvider;localAvailable:boolean;byokAvailable:boolean;model?:string;expiresAt?:number;remainingAttempts?:number;reason?:string};
export type ModelActionProposal={id:string;kind:'highlight-selection';label:string;expiresAt:number};
export type ModelActionReceipt={id:string;kind:'highlight-selection';label:string;focusRequestId:string;manifestSha:string;revision:number;nonce:string};
export type ModelReply={reply:string;partial:boolean;provider:ModelProvider;model:string;remainingAttempts:number;source:ModelSource;proposal?:ModelActionProposal;workspaceAction?:PublicWorkspaceAction};
export type ModelConfig={provider:RemoteModelProvider;model:string;apiKey:string;confirmDataShare:true;confirmCharges:true}|{provider:'local-cpu';model:'merlin-local';confirmLocalCompute:true};
const obj=(v:unknown):Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const provider=(v:unknown):v is ModelProvider=>v==='openrouter'||v==='openai'||v==='gemini'||v==='local-cpu';
const source=(v:unknown):v is ModelSource=>v==='provider'||v==='fixture'||v==='local-cpu';
const validCount=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=20;
export function parseModelStatus(value:unknown):ModelStatus{
  const r=obj(value);
  if(typeof r.enabled!=='boolean'||typeof r.verified!=='boolean'||r.mode!==(r.enabled?'owner-byok':'disabled')||
    !['disconnected','configured','ready','busy','error'].includes(String(r.state)))throw Error('Invalid model connection status.');
  const localAvailable=r.localAvailable===true,byokAvailable=r.byokAvailable===undefined?r.enabled:r.byokAvailable===true;
  if(r.localAvailable!==undefined&&typeof r.localAvailable!=='boolean'||r.byokAvailable!==undefined&&typeof r.byokAvailable!=='boolean'||!r.enabled&&(localAvailable||byokAvailable))throw Error('Invalid model connection capabilities.');
  if(r.state!=='disconnected'){
    if(!r.enabled||!provider(r.provider)||typeof r.model!=='string'||r.model.length>180||!validCount(r.remainingAttempts)||
      typeof r.expiresAt!=='number'||!Number.isFinite(r.expiresAt)||!source(r.source))throw Error('Invalid active model connection.');
    if(r.provider==='local-cpu'?(r.source!=='local-cpu'&&r.source!=='fixture'||r.model!=='merlin-local'||!localAvailable):(r.source==='local-cpu'||!byokAvailable))throw Error('Invalid model connection source.');
  }
  if(r.verified&&((r.source!=='provider'&&r.source!=='local-cpu')||r.state==='disconnected'))throw Error('Invalid model verification.');
  return {enabled:r.enabled,mode:r.enabled?'owner-byok':'disabled',state:r.state as ModelStatus['state'],verified:r.verified,localAvailable,byokAvailable,...(source(r.source)?{source:r.source}:{}),
    ...(provider(r.provider)?{provider:r.provider}:{}),...(typeof r.model==='string'?{model:r.model}:{}),
    ...(typeof r.expiresAt==='number'?{expiresAt:r.expiresAt}:{}),...(validCount(r.remainingAttempts)?{remainingAttempts:r.remainingAttempts}:{}),...(typeof r.reason==='string'&&/^[a-z0-9_]{1,64}$/.test(r.reason)?{reason:r.reason}:{})};
}
const actionId=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9-]{36}$/.test(v);
function parseModelActionProposal(value:unknown):ModelActionProposal{
  const r=obj(value);
  if(!actionId(r.id)||r.kind!=='highlight-selection'||typeof r.label!=='string'||!r.label.trim()||r.label.length>100||typeof r.expiresAt!=='number'||!Number.isFinite(r.expiresAt)||r.expiresAt<0||r.expiresAt>Date.now()+60_000)throw Error('The action suggestion is no longer valid.');
  return {id:r.id,kind:r.kind,label:r.label,expiresAt:r.expiresAt};
}
export function parseModelActionReceipt(value:unknown,proposalId:string):ModelActionReceipt{
  const r=obj(value);
  if(!actionId(r.id)||r.id!==proposalId||r.kind!=='highlight-selection'||typeof r.label!=='string'||!r.label.trim()||r.label.length>100||
    typeof r.focusRequestId!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(r.focusRequestId)||typeof r.manifestSha!=='string'||!/^[a-f0-9]{64}$/.test(r.manifestSha)||
    typeof r.nonce!=='string'||!/^[a-f0-9]{32}$/.test(r.nonce)||typeof r.revision!=='number'||!Number.isSafeInteger(r.revision)||r.revision<0)throw Error('Invalid highlight confirmation.');
  return {id:r.id,kind:r.kind,label:r.label,focusRequestId:r.focusRequestId,manifestSha:r.manifestSha,revision:r.revision,nonce:r.nonce};
}
export function parseModelReply(value:unknown):ModelReply{
  const r=obj(value);
  if(typeof r.reply!=='string'||!r.reply.trim()||r.reply.length>8000||typeof r.partial!=='boolean'||!provider(r.provider)||
    typeof r.model!=='string'||r.model.length>180||!validCount(r.remainingAttempts)||!source(r.source))throw Error('The model returned an invalid reply.');
  if(r.provider==='local-cpu'?(r.source!=='local-cpu'&&r.source!=='fixture'||r.model!=='merlin-local'):r.source==='local-cpu')throw Error('The model returned an invalid source.');
  return {reply:r.reply,partial:r.partial,provider:r.provider,model:r.model,remainingAttempts:r.remainingAttempts,source:r.source,...(r.proposal===undefined?{}:{proposal:parseModelActionProposal(r.proposal)}),...(parsePublicWorkspaceAction(r.workspaceAction)?{workspaceAction:parsePublicWorkspaceAction(r.workspaceAction)!}:{})};
}
export class ModelClient{
  readonly projectId:string;
  readonly #token:string;readonly #request:typeof fetch;
  constructor(projectId:string,token:string,request:typeof fetch){
    if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(projectId))throw Error('Invalid model workspace.');
    this.projectId=projectId;this.#token=token;this.#request=request;
  }
  async #call(action:string,method:'GET'|'POST',body?:unknown,signal?:AbortSignal){
    const headers=new Headers({Accept:'application/json',...(method==='POST'?{'Content-Type':'application/json'}:{})});
    if(this.#token)headers.set('Authorization','Bearer '+this.#token);
    const response=await this.#request('/api/projects/'+encodeURIComponent(this.projectId)+'/model/'+action,{method,headers,body:method==='POST'?JSON.stringify(body??{}):undefined,signal,credentials:'same-origin',redirect:'error',cache:'no-store'});
    if(!response.headers.get('content-type')?.includes('application/json'))throw Error('Model service unavailable.');
    const value:unknown=await response.json();
    if(!response.ok){const msg=obj(obj(value).error).message;throw Error(typeof msg==='string'&&msg.length<=300?msg:'Model service unavailable.');}
    return value;
  }
  async status(signal?:AbortSignal){return parseModelStatus(await this.#call('status','GET',undefined,signal));}
  async configure(config:ModelConfig,signal?:AbortSignal){return parseModelStatus(await this.#call('configure','POST',config,signal));}
  async disconnect(signal?:AbortSignal){return parseModelStatus(await this.#call('disconnect','POST',{},signal));}
  async cancel(signal?:AbortSignal){return parseModelStatus(await this.#call('cancel','POST',{},signal));}
  async confirmAction(id:string,signal?:AbortSignal){if(!actionId(id))throw Error('Invalid action suggestion.');return parseModelActionReceipt(await this.#call('confirm-action','POST',{proposalId:id,confirm:true},signal),id);}
  async reply(message:string,selection?:ModelSelection|null,signal?:AbortSignal){return parseModelReply(await this.#call('reply','POST',{message,...(selection?{selection}:{})},signal));}
}
