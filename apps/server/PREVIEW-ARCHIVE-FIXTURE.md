# Owner-only current verified preview archive (local fixture)

This candidate connects the reviewed [derived descriptor proof](../../packages/integrations/PREVIEW-ARCHIVE-CONTRACT.md)
to the existing actual Core and SponsorWorkflows. It is **not** an enabled
production or native Box host. No shared Astra orchestration code changed.
Programmatic local fixture configuration only, no CLI/HTTP configuration
or public deployment. The ordinary surface artifact approval/retrieval
logic and exact surface SHA equality are unchanged.

## Authority and routes

A trusted programmatic `SponsorHostProject.previewArchive` configuration
must explicitly provide the existing exact fixture worker ID and a bounded
list (1–16) of separately reviewed immutable HTML SHA-256 values. The
existing sponsor host verifies local fixture auth, unscoped project,
current exact configured owner and an injected fixture Box connector.
The new capability is disabled by default and rejected in live mode.
Ordinary sponsor caps remain unchanged: **80 KiB maximum decoded artifact
bytes**, or the operator's smaller cap. No source exceeding that limit
is accepted, even though the retained preview may have a larger cap.

Under the existing owner-private `/api/projects/:projectId/sponsors`:

- `POST /artifacts/preview/prepare`: exact project/surface revisions,
  manifest SHA-256, verification ID; returns derived candidate metadata,
  not HTML or approval.
- `POST /artifacts/preview/approve`: the same exact selectors, candidate
  `sourceFingerprint` and explicit `confirm:true`; grants separately
  approved immutable derived artifact in private state; it is not
  an approval to do unrelated work.
- `POST /artifacts/preview/archive` and `.../retrieve`: exact derived
  artifact ID, expected revision, approval ID and request ID. The host
  copies only current verified retained source bytes internally, never
  client payloads, arbitrary paths, URLs, MIME settings, or provider
  selectors. Existing adapter and durable budget own multipart/download
  and digest validation. Retrieval is private, non-executable JSON/base64,
  never an inline preview or public file share.
- `POST /artifacts/preview/revoke`: exact artifact ID, expected revision,
  approval ID. Disables current use even if the source later changed; no
  automatic remote deletion or retry.

A current source is always obtained via the Core's authoritative
`currentIntentPreview`, `getIntentVerification`, `approvedIntent`,
current project record and, for a subjective pass, `getIntentReviewEvent`.
The source validator retains distinct static manifest, HTML and browser
bundle SHA-256 values. It matches exact approved requirement, capture,
passed verification, current project/pin/surface, source publication
and lineage plus the reviewed host hash/worker allowlist. The resulting
`managed-preview-html` identifier is immutable and separate from the
original `static-preview-manifest` artifact. No new path-reading or remote
fetch capability exists.

Private dedicated `sponsor_preview_artifacts` and
`sponsor_preview_pins` tables are additive. Owner approval of the exact
descriptor is bound in one transaction, and current source/evidence/grant
are recomputed inside durable request admission, logical budget reservation,
pin insertion and final receipt transaction, with current effective owner
and source rechecks at the existing policy boundaries. Receipt sealing
also requires the exact matching immutable pin and verified bytes metric.
An uncertain already-admitted effect retains its existing request/revision
fence; revoking authority or changing the source cannot erase remote
effects or allow automatic re-upload. The dedicated records lookup is
not available from ordinary artifact routes. No new general project
events publish HTML, provider metadata, or private approval data.

## Verification

The exact local candidate passes strict server/integrations TypeScript,
the existing regular Core/integration suites, and two explicit durable
**synthetic observation** lower-bound tests in the existing
`intent-evidence-host.browser.ts`: actual managed fixture publication and
Core canonical evidence/store APIs, independently approved derived
artifact, exact synthetic Box upload/readback, restart, ordinary route
denial, owner/revocation/uncertain-fence/stale-source checks. The lower-bound
tests use supplied fixture geometry and the actual intent compiler/replay
with a synthetic driver; they do **not** establish Chromium measurements.
The same archive and uncertainty assertions are separately driven by
actual Chromium evidence in two new browser cases.

On the local verification computer the existing sandboxed Chromium
wrapper was present but its executable was missing
(`/usr/lib/chromium/chromium`), and Playwright had no cached Chromium
binary. The unchanged pre-existing real capture tests failed before
the preview archive could be exercised. No sandbox flags changed,
no external package/browser download or installation was performed,
and no browser test is claimed passed. Natural protected branch/PR CI
with working sandboxed Chromium is still required for real-browser
qualification.

No Box OAuth, external provider requests, credentials, live accounts,
deployment or spend was involved. Native owner authentication, real
authorized Box connector and independent live-budget/effect checks
remain separate future gates; this config explicitly refuses live mode.
