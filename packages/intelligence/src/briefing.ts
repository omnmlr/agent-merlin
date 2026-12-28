import { name, valueAt } from './workspace.ts';
import type { Next, State } from './types.ts';

// Owner-facing, point-in-time facts. No action body, transcript, prompt, DOM
// values, artifact URL, raw tool result or approval token belongs in this view.
export function briefing(s: State, fresh: boolean, next: Next) {
  const w = s.workspace;
  const observed = fresh && !!w && s.frontier === w.cursor;
  const commitments = s.jobs.map(j => ({
    id: j.id, phase: j.phase, target: j.target, after: j.after, blockedBy: j.blockedBy ?? [],
    eligibleAsDependency: observed && j.phase === 'verified' && !j.blockedBy?.length,
    worker: j.sessionId, turn: j.turnId, reason: j.controlIssue ?? j.reason,
    skill: j.request.kind === 'work' ? j.request.skill : j.request.capability,
    undeliveredCorrections: j.edits.filter(e => !e.delivered).length,
    intentId: j.intentId ?? j.managed?.review?.requirementId,
    ...(j.managed ? { workerId: j.assignment?.workerId, threadId: j.threadId,
      predecessor: j.managed.predecessor, output: j.managed.output, terminal: j.managed.terminal,
      publicationId: j.managed.publicationId, acceptance: j.managed.acceptedBy } : {}),
    evidence: j.evidence && {
      revision: j.evidence.revision, verdict: j.evidence.verdict, human: j.evidence.human, issues: j.evidence.details,
      ...(j.managed ? { verificationId: j.evidence.verificationId, bundleSha256: j.evidence.bundleSha256 } : {}),
    },
  }));
  return structuredClone({
    projectId: s.projectId, projectRevision: w?.project.revision, cursor: w?.cursor, frontier: s.frontier,
    observedAt: s.observedAt, refreshRequired: !observed, paused: s.paused,
    ...(s.schedule ? { budget: {
      expiresAt: s.schedule.expiresAt, remainingTasks: s.schedule.policy.maxTasks - s.jobs.length,
      remainingTurns: s.schedule.policy.maxTurns - s.schedule.turns,
      remainingInstructions: s.schedule.policy.maxInstructions - s.schedule.instructions,
      remainingInputBytes: s.schedule.policy.maxInputBytes - s.schedule.inputBytes,
      reservedProviderUnits: s.schedule.reservedUnits, maxProviderUnits: s.schedule.policy.maxProviderUnits,
      maxConcurrent: s.schedule.policy.maxConcurrent,
    } } : {}),
    goalId: s.goalId, focus: s.focus, selection: s.selection && {
      surfaceId: s.selection.surfaceId, objectId: s.selection.objectId, revision: s.selection.surfaceRevision,
    },
    surfaces: w?.surfaces.map(v => ({ id: v.id, kind: v.kind, revision: v.revision,
      artifact: v.artifact && { id: v.artifact.id, revision: v.artifact.revision, sha256: v.artifact.sha256 } })) ?? [],
    agents: w?.agents.map(a => ({
      workerId: a.workerId, sessionId: a.sessionId, threadId: a.threadId, mode: a.mode,
      phase: a.phase, connection: a.connection, turn: a.activeTurnId, queued: a.queue.length,
      lastItem: a.activity, observedReviewRequests: a.reviewIds ?? [],
      ...(a.threadTotalTokens !== undefined ? {threadTotalTokens: a.threadTotalTokens} : {}),
    })) ?? [],
    commitments,
    ...(w?.managed ? {
      publications: w.managed.publications.map(p => ({
        ...p, artifact: {id:p.artifact.id, revision:p.artifact.revision, sha256:p.artifact.sha256},
        current: observed && !p.revoked && w.surfaces.some(v => v.id === p.surfaceId &&
          v.revision === p.artifact.revision && v.artifact?.id === p.artifact.id && v.artifact.sha256 === p.artifact.sha256),
      })),
      pendingDecisions: observed ? w.managed.pendingDecisions ?? [] : [],
      pins: w.managed.approved.map(p => {
        const baselineAvailable=observed ? w.managed!.publications.some(pub=>!pub.revoked &&
          pub.surfaceId===p.surfaceId && pub.artifact.revision===p.revision && pub.artifact.sha256===p.manifestSha256) : null;
        return {requirementId:p.requirementId, approvalEventId:p.approvalEventId,
          objectId:p.objectId, surfaceId:p.surfaceId, baselineRevision:p.revision, review:p, baselineAvailable,
          verification:baselineAvailable ? w.managed!.verifications.find(v => v.requirementId === p.requirementId &&
            v.approvalEventId===p.approvalEventId &&
            w.managed!.publications.some(pub => !pub.revoked && pub.publicationEventId === v.publicationEventId &&
              pub.surfaceId===p.surfaceId && w.surfaces.some(s => s.id === pub.surfaceId && s.revision === pub.artifact.revision &&
                s.artifact?.id===pub.artifact.id && s.artifact?.sha256 === pub.artifact.sha256))) ?? null : null};
      }),
    } : {}),
    constraints: s.protections.map(f => ({ field: name(f), observedEqual: observed ? valueAt(s, f) === f.value : null })),
    requirements: s.intents.map(i => ({ id: i.id, status: i.status,
      humanCriteria: Array.isArray(i.spec.preferences) ? i.spec.preferences.length : 0 })),
    conflicts: s.proposals.filter(p => p.conflicts.length).map(p => ({ id: p.id, sessionId: p.sessionId, issues: p.conflicts })),
    unresolvedRequests: s.uncertain.map(c => c.requestId), pendingRequest: s.pending?.requestId,
    next: next.kind === 'dispatch' ? { kind: next.kind, operation: next.command.kind, jobId: next.command.jobId }
      : next.kind === 'ask' ? { kind: next.kind, questionId: next.question.id }
      : next.kind === 'tool-proposal' ? { kind: next.kind, capability: next.capability }
      : next.kind === 'verify' ? { kind: next.kind, jobId: next.jobId } : next,
  });
}
export type Briefing = ReturnType<typeof briefing>;
