# Short-session owner-only hosted review

This optional manual review mode is **not** a public release, local fixture mode,
WorkOS staging, or the native sponsor runner. It has an independent app owner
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
  official Fly bearer can be forwarded to the app; this app does not treat
  bearer tokens as owner login. Use the independently authenticated Fly
  browser session and the one-time app code.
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
  the following schema. Paths and digest below are placeholders, not defaults.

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
The owner should see only the explicitly enrolled OpenChess workspace.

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
