import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, linkSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Intelligence } from '@merlin/intelligence';
import { Lab } from './lab.mjs';
import { input, temporary } from './world.mjs';

export const limits = {
  scope: 'operator-v1', mode: 'fixture', maxTasks: 4, maxConcurrent: 2, maxTurns: 4,
  maxInstructions: 6, maxInputBytes: 1024, maxDurationMs: 10_000,
  maxReadbacks: 2, maxResumes: 1, unitsPerInstruction: 0, maxProviderUnits: 0,
};

function lane(t, options = {}) {
  const root = temporary(t);
  const host = new Lab();
  let clock = 1000;
  const config = {
    database: join(root, 'owner.sqlite'), projectId: 'studio', actorId: 'director',
    now: () => clock, authorize: () => true, host, scheduling: { ...limits, ...options },
    catalog: { workers: [
      { workerId: 'frontend', skills: ['code'], resource: 'site' },
      { workerId: 'cut', skills: ['film'], resource: 'media' },
    ], tools: [] },
  };
  const open = extra => new Intelligence({ ...config, ...extra });
  return { config, host, open, setTime: t => { clock = t; } };
}
const send = (e, seq, skill = 'code', task = 'build') =>
  e.input(input(seq, { kind: 'work', skill, task }));

test('lifetime lease precedes recovery, enforces scope and increments the generation', async t => {
  const { open, config } = lane(t);
  const first = open();
  await first.refresh();
  const prior = await send(first, 1);
  assert.equal(prior.command.fence.generation, 1);
  assert.throws(() => open(), /scheduler_writer_locked/);
  assert.throws(() => open({ scheduling: undefined }), /incompatible_scheduler/);
  first.close();
  assert.throws(() => open({ actorId: 'different' }), /incompatible_journal/);
  assert.throws(() => open({ scheduling: { ...limits, maxTurns: 5 } }), /scheduler_binding_changed/);
  assert.throws(() => open({ scheduling: { ...limits, scope: 'elsewhere' } }), /scheduler_binding_changed/);
  const second = open();
  const next = await second.refresh();
  assert.equal(next.command.fence.generation, 2);
  assert.notEqual(next.command.requestId, prior.command.requestId);
  assert.equal(config.host.calls.length, 0);
  second.close();
});

test('private journal rejects unsafe paths, duplicate links and invalid provider budgets', t => {
  const { open, config } = lane(t);
  assert.throws(() => open({ database: ':memory:' }), /private_journal_required/);
  for (const bad of [{ mode: 'live' }, { maxRuntime: 12 }, { maxReadbacks: 100 },
    { unitsPerInstruction: 1 }, { maxTurns: 7 }]) {
    assert.throws(() => open({ scheduling: { ...limits, ...bad } }));
  }
  const ok = open();
  ok.close();
  symlinkSync(config.database, config.database + '-link');
  assert.throws(() => open({ database: config.database + '-link' }), /private_journal_required/);
  chmodSync(config.database, 0o644);
  assert.throws(() => open(), /private_journal_required/);
  chmodSync(config.database, 0o600);
  linkSync(config.database, config.database + '-duplicate');
  assert.throws(() => open(), /private_journal_required/);
});

test('concurrent step pressure reserves once, an occupied resource blocks only conflicting work', async t => {
  const { open, config, host } = lane(t);
  config.catalog.workers.push({ workerId: 'editor', skills: ['css'], resource: 'site' });
  const engine = open();
  t.after(() => engine.close());
  await engine.refresh();
  await send(engine, 1);
  await send(engine, 2, 'css');
  await send(engine, 3, 'film');
  await Promise.all(Array.from({ length: 30 }, () => engine.step()));
  assert.equal(host.calls.length, 1);
  assert.equal(engine.next().command.jobId, 'u-3');
  assert.equal((await engine.step()).reason, 'concurrency_limit');
  assert.deepEqual(host.calls.map(c => c.fence.resource), ['site', 'media']);
  host.finish('cut');
  assert.equal((await engine.refresh()).reason, 'resource_busy');
  host.finish();
  assert.equal((await engine.refresh()).command.workerId, 'editor');
  assert.equal(engine.snapshot().schedule.turns, 2);
});

test('a detached writer blocks its resource, and readback is never a fresh mutation', async t => {
  const { open, host } = lane(t);
  const original = host.execute.bind(host);
  host.execute = c => c.jobId === 'u-1' ? (original(c), { status: 'unknown' }) : original(c);
  const first = open();
  await first.refresh();
  await send(first, 1);
  await first.step();
  await send(first, 2);
  await send(first, 3, 'film');
  await first.run();
  assert.deepEqual(host.calls.map(c => c.jobId), ['u-1', 'u-3']);
  first.close();
  const second = open();
  t.after(() => second.close());
  host.world.agents[0].connection = 'lost';
  await second.reconcileUnknown();
  assert.equal(second.snapshot().jobs[0].controlIssue, 'reconcile_session');
  host.finish('cut');
  assert.equal((await second.run()).reason, 'resource_busy');
  assert.equal(host.calls.length, 2);
});

test('task limit and sequence failures roll back delivery and permit scoped interruption', async t => {
  const { open, host } = lane(t, { maxTasks: 1, maxConcurrent: 1 });
  const e = open();
  t.after(() => e.close());
  await e.refresh();
  await assert.rejects(send(e, 2), /owner_sequence_gap/);
  await send(e, 1);
  await send(e, 1);
  await e.step();
  await assert.rejects(send(e, 2), /task_budget/);
  assert.equal(e.snapshot().lastUserSeq, 1);
  await e.input(input(2, { kind: 'stop', jobId: 'u-1' }));
  await e.run();
  assert.deepEqual(host.calls.map(c => c.kind), ['submit', 'interrupt']);
  assert.equal(e.snapshot().jobs[0].phase, 'stopping');
});

test('reserving input bytes and a turn survives lost acknowledgement, readback budgets and restart', async t => {
  const { open, host } = lane(t, { maxTurns: 1 });
  let count = 0;
  host.execute = () => { count++; throw Error('lost'); };
  const e = open();
  await e.refresh();
  await send(e, 1, 'code', 'éé');
  await e.run();
  assert.equal(e.snapshot().schedule.inputBytes, 4);
  await e.reconcileUnknown();
  e.close();
  const next = open();
  t.after(() => next.close());
  await next.reconcileUnknown();
  await assert.rejects(next.reconcileUnknown(), /readback_budget/);
  assert.equal((await send(next, 2, 'film')).reason, 'turn_budget');
  await next.run();
  assert.equal(count, 1);
  assert.equal(next.briefing().budget.remainingTurns, 0);
});

test('a role check crossing the durable deadline cannot dispatch or renew the grant', async t => {
  const { open, host, setTime } = lane(t);
  const engine = open({ authorize: () => { setTime(11_000); return true; } });
  await engine.refresh();
  await send(engine, 1);
  assert.equal((await engine.run()).reason, 'decision_expired');
  engine.close();
  const second = open();
  assert.equal((await second.run()).reason, 'grant_expired');
  assert.equal(host.calls.length, 0);
  second.close();
  setTime(1000);
  assert.throws(() => open(), /scheduler_clock_regressed/);
});

test('a mixed transport directory or absent policy grants no dispatch', async t => {
  const { open, host } = lane(t);
  const e = open({ authorize: undefined });
  t.after(() => e.close());
  await e.refresh();
  await send(e, 1);
  assert.equal((await e.run()).reason, 'policy_denied');
  host.world.agents[0].mode = 'live';
  assert.equal((await e.run()).reason, 'refresh_required');
  assert.equal(host.calls.length, 0);
});

test('an oversized order cannot starve fitting work or open a session just to reject input',async t=>{
  const {open,host}=lane(t,{maxInputBytes:6});
  host.world.agents=host.world.agents.filter(a=>a.workerId!=='frontend');
  const e=open();
  t.after(()=>e.close());
  await e.refresh();
  await send(e,1,'code','too large');
  await send(e,2,'film','small');
  await e.run();
  assert.deepEqual(host.calls.map(c=>c.kind),['submit']);
  assert.equal(host.calls[0].prompt,'small');
  assert.equal(e.snapshot().schedule.inputBytes,5);
  assert.equal(e.next().reason,'input_budget');
});

test('fresh status reads validate state and deadline without repeated journal growth',async t=>{
  const {open,host,setTime}=lane(t);
  const e=open();
  t.after(()=>e.close());
  await e.refresh();
  const before=e.trace().length;
  const read=host.read.bind(host);
  let calls=0;
  host.read=()=>{calls++;return read();};
  for(let i=1;i<=80;i++){setTime(1000+i);await e.refresh();}
  assert.equal(e.trace().length,before);
  assert.equal(e.status().observedAt,1080);
  assert.equal(calls,80);
  host.world.cursor++;
  await e.refresh();
  assert.equal(e.trace().length,before+1);
  setTime(10_999);
  await e.refresh();
  setTime(11_000);
  await send(e,1);
  await e.run();
  assert.equal(host.calls.length,0);
});
