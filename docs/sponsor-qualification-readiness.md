# Box, Pinecone and Sprites sponsor qualification — exact candidate audit

**Scope:** source inspection against integrated candidate
`9a7bc53bc03a74bd0c3de0d191cd645fd2b1fd07`, 2026-12-27.
**Status:** fixture-backed adapters already exist; live acceptance remains HOLD.
This read-only source and current official-document review adds no adapter,
gateway, account operation, credential, external provider call, deployment or
charge. The environment disconnected during attempted local verification, so
this document does not claim a fresh test or production build on this SHA.
No code or test behavior changed. Existing checkpoint reports and tests are
evidence for their respective source, not a new execution by this audit.

## 1. What is already real in the repository

| Provider | Implemented contract (not a mock-only provider interface) | Existing fixture evidence |
| --- | --- | --- |
| Box | [BoxArchive](../packages/integrations/src/box.ts) actually builds exact bounded multipart payload, does metadata read-back, validates file identity, direct parent, size and provider SHA-1, stores SHA-256 pin, then verifies retrieved bytes. Dedicated non-root folder and project/tenant scope are required. No version overwrite, arbitrary link, or redirect-following. | [Adapter tests](../packages/integrations/test/integrations.test.ts) cover multipart framing, upload limits, corruption, redirect denial and exact ranged download. [Workflow tests](../packages/integrations/test/workflows.test.ts) cover immutable pin, parent/revision/canonical digest, uncertain write fences; [Core tests](../apps/server/test/sponsor-host.test.ts) exercise authenticated HTTP and persisted SQLite. |
| Pinecone | [PineconeMemory](../packages/integrations/src/pinecone.ts) actually constructs document upsert/search payloads, derives a deterministic tenant/project namespace and record ID, requires an approved correction/tool record, bounds queries/batches and validates returned namespace, scope, kind, count, score and ID. [Workflows](../packages/integrations/src/workflows.ts) revalidate against current canonical records at release. | Adapter tests cover approved scope, filters, response and denial; workflow tests cover canonical current approval, stale/revoked/forged hits, budget and one-shot admission; Core tests exercise grants and durable state. Synthetic similarity is lexical, not actual semantic embedding. |
| Fly Sprites | [FlySpritesClient](../packages/integrations/src/fly.ts) implements restricted trusted operator lifecycle/checkpoint reads and bounded state transitions. [Infrastructure](../infra/sprites/README.md) has an offline planner and a pinned-release fixture; exact one-Sprite plan is [separately scoped](../infra/sprites/SINGLE_SPRITE_QUALIFICATION.md). | Actual local subprocess/fixture tests and synthetic lifecycle response checks; no inferred live provisioning. An owner-operated private trusted host and a separate generated-code runner are distinct boundaries. |

The [sponsor host integration report](sponsor-host-integration.md) and
[sponsor operator report](sponsor-operator-integration.md) already describe
local acceptance counts with exact source context. Neither qualifies a real
account or live connector. The smallest next **meaningful** work is a
qualified native operation through this existing authority; duplicating a
second Box/Pinecone adapter would undermine the same approval, durable
budget and provenance fence with no new sponsor capability.

### Important product limits at the exact candidate

- The low-level Box adapter has 50 MiB framed upload limit and bounded
  range retrieval, but the Core owner-approved upload path caps decoded
  artifact input at **80 KiB** or smaller configured cap; workflow caps
  differ. Do not promise storage of raw downloaded film assets or whole
  renders in the current deployed product. A minimal judge proof uses a
  small committed text/SVG artifact with current verified revision. Larger
  assets need a separately designed and reviewed bounded streaming
  admission tied to canonical source bytes, explicit approval, digest,
  quota and immutable pin; not an arbitrary file/URL uploader, and not
  simply raising a JSON parser limit.
- The low-level Pinecone adapter has asset/correction/tool record types,
  but canonical Core export/search currently handles **approved requirement
  corrections only**. It does not autonomously retain arbitrary project
  files, all worker knowledge or prompts. To expand, first create canonical
  approved artifact metadata summaries or vetted tool catalog grants, then
  re-use the same workflow/revocation checks, avoiding raw code, user
  transcripts, secrets and untrusted tool execution. This source already
  demonstrates the minimum correction continuity use case; no new provider
  call or orchestration is implied by retrieval.
- Pinecone describe is identity/status only, not schema verification;
  successful upsert is acknowledged, not an independently observed fresh
  search result. A prior response must never become permission to use
  an expired approval later. Local revoke suppresses application access;
  provider-side data is not erased by this action.
- The existing low-level Box archive and Pinecone memory are not direct
  client capabilities. Core takes trusted canonical records, not
  user-supplied provider identifiers, and requires current effective owner
  role. Native connection settings and provider keys must never be
  forwarded to browser or agent-generated preview.

## 2. Current official interface check (documentation only)

- [Fly Sprites connector documentation](https://docs.fly.io/sprites/sprites-2/connectors)
  describes account-specific discovery, access policies and a gateway that
  attaches provider credentials. A discovery label alone is not a data-plane
  receipt. A restricted or ambiguous result is a reason to hold and notify
  the authorized admin, not route around access controls.
- [Fly native ecosystem notes](https://fly.io/sprites/ecosystem/) confirm
  Box's OAuth grant includes broad read/write and the gateway does not
  itself scope to a folder. The native limit is 50 MiB per multipart upload,
  64 MiB response per download; chunked upload and provider-side delete
  are not available through this connector. Therefore a dedicated demo
  account/folder plus app-level exact authority is necessary, and any
  separately authorized cleanup must use the provider's allowed admin UI.
  See [Box direct upload](https://developer.box.com/guides/uploads/direct/file)
  and [file resource](https://developer.box.com/reference/files-resources).
  Upstream Box direct API examples are not the Sprites gateway path.
- [Fly Pinecone integration](https://fly.io/sprites/ecosystem/) identifies
  API-key configuration and index-prefixed gateway requests. Document API
  uses version 2026-10; the gateway resolves the index host. The account
  dashboard may differ in supported connectors due to rollout. Review the
  intended index and schema before considering actual calls.
- [Pinecone document upsert](https://docs.pinecone.io/reference/api/2026-10/data-plane/upsert_documents)
  identifies embedded text as metered, including retries, and eventual
  search availability. Use exact bounded records and avoid retry loops.
  [Document search](https://docs.pinecone.io/reference/api/2026-10/data-plane/search_documents)
  defines query and scoring structure. Native acceptance still needs
  real schema/embedding/search behavior; a healthy control-plane response
  and fixture lexical matches are insufficient.

No provider accounts or credentials were inspected. Prices, actual credit
balance, plan, schema, grant state and storage/usage entitlements are
unverified.

## 3. Future owner-gated native qualification: one bounded proof per provider

This is a manual acceptance register, not runnable deployment instructions
or permission to change access policy, create paid storage, create an index,
initiate a model call or use third-party data. The owner's no-new-charge
instruction is controlling. Each provider has independent allowance and
billing. Gross and net spend must both remain zero until an explicitly
approved quantified window; do not infer free usage from a credit headline
or a successful account sign-in. Check official account plan, usable
balance, expiry, billing/overages, retention, existing consumption and
cleanup authority separately for Fly and each sponsor. Incomplete evidence
means HOLD, not trying another account. Do not activate auto-renewal or
recreate credentials. The existing private Sprite qualification plan
remains a distinct gate. Keep permanent project services separate.

### General admission

- Confirm current exact reviewed commit and regenerate the pinned release
  archive, offline install/build/tests and protected staging fixture before
  any provisioning. WorkOS identity/HTTPS origin and current owner/tenant/
  project membership must be independently live-qualified in a dedicated
  staging database; the existing fixture authentication cannot be used
  with native connectors.
- Select exactly one already approved trusted Sprite and connector account
  in the approved org. Only the trusted host may have that connection;
  generated code and runner must not be granted it. Confirm native provider
  visibility and no other project access in the owner-approved account; no
  public gateway, arbitrary URLs, unverified credentials or direct API
  fallback. Review current provider limits and private operator binding.
- Use the existing validate-only staging configuration, with live dispatch
  disabled, exact approved scopes and separate logical-operation ceilings
  before considering enabling the minimum single operation set. Logical
  limits do not guarantee monetary caps. No automatically enabled health
  inference, background poll, connector test button or retry that could
  consume usage. Do not let Astra dispatch native operations on its own.
- Keep a private evidence row for each actual attempt: exact source commit,
  provider/operation, time, identity scope, request ID+revision+approval,
  content digest (if applicable), explicit mode, durable readback status,
  observed provider usage and before/after balance (without raw content
  or credentials in public repo). If any operation fails or is uncertain,
  stop, reconcile the existing request without retrying with a new ID,
  and report the actual milestone. No ambiguous success.

### Box — small artifact archive and restore

Owner must authorize an actual dedicated Box account OAuth; provider
permissions and target non-root folder must be verified through owner
dashboard/approved connector. Never approve broad account/file access
for generated code. Confirm storage/billing and actual allowed byte cap.
Use one innocuous synthetic asset (e.g. small reviewed SVG or text file)
whose canonical revision and byte digest are independently known. The
existing Core paths documented in [server README](../apps/server/README.md#sponsor-host-authority-box-pinecone-deepgram)
are the only admitted flow: current verified surface and exact artifact
approval, archive with that revision, retrieve using the durable pin
through a separate approved logical read. No unrelated data. Require
actual provider metadata and returned bytes to validate folder, ID, name,
size and hash; validate private evidence and exact current scope, never
an arbitrary Box link. Reopen after reload and compare retrieved SHA-256
to the source. Foreign tenant/revoked owner and mismatched references must
be rejected locally without a provider request. Record provider usage
independently. Do not claim asset recovery on an upload acknowledgement
alone. Local revoke does not delete the provider item; authorized
provider cleanup is a separate action.

### Pinecone — one approved correction survives revisiting the project

Owner must authorize an existing dedicated Pinecone project and scoped
connector key via official flow. Ensure actual compatible document
schema with hosted embedding field `body`, expected type and model,
and no existing personal items; no create-index, hidden fallback to
legacy vectors, unreviewed model substitution, paid rerank or inference.
Check quotas and usage terms for both upsert embedding and semantic
search. If no eligible index, HOLD until explicitly authorized.

The canonical source must be an approved project requirement with a
distinct export grant, such as a synthetic design correction mentioning
a unique phrase. Use the existing Core approved memory/index path once.
The receipt must label provider response validated and accepted, not
fresh search. Within the approved test window perform only the single
separately authorized bounded search after indexing has had time to
settle; if it is not yet visible, record that and stop rather than poll.
Require actual expected source/revision returned under the derived
namespace and tenant/project, current Core approval at release, and
a private operation receipt. Revisit the project and demonstrate how a
retrieved current correction informs a proposal without letting the
result authorize or execute a tool. Known stale/revoked data must fail
local use. Foreign namespace/tenant and forged identity fixture tests
remain the negative checks; do not retrieve another real tenant's data
as a test. No remote deletion implied by local revoke.

### Fly — trusted host and actual continuity

Require the separate exact [one-Sprite qualification](../infra/sprites/SINGLE_SPRITE_QUALIFICATION.md)
and account-budget checks, re-pinned final candidate, approved private
host controls, absence of unrelated resources, static reviewed source
only, and no automatic scale-up/extra Sprite. Untrusted runtime workloads
require their own separately approved distinct runner; no shell authority
is implied by connector or lifecycle adapter. If a stored artifact or
memory record is shown after reopen, distinguish real provider persistence
from in-process fixture data. Only after owner-approved bounded native
operation returns private evidence and usage is verified can a sponsor
demo say that operation was live. Cold stop/cleanup and residual storage
billing must be verified by the authorized operator.

## 4. Acceptance matrix

| Gate | Evidence needed | Audit status |
| --- | --- | --- |
| Exact source adapters + negative fixture contracts | File inspection, scoped workflow and Core test definitions | Present, not re-executed by this audit |
| New build/test | Fresh offline install, typecheck, package tests, root build and Core tests at final candidate | NOT RUN: environment unavailable |
| Owner-approved no-charge window | Fresh account/credit evidence and bounded cost; no unexpected metering | HOLD |
| WorkOS/private HTTPS and isolated host | Real authenticated staging owner, current authorization, exact trusted runtime and native connection | HOLD |
| Box provider quality | One scoped archived item + independent pinned readback and usage | HOLD |
| Pinecone provider quality | One granted current correction + actual bounded semantic retrieval and usage | HOLD |
| Fly continuation and cleanup | Actual scoped host/usage lifecycle and residual billing verification | HOLD |

Reproduction for a connected local test-only execution environment:

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
npm run typecheck --workspace @merlin/integrations
npm test --workspace @merlin/integrations
npm run build
npm test --workspace @merlin/server
npm run test:sprites
```

Run from a disposable exact candidate checkout without provider
credentials or native connector configuration. Do not substitute old
test counts, build-only success, provider availability flags, screenshots,
or synthetic receipts for real qualified data-plane results.

