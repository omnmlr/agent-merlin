# Agent Merlin Core (v0)

This package provides a working **local fixture** HTTP/WebSocket/SSE service with a durable SQLite workspace and typed, server-owned actions. It also has an opt-in WorkOS AuthKit staging authentication adapter, verified against mocked provider APIs and independently signed test JWTs. It does not claim a qualified live Codex, WorkOS, Fly.io or other provider connection.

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

- Local fixture auth is not WorkOS. The CLI requires explicit local fixture or WorkOS staging configuration; neither is a default public deployment. External mode does not install fixture endpoints or handlers. WorkOS's actual staging credential, issuer, HTTPS callback, organizations/roles and revocation must still be qualified separately before relying on the adapter.
- The store is single-process: durable disk survives restart; in-process streams see each write in commit order. Multiple independent Core processes writing the same SQLite DB would require a separate durable broadcast/polling bridge. No claim of distributed consensus.
- Generated programs/HTML run outside this trusted Core. Artifact URIs are inert references, not permission to fetch/render them. No shell execution route or default public credential exists here. The explicitly configured WorkOS staging adapter can contact only the documented authentication, session, membership and JWKS endpoints. The core rejects known credential keys and private-reasoning event types/fields from trusted adapter events, but adapters must still redact secrets and never upload real personal data without authorization.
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
| POST /agents/:sessionId/submit | {requestId,prompt,selection} | Submit the original instruction and exact verified selection (or null) only when no active turn exists. |
| POST /agents/:sessionId/steer | {requestId,prompt,selection,expectedTurnId} | Steer precisely the confirmed running turn; mismatch is rejected inside the adapter serializer before RPC. |
| POST /agents/:sessionId/queue | {requestId,prompt,selection,expectedTurnId} | Queue against precisely the active turn; cannot silently start a new turn if that ID has become stale. |
| POST /agents/:sessionId/interrupt | {requestId,expectedTurnId} | Request cancellation of that turn. Acknowledgment is **not** terminal confirmation. |
| POST /agents/:sessionId/advance | {requestId} | Explicitly advance a queued prompt when permitted by observed turn state. |
| POST /agents/:sessionId/cancel-queued | {requestId,submissionId} | Remove only an undispatched queued submission. |
| POST /agents/:sessionId/detach | {requestId} | Close the managed worker connection and retain session state. A detached running turn is **not** proof it stopped. |
| POST /agents/:sessionId/resume | {requestId} | Explicitly reattach the exact durable, owned session and reconcile the provider's thread state. |
| GET /agents/:sessionId/approvals/:approvalId | — | {approval} with the exact pending command context, Core-bound digest, expiry, thread/turn/item IDs, adapterCanAccept and effective canAccept. Owner only; non-cached. |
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

The service holds an exclusive `.merlin-managed-core.lock` in the private state directory, and Core permits one durable managed session per dedicated workspace. A second Core instance cannot attach to it. On clean shutdown the adapter is disconnected, snapshot retained and lease released. A crash can leave a lease; an operator must independently confirm the old Core/worker is no longer running and reconcile its state before recovering the lease. Never delete a lock simply because a managed request timed out. This is intentionally single-Core-process on one filesystem, not a cross-host distributed lease. Private queued prompts are retained only in the adapter's private FileSessionStore outside the repository; SQLite stores sanitized public state, hashed request receipts and a separate owner-private instruction admission journal; keep that database and its backups private. Adapter event replay across a process crash is best effort; reattachment reconciles the durable owned thread without automatic submission.

### Future live worker configuration

The standalone CLI does **not** turn on live managed mode. The trusted host can inject `managedAgents: {mode:'live', stateDirectory, workers, authorizeLiveOperation}` into createCoreServer only with an external Authenticator. Worker records contain operator-selected project/workspace/worker ID, dedicated worker and Codex homes, an explicitly confirmed provider authorization and optional trusted provider configuration. The browser supplies only worker ID and operation data. The operator callback must affirmatively authorize each actual live operation (including queue permission for a later single dispatch after completed work) for its actor, worker, request fingerprint and exact operation; it defaults to refusal. A connected account does not itself authorize inference spending. No live authorization, live WorkOS qualification, Fly/Sprite connector qualification, or actual Codex turn has been performed by these tests. Before public exposure use independently verified external auth, approved worker isolation, credential-free worker scope, bounded budgets, explicit action approvals and private project/storage permissions.

The managed HTTP tests run the real adapter's synthetic stdio subprocess, exercise authenticated current/stale turn operations and exact approval digests, verify live WebSocket events are committed in SQLite, test restart/reattach/one-writer denial and ambiguous operation deduplication, and boot the actual standalone CLI with explicit fixture configuration. Live policy refusal is tested without spawning a real provider. The root npm lockfile must be regenerated by integration whenever a workspace dependency changes.


## WorkOS AuthKit staging (explicit opt-in; not yet live-qualified)

The staging adapter uses the documented [AuthKit authorization-code endpoint](https://workos.com/docs/reference/authkit/authentication/get-authorization-url), [code exchange](https://workos.com/docs/reference/authkit/authentication/code), [access-token validation](https://workos.com/docs/authkit/sessions), [JWKS](https://workos.com/docs/reference/authkit/session-tokens/jwks), [session API](https://workos.com/docs/reference/authkit/session), and [organization membership API](https://workos.com/docs/reference/authkit/organization-membership/list). The HTTP paths and snake-case request shapes also follow the [official Node SDK source](https://github.com/workos/workos-node/tree/main/src/user-management). Direct server-side REST calls use a pinned HTTPS API host, fixed paths, no redirects, bounded response/timeout handling, and an API key only on the server; JOSE is used for cryptographic and registered-claim verification, not a homegrown JWT decoder. The existing `packages/integrations` WorkOS capability helper is not the browser HTTP authority: this Core adapter requires live session/membership confirmation, explicit scope, and cookie request guards. No SDK or provider account is instantiated in fixture mode.

### Operator setup before a real staging check

1. In the **staging** WorkOS application, select or create approved test organization(s) and actual organization roles. Record their immutable organization IDs and exact primary role slugs. Do not treat possession of an email address, an email domain, or a general WorkOS membership as project authorization.
2. Obtain the staging client ID and staging API key (`sk_test_...`) through the approved secret channel. Do not paste a key or actual access/refresh token into this repository, a prompt, browser JavaScript, any VITE_ variable or console output. Set the access-token duration in WorkOS to **at most five minutes** and obtain the exact configured expected issuer from the application's OpenID discovery/configuration. With WorkOS's default client-ID issuer mode, metadata is available at `https://api.workos.com/user_management/<clientId>/.well-known/openid-configuration`; with an alternate issuer mode obtain the exact configured issuer independently. Never copy an unverified JWT's issuer into the trusted verifier configuration.
3. Use a dedicated HTTPS staging origin. Serve the browser app and forward `/auth/*`, `/api/*` (including WebSocket upgrades and unbuffered SSE), and `/health` to Core at that **same origin** through the trusted TLS ingress. Register the exact redirect URI `<origin>/auth/callback` in WorkOS; never introduce a wildcard. This lane does not deploy the ingress or frontend. Do not put authorization headers, cookies, callback query strings, provider responses or client keys into access logs. Keep the Core listener private behind the ingress.
4. Set a **separate private staging SQLite path**. Retain a backup before migrating any existing DB. Explicitly map WorkOS role slugs to maximum local project privileges. Only the configured role(s) mapped to owner can create a project; a provider owner-level role does not grant access to other owners' projects. The owner of an existing project is never reassigned through an HTTP membership call.
5. Set the following environment variables using the actual staging values via runtime secret configuration; all examples below are placeholders, not working provider credentials:

| Name | Value |
|---|---|
| MERLIN_AUTH_MODE | workos-staging |
| MERLIN_WORKOS_CLIENT_ID | actual staging client ID |
| MERLIN_WORKOS_API_KEY | staging key stored as a server secret |
| MERLIN_WORKOS_EXPECTED_ISSUER | exact trusted issuer obtained independently as above |
| MERLIN_WORKOS_APP_ORIGIN | exact HTTPS ingress origin (no trailing slash) |
| MERLIN_WORKOS_ORGANIZATION_IDS | comma-separated explicitly enrolled organization IDs |
| MERLIN_WORKOS_ROLE_MAP | JSON object, e.g. `{"merlin-owner":"owner","merlin-editor":"collaborator","merlin-reader":"viewer"}` if these are actual configured slugs |
| MERLIN_WORKOS_SUCCESS_PATH | optional fixed application path, default `/` |
| MERLIN_DB_PATH | explicit private staging database path |
| MERLIN_MANAGED_AGENT_MODE | disabled (default); no managed fixture/live mode through this staging CLI |
| MERLIN_ALLOWED_ORIGINS | leave unset (configured staging origin only), or set precisely that one origin |

Run `npm run start --workspace @merlin/server` with this configuration. The CLI rejects missing credentials, production keys, fixture token mixing, synthetic managed workers, non-HTTPS origins, and broad CORS allowlists. It does not attempt live login at startup; `/health` describes configured mode, not proof of provider connectivity. Authorization state lives in memory for one Core process; a restart invalidates pending login flows safely.

### Browser contract

| Request | Result |
|---|---|
| GET `/auth/login?organizationId=<configured org>` | 303 to the fixed AuthKit origin, OAuth state and S256 PKCE challenge; omit organizationId only if exactly one organization is enrolled. |
| GET `/auth/callback?code=...&state=...` | Consumes browser-bound one-time state before token exchange. Verifies the JWT's issuer, RS256 key/signature, client ID, subject, session, organization, primary role, issued/expiration times, and exact requested organization; also checks active provider session and membership. Sets Secure, HttpOnly, host-only session cookie; 303 to fixed configured app path. |
| GET `/api/whoami` | `{principal:{id,authScope,roleCeiling,canCreateProject},authMode:"external",authProvider:"workos-authkit-staging"}`; no raw provider access/refresh token or email. |
| POST `/auth/logout` | Same-origin only. Clears local cookies and attempts to revoke the verified current provider session. If provider revocation fails, local cookie is still cleared and the failure is returned, not falsely reported as a global sign-out. |

Use same-origin browser requests with cookies (e.g. `fetch('/api/projects',{credentials:'same-origin'})`). All mutating API requests must contain exact app Origin and, when supplied, same-origin Fetch Metadata; WebSocket upgrades require exact app Origin. Use `new WebSocket('wss://<configured-origin>/api/live?...','merlin.v0')` and browser cookies, not bearer subprotocols or tokens in URLs. SSE uses the same cookie. The token must not be made accessible through JavaScript, localStorage or a client-generated identity header. Redirects are fixed operator paths rather than request parameters. The pending login cookie is random, browser-bound and Lax to permit the cross-site OAuth callback; the session cookie is a short-lived signed access token. This CLI does not retain refresh tokens: on expiry, reenter the login flow. Invalid/expired cookies are cleared on local logout; they cannot authenticate. Revoking a previously expired provider session requires provider-side session management.

### Tenant authorization

- A verified WorkOS organization + issuer/application namespace determines an immutable scope. The user subject derives from that scope and their verified WorkOS user ID; the same user in different organizations has distinct Merlin subjects.
- SQLite schema v4 retains that scope for newly created projects. Pre-existing v2/local projects retain NULL scope. No implicit migration of old data into a WorkOS tenant is performed. Each HTTP read/write/stream requires a matching scope **and** specific project membership; extra WorkOS organizational roles alone cannot discover projects.
- Effective project role is the intersection of the persisted project ACL, the signed token's primary mapped role, and the currently returned active organization membership's primary role. A downgrade cannot retain earlier owner control, and a provider-side upgrade cannot elevate an older signed token. Unmapped or inactive roles, missing/suspended/revoked/expired/impersonated sessions, unknown issuer/client or custom audience, and malformed/provider failure responses reject access. Owner-only managed control/state/approval endpoints use this same effective role check, but actual agent operations still require independent operator configuration and authorization. There is no live managed operation enabled by this mode.
- An owner can grant only collaborator or viewer rights to a subject in the **same verified tenant** whose current WorkOS primary role permits at least that level. The subject ID is obtained from authenticated `/api/whoami`, not typed email addresses. The grantor is rechecked after the target lookup and before the grant commits. An independent durable project ACL remains necessary even for users enrolled in the same organization.
- Each protected HTTP request verifies the active provider session and membership. Cookie-authenticated live feeds recheck before new event delivery and on a five-second idle heartbeat; they close on failed verification rather than keep streaming. No stale authorization cache is used. For requests already admitted, a later remote revocation cannot retroactively undo an atomic DB commit or guarantee cancellation of an already authorized running worker.
- This deliberately conservative staging implementation uses list-session/list-membership calls rather than provider events/webhooks or refresh rotation. Provider session scans are limited to five pages; inability to confirm the exact active session denies access. Multiple Core processes would require shared one-time login state and a cross-process event feed, and production scale needs edge rate limits, provider quota/load testing, observability and an explicitly designed refresh strategy. Do not expose the staging login route directly on a public production app.

### Verification state

Automated tests use locally generated RSA keys and mock the documented WorkOS REST/JWKS endpoints; **no real WorkOS account, token exchange, user, organization, role, revocation, inference, payment, signup or deployment is exercised by them**. Actual localhost HTTP includes single-use callback races, PKCE binding, state expiry, signature/issuer/client/expiry/audience/role denials, tenant isolation, stale-role authorization, CSRF/logout, WS/SSE session revocation, schema migration and CLI startup. HTTP tests assert secure cookie attributes; the real HTTPS browser cookie round trip is a separate qualification.

Before calling WorkOS integrated live: configure the actual staging application and trusted HTTPS ingress, verify an approved synthetic test sign-in end-to-end, verify a different organization/member cannot read that project, downgrade/revoke one staging test session using approved account administration, confirm ongoing streams close, and check the deployed browser's cookie, callback and origin behavior. No fixture result substitutes for that live qualification.


## Managed approval lineage (Core authority, v1)

For submit/steer/queue, send the **original** instruction text in `prompt` and the exact current `Selection` object (or explicit `null`) in `selection`. Do not append a client-generated selection block or send an alleged sourceEventId, submissionId, originalInstruction, or provenance field. Live mode requires the selection field explicitly; old local fixture callers without it are treated as workspace-level directions (null selection). The usual requestId and exact expectedTurnId requirements remain. Core validates selection and builds the actual provider input itself.

A selection is verified only when its project, surface ID, object ID, revision and entire properties match the server-owned surface. A trusted renderer can register a revisioned object manifest in `surface.state.selectableObjects`, an object keyed by stable object IDs with each value equal to its canonical property dictionary. The actual message-service fixture derives the known message-case object and properties from the committed observation in `surface.state.turns`. An arbitrary DOM click, browser-only property dictionary, unregistered object, cross-project selection or stale revision cannot prove canonical context. Such a prompt request fails before a provider call. For a generic live preview, the trusted render/capture integration must publish the corresponding manifest; there is no synthetic fallback for missing live evidence.

The sole source authority is a **private** SQLite v4 instruction-source event, generated by Core inside the pending managed-operation transaction and bound to authenticated owner, project/session/thread, request ID, operation, expected turn, exact instruction, canonical selection and provider-input fingerprint. Its `sourceEventId` is an opaque UUID in the private journal, not a public event cursor. Ordinary `user.managed-intent`, selection and feedback events have no admission authority; no arbitrary client event can substitute for this source. The private journal is never serialized into project snapshots, activity, ordinary HTTP events, SSE/WS, public managed-operation receipts or non-owner responses. The database remains operator-private data (including WAL and backups); it stores the original instruction in plaintext for an authenticated owner's later review. Protect the storage directory/backup/access and do not send credentials as prompt content.

Core commits the exact resulting adapter submission ID, disposition and initial turn ID together with the operation receipt only when the corresponding trusted, project/session/thread-scoped adapter admission event is already durable. Pending/ uncertain operations or missing/ambiguous sources cannot authorize a later approval. An admitted queue has a null initial turn ID; either automatic or explicit queue dispatch is attributed only when a unique later canonical `agent.turn.accepted` event contains that precise queued submission ID and actual turn ID. The durable mapping is reconstructed after restart from these private-source and canonical-adapter rows, never from the latest message, current turn alone or an in-browser receipt. A previously terminated/expired/restarted provider approval is not resurrected: only an actual current pending request can be reviewed. Any admitted or potentially admitted steer on the same turn makes unique instruction attribution unavailable; a new approval review requires an unambiguous turn. This is exact turn admission provenance, not a claim that a specific model tool request was logically justified by the instruction. The human still reviews the exact command and scope and authorizes one decision only.

Owner-only noncached `GET /api/projects/:projectId/agents/:sessionId/approvals/:approvalId` now supplies:

```json
{
  "approval": {
    "approvalId": "APPROVAL_ID",
    "digest": "CORE_CONTEXT_DIGEST_64_HEX",
    "projectId": "PROJECT_ID",
    "sessionId": "SESSION_ID",
    "threadId": "THREAD_ID",
    "turnId": "ACTUAL_TURN_ID",
    "itemId": "ITEM_ID",
    "method": "item/commandExecution/requestApproval",
    "details": {"command": "echo synthetic-approval", "cwd": "/dedicated/synthetic-workspace"},
    "expiresAt": "2026-12-27T06:00:00.000Z",
    "adapterCanAccept": true,
    "canAccept": true,
    "context": {
      "status": "verified",
      "originalInstruction": "Inspect the selected element",
      "selection": null,
      "requestId": "ORIGINAL_REQUEST_ID",
      "submissionId": "ACTUAL_ADAPTER_SUBMISSION_ID",
      "sourceEventId": "PRIVATE_CORE_EVENT_ID",
      "turnId": "ACTUAL_TURN_ID"
    }
  }
}
```

The previous public approval event's `canAccept` is the adapter capability; compare it to the preview's **adapterCanAccept**. The preview's effective `canAccept` is true only if both adapter capability and current verified private context permit it. Otherwise context is `{status:"unavailable",reason:"missing_admission"|"ambiguous_turn"|"stale_selection"|"unverified_approval"}` and effective accept is false. Owner may still decline or cancel the exact current pending request. Unsupported approval methods/patches remain non-acceptable.

The browser should render only the authoritative `context` from that private preview, not a local tab-memory instruction or user event. Review the exact active session/thread/turn/item/approval/expiry and current digest, and require `context.status==='verified'` and effective `canAccept` for Accept. Re-fetch the current preview before deciding without silently substituting a changed digest. The Core digest commits to both the real adapter digest and the verified private context; the raw adapter digest is **not** sufficient for an HTTP decision. Any stale or changed selection, steering ambiguity or incomplete lineage invalidates acceptance. During the actual adapter serializer callback Core checks the current owner authentication/tenant/project role and recomputes the pending scoped digest. The worker still enforces the active turn, expiry and exact underlying digest before sending a one-time decision. No decision is automatically retried after an uncertain outcome. A provider-side revocation cannot retroactively unsend a previously admitted turn or revoke earlier authorized queue admission; no new approval is granted to a revoked owner, and manual control requests re-check ownership at admission.

The synthetic HTTP tests use the actual fixture subprocess and exercise a canonical selected-object prompt (fixture's test recognizer allows instruction plus appended context), wire-observed exact submission, mismatched selector/properties/revision/project and forged source rejection, private WS/SSE/HTTP redaction, stale approval digest denial, exact auto-queued and restart/reattach/advance lineage, ambiguous steering, absent pre-v4 source, and role downgrade during the actual approval authorizer callback. No real Codex account, prompt or provider credential is accessed. This change does not independently qualify live WorkOS authentication, a live renderer manifest or provider inference/approvals.
