# Offline intent compiler integration

The candidate merges the original, completed Astra intent package
(`20d8457e500de46ab9162f8879536936bba5b04c`) with the managed-agent main baseline
(`6fbb24f182d1aac579afc63c161e413b19c4edda`). The algorithm, verifier, fixtures,
and independent tests are preserved. The only modification inside
`packages/intent` is an explicit Node ambient-type selection in tsconfig:
otherwise the hoisted React DOM declaration package leaks into its strictly
Node-only standalone compilation. The root lockfile adds the intent workspace,
Zod and the existing exact development dependencies.

## What is verified

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm run build
npm run test:all
npm run replay
# Separate cross-package boundary witnesses:
npm run test:intent:compat
# Real Chromium layout, with the package's original sandbox-on configuration:
CHROMIUM_PATH=/path/to/chromium npm run test:browser:intent
```

The full locked monorepo passed independently on Node 24.24.0 and Node
22.15.0: 164 automated tests on each runtime (97 preceding tests, 62 original
intent tests, and five integration compatibility witnesses). The original
intent Chromium geometry test passed independently on both Node versions
using real Chromium 158.0.8127.0, without changing its launch options,
fixture or assertions. The standalone and authenticated existing browser
suites also passed against this candidate's production build.
The existing reservation replay still reports the intentional failing
baseline, not an agent repair. GitHub Actions has not run on this candidate;
the existing CI workflow runs the newly extended root integration command,
while the intent browser command is separately reproducible.

## What the host must establish before wiring the intent runtime

The original intent package is intentionally an offline bounded-language
compiler and verifier. Its structural v0 schemas are not substitutes for the
current shared `@merlin/protocol` validators or Core authorization. The
compatibility tests document the common subset and the current boundaries,
not a production evidence-authority implementation.

1. Validate authoritative project, surface, selection, event, artifact and
   registered action records with the shared protocol before passing them
   to the compiler. Validate the compiled requirement and nested replay
   records before storing or executing them. The synthetic Astra fixtures
   use `fixture://`, which is deliberately rejected by the shared artifact
   URI parser; the compatibility tests clone these fixtures with an allowed
   `artifact:` reference. A valid URI is not permission to fetch or execute it.
   Structural intent parsing is broader in some identifiers, lengths, action
   counts and unknown fields; the host must enforce the stricter boundary.
2. Store the exact full correction inside the hashed plan, but use a
   separately bounded, single-line display title at the Core endpoint
   (maximum 140 characters). The compiler can return a title longer than the
   shared 300-character or Core 140-character limit; the compatibility test
   demonstrates that changing display metadata need not rewrite the plan.
3. Core's generic event ingress only admits `user.*`. It correctly rejects
   the intent-specific `intent.corrected`, `intent.answered`,
   `intent.reviewed` and `intent.observed` event names on that public route.
   Do not relax it or accept a caller's claimed actor or observation. A
   trusted, authenticated evidence runtime must own system observation,
   actor-bound user correction/answer/review, exact revisions, and proposal
   creation. Generic approval of a client-supplied spec is not authorization
   to execute a compiled intent; verify provenance from the authoritative
   store before running any check or replay.
4. Astra's compiler consumes the authoritative active **compiled intent**
   requirements, not unrelated historical or uncompiled directions. The
   current generic Core can contain approved `uncompiled-feedback` records;
   those stay separately visible and must not be represented as executable
   constraints. Supplying such a record directly to this compiler rejects
   the compile. Do not silently omit applicable active compiled constraints.
5. The verifier receives a separately authorized, pinned candidate and a
   trusted isolated ReplayDriver implementing deterministic reset, independent
   observation, and registered revision-checked action execution. The
   compiler's deterministic identifier and plan hash prove content
   consistency, not identity, actor authorization or actual worker repair.
   Only a host-authorized stored approved requirement may be replayed.

The new evidence-runtime, real host endpoints, managed UI command dispatch,
live inference, sponsor qualification and real agent-generated repair are
separate work. No production integration, account credential, expenditure or
external API call is part of these tests.
