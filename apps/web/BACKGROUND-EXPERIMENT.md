# Experimental background review: Field / Drift

This branch changes only the workspace background, not the approved product direction or any agent/application workflow. It is a candidate for visual review, not the final UI.

Both variants use an actual **#000000** workspace base with a sparse, evenly spaced neutral dot grid. The canvas is inert and sits behind all working surfaces. There is no large gradient wash, colored glow, image asset, artificial status indicator, or external media provider involved.

- **Field** (default): faint local brightening and at most 1.9 CSS-pixel parallax follow a pointer. Real pointer presses and foreground actions create a short local pulse through the dots. Idle motion stays minimal.
- **Drift**: all dots remain on a precise grid; a softly wandering luminance current creates a slightly more organic, quiet idle appearance. It also responds to an actual press or action, without shifting the grid.

Desktop grid spacing is 27 CSS pixels and mobile grid spacing is 24 CSS pixels; the dot radius is 0.7 CSS pixels. Canvas density is capped at 2×. Animation uses throttled rendering, stops when the document is hidden, and becomes a motionless static grid under reduced-motion preferences. A CSS static grid remains if canvas drawing is unavailable.

## View the alternatives locally

From the repository root, after installing the locked dependencies:

```sh
npm run dev -w @merlin/web -- --port 4723 --strictPort
```

- Field: http://127.0.0.1:4723/?fixture=1&background=field
- Drift: http://127.0.0.1:4723/?fixture=1&background=drift

Switch to the empty workspace to see the uninterrupted grid, or stay on the actual Forme fixture to evaluate it around working surfaces. On desktop, move the pointer through an unobstructed part of the Field background to see the local response. No provider is called by this local fixture.

## Verified on this branch

- TypeScript and Vite production build passed.
- Node tests: 9/9 passed (3 new background math/behavior tests).
- Real Chromium 1440×900 and 390×844 QA passed for each background: computed #000, sparse dot pixel coverage below 0.9%, actual time-varying canvas, reduced-motion image remained unchanged after pointer motion/press, no horizontal overflow, no page errors, pointer-inert layer allowed actual iframe selection.
- Unaltered full browser regression passed: desktop/mobile fixture, drag/focus, sandbox, selection, revisioned edits, feedback, requirements, project state/reload and voice shell.
- Actual desktop/mobile screenshots captured in empty and active fixture workspaces. In a blank 270×170 desktop crop, Field measured 99.48% exact black pixels and Drift 99.22%.
- Two browser-frame motion previews encoded without audio: 1440×900, 26 frames each, 3.25 seconds; no music or fabricated animation. The frame sequence was captured from the actual app. CPU/battery impact has not been benchmarked, only bounded by renderer design.

To reproduce browser evidence with a working Chromium available:

```sh
CHROMIUM_PATH=/path/to/chromium MERLIN_TEST_URL=http://127.0.0.1:4723/ MERLIN_SCREENSHOTS=test-results/background node apps/web/tests/background-browser.mjs
# Add MERLIN_CAPTURE_FRAMES=1 for motion-review PNG sequences.
```

The review assets are not committed to the public source repo. No live agent, model, connector, or deployment is claimed by this visual experiment.
