# Sponsor host integration candidate

The exact source assembly [ecc0f38](https://github.com/omnmlr/agent-merlin/commit/ecc0f3886e1a1394beec739ee4de7780f7aa341a)
merges the frozen [sponsor host 6a04eb4](https://github.com/omnmlr/agent-merlin/commit/6a04eb46ca44f64bbb9594e0bb4e9f4398fdfd64)
onto [approved main 706f2a8](https://github.com/omnmlr/agent-merlin/commit/706f2a860986906263b70899ef5bca7590a47562).
The Git tree hash of the locally tested source assembly exactly matched
`df3d25bb6078219e270e2301985bd560ac1c379d` on the remote candidate.
All approved web, protocol, intent, adapter, WorkOS, Sprite and existing
integration package changes remain intact; no UI or visual styling changed.
The root npm lockfile was regenerated; its only change adds the existing
workspace dependency `@merlin/integrations: 0.0.1` to `@merlin/server`.

## Functional local scope

The Core's optional owner-only sponsor host invokes the real integration
package through explicitly configured scoped transports. It is **disabled
by default**. The local tests use the real loopback HTTP service, a durable
SQLite database and finite inert synthetic provider transports, not actual
provider login, real recordings, billing or live requests.

- Box: explicit owner approval of the exact canonical current surface
  digest, bounded archive and readback, immutable pin, verified retrieval,
  rejection of stale or tampered content, and uncertain-write replay fences.
- Pinecone: canonical approved requirement revision and explicit memory
  grant, durable export/index fence, bounded search, and filtering of stale,
  revoked or invalid provider hits.
- Deepgram: server-registered measured WAV input, exact self-consent,
  word-timed private transcript and approved private speech output.
  Missing/expired/mismatched or revoked consent does not deliver content.
- Cross-cutting: current effective owner role, tenant binding, explicit host
  policy, minimal provider visibility, private receipts, request and
  resource revision idempotency, durable logical usage budgets across
  restart and no automatic duplicate POST after an uncertain outcome.

See [the Core sponsor host routes](../apps/server/README.md#sponsor-host-authority-box-pinecone-deepgram)
for current operator configuration, exact HTTP contracts and state semantics.
The host does not let browser users configure gateways, account credentials,
folders, indexes, models, budgets or policies.

## Local validation

Node 24.24.0; the same source assembly and lockfile as the candidate:

- `npm ci --ignore-scripts --no-audit --no-fund`, `npm run typecheck`,
  and `npm run build` succeeded.
- `npm run test:all`: **226/226** checks passed, zero skipped or failed.

| Gate | Passed |
| --- | ---: |
| Core | 46 (including 10 new sponsor host HTTP tests) |
| Web | 13 |
| Agent adapters | 19 |
| Sponsor integrations package | 37 |
| Intent compiler | 62 |
| Shared protocol | 17 |
| Message fixture | 8 |
| Root integration | 6 |
| Intent compatibility | 5 |
| Offline Sprite guards | 13 |
| **Total** | **226** |

- `npm run replay` exited zero with 10 committed events and
  `harnessVerified: true`. The synthetic reservation behavior intentionally
  remains at **4/5** regression groups: cancellation still leaves an active
  reservation. This is a verification-harness success, not an agent repair
  or provider connection claim.

All four existing **actual Chromium** suites passed on the integrated source:

1. Standalone desktop/mobile canvas: movable/focusable surfaces, isolated
   preview, exact selected object, fixture styling and requirement actions,
   reload, responsive sizing and local voice shell.
2. Authenticated Core browser: actual same-origin HTTP/SSE, committed
   revision and feedback isolation, noncanonical event rejection, requirement
   and intentional regression evidence, reconnect and no bearer leakage.
3. Managed synthetic subprocess: original canonical selected instruction,
   exact turn controls, stale-turn and stale-selection rejection before RPC,
   restart/reattach, private approval context across independent authenticated
   reload, duplicate admission and revoked-authorization guards; mobile and
   cursor continuity.
4. Intent compiler: held-out grid layout using actual Chromium measurements
   for the change and protected regions.

Reproduce with the commands in [verification](verification.md). All browsers
used loopback or offline fixtures; no provider session or external service
was exercised.

## Outstanding external qualification

This source integration does not establish live Box, Pinecone, Deepgram,
WorkOS, Fly, or model connectivity. Provider connectivity, credentials,
account/team scope, approved native connector bindings, dedicated
folders/indexes, actual consent and recording ingress, browser consent
UX, provider-specific quotas and expenditure policy, staging authentication
qualification, migration backup and verified live provider operations
remain separate gates. Logical counters are not currency prices; a configured
live mode or provider flag is not evidence of a successful provider call.

No live external API request, sign-in, credential access, model inference,
publication, deployment, payment or expenditure was performed in this
integration. The candidate branch is for independent review before main
changes.
