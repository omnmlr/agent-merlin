# Aurora workspace integration

Integrated final web-only Aurora source checkpoint `3959d7cf5c7fb4440e4e1500a67ec2b37947f889` against `64d8058cd74f405356c61d6fa9c238440bfa8d45`, with exact shared original Familiar renderer and brand already on main. All web code, test files, fonts, assets and license files match the lane; only the outdated visual-system README text, root dependency lock and CI subpath gate are adjusted here.

- Fresh locked install, strict workspace typecheck, full build, workspace/integration/Sprite tests: **329/329 passed, none skipped or failed**, plus the expected local replay baseline result.
- Actual Chromium checks: interactive desktop/mobile fixture; authenticated Core; managed synthetic worker; intent/evidence; immutable preview; synthetic voice/explicit private voice review; gesture-responsive Aurora visual; protected preview client/Canvas; public fixture subpath and registered owner intent-evidence.
- Public build forces its explicitly labeled no-agent local fixture on both /workspace/ and /workspace/?fixture=1. Browser verified zero external, Core, or provider requests and no token input. Verified the distributed font license JSON decodes to identical original OFL text.
- Independent visual assessment checked real GPU renderer, touch/brush fade and responsive clean composer, retained unsent draft, keyboard-only focus indicator and reduced-motion fallback. Low-tier mobile software emulation showed usable touch controls, not physical device performance qualification.

A local fixture and its recorded browser demonstrations are not live agent inference, production streaming voice, or a qualified Fly deployment.
