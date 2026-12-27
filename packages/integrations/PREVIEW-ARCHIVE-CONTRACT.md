# Current verified preview → distinct Box archive descriptor (offline proof)

Status: **fixture-only design and contract proof; no Core/store implementation,
route, provider request or permission change.** Base:
`9d69e5a0b82469f6b25a068a7f914dc4d27b6b2b`. The unexported experiment
`experiments/preview-archive-contract.ts` accepts only a trusted host
projection, never browser or provider objects. The real shared-store
adapter described below is deliberately not implemented in this branch.

## Three identities, three hashes

Existing Core code already checks the exact current pin:

- [PreviewPublisher](../workspace-preview/src/index.ts) creates
  `static-preview-manifest`; its SHA-256 is over canonical UTF-8 manifest
  JSON, not an HTML file. The managed fixture has one `preview.html` entry
  with its own raw byte size/hash.
- [Core currentIntentPreview](../../apps/server/src/store.ts) requires the
  exact current owner, local fixture project, expected revision and
  manifest digest. It resolves the durable publication event, stored
  surface/lineage and retained HTML, then independently matches the
  sole file entry to actual bytes. It does not authorize a cloud export.
- [IntentEvidenceHost](../../apps/server/src/intent-evidence-host.ts)
  checks the exact reviewed fixture HTML hash/worker registry and
  builds a separate `browser-bundle` v1 artifact from actual bytes with
  its own bundle digest. A canonical private verification refers to
  the exact candidate, publication and approved requirement; it is not
  a Box approval.

The existing [SponsorState.approveArtifact / artifact revalidation](../../apps/server/src/sponsor-state.ts)
compares the approved byte SHA with the current **surface artifact** SHA.
That is correct for an ordinary direct artifact. Uploading raw HTML
with the manifest digest (or simply permitting a mismatched hash) defeats
the existing integrity/approval guarantee. Do not change the surface
hash, overwrite its ArtifactRef, republish a fake surface or relax those
checks. If archiving exact manifest JSON only, use its manifest digest
and fixed JSON MIME; that is not archiving the HTML bytes.

## Proposed exact source-kind contract

Create a separate immutable derived archive candidate, *not* another
surface publication. `kind=managed-preview-html`, filename fixed
`preview.html`, MIME `text/html`, revision = real source surface revision,
size = retained raw HTML length, SHA-256 = raw HTML SHA. Deterministically
derive its artifact ID from a versioned canonical source fingerprint and
scope/owner (the proof uses `preview-html-` + SHA-256 of the bounded
source record). Private source binding includes the current project and
surface revision, original static artifact ID and manifest SHA, actual
HTML SHA, browser bundle SHA, hashed managed lineage, exact publication
event, approved requirement/capture/approval event, independent passed
verification ID/event digest and exact review event for a subjective pass.
No raw transcript, requirement text, reports, signing material, provider
URL, browser URI or path selector is sent to Box except the explicitly
approved reviewed HTML bytes themselves. The source binding and any
approval ID are retained privately in Core. The host registry must contain
only reviewed non-sensitive fixture assets; script-mode alone is not a
content privacy or sanitization guarantee.

### Future Core adapter (required; not part of this experiment)

1. New narrow **fixture-only** trusted host capability, disabled by default,
   exactly one configured project/surface/owner/worker and reviewed HTML
   hashes. Admission checks actual authenticated current effective owner,
   same fixture project/derived sponsor tenant and configured registry after
   every awaited lookup. No browser data may create a source record. The
   only selectors are expected project revision, surface revision,
   manifest SHA and verification ID. No user bytes, filename/MIME, path,
   URI, provider ID, executable, or model instructions.
2. Inside the trusted service obtain exact current
   `getProject` + `currentIntentPreview(projectId, ownerId, surfaceRevision,
   manifestSha256)`. Independently obtain `getIntentVerification`
   and `approvedIntent` for that verification's requirement. Match
   current approval-event/capture/requirement; require `report.status=passed`,
   exact current source/project/pin/static artifact/HTML and lineage/
   publication/candidate bundle. For human pass, check actual
   `getIntentReviewEvent` and exact approved decision; reject pending,
   failed, blocked, superseded, foreign or stale evidence. Recompute
   `PinnedBundle` using only the retained reviewed entrypoint as the
   existing evidence host does, and compare to actual candidate. Project
   canonical validation remains the authority; the experiment's structural
   checks are supplemental, not an independent verification oracle.
   Use the existing canonical event fingerprint when projecting the
   private verification digest, not a caller hash.
3. Store a separate version-1 private source-kind mapping, e.g. a
   dedicated `sponsor_preview_artifact_sources` table keyed by
   project/tenant/owner/artifactId/revision, with exact
   sourceFingerprint and immutable scope, manifest/file/bundle digest,
   lineage and event references. Never persist raw client paths or
   payloads there. Candidate preparation merely returns owner-private
   digest/size/reference metadata; the owner must separately approve
   that precise descriptor/source fingerprint. Persist a new explicit
   approval event/ID in the same transaction that rechecks the current
   source and writes the canonical derived approval. Unapproved candidate
   metadata is not a canonical approved artifact. Duplicate exact
   approval can return the original ID; different content/source on the
   same identity must fail. Revoke without destroying existing remote
   bytes; no approval auto-renewal.
4. Existing sponsor `records.artifact` needs a discriminated source-kind
   branch or separate lookup: ordinary `sponsor_artifacts` retain the
   original exact direct-surface SHA check; only an immutable derived
   preview record can be validated by recomputing its exact current
   pin/file/evidence/sourceFingerprint and explicit approval record.
   A bare derived-looking ID or altered kind must not select that branch.
   Revalidate current owner, artifact approval, publication, evidence
   and exact source in a single trusted transaction at durable admission,
   immediately before provider request reservation and on output delivery/
   pin insertion. The existing journal must atomically fence the same
   derived artifact revision before upload; preserve uncertain outcome
   and existing durable logical budget. The experiment's async checks
   alone do not establish atomic store consistency or undo provider
   effects if authority disappears after dispatch.
5. Private source adapter serves solely the copied verified bytes of
   that approved canonical ref, using exact offset/size/digest and
   existing fixture-only `archiveTrustedArtifact` bounded source.
   Never expand generic 80 KiB client JSON uploads; the retained HTML
   cap is 512 KiB and the separately configured trusted source cap can
   only be tighter. No arbitrary FS read or URL fetch. Keep existing
   BoxArchive payload/hash/folder/readback and durable budget logic.
   Restore must reject stale/revoked approval or source and verify
   exact pinned SHA/size; deliver only owner-private non-executable
   bytes, no inline HTML execution or public sharing.
6. Optional later Box checkpoint handoff can refer to the resulting
   derived artifact pin and approved evidence refs, not the manifest
   surface reference. Do not substitute a generic owner/delegate
   authority for this owner-only fixture source. A real WorkOS/live
   host, native Box folder/account authorization, storage costs,
   private transport, reviewed delegation and host-wide limits require
   separate qualification.

The existing `SponsorHost.#run` durable owner/operation policy and
`SponsorState` source lookup/approval schema are precisely the shared
integration work needed. This lane does **not** modify either file,
Astra, preview state, or production package exports.

## Offline proof and future store acceptance

The isolated test uses values shaped like the exact retained projection,
computes the three different digests using the fixed publisher and
single-file v1 browser-bundle formats, derives a new candidate, and
requires a separate explicit synthetic grant bound to the exact
sourceFingerprint. It verifies current owner before any lookup, raw
path/bytes selectors denied, stale pin/source/evidence/approval, changed
content, foreign tenant, missing human approval, changed event and
revocation during read. It then passes the verified approved HTML bytes
through the **unchanged** sponsor workflow against an inert Box transport:
the manifest SHA is refused before any wire dispatch; the derived HTML
SHA passes only with its canonical approval, actual multipart byte
extraction, immutable pin and readback. No live calls, credentials,
deployments or actual Core store integration.

Before enabling an actual fixture route, test a real Core DB on disposable
local fixtures: capture/commit verified managed preview via existing
publication; real canonical passed (including separately reviewed case),
candidate prepare without approval; denial of direct HTML with manifest
digest; exact derived grant & replay; real sponsor fixture upload/retrieve;
foreign/role downgrade/revoked approval; pin or project change between
prepare, grant, provider admission, and delivery; altered verification or
source binding; missing historical row and original ordinary-artifact
regressions. Assert no extra provider requests on failures and uncertain
manifest/HTML upload never repeats with a new request ID. Assert public
events and client responses contain no raw HTML, private evidence, provider
identifiers or credentials. Only an explicitly owner-requested private
artifact retrieval returns bytes after verified scope.
