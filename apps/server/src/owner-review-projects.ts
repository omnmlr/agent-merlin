/** Operator descriptor enrollment only. No browser-supplied project source. */
import {relative,sep} from 'node:path';
import {CoreStore} from './store.ts';
import type {Authenticator} from './types.ts';
import type {ProjectPreviewHostConfig} from './project-preview-host.ts';
import {resolveApprovedProjectPreview} from './project-preview-operator.ts';
import {asObject,onlyKeys} from './validation.ts';
import {MAX_APPROVED_PREVIEWS,MAX_APPROVED_BYTES} from './approved-project-registry.ts';
export type HostedApprovedProject={title:string;bundleDirectory:string;manifestSha256:string};
type Identity={id:string;authScope:string};
const separate=(a:string,b:string)=>relative(a,b).startsWith('..'+sep)&&relative(b,a).startsWith('..'+sep);
export function parseHostedApprovedProjects(descriptor:Record<string,unknown>,privateDirectory:(value:unknown)=>string){
  const common=['version','origin','reviewId','stagingRoot','chromiumPath','enableByok','enableLocalCpu'];
  if(descriptor.version===1)onlyKeys(descriptor,[...common,'bundleDirectory','manifestSha256']);
  else if(descriptor.version===2)onlyKeys(descriptor,[...common,'projects']);
  else throw Error('Unsupported hosted review descriptor version');
  const staging=privateDirectory(descriptor.stagingRoot);
  const items=descriptor.version===1?[{title:'OpenChess',bundleDirectory:descriptor.bundleDirectory,manifestSha256:descriptor.manifestSha256}]:descriptor.projects;
  if(!Array.isArray(items)||items.length<1||items.length>MAX_APPROVED_PREVIEWS)throw Error('Host must enroll 1–8 approved owned projects');
  const titles=new Set<string>(),dirs=[staging];
  const projects:HostedApprovedProject[]=items.map(value=>{
    const row=asObject(value);onlyKeys(row,['title','bundleDirectory','manifestSha256']);
    const title=row.title,manifestSha256=row.manifestSha256;
    if(typeof title!=='string'||title.trim()!==title||!title||title.length>100||/[\x00-\x1f\x7f]/.test(title)||typeof manifestSha256!=='string'||!/^[a-f0-9]{64}$/.test(manifestSha256))
      throw Error('Every hosted project needs a unique display name and exact manifest hash');
    const normalized=title.normalize('NFKC').toLocaleLowerCase();
    if(titles.has(normalized))throw Error('Duplicate hosted workspace title');
    const bundleDirectory=privateDirectory(row.bundleDirectory);
    if(dirs.some(d=>!separate(d,bundleDirectory)))throw Error('Each approved source and staging directory must be separate');
    titles.add(normalized);dirs.push(bundleDirectory);
    return {title,bundleDirectory,manifestSha256};
  });
  return {staging,projects};
}
/** The stable owner identity sees only these explicitly enrolled workspaces.
 * Existing private DB state is never silently relabelled or exposed. */
export function enrollHostedApprovedProjects(options:{store:CoreStore;auth:Authenticator;owner:Identity;projects:readonly HostedApprovedProject[];staging:string;origin:string;chromiumPath?:string}):ProjectPreviewHostConfig[]{
  const {store,auth,owner,projects,staging,origin,chromiumPath}=options;
  if(!projects.length||projects.length>MAX_APPROVED_PREVIEWS||new Set(projects.map(p=>p.title.normalize('NFKC').toLocaleLowerCase())).size!==projects.length)throw Error('Invalid enrolled project list');
  const owned=store.listProjects(owner.id,owner.authScope);
  const names=new Set(projects.map(p=>p.title));
  if(owned.length>projects.length||owned.some(p=>p.role!=='owner'||!names.has(p.title))||new Set(owned.map(p=>p.title)).size!==owned.length)
    throw Error('Hosted review includes unapproved or duplicate persistent workspace state');
  // Validate every private build against a temporary owned project before
  // adding any new durable workspace row. A corrupt package cannot create
  // partially enrolled project state.
  const qualify=(s:CoreStore,p:{id:string;revision:number},item:HostedApprovedProject)=>{
    const config=resolveApprovedProjectPreview({MERLIN_APPROVED_PREVIEW_DIR:item.bundleDirectory,MERLIN_APPROVED_PREVIEW_MANIFEST_SHA256:item.manifestSha256,MERLIN_APPROVED_PREVIEW_PROJECT_ID:p.id,MERLIN_APPROVED_PREVIEW_PROJECT_REVISION:String(p.revision),MERLIN_APPROVED_PREVIEW_CANVAS_ORIGIN:origin,MERLIN_APPROVED_PREVIEW_STAGING_ROOT:staging,...(chromiumPath?{CHROMIUM_PATH:chromiumPath}:{})},{store:s,auth,hostedOwner:owner});
    if(!config)throw Error('Exact approved project build required');return config;
  };
  // The CoreStore import is a runtime value here; a disjoint in-memory
  // store has no access to another project's data.
  const scratch=new CoreStore(':memory:');
  let verified:ProjectPreviewHostConfig[];
  try{verified=projects.map(item=>qualify(scratch,scratch.createProject(item.title,owner.id,owner.authScope),item));}
  finally{scratch.close();}
  if(verified.reduce((total,c)=>total+c.assets.reduce((sum,a)=>sum+a.bytes.byteLength,0),0)>MAX_APPROVED_BYTES)throw Error('Approved project collection exceeds total byte budget');
  return projects.map((item,index)=>{
    const project=owned.find(p=>p.title===item.title)??store.createProject(item.title,owner.id,owner.authScope);
    const checked=verified[index]!;
    return {...checked,approved:{...checked.approved,projectId:project.id,projectRevision:project.revision,title:project.title}};
  });
}
