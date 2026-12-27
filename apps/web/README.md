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
- Trusted live preview paths must be explicitly registered under same-origin /api/artifacts/ or /preview/. Generated frames are sandboxed. External URLs are not automatically opened. The actual preview server and full managed-agent dispatch are pending integration.

## Verification at this checkpoint

- `npm run build`: TypeScript check and real Vite production build passed.
- `npm test`: 6/6 independent Node tests passed, covering revisions, invalid action rejection, idempotency, feedback/requirement semantics, reopen/project state, and API auth/request shape.
- `npm run test:browser`: comprehensive Playwright test is present but **not completed here**. The cloud Chromium launcher points to a missing binary; the official browser archive download returned HTTP 403. No screenshot or browser-pass claim. Run with a working Playwright installation or `CHROMIUM_PATH=/path/to/chromium`, with the dev server on port 4711 or set `MERLIN_TEST_URL`.

Final styling remains subject to review. This lane intentionally does not claim an executable feedback compiler, real Codex integration, live sponsor integration, or full film/game editor.
