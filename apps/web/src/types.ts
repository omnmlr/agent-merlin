/** v0 frontend mirror. Integration will import @merlin/protocol once merged. */
export type Data = Record<string, unknown>;
export type SurfaceKind = 'preview' | 'simulator' | 'document' | 'tool' | 'media' | 'activity';
export interface Project { id: string; title: string; revision: number }
export interface ActionDescriptor { id: string; label: string; inputSchema: Data; mutates: boolean }
export interface ArtifactRef { id: string; kind: string; uri: string; sha256?: string; revision: number }
export interface Surface {
  id: string; projectId: string; kind: SurfaceKind; title: string; revision: number;
  state: Data; actions: ActionDescriptor[]; artifact?: ArtifactRef
}
export interface Selection {
  projectId: string; surfaceId: string; objectId: string; surfaceRevision: number; properties: Data
}
export interface WorkspaceEvent {
  id: string; projectId: string; timestamp: string; source: 'user'|'merlin'|'agent'|'system';
  type: string; payload: Data; seq?: number
}
export interface ActionRequest {
  id: string; projectId: string; surfaceId: string; actionId: string; expectedRevision: number; input: Data
}
export interface Requirement {
  id: string; projectId: string; title: string; status: 'proposed'|'approved'|'superseded'; evidenceIds: string[]; spec: Data
}
export interface WorkspaceSnapshot {
  project: Project; surfaces: Surface[]; events: WorkspaceEvent[]; requirements: Requirement[];
  latestSeq?: number; sessions?: unknown[]; role?: 'owner'|'collaborator'|'viewer'
}
export type LinkStatus = 'connecting'|'live'|'reconnecting'|'offline'|'fixture';
export interface WorkspaceClient {
  readonly mode: 'api'|'fixture';
  listProjects(): Promise<Project[]>;
  createProject(title: string): Promise<Project>;
  getProject(id: string): Promise<WorkspaceSnapshot>;
  eventsSince(id: string, after: number): Promise<WorkspaceEvent[]>;
  appendEvent(projectId: string, type: string, payload: Data): Promise<WorkspaceEvent>;
  applyAction(request: ActionRequest): Promise<Surface | undefined>;
  proposeRequirement(projectId: string, title: string, spec: Data, evidenceIds: string[]): Promise<Requirement>;
  approveRequirement(projectId: string, requirementId: string): Promise<Requirement>;
  subscribe(projectId: string, after: number, onEvent: (event: WorkspaceEvent) => void, onStatus: (status: LinkStatus) => void): () => void;
}
export function asData(value: unknown): Data {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
}
export function stringOf(value: unknown, fallback = ''): string { return typeof value === 'string' ? value : fallback; }
export function finiteOf(value: unknown, fallback = 0): number { return typeof value === 'number' && Number.isFinite(value) ? value : fallback; }
export function isEvent(value: unknown): value is WorkspaceEvent {
  const e = asData(value);
  return typeof e.id === 'string' && typeof e.projectId === 'string' && typeof e.timestamp === 'string' &&
    typeof e.type === 'string' && ['user','merlin','agent','system'].includes(String(e.source)) &&
    e.payload !== null && typeof e.payload === 'object' && !Array.isArray(e.payload);
}
