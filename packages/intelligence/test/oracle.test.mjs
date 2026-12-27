import assert from 'node:assert/strict';
import test from 'node:test';
import { auditTakeover, expectedVerdict } from './oracle.mjs';

test('admission oracle rejects duplicates, a wrong turn and premature replacement', () => {
  const calls = [
    { kind: 'submit', requestId: 'a' },
    { kind: 'steer', expectedTurnId: 'turn', requestId: 'b' },
    { kind: 'interrupt', expectedTurnId: 'turn', requestId: 'c' },
    { kind: 'submit', terminalObserved: true, requestId: 'd' },
  ];
  auditTakeover(calls, 'turn');
  assert.throws(() => auditTakeover([...calls, calls[0]], 'turn'));
  assert.throws(() => auditTakeover(calls, 'other'));
  calls[3].terminalObserved = false;
  assert.throws(() => auditTakeover(calls, 'turn'));
});

test('measurement oracle rejects partial proof, missing change and unrelated regression', () => {
  const verdict = actual => expectedVerdict({ width: 88 }, { y: 9 }, actual);
  assert.equal(verdict({ y: 9 }), 'blocked');
  assert.equal(verdict({ y: 8, width: 88 }), 'failed');
  assert.equal(verdict({ y: 9, width: 87 }), 'failed');
  assert.equal(verdict({ y: 9, width: 88 }), 'passed');
});
