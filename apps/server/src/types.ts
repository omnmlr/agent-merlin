import type { IncomingMessage, ServerResponse } from 'node:http';
/** Boundary shapes mirror docs/contracts-v0.md. This module is the temporary
 * independent server boundary while the shared @merlin/protocol lane lands. */
export type Json = null | boolean | number | string | Json[] | JsonObject;
export type JsonObject = { [key: string]: Json };
export type Role = 'owner' | 'collaborator' | 'viewer';
export type Source = 'user' | 'merlin' | 'agent' | 'system';
export type SurfaceKind = 'preview' | 'simulator' | 'document' | 'tool' | 'media' | 'activity';
export interface Project { id: string; title: string; revision: number }
export interface ActionDescriptor { id: string; label: string; inputSchema: JsonObject; mutates: boolean }
export interface ArtifactRef { id: string; kind: string; uri: string; sha256?: string; revision: number }
export interface Surface { id: string; projectId: string; kind: SurfaceKind; title: string; revision: number; state: JsonObject; actions: ActionDescriptor[]; artifact?: ArtifactRef }
export interface Selection { projectId: string; surfaceId: string; objectId: string; surfaceRevision: number; properties: JsonObject }
export interface Event { id: string; projectId: string; timestamp: string; source: Source; type: string; payload: JsonObject; seq: number }
export interface ActionRequest { id: string; projectId: string; surfaceId: string; actionId: string; expectedRevision: number; input: JsonObject }
export interface Requirement { id: string; projectId: string; title: string; status: 'proposed' | 'approved' | 'superseded'; evidenceIds: string[]; spec: JsonObject }
export type SessionStatus = 'queued' | 'running' | 'awaiting_approval' | 'cancel_requested' | 'cancelled' | 'completed' | 'failed';
export interface ManagedSession { id: string; projectId: string; adapter: string; threadId: string | null; turnId: string | null; status: SessionStatus; revision: number; metadata: JsonObject }
export interface Principal {
  id: string;
  canCreateProject: boolean;
  /** Verified identity namespace. Absent for legacy local fixtures/external adapters. */
  authScope?: string;
  /** Provider membership is a privilege ceiling, never a project grant. */
  roleCeiling?: Role;
}
export interface Authenticator {
  mode: 'local-fixture' | 'external';
  provider?: 'workos-authkit-staging' | 'private-owner-review';
  /** Cookie-authenticated deployments require a fixed, exact same-origin ingress. */
  browserOrigin?: string;
  reauthorizeStreams?: boolean;
  assertRequest?(request: IncomingMessage, upgrade: boolean): void;
  handleAuth?(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean>;
  canGrantMember?(actor: Principal, subjectId: string, role: 'collaborator' | 'viewer'): Promise<boolean>;
  authenticate(headers: Readonly<Record<string, string | string[] | undefined>>): Promise<Principal | null> | Principal | null;
  /** Optional restriction against assigning memberships to unknown fixture identities. */
  knownSubject?(id: string): boolean;
}
export interface ProjectView { project: Project; role: Role; surfaces: Surface[]; events: Event[]; requirements: Requirement[]; sessions: ManagedSession[]; latestSeq: number }
export interface ActionOutcome { state?: JsonObject; result: JsonObject }
export type ActionHandler = (input: Readonly<JsonObject>, surface: Readonly<Surface>) => ActionOutcome;
export interface RegisteredAction { mutates: boolean; handle: ActionHandler }
export interface ActionReceipt { id: string; surface: Surface; result: JsonObject; event: Event; replayed: boolean }


/** The private adapter record stays in FileSessionStore. Core stores only
 * this bounded public snapshot and the operator-owned worker binding hashes. */
export interface ManagedAgentSnapshot {
  provider: 'codex';
  mode: 'fixture' | 'live';
  sessionId: string;
  projectId: string;
  workerId: string;
  threadId: string;
  activeTurnId: string | null;
  lastTurnId: string | null;
  phase: 'idle' | 'starting' | 'running' | 'cancel-requested' | 'completed' | 'failed' | 'interrupted' | 'disconnected' | 'uncertain';
  queue: {id:string; status:'queued'|'dispatching'|'uncertain'}[];
  updatedAt: string;
  providerVerified: boolean;
}
export interface ManagedAgentRecord {
  snapshot: ManagedAgentSnapshot;
  ownerId: string;
  bindingHash: string;
  workspaceHash: string;
}
export interface ManagedAgentState extends ManagedAgentSnapshot {
  connection: 'attached' | 'detached' | 'lost';
}
export interface ManagedOperationResponse {
  httpStatus: number;
  body: JsonObject;
}
