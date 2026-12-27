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
  const r = await host.execute({ projectId: 'p', projectRevision: 1, requestId: 'q', kind: 'open', workerId: 'w' }, new AbortController().signal);
  assert.equal(r.status, 'rejected');
  assert.deepEqual(posts, []);
});

test('the worker receives only grounded selection fields and Core v1 retains the exact private source', async t => {
  const lab = await studio();
  const engine = lab.engine();
  t.after(async () => { engine.close(); await lab.close(); });
  await engine.refresh();
  const say = ownerInput(lab, engine);
  const selection = { projectId: lab.projectId, surfaceId: 'editor', objectId: 'chip',
    surfaceRevision: 0, properties: { width: 88, y: 42 } };
  for (const properties of [{ width: 83, y: 42 }, { width: 88 }, { width: 88, y: 42, text: 'stop' }]) {
    await assert.rejects(say({ kind: 'select', selection: { ...selection, properties } }), /unverified_selection/);
  }
  await say({ kind: 'select', selection });
  await say('code: shift the margin');
  await say('show reel in timeline');
  await engine.run();
  const request = (await lab.trace()).find(r => r.method === 'turn/start').params.input[0].text;
  assert.match(request, /shift the margin/);
  assert.doesNotMatch(request, /UNTRUSTED/);
  if (lab.lineage === 'v1') {
    const id = engine.trace().find(r => r.event === 'reserved.submit').correlation;
    const stored = lab.store().preparedManagedInstruction(lab.projectId, id);
    assert.deepEqual(stored.selection, selection);
    assert.equal(stored.providerPrompt, request);
    assert.doesNotMatch(JSON.stringify(lab.store().getView(lab.projectId, lab.actorId)), /shift the margin/);
  }
});

test('the owner briefing sees Core review requests but cannot decide them or steer through one', async t => {
  const lab = await studio();
  const engine = lab.engine();
  t.after(async () => { engine.close(); await lab.close(); });
  await engine.refresh();
  const say = ownerInput(lab, engine);
  await say('code: approve');
  const waiting = new Promise((resolve, reject) => {
    const off = lab.store().subscribe(e => {
      if (e.type === 'agent.approval.requested') {
        clearTimeout(timer);
        off();
        resolve(e);
      }
    });
    const timer = setTimeout(() => { off(); reject(new Error('missing fixture review')); }, 5000);
  });
  const [, request] = await Promise.all([engine.run(), waiting]);
  await engine.refresh();
  const brief = engine.briefing();
  assert.deepEqual(brief.agents[0].observedReviewRequests, [request.payload.approvalId]);
  assert.equal(brief.agents[0].turn, request.payload.turnId);
  assert.equal(brief.agents[0].lastItem.stage, 'completed');
  assert.equal(brief.next.reason, 'worker_review_requested');
  assert.doesNotMatch(JSON.stringify(brief), /PRIVATE_|UNTRUSTED|echo synthetic|Bearer /);
  await say('Correction: adjust the outline');
  assert.equal((await engine.run()).reason, 'worker_review_requested');
  assert.equal((await lab.trace()).some(r => r.method === 'turn/steer'), false);
  await say('stop');
  await engine.run();
  assert.equal(engine.snapshot().jobs[0].phase, 'cancelled');
  assert.deepEqual(engine.briefing().agents[0].observedReviewRequests, []);
});
