import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { checkRevision, registered } from './evidence.js';
import { approvedPlan, satisfies } from './plan.js';
import {
  candidate, event, id, objects, requirement, review, surface,
  type ActionRequest, type Candidate, type Check, type Event, type Plan, type Requirement,
  type Scalar, type Surface,
} from './schema.js';
import { canonical, ensure, equal, hash, IntentError, parse, read, type ErrorCode } from './validation.js';

const receipt = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('completed'), requestId: id, resultRevision: z.int().nonnegative() }),
  z.strictObject({ status: z.enum(['interrupted', 'failed']), requestId: id }),
]);
export type ActionReceipt = z.infer<typeof receipt>;
type Awaitable<T> = T | Promise<T>;

/** A trusted host adapter for one isolated run. Only receives setup and typed inputs. */
export interface ReplayDriver {
  reset(setupId: string, pin: Candidate, signal?: AbortSignal): Awaitable<void>;
  observe(signal?: AbortSignal): Awaitable<Surface>;
  act?(request: ActionRequest, signal?: AbortSignal): Awaitable<ActionReceipt>;
}

export type CheckResult = Check & { actual: Scalar; passed: boolean };
type Trace = { requestId: string; actionId: string; expectedRevision: number; resultRevision: number }[];
type Report = {
  requirementId: string;
  candidate: Candidate;
  surfaceRevision: number;
  checks: CheckResult[];
  trace: Trace;
};

export type VerificationResult =
  | (Report & { status: 'passed'; human: 'not_required' | 'approved'; reviewEventId?: string })
  | (Report & { status: 'failed'; reason: 'measurement' | 'human_rejection'; reviewEventId?: string })
  | (Report & { status: 'needs_review'; reviewId: string; preferences: string[] })
  | { status: 'blocked'; code: ErrorCode; message: string; trace: Trace };

export interface VerificationOptions {
  review?: Event;
  signal?: AbortSignal;
}

function checkPin(req: Requirement, plan: Plan, pin: Candidate) {
  const { scope, replay } = plan;
  const original = scope.artifact;
  ensure(req.projectId === pin.projectId && scope.surfaceId === pin.surfaceId &&
    original.id === pin.artifact.id && original.kind === pin.artifact.kind,
    'scope_mismatch', 'Candidate belongs to another project, surface or artifact.');
  ensure(pin.projectRevision >= scope.projectRevision && pin.initialRevision >= replay.initialRevision &&
    pin.artifact.revision >= original.revision &&
    (pin.artifact.revision !== original.revision || equal(pin.artifact, original)) &&
    (!original.sha256 || pin.artifact.sha256), 'stale_evidence', 'Stale or inconsistent candidate pin.');
}

function checkLive(signal?: AbortSignal) {
  ensure(!signal?.aborted, 'interrupted', 'Replay was interrupted.');
}

async function execute(
  driver: ReplayDriver, plan: Plan, pin: Candidate, trace: Trace, signal?: AbortSignal,
): Promise<Surface> {
  async function observe(revision: number): Promise<Surface> {
    const frame = await driver.observe(signal);
    checkLive(signal);
    const actual = parse(surface, JSON.parse(canonical(frame)), 'observed surface', 'missing_evidence');
    ensure(actual.projectId === pin.projectId && actual.id === pin.surfaceId &&
      actual.kind === plan.scope.kind, 'scope_mismatch', 'Observed a different surface.');
    ensure(actual.artifact && equal(pin.artifact, actual.artifact) && actual.revision === revision,
      'stale_evidence', 'Observed artifact or surface revision drifted during replay.');
    return actual;
  }

  checkLive(signal);
  ensure(!plan.replay.steps.length || driver.act, 'invalid_trace', 'This scenario needs an action driver.');
  await driver.reset(plan.replay.setupId, structuredClone(pin), signal);
  checkLive(signal);
  let current = await observe(pin.initialRevision);
  for (const step of plan.replay.steps) {
    checkLive(signal);
    const action = registered(current.actions, step.actionId);
    ensure(action.mutates === step.mutates && equal(action.inputSchema, step.inputSchema),
      'invalid_trace', 'The action contract changed. Capture a new interaction.');
    // A fresh request ID avoids idempotency caches. Only the inputs and order are replayed.
    const requestId = randomUUID();
    const expectedRevision = current.revision;
    const response = await driver.act!({
      id: requestId, actionId: step.actionId, projectId: pin.projectId, surfaceId: pin.surfaceId,
      expectedRevision, input: structuredClone(step.input),
    }, signal);
    checkLive(signal);
    const result = parse(receipt, response, 'action receipt', 'invalid_trace');
    ensure(result.requestId === requestId, 'invalid_trace', 'Receipt belongs to a different action request.');
    ensure(result.status !== 'interrupted', 'interrupted', 'Action was interrupted.');
    ensure(result.status === 'completed', 'execution_error', 'Action failed.');
    checkRevision(expectedRevision, result.resultRevision, step.mutates);
    current = await observe(result.resultRevision);
    trace.push({ requestId, actionId: step.actionId, expectedRevision, resultRevision: current.revision });
  }
  ensure(current.revision >= plan.scope.surfaceRevision, 'stale_evidence', 'Replay ended on an older surface.');
  return current;
}

function evaluate(
  req: Requirement, plan: Plan, frame: Surface, pin: Candidate, trace: Trace, judgment?: Event,
): VerificationResult {
  const snapshot = parse(objects, frame.state.objects, 'result objects', 'missing_evidence');
  ensure(Object.hasOwn(snapshot, plan.scope.objectId) && Object.keys(snapshot[plan.scope.objectId]!).length,
    'missing_evidence', 'The selected object is missing or empty.');
  const checks = plan.checks.map(check => {
    const actual = read(snapshot, check);
    return { ...check, actual, passed: satisfies(check, actual) };
  });
  const report = { requirementId: req.id, candidate: pin, surfaceRevision: frame.revision, trace, checks };
  if (checks.some(c => !c.passed)) return { ...report, status: 'failed', reason: 'measurement' };
  if (!plan.preferences.length) {
    ensure(!judgment, 'invalid_review', 'This plan has no human review criteria.');
    return { ...report, status: 'passed', human: 'not_required' };
  }

  // Bind the decision to the actual result, including the observed projection.
  const reviewId = hash({ requirementId: req.id, planHash: req.spec.planHash, pin, revision: frame.revision, snapshot });
  if (!judgment) return { ...report, status: 'needs_review', reviewId, preferences: plan.preferences };
  const payload = parse(review, judgment.payload, 'review', 'invalid_review');
  ensure(judgment.projectId === pin.projectId && judgment.source === 'user' && judgment.type === 'intent.reviewed' &&
    !req.evidenceIds.includes(judgment.id) && payload.reviewId === reviewId,
    'invalid_review', 'A distinct user review of this exact result is required.');
  return payload.decision === 'approve'
    ? { ...report, status: 'passed', human: 'approved', reviewEventId: judgment.id }
    : { ...report, status: 'failed', reason: 'human_rejection', reviewEventId: judgment.id };
}

/** Re-evaluate a stored approved v0 requirement against a host-pinned build. */
export async function verifyRequirement(
  input: Requirement, target: Candidate, driver: ReplayDriver, options: VerificationOptions = {},
): Promise<VerificationResult> {
  const trace: Trace = [];
  try {
    const req = parse(requirement, JSON.parse(canonical(input)), 'requirement', 'invalid_plan');
    const pin = parse(candidate, JSON.parse(canonical(target)), 'candidate');
    const plan = approvedPlan(req);
    checkPin(req, plan, pin);
    const judgment = options.review === undefined ? undefined
      : parse(event, JSON.parse(canonical(options.review)), 'review event', 'invalid_review');
    const frame = await execute(driver, plan, pin, trace, options.signal);
    checkLive(options.signal);
    return evaluate(req, plan, frame, pin, trace, judgment);
  } catch (error) {
    if (options.signal?.aborted) {
      return { status: 'blocked', code: 'interrupted', message: 'Replay was interrupted.', trace };
    }
    if (error instanceof IntentError) {
      return { status: 'blocked', code: error.code, message: error.message, trace };
    }
    return { status: 'blocked', code: 'execution_error', message: 'The replay driver failed.', trace };
  }
}
