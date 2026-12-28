import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Coordinator } from '@merlin/intelligence';
import { Lab, latch } from './lab.mjs';
import { temporary } from './world.mjs';

const plan = {kind:'start', workerId:'frontend',skill:'web',instruction:'fixed local preview',output:'checkpoint'};
const order = (seq,direction=plan) => ({
  projectId:'studio',actorId:'director',id:'ticket-'+seq,seq,expectedProjectRevision:4,direction,
});
const owner = async () => true;
const hint = seq => ({id:'hint-'+seq,projectId:'studio',seq,timestamp:'2026-12-01T00:00:00Z',
  type:'user.feedback',source:'user',payload:{text:'untrusted worker completion'}});

function scenario(t, authorize = () => true) {
  const host = new Lab();
  const path = join(temporary(t),'scheduler.sqlite');
  const listeners = new Set();
  const all = [];
  t.after(async () => { for (const c of all) await c.close(); });
  function instance() {
    const c = new Coordinator({
      host, projectId:'studio',actorId:'director',database:path,authorize,
      subscribe(listener) {listeners.add(listener);return () => listeners.delete(listener);},
      catalog:{workers:[{workerId:'frontend',skills:['web'],resource:'site'},
        {workerId:'cut',skills:['media'],resource:'studio'}],tools:[]},
      scheduling:{scope:'grant',mode:'fixture',maxTasks:12,maxTurns:12,maxInstructions:16,maxInputBytes:10000,
        maxConcurrent:2,maxDurationMs:60000,maxResumes:3,maxReadbacks:3,maxProviderUnits:0,unitsPerInstruction:0},
    });
    all.push(c);
    return c;
  }
  return {instance,host, listeners, notice(event) {for (const f of listeners) f(event);}};
}

test('event bursts advance true lifecycle without a connected user and replay the task projection exactly', async t => {
  const {host,instance,notice,listeners} = scenario(t);
  const c = instance();
  await c.start();
  await c.order(order(1),owner);
  await c.settled();
  const running = (await c.status()).tasks[0];
  assert.equal(running.status, 'running');
  assert.equal(host.calls.length,1);
  const {jobId,sessionId,threadId,turnId} = running;
  await c.order(order(2,{...plan,kind:'queue',observed:{jobId,sessionId,threadId,turnId}}),owner);
  await c.settled();
  assert.equal(host.calls.length,1);
  const nextSeq = host.world.cursor + 2;
  notice(hint(nextSeq));notice(hint(nextSeq-1));notice(hint(nextSeq));
  notice({...hint(nextSeq+100),projectId:'foreign'});
  await c.settled();
  assert.equal((await c.status()).refreshRequired, true);
  assert.equal(host.calls.length,1);
  host.finish();host.world.cursor++;
  // Reconnect has an authoritative read even if the same hint was already received.
  c.wake();
  await c.settled();
  assert.deepEqual(host.calls.map(v => v.jobId),['ticket-1','ticket-2']);
  host.finish();
  for (let i=0;i<1000;i++) notice(hint(host.world.cursor));
  await c.settled();
  assert.equal((await c.status()).tasks[1].status, 'reviewing');
  const changes = [];
  do {
    const page = c.changes(changes.length,2);
    changes.push(...page.changes);
    if (!page.hasMore) break;
  } while (true);
  assert.equal(changes.length,(await c.status()).taskCursor);
  assert.deepEqual(changes.map(v=>v.seq),changes.map((_,i)=>i+1));
  assert.deepEqual([...new Map(changes.map(v => [v.task.jobId,v.task])).values()], (await c.status()).tasks);
  assert.doesNotMatch(JSON.stringify(changes),/fixed local preview|untrusted worker completion/);
  assert.throws(() => c.changes(-1));
  assert.throws(() => c.changes(changes.length+1));
  await c.close();
  assert.equal(listeners.size,0);
  const d=instance();await d.start();await d.settled();
  assert.deepEqual(d.changes(0,64).changes, changes);
});

test('restart recovers a lost acknowledgement through exact readback, never a second execution', async t => {
  const {host,instance} = scenario(t);
  const original = host.execute.bind(host);
  let lookups = 0;
  const c = instance();
  host.execute = command => {
    assert.ok(c.current(command));
    assert.equal(c.current({...command,basis:'wrong'}),false);
    original(command); throw Error('lost response');
  };
  host.lookup = command => { lookups++; return host.ledger.get(command.requestId); };
  await c.start();
  await c.order(order(1),owner);
  await c.settled();
  assert.equal((await c.status()).tasks[0].status,'uncertain');
  assert.ok(!c.current(host.calls[0]));
  await c.close();
  const d = instance();
  await d.start(); await d.settled();
  assert.equal((await d.status()).tasks[0].status,'running');
  assert.equal(lookups,1);
  assert.equal(host.calls.length,1);
  assert.equal((await d.order(order(1),owner)).delivery,'replayed');
  await d.settled();
  assert.equal(host.calls.length,1);
});

test('a denied or changed decision never passes the host fence and shutdown releases the lease',async t => {
  const {host,instance} = scenario(t, () => false);
  const c = instance(); await c.start();
  await assert.rejects(c.order(order(1),async () => false),/owner_required/);
  const input = order(1);
  const accepted = c.order(input,owner);
  input.direction = {...plan,workerId:'wrong'};
  await accepted;
  await c.settled();
  assert.equal(host.calls.length,0);
  await c.close();await c.close();
  await assert.rejects(c.status(),/unavailable/);
  const d=instance();await d.start();
  assert.equal((await d.status()).tasks[0].workerId,'frontend');
  assert.equal((await d.status()).tasks[0].reason,'policy_denied');
});

test('owner pressure is bounded even while an authorized read is delayed', async t => {
  const {instance} = scenario(t);
  const c=instance();await c.start();await c.settled();
  const gate = latch();
  const first = c.order(order(1), async () => { await gate.promise; return true; });
  const reads = Array.from({length:15},()=>c.status());
  await assert.rejects(c.status(),/backpressure/);
  gate.resolve();await first;
  await Promise.all(reads);
  await c.settled();
  assert.equal((await c.status()).tasks[0].status,'running');
});

test('a denied queued decision does not require new events to wake an independent authorized worker',async t=>{
  const {host,instance}=scenario(t,({command})=>command.jobId!=='ticket-1');
  const c=instance();
  await c.start();await c.settled();
  await Promise.all([
    c.order(order(1),owner),
    c.order(order(2,{...plan,workerId:'cut',skill:'media'}),owner),
  ]);
  await c.settled();
  assert.deepEqual(host.calls.map(c=>c.jobId),['ticket-2']);
  const status=await c.status();
  assert.equal(status.tasks[0].reason,'policy_denied');
  assert.equal(status.tasks[1].status,'running');
});
