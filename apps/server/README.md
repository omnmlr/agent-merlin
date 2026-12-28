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

### Dedicated same-origin private staging web entry point

The normal development build, public standalone fixture and authenticated
staging build are intentionally distinct. From the reviewed pinned release
with dependencies installed, build the stage output separately:

```sh
npm run build:staging -w @merlin/web
```

This builds `apps/web/dist-staging` (not `dist`, not a public Site) and records
a bounded SHA-256 inventory in `staging-manifest.json`. The build rejects a
mixed public-fixture flag. It never needs a WorkOS key or any VITE secret.
The recorded PCM worklets are self-hosted static JavaScript assets, not
executable data URLs. The operator must build from the actual reviewed
release; the inventory checks exact bytes, not a signature proving a
maliciously replaced release is trusted.

The existing Core CLI serves the dedicated static staging shell together with
its actual `/auth/*`, `/api/*` (including WS/SSE), and `/health` only when
`MERLIN_STAGING_WEB=1`. Use the existing `MERLIN_AUTH_MODE=workos-staging`
and all WorkOS variables above, one explicitly enrolled organization, fixed
success path `/`, private staging DB, and the provider secret delivered to
the server through a trusted channel. No fixture token, model, managed agent,
custom action, preview/evidence or Intelligence fixture authority is enabled
by this shell. Existing sponsor mode remains separately operator-controlled
and disabled for initial login qualification. The directory is fixed relative
to the release, not browser/operator environment path input.

Only exact manifest-pinned regular index, reviewed assets, brand SVGs and
fonts are read at startup into a bounded in-memory snapshot (64 files,
2 MiB/file, 8 MiB total). No links, unexpected files, path traversal, dynamic
filesystem resolution, source maps, SPA catch-all, manifest download or
runtime generated artifact execution. Static files are nonprivate app bytes,
and the private project APIs still verify current WorkOS session, tenant and
effective role. Restrictive CSP, permissions policy, no-store and framing
denial are set; microphone permission remains confined to this origin.
The configured raw `Host` must match the exact HTTPS origin for every
request and WebSocket upgrade. Forwarded host and Fly identity headers do
not authorize or change app identity.

The staging UI first verifies `/api/whoami` through the existing secure cookie,
shows explicit sign-in at the fixed `/auth/login` if no valid session, never
instantiates/seeds the local fixture or exposes a local bearer field (even
with `?fixture=1`). If identity confirmation fails, the private UI is
unmounted; visible-tab focus and 15-second rechecks preserve this boundary.
The actual API/stream checks remain authoritative. Sign-out closes the local
private view first, uses the existing exact-origin `POST /auth/logout` and
does not follow an untrusted redirect or claim a remote revoke if the
outcome cannot be confirmed. Secure cookies never enter browser JS.
Staging access tokens do not refresh in this slice, so re-enter sign-in on
expiry.

### Ingress qualification (separate manual gate)

Core itself serves private HTTP behind an independently reviewed TLS ingress.
Keep the default loopback listener for local behind-proxy development. Fly's
[service URL guide](https://docs.fly.io/sprites/concepts/services) documents
that a registered HTTP service must listen on `0.0.0.0` **inside its isolated
Sprite**. The existing external-auth bind setting allows that only when the
operator has independently verified the intended isolated Sprite, private
admin-only URL, no public access/service grants, reviewed cap and trusted
service mapping. The staging shell neither creates the service nor changes
ingress, spend limits, network policies, account permissions or secret stores.
Do not run the wildcard listener on an ordinary local or publicly reachable
host, and do not make a Sprite public to repair sign-in. Local test listener
is loopback only.

Set `MERLIN_WORKOS_APP_ORIGIN` to the one actual exact reviewed private HTTPS
browser origin, and register exactly that origin's `/auth/callback` in the
WorkOS staging application. Do not add wildcard redirects or use a real
origin different from what the browser sees. Verify that the private ingress
preserves raw Host, exact browser Origin, path/query, app Cookie/Set-Cookie and
redirects, unbuffered SSE and WebSocket upgrades. Its own Fly admin browser
session gates initial access, not WorkOS project identity. A browser must be
authorized at both layers. If the cross-site AuthKit return is intercepted,
rewritten, loses the state cookie, reaches a different Host, or requires
public exposure/extra grants, **hold**. Do not trust a caller-controlled
forwarded header, relax CSRF, move a token in a URL or synthesize membership.
See [WorkOS staging environments](https://workos.com/docs/authkit/environments)
and [session verification](https://workos.com/docs/authkit/sessions).

Local server tests exercise the exact static route and the existing signed
synthetic WorkOS authorization-code/state/PKCE, project/role/tenant, logout
and denial paths. The explicit `npm run test:browser:staging -w @merlin/web`
requires a sandbox-capable Chromium, OpenSSL, and certutil available locally.
It runs actual compiled staging UI against a separate local TLS ingress with
a disposable test-only CA/NSS database (no system trust modification or
disabled certificate checks), records the mocked hosted return without
following external authorization Location, and verifies real local HTTPS
Secure HttpOnly cookie, exact-origin owner mutation, session revocation and
logout. Every provider response is synthetic. A real private Fly URL,
actual cross-site AuthKit login, account membership, egress, proxy and live
provider operation are **not** established by these local tests. Verify
those separately with exact current owner and approval; no public deployment
or sponsor inference is authorized by this entry point.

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

## Sponsor host authority (Box, Pinecone, Deepgram)

Core now optionally composes the actual `@merlin/integrations` SponsorWorkflows adapters. It is **disabled by default**; the standalone CLI now supports the explicit server-owned operator configuration below. No browser request can configure a gateway, connector account, folder, index, model, policy or provider secret. The host is explicitly supplied by the trusted application through `createCoreServer({store,auth,sponsorHost})`, using `SponsorHostConfig` exported by this package.

An operator configuration contains a fixed mode, exact project/owner bindings, qualified gateways, scalar connector configuration, hard input caps, per-provider operation/bytes/records/audio/speech limits, and an explicit authorization callback. Fixture mode requires local fixture authentication, an unscoped synthetic project and injected fixture gateways. Live mode requires external authentication, an already verified tenant-scoped project and native (not injected) gateway objects. No automatic discovery, fixture fallback, credential extraction, billing or health probe occurs. An ambiguous binding, missing provider connector, unavailable or false policy, expired role/session, or unverified tenant fails closed. A configured `mode:"live"` or a provider flag is not evidence of a successful provider request. Actual live provider connectivity, dashboard configuration, expenditure policy and end-to-end qualification remain separate operator work.

### Durable authority

- SQLite schema v5 adds private sponsor admissions, usage, canonical artifact approvals, immutable pins, memory grants, voice sources and consent tables. The authenticated project tenant (or a distinct local fixture owner-derived tenant) and actual project owner scope every row. All HTTP sponsor reads/writes require current effective owner role, including WorkOS provider role ceiling. Collaborators/viewers cannot discover private operation receipts or content.
- One exact (project, tenant, requestId) row is atomically claimed before provider dispatch. The resource fence also reserves each exact artifact and recording revision, single approved memory-index revision and approved speech reply revision. A same-ID retry or a different-ID retry of fenced work cannot send another provider POST. Success persists bounded evidence; failure after admission conservatively keeps the pending/uncertain fence even if a pre-dispatch check subsequently denies work. A crash leaves a historical pending row, not proof a process remains active. Never clear or bypass a fence to blindly resubmit. Operator reconciliation is required. New explicitly authorized searches and artifact reads have separate request IDs and budget reservations; they are not automatic retries.
- Logical provider-operation budgets are reserved in SQLite, not only the process: operation count, bytes, records, recorded audio milliseconds and speech characters carry over restart and are not refunded on uncertain outcomes. The existing adapter defines one logical Box upload/readback or download/readback operation (bounded GET retries may occur; provider POST is never automatically retried). Configure conservative provider limits separately; logical counters are not monetary prices.
- Every actual workflow passes the authenticated exact actor/project request through the host policy at admit, provider and delivery stages. Owner identity, membership and role are freshly checked around that asynchronous policy, and the existing SponsorWorkflows revalidates canonical records and consent before dispatch/delivery. A revocation during a provider call prevents release of stale/private content but cannot undo an already executed remote operation.
- No sponsor transcript, reply text, raw artifact/audio bytes, private Box IDs/pins, gateway URLs or private consent records are published into ordinary project snapshots, public event/SSE/WS streams or managed-agent activity. Only the owner-authenticated, noncached workflow response and private operation journal provide the bounded evidence. Keep the SQLite DB, its WAL and backups protected. The host stores reply text and consent metadata privately; it does not retain captured WAV bytes or generated transcript/audio output. If a private output response is lost after completion, its exact operation status/evidence can be inspected, but the output is not automatically regenerated.

### Core HTTP routes

All below are relative to `/api/projects/:projectId/sponsors`. Every POST uses bounded JSON. Artifact uploads remain **80 KiB decoded** or a smaller configured cap, and the regular Core JSON ceiling remains **128 KiB**. Only the two exact POST paths `/voice/captures/register` and `/voice/captures/transcribe` have the dedicated larger voice ingress described below. No arbitrary provider requests, remote URLs, file paths or secrets are accepted.

| Method / path | Request / result |
|---|---|
| GET / | Owner-only configured mode, enabled connector flags, durable usage/limits. Disabled mode by default; not a live health assertion. |
| GET /operations/:requestId | Durable owner-only admission status (pending, complete, uncertain) and bounded SponsorEvidence if complete. No provider bytes or private content replay. |
| POST /artifacts/approve | `{surfaceId,expectedSurfaceRevision,filename,mimeType,bytesBase64}`; server verifies current trusted surface ArtifactRef id/revision/kind/SHA-256 and actual bytes, issues exact immutable owner approval ID. |
| POST /artifacts/archive | `{requestId,artifactId,expectedRevision,bytesBase64}`; sends only the previously approved exact digest, validates Box response/readback, inserts a private immutable pin, returns pinId and evidence. |
| POST /artifacts/retrieve | `{requestId,artifactId,expectedRevision}`; retrieves the exact pinned approval revision, checks metadata/hash, returns private bytesBase64 and evidence. |
| POST /artifacts/revoke | `{artifactId,expectedRevision}`; revokes locally, does not delete remote files. An advanced source surface supersedes older artifact approval. |
| GET /memory/sources | Current canonical Core approved requirements, immutable approval-event sequence as revision, title and grant status; no arbitrary provider result is a source. |
| POST /memory/approve | `{requirementId,expectedRevision}`; explicit approval for exporting that exact existing approved requirement to memory. Requirement approval alone is not permission to index. |
| POST /memory/index | `{requestId,requirementId,expectedRevision}`; one canonical approved correction per request, exact title/body derived from the actual requirement approval event. No caller-written memory body. |
| POST /memory/search | `{requestId,query,topK?}`; canonical correction search only, releases currently approved canonical readback records, never stale/revoked/tampered provider copies. |
| POST /memory/revoke | `{requirementId,expectedRevision}`; denies local use/export of the granted revision. Does not claim provider-side deletion; remote deletion needs separately authorized management. |
| POST /voice/captures/register | `{utteranceId,revision,bytesBase64,selfRecorded:true}`; registers actual complete mono 16-bit PCM WAV, derives duration from validated frames and SHA-256, returns consent ID (pending). No user-supplied duration, participant list or raw speaker ID. |
| POST /voice/captures/transcribe | `{requestId,utteranceId,expectedRevision,bytesBase64}`; exact current registered capture, separately granted digest-bound consent; returns private timed transcript/evidence. |
| GET /voice/replies/capability | Exact owner-private read-only **operator-attested fixture or native buffered speech** reply capability described below; not a consent or dispatch grant. |
| POST /voice/replies/approve | `{replyId,revision,text}`; registers the owner's exact approved speech reply; returns digest and pending consent ID. No arbitrary voice/model input. |
| POST /voice/replies/speak | `{requestId,replyId,expectedRevision}`; requires current approved exact reply and active consent; returns private audioBase64, MIME/evidence (2 MiB output cap). |
| POST /voice/consents/grant | `{consentId,sha256,confirm:true}`; authenticated owner explicitly authorizes exact registered digest/revision and purpose; ten-minute expiry. |
| POST /voice/consents/revoke | `{consentId}`; permanently revokes that consent, prevents further dispatch/delivery. New content or expired/revoked consent requires a new registered revision; no silent renewal. |

Artifact source registration is a trusted Core surface publication, not a browser-provided arbitrary remote URI, file path or guessed hash. Approve only a current surface with a real verified SHA-256. Artifact approval/retrieval refuses changed or revoked source state. Memory grants are distinct from canonical requirement approval; they derive bounded text from the exact stored requirement and evidence IDs, reject known credential/private-reasoning fields, stale approval revisions, unapproved requirements and arbitrary caller content. In this slice Pinecone handles approved correction requirements, not arbitrary assets/tools. Index acknowledgement is exactly that (not an independent readback freshness guarantee).

Voice capture registration requires the owner's self-recorded single-speaker declaration. The server measures WAV sample frames; it does **not** verify biometric identity or infer consent from audio. Acoustic speaker labels are explicitly unverified. Do not upload someone else's voice: multi-participant identity/consent, other codecs, streaming speech and voice-agent interaction require a separately qualified capture and consent mechanism. Revocation prevents new release, not retroactive removal of already processed content. The owner sees private speech result and consent-scoped evidence only. Provider defaults and raw credentials are never selected by the HTTP client.

### Owner-private buffered reply capability

Use `GET /api/projects/:projectId/sponsors/voice/replies/capability` before
mounting the explicit owner-authored reply controller. Existing general `deepgram:true`
capability does **not** establish permission for reply synthesis. The separate
response is available only for a current authenticated exact owner, in a
either local synthetic fixture or explicitly enabled WorkOS staging with an exact immutable serving configuration produced by `resolveSponsorOperator` for the very same Core store, and explicit `deepgram.operations` containing `speak-reply`. The WorkOS case additionally requires `allowLiveDispatch:true`, an exact native gateway endpoint, and its pinned current tenant/owner. A generic injected host/policy, cloned configuration, validate-only configuration, or capture/transcribe-only connector cannot advertise reply capability. It has no query parameters.

Example response (identifiers/budgets are illustrative):

```json
{
  "enabled": true,
  "mode": "fixture",
  "authority": "operator-fixture-speak-reply-v1",
  "scope": {"projectId": "actual-project-id", "tenantId": "fixture:actual-owner-derived-scope", "actorId": "fixture-owner"},
  "limits": {"maxChars": 30, "maxAudioBytes": 3244, "maxAudioMs": 100},
  "configuredMaxChars": 30,
  "maxSubmitChars": 20,
  "submitAvailable": true,
  "remaining": {"operations": 2, "bytes": 131, "speechChars": 100}
}
```

The scope comes from the authenticated current owner and operator's canonical
project binding, never caller claims or a browser-derived tenant. The role is
freshly rechecked before releasing the no-store response. `limits.maxChars`
and `configuredMaxChars` are the stable configured per-reply scalar cap.
The fixture audio envelope is the built-in synthetic fixture's fixed 3244-byte/100-ms silent WAV. The separate native response has `mode:"live"`, `authority:"operator-native-speak-reply-v1"` and the existing bounded 2 MiB/60-second validated PCM WAV envelope. This is not a verification or authorization result from the provider. The exact
durable remaining operation, byte and speech-character counters are separate.
`maxSubmitChars` is the conservative usable bound (remaining characters,
configured cap, and six UTF-8 JSON bytes per scalar after the fixed envelope);
it is zero if no operation or safe character budget remains. `submitAvailable`
is true only when that bound is positive. Neither a capability nor this
estimate reserves budget, registers text, grants consent, authorizes an
operation, probes a provider or changes the durable project. The actual
approval, consent and speech workflow still checks every exact request and
reserves its actual serialized usage.

Budget exhaustion returns the same verified scope and stable limits with
`submitAvailable:false`, `maxSubmitChars:0`. This permits current-owner
authority checks for already delivered private results, receipt lookup and
consent revocation without misleading the client into authorizing another
synthesis. A client must block **new** reply submission when unavailable and
not treat exhausted budget as owner revocation. Conversely, when the scope
or exact owner role is not confirmed, fail closed on the private view and
playback; never fall back to a guessed tenant or synthetic/live mode.

Missing auth is 401; collaborators/viewers/current role downgrade are 403,
as are unqualified, validate-only or transcribe-only host bindings (the
`sponsor_reply_unavailable` code for the latter). Foreign nonmember projects
are 404; missing or disabled sponsor configuration is 503. Invalid query
arguments are 400. No provider, policy callback or paid operation is
invoked by discovery. This response carries no credential, gateway address,
transcript, private audio or consent content. No mutation authority or live
qualification is added.

### Verification and remaining qualification

`apps/server/test/sponsor-host.test.ts` runs real loopback Core HTTP against the corrected sponsor package using finite inert transports and a real SQLite DB. It covers default-disabled/role/tenant fences, invalid or missing/ambiguous connectors, canonical Box hash and pin readback, stale/tampered artifact output, uncertain writes and budget across restart, approved requirement revision/export grant and revoked search filtering, actual measured WAV and consented word-timed transcript and speech response, privacy, wrong capture hash/expired consent, late revocation and role downgrade, and native-labeled operator refusal without a network request. These are functional synthetic data-plane paths; no provider account, actual voice recording, external API, deployment, payment, or live inference is used. The actual staging operator must connect and verify approved native binding(s), set expenditure policy and dedicated scoped folders/indexes, and explicitly authorize each intended live operation. A schema migration backup, production quota, authorization/session qualification, broader media ingress and browser consent UX are not completed by this backend lane.


### Dedicated voice capture upload (30 seconds)

The existing registration and transcription routes keep their exact JSON and response shapes. Send uncompressed UTF-8 `application/json` with the standard canonical padded base64 representation (no data-URL prefix or query parameters). On a browser use same-origin cookie authentication (or the established loopback fixture bearer flow); no identity, credentials, account or consent material goes in URL parameters. The caller must be the authenticated current owner of the configured project.

- **Decoded audio cap:** 1,048,576 bytes (1 MiB).
- **Measured duration cap:** 30,000 milliseconds from actual sample frames.
- **Format:** complete RIFF/WAVE, uncompressed mono 16-bit PCM, sample rate 8–48 kHz, consistent byte rate and frame alignment, exactly one PCM format chunk followed by exactly one nonempty data chunk. A canonical 44-byte header with 16 kHz audio fits 30 seconds in 960,044 bytes. At higher rates the byte ceiling can be reached before 30 seconds; 16 kHz mono is recommended.
- **JSON ceiling:** `4 * ceil(decodedByteLimit / 3) + 4096` bytes (hard maximum 1,402,200). Operator-configured smaller audioBytes/audioMs limits tighten the route and measured caps; `GET /sponsors` exposes the effective `voiceCapture:{maxBytes,maxDurationMs,maxJsonBytes}` for an enabled host so a client can respect smaller limits before recording. The independent durable provider budget can additionally deny transcription. These limits do not change other API or artifact endpoints.
- The declared Content-Length, if present, is checked against the hard ceiling before any allocation/provider check. Authentication, project ownership and operator binding are checked before the larger body is consumed, then again after body receipt and before provider dispatch/delivery. For an Expect: 100-continue request, the server waits for this initial owner/size authorization before sending Continue. Chunked requests are incrementally capped before buffering more than the admitted byte limit. Base64 expansion is checked before decoding and the exact decoded byte limit/canonical re-encoding checked afterwards. Oversized input returns 413; malformed PCM, JSON or noncanonical base64 returns 400 (unsupported compression/media type returns 415).
- Register returns only the private measured duration, digest and **pending** consent ID. The owner must explicitly grant consent for the exact digest before transcribing. Do not submit the transcript request until that grant succeeds. Revocation, expiry, wrong hash/revision, changed role or exceeded durable budget deny admission or private delivery. No automatic capture, consent, transcript retry or release is added by the larger upload. Repeat or ambiguous outcomes retain the existing operation and resource fences; the private operation status route never regenerates transcript or audio. Raw captured audio remains in request memory only, not in SQLite, activity or files.

Tests send actual 20- and 30-second synthetic PCM WAVs through Core HTTP and the existing injected Deepgram fixture, exercising exact frame/timing, hash and consent binding, post-receipt role downgrade, revocation during the provider call, duplicate admission, private receipt status, smaller operator limits, oversized declared and chunked-body rejection (including withheld request body/Expect), noncanonical base64 and invalid PCM. Ordinary event, unrecognized voice and artifact paths still reject large JSON at the existing generic ceiling. No real audio, external provider, credentials or spending are used.

## Exact managed-workspace preview (synthetic fixture)

Core can compose the actual `@merlin/workspace-preview` publisher and HTTP handler. It is **off by default**; no public request or standard CLI setting enables a preview host, registers a directory, authorizes a live worker, or chooses an output path. A trusted fixture test/application may supply:

```ts
createCoreServer({
  store, auth, managedAgents,
  previewHost: {
    stagingRoot: '/dedicated/private/merlin-preview-staging',
    canvasOrigin: 'http://127.0.0.1:4711'
  }
});
```

Configure a canonical private staging directory (0700) separate from Core, all managed workspaces and private session storage. The Canvas origin must be exact and, for fixture mode, loopback-only; the trusted ingress must serve `/preview/` and the Canvas under this same origin. The publisher registers only a host-owned private one-file staging directory, never the worker directory. Scripts, arbitrary files, remote URLs and caller-selected file paths are not supported. External authentication requires HTTPS and uses current verified WorkOS session/tenant/role checks for read access; external mode is **serve-only**, not a live publication qualification. Production worker isolation, hosting, proxy and live session qualification remain separate work.

One specific managed fixture output is supported: `preview.html` (regular bounded UTF-8 HTML, at most 512 KiB; no symlinks). At confirmed fixture turn completion Core requires the exact canonical accepted, file-change and completed adapter events and unambiguous durable owner instruction/admission. It privately records the actual file digest and length then. No incomplete, cancelling, cancelled, unknown, stale, unverifiable or unresolved/uncertain steering can publish; an unrelated or changed post-completion file is not evidence of the completed turn. Publication requires current attached fixture state and an empty queue, exact recovered turn/owner scope, and that same digest. It assigns the canonical `workspace-preview` Surface revision transactionally and retains the complete immutable raw HTML bytes and publication manifest in private SQLite v6 storage. Revision `null` means the first publication; a later write must provide the exact current revision. Historical receipts may replay without a new event or a new publication. Older pins continue serving their original bytes, never the latest workspace file. Capacity is bounded to the publisher's retained pin/byte limits (16 retained revisions across at most eight projects); there is no silent eviction or fallback. Restart restores every exact persisted manifest and rejects corrupt or inconsistent retained data. Protect the SQLite and staging directories/backups.

All control paths below are relative to `/api/projects/:projectId/previews` and require a current scoped owner:

| Method / path | Request / result |
|---|---|
| GET / | `{enabled,publishEnabled,mode}`; `mode` is `disabled`, `fixture` or `serve-only`. Capability is not a provider health claim. |
| POST /publish | `{requestId,sessionId,expectedTurnId,expectedRevision:null\|number}`; 201 for first exact admission, 200 for an exact durable replay; response `{surface,event,pin,replayed}`. `pin` is `{projectId,revision,sha256}` and `surface.artifact.uri` is the exact protected preview path. |
| POST /session | Fixture bearer only, `{revision,sha256}`; result `{uri,expiresAt}` and `Set-Cookie` with a two-minute HttpOnly SameSite=Strict access ticket scoped to that exact pin. The ticket goes in a cookie, never a URL or event. |

The protected `GET`/`HEAD /preview/:projectId/:revision/:sha256/preview.html` route checks the exact retained pin and current owner on every read. In fixture mode use the configured bearer directly or the short-lived cookie issued by `/session`; the browser should request the latter using its authenticated control client and then navigate the sandboxed iframe to `uri` with no query string. Tickets are ephemeral, do not survive restart, and do not replace the original fixture identity/role check (a downgrade prevents delivery). HTTPS adds `Secure`; local fixture HTTP is loopback-only. WorkOS external mode uses the existing secure session cookie, not fixture tickets. Responses use the preview package's restrictive static-document CSP, content type, integrity and cache controls. Do not expose preview bytes via an unauthenticated CORS endpoint or forward the owner bearer into the document.

The canonical surface event contains the actual immutable artifact manifest SHA-256, with separate `state.lineage.htmlSha256` for exact raw HTML and `state.lineage` carrying provider/mode/worker/session/thread/turn and accepted/file/completed event IDs. These hashes represent different objects and must not be conflated. Source bytes and fixture auth tickets are not serialized into ordinary event streams. This path is tested through a real synthetic app-server subprocess, the actual Core HTTP entry point, exact bytes/GET/HEAD, two changing completed turns, old-pin preservation, restart, role revocation, wrong project/unknown/stale/cancelled/unsafe output and corrupt-storage failure. It does not prove live agent inference or browser rendering of a production artifact.

## Standalone sponsor operator configuration

The standalone Core CLI can enable the existing host through **operator-only startup environment**. Disabled is the default; no browser/API route can create a connector, select its gateway URL/credentials, authorize provider operations, change budgets or escalate the effective project role. Do not expose or commit the config, account connectors or environment credentials.

| Variable | Contract |
|---|---|
| `MERLIN_SPONSOR_MODE` | Omit or `disabled`, `fixture`, `workos-staging`. Mode must match Core's explicit existing `MERLIN_AUTH_MODE` (`local-fixture` or `workos-staging`). |
| `MERLIN_SPONSOR_CONFIG_JSON` | Required if enabled, absent if disabled. One bounded JSON object (64 KiB, version 1, 1–8 exact pre-existing project bindings). Unknown, duplicate or ambiguous fields are rejected. |
| `MERLIN_SPONSOR_VALIDATE_ONLY` | `1` validates configuration and instantiates the actual host/qualified transport descriptors, prints a redacted capability summary, and exits without listening, launching a worker, authentication handshake, connector discovery, health probe or provider call; default `0` serves the CLI normally. The command opens the configured SQLite using normal schema initialization: use an appropriate staging/fixture database. No project content, account or provider mutation occurs during validation. |

Example **synthetic only**, with placeholder project ID from an existing local fixture project in `MERLIN_DB_PATH` (create the project using ordinary authenticated Core first, then restart with this config). The fixture's immutable Core owner subject is `fixture-owner`, and the exact tenant is `sponsorTenant(null, 'fixture-owner')` (`fixture:` plus the first 32 hexadecimal characters of SHA-256 of that owner ID). Use the actual persisted project ID rather than this placeholder.

```json
{
  "version": 1,
  "projects": [{
    "projectId": "PRE_EXISTING_FIXTURE_PROJECT_ID",
    "ownerId": "fixture-owner",
    "tenantId": "fixture:ACTUAL_OWNER_HASH",
    "caps": {"artifactBytes": 81920, "audioBytes": 1048576, "audioMs": 30000, "speechChars": 600},
    "connectors": {
      "box": {
        "folderId": "42",
        "operations": ["archive-artifact", "retrieve-artifact"],
        "limits": {"maxOperations": 4, "maxBytes": 400000, "maxRecords": 0, "maxAudioMs": 0, "maxSpeechChars": 0}
      },
      "pinecone": {
        "indexName": "merlin-fixture",
        "operations": ["index-approved-memory", "search-approved-memory"],
        "limits": {"maxOperations": 5, "maxBytes": 100000, "maxRecords": 20, "maxAudioMs": 0, "maxSpeechChars": 0}
      },
      "deepgram": {
        "operations": ["transcribe-utterance", "speak-reply"],
        "limits": {"maxOperations": 4, "maxBytes": 2200000, "maxRecords": 0, "maxAudioMs": 60000, "maxSpeechChars": 1200}
      }
    }
  }]
}
```

Omit a connector to disable its provider dispatch entirely; omit an operation from that connector's allowlist to deny it at all stages. There is no wildcard allowlist or default-enabled connector. Local-only canonical approval registration can still happen, but **no unlisted provider operation is admitted or dispatched**. Each enabled connector needs all five explicit nonnegative limits and a nonzero corresponding operation/byte and records/audio/speech limit. Per-project logical hard ceilings (configure lower ones as appropriate):

| Provider | Operations | Bytes | Records | Audio ms | Speech chars |
|---|---:|---:|---:|---:|---:|
| Box | 50 | 4 MiB | 0 | 0 | 0 |
| Pinecone | 50 | 2 MiB | 250 | 0 | 0 |
| Deepgram | 20 | 8 MiB | 0 | 180,000 | 6,000 |

The separate optional `caps` can only tighten the per-workflow limits from the example. Logical limits are bounded durable admission counters, not monetary budgets, and they do not reset at process restart. Lower provider spending/usage quotas must be configured independently; metadata reads/readbacks are not separate logical operations and may have bounded retries. Core's existing role/session/consent checks, immutable canonical sources, revision fences and durable operation budget continue to apply. Denial or uncertainty never automatically triggers a retry or simulated response.

Fixture transport is strictly in-process and injected; setting a gateway endpoint in fixture JSON is rejected. Synthetic Box retains exact bytes within a small bounded in-memory provider store, Pinecone returns deterministic **lexical** matches (not embeddings or semantic search), Deepgram returns the visibly labeled fixed `Synthetic fixture` transcript with valid timing and a short **silent** WAV (not speech recognition or synthesized voice). Every result remains `synthetic-fixture`. Synthetic Box/Pinecone provider data is process-local: a restart discards the mock provider data and cannot silently regenerate or overwrite a durable historical pin. Core's private admissions, fences, consent and counters do survive restart. Use an isolated disposable fixture database for a fresh simulation, do not clear a persistent operation fence to retry.

### WorkOS staging operator (not yet live-qualified)

Use `MERLIN_AUTH_MODE=workos-staging` and `MERLIN_SPONSOR_MODE=workos-staging` only with the existing explicit WorkOS staging authenticator settings and a distinct staging database. WorkOS project and owner must already exist through verified authentication. `tenantId` must be the exact verified `workOSStagingScope(clientId, expectedIssuer, organizationId)` (the pinned issuer/client/org namespace); `ownerId` must be the exact stored immutable subject `tenantId + ':user_…'`. The tenant must be in the authenticator's exact configured organization allowlist. Email addresses, raw organization names and arbitrarily created membership IDs are not accepted as identities. Neither operator authorization nor this configuration changes any project role or grants membership.

In staging JSON add top-level `"allowLiveDispatch": false` for validate-only; actual serving requires the explicit `true` value. Add `"gatewayBaseUrl": "http://sprite.internal/v1/gateway/…"` to each configured connector, using the exact endpoint separately reviewed from the authorized Sprite's connector discovery. The CLI uses the existing official `discoverGateway` resolver's **configured endpoint** path, never an automatic `sprite-env` find, never a public host, arbitrary localhost, credentials, query or URL from the browser. It needs a dedicated non-root canonical numeric Box folder, Pinecone index name, and bounded Deepgram model/voice/language (defaults `nova-3`, `aura-2-thalia-en`, unspecified language). Live Box projects cannot share the same endpoint/folder, and endpoints cannot be reused across two providers. Native transport is constructed only after static configuration and all existing scope assertions pass, without fetching any data. No synthetic fallback is possible in staging.

Start with `MERLIN_SPONSOR_VALIDATE_ONLY=1`. A redacted summary reports connector counts, `providerQualification:"not-verified"`, and no live dispatch; it is not a provider connection or data-quality health assertion. After independently verifying authorized service access, quota/billing ceilings, routing and consent policy, an operator may configure a serving instance with explicit allowLiveDispatch true. Its owner-authenticated workflow requests alone can trigger bounded operations. Core still checks the current WorkOS session/privilege ceiling and exact project owner before each admission/provider/delivery; `SponsorWorkflows` separately rechecks current canonical content and consent. All actual provider responses remain unqualified until the intended operation passes the adapter's checks. No automatic inference, health spending, provider login, credential extraction or account setup occurs on start. Production hosting and real provider qualification are separate from this CLI integration. No live providers were called in the operator tests.

## Controlled preview evidence and correction authority

The optional Core `intentEvidence` host is **disabled by default**, including the standalone CLI. It is a distinct, intentionally narrow local fixture qualification, not a generic browser, live model or arbitrary agent artifact runner. Use the actual `previewHost` and a trusted server configuration, for example:

```ts
createCoreServer({
  store, auth, managedAgents, previewHost,
  intentEvidence: {
    mode: 'fixture',
    chromiumPath: '/operator/qualified/chromium', // optional; trusted CHROMIUM_PATH may also be set
    projects: [{
      projectId, ownerId, workerId: 'fixture-worker',
      viewport: {width: 768, height: 480},
      approvedHtmlSha256: [reviewedBaselineHtmlHash, reviewedFixedHtmlHash],
      semanticTargets: [
        {semanticId: 'buy', objectId: 'cta'},
        {semanticId: 'sidebar', objectId: 'tray', protect: ['width']}
      ]
    }]
  }
});
```

Only the exact pre-existing owner and unscoped local fixture project, configured worker, current canonical `workspace-preview` Surface and retained immutable publication are eligible. The operator must review the exact synthetic **script-free HTML bytes** for each allowlisted SHA-256, not only a filename or static manifest digest. The host rejects known active markup as extra defense (not a general-purpose sanitizer), does not accept a caller URL, filesystem path, program, JavaScript, selector or arbitrary action registry, and never reads an unpinned workspace file. The actual `PinnedBundle` is constructed from the retained exact HTML bytes and uses a different canonical browser-bundle digest and stable logical browser artifact ID across preview revisions. The original static manifest, raw HTML digest, publication event and generating managed session/thread/turn lineage remain separately bound. Do not equate the hashes or overwrite the canonical Canvas artifact with the private measurement projection. This narrow scenario captures static geometry/properties only; no runtime click/fill behavior or arbitrary executable application is authorized here. Existing evidence-runtime's sandbox-enabled offline Chromium remains required, with explicit unprivileged/OS egress and resource isolation in a production deployment. No browser sandbox flag is weakened by this host.

The authenticated owner can click in the registered **CSS viewport** (coordinates must be translated to those viewport dimensions, not scaled screen pixels) or use a host-registered semantic target. The browser actually observes the stable object and separately bound protected objects; the host generates the logical selected coordinate ID and persists the conservative baseline anchors, measured projection, exact setup and private ordered observation. A selection is not a caller property dictionary, and a model's statement is never measurement. Only the stored source and a distinct owner text correction/clarification enter the actual `compileIntent`. Compiler proposals use the shared protocol and exact plan hash; ordinary `user.feedback`, generic requirement creation, generic approval or system event lookalikes cannot mint this authority. A separate owner plan approval requires that exact original source and the current project revision after the proposal. The output is a canonical proposed/approved Core requirement, not permission to dispatch another managed command.

### Owner-only HTTP contract

All routes below are relative to `/api/projects/:projectId/intents`. Every POST has a strict bounded JSON body. Request ID retries replay the exact durable receipt (when completed), never infer a new observation, replace a review or run the candidate a second time. The owner/session/project role is checked before and after asynchronous browser work. Project revision and immutable preview source are checked again in the durable transaction. There is one active evidence runtime per configured host, at most 32 captures and 64 verification receipts per project; no automatic retries, external calls or inference.

| Method / path | Request / result |
|---|---|
| GET `/` | Enabled fixture status, fixed viewport, semantic registry/protected properties. Disabled if unconfigured. |
| POST `/capture` | `{requestId,expectedProjectRevision,expectedSurfaceRevision,manifestSha256,target:{kind:"coordinate",x,y} or {kind:"semantic",semanticId}}`; 201 `{capture}` with `captureId`, exact dual-pin source, viewport, setup, measured Surface, Selection and canonical private observation event. 200 exact replay. |
| GET `/captures/:captureId` | Historical owner-private capture and exact source. No raw fingerprint inventory or other project's capture. |
| POST `/correct` | `{requestId,captureId,text}` (typed text ≤140 characters); 201 canonical correction and `result` (`proposed`, `clarification`, or `rejected`). Proposed result includes exact `proposal.requirement`, event and project revision; no implicit approval. One correction per capture, use new capture if making another direction. |
| POST `/answer` | `{requestId,captureId,choiceId}`; exact current compiler alternative only, creates distinct canonical private answer and optional proposal. No guessing or auto-selection. |
| GET `/captures/:captureId/correction` | Historical exact latest correction/answer result and proposal. |
| POST `/requirements/:requirementId/approve` | `{requestId,planHash}`; separate current owner approval of source-bound proposal, exact replay; generic approval is explicitly rejected for compiled plans. |
| GET `/requirements/:requirementId` | Approved authority, original capture, proposal and approval event IDs. Pending proposals are available through capture correction receipts. |
| POST `/verify` | `{requestId,requirementId,expectedProjectRevision,expectedSurfaceRevision,manifestSha256}`; verifies only separately approved requirement against exact **current** candidate. Returns `{verification}` with actual checks/report (`passed`, `failed`, `blocked`, `needs_review`) from independent fresh Chromium driver. Baseline itself may be tested; changed/stale/unapproved source is denied. |
| GET `/verifications/:verificationId` | Historical exact owner-private report with both candidate pins and lineage. This is a receipt, never proof of current latest bytes. |
| GET `/verifications/:verificationId/review` | On a reviewed verification receipt, return its exact canonical private owner decision event (historical evidence only). |
| POST `/verifications/:verificationId/review` | `{requestId,reviewId,decision:"approve" or "reject"}`; only actual `needs_review` result, same current project and pinned candidate and exact review ID. Records distinct private authenticated human event and reruns a fresh isolated Chromium verification with it. Neither owner preference nor a passing target can override a failed preserved measurement. Exact repeated decision returns the original result; new render requires new verification/review. A pending review following interruption can be explicitly resumed with the same exact ID and current source; no implicit retry. |

SQLite v7 stores full `intent.observed`, `intent.corrected`, `intent.answered`, `intent.reviewed` and `intent.verified` events in a scoped owner-private journal with its **own** monotone sequence, not the public SSE cursor. Private capture IDs/hashes are linked to canonical public redacted `intent.*Recorded` receipts and true `requirement.proposed`/`requirement.approved` project events. Raw DOM measurements, uncompiled corrections, private anchors, choices and detailed candidate reports are not public events or accessible to viewers/collaborators. An actual compiled proposed/approved requirement (including its selected correction and plan checks) is a shared project artifact, as are the redacted result status and publication provenance. Its evidence IDs identify private canonical events: the owner must use the evidence service to inspect them, never treat failure to find them in public SSE as a missing or fabricated event. Protect the SQLite DB/WAL/backups. Restart preserves original evidence/pins/approval/reports; corruption of stored capture/report relative to its immutable receipt fails closed. No raw screenshots or full survey inventory are stored.

### Intelligence host boundary

`@merlin/intelligence` must bind one private authority instance to the verified owner and project. Its compile input can be assembled from this exact private capture/correction/answer (same actual projection, selection and private event sequence), not public feedback or a model-authored body. The shared approved Core requirement is not effect authorization. For `Host.read`, the canonical project view still contains the static preview-manifest artifact; a trusted **separate engine projection** must map the current exact, authorized managed pin to its browser-bundle artifact and independently measured objects. Never present unmeasured DOM claims or treat a static manifest hash as a browser-bundle SHA. Astra's current `replay()` passes the artifact from its read projection into `verifyRequirement`; supplying a browser-bundle driver while leaving a static-manifest artifact in that projection will correctly block. The host-only `CoreStore.currentIntentPreview`, `approvedIntent`, `getIntentCapture` and durable review/verification receipts provide the exact inputs for the subsequent private port adapter. A real `Host.isolate` must reconstruct the approved baseline anchors/setup with current exact candidate bytes and same viewport, return a fresh `ChromiumEvidenceRuntime` as ReplayDriver and close it in finally, respecting abort and reauth. A review is usable only if it is the exact current result's independently authenticated private event, not any shared requirement approval, and `verifyRequirement` must revalidate it against actual recomputed result. The present first-party HTTP `/verify` and `/review` implement that authoritative workflow; automatic Astra pump integration and universal worker receipt lookup are separate lanes.

Run browser qualification explicitly with an installed sandbox-capable executable (failure is a test failure, never substituted with synthetic observations):

```sh
npm run typecheck --workspace @merlin/server
CHROMIUM_PATH=/path/to/qualified/chromium npm run test:browser:intent-evidence --workspace @merlin/server
```

The ordinary Core suite also checks disabled/reserved plan boundaries without Chromium; the explicit browser suite runs a real synthetic managed subprocess, actual HTTP preview publication, real measurement, typed correction, clarification, separate approval, baseline failure/fix success/protected regression/identity abstention, owner review pass/rejection, stale scope and restart receipt/corruption. No live model/provider call, hosting or arbitrary code execution was qualified.

## Owner-private fixture operation correlation and historical receipts

This is a **local synthetic fixture** reliability contract, not live agent authorization. Existing manual fixture routes continue to work unchanged. A trusted owner-side fixture client may add the following exact optional `fixtureBinding` to an existing managed `open`, `resume`, `submit`, `steer`, `queue`, `interrupt` request or built-in fixture action request:

```json
{
  "fixtureBinding": {
    "expectedProjectRevision": 7,
    "jobId": "fixture-job-id",
    "decisionFingerprint": "a-lowercase-64-hex-sha256-of-the-client-decision",
    "expectedThreadId": null
  }
}
```

The decision fingerprint is an opaque exact correlation for the trusted client's frozen decision (for Astra, the current decision/basis hash), not a bearer credential, policy grant or replacement for authentication. Use a real 64-character lowercase hexadecimal digest; the example is descriptive. `expectedProjectRevision` is the canonical project revision from the current owner project view. `expectedThreadId` is `null` for unopened worker and registered fixture surface actions, or the exact current managed thread ID for an existing session. Continue using the existing explicit `expectedTurnId` for steer/queue/interrupt, exact selected object or explicit `selection:null` for bound prompt operations, and existing action `expectedRevision` for the actual surface. No caller identity, tenant, subprocess executable, workspace path, arbitrary registered action or authorization policy is accepted through this field.

The durable admission transaction checks the current authenticated local project owner, project revision, exact existing fixture worker/session/thread, idle or exact active turn as applicable, canonical selection and registered built-in fixture action. The adapter independently retains its serialized exact-turn guard at dispatch. A bound action checks both project and surface revision in the same synchronous transaction as its actual effect and canonical receipt; the manager's asynchronous fixture operation binds the state **at durable admission**. An already admitted request is not retroactively cancelled by a later project change. The group is all-or-nothing, rejected for nonfixture/external modes, unsupported controls and unregistered fixture actions. Manual legacy actions keep existing collaborator behavior; bound decisions require the actual owner, no privilege elevation. For bound managed prompts explicit null is different from omitting selection. SQLite v8 adds a private `fixture_operation_bindings` table, correlated atomically to the existing durable journal, with canonical frozen binding and completed receipt digests. The public event stream is not the decision journal.

### Read-only receipt lookup

```text
GET /api/projects/:projectId/operations/:requestId?kind=managed&fingerprint=<exact-request-sha256>&jobId=<job-id>&decisionFingerprint=<exact-decision-sha256>
GET /api/projects/:projectId/operations/:requestId?kind=action&fingerprint=<exact-request-sha256>
```

Use `kind=managed` or `kind=action` explicitly; their receipt ID domains are separate. `fingerprint` is SHA-256 of the validated exact operation body as canonical JSON (objects recursively sorted by key, arrays in original order, standard JSON primitive/string encoding, no whitespace) using Core's existing `fingerprint(jsonObject(...))`. For bound requests, the full wire body includes `fixtureBinding` and request ID (`id` for action, `requestId` for managed) and original operation inputs. For a bound lookup supply both exact `jobId` and `decisionFingerprint` as query parameters; omit both for legacy fixture request lookup. Do not put prompts, selected properties, action input or credentials in a URL. The body fingerprint and opaque decision ID are correlation identifiers only, never authentication. Core reauthenticates the exact current effective owner, local unscoped project, original operation subject, domain and identity binding before returning anything. An owner cannot use their role to retrieve another subject's action receipt.

A matching committed and validated response returns `status:"complete"`, `historical:true`, exact `{kind,requestId,projectId,actorId,requestFingerprint,binding,receipt}`, plus `outcome:"applied"` for canonical fixture action effect, `"accepted"` for confirmed managed fixture admission, or `"rejected"` for a durably recorded typed pre-effect rejection. `binding` contains exact scope/project revision/job/decision/session/thread/turn or action/surface revision, never the original prompt/selection/action input. The original managed receipt contains its exact historical `httpStatus` and body; the action receipt contains its canonical effect event and Surface. Its `replayed` indicator is exactly the initial committed receipt (`false`), not a newly synthesized response. A legacy fixture owner receipt can have `binding:null` (unbound, not a decision authority). Lookup is deliberately limited to the named ordinary managed controls and actual built-in synthetic fixture actions. A queued acceptance is not a started turn; interrupt acceptance is the exact cancellation request acknowledgment, **not** interruption or any terminal outcome. Historical agent connection/turn state is the state then, even if a different turn now runs or Core has restarted with the supervisor disabled. Read current agent directory/state separately for current status.

Missing, pending, uncertain, mismatched, unverifiable or corrupt records uniformly return `{status:"unknown",kind,requestId}` without leaking another subject's record or its content. Invalid query shapes fail closed. Nonowners and other projects are denied, and external authentication cannot use this fixture lookup. Do not treat unknown as failure, definitive pre-effect rejection, or permission to submit again. A stale request rejected before admission may have no receipt; lookup still returns unknown. Only a stored known pre-effect rejection returns `outcome:"rejected"`. This **GET is read-only**: it never starts or reattaches a process, invokes an action, asks a provider, reroutes to an agent, spends credits, updates an old receipt or retries the original mutation. An existing completed exact mutation replay remains the same legacy idempotency behavior, but recovery should use GET only. Existing pending/uncertain fences remain durable, including across restart; a second POST with the same request ID cannot cause duplicate dispatch.

The ordinary fixture tests intentionally destroy the actual client sockets after canonical action/managed acceptance but before HTTP response delivery, then read the matching committed records, restart without a supervisor and verify original receipt equality and subprocess trace counts. They also test wrong actor/project/domain/fingerprint/job/decision, stale project/surface/thread/turn, unknown pending and lost admission, positive queued/steered/resumed receipts, recorded pre-effect rejection, corrupted digest, current role downgrade and disabled external mode. No live provider, arbitrary commands, remote account access, or deployment is involved. No automatic controller pump is added in this lane; later trusted Astra integration must send the exact `fixtureBinding` and implement its `lookup(command)` with this authenticated, fixed-origin read-only receipt contract, not `execute` or an implicitly repeated POST.

### Fixed local Intelligence fixture lifecycle (off by default)

This lane connects the Intelligence package to the existing Core v8 **exact historical
fixture receipts**, without a model, worker process, live backend, remote agent,
arbitrary tool dispatch, or browser evidence. It is a deliberately separate
single-counter synthetic demonstration, not the production intelligence host.
The standalone Core process must bind to loopback in local fixture auth mode and
have no managed-agent, sponsor, preview, intent-evidence, or custom action
configuration. Configure only an existing test project with one exact
`local-counter` from `POST /api/projects/:id/fixture/bootstrap`, no other surfaces,
requirements or sessions. The registered owner and fixture shape are rechecked
at every operation, nested Core request and effect. The original authenticated
owner's bearer lives only inside the active request; internal HTTP is fixed to
the actual server's own loopback listener with no redirects or arbitrary URL.

Trusted operator configuration:

```ts
createCoreServer({
  store, auth,
  intelligenceFixture: {
    mode: 'fixture',
    projectId: seededCounterProjectId,
    ownerId: 'fixture-owner',
    stateDirectory: '/absolute/private/merlin-intelligence',
  },
})
```

For the standalone local fixture CLI, leave all other special integrations off
and first use the normal fixture API to create/seed a dedicated synthetic
counter project (with the same persisted Core DB). Stop that instance, create
the dedicated directory with mode 0700, and restart with:

```bash
MERLIN_AUTH_MODE=local-fixture
MERLIN_INTELLIGENCE_MODE=fixture
MERLIN_INTELLIGENCE_PROJECT_ID=<existing-fixture-project-id>
MERLIN_INTELLIGENCE_STATE_DIR=<existing-private-absolute-directory>
```

Use the usual explicitly configured `MERLIN_OWNER_TOKEN` and `MERLIN_DB_PATH`;
these are never read from Intelligence's data store or supplied in an API
body. The state directory must be separate from the Core DB, owned by the
process user, regular and private, with no symlink path. Dedicated
`intelligence.sqlite` and separate `intelligence-writer.sqlite` files are mode
0600. The latter holds a SQLite exclusive writer lease until shutdown or OS
process close. Never share these files with the browser, model, or another
project. No multi-instance/high-availability support is claimed.

All routes below are exact project/current owner only, authenticated normally.
JSON bodies are limited to 4 KiB; the private status is not published in
events, streams or general project views. Disabled `GET` returns
`{enabled:false,mode:'disabled'}` to a project owner. No endpoint returns raw
engine snapshots, prompts, credentials, or a generic tool API.

| Route | Body / result |
| --- | --- |
| GET `/api/projects/:id/intelligence` | Private refresh+briefing, observed `counter`, durable `nextSeq`, exact `stepRequestId` or null, fixed `choice` or null. Refresh never dispatches anything. `briefing.refreshRequired` marks stale observations. |
| POST `…/intelligence/input` | `{id,seq,direction}`; exact next positive sequence, stable per-input ID. Directions are only `{kind:'increment',amount,expectedCount}` (integer, nonzero ±10, exact observed count), `{kind:'propose-label'}` (asks which fixed label), `{kind:'choose',questionId,choice}` (exact current choice 0 or 1), `{kind:'stop'}`, `{kind:'resume'}`. No raw owner text, model, worker skill, arbitrary label or tool schema. |
| POST `…/intelligence/step` | `{requestId:<current stepRequestId>}`; one bounded effect for that exact current ready decision only. Returns refreshed private status; stale/mismatched IDs reject and do not execute another job. |
| POST `…/intelligence/reconcile` | `{requestId:<unresolved request>}`; exact durable historical read-only receipt lookup; never another POST/action. Unknown remains held. |

An input records direction only, not a dispatch. Explicit stop cancels undispatched
work and persists pause; resume does not resurrect cancelled work. Choosing a
fixed alternative still requires the exact next step request. The finite host
accepts at most 64 owner inputs; duplicate/obsolete sequence returns
`delivery:'stale-or-replay'` with no new effect (conflicting known payloads
reject). It preserves the package's active commitments and collision policy.
It does not silently supersede existing verified facts or rebind stale work.

The fixed catalog has only `fixture.increment` and `fixture.rename`; the host's
scalar projection comes from actual canonical counter state, and the ordinary
action and receipt path enforces project/surface revisions and exact durable
binding. An action acknowledgment alone is not proof: the refreshed independent
canonical counter observation qualifies the declared postcondition. Lost
responses are journaled as unknown, including cases with no durable receipt;
restart does not retry. There is no background poll, automatic pump, agent
approval, external provider, browser capture or evidence replay in this slice.

Run `npm run test -w @merlin/server` after merging the exact Intelligence fixture
receipt adapter (8230f265). The unit of execution is actual localhost HTTP,
including a test that deliberately destroys the real nested response after a
canonical action event, then restarts both stores and recovers exactly one
immutable receipt without any duplicate effect. Separate tests cover owner
revocation before nested admission, stale choices/steps, default disabled,
private storage and writer lock.

### Actual owner-created structured design (separate opt-in staging capability)

**Status:** bounded deterministic design agent with real owner-created typed data,
durable atomic edit and independent rendered evidence. This is neither a live
model, generic editor, executable artifact runner nor qualification of a real
hosted WorkOS account. There is no mutation through the generic action registry.

Off by default. The standalone trusted host requires the existing dedicated
`MERLIN_AUTH_MODE=workos-staging` and `MERLIN_STAGING_WEB=1`, a verified owner in
the enrolled organization, and explicit operator configuration:

```text
MERLIN_OWNER_DESIGN_MODE=workos-staging-structured
MERLIN_OWNER_DESIGN_CHROMIUM_PATH=/absolute/reviewed/sandbox-capable/chromium
```

The executable must already exist on the trusted host. Core requires an absolute,
regular, executable, non-group/world-writable operator path and the existing
sandboxed Chromium runtime; no disabled sandbox, remote browser, runtime install,
arbitrary user executable, generated code, caller selectors, URLs, filesystem
paths, custom action registry, managed agent, or local fixture authority is
accepted. If the host does not have reviewed Chromium with working sandboxing,
keep the capability disabled; do not weaken isolation or widen egress. Provider
auth uses exactly the existing WorkOS staging session, enrolled tenant, active
role ceiling, project membership, raw Host/Origin/CSRF, and current rechecks.
The local tests use signed synthetic WorkOS responses; no external provider
request, model, real account, billing or remote execution occurs.

One actual document per owner-created project: fixed `merlin.structured-design/v1`
with plain-text heading/button label and integer CSS-pixel width/height 16–1024.
The server renders a closed script-free fixed template, stores immutable exact
render bytes and browser-bundle manifest pins, and publishes a canonical project
surface `owner-structured-design-v1` of kind preview, with no actions. Project
members may see the actual design document via ordinary project ACLs. Private
instructions, measured selections, evidence, proposals, approvals and receipts
are **not** in public project event streams. The only selected element is
`cta` (primary button); fixed content, color and the specified opposite
dimension are protected. Current structured approved shared requirements enter
the compiler. Prior private approvals are per-operation historical evidence,
not permanent locks on both dimensions.

All routes below are same-origin `/api/projects/:projectId/design` with current
verified owner only. JSON request bodies are limited to 4 KiB; generic API limit
is unchanged. Queries are forbidden except exact historical receipt lookup.
In the examples, `P` is exact current project revision, `S` exact surface
revision, and `D` current browser-bundle SHA-256. Browser-supplied measurements,
role, selection properties, review objects, artifact bytes/hashes as authority,
approval events or data-source claims are never trusted.

| Method and suffix | Request | Response |
|---|---|---|
| GET (none) | — | `{enabled:false,mode:'disabled'}` by default, otherwise `{enabled:true,mode:'workos-staging-structured',limits,design:null\|{document,project,surface,pin}}`. Limits include min/max dimension, maxText 80, maxInstruction 400, maxProposals 64, maxCommits 32. |
| POST (none) | `{requestId,expectedProjectRevision:P,heading,buttonText,width,height}` | 201 `{state:{document,project,surface,pin},replayed:false}`; exact repeat returns 200 original creation history, never another document. |
| POST `/proposals` | `{requestId,expectedProjectRevision:P,expectedSurfaceRevision:S,artifactSha256:D,objectId:'cta',instruction}` | 201 `{requestId,plan,selection,replayed:false}`; exact repeated request returns history, no second measurement. |
| GET `/proposals/requests/:requestId` | — | 200 exact owner's historical proposal view or `{status:'unknown',requestId}`. |
| POST `/proposals/:proposalDigest/approve` | `{requestId,selectionDigest,decision:'approve'}` | 201 `{receipt,replayed:false,verification:'not-run'}`; exact duplicate returns original receipt 200; mismatched reuse, stale pin, wrong selection or already-applied proposal 409. |
| GET `/receipts/:requestId?proposalDigest=...&selectionDigest=...` | exact previously reviewed values | 200 `{status:'applied',receipt}` or `{status:'unknown',requestId}`. Use read-only lookup after lost approval response; never infer success or replay a mutation from unknown. |
| POST `/receipts/:requestId/verify` | `{reviewDigest}` | 200 actual `OwnerDesignOutcome`: verified/failed (exact immutable receipt + independent measurements), blocked (e.g. historical candidate, unavailable isolation), or uncertain. This is a separate bounded read-only remeasurement, not another edit. |
| GET `/artifacts/:revision/:artifactSha256` | exact immutable historical or current artifact revision + bundle SHA | 200 `{artifact,document,contentType:'text/html; charset=utf-8',encoding:'base64',contentBase64,rawHtmlSha256}`; no matching pin 404. JSON data only, never served as an executable/same-origin HTML route. Raw HTML digest and bundle manifest hash are different. |

`pin` is the package's exact `OwnerDesignPin`: `{projectRevision,surfaceId,
surfaceRevision,objectId,artifact}`. The initial document's surface starts at
revision zero. A measured proposal does not change project/surface revision.
`plan.status` may be proposed (with an inert `proposalDigest`, `selectionDigest`,
one typed change and its retained checks), clarification (ask for one exact
dimension and the other unchanged; a new explicit instruction uses a new
request ID), or rejected. For example: **Set width to 180px and keep height**.
A preview can display the actual structured document; the canonical surface's
`renderedMeasurements:false` means its typed values are data, not measurement
proof. Only the independent verification outcome is measured evidence.
Do not inject decoded HTML into an executable app surface.

SQLite v9 stores the original document, immutable artifact bytes/pins, canonical
private observation/correction/approval records, their content-bound proposal,
review and historical receipt. Admission reauthenticates after asynchronous
measurement, then checks current tenant, owner, project/surface/selection/pin in
the same SQLite transaction as the one approved dimension write, candidate
publication, project/surface revision and receipt. One effect per reviewed plan
and exact request fingerprint. Current provider role is resolved immediately
before synchronous admission; Core never grants provider authority itself.
Historical receipts and old artifact bytes are retained and validated after
restart; no subsequent edit overwrites them. A receipt is not a verified
candidate. A later project/surface change makes an old receipt historical for
verification; no automatic replay. One browser measurement at a time per host.
No automatic background measurement, external URL, custom HTML, provider
dispatch or model calls. Verification may be explicitly rerun while exact
candidate remains current; it does not create another mutation or durable
verification claim.

Local qualification uses the normal strict Core suite and a separately invoked
actual Chromium proof (with only controlled fixed render bytes and actual
synthetic signed WorkOS HTTP integration; final receipt is persisted by Core):

```sh
npm run typecheck --workspace @merlin/server
npm test --workspace @merlin/server
MERLIN_OWNER_DESIGN_TEST_CHROMIUM=/absolute/qualified/chromium \
  node --experimental-strip-types --test --test-name-pattern='Owner structured design' apps/server/test/workos-auth.test.ts
```

The browser test independently measures an owner-created 148×44 button, applies
only an explicitly approved 180×44 edit, verifies it, restarts the real SQLite
host and verifies again, then applies and measures 180×72. It exercises
stale/forged selection, cross-tenant and revoked owner, revocation during capture,
same-origin ingress, concurrent duplicate, prior artifact bytes and read-only
historical lookup. The configured browser and actual private WorkOS/Fly staging
ingress remain deployment-specific gates. No live hosted agent or model is
claimed from these tests.
