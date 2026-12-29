# Bring your own API key (BYOK)

Merlin ships **no bundled model key or free model entitlement**. Actual model
use is disabled by default. The public preview and local fixture require no
model account precisely because they do not perform model inference. Nothing
automatically falls back to a maintainer key, another account, a paid plan, or a
mock reply advertised as live.

## Self-host (operator setup, no secret in Merlin)

The supported live managed-worker architecture is a dedicated, isolated Codex
app-server worker with a scoped Fly connector, a trusted external owner identity,
and a separate live operation authorization policy. This is an operator-facing
configuration, not a public web key-entry form. The managed worker and model
transport must still be qualified on the actual host; no live provider workflow
has been verified in this release.

1. In your own provider account, obtain an eligible, project-scoped inference
   API key. Check the provider's availability, terms, billing and enforceable
   limits. Obtain explicit authorization before spending or making inference
   calls. Merlin cannot promise a provider is free.
2. Sign into your own Fly organization and add the provider's documented
   [native model connector](https://fly.io/sprites/ecosystem/).
   For example, the OpenAI connector holds an OpenAI project API key off
   the Sprite and exposes its Responses API. The Amazon Bedrock connector
   uses a Bedrock API key and supports Ergo. Neither is qualified with
   Merlin yet; their wire protocols and exact configured model must be
   compatible with the installed Codex app-server. A Chat Completions-only
   key is not necessarily a Codex-compatible Responses transport.
   Use only a supported provider/transport after independent qualification;
   do not translate credentials or invent a compatible endpoint.
3. Grant only the dedicated managed-worker Sprite access to the connector
   (turn off organization-wide access). Use the gateway's supported worker
   configuration. The key stays in Fly's control plane; do not copy it to
   the workspace, environment, plan, private Core database, browser, generated
   artifact or logs. No public key-entry or proxy endpoint is exposed.
   Do not grant the artifact runner access.
4. Follow the [live native operator contract](../packages/intelligence/NATIVE-OPERATOR.md)
   with the existing authenticated project/owner, bounded worker directories,
   expiry and independently enforced quota. In the private descriptor,
   include the non-secret literal `connector.credentialSource: 'owner-api-key'`
   and a random non-secret operator-issued UUID v4 `connector.credentialBindingId`
   bound to the exact connector/key configuration in the operator's private
   deployment records, along with the existing connector and budget fields. The operator's
   `confirmEntitlement` must independently verify the designated owner's
   actual API-key-backed connection, binding and quota; the literal and UUID
   alone are not permission, do not verify possession, and cannot enable
   inference. Issue a new binding ID for a changed configuration; a historical
   journal cannot resume under a different ID. Do not derive this ID from a key.

Check the operator installation without running inference:

```sh
npm run agent:preflight --workspace @merlin/server
npm run agent:preflight --workspace @merlin/server -- /absolute/private/worker-plan.json
npm run agent:preflight --workspace @merlin/server -- --explain /absolute/private/worker-plan.json
```

Without a descriptor, preflight reports disabled. A valid descriptor can
report configured, with inference explicitly NOT RUN. Missing or non-owner
credential source, stray key material, unsafe scope or invalid quota fail
closed. An existing journal remains bound to its original installation.
Do not rewrite the journal or resume it with changed credentials or
provider configuration. The trusted in-process operator still has to
independently authorize and bound a real model operation. Use the operator
runbook's separate smoke-test procedure only after all prerequisites are met.

The optional `--explain` flag adds one fixed diagnostic code to the same JSON response; normal output and exit status are unchanged. Never paste descriptor contents or provider credentials into a support request. The code alone points to the next local check:

| Diagnostic | Next check |
| --- | --- |
| `disabled` | No enabled plan; do not infer that any provider is available. |
| `invalid_arguments` | Use `--explain` first, followed by at most one absolute descriptor path. |
| `descriptor_path_invalid` | Verify a canonical, absolute path, without aliases or symlinks. |
| `descriptor_file_invalid` | Check that the descriptor is a bounded, regular, private, singly-linked file owned by the current operator. |
| `descriptor_json_invalid` | Validate the private descriptor's JSON syntax locally. |
| `owner_api_key_required` | Verify the owner's API-key-backed connector policy; do not insert credentials into the descriptor. |
| `invalid_plan` | Compare the closed plan schema with the operator runbook. Remove unsupported fields. |
| `local_installation_invalid` | Review the documented local storage, connector binding and quota, ownership and durable journal requirements. The detail is deliberately not identified individually. |
| `operator_authorization_required` | The local checks passed. Actual model inference and entitlement verification still require an authenticated operator. |

This diagnostic mode is not an entitlement check, does not probe a provider, and does not emit descriptor contents, paths, identities, account details, binding IDs or exception messages. It cannot enable model inference or change a rejected result.

## Judges' demo

The fixture remains available to review the interaction without a key.
A real judge allowance would require a separately provisioned, isolated
judge-only installation, verified authorized access, provider terms permitting
the hosted demo, a hard inference cap and expiry, and explicit operator
approval. No shared-demo path, bundled key, default paid provider, public
anonymous inference, or per-user browser key vault is implemented here.
After judging, the separately provisioned credential and deployment can be
revoked; this self-host BYOK contract does not change. No claim of a live
judge demo is made.

## Owner conversation and voice (direct BYOK)

An operator can now enable the ordinary authenticated owner conversation UI by
starting Core with:

```sh
MERLIN_BYOK_MODE=owner-ephemeral
```

This is an independent, direct provider transport for replies, **not** the
isolated managed Codex worker or a native Fly model connector. It does not
require WorkOS for a loopback development installation. Remote key entry
requires the authenticated HTTPS browser deployment; do not expose a local
fixture bearer or forward local fixture ports to the public internet.
The standalone public fixture remains model-disabled.

In the actual authenticated workspace, open Workspace options → Model settings.
Select OpenRouter, OpenAI, or Google Gemini, enter a model ID that is available
on your own account, enter your own API key, and acknowledge provider data
sharing and possible charges. Configuration does not call the model. Choose
**Send test reply** to make one explicit request, or start talking. The key and
bounded conversation exist only in the Core process for this exact
owner/tenant/project connection, expire after 30 minutes, and are removed on
disconnect or server shutdown. The password field is cleared after submission.
No key appears in URLs, public status, project events, or the database.
This memory-only implementation is not a persistent vault. Deploy Core only
in an environment you trust and configure an actual provider spending cap:
Merlin limits connection attempts and response size, but cannot guarantee an
API provider will not charge for an interrupted or timed-out request.

For host integration, enable `ownerModel:{enabled:true}` in the trusted
`createCoreServer` options. The exact authenticated owner routes are:

- GET `/api/projects/:projectId/model/status` — passive state, no model request.
- POST `.../model/configure` — `{provider,model,apiKey,confirmDataShare:true,confirmCharges:true}`.
- POST `.../model/reply` — `{message,selection?}`; selected object context is
  independently resolved from the current canonical surface or current
  private, owner-authorized preview focus. No user-supplied provider endpoint.
- POST `.../model/cancel` and `.../model/disconnect` — empty object.

All calls are scoped to the current authenticated owner and project.
There is one in-flight request per connection, a 20-attempt limit, a maximum
512 output tokens, a 35-second timeout, a bounded recent conversation, and
no automatic retries or model fallbacks. Object-specific turns are not added
to the reusable generic conversation context. The reply path is deliberately narrow: model output cannot invoke tools,
approve actions, or mutate a project. It can suggest one inert local preview
highlight on the currently verified owner-selected object. The owner must
explicitly confirm the exact suggestion before the browser draws the highlight. Credentials go only to the chosen fixed provider endpoint (see
[OpenRouter Chat Completions](https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion),
[OpenAI Chat Completions](https://platform.openai.com/docs/api-reference/chat/create),
[Gemini text generation](https://ai.google.dev/gemini-api/docs/text-generation)).
The model status distinguishes a configured connection from a real reply
validated by Core, and the injected test transport never supplies live
verification. Local transport tests verify admission, provider request shapes,
bounded history, cancellation and error handling; they make no paid
provider request.

### Reviewed local preview actions

When the user has selected a visible object in the independently verified,
private owned-project preview, they may ask Merlin to highlight it. Only this
fixed action can be suggested. The model is never given the private focus
token, a DOM selector, a writable path, a command, or an executable tool.
A structured suggestion carries a short-lived, single-use proposal ID.
POST `.../model/confirm-action` with `{proposalId,confirm:true}` only after
the authenticated owner taps the displayed confirmation. Core checks the
current owner, project, exact pending proposal, and the current verified
focus again. The returned receipt matches the preview's current focus
identifiers; the browser renders a highlight only if those still match its
observed focus. The overlay is local and reversible. It neither changes the
approved project nor its source files, performs a network side effect, nor
claims a production edit. Focus/preview invalidation, expiry, a new model
turn, disconnection or a replay prevents admission.

The local Chromium preview test obtains a real independently measured
button focus and passes it through the actual authenticated model and
confirmation HTTP routes using an explicitly synthetic provider response.
No provider or production app receives a request during that test.
