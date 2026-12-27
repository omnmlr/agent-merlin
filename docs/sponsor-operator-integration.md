# Sponsor operator wiring — integration checkpoint

Integrated the server-only operator wiring from `420b0d212c39969f4d93c34cdad7cfa7d79bdcdc` against main `e3ed947ba731fadb3398f735427bbd72d8e6a246`.

The operator configuration is opt-in, with fixture mode and separately configured WorkOS staging. Local configuration is validated before dispatch; provider operations, owner, project and budget are explicitly scoped. No live provider dispatch occurs by default. The README describes the operator configuration and validate-only mode.

## Verification

- Fresh dependency installation, typecheck and production build.
- 272 automated tests passed, including five sponsor operator tests; no skipped or failed tests.
- Local replay succeeded.
- Eleven actual Chromium suites passed: fixture workspace, authenticated Core, managed synthetic worker, intent, evidence, generated preview, voice, visual shell, voice UI, scoped preview client, and preview canvas.

All provider interactions in this checkpoint are controlled local fixtures. This does not establish live sponsor, payment, microphone or production deployment qualification.
