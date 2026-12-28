import { check, digest } from './boundary.ts';
import type { Journal } from './journal.ts';
import { publicationOf } from './managed.ts';
import type { State } from './types.ts';

/** A reservation records one attempt. Only canonical Core facts can show a result. */
export type OutputReservation =
  | {kind:'publish'; requestId:string; jobId:string; admissionId:string}
  | {kind:'verify'; requestId:string; approvalEventId:string; publicationEventId:string};
export type OutputOperation =
  | {kind:'publish'; expectedProjectRevision:number;
    input:{requestId:string;sessionId:string;expectedTurnId:string;expectedRevision:number|null}}
  | {kind:'verify'; expectedProjectRevision:number;
    input:{requestId:string;requirementId:string;expectedSurfaceRevision:number;manifestSha256:string}};

function nextOutput(s:State):{reservation:OutputReservation;operation:OutputOperation}|null {
  const g=s.schedule, w=s.workspace, facts=w?.managed;
  if(!w || !facts || g?.policy.mode!=='fixture' || s.changedAt>=g.expiresAt || s.pending ||
    s.frontier!==w.cursor || s.paused) return null;
  const attempts=g.outputs??[];
  const expectedProjectRevision=w.project.revision;
  const preview=w.surfaces.find(v=>v.id==='workspace-preview');
  if(attempts.filter(a=>a.kind==='publish').length<16 && facts.publications.length<16){
    for(const j of s.jobs){
      const admissionId=j.managed?.admissionId;
      if(!admissionId || !j.turnId || !j.sessionId || j.phase!=='waiting' || j.reason!=='awaiting_publication' ||
        j.managed?.output!=='preview' || j.managed.terminal!=='completed' || j.managed.revision!==expectedProjectRevision ||
        j.stoppingFor || j.controlIssue || s.uncertain.some(c=>c.jobId===j.id) ||
        attempts.some(a=>a.kind==='publish'&&a.admissionId===admissionId))continue;
      const agent=w.agents.find(a=>a.sessionId===j.sessionId);
      if(agent?.connection!=='attached'||agent.phase!=='completed'||agent.threadId!==j.threadId||
        agent.workerId!==j.assignment?.workerId||agent.lastTurnId!==j.turnId||agent.activeTurnId||agent.queue.length)continue;
      const requestId=digest(['publish',g.grantId,admissionId]);
      return {reservation:{kind:'publish',requestId,jobId:j.id,admissionId},
        operation:{kind:'publish',expectedProjectRevision,input:{requestId,sessionId:j.sessionId,
          expectedTurnId:j.turnId,expectedRevision:preview?.revision??null}}};
    }
  }
  if(!preview?.artifact || attempts.filter(a=>a.kind==='verify').length>=64)return null;
  const pin=facts.publications.find(p=>!p.revoked && p.surfaceId===preview.id &&
    p.artifact.revision===preview.revision && digest(p.artifact)===digest(preview.artifact));
  if(!pin?.artifact.sha256 || !s.jobs.some(j=>publicationOf(s,j)===pin))return null;
  const {publicationEventId}=pin;
  for(const ref of facts.approved){
    const {approvalEventId}=ref;
    if(ref.surfaceId!==preview.id || ref.revision>=preview.revision ||
      !facts.publications.some(p=>!p.revoked && p.artifact.revision===ref.revision &&
        p.surfaceId===ref.surfaceId && p.artifact.sha256===ref.manifestSha256) ||
      facts.verifications.some(v=>v.approvalEventId===approvalEventId && v.publicationEventId===publicationEventId) ||
      attempts.some(a=>a.kind==='verify' && a.approvalEventId===approvalEventId && a.publicationEventId===publicationEventId))continue;
    const requestId=digest(['verify',g.grantId,approvalEventId,publicationEventId]);
    return {reservation:{kind:'verify',requestId,approvalEventId,publicationEventId},
      operation:{kind:'verify',expectedProjectRevision,input:{requestId,requirementId:ref.requirementId,
        expectedSurfaceRevision:preview.revision,manifestSha256:pin.artifact.sha256}}};
  }
  return null;
}

export function reserveOutput(db:Journal):OutputOperation|null {
  const next=nextOutput(db.current);
  if(!next)return null;
  const {reservation,operation}=next;
  db.write('output.'+reservation.kind+'.reserved',s=>{
    check(s.schedule && s.changedAt<s.schedule.expiresAt,'grant_expired');
    (s.schedule.outputs??=[]).push(reservation);
  },reservation.requestId);
  return operation;
}
