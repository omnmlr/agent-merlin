# Managed-agent integration candidate

This local candidate assembles the turn-bound Codex transport and managed Core
HTTP routes on the MIT-licensed integrity-tested main baseline. Its provider
operations are **synthetic fixtures** unless an independently authorized live
worker is configured. The browser currently exposes observable Core activity,
not a complete managed-command UI or a live agent repair.

## Provenance

- Main baseline: 1036286ee8e604608b92b3537d3d931caec60606
- Turn-bound agent adapter: ad31167d9aa720e596628c56f7c139525fe3343e
- Managed Core routes: dc71496974db74fb93f686f7321f805d189de105

The candidate preserves the three source histories, the existing MIT LICENSE,
integrity protections and prior browser fixtures. Its npm lockfile adds the
server's dependency on the local agent-adapter workspace; no external provider
dependency or new sponsor entitlement is introduced.

## Verify locally

Use Node 24.24.0 and the committed lockfile:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm run build
npm run test:all
npm run replay
```

The evaluated combined candidate passed 97 automated tests. These include 17
Core tests and 19 agent-adapter tests, exercising actual synthetic subprocess
stdio, authenticated HTTP and WebSocket receipts, exact turn-bound operations,
stale/mismatched rejection, approval digest binding, one-writer isolation,
ambiguous admissions, persistent restart and a real local Core CLI. Live
provider-policy refusal is tested before a real process starts. The
reservation-service replay still intentionally reports the cancellation defect
(4/5 behavioral scenario groups); an evidence harness exit of zero is not a
successful repair.

Both existing Chromium E2E suites also passed against the production build:
standalone desktop/mobile canvas and authenticated visual feedback on local
Core, including forged-state rejection, delayed feedback isolation and SSE.
See [verification](verification.md) to reproduce the browser commands. The
prior main commit's [Quality gates run](https://github.com/omnmlr/agent-merlin/actions/runs/52065588723)
completed successfully; this candidate's branch does not run the workflow
automatically on push. Local execution does not establish remote CI success
for the candidate.

For the actual managed fixture HTTP/CLI entry points, exact request and
response semantics, and explicitly disabled-by-default activation, follow
the [Core managed-agent documentation](../apps/server/README.md). No real
Codex inference, model entitlement, sponsor gateway, public deployment,
production authorization, or verified agent-generated repair is claimed.
The intent compiler and alternative visual experiments are separate work.
