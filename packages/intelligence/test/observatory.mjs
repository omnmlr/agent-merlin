import { selected } from './world.mjs';

// Synthetic evidence authority for a projected layout. No expected value enters the driver.
export function layoutCapture(snapshot, text, n = 100) {
  const { workspace, selection } = snapshot;
  const s = workspace.surfaces.find(v => v.id === selection.surfaceId);
  const observation = event(s.projectId, n, 'intent.observed', {
    projectRevision: workspace.project.revision, surfaceRevision: s.revision, surfaceId: s.id,
    artifact: s.artifact, objectId: selection.objectId, objects: s.state.objects, setupId: 'layout',
    initialRevision: s.revision, steps: [], status: 'completed',
  });
  return { observation, correction: event(s.projectId, n + 1, 'intent.corrected',
    { observationId: observation.id, text, channel: 'text' }) };
}

export function event(projectId, seq, type, payload) {
  return { id: 'e-' + seq, seq, projectId, timestamp: new Date(Date.UTC(2026, 6, 12, 8, 0, seq)).toISOString(),
    type, source: type === 'intent.observed' ? 'system' : 'user', payload: structuredClone(payload) };
}

export function layoutIsolation(readFresh, review) {
  return ({ surfaceId, revision }) => {
    const measured = structuredClone(readFresh(surfaceId));
    if (measured.revision !== revision) throw new Error('changed since capture');
    let ready = false;
    return {
      initialRevision: revision,
      driver: {
        reset(setup) {
          if (setup !== 'layout') throw new Error('unknown reset');
          ready = true;
        },
        observe() {
          if (!ready) throw new Error('uninitialized');
          return structuredClone(measured);
        },
      },
      ...(review ? { review: review() } : {}),
    };
  };
}

export async function compileLayout(engine, send, text = 'Set y to 9 and keep width') {
  const s = engine.snapshot().workspace.surfaces.find(v => v.id === 'editor');
  await send({ kind: 'select', selection: { ...selected, surfaceRevision: s.revision, projectId: s.projectId } });
  const proposal = engine.compile(layoutCapture(engine.snapshot(), text));
  if (proposal.status !== 'proposed') throw new Error(JSON.stringify(proposal));
  const { id, spec } = proposal.requirement;
  await send({ kind: 'approve-intent', intentId: id, planHash: spec.planHash });
  return id;
}
