import { lockers, tideChart } from './scenarios.mjs';
import { reserve } from './captures.mjs';

export function nextBuild() {
  return {
    projectId: 'coast', surfaceId: 'deck', projectRevision: 18, initialRevision: 21,
    artifact: { id: 'build', revision: 8, kind: 'bundle', uri: 'fixture://harbor/v8', sha256: 'b'.repeat(64) },
  };
}

// Each adapter implements only the public driver. It cannot see compiler internals or assertions.
export function driverFor(kind, version, transform = () => {}) {
  let frame;
  let act;
  const requests = [];
  return {
    requests,
    reset(setupId, pin) {
      if (setupId !== 'harbor-initial') throw new Error('Unregistered setup');
      act = lockers(version);
      frame = {
        id: pin.surfaceId, projectId: pin.projectId, kind, revision: pin.initialRevision,
        title: 'Independent fixture', artifact: pin.artifact,
        state: { objects: kind === 'preview' ? tideChart(version) : {} },
        actions: kind === 'preview' ? [] : [structuredClone(reserve)],
      };
    },
    observe() {
      const observed = structuredClone(frame);
      transform(observed, requests);
      return observed;
    },
    act(request) {
      if (request.expectedRevision !== frame.revision) throw new Error('Stale action');
      requests.push(request);
      frame.state.objects = act(request.actionId, request.input);
      return { status: 'completed', requestId: request.id, resultRevision: ++frame.revision };
    },
  };
}
