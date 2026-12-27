import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseInput, parseWorkspace, parseCatalog, digest } from '../src/boundary.ts';
import { Journal } from '../src/journal.ts';

export function temporary(t) {
  const root = resolve('.local');
  mkdirSync(root, { recursive: true });
  const path = mkdtempSync(resolve(root, 'run-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('shared protocol ingress rejects malformed actor/control data and active content', () => {
  const value = { projectId: 'p', actorId: 'a', id: 'u', seq: 1, body: { kind: 'text', text: 'Build tests' } };
  assert.deepEqual(parseInput(value), value);
  assert.throws(() => parseInput({ ...value, actorId: '../../system' }));
  assert.throws(() => parseInput({ ...value, confirmed: true }));
  assert.throws(() => parseInput({ ...value, body: { ...value.body, tool: 'mutate' } }));
  let touched = false;
  assert.throws(() => parseInput({ ...value, get body() { touched = true; } }));
  assert.equal(touched, false);
  assert.equal(digest({ b: 3, a: 4 }), digest({ a: 4, b: 3 }));
});

test('project views and host bindings are scoped, distinct data', () => {
  const world = { project: { id: 'p', title: 'One', revision: 0 }, surfaces: [], agents: [], requirements: [], cursor: 0 };
  assert.deepEqual(parseWorkspace(world, 'p'), world);
  assert.throws(() => parseWorkspace(world, 'q'));
  const tool = { capability: 'move', actionId: 'set', surfaceId: 'edit' };
  assert.throws(() => parseCatalog({ workers: [], tools: [tool, tool] }));
});

test('SQLite receipt and state commits share a rollback boundary and reject a stale writer', t => {
  const db = resolve(temporary(t), 'mind.sqlite');
  const open = (actor = 'owner') => new Journal(db, 'p', actor, () => 23);
  const a = open(), b = open();
  a.write('paused', s => { s.paused = true; }, 'u', [['command', 'u', 'abc']]);
  assert.throws(() => b.write('lost', () => {}), /stale_writer/);
  assert.throws(() => a.write('collision', s => { s.paused = false; }, null, [['command', 'u', 'def']]));
  assert.equal(a.current.paused, true);
  assert.equal(a.seen('command', 'u', 'abc'), true);
  assert.throws(() => a.seen('command', 'u', 'def'), /conflicting_delivery/);
  a.close(); b.close();
  assert.throws(() => open('other'), /incompatible_journal/);
  const c = open();
  assert.equal(c.current.paused, true);
  assert.deepEqual(c.trace(), [{ revision: 1, event: 'paused', at: 23, correlation: 'u' }]);
  c.close();
});

test('a process lost after the admission boundary reopens with unresolved outcome', t => {
  const db = resolve(temporary(t), 'mind.sqlite');
  const a = new Journal(db, 'p', 'owner', Date.now);
  const command = { requestId: 'q', jobId: 'job', kind: 'open', projectId: 'p', workerId: 'worker', basis: 'b' };
  a.write('reserved', s => { s.pending = command; });
  a.close();
  const b = new Journal(db, 'p', 'owner', Date.now);
  assert.equal(b.current.pending, null);
  assert.deepEqual(b.current.uncertain, command);
  b.close();
});
