import assert from 'node:assert/strict';
import test from 'node:test';
import { compileIntent, verifyRequirement } from '@merlin/intent';
import { chartInput, event, reservationInput } from './fixtures/captures.mjs';
import { driverFor, nextBuild } from './fixtures/replay.mjs';

// Simulate the server's separate approval and JSON storage boundary.
function approved(input) {
  const result = compileIntent(input);
  assert.equal(result.status, 'proposed', result.message);
  return JSON.parse(JSON.stringify({ ...result.requirement, status: 'approved' }));
}

for (const [kind, capture] of [['preview', chartInput], ['simulator', reservationInput]]) {
  test('independent replay of ' + kind + ' distinguishes missing fix from regression', async () => {
    const req = approved(capture());
    for (const [version, status, flags] of [
      ['original', 'failed', [false, true]],
      ['fixed', 'passed', [true, true]],
      ['regression', 'failed', [true, false]],
    ]) {
      const driver = driverFor(kind, version);
      const result = await verifyRequirement(req, nextBuild(), driver);
      assert.equal(result.status, status, result.message);
      assert.deepEqual(result.checks.map(c => c.passed), flags);
      assert.deepEqual(result.checks.map(c => c.role), ['change', 'preserve']);
      if (kind === 'simulator') {
        assert.deepEqual(driver.requests.map(r => r.expectedRevision), [21, 22]);
        assert.equal(new Set(driver.requests.map(r => r.id)).size, 2);
        assert.deepEqual(result.trace.map(t => t.resultRevision), [22, 23]);
        assert.equal(result.surfaceRevision, 23);
      } else assert.deepEqual(result.trace, []);
    }
  });
}

test('no action starts for unapproved, corrupt, stale or foreign plans and pins', async () => {
  for (const [code, mutate] of [
    ['not_approved', req => req.status = 'proposed'],
    ['not_approved', req => req.status = 'superseded'],
    ['invalid_plan', req => req.spec.checks = []],
    ['invalid_plan', req => req.spec.replay.steps[0].input.slots = 1],
    ['invalid_plan', req => req.spec.replay.steps[1].actionId = 'other'],
    ['invalid_plan', req => req.evidenceIds.reverse()],
    ['invalid_plan', req => req.spec.format = 'unknown/v9'],
    ['scope_mismatch', (_, pin) => pin.projectId = 'foreign'],
    ['scope_mismatch', (_, pin) => pin.surfaceId = 'similar'],
    ['scope_mismatch', (_, pin) => pin.artifact.id = 'other'],
    ['stale_evidence', (_, pin) => pin.projectRevision = 10],
    ['stale_evidence', (_, pin) => pin.initialRevision = 2],
    ['stale_evidence', (_, pin) => pin.artifact.revision = 5],
    ['stale_evidence', (_, pin) => pin.artifact.revision = 6],
    ['stale_evidence', (_, pin) => delete pin.artifact.sha256],
  ]) {
    const req = approved(reservationInput());
    const pin = nextBuild();
    mutate(req, pin);
    let started = false;
    const driver = { reset() { started = true; }, act() {} };
    const result = await verifyRequirement(req, pin, driver);
    assert.equal(result.status, 'blocked');
    assert.equal(result.code, code);
    assert.equal(started, false);
  }
});

test('registration drift, stale reads and interruptions stop dispatch immediately', async () => {
  const req = approved(reservationInput());
  for (const [code, transform, dispatched] of [
    ['invalid_trace', f => f.actions = [], 0],
    ['invalid_trace', f => f.actions[0].mutates = false, 0],
    ['invalid_trace', f => f.actions[0].inputSchema.properties.slots.maximum = 4, 0],
    ['scope_mismatch', f => f.projectId = 'foreign', 0],
    ['stale_evidence', f => f.revision++, 0],
    ['stale_evidence', (f, r) => { if (r.length) f.artifact.sha256 = 'c'.repeat(64); }, 1],
    ['invalid_trace', (f, r) => { if (r.length) f.actions = []; }, 1],
    ['missing_evidence', (f, r) => { if (r.length === 2) delete f.state.objects.receipt.remaining; }, 2],
  ]) {
    const d = driverFor('simulator', 'fixed', transform);
    const result = await verifyRequirement(req, nextBuild(), d);
    assert.equal(result.status, 'blocked');
    assert.equal(result.code, code);
    assert.equal(d.requests.length, dispatched);
  }
});

test('an acknowledgement is insufficient without a matching observation', async () => {
  const req = approved(reservationInput());
  for (const [code, action] of [
    ['stale_evidence', r => ({ status: 'completed', requestId: r.id, resultRevision: 22 })],
    ['invalid_trace', r => ({ status: 'completed', requestId: r.id, resultRevision: 21 })],
    ['invalid_trace', () => ({ status: 'completed', requestId: 'another', resultRevision: 22 })],
    ['interrupted', r => ({ status: 'interrupted', requestId: r.id })],
    ['execution_error', r => ({ status: 'failed', requestId: r.id })],
    ['execution_error', () => { throw new Error('private driver detail'); }],
  ]) {
    const driver = { ...driverFor('simulator', 'fixed'), act: action };
    const result = await verifyRequirement(req, nextBuild(), driver);
    assert.equal(result.status, 'blocked');
    assert.equal(result.code, code);
    assert.doesNotMatch(result.message, /private driver detail/);
  }
});

test('abort between steps cannot produce success or start another action', async () => {
  const controller = new AbortController();
  const driver = driverFor('simulator', 'fixed', (_, requests) => {
    if (requests.length === 1) controller.abort();
  });
  const req = approved(reservationInput());
  const result = await verifyRequirement(req, nextBuild(), driver, { signal: controller.signal });
  assert.equal(result.code, 'interrupted');
  assert.equal(driver.requests.length, 1);
});

test('preference-only requests never receive a vacuous machine pass', async () => {
  const req = approved(chartInput('Make it more polished'));
  const result = await verifyRequirement(req, nextBuild(), driverFor('preview', 'original'));
  assert.equal(result.status, 'needs_review');
  assert.deepEqual(result.checks, []);
  assert.deepEqual(result.preferences, ['Make it more polished']);
  const missing = driverFor('preview', 'fixed', f => delete f.state.objects.callout);
  assert.equal((await verifyRequirement(req, nextBuild(), missing)).code, 'missing_evidence');
});

test('human approval is specific to a plan, project, build and resulting observation', async () => {
  const req = approved(chartInput('Move it up by 13px and make it calmer'));
  const pin = nextBuild();
  const run = (review, version = 'fixed', transform) =>
    verifyRequirement(req, pin, driverFor('preview', version, transform), { review });
  const pending = await run();
  assert.equal(pending.status, 'needs_review');
  assert.equal(pending.checks[0].passed, true);
  const review = event('intent.reviewed', { reviewId: pending.reviewId, decision: 'approve' }, 20);
  const accepted = await run(review);
  assert.equal(accepted.status, 'passed');
  assert.equal(accepted.human, 'approved');
  assert.equal(accepted.reviewEventId, 'e-20');
  assert.equal((await run(review, 'original')).reason, 'measurement');
  assert.equal((await run(review, 'regression')).code, 'invalid_review');
  assert.equal((await run({ ...review, source: 'agent' })).code, 'invalid_review');
  assert.equal((await run({ ...review, projectId: 'other' })).code, 'invalid_review');
  assert.equal((await run({ ...review, id: req.evidenceIds[1] })).code, 'invalid_review');
  review.payload.decision = 'reject';
  assert.equal((await run(review)).reason, 'human_rejection');
  pin.artifact.revision++;
  assert.equal((await run(review)).code, 'invalid_review');
});

test('ambient changes to callers’ objects do not alter in-flight verification', async () => {
  const req = approved(reservationInput());
  const pin = nextBuild();
  const driver = driverFor('simulator', 'fixed');
  const promise = verifyRequirement(req, pin, driver);
  req.spec.checks[0].expected = 403;
  pin.artifact.revision++;
  const result = await promise;
  assert.equal(result.status, 'passed');
  assert.equal(result.candidate.artifact.revision, 8);
  assert.equal(result.checks[0].expected, 409);
});

test('a review must follow the latest evidence in the same event order', async () => {
  const req = approved(chartInput('Make it warmer'));
  const driver = driverFor('preview', 'fixed');
  const pending = await verifyRequirement(req, nextBuild(), driver);
  const review = event('intent.reviewed', { reviewId: pending.reviewId, decision: 'approve' }, 12);
  const result = await verifyRequirement(req, nextBuild(), driver, { review });
  assert.equal(result.code, 'invalid_review');
});
