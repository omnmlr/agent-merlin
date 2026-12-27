# Selected-element design agent: bounded proposal and evidence contract

**Status:** a working deterministic planner, review binder and independent, read-only verifier. This package does not apply a project edit and does not qualify a live hosted agent. It has no provider, tool dispatch, arbitrary code, external commands, project mutation, permission grant, or automatic retry.

The intended first owner workflow is useful on a real structured design project: select one measurable element, state a size change with what must stay unchanged, review the exact proposal, receive an atomically committed edit receipt from the trusted host, and independently verify the rendered result. Example: “Set width to 180px and keep height.” The agent grounds the target, captures its measured baseline, compiles retained constraints, asks for a precise choice when ambiguous, and checks objectively that the candidate meets the request rather than trusting a success message. This is bounded deterministic intelligence, not an LLM claim.

## Public package APIs

All inputs below originate in the trusted, authenticated project host. Client-supplied roles, measurements, approval events, receipt hashes, and claimed artifact paths must never be accepted as proof of authority. Digests bind data; they do not authenticate users or confer permissions.

1. `prepareOwnerDesignChange(scope, compileInput)` builds an inert `OwnerDesignPlan` using the existing intent compiler. Its scope is the exact project ID, tenant ID and actor ID. It requires the actual project revision, selected preview/document surface and revision, semantic object ID, authoritative read-only baseline observation, and immutable browser-bundle artifact with SHA-256. A host must ensure that artifact bytes and provenance really match the pin. Existing protected requirements enter the compiler. Version 1 permits one exact width **or** height change, integer 16–1024 CSS pixels, non-noop, on the selected object only, with an explicit equality guard on the other dimension. All existing protections still apply. No mutation steps, preferences, generated markup, selectors, unsupported or ambiguous changes are admitted. The output is `proposed` with the exact digest-bound proposal, `clarification` with supported options or a narrow question, or `rejected`.
2. `reviewOwnerDesignChange(proposal, current, approvalEvent)` verifies a current exact owner scope, unchanged project/surface/artifact pin, unchanged selection digest, and an authoritative owner decision occurring after the captured evidence. Its `Event` must be `source: 'user'`, `type: 'design.owner-approved'`, the same project, unique ID and authoritative timestamp/sequence. Exact payload: `{tenantId, actorId, proposalDigest, selectionDigest, decision:'approve'}`. The returned `ReviewedOwnerDesign` has `schema: 'merlin.owner-design-review/v1'` and a canonical review digest. Its effect remains `not-authorized-or-executed`. This is not a Core approval registration, grant or executable token.
3. `reconcileOwnerDesignChange(review, requestId, evidenceHost, signal?)` is **read-only**. Its host interface intentionally has only:
   - `current(signal)`: actual authenticated owner membership and exact active project/surface/object/artifact pin; selection is required during review.
   - `lookup(requestId, reviewDigest, signal)`: authoritative durable historical lookup, bound to that owner/project/review. A missing record or unavailable lookup is not permission to submit again.
   - `isolate(pin, setupId, signal)`: acquire independent sandboxed evidence on the exact pinned actual artifact, with only `reset` and `observe`, plus `close()`. The host owns cleanup of any partially opened runtime if acquisition throws. No `act` method is propagated into the verifier.

The future applied receipt is fully specified by `OwnerDesignAppliedReceipt`:

```ts
{
  schema: 'merlin.owner-design-receipt/v1',
  status: 'applied',
  scope: {projectId, tenantId, actorId},
  requestId,
  proposalDigest,
  reviewDigest,
  approvalId,
  change: {property:'width' /* or height */, before:148, after:180},
  before: {projectRevision, surfaceId, surfaceRevision, objectId, artifact},
  after: {projectRevision, surfaceId, surfaceRevision, objectId, artifact},
  committedAt // authoritative UTC timestamp
}
```

The prior pin and reviewed change must match exactly. The new pin identifies the same surface, object and artifact identity/type, a higher project and artifact revision, next surface revision, and a different immutable artifact SHA-256. An applied receipt alone does not establish conformance. A current authorized owner scope and exact new pin must still match before and after the independent measurement; the renderer must close before verification succeeds. Verification checks the new requested dimension, the preserved dimension and all carried constraints using the existing intent evidence verifier. It locally marks the already reviewed requirement approved only as a verifier input, not as a Core authority registration.

Outcomes: `verified` and `failed` contain both exact receipt and independent report; `uncertain` indicates missing, pending, unknown or unavailable exact historical lookup; `blocked` indicates invalid or mismatched receipts/reviews, stale or inaccessible current candidate, or unavailable evidence. Neither uncertainty nor failure dispatches another action.

## Host admission remains an explicit integration gate

Audited against main at `d6f7283911df19b7b29bd957b7c0f0064e405c1a`. Current generic Core actions are registered typed handlers with a surface revision and private action receipt; the ordinary route admits owners or collaborators and its handler does not receive the exact owner-design review/tenant/project/artifact binding as one atomic condition. The existing generic requirement approval rejects compiled intent and directs it to its own source-bound approval route. The fixture operation lookup is explicitly fixture-only. The frontend's preview style operation is a local fixture path. None of these proves a real owner-created design mutation and none should be repurposed as an implicit grant. The staged AuthKit host deliberately does not enable fixture or unreviewed custom action authority.

A separate reviewed Core integration would need an actual owner-created structured design document schema/revision and an operator-registered, bounded one-dimension operation. It must reauthenticate the same owner and enforce tenant/project/object/artifact and current role/pin at admission **inside** the atomic write. Persist the authoritative captured proposal/review server-side, not a client-submitted object with self-computed hashes. Enforce exact one approved review per effect, request ID and fingerprint idempotency, rejecting stale state or conflicting reuse. Commit the actual typed document edit, immutable rendered candidate artifact/hash, new surface/project revisions, and exact durable receipt together (or with a verifiable transactional publication protocol for immutable bytes). An owner-private historical lookup must return only the bound receipt/status; loss or ambiguity remains unknown without replay. Independently resolve and validate the actual candidate bytes, sandbox measurements, and current role/pin. Any evidence/requirements persistence must likewise preserve provenance and revision, never overwrite approval history. Future live use is blocked until that explicit host admission and isolation boundary is implemented/tested; do not use an unrestricted edit/coding tool as a substitute.

## Reproduce the qualified package boundary

From a clean authorized repository checkout with dependencies installed:

```sh
npm run typecheck --workspace @merlin/intelligence
npm test --workspace @merlin/intelligence
CHROMIUM_PATH=/absolute/path/to/sandbox-capable/chromium npm run test:browser --workspace @merlin/intelligence
```

The controlled owner-design tests cover exact selection, dimensions and protections, narrow clarification, foreign/stale scope, tampered review/receipt, unknown outcomes, lost scope, cleanup failure and non-dispatch. The standard browser suite additionally uses a genuine sandboxed Chromium renderer and pinned script-free test design: selected button baseline 148×44; proposed 180×44; independently observed 179×44 failed, 180×44 verified, 180×45 failed, duplicated anchor blocked. Candidate bytes and authoritative receipt lookup are controlled test inputs; the package did **not** create or mutate a live host project, and no live Core mutation/receipt admission is qualified. No model or external provider is called. Do not claim native connector, actual hosted project action, or personal agent/hackathon qualification from these tests.
