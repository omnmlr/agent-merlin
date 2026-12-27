import {
  assertSelectionRevision, parseArtifactRef, parseEvent, parseJsonRecord, parseRequirement, parseSurface,
  validateActionRequest, type Event, type Requirement, type Surface,
} from '@merlin/protocol';
import { compileIntent, verifyRequirement, type CompileResult, type ReplayDriver, type VerificationResult } from '@merlin/intent';
import { check, digest } from './boundary.ts';
import type { Host, Job, State } from './types.ts';
import { surface } from './workspace.ts';

/** Only for authenticated, independently collected evidence. Never bind this to public user.* ingress. */
export interface Capture {
  observation: Event;
  correction: Event;
  answer?: Event;
}
export type Compilation = Exclude<CompileResult, { status: 'proposed' }> |
  { status: 'proposed'; requirement: Requirement };

export function compileObserved(s: State, capture: Capture): Compilation {
  const selected = s.selection;
  const source = surface(s, selected?.surfaceId);
  check(s.workspace && selected && source, 'selection_required');
  assertSelectionRevision(source, selected);
  const observation = parseEvent(capture.observation);
  const correction = parseEvent(capture.correction);
  parseArtifactRef(observation.payload.artifact);
  const steps = observation.payload.steps;
  check(Array.isArray(steps), 'missing_trace');
  for (const item of steps) {
    const request = parseJsonRecord(parseJsonRecord(item).request);
    validateActionRequest({ ...source, revision: request.expectedRevision }, request);
  }
  const result = compileIntent({
    project: s.workspace.project, surface: source, selection: selected, observation, correction,
    ...(capture.answer ? { answer: parseEvent(capture.answer) } : {}),
    protected: s.protections.filter(f => f.surfaceId === source.id).map(({ surfaceId: _, value: __, ...ref }) => ref),
    requirements: s.intents.filter(q => q.status === 'approved'),
  });
  if (result.status !== 'proposed') return result;
  const title = result.requirement.title.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 140);
  const requirement = parseRequirement({ ...result.requirement, title });
  for (const step of result.requirement.spec.replay.steps) {
    validateActionRequest(source, { projectId: s.projectId, surfaceId: source.id, id: requirement.id,
      expectedRevision: source.revision, actionId: step.actionId, input: step.input });
  }
  return { status: 'proposed', requirement };
}

// Validate again at the shared protocol boundary, including the actual pre-action frame.
function checked(driver: ReplayDriver): ReplayDriver {
  let last: Surface | undefined;
  return {
    reset: (setup, pin, signal) => driver.reset(setup, pin, signal),
    async observe(signal) {
      last = parseSurface(await driver.observe(signal));
      return structuredClone(last);
    },
    async act(request, signal) {
      check(last && driver.act, 'missing_driver');
      const current = parseSurface(await driver.observe(signal));
      check(digest(current) === digest(last) && !signal?.aborted, 'replay_drift');
      return driver.act(validateActionRequest(current, request).request, signal);
    },
  };
}

export async function replay(s: State, j: Job, host: Host, signal: AbortSignal): Promise<VerificationResult> {
  const req = s.intents.find(i => i.id === j.intentId && i.status === 'approved');
  const current = surface(s, j.target?.surfaceId);
  check(req && current?.artifact && s.workspace && host.isolate, 'missing_isolation');
  const scoped = await host.isolate({ projectId: s.projectId, surfaceId: current.id,
    intentId: req.id, revision: current.revision }, signal);
  return verifyRequirement(parseRequirement(req), {
    projectId: s.projectId, projectRevision: s.workspace.project.revision, surfaceId: current.id,
    initialRevision: scoped.initialRevision, artifact: parseArtifactRef(current.artifact),
  }, checked(scoped.driver), { signal, ...(scoped.review ? { review: parseEvent(scoped.review) } : {}) });
}
