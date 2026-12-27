import { parseEvent, parseJson, parseSurface } from '@merlin/protocol';
import { check, parseAgent } from './boundary.ts';
import { flag } from './journal.ts';
import type { Command, Receipt, State } from './types.ts';
import { block, job, surface } from './workspace.ts';

/** Reject a mismatched acknowledgment as unknown. It cannot prove absence of an effect. */
export function validateReceipt(c: Command, raw: Receipt, s: State): Receipt {
  const r = parseJson(raw) as unknown as Receipt;
  if (r.status === 'unknown') return r;
  check(r.requestId === c.requestId, 'receipt_mismatch');
  if (r.status === 'rejected') {
    check(['denied', 'stale', 'unavailable', 'invalid'].includes(r.code), 'unknown_rejection');
    return r;
  }
  if (c.kind === 'action') {
    check(r.status === 'applied', 'unconfirmed_action');
    const e = parseEvent(r.event);
    const receipt = parseSurface(e.payload.surface);
    const a = surface(s, c.request.surfaceId)?.actions.find(a => a.id === c.request.actionId);
    check(a && e.type === (a.mutates ? 'surface.updated' : 'action.completed') && e.source === 'system' &&
      e.projectId === c.projectId && e.seq && e.payload.requestId === c.requestId &&
      e.payload.actionId === c.request.actionId && receipt.projectId === c.projectId &&
      receipt.id === c.request.surfaceId &&
      receipt.revision === c.request.expectedRevision + Number(a.mutates), 'invalid_action_receipt');
    return { ...r, event: e };
  }
  check(r.status === 'accepted', 'unconfirmed_control');
  const a = parseAgent(r.agent, c.projectId);
  if (s.schedule) check(a.mode === s.schedule.policy.mode && a.workerId === c.fence?.workerId, 'unrelated_worker');
  if (c.kind === 'open') check(c.workerId === a.workerId, 'unrelated_worker');
  else check(c.sessionId === a.sessionId && c.threadId === a.threadId, 'unrelated_session');
  if (c.kind === 'submit') {
    check(r.turnId && (a.activeTurnId === r.turnId || a.lastTurnId === r.turnId), 'unrelated_turn');
  }
  if (c.kind === 'steer' || c.kind === 'interrupt') {
    check(c.expectedTurnId === r.turnId && (a.activeTurnId === r.turnId || a.lastTurnId === r.turnId), 'unrelated_turn');
  }
  return { ...r, agent: a };
}

export function applyReceipt(s: State, c: Command, result: Receipt) {
  s.pending = null;
  if (result.status === 'unknown') {
    if (!s.uncertain.some(u => u.requestId === c.requestId)) s.uncertain.push(c);
    const unresolved = job(s, c.jobId);
    if (unresolved && c.kind !== 'resume') unresolved.phase = 'unknown';
    flag(s, 'unknown_admission', c.jobId);
    return;
  }
  s.uncertain = s.uncertain.filter(u => u.requestId !== c.requestId);
  if (c.kind === 'resume') {
    s.resumeSession = null;
    if (result.status === 'rejected') flag(s, 'resume_' + result.code);
    return;
  }
  const j = job(s, c.jobId);
  check(j, 'unknown_job');
  if (c.kind === 'steer' || c.kind === 'interrupt') j.phase = j.stoppingFor ? 'stopping' : 'running';
  else if (j.stoppingFor) j.phase = j.stoppingFor === 'replace' ? 'superseded' : 'cancelled';
  else if (j.phase === 'unknown') j.phase = 'queued';
  if (result.status === 'rejected') {
    if (c.kind === 'interrupt' || c.kind === 'steer') {
      // The turn may still be running. Prevent automatic control retries.
      const reason = 'control_' + result.code;
      if (c.kind !== 'steer' || !j.stoppingFor) j.reason = reason;
      flag(s, reason, j.id);
    } else if (j.phase === 'queued') block(s, j, 'admission_' + result.code);
    return;
  }
  if (result.status === 'applied') {
    s.frontier = Math.max(s.frontier, result.event.seq!);
    j.acknowledgedRevision = parseSurface(result.event.payload.surface).revision;
    j.phase = 'waiting';
    j.reason = 'awaiting_evidence';
    if (j.stoppingFor) flag(s, 'committed_before_stop', j.id);
    return;
  }
  switch (c.kind) {
    case 'open':
      j.sessionId = result.agent.sessionId;
      j.threadId = result.agent.threadId;
      break;
    case 'submit':
      if (j.managed) j.managed.admissionId = c.requestId;
      j.sessionId = result.agent.sessionId;
      j.threadId = c.threadId;
      j.turnId = result.turnId!;
      j.phase = j.stoppingFor ? 'stopping' : 'running';
      break;
    case 'steer': {
      const first = j.edits.find(e => !e.delivered);
      check(first, 'unknown_edit');
      first.delivered = true;
      break;
    }
    case 'interrupt':
      j.interruptRequested = true;
      break;
  }
}
