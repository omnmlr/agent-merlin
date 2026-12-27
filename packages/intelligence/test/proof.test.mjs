import test from 'node:test';
import assert from 'node:assert/strict';
import { expectedVerdict } from './oracle.mjs';
import { selected, fact } from './world.mjs';
import { start } from './lab.mjs';
import { compileLayout, event, layoutCapture, layoutIsolation } from './observatory.mjs';

test('actual intent verifier agrees with the independent oracle, including post-pass regressions', async t => {
  const { engine, host, send } = await start(t);
  const intentId = await compileLayout(engine, send);
  await send({ kind: 'work', skill: 'code', task: 'Change the offset', intentId });
  await engine.run();
  assert.equal(host.calls[0].prompt.includes('UNTRUSTED'), false);
  host.finish();
  await engine.run();
  assert.equal(engine.snapshot().jobs[0].phase, 'waiting');
  host.isolate = layoutIsolation(() => host.world.surfaces[0]);
  for (const measured of [{ width: 88, y: 11 }, { width: 88, y: 9 }, { width: 87, y: 9 }, { width: 88, y: 9 }]) {
    host.publish(measured);
    await engine.run();
    const j = engine.snapshot().jobs[0];
    assert.equal(j.evidence.verdict, expectedVerdict({ width: 88 }, { y: 9 }, measured));
    assert.equal(j.phase, j.evidence.verdict === 'passed' ? 'verified' : 'regressed');
  }
  assert.equal(host.calls.length, 1);
});

test('review-required output remains open until a later authenticated judgment of these exact bytes', async t => {
  const { engine, host, send } = await start(t);
  let review;
  host.isolate = layoutIsolation(() => host.world.surfaces[0], () => review);
  const intentId = await compileLayout(engine, send, 'Set y to 9 and make it warmer');
  await send({ kind: 'work', skill: 'code', task: 'Adjust the style', intentId });
  await engine.run();
  host.finish();
  host.publish({ y: 9 });
  await engine.run();
  const j = engine.snapshot().jobs[0];
  assert.equal(j.phase, 'review');
  review = event('studio', 105, 'intent.reviewed', { decision: 'approve', reviewId: j.evidence.reviewId });
  engine.recheck(j.id);
  await engine.run();
  assert.equal(engine.snapshot().jobs[0].phase, 'verified');
  host.publish({ y: 9 });
  await engine.run();
  assert.equal(engine.snapshot().jobs[0].phase, 'blocked');
  assert.deepEqual(engine.snapshot().jobs[0].evidence.details, ['invalid_review']);
});

test('a generic approved Core record has no execution authority', async t => {
  const { engine, host, send } = await start(t);
  await send({ kind: 'select', selection: selected });
  const proposal = engine.compile(layoutCapture(engine.snapshot(), 'Set y to 9'));
  const req = proposal.requirement;
  host.world.requirements = [{ ...req, status: 'approved' }];
  await engine.refresh();
  await assert.rejects(send({ kind: 'work', skill: 'code', task: 'Edit', intentId: req.id }));
  await assert.rejects(send({ kind: 'approve-intent', intentId: req.id, planHash: 'unrelated' }));
  host.publish({ y: 9 });
  await engine.refresh();
  await assert.rejects(send({ kind: 'approve-intent', intentId: req.id, planHash: req.spec.planHash }), /stale_intent/);
  assert.equal(host.calls.length, 0);
});

test('the compiler retains alternatives and enforces actor, artifact, selection and title boundaries', async t => {
  const { engine, send } = await start(t);
  await send({ kind: 'select', selection: selected });
  const capture = layoutCapture(engine.snapshot(), 'Set y to 12 or 21 and keep width');
  const answer = engine.compile(capture);
  assert.equal(answer.status, 'clarification');
  capture.answer = event('studio', 103, 'intent.answered', {
    correctionId: capture.correction.id, choiceId: answer.choices[1].id,
  });
  assert.equal(engine.compile(capture).requirement.spec.checks[0].expected, 21);
  capture.correction.source = 'agent';
  assert.equal(engine.compile(capture).status, 'rejected');
  capture.observation.payload.artifact.uri = 'file:///untrusted';
  assert.throws(() => engine.compile(capture));
  const text = 'Preference: ' + 'retain a tactile finish '.repeat(15);
  const { requirement } = engine.compile(layoutCapture(engine.snapshot(), text, 200));
  assert.equal(requirement.spec.correction.text, text);
  assert.equal(requirement.title.length, 140);
});

test('approved constraints cannot be bypassed by a conflicting worker assignment', async t => {
  const { engine, send } = await start(t);
  await compileLayout(engine, send);
  const result = await send({ kind: 'work', skill: 'design', task: 'Expand', expect: [fact('width', 99)] });
  assert.equal(result.kind, 'ask');
  assert.match(result.question.text, /intent:/);
  assert.equal(engine.snapshot().jobs.length, 0);
});
