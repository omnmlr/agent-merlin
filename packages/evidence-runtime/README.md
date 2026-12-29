# Browser Evidence Runtime (source checkpoint)

A local, offline Chromium driver for **@merlin/intent v0**. It measures the rendered app rather than allowing a worker to submit a desired measurement. It does not write fixes, make model calls, authorize an agent, create a network service, or claim a live Core connection.

## Reproduce

From repository root after installing the workspace lockfile:

```sh
npm run test --workspace @merlin/evidence-runtime
npm run build --workspace @merlin/web
CHROMIUM_PATH=/path/to/sandbox-capable/chromium \
 MERLIN_WEB_DIST="$PWD/apps/web/dist" \
 npm run test:browser --workspace @merlin/evidence-runtime
```

The browser suite requires an actual sandbox-enabled Chromium executable; launch failure is a test failure, never a skip. The separate real-repository smoke needs MERLIN_WEB_DIST (otherwise explicitly skipped). Browser tests load the *existing* Merlin application bytes in its explicit local fixture mode, not a live backend. Other browser cases are synthetic HTML with independently declared expected outcomes in [BENCHMARK.md](BENCHMARK.md). No new website is hosted or deployed.

## Host contract

1. Authenticate the project owner and choose an immutable, local build manifest. Construct `new PinnedBundle('/index.html', [{path,bytes},...])`. Manifest includes entry/query, every path, content type, length and SHA-256. Canonical artifact URI is `merlin://bundle/<manifest SHA-256>`, validated by both shared protocol and Core; it is a reference, not permission to fetch. Pin `bundle.artifact(id,revision)` alongside the canonical project/surface/revision. Do not accept agent-selected local paths, URLs, executable path or artifact bytes as an authorized build by default.
2. Construct `ChromiumEvidenceRuntime({setupId,projectId,surfaceId,title,bundle,pin,viewport,actions,chromiumPath})`. Use `driver.setupId` (derived from canonical setup ID + viewport + scope + registered actions) in `await driver.reset(driver.setupId,pin)`. Register only operator-approved data-only click or constrained fill actions. Public shapes pass shared protocol parsers and Core wire-size/title bounds; each action request is snapshotted before any asynchronous work, then validated against the actual observed surface. Capture with `captureAt(logicalObjectId,{x,y})` or `captureSemantic(logicalObjectId, semanticId)`; bind protected and action targets too. The coordinates are CSS viewport pixels. `survey` is a private host-only inventory, not an agent instruction or public UI payload.
3. Run any recorded typed actions and call `captureObservation(selectedLogicalId)`. This returns the real surface, selection, system observation event compatible with `compileIntent`. Persist the exact event and **baseline anchors** (`driver.anchors()`) in authoritative owner-scoped storage. Persist full pin, setup contract, viewport, recorded actions and protected logical IDs; do not take replacement anchors or replay setup from the candidate worker. `snapshot(true)` can also return private PNG bytes, actual image digest and projection digest. Nothing here grants authority to publish images or DOM text.
4. Record the owner's correction and approval separately through the existing intent/Core APIs. For each candidate build, create a fresh runtime with the stored anchors/registered actions/setup, fresh canonical revision and actual pinned bytes. `await verifyRequirement(approvedRequirement, candidatePin, candidateDriver)` independently resets/replays/measures. Inspect returned `passed`, `failed`, `needs_review` or `blocked` result; retain distinct before/after/regression snapshots. Always close the runtime in a finally block. Host must serialize operations for a run; no concurrent callers. Do not promote a blocked/ambiguous/unknown result. Changing viewport or registered action contract changes derived setup identity, requiring a new baseline.
5. With no exact stable key, fallback requires matching role, tag, accessible-name subset, link destination and independently corroborating named semantic context. No CSS selector/DOM id, class, ordinal or nearest-position matching. Duplicate or missing semantic keys block, even if a similar neighbor remains. On ambiguous identity the projection omits the target; the existing verifier returns missing evidence. Stable `data-merlin-id` is an author-owned semantic contract, **not** inherently immutable or authenticated. Use same stable IDs for equivalent logical objects only; protect restored state and host lineage. Fallback cannot prove identity when a replacement is visually and semantically indistinguishable. Complex ARIA naming, shadow DOM, iframes and unlabelled targets are intentionally not generalized. Captures use two stable samples; ongoing unrelated animation does not silently modify the page.

## Boundaries

The browser context is fresh, offline, with Chromium sandboxing **required**, no credential environment, no persisted auth/storage, CSP restrictive to actual local resources, service workers blocked, all HTTP requests fulfilled from the exact closed in-memory manifest or aborted, WebSockets aborted and external navigation/popups/downloads/dialogs rejected. Local URL is an intercepted 127.0.0.1 origin; there is no listening server or remote fetch. A fixed host-owned measurement function runs in a CDP isolated world, separate from page monkeypatches. No evaluation of correction/agent code. A registered action performs a real mouse/keyboard interaction after an unambiguous hit check; failed side effects taint the session and require clean reset.

This is **not** a complete hostile-code execution sandbox. A production operator must additionally enforce per-run unprivileged OS/container process, resource and network-egress isolation, no shared credentials, allowlisted executable and trusted build admission. Browser route/CSP are defense-in-depth, not a proof about all Chromium attack surfaces. App code can deliberately change its own DOM; measured properties are evidence only of the registered scenario and viewport, not proof the app behaves correctly anywhere else. No hidden provider connections or external traffic are required. Snapshot and raw inventory may contain private project content; host ACL/consent and data minimization apply.

## Design references (not copied)

- [Playwright v1.62.1 source](https://github.com/microsoft/playwright/tree/v1.62.1), [BrowserContext routing](https://playwright.dev/docs/api/class-browsercontext), [BrowserType sandbox](https://playwright.dev/docs/api/class-browsertype): actual pinned Apache-2.0 dependency and official API.
- [Glimpse source design](https://github.com/YushengAuggie/glimpse/blob/9f6cb9207adb41150df8e8b93b96f0c4df889839/docs/DESIGN.md), MIT: inspected its real-render feedback approach, not copied.
- [Agentation source README](https://github.com/benjitaylor/agentation/tree/f27a3d8975e28f2e7b4e4e1759645a6db7c2397b), PolyForm Shield: consulted product behavior for click annotation; no code/assets or implementation borrowed. Not treated as an open-source dependency.

## Private real-project preview adapter

The same evidence engine now accepts an **operator-approved project build**
(including a real locally built website) through `admitProjectOutput` and
`ProjectPreviewSession`. The host supplies the project/surface, source commit
label, exact project and surface revisions, entrypoint, and an explicit list of
file paths and SHA-256 digests; the adapter rejects missing, extra, changed or
duplicate files before it builds a closed in-memory artifact. The source label
must come from independently verified host provenance and is not proof of Git
authenticity by itself. The operator must stage **only reviewed preview
outputs**, not an entire checkout or its environment/configuration files.

```ts
const session = new ProjectPreviewSession({
  approved: trustedHostBuildManifest, // not caller or agent input
  assets: trustedHostOutputBytes,
  viewport: { width: 390, height: 720 },
  authorizeOwner: () => verifyCurrentOwnerOnHost(),
});
try {
  const frame = await session.render();
  // Render frame.png privately at its exact aspect ratio. Translate the
  // pointer from displayed image coordinates to the frame's CSS viewport.
  const result = await session.select({
    frameDigest: frame.frameDigest, x: framePixelX, y: framePixelY,
  });
  // result.evidence and result.anchors feed the existing correction review.
  // The result is an observation, not a source mutation or approval.
} finally {
  await session.close();
}
```

Selection uses the actual Chromium DOM in the existing isolated measurement
world, not selectors supplied by a client. A changed frame (including
animation), ambiguous hit, incorrect scope, stale frame or revoked owner
permission fails closed. Each frame authorizes at most a single selection
before a fresh render. Rendered PNG bytes, frame digest and canonical
observation remain private; the frame digest is not a credential. Caller must
scope sessions to authenticated project ownership, impose time/resource limits,
close sessions on project switches/revocation and validate any displayed frame
is the exact returned bytes, then use the existing separately reviewed
correction and candidate-verification paths. The adapter does not expose an
HTTP endpoint or browse a production URL, perform source edits, execute
arbitrary build commands, use model/provider credentials, deploy, or grant
permission to publish an owner's private website. The workspace UI and
live-agent application are still separate integration work.

The protected browser suite contains a synthetic example with a real rendered
mobile-sized control, exact image digest, actual selection geometry, stale
frame refusal, and live owner revocation. A real app can replace that review
output only once the operator has provided and authorized its exact local
build bytes; running against a different website is not equivalent evidence.

### Real site in a local Core

An opt-in `createCoreServer({ ..., projectPreview: config })` mode registers
one reviewed, owner-scoped local build from host-provided bytes. Its dedicated
private staging directory must be separate from the Core checkout. The
`GET /api/projects/:id/project-preview` capability is disabled by default.
An authenticated owner can `POST /open` (empty object) to obtain a path-scoped
cookie and immutable HTML artifact URI. The actual approved HTML, CSS and
assets are served through the existing publisher/CSP; reviewed classic
local scripts are opt-in, never same-origin privileged, and outbound fetch,
forms and nested frames stay disabled. This is intended for trusted local
reviewed app code only, not arbitrary external or hostile sites. The mode is
deliberately loopback-only and separate from managed/executable worker and
staging hosts. The owner may `POST /close` (empty object) to revoke the
ticket and evidence session.

The actual app supports its native viewport scrolling/interactions. To
inspect a specific point, `POST /render` with bounded viewport dimensions
and display the returned private PNG, then `POST /select` with its exact
digest and CSS coordinates. This fresh evidence frame is **not** a capture of
an already-scrolled or mutated opaque iframe. Don't use a point drawn over a
different page state as verified evidence. The existing reviewed correction
path must independently authorize and verify any resulting candidate;
no model, source edit or deployment is granted by this host.

For an owner-reviewed site with scripts explicitly enabled, the operator can
also set `allowPointBridge: true`. The publisher keeps the original approved
source immutable and derives a separate private HTML entry by inserting one
fixed local read-only gesture script. The `/open` response records original
and derived entry digests and the exact derivative pin plus a per-open nonce.
The parent can arm the known sandboxed iframe; the visitor's ordinary scroll
and tap behavior is retained, while Shift-drag (desktop) or a stationary
touch hold followed by a closed stroke emits a bounded CSS point and current
scroll/viewport/target **hint**.

The parent validates frame window, opaque iframe origin, nonce, exact pin and
request ID, and sends the hint to `POST /focus`. Core independently replays
the original reviewed source at the exact initial scroll and viewport, checks
the actual hit's identity/text and measured rectangle against the hint, and
returns a private observation only if they match. A changed ticket, stale
project, duplicate request, out-of-range viewport/scroll or mismatched target
fails. The bridge emits invalidation when its outstanding hint's app DOM,
scroll or viewport changes; parent must clear or abort focus accordingly.
Dynamic state that the approved replay cannot reproduce is not qualified.
A valid focus does **not** itself register a mutable surface, approve a
source change, or authorize voice/provider work. A future integration must
resolve those stages through explicit owner-scoped admission.

The private focus response additionally exposes a short-lived opaque
`privateFocus` handle. Only a separately authenticated, trusted local host
integration can call `verifyPrivateFocus(projectId, principal, handle)`;
it verifies current owner, current source/project revision, active exact
ticket, token and expiry (maximum 30 seconds), then returns a sanitized
read-only Selection without form value, href, checked/focus state or
private transport details. It is not a stored canonical surface, public
event, or correction plan. The trusted UI calls `POST /invalidate` with
the same nonce/pin on an actual iframe invalidation event. This revokes the
private handle and any outstanding focus request; new open, render, focus,
close and expiry do likewise. A later private voice integration must
revalidate this handle through the trusted callback at all provider stages
and must never use it to approve a shared change.

An opaque sandbox cannot rely on owner cookies for JS/CSS/image subrequests.
The gesture-enabled derivative therefore folds only exact approved local
classic body-end scripts, linked stylesheets and reviewed local image/poster
resources into one self-contained HTML entry, with a restrictive intersecting
meta CSP that permits only hashes of its exact inline script bodies. The
original approved bundle remains unchanged for independent Chromium replay.
External or missing script/style resources, module/async/head scripts,
stylesheet imports, unreviewed URL resources and responsive srcset require
an explicitly reviewed self-contained build instead of relaxing isolation.
Fonts or audio/video playback are not admitted by this derivative, and
non-fragment link navigation is suppressed in the single-entry frame.
