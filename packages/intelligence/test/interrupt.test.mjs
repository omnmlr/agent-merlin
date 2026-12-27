import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { input, temporary } from './world.mjs';
import { Lab, latch, start } from './lab.mjs';

const voice = (utterance, text, part = 1, final = true) =>
  ({ kind: 'voice', utterance, part, text, final, confidence: 0.98 });

test('a complete transcript can still be ambiguous, including two executable alternatives', async t => {
  const { engine, host, send } = await start(t);
  let n = 0;
  for (const text of ['code: maybe widen the row', 'code: widen or narrow the row', 'code: move the',
    'code: use the other position...', 'code: move these?']) {
    const decision = await send(voice(++n, text));
    assert.equal(decision.kind, 'ask', text);
    await engine.run();
  }
  const ask = await send(voice(++n, 'code: widen the row or film: recut the intro'));
  assert.equal(ask.kind, 'ask');
  assert.deepEqual(ask.question.choices.map(p => p.skill), ['code', 'film']);
  assert.equal(host.calls.length, 0);
  await send({ kind: 'choose', questionId: ask.question.id, choice: 1 });
  await engine.run();
  assert.equal(host.calls[0].sessionId, 's-cut');
});

test('a late speech packet cannot cancel an active planning request and stale choices cannot dispatch', async t => {
  const reply = latch();
  const { engine, host, send } = await start(t, { model: { suggest: () => reply.promise } });
  const planning = send(voice(7, 'Shorten this a bit'));
  await send(voice(7, 'stop', 2, false));
  await send(voice(6, 'stop', 3));
  assert.equal(engine.next().reason, 'interpreting');
  reply.resolve([{ kind: 'use', capability: 'trim', input: { frame: 51 } }]);
  const { question } = await planning;
  assert.equal(question.choices.length, 1);
  host.publish({ y: 7 });
  await engine.refresh();
  await assert.rejects(send({ kind: 'choose', choice: 0, questionId: question.id }), /stale_answer/);
  assert.equal(host.calls.length, 0);
});

test('an unavailable, malformed or overprivileged provider cannot grant itself a command', async t => {
  for (const result of [new Promise(() => {}), [{ kind: 'stop' }], [{ kind: 'use', input: {}, capability: 'write', approved: true }]]) {
    const { engine, host, send } = await start(t, { timeoutMs: 30, model: { suggest: () => result } });
    assert.deepEqual((await send('Choose an edit')).question.choices, []);
    await engine.run();
    assert.equal(host.calls.length, 0);
    assert.equal(engine.snapshot().paused, false);
  }
});

test('a local takeover aborts a stuck policy before the receipt boundary', async t => {
  const started = latch();
  const { engine, host, send } = await start(t, { authorize: (_, signal) => {
    started.resolve(signal);
    return new Promise(() => {});
  } });
  await send('code: refactor');
  const running = engine.run();
  const signal = await started.promise;
  await send('stop');
  assert.equal(signal.aborted, true);
  assert.equal((await running).reason, 'decision_expired');
  assert.equal(host.calls.length, 0);
});

test('a stop during a lost submit survives unrelated receipts and reaches exactly the confirmed turn', async t => {
  const { engine, host, send } = await start(t);
  const execute = host.execute.bind(host);
  host.execute = c => { execute(c); return { status: 'unknown' }; };
  await send('code: preserve the layout');
  assert.equal((await engine.run()).reason, 'unknown_admission');
  assert.equal(engine.snapshot().jobs[0].phase, 'unknown');
  await send('stop');
  host.lookup = () => ({ status: 'rejected', code: 'denied', requestId: 'different' });
  assert.equal((await engine.reconcileUnknown()).reason, 'unknown_admission');
  host.lookup = Lab.prototype.lookup;
  host.execute = execute;
  await engine.reconcileUnknown();
  await engine.run();
  assert.deepEqual(host.calls.map(c => c.kind), ['submit', 'interrupt']);
  assert.equal(host.calls[1].expectedTurnId, host.world.agents[0].activeTurnId);
  host.finish('frontend', 'interrupted');
  await engine.run();
  assert.equal(engine.snapshot().jobs[0].phase, 'cancelled');
});

test('denied steering does not suppress an explicit stop or retry itself', async t => {
  const { engine, host, send } = await start(t);
  await send('code: preserve the layout');
  await engine.run();
  host.apply = c => c.kind === 'steer' ? { status: 'rejected', code: 'denied', requestId: c.requestId }
    : Lab.prototype.apply.call(host, c);
  await send('Correction: use a grid');
  for (let i = 0; i < 2; i++) assert.equal((await engine.run()).reason, 'control_denied');
  await send('stop');
  await engine.run();
  assert.deepEqual(host.calls.map(c => c.kind), ['submit', 'steer', 'interrupt']);
});

test('restart mid-utterance requires explicit resumption and rejects delayed finals from that utterance', async t => {
  const database = resolve(temporary(t), 'interrupted.sqlite');
  const first = await start(null, { database });
  await first.send('code: inspect this');
  await first.send(voice(1, 'Instead', 1, false));
  first.engine.close();
  const { engine, host, send } = await start(t, { database, host: first.host });
  await engine.input(input(3, voice(1, 'Instead, film: create a trailer', 2)));
  assert.equal((await engine.run()).reason, 'paused');
  assert.equal(host.calls.length, 0);
  await send({ kind: 'resume' });
  await engine.run();
  assert.equal(host.calls[0].sessionId, 's-frontend');
});

test('old unregistered tool proposals do not activate when the host later installs the tool', async t => {
  const database = resolve(temporary(t), 'catalog.sqlite');
  const first = await start(null, { database, catalog: { workers: [], tools: [] } });
  const task = { kind: 'use', surfaceId: 'reel', capability: 'trim', input: { frame: 71 },
    expect: [{ surfaceId: 'reel', objectId: 'clip', property: 'out', value: 71 }] };
  assert.equal((await first.send(task)).kind, 'tool-proposal');
  first.engine.close();
  const { engine, host, send } = await start(t, { database, host: first.host });
  assert.equal((await engine.run()).reason, 'binding_changed');
  assert.equal(host.calls.length, 0);
  await send({ kind: 'stop', jobId: 'u-1' });
  await send(task);
  await engine.run();
  assert.equal(host.calls.length, 1);
});

test('multiple lost acknowledgments cannot prevent stopping another known worker or erase an earlier fence', async t => {
  const { engine, host, send } = await start(t);
  await send('code: inspect the renderer');
  await engine.run();
  const execute = host.execute.bind(host);
  host.execute = c => { execute(c); throw new Error('lost'); };
  await send('film: recut the opening');
  await engine.run();
  const lostSubmit = host.calls[1].requestId;
  await send('stop');
  await engine.run();
  assert.deepEqual(host.calls.map(c => c.kind), ['submit', 'submit', 'interrupt']);
  const lostInterrupt = host.calls[2].requestId;
  assert.equal(host.calls[2].sessionId, 's-frontend');
  assert.deepEqual(engine.briefing().unresolvedRequests, [lostSubmit, lostInterrupt]);
  await assert.rejects(engine.reconcileUnknown(), /specify_request/);
  host.execute = execute;
  await engine.reconcileUnknown(lostSubmit);
  await engine.run();
  assert.equal(host.calls[3].kind, 'interrupt');
  assert.equal(host.calls[3].sessionId, 's-cut');
  assert.deepEqual(engine.briefing().unresolvedRequests, [lostInterrupt]);
  host.finish('frontend', 'interrupted');
  host.finish('cut', 'interrupted');
  await engine.reconcileUnknown(lostInterrupt);
  assert.deepEqual(engine.snapshot().jobs.map(j => j.phase), ['cancelled', 'cancelled']);
  assert.equal(host.calls.length, 4);
});

test('a voice stop while new agent events are arriving takes priority on the next covered read', async t => {
  const { engine, host, send } = await start(t);
  await send('code: check the list');
  await engine.run();
  engine.notice({ projectId: 'studio', id: 'progress', seq: 13, source: 'agent',
    timestamp: '2026-08-01T00:00:00Z', type: 'agent.item.started', payload: {} });
  await send(voice(3, 'stop', 1, false));
  assert.equal(engine.snapshot().paused, false);
  await send(voice(3, 'stop', 2, true));
  assert.equal(engine.snapshot().paused, true);
  assert.equal(host.calls.length, 1);
  host.world.cursor = 13;
  await engine.run();
  assert.equal(host.calls[1].kind, 'interrupt');
});
