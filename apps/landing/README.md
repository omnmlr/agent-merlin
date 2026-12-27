# Merlin / public landing

An independent, responsive static site. It introduces the work-in-progress open-source project without impersonating a live workspace. The hero is original animated mathematical artwork and a small floating wizard, not a screenshot or proof of an agent. A separate, replaceable `#merlin-presence` slot can host the eventual shared presence renderer.

## Run locally

From the workspace root, with the root npm lockfile updated for this new workspace:

```sh
npm ci
npm run dev -w @merlin/landing
npm test -w @merlin/landing
npm run build -w @merlin/landing
npx playwright install chromium
npm run test:browser -w @merlin/landing
```

The browser test serves the built files on loopback and uses actual Chromium to check four viewport/motion modes (1440×900, 390×844, 320×700, 1280×800), browser errors, overflow, font loading, actual fixture image decoding, keyboard/pointer comparison, motion pause and reduced-motion behavior, no-JS fallback, and no external or failed resource requests. Use optional `CHROMIUM_PATH` for an authorized existing Chromium executable and `MERLIN_LANDING_SCREENSHOTS` to choose a scratch output directory. No provider credentials, service calls, inference, or deployment are required.

## Asset provenance

- All HTML, CSS, SVG sigil, static fallback, wizard illustration and procedural ribbon geometry are original to this landing page.
- Instrument Serif and Instrument Sans are SIL Open Font License 1.1 fonts. Original font files and complete notices are locally hosted from the official [Google Fonts repository](https://github.com/google/fonts/tree/main/ofl). Upstream font projects: [Instrument Serif](https://github.com/Instrument/instrument-serif), [Instrument Sans](https://github.com/Instrument/instrument-sans). The accompanying notices retain the copyright and license. The unit test pins exact SHA-256 values.
- The two actual Chromium captures are from the local managed-preview synthetic fixture documented in [Core's README](../server/README.md#exact-managed-workspace-preview-synthetic-fixture). Their r0/r1 rendered website artifact appears in a comparison crop; the original screenshot bytes are retained unchanged and identified by hashes in the unit test. The visible crop does not show the superseded workspace shell. No customer data or live model run was involved.
- Visual research: [Bruno Simon's portfolio repository](https://github.com/brunosimon/folio-2025), [Three.js](https://github.com/mrdoob/three.js), and [canvas-sketch](https://github.com/mattdesl/canvas-sketch) illustrate immersion and realtime rendering. No code, textures, models, imagery, or other assets from these references have been copied into this page.

## Delivery boundaries

The built `dist/` directory consists of static assets. Host it at the intended domain root only after the owner approves the actual design and hosting setup. There is no signup, public demo endpoint, provider availability assertion, paid font, remote CDN, tracking, audio, or fabricated activity widget. The real workspace and provider integrations have their own qualification process. Motion is decorative, pausable, and suppressed for reduced-motion users.
