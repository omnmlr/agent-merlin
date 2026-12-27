import { executeMessageAction, makeMessageSurface, MESSAGE_ACTIONS } from '@merlin/demo-message-service';
import type { MessageSurface } from '@merlin/demo-message-service';
import { parseJsonRecord, parseSurface } from '@merlin/protocol';
import { fail } from './errors.ts';
import type { RegisteredAction, Surface } from './types.ts';

const reservation = (value: unknown): boolean => value === null || value === 'camera' || value === 'lighting';

export function makeMessageFixture(projectId: string, surfaceId = 'message-service'): Surface {
  const sample = makeMessageSurface(projectId, surfaceId);
  return parseSurface({ ...sample, state: { ...sample.state, fixture: true } });
}

export function isMessageFixtureAction(id: string): boolean {
  return MESSAGE_ACTIONS.some(action => action.id === id);
}

export const messageFixtureActions: ReadonlyMap<string, RegisteredAction> = new Map(
  MESSAGE_ACTIONS.map(action => [action.id, {
    mutates: true,
    handle: (input, surface) => {
      const checked = parseSurface(surface);
      if (checked.kind !== 'simulator' || checked.state.fixture !== true ||
          checked.state.mode !== 'synthetic_fixture' ||
          !reservation(checked.state.actualReservation) || !reservation(checked.state.expectedReservation) ||
          !Array.isArray(checked.state.turns) || checked.state.turns.length > 100) {
        fail(400, 'invalid_fixture', 'Message-service fixture state is invalid');
      }
      // Only the trusted bootstrap creates this synthetic surface; arbitrary external
      // fixture registration cannot publish the message action IDs. Core is the
      // owner of state and revision; the shared service supplies the actual reducer.
      try {
        const outcome = executeMessageAction(checked as unknown as MessageSurface, action.id, input);
        return {
          state: parseJsonRecord({ ...outcome.surface.state, fixture: true }),
          result: parseJsonRecord({
            mode: 'synthetic_fixture',
            ...(outcome.observation === undefined ? {} : { observation: outcome.observation }),
            ...(outcome.regression === undefined ? {} : { regression: outcome.regression }),
          }),
        };
      } catch {
        fail(400, 'invalid_fixture', 'Message-service fixture rejected the action');
      }
    },
  } satisfies RegisteredAction])
);
