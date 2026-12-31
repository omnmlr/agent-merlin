# Short-session owner-only hosted review

This optional manual review mode is **not** a public release, local fixture mode,
WorkOS staging, or the standalone native sponsor runner. It has an independent app owner
login; being an administrator of the Fly organization is necessary but is not
sufficient to open the workspace.

## Qualification and admission

- Before any wake or listener binding, verify the exact existing Sprite, its
  existing Fly HTTPS URL authentication is administrator-only, remaining starter
  credit and the owner-approved gross spend cap. Do not create a new Sprite,
  register a public service, change egress, change authentication, or allocate
  paid resources to use this mode. If the existing route cannot be verified,
  stop. Review the official Sprites documentation for current ingress behavior.
- Only when the owner is available and has explicitly approved the short live
  session, use that **existing** authenticated route. The exact HTTPS origin
  must be the one that the owner's browser opens, without trailing slash. The
  Fly/Sprites platform bearer is normally stripped from the forwarded request
  (see [official services documentation](https://docs.fly.io/sprites/concepts/services)).
  This app deliberately refuses any remaining Authorization header. Use the
  independently authenticated Fly browser session and the one-time app code.
  Verify that the private ingress preserves exact Host and does not forward
  an Authorization header; do not weaken the host or application gate.
  Neither the source nor the owner code belongs in Git or in a URL.
- Build the precise reviewed release with the locked dependencies and run
  `npm run build --workspace @merlin/evidence-runtime` and
  `npm run build:owner-review --workspace @merlin/web`. The dedicated built
  manifest is distinct from the local/public and WorkOS builds.
- The operator creates a canonical, owner-controlled 0700 directory outside
  the release, plus independent canonical 0700 approved bundle and preview
  staging directories. The private owner-reviewed OpenChess bundle must contain
  the exact pinned manifest and file hashes; never accept arbitrary URLs.
- Write `review.json` (0600, regular file) in the private state directory using
  the following version 1 schema for OpenChess. Paths and digest below are placeholders, not defaults.
  Version 2 uses `projects` instead of `bundleDirectory` and `manifestSha256`
  (1–8 independently reviewed entries, each with `title`, `bundleDirectory`,
  `manifestSha256` and a separate source directory). See
  [approved-project selection](../../docs/approved-project-selection.md).

```json
{
  "version": 1,
  "origin": "https://existing-admin-only-route.sprites.app",
  "reviewId": "<32 lowercase hexadecimal random characters>",
  "bundleDirectory": "<canonical 0700 approved preview bundle directory>",
  "manifestSha256": "<exact reviewed manifest's 64 lowercase hexadecimal SHA256>",
  "stagingRoot": "<canonical separate 0700 preview staging directory>",
  "enableByok": false
}
```

- Keep the `reviewId` stable for this owner-controlled directory. Generate
  a fresh unpredictable code (at least 128 bits; e.g. 24 random bytes encoded
  as base64url) for each deliberate session. The only configured value is its
  lowercase hex SHA256 in the regular 0600 file `login-code.sha256` in that
  directory. Transfer the code to the owner by an approved private handoff,
  never a URL, command argument, source file, transcript, or log. Do not store
  the plaintext code on the Sprite. The operator supplies the hash through
  private local file preparation, not a web API.
- The process consumes the hash file before binding, accepts at most five
  attempts during the first five minutes, consumes the code on first successful
  login, stores only session hash in memory, and revokes sessions within ten minutes
  (or earlier on operator SIGINT/SIGTERM), closing active HTTP connections and allowing only five seconds
  for graceful cleanup. A restart requires independent
  approval and a fresh code. Do not automatically relaunch it.
- `enableByok` defaults to disabled operationally: explicit `false` avoids all
  model configuration. Only set true when owner-authorized BYOK testing is
  planned and permitted provider connectivity has been separately verified;
  never supply a key through the operator configuration. The app shows a
  disconnected state until a user explicitly connects their own model.
- Browser replay requires a qualifying installed sandbox-capable Chromium;
  if the approved Sprite installation already supplies `/usr/bin/chromium`,
  add the optional `"chromiumPath":"/usr/bin/chromium"`, after actual sandbox
  qualification. Do not disable Chromium's sandbox. Without it, the approved
  offline page renders and can be used normally, but independent point replay
  is unavailable. Do not claim real model, voice, or browser-replay qualification
  based on synthetic/local tests.

## Optional explicitly authorized Box checkpoint roundtrip

By default the hosted review has no sponsor connector. Enable Box only after
obtaining explicit owner approval to use the existing native connector and its
single dedicated project folder; no new resources, alternate provider or
unbounded spend. Independently verify the connector and folder belong to the
approved owner account, and pin the exact reviewed endpoint. The standalone
native qualifier does not qualify this hosted path.

Create `box-checkpoints.json` as a regular 0600 file inside the same review state
directory. The values below are placeholders; the project title must exactly
match one of the enrolled private project titles. Never reuse a folder belonging
to a different project or put provider secrets in this file.

```json
{
  "version": 1,
  "allowLiveDispatch": true,
  "projectTitle": "OpenChess",
  "gatewayBaseUrl": "<exact previously discovered http://sprite.internal/v1/gateway/... endpoint>",
  "folderId": "<exact dedicated canonical nonzero Box folder ID>"
}
```

Set `MERLIN_HOSTED_REVIEW_BOX_CONFIRMED=1` for the foreground command only
when that separately approved roundtrip is planned. Otherwise leave it unset.
The exact factory-issued private owner identity and currently enrolled project
are enforced in addition to the owner code and existing administrator-only Fly
ingress. Only the Box checkpoint routes can be used, with a durable ceiling of
two logical provider operations and 160 KiB total across the project lifetime.
The owner must separately open and review the canonical checkpoint, approve
its exact bytes, archive it, then retrieve and compare its SHA256 receipt.
Generic artifact upload, unrelated project, voice and memory sponsor routes
remain denied. There is no change to WorkOS staging authorization. Local tests
exercise admission and approval but do not dispatch actual provider requests.
Real hosted Box evidence must be obtained during the explicitly approved owner
session. Do not claim provider qualification on the basis of configuration.

## Manual launch and teardown

Only after the preceding validations, in a bounded **foreground** operator
session from the reviewed release checkout:

```sh
MERLIN_HOSTED_REVIEW_CONFIRMED=1 node --experimental-strip-types \
  apps/server/src/owner-review-entry.ts --state-dir /canonical/private/review
```

The dedicated process uses port 8080 on the Sprite so that the **existing**
Fly protected endpoint can route to it. Do not run this entry point on a host
without that external access boundary. It accepts only the configured exact
Host. Credentials and project IDs are not printed. Do not register a new
background service or change public access if forwarding does not work.

Before handing off the link, verify in the authorized operator context:
the existing Fly administrator gate still rejects anonymous access; the exact
HTTPS route (including actual proxied Host) serves the signed-out review
shell; without an independent app cookie, `/api/whoami` and all project
routes deny access. If ingress changes the Host or exposes the route without
its existing administrator gate, terminate rather than widening the gate.
The owner opens that same existing URL in their Fly-authenticated mobile
browser and enters the separately delivered one-time code into the app.
The owner should see only the explicitly enrolled private project(s).

At the end of the short review, terminate the foreground process, confirm
the owner cookie and preview tickets no longer authorize requests, all
review listeners stopped and the Sprite is idle/suspended. Recheck actual
gross usage/credit. Keep the private database for this dedicated review only.
Never enable the route publicly or call paid providers as a fallback.
An unexpected state lock after a crash requires operator inspection before
removal; do not bypass it or run concurrently.

## Local repeatable qualification (no Fly wake)

With the already approved local bundle and digest, the following script
starts an ephemeral **loopback** Core behind a simulated exact HTTPS ingress:

```sh
node --experimental-strip-types infra/sprites/qualify-hosted-owner-review.mjs \
  /canonical/private/approved-bundle <reviewed-manifest-sha256>
```

It verifies dedicated build, exact owner identity and scope, anonymous and
cross-origin rejection, rejection of replayed admission, Secure/HttpOnly
SameSite cookies, no fixture bootstrap, no unrelated project or project
creation, disconnected owner BYOK, dual-authenticated actual OpenChess
content, stale-session rejection and logout. This is a local HTTP simulation,
not actual private Fly ingress or provider/browser qualification.

## Optional no-key local CPU conversation (separate from Codex)

Use this only when the owner has approved one bounded session and the
operator has verified the existing Sprite's resource allowance, architecture,
private ingress, cap, and available credit. This is not an external model
API, Codex integration, or arbitrary code-execution worker. The model can
answer based on the current preview and suggest a confirmed inert highlight;
the owner can explicitly record spoken directions as project notes. It cannot
modify the protected site or impersonate an executing managed agent.

A locally reproduced model is Qwen2.5-0.5B-Instruct Q4_K_M (Apache-2.0):
https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/tree/9217f5db79a29953eb74d5343926648285ec7e67
The single GGUF file is 491,400,032 bytes, SHA-256
`74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db`.
The official llama.cpp MIT-licensed release tested on Linux x64 is
https://github.com/ggml-org/llama.cpp/releases/tag/b13855 ; the CPU-only
`llama-b13855-bin-ubuntu-x64.tar.gz` SHA-256 is
`5a4e12854444fdb50b095c83c4a7030526df5c60830e7c16e92a1289637bdf29`.
Preserve upstream license notices. Use the correct independently pinned archive
for other architectures. Do not download or run anything on a Sprite until
its cap, storage and egress are verified. Never fetch model files at runtime.

On the verified private host, bind the model to loopback only:

```sh
timeout --kill-after=2s 300s /approved/llama-server \
  -m /approved/qwen2.5-0.5b-instruct-q4_k_m.gguf \
  --host 127.0.0.1 --port 18081 --alias merlin-local \
  -t 2 -tb 2 -c 2048 -np 1 -ngl 0 -b 128 -ub 64
```

The operator must independently enforce 2 CPU / 2 GiB or lower, foreground
process lifetime, no public forwarding or keep-awake and the existing spend
cap. The model endpoint is not a credential or administrative API; never
register it as a public or Sprite service. Verify its health locally before
opening the owner review. In the private review descriptor set
`enableLocalCpu:true`, `enableByok:false`, and launch the private Core with
`MERLIN_HOSTED_REVIEW_LOCAL_CPU_CONFIRMED=1` in addition to the existing
`MERLIN_HOSTED_REVIEW_CONFIRMED=1`. The local-only model choice requires the
owner's explicit consent, not an API key. The host enforces 12 attempts total,
one concurrent turn, 128 output tokens and 30 seconds per request, with no
external fallback or retry. On expiry or budget ambiguity stop both processes.
Do not enable the local mode with BYOK or invoke it through anonymous/public
fixture mode.

Local qualification (not Fly proof): with the above pinned model server
running locally, run
`node --experimental-strip-types infra/sprites/qualify-local-cpu-owner-review.mjs /approved/bundle <manifest-sha256>`.
This exercises real local model inference through Core, exact owner login,
ready/verified model state, actual reviewed project response, session expiry,
selection access isolation, and no external inference requests. The operator
must still test actual private Fly ingress, model and approved connector
operations on the Sprite before claiming a live hackathon demo.

A December 31 local HTTPS regression with the same pinned Qwen model passed
at 390×844 and 1440×900 using a synthetic approved static QA page and simulated
microphone/speech playback events, not physical audio: two actual model replies
per viewport, verified local source, persisted owner-confirmed project note,
focus clearing/expiry, hangup and sign-out. The contextual answer was weak
(metadata-oriented rather than summarizing the selected feedback); the second
chess answer was correct. The first and second responses took 5.789s/0.745s
(mobile viewport) and 4.045s/0.763s (desktop viewport) on the test host. These
are measurements of this exact local CPU runtime, not guaranteed performance
on Fly. No external browser requests or external inference requests occurred.
To reproduce with pinned local llama-server already running and the built owner
review bundle, invoke `MERLIN_REAL_LOCAL_CPU_TEST=1 CHROMIUM_PATH=<qualified-browser> node --experimental-strip-types apps/web/tests/hosted-owner-local-real-voice-browser.mjs`.
The mobile layout was corrected so the spoken-note controls do not obscure
focus clearing. This verifies transport and scoped interaction, not Codex,
physical speech, or full autonomous code editing.
