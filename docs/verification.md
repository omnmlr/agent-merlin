# Reproduce and verify Merlin

Merlin's automated checks validate synthetic and provider-independent behavior.
They do not establish that a real coding agent, a sponsor API or a public
deployment is connected. The [Quality gates workflow](../.github/workflows/ci.yml)
runs on pushes to main, pull requests targeting main, and manual dispatch, using
a standard GitHub-hosted Ubuntu runner, Node 24.24.0, the committed npm lockfile,
and no provider credentials. Missing dependencies, tests or browser
installation fail the job. Both the standalone canvas and authenticated
loopback Core are exercised in actual Chromium.

## Reproduce locally

At the commit under review, use Node 24.24.0 and the root lockfile:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm run build
npm test
npm run test:integration
```

Optional interactive check after the build:

```sh
npm exec --workspace @merlin/web --offline -- playwright install --with-deps chromium
npm run preview --workspace @merlin/web -- --port 4711 --strictPort
```

In another terminal with the preview serving:

```sh
MERLIN_TEST_URL=http://127.0.0.1:4711/ npm run test:browser --workspace @merlin/web
```

On platforms where Playwright's OS dependency installer is not applicable, use
the [official browser installation instructions](https://playwright.dev/docs/browsers)
for that platform. The browser script opens the explicitly labelled local
fixture, asserts actual desktop/mobile interaction and saves screenshots in
`apps/web/test-results/` by default. The separate authenticated Core browser
smoke starts and stops its own loopback Core and preview, creates new synthetic
credentials in memory, and tests the actual shared reducer, visual feedback,
approval, failing regression, SSE and reconnect:

```sh
npm run test:browser:core
```

Both browser scripts support an explicitly installed Chromium executable via
`CHROMIUM_PATH`. CI uses ephemeral runner storage and does not upload artifacts.
Browser download or assertion failures are not ignored.

## Observable backend evidence

```sh
npm run inspect --workspace @merlin/demo-message-service -- --json
npm run regression --workspace @merlin/demo-message-service
```

The original synthetic reservation service intentionally contains one known
cancellation defect: it reports success without releasing equipment. The
independent scenario evaluator must show that mismatch, not hide it. In the
[verified fixture baseline](https://github.com/omnmlr/agent-merlin/commit/f3839eb799b4f38baa9efda154b0d7db2f69a1b6),
the harness passed 8/8 checks (including real loopback HTTP requests); the
behavioral regression correctly passed 4/5 scenario groups and exited 1.
A disposable **manual** correction passed 5/5 with reference expectations
unchanged. This is not evidence that an agent performed the repair. An unchanged
baseline's red behavioral result is intentional and separate from CI's
harness/integration gates. The workflow does not treat every nonzero test
exit as success.

## Evidence limits and review

- The initial workflow is not itself proof that GitHub Actions has run. Inspect
  the [actual run for the reviewed commit](https://github.com/omnmlr/agent-merlin/actions/workflows/ci.yml).
- Local fixture, browser rendering and deterministic model/provider transport
  tests are distinct from actual authenticated model/provider calls. The
  initial canvas lane could not run Chromium locally when its download was
  refused. The integration candidate subsequently ran actual headless Chromium
  locally against both standalone and authenticated Core fixtures. Its two
  browser QA suites passed, but the CI browser gate must still run independently.
- A live repair requires actual managed-agent file changes, an independent
  regression run and unchanged approved expectations, with real endpoint and
  permission checks. A live sponsor demonstration requires genuine scoped
  provider operations on synthetic data, without public credentials. See
  [the end-to-end acceptance protocol](../tests/README.md) for precise gates and
  fair comparison rules.
- This CI does not deploy, invoke inference, require paid runners, publish
  artifacts, install arbitrary third-party actions or read account secrets.
