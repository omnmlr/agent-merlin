export type JsonRecord = Record<string, unknown>;
export type RpcId = number | string;
export type SessionPhase = "idle" | "starting" | "running" | "cancel-requested" |
  "completed" | "failed" | "interrupted" | "disconnected" | "uncertain";
export type RunMode = "live" | "fixture";
export type SubmissionMode = "start" | "steer" | "queue";
/** Bind a steer or queue to the turn the user saw. A bound request must never start a fresh turn. */
export interface SubmitOptions {
  mode?: SubmissionMode;
  expectedTurnId?: string;
  /** Only start on this exact quiescent predecessor, including null for a new session. */
  expectedPreviousTurnId?: string | null;
  /** Synchronous, trusted host fence inside the adapter serializer. Never from RPC input. */
  beforeDispatch?: () => boolean;
}
export class DispatchExpiredError extends Error {
  readonly code = "DISPATCH_EXPIRED";
  constructor() { super("The scoped command is no longer authorized."); }
}
export type InterruptResult = "requested" | "already-terminal" | "uncertain";
export class TurnMismatchError extends Error {
  readonly code = "TURN_MISMATCH";
  constructor() {
    super("Expected turn is no longer active; refresh the session.");
    this.name = "TurnMismatchError";
  }
}
export type ApprovalDecision = "accept" | "decline" | "cancel";

export interface AgentEvent {
  id: string;
  projectId: string;
  timestamp: string;
  source: "agent" | "system";
  type: string;
  payload: JsonRecord;
}
export interface QueuedSubmission {
  id: string;
  prompt: string;
  status: "queued" | "dispatching" | "uncertain";
}
export interface SessionRecord {
  schema: 1;
  provider: "codex";
  mode: RunMode;
  sessionId: string;
  projectId: string;
  workerId: string;
  workspaceRoot: string;
  homeBinding: string;
  threadId: string;
  activeTurnId: string | null;
  lastTurnId: string | null;
  phase: SessionPhase;
  /** Retained across transport loss until this exact turn is confirmed terminal. */
  interruptTurnId?: string;
  pendingStart?: true;
  observedTotalTokens?: number;
  queue: QueuedSubmission[];
  updatedAt: string;
}
/** ACP adapters can implement this same application-facing contract when available. */
export interface SessionSnapshot {
  provider: "codex" | "acp";
  mode: RunMode;
  sessionId: string;
  projectId: string;
  workerId: string;
  threadId: string;
  activeTurnId: string | null;
  lastTurnId: string | null;
  phase: SessionPhase;
  queue: Array<Pick<QueuedSubmission, "id" | "status">>;
  updatedAt: string;
  providerVerified: boolean;
}
export interface SessionStore {
  load(sessionId: string): Promise<SessionRecord | undefined>;
  save(record: SessionRecord): Promise<void>;
}
export interface SubmitResult {
  disposition: "started" | "steered" | "queued";
  submissionId: string;
  turnId: string | null;
}
export interface ApprovalPreview {
  approvalId: string;
  digest: string;
  projectId: string;
  sessionId: string;
  threadId: string;
  turnId: string;
  itemId: string;
  method: "item/commandExecution/requestApproval" | "item/fileChange/requestApproval";
  details: JsonRecord;
  expiresAt: string;
  canAccept: boolean;
}
export interface ApprovalCommand {
  approvalId: string;
  expectedDigest: string;
  actorId: string;
  decision: ApprovalDecision;
}
export type ApprovalAuthorizer = (request: ApprovalCommand & {
  projectId: string; sessionId: string; threadId: string; turnId: string; itemId: string;
}) => boolean | Promise<boolean>;

export interface ManagedAgentAdapter {
  snapshot(): SessionSnapshot;
  submit(prompt: string, options?: SubmitOptions): Promise<SubmitResult>;
  interrupt(expectedTurnId?: string, beforeDispatch?: () => boolean): Promise<InterruptResult>;
  advanceQueue(): Promise<SubmitResult | null>;
  cancelQueued(submissionId: string): Promise<boolean>;
  close(): Promise<void>;
}
export interface AdapterOpenOptions {
  projectId: string;
  workerId: string;
  /** Operator-selected, isolated project workspace; never taken from a raw browser request. */
  workspaceRoot: string;
  store: SessionStore;
  resumeSessionId?: string;
  onEvent?: (event: AgentEvent) => void | Promise<void>;
  /** Recheck current host grant before opening transport and admitting the thread. */
  beforeConnect?: () => boolean;
  /** Only the authenticated Core service should implement this authorization callback. */
  authorizeApproval?: ApprovalAuthorizer;
  requestTimeoutMs?: number;
  approvalTimeoutMs?: number;
  /** Public assistant-message text is omitted by default; enable only in a private project stream. */
  includeAssistantText?: boolean;
}
export interface LiveOpenOptions extends AdapterOpenOptions {
  authorization?: { confirmed: true; kind: "cli-account" | "fly-connector" };
  /** Existing dedicated Codex home, configured by an operator; not a personal shared history directory. */
  codexHome: string;
  /** Dedicated OS home used by the child process. */
  workerHome: string;
  binary?: string;
  /** Explicit operator configuration only. Never pass credentials from an untrusted request. */
  providerEnv?: Record<string, string>;
}
export type UnavailableReason = "disabled" | "configuration" | "transport" | "authorization" |
  "unsupported" | "resume-not-owned" | "session-unavailable" | "protocol";
export type OpenResult<T extends ManagedAgentAdapter = ManagedAgentAdapter> =
  { status: "available"; mode: RunMode; verification: "handshake-only" | "fixture"; adapter: T } |
  { status: "unavailable"; reason: UnavailableReason; message: string; mode: RunMode; threadOutcome?: "unknown" };

export function asRecord(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as JsonRecord : null;
}
export function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}
export function isRpcId(value: unknown): value is RpcId {
  return typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value));
}
