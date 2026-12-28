import { DatabaseSync } from 'node:sqlite';
import { parseId } from '@merlin/protocol';
import { check } from './boundary.ts';
import type { State } from './types.ts';
import { acquireWriter, takeGeneration, type schedulingPolicy } from './scheduler.ts';
import { checkpoint, type TaskChange } from './checkpoint.ts';

export interface Trace {
  revision: number;
  at: number;
  event: string;
  correlation: string | null;
}

function empty(projectId: string, actorId: string): State {
  return {
    version: 1, projectId, actorId, workspace: null, lastUserSeq: 0, frontier: 0,
    focus: null, selection: null, goalId: null, jobs: [], protections: [], proposals: [], intents: [], proposedAgainst: [],
    question: null, speech: null, pending: null, uncertain: [], resumeSession: null, paused: false,
    changedAt: 0, planning: null, alerts: [],
  };
}

export function flag(s: State, code: string, jobId?: string) {
  if (!s.alerts.some(a => a.code === code && a.jobId === jobId)) {
    s.alerts.push({ code, at: s.changedAt, ...(jobId ? { jobId } : {}) });
    s.alerts = s.alerts.slice(-64);
  }
}

/** One private file per project and owner. No async work inside transactions. */
export class Journal {
  #db: DatabaseSync;
  #revision = 0;
  #state: State;
  #clock: () => number;
  #lease?: DatabaseSync;

  constructor(path: string, projectId: string, actorId: string, clock: () => number,
    config?: ReturnType<typeof schedulingPolicy>) {
    this.#clock = clock;
    this.#state = empty(parseId(projectId), parseId(actorId));
    if (config) this.#lease = acquireWriter(path);
    try { this.#db = new DatabaseSync(path); }
    catch (error) { this.#lease?.close(); throw error; }
    try {
      this.#db.exec(`
        PRAGMA busy_timeout=2000;
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS intelligence (
          singleton INTEGER PRIMARY KEY CHECK (singleton=1), revision INTEGER NOT NULL, body TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS transitions (
          revision INTEGER PRIMARY KEY, at INTEGER NOT NULL, event TEXT NOT NULL, correlation TEXT
        );
        CREATE TABLE IF NOT EXISTS seen (
          channel TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY(channel, key)
        );
        CREATE TABLE IF NOT EXISTS task_changes (
          seq INTEGER PRIMARY KEY, revision INTEGER NOT NULL REFERENCES transitions(revision),
          core_cursor INTEGER NOT NULL, task TEXT NOT NULL
        );
      `);
      this.#db.prepare('INSERT OR IGNORE INTO intelligence VALUES(1,0,?)').run(JSON.stringify(this.#state));
      const row = this.#db.prepare('SELECT revision,body FROM intelligence WHERE singleton=1').get()!;
      this.#revision = Number(row.revision);
      this.#state = JSON.parse(String(row.body)) as State;
      this.#state.proposedAgainst ??= [];
      const unresolved = this.#state.uncertain;
      if (!Array.isArray(unresolved)) this.#state.uncertain = unresolved ? [unresolved] : [];
      check(this.#state.version === 1 && this.#state.projectId === projectId && this.#state.actorId === actorId,
        'incompatible_journal');
      check(config ? this.#state.schedule || !this.#revision : !this.#state.schedule, 'incompatible_scheduler');
      if (config) this.write('scheduler.acquired', s => takeGeneration(s, config));
      if (this.#state.pending || this.#state.planning || this.#state.speech?.closed === false) {
        this.write('recovered', s => {
          if (s.pending) {
            const c = s.pending;
            s.uncertain.push(c);
            s.pending = null;
            const job = s.jobs.find(j => j.id === c.jobId);
            if (job && c.kind !== 'resume') job.phase = 'unknown';
            flag(s, 'unknown_admission', c.jobId);
          }
          if (s.planning) {
            s.planning = null;
            s.paused = true;
            flag(s, 'interrupted_interpretation');
          }
          if (s.speech && !s.speech.closed) {
            s.paused = true;
            s.speech.closed = true;
            flag(s, 'interrupted_speech');
          }
        });
      }
    } catch (error) {
      this.#db.close();
      this.#lease?.close();
      throw error;
    }
  }

  get current(): Readonly<State> { return this.#state; }
  get revision(): number { return this.#revision; }
  get taskCursor(): number {
    return Number(this.#db.prepare('SELECT coalesce(max(seq),0) n FROM task_changes').get()!.n);
  }
  changes(after: number, limit = 32) {
    const latest = this.taskCursor;
    check(Number.isSafeInteger(after) && after >= 0 && after <= latest &&
      Number.isSafeInteger(limit) && limit >= 1 && limit <= 64, 'invalid_task_cursor');
    const rows = this.#db.prepare(`SELECT c.*,t.at,t.event,t.correlation FROM task_changes c
      JOIN transitions t ON t.revision=c.revision WHERE c.seq>? ORDER BY c.seq LIMIT ?`).all(after, limit);
    const changes: TaskChange[] = rows.map((row,i) => {
      check(row.seq === after + i + 1, 'task_history_gap');
      return { seq: Number(row.seq), projectId: this.#state.projectId, at: Number(row.at),
        revision: Number(row.revision), coreCursor: Number(row.core_cursor), cause: String(row.event),
        correlation: row.correlation === null ? null : String(row.correlation),
        task: JSON.parse(String(row.task)) };
    });
    check(changes.length === Math.min(limit, latest - after), 'task_history_gap');
    return { changes, latest, hasMore: after + changes.length < latest };
  }
  close() {
    try { this.#db.close(); } finally { this.#lease?.close(); }
  }

  seen(channel: string, key: string, fingerprint: string): boolean {
    const row = this.#db.prepare('SELECT fingerprint FROM seen WHERE channel=? AND key=?').get(channel, key);
    check(!row || row.fingerprint === fingerprint, 'conflicting_delivery');
    return !!row;
  }

  trace(after = 0): Trace[] {
    return this.#db.prepare('SELECT * FROM transitions WHERE revision>? ORDER BY revision LIMIT 512')
      .all(after).map(row => ({ revision: Number(row.revision), at: Number(row.at),
        event: String(row.event), correlation: row.correlation === null ? null : String(row.correlation) }));
  }

  write(event: string, mutate: (s: State) => void, correlation: string | null = null,
    seen: [string, string, string][] = []) {
    const next = structuredClone(this.#state);
    next.changedAt = this.#clock();
    if (next.schedule) {
      check(this.#lease && Number.isSafeInteger(next.changedAt) && next.changedAt >= this.#state.changedAt,
        'scheduler_clock_regressed');
    }
    mutate(next);
    if (next.schedule) check(next.jobs.length <= next.schedule.policy.maxTasks, 'task_budget');
    // Status polling still revalidates the complete canonical view, including
    // grant expiry. A newer read time alone does not need a durable event.
    if (next.schedule && !seen.length && (event==='observed'||event==='read_failed') &&
      JSON.stringify({...next,changedAt:this.#state.changedAt,observedAt:this.#state.observedAt})===JSON.stringify(this.#state)) {
      this.#state=next;
      return;
    }
    const revision = this.#revision + 1;
    const encoded = JSON.stringify(next);
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.#db.prepare(`UPDATE intelligence SET revision=?,body=? WHERE singleton=1
        AND revision=? AND coalesce(json_extract(body,'$.schedule.generation'),0)=?`)
        .run(revision, encoded, this.#revision, this.#state.schedule?.generation ?? 0);
      check(result.changes === 1, 'stale_writer');
      for (const item of seen) this.#db.prepare('INSERT INTO seen VALUES(?,?,?)').run(...item);
      this.#db.prepare('INSERT INTO transitions VALUES(?,?,?,?)').run(revision, next.changedAt, event, correlation);
      if (next.schedule) {
        const insert = this.#db.prepare('INSERT INTO task_changes(revision,core_cursor,task) VALUES(?,?,?)');
        // Jobs are append-only in creation order. Store only changed, minimal public fields.
        for (const [i,j] of next.jobs.entries()) {
          if (!j.managed) continue;
          const previous = this.#state.jobs[i], body = JSON.stringify(checkpoint(next, j));
          if (!previous || JSON.stringify(checkpoint(this.#state, previous)) !== body) {
            insert.run(revision, next.workspace?.cursor ?? 0, body);
          }
        }
      }
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    this.#revision = revision;
    this.#state = next;
  }
}
