# Agent Merlin

**A workspace for working *with* AI agents, not just talking to them.**

Imagine pointing at something an agent is building, explaining what should change, and watching the next version take shape. Merlin is an open-source project that brings an agent's work, your instructions and the evidence of what changed onto one shared visual canvas.

[**Try the live Merlin workspace**](https://demo--agent-merlin-qualify--default--francis-343.sprites.app/) · [Public demo implementation](infra/public-demo/README.md) · [Judge/demo guide](docs/judge-demo.md)

The Hack-mas public workspace runs on a Fly Sprite, opens the actual public OpenChess website, and offers typed or spoken conversation in every workspace. A local CPU model answers the visitor; the Fly native Deepgram connector transcribes microphone turns and synthesizes replies. The prototype does not require a login or review code.

On January 2, 2027, an actual Sprite voice request using a non-sensitive synthetic recording returned the transcript “What is open chess?”, a generated OpenChess answer, and a 685,484-byte native Deepgram WAV reply. Browser minimization/restoration and the voice consent UI were independently verified. Physical microphones/speakers on a visitor's phone remain device-dependent. The public workspace does not expose private projects, credentials, live Codex execution, direct DOM inspection or editing of the external site. An earlier browser-local fixture is historical engineering evidence only, not the current public demo.

**Hack-mas integrations:** Fly Sprites provides persistent compute. Native Deepgram performs speech recognition and spoken replies. Native Box was exercised on Merlin's private qualification Sprite on December 29: an actual checkpoint was archived, the process restarted, the checkpoint recovered, and the restored bytes verified against the originals. Box remains an owner-only archive workflow; the public guest demo does not expose private Box contents or credentials.

**January 2 live build:** the public demo also opens a commit-pinned OpenChess workspace, with the original glowing Merlin brush available within the interactive local website view. Selecting or circling a navigation link and speaking an explicit rename/removal updates that isolated view without modifying the deployed external website.

## Why Merlin?

Most agent workflows separate the conversation from the thing being built. Merlin brings them together, with three principles:

- **See the work.** An adaptive canvas can display real artifacts and observable working state rather than simulated progress.
- **Direct the work in context.** An instruction can be bound to an exact revision and selected object, rather than an agent having to guess what “this button” means.
- **Verify what changed.** A correction can become a reviewed, independently measurable requirement, so an agent's claim is not the only evidence that a change worked.

The long-term vision is a persistent, collaborative workspace for existing agents, starting with coding and design workflows. Existing agents do the work; Merlin provides the coordination, context, review and verification. The current prototype deliberately focuses on bounded workflows instead of claiming it can control every application.

## Bring your own API key (BYOK)

Merlin is open source and does not bundle a model key or an inference allowance.
Real model work is disabled by default; each self-hosted deployment owner must
provide their own eligible provider API key through the trusted hosting
connector and authorize its bounded usage. Your provider bills your account,
not Merlin's maintainers. The API key stays in the hosting control plane,
never in the browser, repository, project workspace, or a Merlin plan file.
See [the self-host BYOK setup](docs/bring-your-own-key.md). A hosted judging
allowance would be a separate, deliberately provisioned and capped demo; none
is enabled or available for public use here. The current credential-free
preview remains a clearly labeled local fixture, not live inference.

## Try Merlin locally — no account or model key needed

Use Node 24.24.0 (Node 22.13+ required). From a new checkout:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run demo:web
```

Open **http://127.0.0.1:4711/?fixture=1**. This is an interactive browser-local
fixture, not a running model: select an object in the included website,
change its color or corners, apply the change, and inspect the resulting
revision. No provider, Core connection, or cloud account is required. In the
current merged source, Inspect mode also offers **Circle object**:
a deliberate closed stroke selects one visible fixture object; stale or
ambiguous spatial references cannot authorize a change. **Choose object**
is an explicit selection alternative if the isolated preview misses the click;
selecting an object is not an edit.

For the optional festive skin, open Merlin's controls and submit `Turn on the Christmas lights`; `Turn Christmas mode off` restores the approved default.
This is a typed local presentation command, not a voice/provider operation.
For a clearly labelled simulated call, open the local development fixture at
**http://127.0.0.1:4711/?fixture=1&call-demo=1** and choose **Start local call rehearsal**. It has listening/thinking/speaking, quiet/mute, interrupt and hangup
controls but no microphone, live audio or connected agent.

## What has been demonstrated?

| Stage | Evidence | Boundary |
| --- | --- | --- |
| Public preview (historical v2 and active v3 behavior) | Independently reproduced v2 edit; v3 local selection, exact r2 → r3 correction, actual 24px radius, and retention after reload | Browser-local fixture; no live agent or provider evidence and no verified deployed-byte/repository correspondence |
| Historical main source | [8f24bab](https://github.com/omnmlr/agent-merlin/commit/8f24bab293c6f3f4d7c1545c264e34c78a691236) · [35/35 hosted CI steps passed](https://github.com/omnmlr/agent-merlin/actions/runs/52092402277) | Synthetic managed worker, persistent Core/preview, independent evidence, reviewed audio and auth tests; no live inference |
| Private Fly release | [fd56062](https://github.com/omnmlr/agent-merlin/commit/fd56062e3b4b6b94de8ab00e2133da451dadb4d4) built on an actual private Fly Sprite; 11 integration checks passed; private ingress verified | Protected infrastructure and fixture execution, **not** a live agent or native connector qualification |
| Separate private native speech evidence | Operator-observed native Deepgram STT (2.355s synthetic utterance) and finite Draco TTS on a private Fly Sprite; separate private receipts | Bounded speech operations only; not continuous live dialogue, model inference or a public endpoint |
| Historical integrated candidate | [64e233b](https://github.com/omnmlr/agent-merlin/commit/64e233b06c5e776f930fadd265a4c9d9abb7a848) · [all six hosted qualification lanes passed](https://github.com/omnmlr/agent-merlin/actions/runs/52125641296): 434 root tests, strict builds, sandboxed browser evidence and both unchanged owner-design tests | Source qualification at that checkpoint; no deployment or live provider proof |
| Earlier qualified merged source | [7882156](https://github.com/omnmlr/agent-merlin/commit/78821561056268a3aa62d81f2990d900fd57e259) · [PR 6: 37/37 quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52132567820) · [main: 37/37 quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52134607285) | Exact PR/merged source match; protected fixture click/tap and explicit selection, build inventory, owner review and offline tests. Not deployed; no real WorkOS sign-in, live model or full-call proof |
| Earlier qualified merged source | [7b7c560](https://github.com/omnmlr/agent-merlin/commit/7b7c56042206a4ec439461d6f28f640bff95f5fb) · [PR 9: 37/37 quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52140730334) · [main: 37/37 quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52142148446) | Exact PR/merged source match; bounded offline voice components, scoped fixture memory readback and preview archive contract proof. Source qualification only, not deployed or a real provider workflow |
| Earlier qualified merged source | [9bc17ae3](https://github.com/omnmlr/agent-merlin/commit/9bc17ae3e16670f96c02452ea77490d900cb0e98) · [PR 10: 37/37 quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52143335601) | Exact zero-file PR/merge diff; recovered Astra orchestration contracts and synthetic managed-worker tests. Not a production agent or live provider run. |
| Qualified merged source | [779ad16](https://github.com/omnmlr/agent-merlin/commit/779ad168c2dc076b007b5af5741a6c979fb08030) · [PR 11: 37/37](https://github.com/omnmlr/agent-merlin/actions/runs/52146263135) · [main: 37/37](https://github.com/omnmlr/agent-merlin/actions/runs/52149541074) | Actual protected browser evidence for the local owner-only preview archive with synthetic Box transport; isolated scheduled checkpoint host, synthetic work only. |
| Earlier qualified merged source | [6987c99](https://github.com/omnmlr/agent-merlin/commit/6987c991e6a3bea3b6ff80f03c503503025dda5a) · [PR 12: 38/38](https://github.com/omnmlr/agent-merlin/actions/runs/52149871123) · [main: 38/38](https://github.com/omnmlr/agent-merlin/actions/runs/52153123570) | Exact PR/merge source match; scoped loopback voice browser evidence, no microphone, live agent or provider operation. Source qualification, not deployment. |
| Earlier qualified merged source | [02eeaae](https://github.com/omnmlr/agent-merlin/commit/02eeaae76873eb81cf4a09c2b86bbc3e134dc316) · [PR 16: 39/39](https://github.com/omnmlr/agent-merlin/actions/runs/52214258057) · [main: 39/39](https://github.com/omnmlr/agent-merlin/actions/runs/52217953345) | Recovered Astra opt-in local Core orchestration; two protected Chromium/process scenarios, unattended fixture publication, exact independent verification and owner-only reconnect status. Synthetic worker only, no live model, provider or deployment. |
| Earlier qualified main reference | [7d2a1b4](https://github.com/omnmlr/agent-merlin/commit/7d2a1b431ea09f09b08d573c6aa67de3ea178537) · [39/39 main quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52228531425/job/161510719097) | Approval-event commit rendezvous and all preceding protected fixture gates; public static inventory reproduced (23 files, 3,000,994 bytes). Not a new deployment or live model/provider proof. |
| Earlier qualified source | [PR 24](https://github.com/omnmlr/agent-merlin/pull/24) · [39/39 natural PR quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52370074958/job/161983662662) | Verified PR head `613fd9a`, zero-file diff to merged main `45b39d2`; includes owner-bound Codex quota observations. Separate [main push CI](https://github.com/omnmlr/agent-merlin/actions/runs/52409421018) subsequently passed. No live account, model or connector operation. |
| Latest independently verified source | [Combined PR 30](https://github.com/omnmlr/agent-merlin/pull/30) · [39/39 natural PR quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52411461894/job/162124273667) | Exact PR head `73e317e`, zero-file diff to merge `da862839`. Combined source qualification only, not live account/provider or deployment proof. [Main push CI](https://github.com/omnmlr/agent-merlin/actions/runs/52413204785) was still in progress at review. |

The qualified source includes a private owner structured-design flow: create a bounded
document, select its actual button, specify a dimension change, review the
measured proposal, explicitly approve and independently verify the result.
Its browser qualification checks actual measured width/height and preservation,
not a live model or arbitrary executable editing. The earlier hosted owner guard
was blocked by an insecure preinstalled browser path; CI now installs a verified official Chrome package in a protected root-owned
path and its unchanged owner guard passes 2/2. Historical source checkpoints, current merged source, public preview, private
Fly fixture and native speech receipts are deliberately distinct milestones.
The protected visual gate exercises real pointer and touch selection; the
[public release inventory](apps/landing/README.md#public-release-inventory-preflight)
checks exact built bytes without authorizing a transfer. See the
[qualification scope](.github/QUALIFICATION.md) for the limitations of the
historical candidate evidence. The newer offline voice components are
[qualified separately](docs/combined-offline-voice-qualification.md) at the
local protocol, admission and browser playback boundaries, not wired into a
live call. The current sponsor work includes independently exercised fixture
memory readback and a Box checkpoint/preview archive contract; these are not
native account operations. The merged source separately qualifies an owner-only local preview archive fixture host with actual Core/Chromium evidence and synthetic Box transport, plus an isolated scheduled checkpoint fixture host. Neither is connected to live providers or production agent execution. The scoped voice gate uses actual loopback sockets and browser silent PCM scheduling, with consent, mute, drain, interruption and project-switch checks. It proves neither real microphone capture nor a Core/provider call.

[PR 16](https://github.com/omnmlr/agent-merlin/pull/16) passed [39/39 natural PR quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52214258057); its merge [02eeaae](https://github.com/omnmlr/agent-merlin/commit/02eeaae76873eb81cf4a09c2b86bbc3e134dc316) passed [39/39 natural main quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52217953345). The recovered Astra coordinator is integrated into opt-in local Core orchestration with two protected Chromium/process scenarios: actual rendered registered-object correction, reconnect/restart, canonical publication and independent measurements; and unattended reviewed fixture publication with no connected client (three pins, two measured verifications, one protected regression). The status projection exposes only pending decision IDs and hashes and invalidates verification when its approved baseline is revoked; actual revocation and restart are exercised. The worker subprocess is deterministic and synthetic, not a live model. The scheduled checkpoint host remains a separate synthetic host, not Core's native provider transport.

## Verify the real local workflow

```sh
npm run typecheck
npm run build
npm run test:all
npm run replay
```

The replay deliberately retains the original synthetic message-service defect
(4/5 behavior groups pass). A zero harness exit demonstrates that the mismatch
and approval were preserved, not that a worker fixed it.

See the [judge/demo guide](docs/judge-demo.md) for the precise local browser
checks: a real deterministic subprocess produces artifacts; exact revision
publication and independent measurements expose a correction and its
regression; local duplex audio can be interrupted. For persistent Core state
and reconnect, use the [local integration demo](docs/integration-demo.md).
The [verification guide](docs/verification.md) documents the wider test gates;
its earlier integration notes are historical, while the table above pins the
current reference results explicitly.

## Architecture

The browser and Core share revisioned contracts. Artifacts, selections,
corrections and approvals stay project-scoped. Existing workers and service
integrations are separate adapters, not part of the trusted UI.

| Component | Role |
| --- | --- |
| `apps/web` | Adaptive canvas, contextual controls and Merlin presence |
| `apps/server` | Authenticated HTTP/streaming, persistence, lifecycle and approval authority |
| `packages/protocol` | Revisioned surfaces, objects, events, actions and artifact contracts |
| `packages/agent-adapters` | Managed-worker transport, starting with Codex |
| `packages/intent` + `packages/evidence-runtime` | Reviewed corrections and independent, bounded Chromium evidence |
| `packages/intelligence` | Intent coordination and exact receipt reconciliation |
| `packages/workspace-preview` | Immutable scoped artifact publication |
| `packages/voice-runtime` | Private audio capture, reviewed replies and local duplex transport |
| `packages/presence-visual` | Accessible animated Merlin character |
| `packages/integrations` + `infra/sprites` | Fly/Sprites, Box, Pinecone, Deepgram and WorkOS adapter and operator boundaries |
| `examples/`, `tests/`, `docs/` | Disposable demonstrators, regression gates and reproducible evidence |

See [shared contracts](docs/contracts-v0.md) and the [end-to-end acceptance protocol](tests/README.md).

## Hack-mas qualification

Merlin is being built for [Fly.io Hack-mas 2026](https://fly.io/hackmas/).
The official requirements include an agent running on a Fly Sprite and at
least one actual connector. The private Fly fixture release demonstrates real
infrastructure, but it does not by itself satisfy live-agent/connector
qualification.

Short native Deepgram STT/TTS operations have been separately exercised on a
private Fly Sprite with operator-observed private receipts. They are evidence of bounded connector operations, not
a complete live agent call or model-driven workflow. Real WorkOS sign-in, live managed-agent execution and native Pinecone retrieval remain unqualified. The earlier Box OAuth failure was superseded by the December 29 native Box checkpoint archive/restart/byte-verified recovery test on Merlin's private qualification Sprite. The richer managed-preview archive is separately fixture-only; that fixture does not itself prove native recovery or historical rollback.
Adapter tests and synthetic speech do not imply
live provider access, eligibility for a partner prize or a completed submission.
See the [qualification matrix](docs/judge-demo.md#3-hack-mas-qualification)
and [Sprite operator kit](infra/sprites/README.md).

## Safety and license

Project authorization, scoped consent, exact receipts and independent
verification are explicit boundaries. Generated executable artifacts are
isolated from the trusted UI. Service keys, private recordings and private
artifact locators stay out of source control. Deployments, external sends,
spending and provider access require separate authorization; the public
fixture does none of them.

[MIT](LICENSE). Third-party dependencies and separately identified assets
remain subject to their own licenses.
