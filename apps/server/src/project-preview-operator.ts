/** Operator-only pinned build loader. This is not a user URL or filesystem API. */
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { admitProjectOutput } from '@merlin/evidence-runtime';
import type { ProjectPreviewHostConfig } from './project-preview-host.ts';
import type { CoreStore } from './store.ts';
import type { Authenticator } from './types.ts';
import { asObject, onlyKeys, id } from './validation.ts';
const digest=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const sha=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
const keys=['MERLIN_APPROVED_PREVIEW_DIR','MERLIN_APPROVED_PREVIEW_MANIFEST_SHA256','MERLIN_APPROVED_PREVIEW_PROJECT_ID','MERLIN_APPROVED_PREVIEW_PROJECT_REVISION','MERLIN_APPROVED_PREVIEW_CANVAS_ORIGIN','MERLIN_APPROVED_PREVIEW_STAGING_ROOT'] as const;
function read(root:string,path:string,max:number):Buffer{
  if(!/^\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(path)||path.split('/').some(p=>p==='.'||p==='..'))throw Error('Invalid approved preview file path');
  const full=join(root,path.slice(1));
  if(realpathSync(full)!==full||!lstatSync(full).isFile())throw Error('Approved preview requires ordinary exact files');
  const fd=openSync(full,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const st=fstatSync(fd);
    if(!st.isFile()||st.nlink!==1||st.size<1||st.size>max)throw Error('Approved preview file size or type rejected');
    const bytes=readFileSync(fd);if(bytes.length!==st.size)throw Error('Approved preview file changed during read');
    return bytes;
  }finally{closeSync(fd);}
}
export function resolveApprovedProjectPreview(env:Readonly<Record<string,string|undefined>>,context:{store:CoreStore;auth:Authenticator;hostedOwner?:{id:string;authScope:string}}):ProjectPreviewHostConfig|undefined{
  if(!keys.some(k=>env[k]!==undefined))return undefined;
  const hosted=context.auth.mode==='external'&&context.auth.provider==='private-owner-review'&&context.hostedOwner!==undefined;
  if((context.auth.mode!=='local-fixture'&&!hosted)||keys.some(k=>!env[k]))throw Error('Complete approved preview configuration requires an explicit supported owner mode');
  const value=(key:typeof keys[number])=>env[key]!;
  const root=value(keys[0]),manifestHash=value(keys[1]),projectId=id(value(keys[2]),'approved project'),rawRevision=value(keys[3]);
  if(!isAbsolute(root)||realpathSync(root)!==root||!lstatSync(root).isDirectory()||!digest(manifestHash)||!/^\d+$/.test(rawRevision))throw Error('Invalid approved preview directory, manifest digest or revision');
  const projectRevision=Number(rawRevision),project=context.store.getProject(projectId),ownerId=hosted?context.hostedOwner!.id:'fixture-owner',ownerScope=hosted?context.hostedOwner!.authScope:null;
  context.store.requireRole(projectId,ownerId,['owner']);
  if(context.store.projectScope(projectId)!==ownerScope||!Number.isSafeInteger(projectRevision)||project.revision!==projectRevision)throw Error('Approved preview requires exact current project revision and owner');
  const manifestBytes=read(root,'/review-manifest.json',64*1024);
  if(sha(manifestBytes)!==manifestHash)throw Error('Approved preview manifest digest mismatch');
  const manifest=asObject(JSON.parse(manifestBytes.toString('utf8')));
  onlyKeys(manifest,['version','sourceCommit','sourceRepository','entry','revision','files','replayClickIds','sourceBlobs']);
  if(manifest.version!==1||typeof manifest.sourceCommit!=='string'||!/^[a-f0-9]{40,64}$/.test(manifest.sourceCommit)||typeof manifest.entry!=='string'||!Number.isSafeInteger(manifest.revision)||Number(manifest.revision)<0||!Array.isArray(manifest.files)||manifest.files.length<1||manifest.files.length>128)throw Error('Invalid approved preview manifest');
  const files=manifest.files.map(row=>{const r=asObject(row);onlyKeys(r,['path','sha256']);if(typeof r.path!=='string'||!digest(r.sha256))throw Error('Invalid reviewed output entry');return {path:r.path,sha256:r.sha256};});
  let size=0;
  const assets=files.map(f=>{const bytes=read(root,f.path,Math.min(8*1024*1024,16*1024*1024-size));size+=bytes.length;if(sha(bytes)!==f.sha256)throw Error('Approved preview output digest mismatch');return {path:f.path,bytes};});
  const replay=manifest.replayClickIds??[];
  if(!Array.isArray(replay)||replay.length>64||new Set(replay).size!==replay.length||replay.some(v=>typeof v!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(v)))throw Error('Invalid reviewed click vocabulary');
  const approved={projectId,surfaceId:'approved-site-preview',title:project.title,sourceCommit:manifest.sourceCommit,entry:manifest.entry,revision:Number(manifest.revision),projectRevision,files};
  admitProjectOutput(approved,assets);
  const pointBridge=!hosted||!!env.CHROMIUM_PATH;
  return {ownerId,...(ownerScope?{ownerScope}:{}),approved,assets,stagingRoot:value(keys[5]),canvasOrigin:value(keys[4]),allowReviewedScripts:true,allowPointBridge:pointBridge,replayClickIds:pointBridge?replay as string[]:[],...(env.CHROMIUM_PATH?{chromiumPath:env.CHROMIUM_PATH}:{})};
}

