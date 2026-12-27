# Workspace preview and voice ingress integration checkpoint

2026-12-27. This is a source checkpoint, not a deployed application or live verification.

- Exact accepted base: `ba3d406a703bdab04dc8b47b434b7621c0513cc1`.
- Immutable workspace preview package: `cfbd026a87ee7cadd9f9574114761d8da90c0d18`.
- Bounded Core voice ingress: `39a273982604b780b9fecc4b1fa64ce9b65ecd6b`.

The two frozen lane trees were applied without conflicts or source edits. The existing main evidence runtime, sponsor integrations, managed workspace and protocol remain intact. Separately, the root lockfile adds only the new workspace package/link; root and CI invoke the preview browser suite. Node 24.24.0, Chromium 158.0.8127.0 from an existing local executable. No network provider calls, paid usage, signup, deployment or real recording.

## Observed local verification

- Offline locked install `npm ci --offline --ignore-scripts --no-audit --no-fund`: passed.
- `npm run typecheck`, `npm run build`, `npm run test:all`: passed **239/239, zero skipped**.
- `npm run replay`: harness verified, ten committed fixture events; as the replay itself states, success of the harness is not a claim that the deliberately demonstrated service regression passed.
- `git diff --check`: passed. Frozen package trees compared equal to their exact lane commits.

| Root test suite | Passed |
| --- | ---: |
| Core server, including bounded voice capture ingress | 52 |
| Web | 13 |
| Agent adapters | 19 |
| Evidence runtime | 2 |
| Integrations | 37 |
| Intent | 62 |
| Protocol | 17 |
| Workspace preview | 5 |
| Demo message service | 8 |
| HTTP integration | 6 |
| Intent protocol compatibility | 5 |
| Sprite offline fixture | 13 |

All six real Chromium browser commands passed on local synthetic fixtures/owned build bytes:

1. Production Vite web fixture (actual local browser UI).
2. Authenticated loopback Core.
3. Managed canvas / synthetic worker.
4. Intent layout, 1/1.
5. Pinned application evidence, 6/6 (zero skipped), 12 synthetic identity decisions with 7 matches, 5 correct abstentions and 0 false acceptance; real repository local fixture captured actual 27×27px “Focus Website preview” button.
6. Immutable workspace preview: actual synthetic subprocess generated revised HTML/CSS/JS/SVG, host published new manifest digest from r0 to r1. Chromium verified computed CTA radius **2px to 22px**, color **rgb(168, 84, 53) to rgb(23, 100, 168)**, preserved heading, local button behavior, image loaded, opaque-origin sandbox denied storage, CSP denied non-preview path, old artifact bytes unchanged, and zero external requests. The fixture used iframe sandbox and route restrictions; this is not a claim of OS sandbox qualification for arbitrary external build code.

The preview publisher and bounded WAV ingress are independently integrated into this source tree, not end-to-end connected to one another. Preview publication through live Core/Canvas and browser microphone/voice-runtime wiring remain separate work. No sponsor API or actual user microphone was used. Results are reproducible local checks; remote CI/deployment was not exercised.

## Reproduce

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck && npm run build && npm run test:all && npm run replay
# With an installed Chromium executable and the production local build:
CHROMIUM_PATH=/path/to/chromium npm run test:browser:core
CHROMIUM_PATH=/path/to/chromium npm run test:browser:managed
CHROMIUM_PATH=/path/to/sandbox-capable/chromium npm run test:browser:intent
CHROMIUM_PATH=/path/to/sandbox-capable/chromium MERLIN_WEB_DIST="$PWD/apps/web/dist" npm run test:browser:evidence
CHROMIUM_PATH=/path/to/chromium npm run test:browser:preview
# In separate local terminal:
npm run preview --workspace @merlin/web -- --port 4711 --strictPort
# From another terminal:
CHROMIUM_PATH=/path/to/chromium MERLIN_TEST_URL=http://127.0.0.1:4711/ npm run test:browser --workspace @merlin/web
```
