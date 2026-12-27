import type { MessageResult, MessageState, Scenario } from './types.ts';

/**
 * Independently specified desired behavior. Used ONLY for expected results
 * and never used as the reservation backend. The scenarios pin explicit
 * expected outcomes so tests cannot silently redefine success.
 */
export function expectedMessage(state: Readonly<MessageState>, input: string): MessageResult {
  const command = input.trim().split(/\s+/u).join(' ').toUpperCase();
  const current = state.reservation;
  switch (command) {
    case 'STATUS':
      return { reservation: current, reply: current ? 'Reserved: ' + current + '.' : 'No equipment reserved.' };
    case 'HELP':
      return { reservation: current, reply: 'Commands: RESERVE CAMERA, RESERVE LIGHTING, STATUS, CANCEL, HELP.' };
    case 'CANCEL':
      return { reservation: null, reply: current ? 'Reservation cancelled.' : 'No reservation to cancel.' };
    case 'RESERVE CAMERA':
    case 'RESERVE LIGHTING': {
      const desired = command === 'RESERVE CAMERA' ? 'camera' : 'lighting';
      if (current === null) return { reservation: desired, reply: desired + ' reserved.' };
      return { reservation: current, reply: desired === current ? desired + ' already reserved.' :
        'Cannot reserve ' + desired + ': ' + current + ' already reserved.' };
    }
    default:
      return { reservation: current, reply: 'Unknown command. Type HELP.' };
  }
}

export const SCENARIOS: readonly Scenario[] = [
  {
    id: 'reservation-status',
    title: 'Reservation and status agree',
    steps: [
      { message: 'STATUS', expected: { reservation: null, reply: 'No equipment reserved.' } },
      { message: 'RESERVE CAMERA', expected: { reservation: 'camera', reply: 'camera reserved.' } },
      { message: 'STATUS', expected: { reservation: 'camera', reply: 'Reserved: camera.' } },
    ],
  },
  {
    id: 'cancel-releases',
    title: 'Cancellation really releases reserved equipment',
    steps: [
      { message: 'RESERVE CAMERA', expected: { reservation: 'camera', reply: 'camera reserved.' } },
      { message: 'CANCEL', expected: { reservation: null, reply: 'Reservation cancelled.' } },
      { message: 'STATUS', expected: { reservation: null, reply: 'No equipment reserved.' } },
      { message: 'RESERVE LIGHTING', expected: { reservation: 'lighting', reply: 'lighting reserved.' } },
    ],
  },
  {
    id: 'preserve-exclusive-reservation',
    title: 'Do not replace an existing reservation silently',
    steps: [
      { message: 'RESERVE LIGHTING', expected: { reservation: 'lighting', reply: 'lighting reserved.' } },
      { message: 'RESERVE CAMERA', expected: { reservation: 'lighting', reply: 'Cannot reserve camera: lighting already reserved.' } },
      { message: 'RESERVE LIGHTING', expected: { reservation: 'lighting', reply: 'lighting already reserved.' } },
      { message: 'STATUS', expected: { reservation: 'lighting', reply: 'Reserved: lighting.' } },
    ],
  },
  {
    id: 'empty-cancel',
    title: 'Empty cancellation is safe',
    steps: [
      { message: 'CANCEL', expected: { reservation: null, reply: 'No reservation to cancel.' } },
      { message: 'STATUS', expected: { reservation: null, reply: 'No equipment reserved.' } },
    ],
  },
  {
    id: 'unknown-and-help',
    title: 'Help and unknown messages do not mutate reservations',
    steps: [
      { message: '  reserve   camera ', expected: { reservation: 'camera', reply: 'camera reserved.' } },
      { message: 'FLY', expected: { reservation: 'camera', reply: 'Unknown command. Type HELP.' } },
      { message: 'HELP', expected: { reservation: 'camera', reply: 'Commands: RESERVE CAMERA, RESERVE LIGHTING, STATUS, CANCEL, HELP.' } },
    ],
  },
] as const;
