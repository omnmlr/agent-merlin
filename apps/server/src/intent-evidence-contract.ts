import type { ArtifactRef,Event,Project,Requirement,Selection,Surface } from './types.ts';
import type { ManagedPreviewLineage } from './preview-contract.ts';
import type { PreviewPin } from '@merlin/workspace-preview';
import type { Candidate,CompileInput,CompileResult,Target,VerificationResult } from '@merlin/intent';
import type { ObjectAnchor,Viewport } from '@merlin/evidence-runtime';

/** The published static manifest and browser bundle are two different pins.
 * Preserve both hashes and the actual retained HTML digest; never conflate. */
export interface IntentEvidenceSource {
  project:Project; pin:PreviewPin; staticArtifact:ArtifactRef; htmlSha256:string;
  lineage:ManagedPreviewLineage; publicationEventId:string; candidate:Candidate;
}
export interface IntentCapture {
  captureId:string;ownerId:string;requestId:string;requestFingerprint:string;
  bindingDigest:string;setupBaseId:string;setupId:string;viewport:Viewport;
  source:IntentEvidenceSource;surface:Surface;selection:Selection;observation:Event;
  anchors:ObjectAnchor[];protected:Target[];
}
export type PendingIntentCapture=Omit<IntentCapture,'observation'> & {observationPayload:unknown};
export interface IntentCorrectionReceipt {
  captureId:string;correction:Event;answer?:Event;result:CompileResult;
  proposal?:{requirement:Requirement;event:Event;projectRevision:number};
  replayed:boolean;
}
export interface IntentApprovalReceipt {requirement:Requirement;event:Event;replayed:boolean}
export interface IntentApprovedPlan {capture:IntentCapture;requirement:Requirement;proposalEventId:string;approvalEventId:string}
export interface IntentVerification {
  verificationId:string;ownerId:string;requestId:string;requestFingerprint:string;
  requirementId:string;approvalEventId:string;captureId:string;
  source:IntentEvidenceSource;report:VerificationResult;event:Event;replayed:boolean;
  review?:IntentReviewBinding;
}
export interface IntentReviewBinding {verificationId:string;reviewEventId:string;reviewId:string;decision:'approve'|'reject'}
export interface IntentReviewAdmission {binding:IntentReviewBinding;event:Event;previous:IntentVerification;replayed:IntentVerification|null}
export type CompileTrustedIntent=(input:CompileInput)=>CompileResult;
export const INTENT_CAPTURE_LIMIT=32,INTENT_VERIFICATION_LIMIT=64;
export const INTENT_CORRECTION_MAX_CHARS=140;
