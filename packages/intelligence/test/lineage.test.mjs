import test from 'node:test';
import assert from 'node:assert/strict';
import { Lab, start } from './lab.mjs';
import { fact, selected } from './world.mjs';
import { event, layoutCapture } from './observatory.mjs';
import { expectedVerdict } from './oracle.mjs';

const work = { kind: 'work', skill: 'code', task: 'Align the chip', expect: [fact('y', 8)] };
const approval = r => ({ kind: 'approve-intent', intentId: r.id, planHash: r.spec.planHash });

test('two proposals made against the same guard set cannot approve incompatible changes in parallel', async t => {
  const { engine, send } = await start(t);
  await send({ kind: 'select', selection: selected });
  const proposal = (text, seq) => engine.compile(layoutCapture(engine.snapshot(), text, seq));
  const a = proposal('Set y to 10', 1).requirement;
  const b = proposal('Set y to 12', 3).requirement;
  await send(approval(a));
  await assert.rejects(send(approval(b)), /approval_context_changed/);
  assert.equal(proposal('Set y to 12', 5).code, 'conflict');
  assert.deepEqual(engine.snapshot().intents.map(i => i.status), ['approved', 'proposed']);
});

test('approval checks an existing commitment and compilation cannot bless a regressed guard', async t => {
  const { engine, host, send } = await start(t);
  await send({ kind: 'select', selection: selected });
  await send(work);
  const p = engine.compile(layoutCapture(engine.snapshot(), 'Set y to 4'));
  await assert.rejects(send(approval(p.requirement)), /commitment_conflict/);
  await send({ kind: 'protect', ref: { surfaceId: 'editor', objectId: 'chip', property: 'width' } });
  host.publish({ width: 90 });
  await engine.refresh();
  await send({ kind: 'select', selection: { ...selected, surfaceRevision: 3, properties: { width: 90 } } });
  assert.throws(() => engine.compile(layoutCapture(engine.snapshot(), 'Set y to 8')), /protected_regression/);
});

test('only a new build can establish a change, and missing targets revoke transitive eligibility', async t => {
  const { engine, host, send } = await start(t);
  await send({ kind: 'select', selection: selected });
  await send(work);
  await engine.run();
  host.finish();
  const editor = host.world.surfaces[0];
  editor.state.objects.chip.y = 8;
  editor.revision++;
  await engine.run();
  assert.equal(engine.snapshot().jobs[0].reason, 'awaiting_build');
  host.publish({ y: 8 });
  await engine.run();
  await send({ kind: 'use', capability: 'trim', input: { frame: 51 }, after: ['u-2'] });
  await engine.run();
  assert.deepEqual(engine.snapshot().jobs.map(j => j.phase), ['verified', 'verified']);
  await send({ kind: 'work', skill: 'film', surfaceId: 'reel', task: 'Export a review copy', after: ['u-3'] });
  host.world.surfaces.shift();
  host.world.cursor++;
  const held = await engine.run();
  assert.equal(held.reason, 'dependency');
  const [root, child, grandchild] = engine.snapshot().jobs;
  assert.equal(root.reason, 'missing_target');
  assert.equal(root.evidence, undefined);
  assert.deepEqual(child.blockedBy, [root.id]);
  assert.deepEqual(grandchild.blockedBy, [child.id]);
  assert.ok(engine.takeAlerts().some(a => a.code === 'dependency_regressed'));
  await engine.run();
  assert.equal(engine.takeAlerts().length, 0);
  assert.equal(host.calls.length, 2);
  host.world.surfaces.unshift(editor);
  host.publish({ y: 8 });
  await engine.run();
  assert.equal(host.calls[2].sessionId, 's-cut');
});

test('a different artifact with identical scalar values is not proof', async t => {
  const { engine, host, send } = await start(t);
  await send({ kind: 'select', selection: selected });
  await send(work);
  await engine.run();
  host.finish();
  host.publish({ y: 8 });
  host.world.surfaces[0].artifact.id = 'other';
  assert.equal((await engine.run()).reason, 'artifact_lineage_lost');
  assert.equal(engine.snapshot().jobs[0].phase, 'blocked');
});

test('worker failure is distinct from rejection and retries require a new owner decision', async t => {
  const { engine, host, send } = await start(t);
  await send('code: rerender the waveform');
  await engine.run();
  host.finish('frontend', 'failed');
  await engine.run();
  assert.equal(engine.snapshot().jobs[0].phase, 'failed');
  assert.equal(host.calls.length, 1);
  await send({ kind: 'retry', jobId: 'u-1' });
  await engine.run();
  assert.equal(host.calls.length, 2);
  assert.notEqual(host.calls[1].requestId, host.calls[0].requestId);
  host.world.agents[0].connection = 'lost';
  assert.equal((await engine.run()).reason, 'reconcile_session');
  assert.equal(host.calls.length, 2);
});

test('isolated backend replay computes a reservation from typed input and detects unrelated receipts', async t => {
  const host = new Lab();
  const api = host.world.surfaces[0];
  Object.assign(api, { id: 'inventory', kind: 'simulator', title: 'Inventory exercise', revision: 11,
    state: { objects: { ledger: { available: 8, held: 0, currency: 'GBP' } } },
    actions: [{ id: 'reserve', label: 'Reserve stock', mutates: true, inputSchema: {
      type: 'object', properties: { quantity: { type: 'integer', minimum: 1, maximum: 8 } },
      additionalProperties: false, required: ['quantity'],
    } }],
  });
  const { engine, send } = await start(t, { host });
  const request = { projectId: 'studio', id: 'reserve-actual', surfaceId: api.id,
    expectedRevision: 10, actionId: 'reserve', input: { quantity: 3 } };
  const observation = event('studio', 31, 'intent.observed', {
    projectRevision: host.world.project.revision, surfaceRevision: 11, surfaceId: api.id,
    artifact: api.artifact, objectId: 'ledger', objects: api.state.objects, setupId: 'empty-holds',
    initialRevision: 10, steps: [{ request, status: 'completed', resultRevision: 11 }], status: 'completed',
  });
  await send({ kind: 'select', selection: { projectId: 'studio', surfaceId: api.id, objectId: 'ledger',
    surfaceRevision: 11, properties: api.state.objects.ledger } });
  const correction = event('studio', 32, 'intent.corrected', {
    observationId: observation.id, text: 'Set held to 3 and keep currency', channel: 'text',
  });
  const { requirement } = engine.compile({ observation, correction });
  await send(approval(requirement));
  await send({ kind: 'work', skill: 'code', task: 'Reserve the requested units', intentId: requirement.id });
  await engine.run();
  host.finish();
  const invocations = new Set();
  for (const fault of ['quantity', 'currency', 'wrong_receipt', 'none']) {
    api.revision++;
    api.artifact.revision++;
    api.artifact.uri = 'artifact://storage/' + api.artifact.revision;
    host.world.project.revision++;
    host.world.cursor++;
    // The host display reports success for every build, including broken builds.
    api.state.objects.ledger = { available: 5, held: 3, currency: 'GBP' };
    const frame = structuredClone(api);
    let result;
    host.isolate = () => ({ initialRevision: frame.revision, driver: {
      reset(setup) {
        assert.equal(setup, 'empty-holds');
        frame.state.objects.ledger = { available: 8, held: 0, currency: 'GBP' };
      },
      observe() { return structuredClone(frame); },
      act(r) {
        assert.equal(r.expectedRevision, frame.revision);
        assert.equal(r.actionId, 'reserve');
        assert.deepEqual(r.input, request.input);
        assert.notEqual(r.id, request.id);
        invocations.add(r.id);
        const row = frame.state.objects.ledger;
        const qty = Math.min(row.available, r.input.quantity + Number(fault === 'quantity'));
        row.available -= qty;
        row.held += qty;
        if (fault === 'currency') row.currency = 'EUR';
        result = structuredClone(row);
        return { status: 'completed', resultRevision: ++frame.revision,
          requestId: fault === 'wrong_receipt' ? 'other-request' : r.id };
      },
    } });
    await engine.run();
    const { evidence } = engine.snapshot().jobs[0];
    assert.equal(evidence.verdict, fault === 'wrong_receipt' ? 'blocked' :
      expectedVerdict({ currency: 'GBP' }, { held: 3 }, result), fault);
    if (fault !== 'wrong_receipt') {
      assert.equal(evidence.actions[0].actionId, 'reserve');
      assert.equal(evidence.measurements.find(m => m.property === 'held').actual, result.held);
    }
  }
  assert.equal(invocations.size, 4);
  assert.equal(host.calls.length, 1);
});
