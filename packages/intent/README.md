# @merlin/intent

Compile a typed correction or voice transcript into a proposed [Merlin v0 requirement](../../docs/contracts-v0.md). A separate verifier can replay the persisted JSON on a candidate build. Both paths use a stable object ID and a small set of instrumented properties. A layout can expose `x` and `width`. A reservation receipt can expose `status` and `remaining`.

This is an offline TypeScript ESM package for Node 22+. It uses a bounded English grammar. The host supplies transcription, authenticated events, current project state, approval, and isolated execution. There is no model, network client, browser dependency at runtime, or implicit fixture fallback. [Design and source review](DESIGN.md) covers the original validation cases and third-party licenses.

## Run locally

From `packages/intent`, install only the package dependencies without install scripts or a root lockfile change.

```sh
npm install --workspaces=false --ignore-scripts --no-package-lock --no-audit --no-fund
npm run typecheck
npm test
```

The root workspace equivalents after installation are `npm run typecheck --workspace=@merlin/intent` and `npm test --workspace=@merlin/intent`. The test command builds the package before running the Node tests. Use `npm run build` for ESM and declarations only.

Run the additional layout test with `npm run test:browser`. It requires an installed sandbox-capable Chromium at `/usr/bin/chromium` or `CHROMIUM_PATH`. Playwright Core reads geometry from an offline page built from local synthetic HTML. This separate command fails if the browser cannot run.

## Try a stored requirement

Run this example from the package directory after building. The synthetic server step models an owner approval solely for this local test. Production must reload the approved record from the authorized project store.

```sh
node --input-type=module <<'JS'
import { compileIntent, verifyRequirement } from '@merlin/intent'
import { reservationInput } from './test/fixtures/captures.mjs'
import { driverFor, nextBuild } from './test/fixtures/replay.mjs'

const result = compileIntent(reservationInput('Return 409 instead of 500 and keep remaining unchanged'))
if (result.status !== 'proposed') throw new Error(JSON.stringify(result))
const stored = JSON.stringify({ ...result.requirement, status: 'approved' }) // fixture only
for (const version of ['original', 'fixed', 'regression']) {
  const report = await verifyRequirement(JSON.parse(stored), nextBuild(), driverFor('simulator', version))
  console.log(version, report.status, report.checks?.map(c => [c.property, c.actual, c.passed]))
}
JS
```

The original returns 500. The fix returns 409 and keeps four slots available. The regression also returns 409 but leaves only two. The verifier detects both failure modes.

## Capture and compile

Pass a single JSON snapshot to `compileIntent(input: CompileInput)`. The public types in [src/index.ts](src/index.ts) use structural v0 records because this branch starts without a protocol package. No host endpoints or shared records are changed.

| Input | Host responsibility |
| --- | --- |
| `project`, `surface` | Supply the authoritative current v0 records. Require a revisioned `surface.artifact` and `surface.state.objects`. |
| `selection` | Select one object on this exact project, surface and surface revision. Supply a nonempty subset of the object's observed properties. |
| `observation` | Provide a completed system observation and its ordered action receipts. |
| `correction` | Supply the user's words and the observation ID they refer to. |
| `protected?` | Give additional `{ objectId, property }` pairs on the same surface, including other objects. Their observed values become equality checks. |
| `requirements?` | Supply the authoritative active project requirements. The compiler cannot discover constraints the host omits. |
| `answer?` | Resubmit the same capture with a later user event selecting a returned choice. |

### v0 state and event extensions

`surface.state.objects` is a map of stable object IDs to flat maps of property names and JSON scalars. The observation includes the same projection. Project only the properties relevant to this task, in consistent units. Include zero, false, and null explicitly. A missing property blocks verification. Property names use ASCII letters followed by letters, digits, underscores or hyphens. Each named property must resolve unambiguously ignoring case in the correction. Keep identifiers stable across builds.

Every event carries the v0 envelope, a unique ID, project ID, ISO timestamp with zone, and optionally a server sequence. Supply increasing sequences and nondecreasing timestamps throughout, or omit sequences throughout and use strictly increasing timestamps.

| Event and source | Required payload |
| --- | --- |
| `intent.observed` from `system` | `{ projectRevision, surfaceId, surfaceRevision, artifact, objectId, objects, setupId, initialRevision, status, steps }` |
| `intent.corrected` from `user` | `{ observationId, channel: 'voice' \| 'text', text }` |
| `intent.answered` from `user` | `{ correctionId, choiceId }` |
| `intent.reviewed` from `user` | `{ reviewId, decision: 'approve' \| 'reject' }` |

`setupId` names a deterministic reset registered by the host. Each step is `{ request: ActionRequest, status, resultRevision }`. Only `completed` observations and steps qualify. A request must use the previous revision, starting at `initialRevision`. A mutating action advances the surface revision. A read leaves it unchanged. The final revision must match the selected surface. Tools and simulators require at least one action. A static preview can use an empty trace. See [the capture constructors](test/fixtures/captures.mjs) for full examples.

### Language and decisions

| Example | Meaning |
| --- | --- |
| `Move it up by 13px and keep the width` | Subtract 13 from observed y and protect width. Coordinates are CSS pixels with positive y down. |
| `Make this 90px wide`, `Increase height by 8px` | Request an absolute dimension or an integer delta. |
| `Set fee to at most 15 and preserve subtotal` | Require a numeric upper bound and an unchanged property. Lower bounds use `at least`. |
| `Return 409 instead of 500` | Require numeric status 409 after replay. Reject when the observed status differs from 500. |
| `Set label to "Save and close"`, `Set visible to false` | Use a quoted JSON string, a hex color, a number, a boolean, or null. |
| `Make it bigger`, `Move it left`, `Set width to 160px or 184px` | Ask the person to choose an observed dimension and concrete value. |
| `Make it calmer`, `Preference: retain a handmade feel` | Preserve a human review criterion. It can accompany measured changes. |

Combine complete clauses with `and`, `but`, commas or semicolons. Within a clause, `or` offers alternatives. A quoted string can contain conjunctions. Unspecified distances offer 8 and 16 pixel options, with smaller feasible steps for small dimensions. These are suggestions requiring a user answer. No arbitrary code, inferred selectors, unrestricted natural-language interpretation, or conversion of aesthetic preferences into numeric scores is supported.

- `clarification` returns a question and concrete choices. Each ID binds the full capture, constraints and outcome. Ask again after any change. Even one remaining feasible choice needs a user answer.
- `rejected` supplies a code and message. Refresh stale captures together, request missing observations or rephrase unsupported clauses. Resolve conflicting approved requirements through the host before retrying.
- `proposed` contains a v0 requirement. Its evidence IDs reference the observation, correction and optional answer. Show the checks and preferences to the owner before approval. A proposal cannot run.

### Persisted plan

`Requirement.spec.format` is `merlin.intent/v0`. `scope` records the project revision, surface identity, kind and revision, selected object, and artifact reference. `captured` records the time and optional sequence of the final input event. `correction` preserves the user's text and channel. `replay` contains the setup ID, original initial revision, and ordered actions with inputs, mutation policy and input schemas. Original request IDs stay in the referenced evidence.

Each check carries `objectId`, `property`, `baseline`, `expected`, `op` (strict scalar equality, numeric ≥ or ≤), and a role. A `change` is a requested outcome, `preserve` protects observed behavior, and `guard` carries a compatible prior check. A purely measurable request must change at least one observed outcome. Conflicting equalities, incompatible bounds and changes to protected values block the plan.

Approved requirements for the same surface, setup and ordered action inputs contribute measurable checks and IDs in `dependsOn`. Different traces stay independent. Proposed and superseded records contribute no guards. Supply the full active set so old guards can retire. Unknown approved formats fail closed. Prior preferences remain separate human decisions on their original requirements. Recompile if approvals or project constraints change before execution.

`preferences` holds the exact human criteria. `planHash` fingerprints the canonical plan, project ID and ordered evidence IDs. It detects accidental changes and gives deterministic proposal IDs. It does not authenticate the caller, establish event provenance, or authorize execution.

## Independent verification

Call `verifyRequirement(approved, candidate, driver, { signal?, review? })`. A host-pinned `Candidate` contains `projectId`, `projectRevision`, `surfaceId`, `initialRevision` and `artifact`. The artifact must retain its ID and kind. Revisions cannot move backwards. At the same artifact revision the entire reference must match, including URI and any SHA-256. A later build can have new content but cannot drop a previously supplied digest. The host verifies artifact bytes and pins the authorized project while replay runs.

Use a fresh, isolated `ReplayDriver` for each run. Methods may be synchronous or asynchronous.

1. `reset(setupId, candidate, signal?)` initializes the registered scenario. Bind setup IDs to known fixtures, seeds, clocks and viewport settings as needed.
2. `observe(signal?)` returns the actual current v0 surface after reset and every action. Read the application state independently of the worker's output.
3. `act(request, signal?)` executes a registered v0 request when required. Return `{ requestId, status: 'completed', resultRevision }` or `{ requestId, status: 'failed' | 'interrupted' }`. The verifier creates fresh request IDs and uses the latest observed revision. It compares the registration to the recorded schema and mutation policy before dispatch.

The driver never receives expected outcomes. The verifier reads the final observed properties and emits individual checks with actual values. `failed` identifies a failed measurement or human rejection. `blocked` means the run could not establish a verdict, for example missing evidence, cancellation or execution failure. Only `passed` represents acceptance. Never treat an empty list of checks as automatic success.

For a plan with preferences and passing measurements, expect `needs_review`. Present the actual result and criteria to the owner. On a fresh deterministic replay, pass their authenticated `intent.reviewed` event as `options.review`. Its ID must be distinct from the capture and its event order must be later. The returned `reviewId` binds this requirement, plan, candidate, final revision and observed projection. A different result requires a new review. An approval cannot override a failed measurement. A successful human decision is identified by `human: 'approved'` and `reviewEventId`.

## Limits and trust

- The instrumented properties and traces define the extent of the evidence. Unobserved side effects, other viewports, other inputs and subjective quality need separate checks or review. This package makes no live provider or whole-application claim.
- Only registered flat scalar action inputs are supported. The schema subset covers closed object properties, required keys, primitive types including integer, enum, numeric minimum/maximum, string minLength/maxLength, and title/description. Omitted additional-properties policy still requires named fields. Unknown keywords, nested inputs and schema drift block replay. The host enforces domain validation and permissions.
- Use plain JSON. Limits include 64 steps, 16 clauses, 8 combined alternatives, 64 explicit protections, 64 context records and 256 resulting checks. Canonicalization bounds depth to 24 and traversal to 30,000 values. Keep captures small and free of secrets, recordings and executable markup. Treat all strings as untrusted text in the UI.
- The host owns authentication, owner approval, project locking, sandboxing, deadlines, cancellation and cleanup. Drivers must honor the abort signal. An interruption blocks further dispatch and does not establish rollback. Never execute a setup ID or correction as a command or fetch an artifact URI directly from untrusted input.
- The original chart and reservation fixtures were committed before implementation. The later [freight tool](test/heldout.test.mjs) and [Chromium grid](test/browser.mjs) exercise the public interface on different objects and workflows. These are local synthetic tests.
