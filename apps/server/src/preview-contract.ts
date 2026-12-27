import type { PreviewPin,PublishedPreview } from '@merlin/workspace-preview';
import type { Event,Surface } from './types.ts';

export const MANAGED_PREVIEW_SURFACE_ID='workspace-preview';
export const MANAGED_PREVIEW_ENTRYPOINT='preview.html';
export const MANAGED_PREVIEW_HTML_MAX_BYTES=512*1024;
export interface ManagedPreviewLineage {
  provider:'codex';mode:'fixture';workerId:string;sessionId:string;threadId:string;turnId:string;
  acceptedEventId:string;completedEventId:string;fileEventId:string;
}
export interface ManagedPreviewReceipt {surface:Surface;event:Event;pin:PreviewPin;replayed:boolean}
export interface StoredManagedPreview {
  ownerId:string;requestId:string;expectedRevision:number|null;
  lineage:ManagedPreviewLineage;
  published:PublishedPreview;surface:Surface;htmlBytes:Buffer;eventId:string;
}
