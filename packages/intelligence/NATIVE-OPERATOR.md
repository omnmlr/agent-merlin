# Managed Codex host · operator qualification

**Live inference, actual connector and Sprite deployment are NOT RUN.** Only a separately authorized operator may proceed on an existing isolated worker. The current release qualifies the synthetic process and actual browser workflow locally. Use [the owner API](ORCHESTRATION-API.md) for that walkthrough.

## Before enabling anything

1. Confirm project ownership, intended account and the exact Sprite with the owner. Require their own independently confirmed API-key-backed provider entitlement (`credentialSource: 'owner-api-key'`); see [BYOK setup](../../docs/bring-your-own-key.md). Merlin does not supply a shared key. Follow the official [Fly connector guidance](https://fly.io/sprites/ecosystem/) and [supported Codex app-server protocol](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md). Require a documented API-key-backed Fly model connector with a Codex-compatible transport, a dedicated non-personal worker home, and its own Codex home beneath it. Independently qualify the provider and installed app-server integration; the separate ChatGPT-plan Codex connector is not an API-key-backed entitlement. Do not import a desktop session, provider tokens, shared CLI history or an untrusted build. The worker must see no personal or unrelated files, credentials, browser sessions or sensitive Core storage. Enforce isolation at the operator sandbox/VM level. Directory checks alone cannot isolate hostile code on a shared OS.
2. Require an explicit separate spend/usage authorization for the smoke test. The connector or an independent operator boundary must actually enforce duration, per-instruction and total usage ceilings and stop work when the grant expires. If such enforcement is unavailable, **leave live mode disabled**. Emitted token totals are observations only. Intelligence reserves worst-case units before each submit or steer, including lost responses. It never refunds on ambiguity. Session open, resume, control and approvals still require operator authorization.
3. The existing tenant service creates a dedicated Core project with a scoped owner. Use local durable private directories (0700) for Core, Intelligence, adapter state, and each worker workspace and home. Keep these disjoint from one another, staging, the trusted checkout and personal home. No symlink aliases. Reserve unique resource IDs per checkout/branch, or the same ID for workers whose edits could conflict. Use a trusted native absolute executable named `codex`, outside the worker directories. Confirm the installed release and its permission model before qualification.

## Dry run

Read the exact [NativePlan, NativeOperator and lifecycle types](../../apps/server/src/native-host.ts). The optional descriptor is a regular, user-owned 0600 JSON file of at most 16 KiB outside the checkout. The schema is closed. It contains deployment-local identifiers, directory names, an explicit `merlin.native/v1` opt-in, fixed worker capabilities (`website` or `audit`), budgets and connector attestations, including the required literal `connector.credentialSource: 'owner-api-key'` and a non-secret operator-issued UUID v4 `connector.credentialBindingId` for that exact connector/key configuration. The operator must independently check the UUID against its private configuration and reattest the same binding on resume. Older descriptors without that field fail closed; do not rewrite a historical journal to change its bound connector. Never put credentials, command arguments, provider environment variables or policy programs in it.

```sh
npm run agent:preflight --workspace @merlin/server
npm run agent:preflight --workspace @merlin/server -- /absolute/private/worker-plan.json
```

The first command should report disabled. The second checks a pre-existing installation locally. It does not start a listener, acquire the scheduler, launch the CLI, inspect account files, call the connector or infer entitlement. `configured` still requires an operator. An old lock, unowned project, unsupported configuration or divergent grant fails closed. See the [denial tests](../../apps/server/test/native-host.test.ts) for a fully constructed synthetic descriptor with no executable provider.

## Explicit launch contract

The deployment owner supplies the existing external authenticator with exact tenant and owner ceiling, a revocable background grant (`current` plus fresh `refresh(signal)`), a fresh owner API-key-backed account and hard-quota attestation (`confirmEntitlement`), and an independent policy decision for each exact operation (`authorizeOperation`). These are typed in-memory callbacks. No JSON setting can substitute for them. Checks must deny by default. A provider command decision must also have the existing one-use owner review for the exact digest. Deny unsupported file, network, session-wide, credential and external-action requests. Never install an always-allow callback.

```ts
import { startNativeHost, type NativeOperator, type NativePlan } from '@merlin/server/native-host';

export async function runAuthorizedWorker(plan: NativePlan, policy: NativeOperator, signal: AbortSignal) {
  const result = await startNativeHost(plan, policy, {signal});
  if (result.status === 'unavailable') return result;
  // Register only with the existing authenticated local ingress.
  // The operator owns graceful shutdown and must await host.stop().
  return result.host;
}
```

Listening is loopback-only. No fixture fallback, raw prompt route, arbitrary worker location or live executable artifact publishing. The ordinary standalone CLI remains disabled/fixture-only. On restart the original grant may resume **already authorized queued decisions**. Check those decisions and the remaining budget before starting. A valid external owner must use the scoped API to reattach a known detached session. An unresolved receipt never leads to a new submit.

## One bounded future smoke test

- Use a disposable local project and an expressly confirmed, minimal budget. Set one worker, one task, one concurrent turn, one instruction, a bounded input size, a short duration and hard usage limits pre-agreed with the owner. Confirm readback and resume ceilings. Permit only the chosen project's exact session-open and audit submit. Retain explicit emergency interruption. Deny all command approvals for the smoke.
- Record the mode and fresh status. Submit a single typed audit order with that exact sequence and revision. Observe actual `agent.session.created`, turn admission, attributed activity and a terminal event. Check the owned thread and observed usage against the independent connector accounting. A configuration pass, account read, handshake, timeout, response acknowledgement or fixture result does not qualify live inference. Keep redacted results separate from the synthetic run.
- Stop on mismatch, unexpected permissions, uncertain outcome or a quota boundary. Inspect the task cursor and the exact durable receipt. Use explicit, scoped interrupt only for a known running turn. Close via `await host.stop()`. Child detachment does not prove cancellation. Confirm provider state independently before releasing a worker.

## Crash recovery and dependencies

Stop all writers. Restore the Core SQLite database (including its WAL), private Intelligence journal and adapter session directory as one coordinated backup. Preserve the registration, home binding, dedicated worktree and authorized native history. Do not replace the journal, change the ceilings, drop a lease on a timer or retry an unresolved command. A surviving `.merlin-managed-core.lock` requires deliberate operator review of the old process and its worker. Preserve evidence and follow the existing managed-session recovery procedure before opening a new writer. Once reattached, compare exact IDs and read back the historical admission within budget. Unknown stays unknown when evidence is incomplete.

Outstanding external work includes actual provider entitlement and hard quota enforcement, secure Sprite isolation, authenticated ingress, real deployment and operational monitoring. Live review of untrusted creative artifacts needs a separately qualified execution and publication authority. Microphone/voice transport, sponsor connectors, UI and hosted CI qualification remain independent lanes.
