# Owner orchestration v1

This additive API is disabled by default. It needs a dedicated Core, `managedAgents`, an `orchestration` owner grant and one isolated working directory per registered worker. See the [ADR](ORCHESTRATION-ADR.md). The HTTP types are exported from [@merlin/server/server](../../apps/server/src/server.ts) as `OrchestrationConfig`, `WorkerRegistration`, `OwnerRequest` and `WorkspaceStatus`. The [internal order type](src/managed.ts) is for trusted host code only.

Use the normal authenticated owner transport on `/api/projects/:projectId`. Each route below is relative to that prefix. Keep bearer values and private approval details out of URLs, worker prompts, status and event logs.

| Route | Meaning |
| --- | --- |
| GET `/orchestration` | Disabled marker, or contract, mode, registered capabilities, projectRevision, nextSeq, observed Core and task cursors, remaining grant, bounded status and recap. Treat refreshRequired as stale. |
| POST `/orchestration/interpret` | Read-only final `{channel:"text"\|"voice",final:true,text}`. Returns status and either a proposal, status response or clarification. Never dispatches. |
| POST `/orchestration/orders` | Exact owner decision. 202 records the order, 200 replays it. Neither means a turn finished. |
| GET `/orchestration/changes?after=0&limit=32` | Up to 64 ordered, redacted task checkpoints, a high-water mark and hasMore. Use the last received sequence for the next page. |
| POST `/orchestration/reconcile` | `{requestId}` from unresolved. One budgeted read of the original durable receipt, no command upload or retry. |

Example owner decision, using the exact sequence and revision from a fresh status read.

```json
{
  "requestId": "website-check-1",
  "seq": 1,
  "expectedProjectRevision": 0,
  "direction": {"kind": "start", "workerId": "studio", "capability": "website"}
}
```

Use a unique request ID per decision. An exact redelivery after network loss is safe. A different payload with an old ID or sequence conflicts. On 409 refresh the view and ask the owner to resolve the discrepancy. Never change an ID just to force a retry. Backpressure or budget limits return 429. Disabled or unavailable hosts do not fall back to fixtures.

## Task lifecycle

- `start` selects a registered capability. If multiple workers qualify, specify the worker. `after` contains exact earlier task IDs that must remain independently verified. Audit and live inspection produce checkpoints. A fixture preview requires the dedicated reviewed publisher.
- Copy `observed = {jobId,sessionId,threadId,turnId}` from the task the owner saw. `steer` takes that exact running reference and `directive: "report"` or `"finish"`. `interrupt` addresses that turn only. `replace` changes the goal and withdraws queued descendants. A separate new task preserves prior work.
- `queue` binds to the exact predecessor, stays in Intelligence, and never delegates autonomous queue advancement to a provider. `cancel` takes a queued jobId. `resume` takes the owned sessionId and threadId for readback and reconnection. No thread discovery.
- `accept` takes observed and the exact current publicationEventId, or null for a checkpoint. Acceptance does not qualify as independent proof. A terminal event only records the observed worker outcome. Missing pins, failed checks and pending owner reviews stay visible.
- A worker command approval is separate from an owner order or design review. The existing exact `GET /agents/:session/approvals/:approval` preview and one-use `POST .../decide` remain subject to current owner, scope, provider and policy guards. On an enrolled project, acceptance also requires the exact running admission, current project revision, active review, unexpired scheduler generation and a fresh external grant check inside the adapter. Re-read the approval when its digest changes. A decline or cancellation still requires the current authenticated owner and the exact preview. No approval can be granted by an order, a timer or a status read. All generic controls on an enrolled project are disabled.

## Reconnect and UI

Subscribe to the existing `/stream?after=<coreCursor>` SSE or WebSocket feed before starting work. Use events as wakeups for fresh status and page changes from the last **task** cursor. Task changes may also arise from owner orders, deadlines and private evidence. Poll changes while outstanding work is visible and refresh after each decision. A listener disconnect does not release the project grant or interrupt a turn. Activity is attributed to the observed turn. Opaque IDs, including worker-provided thread and turn IDs, are display data only. Render as plain text. Token usage is a reported cumulative thread count when available. It is neither cost nor proof of success.

The HTTP host is in-process and single-writer. No desktop thread access, direct shell, arbitrary prompt, selectors, remote URLs, account credentials, new auth provider or visual components are part of this API.

## Publishing and withdrawing controlled output

Only the registered fixture publisher can produce a static preview. Use an exact allowlist of independently reviewed HTML hashes on the evidence project. The original restriction against live publication remains. A different authority would be needed to inspect, admit and serve a live build. Diagrams and illustrative content must be labeled illustrative and cannot supply job evidence.

1. Wait for the exact task to report `awaiting_publication`. POST `/previews/publish` with requestId, sessionId, expectedTurnId and expectedRevision (null for the first pin). Core binds it to the admitted submit, worker, thread, terminal and file events. The bytes must still match the digest captured at terminal time and appear in the approved registry. If output is absent or unacceptable, an explicit `discard` order with the observed turn fails that task and releases the resource.
2. Use the returned canonical surface, publication event and manifest pin. POST `/previews/session` with revision and sha256. Open the returned path with the existing scoped HttpOnly ticket. Never append a bearer token or use mutable workspace bytes. A task checkpoint carries the actual HTML byte count, HTML digest and distinct manifest hash. The project SSE surface event supplies the canonical URI.
3. POST `/orchestration/revoke` with requestId, expectedProjectRevision, publicationEventId, revision and manifestSha256 to withdraw an exact pin. This records a durable owner decision, invalidates access even on issued tickets, and disqualifies proof that depends on the pin. Already delivered bytes cannot be recalled. The UI should close withdrawn content on the `artifact.revoked` event and refresh the status. A historical replay is never evidence of current access.

## Ground a correction in an existing Ink target

The controlled browser scenario is executable with `CHROMIUM_PATH=/usr/lib/chromium/chromium npm run test:browser:orchestration --workspace @merlin/server` from the repo root. Use an installed Chromium executable with sandbox support. See [the typed test](../../apps/server/test/orchestration.browser.ts) and its [disposable host](../../apps/server/test/orchestration-lab.ts).

1. The owner opens the pinned revision at the configured viewport. POST `/intents/capture` with requestId, expectedProjectRevision, expectedSurfaceRevision, manifestSha256 and `target: {kind:"ink",semanticId,x,y}`. Supply CSS viewport coordinates, not an arbitrary selector. The independent driver must resolve the point to the registered ID and measure a stable object. A known semantic target can also use `kind:"semantic"`.
2. POST `/intents/correct` with requestId, captureId, the **exact returned selection**, channel (`text` or `voice`), `final:true` and text. The voice field labels an authenticated final transcript. This route does not acquire microphone audio. For a clarification POST `/intents/answer` with requestId, captureId and the chosen choiceId. No worker is authorized yet.
3. Show the actual measured checks and protections. On explicit owner approval POST `/intents/requirements/:id/approve` with requestId and planHash. Read the refreshed workspace and copy the matching `requirements[].review`. Submit an owner `queue` order with that review, exact observed predecessor, workerId and capability `revise`. This controlled adapter accepts numeric width and height equality constraints. Unregistered domains have no write path.
4. Publish the resulting revision. The prior proof is invalid immediately. POST `/intents/verify` with requestId, requirementId, expectedProjectRevision, expectedSurfaceRevision and manifestSha256 for each applicable protected requirement. The host uses a fresh independent Chromium session and a different browser bundle digest. A missing receipt keeps the candidate unverified. Human checks use the existing explicit review endpoint. A failed protection blocks current proof and dependent work.
5. A later build is measured again. A screenshot, successful worker turn, or owner's general acceptance never substitutes for this proof. For details retrieve the private verification by its verificationId through `/intents/verifications/:id`.

## Continue when Canvas disconnects

Worker scheduling is always independent of the HTTP connection. Publication and measurement default to manual. An operator can set `OrchestrationConfig.reviewedOutputs = 'publish-and-verify'` **before first enrollment** of a dedicated fixture project with one publisher, exact reviewed HTML hashes and registered targets. A new setting on an existing journal fails closed. The option is unavailable for live workers.

- Read `outputPolicy` and `outputReservations` from status. A reservation records an attempt with a stable requestId. A publication refers to the exact jobId and admissionId. A measurement refers to an approvalEventId and publicationEventId. Wait for actual `artifacts` and `requirements[].verification` before showing any result.
- After the owner order the host uses the same preview and independent measurement endpoints internally. It requires the current grant, exact project revision, owner, worker, accepted turn and unchanged terminal bytes. The user can leave during this process. Committed Core events wake the host again. A completed checkpoint, subjective criterion or plan still needs explicit owner review.
- The consumer can reserve up to 16 pins and 64 replay attempts over the original grant. There is no automatic repetition, including after a crash. An attempt without a matching receipt leaves the task waiting. Refresh and inspect Core, then use a fresh explicit manual decision if needed. Never send another worker order to recover an ambiguous result.
- Repeat the two browser cases with the command above. One uses an actual Canvas-style ticket and scoped click. The second observes the post-commit events without a connected client during publication or verification.
