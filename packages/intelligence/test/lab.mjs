import assert from 'node:assert/strict';
import { Intelligence } from '@merlin/intelligence';
import { catalog, input, worker, workspace } from './world.mjs';

// Operator-controlled local host. Records the *actual* admissions and computes the result of
// a trim using the registered operation. It never observes the engine's expected values.
export class Lab {
  world = workspace();
  calls = [];
  ledger = new Map();
  turn = 0;
  terminalObserved = false;

  read() { return structuredClone(this.world); }
  lookup(c) { return this.ledger.get(c.requestId) ?? { status: 'unknown' }; }
  execute(c) {
    assert.equal(c.projectId, this.world.project.id);
    assert.equal(this.ledger.has(c.requestId), false, 'duplicate dispatch');
    this.calls.push({ ...structuredClone(c), terminalObserved: this.terminalObserved });
    const out = this.apply(c);
    this.ledger.set(c.requestId, structuredClone(out));
    return out;
  }
  apply(c) {
    const { requestId } = c;
    const w = this.world;
    w.cursor++;
    if (c.kind === 'action') {
      const req = c.request;
      assert.equal(req.surfaceId, 'reel');
      assert.equal(req.actionId, 'clip.trim');
      const surface = w.surfaces[1];
      if (surface.revision !== req.expectedRevision) return { status: 'rejected', requestId, code: 'stale' };
      surface.state.objects.clip.out = req.input.frame;
      surface.revision++;
      w.project.revision++;
      return { status: 'applied', requestId, event: {
        id: 'receipt-' + w.cursor, projectId: 'studio', seq: w.cursor,
        timestamp: '2026-01-03T00:00:00.000Z', type: 'surface.updated', source: 'system',
        payload: { actionId: req.actionId, requestId, surface: structuredClone(surface) },
      } };
    }
    if (c.kind === 'open') {
      const a = worker(c.workerId);
      w.agents.push(a);
      return { status: 'accepted', requestId, agent: a };
    }
    const a = w.agents.find(a => a.sessionId === c.sessionId);
    assert.equal(a.threadId, c.threadId);
    if (c.kind === 'resume') {
      a.connection = 'attached';
      return { status: 'accepted', requestId, agent: a };
    }
    if (c.kind === 'submit') {
      assert.equal(a.activeTurnId, null);
      a.activeTurnId = 'run-' + ++this.turn;
      a.phase = 'running';
    } else {
      assert.equal(c.expectedTurnId, a.activeTurnId);
      if (c.kind === 'interrupt') a.phase = 'cancel-requested';
    }
    return { status: 'accepted', requestId, agent: structuredClone(a), turnId: a.activeTurnId };
  }

  finish(workerId = 'frontend', phase = 'completed') {
    const a = this.world.agents.find(a => a.workerId === workerId);
    assert.ok(a.activeTurnId);
    a.lastTurnId = a.activeTurnId;
    a.activeTurnId = null;
    a.phase = phase;
    this.world.cursor++;
    this.terminalObserved = true;
  }
  publish(values) {
    const w = this.world, s = w.surfaces[0];
    Object.assign(s.state.objects.chip, values);
    s.revision++;
    s.artifact.revision++;
    s.artifact.uri = 'artifact://studio/' + s.artifact.revision;
    w.project.revision++;
    w.cursor++;
  }
}

export async function start(t, { host = new Lab(), ...options } = {}) {
  const engine = new Intelligence({ database: ':memory:', projectId: 'studio', actorId: 'director',
    catalog, host, authorize: () => true, ...options });
  t?.after(() => engine.close());
  await engine.refresh();
  let seq = engine.snapshot().lastUserSeq;
  const send = body => engine.input(input(++seq, typeof body === 'string' ? { kind: 'text', text: body } : body));
  return { engine, send, host };
}

export function latch() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}
