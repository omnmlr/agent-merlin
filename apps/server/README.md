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
