# Workspace preview component integration

New files only; integrate after Core managed-preview host and Canvas voice
changes are merged. The component is not yet mounted in the main Nocturne app.

## Wire into existing Canvas

- Memoize one `new WorkspacePreviewClient(localFixtureBearer)` for the current
  authenticated connection. External owner auth passes an empty bearer and
  uses the existing verified same-origin cookie. Never put the local bearer
  or access ticket in URL, event, local storage or props forwarded to iframe.
- Mount `WorkspacePreviewControls` in the existing managed context panel:
  `{client, snapshot, agent, status, visible, refreshWorkspace}`.
  `snapshot` is authoritative Core project state (including role, events and
  canonical surfaces). `agent` comes from current validated selected managed
  session state or null when detached/stale. `refreshWorkspace(projectId)`
  must refresh/commit only the current project, not append a client-produced
  surface or trust the publication receipt as latest state.
- Mount `WorkspacePreviewFrame` instead of the generic `PreviewFrame` for
  canonical `workspace-preview` surface (it takes `{client,snapshot,status,
  visible}`). Do not render the same managed pin twice. It only uses the
  current canonical surface, with current owner auth; use the standard
  renderer for unrelated registered previews. The combined
  `WorkspacePreview` export is the standalone fixture composition.
- Configure trusted ingress to route **both** `/api/` and `/preview/` to the
  same Core for the current Canvas origin. Default dev config presently
  requires this explicit integration. The host must opt in to the exact
  loopback preview capability. Preview controls stay disabled when host
  capability is not enabled, or for serve-only external mode.

The controls identify an exact **candidate** from the current quiescent
synthetic session and unique accepted/file/completed event evidence. Core still
independently checks private owner admission and bytes captured at completion.
An owner explicitly clicks Publish. The client re-fetches authoritative
project, agent and capability before sending the exact request; no changed
candidate is silently substituted. It validates the response's revision,
surface, immutable manifest, separate HTML digest and event lineage; refreshes
Core and never adopts a historical receipt as current view. No automatic
mutating retries. On uncertain/error result inspect current Core state;
a missing candidate cannot be guessed from old messages.

The browser requests a path-scoped HttpOnly ticket for the exact current pin
in fixture mode only; it verifies the protected HTML HEAD/ETag with
same-origin credentials **without Authorization**, rechecks canonical state,
and then mounts a no-script, opaque-origin iframe with the exact canonical
path. Existing external owner session is used only in serve-only mode.
Ticket expiry, lost owner role, connection loss, project or pin change close
the frame. Reopen explicitly after expiry/error; delayed response from old
scope cannot restore it. The validated HTML response and rendered frame are
not evidence of live Codex inference, model reasoning or a passed user
requirement. There is intentionally no privileged generated-document action
or DOM-selection bridge here.

## Verification

With the exact Core preview host and workspace-preview package in the
workspace, run:

```sh
npm run typecheck -w @merlin/web
npm test -w @merlin/web
cd apps/web
CHROMIUM_PATH=/path/to/chromium \
  MERLIN_PREVIEW_SCREENSHOTS=./test-results \
  node --experimental-strip-types tests/workspace-preview-browser.mjs
```

The Node tests actually run the synthetic agent adapter subprocess and Core
HTTP with real SQLite. They cover exact current candidate/receipt,
published r0 and r1, path-scoped ticket and protected HEAD, old pin unchanged,
restart (old tickets invalid, new ticket works), wrong project/role,
ambiguous/cancelled evidence and a real interrupted turn. The Node transport
models path-scoped cookies only because Node fetch itself has no cookie jar.

The separate real Chromium test uses React, Vite same-origin proxy, actual
Core and normal browser cookies. Owner click twice produces two immutable
publications, actual iframe HTML reflects each distinct synthetic turn, and
an older pin still returns its old bytes. Tests pause/reconnect, switch
project/role, and delay a real ticket response across project switch; no
stale frame, public URL bearer, or external network requests occur.
No provider login, live model, production site, external compute or spend.
The fixture's visual shell exercises the component, not a redesign of the
Nocturne app. The test screenshots are ephemeral; they are not proof that
the main app is already wired.

Production Nocturne integration is now tested separately via
`npm run test:browser:preview-canvas -w @merlin/web`. The standalone harness
remains a focused client/frame contract test. Both use the real local Core and
synthetic subprocess; the production test uses an optional deterministic
original site output and an explicitly disabled host variant of the same
fixture helper. No actual inference, external downloads, provider or deployment
is involved.
