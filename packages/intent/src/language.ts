import type { Check, Objects, Scalar } from './schema.js';
import { ensure, IntentError, read } from './validation.js';

export type Reading = { checks: Check[]; preferences: string[] };
type Op = Check['op'];
const pixels = /^(?:x|y|left|right|top|bottom|width|height|gap|padding|margin|fontSize|borderRadius)$/i;
const literal = /^(?:"(?:[^"\\]|\\.)*"|true|false|null|#[a-f0-9]{3,8}|-?\d+(?:\.\d+)?(?:\s*px)?)$/i;

function unsupported(): never {
  throw new IntentError('unsupported_correction',
    'Use a measured change, a quoted value, a named protection, or an explicit preference.');
}

// Conjunctions inside quoted JSON strings are values. Never discard an unmatched clause.
function groups(text: string): string[][] {
  const parts: string[][] = [[]];
  const input = text.trim().replace(/[.!?]$/, '');
  const delimiter = /"(?:[^"\\]|\\.)*"|"|,\s*(?:(?:and|but)\s+)?|;|\s+(and|but|or)\s+/gi;
  let start = 0;
  for (const match of input.matchAll(delimiter)) {
    if (match[0] === '"') unsupported();
    if (match[0].startsWith('"')) continue;
    parts.at(-1)!.push(input.slice(start, match.index).trim());
    if (match[1]?.toLowerCase() !== 'or') parts.push([]);
    start = match.index + match[0].length;
  }
  parts.at(-1)!.push(input.slice(start).trim());
  ensure(parts.length <= 16 && parts.every(p => p.length <= 8 && p.every(Boolean)),
    'unsupported_correction', 'Use up to 16 complete clauses with at most 8 alternatives.');
  return parts;
}

function valueOf(token: string, property: string): Scalar {
  if (!literal.test(token)) unsupported();
  if (token.startsWith('"')) {
    try { return JSON.parse(token) as string; } catch { unsupported(); }
  }
  if (token.startsWith('#')) {
    if (![4, 5, 7, 9].includes(token.length)) unsupported();
    return token;
  }
  const lower = token.toLowerCase();
  if (lower === 'null') return null;
  if (lower === 'true' || lower === 'false') return lower === 'true';
  if (lower.endsWith('px') && !pixels.test(property)) unsupported();
  return Number(lower.replace(/px$/, ''));
}

function reading(...checks: Check[]): Reading {
  return { checks, preferences: [] };
}

export function interpret(text: string, objectId: string, objects: Objects): Reading[] {
  const keys = Object.keys(objects[objectId]!);
  const find = (name: string) => {
    const matches = keys.filter(k => k.toLowerCase() === name.toLowerCase());
    ensure(matches.length === 1, 'missing_evidence', 'Expected one observed property named ' + name + '.');
    const property = matches[0]!;
    const baseline = read(objects, { objectId, property });
    return { objectId, property, baseline };
  };

  function change(name: string, token: string, op: Op = 'eq'): Check {
    const target = find(name);
    const expected = valueOf(token, target.property);
    ensure(target.baseline === null || expected === null || typeof target.baseline === typeof expected,
      'unsupported_correction', 'Use the same value type as the observation.');
    return { ...target, role: 'change', op, expected };
  }

  function delta(name: string, amount: number): Check {
    const target = find(name);
    ensure(typeof target.baseline === 'number' && Number.isSafeInteger(amount) && amount !== 0,
      'unsupported_correction', 'Relative changes need a number and a nonzero integer delta.');
    const expected = target.baseline + amount;
    ensure(Math.abs(expected) <= Number.MAX_SAFE_INTEGER &&
      (!/^(width|height)$/i.test(name) || expected > 0), 'unsupported_correction', 'Invalid target size or value.');
    return { ...target, role: 'change', op: 'eq', expected };
  }

  function clause(raw: string, previous?: Reading): Reading[] {
    const s = raw.replace(/^(?:please\s+)?(?:also\s+)?/i, '');
    if (previous?.checks.length === 1 && literal.test(s)) {
      const first = previous.checks[0]!;
      if (first.role === 'change' && first.op === 'eq') return [reading(change(first.property, s))];
    }
    let m = /^(?:keep|preserve|do not change|don't change) (?:(?:the|its) )?([\w-]+)(?: (?:unchanged|the same|as is))?$/i.exec(s);
    if (m) {
      const target = find(m[1]!);
      return [reading({ ...target, role: 'preserve', op: 'eq', expected: target.baseline })];
    }

    m = /^move (?:it |this )?(up|down|left|right)(?: (?:by )?(\d+)(?:\s*px| pixels?)?)?$/i.exec(s);
    if (m) {
      const axis = /up|down/i.test(m[1]!) ? 'y' : 'x';
      const direction = /up|left/i.test(m[1]!) ? -1 : 1;
      const distances = m[2] ? [Number(m[2])] : [8, 16];
      return distances.map(n => reading(delta(axis, direction * n)));
    }

    m = /^(increase|decrease|reduce) (?:the |its )?([\w-]+) by (\d+)(\s*px| pixels?)?$/i.exec(s);
    if (m) {
      if (m[4] && !pixels.test(m[2]!)) unsupported();
      return [reading(delta(m[2]!, (/^increase$/i.test(m[1]!) ? 1 : -1) * Number(m[3])))];
    }

    m = /^make (?:it|this) (?:(\d+)(?:\s*px| pixels?)? )?(bigger|larger|smaller|wider|narrower|taller|shorter)$/i.exec(s);
    if (m) {
      const kind = m[2]!;
      const direction = /smaller|narrower|shorter/i.test(kind) ? -1 : 1;
      const dimensions = /wider|narrower/i.test(kind) ? ['width'] :
        /taller|shorter/i.test(kind) ? ['height'] : ['width', 'height'];
      const distances = m[1] ? [Number(m[1])] : [8, 16];
      return dimensions.flatMap(name => distances.map(n => reading(delta(name, direction * n))));
    }

    m = /^(?:return|respond with) (?:HTTP )?(?:status (?:code )?)?(\d{3})(?: instead of (\d{3}))?$/i.exec(s);
    if (m) {
      const check = change('status', m[1]!);
      ensure(!m[2] || check.baseline === Number(m[2]), 'stale_evidence', 'The stated old status was not observed.');
      if (Number(m[1]) < 100 || Number(m[1]) > 599) unsupported();
      return [reading(check)];
    }

    m = /^(?:set|change|make) (?:(?:the|its) )?([\w-]+) (?:to |be |is |[=] )?(?:(at least|at most) )?(.+)$/i.exec(s);
    if (m && !/^(it|this)$/i.test(m[1]!) && literal.test(m[3]!)) {
      const bound = m[2]?.toLowerCase();
      return [reading(change(m[1]!, m[3]!, bound === 'at least' ? 'gte' : bound ? 'lte' : 'eq'))];
    }
    if (/^make (?:it|this) (?:(?:look|feel) )?(?:more )?(?:cleaner|clean|modern|polished|calmer|calm|elegant|friendly|friendlier|inviting|balanced|playful|professional|readable|premium|beautiful|warmer|softer|minimal|less cluttered)$/i.test(s)
      || /^preference:\s*\S.+$/i.test(s)) {
      return [{ checks: [], preferences: [s] }];
    }
    unsupported();
  }

  let readings = [reading()];
  for (const group of groups(text)) {
    const alternatives: Reading[] = [];
    for (const part of group) alternatives.push(...clause(part, alternatives.at(-1)));
    ensure(readings.length * alternatives.length <= 8, 'unsupported_correction', 'Resolve one ambiguity at a time.');
    readings = readings.flatMap(a => alternatives.map(b => ({
      checks: [...a.checks, ...b.checks], preferences: [...a.preferences, ...b.preferences],
    })));
  }
  return readings;
}
