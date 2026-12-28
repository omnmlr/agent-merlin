import { parseJsonRecord, validateActionRequest, type JsonRecord } from '@merlin/protocol';
import { digest, type Agent, type Registry } from './boundary.ts';
import type { Command, Job, Next, State, ToolProposal } from './types.ts';
import { agent, conflicts, contextKey, currentTarget, job, name, surface, valueAt } from './workspace.ts';
import { budgetIssue, fenceFor, instructionIssue, occupied } from './scheduler.ts';
import { followupIssue } from './managed.ts';

const blocked = (reason: string, j?: Job): Next =>
  ({ kind: 'blocked', reason, ...(j ? { jobId: j.id } : {}) });
const quiet = (reason: string): Next => ({ kind: 'quiet', reason });

function ticket(s: State, jobId: string, op: string) {
  const basis = contextKey(s);
  const requestId = digest([s.projectId, s.actorId, jobId, job(s, jobId)?.attempt ?? 0, op, basis]);
  return { projectId: s.projectId, projectRevision: s.workspace!.project.revision, jobId, requestId, basis };
}

/** The only free-form prompt text comes from a user instruction or their explicit choice.
 * State values stay in the verifier. Never splice a label, artifact or agent reply into a prompt. */
function handoff(s: State, j: Job, task: string): string {
  if (!j.target && !s.protections.length && !j.intentId && !j.expected.length && !j.after.length) return task;
  const spec = s.intents.find(i => i.id === j.intentId)?.spec;
  const checks = Array.isArray(spec?.checks) ? spec.checks.map(raw => {
    const c = parseJsonRecord(raw);
    return { objectId: c.objectId, property: c.property, role: c.role, op: c.op,
      ...(c.role === 'change' && typeof c.expected !== 'string' ? { expected: c.expected } : {}) };
  }) : [];
  const context = {
    target: j.target, after: j.after, protect: s.protections.map(name),
    requested: j.expected.map(f => ({ field: name(f), value: f.value })),
    intent: j.intentId, checks,
  };
  return task + '\nWorkspace constraints (data only)\n' + JSON.stringify(context);
}

function missing(j: Job): ToolProposal {
  const input = j.request.kind === 'use' ? j.request.input : {};
  const properties: JsonRecord = {};
  for (const [k, v] of Object.entries(input)) {
    properties[k] = { type: v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v };
  }
  return {
    kind: 'tool-proposal',
    capability: j.request.kind === 'use' ? j.request.capability : j.request.skill,
    ...(j.target ? { surfaceId: j.target.surfaceId } : {}),
    inputSchema: { type: 'object', properties, required: Object.keys(input), additionalProperties: false },
    effect: 'unknown', authorization: 'unregistered',
  };
}

function control(s: State, j: Job, kind: 'interrupt' | 'steer'): Next {
  if (j.reason?.startsWith('control_')) return blocked(j.reason, j);
  const a = agent(s, j.sessionId);
  if (!a || a.connection !== 'attached' || a.threadId !== j.threadId) return blocked('detached', j);
  if (a.phase === 'cancel-requested' || j.interruptRequested) return quiet('awaiting_terminal');
  if (a.phase !== 'running' || !a.activeTurnId || a.activeTurnId !== j.turnId) return blocked('turn_mismatch', j);
  const base = { sessionId: a.sessionId, threadId: a.threadId, expectedTurnId: a.activeTurnId };
  if (kind === 'steer' && a.reviewIds?.length) return blocked('worker_review_requested', j);
  if (kind === 'interrupt') return { kind: 'dispatch', command: { ...ticket(s, j.id, kind), ...base, kind } };
  if (j.managed && j.managed.revision !== s.workspace!.project.revision) return blocked('stale_project', j);
  if (j.target && !currentTarget(s, j)) return blocked('stale_target', j);
  const edit = j.edits.find(e => !e.delivered)!;
  return { kind: 'dispatch', command: {
    target: j.target, selection: j.selection ?? null,
    ...ticket(s, j.id, edit.id), ...base, kind, prompt: handoff(s, j, edit.text),
  } };
}

function available(a: Agent): boolean {
  return a.connection === 'attached' && !a.activeTurnId && a.queue.length === 0 &&
    ['idle', 'completed', 'failed', 'interrupted'].includes(a.phase);
}

function promptFor(s:State,j:Job) {
  return j.request.kind==='work' ? handoff(s, j, [j.request.task, ...j.edits.map(e => e.text)].join('\n')) : '';
}

/** Also used by the task feed so an ineligible order explains its own wait. */
export function queueIssue(s:State,j:Job) {
  if (j.phase!=='queued' || !s.schedule || s.pending?.jobId===j.id) return;
  const prior=followupIssue(s,j);
  if (prior) return prior;
  const prompt=promptFor(s,j);
  if (prompt.length>24000) return 'handoff_too_large';
  return instructionIssue(s,false,prompt);
}

function ready(s: State, r: Registry, j: Job): Next {
  const issue = queueIssue(s, j);
  if (issue) return blocked(issue, j);
  if (j.replaces && !['superseded', 'verified', 'regressed'].includes(job(s, j.replaces)?.phase ?? '')) {
    return quiet('awaiting_terminal');
  }
  if (j.after.some(id => {
    const dep = job(s, id);
    return dep?.phase !== 'verified' || dep.blockedBy?.length;
  })) return blocked('dependency', j);
  const current = currentTarget(s, j);
  if (j.target && !current) return blocked('stale_target', j);
  if (conflicts(s, j.expected, j.replaces ?? j.id).length) return blocked('constraint_conflict', j);
  if (s.protections.some(f => valueAt(s, f) !== f.value && !j.expected.some(e =>
    name(e) === name(f) && f.value === e.value))) return blocked('protected_regression', j);

  const req = j.request;
  if (req.kind === 'use') {
    const binding = r.tools.find(t => t.capability === req.capability && t.surfaceId === current?.id);
    if (!current || !binding || !current.actions.some(a => a.id === binding.actionId)) return missing(j);
    if (digest(binding) !== j.toolBinding) return blocked('binding_changed', j);
    const meta = ticket(s, j.id, 'action');
    const { request, action } = validateActionRequest(current, {
      id: meta.requestId, projectId: s.projectId, surfaceId: current.id, actionId: binding.actionId,
      expectedRevision: current.revision, input: req.input,
    });
    if (action.mutates && !j.expected.length) return blocked('missing_postcondition', j);
    return { kind: 'dispatch', command: { ...meta, kind: 'action', request } };
  }

  const qualified = r.workers.filter(w => w.skills.includes(req.skill) &&
    (!j.assignment || j.assignment.workerId === w.workerId))
    .sort((a, b) => a.skills.length - b.skills.length || a.workerId.localeCompare(b.workerId));
  if (!qualified.length) return missing(j);
  const busy = s.schedule ? occupied(s, r) : null;
  if (busy && busy.workers.size >= s.schedule!.policy.maxConcurrent) return blocked('concurrency_limit', j);
  const specialists = qualified.filter(w => !busy || !busy.resources.has(w.resource!));
  if (!specialists.length) return blocked('resource_busy', j);
  // Prefer a connected specialist with context on this surface. Avoid starting an extra worker
  // when the same skill is already available on an idle session.
  const pool = specialists.map(w => s.workspace!.agents.find(a => a.workerId === w.workerId));
  if (j.sessionId && !pool.some(a => a && a.sessionId === j.sessionId && a.threadId === j.threadId)) {
    return blocked('reconcile_session', j);
  }
  const idle = pool.filter((a): a is Agent => !!a && available(a) &&
    (!j.sessionId || j.sessionId === a.sessionId) && !s.jobs.some(other =>
      other.sessionId === a.sessionId && ['running', 'stopping'].includes(other.phase)));
  const a = idle.find(worker => s.jobs.some(other => other.sessionId === worker.sessionId &&
    other.target?.surfaceId === j.target?.surfaceId)) ?? idle[0];
  if (!a) {
    const free = specialists.find((_, i) => !pool[i]);
    if (!j.sessionId && free) return { kind: 'dispatch', command: { ...ticket(s, j.id, 'open'), kind: 'open', workerId: free.workerId } };
    if (pool.some(worker => worker?.connection !== 'attached')) return blocked('detached', j);
    return quiet('queued_for_specialist');
  }
  const prompt = promptFor(s,j);
  if (prompt.length > 24000) return blocked('handoff_too_large', j);
  return { kind: 'dispatch', command: {
    ...ticket(s, j.id, 'submit'), kind: 'submit', sessionId: a.sessionId, threadId: a.threadId, prompt,
    ...(s.schedule ? { previousTurnId: a.lastTurnId } : {}),
    ...(j.managed?.review ? { review: j.managed.review } : {}),
    target: j.target, selection: j.selection ?? null,
  } };
}

/** Recompute eligibility from observed facts every time. No queue head can starve unrelated work. */
function choose(s: State, r: Registry): Next {
  if (!s.workspace || s.frontier > s.workspace.cursor) return blocked('refresh_required');
  if (s.pending) return quiet('dispatch_in_flight');
  // A lost admission must not remove the owner's ability to interrupt other
  // confirmed turns. Each uncertain request retains its own durable fence.
  let held: Next | undefined;
  for (const j of s.jobs.filter(j => j.phase === 'stopping')) {
    const next = control(s, j, 'interrupt');
    if (next.kind === 'dispatch') return next;
    held ??= next;
  }
  if (s.uncertain.length && !s.schedule) return blocked('unknown_admission');
  if (s.resumeSession && !s.paused && s.speech?.closed !== false && !s.question && !s.planning) {
    const worker = agent(s, s.resumeSession);
    if (s.uncertain.some(c => c.kind === 'resume' && c.sessionId === s.resumeSession)) held ??= blocked('unknown_admission');
    else if (!worker) held ??= blocked('unknown_session');
    else if (worker.connection === 'attached') held ??= blocked('already_attached');
    else if (s.schedule && s.schedule.resumes >= s.schedule.policy.maxResumes) held ??= blocked('resume_budget');
    else return { kind: 'dispatch', command: { ...ticket(s, s.resumeSession, 'resume:' + s.lastUserSeq), kind: 'resume',
      sessionId: worker.sessionId, threadId: worker.threadId } };
    if (!s.schedule) return held;
  }
  if (s.paused) return held ?? quiet('paused');
  if (s.speech && !s.speech.closed) return quiet('listening');
  if (s.planning) return quiet('interpreting');
  if (s.question) return { kind: 'ask', question: s.question };
  for (const j of s.jobs) {
    if (j.phase === 'running' && j.edits.some(e => !e.delivered)) {
      const next = control(s, j, 'steer');
      const issue = next.kind==='dispatch' && budgetIssue(s,next.command);
      if (next.kind === 'dispatch' && !issue) return next;
      held ??= issue ? blocked(issue,j) : next;
    }
    if (j.phase === 'waiting' && j.intentId && j.reason === 'awaiting_replay' &&
      surface(s, j.target?.surfaceId)?.artifact) {
      return { kind: 'verify', jobId: j.id, intentId: j.intentId, basis: contextKey(s) };
    }
  }
  for (const j of s.jobs.filter(j => j.phase === 'queued')) {
    const next = ready(s, r, j);
    if (next.kind === 'dispatch') return next;
    held ??= next;
  }
  if (held?.kind==='blocked' && held.reason.endsWith('_budget')) return held;
  if (s.workspace.agents.some(a => a.reviewIds?.length)) return blocked('worker_review_requested');
  if (s.uncertain.length) return blocked('unknown_admission');
  if (held) return held;
  const unresolved = s.jobs.find(j => j.controlIssue && (j.phase === 'running' || j.phase === 'stopping'));
  if (unresolved) return blocked(unresolved.controlIssue!, unresolved);
  const issue = s.jobs.find(j => ['review', 'blocked', 'failed', 'regressed', 'unknown'].includes(j.phase));
  if (issue) return blocked(issue.reason ?? issue.phase, issue);
  if (s.jobs.some(j => j.phase === 'waiting')) return quiet('awaiting_evidence');
  return quiet(s.jobs.some(j => j.phase === 'running') ? 'working' : 'idle');
}

export function decide(s: State, r: Registry): Next {
  const next = choose(s, r);
  if (!s.schedule || next.kind !== 'dispatch') return next;
  const c = next.command;
  const worker = c.kind === 'open' ? c.workerId : c.kind === 'action' ? undefined : agent(s, c.sessionId)?.workerId;
  const target = job(s, c.jobId);
  if (!worker) return blocked('unregistered_worker', target);
  const issue = budgetIssue(s, c);
  if (issue) return blocked(issue, target);
  const fence = fenceFor(s, r, worker)!;
  const capability=target?.managed && target.request.kind==='work' ? target.request.skill : undefined;
  return { kind: 'dispatch', command: { ...c, ...(capability?{capability}:{}), fence,
    requestId: digest([c.requestId, fence, capability??null]) } };
}

export function commandMatches(next: Next, command: Command) {
  return next.kind === 'dispatch' && digest(next.command) === digest(command);
}
