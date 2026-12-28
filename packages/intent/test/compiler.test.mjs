import test from 'node:test';
import assert from 'node:assert/strict';
import { compileIntent } from '@merlin/intent';
import { captureFor, chartInput, reservationInput, event } from './fixtures/captures.mjs';

function propose(capture) {
  const result = compileIntent(capture);
  assert.equal(result.status, 'proposed', result.message);
  return result.requirement;
}

function reject(capture, code) {
  const result = compileIntent(capture);
  assert.equal(result.status, 'rejected');
  assert.equal(result.code, code);
}

test('spoken correction becomes a portable v0 proposal, never an approval', () => {
  const input = chartInput();
  const req = propose(input);
  assert.equal(req.status, 'proposed');
  assert.deepEqual(req.evidenceIds, ['e-15', 'e-16']);
  assert.deepEqual(req.spec.correction, input.correction.payload);
  assert.deepEqual(req.spec.checks, [
    { objectId: 'callout', property: 'y', role: 'change', op: 'eq', baseline: 47, expected: 34 },
    { objectId: 'callout', property: 'width', role: 'preserve', op: 'eq', baseline: 138, expected: 138 },
  ]);
  input.selection.properties = Object.fromEntries(Object.entries(input.selection.properties).reverse());
  assert.deepEqual(propose(input), JSON.parse(JSON.stringify(req)));
  input.surface.artifact.revision++;
  reject(input, 'stale_evidence');
  assert.equal(req.spec.scope.artifact.revision, 6);
});

test('typed correction binds actual status, ordered action inputs and another protected object', () => {
  const input = reservationInput();
  input.protected = [{ objectId: 'inventory', property: 'reservations' }];
  const { spec } = propose(input);
  assert.equal(spec.replay.steps.length, 2);
  assert.deepEqual(spec.replay.steps.map(s => s.input), input.observation.payload.steps.map(s => s.request.input));
  assert.deepEqual(spec.checks.map(c => [c.property, c.expected]), [
    ['status', 409], ['remaining', 4], ['reservations', 1],
  ]);
  reject(reservationInput('Return 401 instead of 404'), 'stale_evidence');
});

test('ambiguity requires a scoped, current, explicit user choice and retains shared constraints', () => {
  const input = chartInput('Make it bigger but keep the height unchanged.');
  const result = compileIntent(input);
  assert.equal(result.status, 'clarification');
  assert.equal(result.requirement, undefined);
  assert.deepEqual(result.choices.map(c => c.label),
    ['callout.width = 146, callout.height = 28', 'callout.width = 154, callout.height = 28']);
  input.answer = event('intent.answered', { correctionId: 'e-16', choiceId: result.choices[1].id }, 17);
  const req = propose(input);
  assert.deepEqual(req.evidenceIds, ['e-15', 'e-16', 'e-17']);
  assert.deepEqual(req.spec.checks.map(c => c.expected), [154, 28]);
  input.answer.source = 'merlin';
  reject(input, 'invalid_choice');
  input.answer.source = 'user';
  input.answer.seq = 14;
  reject(input, 'stale_evidence');
  input.answer.seq = 17;
  input.surface.artifact.revision++;
  input.observation.payload.artifact.revision++;
  reject(input, 'invalid_choice');
});

test('a remaining compatible choice is never selected on the user’s behalf', () => {
  const input = chartInput('Set width to 150px or 160px');
  const prior = propose(chartInput('Set width to 150px'));
  input.requirements = [{ ...prior, status: 'approved' }];
  const result = compileIntent(input);
  assert.equal(result.status, 'clarification');
  assert.equal(result.choices.length, 1);
  assert.equal(result.choices[0].label, 'callout.width = 150');
});

test('a preference is retained separately from objective checks', () => {
  const spec = propose(chartInput('Please move this left by 6 pixels, but make it feel more inviting.')).spec;
  assert.deepEqual(spec.preferences, ['make it feel more inviting']);
  assert.deepEqual(spec.checks.map(c => [c.property, c.expected]), [['x', 16]]);
  assert.deepEqual(propose(chartInput('Make it cleaner')).spec.checks, []);
  assert.deepEqual(propose(chartInput('Preference: retain a sense of warmth')).spec.preferences,
    ['Preference: retain a sense of warmth']);
});

test('quoted strings, booleans, zero and null are preserved as typed values', () => {
  const capture = captureFor({
    objectId: 'banner', objects: { banner: { label: 'Old', open: false, errors: 0, note: null } },
    text: 'Set label to "Save, Close and Exit" and set open to true; keep errors; keep note',
  });
  const { spec } = propose(capture);
  assert.deepEqual(spec.checks.map(c => c.expected), ['Save, Close and Exit', true, 0, null]);
});

test('numeric bounds and equality are checked for consistency', () => {
  const input = chartInput('Set width to at least 180px and set width to 204px');
  assert.deepEqual(propose(input).spec.checks.map(c => c.op), ['gte', 'eq']);
  reject(chartInput('Set width to at least 180 and set width to at most 120'), 'conflict');
  reject(chartInput('Set width to 180 and set width to 120'), 'conflict');
  reject(chartInput('Make it 10px wider and keep width'), 'conflict');
  const protectedInput = chartInput();
  protectedInput.protected = [{ objectId: 'callout', property: 'y' }];
  reject(protectedInput, 'conflict');
});

test('approved constraints are scoped by scenario, carried forward and never silently superseded', () => {
  const prior = { ...propose(chartInput('Set width to at least 200')), status: 'approved' };
  const input = chartInput('Set width to 160');
  input.requirements = [prior];
  reject(input, 'conflict');
  input.correction.payload.text = 'Set width to 225';
  const { spec } = propose(input);
  assert.deepEqual(spec.dependsOn, [prior.id]);
  assert.equal(spec.checks[1].role, 'guard');
  input.correction.payload.text = 'Set width to 160';
  input.observation.payload.setupId = 'different';
  assert.deepEqual(propose(input).spec.dependsOn, []);
  input.observation.payload.setupId = 'harbor-initial';
  for (const status of ['proposed', 'superseded']) {
    input.requirements = [{ ...prior, status }];
    assert.deepEqual(propose(input).spec.dependsOn, []);
  }
  input.requirements = [{ ...prior, projectId: 'other' }];
  reject(input, 'scope_mismatch');
  prior.spec.checks[0].expected = 100;
  input.requirements = [prior];
  reject(input, 'invalid_plan');
});

test('underdetermined, partial, nonsensical and no-op instructions fail closed', () => {
  for (const text of [
    'Do it', 'Move it up by 0px', 'Keep width', 'Make it nicer and also do the other thing',
    'Set width to 138', 'Set width to 150 and rerun a script', 'Set width to twenty',
    'Move it down and', 'Set width to true', 'Set width to "120"', 'Set width to 99%',
  ]) reject(chartInput(text), 'unsupported_correction');
  reject(reservationInput('Set remaining to 4px'), 'unsupported_correction');
  reject(chartInput('Keep opacity and set width to 165'), 'missing_evidence');
  reject(chartInput('  '), 'invalid_input');
});

test('small dimensions produce only feasible choices and never imply consent', () => {
  const input = captureFor({ objectId: 'chip', objects: { chip: { width: 3 } }, text: 'Make it smaller' });
  const question = compileIntent(input);
  assert.equal(question.status, 'clarification');
  assert.deepEqual(question.choices.map(c => c.checks[0].expected), [2, 1]);
  input.correction.payload.text = 'Make it 1px smaller';
  const single = compileIntent(input);
  assert.equal(single.status, 'clarification');
  assert.equal(single.choices.length, 1);
  assert.equal(single.choices[0].checks[0].expected, 2);
  reject(chartInput('Set width to -8px'), 'unsupported_correction');
});

test('keeps both numeric bounds even if only one currently fails', () => {
  const req = propose(chartInput('Set width to at least 180 and set width to at most 200'));
  assert.deepEqual(req.spec.checks.map(c => [c.op, c.expected]), [['gte', 180], ['lte', 200]]);
});

test('common spoken word orders and shared protections stay grounded', () => {
  const req = propose(chartInput('Move this 5 pixels to the right and keep width and height unchanged'));
  assert.deepEqual(req.spec.checks.map(c => c.expected), [27, 138, 28]);
  assert.equal(propose(chartInput('Make it 63px wide')).spec.checks[0].expected, 63);
});

test('untrusted markup and executable URIs never enter the plan', () => {
  reject(chartInput('Preference: use <script>alert(1)</script>'), 'invalid_input');
  const input = chartInput();
  input.surface.artifact.uri = input.observation.payload.artifact.uri = 'javascript:alert(1)';
  reject(input, 'invalid_input');
});

test('a matching approved requirement can expose an otherwise coherent stale capture', () => {
  const newer = chartInput('Set width to 170');
  newer.surface.artifact.revision = newer.observation.payload.artifact.revision = 9;
  const old = chartInput();
  old.requirements = [{ ...propose(newer), status: 'approved' }];
  reject(old, 'stale_evidence');
});

test('a deictic size correction retains its protection through explicit clarification', () => {
  const input=chartInput("This should be wider; don't change the height.");
  const result=compileIntent(input);
  assert.equal(result.status,'clarification');
  assert.deepEqual(result.choices.map(c=>c.label),
    ['callout.width = 146, callout.height = 28','callout.width = 154, callout.height = 28']);
  reject(chartInput('This should be wider and send the result'), 'unsupported_correction');
});
