import assert from 'node:assert/strict';

// This file has no access to engine decisions, model text or verifier output.
// Observe actual host invocations against an independently declared contract.
export function auditTakeover(calls, runningTurn) {
  assert.deepEqual(calls.map(c => c.kind), ['submit', 'steer', 'interrupt', 'submit']);
  assert.equal(calls[1].expectedTurnId, runningTurn);
  assert.equal(calls[2].expectedTurnId, runningTurn);
  assert.equal(calls[3].terminalObserved, true);
  assert.equal(new Set(calls.map(c => c.requestId)).size, calls.length);
}

export function expectedVerdict(original, requested, measured) {
  if (!measured || Object.keys({ ...original, ...requested }).some(k => !(k in measured))) return 'blocked';
  for (const [key, value] of Object.entries({ ...original, ...requested })) {
    if (measured[key] !== value) return 'failed';
  }
  return 'passed';
}
