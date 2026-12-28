import { parseEvent, parseJson, type Event } from '@merlin/protocol';
import { check, digest } from './boundary.ts';
import { Intelligence } from './engine.ts';
import { bounded } from './inbox.ts';
import type { ManagedOrder } from './managed.ts';
import type { SchedulingPolicy } from './scheduler.ts';
import type { Command, Options } from './types.ts';

export interface CoordinatorOptions extends Omit<Options, 'scheduling' | 'model'> {
  scheduling: SchedulingPolicy;
  /** Only committed, scoped Core notifications. A returning stream may duplicate earlier messages. */
  subscribe: (notice: (event: Event) => void) => () => void;
  /** Internal wakeup only. A consumer must reserve before it attempts local output. */
  onOutputReady?: () => void;
}
export type ManagedStatus = ReturnType<Intelligence['status']>;

/**
 * One bounded admission at a time, concurrent worker execution. No retained
 * browser connection or bearer token. State changes go through Intelligence.
 */
export class Coordinator {
  #engine: Intelligence;
  #project: string;
  #subscribe: CoordinatorOptions['subscribe'];
  #onOutputReady?: () => void;
  #unsubscribe?: () => void;
  #deadline?: NodeJS.Timeout;
  #clock: () => number;
  #tail = Promise.resolve();
  #started = false;
  #closing = false;
  #closed?: Promise<void>;
  #scheduled = false;
  #queued = 0;
  #hint?: Event;
  #dirty = false;
  #faulted = false;

  constructor(options: CoordinatorOptions) {
    this.#subscribe = options.subscribe;
    this.#onOutputReady = options.onOutputReady;
    this.#project = options.projectId;
    this.#clock = options.now ?? Date.now;
    this.#engine = new Intelligence(options);
  }

  #serialize<T>(run: () => Promise<T>): Promise<T> {
    check(!this.#closing && this.#started && !this.#faulted, 'coordinator_unavailable');
    check(this.#queued < 16, 'coordinator_backpressure');
    this.#queued++;
    const next = this.#tail.then(async () => {
      check(!this.#closing && !this.#faulted, 'coordinator_unavailable');
      return run();
    }).finally(() => {
      this.#queued--;
      if (this.#dirty) this.#wake();
    });
    this.#tail = next.then(() => {}, () => {});
    return next;
  }

  lease() {
    const {grantId, binding, generation, expiresAt} = this.#engine.snapshot().schedule!;
    return {grantId, binding, generation, expiresAt};
  }

  async start() {
    check(!this.#started && !this.#closing, 'already_started');
    this.#started = true;
    this.#unsubscribe = this.#subscribe(e => this.#notice(e));
    const state = this.#engine.snapshot(), grant = state.schedule!;
    const delay = grant.expiresAt - this.#clock();
    if (delay > 0) {
      this.#deadline = setTimeout(() => this.#wake(), delay);
      this.#deadline.unref();
    }
    await this.#serialize(async () => {
      await this.#engine.refresh();
      // A single read-only pass per restart. Absent or exhausted evidence
      // stays uncertain. Never call execute on an unresolved command.
      if (!this.#engine.briefing().refreshRequired) {
        for (const original of state.uncertain) {
          if (this.#closing || (grant.readbacks[original.requestId] ?? 0) >= grant.policy.maxReadbacks) continue;
          if (this.#engine.hasLookup()) await this.#engine.reconcileUnknown(original.requestId);
        }
      }
    });
    this.#wake();
  }

  #notice(raw: Event) {
    if (this.#closing || this.#faulted || raw.projectId !== this.#project) return;
    try {
      // Coalesce only wakeups. The next canonical read covers the whole prefix.
      const event = parseEvent(raw);
      if (!event.seq || event.seq <= (this.#hint?.seq ?? this.#engine.cursor())) return;
      this.#hint = event;
      this.#wake();
    } catch { /* a malformed hint has no authority */ }
  }

  #wake() {
    if (this.#closing || this.#faulted) return;
    this.#dirty = true;
    if (this.#scheduled || this.#queued >= 16) return;
    this.#scheduled = true;
    void this.#serialize(async () => {
      this.#dirty = false;
      const hint = this.#hint;
      this.#hint = undefined;
      if (hint) this.#engine.notice(hint);
      const next = await this.#engine.step();
      if (next.kind === 'dispatch' || next.kind === 'verify' ||
        (next.kind==='blocked' && next.reason==='policy_denied' && this.#engine.next().kind==='dispatch')) this.#dirty = true;
      if (!this.#dirty && !this.#closing) this.#onOutputReady?.();
    }).catch(() => {
      if (!this.#closing) this.#faulted = true;
    }).finally(() => {
      this.#scheduled = false;
      if (this.#dirty) this.#wake();
    });
  }

  /** Trusted host fence. Check again in the adapter immediately before the effect. */
  current(c: Command): boolean {
    if (this.#closing || this.#faulted || !c.fence || c.projectId !== this.#project) return false;
    const {pending, schedule} = this.#engine.snapshot();
    return !!pending && !!schedule && c.fence.grantId === schedule.grantId && c.fence.generation === schedule.generation &&
      c.fence.binding === schedule.binding && digest(pending) === digest(c) &&
      (c.kind === 'interrupt' || c.kind === 'resume' || this.#clock() < schedule.expiresAt);
  }

  /** A worker's one-use command review is still subject to the original
   * task grant. A turn supplied by a worker cannot establish task ownership. */
  reviewable(source: {requestId:string;sessionId:string;threadId:string;turnId:string;
    approvalId:string;projectRevision:number}) {
    if (!this.#started || this.#closing || this.#faulted || this.#engine.briefing().refreshRequired) return false;
    const s=this.#engine.snapshot();
    const j=s.jobs.find(job=>job.managed?.admissionId===source.requestId);
    const agent=s.workspace?.agents.find(a=>a.sessionId===source.sessionId);
    return !!s.schedule && this.#clock()<s.schedule.expiresAt &&
      !!j && j.phase==='running' && !j.stoppingFor && !j.controlIssue && !j.interruptRequested &&
      j.managed?.revision===source.projectRevision && j.sessionId===source.sessionId &&
      j.threadId===source.threadId && j.turnId===source.turnId && j.assignment?.workerId===agent?.workerId &&
      agent?.connection==='attached' && agent.phase==='running' && agent.threadId===source.threadId &&
      agent.activeTurnId===source.turnId && agent.reviewIds?.includes(source.approvalId)===true &&
      s.pending?.jobId!==j.id && !s.uncertain.some(c=>c.jobId===j.id);
  }

  /** Synchronous pre-publication fence inside Core's existing quiescent
   * capture callback. There is no await between this and the pin commit. */
  publishable(source: {jobId:string;requestId:string;workerId:string;sessionId:string;
    threadId:string;turnId:string;projectRevision:number}) {
    if (this.#closing || !this.#started || this.#faulted) return false;
    const state=this.#engine.snapshot(), job=state.jobs.find(j=>j.id===source.jobId);
    return !!job && !!state.schedule && this.#clock()<state.schedule.expiresAt &&
      job.phase==='waiting' && job.reason==='awaiting_publication' && job.managed?.output==='preview' &&
      job.managed.terminal==='completed' && job.managed.revision===source.projectRevision &&
      job.managed.admissionId===source.requestId && job.assignment?.workerId===source.workerId &&
      job.sessionId===source.sessionId && job.threadId===source.threadId && job.turnId===source.turnId &&
      !job.stoppingFor && !state.uncertain.some(c=>c.jobId===job.id);
  }

  async order(input: ManagedOrder, currentOwner: () => Promise<boolean>) {
    const copy = parseJson(input) as unknown as ManagedOrder;
    return this.#serialize(async () => {
      await this.#engine.refresh();
      check(await bounded(5000, new AbortController(), currentOwner) === true, 'owner_required');
      const delivery = this.#engine.order(copy);
      this.#wake();
      return {delivery, status: this.#engine.status()};
    });
  }

  async reconcile(requestId: string, currentOwner: () => Promise<boolean>) {
    return this.#serialize(async () => {
      check(await bounded(5000, new AbortController(), currentOwner) === true, 'owner_required');
      await this.#engine.reconcileUnknown(requestId);
      this.#wake();
      return this.#engine.status();
    });
  }

  /** A status read refreshes authoritative facts. It never submits a command. */
  async status() {
    return this.#serialize(async () => {
      await this.#engine.refresh();
      return this.#engine.status();
    });
  }

  async reserveOutput() {
    return this.#serialize(async () => {
      check(this.#onOutputReady, 'output_disabled');
      await this.#engine.refresh();
      return this.#engine.reserveOutput();
    });
  }

  changes(after: number, limit?: number) {
    check(!this.#closing && this.#started && !this.#faulted, 'coordinator_unavailable');
    return this.#engine.changes(after, limit);
  }

  /** Explicit recovery wake for a host that has re-established its event source. */
  wake() {
    check(!this.#closing && this.#started && !this.#faulted, 'coordinator_unavailable');
    this.#wake();
  }

  async settled() {
    // For orderly shutdown and qualification only. Remote turns may still run.
    do { await this.#tail; } while (this.#scheduled || this.#queued);
    check(!this.#faulted, 'coordinator_unavailable');
  }

  close() {
    if (this.#closed) return this.#closed;
    this.#closing = true;
    clearTimeout(this.#deadline);
    try { this.#unsubscribe?.(); }
    finally { this.#closed = this.#tail.finally(() => this.#engine.close()); }
    return this.#closed;
  }
}
