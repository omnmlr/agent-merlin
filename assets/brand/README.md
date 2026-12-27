# Merlin identity — Conjuring Loop

A gentle magical signature for the independent living Merlin presence. It is a
single original asymmetric curl enclosing a small **seed**; a slight leftward
weight, open counter and tapered return make it different from a symmetric
spark, star, generic initial or literal wizard drawing. It should be quiet
beside the tiny expressive wizard/entity, never an additional large character
or a permanent glowing ornament. The compact optical master is simplified and
slightly heavier so it remains legible in a 16 px favicon or control.

## Files and use

- `sigil.svg`, `sigil-mono.svg` and `sigil-ink.svg`: standalone 64-square logo
  masters (ice + one lilac seed, monochrome ice, monochrome ink). `sigil-micro.svg`
  is the standalone one-color micro master for 16–23px. Use the default static
  mark in a header or loading affordance; the colorful wizard/presence owns the
  live character and rainbow state, not the logo. Do not add gradients or glow
  filters to everyday controls.
- `wordmark.svg`, `wordmark-ink.svg`: actual optically spaced outline paths,
  no required font loading. The independently tailored tittle echoes the seed.
  Keep >=18 px optical letter height; allow clear space of roughly one quarter
  of the sigil's height. `lockup.svg`, `lockup-ink.svg` combine the two. Do not
  stretch or substitute a generic star or the raw typeface for the wordmark.
- `symbols.svg`: exact same geometry exposed as same-origin reusable SVG
  symbols: `merlin-sigil`, `merlin-sigil-micro`, `merlin-wordmark`, `merlin-lockup`,
  `voice`, `selection`, `activity`, `approvals`, `expand`, `collapse`, `project`,
  `history`, `send`. `icons/*.svg` are individually accessible, editable 24px
  arc/line masters. `manifest.json` lists names and meanings.
- `tokens.css`: optional brand palette, font names and accessible button sizing.
  No remote font loads, runtime dependencies, scripts or provider requests.
- `preview.html`: actual local rendered vector reference and size/contrast
  comparisons, not a product mockup, live workspace or final styling decision.

A consumer can copy `symbols.svg` to its own static public folder (e.g.
`public/brand/symbols.svg`) and use the same-origin path:

```html
<button type="button" aria-label="Voice input" class="merlin-brand-icon-button">
  <svg class="merlin-brand-icon" viewBox="0 0 24 24" aria-hidden="true">
    <use href="/brand/symbols.svg#voice" />
  </svg>
</button>
```

For full lockup, use the static `<img src="/brand/lockup.svg" alt="Merlin">` or
`<svg viewBox="0 0 234 76" role="img" aria-label="Merlin"><use
href="/brand/symbols.svg#merlin-lockup"/></svg>`. SVG symbols inherit
`currentColor`; `merlin-sigil`/`merlin-lockup` support an optional local CSS
`--merlin-mark-seed` (defaults to currentColor). If the theme is light, use the
ink standalone files or the symbol with dark `color`. External SVG symbol
resolution must stay same-origin; do not load an arbitrary remote asset URL.
Icons in a labeled button are decorative, `aria-hidden`, with descriptive
button titles and a visible focus ring. Icon-only touch controls need 44px
interactive targets. State should be conveyed by text or shape, not color only.

### Map to workspace semantics

| Symbol | Action / use |
| --- | --- |
| `voice` | Microphone input, explicitly labeled record/review controls |
| `selection` | Select a surface, exact contextual selection |
| `activity` | Observable activity feed, not private chain of thought |
| `approvals` | Pending review/approval drawer, not a claim of approval |
| `expand` | Expand/focus surface |
| `collapse` | Exit focus/contract surface |
| `project` | Workspace/project menu |
| `history` | Observed version/activity history, not destructive undo |
| `send` | Submit an explicit direction |

Keep existing behavior and aria labels; replace only the corresponding visual
geometry, not every reused arrow/check/grid icon with a semantically different
symbol. Connect, delete, stop, retry, settings and other unlisted commands
retain their existing semantics. Use a 20 or 24px visual glyph at normal size;
16px is a compact icon size, not a hit target. Strokes use 1.7 units/24, rounded
caps, restrained negative shapes and one small node only where meaningful.

## Typography

Instrument Serif is a high-contrast display family: use it for larger editorial
headlines and the occasional presence phrase, not dense interaction labels.
Instrument Sans is the operational voice: 13–15px at weight 400–500 for small
labels and readable controls, 500–600 for emphasis, sentence case. No
letterspaced all-caps body text or overly fine weight on functional controls.
Use the self-hosted licensed copies from the landing/workspace build, not
external font/CDN requests. The outline wordmark works without either font.
See [provenance and font notices](NOTICES.md).

## Reproduce the vector reference offline

With the repository's existing Playwright dependency installed and a local
Chromium available:

```sh
CHROMIUM_PATH=/path/to/chromium node assets/brand/verify.mjs
```

Optionally provide a directory with local official `InstrumentSerif-Regular.ttf`
and `InstrumentSans-Variable.ttf` through `MERLIN_BRAND_FONT_DIR`; otherwise the
reference uses the documented system fallbacks. Set `MERLIN_BRAND_SCREENSHOT`
to an absolute output PNG path to save the actual rendered reference. The
verification script serves only this asset directory and optional explicit
font filenames on ephemeral localhost, blocks all non-loopback browser
requests, checks the real symbols, all nine accessible commands, desktop/mobile
sizing, and the logo contrast at actual compact pixel sizes. It does not start
Core, model inference, the actual wizard, or a public deployment.
