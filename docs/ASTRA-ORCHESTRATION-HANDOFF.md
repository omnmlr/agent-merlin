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
