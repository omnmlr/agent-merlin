import {normalizeReplyLimits,MAX_REPLY_AUDIO_BYTES,MAX_REPLY_AUDIO_MS} from '@merlin/voice-runtime';
import type {ReplyLimits,ReplyScope} from '@merlin/voice-runtime';
/** Only exact operator-resolved mode/authority pairs are admissible. */
interface CapabilityFields {
  enabled:true;scope:Readonly<ReplyScope>;limits:Readonly<ReplyLimits>;
  configuredMaxChars:number;maxSubmitChars:number;submitAvailable:boolean;remaining:{operations:number;bytes:number;speechChars:number};
}
export type LocalReplyCapability=CapabilityFields & {mode:'fixture';authority:'operator-fixture-speak-reply-v1'};
export type NativeReplyCapability=CapabilityFields & {mode:'live';authority:'operator-native-speak-reply-v1'};
export type ReplyCapability=LocalReplyCapability|NativeReplyCapability;
const obj=(x:unknown):Record<string,unknown>=>{if(x===null||typeof x!=='object'||Array.isArray(x))throw Error('Invalid local reply capability.');return x as Record<string,unknown>;};
const exact=(x:Record<string,unknown>,keys:string[])=>Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,179}$/.test(v);
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
export function parseReplyCapability(raw:unknown,projectId:string):ReplyCapability {
  const x=obj(raw),s=obj(x.scope),l=obj(x.limits),r=obj(x.remaining);
  const fixture=x.mode==='fixture'&&x.authority==='operator-fixture-speak-reply-v1';
  const native=x.mode==='live'&&x.authority==='operator-native-speak-reply-v1';
  if(!exact(x,['enabled','mode','authority','scope','limits','configuredMaxChars','maxSubmitChars','submitAvailable','remaining'])||x.enabled!==true||(!fixture&&!native)||
     !exact(s,['projectId','tenantId','actorId'])||!id(s.projectId)||s.projectId!==projectId||!id(s.tenantId)||!id(s.actorId)||!exact(l,['maxChars','maxAudioBytes','maxAudioMs'])||!count(l.maxChars)||!l.maxChars||!count(l.maxAudioBytes)||!count(l.maxAudioMs)||l.maxAudioBytes!==(fixture?3244:MAX_REPLY_AUDIO_BYTES)||l.maxAudioMs!==(fixture?100:MAX_REPLY_AUDIO_MS)||x.configuredMaxChars!==l.maxChars||
     !exact(r,['operations','bytes','speechChars'])||!count(r.operations)||!count(r.bytes)||!count(r.speechChars)||!count(x.maxSubmitChars)||x.maxSubmitChars>Math.min(l.maxChars,r.speechChars,r.bytes)||typeof x.submitAvailable!=='boolean'||x.submitAvailable!==(x.maxSubmitChars>0)||x.submitAvailable&&(r.operations<1||r.bytes<1||r.speechChars<1))throw Error('Invalid local reply capability.');
  const limits=normalizeReplyLimits({maxChars:l.maxChars,maxAudioBytes:l.maxAudioBytes,maxAudioMs:l.maxAudioMs});
  return {enabled:true,...(fixture?{mode:'fixture' as const,authority:'operator-fixture-speak-reply-v1' as const}:{mode:'live' as const,authority:'operator-native-speak-reply-v1' as const}),scope:{projectId:s.projectId,tenantId:s.tenantId,actorId:s.actorId},limits,configuredMaxChars:l.maxChars,maxSubmitChars:x.maxSubmitChars,submitAvailable:x.submitAvailable,remaining:{operations:r.operations,bytes:r.bytes,speechChars:r.speechChars}};
}
/** Legacy exact local parser remains fixture-only. */
export function parseLocalReplyCapability(raw:unknown,projectId:string):LocalReplyCapability {
  const c=parseReplyCapability(raw,projectId);if(c.mode!=='fixture')throw Error('Invalid local reply capability.');return c;
}
export const sameReplyScope=(a:Readonly<ReplyScope>,b:Readonly<ReplyScope>)=>a.projectId===b.projectId&&a.tenantId===b.tenantId&&a.actorId===b.actorId;
export const sameReplyAuthority=(a:ReplyCapability,b:ReplyCapability)=>a.authority===b.authority&&a.mode===b.mode&&sameReplyScope(a.scope,b.scope)&&a.limits.maxChars===b.limits.maxChars&&a.limits.maxAudioBytes===b.limits.maxAudioBytes&&a.limits.maxAudioMs===b.limits.maxAudioMs&&a.configuredMaxChars===b.configuredMaxChars;
