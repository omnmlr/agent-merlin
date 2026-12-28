import type { ActionRequest, ArtifactRef, Event, JsonRecord, Requirement, Selection } from '@merlin/protocol';
import type { ReplayDriver } from '@merlin/intent';
import type { Agent, Catalog, Fact, Proposal, Suggestion, Workspace } from './boundary.ts';
import type { DispatchFence, Schedule, SchedulingPolicy } from './scheduler.ts';

export type Anchor = { surfaceId: string; revision: number; objectId?: string };
export type Phase = 'queued' | 'running' | 'stopping' | 'waiting' | 'verified' | 'review' | 'completed'
  | 'blocked' | 'unknown' | 'regressed' | 'failed' | 'superseded' | 'cancelled';
export interface Job {
  id: string;
  order: number;
  request: Exclude<Proposal, { kind: 'show' }>;
  target: Anchor | null;
  selection?: Selection;
  sourceArtifact?: ArtifactRef;
  toolBinding?: string;
  blockedBy?: string[];
  assignment?: { workerId: string; resource: string };
  managed?: import('./managed.ts').ManagedTask;
  controlIssue?: 'reconcile_session' | 'unmatched_turn';
  after: string[];
  replaces?: string;
  phase: Phase;
  reason?: string;
  sessionId?: string;
  threadId?: string;
  turnId?: string;
  edits: { id: string; text: string; delivered: boolean }[];
  attempt: number;
  expected: Fact[];
  evidence?: {
    revision: number;
    verdict: 'passed' | 'failed' | 'blocked' | 'needs_review';
    details: string[];
    reviewId?: string;
    reviewEventId?: string;
    human?: 'pending' | 'approved' | 'rejected';
    artifactRevision?: number;
    verificationId?: string;
    bundleSha256?: string;
    measurements?: { objectId: string; property: string; actual: Fact['value']; passed: boolean }[];
    actions?: { actionId: string; expectedRevision: number; resultRevision: number }[];
  };
  intentId?: string;
  interruptRequested?: boolean;
  stoppingFor?: 'stop' | 'replace';
  acknowledgedRevision?: number;
}

export interface Question {
  id: string;
  text: string;
  choices: Proposal[];
  basis: string;
}

export interface ToolProposal {
  kind: 'tool-proposal';
  capability: string;
  surfaceId?: string;
  inputSchema: JsonRecord;
  authorization: 'unregistered';
  effect: 'unknown';
}

type Instruction = { prompt: string; target: Anchor | null; selection: Selection | null };
type Managed =
  | { kind: 'open'; workerId: string }
  | { kind: 'resume'; sessionId: string; threadId: string }
  | ({ kind: 'submit'; sessionId: string; threadId: string } & Instruction)
  | ({ kind: 'steer'; sessionId: string; threadId: string; expectedTurnId: string } & Instruction)
  | { kind: 'interrupt'; sessionId: string; threadId: string; expectedTurnId: string };

export type Command = {
  requestId: string; projectId: string; projectRevision: number; jobId: string; basis: string;
  fence?: DispatchFence;
  capability?: string;
  previousTurnId?: string | null;
  review?: import('./managed.ts').ReviewedPlan;
} & (Managed | { kind: 'action'; request: ActionRequest });

export type Receipt =
  | { status: 'rejected'; requestId: string; code: 'denied' | 'stale' | 'unavailable' | 'invalid' }
  | { status: 'unknown' }
  | { status: 'accepted'; requestId: string; agent: Agent; turnId?: string }
  | { status: 'applied'; requestId: string; event: Event };

export type Next =
  | { kind: 'dispatch'; command: Command }
  | { kind: 'verify'; jobId: string; intentId: string; basis: string }
  | { kind: 'ask'; question: Question }
  | { kind: 'blocked'; reason: string; jobId?: string }
  | { kind: 'quiet'; reason: string }
  | ToolProposal;

export interface State {
  version: 1;
  schedule?: Schedule;
  projectId: string;
  actorId: string;
  workspace: Workspace | null;
  lastUserSeq: number;
  focus: { surfaceId: string; mode: 'inspect' | 'edit' | 'compare' | 'timeline' } | null;
  selection: Selection | null;
  goalId: string | null;
  jobs: Job[];
  protections: Fact[];
  proposals: (Suggestion & { conflicts: string[] })[];
  intents: Requirement[];
  proposedAgainst: { id: string; basis: string }[];
  question: Question | null;
  speech: { utterance: number; part: number; closed: boolean; anchor: string } | null;
  pending: Command | null;
  uncertain: Command[];
  resumeSession: string | null;
  paused: boolean;
  changedAt: number;
  observedAt?: number;
  planning: string | null;
  alerts: { code: string; jobId?: string; at: number }[];
  /** An ordered hint stream. A newer hint fences dispatch until a canonical read covers it. */
  frontier: number;
}

export interface ModelContext {
  text: string;
  focus: Anchor | null;
  goal: { id: string; task: string } | null;
  jobs: { id: string; phase: Phase; skill: string }[];
  surfaces: { id: string; kind: string; revision: number }[];
  workers: { skill: string; busy: boolean }[];
  tools: { capability: string; surfaceId: string }[];
  protectedFields: string[];
}
export interface Model {
  suggest(context: ModelContext, signal: AbortSignal): Promise<unknown>;
}

export type Maybe<T> = T | Promise<T>;
export interface Host {
  readonly actorId?: string;
  readonly projectId?: string;
  read(signal: AbortSignal): Maybe<Workspace>;
  execute(command: Command, signal: AbortSignal): Maybe<Receipt>;
  /** Authoritative admission lookup. No automatic retry of a missing receipt. */
  lookup?(command: Command, signal: AbortSignal): Maybe<Receipt>;
  /** Independent driver in a separate, deterministic sandbox. */
  isolate?(pin: { projectId: string; surfaceId: string; intentId: string; revision: number;
    projectRevision: number; artifact: ArtifactRef },
    signal: AbortSignal): Maybe<{ driver: ReplayDriver; initialRevision: number; review?: Event; close?(): Maybe<void> }>;
}

export interface Options {
  projectId: string;
  actorId: string;
  catalog: Catalog;
  host: Host;
  database: string;
  /** Opt in to an exclusive durable managed-work grant on a private local journal. */
  scheduling?: SchedulingPolicy;
  authorize?: (request: { actorId: string; command: Command; revision: number }, signal: AbortSignal) => Maybe<boolean>;
  model?: Model;
  now?: () => number;
  timeoutMs?: number;
}
