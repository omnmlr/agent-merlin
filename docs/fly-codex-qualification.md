# Qualify the Fly Codex connector for managed Merlin

**Status: documented connection path; live connector, inference and Codex
session control not qualified.** No OAuth connection, model request or
additional allowance is required to read this runbook.

The official [Fly Codex connector guide](https://fly.io/sprites/ecosystem/#use-sprites-with-codex)
describes a ChatGPT-plan connector. The gateway retains the account credential;
only an approved Sprite receives access. Requests count against the user's
existing plan. This is different from Fly's API-key-backed OpenAI connector,
and it does not grant Merlin the user's existing conversations.

## 1. Owner and project selection

The owner first chooses the exact project and intended Codex runtime. For a
hosted Merlin worker, register only that project's reviewed checkout on its
dedicated Sprite. Keep the worker home and its Codex session storage distinct
from private Core state, other project files, personal accounts and artifacts.
Existing cloud Codex threads are not imported by account sign-in.

The owner explicitly approves the intended connector, project, Sprite and
requested use of their ChatGPT plan. A choice to connect is not approval to
run a test prompt, spend credits, redeem usage resets, or steer another task.
If another task is using the user's allowance, pause qualification here.

## 2. Connect only through the official dashboard

On the intended Fly organization, open Sprites → Connectors → Add connector
and choose Codex if available. The owner signs in using the official ChatGPT
flow. Review the connector's access settings; turn off broad Sprite access
and grant only the intended dedicated Sprite. If names or labels are used,
confirm that the rule matches exactly that Sprite and no others.

No account token, auth file, API key or browser cookie is needed in the
Sprite or in Merlin. Never copy a personal Codex session or credential there.

## 3. Inspect only the authorized connector's documented interface

After connection and access approval, use the official
[Sprites 2 discovery procedure](https://docs.fly.io/sprites/sprites-2/connectors)
in that Sprite:

```sh
sprite-env connectors find codex
```

Or from the owner's authorized Fly CLI (replace the exact Sprite placeholder):

```sh
fly sprites connectors find codex -s <exact-merlin-sprite> --json
```

These are discovery/metadata operations, not model requests. If discovery
reports restricted, available, none, multiple ambiguous accounts, or an
unexpected provider, stop and resolve with the owner. Do not hunt for another
account, grant extra connector scope, or run arbitrary alternative routes.

For a connected HTTP connector, locally review the exact
`connector.gateway_base_url` and `connector.usage_snippet` supplied by Fly.
The documented internal gateway differs between Sprite generations; use only
the actual supported version and route. The gateway itself adds authorization,
so do not add an Authorization header or paste account credentials.

**Important:** public Fly Codex connector docs do not specify the exact
forwarded HTTP paths, request/response wire contract, streaming semantics, or
an enforceable per-task budget. They explicitly direct the operator to the
connected connector's usage example. An actual scoped connector result and
its official usage contract are therefore required before implementation.
Do not infer the Codex route from an OpenAI or OpenRouter connector, execute
returned snippets as shell commands, or treat a configured state as proof
of real inference.

## 4. Qualify a separately bounded managed adapter

Merlin already has an official [Codex app-server](https://learn.chatgpt.com/docs/app-server)
adapter, but the current native operator in
[operator qualification](../packages/intelligence/NATIVE-OPERATOR.md)
requires independently verified API-key-backed entitlement. A ChatGPT-plan
connector must get a **separate explicit entitlement mode**, not masquerade as
an API key. Preserve the existing scope, queue, exact turn IDs, owner approvals,
sandboxing and deny-by-default operation policy.

Before enabling a live plan-backed worker, verify with official connector
documentation and the exact installed app-server release:

- The advertised gateway really supports the appropriate Responses protocol,
  including the required streaming transport and chosen model; if it does not,
  do not invent an adapter or undocumented auth workaround.
- Authentication is performed solely by the gateway, with no user token
  forwarded from the browser, worker files or app-server process.
- The dedicated project/worker binding and explicit user usage authorization
  are enforced for every operation, independent of any model's output.
- There are independently enforced practical usage ceilings and an expiry.
  ChatGPT usage settings and official Fly usage telemetry are useful evidence,
  but an elapsed reset timer and lagged metrics alone cannot prove an available
  quota or an enforceable spending cap. Fail closed if no suitable bounded
  authorization is available.
- Use a new, disposable Merlin-owned thread in the approved project. Only
  after separate user approval for one small inference test and availability
  of the intended quota, run the connector's official usage example and verify
  actual completed output and its attributed source. Do not do this while an
  existing priority task needs the user's allowance.

Once independently qualified, the existing managed lifecycle can be connected
through the authenticated Merlin workspace for desktop/mobile voice and
reviewed task controls. The current private preview remains a separate
read-only/reviewed surface. No unreviewed production modifications, generic
remote command endpoints, model-granted permissions or cross-project session
access are implied by this plan.

For a local existing Codex thread, the distinct
[owner-reviewed local context handoff](local-codex-context.md) works without
a provider inference request, subject to the installed app-server interface.
It does not continue the original cloud or active local task.
