# Workspace preview publisher

A **host-side** bridge from a registered local build directory to a real,
isolated browser preview. It snapshots actual generated HTML, CSS, classic JS
and static assets; changing the workspace cannot change a previously published
revision. It does not run an agent, execute a build, call a provider, turn an
arbitrary URL into a preview, or claim durable evidence.

## Try the synthetic demonstration

From the repository root after the workspace lockfile has been refreshed:

```sh
npm run typecheck -w @merlin/workspace-preview
npm test -w @merlin/workspace-preview
# Use installed Chromium via CHROMIUM_PATH, or the matching Playwright browser.
CHROMIUM_PATH=/path/to/chromium MERLIN_PREVIEW_SCREENSHOTS=./test-results \
  npm run test:browser -w @merlin/workspace-preview
```

The browser test really runs a disposable **synthetic worker subprocess** twice.
It generates a fictional field journal with local CSS/JS/SVG. The first
artifact has a rust, 2px-radius button. After the synthetic correction, the host
publishes a blue, 22px-radius button under a new digest and the same surface.
A minimal same-origin harness reads the actual canonical surface and updates the
sandboxed iframe without reloading the parent. Chromium checks computed CSS,
preserved heading, loaded SVG, functional local button, inaccessible parent
storage, blocked non-preview subresource, unchanged historical bytes, and
absence of external requests. Screenshots are actual renderings, not fake
provider output; they stay local unless explicitly delivered. No model call,
live Codex run, public deployment, third-party asset, or external service is
involved. Real Core/Canvas hookup remains separate.

## Host contract

```ts
import { PreviewPublisher, makePreviewSurface, createPreviewHandler } from '@merlin/workspace-preview';

// A canonical host-owned directory, not provided by an HTTP client or agent.
const publisher = new PreviewPublisher(trustedPreviewStagingRoot);
publisher.registerProject({
  projectId,
  relativeBuildDirectory: 'project-output',
  entrypoint: 'preview.html',
  // Default scripts OFF. Opt in only for the trusted synthetic demo.
  allowScripts: true,
});
const published = publisher.publish({
  projectId,
  revision: nextAuthoritativeSurfaceRevision,
  requiredFiles: ['preview.html'],
});
const surface = makePreviewSurface(publisher, published.pin, {
  surfaceId: 'workspace-preview',
  title: 'Worker preview',
});
// Host writes this canonical Surface using its trusted internal register route.
const servePreview = createPreviewHandler({
  publisher,
  origin: configuredCanvasOrigin,
  // Verify owner/project membership and the exact approved retained pin.
  authorize: authorizePreviewRequest,
});
// Mount before unrelated HTTP routes: await servePreview(req, res) -> boolean.
```

- Register each project only from trusted host configuration. Build directories
  must be real descendants of the staging root (no symlinks, overlap, arbitrary
  paths, hidden files, special files or hardlinks). **Do not register an
  entire repository or managed-agent working directory.** Create a dedicated
  staging directory with only known public preview outputs. The host should
  obtain the expected file list from its controlled build runner; if any
  explicitly required output is missing, publishing fails closed. This does
  not parse arbitrary HTML/CSS to infer every transitive reference; a missing
  undeclared asset returns HTTP 404 and real browser QA should catch it.
- Manifest is deterministic UTF-8 JSON with property order
  `{version,entrypoint,scriptMode,files:[{path,bytes,sha256}]}`; file paths are
  ASCII-only, sorted bytewise, hashes are of exact raw file bytes. The
  canonical shared `ArtifactRef` kind is `static-preview-manifest`, its SHA-256
  hashes these **manifest bytes**, and its revision is the exact surface
  revision. Its URI is the pinned HTML entrypoint at
  `/preview/<projectId>/<revision>/<manifestSha256>/<entrypoint>`.
  `manifestBytes(pin)` returns a defensive copy for independent evidence.
  Do not claim the manifest hash is the raw HTML file hash.
- The same revision+digest is idempotent. Changed output at an existing
  revision is rejected; allocate a new authoritative revision. Every request
  requires the exact project/revision/hash and safe relative file path. No
  latest fallback, path decoding, redirect, listing, proxy, dynamic
  server-side execution, or filesystem access at request time. GET/HEAD only;
  authorization callback runs on every asset. Missing files fail 404;
  unauthorized pins fail 403. The digest is **not** a bearer credential.
- Snapshot bytes are kept in a bounded in-process registry: 8 projects, 16
  total exact revisions, 128 files/256 entries per build, 8 MiB per file,
  16 MiB per snapshot, 64 MiB total retained payload (manifest and transient
  memory are additional but bounded). Limits fail explicitly; no silent
  eviction. `removeProject` is a trusted explicit lifecycle operation.
  `openLoopbackPreview` binds only 127.0.0.1 with a dynamic port.
- HTTP response has no-store, no-sniff, no-referrer, no permissive CORS, and
  CSP sandbox. Static subresources are restricted to the **exact publication
  path prefix**. Scripts are disabled by default; a trusted fixture can opt
  into scripts inside a sandbox **without** `allow-same-origin`; external
  network fetch/XHR, frames, workers, plugin objects, form submission and
  base tag overrides are blocked by CSP/sandbox. No broad privileged bridge.
  The current version is for reviewed/controlled local fixture artifacts, not
  arbitrary hostile web code. Browser self-navigation and unusual URL
  schemes are not comprehensively contained by CSP; a production untrusted
  runtime needs separate origin, outbound/network and navigation controls,
  review of any script privilege, and resource limits. ES module loading
  from an opaque origin may need a deliberately designed isolated
  alternative; no permissive CORS added here.
- Publish only after the trusted local/synthetic worker finishes and leaves
  a **quiescent** output directory. Final-component no-follow, canonical
  paths, file size bounds, descriptor/inode checks and metadata rechecks
  reject ordinary symlinks/replacements. This is not a POSIX hostile
  concurrent filesystem security boundary; a production publisher must
  stage into a host-owned location not writable by the worker. Source
  completeness and runtime correctness are independently tested, not inferred
  from the presence of a manifest.

## Core / managed worker / Canvas integration (not wired by this package)

1. On an accepted terminal managed worker turn with the canonical
   project/worker/session/turn lineage, the host chooses a dedicated staging
   directory for that project. The current synthetic worker creates
   `preview.html` in its disposable workspace; copy only that explicit
   expected file into host-owned staging (later a controlled build manifest
   can enumerate assets). Never treat a worker-supplied artifact path as
   authorization. Recheck current requested revision and host ownership;
   do not publish stale or canceled run output.
2. Publish the actual files, then commit the exact returned canonical
   `Surface` and its `ArtifactRef` through the server-owned register/
   update + event path. Persist the lineage and manifest separately in the
   evidence runtime; no manual success claims. The host must coordinate
   snapshot and metadata lifecycle, handle a failed commit, and restore
   pinned bytes from verified durable storage after restart. In-memory
   snapshots here intentionally do **not** survive process restart.
3. Mount `/preview/` on the same configured Canvas origin (proxy the route
   in Vite/local harness and production appropriately). Integrate
   `authorize` with the existing server session/project authorization,
   including each historical pin. The bare dashboard local-bearer API is
   not enough for a browser iframe: use an already authenticated,
   origin-bound, scoped preview request mechanism, e.g. appropriate
   HttpOnly owner session cookies. Never put bearer tokens or credentials
   into the preview URI; do not enable this path if iframe authorization
   cannot be enforced.
4. Canvas already recognizes same-origin `/preview/` ArtifactRefs and
   sandboxed iframe embedding. Use only Core-owned surface events to switch
   pins and preserve selected project/revision; keep artifact ID and digest
   visible in evidence. A standalone generated site is interactive when
   scripts are explicitly allowed, but not automatically inspectable through
   the existing selection bridge. A later trusted renderer/bridge can
   expose exact object selections; never let a generated document invent
   privileged host actions or mark requirements passed.
5. To verify, open the actual rendered artifact, record the canonical root
   digest, independent file and runtime observations; repeat after a real
   controlled correction and ensure the old pin remains unchanged. The
   current package tests this behavior in a standalone host harness, not an
   end-to-end live coding-agent session.

This branch owns only `packages/workspace-preview/`; the integration lane
must regenerate the root npm workspace lockfile and wire Core, auth and Canvas
before claiming live product functionality. The browser test must be run
explicitly (with Chromium available); unit tests do not silently substitute a
DOM mock.
