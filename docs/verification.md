# Reproduce and verify Merlin

Merlin's automated checks validate synthetic and provider-independent behavior.
They do not establish that a real coding agent, a sponsor API or a public
deployment is connected. The [Quality gates workflow](../.github/workflows/ci.yml)
runs on pushes to main, pull requests targeting main, and manual dispatch, using
a standard GitHub-hosted Ubuntu runner, Node 24.24.0, the committed npm lockfile,
and no provider credentials. Missing dependencies, tests or browser
installation fail the job. The standalone canvas, authenticated loopback Core, managed synthetic subprocess and intent layout evidence are exercised in actual Chromium. Sandbox-required gates explicitly launch a qualified browser with sandbox enabled. The Sprite kit is checked offline and with a private loopback fixture.

## Reproduce locally

At the commit under review, use Node 24.24.0 and the root lockfile:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm run build
npm test
npm run test:integration
npm run test:sprites
```

`npm run test:all` runs all three test gates in the same order.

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

The managed canvas additionally uses Core's owner-only admission journal and
fresh exact approval previews (not tab-local context), tested against a real
local synthetic Codex subprocess. The intent compiler checks held-out layout
changes against actual Chromium measurements:

```sh
npm run test:browser:managed
npm run test:browser:intent
```

Protected workspace preview publication has two additional browser gates. The
client harness checks the exact local Core authorization, revision, scoped
ticket and immutable HTML contract. The production canvas suite starts two
managed synthetic turns, explicitly publishes their actual deterministic HTML,
checks revision history, handles project changes and delayed ticket responses,
and proves viewer rejection and a disabled preview host remain honest. No
live model or hosted service is contacted in either suite.

```sh
npm run test:browser:preview-client
npm run test:browser:preview-canvas
```

The browser scripts support an explicitly installed Chromium executable via
`CHROMIUM_PATH`. For the intent, evidence-runtime, intelligence evidence,
intent-evidence Core host, orchestration, presence and visual selection browser gates, use a maintained
installation that can launch with Chromium sandbox enabled. CI uses the
Ubuntu runner's installed Google Chrome at `/opt/google/chrome/chrome` for
these gates and first requires a real offline sandbox-enabled launch with no
sandbox-disabling flags. Other browser gates retain the locked Playwright
browser. Do not change OS policy, weaken sandboxing, or silently skip a failed
browser gate. See [Chromium's explanation of Ubuntu AppArmor profiles](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md)
and the [runner software inventory](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md). CI uses ephemeral runner storage and does not upload artifacts.
Browser download or assertion failures are not ignored.

## Offline Sprite kit

The [operator kit](../infra/sprites/README.md) was integrated from exact source
[cf76b2e](https://github.com/omnmlr/agent-merlin/commit/cf76b2e126fa0dc0888c46a8479f079d1c77f9ca),
with the [authoritative canvas source b3a71df](https://github.com/omnmlr/agent-merlin/commit/b3a71df311f1ec0bcb695674bde8c78d0321a564)
in the exact source assembly
[dbdb43b](https://github.com/omnmlr/agent-merlin/commit/dbdb43bb89666ad252bbe4f7fd042d63f730a531).
The kit's cost estimate is explicitly a historical local benchmark at its
recorded earlier commit, not a measurement of this assembly on Fly. A real
operator must choose a newly reviewed immutable release SHA and independently
verify the account, scope, spend, credit expiry and every manual gate; the
example spec is fictional and must not be reused for deployment.

`npm run test:sprites` executes 13 offline guards. CI also invokes the pure
planning CLI's synthetic demo and dry-run (prints a plan only) and the
**explicit** `--fixture-only --check-only` private launcher with a new
protected, disposable test token and state directory. It verifies actual
loopback Core rejects unauthenticated access and serves a synthetic project,
then shuts down its own local processes. The kit's planner imports no process
execution or network API. No Fly CLI execution, deployment, provider calls,
real credentials, credits or costs are implied by these checks.

## Sponsor host Core integration

The [sponsor host integration record](sponsor-host-integration.md) pins the
exact source assembly and documents its 226 passing root checks and four
actual Chromium suites. Core's optional Box, Pinecone and Deepgram host is
disabled by default. Its new HTTP tests use inert finite provider transports,
a real SQLite authority journal and disposable local synthetic input; they
are not evidence of native provider access, actual recorded voice, or paid
operations. See the [Core sponsor host route contracts](../apps/server/README.md#sponsor-host-authority-box-pinecone-deepgram)
and the integration record's outstanding native qualification gates. The later
[approved-memory readback contract](../packages/integrations/PINECONE-READBACK.md)
is explicitly synthetic in Core; the [preview archive contract](../packages/integrations/PREVIEW-ARCHIVE-CONTRACT.md)
was an isolated proof before PR 11. The merged source adds a separately enabled, owner-only [local fixture archive host](../apps/server/PREVIEW-ARCHIVE-FIXTURE.md), qualified in the protected Chromium/Core gate with synthetic Box archive/readback, restart and uncertain-effect fencing; it is not a native Box integration. Box checkpoint and
memory readback tests do not establish a native connector or consent gate
beyond their fixture scope.

## Recovered Core orchestration qualification

Run the protected browser/process scenarios separately from the root offline checks with the qualified Chrome executable defined above:

```sh
CHROMIUM_PATH=/path/to/qualified/chrome npm run test:browser:orchestration --workspace @merlin/server
```

[PR 16](https://github.com/omnmlr/agent-merlin/pull/16) passed [39/39 natural PR quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52214258057); its merge [02eeaae](https://github.com/omnmlr/agent-merlin/commit/02eeaae76873eb81cf4a09c2b86bbc3e134dc316) passed [39/39 natural main quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52217953345). The recovered Astra coordinator is integrated into opt-in local Core orchestration with two protected Chromium/process scenarios: actual rendered registered-object correction, reconnect/restart, canonical publication and independent measurements; and unattended reviewed fixture publication with no connected client (three pins, two measured verifications, one protected regression). The status projection exposes only pending decision IDs and hashes and invalidates verification when its approved baseline is revoked; actual revocation and restart are exercised. The worker subprocess is deterministic and synthetic, not a live model. The scheduled checkpoint host remains a separate synthetic host, not Core's native provider transport. Both natural runs report two tests, zero failures and zero skips in this gate. The earlier [PR 15 CI run](https://github.com/omnmlr/agent-merlin/actions/runs/52210328486) exposed an old strict scheduled fixture wire's missing new capability field. PR 16 requires the exact fixed checkpoint capability, retains the fenced receipt identity and rejects alternate capabilities; no provider or approval guard was relaxed. See the [Astra handoff](ASTRA-ORCHESTRATION-HANDOFF.md) and [orchestration API](../packages/intelligence/ORCHESTRATION-API.md) for qualification details. Actual hosted agent execution and all native workflow joins remain outstanding.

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

- A workflow file is not proof that all hosted gates passed. [Run #24 at main 277c991](https://github.com/omnmlr/agent-merlin/actions/runs/52079943951) passed install, build, workspace/integration/Sprite and early browser gates, then failed launching the sandboxed Playwright developer Chromium on Ubuntu. Later browser gates were skipped. Inspect
  [Draft PR run #26](https://github.com/omnmlr/agent-merlin/actions/runs/52081105853) verified the runner-installed Chrome sandbox preflight and passed intent, evidence, preview and voice. It later failed on the older Aurora mobile selection test; a real bridge-readiness gate and new Azure visuals were independently qualified locally at that historical point. This earlier failure is not the status of later reviewed source.
- Exact [PR 6 head 39b5c89](https://github.com/omnmlr/agent-merlin/commit/39b5c89d93fafa33b731c41a8bdab2d9d5c8e3cc) passed [37/37 hosted quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52132567820). Its merge [7882156](https://github.com/omnmlr/agent-merlin/commit/78821561056268a3aa62d81f2990d900fd57e259), verified with a zero-file source diff, passed [37/37 natural main quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52134607285). These checks qualify the reviewed source and the synthetic local fixture only. See the [judge/demo guide](judge-demo.md#2-verify-the-difficult-workflow-without-credentials) for the built static inventory and its deployment boundary. Inspect the [actual run for any later reviewed commit](https://github.com/omnmlr/agent-merlin/actions/workflows/ci.yml).
- The subsequent [PR 8 main push](https://github.com/omnmlr/agent-merlin/actions/runs/52140358559) passed 37/37 quality steps with the bounded offline voice components; their additional loopback browser evidence is described in the [combined offline voice qualification](combined-offline-voice-qualification.md). [PR 9 head a5836a2](https://github.com/omnmlr/agent-merlin/commit/a5836a27093ed62a0f8b3ab3b3fae21ecdb63c8d) passed [37/37 hosted steps](https://github.com/omnmlr/agent-merlin/actions/runs/52140730334), then exact zero-file-diff merge [7b7c560](https://github.com/omnmlr/agent-merlin/commit/7b7c56042206a4ec439461d6f28f640bff95f5fb) passed [37/37 natural main quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52142148446). This is offline and synthetic integration evidence, including fixture-only memory readback and the distinct preview archive contract; no live Box/Pinecone data operation, full call or production agent is established.
- [PR 10](https://github.com/omnmlr/agent-merlin/pull/10) passed [37/37 natural PR quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52143335601) and its merge [9bc17ae3](https://github.com/omnmlr/agent-merlin/commit/9bc17ae3e16670f96c02452ea77490d900cb0e98) has verified zero-file source diff. The recovered Astra orchestration is exercised synthetically, not by a real model or managed provider. [PR 11](https://github.com/omnmlr/agent-merlin/pull/11) passed [37/37 natural PR steps](https://github.com/omnmlr/agent-merlin/actions/runs/52146263135) and its exact zero-file-diff merge [779ad16](https://github.com/omnmlr/agent-merlin/commit/779ad168c2dc076b007b5af5741a6c979fb08030) passed [37/37 natural main steps](https://github.com/omnmlr/agent-merlin/actions/runs/52149541074). The separate [scheduled checkpoint fixture host](../packages/intelligence/SCHEDULED-FIXTURE-HOST.md) was tested against real local Coordinator/SQLite recovery, with a fixed synthetic task, and remains isolated, not mounted in Core or a qualified full call.
- [PR 12](https://github.com/omnmlr/agent-merlin/pull/12) passed [38/38 natural PR steps](https://github.com/omnmlr/agent-merlin/actions/runs/52149871123); its exact zero-file-diff merge [6987c99](https://github.com/omnmlr/agent-merlin/commit/6987c991e6a3bea3b6ff80f03c503503025dda5a) passed [38/38 natural main steps](https://github.com/omnmlr/agent-merlin/actions/runs/52153123570). The scoped voice browser gate confirms actual loopback sockets and measured silent Web Audio scheduling/stops, consent, mute, drain acknowledgement, interrupt/disconnect/project switch and absence of public/signed-out entry. It does not use a microphone, Core, live provider or external requests. That main public static inventory was 23 files, 3,000,994 bytes, digest `96a549a52666165d14daaab597fe94e1c71445f3bd6ebb5c0d78bf231c4ff611`; ordinary web dist remained byte-identical. This is build evidence only, not deployment or approval to publish.
- The latest exact [02eeaae main run](https://github.com/omnmlr/agent-merlin/actions/runs/52217953345) reproduced that same public static inventory (23 files, 3,000,994 bytes; SHA-256 `96a549a52666165d14daaab597fe94e1c71445f3bd6ebb5c0d78bf231c4ff611`). This remains historical build inventory, not a deployed artifact or permission to publish.
- Local fixture, browser rendering and deterministic model/provider transport
  tests are distinct from actual authenticated model/provider calls. The
  initial canvas lane could not run Chromium locally when its download was
  refused. The integration candidate subsequently ran actual headless Chromium
  locally against both standalone and authenticated Core fixtures. Its two
  browser QA suites passed; no later CI result should be inferred from those
  historical local runs.
- A live repair requires actual managed-agent file changes, an independent
  regression run and unchanged approved expectations, with real endpoint and
  permission checks. A live sponsor demonstration requires genuine scoped
  provider operations on synthetic data, without public credentials. See
  [the end-to-end acceptance protocol](../tests/README.md) for precise gates and
  fair comparison rules.
- This CI does not deploy, invoke inference, require paid runners, publish
  artifacts, install arbitrary third-party actions or read account secrets.
