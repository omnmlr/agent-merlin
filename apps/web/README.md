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
- Real recorded push-to-talk via the browser voice runtime: local PCM preview and optional authenticated Core transcription with explicit owner consent. No streaming voice inference or automatic agent dispatch.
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

## Visual system: Aurora

The workspace rests on a true-black sparse Field grid. Pointer motion and
touch strokes temporarily paint an iridescent glow through the dots, then fade
back to black. The original animated wizard from `@merlin/presence-visual`
is mounted once, with a WebGL2 renderer and a local Canvas fallback, and
changes appearance for real interface states. The composer stays hidden at
rest; tap the presence or use its accessible keyboard control to open it.
A compact adjacent voice control is directly accessible without typing.
Opening that control never activates capture; an explicit start is required.
Closing the composer preserves an unsent draft.
The renderer pauses when hidden and has a static reduced-motion mode; the
keyboard focus indicator remains visible when appropriate.

Status text distinguishes local fixture activity, recorded speech, requests,
observed worker state, approvals, interruption and actual Core receipts.
Neither fixture activity nor an observed completed turn establishes live
inference or successful verification. Contextual controls appear for the
selected surface and real pending approval instead of a permanent dashboard.
Desktop inspection reserves space for the active content; mobile uses a sheet.
All approval and authority checks remain unchanged.

The visual and public-subpath tests run actual Chromium:

```sh
npm run build -w @merlin/web
CHROMIUM_PATH=/path/to/chromium npm run test:browser:visual -w @merlin/web
CHROMIUM_PATH=/path/to/chromium npm run test:browser:subpath -w @merlin/web
```

For a public static demo deployed with the landing page, build a separate
browser-only fixture with `VITE_MERLIN_PUBLIC_FIXTURE=1` and Vite
`--base=/workspace/`. Direct `/workspace/` and the landing CTA open the
blank local canvas. The example is opt-in via the small example action or
`/workspace/?fixture=1`. Both routes are explicitly labeled Demo.
The public build does not expose connection credentials or invoke Core,
provider APIs, or live inference. The private authenticated build remains
separate. Font assets are local and their original SIL OFL text is preserved
in `licenses/` and distributed in `public/fonts/OFL-notices.json`.

See the root integration report for verification against current main.

## Private recorded voice notes

The composer opens an explicit voice dialog; it never activates the
microphone on open. The scoped `@merlin/voice-runtime` host inherits the
current Core connection's same-origin session or memory-only local bearer
without exposing it to UI text, URLs, persistent storage or generated
artifact frames.

- The dialog discovers the selected project's authenticated sponsor capability
  once and uses its actual configured PCM limits and mode. Standalone,
  disabled, unavailable or non-owner contexts stay local. The user may
  explicitly choose local capture while discovery is pending; no hidden
  provider fallback occurs.
- An explicit Record gesture starts genuine bounded 16 kHz mono PCM capture.
  The meter reflects measured peak, not a fabricated waveform. Stop produces
  a private playable Blob URL, measured duration/size and clipping indication.
  The SHA-256 and exact take metadata are available in expandable details;
  audio never autoplays. Closing a local note releases the recording and
  microphone.
- Only the current authenticated owner can separately confirm the reviewed
  exact take of their own voice with no other speaker. Confirmation stays
  local. A distinct Submit control invokes the runtime's authoritative
  register/grant/transcribe sequence; Core makes the final policy decision.
  Fixture results are visibly labelled **Synthetic**, never live Deepgram.
- A lost or cancelled request is not a confirmed rollback. The original
  uncertain transcription can be inspected using read-only operation
  reconciliation; if completion is confirmed but the private transcript
  is lost, no words are fabricated. Known consent can be explicitly revoked;
  revocation does not erase earlier provider processing. Remote-attempted local
  cleanup requires acknowledgement, including Escape/close while pending.
- The validated transcript opens a private editable review draft. **Use in
  direction** appends reviewed words to the existing composer draft (within
  its 4,000-character limit) only on explicit user choice. It never submits a
  prompt, publishes text or starts an agent. Local audio is tucked into a
  disclosure while transcription is focal. Raw audio and transcript are not
  persisted to browser storage or shared workspace activity.
- Project, identity or role change closes and disposes the scoped session;
  late capability/capture or response data cannot populate another workspace.
  The orb and status reflect actual capture, preview, approval, request,
  transcription, uncertain and revocation phases. Reduced motion and a
  scrollable narrow-screen dialog remain supported.

Verify the actual UI against a disposable localhost Core with finite
synthetic Deepgram transport and Chromium's explicit fake microphone:

```sh
npm run build -w @merlin/web
CHROMIUM_PATH=/path/to/chromium npm run test:browser:voice-ui -w @merlin/web
```

The test uses an original non-musical synthetic input tone, actual
AudioWorklet PCM capture, browser SHA-256, Core ingress, exact consent, private
transcript review, draft insertion, cancellation/reconciliation, revocation,
role and stale project guards, local-only mobile capture and track/Blob
cleanup. The capture/test transport never uses a real microphone, real
provider, external network or model inference. This is recorded push-to-talk,
not a streaming speech agent, automatic agent prompt, real-time voice
conversation or verified native-provider deployment.

The verified voice UI source checkpoint is
`2d45db781d47e1910ed74f1eefad5d2e102c9418`, based on Nocturne
`f514b4c8367f487c791d2cc76015e287384dcb06`. Local testing included the
exact integrated dependency pin `40e513e6dec3e0555039a36e2142da40cfb93e05`.
When assembling the branches, regenerate the root lockfile for the web
workspace's existing `@merlin/voice-runtime: 0.1.0` link; the voice UI lane
owns only `apps/web/**`.

The production build, strict root typecheck, **258/258** root checks and
replay passed on that composition (20/20 web and 12/12 voice-runtime units).
All nine actual Chromium suite invocations passed: standalone canvas,
authenticated Core, managed synthetic worker, held-out intent, Nocturne
visual, evidence-runtime, immutable workspace-preview, voice-runtime
fake-device, and integrated voice UI with real localhost Core and synthetic
Deepgram transport. No microphone was accessed outside Chromium's explicitly
configured fake device; no external provider request or model inference was
made.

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
Chromium end-to-end suite and the production build passed. The visual branch's
six additional background/presence tests bring the web total to 19/19.
No live inference, sponsor API, provider credentials or real command execution.

Existing standalone and Core browser suites are also available via
`npm run test:browser` (with a running Vite server on port 4711 unless
`MERLIN_TEST_URL` is set) and `npm run test:browser:core`.

Final styling remains subject to user review. This lane intentionally does
not claim a live provider deployment, executable feedback compiler, sponsor
integration, or final film/game workspace.

## Exact completed worker previews

A managed fixture's public accepted/file-change/completed event evidence is
only a candidate. When the observed selected session has a single completed
attached turn, empty queue and the owner-approved Core preview host explicitly
reports publication enabled, the managed drawer offers **Publish completed
preview**. This is a separate explicit action, never automatic after a turn.
The client refreshes the exact current project/session/capability before the
revision-guarded POST. Core independently verifies the durable private
admission and completed output bytes. A receipt never substitutes for the
current canonical snapshot. On changed/uncertain state, inspect Core rather
than retrying blindly.

The canvas recognizes only the reserved `workspace-preview` surface. It
refreshes from actual authorized Core events or a fresh project snapshot,
focuses a newly committed valid pin without deleting other surfaces (exit
focus to return to them), and shows revision/fixture/static mode plus exact
turn and manifest/HTML hashes in a disclosure. Current owner access must be
verified on the same origin, including the exact short-lived path-scoped
fixture cookie and raw HTML HEAD ETag. The iframe has an empty sandbox and
no referrer, scripts or privileged object selection. No bearer is attached to
the document/HEAD or to any URL. The generic scripted fixture renderer cannot
open the protected `/preview/` pins. During client/project/role/connection
changes the protected frame closes; superseded ticket responses cannot reopen
it. The current static fixture is not an arbitrary interactive generated app
or a live model result. A disabled preview host stays unavailable, and no
preview or provider is fabricated.

Both Vite local modes proxy `/api` and `/preview` to the explicitly selected
same-origin local Core (`MERLIN_DEV_API_TARGET`); the production ingress must
route those paths independently to the actual Core host. No public deployment
is performed by these settings. See `tests/fixtures/workspace-preview-README.md`
for the standalone contract harness. Run browser integration against the
built production application with:

```sh
npm run build -w @merlin/web
CHROMIUM_PATH=/path/to/chromium npm run test:browser:preview-client -w @merlin/web
CHROMIUM_PATH=/path/to/chromium npm run test:browser:preview-canvas -w @merlin/web
# Optional screenshots, actual rendered deterministic worker output:
MERLIN_PREVIEW_CANVAS_SCREENSHOTS=/tmp/merlin-preview-canvas CHROMIUM_PATH=/path/to/chromium npm run test:browser:preview-canvas -w @merlin/web
```

The production-canvas test actually starts two managed synthetic subprocess
turns through the UI, explicitly publishes each, validates two visibly
distinct HTML revisions with historical immutability, restores the simulator
from surface focus, changes workspace while a genuine GET is outstanding,
releases a delayed exact ticket after switching, tests a real viewer and a
real disabled preview host, and verifies mobile rendering and absence of
external requests or bearer-bearing preview document requests. The authored
fixture uses a deterministic first sage and second clay design to illustrate
real revision replacement, not a claim of AI inference.

## Aurora workspace design (review candidate)

Aurora replaces the permanently open chat-like composer and left tool rail
with a compact, state-driven presence. Tap the presence or press Ctrl/⌘+K to
open typing and explicit voice controls. Escape or Collapse returns to the
compact state with any unsent draft kept in tab memory. Drafts are scoped to
the current connection and workspace; connecting a different authority
clears them. The microphone remains off until Record is explicitly pressed in
the existing private voice review. Directions are never automatically sent to
an agent. Required approval review is independently discoverable when an
observed approval is pending, including while the composer is collapsed.
Workspace options expose tools, activity, requirements and managed sessions
only on demand. Exact operation coordinates and canonical selection data
remain available via accessible disclosures without changing authorization.

Typeface binaries are original self-hosted OFL-1.1 webfonts, verified from
publisher repositories; full plain-text licenses are in [`licenses/`](licenses/) and identical complete notice text is distributed alongside the fonts in [OFL-notices.json](public/fonts/OFL-notices.json):

- Instrument Serif regular and italic: [Instrument/instrument-serif](https://github.com/Instrument/instrument-serif/tree/65c0ef225f386a3c7e87570a4aa9cc0262c2fd81), copyright 2022 Instrument Serif Project Authors.
- Instrument Sans variable width/weight: [Instrument/instrument-sans](https://github.com/Instrument/instrument-sans/tree/7fa22308a3d0c94ee2b3cd537a1196b65db34a3e), copyright 2022 Instrument Sans Project Authors.

Azure uses the two original variable WOFF2 files from the official [Geist v1.7.2 package](https://www.npmjs.com/package/geist/v/1.7.2) ([publisher source](https://github.com/vercel/geist-font)). The tarball registry SHA-512 integrity is `sha512-Gu5lDFa3pLRyoBlBPf0QIFHVdWAnpco7fS1bJm41jyLPFoguBgiubseUN2oLXMgqZ7uxAxDoXcHMhCY/fOTTgg==`; source `LICENSE.txt` is preserved verbatim as `licenses/Geist-OFL.txt`, also included in the distributed JSON notice. The prior Instrument font binaries and licenses are retained for legacy assets.

Fonts are served solely by the local app; no runtime font/CDN/provider access.
The original CSS-native presence fallback is inert and reduced-motion safe.
The visual check uses actual desktop/mobile Chromium, explicit compact
expand/collapse/keyboard/draft retention, exact managed review with pending
approval visible independently, and selected-surface/drawer non-overlap. This
is a review candidate, not a public deployment or live-model result.

The newest user-directed refinement is a sparse true-black dot field that
responds to actual mouse or touch swipes with a softly spectral paint trail.
A bounded 72-point motion history resamples real input, fades entirely within
1.2 seconds, and never paints when reduced motion is enabled. No content input
or workspace scrolling on actual surfaces is intercepted. The living compact
familiar and the liquid-glass command bloom are original code-native visuals;
the same presence stays mounted through reversible open/close, with no
text field at rest. Touch brush, departed-cursor trail pixels, complete decay,
reduced-motion stability, and the compact workflow are actual browser checks.

### Public static landing-site demo without Core

To distribute only the local browser fixture at a same-origin subpath, build
explicitly with `VITE_MERLIN_PUBLIC_FIXTURE=1 npm run build -w @merlin/web --
--base=/workspace/` (keep the two hyphens on the same shell command). This build
forces standalone local mode even without a query string, does not probe
Core, and exposes no connection or local bearer input. Its `Local fixture`
status is noninteractive (shown as Demo). The landing call-to-action points
to `/workspace/` (blank), with the example explicitly selectable. Vite serves
all fonts, SVG symbols and code under
the build prefix. This is not a live account or inference path. The normal
unflagged development/Core build remains separately authenticated. Run
`npm run test:browser:subpath -w @merlin/web` with local Chromium to verify an
actual temporary production build and both routes, with no external or API
calls. No deployment or remote infrastructure change is performed.

The workspace uses the verified original Conjuring Loop identity and command
symbols at `assets/brand` checkpoint `e50aa1bd3372f3a02a5a5caf119e49bb222bd1f7`.
The exact same-origin static sprite is copied into `public/brand/`; see the
source directory's provenance and OFL notices. The original self-hosted
Instrument fonts retain their complete licenses (verbatim upstream text, including original line whitespace). The normal workspace uses `@merlin/presence-visual` for
actual compact procedural art and its own 2D fallback; a separate original
SVG magical familiar remains available if the renderer cannot initialize.
The visual state is mapped only from the observed turn/approval/recording
state, and a listening level is supplied only from actual measured PCM peak
inside the private recorded-voice dialog. Hidden or unmounted renderers pause
or dispose, and system reduced motion freezes both field and familiar.

Final procedural wizard source pin: `7c0c675327f0425df9cf415752a67a37ee0af63f`
(package-owned lane; root integration reconciles the workspace dependency and
lockfile). Optional `MERLIN_AURORA_RECORD=1` on the local visual browser suite
records genuine chronological CDP screencast frames with real elapsed
timestamps for a silent review video; no synthetic intermediate images.

The public build distributes complete OFL notices in inert JSON so the existing
closed evidence-bundle MIME allowlist can retain every built asset unchanged.
Plain-text copies remain in `apps/web/licenses/`; no evidence checks were
relaxed and no notice text was removed.

Final visual verification on the exact Studio wizard pin and this web lane:
all 13 actual Chromium suite invocations passed (standalone, authenticated
Core, managed worker, intent, visual/pointer/touch, evidence 6/6, immutable
publisher, managed preview client and canvas, voice runtime and UI, procedural
presence, and public fixture subpath). The direct web unit suite is 25/25;
the full local dependency-integrated suite was 271/271, and the real baseline
reservation replay remains the intentional 4/5 mismatch. The final app bundle
was independently accepted by the unchanged pinned evidence runtime, digest
`645a730a58b3d94c405c507a81e5980c723a9bb57bf7ff8df272d7742d48632d`.
Keyboard Escape restores visible focus; pointer dismiss leaves the compact
wizard unboxed. Actual mobile swipes decay back to the brighter sparse neutral
black grid. No external provider, real microphone, or deployment was used.

### Owner-authored buffered speech reply pilot

From the summoned voice-input dialog, **Speech reply (local fixture)** is
shown only after Core confirms the exact resolver-authorized local fixture capability (`GET /api/projects/:id/sponsors/voice/replies/capability`). **Speech reply (Deepgram)** is separately shown only when the current owner receives an exact native-mode operator capability from explicitly enabled WorkOS staging. This
is not generated assistant speech: owner-authored text is explicitly reviewed
with its private hash, confirmed locally, submitted in a separate action, and
played only through a real user gesture. The current built-in fixture returns
a validated 100 ms silent PCM WAV. The native path may consume credits only after the separately reviewed owner text is explicitly submitted through the existing approved Deepgram HTTP route and its exact consent/budget gates. Playback is bounded validated PCM, not browser TTS or a live call. The capability makes no claim of provider verification. No answer is invented. Scope, stable audio limits and new-submit
availability are independently checked. A read-only receipt lookup never
replays private audio lost in transit; the UI cannot resubmit an attempted
reply. New synthesis availability is separate from authorization to play or
revoke an already delivered result. Closing the view disposes its local
private bytes/state; it does not undo admitted work or revoke remote consent.

Actual production-app qualification against local Core and its registered
synthetic fixture (not a manually injected response):

```sh
npm run build -w @merlin/web
CHROMIUM_PATH=/path/to/chromium npm run test:browser:reply-ui -w @merlin/web
```

The harness runs both the existing fixture and a separate synthetic external-auth/native-mode case. In the latter, the host captures an in-process fetch double before operator resolution; actual network/provider calls are impossible and the returned test WAV is silence. Neither case proves live provider operation or WorkOS sign-in. The harness verifies exact review/confirmation, approval/grant/speech, native PCM playback, no autoplay, revoke, loss of an actual successful response and
read-only reconciliation, exhausted budget, role loss, transcribe-only denial,
viewer/standalone no discovery, and zero external calls. The public fixture
continues to run offline.

### Owner-only structured design (private staging)

The dedicated WorkOS staging build discovers the fixed owner design capability
only in the current authenticated owner project. The disabled/denied response
does not create a local demo, enable a generic action, or expose another
credential path. The public standalone build never discovers it.

When the operator enables the registered structured-design host, the owner can
open **Create design** in Workspace options. This is a deliberately bounded
document (plain heading, button text, width and height in CSS pixels), not
generated HTML or an agent/code dispatch. The canvas reconstructs only the
validated typed document; this view is labelled *typed values*, not independent
measurement. Selecting its primary button opens the contextual Design drawer.

An explicit correction such as "Set width to 180px and keep height" requests
independent measurement and an inert proposal. Unsupported/ambiguous corrections
remain inert. The drawer presents exact selection, source revision, change and
preserved checks, including digest binding on demand. The owner must review the
proposal and separately click **Approve exact dimension edit**. Applied receipt
and independent verification are different states: the latter needs a separate
**Verify current design independently** action on the exact current pin.
Results show individual expected/observed values, or blocked/uncertain rather
than success without evidence. A changed pin cannot authorize an old proposal.
Lost proposal/approval responses permit explicit read-only lookup of the
original request; the UI never resubmits the mutation. Private review state is
held in memory for the current owner/project only, not saved to browser storage.

With the Core owner-design contract, reviewed Chromium, openssl and certutil:

```sh
CHROMIUM_PATH=/absolute/path/to/reviewed/chromium npm run test:browser:owner-design-ui -w @merlin/web
```

The test uses the actual staging build, ephemeral loopback TLS plus a private
temporary CA trust store, signed synthetic WorkOS responses, and two independent
sandboxed Chromium observations. It checks unsupported-language denial, explicit
owner review, actual width/height changes with preservation, genuine lost
response after committed approval and exact read-only reconciliation, current
role loss, and no external/service/model calls. It is not qualification of a
live WorkOS identity, public deployment, or arbitrary website/agent editing.

### Deliberate canvas ink (prototype)
The original local website fixture keeps a passive blue pointer trail within its own sandbox. In **Inspect** mode, use **Circle object**, then draw one closed loop with mouse or touch around the visible CTA, heading, or product card. It uses the existing inspector and clears the old selection when drawing begins. Unclosed, ambiguous, stale, off-screen, or empty selections abort; Escape or the toggle cancels. Ordinary mode keeps clicks and scrolling, reduced-motion disables the passive trail, and keyboard activation/direct inspection remains available. No action, proposal, provider request, or state edit occurs from drawing. This prototype does not inspect arbitrary or cross-origin sites, generated managed preview frames, or the private typed owner document. These need separately scoped observation support.

Browser check: `CHROMIUM_PATH=/path/to/qualified/chromium node apps/web/tests/ink-browser.mjs` from repository root.

### Local call interaction rehearsal

Run `npm run demo:web` and open `http://127.0.0.1:4711/?fixture=1&call-demo=1`.
Expand the wizard controls and choose **Start local call rehearsal**. This explicitly
opt-in development-only fixture demonstrates listening, simulated turn,
thinking, speaking, interruption, quiet, mute and hangup. It does not request
the microphone, synthesize/play audio, invoke a model/provider, dispatch work,
write project state or use Core. The public and staging builds do not expose it.
The existing recorded-voice workflow is unchanged. A real live call is not yet
qualified. Tests: `npm run test -w @merlin/web`; for the browser test use a local
sandbox-capable Chromium: `CHROMIUM_PATH=/path/to/chromium node apps/web/tests/call-rehearsal-browser.mjs`.

### Local fixture Christmas mode

In the local fixture's compact wizard, open the direction composer and submit
“Turn on the Christmas lights”, “Christmas mode”, or “Put on your ugly Christmas sweater”.
The wizard wears an original deliberately gaudy CSS knit, and the canvas gets
multicolored bulbs, snowflakes and candy stripes. Explicit “Turn Christmas mode off”
or the temporary Workspace options command removes every decoration. Normal mode
does not change; festive mode is session-local and clears on workspace change.
Questions, unrelated Christmas discussion and object-bound directions are not
presentation commands. This is intentionally a typed local fixture feature;
no agent dispatch, voice activity, audio, remote assets or provider integration.
Reduced-motion preferences disable the decorative animation. Browser smoke:
`node apps/web/tests/christmas-browser.mjs` (sandboxed Chromium required).

### Explicit local scoped transport call (development test capability)

This is separate from the existing timer-only local call rehearsal. The
workspace's compact wizard can consume actual typed local synthetic transport
events and the existing silent PCM playback scheduler only in a private
development fixture whose test host explicitly sets
`VITE_MERLIN_SCOPED_CALL_FIXTURE=1`, at exact loopback
`http://127.0.0.1:<port>/?fixture=1&call-demo=1&call-transport=1`.
A URL flag alone cannot enable it. Compiled public fixture and staging builds
never expose the transport entry.

The isolated test host provides the same-origin
`/merlin-scoped-call-fixture` WebSocket; no Core route is created. Open Merlin,
choose **Open local transport call**, and explicitly consent to synthetic
input and automatic silent PCM playback. The composer disappears while the
wizard reports the actual local fixture's phase. Mute blocks synthetic turn
requests; interrupt stops playback and retires the one-use source. End,
disconnect or workspace switch closes the local channel and clears its
private state. No microphone, model, provider, task execution or arbitrary
endpoint is involved, and the older public/default visuals are unchanged.

The focused sandboxed browser test supplies the synthetic host itself, checks
real local transport/drain/stop behavior, and verifies that even a compiled
public fixture built with the opt-in variable cannot expose the entry:
`CHROMIUM_PATH=/path/to/qualified/chrome node apps/web/tests/scoped-call-workspace-browser.mjs`.
