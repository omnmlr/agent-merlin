import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { closeSync, constants, lstatSync, openSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { z } from 'zod';
import { parseJson } from '@merlin/protocol';
import { check, digest, id, parseCatalog, type Catalog, type Registry } from './boundary.ts';
import type { Command, Job, State } from './types.ts';
import type { OutputReservation } from './outputs.ts';

/** Bounds belong to one explicit grant. Reopening its journal never renews them. */
const policy = z.strictObject({
  scope: id,
  mode: z.enum(['fixture', 'live']),
  maxTasks: z.int().min(1).max(64),
  maxConcurrent: z.int().min(1).max(8),
  maxTurns: z.int().min(1).max(128),
  maxInstructions: z.int().min(1).max(256),
  maxInputBytes: z.int().min(1).max(1_048_576),
  maxDurationMs: z.int().min(1000).max(86_400_000),
  maxReadbacks: z.int().min(0).max(8),
  maxResumes: z.int().min(0).max(32),
  // Reserve a worst-case allowance before each inference-bearing command.
  // Only an external connector enforcing this ceiling can cap actual spending.
  unitsPerInstruction: z.int().min(0).max(1_000_000),
  maxProviderUnits: z.int().min(0).max(100_000_000),
});
export type SchedulingPolicy = z.infer<typeof policy>;
export interface Schedule {
  grantId: string;
  policy: SchedulingPolicy;
  binding: string;
  generation: number;
  startedAt: number;
  expiresAt: number;
  turns: number;
  instructions: number;
  inputBytes: number;
  reservedUnits: number;
  resumes: number;
  readbacks: Record<string, number>;
  outputs?: OutputReservation[];
}
export interface SchedulerLease {
  grantId: string;
  generation: number;
  binding: string;
  expiresAt: number;
}
export interface DispatchFence extends SchedulerLease {
  workerId: string;
  resource: string;
}

export function schedulingPolicy(raw: SchedulingPolicy, registry: Registry) {
  const p = policy.parse(parseJson(raw));
  check(p.maxConcurrent <= p.maxTasks && p.maxTurns <= p.maxInstructions, 'invalid_budgets');
  check(p.mode === 'fixture' ? !p.maxProviderUnits && !p.unitsPerInstruction :
    p.unitsPerInstruction > 0 && p.unitsPerInstruction <= p.maxProviderUnits, 'invalid_provider_budget');
  check(registry.workers.length > 0 && registry.workers.length <= 16 &&
    registry.workers.every(w => w.resource) && !registry.tools.length, 'managed_resources_required');
  return { policy: p, binding: digest({ policy: p, registry }) };
}

/** Pure preflight shared by the operator and the actual journal. */
export function inspectSchedule(raw: SchedulingPolicy, catalog: Catalog) {
  return schedulingPolicy(raw,parseCatalog(catalog));
}

function privateFile(path: string) {
  try {
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    closeSync(fd);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const file = lstatSync(path);
  check(file.isFile() && file.nlink === 1 && !(file.mode & 0o077) &&
    file.uid === process.getuid?.(), 'private_journal_required');
}

/** A local OS-released lock, never a PID, timeout or clock-based takeover. */
export function acquireWriter(database: string): DatabaseSync {
  const root = dirname(database);
  check(isAbsolute(database) && realpathSync(root) === root, 'private_journal_required');
  const directory = lstatSync(root);
  check(directory.isDirectory() && !(directory.mode & 0o077) &&
    directory.uid === process.getuid?.(), 'private_journal_required');
  privateFile(database);
  const lock = database + '.writer';
  privateFile(lock);
  const db = new DatabaseSync(lock);
  try {
    db.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE;');
    return db;
  } catch {
    db.close();
    throw Error('scheduler_writer_locked');
  }
}

export function takeGeneration(s: State, config: ReturnType<typeof schedulingPolicy>) {
  const old = s.schedule;
  check(!old || old.binding === config.binding && digest(old.policy) === digest(config.policy),
    'scheduler_binding_changed');
  check(Number.isSafeInteger(s.changedAt + config.policy.maxDurationMs) && s.changedAt >= 0, 'invalid_clock');
  s.schedule = old ?? {
    ...config, grantId: randomUUID(), generation: 0, startedAt: s.changedAt, expiresAt: s.changedAt + config.policy.maxDurationMs,
    turns: 0, instructions: 0, inputBytes: 0, reservedUnits: 0, resumes: 0, readbacks: {},
  };
  check(Number.isSafeInteger(++s.schedule.generation), 'generation_exhausted');
}

export function fenceFor(s: State, registry: Registry, workerId: string): DispatchFence | undefined {
  const grant = s.schedule;
  if (!grant) return;
  const worker = registry.workers.find(w => w.workerId === workerId);
  check(worker?.resource, 'unregistered_worker');
  return { grantId: grant.grantId, generation: grant.generation, binding: grant.binding, expiresAt: grant.expiresAt,
    workerId, resource: worker.resource };
}

/** A detached or unconfirmed writer still occupies its resource and concurrency slot. */
export function occupied(s: State, registry: Registry) {
  const workers = new Set<string>();
  const resources = new Set<string>();
  function claim(workerId: string) {
    workers.add(workerId);
    const worker = registry.workers.find(w => w.workerId === workerId);
    if (worker?.resource) resources.add(worker.resource);
  }
  for (const a of s.workspace?.agents ?? []) {
    if (a.activeTurnId || a.queue.length || ['starting', 'uncertain', 'disconnected'].includes(a.phase)) claim(a.workerId);
  }
  for (const j of s.jobs) {
    if (j.assignment && ['running', 'stopping', 'unknown'].includes(j.phase)) claim(j.assignment.workerId);
    if (j.assignment && j.managed?.output === 'preview' && j.reason === 'awaiting_publication') {
      resources.add(j.assignment.resource);
    }
  }
  for (const c of s.uncertain) if (c.fence) claim(c.fence.workerId);
  return { workers, resources };
}

export function budgetIssue(s: State, c: Command): string | undefined {
  const g = s.schedule;
  if (!g || c.kind === 'interrupt') return;
  if (c.kind === 'resume') return g.resumes >= g.policy.maxResumes ? 'resume_budget' : undefined;
  if (c.kind === 'action') return 'managed_only';
  return instructionIssue(s,c.kind==='steer',c.kind==='open'?'':c.prompt);
}

export function instructionIssue(s: State, steer:boolean, prompt:string): string | undefined {
  const g=s.schedule;
  if (!g) return;
  if (s.changedAt >= g.expiresAt) return 'grant_expired';
  if (!steer && g.turns >= g.policy.maxTurns) return 'turn_budget';
  if (g.instructions >= g.policy.maxInstructions ||
    g.reservedUnits + g.policy.unitsPerInstruction > g.policy.maxProviderUnits) return 'instruction_budget';
  if (g.inputBytes + Buffer.byteLength(prompt) > g.policy.maxInputBytes) return 'input_budget';
}

export function reserve(s: State, c: Command, registry: Registry, j?: Job) {
  const g = s.schedule;
  if (!g) return;
  const workerId = c.kind === 'open' ? c.workerId : c.kind !== 'action' ?
    s.workspace?.agents.find(a => a.sessionId === c.sessionId)?.workerId : undefined;
  check(workerId && c.fence && digest(c.fence) === digest(fenceFor(s, registry, workerId)), 'stale_fence');
  const issue = budgetIssue(s, c);
  check(!issue, issue ?? 'budget');
  if (c.kind === 'resume') { g.resumes++; return; }
  check(j && c.kind !== 'action', 'managed_only');
  if (c.kind === 'open' || c.kind === 'submit') {
    const busy = occupied(s, registry);
    check(!busy.resources.has(c.fence.resource) && busy.workers.size < g.policy.maxConcurrent, 'resource_busy');
    j.assignment = { workerId, resource: c.fence.resource };
  }
  if (c.kind === 'submit' || c.kind === 'steer') {
    if (c.kind === 'submit') g.turns++;
    g.instructions++;
    g.inputBytes += Buffer.byteLength(c.prompt);
    g.reservedUnits += g.policy.unitsPerInstruction;
  }
}
