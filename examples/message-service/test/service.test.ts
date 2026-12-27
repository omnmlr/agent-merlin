import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshState, handleMessage, makeMessageSurface, executeMessageAction, SCENARIOS, expectedMessage, runRegression, runScenario } from '../src/index.ts';

test('message handler actually reserves equipment without mutating the input', () => {
  const state = Object.freeze(freshState());
  const actual = handleMessage(state, '  reserve   camera ');
  assert.deepEqual(actual, { reservation: 'camera', reply: 'camera reserved.' });
  assert.deepEqual(state, { reservation: null });
  assert.deepEqual(handleMessage(actual, 'STATUS'), { reservation: 'camera', reply: 'Reserved: camera.' });
  assert.throws(() => handleMessage(state, ''));
  assert.throws(() => handleMessage(state, 'x'.repeat(161)));
});

test('explicit reference scenarios agree with the independently specified expected handler', () => {
  for (const scenario of SCENARIOS) {
    let reservation: ReturnType<typeof freshState>['reservation'] = null;
    for (const step of scenario.steps) {
      const expected = expectedMessage({ reservation }, step.message);
      assert.deepEqual(expected, step.expected, scenario.id + ': ' + step.message);
      reservation = expected.reservation;
    }
  }
});

test('regression report records the service results and determines pass from observed mismatches', () => {
  const report = runRegression();
  assert.equal(report.totalChecks, SCENARIOS.length);
  for (const scenario of SCENARIOS) {
    const observed = report.checks.find(check => check.id === scenario.id);
    assert.ok(observed);
    let reservation: ReturnType<typeof freshState>['reservation'] = null;
    for (const [index, step] of scenario.steps.entries()) {
      const actual = handleMessage({ reservation }, step.message);
      const row = observed.steps[index]!;
      assert.deepEqual(row.actual, actual);
      assert.deepEqual(row.expected, step.expected);
      assert.equal(row.pass, actual.reply === step.expected.reply && actual.reservation === step.expected.reservation);
      reservation = actual.reservation;
    }
    assert.equal(observed.pass, observed.steps.every(step => step.pass));
  }
  assert.equal(report.passedChecks, report.checks.filter(check => check.pass).length);
  assert.equal(report.passed, report.passedChecks === report.totalChecks);
});

test('evaluator rejects a mutant that always claims success without reserving anything', () => {
  const report = runRegression(() => ({ reservation: null, reply: 'OK' }));
  assert.equal(report.passed, false);
  assert.equal(report.passedChecks, 0);
  assert.equal(report.checks[0]?.steps[1]?.pass, false);
});

test('one scenario does not share runtime state with another', () => {
  const status = SCENARIOS.find(s => s.id === 'reservation-status')!;
  const cancel = SCENARIOS.find(s => s.id === 'empty-cancel')!;
  runScenario(status);
  assert.equal(runScenario(cancel).pass, true);
});

test('interactive surface dispatch calls real backend and keeps reference state separate', () => {
  const initial = makeMessageSurface('fixture');
  const first = executeMessageAction(initial, 'fixture.send-message', { message: 'RESERVE CAMERA' });
  assert.equal(first.surface.state.actualReservation, 'camera');
  assert.equal(first.surface.state.expectedReservation, 'camera');
  assert.equal(initial.state.actualReservation, null);
  assert.equal(first.surface.revision, initial.revision, 'Core owns revisions');
  const second = executeMessageAction(first.surface, 'fixture.send-message', { message: 'CANCEL' });
  assert.deepEqual(second.observation?.actual, handleMessage({ reservation: 'camera' }, 'CANCEL'));
  assert.equal(second.observation?.expected.reservation, null);
  const third = executeMessageAction(second.surface, 'fixture.send-message', { message: 'STATUS' });
  assert.equal(third.surface.state.turns.length, 3);
  assert.equal(third.surface.state.expectedReservation, null);
  const evaluated = executeMessageAction(third.surface, 'fixture.run-regression', {});
  assert.deepEqual(evaluated.regression, runRegression());
  assert.deepEqual(evaluated.surface.state.turns, third.surface.state.turns);
  const reset = executeMessageAction(evaluated.surface, 'fixture.reset', {});
  assert.deepEqual(reset.surface.state, initial.state);
});

test('unknown and malformed fixture actions are denied', () => {
  const initial = makeMessageSurface('fixture');
  assert.throws(() => executeMessageAction(initial, 'exec', { command: 'echo nope' }));
  assert.throws(() => executeMessageAction(initial, 'fixture.send-message', { message: 42 }));
  assert.throws(() => executeMessageAction(initial, 'fixture.send-message', { message: 'STATUS', secret: 'extra' }));
  assert.throws(() => executeMessageAction(initial, 'fixture.run-regression', { message: 'STATUS' }));
  assert.throws(() => makeMessageSurface('../bad'));
});
