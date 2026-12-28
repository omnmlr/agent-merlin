import { briefing, type Briefing } from './briefing.ts';
import type { Event } from '@merlin/protocol';
import { commandMatches, decide } from './agenda.ts';
import {
  check, digest, parseCatalog, parseWorkspace, type Registry, type Suggestion, type UserInput,
} from './boundary.ts';
import { bounded, Inbox } from './inbox.ts';
import { Journal, flag } from './journal.ts';
import { reserve, schedulingPolicy } from './scheduler.ts';
import { parseManagedFacts, recordOrder, type ManagedOrder } from './managed.ts';
import { checkpoint, recap } from './checkpoint.ts';
import { reserveOutput } from './outputs.ts';
import { approvalBasis, compileObserved, replay, type Capture, type Compilation } from './proof.ts';
import { applyReceipt, validateReceipt } from './receipts.ts';
import type { Command, Host, Next, Options, Receipt, State } from './types.ts';
import { block, grade, job, reconcile, refreshDependencies, surface, valueAt } from './workspace.ts';

/** A single authenticated owner/project lane. All await boundaries are outside the journal. */
export class Intelligence {
  #db: Journal;
  #registry: Registry;
  #host: Host;
  #authorize: Options['authorize'];
  #timeout: number;
  #inbox: Inbox;
  #fresh = false;
  #busy = false;
  #closed = false;
  #generation = 0;
  #preflight?: AbortController;

  constructor(options: Options) {
    this.#registry = parseCatalog(options.catalog);
    this.#host = options.host;
    check((!this.#host.actorId || this.#host.actorId === options.actorId) &&
      (!this.#host.projectId || this.#host.projectId === options.projectId), "host_scope_mismatch");
    this.#authorize = options.authorize;
    this.#timeout = options.timeoutMs ?? 10000;
    check(Number.isSafeInteger(this.#timeout) && this.#timeout > 0 && this.#timeout <= 120000, 'invalid_timeout');
    const config = options.scheduling && schedulingPolicy(options.scheduling, this.#registry);
    this.#db = new Journal(options.database, options.projectId, options.actorId, options.now ?? Date.now, config);
    this.#inbox = new Inbox(this.#db, this.#registry, this.#timeout, options.model);
  }

  get #state(): State { return this.#db.current; }
  briefing(): Briefing { return briefing(this.#state, this.#fresh, this.next()); }
  snapshot(): State { return structuredClone(this.#state); }
  cursor(): number { return this.#state.workspace?.cursor ?? 0; }
  hasLookup(): boolean { return !!this.#host.lookup; }
  trace(after = 0) { return this.#db.trace(after); }
  changes(after: number, limit?: number) { return this.#db.changes(after, limit); }
  status() {
    const s = this.#state, view = this.briefing();
    const tasks = s.jobs.filter(j => j.managed).map(j => checkpoint(s, j, !view.refreshRequired));
    return structuredClone({ projectId: s.projectId, projectRevision: view.projectRevision,
      mode: s.schedule?.policy.mode, nextSeq: s.lastUserSeq + 1, taskCursor: this.#db.taskCursor,
      coreCursor: view.cursor, refreshRequired: view.refreshRequired, observedAt: view.observedAt,
      budget: view.budget, next: view.next, agents: view.agents, tasks, unresolved: view.unresolvedRequests,
      outputReservations:s.schedule?.outputs??[], artifacts: view.publications ?? [],
      requirements: view.pins ?? [], pendingDecisions:view.pendingDecisions??[],
      recap: recap(tasks, !view.refreshRequired, view.pendingDecisions??[]) });
  }
  reserveOutput() {
    check(!this.#closed && !this.#busy, 'admission_busy');
    return this.#fresh ? reserveOutput(this.#db) : null;
  }
  takeAlerts() {
    const alerts = structuredClone(this.#state.alerts);
    if (alerts.length) this.#db.write('alerts_read', s => { s.alerts = []; });
    return alerts;
  }

  next(): Next {
    check(!this.#closed, 'closed');
    return this.#fresh ? structuredClone(decide(this.#state, this.#registry)) : { kind: 'blocked', reason: 'refresh_required' };
  }

  async input(input: UserInput): Promise<Next> {
    check(!this.#closed, 'closed');
    const seq = this.#state.lastUserSeq;
    const receiving = this.#inbox.receive(input, this.#fresh && this.#state.frontier === this.#state.workspace?.cursor);
    if (seq !== this.#state.lastUserSeq) this.#preflight?.abort();
    await receiving;
    return this.next();
  }
  order(input: ManagedOrder) {
    check(!this.#closed, 'closed');
    const result = recordOrder(this.#db, this.#registry, input, this.#fresh);
    if (result === 'recorded') this.#preflight?.abort();
    return result;
  }
  notice(event: Event) { this.#inbox.notice(event); }
  offer(offer: Suggestion) {
    check(this.#fresh && this.#state.workspace?.cursor === this.#state.frontier, 'refresh_required');
    this.#inbox.offer(offer);
  }

  async refresh(): Promise<Next> {
    check(!this.#closed, 'closed');
    const generation = ++this.#generation;
    try {
      const raw = await bounded(this.#timeout, new AbortController(), signal => this.#host.read(signal));
      if (generation !== this.#generation) return { kind: 'blocked', reason: 'refresh_superseded' };
      const w = parseWorkspace(raw, this.#state.projectId);
      const grant = this.#state.schedule;
      if (grant && raw.managed) w.managed = parseManagedFacts(raw.managed, w);
      if (grant) check(w.agents.every(a => a.mode === grant.policy.mode &&
        this.#registry.workers.some(worker => worker.workerId === a.workerId)), 'foreign_directory');
      this.#db.write('observed', s => reconcile(s, w));
      this.#fresh = true;
    } catch {
      if (generation === this.#generation && !this.#closed) {
        this.#fresh = false;
        this.#db.write('read_failed', s => flag(s, 'refresh_required'));
      }
    }
    return this.next();
  }

  /** Only the private evidence authority can call this, never a model or a public event stream. */
  compile(capture: Capture): Compilation {
    check(this.#fresh && this.#state.workspace?.cursor === this.#state.frontier, 'refresh_required');
    const result = compileObserved(this.#state, capture);
    if (result.status === 'proposed') {
      const { id } = result.requirement;
      check(!this.#state.intents.some(i => i.id === id && i.status === 'approved'), 'already_approved');
      this.#db.write('intent_proposed', s => {
        if (!s.intents.some(i => i.id === id)) s.intents.push(structuredClone(result.requirement));
        s.proposedAgainst = s.proposedAgainst.filter(v => v.id !== id);
        s.proposedAgainst.push({ id, basis: approvalBasis(s) });
      }, id);
    }
    return result;
  }

  async #verify(next: Extract<Next, { kind: 'verify' }>) {
    const j = job(this.#state, next.jobId)!;
    const seq = this.#state.lastUserSeq;
    const revision = surface(this.#state, j.target?.surfaceId)!.revision;
    const controller = new AbortController();
    this.#preflight = controller;
    const result = await bounded(this.#timeout, controller, signal => replay(this.#state, j, this.#host, signal))
      .catch(() => null);
    if (controller.signal.aborted && this.#state.lastUserSeq !== seq) return;
    const fresh = await this.refresh();
    if (fresh.kind !== 'verify' || fresh.jobId !== j.id || fresh.basis !== next.basis) return;
    this.#db.write('independent_replay', s => {
      const target = job(s, j.id)!;
      if (!result || result.status === 'blocked') {
        grade(s, target, { revision, verdict: 'blocked', details: [result?.code ?? 'verification_unavailable'] });
        return;
      }
      const details = result.checks.filter(c => !c.passed).map(c => c.objectId + '/' + c.property);
      const violated = s.protections.filter(f => valueAt(s, f) !== f.value);
      for (const f of violated) details.push(f.objectId + '/' + f.property);
      grade(s, target, { revision, verdict: violated.length ? 'failed' : result.status, details: [...new Set(details)],
        artifactRevision: result.candidate.artifact.revision,
        measurements: result.checks.map(({ objectId, property, actual, passed }) => ({ objectId, property, actual, passed })),
        actions: result.trace.map(({ actionId, expectedRevision, resultRevision }) =>
          ({ actionId, expectedRevision, resultRevision })),
        ...(result.status === 'needs_review' ? { reviewId: result.reviewId, human: 'pending' } :
          result.reviewEventId ? { reviewEventId: result.reviewEventId, human: result.status === 'passed' ? 'approved' : 'rejected' } : {}),
      });
      refreshDependencies(s);
    }, j.id);
  }

  /** Trigger a new independent run after the host has captured a review or restored an unavailable verifier. */
  recheck(jobId: string) {
    this.#db.write('recheck', s => {
      const target = job(s, jobId);
      check(target?.intentId && target.evidence && ['review', 'blocked'].includes(target.phase), 'no_pending_review');
      target.phase = 'waiting';
      target.reason = 'awaiting_replay';
      delete target.evidence;
    }, jobId);
  }

  async #receipt(c: Command, lookup: boolean): Promise<Receipt> {
    const controller = new AbortController();
    try {
      const raw = await bounded(this.#timeout, controller, signal => lookup ?
        this.#host.lookup!(structuredClone(c), signal) : this.#host.execute(structuredClone(c), signal));
      return validateReceipt(c, raw, this.#state);
    } catch {
      return { status: 'unknown' };
    }
  }

  /** A lookup must be read-only. The original execution path is never used for reconciliation. */
  async reconcileUnknown(requestId?: string): Promise<Next> {
    const unresolved = this.#state.uncertain;
    check(requestId !== undefined || unresolved.length <= 1, 'specify_request');
    const c = requestId === undefined ? unresolved[0] : unresolved.find(item => item.requestId === requestId);
    check(!this.#busy && c && this.#host.lookup, 'no_authoritative_lookup');
    if (this.#state.schedule) this.#db.write('lookup.reserved', s => {
      const g = s.schedule!;
      const attempts = g.readbacks[c.requestId] ?? 0;
      check(attempts < g.policy.maxReadbacks, 'readback_budget');
      g.readbacks[c.requestId] = attempts + 1;
    }, c.requestId);
    this.#busy = true;
    try {
      const result = await this.#receipt(c, true);
      this.#db.write('lookup.' + result.status, s => applyReceipt(s, c, result), c.requestId);
      return await this.refresh();
    } finally {
      this.#busy = false;
    }
  }

  /** One bounded effect per step. Authorize the exact proposed body, then re-read before reserving. */
  async step(): Promise<Next> {
    if (this.#busy) return { kind: 'quiet', reason: 'cycle_in_progress' };
    this.#busy = true;
    try {
      const next = await this.refresh();
      if (next.kind === 'verify') {
        await this.#verify(next);
        return this.next();
      }
      if (next.kind !== 'dispatch') return next;
      const c = next.command, seq = this.#state.lastUserSeq;
      const controller = new AbortController();
      this.#preflight = controller;
      const allowed = this.#authorize && await bounded(this.#timeout, controller, signal => this.#authorize!({
        actorId: this.#state.actorId, command: structuredClone(c), revision: this.#state.workspace!.project.revision,
      }, signal)).catch(() => false);
      if (seq !== this.#state.lastUserSeq) return { kind: 'blocked', reason: 'decision_expired', jobId: c.jobId };
      if (allowed !== true) {
        if (this.#state.schedule) this.#db.write('policy.denied', s => {
          const target = job(s, c.jobId);
          if (c.kind === 'resume') s.resumeSession = null;
          else if (target?.managed) {
            if (c.kind === 'interrupt' || c.kind === 'steer') {
              target.reason = 'control_denied';
              flag(s, 'control_denied', target.id);
            } else block(s, target, 'policy_denied');
          }
        }, c.requestId);
        return { kind: 'blocked', reason: 'policy_denied', jobId: c.jobId };
      }
      const observed = await this.refresh();
      if (seq !== this.#state.lastUserSeq || !commandMatches(observed, c) || !commandMatches(this.next(), c)) {
        return { kind: 'blocked', reason: 'decision_expired', jobId: c.jobId };
      }
      this.#preflight = undefined;
      if (this.#db.seen('dispatch', c.requestId, digest(c))) {
        return { kind: 'blocked', reason: 'already_dispatched', jobId: c.jobId };
      }
      this.#db.write('reserved.' + c.kind, s => {
        reserve(s, c, this.#registry, job(s, c.jobId));
        s.pending = c;
        if (c.kind === 'submit') for (const e of job(s, c.jobId)!.edits) e.delivered = true;
      }, c.requestId, [['dispatch', c.requestId, digest(c)]]);
      const result = await this.#receipt(c, false);
      this.#db.write('receipt.' + result.status, s => applyReceipt(s, c, result), c.requestId);
      return await this.refresh();
    } finally {
      this.#busy = false;
      this.#preflight = undefined;
    }
  }

  async run(limit = 8): Promise<Next> {
    check(Number.isSafeInteger(limit) && limit > 0 && limit <= 64, 'invalid_budget');
    let next: Next;
    do {
      next = await this.step();
    } while (--limit && (next.kind === 'dispatch' || next.kind === 'verify'));
    return next;
  }

  /** A hot stream can keep reporting hints while a host operation awaits I/O. */
  async watch(source: AsyncIterable<Event>, onChange: (next: Next) => void | Promise<void>) {
    let dirty = false;
    let pending: Promise<void> | undefined;
    let failure: { error: unknown } | undefined;
    let previous: string | undefined;
    const wake = async () => {
      try {
        while (dirty && !this.#closed) {
          dirty = false;
          const next = await this.run();
          if (next.kind === 'quiet') { previous = undefined; continue; }
          const key = digest(next);
          if (key !== previous) await onChange(next);
          previous = key;
        }
      } catch (error) {
        failure = { error };
      } finally {
        // Clear in the same continuation as the last dirty check. A later
        // event can now start a new drain even if the stream never closes.
        pending = undefined;
      }
    };
    try {
      for await (const event of source) {
        if (this.#closed || failure) break;
        this.notice(event);
        dirty = true;
        pending ??= wake();
      }
    } finally {
      await pending;
    }
    if (failure) throw failure.error;
  }

  close() {
    check(!this.#busy, 'cycle_in_progress');
    this.#closed = true;
    this.#generation++;
    this.#preflight?.abort();
    this.#inbox.cancel();
    this.#db.close();
  }
}
