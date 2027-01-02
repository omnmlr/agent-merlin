export type PublicRepositoryAction={kind:'open-public-repository';repository:'omnmlr/open-chess';commit:string;readme:string;freshness:'live'|'snapshot'};
export function parsePublicRepository(value:unknown):PublicRepositoryAction|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const r=value as Record<string,unknown>;
  if(r.kind!=='open-public-repository'||r.repository!=='omnmlr/open-chess'||typeof r.commit!=='string'||!/^[a-f0-9]{40}$/.test(r.commit)||typeof r.readme!=='string'||!r.readme.trim()||r.readme.length>10000||(r.freshness!=='live'&&r.freshness!=='snapshot'))return null;
  return {kind:r.kind,repository:r.repository,commit:r.commit,readme:r.readme,freshness:r.freshness};
}

const previewIDs=['explore','research','arena','connect'] as const;
export type PreviewID=typeof previewIDs[number];
export type PublicPreviewSelection={kind:'public-preview-selection';id:PreviewID;label:string;nonce:string};
export type PublicPreviewEdit={kind:'edit-public-preview';id:PreviewID;label:string;nonce:string;operation:'rename'|'remove';newLabel?:string};
export type PublicWorkspaceAction=PublicRepositoryAction|PublicPreviewEdit;
export function parsePublicPreviewEdit(value:unknown):PublicPreviewEdit|null{
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const r=value as Record<string,unknown>,label=(s:unknown):s is string=>typeof s==='string'&&/^[\p{L}\p{N}][\p{L}\p{N} &’'!?-]{0,49}$/u.test(s);
 if(r.kind!=='edit-public-preview'||!previewIDs.includes(r.id as PreviewID)||!label(r.label)||typeof r.nonce!=='string'||!/^[a-z0-9-]{8,64}$/.test(r.nonce)||!(r.operation==='remove'||r.operation==='rename'&&label(r.newLabel)))return null;
 return {kind:'edit-public-preview',id:r.id as PreviewID,label:r.label,nonce:r.nonce,operation:r.operation,...(r.operation==='rename'?{newLabel:r.newLabel as string}:{})};
}
export function parsePublicWorkspaceAction(value:unknown):PublicWorkspaceAction|null{return parsePublicRepository(value)||parsePublicPreviewEdit(value);}
