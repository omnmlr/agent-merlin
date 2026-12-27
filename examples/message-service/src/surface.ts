import { handleMessage, MAX_MESSAGE_LENGTH, normalizeMessage } from './message-service.ts';
import { expectedMessage } from './reference.ts';
import { compareObservation, runRegression } from './evaluate.ts';
import type { ActionDescriptor, ActionResult, MessageSurface, MessageSurfaceState } from './types.ts';

const ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;
const MAX_TURNS = 100;
export const MESSAGE_ACTIONS: readonly ActionDescriptor[] = [
  {
    id: 'fixture.send-message',
    label: 'Send synthetic message',
    inputSchema: {
      type: 'object',
      properties: { message: { type: 'string', minLength: 1, maxLength: MAX_MESSAGE_LENGTH } },
      required: ['message'],
      additionalProperties: false,
    },
    mutates: true,
  },
  {
    id: 'fixture.reset',
    label: 'Reset synthetic session',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    mutates: true,
  },
  {
    id: 'fixture.run-regression',
    label: 'Run actual service regression',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    mutates: true,
  },
];

function initialState(): MessageSurfaceState {
  return { mode: 'synthetic_fixture', actualReservation: null, expectedReservation: null, turns: [], report: null };
}

export function makeMessageSurface(projectId: string, surfaceId = 'message-service'): MessageSurface {
  if (!ID_PATTERN.test(projectId) || !ID_PATTERN.test(surfaceId)) throw new Error('Invalid project or surface id');
  return {
    id: surfaceId,
    projectId,
    kind: 'simulator',
    title: 'Studio reservation · synthetic fixture',
    revision: 0,
    state: initialState(),
    actions: MESSAGE_ACTIONS.map(action => structuredClone(action)),
  };
}

function validInput(input: unknown): asserts input is Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(input))) {
    throw new Error('Action input must be a plain object');
  }
}

function checkSurface(surface: MessageSurface): void {
  if (surface.kind !== 'simulator' || surface.state.mode !== 'synthetic_fixture') {
    throw new Error('Not a message-service fixture surface');
  }
}

/**
 * Pure local fixture action dispatcher. Core owns expectedRevision checks,
 * authorization, durable persistence and incrementing the surface revision.
 * This function NEVER increments revision itself or performs I/O.
 */
export function executeMessageAction(
  surface: MessageSurface,
  actionId: string,
  input: Record<string, unknown>,
): ActionResult {
  checkSurface(surface);
  validInput(input);
  const current = surface.state;
  if (actionId === 'fixture.send-message') {
    if (!Object.hasOwn(input, 'message') || Object.keys(input).length !== 1 ||
        typeof input.message !== 'string') {
      throw new Error('Expected exactly one message string');
    }
    const message = input.message;
    normalizeMessage(message); // enforce the actual service limits
    if (current.turns.length >= MAX_TURNS) throw new Error('Reset this synthetic session before adding more turns');
    const actual = handleMessage({ reservation: current.actualReservation }, message);
    const expected = expectedMessage({ reservation: current.expectedReservation }, message);
    const observation = compareObservation(`${surface.id}:${surface.revision}:${current.turns.length + 1}`, message, actual, expected);
    const state: MessageSurfaceState = {
      ...current,
      actualReservation: actual.reservation,
      expectedReservation: expected.reservation,
      turns: [...current.turns, observation],
      report: null,
    };
    return { surface: { ...surface, state }, observation };
  }
  if (actionId === 'fixture.reset' || actionId === 'fixture.run-regression') {
    if (Object.keys(input).length !== 0) throw new Error('This action accepts no parameters');
    if (actionId === 'fixture.reset') return { surface: { ...surface, state: initialState() } };
    const regression = runRegression();
    return { surface: { ...surface, state: { ...current, report: regression } }, regression };
  }
  throw new Error('Unregistered synthetic fixture action');
}
