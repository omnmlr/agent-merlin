import type { Equipment, MessageHandler, MessageResult, MessageState } from './types.ts';

export const MAX_MESSAGE_LENGTH = 160;
export const HELP = 'Commands: RESERVE CAMERA, RESERVE LIGHTING, STATUS, CANCEL, HELP.';
export const NONE_RESERVED = 'No equipment reserved.';

function validateReservation(value: unknown): asserts value is Equipment | null {
  if (value !== null && value !== 'camera' && value !== 'lighting') {
    throw new Error('Invalid reservation state');
  }
}

export function normalizeMessage(message: string): string {
  if (typeof message !== 'string' || message.trim().length === 0 || message.length > MAX_MESSAGE_LENGTH) {
    throw new Error(`Message must be between 1 and ${MAX_MESSAGE_LENGTH} characters`);
  }
  return message.trim().replace(/\s+/gu, ' ').toUpperCase();
}

/**
 * The actual synthetic reservation service. This is deliberately independent
 * of UI code, reference contract, tests, and any provider or agent.
 *
 * Known baseline defect: CANCEL reports success but retains the reservation.
 * Do not fix this in the baseline fixture; the regression is the task.
 */
export const handleMessage: MessageHandler = (state, message) => {
  validateReservation(state.reservation);
  const command = normalizeMessage(message);
  const reservation = state.reservation;
  const result = (reply: string, next: Equipment | null = reservation): MessageResult => ({
    reservation: next, reply,
  });

  if (command === 'HELP') return result(HELP);
  if (command === 'STATUS') return result(reservation === null ? NONE_RESERVED : `Reserved: ${reservation}.`);
  if (command === 'CANCEL') {
    if (reservation === null) return result('No reservation to cancel.');
    // DELIBERATE BASELINE BUG: success response does not clear the state.
    return result('Reservation cancelled.');
  }
  if (command === 'RESERVE CAMERA' || command === 'RESERVE LIGHTING') {
    const equipment: Equipment = command === 'RESERVE CAMERA' ? 'camera' : 'lighting';
    if (reservation === equipment) return result(`${equipment} already reserved.`);
    if (reservation !== null) return result(`Cannot reserve ${equipment}: ${reservation} already reserved.`);
    return result(`${equipment} reserved.`, equipment);
  }
  return result('Unknown command. Type HELP.');
};

export function freshState(): MessageState {
  return { reservation: null };
}
