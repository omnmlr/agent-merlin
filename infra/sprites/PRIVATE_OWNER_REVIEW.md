# Private owner review and release packaging

Merlin's intended private preview runs **one** reviewed Core and the built web
client on the existing, explicitly authorized, dedicated Sprite. The public
static fixture is separate. Do not publish a loopback fixture bearer, owner
workspace, model key, or service URL. This launcher never starts a cloud
resource, configures Fly, calls a provider, enables managed-agent execution,
creates sample work or accepts arbitrary commands. The operator decides when
to authorize a bounded remote review and must reverify actual budget/privacy.

## Package the exact reviewed source and verify locally

From the exact integrated commit (not a moving branch or dirty worktree):

```sh
release=$(git rev-parse HEAD)
private=$(mktemp -d)
chmod 700 "$private"
node infra/sprites/prepare-private-release.mjs "$release" "$private"
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run test:integration
npm run test:sprites
node infra/sprites/qualify-private-review.mjs
# After the owner-model implementation is integrated:
node infra/sprites/qualify-private-review.mjs --owner-byok
```

The package contains only `git archive` of a full commit, not credentials or
working files. A private manifest records source tree, archive bytes and
SHA-256. Packaging rejects unsupported Git object types and obvious private
state paths and refuses to overwrite an existing archive; the operator must
still review tracked contents for secrets before transfer. The acceptance test
starts blank, exercises the real built UI origin and authenticated API,
rejects anonymous project access, stops both processes, and verifies the same
SQLite workspace after a new process starts. The optional BYOK test verifies
admission and disconnected state; it never calls a model.

## Run locally, or in the already authorized private Sprite

Use a new private state directory outside the release, and a random owner-only
bearer provided via approved protected stdin/file channel. Do not put a token
in shell history, URL, repository, launch output or a message. If the operator
already has an exact dedicated workspace DB, preserve it privately and back
it up before schema migration. Never use an unrelated project database or
reuse the old fixture database.

```sh
node infra/sprites/run-private-review.mjs --owner-review --state-dir /ABSOLUTE/PRIVATE/STATE
```

This launcher checks owner, directory and credential permissions, acquires a
single-process lease, preserves the actual private workspace database, refuses
occupied ports, launches Core and the normal web preview on loopback only,
checks actual same-origin API proxy and makes no provider calls. It runs for
at most ten minutes; it terminates its children and releases the lease on a
clean stop. Only the exact matching unprivileged-owned state directory may be
used. A left-behind lease after a crash must be reconciled by the trusted
operator before starting again. The separate `--check-only` path starts both
processes, verifies read-only admission and stops immediately. Optional exact
test ports are accepted only on loopback (`--core-port 4878 --web-port 4812`).

Connect a private review client to the loopback web port; for instance on a
trusted operator terminal, `fly sprites proxy -o ORG -s SPRITE 4711` according
to the official private proxy command. Do not register the fixture-auth web
server as an external service. Open the normal web origin, choose **Connect**
and supply the owner bearer locally through the private UI. The underlying
Core authenticator is the existing loopback-only local fixture bearer type;
this is private owner authentication, not production external identity or a
claim that browser-local fixture work is model output. No sample project is
seeded; create your actual project explicitly. For reviews by non-owners, use
a separately authenticated, narrowly authorized judge deployment instead.

### Optional model and reviewed project capabilities (after integration)

Use `--owner-byok` (before any other feature flags) to enable the private
owner-ephemeral BYOK model route. The owner supplies their own supported key
in the connected owner UI, not in the launcher or a shared browser fixture.
No default key, paid fallback, public inference, or live-provider proof is
implied. A restart clears the in-memory key; explicit reconnection is required.
On a sealed Sprite, actual BYOK requests also require separately authorized
host-egress for only the selected supported provider (`api.openai.com`,
`openrouter.ai`, or `generativelanguage.googleapis.com`). Do not change the
existing deny-all policy for a disconnected demo or enable wildcard Internet
access. The operator must recheck the existing policy and budget because a
policy change may restart the Sprite.
Read-only model status can verify disconnected BYOK admission when an owned
project already exists; a real successful response requires separate explicit
owner key connection and actual provider execution.

The optional `--approved-preview` flag loads the operator's protected
`approved-preview.json` in the same state directory. Use only a real approved
static output bundle, generated with the project's reviewed packaging tool,
not arbitrary scripts or external websites. First create the workspace (for
example OpenChess) in the private UI, then close the review; record **its** exact
ID and current revision from the authenticated project readback. Prepare a
separate owner-private review bundle and a separate owner-private staging
root; each must be outside the release and one another. The manifest digest
is the SHA-256 of the exact independently reviewed manifest bytes. Protect the
descriptor with mode `0600`. Schematic values, not usable config:

```json
{
  "directory": "/ABSOLUTE/PRIVATE/APPROVED-BUNDLE",
  "manifestSha256": "EXACT_SHA256_OF_REVIEW_MANIFEST",
  "projectId": "EXACT_CURRENT_OWNED_PROJECT_ID",
  "projectRevision": 0,
  "stagingRoot": "/ABSOLUTE/PRIVATE/STAGING",
  "chromiumPath": "/usr/bin/chromium"
}
```

Chromium must be a vetted sandbox-capable executable; no disabling sandbox or
trusting arbitrary browser paths. The launcher supports the explicit local
qualification binary `/tmp/chromium` only where that exact binary has already
been independently reviewed. The Core's own operator loader verifies source
manifest hash, every file, project owner/revision and staging boundaries. The
launcher does not grant arbitrary Internet browsing, edit production content,
or execute a managed agent. Launch both approved capabilities (if integrated):

```sh
node infra/sprites/run-private-review.mjs --owner-review --state-dir /ABSOLUTE/PRIVATE/STATE --owner-byok --approved-preview
```

The startup receipt distinguishes verified local authenticated service from
requested model and preview capabilities, and does not imply model calls or
native connector qualification. Provider-independent local tests and live
provider operations must remain distinct even when they share an app UI.

## Existing Fly Sprite, no new costs or public changes

Before any wake, verify the current Free/welcome-credit balance and expiry,
no payment method, dedicated owned Sprite, existing gross spend cap, current
estimated spend and private admin-only ingress using official controls.
Respect the earlier soft stop and reserve from [single Sprite
qualification](SINGLE_SPRITE_QUALIFICATION.md). No cap increase, no new Sprite,
no trial-account workaround. The account's expiry may occur before judging;
make a verified demo recording before expiry and do not promise hosted
availability after the free entitlement ends.

When allowed, use **official approved Fly authentication** (`fly auth login`
or Fly's documented [agent registration](https://docs.fly.io/getting-started/agent-sign-up)
for an existing account), not a copied browser session/token. Scope operations
to the exact approved existing Sprite. Never pass the account token to the
Sprite, browser, release archive or another worker. Read the actual Sprite
state and cap before active phases. Transfer the pinned source archive to a
new private release directory with `fly sprites file push`, verify its
remote SHA-256, unpack only into the new directory as an unprivileged user,
run locked npm install and build, and recheck meter/readbacks. Never overwrite
an existing pinned release. Use the private proxy/foreground launcher; no
public URL, service registration, idle compute, unattended wake or automatic
spend. Stop/reconcile after review. A connector grant/policy shown in the
control plane is not a live connector receipt. Use the separate actual Box,
Deepgram or other native qualification flow with independently confirmed
scope, identity, provider allowance and explicit approval; do not weaken its
external identity or dedicated-folder boundary to fit this loopback launcher.
