/** Explicit short-lived private owner review Box checkpoint authority. WorkOS
 * staging and fixture operator authorities remain independent and unchanged. */
import {GatewayClient,validateGatewayBaseUrl} from '@merlin/integrations';
import type {SponsorAuthorization,SponsorLimit} from '@merlin/integrations';
import type {CoreStore} from './store.ts';
import type {Authenticator} from './types.ts';
import type {SponsorHostConfig} from './sponsor-host.ts';
import type {ProjectPreviewHostConfig} from './project-preview-host.ts';
import {hostedOwnerAuthority} from './owner-review-auth.ts';
import {sponsorTenant} from './sponsor-state.ts';
import {asObject,onlyKeys} from './validation.ts';

const authority=new WeakMap<SponsorHostConfig,{store:CoreStore;auth:Authenticator;projectId:string}>();
const MAX_BYTES=80*1024;
const disabled:Readonly<SponsorLimit>=Object.freeze({maxOperations:0,maxBytes:0,maxRecords:0,maxAudioMs:0,maxSpeechChars:0});
export function resolveHostedOwnerBox(raw:unknown,ctx:{store:CoreStore;auth:Authenticator;approved:readonly ProjectPreviewHostConfig[];confirmed:boolean}):SponsorHostConfig{
  if(!ctx.confirmed)throw Error('Explicit hosted owner Box approval required');
  const owner=hostedOwnerAuthority(ctx.auth);if(!owner)throw Error('Exact private owner-review authority required');
  const data=asObject(raw);onlyKeys(data,['version','allowLiveDispatch','projectTitle','gatewayBaseUrl','folderId']);
  if(data.version!==1||data.allowLiveDispatch!==true||typeof data.projectTitle!=='string'||typeof data.folderId!=='string'||!/^[1-9][0-9]{0,29}$/.test(data.folderId))
    throw Error('Explicit reviewed Box project and dedicated nonroot folder required');
  const matches=ctx.approved.filter(p=>p.approved.title===data.projectTitle&&p.ownerId===owner.id&&p.ownerScope===owner.authScope);
  if(matches.length!==1)throw Error('Box project must match exactly one enrolled private owner project');
  const projectId=matches[0]!.approved.projectId;
  if(ctx.store.projectScope(projectId)!==owner.authScope||ctx.store.role(projectId,owner.id)!=='owner')
    throw Error('Box project does not match current private owner');
  const gateway=new GatewayClient('box',validateGatewayBaseUrl(data.gatewayBaseUrl,'box'));
  const folderId=data.folderId,tenantId=sponsorTenant(owner.authScope,owner.id);
  const authorize=(a:Readonly<SponsorAuthorization>)=>{
    if(a.projectId!==projectId||a.tenantId!==tenantId||a.actorId!==owner.id||a.provider!=='box'||
      ctx.store.projectScope(projectId)!==owner.authScope||ctx.store.role(projectId,owner.id)!=='owner')return false;
    const providerOperation=a.operation==='archive-artifact'?'archive-upload':a.operation==='retrieve-artifact'?'archive-download':null;
    if(!providerOperation)return false;
    if(a.stage==='provider'){
      const op=a.providerOperation;
      return !!op&&op.provider==='box'&&op.operation===providerOperation&&op.scope?.projectId===projectId&&op.scope.tenantId===tenantId;
    }
    return (a.stage==='admit'||a.stage==='deliver')&&a.providerOperation===undefined;
  };
  const limit=Object.freeze({...disabled,maxOperations:2,maxBytes:2*MAX_BYTES});
  const project=Object.freeze({projectId,ownerId:owner.id,connectors:Object.freeze({box:Object.freeze({folderId,gateway})}),limits:Object.freeze({box:limit,pinecone:disabled,deepgram:disabled}),caps:Object.freeze({artifactBytes:MAX_BYTES})});
  const host:SponsorHostConfig=Object.freeze({mode:'live',projects:Object.freeze([project]),authorize});
  authority.set(host,{store:ctx.store,auth:ctx.auth,projectId});
  return host;
}
export function hasHostedOwnerBoxAuthority(host:SponsorHostConfig,store:CoreStore,auth:Authenticator,approved:readonly ProjectPreviewHostConfig[]):boolean{
  const a=authority.get(host),owner=hostedOwnerAuthority(auth);
  return !!a&&!!owner&&a.store===store&&a.auth===auth&&approved.some(p=>p.approved.projectId===a.projectId&&p.ownerId===owner.id&&p.ownerScope===owner.authScope)
      &&store.projectScope(a.projectId)===owner.authScope&&store.role(a.projectId,owner.id)==='owner';
}
/** Reject the broader generic artifact and sponsor endpoints in hosted owner
 * review; archive/retrieve are only valid for exact canonical checkpoint bytes. */
export function hostedBoxRoute(method:string,segments:readonly string[]):boolean{
  if(segments.length===0)return method==='GET';
  if(segments[0]!=='artifacts'||segments[1]!=='checkpoints')return false;
  return method==='GET'&&segments.length===2||method==='POST'&&segments.length===3&&['prepare','approve','archive','retrieve'].includes(segments[2]!);
}
