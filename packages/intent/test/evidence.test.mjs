import assert from 'node:assert/strict';
import test from 'node:test';
import { validateCapture } from '../dist/evidence.js';
import { chartInput, reservationInput } from './fixtures/captures.mjs';

test('validated trace is a detached snapshot with portable inputs', () => {
  const capture = reservationInput();
  const { replay } = validateCapture(capture);
  capture.observation.payload.steps[0].request.input.slots = 9;
  assert.equal(replay.steps[0].input.slots, 2);
  assert.equal(replay.steps.length, 2);
  assert.equal(replay.initialRevision, 3);
  assert.equal(replay.steps[0].mutates, true);
  assert.equal(Object.hasOwn(replay.steps[0], 'expectedRevision'), false);
});

const badCaptures = [
  ['wrong project', 'scope_mismatch', c => c.selection.projectId = 'elsewhere'],
  ['unrelated artifact', 'stale_evidence', c => c.surface.artifact.id = 'other'],
  ['old project', 'stale_evidence', c => c.project.revision++],
  ['old surface', 'stale_evidence', c => c.surface.revision++],
  ['old selection', 'stale_evidence', c => c.selection.surfaceRevision--],
  ['old artifact', 'stale_evidence', c => c.surface.artifact.revision++],
  ['changed bytes', 'stale_evidence', c => c.surface.artifact.sha256 = 'f'.repeat(64)],
  ['missing artifact', 'missing_evidence', c => delete c.surface.artifact],
  ['detached selection', 'scope_mismatch', c => c.selection.objectId = 'inventory'],
  ['empty selection', 'missing_evidence', c => c.selection.properties = {}],
  ['changed property', 'stale_evidence', c => c.selection.properties.status = 501],
  ['changed observation', 'stale_evidence', c => c.observation.payload.objects.receipt.status = 0],
  ['unrelated correction', 'scope_mismatch', c => c.correction.payload.observationId = 'other'],
  ['agent instruction', 'invalid_input', c => c.correction.source = 'agent'],
  ['worker claim', 'invalid_input', c => c.observation.source = 'agent'],
  ['duplicate event', 'invalid_input', c => c.correction.id = c.observation.id],
  ['out of order', 'stale_evidence', c => c.correction.seq = 2],
  ['mixed sequence modes', 'stale_evidence', c => delete c.correction.seq],
  ['interruption', 'interrupted', c => c.observation.payload.status = 'interrupted'],
  ['failed step', 'interrupted', c => c.observation.payload.steps[0].status = 'failed'],
  ['forged revision', 'invalid_trace', c => c.observation.payload.steps[1].request.expectedRevision = 7],
  ['reordered', 'invalid_trace', c => c.observation.payload.steps.reverse()],
  ['truncated', 'invalid_trace', c => c.observation.payload.steps.pop()],
  ['no simulation', 'missing_evidence', c => c.observation.payload.steps = []],
  ['duplicate step', 'invalid_trace', c => c.observation.payload.steps[1].request.id = 'step-0'],
  ['wrong action scope', 'scope_mismatch', c => c.observation.payload.steps[0].request.surfaceId = 'other'],
  ['unknown action', 'invalid_trace', c => c.surface.actions = []],
  ['ambiguous action', 'invalid_trace', c => c.surface.actions.push(c.surface.actions[0])],
  ['missing input', 'invalid_trace', c => delete c.observation.payload.steps[0].request.input.slots],
  ['out of range', 'invalid_trace', c => c.observation.payload.steps[0].request.input.slots = 0],
  ['extra input', 'invalid_trace', c => c.observation.payload.steps[0].request.input.sql = 'no'],
  ['unsupported schema', 'invalid_trace', c => c.surface.actions[0].inputSchema.anyOf = []],
  ['non-JSON', 'invalid_input', c => c.surface.state.bad = NaN],
];

for (const [label, code, change] of badCaptures) {
  test('rejects ' + label, () => {
    const input = reservationInput();
    change(input);
    assert.throws(() => validateCapture(input), { code });
  });
}

test('event sequence is optional when timestamps establish a strict order', () => {
  const input = chartInput();
  delete input.correction.seq;
  delete input.observation.seq;
  assert.equal(validateCapture(input).feedback.channel, 'voice');
  input.correction.timestamp = input.observation.timestamp;
  assert.throws(() => validateCapture(input), { code: 'stale_evidence' });
});
