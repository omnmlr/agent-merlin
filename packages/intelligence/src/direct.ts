import { assertSelectionRevision, parseId, parseJsonRecord, validateActionRequest } from '@merlin/protocol';
import { check, digest, proposal, type Direction, type Fact, type Proposal, type Registry } from './boundary.ts';
import { approve } from './proof.ts';
import { flag } from './journal.ts';
import type { Job, ModelContext, State } from './types.ts';
import { agent, anchor, conflicts, contextKey, currentTarget, job, matchesArtifact, name, sameField, surface, valueAt } from './workspace.ts';

export function ask(s: State, text: string, choices: Proposal[] = []) {
  const basis = contextKey(s);
  s.question = { id: digest([basis, text, choices, s.lastUserSeq]), text, choices, basis };
}

function goal(s: State, id?: string) {
  const current = job(s, id ?? s.goalId);
  check(current, 'missing_commitment');
  return current;
}

function stop(s: State, j: Job, why: 'replace' | 'stop') {
  if (s.pending?.jobId === j.id || s.uncertain.some(c => c.kind !== 'resume' && c.jobId === j.id)) {
    j.stoppingFor = why;
    if (j.phase === 'running') j.phase = 'stopping';
    return;
  }
  if (j.phase === 'running' || j.phase === 'stopping') {
    j.phase = 'stopping';
    j.stoppingFor = why;
    if (j.reason?.startsWith('control_')) {
      delete j.reason;
      j.attempt++;
    }
  } else if (!['verified', 'regressed'].includes(j.phase)) {
    j.phase = why === 'replace' ? 'superseded' : 'cancelled';
  }
}

function enqueue(s: State, r: Registry, id: string, p: Exclude<Proposal, {kind:'show'}>) {
  const previous = p.kind === 'work' && p.relation !== 'new' ? goal(s, p.jobId) : undefined;
  let targetId = p.surfaceId;
  let toolBinding: string | undefined;
  const route = p.kind === 'work' ? r.routes.find(path => path.skill === p.skill) : undefined;
  if (route && p.kind === 'work') {
    const matches = s.workspace!.surfaces.filter(v => v.kind === route.kind);
    if (targetId) check(matches.some(v => v.id === targetId), 'incompatible_surface');
    else {
      const focused = matches.find(v => v.id === s.focus?.surfaceId);
      if (!focused && (!matches.length || matches.length > 1 || s.selection)) {
        const question = matches.length ? 'Which ' + route.kind + ' surface should receive this task?'
          : 'This task needs a ' + route.kind + ' surface. Which one should be connected?';
        return ask(s, question, matches.map(v => ({ ...p, surfaceId: v.id })));
      }
      targetId = (focused ?? matches[0]!).id;
    }
  }
  let expected = p.expect ?? [];
  if (p.kind === 'use') {
    const bindings = r.tools.filter(t => t.capability === p.capability && (!targetId || t.surfaceId === targetId));
    const focused = bindings.find(t => t.surfaceId === s.focus?.surfaceId);
    if (bindings.length > 1 && !focused) {
      ask(s, 'Which surface should receive ' + p.capability + '?', bindings.map(t => ({ ...p, surfaceId: t.surfaceId })));
      return;
    }
    const binding = focused ?? bindings[0];
    if (binding) {
      targetId = binding.surfaceId;
      const current = surface(s, targetId);
      if (current?.actions.some(a => a.id === binding.actionId)) {
        validateActionRequest(current, { projectId: s.projectId, surfaceId: current.id,
          id, actionId: binding.actionId, expectedRevision: current.revision, input: p.input });
        toolBinding = digest(binding);
        const mapped = binding.writes.map(w => {
          const value = p.input[w.input];
          check(value !== undefined && (value === null || typeof value !== 'object'), 'missing_write_mapping');
          return { surfaceId: current.id, objectId: w.objectId, property: w.property, value };
        });
        expected = [...expected, ...mapped];
      }
    }
  }
  const target = anchor(s, targetId, p.objectId);
  const after = [...new Set([...(p.after ?? []), ...(p.kind === 'work' && p.relation === 'after' ? [previous!.id] : [])])];
  check(after.every(dep => job(s, dep) && dep !== id), 'unknown_dependency');
  check(expected.every(f => f.surfaceId === target?.surfaceId), 'postcondition_scope');
  if (p.kind === 'work' && p.intentId) {
    const req = s.intents.find(q => q.id === p.intentId && q.status === 'approved');
    const scope = parseJsonRecord(req?.spec.scope);
    check(req && target && scope.surfaceId === target.surfaceId &&
      scope.objectId === target.objectId &&
      matchesArtifact(scope.artifact, surface(s, target.surfaceId)?.artifact), 'unapproved_or_foreign_intent');
    check(!expected.length, 'use_one_verification_contract');
  }
  const problems = conflicts(s, expected, previous && p.kind === 'work' && p.relation !== 'after' ? previous.id : undefined);
  if (problems.length) {
    ask(s, 'Resolve ' + problems.join(', ') + ' before changing this requirement. Which target or value should change?');
    flag(s, 'conflicting_direction', id);
    return;
  }
  if (p.kind === 'work' && previous && p.relation === 'edit') {
    if (previous.request.kind !== 'work' || previous.request.skill !== p.skill ||
      !['queued', 'running'].includes(previous.phase) ||
      previous.target?.surfaceId !== target?.surfaceId || previous.target?.objectId !== target?.objectId ||
      (previous.target && !currentTarget(s, previous)) || previous.intentId !== p.intentId || after.length) {
      ask(s, 'The active task and current target differ. Start separate work on this target?',
        [{ ...p, relation: 'new' }]);
      return;
    }
    previous.edits.push({ id, text: p.task, delivered: false });
    previous.expected = [...previous.expected.filter(f => !expected.some(v => sameField(f, v))), ...expected];
    s.goalId = previous.id;
    return;
  }

  check(!job(s, id), 'duplicate_job');
  const next: Job = {
    id, order: s.lastUserSeq, request: p, target, after, phase: 'queued', edits: [], attempt: 0, expected,
  };
  if (route && target) {
    s.focus = { surfaceId: target.surfaceId, mode: route.mode };
    if (s.selection?.surfaceId !== target.surfaceId) s.selection = null;
  }
  if (toolBinding) next.toolBinding = toolBinding;
  const sourceArtifact = surface(s, target?.surfaceId)?.artifact;
  if (sourceArtifact) next.sourceArtifact = sourceArtifact;
  if (target?.objectId && s.selection?.surfaceId === target.surfaceId && s.selection.objectId === target.objectId) {
    next.selection = s.selection;
  }
  if (p.kind === 'work' && p.intentId) next.intentId = p.intentId;
  if (previous && p.kind === 'work' && p.relation === 'replace') {
    const withdrawn = new Set([previous.id]);
    for (const child of s.jobs) {
      if (!child.after.some(dep => withdrawn.has(dep)) &&
        !(child.managed?.predecessor && withdrawn.has(child.managed.predecessor.jobId))) continue;
      withdrawn.add(child.id);
      if (child.phase === 'queued') stop(s, child, 'replace');
    }
    check(!after.some(dep => withdrawn.has(dep)), 'contradictory_dependency');
    stop(s, previous, 'replace');
    next.replaces = previous.id;
  }
  s.jobs.push(next);
  s.goalId = id;
}

export function direct(s: State, r: Registry, id: string, p: Direction) {
  const question = s.question;
  if (p.kind !== 'status') s.question = null;
  switch (p.kind) {
    case 'choose': {
      check(question?.id === p.questionId && question.basis === contextKey(s), 'stale_answer');
      const choice = question.choices[p.choice];
      check(choice, 'missing_choice');
      direct(s, r, id, choice);
      break;
    }
    case 'status': break;
    case 'select': {
      const selected = p.selection;
      const current = surface(s, selected.surfaceId);
      check(current, 'missing_surface');
      assertSelectionRevision(current, selected);
      const manifest = current.state.selectableObjects;
      const objects = parseJsonRecord(manifest ?? current.state.objects);
      check(Object.hasOwn(objects, selected.objectId), 'missing_object');
      const observed = parseJsonRecord(objects[selected.objectId]);
      check(Object.entries(selected.properties).every(([k, v]) =>
        Object.hasOwn(observed, k) && digest(observed[k]) === digest(v)) &&
        (manifest === undefined || digest(observed) === digest(selected.properties)), 'unverified_selection');
      s.focus = { surfaceId: selected.surfaceId, mode: 'inspect' };
      s.selection = selected;
      break;
    }
    case 'show': {
      const current = surface(s, p.surfaceId);
      check(current, 'missing_surface');
      check(p.mode !== 'timeline' || current.kind === 'media' || current.kind === 'activity', 'unsupported_view');
      s.focus = { surfaceId: current.id, mode: p.mode };
      if (s.selection?.surfaceId !== current.id) s.selection = null;
      break;
    }
    case 'protect': {
      const value = valueAt(s, p.ref);
      check(value !== undefined, 'missing_observation');
      const fact: Fact = { ...p.ref, value };
      check(!conflicts(s, [fact]).length, 'protection_conflict');
      if (!s.protections.some(f => sameField(f, fact))) s.protections.push(fact);
      break;
    }
    case 'stop': {
      if (p.jobId) stop(s, goal(s, p.jobId), 'stop');
      else {
        s.paused = true;
        s.resumeSession = null;
        for (const j of s.jobs) if (['running', 'queued', 'stopping', 'unknown'].includes(j.phase)) stop(s, j, 'stop');
      }
      break;
    }
    case 'resume':
      if (p.sessionId) {
        const worker = agent(s, p.sessionId);
        check(worker && worker.connection !== 'attached', 'session_not_detached');
      }
      s.resumeSession = p.sessionId ?? null;
      s.paused = false;
      break;
    case 'rebind': {
      const j = goal(s, p.jobId);
      const current = surface(s, p.surfaceId);
      check(!s.pending && !s.uncertain.length && j.phase === 'queued' && j.request.kind === 'work' &&
        j.target?.surfaceId === p.surfaceId && !j.intentId && current?.revision === p.revision &&
        j.target.revision < p.revision, 'unsafe_rebind');
      if (j.target.objectId) {
        const objects = parseJsonRecord(current.state.selectableObjects ?? current.state.objects);
        check(Object.hasOwn(objects, j.target.objectId), 'missing_object');
        if (j.selection) {
          check(s.selection?.surfaceId === current.id && s.selection.objectId === j.target.objectId,
            'reselect_required');
          j.selection = s.selection;
        }
      }
      check(!conflicts(s, j.expected, j.id).length, 'conflicting_direction');
      if (j.sourceArtifact) check(matchesArtifact(j.sourceArtifact, current.artifact), 'unsafe_rebind');
      if (current.artifact) j.sourceArtifact = current.artifact;
      j.target.revision = p.revision;
      j.attempt++;
      break;
    }
    case 'retry': {
      const j = goal(s, p.jobId);
      check(!s.uncertain.length && !s.pending && ['failed', 'blocked'].includes(j.phase) &&
        !j.evidence && !j.acknowledgedRevision, 'unsafe_retry');
      if (j.target) check(currentTarget(s, j), 'restate_stale_target');
      check(!conflicts(s, j.expected, j.id).length, 'conflicting_direction');
      j.phase = 'queued';
      delete j.reason;
      delete j.sessionId; delete j.threadId; delete j.turnId;
      j.attempt++;
      break;
    }
    case 'approve-intent': {
      const req = s.intents.find(i => i.id === p.intentId && i.status === 'proposed');
      check(req && req.spec.planHash === p.planHash, 'mismatched_approval');
      const scope = parseJsonRecord(req.spec.scope);
      const current = surface(s, parseId(scope.surfaceId));
      check(s.workspace?.project.revision === scope.projectRevision && current &&
        current.revision === scope.surfaceRevision && current.artifact &&
        digest(current.artifact) === digest(scope.artifact), 'stale_intent');
      approve(s, req);
      break;
    }
    case 'use':
    case 'work':
      if (s.paused) return ask(s, 'Work is paused. Resume before issuing a new instruction.');
      enqueue(s, r, id, p);
      break;
    default: throw new Error('uninterpreted_input');
  }
}

/** The model can only see the control plane. No artifact text, URIs, labels, logs or tool results. */
export function modelContext(s: State, r: Registry, text: string): ModelContext {
  const current = job(s, s.goalId);
  return {
    text, focus: anchor(s), goal: current?.request.kind === 'work' ? { id: current.id, task: current.request.task } : null,
    jobs: s.jobs.slice(-32).map(j => ({ id: j.id, phase: j.phase,
      skill: j.request.kind === 'work' ? j.request.skill : j.request.capability })),
    surfaces: (s.workspace?.surfaces ?? []).map(v => ({ id: v.id, kind: v.kind, revision: v.revision })),
    workers: r.workers.flatMap(w => w.skills.map(skill => ({
      skill, busy: !!s.workspace?.agents.find(a => a.workerId === w.workerId)?.activeTurnId,
    }))),
    tools: r.tools.map(t => ({ capability: t.capability, surfaceId: t.surfaceId })),
    protectedFields: s.protections.map(name),
  };
}

/** Local, fully matched speech/text forms. An incomplete phrase is never a prefix command. */
export function interpret(s: State, r: Registry, raw: string): Direction | undefined {
  const text = raw.trim().replace(/^(?:please\s+)/i, '').replace(/[.!]$/, '');
  if (/^(?:stop|cancel|pause)(?: all(?: work)?)?$/i.test(text)) return { kind: 'stop' };
  if (/^(status|what is running|what's running)\??$/i.test(text)) return { kind: 'status' };
  if (/(?:\b(?:and|or|but|maybe|unless|if|until|then|actually|instead of|with|without|to|the)|[,?:.…-])$/i.test(text)) return;
  const show = /^(?:show|switch to|open) ([\w.:-]+)(?: in (compare|edit|timeline|inspect))?$/i.exec(text);
  if (show && surface(s, show[1])) return proposal.parse({ kind: 'show', surfaceId: show[1], mode: show[2]?.toLowerCase() ?? 'inspect' });
  const use = /^use ([\w.:-]+)(?: (\{.*\}))?$/i.exec(text);
  if (use) {
    try { return proposal.parse({ kind: 'use', capability: use[1], input: JSON.parse(use[2] ?? '{}') }); }
    catch { return; }
  }
  const current = job(s, s.goalId);
  if (/\b(?:or|maybe|perhaps|possibly|either|unsure|not sure|unless|what if|might|could you)\b|[?…]/i.test(text)) return;
  const redirect = /^(instead|change direction|actually|correction|after that|then)[,:]?\s+(.+)$/i.exec(text);
  let task = redirect?.[2] ?? text;
  const prefix = redirect?.[1]?.toLowerCase();
  const relation = !prefix ? 'new' : ['instead', 'change direction'].includes(prefix) ? 'replace'
    : ['then', 'after that'].includes(prefix) ? 'after' : 'edit';
  if (redirect && !current) return;
  const named = /^([\w.-]+):\s+(.+)$/.exec(task);
  const skills = new Set(r.workers.flatMap(w => w.skills));
  const verb = task.split(/\s+/, 1)[0]!.toLowerCase();
  const inferred = new Set([...skills].filter(skill => skill.toLowerCase() === verb));
  if (task.length > verb.length) for (const path of r.routes) {
    if (path.verbs.includes(verb)) inferred.add(path.skill);
  }
  if (!named && inferred.size > 1) return;
  let skill = named?.[1] ?? [...inferred][0];
  if (named) task = named[2]!;
  if (!skill && redirect && current?.request.kind === 'work') skill = current.request.skill;
  if (!skill || !skills.has(skill) || task.trim().length < 2 || task.toLowerCase() === skill.toLowerCase()) return;
  if (prefix === 'actually' && /\b(?:instead|abandon|scrap|forget|stop|replace)\b/i.test(task)) return;
  return proposal.parse({ kind: 'work', skill, relation, task });
}
