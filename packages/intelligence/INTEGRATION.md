# Integration contract and requests to other workers

The public entry is [src/index.ts](src/index.ts). The [typed ports](src/types.ts), [runtime parsers](src/boundary.ts) and [Core adapter](src/core.ts) are executable. Use one engine per authenticated owner, tenant and project in a trusted server process. Never expose a raw engine or its SQLite file to an artifact, iframe, model or untrusted caller.

## Connect a host

```ts
import { CoreHost, Intelligence } from '@merlin/intelligence';
import type { CoreTransport, Host, Options } from '@merlin/intelligence';

export function connectFixture(
  projectId: string, actorId: string, database: string,
  request: CoreTransport, authorize: NonNullable<Options['authorize']>,
  isolate: NonNullable<Host['isolate']>,
) {
  const host = new CoreHost({ projectId, actorId, request, isolate, managed: 'fixture', lineage: 'v1' });
  const engine = new Intelligence({
    projectId, actorId, database, host, authorize,
    catalog: {
      workers: [
        { workerId: 'frontend', skills: ['code'] },
        { workerId: 'cut', skills: ['film'] },
      ],
      routes: [{ skill: 'film', verbs: ['recut'], kind: 'media', mode: 'timeline' }],
      tools: [{ capability: 'trim', surfaceId: 'reel', actionId: 'clip.trim',
        writes: [{ input: 'frame', objectId: 'clip', property: 'out' }] }],
    },
  });
  return { host, engine };
}
```

Replace catalog examples with operator registrations for the project. The transport receives a relative path, method, optional JSON body and abort signal. It must use an authenticated, fixed Core origin, refuse redirects, enforce current scope and CSRF requirements, bound responses and avoid implicit mutation retries. See the [loopback host](test/core-lab.mjs) for a complete fixture including a real synthetic worker subprocess. Its permissive test authorizer is limited to synthetic data.

- `read(signal)` supplies one coherent `Workspace`. Each surface and requirement must belong to this project. Each worker has at most one session. Preserve exact turn identity, queue status, connection and mode. `CoreHost` checks `/api/whoami` and effective owner role, and brackets the project view with two `/agents` reads. A changed directory retries the read up to three times. The most recent 100 events may supply item and review hints. Their absence cannot establish that an approval was given.
- `execute(command, signal)` receives a fresh copy of an authorized command with a stable request ID, project revision, job ID and decision fingerprint. Validate actor, tenant, exact binding, turn and revision again at the actual side effect. A host must never interpret arbitrary strings as tool registrations. The Core adapter has no live worker execution path. It allows managed fixture calls only when explicitly enabled both locally and by Core. Registered surface actions are a separate authority and still require policy.
- `lookup(command, signal)` is optional and read-only. Return the matching committed receipt, a definitive pre-effect rejection or `unknown`. Never implement lookup by calling `execute`. The older public managed API has no universal lookup. The explicit local fixture receipt adapter below supports the narrowly scoped Core v8 owner-private lookup; all unsupported or uncertain outcomes must remain for host investigation.
- `isolate(pin, signal)` receives canonical project, revision, surface, artifact and approved intent ID. Supply a fresh, isolated `ReplayDriver`, its initial revision, an optional independently authenticated review event and optional `close`. Keep trusted baseline anchors, action registrations and reset semantics separate from candidate bytes. The engine awaits cleanup in a finally block. Respect aborts and enforce isolation and resource limits in the host. A promise timeout does not terminate a misbehaving process.

For Core v1 select `lineage: 'v1'`. Submit and steer carry the precise delegated prompt and the frozen selection or explicit null. Core independently validates `state.selectableObjects` and appends its own observational context. Legacy fixture Core omits the selection field. If a selected object is required and cannot be verified, refresh and reselect. The optional `projectObjects` projection must be derived by trusted instrumentation. Exposing a worker-authored status flag as a measured fact would break the evidence boundary.

### Exact local fixture receipt adapter (explicit Core v8 opt-in)

For Core's verified owner-private fixture receipt contract at [0479250](https://github.com/omnmlr/agent-merlin/commit/047925086b78063457c2b8376ce4173f6cd54b57), a trusted local owner host may explicitly configure:

```ts
const host = new CoreHost({
  projectId, actorId, request, isolate,
  managed: 'fixture', lineage: 'v1', receipts: 'fixture-v1'
});
```

This is **opt-in, fixture only**, not a new live-agent or generic action connector. It requires the existing managed fixture and exact selection lineage mode; custom `lookup` is mutually exclusive with this built-in receipt adapter. It rejects non-local authentication, wrong principal and nonfixture agent directories. A fixture-disabled directory may still supply historical receipts after restart and built-in fixture action calls. The old adapter without `receipts` remains compatible with the `clip.trim` example and externally registered trusted actions: the bound receipt adapter is narrower and only admits Core's actual built-in synthetic fixture action IDs (`fixture.increment`, `fixture.rename`, `fixture.inspect`, `fixture.send-message`, `fixture.reset`, `fixture.run-regression`) with the existing registered simulator and action schema, under the ordinary explicit owner policy. The example catalog above would need actual bound fixture registrations instead of `clip.trim` when opting in. The Core authenticator and durable transaction still authorize every effect; neither a skill nor a decision fingerprint grants authority.

For an immutable typed `Command`, the adapter snapshots and validates project, request ID, project revision, job ID, lowercase SHA-256 `basis`, exact worker/session/thread/turn and target/selection (or explicit null), and derives a single deterministic relative POST path/body. It sends the exact existing Core request plus:

```json
{
  "fixtureBinding": {
    "expectedProjectRevision": 7,
    "jobId": "existing-job-id",
    "decisionFingerprint": "<exact command basis SHA-256>",
    "expectedThreadId": null
  }
}
```

Use the command's immutable thread identity for existing sessions and `null` for open/action. The existing `expectedTurnId` and action `expectedRevision` are not replaced by this metadata. Core checks the project/subject/thread/turn/selection or registered action at atomic durable admission, retains the exact serialized adapter turn guard, and stores a private bound historical receipt digest. Revision binding does not retroactively cancel already admitted work. The preflight read must agree with this exact wire derivation. There is no path for arbitrary command text, credential/endpoint configuration, scope override, live or remote worker execution.

The request fingerprint is the exact Core-compatible SHA-256 of the full canonical sorted-key JSON wire body (including `fixtureBinding`). `CoreHost` sends at most one POST for a bound execution attempt. After an HTTP response it qualifies the result through a distinct owner-authenticated **read-only** path:

```text
GET /api/projects/:projectId/operations/:requestId?kind=managed|action&fingerprint=<wire-sha256>&jobId=<job-id>&decisionFingerprint=<basis-sha256>
```

A lost/aborted transport response remains `unknown`; the engine journals it and the owner can later call `reconcileUnknown(requestId)`. The built-in `lookup` reconstructs precisely the same wire identity from that durable original command, not the current project revision, new turn, current selection or an in-memory response map. It makes no POST and never attaches a process. Before reading, the adapter verifies current exact local actor; Core independently rechecks current effective project ownership. The adapter accepts only a complete historical record with exact project, actor, ID, domain, wire fingerprint, decision group and scoped session/thread/turn or action/revision correlation, then validates the actual canonical action event or managed admission snapshot. Only an explicitly recorded known pre-effect Core error becomes `rejected`. Missing/pending/uncertain, invalid/mismatched, unsupported or stale source/identity replies return `unknown`; a failed or missing response, including a rejected-before-admission request with no durable record, does not authorize another POST. A preflight rejection before any mutation remains a definite rejection. A previously unbound/legacy mutation does not acquire an exact bound receipt by enabling this option later; preserve that uncertainty and investigate through its original authorized service rather than reissuing it.

An accepted managed receipt confirms historical admission, not the current running or terminal state. Interrupt acceptance acknowledges the exact cancellation request only. An applied action carries its original canonical event, not the latest Surface. `Intelligence.reconcileUnknown` feeds the historical receipt into the existing independent current-state refresh and replay/proof machinery; it must not infer completion from admission alone. The ordinary fixture suite [fixture-receipt-core.test.mjs](test/fixture-receipt-core.test.mjs) destroys actual localhost client sockets after canonical commit, cold-restarts both Core and Intelligence, verifies read-only receipt reconstruction with no duplicate subprocess dispatch, tests pending/uncertain, stale and corrupted receipt identities, exact selected-object handoff, pre-effect rejection, built-in action scope and acknowledges-only interruption. No real model, provider or remote worker is invoked.

## Inputs, wakeups and outcomes

Call `await engine.refresh()` on open and after reconnect. `engine.input({projectId, actorId, id, seq, body})` accepts a **private owner envelope**. Assign stable unique IDs and monotonically increasing positive owner sequences at the trusted ingress. Persist this counter across devices and sessions. Lower sequence deliveries are obsolete. Retransmit an identical envelope on transport redelivery. A changed payload reusing an ID or sequence is rejected. Public event text, generic feedback and the model have no access to this path.

| Body kind | Host behavior |
| --- | --- |
| `text`, `voice` | Submit explicit typed instructions or authenticated speech with monotone utterance and part numbers. Partial text is discarded. Final speech needs confidence of at least 0.9, unchanged grounding and a supported complete instruction. |
| `select`, `show`, `protect` | Supply a v0 selection with properties, choose a visible surface/mode or protect a named observed scalar. A changed revision clears selection. An explicit protection persists across goals. |
| `work` | Supply skill, task, relation and optional exact job ID, surface/object, prior job IDs in `after`, and either scalar `expect` facts or a separately approved `intentId`. Relations are `new`, `edit`, `replace` and `after`. A newly enqueued job uses the owner input ID. |
| `use` | Supply capability, JSON object input, optional target and expectations. A mutating descriptor needs independently observable postconditions. Bindings are pinned at enqueue. Adding a missing tool later requires a fresh direction. |
| `choose` | Bind a zero-based choice to a current question ID. Display the entire proposal, target, relation and arguments. No auto-selection. For zero alternatives ask for a new direction. |
| `stop`, `resume` | Stop one job by ID or halt the lane, cancel queued work and interrupt known running turns. Resume alone releases the pause. A session ID requests exact reattachment of a detached worker. Cancelled jobs stay cancelled. |
| `retry`, `rebind` | Retry eligible failed or blocked work explicitly. Rebinding requires the exact current surface revision, queued plain work and a fresh selection if the original was selected. Reissue stale actions or recapture intent. |
| `approve-intent` | Bind owner approval to the proposed ID and plan hash. A changed guard set, selection or evidence requires recompilation. This grants no permission to dispatch or approve a worker request. |
| `status` | Read `briefing()` for the owner. Keep the private `snapshot()` out of shared browser storage and the model. |

`next()` predicts an eligible operation, with no I/O. `step()` attempts one bounded effect. `run(n)` drains up to n steps, default 8, maximum 64. Use an event-driven pump. Submit owner directions concurrently with pending model work, then wake the pump. New directions can invalidate an outstanding decision. A busy pump returns `cycle_in_progress` to a concurrent caller. If a bounded run returns an actionable next step, schedule another bounded turn. Stop on quiet, clarification, proposal or blockage.

Feed only canonical sequenced Core notifications to `notice` or `watch(asyncEvents, onChange)`. `CoreHost.events(after, signal)` supplies bounded HTTP backfill. Live subscription and reconnect belong to the host. A gap blocks dispatch until a fresh view covers it. `watch` coalesces reads and repeated decisions, with one active drain. Stop the stream, await outstanding runs, then `close()`. `takeAlerts()` drains a bounded list of recent issues. `trace(afterRevision)` pages up to 512 local transition records. Neither is a public event producer.

`offer` accepts attributable proposed scalar changes from an authenticated worker adapter. The host must derive the session, thread and turn from the connection. Suggestions remain inert even when compatible. `Model.suggest(context, signal)` can return one to four typed `work`, `use` or `show` proposals. The input contains owner text and current task, so enable a real provider only behind a separate authorized data boundary. No model is installed by this package.

## Evidence and failure handling

`compile` is a private evidence service call. Pass canonical `intent.observed` and `intent.corrected` events and, when needed, an `intent.answered` tied to a current alternative. Supply the same selected object, measured projection and full action trace. Preserve original evidence separately. The engine stores the resulting v0 requirement in its own journal. Shared Core requirement records have no implicit execution authority. Use `recheck(jobId)` for an isolated rerun after an exact review or restored verifier. A new render needs a new review.

The host should distinguish `accepted` for a managed admission, `applied` with the matching canonical action event, `rejected` with the same request ID and definitive pre-effect reason, and `unknown`. Throws, timeouts and inconsistent replies become unknown. Call `reconcileUnknown(requestId)` with an authoritative lookup. Several unresolved requests can coexist. New ordinary admissions remain held while confirmed unrelated turns can still be stopped. A controller that lacks a receipt must never infer failure from silence.

## Fit with concurrent canvas work

The [Nocturne voice UI](https://github.com/omnmlr/agent-merlin/blob/ab01d9dba992fb85fadc8137a87e1da2c8164101/apps/web/src/VoicePanel.tsx) can insert a reviewed draft. Inserting it is local. Route an edited draft through `text` only on owner send. Use `recordingInput` for the exact unedited recording path. Do not feed both for one user action.

The [preview canvas update](https://github.com/omnmlr/agent-merlin/blob/e3ed947ba731fadb3398f735427bbd72d8e6a246/apps/web/src/WorkspacePreview.tsx) retains separate owner publication of a completed worker's immutable static output. Its locked iframe cannot supply privileged selection or evidence. Preserve the dedicated publication control and re-read the resulting canonical pin. An independent driver still has to map the approved pin to measured objects. This UI update was reviewed separately and had no diff in Core, workspace packages or the lockfile against the tested integrated tree.

## Requested integration changes

These are handoff requests for the respective owners. This branch changes only the intelligence package.

| Owner | Requested change and acceptance condition |
| --- | --- |
| Core | Local fixture binding and exact historical receipt lookup now have an explicit `receipts:'fixture-v1'` adapter against the frozen Core v8 contract. Continue to qualify integrated host versions, consistent directory/view cursor and authoritative pending review list; this does not enable live or general-purpose mutation recovery. |
| Canvas | Bind selection and presentation to a revisioned selectable manifest. Render `briefing()` and labelled stale status, outstanding jobs, conflicts, questions and inert tool requests. Require explicit choices and keep the existing private Core approval preview and digest flow. A focus change must preserve earlier job targets. |
| Auth and integrations | Derive tenant, project, actor, role and voice consent from the authenticated host. Allocate one private database per scope. Recheck role at dispatch and delivery. Treat validated voice transcripts as private drafts. `recordingInput` requires a second explicit exact-text decision. Edited drafts use normal typed input on send. Revocation, unknown outcomes and stale identity must prevent dispatch. |
| Evidence and intent | Provide a canonical private capture, review and approval store, guarded by actor, object, revision, manifest and active requirements. Own isolated run lifecycle and baseline anchors. Preserve human decisions and expose explicit supersession of approved constraints. Support causal mapping between a published build and the generating admission. |
| Release integration | Register this package in the root lockfile on the integration branch, build intent before consuming its distribution, and add package, voice and sandboxed browser gates. Keep `@merlin/voice-runtime` and `@merlin/evidence-runtime` available to the two optional tests. No changes to the shared lockfile are included here. |
