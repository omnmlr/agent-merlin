import {normalizeReplyLimits} from '@merlin/voice-runtime';
import type {ReplyLimits,ReplyScope} from '@merlin/voice-runtime';
/** Only explicit resolver-produced local synthetic authority is admissible. */
export interface LocalReplyCapability {
  enabled:true;mode:'fixture';authority:'operator-fixture-speak-reply-v1';scope:Readonly<ReplyScope>;limits:Readonly<ReplyLimits>;
  configuredMaxChars:number;maxSubmitChars:number;submitAvailable:boolean;remaining:{operations:number;bytes:number;speechChars:number};
}
const obj=(x:unknown):Record<string,unknown>=>{if(x===null||typeof x!=='object'||Array.isArray(x))throw Error('Invalid local reply capability.');return x as Record<string,unknown>;};
const exact=(x:Record<string,unknown>,keys:string[])=>Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,179}$/.test(v);
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
export function parseLocalReplyCapability(raw:unknown,projectId:string):LocalReplyCapability {
  const x=obj(raw),s=obj(x.scope),l=obj(x.limits),r=obj(x.remaining);
  if(!exact(x,['enabled','mode','authority','scope','limits','configuredMaxChars','maxSubmitChars','submitAvailable','remaining'])||x.enabled!==true||x.mode!=='fixture'||x.authority!=='operator-fixture-speak-reply-v1'||
     !exact(s,['projectId','tenantId','actorId'])||!id(s.projectId)||s.projectId!==projectId||!id(s.tenantId)||!id(s.actorId)||!exact(l,['maxChars','maxAudioBytes','maxAudioMs'])||!count(l.maxChars)||!l.maxChars||l.maxAudioBytes!==3244||l.maxAudioMs!==100||x.configuredMaxChars!==l.maxChars||
     !exact(r,['operations','bytes','speechChars'])||!count(r.operations)||!count(r.bytes)||!count(r.speechChars)||!count(x.maxSubmitChars)||x.maxSubmitChars>Math.min(l.maxChars,r.speechChars,r.bytes)||typeof x.submitAvailable!=='boolean'||x.submitAvailable!==(x.maxSubmitChars>0)||x.submitAvailable&&(r.operations<1||r.bytes<1||r.speechChars<1))throw Error('Invalid local reply capability.');
  const limits=normalizeReplyLimits({maxChars:l.maxChars,maxAudioBytes:l.maxAudioBytes,maxAudioMs:l.maxAudioMs});
  return {enabled:true,mode:'fixture',authority:'operator-fixture-speak-reply-v1',scope:{projectId:s.projectId,tenantId:s.tenantId,actorId:s.actorId},limits,configuredMaxChars:l.maxChars,maxSubmitChars:x.maxSubmitChars,submitAvailable:x.submitAvailable,remaining:{operations:r.operations,bytes:r.bytes,speechChars:r.speechChars}};
}
export const sameReplyScope=(a:Readonly<ReplyScope>,b:Readonly<ReplyScope>)=>a.projectId===b.projectId&&a.tenantId===b.tenantId&&a.actorId===b.actorId;
export const sameReplyAuthority=(a:LocalReplyCapability,b:LocalReplyCapability)=>a.authority===b.authority&&a.mode===b.mode&&sameReplyScope(a.scope,b.scope)&&a.limits.maxChars===b.limits.maxChars&&a.limits.maxAudioBytes===b.limits.maxAudioBytes&&a.limits.maxAudioMs===b.limits.maxAudioMs&&a.configuredMaxChars===b.configuredMaxChars;
