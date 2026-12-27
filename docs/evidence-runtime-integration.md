# Evidence runtime integration checkpoint

Source parent: `310818f308e455f2e82afc4103e6e30ae97d0daf` (sponsor host integration).
Evidence package: `e717550500b9c43967d583af0d1e7fe1a1a6d894`.

The source files in `packages/evidence-runtime/` are the author's exact checkpoint. The root lockfile was regenerated with npm 11.21.3 under Node 24.24.0, and CI now runs the package's actual Chromium suite with the built Merlin web application.

Local qualification:
- Clean locked installation with lifecycle scripts disabled; strict workspace typecheck and production build.
- 228/228 automated tests, including the evidence package's two unit tests; no skips or failures.
- Six tests with actual local Chromium, no skips. The synthetic identity benchmark records 12 decisions: seven matches, five abstentions, zero false acceptance in this bounded set. The existing, unmodified Merlin web build was observed in explicit fixture mode at 1280 × 800.
- Existing standalone, authenticated Core, managed canvas and intent-layout browser suites are part of the root quality gate.
- The intentional defective reservation replay remains a failing behavioral case; replay exit zero means the evidence harness ran, not that the application was repaired.

This is an offline development checkpoint. The host must independently authenticate the owner, register exact build bytes and revision, store the original observed anchors/approved intent, and provide an isolated run. The package is not wired to the production Core or the live intelligence engine, and no real provider requests, deployment, payment or credentials were used. Production untrusted builds still require infrastructure isolation and explicit qualification. No general browser task success rate is implied by the small synthetic benchmark.
