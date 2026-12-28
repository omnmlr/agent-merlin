import {
  parseEvent, parseId, parseJsonRecord, parseProject, parseRequirement, parseRevision, parseSurface,
  validateActionRequest, type Event, type JsonRecord, type Surface,
} from '@merlin/protocol';
import { check, digest, parseAgent, parseWorkspace, type Agent, type Workspace } from './boundary.ts';
import type { Command, Host, Receipt } from './types.ts';
import { fixtureReceiptWire,validateFixtureHistorical,type FixtureReceiptWire } from './fixture-receipt.ts';

export type CoreTransport = (path: string, options: {
  method: 'GET' | 'POST'; signal: AbortSignal; body?: JsonRecord;
}) => Promise<{ status: number; body: unknown }>;

export interface CoreOptions {
  actorId: string;
  projectId: string;
  request: CoreTransport;
  managed?: 'fixture';
  /** Opt into Core's owner-private instruction journal and exact selection contract. */
  lineage?: 'v1';
  /** Explicit local fixture-only Core v8 exact decision/receipt binding. */
  receipts?: 'fixture-v1';
  projectObjects?: (surface: Surface) => JsonRecord;
  isolate?: Host['isolate'];
  lookup?: Host['lookup'];
}

function response(value: unknown): Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value), 'invalid_reply');
  return value as Record<string, unknown>;
}

// Core returns a bounded recent window. Keep only attributed observations
// of the exact active turn, never assistant text or an ability to approve.
export function activity(a: Agent, history: Event[]) {
  if (!a.activeTurnId || a.connection !== 'attached') return a;
  const reviews = new Set<string>();
  const result = { ...a };
  for (const { payload: p, seq, source, type } of history) {
    if (p.provider !== 'codex' || p.mode !== a.mode || p.sessionId !== a.sessionId ||
      p.threadId !== a.threadId || p.turnId !== a.activeTurnId || typeof p.adapterEventId !== 'string' ||
      typeof p.adapterTimestamp !== 'string' || !Number.isFinite(Date.parse(p.adapterTimestamp))) continue;
    if (source === 'agent' && (p.stage === 'started' || p.stage === 'completed') &&
      type === 'agent.item.' + p.stage && p.itemType) {
      result.activity = parseAgent({ ...a, activity: { stage: p.stage, itemType: p.itemType, seq } }, a.projectId).activity;
    }
    if (typeof p.approvalId !== 'string') continue;
    if (source === 'agent' && type === 'agent.approval.requested') reviews.add(p.approvalId);
    if (source === 'system' && ['agent.approval.decisionSent', 'agent.approval.expired',
      'agent.approval.resolved'].includes(type)) reviews.delete(p.approvalId);
  }
  return { ...result, reviewIds: [...reviews] };
}

/** An injected authenticated transport keeps URLs, cookies and provider configuration out of the engine. */
export class CoreHost implements Host {
  readonly actorId: string;
  readonly projectId: string;
  readonly isolate?: Host['isolate'];
  readonly lookup?: Host['lookup'];
  #base: string;
  #options: CoreOptions;
  constructor(options: CoreOptions) {
    this.#options = { ...options };
    this.actorId = parseId(options.actorId);
    this.projectId = parseId(options.projectId);
    this.#base = '/api/projects/' + this.projectId;
    this.isolate = options.isolate;
    if(options.receipts!==undefined){
      check(options.receipts==='fixture-v1'&&options.managed==='fixture'&&options.lineage==='v1'&&!options.lookup,'fixture_receipt_configuration');
      this.lookup=(command,signal)=>this.#lookupFixture(command,signal);
    }else this.lookup=options.lookup;
  }

  async #get(path: string, signal: AbortSignal) {
    const res = await this.#options.request(path, { method: 'GET', signal });
    check(res.status !== 403, 'owner_required');
    check(res.status === 200, 'core_read_failed');
    return response(res.body);
  }

  async #identity(signal: AbortSignal) {
    const me = await this.#get('/api/whoami', signal);
    const principal=response(me.principal);
    check(principal.id === this.actorId, 'wrong_principal');
    if(this.#options.receipts==='fixture-v1')check(me.authMode==='local-fixture'&&principal.authScope===undefined&&
      (principal.roleCeiling===undefined||principal.roleCeiling==='owner'),'fixture_owner_required');
  }

  async read(signal: AbortSignal): Promise<Workspace> {
    await this.#identity(signal);
    // Bracket the atomic project view with two control-state reads. Streaming item
    // progress advances the cursor continuously without changing turn eligibility.
    const directory = async () => {
      const result = await this.#get(this.#base + '/agents', signal);
      check(Array.isArray(result.agents), 'missing_agents');
      const agents=result.agents.map(a=>parseAgent(a,this.projectId));
      if(this.#options.receipts==='fixture-v1')check((result.mode==='fixture'||result.mode==='disabled')&&agents.every(a=>a.mode==='fixture'),'fixture_directory_required');
      return agents;
    };
    let before = await directory();
    for (let attempt = 0; attempt < 3; attempt++) {
      const view = await this.#get(this.#base, signal);
      const project = parseProject(view.project);
      check(project.id === this.projectId && view.role === 'owner', 'owner_required');
      const agents = await directory();
      const cursor = parseRevision(view.latestSeq);
      if (digest(before) !== digest(agents)) { before = agents; continue; }
      check(Array.isArray(view.surfaces) && Array.isArray(view.requirements),
        'incomplete_workspace');
      const history = Array.isArray(view.events) ? view.events.map(parseEvent) : [];
      check(history.every((e, i) => e.projectId === this.projectId && e.seq && e.seq <= cursor &&
        (!i || e.seq > history[i - 1]!.seq!)), 'invalid_history');
      return parseWorkspace({
        project, cursor, agents: agents.map(a => activity(a, history)),
        surfaces: view.surfaces.map(raw => {
          const s = parseSurface(raw);
          const projection = this.#options.projectObjects?.(structuredClone(s)) ?? s.state.objects ?? s.state.selectableObjects;
          // Never make arbitrary artifact bodies part of a model prompt or a durable input.
          const state: JsonRecord = projection === undefined ? {} : { objects: parseJsonRecord(projection) };
          if (s.state.selectableObjects !== undefined) state.selectableObjects = parseJsonRecord(s.state.selectableObjects);
          return { ...s, state };
        }),
        requirements: view.requirements.map(parseRequirement),
      }, this.projectId);
    }
    throw new Error('inconsistent_snapshot');
  }

  /** Bounded backfill for reconnect. Live WebSocket/SSE events can feed the same notice() API. */
  async *events(after: number, signal: AbortSignal, maxPages = 16): AsyncGenerator<Event> {
    let cursor = parseRevision(after);
    check(Number.isSafeInteger(maxPages) && maxPages >= 1 && maxPages <= 128, 'invalid_page_limit');
    await this.#identity(signal);
    const seen = new Set<string>();
    for (let p = 0; p < maxPages; p++) {
      const page = await this.#get(this.#base + '/events?after=' + cursor + '&limit=64', signal);
      const latest = parseRevision(page.latestSeq);
      check(Array.isArray(page.events) && page.events.length <= 64 && latest >= cursor, 'invalid_page');
      for (const raw of page.events) {
        const event = parseEvent(raw);
        check(event.projectId === this.projectId && event.seq === cursor + 1 && event.seq <= latest &&
          !seen.has(event.id), 'invalid_event_order');
        seen.add(event.id);
        cursor++;
        yield event;
      }
      check(page.hasMore === (cursor < latest) && (cursor === latest || page.events.length), 'invalid_page_end');
      if (!page.hasMore) return;
    }
    throw new Error('backfill_budget_exhausted');
  }

  /** An explicit historical lookup uses the original frozen wire identity,
   * not the latest project revision, and never issues a POST. */
  async #lookupFixture(command:Command,signal:AbortSignal,prepared?:FixtureReceiptWire):Promise<Receipt>{
    try{
      const wire=prepared??fixtureReceiptWire(command,this.projectId);
      signal.throwIfAborted();await this.#identity(signal);signal.throwIfAborted();
      const reply=await this.#options.request(wire.lookupPath,{method:'GET',signal});signal.throwIfAborted();
      if(reply.status!==200)return {status:'unknown'};
      return validateFixtureHistorical(reply.body,wire,this.actorId);
    }catch{return {status:'unknown'};}
  }

  async execute(c: Command, signal: AbortSignal): Promise<Receipt> {
    let wire:FixtureReceiptWire|undefined;
    if(this.#options.receipts==='fixture-v1'){
      // Snapshot the complete typed decision before any asynchronous read.
      // A changed caller object cannot alter the eventual bound request.
      try{wire=fixtureReceiptWire(c,this.projectId);c=wire.command;}
      catch{try{return {status:'rejected',requestId:parseId(c.requestId),code:'invalid'};}catch{return {status:'unknown'};}}
    }
    check(c.projectId === this.projectId, 'foreign_command');
    const requestId = parseId(c.requestId);
    let path: string, body: JsonRecord;
    try {
      const current = await this.read(signal);
      check(c.projectRevision === current.project.revision, 'stale_project');
      if (c.kind === 'action') {
        const s = current.surfaces.find(v => v.id === c.request.surfaceId);
        const { request } = validateActionRequest(s, c.request);
        if(wire)check(s?.kind==='simulator','fixture_action_required');
        check(request.id === requestId, 'action_correlation');
        path = this.#base + '/actions';
        body = parseJsonRecord(request);
      } else {
        if (this.#options.managed !== 'fixture') return { status: 'rejected', requestId, code: 'denied' };
        path = this.#base + '/agents';
        const directory = await this.#get(path, signal);
        if (directory.mode !== 'fixture' || directory.enabled !== true) return { status: 'rejected', requestId, code: 'unavailable' };
        body = { requestId };
        if (c.kind === 'open') {
          check(Array.isArray(directory.workers) && directory.workers.some(w =>
            response(w).id === c.workerId && response(w).mode === 'fixture'), 'unknown_worker');
          body.workerId = c.workerId;
        } else {
          const sessionId = parseId(c.sessionId);
          const a = current.agents.find(v => v.sessionId === sessionId);
          check(a?.threadId === c.threadId && a.mode === 'fixture', 'stale_session');
          if (c.kind !== 'resume') check(a.connection === 'attached', 'detached');
          path += '/' + sessionId + '/' + c.kind;
          if (c.kind === 'submit') check(!a.activeTurnId && !a.queue.length, 'busy_session');
          if (c.kind === 'steer' || c.kind === 'interrupt') {
            check(c.expectedTurnId === a.activeTurnId, 'turn_mismatch');
            body.expectedTurnId = c.expectedTurnId;
          }
          if (c.kind === 'submit' || c.kind === 'steer') {
            if (c.target) {
              const target = current.surfaces.find(v => v.id === c.target!.surfaceId);
              check(target?.revision === c.target.revision, 'stale_target');
            }
            body.prompt = c.prompt;
            if (this.#options.lineage === 'v1') {
              check(!c.target?.objectId || c.selection?.objectId === c.target.objectId, 'selection_required');
              body.selection = c.selection ? parseJsonRecord(c.selection) : null;
            }
          }
        }
      }
    } catch {
      // No mutation has been sent.
      return { status: 'rejected', requestId, code: 'stale' };
    }
    if (signal.aborted) return { status: 'rejected', requestId, code: 'stale' };
    if(wire){
      // Preflight and the pure historical derivation must agree exactly. One
      // mutation only: no retry, and no direct HTTP response can substitute
      // for the independently read durable decision receipt.
      if(path!==wire.path||digest(parseJsonRecord({...body,fixtureBinding:wire.binding}))!==wire.fingerprint)return {status:'rejected',requestId,code:'invalid'};
      try{await this.#options.request(wire.path,{method:'POST',signal,body:wire.body});}
      catch{return {status:'unknown'};}
      if(signal.aborted)return {status:'unknown'};
      return this.#lookupFixture(c,signal,wire);
    }
    const reply = await this.#options.request(path, { method: 'POST', signal, body });
    const result = response(reply.body);
    if (![200, 201].includes(reply.status)) {
      const code = result.error && response(result.error).code;
      if (['stale_revision', 'turn_mismatch', 'managed_agent_detached', 'stale_selection', 'unverified_selection'].includes(String(code))) {
        return { status: 'rejected', requestId, code: 'stale' };
      }
      if (reply.status === 401 || reply.status === 403) return { status: 'rejected', requestId, code: 'denied' };
      return { status: 'unknown' };
    }
    if (c.kind === 'action') {
      check(result.id === requestId, 'action_receipt_id');
      return { status: 'applied', requestId, event: parseEvent(result.event) };
    }
    const a = parseAgent(result.agent, this.projectId);
    check(a.mode === 'fixture', 'unexpected_mode');
    if (c.kind === 'open' || c.kind === 'resume') {
      check(result.status === 'available' && result.mode === 'fixture', 'unconfirmed_session');
      return { status: 'accepted', requestId, agent: a };
    }
    check(result.operation === c.kind, 'wrong_operation');
    if (c.kind === 'interrupt') {
      if (result.result !== 'requested') return { status: 'unknown' };
      return { status: 'accepted', requestId, agent: a, turnId: c.expectedTurnId };
    }
    const receipt = response(result.result);
    check(receipt.disposition === (c.kind === 'steer' ? 'steered' : 'started') &&
      typeof receipt.turnId === 'string', 'unconfirmed_turn');
    return { status: 'accepted', requestId, agent: a, turnId: receipt.turnId };
  }
}
