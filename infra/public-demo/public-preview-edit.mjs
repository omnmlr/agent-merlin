const IDS=['explore','research','arena','connect'];
const validLabel=value=>typeof value==='string'&&/^[\p{L}\p{N}][\p{L}\p{N} &’'!?-]{0,49}$/u.test(value);
export function parsePreviewSelection(value){
 if(!value||value.kind!=='public-preview-selection'||!IDS.includes(value.id)||!validLabel(value.label)||typeof value.nonce!=='string'||!/^[a-z0-9-]{8,64}$/.test(value.nonce))return null;
 return {kind:'public-preview-selection',id:value.id,label:value.label,nonce:value.nonce};
}
export function previewEditResponse(text,value){
 const selection=parsePreviewSelection(value);if(!selection)return null;
 const command=text.trim().replace(/[.。]+$/,'');
 if(/\b(?:do not|don't|never|instead of removing|not remove)\b/i.test(command))return {reply:'Tell me what you would like to change on the selected link.'};
 let label=command.match(/\b(?:rename|change|replace|relabel)\b.*?\b(?:to|with|as)\s+["“']?(.+?)["”']?$/i)?.[1]||command.match(/\b(?:call|name|label)\s+(?:it|this|the link)\s+["“']?(.+?)["”']?$/i)?.[1]||command.match(/\b(?:make it say|make this say)\s+["“']?(.+?)["”']?$/i)?.[1];
 if(label){label=label.trim().replace(/["“”']$/,'');if(!validLabel(label))return {reply:'Please give me a short replacement label.'};
 return {reply:`I’ll change ${selection.label} to ${label} in the local preview.`,workspaceAction:{...selection,kind:'edit-public-preview',operation:'rename',newLabel:label}};}
 if(/\b(?:remove|hide|delete)\s+(?:this|that|it|(?:the )?link|explore|research|arena|connect)\b/i.test(command))return {reply:`I’ll remove ${selection.label} from this preview.`,workspaceAction:{...selection,kind:'edit-public-preview',operation:'remove'}};
 return {reply:`You selected ${selection.label}. Tell me what the link should say, or ask me to remove it from this preview.`};
}
