/** Owner-private exact retained fixture source. Never imports the worker,
 * uses file paths, requests URLs, or alters the existing surface artifact. */
import {deriveCurrentPreviewArchive} from '../../../packages/integrations/experiments/preview-archive-contract.ts';
import type {CurrentPreviewProjection,PreviewArchiveInput} from '../../../packages/integrations/experiments/preview-archive-contract.ts';
import type {CoreStore} from './store.ts';
import type {SponsorBinding} from './sponsor-state.ts';
import type {ArtifactRef} from './types.ts';
import {fail} from './errors.ts';
import {fingerprint,jsonObject} from './validation.ts';

export interface SponsorPreviewFixtureConfig {workerId:string;approvedHtmlSha256:readonly string[]}
export type {PreviewArchiveInput};
export interface SponsorPreviewAdmission {artifactId:string;revision:number;approvalId:string;config:Readonly<SponsorPreviewFixtureConfig>;maxBytes:number}

function ref(a:ArtifactRef|undefined){
  if(!a?.sha256)fail(409,'sponsor_unverified_preview','Exact verified artifact hash required');
  return {...a,sha256:a.sha256};
}
function candidate(c:CurrentPreviewProjection['verification']['source']['candidate']|import('@merlin/intent').Candidate){
  return {...c,artifact:ref(c.artifact)};
}
export function currentSponsorPreview(core:CoreStore,b:SponsorBinding,config:Readonly<SponsorPreviewFixtureConfig>,input:PreviewArchiveInput,maxBytes:number){
  core.requireRole(b.projectId,b.ownerId,['owner']);
  if(core.projectScope(b.projectId)!==null)fail(403,'sponsor_preview_unavailable','Preview archive is local fixture only');
  const p=core.getProject(b.projectId),s=core.currentIntentPreview(b.projectId,b.ownerId,input.expectedSurfaceRevision,input.manifestSha256);
  if(p.revision!==input.expectedProjectRevision)fail(409,'sponsor_stale_source','Preview project revision changed');
  const v=core.getIntentVerification(b.projectId,b.ownerId,input.verificationId),a=core.approvedIntent(b.projectId,b.ownerId,v.requirementId);
  if(v.source.project.title!==p.title||v.event.type!=='intent.verified'||v.event.source!=='system'||v.report.status!=='passed'||s.published.manifest.scriptMode!=='disabled')
    fail(409,'sponsor_unverified_preview','Current passed fixture evidence required');
  if(v.review){const e=core.getIntentReviewEvent(b.projectId,b.ownerId,v.verificationId);if(e.id!==v.review.reviewEventId||e.source!=='user'||e.type!=='intent.reviewed')fail(409,'sponsor_unverified_preview','Current exact owner review required');}
  const projection:CurrentPreviewProjection={...b,mode:'fixture',projectRevision:p.revision,
    stored:{ownerId:s.ownerId,eventId:s.eventId,lineage:s.lineage,htmlBytes:s.htmlBytes,published:{...s.published,artifact:ref(s.published.artifact),manifest:{...s.published.manifest,scriptMode:'disabled'}},
      surface:{id:s.surface.id,projectId:s.surface.projectId,kind:s.surface.kind,revision:s.surface.revision,artifact:ref(s.surface.artifact)}},
    verification:{ownerId:v.ownerId,verificationId:v.verificationId,requirementId:v.requirementId,approvalEventId:v.approvalEventId,captureId:v.captureId,
      source:{...v.source,staticArtifact:ref(v.source.staticArtifact),candidate:candidate(v.source.candidate)},
      event:{id:v.event.id,projectId:v.event.projectId,type:'intent.verified',source:'system'},eventSha256:fingerprint(jsonObject(v.event)),
      report:{...v.report,candidate:candidate(v.report.candidate)},...(v.review?{review:v.review}:{}),
      currentApproval:{status:'approved',requirementId:a.requirement.id,approvalEventId:a.approvalEventId,captureId:a.capture.captureId}}};
  const result=deriveCurrentPreviewArchive({mode:'fixture',scope:b,ownerId:b.ownerId,workerId:config.workerId,allowHtmlSha256:config.approvedHtmlSha256},input,projection);
  if(result.bytes.length>maxBytes)fail(413,'sponsor_preview_too_large','Verified preview exceeds the unchanged artifact cap');
  return result;
}
