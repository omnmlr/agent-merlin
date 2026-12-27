# Merlin's Familiar · original procedural presence

An original small, magical 3D wizard character for the Merlin workspace. The latest design supersedes the earlier Lumen filament study (kept in Git history). A bent velvet wizard hat, sculpted brim, pearl gemstone, subtle cape and translucent luminous crystal torso form a recognizable toy silhouette. Actual signed-distance raymarching creates 3D surface normals and lighting, plus refracted internal volume samples for moving chromatic caustics. Two restrained pearly eyes, a tiny floating star and a handful of bounded sparks provide personality. No stock emoji, model, static raster, external runtime dependency, remote shader or generic sphere-only gradient.

## Host API

Mount inside an explicit-sized host container. Compact 78–88×66–76px recommended for the workspace, with useful 40/64px variants; choose `hero` for an explicitly expanded 140–360px figure. The canvas is transparent, inert, aria-hidden, fills its container and does not attach click handlers. The host owns the accessible status label and whether tapping reveals input; this package creates **no composer, permanent input, fake agent activity or microphone access**.

```ts
import { mountPresence } from '@merlin/presence-visual';

const presence = mountPresence(container, {layout:'compact', state:'idle', quality:'auto'});
// Only supply real locally observed or authoritative Core state.
presence.setState('working');
presence.setState('listening');
presence.setLevel(measuredNormalizedInputLevel); // optional actual 0..1 only
presence.setState('approval');
presence.setVisible(false); // hidden panel
presence.setVisible(true);
const observed = presence.metrics(); // renderer measurements, not model telemetry
presence.dispose();
```

The four host states are idle (soft lavender), listening (cyan; actual optional level), working (vivid refractive chromatic caustics), and approval (restrained warm gold). Smooth transitions are purely visual, and leaving a state clears any previous listening level. No simulated agent or scheduled/automatic recording. By default the host/system reduced-motion preference is respected: static rendering, no RAF, state and actual level still update. `quality:'static'` explicitly opts out of continuous motion. `backend:'canvas2d'` selects a deliberate cheaper original vector/gradient fallback (different from the real GL render) and WebGL loss automatically switches to that fallback. `dispose()` releases observers, animation, native program and context.

Runtime has zero third-party dependencies. A native WebGL2 full-screen triangle uses one draw call, fixed ray/interior sample budgets, actual analytic 3D SDF shape/materials, conservative backing pixel limits and no loaded assets. Compact auto chooses low quality: cap 30fps during real working/listening, 24fps idle/approval, DPR ≤1.75, ≤90k backing pixels. Hero budgets ≤420k high/220k low backing pixels. Renderer pauses when hidden, offscreen or zero-sized. Hardware performance varies; no universal mobile or GPU speed claims.

## Run actual standalone demonstration

Package-local verification (does not mutate another package or root lock):

```sh
cd packages/presence-visual
npm install --workspaces=false --package-lock=false --ignore-scripts
npm run typecheck --workspaces=false
npm test --workspaces=false
CHROMIUM_PATH=/path/to/sandbox-capable/chromium npm run test:browser --workspaces=false
# Optional browser-only video: actual canvas capture, no audio or provider
CHROMIUM_PATH=/path/to/chromium MERLIN_PRESENCE_RECORD=1 npm run test:browser --workspaces=false
npm run demo --workspaces=false
```

After workspace integration use the normal locked root install and run package scripts with `--workspace @merlin/presence-visual`. The root integration owner must refresh the root lock for the new workspace. The visual demo labels explicitly declared demo states; no model connection. Optional screenshot output `MERLIN_PRESENCE_SCREENSHOTS`; generated output is ignored from source.

## Verified local render

2026-12-27, Node 24.24.0, actual sandbox-enabled Chromium 158.0.8127.0 (software rendering on available cloud environment). Strict typecheck and **3/3** unit checks passed. Actual full local browser suite passed: WebGL2 qualification, animated frames, visible 40px mark, distinct four states, responsive mobile, static reduced-motion, listening level changes on a static frame, explicit CPU fallback, actual WebGL context loss recovery to Canvas2D, visibility pause, cleanup, **zero external requests/browser errors**.

| Isolated actual test | Observed |
|---|---|
| Compact 88×76 CSS px, DPR 1.75 | 154×133 (20,482 backing pixels), **29.82 rendered frames/second** over ~2 seconds, one draw, 40 ray steps / 5 interior samples max |
| Hero 360×360 CSS px (DPR 1) | **32.95 rendered frames/second** over ~1.8 seconds, one draw, 64 ray steps / 9 interior samples max |
| 40×40 CSS px visual check | 507/1,600 screenshot pixels brighter than 45/255 in at least one channel, peak 238/255; tiny hat/crystal visually inspected |
| CPU frame submission p95, isolated compact/hero | 0.2 ms / 0.2 ms; **not GPU execution or device battery measurement** |

Measurements are small local samples, not claims about phone battery, all browsers or native GPU throughput. The final browser test generated actual idle/listening/working/approval screenshots, handset-scale captures, CPU fallback image, and a real **silent** canvas-stream motion recording of the declared states. These are rendered artifacts from the implemented code, not illustrations or generative video.

Design/reference research (non-copying) in [ART-DIRECTION.md](ART-DIRECTION.md). No third-party code/assets incorporated.
