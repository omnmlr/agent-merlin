# Judge/demo guide

This guide separates the interactive public-source fixture, independently
verified local workflow and eligibility-critical actual Sprite/provider
qualification. None require publishing a private token or pretending a model
ran when only a fixture ran.

## 1. Two-minute interactive review

Use Node 24.24.0 and the committed lockfile.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run demo:web
```

Open http://127.0.0.1:4711/?fixture=1. Select the example website's
Explore collection button, choose a different color and corner radius in the
selected-object inspector, and Apply to preview. See the actual rendered
style change and revision increment. The header identifies this as a local
fixture; selecting, editing and recording a private local note do not invoke
a live agent. Stop the dev server with Ctrl+C. A public static fixture build is
a separate documented [workspace mode](../apps/web/README.md), not a deployed
Sprite.

## 2. Verify the difficult workflow without credentials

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

What should a reviewer see?

- Exact selected context and owner-approved direction reach the deterministic
  worker; two completed turns produce actual distinct HTML artifacts.
- Explicit publication pins the exact project/revision/bytes. An old pin
  survives; a foreign or unauthorized request is denied.
- The evidence host independently observes the approved width change: baseline
  fails, correct revision passes, protected property regression fails, and
  missing selection identity blocks verification. See the
  [intent evidence integration](intent-evidence-host-integration.md).
- The audio gate transports measured local PCM frames and genuinely stops
  scheduled playback on interruption; synthetic WebSocket speech is **not**
  live STT, TTS or model inference. See
  [streaming integration](streaming-voice-integration.md).
- The standalone message-service replay deliberately reports a known
  cancellation defect (4/5 behavior groups); this proves the harness catches
  the error, not that an agent repaired it. For manual persisted Core state
  and reconnect, follow [integration demo](integration-demo.md).

## 3. Hack-mas live qualification — not yet evidenced by this source

The [official rules](https://fly.io/hackmas/) require a project built during
the event, an actual agent running on a Fly Sprite using at least one actual
Sprites connector, a code link, demo and concise description; share a demo
on a listed social platform with the required tag and submit before the
January 1 midnight PST deadline (January 2 09:00 WAT). Do not infer individual
partner scoring or prize eligibility from adapter tests alone.

| Integration | Actual local proof | Missing live evidence |
| --- | --- | --- |
| Fly Sprites | Offline plans, bounded private local launcher, lifecycle and isolation guards | Authorized actual Sprite execution and scoped native connector receipt; persistence after an observed wake; verified account/credit/limits. Private fixture deployment alone is not live-agent qualification. |
| Box | Scoped upload/readback, immutable hash pin, stale/tampered denial | Authorized dedicated connector/account/folder with applicable API terms, actual artifact archive and verified hash readback. |
| Pinecone | Canonical approved-requirement index/search workflow and scope filtering | Authorized index/namespace, real upsert and search/readback matching canonical approved revision, verified quotas. |
| Deepgram | Consented finite WAV/word-timing and buffered speech tests; local duplex transport | Authorized native HTTP connector, measured real permitted transcription/response and quota receipt; the native connector does not provide real-time WebSocket voice. |
| WorkOS | Local signed-token/session, ACL and revocation tests | Authorized isolated staging sign-in, tenant/role enforcement and revocation against the actual provider. This alone is not proof of a native Sprites connector. |

For any live stage, use a separate authorized operator, exact reviewed commit,
scoped service access, synthetic non-personal material, verified free allowance
and redacted evidence. The [Sprite kit](../infra/sprites/README.md) is an
offline/private-fixture operator runbook, not an automatic deploy. Current
standalone Core does not enable live managed worker mode through its CLI;
an independently approved trusted external-auth host and actual managed
provider entitlement, connector operations, immutable preview/evidence
configuration and release authorization remain qualification steps.

No service keys, live recordings, account identifiers, private artifact locators
or private model reasoning should be embedded in the demo, logs, screenshots
or source. Never label fixture output as live provider evidence.
