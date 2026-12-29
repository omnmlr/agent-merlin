# Real approved OpenChess workspace

This lane uses an actual OpenChess project's interactive offline learning page rather
than Merlin's example. It is **not** a public remote browser or a source editor.
Production OpenChess is untouched. No model is required to draw or verify a
selection; a real model can receive a current private observation through the
separately authorized BYOK path.

## Prepare the exact reviewed build

The operator supplies the owner-reviewed files from the OpenChess website
repository, at its checked commit, as the `prototypes/a` subtree.
This source is deliberately **not** bundled into Merlin's repository. The local
packager checks thirteen exact Git blob hashes before reading any lesson script.
It inlines the original CSS, local module/data and original SVG pieces without
network access or changing exercise rules; it assigns stable IDs to existing
practice buttons and retains the original piece-artwork notice and license.
Review and independently record the emitted manifest digest.

```sh
node scripts/package-openchess-preview.mjs \
  /absolute/separate/openchess/prototypes/a \
  /absolute/new/private/review-output
```

Create a private, owner-local Merlin project named OpenChess using the existing
owner-authenticated Core creation path before starting the preview-enabled CLI;
record its ID and revision. With the standard private local build, set these
trusted **operator** environment variables in addition to the ordinary Core
configuration:

- `MERLIN_AUTH_MODE=local-fixture`, local owner bearer, loopback host.
- `MERLIN_APPROVED_PREVIEW_DIR`: canonical directory containing the packaged
  `review-manifest.json` and `index.html`.
- `MERLIN_APPROVED_PREVIEW_MANIFEST_SHA256`: exact digest from a reviewed package.
- `MERLIN_APPROVED_PREVIEW_PROJECT_ID`, `MERLIN_APPROVED_PREVIEW_PROJECT_REVISION`:
  exact existing owner-scoped project and revision; stale revisions fail closed.
- `MERLIN_APPROVED_PREVIEW_CANVAS_ORIGIN`: exact loopback Vite origin.
- `MERLIN_APPROVED_PREVIEW_STAGING_ROOT`: existing private 0700 canonical
  directory outside the Core source checkout.
- `CHROMIUM_PATH`: sandbox-capable Chromium executable.

The loader admits no browser-supplied URL, path, mutable resource, model command
or arbitrary build. A different source/build needs a new reviewed manifest and
digest. No production authentication or public preview authority is added.

In the actual Merlin canvas, choose **Open project**. The genuine OpenChess study
page supports normal taps, scrolling, move choice, hint, retry, transfer and
reflection. On desktop Shift-drag a circle; on mobile hold approximately 330 ms
then draw a closed circle. A selection is verified against an independent
offline Chromium replay using the exact approved source, CSS viewport, scroll
and bounded (16 steps), explicitly reviewed local button history. Unknown,
ambiguous, disabled, stale or mismatched actions fail closed. No history
is used as agent action authority, and no arbitrary selector, input field,
credential or user-supplied script is replayed. The opaque frame remains
isolated, scripts pinned, outbound requests denied, private focus short-lived.
Changing the actual page invalidates the live focus. A model-suggested highlight
can be rendered only against geometry of the current verified private receipt;
confirmation UI and model are separately authorized.

## Qualification

Build and run with the same sandbox requirement as the existing evidence suite.
The actual-project test deliberately requires the separate approved local package
and manifest digest; it cannot silently substitute a synthetic lesson.

```sh
npm run build --workspace @merlin/evidence-runtime
npm run build --workspace @merlin/web
CHROMIUM_PATH=/path/to/sandbox-capable/chromium \
MERLIN_REAL_OPENCHESS_APPROVED_DIR=/absolute/private/review-output \
MERLIN_REAL_OPENCHESS_MANIFEST_SHA256=<reviewed-manifest-digest> \
node --experimental-strip-types apps/web/tests/real-openchess-browser.mjs
```

Both desktop and mobile qualification exercise the real 64-square rendered
board and exact piece assets, wrong move Nd2, direct circle on its changed
feedback, independent replay to a verified private selection, invalidation,
hint and retry, correct move Nf6, transfer Nc3 and final practice record. Mobile
also exercises selected-object call transport with a synthetic microphone tone
and explicitly local synthetic provider; it does **not** qualify real live
speech inference, production deployment, physical microphone or sponsor
providers. External requests and browser errors must be zero.

