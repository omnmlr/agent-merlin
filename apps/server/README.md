# Agent Merlin Core (v0)

This package provides a working **local fixture** HTTP/WebSocket/SSE service with a durable SQLite workspace and typed, server-owned actions. It does not claim a live Codex, WorkOS, Fly.io or other provider connection.

## Run and test

Node.js 22.13+ with built-in node:sqlite and TypeScript type stripping is required. From repository root:

```sh
npm install --ignore-scripts
npm run typecheck --workspace @merlin/server
npm run test --workspace @merlin/server
export MERLIN_AUTH_MODE=local-fixture
export MERLIN_OWNER_TOKEN="$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64url"))')"
export MERLIN_DB_PATH=merlin.sqlite
npm run start --workspace @merlin/server
```

The standalone service listens on 127.0.0.1:8787 by default. You may set MERLIN_PORT, MERLIN_DB_PATH, and MERLIN_HOST (loopback **only** in local fixture mode). MERLIN_ALLOWED_ORIGINS contains exact comma-separated development origins; localhost and 127.0.0.1:5173 are the built-in development defaults. No credential is supplied by the package. If needed, configure distinct MERLIN_COLLABORATOR_TOKEN and MERLIN_VIEWER_TOKEN (random values at least 16 characters). They map to fixture-collaborator and fixture-viewer; the owner maps to fixture-owner. These identities still need project membership; authenticating is not owner authorization.

Example calls in a separate terminal with your generated token:

```sh
curl -s http://127.0.0.1:8787/health
curl -s -H "Authorization: Bearer $MERLIN_OWNER_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Local synthetic project"}' http://127.0.0.1:8787/api/projects
# Substitute the returned project.id in the following:
curl -s -H "Authorization: Bearer $MERLIN_OWNER_TOKEN" \
  -H 'Content-Type: application/json' -d '{}' \
  http://127.0.0.1:8787/api/projects/PROJECT_ID/fixture/bootstrap
```

The counter is a real deterministic fixture (increment, rename, inspect), not a fake coding-agent result. The integrated example-service supplies the richer message-service fixture: use the owner-only `fixture/bootstrap-message` route or the root `npm run demo:seed` helper. The actual backend reducer runs on Core, not in a hardcoded UI animation.

## HTTP

Every project route requires a member of that project. Users outside a project receive the same 404 as a nonexistent project. Viewers read only; collaborators may direct work, invoke registered actions, and propose requirements; owners approve requirements and grant membership. The owner is protected from reassignment.

| Endpoint | Result / request |
|---|---|
| GET /health | ok, authMode, fixture; no credentials or private project state |
| GET /api/whoami | authenticated principal and mode |
| GET /api/projects | {projects} including current role |
| POST /api/projects | {title} -> {project}; identity needs create permission |
| GET /api/projects/:id | {project, role, surfaces, events, requirements, sessions, latestSeq}; recent 100 events ordered |
| GET /api/projects/:id/events?after=N&limit=500 | {events, latestSeq, hasMore}; strict ordered sequence cursor, max 500/page |
| POST /api/projects/:id/events | {type:"user.feedback",payload:{...},clientEventId?}; returns {event,replayed}. Source always user; optional client ID deduplicates exact retries |
| POST /api/projects/:id/actions | {id,projectId,surfaceId,actionId,expectedRevision,input} -> {id,surface,result,event,replayed} |
| POST /api/projects/:id/requirements | {title,evidenceIds,spec} -> {requirement,event}; proposed only; evidence must reference existing in-project event IDs |
| POST /api/projects/:id/requirements/:rid/approve | {} -> {requirement,event,replayed}; owner only, no duplicate approval event |
| GET /api/projects/:id/members | {members}; owner only |
| POST /api/projects/:id/members | {subjectId,role:"collaborator" or "viewer"}; owner only |
| GET /api/projects/:id/stream?after=N | authenticated SSE event replay followed by live events |
| POST /api/projects/:id/fixture/bootstrap | {surfaceId?}; local fixture only, owner only, real counter surface |
| POST /api/projects/:id/fixture/bootstrap-message | {surfaceId?}; local fixture only, owner only, idempotently creates the shared synthetic reservation surface |
| POST /api/projects/:id/fixture/surfaces | full v0 Surface with state.fixture:true and pre-registered fixture actions; owner only |
| POST /api/projects/:id/fixture/sessions | explicit fixture:... adapter, observable IDs/status; owner only |
| POST /api/projects/:id/fixture/sessions/:sid/status | {expectedRevision,status,threadId?,turnId?,metadata?}; synthetic managed session only |

Errors are {error:{code,message,details?}} (e.g. stale_revision, stale_selection, idempotency_conflict, forbidden, unauthenticated). A mutating action either commits the new state, incremented revision, event and durable receipt together or rolls them all back. Repeating the same request ID/content from the same actor returns the saved receipt, even if the surface subsequently advances; changing its content is a 409.

For visual selection, send:

```json
{
  "type": "user.selection",
  "payload": {
    "selection": {
      "projectId": "PROJECT_ID",
      "surfaceId": "SURFACE_ID",
      "objectId": "element-id",
      "surfaceRevision": 0,
      "properties": {"label":"Counter"}
    }
  }
}
```

user.feedback can include this selection and text. Core checks exact project and surface revision before accepting new evidence. It preserves the user's observed properties but does **not** assert these are ground truth; the renderer/intent verifier must resolve the object and independently verify the claim. General feedback/direction may have no selection. Approved requirements are immutable in this slice; approval does not mean an executable assertion has already passed.

## Live protocol

- WebSocket: /api/live?projectId=ID&after=N sends each committed Event as one JSON text frame, ordered by per-project seq. For server-side clients use Authorization: Bearer. For browsers with an explicitly authorized token, use subprotocols ["merlin.v0", "bearer."+base64url(UTF-8 token)]; the response negotiates only merlin.v0. Never put tokens in a URL. Injected external auth may verify a cookie/session instead.
- SSE: /api/projects/ID/stream?after=N supports authenticated fetch streaming and Last-Event-ID if after is absent. Messages are named merlin; id is seq; data is the full Event JSON. Keepalive comments are not events.
- On reconnect send the last consumed seq, not the project revision. The GET events page is available for backfill. A cursor ahead of the current log is rejected. Slow consumers may disconnect and replay. Nothing is broadcast before its database transaction commits. The socket itself is read-only: edits use role- and revision-checked HTTP.
- Project revision and surface revision track state changes; event seq is a separate monotonically increasing sequence. Recent snapshot events are not a substitute for a full replay when requested.

## Adapter boundary

```ts
import { CoreStore, createCoreServer, createFixtureAuthenticator } from '@merlin/server';
const store = new CoreStore('/private/path/workspace.sqlite');
// The host supplies its authenticator. This example uses the explicit local fixture only.
const auth = createFixtureAuthenticator([{id:'fixture-owner',token: process.env.MERLIN_OWNER_TOKEN!,canCreateProject:true}]);
const core = createCoreServer({store,auth});
// Trusted, in-process adapter interfaces (not arbitrary public commands):
// core.registerSurface(projectId, fullSurface, expectedRevisionOrNull)
// store.appendInternalEvent(projectId, 'agent', 'agent.progress', observablePayload)
// store.createSession(projectId, {adapter, threadId, turnId?, metadata?})
// store.updateSession(projectId, sessionId, {expectedRevision, status, threadId?, turnId?, metadata?})
```

Pass additional server-owned actions as a Map<string, RegisteredAction> to createCoreServer. A RegisteredAction is {mutates:boolean,handle(input,surface):{state?:JsonObject,result:JsonObject}}. The handler receives a frozen snapshot, must be synchronous and bounded, and cannot make external side effects inside the SQLite transaction. Generated shell code should execute in a separate authorized worker, not here. For a mutating action the handler returns the new state; Core controls the revision, checks the registered descriptor's schema and emits the committed event. For non-mutating actions it returns only result.

The integrated Core cross-checks the shared `@merlin/protocol` surface, action, event, selection, requirement and revision boundaries while retaining its stricter authorization, transaction, payload and endpoint-specific guards. Its local action schema subset remains deliberately bounded (object/array/string/number/integer/boolean/null, properties/required/additionalProperties, items, bounds, enum/const, title/description); unsupported keywords fail closed. The broader shared schema support is not an automatic expansion of accepted Core actions.

## Safety / limits (important)

- Local fixture auth is not WorkOS. The exported server factory supports an injected external Authenticator, but the standalone CLI refuses to start without explicit local-fixture mode. A real WorkOS verifier, session authorization strategy and allowed production origins must be connected and independently tested before use beyond loopback. External mode does not install fixture endpoints or handlers.
- The store is single-process: durable disk survives restart; in-process streams see each write in commit order. Multiple independent Core processes writing the same SQLite DB would require a separate durable broadcast/polling bridge. No claim of distributed consensus.
- Generated programs/HTML run outside this trusted Core. Artifact URIs are inert references, not permission to fetch/render them. No shell execution route, default public credential, provider account operation, or outbound connector call exists here. The core rejects known credential keys and private-reasoning event types/fields from trusted adapter events, but adapters must still redact secrets and never upload real personal data without authorization.
- A cancelled-request state is not a confirmed cancellation. Managed-session statuses are durable and validated. Only the authorized adapter should report actual completion/failed/cancelled state in real usage. Local fixture sessions test transition rules only.
- Tests run actual localhost HTTP, WebSocket and SSE endpoints, reopen a file-backed SQLite database, and launch the standalone entry point. They use random ephemeral fixture credentials and synthetic data; no public endpoint, paid inference or live sponsor is invoked.

## Managed Codex wiring (explicit opt-in)

This server now connects the actual `@agent-merlin/agent-adapters` package, including its turn-bound queue/steer/interrupt extension. The managed routes are **disabled by default**. There is no automatic model call, no arbitrary desktop-session attach, and no fallback from live to a fixture. Start creates a managed thread, not a prompt or a claim of completed work.

### API — owner-only

All paths below start with `/api/projects/:projectId`; authenticate with the existing Core mechanism. Nonmembers cannot discover a session in another project. Collaborators/viewers may subscribe to that project's bounded activity events, but cannot call these managed-agent control/state/approval routes. Each POST requires a unique `requestId`; retrying the exact same completed request returns a historical receipt with `replayed:true` (use GET for current state). Reusing an ID with different scope/content is rejected. Pending or ambiguous requests are never automatically replayed.

| Method / path | JSON body | Meaning |
|---|---|---|
| GET /agents | — | {enabled,mode,workers,agents}; discover only the project's operator-configured worker IDs. |
| POST /agents | {requestId,workerId} | Open a new managed thread on the configured dedicated worker. |
| GET /agents/:sessionId | — | {agent} including observed phase, active/last turn ID, queue IDs/status, mode and connection. |
| POST /agents/:sessionId/submit | {requestId,prompt} | Submit a turn only when no active turn exists. |
| POST /agents/:sessionId/steer | {requestId,prompt,expectedTurnId} | Steer precisely the confirmed running turn; mismatch is rejected inside the adapter serializer before RPC. |
| POST /agents/:sessionId/queue | {requestId,prompt,expectedTurnId} | Queue against precisely the active turn; cannot silently start a new turn if that ID has become stale. |
| POST /agents/:sessionId/interrupt | {requestId,expectedTurnId} | Request cancellation of that turn. Acknowledgment is **not** terminal confirmation. |
| POST /agents/:sessionId/advance | {requestId} | Explicitly advance a queued prompt when permitted by observed turn state. |
| POST /agents/:sessionId/cancel-queued | {requestId,submissionId} | Remove only an undispatched queued submission. |
| POST /agents/:sessionId/detach | {requestId} | Close the managed worker connection and retain session state. A detached running turn is **not** proof it stopped. |
| POST /agents/:sessionId/resume | {requestId} | Explicitly reattach the exact durable, owned session and reconcile the provider's thread state. |
| GET /agents/:sessionId/approvals/:approvalId | — | {approval} with the exact pending command context, digest, expiry, thread/turn/item IDs and canAccept. Owner only; non-cached. |
| POST /agents/:sessionId/approvals/:approvalId/decide | {requestId,expectedDigest,decision} | One-time accept/decline/cancel bound to that actual active approval. Does not accept unsupported file-change/network/policy amendments. |

A successful control POST responds with `{operation,result,agent,replayed}`. Submit/steer/queue results include disposition, submissionId and turnId; cancellation returns the adapter's acknowledgement/outcome, not a fabricated completion. Stale turns return 409 `turn_mismatch`. An operation with an ambiguous admission returns 409 `managed_operation_uncertain`; an exact retry remains 409 `operation_uncertain` until the user explicitly inspects/reconciles the state. Do not substitute a new request ID merely to repeat potentially accepted work. Restore the existing session instead.

The managed state uses the adapter phase (idle, starting, running, cancel-requested, completed, failed, interrupted, disconnected, uncertain). Connection is attached, detached or lost. When detached, phase is **last observed**, not a claim of continued activity. `providerVerified` is false for synthetic fixtures, detached connections, and initial live handshakes; only a completed real live turn on a current connection can verify it.

Managed progress uses the existing authenticated SSE/WebSocket and event cursor. Core validates the exact adapter event type/source and scope, strips private session fields, and atomically stores a normalized public snapshot plus event. Such events carry `payload.adapterEventId` and `payload.adapterTimestamp` alongside the Core-generated ID, sequence and timestamp. The trusted legacy synthetic event API cannot manufacture those managed provenance markers. Raw assistant text, prompts, commands, diffs, credentials and private reasoning are not streamed. `agent.session.detached` is a Core-generated lifecycle record. Do not treat any of these as authoritative surface or requirement receipts.

### Explicit local synthetic fixture (no model usage)

First launch Core in ordinary local fixture auth mode, create a synthetic project, save the returned project ID, then stop Core. Configure a **dedicated** disposable work directory and private sibling state directory outside the Core repository (this example uses a newly created temporary directory). Keep the same Core SQLite database and fixture owner identity across restarts.

```sh
demo_root="$(mktemp -d)"
mkdir -m 700 "$demo_root/workspace" "$demo_root/private-state"
export MERLIN_MANAGED_AGENT_MODE=fixture
export MERLIN_MANAGED_PROJECT_ID='<ID of the existing synthetic owner project>'
export MERLIN_MANAGED_WORKSPACE_DIR="$demo_root/workspace"
export MERLIN_MANAGED_STATE_DIR="$demo_root/private-state"
npm run start --workspace @merlin/server
```

The loopback CLI will wire the real adapter's explicit `openFixtureCodex` testing entry point to its deterministic **synthetic** app-server subprocess. POST /agents with workerId `fixture-worker`, then submit a synthetic prompt. The fixture actually writes `preview.html` into the disposable workspace, emits bounded item/turn events and persists its synthetic thread state. It is not live Codex. Its private trace records synthetic inputs; never use personal information, real credentials or sensitive footage with this test mode. To test steering/queue/cancel, submit `hold` then use the current turn ID; steering with `finish` completes the test fixture. To test the one-time approval route, use synthetic prompt `approve`. No mode is selected implicitly.

The service holds an exclusive `.merlin-managed-core.lock` in the private state directory, and Core permits one durable managed session per dedicated workspace. A second Core instance cannot attach to it. On clean shutdown the adapter is disconnected, snapshot retained and lease released. A crash can leave a lease; an operator must independently confirm the old Core/worker is no longer running and reconcile its state before recovering the lease. Never delete a lock simply because a managed request timed out. This is intentionally single-Core-process on one filesystem, not a cross-host distributed lease. Private queued prompts are retained only in the adapter's private FileSessionStore outside the repository; SQLite stores sanitized public state and hashed request receipts. Adapter event replay across a process crash is best effort; reattachment reconciles the durable owned thread without automatic submission.

### Future live worker configuration

The standalone CLI does **not** turn on live managed mode. The trusted host can inject `managedAgents: {mode:'live', stateDirectory, workers, authorizeLiveOperation}` into createCoreServer only with an external Authenticator. Worker records contain operator-selected project/workspace/worker ID, dedicated worker and Codex homes, an explicitly confirmed provider authorization and optional trusted provider configuration. The browser supplies only worker ID and operation data. The operator callback must affirmatively authorize each actual live operation (including queue permission for a later single dispatch after completed work) for its actor, worker, request fingerprint and exact operation; it defaults to refusal. A connected account does not itself authorize inference spending. No live authorization, WorkOS verification, Fly/Sprite connector qualification, or actual Codex turn has been performed by these tests. Before public exposure use independently verified external auth, approved worker isolation, credential-free worker scope, bounded budgets, explicit action approvals and private project/storage permissions.

The managed HTTP tests run the real adapter's synthetic stdio subprocess, exercise authenticated current/stale turn operations and exact approval digests, verify live WebSocket events are committed in SQLite, test restart/reattach/one-writer denial and ambiguous operation deduplication, and boot the actual standalone CLI with explicit fixture configuration. Live policy refusal is tested without spawning a real provider. Root npm lockfile must be regenerated when integrating this workspace dependency and the separate turn-bound adapter change.
