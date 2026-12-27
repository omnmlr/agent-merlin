import { validateCapture } from './evidence.js';
import { interpret, type Reading } from './language.js';
import { approvedPlan, checkConstraints, checkRevisionLineage, propose } from './plan.js';
import type { Check, CompileInput, IntentRequirement, Plan, Target } from './schema.js';
import { canonical, ensure, equal, hash, IntentError, read, type ErrorCode } from './validation.js';

export type Choice = Reading & { id: string; label: string };
export type CompileResult =
  | { status: 'proposed'; requirement: IntentRequirement }
  | { status: 'clarification'; question: string; choices: Choice[] }
  | { status: 'rejected'; code: ErrorCode; message: string };

type Capture = ReturnType<typeof validateCapture>;
const actions = (replay: Plan['replay']) => replay.steps.map(({ actionId, input }) => ({ actionId, input }));

function context({ data, snapshot, scope, replay }: Capture) {
  const checks: Check[] = (data.protected ?? []).map((target: Target) => {
    const baseline = read(snapshot, target);
    return { ...target, role: 'preserve', op: 'eq', expected: baseline, baseline };
  });
  const dependsOn: string[] = [];
  for (const req of data.requirements ?? []) {
    ensure(req.projectId === data.project.id, 'scope_mismatch', 'Existing requirement is outside this project.');
    if (req.status !== 'approved') continue;
    const prior = approvedPlan(req);
    if (scope.surfaceId !== prior.scope.surfaceId || replay.setupId !== prior.replay.setupId ||
        !equal(actions(replay), actions(prior.replay))) continue;
    checkRevisionLineage(prior.scope, scope);
    ensure(scope.surfaceRevision >= prior.scope.surfaceRevision, 'stale_evidence',
      'The approved scenario has a newer surface revision.');
    ensure(scope.kind === prior.scope.kind &&
      equal(replay.steps, prior.replay.steps), 'conflict', 'The approved scenario has a different action or artifact contract.');
    ensure(!dependsOn.includes(req.id), 'conflict', 'Duplicate approved requirement ID.');
    dependsOn.push(req.id);
    // The host supplies the active set. Recompute guards so superseded ones can retire.
    for (const check of prior.checks) {
      if (check.role !== 'guard') checks.push({ ...check, baseline: read(snapshot, check), role: 'guard' });
    }
  }
  return { checks, dependsOn };
}

function describe({ checks, preferences }: Reading): string {
  return [
    ...checks.filter(c => c.role !== 'guard').map(c =>
      c.objectId + '.' + c.property + ' ' + ({ eq: '=', gte: '≥', lte: '≤' })[c.op] + ' ' + JSON.stringify(c.expected)),
    ...preferences.map(p => 'Human review of “' + p + '”'),
  ].join(', ');
}

function compile(capture: Capture): CompileResult {
  const { data, feedback, replay, scope, snapshot, choiceId } = capture;
  const { answer, ...evidence } = data;
  const { checks, dependsOn } = context(capture);
  const { readings, ambiguous } = interpret(feedback.text, scope.objectId, snapshot);
  const choices = new Map<string, Choice>();
  let problem: IntentError | undefined;
  const captureId = hash(evidence);
  for (const reading of readings) {
    const combined = [...reading.checks, ...checks];
    const unique = [...new Map(combined.map(c => [canonical(c), c])).values()];
    const option = { checks: unique, preferences: reading.preferences };
    try {
      checkConstraints(unique, option.preferences);
    } catch (error) {
      if (!(error instanceof IntentError)) throw error;
      problem = error;
      continue;
    }
    const id = hash({ captureId, option });
    choices.set(id, { ...option, id, label: describe(option) });
  }
  if (!choices.size && problem) throw problem;
  if (ambiguous && !choiceId) {
    return { status: 'clarification', question: 'Which outcome should be required for ' + scope.objectId + '?',
      choices: [...choices.values()] };
  }
  const selected = choiceId ? choices.get(choiceId) : [...choices.values()][0];
  ensure(selected && (!answer || ambiguous), 'invalid_choice', 'Choose a current alternative for this observation.');
  const evidenceIds = [data.observation.id, data.correction.id];
  if (answer) evidenceIds.push(answer.id);
  const { timestamp, seq } = answer ?? data.correction;
  const captured = seq === undefined ? { timestamp } : { timestamp, seq };
  return {
    status: 'proposed',
    requirement: propose(data.project.id, evidenceIds, {
      format: 'merlin.intent/v0', captured, scope, replay, correction: feedback,
      checks: selected.checks, preferences: selected.preferences, dependsOn,
    }),
  };
}

/** Pure, offline compilation. A proposal always requires a distinct owner approval. */
export function compileIntent(input: CompileInput): CompileResult {
  try {
    return compile(validateCapture(input));
  } catch (error) {
    if (!(error instanceof IntentError)) throw error;
    return { status: 'rejected', code: error.code, message: error.message };
  }
}
