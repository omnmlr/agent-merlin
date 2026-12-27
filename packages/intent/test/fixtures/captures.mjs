import { attempts, lockers, tideChart } from './scenarios.mjs';

export function event(type, payload, seq, source = 'user') {
  return {
    id: 'e-' + seq, type, source, projectId: 'coast', seq,
    timestamp: new Date(Date.UTC(2026, 5, 4, 10, 0, seq)).toISOString(), payload,
  };
}

export const reserve = {
  id: 'reserve', label: 'Reserve slots', mutates: true,
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['locker', 'slots'],
    properties: { locker: { type: 'string', minLength: 1 }, slots: { type: 'integer', minimum: 1 } },
  },
};

export function captureFor({
  objects, objectId, text, actions = [], trace = [], kind = 'preview', channel = 'text',
}) {
  const project = { id: 'coast', title: 'Harbor', revision: 11 };
  const artifact = { id: 'build', revision: 6, kind: 'bundle', uri: 'fixture://harbor/v6', sha256: 'a'.repeat(64) };
  const initialRevision = 3;
  let revision = initialRevision;
  const steps = trace.map(({ actionId, input }, i) => {
    const request = {
      id: 'step-' + i, actionId, input, expectedRevision: revision, surfaceId: 'deck', projectId: project.id,
    };
    if (actions.find(a => a.id === actionId).mutates) revision++;
    return { request, resultRevision: revision, status: 'completed' };
  });
  const surface = {
    id: 'deck', projectId: project.id, kind, title: 'Inspection', revision,
    state: { objects }, actions, artifact,
  };
  const selection = {
    surfaceId: surface.id, projectId: project.id, surfaceRevision: revision,
    objectId, properties: objects[objectId],
  };
  const observation = event('intent.observed', {
    objectId, projectRevision: project.revision, surfaceId: surface.id, surfaceRevision: revision,
    artifact, objects, setupId: 'harbor-initial', initialRevision, status: 'completed', steps,
  }, 15, 'system');
  const correction = event('intent.corrected', { observationId: observation.id, channel, text }, 16);
  return JSON.parse(JSON.stringify({ project, surface, selection, observation, correction }));
}

export function chartInput(text = 'Move it up by 13px and keep the width') {
  return captureFor({ objects: tideChart('original'), objectId: 'callout', text, channel: 'voice' });
}

export function reservationInput(text = 'Return 409 instead of 500 and keep remaining unchanged') {
  const act = lockers('original');
  const objects = attempts.map(({ actionId, input }) => act(actionId, input)).at(-1);
  return captureFor({ objects, objectId: 'receipt', text, actions: [reserve], trace: attempts, kind: 'simulator' });
}
