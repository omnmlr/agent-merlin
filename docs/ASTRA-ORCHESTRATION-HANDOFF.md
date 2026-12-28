# Astra 6.3 · Persistent orchestration handoff

Branch `astra/6.3-persistent-orchestration`. No merge, deployment or live inference. Read the [decision and verification plan](../packages/intelligence/ORCHESTRATION-ADR.md) first.

## Checkpoints

- Fetched `mira/integrated-festive-qualification` at `9a7bc53bc03a74bd0c3de0d191cd645fd2b1fd07`, verified tree `cb2a88b05b6925995c21073710df6c1576be69d5`. The original checkout was a different revision. Created this branch directly from the requested commit.
- Architecture checkpoint records the pre-implementation audit. Installation used the unchanged lockfile and `npm ci --ignore-scripts --no-audit --no-fund --prefer-offline`. The reported 433-test qualification belongs to the input candidate.

## Resume safely

Fetch this branch and inspect `git log --oneline 9a7bc53..HEAD`. Use a clean checkout and the locked install above. Node 24.22.3, npm 11.19.1 on Debian 13 x86_64 here. Run `npm run typecheck`, `npm run build`, `npm run test:all` and the [browser qualification commands](verification.md) with sandboxing intact. The strict owner-design executable check remains mandatory.

Next work at this checkpoint includes scheduler fencing and limits, scoped admission and recovery, a disabled-by-default operator host, artifact and evidence joins, process/browser scenario and qualification. Preserve the Core database, private Intelligence journal and adapter session store together. Never replay an ambiguous mutation or clear a managed worker lock on a timer.

**NOT RUN** — actual provider, connector, microphone, sponsor, hosted auth, Sprite, deployment and paid inference. No credentials required for the local synthetic tests.

### Scheduler grant checkpoint

Architecture and baseline commit `6d1998d753d3b220869c05b3e1d9c0b63c7c3351`. Root typecheck passed on the baseline. The initial command sandbox blocked the Chromium run. Repeating `CHROMIUM_PATH=/usr/lib/chromium/chromium npm run test:browser:intent` on the Cloud host passed 1/1 using Chromium 156.0.8078.79 with its sandbox enabled.

The opt-in Intelligence scheduling policy now uses a private local SQLite lease, generation-fenced commands, atomic reservations, nonrenewing deadlines, bounded task/turn/input/usage/readback budgets, shared resource exclusion and bounded parallel turns. Existing users without this option keep their original journal contract. `npm run build --workspace @merlin/intelligence` and `npm test --workspace @merlin/intelligence` passed, 74 tests including 8 new scheduler cases, no skips. Host-side fence validation, active event driving and evidence integration are still outstanding at this checkpoint.

### Managed transport checkpoint

Scheduler commit `70dfb81cb48058a892ce2f0504dcdb89a919a933`. The adapter now fences exact predecessors, checks dispatch authorization inside its serializer, preserves pending cancellation across reconnect, filters reordered activity, bounds queued notifications and emits monotonic thread usage. See [adapter extensions](../packages/agent-adapters/README.md#bounded-host-extensions). The first adapter run under simultaneous compilation passed 24/25. Its existing 200 ms lost-response case timed out in subprocess setup. Unchanged isolated rerun `npm test --workspace @agent-merlin/agent-adapters` passed 25/25. `node --experimental-strip-types --test apps/server/test/managed-agents.test.ts` passed 22/22. Both workspace builds passed. No live provider call.

### Scoped orders and output projection checkpoint

Transport commit `28659c9b9112b91c728997b0e9088e073c2b193f`. Added server-internal managed orders, exact local follow-ups, scoped steering, interruption, replacement, acceptance and evidence facts to the existing Intelligence engine. A task accepted by its owner is distinct from a verified dependency. The active proof is invalidated when the pin advances or access is lost. `npm run build --workspace @merlin/intelligence` and `npm test --workspace @merlin/intelligence` passed 81/81, no skips. Seven order tests use the package Lab. These contracts still need a trusted Core host and real browser qualification.

### Event coordinator checkpoint

Orders commit `9d86c627c19e8cdeaf86d91c58456ac6f65615ed`. `Coordinator` serializes admissions, coalesces committed Core wakeups, wakes at the grant deadline and performs bounded startup readback. The same Intelligence transaction stores ordered, redacted task changes. `changes(after, limit)` uses its own cursor, each row also records its observed Core cursor. `status()` reports bounded tasks, decisions, provenance, missing proof and budget. Workspace build and test passed 85/85, no skips, including ordered replay after 1,000 duplicate events and exactly one recovery lookup. The host must still enforce `current(command)` at the adapter, own authentication, and supply canonical Core joins.

### Core admission and recovery checkpoint

Coordinator commit `8b17f01bb848c15f49af5fe34c4ad6496eefad33`. Added the trusted in-process port, an immutable grant ID and per-admission digest join to Core. Enrolling a **new** dedicated project binds a private journal to its owner, mode, generation and deadline and opts the database into writer schema 10. A different journal cannot adopt it. Before first enrollment back up all stores together. Do not downgrade an enrolled database. The ordinary Core schema version remains 9. Missing or corrupted readback and a lost thread/start response stay uncertain. No legacy prompt dispatch on an enrolled project. The new runtime is still internal at this checkpoint.

`node_modules/.bin/tsc -p` passed for the server, adapter and Intelligence tsconfigs. `node --experimental-strip-types --test --test-concurrency=1 apps/server/test/coordinator-port.test.ts apps/server/test/managed-agents.test.ts` passed 27/27. `npm test --workspace @agent-merlin/agent-adapters` passed 25/25. No skips. Two synthetic processes, one interrupted turn, a disconnected active turn resumed once, lost/corrupt receipts and an ambiguous thread creation exercised real stdio and temporary SQLite files. No hosted or model call. Next steps include a closed owner API, operator configuration, artifact and evidence projection and full browser qualification.

### Scoped owner HTTP checkpoint

Core admission commit `17196b6f64d152dc95bc5e4c846ee185d8a218c1`. Added the [v1 owner API](../packages/intelligence/ORCHESTRATION-API.md), isolated worker registration and opt-in Core startup. Two processes run through the same authenticated HTTP server. Disconnecting SSE does not stop work. Goal replacement preserves unrelated turns. An outsider receives the existing project-concealing 404. The first HTTP assertion incorrectly expected 403 and was corrected. Server `tsc` passed. The three local suites (coordinator-port, managed-agents, orchestration-http) passed 31/31 before a further simultaneous-delivery case was added. Final HTTP suite passed 5/5 with that case, no skips. The status feed still needs the canonical publication and independent verifier joins. The opt-in live connector path has not run.

### Immutable output checkpoint

Owner API commit `fc9b0402be9c6be212299dbe3fde366a75de7dcc`. The scheduler now joins only retained, event-attributed artifacts to their original admitted tasks. Existing preview and intent hosts remain the authorities. Enrolled publication also requires a pending completed task and an exact approved HTML digest. The discard order releases a failed output. Revocation denies serving even with a current ticket. The [API notes](../packages/intelligence/ORCHESTRATION-API.md) include the integration sequence.

Server typecheck and Intelligence build passed. A restricted command sandbox run reported failed test files for Core and fixture-receipt-core, both socket suites. Repeating the unchanged `npm test --workspace @merlin/intelligence` on the Cloud host passed 85/85. `node --experimental-strip-types --test --test-concurrency=1 apps/server/test/orchestration-*.test.ts apps/server/test/coordinator-port.test.ts` passed 13/13. No skips. Measured end-to-end correction and live operator qualification contract remain to be tested.

### Grounded input and protected plans

Publication commit `64118058da51ab073e2c5faa5dd685f8a9066083`. Added a narrow size-grammar alias in the existing intent compiler for “this should be wider”. Existing ambiguity resolution, checks and plan hashing still apply. An enrolled capture now requires a registered object. The new Ink target validates its point against the claimed stable ID. Final corrections require the exact measured selection. Registered captures share an evidence setup identity and include the active approved plan set. Later candidates cannot be accepted around a missing or failing prior check. `npm test --workspace @merlin/intent` passed 63/63, `node --experimental-strip-types --test packages/intelligence/test/orders.test.mjs` passed 7/7, server typecheck passed. No skips. Browser integration is the next independent proof.

### Browser and process proof

Grounded input commit `b4488ed6c666dd3402ac645741fd66903a601528`. The [full local scenario](../apps/server/test/orchestration.browser.ts) passed 1/1 without skips on sandbox-enabled Chromium 156.0.8078.79 via `CHROMIUM_PATH=/usr/lib/chromium/chromium node --experimental-strip-types --test apps/server/test/orchestration.browser.ts` after evidence-runtime build and server typecheck. Repeat with the [workspace command](../packages/intelligence/ORCHESTRATION-API.md#ground-a-correction-in-an-existing-ink-target).

| Pin | Served HTML SHA-256 (904 bytes each) | Button, adjacent panel | Observation |
| --- | --- | --- | --- |
| 0 | `b36c4d7447319640fa809c87beb82adf5684cab93dcdeafa462e32b78372c454` | 148 × 44, 212 | Same bytes before and after restart |
| 1 | `a059c0c53714cbf6284978832e7dfe1c60b48b4206c5a32b289f44a8e281ae79` | 164 × 44, 212 | Approved correction independently passed |
| 2 | `fc36c0f90cd5bca1e29af0ae30d6ae9adae52c1622d0e2e6df9986997975af32` | 164 × 52, 212 | Height failed, previous eligibility invalidated, dependent audit blocked |

Two synthetic stdio children, real loopback HTTP, SSE, ticketed navigation, measured click, offline independent browser replay and SQLite restart. The controlled worker applies the approved width to the prior file. The regression changes a disposable source file. The test loses the submit receipt after Core commits, interrupts the separate inspector, restarts, reads the receipt back and explicitly resumes one exact studio thread. Trace totals were three studio starts, one studio resume, one inspector start and one inspector interrupt. No live inference or real voice transport.

### Native operator boundary

Browser scenario commit `f0058cabcfac316f935509d0848a0deaf3e9511c`. Added [the dry run, typed native host and Sprite runbook](../packages/intelligence/NATIVE-OPERATOR.md). `npm run agent:preflight --workspace @merlin/server` returned unavailable, disabled, inference NOT RUN. Server typecheck and `node --experimental-strip-types --test apps/server/test/native-host.test.ts` passed 5/5 with disposable files and loopback only. Policy denied before the inert sentinel could execute. No provider binary, actual entitlement, credentials, spending or deployment. Next qualification includes the full repository suites and review of additional recovery boundaries.

### Scheduling pressure

Native host commit `53ecc86224d73dbd9ed0a48a4b752e60e5741902`. Root typecheck and build passed on the first complete implementation. Follow-up review found that oversized or denied orders could delay eligible independent work and that unchanged reads created excessive journal entries. Candidate selection now checks bytes before opening a session and continues across blocked workers. Polling still revalidates state and deadlines. The first focused regression run exposed a changed budget diagnostic under uncertainty. Restored the original turn budget result and passed all 10 scheduler and 5 coordinator cases. Repository-wide tests are in progress.

### Process crash qualification

Scheduling pressure commit `c43634f937186ed4b1f7c258c560ad0d7fad1bb5`. The first root `npm run test:all` passed 480/480 with no skips (before the following three new cases). The [independent recovery suite](../apps/server/test/orchestration-recovery.test.ts) stops a disposable Core writer after the Intelligence reservation, after an accepted RPC before the receipt commit, and immediately after Core commits. A new process checks both SQLite prefixes, four generations, actual RPC trace counts and the original exclusive adapter lock. Only the committed result resolves, once. Both unknown outcomes stop at the configured three readbacks with no retransmission. A resume request cannot clear the previous writer's lock. For an unclean exit, stop the old writer and provider, inspect the isolated state under operator supervision and follow the [recovery runbook](../packages/intelligence/NATIVE-OPERATOR.md) before any reattachment.

Server typecheck passed. The restricted command sandbox reported a test-file failure without case diagnostics. Both direct execution and `node --experimental-strip-types --test apps/server/test/orchestration-recovery.test.ts` on the Cloud host passed 3/3, no skips. No model, provider account or network service used by this suite.

### Approval and browser qualification

Crash tests commit `50cf949751d2765305ec944cd925ff8f13dc2e01`. Added a second grant check inside the existing approval callback. A stale digest, changed task, revoked grant or unsupported permission amendment cannot authorize an affirmative response. Existing authenticated owner review stays separate. Both server and Intelligence typechecks passed. The four local HTTP approval cases and 32 existing coordinator-port, managed-agents and orchestration-http cases passed 36/36 without skips.

First sandboxed run passed 14/14 browser cases and 1/1 synthetic voice confirmation check. Used `CHROMIUM_PATH=/usr/lib/chromium/chromium` (156.0.8078.79), `MERLIN_WEB_DIST="$PWD/apps/web/dist"`, and the CI offline sandbox preflight unchanged. Browser command line had no sandbox-disabling flags. Ran `npm run test:browser:intent` (1), `npm run test:browser:intelligence` (2, including owner design), `npm run test:browser:evidence` (6), `npm run test:browser:intent-evidence` (4), `npm run test:browser:orchestration --workspace @merlin/server` (1), then `npm run test:voice:intelligence` (1). This is a local result only. The other worker's hosted executable qualification is unchanged.

### Durable output reservations

Approval commit `33651c63bb22d96dae68441af9be474741352efb`. Extended the [ADR](../packages/intelligence/ORCHESTRATION-ADR.md) with explicit unattended output policy. The scheduler now reserves at most one local publication attempt per admitted turn and one verification per approval and publication pair. Only actual Core results change the grade. Intelligence typecheck and the focused order, coordinator and scheduler suites passed 24/24 without skips, including a missing commit across restart, a revoked baseline and expired authorization. No automatic output policy is enabled at this checkpoint.

### Unattended publication and regression checks

Output reservation commit `61c74162d9666a65e3db04dc79e5e6ce4e2d6b20`. Wired the opt-in [reviewed output consumer](../packages/intelligence/ORCHESTRATION-API.md#continue-when-canvas-disconnects) to the existing publisher and independent evidence host. It runs outside the worker serializer and never automatically accepts a result or a provider request. Manual defaults remain. Server typecheck, five publication HTTP tests and both browser scenarios passed with no skips. The second browser scenario observed committed Core events without any connected client asking for status, publishing or requesting verification. Three pins, two measured reports, one protected regression, no duplicate attempts after restart. An unapproved hash consumed one attempt and produced no surface. Changing the original output policy on reopen failed closed.
