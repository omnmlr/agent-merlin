# Judge/demo guide

Merlin's purpose is to turn agent work into something a person can see, direct
and verify. Start with the interaction, then inspect the evidence behind it.
The public preview, main code, private Fly fixture and unmerged development
candidate are distinct. None is presented as live model or provider proof.

## 1. See the product in two minutes

[Open the public interactive preview](https://agent-merlin-preview.astute-flute-3078.chatgpt.site).
Choose **Try Merlin**, open the example if needed, select its **Explore
collection** button and change its color or corner radius. Apply the local
correction and inspect the rendered change and revision. Merlin's compact
presence can expand into contextual controls, with the canvas left open for
the work itself.

This is a static, browser-local fixture, not a public Sprite or model endpoint.
No sign-in, provider or private Core is required. The actual interaction
changes the local preview; it does not simulate live agent work.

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

## 2. Verify the difficult workflow without credentials

At the main reference checkpoint
[8f24bab](https://github.com/omnmlr/agent-merlin/commit/8f24bab293c6f3f4d7c1545c264e34c78a691236),
the [actual hosted CI run](https://github.com/omnmlr/agent-merlin/actions/runs/52092402277)
completed successfully with all 35 steps. The counts describe the hosted
workflow steps, not a model benchmark.

```sh
npm run typecheck
npm run build
npm run test:all
npm run replay
# Install Playwright Chromium if not already present:
npm exec --workspace @merlin/web -- playwright install chromium
npm run test:browser:preview-canvas
# For sandbox-required evidence, use a qualified local browser. On Ubuntu
# with packaged Google Chrome installed at the standard path, for example:
CHROMIUM_PATH=/opt/google/chrome/chrome npm run test:browser:intent-evidence
npm run test:browser:stream
```

Use your actual qualified browser path (the shown path is an example), and see the [sandbox-enabled browser requirements](verification.md) for evidence-runtime tests on Linux. Where the OS dependency package manager
is appropriate, follow [Playwright browser setup](https://playwright.dev/docs/browsers).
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
- The audio gate transports measured local PCM frames and genuinely stops
  scheduled playback on interruption. Synthetic WebSocket speech is **not**
  live STT, TTS or model inference. See
  [streaming integration](streaming-voice-integration.md).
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

The private Sprite release is **not** the public preview. It does not establish
live inference, actual managed-agent execution or a successful native sponsor
call. Private ingress is not a public reviewer endpoint. Account identifiers,
private URLs, credentials and private ingress records are intentionally not
included in the public repository.

### Separate structured-design candidate

The independently integrated
[674dca6](https://github.com/omnmlr/agent-merlin/commit/674dca6b1af5249e797e16ce5f27085af2ec5cdd)
candidate is **unmerged**, not main and not production. It has passed 402
ordinary local tests and local signed-mock HTTPS browser qualification. Its
hosted guard remains **HOLD**, so it is not counted as a released feature.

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
| Fly Sprites | Actual private release build, 11 integration checks and private ingress, plus offline lifecycle and isolation guards | Actual agent run using a scoped native Sprites connector; persistent work after observed wake |
| Box | Scoped synthetic upload/readback, immutable hash pin and stale/tampered denial | Authorized dedicated connector/folder and actual artifact archive with verified hash readback |
| Pinecone | Canonical approved-requirement synthetic index/search workflow and scope filtering | Real scoped upsert and retrieval matching the approved revision |
| Deepgram | Consented finite WAV/word-timing and buffered speech tests; local duplex transport | Actual permitted speech operation through a native Sprite connector with measured result and quota receipt; local duplex is not real-time provider voice |
| WorkOS | Local signed-token/session tests over HTTPS, ACL and revocation | Actual isolated staging sign-in, tenant/role enforcement and real provider revocation |

Actual model and managed-agent provider execution remain unqualified. For any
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
