import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFixtureServer } from '../src/http.ts';

test('real loopback HTTP service exposes live behavior and denies invalid or stale actions', async (t) => {
  const server = createFixtureServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const post = (actionId: string, expectedRevision: number, input: unknown, headers = {}) =>
    fetch(base + '/actions', { method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ actionId, expectedRevision, input }) });

  const health = await (await fetch(base + '/health')).json();
  assert.equal(health.mode, 'synthetic_fixture');
  const initial = await (await fetch(base + '/surface')).json();
  assert.equal(initial.revision, 0);
  assert.equal(initial.state.actualReservation, null);
  const first = await post('fixture.send-message', 0, { message: 'RESERVE CAMERA' });
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.equal(firstBody.surface.revision, 1);
  assert.equal(firstBody.surface.state.actualReservation, 'camera');
  assert.equal((await post('fixture.send-message', 0, { message: 'CANCEL' })).status, 409);
  assert.equal((await post('fixture.send-message', 1, { message: 'STATUS' }, { origin: 'https://example.invalid' })).status, 403);
  assert.equal((await post('exec', 1, {})).status, 400);
  const second = await post('fixture.send-message', 1, { message: 'CANCEL' });
  assert.equal(second.status, 200);
  const secondBody = await second.json();
  assert.equal(secondBody.observation.expected.reservation, null);
  assert.equal(secondBody.observation.actual.reservation, secondBody.surface.state.actualReservation);
  const report = await post('fixture.run-regression', 2, {});
  assert.equal(report.status, 200);
  const reportBody = await report.json();
  assert.equal(reportBody.regression.mode, 'synthetic_fixture');
  assert.equal(reportBody.surface.revision, 3);
  assert.equal((await (await fetch(base + '/surface')).json()).state.turns.length, 2);
  const reset = await post('fixture.reset', 3, {});
  assert.equal(reset.status, 200);
  assert.equal((await reset.json()).surface.state.actualReservation, null);
});
