import type { Job, State } from './types.ts';
import { publicationOf } from './managed.ts';
import { queueIssue } from './agenda.ts';

export type TaskStatus = 'queued' | 'running' | 'waiting' | 'blocked' | 'reviewing' | 'completed'
  | 'failed' | 'cancelled' | 'uncertain';

function status(s: State, j: Job, fresh: boolean): TaskStatus {
  const worker = s.workspace?.agents.find(a => a.sessionId === j.sessionId);
  if (j.phase === 'unknown' || j.controlIssue ||
    (!fresh && ['running', 'stopping', 'verified'].includes(j.phase))) return 'uncertain';
  if (j.reason?.startsWith('control_')) return 'blocked';
  if (j.phase === 'stopping') return 'waiting';
  if (j.phase === 'review' || (j.phase === 'running' && worker?.reviewIds?.length)) return 'reviewing';
  if (j.phase === 'regressed' || j.phase === 'blocked' || j.blockedBy?.length) return 'blocked';
  if (j.phase === 'verified') return 'completed';
  if (j.phase === 'superseded') return 'cancelled';
  return j.phase;
}

/** Immutable journal projection. No prompt, command text, arbitrary markup, or URL. */
export function checkpoint(s: State, j: Job, fresh = true) {
  const issue=queueIssue(s,j);
  const p = publicationOf(s, j);
  const current = s.workspace?.surfaces.find(v => v.id === p?.surfaceId);
  const worker = s.workspace?.agents.find(a => a.sessionId === j.sessionId);
  const turn = worker?.activeTurnId === j.turnId && worker?.threadId === j.threadId;
  return {
    jobId: j.id, skill: j.request.kind === 'work' ? j.request.skill : j.request.capability,
    status: issue && issue!=='awaiting_predecessor' ? 'blocked' as const : status(s, j, fresh),
    phase: j.phase, reason: j.controlIssue ?? j.reason ?? issue ?? null,
    workerId: j.assignment?.workerId ?? null, sessionId: j.sessionId ?? null, threadId: j.threadId ?? null,
    turnId: j.turnId ?? null, predecessor: j.managed?.predecessor ?? null, after: j.after, blockedBy: j.blockedBy ?? [],
    terminal: j.managed?.terminal ?? null, admissionId: j.managed?.admissionId ?? null,
    acceptedBy: j.managed?.acceptedBy ?? null, requirementId: j.managed?.review?.requirementId ?? null,
    activity: turn && fresh ? worker?.activity ?? null : null,
    reviews: turn && fresh ? worker?.reviewIds ?? [] : [],
    pending: s.pending?.jobId === j.id ? s.pending.kind : null,
    artifact: p ? {
      id: p.artifact.id, revision: p.artifact.revision, manifestSha256: p.artifact.sha256!,
      htmlSha256: p.htmlSha256, bytes: p.bytes, publicationEventId: p.publicationEventId,
      revoked: p.revoked, current: fresh && !p.revoked && current?.revision === p.artifact.revision &&
        current.artifact?.id === p.artifact.id && current.artifact.sha256 === p.artifact.sha256,
    } : null,
    evidence: j.evidence ? {
      revision: j.evidence.revision, verdict: j.evidence.verdict, verificationId: j.evidence.verificationId ?? null,
      issues: j.evidence.details.slice(0, 16), fresh,
    } : null,
  };
}
export type Checkpoint = ReturnType<typeof checkpoint>;
export interface TaskChange {
  seq: number;
  projectId: string;
  at: number;
  revision: number;
  coreCursor: number;
  cause: string;
  correlation: string | null;
  task: Checkpoint;
}

export function recap(tasks: Checkpoint[], fresh: boolean, decisions:readonly {kind:'clarification'|'plan-review'}[] = []) {
  if (!fresh) return 'The workspace needs a fresh read. Task details are last observed.';
  if (!tasks.length && !decisions.length) return 'No managed tasks have been requested.';
  const problems = tasks.filter(t => ['blocked', 'failed', 'uncertain'].includes(t.status));
  const active = tasks.filter(t => t.status === 'running');
  const reviewing = tasks.filter(t => t.status === 'reviewing');
  const waiting = tasks.filter(t => t.status === 'waiting' || t.status === 'queued');
  const last = tasks.findLast(t => t.status === 'completed');
  const lines: string[] = [];
  if (problems.length) {
    const first = problems.find(t => t.evidence?.verdict === 'failed') ?? problems[0]!;
    lines.push(first.evidence?.verdict === 'failed' ?
      'Revision ' + first.evidence.revision + ' failed a protected check.' :
      first.jobId + ' is ' + first.status + '.');
  }
  if (decisions.length) lines.push(decisions.length + ' owner decision' + (decisions.length===1?'':'s') + ' pending (' +
    decisions.filter(d=>d.kind==='clarification').length + ' clarification, ' +
    decisions.filter(d=>d.kind==='plan-review').length + ' plan review).');
  if (active.length) lines.push('Working on ' + active.slice(0,3).map(t => t.jobId).join(', ') +
    (active.length > 3 ? ' and ' + (active.length - 3) + ' more.' : '.'));
  if (reviewing.length) lines.push('Review needed for ' + reviewing[0]!.jobId + '.');
  if (waiting.length) lines.push(waiting.length + ' waiting or queued.');
  if (last) lines.push(last.jobId + (last.evidence?.verdict === 'passed' ?
    ' passed verification on revision ' + last.evidence.revision + '.' : ' was accepted by the owner.'));
  return lines.slice(0,4).join(' ') || 'No active work.';
}
