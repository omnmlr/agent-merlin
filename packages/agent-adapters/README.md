# Managed agent adapters

This package implements a **real Codex app-server client**, not its own language model. It manages Codex sessions on a dedicated, operator-authorized Linux worker and publishes bounded, project-scoped lifecycle events to the Merlin Core.

The first implementation uses the documented newline-delimited JSON-RPC app-server, rather than running a new CLI for every prompt or scraping local/desktop history. It has no runtime npm dependencies. Node 22+ with native TypeScript stripping is required (the test runner explicitly enables it).

## What exists

- Long-lived subprocess transport with `initialize` / `initialized`, checked account status, bounded JSON lines and pending RPCs, timeouts, and explicit disconnects.
- `thread/start` and `thread/resume` for **Merlin-owned** sessions. A resume uses a Merlin-generated session ID stored against its project, worker, workspace and dedicated home binding. No arbitrary thread lookup, personal history, or attachment to unrelated desktop sessions.
- `turn/start`, active-turn-preconditioned `turn/steer`, and `turn/interrupt`. Core can bind steer, queue and interrupt to the exact turn the user saw. The precondition is checked inside the adapter serializer before any effect. Repeated cancellation of the same pending turn reuses the original request's outcome. A local explicit queue advances only after confirmed successful completion, not after interruption or failure. Unknown admission/steer outcomes are not automatically replayed. A resumed queue is held until an explicit advance or subsequent authorized submission.
- Observable project-local turn and item lifecycle, safe metadata for file changes and commands, assistant text *opt-in only* for a private project event stream; raw chain-of-thought, tool arguments/results, private prompts, raw command output, raw diffs, and unrelated threads are never forwarded by the mapper.
- Separate, in-memory one-time command approval previews, exact digest binding and injected Core owner authorization. No session-wide approval, policy amendment, or auto-approval. Incomplete file/network approvals cannot be accepted in v0; unknown server requests are explicitly rejected; expired approvals are cancelled.
- Atomic, private session snapshots with `FileSessionStore`. Core must enforce one writer/lease per managed session; this is not a distributed lock or job scheduler.
- `ManagedAgentAdapter` is the future ACP/other-agent interface. No working Claude Code or OpenCode integration is claimed.

## Trusted Core integration

Example configuration (not a command to run before obtaining authorization):

```ts
import { openManagedCodex, FileSessionStore } from "@agent-merlin/agent-adapters";

const opened = await openManagedCodex({
  projectId: "example-project",
  workerId: "example-worker",
  authorization: { confirmed: true, kind: "fly-connector" },
  workspaceRoot: "/worker/project",
  workerHome: "/worker/agent-home",
  codexHome: "/worker/agent-home/codex",
  store: new FileSessionStore("/private-merlin-state/sessions"),
  onEvent: async event => {
    // Persist this event via the trusted project event store, then publish
    // only to authorized subscribers. The event has mode="live" or "fixture".
  },
  authorizeApproval: async request => {
    // Replace with verified project-owner authorization for the exact
    // approvalId, expectedDigest, actorId and decision. Deny by default.
    return false;
  }
});

if (opened.status === "unavailable") {
  console.log(opened.reason); // Explicitly unavailable; no fixture fallback.
} else {
  const session = opened.adapter.snapshot();
  // Store session.sessionId. Send prompts only with explicit authorization
  // to consume the configured Codex plan/model usage:
  const admission = await opened.adapter.submit("Inspect this isolated project");
  // Later, bind user-directed actions to the active turn ID displayed by the UI.
  // submit("... ", {mode:"steer", expectedTurnId: observedTurnId})
  // submit("... ", {mode:"queue", expectedTurnId: observedTurnId})
  // interrupt(observedTurnId)
  // Admission/interrupt acknowledgement is not turn completion.
}
```

- `snapshot()`: durable session metadata; queue messages are not included in the public snapshot. `providerVerified` is false at setup; it only becomes true after the adapter observes a completed live turn in the current connection.
- `submit(prompt, {mode:"start" | "steer" | "queue", expectedTurnId?: string})`: start a turn if no active turn, explicitly steer a confirmed active turn, or queue for completion. No fallback from unsupported steer to a new prompt. A bound queue is strictly a queue action, never a fresh turn. `expectedTurnId` does not apply to start.
- `interrupt(expectedTurnId?: string)`: reports `requested`, `already-terminal`, or `uncertain`; the actual outcome comes from `agent.turn.completed`, `agent.turn.interrupted` or `agent.turn.failed`. Same-turn cancellation requests while cancel-requested share the first acknowledgement/uncertainty, with no duplicate RPC.
- **Core must require the observed turn ID for every user-directed steer, queue or interrupt.** A stale or terminal bound ID throws the exported `TurnMismatchError` (code `TURN_MISMATCH`) before sending an RPC or modifying the queue. The check uses live state within the serializer, not a potentially stale public snapshot. Optional IDs preserve compatibility for trusted legacy internal callers only.
- `advanceQueue()`, `cancelQueued(id)`: explicit management. An uncertain queued admission must be inspected rather than blindly cancelled/resubmitted.
- `getPendingApproval(id)`: **server-only**, exact approval context (may contain private command details); Core must expose it only to its authorized owner. Public event contains only request metadata. `decideApproval({approvalId,expectedDigest,actorId,decision})`: requires the injected authorization callback. This callback must validate an actual owner decision, not trust a boolean from a browser. Only one-time choices.
- `close()`: disconnect the child. **This does not prove the turn stopped**. Reopen with `resumeSessionId: session.sessionId` and the same authorized scope; the managed worker's Codex history must still exist.
- `onEvent` receives events conforming to the shared v0 envelope. Core allocates sequence numbers and persists/replays events. Event names: `agent.session.created/resumed`, `agent.turn.accepted/started/completed/failed/interrupted/cancelRequested/cancelAcknowledged/cancelUncertain`, `agent.item.started/completed`, `agent.message.delta`, `agent.submission.queued/steered/queueCancelled/rejected/uncertain`, `agent.approval.requested/decisionSent/expired/resolved`, and `agent.connection.disconnected` or `agent.authorization.changed`.

## Fly and authentication qualification

Fly documents a [Codex connector](https://fly.io/sprites/ecosystem/) which uses an explicitly connected user's ChatGPT plan. The gateway retains credentials off the Sprite; requests count against that plan. Connector availability varies by organization. Configure the connector, grant **only the intended Sprite**, and follow its official dashboard usage guidance first. This package does **not** create accounts, sign in, scrape tokens, invent connector URLs, or deploy a Sprite. It launches the CLI **inside** the configured worker; the deployment layer must ensure the supported connector is available there. It does not remotely run the local Dot's Codex.

This adapter uses the [OpenAI Codex app-server](https://github.com/openai/codex/tree/main/codex-rs/app-server), with method shapes checked against the public [v2 generated contracts](https://github.com/openai/codex/tree/main/codex-rs/app-server-protocol/schema/typescript/v2). The protocol is evolving; pin/qualify the installed Codex build before deployment. Use the [official app-server/SDK platform guidance](https://developers.openai.com/blog/codex-as-a-platform).

For the first live demo, qualify the worker authentication separately and run an explicitly authorized tiny synthetic prompt. A successful handshake or model listing is not proof of inference entitlement. The current branch does not claim any live Codex inference, paid account, sponsor connection, or deployment.

## Safety and lifecycle boundary

Do not expose this class as a raw public RPC endpoint. Core authenticates the project and authorization, starts the worker with trusted paths/configuration, enforces one session owner, scopes all event subscribers, protects approved requirements, meters usage, and applies explicit external-action approvals. Generated applications remain separate from the trusted host.

Dedicated worker and Codex homes are required. The spawned process receives a small environment plus explicit operator provider configuration, not the Core environment. Thread admission requires a verified workspace/read-only sandbox, network disabled, explicit user approval policy, and the expected working directory and home. App-server's command sandbox alone is **not** an isolation boundary against hostile code with access to a shared OS; use a dedicated restricted Sprite/VM and keep provider credentials off the worker (the Fly gateway is preferred). Do not use a local account with shared sessions or exposed credential files as a multi-user service.

The session store retains queued prompts to recover intended work; place it on protected durable storage outside the repository and outside generated artifact access. Event payloads intentionally omit command text, raw tool output, diffs and arbitrary file paths. The assistant-message text option is not a secret-redaction system and is off by default.

Resume reconciles the owned app-server thread status/turn history, not arbitrary filesystem records. Replay is best effort: when history cannot establish the last turn, the session is uncertain and new prompts are blocked. Lost responses are never treated as proof of success. Future work includes paginated history reconciliation, cross-process lease fencing, durable event cursor reconciliation, file-change diff approval UX, adapter-specific provider budget enforcement, and qualified ACP integrations.

## Verify locally without model usage

```sh
cd packages/agent-adapters
npm install --ignore-scripts
npm run typecheck
npm test
```

Tests use a deliberately named synthetic app-server subprocess over real stdio that writes a synthetic HTML artifact, emits observable events, and persists synthetic thread state. The fixture entry point is separate (`@agent-merlin/agent-adapters/testing`) and always emits mode=fixture. Do not present its outputs as Codex work.

Validated on Node 24.24.0: TypeScript typecheck and 19 local tests pass, covering transport/auth gating, artifact event mapping, private-content filtering, turn-bound queue/steer/interrupt races, duplicate/uncertain cancellation, durable resume and unauthorized scope denial, approvals/expiration, unsupported methods, uncertain admission, disconnected states, and malformed protocol messages. The installed Codex CLI 0.172.0-alpha.2 generated its schema in an isolated directory without inference. An additional **real, signed-out app-server handshake** in a new empty dedicated home correctly returned authorization unavailable; it never submitted a prompt.

## Bounded host extensions

A trusted in-process caller may pass a synchronous `beforeConnect` fence for the transport and thread admission and a `beforeDispatch` fence to submit or interrupt. A false result or exception prevents that effect. A start can require `expectedPreviousTurnId` (including explicit null) in addition to an empty active turn and queue. This differs from `expectedTurnId` on steer and interrupt. Keep scheduled follow-ups in Intelligence until the exact predecessor is eligible. An adapter queue cannot retain a transient grant callback. Never deserialize a callback from client data.

Private schema 1 snapshots may additionally include `interruptTurnId`, `pendingStart` and `observedTotalTokens`. An unacknowledged interrupt stays pending across a disconnect and exact active-turn resume. Duplicated, conflicting or missing history leaves the adapter uncertain. Rejoining an active thread can establish activity without proving the identity of a lost command. Core still requires the exact durable receipt before resolving that command.

The additive agent event `agent.turn.usage` carries `turnId` and `threadTotalTokens` alongside the existing scope fields. It is the greatest observed [thread token total](https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/schema/typescript/v2/ThreadTokenUsage.ts) for the attached session, never a bill or a fresh per-turn charge. Ignore lower, duplicate, foreign and late samples. Missing usage stays unknown. Use an independently enforced provider allowance before live work. A bounded notification backlog disconnects on overload. Reconcile from the owned thread and Core receipts before proceeding.


## Optional owner-only Codex quota observation

The existing authorized `CodexAdapter` may be queried in-process with
`readQuota(ownerGuard)` and `quotaSnapshot(ownerGuard)`. The trusted host must
provide a fresh synchronous fence for the exact owner and managed session on each
call. This is not exposed as a public route. A supported ChatGPT account can
report primary and secondary Codex windows using the documented
[app-server rate-limit interface](https://learn.chatgpt.com/docs/app-server).
API-key and other account types report unsupported, not unlimited. A missing,
malformed, expired or disconnected reading is unknown/stale; reaching a
reported reset time does not establish that capacity has actually reset.

Only bounded numeric Codex window data are held in memory. No account identity,
credit details or raw provider response is persisted or published to event
subscribers. Provider account-change notifications invalidate the observation,
including in-flight reads. One explicit read can receive subsequent
rate-limit updates while the original fence remains valid. No poller,
credit-reset redemption, new login, turn admission, automatic resume or
dispatch is added. Existing owner authorization and independent live
usage-budget enforcement remain mandatory. The new tests exercise only offline
synthetic app-server and parser behavior.
