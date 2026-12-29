# Hack-mas submission gate (operator and reviewer)

This page separates what a judge can reproduce today from what the operator must
prove before submitting. The detailed historical source/build reference is
[`7d2a1b4`](https://github.com/omnmlr/agent-merlin/commit/7d2a1b431ea09f09b08d573c6aa67de3ea178537)
(main, 28 December 2026). No provider, account, billing, public deployment or
submission was changed to prepare this record.

## Start with a real product interaction

1. Open [the existing public preview](https://agent-merlin-preview.astute-flute-3078.chatgpt.site/).
2. Select **Try Merlin**. In the fictional Forme workspace, select **Explore
   collection** directly in the rendered website.
3. Note the current corner radius and revision. Set the radius to 24px (or a
   different value if already 24px). Select **Apply to preview**. Look for the
   actual rendered change, the next revision, and the local-fixture confirmation.
   Reload to check local persistence.

An independent real-browser review on 28 December reproduced these steps on the
historical public v2 preview (7px → 24px, r1). It showed a central interaction
without requesting credentials: browser-local editing, **not** a Codex run,
Sprite, live model or live connector. The active v3 was subsequently observed
in Chrome as documented below. The newer repository source contains additional
Ink, orchestration, voice and festive tests.

### Public preview publication record

A read-only hosting metadata check on 29 December 2026 (WAT) reported the same
public URL, active access, and v3 as the latest successful published version.
The saved site source commit is `a3920cf474cb246fc2ee1ec786bdb4574ea9713f`.
Its saved tar archive records 24 files and 3,031,040 bytes, with archive digest
`sha256:149cb56c95a8f98510602cdd98dac41c1b4e0f866f7c68d0aeb4829a932e51b0`.
These are hosting-side metadata, not this repository's public build inventory:
the archive byte count/hash are not directly comparable to the regular-file
tree byte count/hash in CI. A separate independent Chrome interaction check
at 01:03 WAT on 29 December 2026 established this bounded v3 behavior:

- The landing loaded; Try Merlin opened [`/workspace/?fixture=1`](https://agent-merlin-preview.astute-flute-3078.chatgpt.site/workspace/?fixture=1),
  explicitly labeled Local fixture/no agent. The workspace visual review
  showed the approved black grid and cobalt wizard at the top.
- In the focused Forme website, selecting the visible Explore collection button
  displayed inspector revision r2 and its existing 16px corner radius. Applying
  24px produced a local confirmation and exact revision r3.
- The actual iframe's computed `border-radius` was `24px`, with computed
  background `rgb(21,59,50)`. Reload retained r3 and the rendered 24px radius.

These are actual browser-local observations from that session, not a claim
that every initial session starts at the same revision. They establish working
selection, editing and local persistence, not an end-to-end agent, a Sprite or
a live provider operation. The precise source correspondence and deployed bytes
remain unverified. No deployment or provider action was performed in the review.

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

The earlier independently verified repository source was
[PR 24 head `613fd9a`](https://github.com/omnmlr/agent-merlin/commit/613fd9a2026ac233b20603c097d8dd249b30996c),
which passed [all 39 natural PR quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52370074958/job/161983662662).
GitHub's [comparison to merge `45b39d2`](https://github.com/omnmlr/agent-merlin/compare/613fd9a2026ac233b20603c097d8dd249b30996c...45b39d2bfe1561440cdcbc853d6c0c4c836d89dc)
reported zero changed files. It adds owner-bound Codex quota observations,
not a real Codex account or model operation. The separate natural [main push
run](https://github.com/omnmlr/agent-merlin/actions/runs/52409421018) subsequently
completed successfully.

The latest combined source candidate [PR 30 head `73e317e`](https://github.com/omnmlr/agent-merlin/commit/73e317e924c46f46f8f3b880a7b6af7a7fec02ac)
passed [39/39 natural PR quality steps](https://github.com/omnmlr/agent-merlin/actions/runs/52411461894/job/162124273667).
GitHub's [comparison to merge `da862839`](https://github.com/omnmlr/agent-merlin/compare/73e317e924c46f46f8f3b880a7b6af7a7fec02ac...da862839d3ce25cadc95f1c1749cb514e6ca7a0c)
reported zero changed files. The separate natural [main run](https://github.com/omnmlr/agent-merlin/actions/runs/52413204785)
was still underway at review; no completed main-run conclusion is asserted. This is code qualification, not a
published asset hash or evidence of live model or connector execution.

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
| 85–105s: Box (only if proven) | Archive a current owner-approved artifact into a dedicated folder; after restart, recover that exact archive | Exact native Box write, persisted pin and readback from the scoped folder, matching digest; no unrelated files accessed. This is not restoration of a superseded design revision. |
| 105–120s: Finish | Show the approved festive mode as personality / separate fun visual feature | Record the actual UI switching on and off; do not suggest a provider if it is a typed local command |

The highest-value 90-second judge story is one continuous, demonstrated
workflow, not partner logos. If the live workflow qualifies, record: 0–12s the
real canvas and assignment; 12–28s a running agent on the authorized Sprite;
28–45s exact-object direction, reviewed change and independent measurement;
45–65s archive the current approved artifact, show the operation receipt and
cut explicitly to the real restart; 65–83s read the same bytes through Box and
compare SHA-256; 83–90s close on the result and source/demo links. Add a clear
caption for any cut or elapsed time. Omit the Box beat unless the exact native
archive/readback is verified; a real Sprite/connector agent is still required.

Until that qualification, the honest 90-second *engineering preview* can show
verified local selection/correction (0–15s), deterministic Core worker and
independent measured result (15–45s), owner-reviewed fixture archive and
retrieval across Core restart (45–75s), and links plus the separate infrastructure
and finite native speech milestones (75–90s). Label each fixture segment visibly
and do not splice it into native footage as a single live workflow. This fallback
is product/engineering evidence, not proof of eligibility or the Box award.

### Box evidence checklist

The current source has two different contracts: the generic owner-approved
Surface artifact routes in [SponsorHost](../apps/server/src/sponsor-host.ts)
(`artifacts/approve`, `artifacts/archive`, `artifacts/retrieve`) and richer
managed-preview routes (`artifacts/preview/*`) explicitly restricted to fixture
mode. The public canvas and managed panel do not expose a native Box archive or
restore UI. The [durable state](../apps/server/src/sponsor-state.ts) requires the
exact current server-owned surface/artifact digest and marks superseded approvals
as non-current. Retrieval of a current pinned artifact after restart is recovery,
not rollback of a superseded historical design.

Offline rehearsal (no provider account):

1. Register a synthetic, non-sensitive artifact with a canonical current
   surface digest/revision; approve that exact source as owner. Record SHA-256,
   byte count and source revision. Reject changed bytes, foreign/viewer access
   and caller-supplied folder override without dispatch.
2. Archive once through the synthetic transport; record the exact request,
   approval, pin and completed receipt, `provider=box`, `mode=fixture`,
   `result=synthetic-fixture`, metadata verified. Assert exactly one synthetic
   upload POST; duplicate attempts or uncertain replay must not emit another.
3. Stop and restart actual local Core on the same durable database, not just
   reload a browser. Recover the prior operation/pin/usage; retrieve with a new
   read request and compare full bytes, length and SHA-256 against the canonical
   artifact. Require `digestVerified=true` and `Cache-Control: no-store`.
   Reject tampered download, revoked approval or advanced source and verify no
   additional upload; do not equate a denied old-revision read with rollback.
4. The existing [Core sponsor tests](../apps/server/test/sponsor-host.test.ts)
   cover generic exact digest, successful restart recovery, denial and uncertain
   restart fencing; the [protected intent-evidence browser tests](../apps/server/test/intent-evidence-host.browser.ts)
   exercise the actual verified preview's separate synthetic archive recovery
   across restart. Replay them from the exact reviewed source. Only count a
   successful generic restart regression when observed; never equate the
   browser fixture transport with a native operation.

For native qualification only after separate operator approval: use the
verified dedicated Sprite, WorkOS-backed external owner/tenant identity,
operator configuration, exact non-root Box folder and bounded allowance. The
successful dashboard grant is merely discovery; follow the existing native
operator boundaries, not fixture auth. A successful native receipt must be
`provider=box`, `mode=live`, `result=provider-response-validated`, with the exact
canonical revision/hash pin and metadata verification, followed by independent
byte/hash readback. The owner-private operation lookup and usage record must
survive an actual restart; any uncertain write must be reconciled, not replayed.
Keep provider file IDs, credentials/private URLs and unrelated data out of
public evidence. Stop on scope, entitlement, budget, integrity or authorization
uncertainty. If the rich preview remains fixture-only, demonstrate the bounded
native generic artifact operation separately and label it; no claim of a live
managed-preview restore or historical rollback.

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
- **Box:** an earlier approved OAuth exchange failed at Fly. A later operator
  dashboard review recorded a native Box grant restricted to the already
  dedicated, private Sprite; this is control-plane evidence only. The exact
  folder identity and native data-plane upload/readback have not been verified.
  Do not claim the partner integration or a connected workflow until those are
  demonstrated through the exact bounded, authorized operation. Local archive
  fixtures provide testable engineering evidence but do not qualify as a live
  Box demonstration.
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
