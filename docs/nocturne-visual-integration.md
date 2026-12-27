# Nocturne visual integration checkpoint

2026-12-27. Exact accepted base `40e513e6dec3e0555039a36e2142da40cfb93e05`, frozen authored visual lane `f514b4c8367f487c791d2cc76015e287384dcb06`. The entire `apps/web` tree matches the frozen lane; all other prior runtime/Core/integration work is preserved. Root QA adds `test:browser:visual` and its local CI step. Existing lockfile remains unchanged. No further visual edits or deployment.

## Local verification

- Node 24.24.0, Chromium 158.0.8127.0; clean offline locked install (42 packages).
- Strict workspace typecheck, production build, root `test:all`: **257/257 passed, zero skipped** (251 prior + 6 background/presence tests; Web 19/19).
- Replay harness verified its ten committed fixture events. Its deliberately demonstrated service mismatch remains a mismatch, not a fabricated repair.
- All eight actual Chromium suites passed: production web fixture; authenticated loopback Core; managed canvas and synthetic worker; intent layout 1/1; pinned application evidence 6/6 with no skips; immutable preview; fake-device voice; new Nocturne visual/interaction.
- New visual suite passed true black Field, pointer-responsive dots, reduced-motion static canvas and inert orb; actual scoped synthetic worker, approval state and contextual review; desktop focal canvas and contextual mobile sheet with no overflow or browser errors.
- Pinned application evidence on the new real production web build measured the actual `Focus Website preview` button **28×28 CSS px** at 1280×800; synthetic identity matrix unchanged (7 correct matches, 5 correct abstentions, zero false acceptance, 12 cases). This is local fixture UI, not live Core.
- `git diff --check` and exact frozen web tree comparison passed.

## Visual inspection

Five freshly captured actual UI screenshots were visually compared with the authored final review: idle Field and silver-blue presence; desktop selected preview with separate inspector; managed approval waiting; exact approval review; and 390×844 mobile sheet. The integrated render preserved all five compositions: primary workspace remains unobscured on desktop, mobile context and composer stay within viewport, pending approval is prioritized and fixture/no-inference labels remain visible. No integration-specific visual regression was observed.

As an additional descriptive check (not a formal golden-image gate), comparison with the separately generated authored review frames found 0.0091–0.2216% of pixels had a maximum channel difference exceeding 8/255, consistent with changing ambient animation and synthetic session identifiers. Screenshot images were not altered or committed.

## Reproduce

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck && npm run build && npm run test:all && npm run replay
CHROMIUM_PATH=/path/to/chromium MERLIN_SCREENSHOTS=/tmp/nocturne-local npm run test:browser:visual
```

Previous seven browser commands are documented in [voice-runtime integration](voice-runtime-integration.md) and [preview/voice ingress integration](preview-voice-ingress-integration.md). All tests used owned local fixtures/production build bytes; no real microphone, live model, sponsor provider, public deployment, or paid service. Remote CI was configured but not executed as part of this local integration. Final design approval remains with the user; voice-runtime/preview-host wiring are separate lanes.
