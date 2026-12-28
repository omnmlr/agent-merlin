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
- A worker command approval is separate from an owner order or design review. The existing exact `GET /agents/:session/approvals/:approval` preview and one-use `POST .../decide` remain subject to current owner, scope, provider and policy guards. All generic controls on an enrolled project are disabled.

## Reconnect and UI

Subscribe to the existing `/stream?after=<coreCursor>` SSE or WebSocket feed before starting work. Use events as wakeups for fresh status and page changes from the last **task** cursor. Task changes may also arise from owner orders, deadlines and private evidence. Poll changes while outstanding work is visible and refresh after each decision. A listener disconnect does not release the project grant or interrupt a turn. Activity is attributed to the observed turn. Opaque IDs, including worker-provided thread and turn IDs, are display data only. Render as plain text. Token usage is a reported cumulative thread count when available. It is neither cost nor proof of success.

The HTTP host is in-process and single-writer. No desktop thread access, direct shell, arbitrary prompt, selectors, remote URLs, account credentials, new auth provider or visual components are part of this API.
