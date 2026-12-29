# Merlin — blue public landing

Original pure-black terminal-inspired landing for Agent Merlin. It uses the
owner-approved cobalt wizard as its only visual identity, shared Geist
typography, and newly authored mathematical 3D projection of cobalt pixels,
data streams and a scroll-driven memory lattice. The surrounding scene has
actual perspective, depth, pointer and scroll motion; the approved wizard
itself is exact bitmap artwork, not a 3D character model.

## Run locally

Node 24.24.0, after merging the matching shared presence and Canvas sources and
refreshing the npm workspace lockfile:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test -w @merlin/landing
npm run dev -w @merlin/landing
npm run build:site -w @merlin/landing
npm run preview -w @merlin/landing
```

The composite build creates the actual local browser fixture at
`/workspace/` with `--base=/workspace/` and
`VITE_MERLIN_PUBLIC_FIXTURE=1`. It writes the public workspace to a dedicated
owned temporary output, copies only that output into `apps/landing/dist/workspace`,
and checks that the ordinary `apps/web/dist` remains byte-identical (or absent).
The authenticated workspace build and its browser tests are never replaced by
the public fixture build. The single Try Merlin CTA goes to
`/workspace/` (blank local canvas). The explicit example remains available via the small Open interactive example action or `/workspace/?fixture=1`. Landing-only dev/build is for visual work; it is
not the complete public fixture bundle. Do not publish the landing-only
directory as a complete site.

## Public release inventory preflight

The composite build now checks an exact positive inventory before copying the
workspace and verifies the resulting tree has identical bytes. A missing
reviewed asset, unexpected file/chunk/directory, nonregular/link entry, staging
index marker, or oversized output stops the build. Deliberate new public assets
(e.g. the future demo video) require a reviewed inventory change. The bound is
intentionally small for this static fixture, not a live artifact quota.

After a successful build and the browser qualification below, retain the
inventory digest next to the exact reviewed source commit in a local operator
release record. The read-only check is fixed to the public landing dist:

```sh
node apps/landing/scripts/qualify-public-site.mjs
# Before transferring the reviewed tree, supply its previously recorded digest:
node apps/landing/scripts/qualify-public-site.mjs --verify-sha256 REVIEWED_SHA256
```

The manifest is printed to the operator, not written inside the hosted site.
Only the permitted regular files are hashed. This is an accidental-extra-file
and byte-drift guard on a trusted, completed build; it is not a secrets scanner,
a signed source attestation, a browser/provider qualification or permission to
deploy. Keep the independent behavioral tests, approved asset provenance and
private Core/WorkOS staging boundary. Do not publish a failed or unreviewed
tree; recheck before any separately authorized transfer.

## Verify the actual site

```sh
# Use a maintained, sandbox-enabled Chromium/Chrome on your system.
# Example (packaged Google Chrome on Ubuntu):
export CHROMIUM_PATH=/opt/google/chrome/chrome
npm run test:browser -w @merlin/landing
npm run test:site -w @merlin/landing
npm run test:power -w @merlin/landing
```

These tests use a built preview on loopback, actual sandbox-enabled Chromium,
local licensed fonts and five desktop/mobile/reduced-motion configurations.
They verify the exact approved artwork load, one genuine CTA, real motion
and 3D depth, manual pause without a changed pose, reduced motion,
responsive sizing, no-JS approved character fallback, real local workspace
capture states, and no external/failed/API/WebSocket requests. The composite
test visits the real public fixture on desktop/mobile, selects and edits an
actual object, checks computed color and radius at r1, then creates an actual
empty workspace and opens the direction controls for the capture. The
`/workspace/` route remains local-only even with `?fixture=0`; there is no
credential field or live provider connection.

Use `MERLIN_LANDING_SCREENSHOTS` to choose a scratch output directory.
The optional power diagnostic uses 4× CPU-throttled mobile Chromium; on a slow
lab machine set `MERLIN_EXPECT_LOW_POWER=1` to require the actual adaptive
stop. Slow presented-frame cadence pauses the heavy scenes at a good pose
and exposes an explicit low-power resume choice. Normal devices retain
animation, and OS reduced-motion is a separate static mode. Browser metrics
describe the test browser, not promised physical-device frame rates.

## Source and asset provenance

- Owner-approved canonical character in shared `@merlin/presence-visual`
  commit `7808b3773c6ef5f5537198d2601c8b21949d71ea`; the lossless WebP
  SHA-256 is `e13216d0e29af8f77ddbbc783fed2a8d4784515faff75fffa7039c854f395863`.
  Both header identity, favicon and no-JS fallback use the same exact
  approved asset as the shared renderer. No prior silver, purple, or curly
  type treatment is retained.
- Geist Sans and Geist Mono variable WOFF2 files from the official
  [Geist repository](https://github.com/vercel/geist-font), distributed
  `geist@1.7.2` tarball verified against registry integrity
  `sha512-Gu5lDFa3pLRyoBlBPf0QIFHVdWAnpco7fS1bJm41jyLPFoguBgiubseUN2oLXMgqZ7uxAxDoXcHMhCY/fOTTgg==`.
  Original SIL OFL 1.1 notice included; exact files shared with Canvas and
  pinned in the unit test.
- Original HTML, CSS, 3D coordinate/projection code, icons and scene design
  created for this page. No borrowed 3D model, imagery, remote assets or
  proprietary shader code.
- Actual local Chromium desktop/mobile captures of the final public Blue
  Canvas focus revision `82e3407509acb0f36b740022241acf8bb32fbb9d` (Blue workspace `94309ff9f1e11cec475001312a2c06118dfb8edb`), using the approved
  presence renderer and exact local fixture, before/after opening the real
  direction controls in a newly created empty browser-local workspace.
  Source PNGs are preserved, and the page explicitly crops them for
  readability. These are not fabricated screenshots or live model results.
  The actual Forme example remains interactive inside the public fixture;
  its old green artwork is not used on the landing.

## Hosting preparation only (no deployment)

The checked-in Vercel static config requires a verified eligible account and
the repository workspace lockfile. For a personal noncommercial Hobby
preview, confirm [current plan](https://vercel.com/docs/plans/hobby), free
limits and project eligibility first. Set Root Directory to `apps/landing`,
include source files outside the Root Directory, Node 24.x, framework Vite,
install `cd ../.. && npm ci --ignore-scripts`, build
`cd ../.. && npm run build:site -w @merlin/landing`, app-relative output
`dist`. There are no provider secrets, hosted functions, tracking, signup
or billing add-ons. The static root is designed for the eventual custom
host root; verify a staged preview and exact domain ownership before any
approved production/DNS change. See [Vercel monorepos](https://vercel.com/docs/monorepos).
