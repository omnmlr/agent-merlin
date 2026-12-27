/** Browser state follows Core's canonical committed mutation receipts only.
 * A user/agent event may describe arbitrary data, but is never a state patch.
 */
import { parseEvent, parseRequirement, parseSelection, parseSurface, safeParse, validateUncompiledFeedbackEvidence } from '@merlin/protocol';
import type { Requirement, Selection, Surface, WorkspaceEvent, WorkspaceSnapshot } from './types.ts';

export function uniqueEvents(events:WorkspaceEvent[]):WorkspaceEvent[]{
  const unique=new Map(events.map(e=>[e.id,e]));
  return [...unique.values()].sort((a,b)=>(a.seq??0)-(b.seq??0)||a.timestamp.localeCompare(b.timestamp)).slice(-500);
}

export function isCanonicalStateEvent(event:WorkspaceEvent):boolean{
  return event.source==='system'&&['surface.created','surface.updated'].includes(event.type)
    ||event.source==='user'&&['requirement.proposed','requirement.approved'].includes(event.type)
    ||event.source==='merlin'&&event.type==='requirement.proposed';
}

export function authoritativeMutation(event:WorkspaceEvent):
  {kind:'surface';surface:Surface}|{kind:'requirement';requirement:Requirement}|undefined{
  if(!isCanonicalStateEvent(event))return;
  if(event.source==='system'){
    const result=safeParse(parseSurface,event.payload.surface);
    if(!result.success||result.data.projectId!==event.projectId)return;
    if(event.type==='surface.created'?result.data.revision!==0:result.data.revision===0)return;
    return {kind:'surface',surface:result.data};
  }
  const result=safeParse(parseRequirement,event.payload.requirement);
  if(!result.success||result.data.projectId!==event.projectId)return;
  const expected=event.type==='requirement.proposed'?'proposed':'approved';
  if(result.data.status!==expected||event.source==='merlin'&&result.data.spec.format!=='merlin.intent/v0'||event.source==='user'&&event.type==='requirement.proposed'&&result.data.spec.format==='merlin.intent/v0')return;
  return {kind:'requirement',requirement:result.data};
}

/** A late proposed receipt must not downgrade an already approved requirement. */
export function mergeRequirement(requirements:Requirement[],requirement:Requirement):Requirement[]{
  const current=requirements.find(r=>r.id===requirement.id);
  if(current&&(current.status==='superseded'||current.status==='approved'&&requirement.status==='proposed'))return requirements;
  return [...requirements.filter(r=>r.id!==requirement.id),requirement];
}

export function evolveWorkspace(snapshot:WorkspaceSnapshot,event:WorkspaceEvent):WorkspaceSnapshot{
  const parsed=safeParse(parseEvent,event);
  if(!parsed.success||parsed.data.projectId!==snapshot.project.id)return snapshot;
  const next=parsed.data,mutation=authoritativeMutation(next);
  let {surfaces,requirements}=snapshot;
  if(mutation?.kind==='surface'){
    const {surface}=mutation,current=surfaces.find(s=>s.id===surface.id);
    if(!current||current.revision<surface.revision)surfaces=[...surfaces.filter(s=>s.id!==surface.id),surface].sort((a,b)=>{
      const aIndex=snapshot.surfaces.findIndex(s=>s.id===a.id),bIndex=snapshot.surfaces.findIndex(s=>s.id===b.id);
      return (aIndex<0?999:aIndex)-(bIndex<0?999:bIndex);
    });
  }else if(mutation?.kind==='requirement')requirements=mergeRequirement(requirements,mutation.requirement);
  return {...snapshot,surfaces,requirements,events:uniqueEvents([...snapshot.events,next]),latestSeq:Math.max(snapshot.latestSeq??0,next.seq??0)};
}

/** Preserve only the exact recorded feedback for this selection, never a nearby
 * object or a direction carried over from a previous selection. */
export function feedbackForSelection(selection:Selection|null,feedback:WorkspaceEvent|undefined){
  if(!selection||!feedback)return;
  const result=safeParse(spec=>validateUncompiledFeedbackEvidence(spec,feedback),{
    kind:'uncompiled-feedback',direction:feedback.payload.text,selection,
  });
  if(result.success)return result.data;
}

export function requirementContext(requirement:Requirement,surfaces:Surface[]):string|undefined{
  if(requirement.spec.kind!=='uncompiled-feedback')return;
  const result=safeParse(parseSelection,requirement.spec.selection);
  if(!result.success||result.data.projectId!==requirement.projectId||typeof requirement.spec.direction!=='string'||requirement.evidenceIds.length!==1)return 'Unbound historical direction';
  const selected=result.data,latest=surfaces.find(s=>s.id===selected.surfaceId);
  return latest?.revision===selected.surfaceRevision
    ?'Recorded object · r'+selected.surfaceRevision
    :'Historical object · r'+selected.surfaceRevision+' · not current verification';
}
