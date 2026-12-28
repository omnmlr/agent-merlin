# Hack-mas submission gate (operator and reviewer)

This page separates what a judge can reproduce today from what the operator must
prove before submitting. The reference source is
[`7d2a1b4`](https://github.com/omnmlr/agent-merlin/commit/7d2a1b431ea09f09b08d573c6aa67de3ea178537)
(main, 28 December 2026). No provider, account, billing, public deployment or
submission was changed to prepare this record.

## Start with a real product interaction

1. Open [the existing public preview](https://agent-merlin-preview.astute-flute-3078.chatgpt.site/).
2. Select **Try Merlin**. In the fictional Forme workspace, select **Explore
   collection** directly in the rendered website.
3. Set the selected object's corner radius from 7px to 24px. Select **Apply to
   preview**. Look for actual rounded corners, revision `r 1`, and the
   local-fixture confirmation.

An independent real-browser review on 28 December reproduced these steps on the
public v2 preview. This shows the central interaction without requesting
credentials. It is browser-local editing, **not** a Codex run, Sprite, live model
or live connector. Do not describe v2 as the newly built release. The newer
source contains additional Ink, orchestration, voice and festive tests.

## Exact source qualification

[Quality gates run 52228531425](https://github.com/omnmlr/agent-merlin/actions/runs/52228531425/job/161510719097)
on the above exact main SHA passed all 39 recorded job steps. Its actual logs
include the volatile-review/committed-event rendezvous test, the standalone
public workspace checks, the independently protected browser orchestration
checks (including three unattended fixture pins, two independent
verifications and one protected regression), and the composite landing build
and browser tests. A deterministic worker and local transport are used in
these scenarios, not a hosted model.

The composite inventory recorded in that job:

| Item | Recorded value |
| --- | --- |
| Files | 23 |
| Total bytes | 3,000,994 |
| SHA-256 tree digest | `96a549a52666165d14daaab597fe94e1c71445f3bd6ebb5c0d78bf231c4ff611` |

The ordinary authenticated web output was not substituted for the public output.
This matches the earlier CI inventory at `02eeaae`. Identical file count and
digest are build evidence; they are not proof of deployed bytes or a deployed
live agent. No new static artifact was uploaded by this record.

### Rebuild and qualify a separately approved static preview candidate

Use a trusted disposable checkout of the exact reviewed commit. Follow
[the existing public build and inventory procedure](../apps/landing/README.md).
Node 24.24.0 and the committed lockfile are the reference environment.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run build:site
node apps/landing/scripts/qualify-public-site.mjs
```

Verify actual protected Chrome is installed (the approved browser path varies
by environment) and then:

```sh
npm run test:browser:landing
npm run test:browser:site
npm run test:browser:landing-power
```

Inspect the actual root and workspace URLs served by this candidate. Recheck
the working fixture edit, approved wizard and black/cobalt design, responsive
layout, reduced-motion and absent credentials. Capture only the static public
inventory rooted at `apps/landing/dist`; never transfer the repository root,
private staging, ordinary authenticated workspace, recordings, tokens or
private receipts. In a separate operator record retain the reviewed source SHA
and inventory digest; re-run the existing inventory checker immediately before
any separately authorized transfer. A later source commit or changed build must
be independently requalified; do not automatically reuse the historical
digest.

No provider access is required for this static rehearsal. A real public demo
URL must be checked after an independently approved deployment, including
navigation from the CTA, revision behavior, ordinary clean session and mobile
layout. If it is simply a public static companion to a video of an actual
private Sprite session, label the two clearly rather than implying the companion
site invokes the live agent.

## A single coherent live demo — not a collection of unrelated sponsor logos

The [competition](https://fly.io/hackmas/) requires an actual personal agent
on a Sprite using at least one genuine Sprites connector. Official submission
needs a code URL, demo and a short description; share the demo on a listed
social platform tagged `@flydotio`. Deadline is before midnight PST on
1 January 2027 (before 09:00 WAT on 2 January). The following is a proposed
recording sequence and evidence plan, **not** a claim it is already qualified.

| Beat | What the audience should see | Required evidence before claiming it |
| --- | --- | --- |
| 0–15s: See work | The user opens Merlin and directs an agent to work on the fictional design | Actual model/managed-agent execution on the dedicated Sprite |
| 15–40s: Point and speak | Circle a visible object or select it precisely, then ask for a correction using one short consented speech sample | Real native Deepgram connector used through the workflow; exact selected revision; observable agent result |
| 40–65s: Verify | Review the proposed edit and independent actual measurements; approve and show the resulting revision | Real generated candidate, independently measured change, preserved constraint and approval |
| 65–85s: Return after sleep/restart | Reopen the workspace and show the saved, correct decision and revision | Observe real persistent state across a supported sleep/wake or restart, not a simulated state reset |
| 85–105s: Box (only if connected) | Archive the reviewed artifact into a dedicated folder and reopen the exact saved bytes | Exact native Box write and readback from the scoped folder, matching digest; no unrelated files accessed |
| 105–120s: Finish | Show the approved festive mode as personality / separate fun visual feature | Record the actual UI switching on and off; do not suggest a provider if it is a typed local command |

A 90-second honest demo with real Sprite/Deepgram workflow is preferable to
a two-minute demo pretending Box or other providers work. The extra sponsor
beats are optional until truly demonstrated.

## Live operational decisions (still gated)

### First narrow Deepgram stage (without Box)

The checked-in [single-Sprite qualification runbook](../infra/sprites/SINGLE_SPRITE_QUALIFICATION.md#actual-recorded-speech-proof-one-operation-only)
defines a narrower first operation, not a full agent workflow. **Box is not a
dependency.** WorkOS **hosted AuthKit staging sign-in** is a dependency of the
current Core's live sponsor mode; this is independent of whether the native
Fly WorkOS connector is connected. The earlier private fixture bearer is not
authorized for live dispatch.

Use only the already dedicated, authorized private operator resource. Before
even waking it, reverify remaining Fly free credit, expiry, existing cap and
private scope, no conflicting workload or spend authorization change. The
historical envelope is $0.25 cap / stop before $0.20 / $0.50 separate reserve;
never raise a smaller actual cap or assume metering is a hard guarantee.
Separately reverify Deepgram promotional balance/expiry, no automatic recharge
or paid fallback, and exact native gateway access for only the intended
resource. Discovery is not a provider operation receipt.

Follow the reviewed runbook's exact WorkOS staging boundary: real external
authentication plus independently qualified trusted HTTPS origin/callback, a
separate staging DB and an already verified owner/tenant/project. Enable only
the existing `MERLIN_SPONSOR_MODE=workos-staging` path with a private trusted
operator descriptor. First validate via `MERLIN_SPONSOR_VALIDATE_ONLY=1` and
`allowLiveDispatch:false`; this performs no live call. Only an explicitly
authorized operator can subsequently switch live dispatch on for the exact
one-operation Deepgram binding. Do not substitute local fixture auth,
fabricated identities, direct provider calls or broader connectivity.

Limit the logical budget to one `transcribe-utterance`, no TTS, up to 15
seconds and 480,044 bytes of a reviewed, non-sensitive consented mono
16-bit 16-kHz WAV (prefer a 5–10 second neutral sample). The workflow must show
the actual transcript and timestamps from native prerecorded HTTP, plus an
owner-private completed operation receipt whose mode is `live`, provider is
`deepgram`, operation is `transcribe-utterance`, result is
`provider-response-validated`, and capture/consent/revision match. Reconcile
an uncertain outcome by the exact original receipt, never another POST; stop
the Sprite, inspect actual usage, revoke the take's local consent and discard
its private output. The native connector does **not** support real-time
WebSocket voice or a Voice Agent route; never imply otherwise.

This bounded transcription is meaningful connector/application integration,
but does not itself prove agent execution. To claim the real personal-agent
workflow, separately qualify the actual managed-worker execution using the
[native operator contract](../packages/intelligence/NATIVE-OPERATOR.md), including
distinct authorized isolated worker and hard usage enforcement, trusted
external authenticator, exact one-task scope and independently observed
terminal/receipt. No personal desktop Codex session, fixture auth or
always-allow operator callback. No new instance or permission expansion is
authorized by this document. If either prerequisite is unavailable, HOLD at
the verified fixture/connector evidence rather than claim an end-to-end
submission is ready.



- **Fly:** the historical private fixture and separate native speech receipts
  do not establish a complete live run. Before any live operation, the operator
  must independently verify the exact private Sprite, authorized configuration,
  explicit model entitlement, remaining free balance and cost bounds. If any
  provider cannot be used within the authorized allowance, stop and request a
  specific approval; do not enroll in payment, infer credentials or bypass access.
- **Deepgram:** finite historical native transcription/TTS is evidence of the
  connector only. Verify it is invoked by the actual bounded user-facing agent
  workflow, with an authorized synthetic sample and redacted logs. A real code
  run with Deepgram is the shortest path to base contest qualification even
  if other connectors remain unavailable.
- **Box:** the approved consent/exchange attempt failed at Fly and no working
  connector has been established. Wait for a legitimate resolution from Fly or
  a fresh operator-approved normal connection attempt. Only after verified
  folder/connector scope and native upload/readback should Box be listed as
  connected or the partner integration be claimed. Local archive fixtures
  still provide testable engineering evidence but do not qualify as a live Box
  demonstration.
- **Pinecone, WorkOS:** describe as local fixture or unqualified until actual
  scoped provider operation is verified. No unsupported claims in a demo.
- **Public preview:** publish only the independently approved static tree,
  subject to its own hosting eligibility/cost gates. Keep the protected live
  workflow and any operator authentication separate.
- **Submission:** the owner still approves any external post or contest form;
  neither a build nor a video is submission confirmation.

Use the [judge guide](judge-demo.md), [verification guide](verification.md) and
[Sprite operator kit](../infra/sprites/README.md) for the detailed evidence and
qualification boundaries. Do not include private account or token details in
the public record.
