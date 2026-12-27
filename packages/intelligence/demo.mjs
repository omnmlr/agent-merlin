// Local, executable rehearsal. The fixture is a process protocol simulator.
// A separate operator publishes candidate measurements. The worker cannot grade them.
import assert from 'node:assert/strict';
import { studio, ownerInput } from './test/core-lab.mjs';
import { compileLayout, layoutIsolation } from './test/observatory.mjs';
import { expectedVerdict } from './test/oracle.mjs';
import { ref } from './test/world.mjs';

const lab = await studio({ isolate: layoutIsolation(id => lab.store().getSurface(lab.projectId, id)) });
let engine = lab.engine();
const report = (stage, observed) => console.log(JSON.stringify({ stage, ...observed }));
const current = id => engine.snapshot().jobs.find(j => j.id === id);

function waitForTurn(turnId) {
  const store = lab.store();
  const completed = e => e.type === 'agent.turn.completed' && e.projectId === lab.projectId &&
    e.source === 'agent' && e.payload.turnId === turnId;
  return new Promise((resolve, reject) => {
    const finish = () => { clearTimeout(timer); unsubscribe(); resolve(); };
    const unsubscribe = store.subscribe(e => { if (completed(e)) finish(); });
    const timer = setTimeout(() => { unsubscribe(); reject(new Error('No terminal evidence')); }, 5000);
    if (store.getEvents(lab.projectId, 0).events.some(completed)) finish();
  });
}

try {
  await engine.refresh();
  const say = ownerInput(lab, engine);
  await say('code: hold'); // Synthetic worker's interactive mode
  await engine.run();
  const turn = engine.snapshot().jobs[0].turnId;
  assert.ok(turn);
  await say({ kind: 'voice', utterance: 1, part: 1, text: 'stop', final: false });
  const listening = await engine.run();
  assert.equal(listening.reason, 'listening');
  assert.equal((await lab.trace()).filter(r => r.method === 'turn/interrupt').length, 0);
  report('partial transcript', { syntheticTurn: turn, decision: listening.reason });

  await say({ kind: 'voice', utterance: 1, part: 2, text: 'Correction: retain the outline',
    final: true, confidence: 1 });
  await engine.run();
  await say({ kind: 'protect', ref: ref('width') });
  const intentId = await compileLayout(engine, say);
  await say({ kind: 'work', skill: 'code', task: 'Change the vertical position', relation: 'replace', intentId });
  const jobId = engine.snapshot().goalId;
  await engine.run();
  const second = current(jobId);
  assert.ok(second.turnId);
  await waitForTurn(second.turnId);
  await engine.run();
  const trace = (await lab.trace()).filter(r => r.method?.startsWith('turn/'));
  assert.deepEqual(trace.map(r => r.method), ['turn/start', 'turn/steer', 'turn/interrupt', 'turn/start']);
  assert.equal(trace[1].params.expectedTurnId, turn);
  assert.equal(trace[2].params.turnId, turn);
  assert.equal(current(jobId).phase, 'waiting');
  report('worker completed', { observedCalls: trace.map(r => r.method), goal: current(jobId).phase });

  await say('show reel in timeline');
  await say('Use trim {"frame":71}');
  await engine.run();
  const frame = lab.store().getSurface(lab.projectId, 'reel').state.objects.clip.out;
  assert.equal(frame, 71);
  const before = engine.snapshot();
  assert.equal(current(before.goalId).phase, 'verified');
  engine.close();
  await lab.restart();
  engine = lab.engine();
  assert.equal(engine.next().reason, 'refresh_required');
  await engine.refresh();
  const resumed = engine.snapshot();
  assert.deepEqual(resumed.protections, before.protections);
  assert.deepEqual(resumed.focus, before.focus);
  assert.equal(current(jobId).intentId, intentId);
  report('SQLite and Core restart', { frame, focus: resumed.focus, stillOpen: current(jobId).target,
    protections: resumed.protections });

  for (const values of [{ width: 88, y: 11 }, { width: 88, y: 9 }, { width: 87, y: 9 }]) {
    lab.publish(values);
    await engine.run();
    const { phase, evidence } = current(jobId);
    assert.equal(evidence?.verdict, expectedVerdict({ width: 88 }, { y: 9 }, values));
    report('operator-published synthetic candidate', { values, phase, evidence });
  }
  assert.equal(current(jobId).phase, 'regressed');
  assert.equal(engine.trace().filter(t => t.event === 'independent_replay').length, 3);
} finally {
  engine.close();
  await lab.close();
}
