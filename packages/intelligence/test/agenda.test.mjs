import assert from 'node:assert/strict';
import test from 'node:test';
import { Journal } from '../src/journal.ts';
import { parseInput, parseCatalog, parseWorkspace } from '../src/boundary.ts';
import { direct, interpret, modelContext } from '../src/direct.ts';
import { decide } from '../src/agenda.ts';
import { reconcile, recordSuggestion } from '../src/workspace.ts';
import { workspace, selected, ref, fact, input, catalog, worker } from './world.mjs';

function setup(t, config = catalog) {
  const db = new Journal(':memory:', 'studio', 'director', Date.now);
  t.after(() => db.close());
  const view = workspace(), reg = parseCatalog(config);
  const sync = () => db.write('sync', s => reconcile(s, parseWorkspace(view, 'studio')));
  sync();
  let seq = 0;
  function send(body) {
    const msg = parseInput(input(++seq, body));
    db.write('direction', s => { s.lastUserSeq = seq; direct(s, reg, msg.id, msg.body); });
    return decide(db.current, reg);
  }
  return { db, view, reg, sync, send, next: () => decide(db.current, reg) };
}

test('routing changes with the availability of capable workers', t => {
  const { send, view, sync, next } = setup(t);
  const work = { kind: 'work', skill: 'code', task: 'Fix the toolbar' };
  assert.equal(send(work).command.sessionId, 's-frontend');
  view.agents[0] = worker('frontend', 'running');
  sync();
  assert.equal(next().reason, 'queued_for_specialist');
  const decision = send({ kind: 'work', skill: 'film', task: 'Check the cut' });
  assert.equal(decision.command.sessionId, 's-cut');
  view.agents = [];
  sync();
  assert.equal(next().command.kind, 'open');
});

test('a missing tool yields an inert schema; registered tools require exact inputs and revision', t => {
  const unknown = setup(t).send({ kind: 'use', capability: 'grade', input: { exposure: 3 } });
  assert.equal(unknown.kind, 'tool-proposal');
  assert.deepEqual(unknown.inputSchema.properties.exposure, { type: 'number' });
  const { send, view, sync, next } = setup(t);
  assert.throws(() => send({ kind: 'use', capability: 'trim', input: { frame: 6 } }));
  assert.throws(() => send({ kind: 'use', capability: 'trim', input: { frame: 72, other: 1 } }));
  const trim = send({ kind: 'use', capability: 'trim', input: { frame: 72 } });
  assert.equal(trim.command.request.actionId, 'clip.trim');
  assert.equal(trim.command.request.expectedRevision, 0);
  view.surfaces[1].revision++;
  sync();
  assert.equal(next().reason, 'stale_target');
});

test('multiple matching surfaces require a choice unless focus disambiguates', t => {
  const { send, view, sync } = setup(t, { workers: [], tools: [...catalog.tools, { ...catalog.tools[0], surfaceId: 'other' }] });
  view.surfaces.push({ ...structuredClone(view.surfaces[1]), id: 'other' });
  sync();
  const r = send({ kind: 'use', capability: 'trim', input: { frame: 89 } });
  assert.equal(r.kind, 'ask');
  assert.deepEqual(r.question.choices.map(c => c.surfaceId), ['reel', 'other']);
  const run = send({ kind: 'choose', questionId: r.question.id, choice: 1 });
  assert.equal(run.command.request.surfaceId, 'other');
});

test('selection and guards stay grounded; arbitrary strings never enter the planner or worker prompt', t => {
  const { send, db, reg, view, sync } = setup(t);
  send({ kind: 'select', selection: selected });
  send({ kind: 'protect', ref: ref('width') });
  const next = send({ kind: 'work', skill: 'code', task: 'Move the chip', expect: [fact('y', 9)] });
  assert.match(next.command.prompt, /editor\/chip\/width/);
  assert.doesNotMatch(next.command.prompt, /UNTRUSTED/);
  assert.doesNotMatch(JSON.stringify(modelContext(db.current, reg, 'test')), /UNTRUSTED/);
  const conflict = send({ kind: 'work', skill: 'design', task: 'Resize', expect: [fact('width', 80)] });
  assert.match(conflict.question.text, /protected:editor\/chip\/width/);
  view.surfaces[0].revision++;
  sync();
  assert.equal(db.current.selection, null);
  assert.equal(db.current.question, null);
  assert.throws(() => send({ kind: 'select', selection: selected }));
});

test('cross-agent proposals remain attributable and cannot mutate targets', t => {
  const { send, db, view, sync } = setup(t);
  send({ kind: 'protect', ref: ref('width') });
  view.agents = [worker('frontend', 'running'), worker('cut', 'running')];
  sync();
  const offer = (id, a, width) => db.write('offer', s => recordSuggestion(s, {
    id, projectId: 'studio', sessionId: a.sessionId, threadId: a.threadId, turnId: 'turn1',
    surfaceRevision: 2, changes: [fact('width', width)],
  }));
  offer('one', view.agents[0], 88);
  offer('two', view.agents[1], 80);
  assert.deepEqual(db.current.proposals[1].conflicts, ['protected:editor/chip/width', 'proposal:one']);
  assert.equal(db.current.workspace.surfaces[0].state.objects.chip.width, 88);
  assert.equal(db.current.jobs.length, 0);
});

test('bounded local interpretation distinguishes intent and refuses unfinished phrases', t => {
  const { db, reg, send } = setup(t);
  const parse = text => interpret(db.current, reg, text);
  assert.equal(parse('code: fix the button').relation, 'new');
  send(parse('code: fix the button'));
  assert.equal(parse('Correction: slightly higher').relation, 'edit');
  assert.equal(parse('Instead, film: review the cut').relation, 'replace');
  assert.equal(parse('After that, run checks').relation, 'after');
  assert.equal(parse('switch to reel in timeline').mode, 'timeline');
  assert.equal(parse('stop!').kind, 'stop');
  for (const phrase of ['code: do this or', 'actually, scrap this instead', 'stop maybe', 'stop the music?']) {
    assert.equal(parse(phrase), undefined);
  }
});

test('registered verbs route to capabilities and surface modes without guessing between multiple candidates', t => {
  const config = { ...catalog, routes: [
    { skill: 'film', kind: 'media', mode: 'timeline', verbs: ['recut', 'grade'] },
    { skill: 'design', kind: 'preview', mode: 'compare', verbs: ['redesign', 'grade'] },
  ] };
  const { db, reg, send, view, sync } = setup(t, config);
  const parse = text => interpret(db.current, reg, text);
  assert.equal(parse('Grade the sequence'), undefined);
  assert.equal(parse('recut'), undefined);
  send({ kind: 'select', selection: selected });
  const ask = send(parse('Please recut the ending'));
  assert.equal(ask.kind, 'ask');
  assert.deepEqual(ask.question.choices.map(p => p.surfaceId), ['reel']);
  const chosen = send({ kind: 'choose', questionId: ask.question.id, choice: 0 });
  assert.equal(chosen.command.sessionId, 's-cut');
  assert.deepEqual(db.current.focus, { surfaceId: 'reel', mode: 'timeline' });
  assert.equal(db.current.selection, null);
  assert.throws(() => send({ ...parse('redesign the clip'), surfaceId: 'reel' }), /incompatible_surface/);
  view.surfaces.push({ ...structuredClone(view.surfaces[0]), id: 'storyboard' });
  sync();
  const compare = send(parse('redesign the title'));
  assert.deepEqual(compare.question.choices.map(p => p.surfaceId), ['editor', 'storyboard']);
});
