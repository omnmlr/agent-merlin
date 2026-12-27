// Added against the frozen public API after the initial compiler and verifier checkpoints.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compileIntent, verifyRequirement } from '@merlin/intent';
import { captureFor } from './fixtures/captures.mjs';
import { nextBuild } from './fixtures/replay.mjs';

const actions = [
  {
    id: 'load', label: 'Load crates', mutates: true,
    inputSchema: { type: 'object', required: ['count'], properties: { count: { type: 'integer', minimum: 1 } } },
  },
  {
    id: 'price', label: 'Quote shipment', mutates: false,
    inputSchema: {
      type: 'object', properties: { zone: { type: 'string', enum: ['local', 'north'] } }, required: ['zone'],
    },
  },
];

function freight(rate, loss = 0) {
  let count = 0;
  return ({ actionId, input }) => {
    switch (actionId) {
      case 'load':
        count += input.count;
        return { manifest: { count } };
      case 'price': {
        const fee = input.zone === 'north' ? count * rate : 0;
        return { manifest: { count }, quote: { fee, subtotal: 130 * (count - loss) } };
      }
      default: throw new Error('Unregistered freight operation');
    }
  };
}

test('held-out freight tool replays a write followed by a read with varied inputs and bounds', async () => {
  for (const count of [1, 3, 12, 29, 101]) {
    const trace = [{ actionId: 'load', input: { count } }, { actionId: 'price', input: { zone: 'north' } }];
    const source = freight(9);
    const input = captureFor({
      actions, trace, kind: 'tool', objectId: 'quote', objects: trace.map(source).at(-1),
      text: 'Set fee to at most ' + count * 5 + ' and preserve subtotal',
    });
    input.protected = [{ objectId: 'manifest', property: 'count' }];
    const result = compileIntent(input);
    assert.equal(result.status, 'proposed', result.message);
    const stored = JSON.stringify({ ...result.requirement, status: 'approved' });
    for (const [rate, loss, verdict] of [[9, 0, 'failed'], [5, 0, 'passed'], [2, 0, 'passed'], [4, 1, 'failed']]) {
      const pin = nextBuild();
      let run, current;
      const verifier = {
        reset(_, target) {
          run = freight(rate, loss);
          current = {
            ...input.surface, revision: target.initialRevision, artifact: target.artifact, state: { objects: {} },
          };
        },
        observe() { return current; },
        act(request) {
          assert.equal(request.expectedRevision, current.revision);
          current.state.objects = run(request);
          if (request.actionId === 'load') current.revision += 3;
          return { requestId: request.id, status: 'completed', resultRevision: current.revision };
        },
      };
      const report = await verifyRequirement(JSON.parse(stored), pin, verifier);
      assert.equal(report.status, verdict, report.message);
      assert.deepEqual(report.trace.map(s => [s.expectedRevision, s.resultRevision]), [[21, 24], [24, 24]]);
      assert.deepEqual(report.checks.map(c => c.passed), [rate <= 5, loss === 0, true]);
    }
  }
});
