# Merlin end-to-end evaluation contract v0

This is the first-phase acceptance protocol. **Not a claim of passed end-to-end
tests.** Run actual integration evidence after the lanes merge. Distinguish
fixture transport, real service behavior, real agent session and real sponsor
integration in each reported result.

## A. Baseline fixture gate (executable now)

- From clean repo: `npm test --workspace @merlin/demo-message-service` validates
  actual service, independent evaluator, API boundary and synthetic state.
- `npm run inspect --workspace @merlin/demo-message-service -- --json` returns
  actual observations, independent expected outcomes and scenario counts.
- `npm run regression --workspace @merlin/demo-message-service` is intentionally
  red on the original baseline. Record exact commit and nonzero exit. Do not
  “green” by changing the expected output.
- Protect the supplied reference/fixture tests before delegating a real fix.
  An independent reviewer should compare their hashes before/after, and rerun
  them against the latest service. A legitimate correction should make all
  five scenario groups pass, preserving the prior good outcomes.
- A test-only mutant that returns "OK" regardless of input must fail the
  contract; this verifies that the evaluator is not a success animation.

## B. Core + canvas integration gate (pending)

Run on disposable synthetic projects only, using the real browser and HTTP API,
not screenshot-only mocks. Capture exact git commit, package versions, build
commands, backend exit codes, actual state and test output.

| Test | Observable pass condition |
|---|---|
| Actual work surface | Connect Core to fixture package and display the real backend's surface. Send the same command via the canvas and inspect corresponding recorded observation with exact action and revision. |
| Reproduce bug visibly | Reserve camera, cancel, then status: canvas shows expected null/current camera, with actual backend report identifying failure. No guessed or fake data. |
| Precise correction | Select the failing observation; direct the agent to release equipment. Preserve selection identity, actual input/result/revision and approved expected result in a requirement. Until approval, mark proposed. |
| Persisted requirement | Approve by owner, close/reopen or restart Core. Approved requirement, revision, evidence and actual work remain intact; replay stream from last received sequence contains no lost or duplicate event. |
| Approval protection | Collaborator/viewer cannot silently approve or supersede owner-approved requirement; unknown scope/project/session and stale revision return correct denial. Verify network/API negative tests, not only disabled buttons. |
| Real repair | Start from original failure, send correction to a real managed coding agent, observe real progress/events and actual code changes; run regression suite independently. All five scenario groups pass and protected fixture expectation hashes unchanged. |
| Later regression | On a disposable branch, introduce a separate behavioral regression affecting a protected prior outcome. Rerun approved requirement contract; it must actually fail, link the observed result, and not declare success. |
| Reconnect & resume | Disconnect web client during managed work and reconnect, with same project, session ID and latest known sequence. Exact progress and backend state recover. Requested cancel is distinguished from confirmed termination. |
| Multiple surfaces | Switch from simulator to actual running website or other live artifact and back. Session state and verified requirements persist; direct selected-element edit uses a stable exact identity, not a screenshot guess. |
| Isolation | Generated preview cannot read Core's credentials/storage, issue arbitrary shell commands, or bypass authorization; unregistered actions denied, bounded payloads enforced. |

If a real agent integration is unavailable, label the adapter fixture-based and
report B's actual managed-agent repair/resume gates as unverified rather than
simulate an agent.

## C. Sponsor live verification (pending explicit configured access)

Use least-privilege disposable accounts/projects with only synthetic data;
do not make credentials or private artifacts public. Capture provider request
receipts/IDs with secrets removed, expected vs actual result and limitations.

- Fly: actual Sprite ID and service endpoint; restart/reconnect and checkpoint/
  fork preservation, hardware isolation, documented budget/usage limit.
- Box: upload synthetic artifact, download and verify hash; independent
  previous version immutable by naming/hash; observe actual connector limits.
- Pinecone: upsert labelled synthetic memory; query retrieves relevant
  artifact/approved correction and excludes unrelated/project-restricted item.
- Deepgram: consented synthetic or original audio, real timestamped transcript,
  attach selected surface ID/revision; report observed end-to-end latency.
  Through Fly connector, use documented prerecorded speech path. Do not claim
  full-duplex streaming unless supported path actually works and is authorized.
- WorkOS: staging sign-in and real server-side owner vs collaborator access;
  document auth data and permissions verification without leaking credentials.

A fabricated provider result cannot satisfy a sponsor gate.

## D. Comparative evaluation (hypothesis, no invented benchmark)

The public baseline bug is suitable as a repeatable demo, **not a blind test**.
For comparison, prepare separately authored held-out variants or tasks with
different defects and protected constraints, preserve test hashes, and disclose
sample size and exact prompts/model/agent versions. Do not use private chain of
thought, real user records or hidden credentials. Start native Codex (ordinary
chat/terminal steering) and Merlin (same underlying Codex model, provider,
tools available to both where applicable) from identical clean project state.
Keep task, budget, allowed tool access, timeout and evaluator constant; if
treatment differs beyond interface, explicitly disclose. Ideally alternate
run order; repeat across at least five independent paired tasks if feasible,
report per-task outcomes and count failed/time-limited runs. Fewer pairs may
illustrate behavior but do not establish broad superiority.

Measure:

- correctness: passed required expected outcomes and protected invariants;
  zero regression in approved prior behavior is a hard gate;
- time from task initiation to independent pass and human active correction time;
- corrective turns (each distinct human intervention intended to repair
  observed misalignment; initial request not counted), number of repeated
  corrections, and actual agent usage if provider exposes it;
- feedback receipt latency (user gesture/speech-end → context captured and
  acknowledged). Separate actual correction completion; record network region,
  client/device and p50/p95 when enough samples; otherwise raw samples;
- restart/reconnect correctness, approval denial, job cancellation confirmation,
  and independently observable evidence trace completeness.

Do not discard failed runs or infer an efficiency win from a single curated
demo. Display before/after service outputs and exact test exit status, never a
scripted "Codex succeeded" banner. Judge-facing claims may be limited to
successful measured scenarios.
