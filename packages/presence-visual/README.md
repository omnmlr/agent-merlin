# Merlin approved blue presence

This package renders the **exact blue character approved by the project's owner**.
It does not redraw the character with a shader, substitute a generic orb, alter
its palette, or claim that a two-dimensional illustration is a live 3D mesh.
The source art is transparent. The host controls placement and actual status.

## Artwork provenance and delivery

- `assets/merlin-approved-blue.png` is the unchanged approved original,
  1216 × 1293 RGBA, 1,315,814 bytes.
  SHA-256 `a76e4ab8e27265f780d4d65a81be1b6735bf8b96a70c0ff4301cf9cd4f5caa8c`.
- `assets/merlin-approved-blue.webp` is a lossless delivery derivative, 875,028
  bytes (33.5% smaller). It was encoded by Pillow with lossless, quality 100,
  method 6, exact transparent RGB; comparing the entire decoded RGBA byte
  arrays establishes equality, including transparent pixels.
  SHA-256 `e13216d0e29af8f77ddbbc783fed2a8d4784515faff75fffa7039c854f395863`.
- The original remains in the source repository. The built client uses just the
  lossless derivative. Vite resolves the static asset URL and hashes the
  resulting same-origin file. No external image/CDN/provider request.
  `APPROVED_ARTWORK_URL` is available for an approved still-image fallback.

The project owner approved the original artwork for Merlin. No third-party
art assets, fonts, audio, external modules, generative runtime or GPU shaders
are needed by this package.

## Host API

```ts
import { mountPresence, APPROVED_ARTWORK_URL } from '@merlin/presence-visual';

const presence = mountPresence(element, {
  layout: 'compact', // or 'hero'
  state: 'idle',
  quality: 'auto', // high / low / static also available
});
presence.setState('listening');
presence.setLevel(hostMeasuredNormalizedLevel); // only affects listening
presence.setState('working');
presence.setState('approval');
presence.setVisible(false); // preserve rendered pose; pause all work
presence.setVisible(true);  // resume/reassess when host actually allows motion
presence.dispose();
```

Supply **actual host** state; these names are appearance states, not evidence
that a model ran, heard speech, or approved anything. When listening level is
not available, leave its value at zero. The standalone demo uses explicitly
declared visual states and never connects an agent.

The interface is compatible with earlier callers. `renderer` is **canvas2d**
by design. Legacy mesh/shader counters return zero, rather than attributing
the former procedural engine to the approved artwork. The canvas preserves
the `data-merlin-presence` selector and uses `data-artwork` to report loading,
ready, or error. `metrics()` includes actual asset readiness and pinned
canonical SHA-256. A missing asset fails closed (no generated approximation).
Use the same approved asset if the host provides a static fallback.

## Motion and reduced-motion behavior

- Alpha intact, aspect ratio preserved, no hue/saturation filters. Only
  uniform translation and at most ~1.2% hover scale. The blue source design
  stays unchanged in every state.
- Slow bob plus very small eased mouse parallax; touch navigation is not
  intercepted. A handful of deterministic blue/cyan/ice pixels flow behind
  the original lower trail. State changes adjust particle intensity/speed;
  actual listening level adds a tiny local cyan accent. Approval uses a quiet
  ice-blue pause-like cadence, not the former gold/purple artwork.
- One source image decode per document. Raster once at actual backing size,
  then each frame composites one small cached bitmap over bounded particles.
  Compact low tier uses at most five particles/90k backing pixels, low hero
  at most 14/220k pixels. No external dependency or WebGL context.
- Offscreen, hidden document and `setVisible(false)` stop scheduling; reduced
  motion and explicit static quality retain a readable pose with real
  state updates. Eight consecutive >100 ms render intervals cause an adaptive
  still pose, protecting responsiveness; explicit visibility resume reassesses.
  This is an animation safeguard, not actual battery/CPU telemetry.
- Use a compact near-square 48–72px stage and at least 48px accessible host
  tap region; hero 260–360px near-square. No wrapper, border, logo, textbox
  or layout supplied by renderer.

## Reproducible local verification

```sh
npm run typecheck -w @merlin/presence-visual
npm test -w @merlin/presence-visual
CHROMIUM_PATH=/path/to/chromium npm run test:browser -w @merlin/presence-visual
# optional actual canvas-only silent recording
MERLIN_PRESENCE_RECORD=1 CHROMIUM_PATH=/path/to/chromium npm run test:browser -w @merlin/presence-visual
```

The browser suite builds the actual package/demo with Vite, serves a closed
localhost static origin, keeps Chromium sandbox enabled, checks delivered
asset SHA-256, actual animated screenshot difference, blue-spectrum readable
48px and 72px renders, reduced-motion stability and real level update,
visibility/offscreen stop, disposal, missing-asset behavior, 4× mobile CPU
throttle, and no external requests/errors. Optional recording contains no
audio track. Output belongs to ignored local test results.

Independent actual software Chromium 158 run (not a physical phone benchmark):
360px low hero ~19.90 rendered frames/s, p95 CPU submission 3.7ms; 72px low
DPR2 mobile 4× CPU throttle ~18.84 rendered frames/s, p95 CPU submission 5.1ms,
15,876 backing pixels. At true 48px 783/2304 screenshot pixels >45/255, all
visible pixels verified blue-spectrum by channel ordering, peak 249. These
are observed renderer frames and CPU submission cost, not GPU throughput
or promises about actual handset performance.
