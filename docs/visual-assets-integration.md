# Shared Merlin visual assets checkpoint

The original presence renderer at `7c0c675327f0425df9cf415752a67a37ee0af63f` and original identity assets at `e50aa1bd3372f3a02a5a5caf119e49bb222bd1f7` are integrated against `266302cfc233fdcfddb3c994b7961850448590a3`. Runtime sources and assets remain unchanged; registration in the root workspace lock and CI gates is the release integration.

- Fresh lock install; renderer strict typecheck and all three geometry/state tests pass.
- Actual sandboxed Chromium renderer exercised WebGL2, state colors, animated frames, compact/mobile, reduced motion, Canvas fallback after context loss, visibility and disposal. No browser error or external request.
- Actual rendered brand SVG variants verified at desktop and mobile sizes, 44px control targets, visible keyboard focus, distinct 16px glyphs and no external request. Shared license notices are retained.
- Independently inspected the actual compact and hero wizard render. This checkpoint establishes the reusable renderer and identity, not final application/landing integration. Those remain independently scoped work.

Local software Chromium frame rate is diagnostic, not a guarantee of performance on user hardware.
