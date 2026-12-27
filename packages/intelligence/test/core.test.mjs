import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CoreHost } from '@merlin/intelligence';
import { ownerInput, studio } from './core-lab.mjs';

test('actual authenticated Core uses a managed fixture subprocess for open, submit, steer, resume and interrupt', async t => {
  const lab = await studio();
  let engine = lab.engine();
  t.after(async () => { engine.close(); await lab.close(); });
  await engine.refresh();
  let say = ownerInput(lab, engine);
  await say('code: hold');
  const working = await engine.run();
  assert.equal(working.reason, 'working', JSON.stringify([working, engine.trace()]));
  const first = engine.snapshot().workspace.agents[0];
  assert.equal(first.phase, 'running');
  assert.match(await readFile(join(lab.root, 'worker', 'preview.html'), 'utf8'), /Synthetic preview/);
  await say('Correction: retain the current outline');
  await engine.run();
  assert.equal(engine.snapshot().jobs[0].edits[0].delivered, true);
  engine.close();
  await lab.restart();
  engine = lab.engine();
  say = ownerInput(lab, engine);
  await engine.refresh();
  assert.equal(engine.snapshot().workspace.agents[0].connection, 'detached');
  await say({ kind: 'resume', sessionId: first.sessionId });
  await engine.run();
  assert.equal(engine.snapshot().workspace.agents[0].threadId, first.threadId);
  assert.equal(engine.snapshot().workspace.agents[0].connection, 'attached');
  await say('stop');
  await engine.run();
  assert.equal(engine.snapshot().jobs[0].phase, 'cancelled');
  const trace = await lab.trace();
  assert.equal(trace.filter(r => r.method === 'turn/start').length, 1);
  assert.equal(trace.find(r => r.method === 'turn/steer').params.expectedTurnId, first.activeTurnId);
  assert.equal(trace.find(r => r.method === 'turn/interrupt').params.turnId, first.activeTurnId);
  assert.equal(trace.find(r => r.method === 'thread/resume').params.threadId, first.threadId);
  assert.doesNotMatch(JSON.stringify(engine.snapshot()), /PRIVATE_|Bearer /);
});

test('Core action receipt and independent state read agree, cursor backfill does not repeat the action', async t => {
  const lab = await studio();
  const engine = lab.engine();
  t.after(async () => { engine.close(); await lab.close(); });
  await engine.refresh();
  const say = ownerInput(lab, engine);
  await say('show reel in timeline');
  await say('Use trim {"frame":67}');
  await engine.run();
  const current = lab.store().getSurface(lab.projectId, 'reel');
  assert.equal(current.revision, 1);
  assert.equal(current.state.objects.clip.out, 67);
  assert.equal(engine.snapshot().jobs[0].phase, 'verified');
  await engine.watch(lab.host.events(0, new AbortController().signal), () => {});
  assert.equal(lab.store().getSurface(lab.projectId, 'reel').revision, 1);
  await assert.rejects(lab.viewer.read(new AbortController().signal), /owner_required/);
  const wrong = new CoreHost({ actorId: 'different', projectId: lab.projectId, request: lab.request });
  await assert.rejects(wrong.read(new AbortController().signal), /wrong_principal/);
});

test('Core acknowledgment without terminal confirmation never releases replacement work', async t => {
  const lab = await studio({ flags: 'ack-only-interrupt' });
  const engine = lab.engine();
  t.after(async () => { engine.close(); await lab.close(); });
  await engine.refresh();
  const say = ownerInput(lab, engine);
  await say('code: hold');
  await engine.run();
  await say('Instead, code: change the outline');
  for (let i = 0; i < 3; i++) assert.equal((await engine.run()).reason, 'awaiting_terminal');
  const trace = await lab.trace();
  assert.equal(trace.filter(r => r.method === 'turn/start').length, 1);
  assert.equal(trace.filter(r => r.method === 'turn/interrupt').length, 1);
});

test('live configuration is rejected before a managed mutation', async () => {
  const posts = [];
  const request = async (path, { method }) => {
    if (method === 'POST') posts.push(path);
    const body = path === '/api/whoami' ? { principal: { id: 'owner' } }
      : path.endsWith('/agents') ? { agents: [], enabled: true, mode: 'live' }
      : path.includes('events?') ? { latestSeq: 4 }
      : { project: { id: 'p', title: 'Test', revision: 1 }, role: 'owner', latestSeq: 4, surfaces: [], requirements: [] };
    return { status: 200, body };
  };
  const host = new CoreHost({ projectId: 'p', actorId: 'owner', managed: 'fixture', request });
  const r = await host.execute({ projectId: 'p', requestId: 'q', kind: 'open', workerId: 'w' }, new AbortController().signal);
  assert.equal(r.status, 'rejected');
  assert.deepEqual(posts, []);
});
