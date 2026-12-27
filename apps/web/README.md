# Merlin browser workspace (initial lane)

This is the React + TypeScript + Vite frontend foundation integrated with the local authenticated Core and synthetic message-service simulator. It is not yet an end-to-end live agent deployment. Browser HTTP inputs are checked against the shared protocol. The default connection attempt checks same-origin Core; if unavailable the UI explicitly identifies its local synthetic fixture. Appending `?fixture=1` opens that local mode directly. No inference, external OAuth, purchases, or live provider calls occur in the fixture.

## Run

From the repository root after installing workspace dependencies:

```sh
npm run dev -w @merlin/web -- --port 4711
# http://127.0.0.1:4711/?fixture=1
```

For a standalone frontend checkout, use `npm install` in this directory and `npm run dev -- --port 4711`. The Vite same-origin API proxy defaults to `http://127.0.0.1:8787`; override its server-side `MERLIN_DEV_API_TARGET` if the local Core is on another endpoint. The Connect dialog accepts an explicitly configured local bearer token in memory only. It never places the token in URL parameters or browser storage. In API mode, Core controls permissions, event replay, and approval. Authenticated SSE and cookie-based WebSocket streaming reconnect from the last seen sequence.

To try the actual persistent message-service fixture via the authenticated API, follow [local integration demo](../../docs/integration-demo.md). The simulator exposes real fixture outcomes and the known baseline mismatch; it does not claim a live agent is correcting it.

## Implemented

- Neutral adaptive canvas, minimal chrome and a living presence; desktop drag/focus, mobile-responsive stacked surfaces.
- Working isolated Forme website fixture with Inspect and Interact modes, direct revisioned style actions, page switching, and synthetic bag count. The iframe has an opaque origin and CSP, with a nonce-bound, source-checked message bridge; it cannot access parent DOM/cookies.
- Stable Selection handoff and exact revision in user events, typed direction/correction composer, observable event timeline, local proposal/approval of uncompiled requirements.
- Project switching, empty/new workspace, local fixture persistence, generic registered action controls, simulator renderer matching the message-service fixture state, and plain document/media views.
- Voice recording/review shell is explicitly local-only and transient; Deepgram transcription and live inference are not connected.
- Trusted live preview paths must be explicitly registered under same-origin /api/artifacts/ or /preview/. Generated frames are sandboxed. External URLs are not automatically opened. Managed-agent dispatch is documented below. Arbitrary generated preview serving still requires its own registered artifact integration.

## Managed worker controls

The header's Managed agents button opens a contextual control panel, not a new
dashboard. It uses the same-origin Core routes documented in
[Core's README](../server/README.md). A standalone fixture never presents
simulated worker activity. Only a Core-confirmed workspace owner may access
managed worker controls. The configured synthetic subprocess is labelled
as such and never presented as model inference.

- Open only an operator-configured worker. Reattach an existing owned session
  explicitly; never silently launch a new thread. A detached state displays the
  last observed phase, not an assertion a turn is still running or has stopped.
- Start, steer, queue, interrupt, advance or cancel precisely the confirmed
  turn/submission. A cancellation request is not terminal confirmation.
- Send the original instruction verbatim and the exact Selection (surface,
  object, revision and properties), or explicit null, in separate request
  fields. Core validates the canonical registered object and composes the
  observational provider context atomically with the owner-only instruction
  journal. Unregistered, forged or stale selections fail closed. The browser
  does not construct a provider selection suffix or post a public intent event.
- Remember only the project event cursor and preferred opaque session ID in
  session storage. Credentials, instruction text and approval commands are
  never persisted there. A workspace snapshot is authoritative; older replay
  fills history without regressing canonical surfaces.
- Inspect the owner-only Core approval preview: exact operation, Core-bound
  digest, expiry, item/turn IDs, original instruction, canonical selection and
  private request/submission/source/turn identifiers when verified. It can be
  recovered by an authenticated owner in a fresh browser; the browser does
  not infer provenance from a public event or remembered tab prompt.
- The public approval event's canAccept is only the adapter's capability.
  The preview's effective canAccept, verified private context, exact current
  scope and unexpired digest must all permit acceptance. Missing admission,
  ambiguous attribution, stale selection or unverified approval lock Accept.
  A newly observed relevant change invalidates a displayed review. Re-fetch
  current state and the full approval before any decision; never substitute a
  different digest or context without another explicit review. Decline/cancel
  are possible for the exact current preview if acceptance is unavailable.
  Revoked authorization dismisses private context. No automatic retry of
  ambiguous operations; Core rechecks owner authorization before provider RPC.

## Verification

From repository root:

```sh
npm run build -w @merlin/web
npm run test -w @merlin/web
CHROMIUM_PATH=/path/to/chromium npm run test:browser:managed -w @merlin/web
```

The managed browser test runs an actual local Core with authoritative lineage,
persisted SQLite store, dedicated disposable worker directory and synthetic
app-server subprocess. It exercises the exact selected revision/unchanged
instruction request, Core-assembled provider context, private prompt exclusion
from the public stream, start/steer/queue/cancel/interrupt, stale-turn rejection,
restart, explicit reattachment, owner-only preview recovery in a fresh tab and
while a pending approval remains across reload, stale selected instruction
admission rejection, selected-object revision revocation, duplicate queued-turn
admission, authorization revocation and mobile/cursor continuity. The managed
Chromium end-to-end suite, 13/13 web unit tests and the production build passed.
No live inference, sponsor API, provider credentials or real command execution.

Existing standalone and Core browser suites are also available via
`npm run test:browser` (with a running Vite server on port 4711 unless
`MERLIN_TEST_URL` is set) and `npm run test:browser:core`.

Final styling remains subject to user review. This lane intentionally does
not claim a live provider deployment, executable feedback compiler, sponsor
integration, or final film/game workspace.
