# Single private Sprite + one recorded-speech qualification

**Status: locally qualified release packaging and fixture only. Not a live
deployment, provider qualification, hackathon submission, or authorization to
spend.** No Fly login, remote Sprite, connector creation/change, provider call
or live credential was involved in this audit.

This is a manual qualification checklist for a *future*, separately authorized
single trusted Sprite. It fills a different scope from the existing
`operator.mjs` two-role deployment planner. The existing planner and evidence
validator deliberately require a trusted Core plus a separate isolated artifact
runner, and no real connectors during fixture qualification. Do not weaken
those gates, fabricate a second Sprite, substitute fixture evidence for a live
receipt, or run untrusted/generated workloads on the trusted Sprite. The one
Sprite here can host reviewed Merlin code and, after all remaining gates pass,
a single owner-approved recorded transcription. It does not qualify real
Codex, a generated artifact runner, duplex voice, a public site or an entire
production deployment.

## Audited local release manifest

```json
{
  "sourceCommit": "ffe5e2d4602092264207862f9346008e9a372ed7",
  "sourceTree": "d88b9b3a6b17deee8e72a6dbe17647b5c343dc79",
  "archiveFormat": "git archive --format=tar.gz",
  "archiveBytes": 3003892,
  "archiveSha256": "c78ef275ebc216fd6a40a4673c2dad9381bd2a957d33af3531c37cac1cf76f6e",
  "archiveRegularFiles": 327,
  "archiveMembers": 389,
  "node": "24.24.0",
  "npmOfflineInstallPackages": 44,
  "fixturePlanDryRunSteps": 38,
  "fixturePlanDryRunSha256": "b84dedb4cad76ad71c6379f3ac3c515a5da2f626602f1aeea2d33b27884291c9",
  "infrastructureTestsPassed": 13,
  "integrationTestsPassed": 11,
  "buildPassed": true,
  "privateFixtureBootPassed": true,
  "fixtureChildPortsClosed": true,
  "flyProvisioned": false,
  "flyBalanceVerifiedByThisAudit": false,
  "nativeProviderQualified": false,
  "liveProviderCalls": 0,
  "authorizationToDeploy": false
}
```

The archive was produced from the full pinned commit, not a worktree or moving
branch, and extracted into a fresh directory. All entries were regular files
or directories, relative and traversal-free; no links, Git metadata, private
owner bearer or environment files were packaged. The lockfile's 83 external
resolution URLs used only `registry.npmjs.org`. Install used the local npm
cache with scripts disabled. Build and tests ran from the extracted archive,
not an existing developer checkout. No new package was fetched. The reviewed
release, not an arbitrary directory, is the materialization unit.

| Local phase | Wall seconds | CPU seconds (user + system) | Result |
|---|---:|---:|---|
| `npm ci --offline --ignore-scripts --no-audit --no-fund` | 1.211 | 1.597 | 44 packages |
| `npm run build` | 39.292 | 76.325 | PASS |
| `npm run test:integration` | 4.575 | 7.913 | 6 + 5 tests PASS |
| Private launcher check-only | 0.907 | 1.208 | authenticated real local project readback, unauthorized denied, built Vite app served; both children stopped |

The built extracted tree occupies 122,348 KiB; disposable private fixture
state occupied 332 KiB and was removed after the check. These are local sizes
and timings, not Fly measurements. The existing infrastructure suite passed
13/13. Its deterministic offline synthetic control-plane cases produced
allow/hold/stop/hold; dry-run pinned the audited commit in a **fictional**
two-role spec, emitted 38 manual-only steps and made zero calls. This digest
does not describe a live org or one-Sprite specification. The existing
fixture launcher intentionally has no real sponsor/managed-agent dispatch.

A later deploy review must pin the **entire** final reviewed commit (including
any changes after the above audit), regenerate its archive, digest and tests.
These exact numbers apply only to the manifest's commit.

## Gates before creating anything

All checks below are operator steps, not an executable plan. Unknown,
unavailable, mismatched, expired or unapproved evidence means **HOLD**.

1. Use the official Fly CLI v0.5.34+ (v0.5.39+ needed for a >16 MiB push).
   An authorized operator may initiate `fly auth login` while the owner is
   available to approve in their intended account on Fly's official browser
   page. The CLI waits up to fifteen minutes; `--code` is the documented
   completion route only for a still-valid approved pending challenge, not
   an expired one. Do not pass passwords, keys, account tokens or approval
   codes in chat, logs, repo, browser app or Sprite. Verify successful
   `fly auth whoami` and `fly orgs list` against the exact intended existing
   personal org before any mutation. No new org, signup, card or paid plan.
   See [official CLI login](https://docs.fly.io/flyctl/cmd/fly_auth_login)
   and [Sprites 2 quickstart](https://docs.fly.io/sprites/quickstart).
2. Verify the current personal Free plan, no card/payment method, actual
   welcome credit and expiration, existing workloads and org authorization
   in the live Billing dashboard. The cardless one-time $1 expires after
   seven days; the card-backed monthly $5 is **not** a strict free cap, as
   depletion can automatically upgrade and bill the full month. Require
   at least $0.75 remaining for the proposed $0.25 gross per-Sprite cap
   and $0.50 separate reserve, fresh read within fifteen minutes, at
   least fifteen minutes before expiry, and no conflicting workload.
   If not verified, do not create anything. See
   [Free plan](https://docs.fly.io/about/free-plan).
3. Verify the existing org creates Sprites 2; do not migrate an existing
   org or change its plan to get access. Verify a new, unique intended
   name is available with `fly sprites list -o ORG --json`, with no first
   instance already in creation/uncertain state. No second Sprite, fork,
   checkpoint, runner or background schedule is authorized by this
   checklist. Reconcile an unknown create before considering any retry.
4. A native Deepgram call uses the **Deepgram account's** credit, not the
   Fly $1. Separately verify the intended existing provider account's
   balance, usable credit/expiry, billing/automatic recharge disabled,
   exact account permission and explicit one-operation approval. If not
   available with no out-of-pocket cost, hold at the no-provider fixture
   milestone. Do not create a key, edit/re-save the connector's credential,
   or click its test/playground: these can run real billable operations.
   The provider budget and Fly reserve are distinct.

## One stopped, restricted trusted Sprite

Suggested conservative resource envelope, conditional on actual Fly support:
one vCPU, 2 GiB maximum RAM, 8 GiB maximum durable root disk, 30-second idle
timeout, one trusted-Core label and required access-policy label. A resource
error is a hold, not permission to increase it. Use exact operator-approved
names and substitute placeholders locally, one command at a time. Do not
run any example before completing the preceding gates.

- Create without starting or opening a console, using the official
  `fly sprites create -o ORG NAME --no-start --skip-console --max-cpus 1 --max-ram-gb 2 --max-disk-gb 8 --idle-timeout 30s --label merlin-role:core --required-label merlin-role:core --json`.
  Inspect the actual identity/backend and cold status. Dashboard-only
  create-without-wake has not been verified; do not rely on a dashboard
  button that might start it. The API also supports `start:false`; no
  new admin API token is required for CLI use.
- **Before any waking operation**, set exactly $0.25 with
  `fly sprites spend-limit set -o ORG NAME 0.25 --json`. Read back via
  `fly sprites spend-limit -o ORG NAME --json` and the versioned
  `fly sprites api -o ORG /v1/sprites/NAME -H 'Sprites-Api-Version: 2026-12-01'`.
  Require exact 25 cents and known, fresh current-month estimate below
  20 cents, not reached, correct Sprite, backend Sprites 2 and role.
  Do not raise an existing lower cap. If unavailable or inconsistent,
  stop without waking. The dashboard's Sprite detail Spend limit card
  is also an official set/read surface. This is a **soft enforcement
  ceiling**: checks are roughly every five minutes; cold storage and
  storage egress are excluded, overshoot is possible, and UTC month
  rollover resets spend accumulation. Reserve headroom and independently
  stop manually before the 20-cent threshold or at the time limit.
  See [create](https://docs.fly.io/flyctl/cmd/fly_sprites_create),
  [spend limits](https://docs.fly.io/sprites/sprites-2/spend-limits),
  [versioned Get Sprite](https://docs.fly.io/sprites/api/2026-12-01/sprites/get-a-sprite).
- Confirm admin-only private URL and no exposed working service, inbound
  grants, outbound service grants, automation or keep-awake. Apply private
  admin-only config if separately authorized, only after cap readback.
  Official docs mention a default `http` service with *no command* in
  new Sprites; the existing conservative two-role automated gate may
  HOLD on a populated services map. Never substitute an empty map or
  reinterpret an unknown schema to force a pass. Inspect actual private
  URL settings and whether any service has an active command/exposure.
  A default unused service is not a deployment.
- Limit trusted build egress to the included registry-only
  `network-core-bootstrap.json` after cap, verifying actual readback.
  The first egress-policy write can cold-restart the Sprite; the cap
  must already be applied and verified. Read policy without waking using
  the versioned policy GET. Do not start any generated or user-provided
  executable code. After reviewed build and local fixture checks, apply
  the included deny-public-egress policy, read it back and check whether
  changing it woke the Sprite; stop if necessary. Any later **additional
  WorkOS auth egress** required by the actual staging authenticator must
  be separately reviewed and allowed only for exact verified auth/JWKS
  hosts. Do not loosen to broad development presets, public Deepgram,
  arbitrary Internet, a tunnel or another connector to make a blocked
  test pass. Nothing in this audit establishes gateway reachability under
  a real policy. See [egress policies](https://docs.fly.io/sprites/sprites-2/egress-policies)
  and [private service URLs](https://docs.fly.io/sprites/concepts/services).
- Follow the pinned archive, remote SHA-256 compare, unprivileged fresh
  directory extraction, Node runtime, bounded npm install/build/integration
  and loopback fixture launcher from the existing runbook. Check the
  actual account/usage between phases, even after failure. No live
  credentials or provider access in a fixture process. Test private
  fixture and stop; this is the first meaningful hosted milestone.
- If real provider qualification is independently authorized, require
  the connector's authorized Sprite list to match **only** the intended
  trusted resource. Name prefix and trusted-Core label must both match,
  no allow-all, no artifact runners, no unrelated connector/grant. The
  gateway holds the key outside the Sprite. Use existing connector
  scope, not credential replacement. The documented
  `fly sprites connectors find deepgram -o ORG -s NAME --json` runs
  **inside** the Sprite and can wake it; run only inside the bounded,
  approved warm window after the cap/policy checks. Require one exact
  connected native gateway from actual discovery. Discovery is not a
  successful provider call, and a restricted/ambiguous/available result
  is a blocker. No raw credentials or gateway URL in public output.
  See [connectors](https://docs.fly.io/sprites/concepts/connectors),
  [Sprites 2 connector discovery](https://docs.fly.io/sprites/sprites-2/connectors).

## Actual recorded-speech proof: one operation only

**Unresolved production boundary:** the shipped standalone Core's
`MERLIN_AUTH_MODE=local-fixture` / `MERLIN_SPONSOR_MODE=fixture` cannot
use native live connectors; the local launcher cannot be turned into a
live-provider launcher. Actual native sponsor dispatch requires the
existing **WorkOS staging** authentication backend, a separate staging DB,
the exact already authenticated and enrolled immutable owner/tenant/project,
trusted HTTPS app origin/callback and reviewed staging deployment route,
`MERLIN_SPONSOR_MODE=workos-staging`, and explicit `allowLiveDispatch:true`.
Do not use fixture bearer auth, fabricate an identity or directly call the
provider to work around this. If WorkOS staging identity/HTTPS ingress or
connector policy cannot be independently qualified, stop after private
fixture and connector discovery. A private Sprite transport alone does not
establish secure app ingress. Validate-only configuration is not a
provider or auth handshake. See
[`apps/server/README.md`](../../apps/server/README.md) for the actual
staging operator and authentication requirements.

The narrow expected **trusted operator configuration envelope**, not a
runnable or authorized configuration, enables only `transcribe-utterance`
on a single verified project. The native URL is the actual exact separately
reviewed discovery result; this placeholder intentionally cannot pass the
operator validator:

```json
{
  "version": 1,
  "allowLiveDispatch": false,
  "projects": [{
    "projectId": "ACTUAL_AUTHENTICATED_STAGING_PROJECT",
    "ownerId": "ACTUAL_IMMUTABLE_STAGING_OWNER",
    "tenantId": "ACTUAL_PINNED_STAGING_TENANT",
    "caps": {"audioBytes": 480044, "audioMs": 15000},
    "connectors": {
      "deepgram": {
        "gatewayBaseUrl": "DISCOVERED_EXACT_NATIVE_GATEWAY",
        "operations": ["transcribe-utterance"],
        "limits": {
          "maxOperations": 1,
          "maxBytes": 480044,
          "maxRecords": 0,
          "maxAudioMs": 15000,
          "maxSpeechChars": 0
        }
      }
    }
  }]
}
```

Use `MERLIN_SPONSOR_VALIDATE_ONLY=1` with the existing actual WorkOS
staging settings and `allowLiveDispatch:false` before considering serving.
It validates configured bindings and gateway descriptor but makes no live
provider request. After actual identity, authorized ingress, budget and
scope are qualified, an explicitly approved operator may enable
`allowLiveDispatch:true` for that exact one-operation configuration;
no other sponsor or managed model operation is admitted. These are logical,
durable Core limits, not billing caps. Native Deepgram connector's
documented capabilities are prerecorded HTTP and buffered TTS, **not
WebSocket realtime speech or Voice Agent** ([Fly ecosystem,
Deepgram](https://fly.io/sprites/ecosystem/)). This proof uses only
the recorded path; TTS, duplex speech, arbitrary tools and agent dispatch
remain unqualified.

The actual **only** paid-meter provider operation, if covered entirely by
verified available credit, is:

1. The current owner explicitly opens a recorded voice note in the real
   authorized staging workspace. Confirm discovered mode `live`, Deepgram
   enabled, no streaming, exactly the tightened capture limits, and the
   project's used operation count is zero. A private self-recorded mono
   16-bit 16-kHz PCM WAV of a neutral non-sensitive spoken sample, preferably
   5–10 seconds and hard maximum 15 seconds (480,044 bytes maximum), is
   captured locally. No other person's voice, music, confidential data,
   source code or project contents. No automatic recording.
2. Review the actual take/hash/duration, then separately and explicitly
   consent to submit that exact recording for transcription. The existing
   `VoiceSession` performs approved capture registration then exact
   digest-bound consent grant then **one** transcription call. Core's
   `DeepgramSpeech.transcribe` sends the authorized recording through the
   native connector `POST /v1/listen` with the configured Nova-3 model and
   `mip_opt_out=true`, not an arbitrary direct provider URL.
3. Require an actual validated transcript with matching spoken sample and
   meaningful timing; `sourceMode:"live"`, `mode:"prerecorded-http"`,
   matching project/tenant/actor, recording ID/revision/digest/duration
   and consent ID. The durable evidence must be `provider:"deepgram"`,
   `operation:"transcribe-utterance"`, `mode:"live"`,
   `result:"provider-response-validated"`, matching original request ID
   and canonical source reference. A fixture label, empty or invalid
   transcript, raw 200 from discovery, success-shaped UI, or missing
   scope/receipt does not pass. Cross-check the exact owner-private
   operation GET is complete and usage shows one logical operation.
   Observe provider usage/receipt, if available, and actual account
   credit delta separately.
4. If delivery is lost, preserve the original request ID privately and
   reconcile only that read-only operation. A complete receipt without
   the original private transcript is **not** a transcript/playback
   success. No retry or new recording/ID to circumvent the one-operation
   budget. Revoke the known recording consent and discard local take and
   transcript when finished. Do not automatically convert a transcript
   to an agent action or store/publish raw audio/content. Do not claim
   that local revoke deletes Core/provider retained records.

At conservative $0.01/minute STT planning rate, 15 seconds is at most
$0.0025 estimated before billing granularity/variance. Reserve at least
$0.02 of separately verified, available provider credit for the one request,
with no card/automatic overage. This estimate is not current account
qualification, a price guarantee or authorization.

## Stop and collect honest evidence

Budget envelope estimate for a 20-minute active window at full 1 CPU,
2 GiB RAM and 8 GiB hot storage, plus 8 GiB cold storage retained a full
seven days and 1,000 storage write/list requests: roughly $0.0705 gross
Fly (current [Sprites 2 list rates](https://docs.fly.io/sprites/sprites-2/overview#pricing)),
of which active CPU/RAM/hot is about $0.0292. No provider charges, tax,
unmeasured tool/runtime overhead or metering variance included. It is
only a scenario, not a hard worst case. Use a short manual deadline and
watch actual account and cap. Timeout during exec does not prove remote
work was not admitted.

Close tunnels, foreground session and all requests. Stop the exact owned
Sprite promptly with `fly sprites stop -o ORG NAME --cold --json` and
read back its status. No new wake, schedulers, automatic retry, cap raise,
public exposure, other instance or destructive cleanup. `fly sprites usage
-o ORG NAME --json` and versioned GET readbacks should not wake it; usage
is delayed/partial and account billing is distinct. Read fresh data after
the billing delay, check credit and any unexpected residual/cold storage
charge. Plan separately approved storage cleanup before credit expiry;
do not leave indefinite storage or assume monthly rollover regrants
credit. See [usage](https://docs.fly.io/flyctl/cmd/fly_sprites_usage)
and [stop](https://docs.fly.io/flyctl/cmd/fly_sprites_stop).

Keep actual source/remote archive digest, final private status/cap and
meter times, observed non-sensitive connector qualification, operation
receipt and cost readback in the owner's private record. Publish only
redacted facts (exact code hash, operation type, mode, verified status,
duration/byte/word counts and timing ranges, synthetic versus live, and
sanitized cost results). No raw audio/transcript, token, gateway URL,
private project IDs, account data or logs. If any required observation
is missing, report the actual last verified milestone and hold. A fixture
demo stays synthetic until an authorized native operation is actually
executed and its evidence and usage verified.
