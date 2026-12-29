/** Explicit manual, bounded private Fly-admin owner review process. This is
 * not the local fixture CLI, WorkOS staging, a public app or sponsor host. */
import { constants,openSync,closeSync,fstatSync,lstatSync,realpathSync,readFileSync,writeFileSync,unlinkSync,type Stats } from 'node:fs';
import { join,isAbsolute,relative,sep } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { createHostedOwnerReviewAuthenticator,hostedReviewIdentity,REVIEW_MAX_MS } from './owner-review-auth.ts';
import { CoreStore } from './store.ts';
import { createCoreServer } from './server.ts';
import { resolveApprovedProjectPreview } from './project-preview-operator.ts';
import { asObject,onlyKeys } from './validation.ts';
const root=realpathSync(fileURLToPath(new URL('../../../',import.meta.url)));
const privatePath=(s:Stats,directory:boolean)=>{if((directory?!s.isDirectory():!s.isFile()||s.nlink!==1)||s.isSymbolicLink()||(s.mode&0o077)!==0||(process.getuid&&s.uid!==process.getuid()))throw Error('Hosted review requires canonical private owned state');};
function privateDirectory(value:unknown):string{
  if(typeof value!=='string'||!isAbsolute(value)||realpathSync(value)!==value)throw Error('Canonical private review directory required');
  privatePath(lstatSync(value),true);const a=relative(root,value),b=relative(value,root);if(!a.startsWith('..'+sep)||!b.startsWith('..'+sep))throw Error('Review state is separate from the release');return value;
}
function readPrivate(path:string,max:number):string{
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const stat=fstatSync(fd);privatePath(stat,false);if(stat.size<1||stat.size>max)throw Error('Invalid review state file');return readFileSync(fd,'utf8');}finally{closeSync(fd);}
}
export async function runHostedOwnerReview(stateDirectory:string){
  if(process.env.MERLIN_HOSTED_REVIEW_CONFIRMED!=='1')throw Error('Explicit operator-confirmed private Fly review required');
  process.umask(0o077);const state=privateDirectory(stateDirectory), lease=join(state,'.hosted-owner-review.lock');writeFileSync(lease,'active',{flag:'wx',mode:0o600});
  let core:ReturnType<typeof createCoreServer>|undefined,store:CoreStore|undefined,auth:ReturnType<typeof createHostedOwnerReviewAuthenticator>|undefined;let closing=false;
  const shutdown=async()=>{if(closing)return;closing=true;auth?.revoke();const hardStop=setTimeout(()=>process.exit(1),5_000);hardStop.unref();try{core?.server.closeAllConnections();await core?.stop();}finally{clearTimeout(hardStop);store?.close();try{unlinkSync(lease);}catch{}}};
  try{
    const descriptor=asObject(JSON.parse(readPrivate(join(state,'review.json'),16_384)));onlyKeys(descriptor,['version','origin','reviewId','bundleDirectory','manifestSha256','stagingRoot','chromiumPath','enableByok']);
    if(descriptor.version!==1||typeof descriptor.origin!=='string'||!/^https:\/\/[a-z0-9][a-z0-9-]{1,120}\.sprites\.app$/.test(descriptor.origin)||typeof descriptor.reviewId!=='string'||typeof descriptor.manifestSha256!=='string'||! /^[a-f0-9]{64}$/.test(descriptor.manifestSha256)||typeof descriptor.enableByok!=='boolean')throw Error('Invalid exact private Fly review descriptor');
    const identity=hostedReviewIdentity(descriptor.reviewId), bundle=privateDirectory(descriptor.bundleDirectory), staging=privateDirectory(descriptor.stagingRoot);
    if(bundle===staging||!relative(bundle,staging).startsWith('..'+sep)||!relative(staging,bundle).startsWith('..'+sep))throw Error('Approved preview source and staging must be separate');
    if(descriptor.chromiumPath!==undefined&&descriptor.chromiumPath!=='/usr/bin/chromium')throw Error('Only the approved installed Chromium path is permitted on a hosted Sprite');
    const loginPath=join(state,'login-code.sha256'),codeSha256=readPrivate(loginPath,80).trim();if(!/^[a-f0-9]{64}$/.test(codeSha256))throw Error('Invalid one-time review code hash');
    // Consume the operator-provided admission before binding. A crash or a
    // second launch cannot silently reuse this one-time code.
    unlinkSync(loginPath);const start=Date.now(), expiresAt=start+REVIEW_MAX_MS;
    auth=createHostedOwnerReviewAuthenticator({origin:descriptor.origin,reviewId:descriptor.reviewId,codeSha256,expiresAt,codeExpiresAt:start+5*60_000});
    const db=join(state,'hosted-review.sqlite');for(const path of [db,db+'-wal',db+'-shm'])try{privatePath(lstatSync(path),false);}catch(error){if((error as NodeJS.ErrnoException)?.code!=='ENOENT')throw error;}
    store=new CoreStore(db);const owned=store.listProjects(identity.id,identity.authScope);
    if(owned.length>1||owned.some(p=>p.role!=='owner'||p.title!=='OpenChess'))throw Error('Hosted review is enrolled to one dedicated OpenChess workspace only');
    const project=owned[0]??store.createProject('OpenChess',identity.id,identity.authScope);
    const projectPreview=resolveApprovedProjectPreview({MERLIN_APPROVED_PREVIEW_DIR:bundle,MERLIN_APPROVED_PREVIEW_MANIFEST_SHA256:descriptor.manifestSha256,MERLIN_APPROVED_PREVIEW_PROJECT_ID:project.id,MERLIN_APPROVED_PREVIEW_PROJECT_REVISION:String(project.revision),MERLIN_APPROVED_PREVIEW_CANVAS_ORIGIN:descriptor.origin,MERLIN_APPROVED_PREVIEW_STAGING_ROOT:staging,...(descriptor.chromiumPath?{CHROMIUM_PATH:String(descriptor.chromiumPath)}:{})},{store,auth,hostedOwner:identity});
    if(!projectPreview)throw Error('Exact approved OpenChess source required');
    core=createCoreServer({store,auth,projectPreview,stagingWebDirectory:fileURLToPath(new URL('../../web/dist-owner-review',import.meta.url)),...(descriptor.enableByok?{ownerModel:{enabled:true as const}}:{})});
    await new Promise<void>((resolve,reject)=>{core!.server.once('error',reject);core!.server.listen(8080,'0.0.0.0',()=>resolve());});
    console.log(JSON.stringify({mode:'private-owner-review',windowMinutes:10,ownerCodeRequired:true,privateFlyIngressMustBeVerified:true,byokEnabled:descriptor.enableByok,approvedPreviewConfigured:true,browserReplayConfigured:!!descriptor.chromiumPath,publicService:false,providerCalls:0}));
    process.once('SIGINT',()=>void shutdown());process.once('SIGTERM',()=>void shutdown());
    setTimeout(()=>void shutdown(),Math.max(1,expiresAt-Date.now())).unref();
  }catch(error){await shutdown();throw error;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const args=process.argv.slice(2);if(args.length!==2||args[0]!=='--state-dir'||!isAbsolute(args[1]??'')){console.error('Explicit private owner-review state directory required');process.exitCode=1;}
  else void runHostedOwnerReview(args[1]!).catch(()=>{console.error('Hosted owner review startup refused. Inspect private operator configuration locally.');process.exitCode=1;});
}
