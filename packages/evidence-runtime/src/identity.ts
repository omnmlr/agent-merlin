import type { Scalar } from '@merlin/intent';
import { parseId, safeParse } from '@merlin/protocol';

export interface Fingerprint {stableId:string|null; tag:string; role:string; name:string; context:string[]; href:string|null}
export interface MeasuredObject {index:number; fingerprint:Fingerprint; properties:Record<string,Scalar>}
export interface ObjectAnchor {objectId:string; fingerprint:Fingerprint}
export type Resolution = {status:'matched';method:'semantic-id'|'correspondence';candidate:MeasuredObject}
  | {status:'blocked';reason:'missing'|'ambiguous'|'insufficient-context'|'identity-conflict'};
const validId=(s:string)=>safeParse(parseId,s).success;
export function validateAnchor(anchor:ObjectAnchor):void {
  const f=anchor.fingerprint;
  if(!validId(anchor.objectId)||/^(?:reasoning|rawReasoning|chain[_-]?of[_-]?thought|api[_-]?key|access[_-]?token|refresh[_-]?token|password|authorization|secret|credentials)$/i.test(anchor.objectId)||!f||typeof f.tag!=='string'||f.tag.length>128||typeof f.role!=='string'||f.role.length>128||typeof f.name!=='string'||f.name.length>512
    ||!Array.isArray(f.context)||f.context.length>16||f.context.some(c=>typeof c!=='string'||c.length>512)
    ||(f.stableId!==null&&(typeof f.stableId!=='string'||!validId(f.stableId)))
    ||(f.href!==null&&(typeof f.href!=='string'||f.href.length>512))) throw Error('Invalid object anchor');
}
const compatible=(a:Fingerprint,b:Fingerprint)=>a.tag===b.tag&&a.role===b.role;
const common=(a:string[],b:string[])=>a.filter(x=>b.includes(x));
/** Conservative correspondence: never geometry, generated DOM IDs, class names or ordinal alone. */
export function resolveAnchor(anchor:ObjectAnchor,candidates:readonly MeasuredObject[]):Resolution {
  validateAnchor(anchor);
  const original=anchor.fingerprint;
  if(original.stableId!==null) {
    const matches=candidates.filter(c=>c.fingerprint.stableId===original.stableId);
    if(matches.length===0)return {status:'blocked',reason:'missing'};
    if(matches.length!==1)return {status:'blocked',reason:'ambiguous'};
    const match=matches[0]!;
    if(!compatible(original,match.fingerprint))return {status:'blocked',reason:'identity-conflict'};
    return {status:'matched',method:'semantic-id',candidate:match};
  }
  if(!original.name||!original.role||!original.context.length) return {status:'blocked',reason:'insufficient-context'};
  const semantic=candidates.filter(c=>{
    const f=c.fingerprint;
    return compatible(original,f)&&f.name===original.name&&f.href===original.href;
  });
  const supported=semantic.filter(c=>common(original.context,c.fingerprint.context).length>0);
  if(supported.length!==1)return {status:'blocked',reason:supported.length>1?'ambiguous':semantic.length?'insufficient-context':'missing'};
  // If explicit context conflicts, do not infer a replacement object from a weaker shared enclosing landmark.
  const selected=supported[0]!;
  const a=original.context[0],b=selected.fingerprint.context[0];
  if(a&&b&&a!==b&&!original.context.includes(b)&&!selected.fingerprint.context.includes(a))
    return {status:'blocked',reason:'identity-conflict'};
  return {status:'matched',method:'correspondence',candidate:selected};
}
