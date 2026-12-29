# Choose another approved private project

Merlin's hosted owner-review can enroll up to eight separately reviewed,
owner-authorized immutable builds. The top-left **Approved projects** picker
switches among these workspaces. Select a project, then **Open project**.
Switching clears previous model/voice/selection context and closes the previous
preview ticket. Each project has its own independently checked artifact digest,
path-scoped short-lived ticket, owner and current project revision.

This does not accept arbitrary website URLs, a whole private repository or
computer directory, remote logins, external browser control, or a Codex session
credential. No user can add a project from hosted review until the trusted
operator has explicitly enrolled its reviewed build. The operator must first
confirm which project the owner wants, inspect only its authorized build
outputs, exclude credentials/configuration and unrelated files, and approve the
exact immutable bytes. An existing Codex chat needs a separately authorized
managed adapter path; selecting a build does not connect a chat or grant edit
access.

## Stage a self-contained reviewed build

The operator can provide a previously built, independently reviewed,
self-contained HTML page with inline resources and classic inline scripts.
Any compilation or bundling of actual project source happens separately in the
explicitly authorized project; this packager executes nothing and cannot read
arbitrary browser-selected paths. Prepare a private metadata file after review:

```json
{
  "sourceCommit": "<independently verified exact source commit SHA>",
  "sha256": "<independently reviewed self-contained HTML SHA256>",
  "revision": 1,
  "replayClickIds": []
}
```

Optional replay IDs are known, operator-reviewed stable `data-merlin-id` button
values for **private offline deterministic replay**. Do not admit arbitrary
click selectors, dynamic network behavior or inputs. A complex app that needs a
normal browser network, account state, external assets, unsupported modules or
server-side actions must first be converted into an explicitly reviewed local
preview build. No fallback remote fetch.

```sh
node scripts/package-reviewed-project.mjs \
  /private/reviewed-build-metadata.json \
  /private/reviewed-self-contained.html \
  /private/new-reviewed-project-dir
```

The output contains only exact HTML and the review manifest; independently
record the manifest digest. The existing OpenChess packager remains available
and its exact source/build is unchanged.

## Hosted owner descriptor, version 2

Keep the dedicated private 0700 directories, stable review identity, one-time
owner login, administrator-only Fly ingress, bounded session and no public or
paid provider authority from the existing hosted owner review procedure. The
operator writes the private `review.json` version 2 descriptor with all enrolled
projects, each with a unique title and separate canonical private directory:

```json
{
  "version": 2,
  "origin": "https://existing-admin-only-route.sprites.app",
  "reviewId": "<stable private review identity>",
  "stagingRoot": "/canonical/private/preview-staging",
  "enableByok": false,
  "projects": [
    {
      "title": "OpenChess",
      "bundleDirectory": "/canonical/private/approved-openchess",
      "manifestSha256": "<reviewed manifest SHA256>"
    },
    {
      "title": "<owner-selected project>",
      "bundleDirectory": "/canonical/private/second-approved-project",
      "manifestSha256": "<reviewed manifest SHA256>"
    }
  ]
}
```

Version 1 (single OpenChess) stays compatible. Directories may not overlap.
Every existing owned workspace in the dedicated persistent review DB must still
be explicitly enrolled; unexpected private state causes startup refusal rather
than allowing an unreviewed workspace into the picker. Reviewed builds are
verified before new project rows are enrolled. The ordinary hosted browser
cannot create projects or grant members. Use only the original operator-approved
Chromium path and keep sandboxing required for independent replay. Browser
inference stays independently BYOK and model-suggested actions remain bounded.

Qualification tests use two benign local sample descriptors and exercise
separate preview/cookie/pin isolation, unregistered project refusal, exact
existing owner identity and safe manifest staging. The separate OpenChess
hosted qualification remains unchanged; this is not a claim a second real user
project is connected or that a hosted Sprite has been updated.


Actual desktop and mobile picker qualification (sandbox-enabled browser, local
HTTPS simulation) uses the exact separately approved OpenChess bundle and a
benign self-contained sample; both old tickets must be revoked when switching.

```sh
npm run build:owner-review --workspace @merlin/web
CHROMIUM_PATH=/path/to/sandbox-capable/chromium \
MERLIN_REAL_OPENCHESS_APPROVED_DIR=/private/approved-openchess \
MERLIN_REAL_OPENCHESS_MANIFEST_SHA256=<reviewed-manifest-digest> \
node --experimental-strip-types apps/web/tests/approved-project-picker-browser.mjs
```

This verifies true browser navigation and UI state, not public or remote Fly
qualification. No second actual user project is imported by the test.
