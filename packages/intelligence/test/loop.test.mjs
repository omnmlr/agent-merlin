import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { Intelligence } from '@merlin/intelligence';
import { auditTakeover } from './oracle.mjs';
import { catalog, fact, input, ref, selected, temporary } from './world.mjs';
import { Lab, latch, start } from './lab.mjs';

const voice = (utterance, part, text, final = false, confidence = 1) =>
  ({ kind: 'voice', utterance, part, text, final, confidence });
const work = { kind: 'work', skill: 'code', task: 'Rework the chip', expect: [fact('y', 9)] };

test('mid-turn correction, deliberate redirection and a later unrelated turn respect exact terminal evidence', async t => {
  const { engine: e, host: h, send } = await start(t);
  await send({ kind: 'select', selection: selected });
  await send({ kind: 'protect', ref: ref('width') });
  await send(work);
  await e.run();
  const originalTurn = h.world.agents[0].activeTurnId;
  assert.match(h.calls[0].prompt, /editor\/chip\/width/);
  await send(voice(1, 1, 'stop'));
  assert.equal((await e.run()).reason, 'listening');
  assert.equal(h.calls.length, 1);
  await send(voice(1, 2, 'Correction: use a smaller offset', true));
  await e.run();
  await send('Instead, code: rebuild the layout');
  await e.run();
  assert.equal(e.snapshot().jobs[0].phase, 'stopping');
  assert.equal(h.calls.length, 3);
  const agent = h.world.agents[0];
  Object.assign(agent, { phase: 'completed', lastTurnId: 'older', activeTurnId: null });
  await e.run();
  assert.equal(h.calls.length, 3);
  Object.assign(agent, { phase: 'cancel-requested', activeTurnId: originalTurn });
  h.finish('frontend', 'interrupted');
  await e.run();
  auditTakeover(h.calls, originalTurn);
  assert.equal(e.snapshot().jobs[0].phase, 'superseded');
  assert.equal(e.snapshot().jobs[1].phase, 'running');
  assert.match(h.calls[3].prompt, /editor\/chip\/width/);
});

test('waiting work skips a busy specialist, preserves focus and uses independent proof across a four-hour restart', async t => {
  const database = resolve(temporary(t), 'brain.sqlite');
  let now = 1000;
  const first = await start(null, { database, now: () => now });
  const { engine: e, send, host: h } = first;
  await send({ kind: 'select', selection: selected });
  await send({ kind: 'protect', ref: ref('width') });
  await send(work);
  await e.run();
  await send('show reel in timeline');
  await send({ kind: 'work', skill: 'film', task: 'Conform the cut', after: ['u-3'] });
  await send('Use trim {"frame":71}');
  await e.run();
  assert.deepEqual(h.calls.map(c => c.kind), ['submit', 'action']);
  assert.equal(h.world.surfaces[1].state.objects.clip.out, 71);
  assert.equal(e.snapshot().jobs[2].phase, 'verified');
  e.close();
  now += 4 * 3600000;
  const second = new Intelligence({ database, now: () => now, actorId: 'director', projectId: 'studio',
    host: h, catalog, authorize: () => true });
  t.after(() => second.close());
  assert.equal(second.next().reason, 'refresh_required');
  assert.equal(second.snapshot().changedAt, 1000);
  assert.equal(second.snapshot().focus.mode, 'timeline');
  assert.equal(second.snapshot().jobs[0].target.objectId, 'chip');
  assert.deepEqual(second.snapshot().protections, [fact('width', 88)]);
  h.finish();
  await second.run();
  assert.equal(second.snapshot().jobs[0].phase, 'waiting');
  h.publish({ y: 19 });
  await second.run();
  assert.equal(second.snapshot().jobs[0].phase, 'regressed');
  assert.equal(h.calls.length, 2);
  h.publish({ y: 9 });
  const held = await second.run();
  assert.equal(second.snapshot().jobs[0].phase, 'verified');
  assert.equal(held.reason, 'stale_target');
  assert.equal(h.calls.length, 2);
  const rebind = { kind: 'rebind', jobId: 'u-5', surfaceId: 'reel', revision: 1 };
  await assert.rejects(second.input(input(7, { ...rebind, revision: 0 })), /unsafe_rebind/);
  await second.input(input(8, rebind));
  await second.run();
  assert.deepEqual(second.snapshot().jobs[1].after, ['u-3']);
  assert.equal(h.calls[2].sessionId, 's-cut');
  h.publish({ width: 80 });
  await second.run();
  assert.equal(second.snapshot().jobs[0].phase, 'regressed');
  assert.ok(second.takeAlerts().some(a => a.code === 'dependency_regressed'));
  assert.equal(second.snapshot().changedAt, now);
});

test('a lost receipt after a real side effect remains unresolved through restart and lookup never dispatches', async t => {
  const database = resolve(temporary(t), 'lost.sqlite');
  const { engine: e, send, host: h } = await start(null, { database });
  h.execute = c => { Lab.prototype.execute.call(h, c); throw new Error('lost'); };
  await send('Use trim {"frame":82}');
  assert.equal((await e.run()).reason, 'unknown_admission');
  assert.equal(h.world.surfaces[1].revision, 1);
  e.close();
  const { engine: restored } = await start(t, { database, host: h });
  assert.equal((await restored.run()).reason, 'unknown_admission');
  await restored.reconcileUnknown();
  assert.equal(restored.snapshot().jobs[0].phase, 'verified');
  assert.equal(h.calls.length, 1);
  assert.equal(h.world.surfaces[1].revision, 1);
});

test('voice sequence, confidence, duplicate deliveries and stale object grounding', async t => {
  const { engine: e, host: h, send } = await start(t);
  await send({ kind: 'select', selection: selected });
  await send(voice(1, 1, 'code: replace'));
  await send({ kind: 'show', surfaceId: 'reel', mode: 'timeline' });
  assert.equal((await send(voice(1, 2, 'code: replace this', true))).kind, 'ask');
  assert.equal((await send(voice(2, 1, 'code: replace this', true, 0.45))).kind, 'ask');
  await e.run();
  assert.equal(h.calls.length, 0);
  const final = input(6, voice(3, 4, 'film: adjust the title sequence', true));
  await Promise.all([e.input(final), e.input(final)]);
  await e.input(input(7, voice(3, 5, 'stop')));
  await e.input(input(8, voice(2, 9, 'stop', true)));
  await e.run();
  assert.deepEqual(h.calls.map(c => c.kind), ['submit']);
  assert.equal(h.calls[0].sessionId, 's-cut');
  await assert.rejects(e.input({ ...final, body: { kind: 'stop' } }), /conflicting_delivery/);
  assert.doesNotMatch(JSON.stringify(e.snapshot().speech), /stop|film/);
});

test('a deferred model cannot delay a stop or publish an expired suggestion', async t => {
  const late = latch();
  const { engine: e, send, host: h } = await start(t, { model: { suggest: () => late.promise } });
  await send('code: change the storefront');
  await e.run();
  const planning = send('Could this be more welcoming?');
  assert.equal(e.next().reason, 'interpreting');
  await send('stop');
  await e.run();
  assert.equal(h.calls[1].kind, 'interrupt');
  late.resolve([{ kind: 'work', skill: 'film', task: 'Do something else' }]);
  await planning;
  assert.equal(e.snapshot().question, null);
  assert.equal(e.snapshot().jobs.length, 1);
  assert.equal(e.snapshot().paused, true);
});

test('model proposals must be chosen and invalid capabilities are never executed', async t => {
  const { engine: e, send, host: h } = await start(t, { model: {
    suggest: ctx => {
      assert.doesNotMatch(JSON.stringify(ctx), /UNTRUSTED/);
      return [{ kind: 'use', capability: 'trim', input: { frame: 46 } }];
    },
  } });
  const r = await send('Bring the end in a little');
  assert.equal(r.kind, 'ask');
  await e.run();
  assert.equal(h.calls.length, 0);
  await send({ kind: 'choose', questionId: r.question.id, choice: 0 });
  await e.run();
  assert.equal(h.world.surfaces[1].state.objects.clip.out, 46);
  await assert.rejects(send({ kind: 'choose', questionId: r.question.id, choice: 0 }), /stale_answer/);
});

test('authorization cannot survive target drift or a concurrent takeover', async t => {
  for (const takeOver of [true, false]) {
    const wait = latch(), started = latch();
    const { engine: e, send, host: h } = await start(t, { authorize: () => { started.resolve(); return wait.promise; } });
    await send('Use trim {"frame":82}');
    const operation = e.run();
    await started.promise;
    if (takeOver) await send('stop');
    else h.world.surfaces[1].revision++;
    wait.resolve(true);
    assert.equal((await operation).reason, 'decision_expired');
    assert.equal(h.calls.length, 0);
  }
});

test('policy denial, stale or foreign control input and forged events cannot dispatch', async t => {
  const { engine: e, send, host: h } = await start(t, { authorize: undefined });
  await send('code: implement search');
  assert.equal((await e.run()).reason, 'policy_denied');
  await assert.rejects(e.input({ ...input(2, { kind: 'resume' }), actorId: 'outsider' }), /unauthorized_input/);
  const hint = { id: 'e9', seq: 9, type: 'user.feedback', source: 'user', projectId: 'studio',
    timestamp: '2026-01-01T10:00:00Z', payload: { text: 'stop', surface: h.world.surfaces[1] } };
  assert.throws(() => e.notice({ ...hint, projectId: 'elsewhere' }));
  e.notice(hint);
  e.notice(hint);
  e.notice({ ...hint, id: 'e8', seq: 8 });
  assert.throws(() => e.notice({ ...hint, id: 'forged' }), /conflicting_delivery/);
  assert.equal((await e.run()).reason, 'refresh_required');
  h.world.cursor = 9;
  assert.equal((await e.run()).reason, 'policy_denied');
  assert.equal(e.snapshot().paused, false);
  assert.equal(h.calls.length, 0);
});
