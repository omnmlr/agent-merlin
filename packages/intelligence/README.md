# @merlin/intelligence

An owner-scoped workspace engine for Agent Merlin. It remembers what the owner asked for, which turn received it, which behavior must survive and what evidence is still missing. The scheduler reevaluates those facts after every read. A model can suggest alternatives. Only the authenticated owner can select a proposal, and a separate policy must allow each external command.

[Architecture and source study](DESIGN.md) · [Integration contract and worker requests](INTEGRATION.md) · [Pre-implementation evaluation](EVALUATION.md) · [Executable demo](demo.mjs) · [Shared v0 contract](../../docs/contracts-v0.md) · [Read-only owner design proposal and verification](OWNER_DESIGN.md)

## Reproduce from the branch

Use Node 22.13+ with npm, Bash, Git and tar. The package runs TypeScript with Node type stripping and uses `node:sqlite`. Git must have the pinned commit objects locally. The default rehearsal needs no browser, microphone, model or account.

```sh
# From the repository root
bash packages/intelligence/verify.sh base

# With the newer main commit and a sandbox-capable Chromium installed
CHROMIUM_PATH=/usr/bin/chromium bash packages/intelligence/verify.sh integrated
```

The script extracts a pinned tree under the package's ignored `.local` directory, runs `npm ci --ignore-scripts --no-audit --no-fund` using that tree's original lock, builds the required workspace dependencies and copies this lane into the temporary tree. It typechecks, tests, runs the demo and removes only that temporary directory. The first run needs the locked npm packages available locally or from the registry. Set `npm_config_offline=true` for a populated npm cache. No browser downloads or external installer scripts. The integrated rehearsal also tests the voice state machine and real offline Chromium rendering. Missing dependencies fail the run. Fetch the authorized repository's main history first if the pinned integrated commit is unavailable in a single-branch clone.

After normal workspace integration with built `@merlin/intent`, run `npm test --workspace=@merlin/intelligence` and `npm run demo --workspace=@merlin/intelligence`. This branch deliberately leaves the root lockfile unchanged.

## Walkthrough

[demo.mjs](demo.mjs) starts authenticated Core on ephemeral localhost with private disposable SQLite databases and the repository's real fixture subprocess. No live worker is configured.

1. Submit work, receive an apparent spoken stop as a partial and verify that it causes no interrupt. Steer the active turn with a final correction.
2. Protect the selected object's width, compile a position change and approve the plan. Redirect the goal. Inspect the actual process trace for a start, steer, interrupt and second start. The worker's terminal event leaves verification outstanding.
3. Switch to the media timeline. Invoke the registered trim action and independently read its final frame. Restart Core and the engine. Check that the timeline, earlier coding target and protection survive.
4. A separate fixture operator publishes three synthetic candidates. Independent replay rejects the first position, accepts the second and reopens the third for a width regression. The demo exits successfully only if the final regression is detected. The fixture process does not repair any builds.

## Small host loop

```ts
import { Intelligence } from '@merlin/intelligence';
import type { Options, UserInput } from '@merlin/intelligence';

export async function receive(options: Options, ownerMessage: UserInput) {
  const engine = new Intelligence(options);
  try {
    await engine.refresh();
    await engine.input(ownerMessage);
    const result = await engine.run(8);
    return { result, ownerView: engine.briefing(), alerts: engine.takeAlerts() };
  } finally {
    engine.close();
  }
}
```

For a continuous session keep the same instance open, subscribe to canonical events with `watch`, and let the private control channel deliver owner inputs while work is active. [The integration contract](INTEGRATION.md) explains the host, signal, journal and authorization requirements. Default authorization denies writes.

Short local forms include `code: fix the toolbar`, `Correction: keep the outline`, `Instead, film: inspect the cut`, `After that, check the result`, `show reel in timeline`, `Use trim {"frame":71}`, `status` and `stop`. Skills, target surfaces, aliases and capabilities come from the host catalog. If an utterance has two complete alternatives, the owner chooses against the captured context. A missing tool produces a typed schema proposal with unknown effect and no grant.

## What was verified

The [evaluation protocol](EVALUATION.md) and [consumer oracle](test/oracle.mjs) were committed at `3f872ba` before the engine. These are local results from isolated copies. Both runs also passed strict typechecking and the demo.

| Rehearsal | Node | Package tests | Additional tests |
| --- | --- | --- | --- |
| Branch base [91bbaf8](https://github.com/omnmlr/agent-merlin/commit/91bbaf8ad6358547bbdf9aff52ae29d5db322593) | 22.24.0 | 52 passed | Core fixture and intent included |
| Integrated [ab01d9d](https://github.com/omnmlr/agent-merlin/commit/ab01d9dba992fb85fadc8137a87e1da2c8164101) | 24.22.3 | 52 passed | Voice and Chromium both passed, zero skips |
| Exact Core receipt contract [0479250](https://github.com/omnmlr/agent-merlin/commit/047925086b78063457c2b8376ce4173f6cd54b57) | 22.15.0 and 24.24.0 | 57 passed each | Chromium and voice 1/1 each on Node 24; no skips |

- [Six-hour rehearsal](test/rehearsal.test.mjs) compares all host calls and resulting state under ordered and reordered duplicate hints, with two workers, a conflicting offer and a regression after success.
- [Recovery](test/interrupt.test.mjs) and [journal tests](test/boundary.test.mjs) cover stalled policy, stale speech, multiple unknown outcomes, database rollbacks and reopening at the reservation boundary.
- [Core tests](test/core.test.mjs) exercise real HTTP, subprocess commands, review, restart, reattach, role denial, independent reread and private selection lineage on newer Core. The explicit local fixture-only [receipt adapter tests](test/fixture-receipt-core.test.mjs) independently qualify the Core v8 bound wire and read-only lost-receipt recovery over actual synthetic subprocess/HTTP/socket loss, with no duplicate effect or inferred terminal state.
- [Backend and dependency checks](test/lineage.test.mjs) compute actual reserved inventory after typed replay. The display always reports success. A wrong quantity, altered currency and mismatched action receipt each prevent verification.
- [Visual replay](test/browser.mjs) uses the pinned browser evidence runtime. A fresh Chromium click observed 141×38, 162×38 and 162×39 CSS pixels. The contract requires 162×38. Only the middle build passed. Duplicate semantic anchors blocked the fourth candidate. [Human review tests](test/proof.test.mjs) also reject a prior build's approval.
- [Voice compatibility](test/voice-runtime.mjs) runs the actual recorded voice controller with generated samples and synthetic receipts. No speech recognition or model quality is measured.

## Limits

- This is an independently runnable package. The shared canvas, authentication service, live tools and production storage still need host wiring. The built-in Core adapter only admits managed fixture sessions. It has no remote model, speech or sponsor client.
- The local grammar is intentionally bounded. A confidence threshold, explicit disjunction handling and a trusted final flag cannot infer every ambiguity. Use structured directions and explicit review for consequential work. A capability name alone cannot make an effect safe.
- One process should own each journal. Its plaintext may contain private owner instructions, approved criteria and projected data. Use protected storage, retention controls and independent authentication. SQLite compare-and-swap detects a stale writer. It provides no distributed lease. Whole-state writes and growing histories are appropriate for this bounded checkpoint. No latency or scale guarantee is made.
- Evidence is scoped to registered measurements and isolated scenarios. A later passing artifact demonstrates conformance, without proving which worker caused it. An uninstrumented task can remain open indefinitely. Human criteria require a separate review of the observed result.
- Core reads and policy rechecks reduce races. The opt-in `receipts: 'fixture-v1'` adapter uses Core's atomic local fixture admission and exact owner-private historical lookup; it is not universal live execution or recovery. Older/unbound, absent, pending, uncertain, or mismatched outcomes stay unknown, while lost sessions, stale targets and exhausted evidence remain visible until an owner or trusted service resolves them. See [the integration contract](INTEGRATION.md) for exact scope.
