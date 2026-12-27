# Integration contract v0

All lanes must use this common boundary (additional fields allowed only via documented extensions). Keep implementation and tests in owned directories; do not modify another lane or root lockfile. Use npm workspaces, Node >=22, TypeScript ESM. Keep packages independently testable. Use real execution for functional claims and explicitly named fixtures for provider-independent tests.

## Data model

- `Project { id: string, title: string, revision: number }`
- `Surface { id: string, projectId: string, kind: 'preview'|'simulator'|'document'|'tool'|'media'|'activity', title: string, revision: number, state: Record<string, unknown>, actions: ActionDescriptor[], artifact?: ArtifactRef }`
- `ActionDescriptor { id: string, label: string, inputSchema: Record<string, unknown>, mutates: boolean }`
- `ArtifactRef { id: string, kind: string, uri: string, sha256?: string, revision: number }`
- `Selection { projectId: string, surfaceId: string, objectId: string, surfaceRevision: number, properties: Record<string, unknown> }`
- `Event { id: string, projectId: string, timestamp: string, source: 'user'|'merlin'|'agent'|'system', type: string, payload: Record<string, unknown>, seq?: number }`
- `ActionRequest { id: string, projectId: string, surfaceId: string, actionId: string, expectedRevision: number, input: Record<string, unknown> }`
- `Requirement { id: string, projectId: string, title: string, status: 'proposed'|'approved'|'superseded', evidenceIds: string[], spec: Record<string, unknown> }`

No arbitrary HTML/JS in trusted Core state. Render generated material in a separate origin/sandbox with a strict host bridge. No arbitrary shell commands on a public endpoint. Every request is scoped to an authenticated owner/project; fixture mode is explicitly local only.

## Initial HTTP boundary (JSON)

- GET /api/projects — list local scoped projects
- POST /api/projects {title} — create a project
- GET /api/projects/:id — project, surfaces, recent events, requirements
- GET /api/projects/:id/events?after=N — ordered event replay
- POST /api/projects/:id/events — validated event append; server assigns id, seq and timestamp
- POST /api/projects/:id/actions — revision-checked action; accept only registered actions
- POST /api/projects/:id/requirements — proposed requirement; approval separate
- POST /api/projects/:id/requirements/:rid/approve — owner only
- WS /api/live?projectId=... — authenticated event stream with reconnect/replay

### Authoritative state and uncompiled feedback

A public client may append user.* events; the server owns the committed
identity, source and sequence. Top-level surface and requirement payload
fields are reserved for state receipts, not ordinary user events. Only
transactional Core mutations emit system surface.created/surface.updated
or server-authored user requirement.proposed/requirement.approved. The
canvas validates the exact source, event type, scope and shared nested
model before applying those receipts. Noncanonical activity, including old
stored descriptive payloads, must never mutate the visible workspace.
Action.completed is observable completion, not a surface update.

For a requirement with spec.kind = uncompiled-feedback, the exact spec is
{kind, direction, selection}. It cites exactly one committed in-project
user.feedback event containing the same text and the same complete
selection, including object ID, surface revision and recorded properties.
Core checks that revision is current in the same transaction as proposal
creation. Approval preserves the previously recorded evidence; if a
surface has advanced, its requirement is historical and not evidence of
current verification. Older unbound records are not executable
verification. A client must not attach a delayed response from selection
A to a different selection B. This validates provenance of user-recorded
claims, not independent proof of rendered properties or an executable
assertion.

Managed agent adapter: start a new managed thread; submit/steer a turn using supported transport; emit progress, artifact changes, completion, failure, approvals. Cancel distinguish requested from confirmed. Resume by persisted adapter/thread/turn IDs. Never expose unsupported attach as completed. Do not expose private chain-of-thought.

Provider integrations: define explicit availability, authenticated connector URL discovery/configuration, scoped permissions, bounded actions, typed errors. No hidden fixture fallback. No external service access, signup, spend, deployment, or public share from initial lanes.

Local integration may use deterministic labeled synthetic fixtures (not a real Codex run). The first live test requires actual credentials and verification.

## Product constraints

The real UI should feel like a calm, minimal, adaptive creative workspace, not a dashboard of artificial metrics. Build the functional interaction shell; leave final styling, animation and typography decisions open for review. Every public demo uses original/synthetic assets, no user data.
