import assert from 'node:assert/strict';
import test from 'node:test';
import { attempts, lockers, tideChart } from './fixtures/scenarios.mjs';

test('synthetic chart isolates vertical movement and a width regression', () => {
  const cases = ['original', 'fixed', 'regression'].map(version => {
    const { y, width } = tideChart(version).callout;
    return [y, width];
  });
  assert.deepEqual(cases, [[47, 138], [34, 138], [34, 136]]);
});

test('synthetic reservations require replay of both attempts on one instance', () => {
  const cases = ['original', 'fixed', 'regression'].map(version => {
    const act = lockers(version);
    const [first, second] = attempts.map(step => act(step.actionId, step.input).receipt);
    assert.deepEqual(first, { status: 201, remaining: 4 });
    return [second.status, second.remaining];
  });
  assert.deepEqual(cases, [[500, 4], [409, 4], [409, 2]]);
});
