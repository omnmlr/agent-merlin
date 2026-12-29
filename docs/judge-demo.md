# Judge/demo guide

Merlin's purpose is to turn agent work into something a person can see, direct
and verify. Start with the interaction, then inspect the evidence behind it.
The public preview, historical main checkpoint, private Fly fixture,
separate native speech receipts and current qualified merged source are
distinct milestones. None is presented as a complete live-model or live-call
qualification.

For a short, exact current release record and the still-gated real Sprite demo,
see the [Hack-mas submission gate](hackmas-release-gate.md).

## 1. See the product in two minutes

[Open the public interactive preview](https://agent-merlin-preview.astute-flute-3078.chatgpt.site).
Choose **Try Merlin**, open the example if needed, select its **Explore
collection** button and change its color or corner radius. Apply the local
correction and inspect the rendered change and revision. Merlin's compact
presence can expand into contextual controls, with the canvas left open for
the work itself.

These instructions were independently reproduced on the **historical v2 static,
browser-local fixture**: no sign-in, provider or private Core was required;
the rendered local edit did not simulate live agent work. A fresh independent
Chrome check of the active v3 at 01:03 WAT on 29 December 2026 confirmed
`/workspace/?fixture=1`, the explicit local-fixture/no-agent labels and an
actual rendered Forme button correction (r2 → r3, 16px → 24px radius), retained
on reload. The precise repository/build correspondence and live-provider
capability were not established. See the [publication and behavior record](hackmas-release-gate.md#public-preview-publication-record).

To reproduce the source version, use Node 24.24.0 and the committed lockfile:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run demo:web
```

Open http://127.0.0.1:4711/?fixture=1. Select the example website's
Explore collection button, choose a different color and corner radius in the
selected-object inspector, and Apply to preview. See the actual rendered
style change and revision increment. The header identifies this as a local
fixture; selecting, editing and recording a private local note do not invoke
a live agent. Stop the dev server with Ctrl+C. See
[public workspace mode](../apps/web/README.md) for the separate offline build.

The qualified merged source includes these additional local-only interactions:

- **Ink:** in Inspect mode, select **Circle object** and draw a closed circle
  around one visible fixture object. The selection is scoped to that surface
  and revision; ambiguous, cancelled or stale strokes do not apply edits.
  Tests cover exact scope/token freshness and reject stale receipts. A separate
  approved action is still required to change the object. **Choose object**
  offers an explicit recovery path if the preview misses the click. It lists
  fully visible registered objects and never auto-selects or changes them.
- **Christmas mode:** expand Merlin's controls, type `Turn on the Christmas lights`
  and submit. The optional lights, tinsel and ugly knitted jumper appear;
  `Turn Christmas mode off` restores the default. The compiled local browser
  fixture tests activation/removal, reduced motion and no external requests.
- **Call rehearsal:** open http://127.0.0.1:4711/?fixture=1&call-demo=1 in local
  development, expand Merlin and choose **Start local call rehearsal**. Use mute,
  quiet/resume, interrupt and hangup. This simulated UI is tested on a mobile
  browser with keyboard controls and no microphone, audio, Core or provider.
  It is not a live call.

## 2. Verify the difficult workflow without credentials

At the main reference checkpoint
[8f24bab](https://github.com/omnmlr/agent-merlin/commit/8f24bab293c6f3f4d7c1545c264e34c78a691236),
the [actual hosted CI run](https://github.com/omnmlr/agent-merlin/actions/runs/52092402277)
completed successfully with all 35 steps. The counts describe the hosted
workflow steps, not a model benchmark.

The historical integrated release candidate
[64e233b](https://github.com/omnmlr/agent-merlin/commit/64e233b06c5e776f930fadd265a4c9d9abb7a848)
passed [all six hosted qualification lanes](https://github.com/omnmlr/agent-merlin/actions/runs/52125641296):
434 root tests (workspace, integration, Sprite and offline voice compatibility),
strict TypeScript and normal/staging/site builds, sandboxed fixture UI and
evidence, landing/staging authentication, and both unchanged owner-design
tests. This is source qualification, not production deployment or live
provider proof. Earlier browser harnesses that disable the sandbox are
[explicitly excluded from that candidate's new evidence](../.github/QUALIFICATION.md).

The exact source of [PR 6](https://github.com/omnmlr/agent-merlin/pull/6),
[39b5c89](https://github.com/omnmlr/agent-merlin/commit/39b5c89d93fafa33b731c41a8bdab2d9d5c8e3cc),
passed [37/37 natural PR quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52132567820).
The verified merge [7882156](https://github.com/omnmlr/agent-merlin/commit/78821561056268a3aa62d81f2990d900fd57e259)
has a zero-file diff from that exact PR head and passed
[37/37 natural main quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52134607285).
Those logs show the protected browser visual gate and actual natural touch tap,
explicit visible named-object selection without synthetic click, and local public
fixture with no credential controls or external/API/WebSocket requests.

That earlier main CI static build produced 23 files with a checked tree digest.

The later [PR 8 main push](https://github.com/omnmlr/agent-merlin/actions/runs/52140358559)
passed 37/37 steps with the bounded offline voice components. [PR 9](https://github.com/omnmlr/agent-merlin/pull/9),
exact source [a5836a2](https://github.com/omnmlr/agent-merlin/commit/a5836a27093ed62a0f8b3ab3b3fae21ecdb63c8d),
passed [37/37 natural PR steps](https://github.com/omnmlr/agent-merlin/actions/runs/52140730334).
Its merge [7b7c560](https://github.com/omnmlr/agent-merlin/commit/7b7c56042206a4ec439461d6f28f640bff95f5fb)
was verified with zero-file source diff and passed
[37/37 natural main steps](https://github.com/omnmlr/agent-merlin/actions/runs/52142148446).
[PR 10](https://github.com/omnmlr/agent-merlin/pull/10) passed [37/37 natural PR quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52143335601); its merge [9bc17ae3](https://github.com/omnmlr/agent-merlin/commit/9bc17ae3e16670f96c02452ea77490d900cb0e98) has zero-file source diff. It adds recovered Astra orchestration contracts and synthetic managed-worker tests, not live agent execution. [PR 11](https://github.com/omnmlr/agent-merlin/pull/11) passed [37/37 natural PR steps](https://github.com/omnmlr/agent-merlin/actions/runs/52146263135); its exact zero-file-diff merge [779ad16](https://github.com/omnmlr/agent-merlin/commit/779ad168c2dc076b007b5af5741a6c979fb08030) passed [37/37 natural main steps](https://github.com/omnmlr/agent-merlin/actions/runs/52149541074). It adds an isolated scheduled checkpoint fixture host and a local-only preview archive fixture host. The protected browser archive cases exercised current verified HTML bytes, independently approved synthetic Box archive/readback across restart, and durable uncertain-effect fencing. The scheduled host exercised a fixed synthetic checkpoint task and exact durable receipt recovery without replay; it is not mounted in Core. These are local fixture tests, not live providers.

[PR 12](https://github.com/omnmlr/agent-merlin/pull/12) passed [38/38 natural PR steps](https://github.com/omnmlr/agent-merlin/actions/runs/52149871123); exact merge [6987c99](https://github.com/omnmlr/agent-merlin/commit/6987c991e6a3bea3b6ff80f03c503503025dda5a) passed [38/38 natural main steps](https://github.com/omnmlr/agent-merlin/actions/runs/52153123570). The scoped voice browser gate used actual loopback sockets and measured Web Audio silent PCM scheduling/stops, with explicit consent, mute, drain acknowledgment, interruption, disconnect and project switch. It prevents an unarmed socket and excludes entry in public/signed-out staging builds. No microphone, Core, provider or external request was exercised by this gate.

[PR 16](https://github.com/omnmlr/agent-merlin/pull/16) passed [39/39 natural PR quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52214258057); its merge [02eeaae](https://github.com/omnmlr/agent-merlin/commit/02eeaae76873eb81cf4a09c2b86bbc3e134dc316) passed [39/39 natural main quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52217953345). The recovered Astra coordinator is integrated into opt-in local Core orchestration with two protected Chromium/process scenarios: actual rendered registered-object correction, reconnect/restart, canonical publication and independent measurements; and unattended reviewed fixture publication with no connected client (three pins, two measured verifications, one protected regression). The status projection exposes only pending decision IDs and hashes and invalidates verification when its approved baseline is revoked; actual revocation and restart are exercised. The worker subprocess is deterministic and synthetic, not a live model. The scheduled checkpoint host remains a separate synthetic host, not Core's native provider transport.

[PR 18's merged main reference 7d2a1b4](https://github.com/omnmlr/agent-merlin/commit/7d2a1b431ea09f09b08d573c6aa67de3ea178537)
passed [39/39 natural main steps](https://github.com/omnmlr/agent-merlin/actions/runs/52228531425/job/161510719097), including the approval-event commit rendezvous, protected orchestration and composite public landing gates. The same run recorded 23 files, 3,000,994 bytes and the identical public tree SHA-256 below. This is a newer source qualification, not public deployment or live-provider proof.

The earlier 7b7c560 CI static build produced 23 files and 2,999,890 bytes (digest `af80ed909b95d37ff45d0dc6f30cc0a4755fd390d976bbac16d2505df14d4f8c`). The exact 6987c99, 02eeaae and 7d2a1b4 main CI static builds produced **23 files, 3,000,994 bytes** with SHA-256 tree digest:

```text
96a549a52666165d14daaab597fe94e1c71445f3bd6ebb5c0d78bf231c4ff611
```

This is CI evidence for the exact source and build output, not a live endpoint,
deployed public artifact or approval to publish. The ordinary authenticated web
output stayed byte-identical. The [public inventory preflight](../apps/landing/README.md#public-release-inventory-preflight)
should be rerun for the exact locally reviewed build before any separately
authorized transfer; never substitute this historical CI digest for a new build.

```sh
npm run typecheck
npm run build
npm run test:all
npm run replay
# For sandbox-required evidence, supply an actual qualified local browser:
CHROMIUM_PATH=/path/to/qualified/chrome npm run test:browser:intent-evidence
CHROMIUM_PATH=/path/to/qualified/chrome npm run test:browser:reply-ui
CHROMIUM_PATH=/path/to/qualified/chrome npm run test:browser:orchestration --workspace @merlin/server
npm run test:voice:intelligence
```

Use your actual qualified browser path (the shown path is only a placeholder),
and see the [sandbox-enabled browser requirements](verification.md) for
evidence-runtime tests on Linux. Where the OS dependency package manager is
appropriate, follow [Playwright browser setup](https://playwright.dev/docs/browsers).
The CI-only [protected Chrome installer](../.github/scripts/qualify-owner-chrome.sh)
is for ephemeral hosted runners, not a command to execute on a user's computer.
The managed preview and evidence gates use dedicated test hosts and a real
synthetic app-server subprocess, not a one-command production launcher.

**What to look for**

- Exact selected context and owner-approved direction reach the deterministic
  worker; two completed turns produce actual distinct HTML artifacts.
- Explicit publication pins the exact project, revision and bytes. The old
  pin survives, while a foreign or unauthorized request is denied.
- Independent evidence observes the approved width change: baseline fails,
  correct revision passes, protected-property regression fails, and missing
  selection identity blocks verification. See
  [intent evidence integration](intent-evidence-host-integration.md).
- The protected orchestration gate also checks pending clarification and plan-review metadata on status refresh, exact approved-plan identity, disconnected-client fixture work, and revoked-baseline verification invalidation across restart. This is not an unattended live model or a native connector workflow.
- The historical local audio gate transported measured PCM frames and stopped
  scheduled playback on interruption. This is distinct from the local
  simulated call controls and separate private native speech operations.
  Synthetic WebSocket speech is **not** live STT, TTS or model inference. See
  [streaming integration](streaming-voice-integration.md). The newer
  [combined offline voice qualification](combined-offline-voice-qualification.md)
  separately tests the synthetic relay, local SQLite admission and browser
  silent PCM scheduling/drain/interruption. These tests do not prove a single
  integrated call, real microphone recording, upstream transport or production
  agent workflow. That earlier standalone browser module was not connected to App or Core. The later scoped workspace voice browser gate described above demonstrates a separate loopback-only interaction, not a Core/provider call.
- The message-service replay deliberately catches a known cancellation defect
  (4/5 behavior groups pass). Its successful harness exit records the
  mismatch, not an agent repair. For persistent Core state and reconnect,
  follow [integration demo](integration-demo.md).

### Private Fly release evidence

The exact release
[fd56062](https://github.com/omnmlr/agent-merlin/commit/fd56062e3b4b6b94de8ab00e2133da451dadb4d4)
was built and exercised on an actual private Fly Sprite. Build and 11
integration checks passed; private ingress was verified. This is a real
infrastructure and fixture milestone, not just an offline deployment plan.
The release also has its own [successful hosted CI run](https://github.com/omnmlr/agent-merlin/actions/runs/52091603407).

The private Sprite fixture release is **not** the public preview or current
merged source. Its checked build/ingress does not establish live model
inference, managed-agent execution or a complete live call. Private ingress is
not a public reviewer endpoint. Account identifiers, private URLs, credentials
and private ingress records are intentionally not included in source control.

### Separate native Deepgram evidence

An authorized operator separately verified finite native Deepgram speech
operations on an actual private Fly Sprite: a 2.355-second synthetic utterance
was transcribed to the expected sentence, and finite Draco TTS produced audio delivered privately to
the owner. These are operator-observed private receipts, not a public demo
or an extension of the earlier fixture CI. They establish bounded real STT/TTS
operations only; they do not establish continuous model-driven speech,
full-duplex calling, completed live-agent qualification or prize eligibility.

### Qualified structured-design source

The earlier [674dca6](https://github.com/omnmlr/agent-merlin/commit/674dca6b1af5249e797e16ce5f27085af2ec5cdd)
was a separate development checkpoint with 402 ordinary tests and local
signed-mock HTTPS browser qualification. Its hosted guard was then blocked.
The historical integrated [64e233b](https://github.com/omnmlr/agent-merlin/commit/64e233b06c5e776f930fadd265a4c9d9abb7a848)
source candidate has since qualified the **unchanged** hosted owner guard,
2/2 tests, in the six-lane CI cited above. The official Google-signed Chrome
archive and extracted executable were hash-verified; the executable and all
ancestors were root-owned and protected; Chrome reported active PID/network
namespaces, seccomp-BPF/TSYNC and adequate sandboxing with no disabling flags.
The later qualified main source reran those unchanged owner tests. These
source checks are **not** a public release or a production deployment.

The bounded owner-only scenario creates a typed design document, selects
the primary button and independently measures it. An unsupported correction
does not authorize an edit. A reviewed width change from 148px to 180px
preserves 44px height; a subsequent approved height change from 44px to
72px preserves 180px width. Verification is a separate actual sandboxed
measurement after approval, not a claim inferred from the receipt.
Lost-response reconciliation looks up the exact recorded receipt without
repeating the mutation, and role loss denies a subsequent approval. These
tests use a local synthetic WorkOS identity over HTTPS, not real provider
sign-in or an unrestricted design agent. The public fixture does not expose
these private controls.

## 3. Hack-mas qualification

The [official rules](https://fly.io/hackmas/) require a project built during
the event, an actual agent running on a Fly Sprite using at least one actual
Sprites connector, a code link, demo and concise description; share a demo
on a listed social platform with the required tag and submit before the
January 1 midnight PST deadline (January 2 09:00 WAT). Do not infer individual
partner scoring, submission completion or prize eligibility from adapter
tests or private fixture deployment alone.

| Integration | Evidence available | Live qualification still missing |
| --- | --- | --- |
| Fly Sprites | Actual private fixture release build, 11 integration checks and private ingress, plus native short speech operations observed separately | Actual model/managed-agent run combining a scoped connector with persistent agent work after observed wake |
| Box | Scoped synthetic upload/readback, immutable hash pin, bounded checkpoint/handoff and actual protected-browser local Core preview archive proof using synthetic Box transport. An earlier OAuth exchange failed; a later operator-observed dashboard grant was restricted to the private Sprite. | A verified dedicated folder and native data-plane archive with byte/hash readback; the grant does not prove either. The generic artifact operation is distinct from fixture-only managed-preview archiving. |
| Pinecone | Canonical approved-requirement synthetic index/search workflow, scope filtering and separately authorized fixture readback; exact identities and revisions checked | Real scoped upsert, readback and retrieval matching the approved revision; no hosted embedding or actual provider result established |
| Deepgram | Consented local WAV/word-timing and buffered speech tests; synthetic voice relay/admission and local silent-PCM playback; separately operator-observed actual native STT (2.355s synthetic sentence) and finite Draco TTS on a private Fly Sprite | Full model-driven agent call, actual continuous duplex provider voice, and integration into the qualified live workflow; isolated native receipts are not a public demonstration |
| WorkOS | Local signed-token/session tests over HTTPS, ACL and revocation | Actual isolated staging sign-in, tenant/role enforcement and real provider revocation |

Actual model and managed-agent provider execution, real WorkOS sign-in,
Box archive/readback and Pinecone retrieval remain unqualified. For any
live stage, use an authorized operator, exact reviewed source, scoped service
access, synthetic non-personal material, verified allowance and redacted
evidence. The [Sprite kit](../infra/sprites/README.md) is a manual
offline/private-fixture operator runbook, not an automatic deployment.
An independently approved trusted external-auth host, actual managed-provider
entitlement, connector operations, immutable preview/evidence configuration
and release authorization remain separate qualification steps.

No service keys, live recordings, account identifiers, private artifact
locators or private model reasoning belong in public demo material, logs,
screenshots or source. Always distinguish deterministic fixtures from actual
provider results.
