import { parseArtifactRef, type JsonRecord, type Surface } from '@merlin/protocol';
import { check, digest, type Fact, type Ref, type Suggestion, type Workspace } from './boundary.ts';
import { flag } from './journal.ts';
import { observeManaged } from './managed.ts';
import type { Anchor, Job, State } from './types.ts';

export const surface = (s: State, id?: string) => s.workspace?.surfaces.find(v => v.id === id);
export const agent = (s: State, id?: string) => s.workspace?.agents.find(a => a.sessionId === id);
export const job = (s: State, id?: string | null) => s.jobs.find(j => j.id === id);
export const name = (f: Ref) => [f.surfaceId, f.objectId, f.property].join('/');
export const sameField = (a: Ref, b: Ref) => name(a) === name(b);
export const contradicts = (a: Fact, b: Fact) => sameField(a, b) && a.value !== b.value;
export const active = (j: Job) => !['cancelled', 'superseded', 'failed'].includes(j.phase);

export function matchesArtifact(original: unknown, current: Surface['artifact']): boolean {
  const pin = parseArtifactRef(original);
  return !!current && pin.id === current.id && pin.kind === current.kind &&
    (!pin.sha256 || !!current.sha256) && (current.revision > pin.revision || digest(current) === digest(pin));
}

export function compatible(c: JsonRecord, value: Fact['value']): boolean {
  return c.op === 'eq' ? value === c.expected : typeof value === 'number' && typeof c.expected === 'number' &&
    (c.op === 'lte' ? value <= c.expected : c.op === 'gte' && value >= c.expected);
}

function record(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Only an independently instrumented scalar projection can establish a fact. */
export function valueAt(s: State, ref: Ref): Fact['value'] | undefined {
  const objects = surface(s, ref.surfaceId)?.state.objects;
  if (!record(objects) || !Object.hasOwn(objects, ref.objectId)) return;
  const obj = objects[ref.objectId];
  if (!record(obj) || !Object.hasOwn(obj, ref.property)) return;
  const value = obj[ref.property];
  if (value === null || typeof value === 'boolean' || typeof value === 'number' ||
    (typeof value === 'string' && value.length <= 2048)) return value;
}

export function anchor(s: State, surfaceId?: string, objectId?: string): Anchor | null {
  const id = surfaceId ?? s.focus?.surfaceId;
  if (!id) {
    check(!objectId, 'missing_surface');
    return null;
  }
  const current = surface(s, id);
  check(current, 'missing_surface');
  const object = objectId ?? (s.selection?.surfaceId === id ? s.selection.objectId : undefined);
  if (object) {
    const objects = current.state.selectableObjects ?? current.state.objects;
    check(record(objects) && Object.hasOwn(objects, object), 'missing_object');
  }
  return { surfaceId: id, revision: current.revision, ...(object ? { objectId: object } : {}) };
}

export function contextKey(s: State): string {
  return digest({
    focus: s.focus, selection: s.selection, goal: s.goalId,
    project: s.workspace?.project.revision ?? null, protections: s.protections,
    turns: s.workspace?.agents.map(a => [a.sessionId, a.threadId, a.activeTurnId, a.phase, a.connection, a.queue, a.reviewIds ?? []]) ?? [],
    surfaces: s.workspace?.surfaces.map(v => [v.id, v.revision]) ?? [],
    intents: s.intents.map(i => [i.id, i.status]),
    jobs: s.jobs.filter(active).map(j => [j.id, j.phase, j.edits.length]),
  });
}

export function block(s: State, j: Job, reason: string) {
  j.phase = 'blocked';
  j.reason = reason;
  flag(s, reason, j.id);
}

export function conflicts(s: State, facts: Fact[], ignore?: string): string[] {
  const problems = new Set<string>();
  for (const f of facts) {
    if (facts.some(other => contradicts(f, other))) problems.add('contradiction:' + name(f));
    if (s.protections.some(g => contradicts(f, g))) problems.add('protected:' + name(f));
    for (const j of s.jobs) {
      if (active(j) && j.id !== ignore && j.expected.some(other => contradicts(f, other))) {
        problems.add('commitment:' + j.id);
      }
    }
    for (const req of s.intents) {
      if (req.status !== 'approved') continue;
      const spec = req.spec;
      if (!record(spec.scope) || spec.scope.surfaceId !== f.surfaceId || !Array.isArray(spec.checks)) continue;
      for (const c of spec.checks) {
        if (!record(c) || c.objectId !== f.objectId || c.property !== f.property) continue;
        if (!compatible(c, f.value)) problems.add('intent:' + req.id);
      }
    }
  }
  return [...problems];
}

export function recordSuggestion(s: State, offer: Suggestion) {
  const a = agent(s, offer.sessionId);
  check(s.projectId === offer.projectId && a?.threadId === offer.threadId &&
    a.activeTurnId === offer.turnId && a.connection === 'attached', 'stale_offer');
  check(offer.changes.every(c => surface(s, c.surfaceId)?.revision === offer.surfaceRevision), 'stale_offer');
  const issues = conflicts(s, offer.changes);
  for (const other of s.proposals) {
    if (other.surfaceRevision !== offer.surfaceRevision) continue;
    if (offer.changes.some(c => other.changes.some(v => contradicts(c, v)))) {
      issues.push('proposal:' + other.id);
      other.conflicts.push('proposal:' + offer.id);
    }
  }
  s.proposals = [...s.proposals.slice(-63), { ...offer, conflicts: issues }];
  if (issues.length) flag(s, 'proposal_conflict', offer.id);
}

function readTurn(s: State, j: Job) {
  const worker = agent(s, j.sessionId);
  if (!worker || worker.threadId !== j.threadId || worker.connection !== 'attached' ||
    worker.phase === 'uncertain' || worker.phase === 'disconnected') {
    if (j.controlIssue !== 'reconcile_session') flag(s, 'reconcile_session', j.id);
    j.controlIssue = 'reconcile_session';
    return;
  }
  if (worker.activeTurnId === j.turnId) {
    delete j.controlIssue;
    return;
  }
  if (worker.lastTurnId !== j.turnId || !['completed', 'interrupted', 'failed'].includes(worker.phase)) {
    if (j.controlIssue !== 'unmatched_turn') flag(s, 'unmatched_turn', j.id);
    j.controlIssue = 'unmatched_turn';
    return;
  }
  delete j.controlIssue;
  delete j.reason;
  if (j.managed) {
    j.managed.terminal = worker.phase as 'completed' | 'interrupted' | 'failed';
    if (j.stoppingFor === 'stop' && worker.phase !== 'interrupted') {
      flag(s, 'finished_before_interrupt', j.id);
      delete j.stoppingFor;
    }
  }
  if (j.stoppingFor) {
    j.phase = j.stoppingFor === 'replace' ? 'superseded' : 'cancelled';
    if (worker.phase === 'completed') flag(s, 'finished_before_interrupt', j.id);
  } else if (worker.phase === 'interrupted') {
    j.phase = 'cancelled';
    flag(s, 'worker_interrupted', j.id);
  } else if (worker.phase === 'failed') {
    j.phase = 'failed';
    flag(s, 'worker_failed', j.id);
  } else if (j.edits.some(e => !e.delivered)) {
    block(s, j, 'turn_ended_before_edit');
  } else {
    j.phase = 'waiting';
    j.reason = 'awaiting_evidence';
  }
}

export function grade(s: State, j: Job, verdict: NonNullable<Job['evidence']>) {
  j.evidence = verdict;
  j.phase = verdict.verdict === 'passed' ? 'verified' : verdict.verdict === 'needs_review' ? 'review'
    : verdict.verdict === 'failed' ? 'regressed' : 'blocked';
  delete j.reason;
  if (j.phase !== 'verified') {
    j.reason = verdict.verdict === 'failed' ? 'observation_disagrees' :
      verdict.verdict === 'needs_review' ? 'human_review' : 'missing_evidence';
    flag(s, j.reason, j.id);
  }
}

function observeEffect(s: State, j: Job) {
  if (!j.target || (!j.expected.length && !j.intentId)) {
    if (j.reason !== 'no_postcondition') flag(s, 'no_postcondition', j.id);
    j.reason = 'no_postcondition';
    return;
  }
  const current = surface(s, j.target.surfaceId);
  if (!current || (j.sourceArtifact && !matchesArtifact(j.sourceArtifact, current.artifact))) {
    const reason = current ? 'artifact_lineage_lost' : 'missing_target';
    if (j.reason !== reason) {
      delete j.evidence;
      block(s, j, reason);
    }
    return;
  }
  if (j.reason === 'missing_target' || j.reason === 'artifact_lineage_lost') {
    j.phase = 'waiting';
    j.reason = 'awaiting_evidence';
  }
  if (j.request.kind === 'work' && j.sourceArtifact && current.artifact!.revision <= j.sourceArtifact.revision) {
    j.reason = 'awaiting_build';
    return;
  }
  // Only an acknowledged non-mutating read may use the same exact revision.
  const readOnly = j.request.kind === 'use' && j.acknowledgedRevision === j.target.revision;
  if ((readOnly ? current.revision < j.target.revision : current.revision <= j.target.revision) ||
    (j.acknowledgedRevision !== undefined && current.revision < j.acknowledgedRevision)) return;
  if (j.evidence?.revision === current.revision) return;
  if (j.intentId) {
    delete j.evidence;
    // New build, old proof. Re-run the independent verifier before releasing dependencies.
    j.phase = 'waiting';
    j.reason = 'awaiting_replay';
    return;
  }
  const facts = [...j.expected, ...s.protections.filter(g => g.surfaceId === current.id)];
  const missing = facts.filter(f => valueAt(s, f) === undefined);
  const changed = facts.filter(f => valueAt(s, f) !== f.value);
  grade(s, j, {
    revision: current.revision, verdict: missing.length ? 'blocked' : changed.length ? 'failed' : 'passed',
    details: changed.map(name),
    ...(current.artifact ? { artifactRevision: current.artifact.revision } : {}),
    measurements: facts.flatMap(f => {
      const actual = valueAt(s, f);
      return actual === undefined ? [] : [{ objectId: f.objectId, property: f.property, actual, passed: actual === f.value }];
    }),
  });
}

// after[] points strictly to older jobs. Walk once in creation order so a
// regression revokes downstream eligibility without erasing past measurements.
export function refreshDependencies(s: State) {
  const certified = new Set<string>();
  for (const j of s.jobs) {
    const missing = j.after.filter(id => !certified.has(id));
    if (missing.length) {
      if (!j.blockedBy && ['running', 'verified', 'waiting'].includes(j.phase)) flag(s, 'dependency_regressed', j.id);
      j.blockedBy = missing;
    } else {
      delete j.blockedBy;
      if (j.phase === 'verified') certified.add(j.id);
    }
  }
}

/** A fresh read is the authoritative join of effects, session history and observations. */
export function reconcile(s: State, w: Workspace) {
  const old = s.workspace;
  check(w.cursor >= s.frontier && w.cursor >= (old?.cursor ?? 0) &&
    w.project.revision >= (old?.project.revision ?? 0), 'stale_snapshot');
  for (const prior of old?.surfaces ?? []) {
    const next = w.surfaces.find(v => v.id === prior.id);
    if (!next) continue;
    check(next.revision > prior.revision ||
      (next.revision === prior.revision && digest(next) === digest(prior)), 'stale_surface');
    if (next.artifact && prior.artifact?.id === next.artifact.id) {
      check(next.artifact.revision > prior.artifact.revision || digest(next.artifact) === digest(prior.artifact),
        'stale_artifact');
    }
  }
  s.workspace = w;
  s.observedAt = s.changedAt;
  for (const a of w.agents) {
    const prior = old?.agents.find(p => p.sessionId === a.sessionId && p.activeTurnId === a.activeTurnId);
    if (a.reviewIds?.some(id => !prior?.reviewIds?.includes(id))) flag(s, 'worker_review_requested', a.sessionId);
  }
  s.frontier = w.cursor;
  if (s.selection && surface(s, s.selection.surfaceId)?.revision !== s.selection.surfaceRevision) {
    s.selection = null;
    flag(s, 'selection_expired');
  }
  if (s.focus && !surface(s, s.focus.surfaceId)) s.focus = null;
  s.proposals = s.proposals.filter(p => {
    const author = agent(s, p.sessionId);
    return author?.connection === 'attached' && author.activeTurnId === p.turnId && author.threadId === p.threadId &&
      p.changes.every(c => surface(s, c.surfaceId)?.revision === p.surfaceRevision);
  });
  for (const g of s.protections) {
    if (valueAt(s, g) !== g.value && (!old || valueAt({ ...s, workspace: old }, g) === g.value)) {
      flag(s, 'protected_regression:' + name(g));
    }
  }
  for (const j of s.jobs) {
    if (s.pending?.jobId === j.id || s.uncertain.some(c => c.kind !== 'resume' && c.jobId === j.id)) continue;
    if (j.phase === 'running' || j.phase === 'stopping') readTurn(s, j);
    if (j.managed && s.schedule && s.changedAt >= s.schedule.expiresAt) {
      if (j.phase === 'queued') block(s, j, 'grant_expired');
      if (j.phase === 'running') {
        j.phase = 'stopping';
        j.stoppingFor = 'stop';
        flag(s, 'grant_expired', j.id);
      }
    }
    if (j.managed && (['waiting', 'regressed', 'verified', 'review', 'completed'].includes(j.phase) ||
      ['missing_evidence', 'publication_unavailable', 'publication_stale'].includes(j.reason ?? ''))) {
      observeManaged(s, j);
    } else if (['waiting', 'regressed', 'verified', 'review'].includes(j.phase) ||
      ['missing_evidence', 'missing_target', 'artifact_lineage_lost'].includes(j.reason ?? '')) {
      observeEffect(s, j);
    }
  }
  refreshDependencies(s);
  if (s.question && contextKey(s) !== s.question.basis) {
    s.question = null;
    flag(s, 'clarification_expired');
  }
}

export function currentTarget(s: State, j: Job): Surface | undefined {
  const item = surface(s, j.target?.surfaceId);
  return item?.revision === j.target?.revision ? item : undefined;
}
