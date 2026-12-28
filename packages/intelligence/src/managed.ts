import { z } from 'zod';
import { parseArtifactRef, parseJson } from '@merlin/protocol';
import { check, digest, id, type Registry, type Workspace } from './boundary.ts';
import { direct } from './direct.ts';
import type { Journal } from './journal.ts';
import type { Job, State } from './types.ts';
import { agent, block, grade, job, refreshDependencies, surface } from './workspace.ts';

const revision = z.int().nonnegative();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const opaque = z.string().min(1).max(180).regex(/^[^\x00-\x1f\x7f]+$/);
const turn = z.strictObject({ jobId: id, sessionId: id, threadId: opaque, turnId: opaque });
export type ObservedTurn = z.infer<typeof turn>;
const plan = z.strictObject({
  requirementId: id, planHash: hash, captureId: id, approvalEventId: id,
  surfaceId: id, objectId: id, revision, manifestSha256: hash, selectionDigest: hash,
});
export type ReviewedPlan = z.infer<typeof plan>;

const publication = turn.extend({
  projectId: id, workerId: id, requestId: hash, mode: z.enum(['fixture', 'live']),
  surfaceId: id, artifact: z.unknown().transform(parseArtifactRef), htmlSha256: hash,
  bytes: z.int().min(1).max(524288), acceptedEventId: id, completedEventId: id, fileEventId: id,
  publicationEventId: id, revoked: z.boolean(),
});
export type Publication = z.infer<typeof publication>;
const verification = z.strictObject({
  verificationId: id, requirementId: id, approvalEventId: id, publicationEventId: id, bundleSha256: hash,
  verdict: z.enum(['passed', 'failed', 'blocked', 'needs_review']), issues: z.array(id).max(256),
});
const pendingDecision = z.discriminatedUnion('kind', [
  z.strictObject({kind:z.literal('clarification'), captureId:id, publicationEventId:id, choiceIds:z.array(id).min(1).max(16)}),
  z.strictObject({kind:z.literal('plan-review'), captureId:id, publicationEventId:id, requirementId:id, planHash:hash}),
]);
const facts = z.strictObject({
  publications: z.array(publication).max(16),
  approved: z.array(plan).max(64),
  verifications: z.array(verification).max(64),
  pendingDecisions: z.array(pendingDecision).max(32).optional(),
});
export type ManagedFacts = z.infer<typeof facts>;

/** Only the trusted Core read adapter supplies these joins. Event hints cannot supply them. */
export function parseManagedFacts(input: ManagedFacts, w: Workspace): ManagedFacts {
  const data = facts.parse(parseJson(input));
  for (const p of data.publications) {
    const a = p.artifact;
    const source = w.agents.find(v => v.sessionId === p.sessionId);
    check(p.projectId === w.project.id && source?.workerId === p.workerId &&
      source.mode === p.mode && source.threadId === p.threadId &&
      p.surfaceId === 'workspace-preview' && a.kind === 'static-preview-manifest' && !!a.sha256 &&
      a.uri === '/preview/' + p.projectId + '/' + a.revision + '/' + a.sha256 + '/preview.html' &&
      new Set([p.acceptedEventId, p.completedEventId, p.fileEventId, p.publicationEventId]).size === 4,
      'invalid_publication');
  }
  const unique = (list: (string | number)[]) => new Set(list).size === list.length;
  check(unique(data.publications.map(p => p.jobId)) && unique(data.publications.map(p => p.requestId)) &&
    unique(data.publications.map(p => p.publicationEventId)) && unique(data.publications.map(p => p.artifact.revision)) &&
    unique(data.approved.map(p => p.requirementId)) && unique(data.verifications.map(v => v.requirementId)),
    'ambiguous_publication');
  for (const ref of data.approved) {
    check(ref.requirementId === 'intent-' + ref.planHash && data.publications.some(p =>
      p.surfaceId === ref.surfaceId && p.artifact.revision === ref.revision && p.artifact.sha256 === ref.manifestSha256),
    'invalid_plan_source');
  }
  for (const v of data.verifications) {
    check(data.approved.some(p => p.requirementId === v.requirementId && p.approvalEventId === v.approvalEventId) &&
      data.publications.some(p => p.publicationEventId === v.publicationEventId) &&
      (v.verdict !== 'passed' || !v.issues.length), 'invalid_verification');
  }
  const pending = data.pendingDecisions ?? [];
  check(unique(pending.map(p=>p.captureId)) && pending.every(p=>data.publications.some(pub=>
    !pub.revoked && pub.publicationEventId===p.publicationEventId && w.surfaces.some(s=>s.id===pub.surfaceId &&
      s.revision===pub.artifact.revision && s.artifact?.id===pub.artifact.id && s.artifact?.sha256===pub.artifact.sha256)) &&
    (p.kind==='clarification' ? unique(p.choiceIds) : p.requirementId==='intent-'+p.planHash &&
      !data.approved.some(a=>a.requirementId===p.requirementId))), 'invalid_pending_decision');
  return data;
}

const instruction = z.string().trim().min(1).max(2048).regex(/^[^\x00-\x1f\x7f]+$/);
const start = z.strictObject({
  kind: z.literal('start'), workerId: id, skill: id, instruction,
  output: z.enum(['preview', 'checkpoint']), after: z.array(id).max(32).default([]),
});
const order = z.strictObject({
  id, projectId: id, actorId: id, seq: z.int().positive(), expectedProjectRevision: revision,
  direction: z.discriminatedUnion('kind', [
    start,
    start.extend({ kind: z.literal('queue'), observed: turn, review: plan.optional() }),
    start.extend({ kind: z.literal('replace'), observed: turn }),
    z.strictObject({ kind: z.literal('steer'), observed: turn, instruction }),
    z.strictObject({ kind: z.literal('interrupt'), observed: turn }),
    z.strictObject({ kind: z.literal('cancel'), jobId: id }),
    z.strictObject({ kind: z.literal('discard'), observed: turn }),
    z.strictObject({ kind: z.literal('accept'), observed: turn, publicationEventId: id.nullable() }),
    z.strictObject({ kind: z.literal('resume'), sessionId: id, threadId: opaque }),
  ]),
});
/** Server-internal. The host resolves capability templates. Never bind arbitrary client prompts here. */
export type ManagedOrder = z.input<typeof order>;
export type ManagedTask = {
  revision: number;
  output: 'preview' | 'checkpoint';
  predecessor?: ObservedTurn;
  review?: ReviewedPlan;
  admissionId?: string;
  publicationId?: string;
  acceptedBy?: string;
  terminal?: 'completed' | 'interrupted' | 'failed';
};

function observed(s: State, ref: ObservedTurn, running: boolean) {
  const j = job(s, ref.jobId);
  const a = agent(s, ref.sessionId);
  check(j?.managed && j.sessionId === ref.sessionId && j.threadId === ref.threadId && j.turnId === ref.turnId &&
    a && a.threadId === ref.threadId && a.connection === 'attached' && !a.queue.length &&
    (running ? a.phase === 'running' && a.activeTurnId === ref.turnId && j.phase === 'running' :
      a.phase === 'completed' && a.lastTurnId === ref.turnId && !a.activeTurnId && !j.stoppingFor &&
      ['waiting', 'review', 'completed', 'verified', 'regressed'].includes(j.phase)), 'stale_turn');
  return j;
}

function issue(s: State, registry: Registry, input: z.infer<typeof order>) {
  const {id, direction: d, expectedProjectRevision: revision} = input;
  check(s.workspace?.project.revision === revision && s.frontier === s.workspace.cursor, 'stale_project');
  check(s.schedule && !s.pending, 'admission_busy');
  s.lastUserSeq = input.seq;
  if (d.kind === 'resume') {
    const a = agent(s, d.sessionId);
    check(!s.resumeSession && a && a.threadId === d.threadId && a.connection !== 'attached' &&
      s.jobs.some(j => j.sessionId === a.sessionId && j.threadId === a.threadId), 'unowned_resume');
    s.resumeSession = d.sessionId;
    return;
  }
  if (d.kind === 'cancel') {
    check(job(s, d.jobId)?.phase === 'queued', 'not_queued');
    return direct(s, registry, id, { kind: 'stop', jobId: d.jobId });
  }
  if (d.kind === 'discard') {
    const prior=observed(s,d.observed,false);
    check(prior.managed?.output==='preview' && prior.phase==='waiting' &&
      prior.reason==='awaiting_publication' && !publicationOf(s,prior),'not_cancellable');
    prior.phase='failed';
    prior.reason='output_declined';
    return;
  }
  if (d.kind === 'accept') {
    const prior = observed(s, d.observed, false);
    const p = publicationOf(s, prior);
    check(prior.phase === 'review' && prior.reason === 'owner_acceptance' && !prior.managed!.review &&
      (prior.managed!.output === 'checkpoint' ? d.publicationEventId === null :
        p && !p.revoked && p.publicationEventId === d.publicationEventId &&
        surface(s, p.surfaceId)?.artifact?.sha256 === p.artifact.sha256 &&
        surface(s, p.surfaceId)?.revision === p.artifact.revision), 'stale_acceptance');
    prior.managed!.acceptedBy = id;
    prior.phase = 'completed';
    delete prior.reason;
    return;
  }
  if (d.kind === 'interrupt' || d.kind === 'steer') {
    const prior = observed(s, d.observed, true);
    if (d.kind === 'interrupt') return direct(s, registry, id, { kind: 'stop', jobId: prior.id });
    check(prior.managed!.revision === revision && !prior.managed!.review && prior.edits.length < 16 &&
      !prior.edits.some(e => !e.delivered), 'stale_steer');
    prior.edits.push({ id, text: d.instruction, delivered: false });
    return;
  }
  check(s.changedAt < s.schedule.expiresAt, 'grant_expired');
  const worker = registry.workers.find(w => w.workerId === d.workerId && w.skills.includes(d.skill));
  check(worker?.resource, 'unsupported_capability');
  const meta: ManagedTask = { revision, output: d.output };
  if (d.kind === 'queue') {
    const a = agent(s, d.observed.sessionId);
    const prior = observed(s, d.observed, !!a?.activeTurnId);
    check(prior.assignment?.workerId === d.workerId && !s.jobs.some(j => j.phase === 'queued' &&
      j.managed?.predecessor?.jobId === prior.id), 'ambiguous_followup');
    meta.predecessor = d.observed;
    if (d.review) {
      const ref = d.review;
      const p = publicationOf(s, prior);
      check(d.output === 'preview' && p && !p.revoked && p.artifact.revision === ref.revision &&
        p.artifact.sha256 === ref.manifestSha256 && surface(s, ref.surfaceId)?.revision === ref.revision &&
        s.workspace.managed?.approved.some(plan => digest(plan) === digest(ref)), 'unverified_review');
      meta.review = ref;
    }
  }
  if (d.kind === 'replace') observed(s, d.observed, true);
  // A managed target is supplied by an approved Core capture only. Ambient
  // conversation focus must not redirect this explicitly scoped task.
  const {focus, selection} = s;
  s.focus = null;
  s.selection = null;
  direct(s, registry, id, { kind: 'work', task: d.instruction, skill: d.skill, after: d.after,
    ...(d.kind === 'replace' ? { relation: 'replace', jobId: d.observed.jobId } : { relation: 'new' }) });
  s.focus = focus;
  s.selection = selection;
  const j = job(s, id);
  check(j, 'unsupported_capability');
  j.assignment = { workerId: d.workerId, resource: worker.resource };
  j.managed = meta;
  if (meta.predecessor) {
    j.sessionId = meta.predecessor.sessionId;
    j.threadId = meta.predecessor.threadId;
  }
  if (meta.review) {
    const { surfaceId, revision, objectId } = meta.review;
    j.target = { surfaceId, revision, objectId };
  }
  refreshDependencies(s);
}

export function recordOrder(db: Journal, registry: Registry, raw: ManagedOrder, fresh: boolean) {
  const input = order.parse(parseJson(raw));
  const {id, projectId, actorId, seq, direction} = input;
  check(db.current.schedule && db.current.projectId === projectId && db.current.actorId === actorId, 'unauthorized_input');
  const fingerprint = digest(input);
  if (db.seen('owner', id, fingerprint) || db.seen('owner_seq', String(seq), fingerprint)) return 'replayed' as const;
  check(fresh && seq === db.current.lastUserSeq + 1, 'owner_sequence_gap');
  const keys: [string,string,string][] = [['owner', id, fingerprint], ['owner_seq', String(seq), fingerprint]];
  if (direction.kind === 'queue' && direction.review) {
    check(!db.seen('approval', direction.review.approvalEventId, fingerprint), 'approval_used');
    keys.push(['approval', direction.review.approvalEventId, fingerprint]);
  }
  db.write('order.' + direction.kind, s => issue(s, registry, input), id, keys);
  return 'recorded' as const;
}

export function publicationOf(s: State, j: Job) {
  return s.workspace?.managed?.publications.find(p => p.jobId === j.id && p.requestId === j.managed?.admissionId &&
    p.workerId === j.assignment?.workerId && p.sessionId === j.sessionId && p.threadId === j.threadId &&
    p.turnId === j.turnId && p.projectId === s.projectId);
}

/** Only a Core-admitted output for this exact job can establish its first result.
 * Later builds must independently satisfy the pinned plan to retain eligibility. */
export function observeManaged(s: State, j: Job) {
  const meta = j.managed!;
  if (meta.output === 'checkpoint') {
    if (!meta.acceptedBy) { j.phase = 'review'; j.reason = 'owner_acceptance'; }
    return;
  }
  const facts = s.workspace?.managed;
  const own = publicationOf(s, j);
  if (!own || own.revoked || meta.publicationId && meta.publicationId !== own.publicationEventId) {
    delete j.evidence;
    if (meta.publicationId || own?.revoked) block(s, j, 'publication_unavailable');
    else { j.phase = 'waiting'; j.reason = 'awaiting_publication'; }
    return;
  }
  meta.publicationId = own.publicationEventId;
  const current = surface(s, own.surfaceId);
  const pin = facts?.publications.find(p => p.surfaceId === own.surfaceId &&
    current?.artifact && digest(p.artifact) === digest(current.artifact) && current.revision === p.artifact.revision);
  const plan = meta.review;
  if (!plan && pin?.publicationEventId !== own.publicationEventId) {
    // A past decision remains an owner decision, never proof for the new pin.
    delete j.evidence;
    if (meta.acceptedBy) { j.phase = 'completed'; delete j.reason; }
    else block(s, j, 'publication_stale');
    return;
  }
  if (!facts || !pin || pin.revoked || pin.artifact.revision < own.artifact.revision ||
    plan && (own.artifact.revision <= plan.revision ||
      !facts.approved.some(r => digest(r) === digest(plan)))) {
    delete j.evidence;
    block(s, j, 'publication_unavailable');
    return;
  }
  // Every later candidate must satisfy every applicable pin. A second
  // task or a generic rebuild must not bypass an earlier protection.
  const required = facts.approved.filter(r => r.surfaceId === own.surfaceId && r.revision < pin.artifact.revision);
  if (required.some(r => !facts.publications.some(p => !p.revoked && p.artifact.revision === r.revision &&
      p.artifact.sha256 === r.manifestSha256))) {
    delete j.evidence;
    block(s, j, 'publication_unavailable');
    return;
  }
  const proofs = required.map(r => facts.verifications.find(v => v.requirementId === r.requirementId &&
    v.approvalEventId === r.approvalEventId && v.publicationEventId === pin.publicationEventId));
  const unmet = proofs.find(v => v?.verdict === 'failed') ?? proofs.find(v => v && v.verdict !== 'passed');
  const proof = unmet ?? proofs.find(v => v?.requirementId === plan?.requirementId);
  if (!unmet && proofs.some(v => !v)) {
    delete j.evidence;
    j.phase = 'waiting';
    j.reason = 'independent_measurement_required';
    return;
  }
  if (!plan && !unmet) {
    delete j.evidence;
    if (meta.acceptedBy) { j.phase = 'completed'; delete j.reason; }
    else { j.phase = 'review'; j.reason = 'owner_acceptance'; }
    return;
  }
  check(proof, 'missing_plan_binding');
  grade(s, j, { revision: pin.artifact.revision, artifactRevision: pin.artifact.revision,
    verdict: proof.verdict, details: proof.issues, verificationId: proof.verificationId,
    bundleSha256: proof.bundleSha256 });
}

export function followupIssue(s: State, j: Job): string | undefined {
  const meta = j.managed;
  if (!meta) return;
  if (meta.revision !== s.workspace?.project.revision) return 'stale_project';
  const ref = meta.predecessor;
  if (!ref) return;
  const a = agent(s, ref.sessionId);
  const predecessor = job(s, ref.jobId);
  if (!a || !predecessor || a.threadId !== ref.threadId || predecessor.turnId !== ref.turnId ||
    predecessor.sessionId !== ref.sessionId || a.queue.length || a.connection !== 'attached') return 'stale_predecessor';
  if (a.activeTurnId === ref.turnId && a.phase === 'running') return 'awaiting_predecessor';
  if (a.lastTurnId !== ref.turnId || a.activeTurnId || a.phase !== 'completed' || predecessor.stoppingFor ||
    !['review','verified','completed','regressed'].includes(predecessor.phase)) return 'predecessor_not_completed';
  if (meta.review && (!s.workspace.managed?.approved.some(r => digest(r) === digest(meta.review)) ||
    publicationOf(s, predecessor)?.revoked !== false)) return 'unverified_review';
}
