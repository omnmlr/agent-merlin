import { parseEvent, parseJson, type Event } from '@merlin/protocol';
import { z } from 'zod';
import { check, digest, parseInput, proposal, suggestion, type Direction, type Registry,
  type Suggestion, type UserInput } from './boundary.ts';
import { ask, direct, interpret, modelContext } from './direct.ts';
import { flag, type Journal } from './journal.ts';
import type { Maybe, Model, State } from './types.ts';
import { contextKey, recordSuggestion } from './workspace.ts';

export async function bounded<T>(ms: number, controller: AbortController, operation: (signal: AbortSignal) => Maybe<T>): Promise<T> {
  const { signal } = controller;
  signal.throwIfAborted();
  let abort!: () => void;
  const gate = new Promise<never>((_, reject) => {
    abort = () => reject(new Error('interrupted_or_timed_out'));
    signal.addEventListener('abort', abort, { once: true });
  });
  const timer = setTimeout(() => controller.abort(), ms);
  try { return await Promise.race([operation(signal), gate]); }
  finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

/** Voice, owner commands, agent observations and hints have separate authority. */
export class Inbox {
  #db: Journal;
  #registry: Registry;
  #model?: Model;
  #timeout: number;
  #controller?: AbortController;
  constructor(db: Journal, registry: Registry, timeout: number, model?: Model) {
    this.#db = db;
    this.#registry = registry;
    this.#model = model;
    this.#timeout = timeout;
  }

  cancel() {
    this.#controller?.abort();
    this.#controller = undefined;
  }

  notice(raw: Event) {
    const e = parseEvent(raw);
    const db = this.#db;
    check(e.projectId === db.current.projectId && e.seq && e.seq > 0, 'unsequenced_or_foreign_event');
    const hash = digest(e), key = String(e.seq);
    if (db.seen('seq', key, hash) || db.seen('event', e.id, hash)) return;
    // A notification is a wake-up hint only. The authoritative snapshot covers the
    // entire prefix, including missing messages, before the next dispatch.
    db.write('hint', s => { s.frontier = Math.max(s.frontier, e.seq!); }, e.id,
      [['seq', key, hash], ['event', e.id, hash]]);
  }

  offer(raw: Suggestion) {
    const offer = suggestion.parse(parseJson(raw));
    const hash = digest(offer);
    if (this.#db.seen('offer', offer.id, hash)) return;
    this.#db.write('suggestion', s => recordSuggestion(s, offer), offer.id, [['offer', offer.id, hash]]);
  }

  #handle(s: State, id: string, body: Direction): string | undefined {
    if (body.kind === 'voice') {
      const old = s.speech;
      const anchor = body.utterance === old?.utterance ? old.anchor : contextKey(s);
      s.speech = { utterance: body.utterance, part: body.part, closed: body.final, anchor };
      if (!body.final) return;
      if ((body.confidence ?? 0) < 0.9 || anchor !== contextKey(s)) {
        ask(s, anchor !== contextKey(s) ? 'The target changed while you spoke. Which object do you mean?'
          : 'The transcript is uncertain. Please confirm the full instruction in text.');
        return;
      }
    } else if (s.speech && !['select', 'show', 'status'].includes(body.kind)) s.speech.closed = true;

    if (body.kind === 'voice' || body.kind === 'text') {
      const parsed = interpret(s, this.#registry, body.text);
      if (parsed) direct(s, this.#registry, id, parsed);
      else if (/\bor\b/i.test(body.text)) {
        const parts = body.text.split(/\s+or\s+/i);
        const choices = parts.length >= 2 && parts.length <= 4 ?
          parts.map(part => interpret(s, this.#registry, part)) : [];
        if (choices.length && choices.every((p): p is z.infer<typeof proposal> =>
          p?.kind === 'work' || p?.kind === 'show' || p?.kind === 'use')) {
          ask(s, 'Which alternative should I follow?', choices);
        } else ask(s, 'Which alternative do you want? Give one complete instruction.');
      }
      else if (this.#model) {
        s.question = null;
        s.planning = id;
        return body.text;
      } else ask(s, 'What should change, on which target? Specify a skill, a registered tool, or a surface.');
    } else direct(s, this.#registry, id, body);
  }

  async receive(raw: UserInput, fresh: boolean) {
    const db = this.#db;
    const input = parseInput(raw);
    const { projectId, actorId, id, seq, body } = input;
    check(projectId === db.current.projectId && actorId === db.current.actorId, 'unauthorized_input');
    const hash = digest(input);
    if (db.seen('owner', id, hash) || db.seen('owner_seq', String(seq), hash)) return;
    if (db.current.schedule) check(seq === db.current.lastUserSeq + 1, 'owner_sequence_gap');
    if (seq <= db.current.lastUserSeq) return;
    const old = db.current.speech;
    if (body.kind === 'voice' && old && (body.utterance < old.utterance ||
      (body.utterance === old.utterance && (old.closed || body.part <= old.part)))) return;
    if (!fresh) {
      // Offline status and an explicit stop remain available. Never approve or bind
      // new work against the projection restored from a previous session.
      check(body.kind === 'stop' || body.kind === 'status' || body.kind === 'voice' ||
        (body.kind === 'text' && ['stop', 'status'].includes(interpret(db.current, this.#registry, body.text)?.kind ?? '')),
        'refresh_required');
    }
    const status = body.kind === 'status' ||
      (body.kind === 'text' && interpret(db.current, this.#registry, body.text)?.kind === 'status');
    let text: string | undefined;
    db.write('owner.' + body.kind, s => {
      s.lastUserSeq = seq;
      if (status) return;
      s.planning = null;
      if (!fresh && body.kind === 'voice' && body.final) {
        s.speech = { utterance: body.utterance, part: body.part, closed: true, anchor: contextKey(s) };
        if ((body.confidence ?? 0) >= 0.9 && interpret(s, this.#registry, body.text)?.kind === 'stop') {
          direct(s, this.#registry, id, { kind: 'stop' });
        } else {
          flag(s, 'speech_needs_confirmation');
          ask(s, 'The workspace was updating. Please restate the instruction on the current target.');
        }
        return;
      }
      text = this.#handle(s, id, body);
    }, id, [['owner', id, hash], ['owner_seq', String(seq), hash]]);
    if (status) return;
    this.cancel();
    if (!text || !this.#model) return;
    const controller = new AbortController();
    this.#controller = controller;
    const key = contextKey(db.current);
    const context = modelContext(db.current, this.#registry, text);
    let choices: z.infer<typeof proposal>[] = [];
    try {
      const raw = await bounded(this.#timeout, controller, signal => this.#model!.suggest(context, signal));
      choices = z.array(proposal).min(1).max(4).parse(parseJson(raw));
    } catch {
      // Raw model errors and invalid payloads never enter the journal or UI.
    }
    if (db.current.planning !== id || this.#controller !== controller) return;
    this.#controller = undefined;
    db.write('interpretation', s => {
      s.planning = null;
      if (key !== contextKey(s)) {
        flag(s, 'interpretation_expired');
        return;
      }
      if (choices.length) ask(s, 'Which proposed action matches your instruction?', choices);
      else ask(s, 'I could not establish a safe action. Which skill and target should I use?');
    }, id);
  }
}
