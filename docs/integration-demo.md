# Local integration demo

This is a real, loopback-only fixture application. It does not access a real
Codex account, sponsor API, production Oracle instance, private user data, or
a public Fly deployment. Browser and Core modes are deliberately distinguishable.

## Install and verify

Use Node 24.24.0, then:

~~~sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm run build
npm test
npm run test:integration
npm run replay
# After installing Chromium with Playwright:
npm run test:browser:core
~~~

The workspace and integration tests cover the independently integrated implementation lanes. The
integration suite exercises actual Core HTTP and committed SSE through the
same HttpWorkspace adapter used by the browser, shared service state,
idempotency, scoped permissions, stale feedback, durable restart, and an
explicit synthetic Codex app-server subprocess whose observable fixture
events are persisted in Core. Neither set requires any real provider key.

The replay prints actual and expected behavior, committed event evidence,
and the approval in this deliberately unchanged baseline replay (not the separate intent-evidence host). On the deliberate original baseline the
service regression reports 4/5 passing scenario groups. This is not a green
product release. npm run replay -- --assert returns failure if the service
regression is red; normal replay exits zero when it successfully captures
the evidence.

## Browser-only workspace

~~~sh
npm run demo:web
# http://127.0.0.1:4711/?fixture=1
~~~

This mode has a working isolated website mockup, local editing and explicit
synthetic activity. No Core or real agent is connected. To create a blank
workspace, use New workspace; to make or edit the included interactive
example, use the workspace control. Browser storage persists local fixture
state, not live provider credentials.

## Authenticated Core + real message-service fixture

Terminal 1 (choose a private, untracked database and a new local token):

~~~sh
mkdir -p .merlin
export MERLIN_AUTH_MODE=local-fixture
export MERLIN_OWNER_TOKEN="$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64url"))')"
export MERLIN_DB_PATH="$PWD/.merlin/demo.sqlite"
export MERLIN_ALLOWED_ORIGINS=http://127.0.0.1:4711,http://localhost:4711
# Use the same token in terminal 2 and in your browser's Connect dialog.
npm run demo:core
~~~

Terminal 2 (load the same token without committing it or placing it in a URL):

~~~sh
npm run demo:seed
npm run demo:web
~~~

Use shell-private environment setup or copy the ephemeral value into the
terminal without putting it in shell command history. Never place the token
in a tracked file. Seed verifies local-fixture auth mode and creates/reuses
one Studio reservation — synthetic fixture project using authenticated
loopback Core. It prints only non-secret project/surface identifiers. The
standalone Core CLI and repeated seed command were verified against a fresh
local database; the second seed reused the first project.

Open http://127.0.0.1:4711 (without the fixture query override), open the connection status control in the header (Offline or Local fixture), choose Connect to Core, and provide the configured local owner token. The token remains in
browser memory; reconnect after a full browser reload. Choose the seeded
project. Its synthetic test surface shows actual and expected reservation
state, input messages, mismatches and independently evaluated regression
results.

1. Send RESERVE CAMERA, then CANCEL, then STATUS, then RESERVE LIGHTING.
2. Notice that the baseline CANCEL responds successfully but retains the
   camera. The expected state is null. The later messages show the
   consequence of that defect.
3. Select an observation and enter your correction. Preserve feedback as a
   proposed requirement and approve it as owner. This is an actual persisted
   user event and requirement in the basic message fixture, not the separate
   owner-reviewed intent-evidence workflow. The proposal
   binds exact text and selection to the recorded feedback event; stale or
   mismatched evidence is rejected. After the surface advances, approval
   remains linked to the historical revision rather than claiming current
   verification.
4. Run checks; the independently declared scenario groups show the failing
   cancellation behavior. Reset fixture clears the synthetic session only.
5. Stop and restart Core with the same database and token to inspect
   recovered project state and approved feedback. Nothing consumes Codex
   allowance here.

The standalone CLI binds to loopback in fixture mode. Do not expose this
fixture or its token publicly. Permission and provider activation are
different operations; production needs its own qualification.

## Separate tested workflows and live qualification
- The intent compiler and trusted local evidence host now have actual
  independent browser gates. See [judge/demo guide](judge-demo.md). Their
  owner-reviewed measurement verification is distinct from the original
  uncompiled baseline replay described above.
- The managed-command UI and immutable preview path are tested through a
  real deterministic synthetic app-server subprocess. A standard CLI
  message-fixture launch does not configure the trusted preview/evidence
  hosts; the dedicated browser gates do. Real worker entitlement, actual
  live model use and a verified live agent repair remain separate gates.
- Live Box, Pinecone, Deepgram, WorkOS and Fly authentication/connector
  availability have not been verified here. The integration package has
  provider-independent local tests, not sponsor award evidence.
- No public deployment, invitation, purchase, or real user account is created.
  The core is single-process and needs production authorization and isolation.

The authenticated Core browser smoke uses the production Vite preview on
loopback, a new in-memory Core fixture and a disposable bearer. The browser
really authenticated, rendered the four message cases, persisted the selected
correction and approval, displayed the 4/5 intentionally failing regression,
received an independent client's new SSE revision, and recovered approval
after re-authentication on reload. No bearer appeared in a URL or storage,
and there were no browser page errors. The current browser test also
rejects attempted collaborator-forged state, ignores a noncanonical streamed
payload and holds a real successful feedback response for object A while the
user selects B; B never acquires A's evidence. Run npm run test:browser:core after
building and installing Playwright Chromium. MERLIN_CORE_BROWSER_PORT can
override the loopback-only test port (default 4813).

The original browser QA suite was also run against the production build with
actual headless Chromium 158: desktop and mobile selection, drag/focus, sandbox
isolation, revisioned styling, preserved feedback, approval, project/reload and
voice shell passed without browser page errors. The bundled browser executable
was provided from a disposable test environment (not a project dependency).
See docs/verification.md for reproducible browser commands and the CI gates.
Inspect the [actual CI runs](https://github.com/omnmlr/agent-merlin/actions/workflows/ci.yml) for the exact commit. On main `277c991`, the hosted run reached the intent browser gate and failed to start its sandboxed downloaded Chromium on the Ubuntu runner; later gates did not run. The local checks and hosted run are not interchangeable.
