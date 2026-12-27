import { requireTrace, validateStep } from './evidence.js';
import { spec, type Check, type IntentRequirement, type Plan, type Requirement, type Scalar } from './schema.js';
import { ensure, equal, hash, parse } from './validation.js';

/** Shared monotonicity rules for compiling on top of, or replaying, an approved plan. */
export function checkRevisionLineage(
  scope: Plan['scope'], next: Pick<Plan['scope'], 'projectRevision' | 'artifact'>,
): void {
  const original = scope.artifact;
  ensure(original.id === next.artifact.id && original.kind === next.artifact.kind,
    'scope_mismatch', 'The artifact identity or kind changed.');
  ensure(next.projectRevision >= scope.projectRevision && next.artifact.revision >= original.revision &&
    (next.artifact.revision !== original.revision || equal(next.artifact, original)) &&
    (!original.sha256 || next.artifact.sha256), 'stale_evidence', 'Stale or inconsistent artifact or project revision.');
}

export function satisfies(check: Check, value: Scalar): boolean {
  if (check.op === 'eq') return value === check.expected;
  return typeof value === 'number' && typeof check.expected === 'number' &&
    (check.op === 'gte' ? value >= check.expected : value <= check.expected);
}

function compatible(a: Check, b: Check): boolean {
  if (a.objectId !== b.objectId || a.property !== b.property) return true;
  if (a.op === 'eq') return satisfies(b, a.expected);
  if (b.op === 'eq') return satisfies(a, b.expected);
  return a.op === b.op || satisfies(a, b.expected);
}

export function checkConstraints(checks: Check[], preferences: string[]): void {
  ensure(checks.length <= 256, 'invalid_plan', 'The combined plan exceeds 256 checks.');
  ensure(preferences.length > 0 || checks.some(c => c.role === 'change'), 'unsupported_correction',
    'Describe a desired change or an explicit preference.');
  for (const [i, check] of checks.entries()) {
    const { property, objectId, expected, baseline, role, op } = check;
    ensure(op === 'eq' || (typeof expected === 'number' && typeof baseline === 'number'),
      'unsupported_correction', 'Bounds require a numeric property and value.');
    ensure(role !== 'preserve' || (op === 'eq' && expected === baseline),
      'invalid_plan', 'A protection must retain its observed value.');
    for (let j = 0; j < i; j++) {
      ensure(compatible(check, checks[j]!), 'conflict', 'Conflicting requirements for ' + objectId + '.' + property + '.');
    }
  }
  ensure(preferences.length > 0 || checks.some(c => c.role === 'change' && !satisfies(c, c.baseline)),
    'unsupported_correction', 'The proposed change already holds. Use an explicit protection instead.');
}

export function propose(projectId: string, evidenceIds: string[], plan: Plan): IntentRequirement {
  const planHash = hash({ projectId, evidenceIds, plan });
  return {
    id: 'intent-' + planHash, projectId, title: plan.correction.text.trim(), status: 'proposed',
    evidenceIds, spec: parse(spec, { ...plan, planHash }, 'compiled plan', 'invalid_plan'),
  };
}

// Integrity against accidental edits, not authentication. The host authenticates
// the owner and supplies the authoritative approved requirement from storage.
export function approvedPlan(req: Requirement): Plan {
  ensure(req.status === 'approved', 'not_approved', 'Replay requires a separately approved requirement.');
  const { planHash, ...plan } = parse(spec, req.spec, 'requirement spec', 'invalid_plan');
  const { projectId, evidenceIds } = req;
  ensure(hash({ projectId, evidenceIds, plan }) === planHash && evidenceIds[0] === plan.correction.observationId &&
    (evidenceIds.length === 2 || evidenceIds.length === 3) && new Set(evidenceIds).size === evidenceIds.length,
    'invalid_plan', 'Plan or evidence does not match its fingerprint.');
  const { kind, surfaceRevision } = plan.scope;
  requireTrace(kind, plan.replay.steps.length);
  for (const step of plan.replay.steps) validateStep(step);
  const mutations = plan.replay.steps.filter(s => s.mutates).length;
  const difference = surfaceRevision - plan.replay.initialRevision;
  ensure(mutations ? difference >= mutations : difference === 0, 'invalid_plan', 'Invalid plan revisions.');
  checkConstraints(plan.checks, plan.preferences);
  return plan;
}
