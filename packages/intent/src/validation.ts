import { createHash } from 'node:crypto';
import type { z } from 'zod';
import type { Objects, Scalar, Target } from './schema.js';

export type ErrorCode =
  | 'invalid_input' | 'scope_mismatch' | 'stale_evidence' | 'missing_evidence'
  | 'interrupted' | 'invalid_trace' | 'unsupported_correction' | 'invalid_choice'
  | 'conflict' | 'invalid_plan' | 'not_approved' | 'invalid_review' | 'execution_error';

export class IntentError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export function ensure(condition: unknown, code: ErrorCode, message: string): asserts condition {
  if (!condition) throw new IntentError(code, message);
}

export function parse<T extends z.ZodType>(
  schema: T, input: unknown, label: string, code: ErrorCode = 'invalid_input',
): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const path = result.error.issues[0]?.path.join('.');
    throw new IntentError(code, 'Invalid ' + label + (path ? ' at ' + path : '') + '.');
  }
  return result.data;
}

// Reject lossy wire values before cloning, comparing, or fingerprinting a decision.
export function canonical(value: unknown): string {
  let budget = 30000;
  function normalize(v: unknown, depth: number): unknown {
    ensure(--budget >= 0 && depth <= 24, 'invalid_input', 'JSON exceeds the size or depth limit.');
    if (v === null || typeof v === 'boolean' || typeof v === 'string' ||
        (typeof v === 'number' && Number.isFinite(v))) return v;
    ensure(typeof v === 'object', 'invalid_input', 'Expected JSON data.');
    const keys = Object.keys(v);
    if (Array.isArray(v)) {
      ensure(keys.length === v.length && v.length <= budget, 'invalid_input', 'Invalid JSON array.');
      return v.map(child => normalize(child, depth + 1));
    }
    const proto = Object.getPrototypeOf(v);
    ensure(proto === Object.prototype || proto === null, 'invalid_input', 'Expected plain JSON objects.');
    return Object.fromEntries(keys.sort().map(k => {
      const descriptor = Object.getOwnPropertyDescriptor(v, k);
      ensure(descriptor && 'value' in descriptor && !['__proto__', 'constructor', 'prototype'].includes(k),
        'invalid_input', 'Invalid JSON property.');
      return [k, normalize(descriptor.value, depth + 1)];
    }));
  }
  return JSON.stringify(normalize(value, 0));
}

export function hash(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

export function equal(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

export function read(objects: Objects, target: Target): Scalar {
  const fields = objects[target.objectId];
  ensure(Object.hasOwn(objects, target.objectId) && fields && Object.hasOwn(fields, target.property),
    'missing_evidence', 'Missing observation for ' + target.objectId + '.' + target.property + '.');
  return fields[target.property]!;
}
