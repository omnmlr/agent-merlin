export class CoreError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message); this.name = 'CoreError'; this.status = status; this.code = code; this.details = details;
  }
}
export function fail(status: number, code: string, message: string, details?: Record<string, unknown>): never {
  throw new CoreError(status, code, message, details);
}
