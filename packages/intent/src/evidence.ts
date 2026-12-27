import { z } from 'zod';
import {
  answer, capture, correction, fields, objects, observation, plainText, scalar,
  type ActionDescriptor, type CompileInput, type Event, type Step, type Surface,
} from './schema.js';
import { canonical, ensure, equal, parse, read } from './validation.js';

// Only data-only, flat action schemas are supported in this version. Fail closed on
// unknown constraints instead of interpreting a subset of a more restrictive schema.
const fieldSchema = z.strictObject({
  type: z.enum(['string', 'number', 'integer', 'boolean', 'null']),
  enum: z.array(scalar).min(1).optional(),
  minimum: z.number().optional(), maximum: z.number().optional(),
  minLength: z.int().nonnegative().optional(), maxLength: z.int().nonnegative().optional(),
  description: plainText.optional(), title: plainText.optional(),
});
const actionSchema = z.strictObject({
  type: z.literal('object').optional(), properties: z.record(z.string(), fieldSchema).optional(),
  required: z.array(z.string()).optional(), additionalProperties: z.literal(false).optional(),
  description: plainText.optional(), title: plainText.optional(),
});

export function validateStep(step: Step): void {
  const schema = parse(actionSchema, step.inputSchema, 'registered action schema', 'invalid_trace');
  const props = schema.properties ?? {};
  for (const name of schema.required ?? []) {
    ensure(Object.hasOwn(step.input, name), 'invalid_trace', 'Missing required action input.');
  }
  for (const [name, value] of Object.entries(step.input)) {
    const field = props[name];
    ensure(Object.hasOwn(props, name) && field, 'invalid_trace', 'Unregistered action input.');
    const kind = value === null ? 'null' : typeof value;
    ensure((kind === field.type || (field.type === 'integer' && Number.isSafeInteger(value))) &&
      (!field.enum || field.enum.includes(value)), 'invalid_trace', 'Action input type or enum mismatch.');
    if (typeof value === 'number') {
      ensure(value >= (field.minimum ?? -Infinity) && value <= (field.maximum ?? Infinity),
        'invalid_trace', 'Action input out of range.');
    }
    if (typeof value === 'string') {
      const length = [...value].length;
      ensure(length >= (field.minLength ?? 0) && length <= (field.maxLength ?? Infinity),
        'invalid_trace', 'Action input length out of range.');
    }
  }
}

export function registered(actions: ActionDescriptor[], actionId: string): ActionDescriptor {
  const matches = actions.filter(a => a.id === actionId);
  ensure(matches.length === 1, 'invalid_trace', 'Expected one registered action for ' + actionId + '.');
  return matches[0]!;
}

export function checkRevision(before: number, after: number, mutates: boolean): void {
  ensure(mutates ? after > before : after === before, 'invalid_trace',
    'Action revisions disagree with the registered mutation policy.');
}

export function requireTrace(kind: Surface['kind'], count: number): void {
  ensure(count > 0 || (kind !== 'simulator' && kind !== 'tool'), 'missing_evidence',
    'A simulator or tool needs an observed action.');
}

type Stamp = Pick<Event, 'timestamp' | 'seq'>;

export function follows(previous: Stamp, event: Stamp): boolean {
  const a = Date.parse(previous.timestamp);
  const b = Date.parse(event.timestamp);
  return previous.seq === undefined && event.seq === undefined
    ? b > a : previous.seq !== undefined && event.seq !== undefined && event.seq > previous.seq && b >= a;
}

function checkEvents(projectId: string, events: Event[]): void {
  ensure(new Set(events.map(e => e.id)).size === events.length, 'invalid_input', 'Duplicate evidence IDs.');
  for (const [i, event] of events.entries()) {
    ensure(event.projectId === projectId, 'scope_mismatch', 'Event belongs to another project.');
    const previous = events[i - 1];
    if (previous) {
      ensure(follows(previous, event), 'stale_evidence', 'Evidence is unordered or has inconsistent sequence numbers.');
    }
  }
}

export function validateCapture(input: CompileInput) {
  // One bounded JSON snapshot prevents later caller mutation of the plan.
  const data = parse(capture, JSON.parse(canonical(input)), 'capture');
  const { project, surface, selection, observation: seen, correction: said, answer: reply } = data;
  checkEvents(project.id, reply ? [seen, said, reply] : [seen, said]);
  ensure(seen.source === 'system' && seen.type === 'intent.observed' &&
    said.source === 'user' && said.type === 'intent.corrected', 'invalid_input',
    'Expected a system observation followed by a user correction.');
  const observed = parse(observation, seen.payload, 'observation');
  const feedback = parse(correction, said.payload, 'correction');
  ensure(observed.status === 'completed', 'interrupted', 'Observation did not complete.');
  ensure(feedback.observationId === seen.id && selection.projectId === project.id &&
    surface.projectId === project.id && selection.surfaceId === surface.id &&
    observed.surfaceId === surface.id && selection.objectId === observed.objectId,
    'scope_mismatch', 'Correction, observation and selection must refer to the same target.');
  ensure(surface.artifact, 'missing_evidence', 'An artifact reference is required.');
  ensure(project.revision === observed.projectRevision && surface.revision === observed.surfaceRevision &&
    surface.revision === selection.surfaceRevision && equal(surface.artifact, observed.artifact),
    'stale_evidence', 'Refresh the project, artifact, surface and selection together.');

  const snapshot = parse(objects, surface.state.objects, 'surface objects', 'missing_evidence');
  ensure(equal(snapshot, observed.objects), 'stale_evidence', 'The observed objects differ from the surface.');
  const properties = parse(fields, selection.properties, 'selection properties');
  ensure(Object.keys(properties).length > 0, 'missing_evidence', 'An empty selection cannot ground a correction.');
  for (const [property, value] of Object.entries(properties)) {
    ensure(read(snapshot, { objectId: selection.objectId, property }) === value,
      'stale_evidence', 'A selected property changed.');
  }

  requireTrace(surface.kind, observed.steps.length);
  let revision = observed.initialRevision;
  const ids = new Set<string>();
  const steps = observed.steps.map(({ request, status, resultRevision }): Step => {
    ensure(status === 'completed', 'interrupted', 'An observed action did not complete.');
    ensure(request.projectId === project.id && request.surfaceId === surface.id, 'scope_mismatch',
      'Observed action is out of scope.');
    ensure(!ids.has(request.id) && request.expectedRevision === revision, 'invalid_trace',
      'Action request is duplicated or out of order.');
    ids.add(request.id);
    const { id: actionId, mutates, inputSchema } = registered(surface.actions, request.actionId);
    const step = { actionId, input: parse(fields, request.input, 'action input', 'invalid_trace'), mutates, inputSchema };
    validateStep(step);
    checkRevision(revision, resultRevision, mutates);
    revision = resultRevision;
    return step;
  });
  ensure(surface.revision === revision, 'invalid_trace', 'Trace does not end on the observed revision.');

  let choiceId: string | undefined;
  if (reply) {
    ensure(reply.source === 'user' && reply.type === 'intent.answered', 'invalid_choice', 'Expected a user answer.');
    const payload = parse(answer, reply.payload, 'answer', 'invalid_choice');
    ensure(payload.correctionId === said.id, 'invalid_choice', 'Answer is for a different correction.');
    choiceId = payload.choiceId;
  }
  return {
    data, snapshot, feedback, choiceId,
    scope: {
      surfaceId: surface.id, kind: surface.kind, objectId: selection.objectId,
      projectRevision: project.revision, surfaceRevision: surface.revision, artifact: surface.artifact,
    },
    replay: { setupId: observed.setupId, initialRevision: observed.initialRevision, steps },
  };
}
