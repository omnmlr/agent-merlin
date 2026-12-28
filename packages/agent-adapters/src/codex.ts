import { createHash, randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { StdioAppServer, RpcFailure } from "./rpc.ts";
import type { AppServerTransport, WireNotification, WireRequest } from "./rpc.ts";
import { validSessionRecord } from "./store.ts";
import { parseQuota, quotaAt } from "./quota.ts";
import type { QuotaObservation } from "./quota.ts";
import { asRecord, asString, isRpcId, TurnMismatchError, DispatchExpiredError } from "./types.ts";
import type {
  AdapterOpenOptions, AgentEvent, ApprovalCommand, ApprovalDecision, ApprovalPreview,
  JsonRecord, LiveOpenOptions, ManagedAgentAdapter, OpenResult, QueuedSubmission, RpcId, RunMode,
  SessionPhase, SessionRecord, SessionSnapshot, SubmitOptions, SubmitResult, InterruptResult, UnavailableReason
} from "./types.ts";

const TERMINAL = new Set(["completed", "interrupted", "failed"]);
const ACTIVE = new Set<SessionPhase>(["starting", "running", "cancel-requested"]);
const ITEM_TYPES = new Set(["agentMessage", "commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall", "plan", "webSearch"]);
const APPROVAL_METHODS = new Set(["item/commandExecution/requestApproval", "item/fileChange/requestApproval"]);
const OBSERVABLE = new Set(["turn/started", "turn/completed", "item/started", "item/completed",
  "item/agentMessage/delta", "serverRequest/resolved", "account/updated", "account/rateLimits/updated", "thread/tokenUsage/updated"]);
type ApprovalMethod = ApprovalPreview["method"];
interface PendingApproval { preview: ApprovalPreview; requestId: RpcId; timer: NodeJS.Timeout; }

class OpenFailure extends Error {
  readonly reason: UnavailableReason;
  constructor(reason: UnavailableReason, message: string) { super(message); this.reason = reason; }
}
const unavailable = (mode: RunMode, reason: UnavailableReason, message: string): OpenResult<CodexAdapter> =>
  ({status: "unavailable", mode, reason, message});

function within(root: string, path: string): boolean {
  const r = relative(root, path);
  return r === "" || (r !== ".." && !r.startsWith(".." + sep) && !isAbsolute(r));
}
function projectRelative(root: string, path: unknown): string | null {
  if (typeof path !== "string" || !path || path.length > 2048 || path.includes("\0")) return null;
  // Reject other-platform path syntax and URI paths rather than turning them into misleading file names.
  if (path.includes("\\") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(path)) return null;
  if (path.split("/").includes("..")) return null;
  const absolute = resolve(root, path);
  if (!within(root, absolute)) return null;
  const rel = relative(root, absolute);
  return rel || null;
}
function publicText(value: unknown, limit = 1200): string | undefined {
  if (typeof value !== "string") return undefined;
  // Best-effort display cleanup; this is not a secret scanner. Content is private-project only.
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, limit);
}
function textInput(prompt: string): JsonRecord[] { return [{type: "text", text: prompt, text_elements: []}]; }
function verifyPrompt(prompt: string): void {
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 24_000) throw new Error("Prompt must contain 1–24,000 characters.");
}
function safeStatus(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z][A-Za-z_-]{0,64}$/.test(value) ? value : undefined;
}
function requireThreadResponse(value: unknown, cwd: string): JsonRecord {
  const envelope = asRecord(value);
  const thread = asRecord(envelope?.thread);
  if (!thread || !asString(thread.id)) throw new OpenFailure("protocol", "Missing managed thread ID.");
  const actualCwd = asString(envelope?.cwd) ?? asString(thread.cwd);
  if (!actualCwd || resolve(actualCwd) !== cwd) throw new OpenFailure("configuration", "Codex did not confirm the isolated workspace.");
  const policy = asRecord(envelope?.sandbox);
  if (!policy || !["workspaceWrite", "readOnly"].includes(String(policy.type)) || policy.networkAccess !== false) {
    throw new OpenFailure("configuration", "Codex did not confirm a restricted, network-disabled task sandbox.");
  }
  if (Array.isArray(policy.writableRoots) && policy.writableRoots.some(p => typeof p !== "string" || !within(cwd, resolve(p)))) {
    throw new OpenFailure("configuration", "Codex sandbox exposes an extra writable root.");
  }
  if (envelope?.approvalPolicy !== "on-request" && envelope?.approvalPolicy !== "untrusted") {
    throw new OpenFailure("configuration", "Codex did not confirm interactive approval policy.");
  }
  if (envelope?.approvalsReviewer !== "user") throw new OpenFailure("configuration", "Codex did not confirm user-controlled approvals.");
  return thread;
}
function readyParams(cwd: string): JsonRecord {
  return {
    cwd, sandbox: "workspace-write", approvalPolicy: "on-request", approvalsReviewer: "user",
    config: {
      sandbox_workspace_write: {network_access: false, writable_roots: [], exclude_tmpdir_env_var: true, exclude_slash_tmp: true},
      shell_environment_policy: {inherit: "none", include_only: ["PATH", "HOME", "LANG"]}
    }
  };
}
function safeIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 180 && !/[\u0000-\u001f\u007f]/.test(value);
}
function authorized(guard?: () => boolean): boolean {
  try { return guard === undefined || guard() === true; } catch { return false; }
}
function principalOptionsValid(options: AdapterOpenOptions): boolean {
  return safeIdentifier(options.projectId) && safeIdentifier(options.workerId) && isAbsolute(options.workspaceRoot);
}

export class CodexAdapter implements ManagedAgentAdapter {
  private readonly options: AdapterOpenOptions;
  private readonly transport: AppServerTransport;
  private state: SessionRecord;
  private persistedState: SessionRecord;
  private tail: Promise<void> = Promise.resolve();
  private closed = false;
  private disconnected = false;
  private authChanged = false;
  private faulted = false;
  private providerVerified = false;
  private quota: QuotaObservation = {status:"unknown"};
  private quotaRevoked = false;
  private quotaGuard?: () => boolean;
  private quotaSupported: boolean;
  private queueAdvanceAllowed = false;
  private approvalMap = new Map<string, PendingApproval>();
  private seenItems = new Set<string>();
  private startedTurnId?: string;
  private buffered = 0;
  private bufferedBytes = 0;
  private pendingInterrupt: {turnId: string; completion: Promise<InterruptResult>} | null = null;

  constructor(options: AdapterOpenOptions, transport: AppServerTransport, state: SessionRecord, quotaSupported = false) {
    this.options = options;
    this.transport = transport;
    this.state = state;
    this.persistedState = structuredClone(state);
    this.quotaSupported = quotaSupported;
    transport.onNotification = n => {
      if (!OBSERVABLE.has(n.method) || this.closed || this.faulted) return;
      if (n.method === "account/updated" && n.params.reason !== "workspaceRoutingReady") this.quotaRevoked = true;
      if (n.method === "account/rateLimits/updated" && (!this.quotaGuard || !this.quotaAllowed(this.quotaGuard))) return;
      this.enqueue(n, () => this.handleNotification(n));
    };
    transport.onRequest = r => {
      // Unknown requests never receive an affirmative default. They can arrive during initialization.
      if (!APPROVAL_METHODS.has(r.method)) {
        try { transport.reject(r.id, -32601, "Server request is not supported by this client."); } catch { /* disconnected */ }
        return;
      }
      this.enqueue(r, async () => { try { await this.handleApproval(r); } catch {
        try { transport.respond(r.id, {decision: "cancel"}); } catch { /* disconnected */ }
        this.fault();
      } });
    };
    transport.onDisconnect = () => {
      this.disconnected = true;
      void this.serial(async () => {
        this.clearApprovals();
        if (ACTIVE.has(this.state.phase) || this.state.phase === "uncertain") {
          this.state.phase = "disconnected";
          await this.persist();
        }
        await this.emit("agent.connection.disconnected", {}, "system");
      }).catch(() => this.fault());
    };
  }

  private fault(): void {
    // A failed event sink or durable store means we cannot safely keep scheduling more work.
    this.faulted = true; this.queueAdvanceAllowed = false;
  }
  /** Bound pending callbacks as well as individual JSON lines. A disconnected
   * consumer must re-read the owned session before sending anything else. */
  private enqueue(message: WireNotification | WireRequest, work: () => Promise<void>): void {
    const bytes = Buffer.byteLength(JSON.stringify(message));
    if (this.buffered >= 512 || this.bufferedBytes + bytes > 8 * 1024 * 1024 || this.faulted) {
      this.fault();
      void this.transport.close().catch(() => {});
      return;
    }
    this.buffered++;
    this.bufferedBytes += bytes;
    void this.serial(work).catch(() => this.fault()).finally(() => {
      this.buffered--;
      this.bufferedBytes -= bytes;
    });
  }
  private serial<T>(fn: () => T | Promise<T>): Promise<T> {
    const next = this.tail.then(fn);
    this.tail = next.then(() => {}, () => {});
    return next;
  }
  private async persist(): Promise<void> {
    this.state.updatedAt = new Date().toISOString();
    try {
      const snapshot = structuredClone(this.state);
      await this.options.store.save(snapshot);
      this.persistedState = snapshot;
    }
    catch (error) { this.fault(); throw error; }
  }
  private async emit(type: string, payload: JsonRecord, source: "agent" | "system" = "agent"): Promise<void> {
    const event: AgentEvent = {
      id: randomUUID(), projectId: this.state.projectId, timestamp: new Date().toISOString(), source, type,
      payload: {provider: "codex", mode: this.state.mode, sessionId: this.state.sessionId, threadId: this.state.threadId, ...payload}
    };
    try { await this.options.onEvent?.(event); }
    catch { this.fault(); }
  }
  async announce(resumed: boolean): Promise<void> {
    await this.emit(resumed ? "agent.session.resumed" : "agent.session.created", {phase: this.state.phase}, "system");
  }
  snapshot(): SessionSnapshot {
    const s = this.persistedState;
    return {
      provider: "codex", mode: s.mode, sessionId: s.sessionId, projectId: s.projectId, workerId: s.workerId,
      threadId: s.threadId, activeTurnId: s.activeTurnId, lastTurnId: s.lastTurnId,
      phase: s.phase, queue: s.queue.map(({id, status}) => ({id, status})), updatedAt: s.updatedAt,
      providerVerified: this.providerVerified
    };
  }
  private quotaAllowed(guard: () => boolean): boolean {
    return typeof guard === "function" && authorized(guard) &&
      !this.quotaRevoked && !this.closed && !this.disconnected && !this.faulted;
  }
  /** The authenticated host must supply a fresh owner/session authorization fence.
   * Observations are volatile and never used for turn admission or automatic resumption. */
  quotaSnapshot(ownerGuard: () => boolean): QuotaObservation {
    if (!this.quotaAllowed(ownerGuard)) return {status:"unknown"};
    if (!this.quotaSupported) return {status:"unsupported"};
    return quotaAt(this.quota, Date.now());
  }
  /** Explicit observation only. No background polling, credit redemption or retry. */
  async readQuota(ownerGuard: () => boolean): Promise<QuotaObservation> {
    return this.serial<QuotaObservation>(async () => {
      if (!this.quotaAllowed(ownerGuard)) return {status:"unknown"};
      if (!this.quotaSupported) return {status:"unsupported"};
      this.quotaGuard = ownerGuard;
      try {
        const result = await this.transport.request("account/rateLimits/read", {excludeResetCreditDetails:true}, 1500);
        this.quota = this.quotaAllowed(ownerGuard) ? parseQuota(result, Date.now()) : {status:"unknown"};
      } catch (error) {
        this.quota = this.quotaAllowed(ownerGuard) && error instanceof RpcFailure &&
          error.kind === "remote" && error.code === -32601 ? {status:"unsupported"} : {status:"unknown"};
      }
      return this.quotaSnapshot(ownerGuard);
    });
  }
  private assertReady(): void {
    if (this.closed || this.disconnected || this.authChanged || this.faulted) throw new Error("Managed agent connection is not ready; reconnect or resolve the blocker.");
    if (this.state.phase === "uncertain" || this.state.phase === "disconnected") throw new Error("Turn state is uncertain; reconnect and reconcile before sending more work.");
  }
  /** Must only be called from inside the state serializer, never against a caller snapshot. */
  private assertExpectedTurn(expectedTurnId: string | undefined): void {
    if (expectedTurnId === undefined) return; // trusted legacy caller, unbound operation
    if (!safeIdentifier(expectedTurnId) || !ACTIVE.has(this.state.phase) || this.state.activeTurnId !== expectedTurnId) {
      throw new TurnMismatchError();
    }
  }
  async submit(prompt: string, options: SubmitOptions = {}): Promise<SubmitResult> {
    verifyPrompt(prompt);
    const mode = options.mode ?? "start";
    const expectedTurnId = options.expectedTurnId;
    const {expectedPreviousTurnId, beforeDispatch} = options;
    if (!["start", "steer", "queue"].includes(mode)) throw new Error("Unknown submission mode.");
    if (mode === "start" && expectedTurnId !== undefined) throw new Error("expectedTurnId applies only to steer or queue.");
    if (mode !== "start" && expectedPreviousTurnId !== undefined ||
      mode === "queue" && beforeDispatch) throw new DispatchExpiredError();
    return this.serial(async () => {
      this.assertReady();
      this.assertExpectedTurn(expectedTurnId);
      if (expectedPreviousTurnId !== undefined && (this.state.lastTurnId !== expectedPreviousTurnId ||
        this.state.activeTurnId || this.state.queue.length)) throw new TurnMismatchError();
      if (!authorized(beforeDispatch)) throw new DispatchExpiredError();
      const id = randomUUID();
      const active = ACTIVE.has(this.state.phase);
      if (mode === "queue" && active) {
        if (this.state.queue.length >= 20) throw new Error("Queued submission limit reached.");
        this.state.queue.push({id, prompt, status: "queued"});
        await this.persist();
        await this.emit("agent.submission.queued", {submissionId: id}, "system");
        return {disposition: "queued", submissionId: id, turnId: null};
      }
      if (mode === "steer") {
        const turnId = this.state.activeTurnId;
        if (this.state.phase !== "running" || !turnId) throw new Error("There is no confirmed running turn to steer.");
        try {
          const result = asRecord(await this.transport.request("turn/steer", {
            threadId: this.state.threadId, expectedTurnId: turnId, input: textInput(prompt)
          }));
          if (result?.turnId !== turnId) throw new RpcFailure("protocol", "Steer reply did not confirm the expected turn.");
          await this.emit("agent.submission.steered", {submissionId: id, turnId}, "system");
          return {disposition: "steered", submissionId: id, turnId};
        } catch (error) {
          if (error instanceof RpcFailure && error.kind === "remote") throw new Error("Steer rejected by app-server; it may be unsupported or the turn changed.");
          // A timed-out steer must never become an automatic second prompt.
          await this.emit("agent.submission.uncertain", {submissionId: id, turnId, operation: "steer"}, "system");
          throw new Error("Steer outcome is unknown; do not automatically retry.");
        }
      }
      if (active) throw new Error("A turn is active; choose queue or steer explicitly.");
      return this.startTurn(id, prompt, undefined, beforeDispatch);
    });
  }

  private async startTurn(id: string, prompt: string, queued?: QueuedSubmission, beforeDispatch?: () => boolean): Promise<SubmitResult> {
    const previous = this.state.phase;
    this.state.phase = "starting";
    this.state.pendingStart = true;
    this.state.activeTurnId = null;
    this.queueAdvanceAllowed = true;
    if (queued) queued.status = "dispatching";
    await this.persist();
    if (!authorized(beforeDispatch)) {
      this.state.phase = previous;
      delete this.state.pendingStart;
      this.queueAdvanceAllowed = false;
      await this.persist();
      throw new DispatchExpiredError();
    }
    let response: JsonRecord | null;
    try {
      response = asRecord(await this.transport.request("turn/start", {
        threadId: this.state.threadId, input: textInput(prompt)
      }));
      const next = asRecord(response?.turn);
      const turnId = asString(next?.id);
      const status = safeStatus(next?.status);
      if (!safeIdentifier(turnId) || turnId === this.state.lastTurnId ||
        !status || !["inProgress", ...TERMINAL].includes(status)) throw new RpcFailure("protocol", "Invalid turn/start reply.");
      delete this.state.pendingStart;
      this.state.lastTurnId = turnId; this.state.activeTurnId = turnId; this.state.phase = "running";
      if (queued) this.state.queue = this.state.queue.filter(q => q.id !== queued.id);
      await this.persist();
      await this.emit("agent.turn.accepted", {submissionId: id, turnId}, "system");
      if (TERMINAL.has(status)) await this.finishTurn(turnId, status);
      return {disposition: "started", submissionId: id, turnId};
    } catch (error) {
      const rejected = error instanceof RpcFailure && error.kind === "remote";
      if (rejected) delete this.state.pendingStart;
      this.state.phase = rejected ? "failed" : "uncertain";
      this.queueAdvanceAllowed = false;
      if (queued) queued.status = rejected ? "queued" : "uncertain";
      await this.persist();
      await this.emit(rejected ? "agent.submission.rejected" : "agent.submission.uncertain", {submissionId: id, operation: "start"}, "system");
      throw new Error(rejected ? "App-server rejected turn/start." : "Turn admission outcome unknown; reconnect, do not resubmit automatically.");
    }
  }

  async advanceQueue(): Promise<SubmitResult | null> {
    return this.serial(async () => {
      this.assertReady();
      if (ACTIVE.has(this.state.phase)) throw new Error("A turn is still active.");
      const first = this.state.queue[0];
      if (!first) return null;
      if (first.status !== "queued") throw new Error("Queued dispatch outcome is uncertain; inspect it before proceeding.");
      return this.startTurn(first.id, first.prompt, first);
    });
  }

  async cancelQueued(submissionId: string): Promise<boolean> {
    return this.serial(async () => {
      const index = this.state.queue.findIndex(q => q.id === submissionId);
      const found = this.state.queue[index];
      if (!found) return false;
      if (found.status !== "queued") throw new Error("Cannot silently cancel a possibly dispatched prompt.");
      this.state.queue.splice(index, 1);
      await this.persist();
      await this.emit("agent.submission.queueCancelled", {submissionId}, "system");
      return true;
    });
  }

  async interrupt(expectedTurnId?: string, beforeDispatch?: () => boolean): Promise<InterruptResult> {
    // The interrupt RPC can wait for turn/completed. Release the state serializer while waiting
    // so terminal events, approvals and cancellation updates may still be processed.
    const pending = await this.serial<{completion: Promise<InterruptResult>} | {result: InterruptResult}>(async () => {
      this.assertReady();
      this.assertExpectedTurn(expectedTurnId);
      const turnId = this.state.activeTurnId;
      if (!turnId || !ACTIVE.has(this.state.phase)) return {result: "already-terminal" as const};
      if (this.state.phase === "cancel-requested") {
        // Never repeat an interrupt with an ambiguous outcome. Reuse the same request's
        // acknowledgement/uncertainty, or report uncertainty if no local request remains.
        return this.pendingInterrupt?.turnId === turnId
          ? {completion: this.pendingInterrupt.completion}
          : {result: "uncertain" as const};
      }
      if (!authorized(beforeDispatch)) throw new DispatchExpiredError();
      this.state.phase = "cancel-requested"; this.queueAdvanceAllowed = false;
      this.state.interruptTurnId = turnId;
      await this.persist();
      if (!authorized(beforeDispatch)) {
        this.state.phase = "running";
        delete this.state.interruptTurnId;
        await this.persist();
        throw new DispatchExpiredError();
      }
      // Wrap acknowledgement to prevent the serializer from waiting on this request.
      // Install one completion promise per turn; concurrent callers cannot send another RPC
      // or emit duplicate acknowledgement/uncertainty events.
      const completion = this.transport.request("turn/interrupt", {threadId: this.state.threadId, turnId}).then(
        () => this.serial(async () => {
          await this.emit("agent.turn.cancelAcknowledged", {turnId}, "system");
          return "requested" as const; // terminal status comes only from the lifecycle event.
        }),
        () => this.serial(async () => {
          if (this.state.activeTurnId !== turnId && this.state.lastTurnId === turnId && TERMINAL.has(this.state.phase)) {
            return "already-terminal" as const;
          }
          await this.emit("agent.turn.cancelUncertain", {turnId}, "system");
          return "uncertain" as const;
        })
      );
      this.pendingInterrupt = {turnId, completion};
      await this.emit("agent.turn.cancelRequested", {turnId}, "system");
      return {completion};
    });
    return "completion" in pending ? pending.completion : pending.result;
  }

  private async finishTurn(turnId: string, status: string): Promise<void> {
    if (!TERMINAL.has(status)) return;
    if (this.state.activeTurnId !== turnId) return; // late duplicate/foreign terminal.
    this.state.activeTurnId = null;
    this.state.lastTurnId = turnId;
    delete this.state.interruptTurnId;
    this.state.phase = status as SessionPhase;
    if (status === "completed" && this.state.mode === "live") this.providerVerified = true;
    this.clearApprovalsForTurn(turnId);
    this.seenItems.clear();
    await this.persist();
    await this.emit("agent.turn." + status, {turnId, status});
    const advance = this.queueAdvanceAllowed && status === "completed" && !this.faulted && !this.disconnected && !this.authChanged && !this.closed;
    this.queueAdvanceAllowed = false;
    const first = this.state.queue[0];
    if (advance && first?.status === "queued") {
      // Already inside state serializer. No separate scheduler or blind retry.
      try { await this.startTurn(first.id, first.prompt, first); }
      catch { /* explicit admission-rejection/uncertain event has already been emitted */ }
    }
  }

  private async handleNotification(n: WireNotification): Promise<void> {
    if (this.closed) return;
    if (n.method === "account/updated") {
      // The documented initial workspace-routing notification is not an authorization change.
      if (n.params.reason === "workspaceRoutingReady") return;
      this.authChanged = true;
      this.queueAdvanceAllowed = false;
      await this.emit("agent.authorization.changed", {reconnectRequired: true}, "system");
      return;
    }
    if (n.method === "account/rateLimits/updated") {
      if (this.quotaSupported && this.quotaGuard && this.quotaAllowed(this.quotaGuard))
        this.quota = parseQuota(n.params, Date.now());
      return;
    }
    const p = n.params;
    if (p.threadId !== this.state.threadId) return; // Never emit child/external/unowned thread content.
    if (n.method === "turn/started") {
      const t = asRecord(p.turn);
      const id = asString(t?.id);
      if (!id || t?.status !== "inProgress") return;
      // turn/start is serialized ahead of these notifications. A late hint
      // alone cannot repair ambiguous admission or attach an unrelated turn.
      if (this.state.activeTurnId !== id || this.startedTurnId === id || !ACTIVE.has(this.state.phase)) return;
      this.startedTurnId = id;
      await this.emit("agent.turn.started", {turnId: id});
      return;
    }
    if (n.method === "turn/completed") {
      const t = asRecord(p.turn);
      const id = asString(t?.id);
      const status = safeStatus(t?.status);
      if (id && status) await this.finishTurn(id, status);
      return;
    }
    if (n.method === "serverRequest/resolved" && isRpcId(p.requestId)) {
      for (const [key, approval] of this.approvalMap) {
        if (approval.requestId === p.requestId) {
          clearTimeout(approval.timer);
          this.approvalMap.delete(key);
          await this.emit("agent.approval.resolved", {approvalId: key, turnId: approval.preview.turnId}, "system");
        }
      }
      return;
    }
    // Non-current turns' lingering output cannot alter the current surface.
    if (!this.state.activeTurnId || p.turnId !== this.state.activeTurnId) return;
    if (n.method === "thread/tokenUsage/updated") {
      const total = asRecord(asRecord(p.tokenUsage)?.total)?.totalTokens;
      if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0 ||
        total <= (this.state.observedTotalTokens ?? -1)) return;
      this.state.observedTotalTokens = total;
      await this.persist();
      await this.emit("agent.turn.usage", {turnId: p.turnId, threadTotalTokens: total});
      return;
    }
    if (n.method === "item/started" || n.method === "item/completed") {
      const item = asRecord(p.item);
      const itemId = asString(item?.id);
      const type = asString(item?.type);
      if (!item || !safeIdentifier(itemId) || !type || !ITEM_TYPES.has(type)) return;
      const key = n.method + ":" + itemId;
      if (this.seenItems.has(key) || this.seenItems.has("item/completed:" + itemId)) return;
      if (this.seenItems.size >= 4096) { this.fault(); void this.transport.close(); return; }
      this.seenItems.add(key);
      const payload: JsonRecord = {turnId: p.turnId, itemId, itemType: type, stage: n.method === "item/started" ? "started" : "completed"};
      const status = safeStatus(item.status); if (status) payload.status = status;
      if (type === "commandExecution") {
        if (typeof item.exitCode === "number") payload.exitCode = item.exitCode;
        if (typeof item.durationMs === "number") payload.durationMs = item.durationMs;
        // Command, arguments, raw output, filesystem paths outside the project are withheld.
      }
      if (type === "fileChange") {
        const changes = Array.isArray(item.changes) ? item.changes : [];
        payload.files = changes.slice(0, 100).flatMap(change => {
          const c = asRecord(change);
          const path = projectRelative(this.state.workspaceRoot, c?.path);
          const kind = safeStatus(asRecord(c?.kind)?.type);
          return path && kind ? [{path, kind}] : [];
        });
        payload.changeCount = changes.length;
      }
      if (type === "agentMessage" && this.options.includeAssistantText && n.method === "item/completed") {
        const value = publicText(item.text, 16_000);
        if (value !== undefined) payload.text = value;
      }
      await this.emit("agent.item." + payload.stage, payload);
      return;
    }
    if (n.method === "item/agentMessage/delta" && safeIdentifier(p.itemId) &&
      !this.seenItems.has("item/completed:" + p.itemId)) {
      const payload: JsonRecord = {turnId: p.turnId, itemId: p.itemId};
      if (this.options.includeAssistantText) payload.text = publicText(p.delta, 3000);
      else payload.characters = typeof p.delta === "string" ? p.delta.length : 0;
      await this.emit("agent.message.delta", payload);
    }
    // Explicit allowlist: no reasoning content/summary, rawResponseItem, tool arguments/results,
    // command output deltas, authentication details, private prompts, or arbitrary provider events.
  }

  private async handleApproval(r: WireRequest): Promise<void> {
    const p = r.params;
    const turnId = asString(p.turnId);
    const itemId = asString(p.itemId);
    if (this.closed || this.disconnected || this.authChanged || this.faulted ||
      p.threadId !== this.state.threadId || !safeIdentifier(turnId) || !safeIdentifier(itemId) ||
      turnId !== this.state.activeTurnId || this.state.phase !== "running" ||
      this.approvalMap.size >= 16) {
      this.transport.respond(r.id, {decision: "cancel"}); return;
    }
    const method = r.method as ApprovalMethod;
    // Never expose proposed policy amendments or approve a session-wide permission.
    // Capture exact essential context for an authenticated OWNER view, separate from public events.
    const details: JsonRecord = {};
    let oversized = false;
    for (const k of ["kind", "command", "cwd", "reason", "grantRoot", "environmentId"]) {
      if (typeof p[k] === "string") {
        const field = p[k] as string;
        if (field.length > 16_000) oversized = true;
        else details[k] = field;
      }
    }
    if (oversized) { this.transport.respond(r.id, {decision: "cancel"}); return; }
    // For file approvals app-server does not include the patch; an item preview must be reviewed
    // by a fuller integration. v0 fails closed on accepting these and network/policy amendments.
    const canAccept = method === "item/commandExecution/requestApproval" &&
      typeof details.command === "string" && details.command.length > 0 &&
      typeof details.cwd === "string" && isAbsolute(details.cwd) &&
      within(this.state.workspaceRoot, resolve(details.cwd)) &&
      p.networkApprovalContext == null && p.proposedNetworkPolicyAmendments == null &&
      p.proposedExecpolicyAmendment == null && p.grantRoot == null && p.additionalPermissions == null &&
      (p.kind == null || p.kind === "command" || p.kind === "humanCommand");
    const approvalId = randomUUID();
    const digest = createHash("sha256").update(JSON.stringify({method, turnId, itemId, details})).digest("hex");
    const timeoutMs = this.options.approvalTimeoutMs ?? 120_000;
    const preview: ApprovalPreview = {
      approvalId, digest, projectId: this.state.projectId, sessionId: this.state.sessionId,
      threadId: this.state.threadId, turnId, itemId, method, details,
      expiresAt: new Date(Date.now() + timeoutMs).toISOString(), canAccept
    };
    const timer = setTimeout(() => {
      void this.serial(async () => {
        const pending = this.approvalMap.get(approvalId);
        if (!pending) return;
        this.approvalMap.delete(approvalId);
        try { this.transport.respond(pending.requestId, {decision: "cancel"}); } catch { /* disconnected */ }
        await this.emit("agent.approval.expired", {approvalId, turnId}, "system");
      }).catch(() => this.fault());
    }, timeoutMs);
    timer.unref();
    this.approvalMap.set(approvalId, {preview, requestId: r.id, timer});
    await this.emit("agent.approval.requested", {approvalId, turnId, itemId, method, expiresAt: preview.expiresAt, canAccept});
  }
  /** Trusted server-side API; Core must ensure only the authorized project owner views this. */
  /** For the owning host. No command text, approval authority or raw request IDs. */
  pendingReviewIds(): string[] {
    return [...this.approvalMap.values()].filter(({preview}) =>
      this.state.phase === "running" && this.state.activeTurnId === preview.turnId &&
      Date.parse(preview.expiresAt) > Date.now()).map(({preview}) => preview.approvalId);
  }
  getPendingApproval(approvalId: string): ApprovalPreview | null {
    const entry = this.approvalMap.get(approvalId);
    return entry ? structuredClone(entry.preview) : null;
  }
  async decideApproval(command: ApprovalCommand): Promise<void> {
    command = {approvalId: command.approvalId, expectedDigest: command.expectedDigest,
      actorId: command.actorId, decision: command.decision};
    return this.serial(async () => {
      this.assertReady();
      if (!(["accept", "decline", "cancel"] as ApprovalDecision[]).includes(command.decision)) throw new Error("Invalid approval decision.");
      const pending = this.approvalMap.get(command.approvalId);
      if (!pending || pending.preview.digest !== command.expectedDigest || Date.parse(pending.preview.expiresAt) <= Date.now() ||
        this.state.phase !== "running" || this.state.activeTurnId !== pending.preview.turnId) throw new Error("Approval no longer matches an active request.");
      if (command.decision === "accept" && !pending.preview.canAccept) throw new Error("This approval cannot be accepted in v0.");
      const allowed = await this.options.authorizeApproval?.({
        ...command, projectId: this.state.projectId, sessionId: this.state.sessionId, threadId: this.state.threadId,
        turnId: pending.preview.turnId, itemId: pending.preview.itemId
      });
      if (allowed !== true) throw new Error("Project owner authorization required.");
      if (this.closed || this.faulted || this.disconnected || Date.parse(pending.preview.expiresAt) <= Date.now() ||
        this.state.activeTurnId !== pending.preview.turnId) {
        throw new Error("Approval expired while authorizing.");
      }
      // Send strictly one-time choices; never acceptForSession, policy amendments or tokens.
      this.transport.respond(pending.requestId, {decision: command.decision});
      clearTimeout(pending.timer);
      this.approvalMap.delete(command.approvalId);
      await this.emit("agent.approval.decisionSent", {approvalId: command.approvalId, turnId: pending.preview.turnId, decision: command.decision}, "system");
    });
  }
  private clearApprovalsForTurn(turnId: string): void {
    for (const [key, value] of this.approvalMap) {
      if (value.preview.turnId === turnId) {
        clearTimeout(value.timer);
        this.approvalMap.delete(key);
      }
    }
  }
  private clearApprovals(): void {
    for (const p of this.approvalMap.values()) clearTimeout(p.timer);
    this.approvalMap.clear();
  }
  /** Disconnecting is not proof of interruption. The persisted thread must be reconciled on resume. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.queueAdvanceAllowed = false;
    await this.transport.close();
    await this.serial(async () => {
      this.clearApprovals();
      if (ACTIVE.has(this.state.phase) || this.state.phase === "uncertain") {
        this.state.phase = "disconnected";
        await this.persist();
      }
    });
  }
}

function reconcile(existing: SessionRecord, thread: JsonRecord): SessionRecord {
  const state = structuredClone(existing);
  // A lost reply after admission is not a queued prompt with a clean retry.
  state.queue.forEach(q => { if (q.status === "dispatching") q.status = "uncertain"; });
  const turns = Array.isArray(thread.turns) ? thread.turns.map(asRecord) : [];
  const status = asRecord(thread.status)?.type;
  const latest = turns.at(-1);
  const completeIds = turns.every(t => safeIdentifier(t?.id)) &&
    new Set(turns.map(t => t?.id)).size === turns.length;
  const running = turns.filter(t => t?.status === "inProgress");
  const active = state.activeTurnId;
  // Only the latest unambiguous history entry can attest to an owned turn.
  // Do not turn a missing response into proof from an earlier completed turn.
  state.phase = "uncertain";
  if (completeIds && status === "active" && running.length === 1 && running[0] === latest &&
    safeIdentifier(latest?.id) && (active === latest.id ||
      (!active && state.pendingStart && state.lastTurnId !== latest.id))) {
    state.activeTurnId = latest.id;
    state.lastTurnId = latest.id;
    delete state.pendingStart;
    state.phase = state.interruptTurnId === latest.id || existing.phase === "cancel-requested"
      ? "cancel-requested" : "running";
    if (state.phase === "cancel-requested") state.interruptTurnId = latest.id;
  } else if (completeIds && status === "idle" && !running.length && !state.pendingStart) {
    const expected = active ?? state.lastTurnId;
    if (expected && latest?.id === expected && TERMINAL.has(String(latest.status)) &&
      (!TERMINAL.has(existing.phase) || existing.phase === latest.status)) {
      state.activeTurnId = null;
      state.lastTurnId = expected;
      state.phase = latest.status as SessionPhase;
      delete state.interruptTurnId;
    } else if (!expected && existing.phase === "idle" && Array.isArray(thread.turns) && !turns.length) {
      state.phase = "idle";
    }
  }
  state.updatedAt = new Date().toISOString();
  return state;
}

/** Internal constructor boundary shared by explicitly live and fixture entry points. */
export async function connectCodex(
  options: AdapterOpenOptions,
  mode: RunMode,
  homeBinding: string,
  createTransport: () => AppServerTransport,
  authorizationKind: "cli-account" | "fly-connector" | "fixture",
  expectedCodexHome?: string
): Promise<OpenResult<CodexAdapter>> {
  let rpc: AppServerTransport | undefined;
  let attemptedThread = false;
  try {
    if (!principalOptionsValid(options)) throw new OpenFailure("configuration", "Valid project, worker and absolute workspace are required.");
    const cwd = await realpath(options.workspaceRoot);
    if (!(await stat(cwd)).isDirectory()) throw new OpenFailure("configuration", "Workspace is not a directory.");
    const normalized = {...options, workspaceRoot: cwd};
    let existing: SessionRecord | undefined;
    if (options.resumeSessionId) {
      existing = await options.store.load(options.resumeSessionId);
      if (!existing || !validSessionRecord(existing) || existing.projectId !== options.projectId ||
        existing.workerId !== options.workerId || existing.workspaceRoot !== cwd ||
        existing.homeBinding !== homeBinding || existing.mode !== mode) {
        throw new OpenFailure("resume-not-owned", "Session is not owned by this project and managed worker.");
      }
    }
    if (!authorized(options.beforeConnect)) throw new OpenFailure("authorization", "Worker authorization expired.");
    rpc = createTransport();
    // Resume replay may follow its response in the same stdout chunk. Retain bounded,
    // allowlisted messages until the owned thread metadata has been verified.
    const backlog: Array<{notification: WireNotification} | {request: WireRequest}> = [];
    let backlogOverflow = false, backlogBytes = 0;
    const exceedsBacklog = (message: WireNotification | WireRequest) =>
      backlog.length >= 128 || (backlogBytes += Buffer.byteLength(JSON.stringify(message))) > 8 * 1024 * 1024;
    let bootDisconnected = false;
    rpc.onNotification = n => {
      if (!OBSERVABLE.has(n.method) || n.method === "account/rateLimits/updated") return;
      // Drop private reasoning and other unknown item types before storing replay.
      if ((n.method === "item/started" || n.method === "item/completed") && !ITEM_TYPES.has(String(asRecord(n.params.item)?.type))) return;
      if (exceedsBacklog(n)) backlogOverflow = true; else backlog.push({notification: n});
    };
    rpc.onRequest = r => {
      if (!APPROVAL_METHODS.has(r.method) || exceedsBacklog(r)) {
        if (APPROVAL_METHODS.has(r.method)) backlogOverflow = true;
        rpc!.reject(r.id, -32601, "Server request not supported during setup.");
      } else backlog.push({request: r});
    };
    rpc.onDisconnect = () => { bootDisconnected = true; };
    const initialized = asRecord(await rpc.request("initialize", {
      clientInfo: {name: "agent-merlin", title: "Agent Merlin", version: "0.1.0"},
      capabilities: {experimentalApi: false, requestAttestation: false, optOutNotificationMethods: [
        "item/reasoning/textDelta", "item/reasoning/summaryTextDelta", "item/reasoning/summaryPartAdded", "rawResponseItem/completed"
      ]}
    }));
    if (!initialized || !asString(initialized.userAgent)) throw new OpenFailure("protocol", "App-server initialization response not recognized.");
    if (expectedCodexHome && initialized.codexHome !== expectedCodexHome) {
      throw new OpenFailure("configuration", "App-server did not confirm the dedicated Codex home.");
    }
    rpc.notify("initialized");
    const account = asRecord(await rpc.request("account/read", {refreshToken: false}));
    const identity = asRecord(account?.account);
    const recognizedAccount = identity && ["apiKey", "chatgpt", "amazonBedrock", "gcp"].includes(String(identity.type));
    // Fly's connector configuration is operator-confirmed, not inferred from a blank account.
    // A completed real turn is still required before claiming inference was verified.
    if (!account || (!recognizedAccount && !(authorizationKind === "fly-connector" && account.requiresOpenaiAuth === false))) {
      throw new OpenFailure("authorization", "Codex authorization is unavailable; configure the worker explicitly.");
    }
    const params = readyParams(cwd);
    if (!authorized(options.beforeConnect)) throw new OpenFailure("authorization", "Worker authorization expired.");
    attemptedThread = true;
    const thread = requireThreadResponse(
      await rpc.request(existing ? "thread/resume" : "thread/start", existing
        ? {...params, threadId: existing.threadId, excludeTurns: false}
        : {...params, ephemeral: false}),
      cwd
    );
    const threadId = asString(thread.id)!;
    if (!safeIdentifier(threadId)) throw new OpenFailure("protocol", "Invalid thread identity.");
    if (existing && threadId !== existing.threadId) throw new OpenFailure("resume-not-owned", "App-server resumed a different thread.");
    const state: SessionRecord = existing ? reconcile(existing, thread) : {
      schema: 1, provider: "codex", mode, sessionId: randomUUID(), projectId: options.projectId,
      workerId: options.workerId, workspaceRoot: cwd, homeBinding, threadId,
      activeTurnId: null, lastTurnId: null, phase: "idle", queue: [], updatedAt: new Date().toISOString()
    };
    await options.store.save(state);
    if (backlogOverflow || bootDisconnected) throw new OpenFailure("transport", "App-server setup replay was incomplete; resume explicitly.");
    const adapter = new CodexAdapter(normalized, rpc, state, identity?.type === "chatgpt");
    // The adapter now owns the validated thread. Enqueue immediate replay before any
    // subsequent traffic; only its exact thread is admitted by notification handlers.
    for (const entry of backlog) {
      if ("notification" in entry) rpc.onNotification?.(entry.notification);
      else rpc.onRequest?.(entry.request);
    }
    await adapter.announce(Boolean(existing));
    return {status: "available", mode, verification: mode === "fixture" ? "fixture" : "handshake-only", adapter};
  } catch (error) {
    await rpc?.close().catch(() => {});
    if (attemptedThread && options.beforeConnect) {
      return {status:"unavailable", mode, threadOutcome:"unknown",
        reason:error instanceof OpenFailure ? error.reason : "transport",
        message:"The thread request may have reached the worker. Reconcile before doing more work."};
    }
    if (error instanceof OpenFailure) return unavailable(mode, error.reason, error.message);
    if (error instanceof RpcFailure) return unavailable(mode,
      error.kind === "remote" && error.code === -32601 ? "unsupported" : error.kind === "protocol" ? "protocol" : "transport",
      "App-server setup failed. Inspect the worker configuration before attempting a live turn.");
    return unavailable(mode, "session-unavailable", "Managed worker/session setup failed. No prompt was submitted.");
  }
}

/**
 * Live entry point requires an explicitly configured, separately authorized worker.
 * It never signs in, acquires credentials, starts a personal Codex session, or falls back to fixtures.
 */
export async function openManagedCodex(options: LiveOpenOptions): Promise<OpenResult<CodexAdapter>> {
  if (options.authorization?.confirmed !== true || !["cli-account", "fly-connector"].includes(options.authorization.kind)) {
    return unavailable("live", "disabled", "Managed Codex is disabled until the operator authorizes its worker and model usage.");
  }
  try {
    if (!principalOptionsValid(options) || !isAbsolute(options.workerHome) || !isAbsolute(options.codexHome)) {
      return unavailable("live", "configuration", "Absolute, dedicated worker and Codex homes are required.");
    }
    const cwd = await realpath(options.workspaceRoot);
    const home = await realpath(options.workerHome);
    const codexHome = await realpath(options.codexHome);
    if (!(await stat(home)).isDirectory() || !(await stat(codexHome)).isDirectory() ||
      home === await realpathSafeProcessHome() || !within(home, codexHome) || within(cwd, home) || within(home, cwd) ||
      within(cwd, codexHome) || codexHome === home) {
      return unavailable("live", "configuration", "Worker home and Codex home must be dedicated and separate from the project and process home.");
    }
    const env: NodeJS.ProcessEnv = {PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", HOME: home, CODEX_HOME: codexHome, LANG: "C.UTF-8"};
    for (const [key, value] of Object.entries(options.providerEnv ?? {})) {
      // Only trusted deployment configuration, no inheritance of Core's environment or loader options.
      if (!/^(OPENAI_|ACCESS_TOKEN$|AZURE_OPENAI_|HTTPS_PROXY$|HTTP_PROXY$|NO_PROXY$|FLY_|SPRITE_)/.test(key)) {
        return unavailable("live", "configuration", "Provider environment contains a disallowed key.");
      }
      env[key] = value;
    }
    const binding = createHash("sha256").update(home + "\0" + codexHome + "\0" + options.authorization.kind).digest("hex");
    return connectCodex({...options, workspaceRoot: cwd}, "live", binding, () => new StdioAppServer(
      options.binary ?? "codex", ["app-server"], {cwd, env, timeoutMs: options.requestTimeoutMs}
    ), options.authorization.kind, codexHome);
  } catch {
    return unavailable("live", "configuration", "Isolated worker directories could not be verified.");
  }
}
async function realpathSafeProcessHome(): Promise<string> {
  // Metadata only. Never read personal history or authentication files.
  const home = resolve(process.env.HOME ?? "/nonexistent");
  return realpath(home).catch(() => home);
}
