# Agent Merlin sponsor integrations

This package provides bounded, server-side adapters for the five announced Fly.io Hack-mas sponsors. It does **not** provision accounts, obtain credentials, or contact a live account by importing a module. It has no fixture fallback. The unit tests use explicit synthetic transports and are not proof that an external connection is configured or live.

## How the adapters fit

| Provider | Contribution | Client | External setup still required |
|---|---|---|---|
| Fly Sprites 2 | Persistent execution environments, checkpointable file state, isolated builders | `FlySpritesClient` for trusted operator lifecycle/checkpoint work; `discoverGateway` for connector discovery | Sprite provisioning, grants, access-policy/budget review |
| Box | Immutable named artifacts, pinned digests, read-back | `BoxArchive` | Authorized dedicated account/folder and real connector |
| Pinecone | Searchable summaries of assets, approved corrections and verified tools | `PineconeMemory` | Pre-created document index with hosted text embedding, actual connector |
| Deepgram | Recorded voice direction with actual word timings; buffered speech response | `DeepgramSpeech` | Actual API key saved in connector, approved usage budget |
| WorkOS | Signed identities, organization boundaries and project permissions | `WorkOsSessionVerifier`, `authorizeProject` | Actual AuthKit application, login flow, permissions, membership repository |

### Connector resolution (Box, Pinecone, Deepgram)

Run on a trusted, authorized Sprite 2. The provider setup and permission grant are manual; the workers and generated preview environments must not be granted provider access by default.

    sprite-env connectors find box
    sprite-env connectors find pinecone
    sprite-env connectors find deepgram

Check `match` and select the intended connection for each provider. `discoverGateway(provider)` runs the fixed local command, parses status, rejects unrelated/external gateway URLs and reports restricted, available, none, ambiguous, unavailable, or connected-unverified. Explicit server-owned `configuredBaseUrl` is only for an operator who has selected the exact discovered connection; it does not prove that access works. Do not execute `usage_snippet` automatically. If multiple results exist, select and configure the exact account.

    const d = await discoverGateway("box");
    if (!d.gatewayBaseUrl) {
      // Surface d.availability to the application; do not silently use a fixture.
      return;
    }
    const gateway = new GatewayClient("box", d.gatewayBaseUrl);
    const archive = new BoxArchive(gateway, {
      scope: { tenantId: authenticatedTenant, projectId: authorizedProject },
      folderId: trustedServerFolderId,
      authorize: enforceApprovedOperation,
    });

The gateway adds credentials based on the Sprite connection. No API key or Authorization header is passed; gateway URLs are server-only. Keep generated code in a separate network-isolated worker that cannot call the trusted Sprite connector gateway. The `authorize` callback must validate the signed-in actor, project membership, operation and budget/consent at actual invocation. Passing an unconditional allow callback outside deterministic fixtures is not a secure deployment.

`availability()` distinguishes "connected-unverified" from a successfully validated operation. Discovery alone never certifies data-plane functionality; in particular, it never sends a Deepgram sample transcript or any inference request for health. A validated operation subsequently failing still needs to be surfaced to the user. Injected transport remains `connected-unverified` even after a validated fixture response; its message explicitly describes synthetic response validation and never claims a real provider operation. Omitting the GatewayClient transport captures the trusted host runtime fetch at construction. Passing any fetch function explicitly (even the current global fetch) is classified as injected. The mode is fixed for the gateway lifetime; provider adapters cannot replace dispatch methods or change its provider. SponsorWorkflows snapshots/freezes each configured connector and checks its exact immutable gateway at dispatch, so changing caller configuration later cannot switch transport, index, folder or voice under the original evidence mode. The trusted host is still responsible for correct runtime setup before constructing a native gateway.

## Box archive

Configure a non-root folder dedicated to the project; use a dedicated demo Box account. The Fly Box connector's OAuth root_readwrite scope is broader than any one folder, so app-level scoping is essential and not a replacement for isolated credentials. Trusted Core must fetch `BoxArtifact` references from its database only after authorization, not accept user-supplied folder/file IDs as authority. `upload` creates a fresh item with an artifact ID, revision and SHA-256 in its name. It validates the resulting metadata and SHA-1 and returns a pinned SHA-256 reference with URI `box://files/<id>`. Do not share signed URLs or rely on Box versions (some plans do not support version history).

The Box gateway distinguishes `/2.0/files/...` reads from `/upload/files/content` upload. Multipart attributes precede the file. The exact serialized payload may not exceed 50 MiB, and individual downloads may not exceed 64 MiB. For previously imported files with a trusted hash the adapter makes exact 32-MiB range requests, bounded by an application maximum of 128 MiB total. A new upload that times out or returns a conflict is **not** automatically retried or reported as success. Reconcile the expected name and hash manually before repeating.

Metadata and bytes are read back and validated when downloaded; the app must keep ownership and approval records in Core. Return a safe media stream through a server-side authorized route, never the connector URL or arbitrary HTML as trusted UI.

## Pinecone

Use a document index with a stored string `body` field (`store_text: true`) and dense hosted text `embed`; configure it in the operator dashboard with an appropriate free/authorized model. The existing explicitly authorized `PineconeMemory.checkIndex()` validates the [2026-10 describe-index response](https://docs.pinecone.io/reference/api/2026-10/control-plane/describe_index): exact index name, readiness, and stored embedded body. A pending index returns `ready:false`; a ready index with missing/incompatible schema or an explicitly non-stored requested string field is rejected. Undeclared fields can remain metadata. Qualification is read-only control-plane evidence, not live embedding or readback proof. It does not automatically dispatch a new call or change the gateway host. The operator must separately authorize and qualify any real data-plane operation. The connector accepts `X-Pinecone-Api-Version: 2026-10` for documents. Data-plane routes are index-prefixed through the gateway: `/indexes/<index>/namespaces/<namespace>/documents/upsert` and `.../documents/search`. Do not use the public index-host returned by describe: gateway resolves the host.

    const memory = new PineconeMemory(gateway, {scope, indexName, authorize});
    await memory.upsert([{kind:"correction",sourceId:"requirement-1",revision:2,
      approved:true,title:"Keep spacing",body:"Keep the approved margin consistent."}]);
    const hits = await memory.search("approved margin", {kind:"correction",topK:5});

The namespace is derived from tenant + project; the query also filters by both and validates both in results. The canonical truth stays in Core, not in semantic search. Superseded approval statuses must be checked against Core on every retrieval, and Pinecone must not leak records outside that scope. Indexing approved corrections/tools requires an explicit `approved: true` from the trusted approval record, not user-provided JSON. Use authored summaries/labels and asset IDs, not unnecessary private content or raw media. Document upserts report accepted-but-not-readback-verified; indexing is eventually consistent. There is no index-creation call, no hidden embedding substitution and no automatic billed inference.

## Deepgram

The Fly gateway supports recorded `POST /v1/listen` and buffered HTTP `POST /v1/speak`, **not** live WebSocket speech/Voice Agent. `transcribe({bytes,mimeType,diarize?})` accepts a bounded pre-recorded utterance or file and returns actual word start/end seconds, confidence, channel, and speech text; optional speaker diarization is requested only explicitly. `speak(text)` returns validated WAV bytes. The adapter limits recorded uploads to 32,000,000 bytes and HTTP deadlines to 120 seconds, disallows URLs/callbacks, requests model-improvement opt-out and does not retry inference automatically. It cannot claim streaming latency; use short push-to-talk recordings for the hackathon. A separately authorized future direct streaming route is needed for real-time streaming. Media and utterance handling require user consent and appropriate retention policies.

## WorkOS

Use the official AuthKit SDK or hosted sign-in flow in the application to establish/refresh signed sessions. This server-side verifier validates an access token on each request using trusted WorkOS OIDC metadata and cached JWKs. It does not login, mint or store refresh tokens. Default issuer uses the exact issuer returned by trusted metadata; explicitly configure alternate issuer mode if applicable. Match `client_id` and configure a dedicated audience via an AuthKit JWT template for API deployment. RS256 is the only supported signature algorithm in this adapter, other algorithms fail closed. No token-derived key URL is fetched. Session identities are verified at runtime, and a copied or forged session object cannot pass the included authorization boundary.

    const verifier = new WorkOsSessionVerifier({clientId, audience: configuredAudience});
    const session = await verifier.verifyAuthorizationHeader(request.headers.authorization);
    const membership = await authorizeProject(session, scope, "approve", lookupMembershipFromDatabase);

A personal project's tenant is the signed user's WorkOS user ID; organization project tenants match the selected signed organization ID. Organization users need the required signed WorkOS permissions (`merlin:project:read`, `merlin:project:edit`, `merlin:requirements:approve`, `merlin:project:manage`, or explicit server-set permission names), and an exact project membership in the application database. Viewers cannot mutate; collaborators cannot approve/manage; only owners can approve requirements. An impersonated session is read-only. A service worker must not impersonate the human or approve its own changes. Do not use display name/email or trust role labels or client headers to decide project membership. Apply authentication and project checks to API and WebSocket connections, and refresh/reject when sessions expire.

## Fly lifecycle

The lifecycle client is optional and operator-side: a restricted Sprites 2 management token is different from a connector credential. Do not place it in an agent-generated preview or give it to worker code. Configure a small explicit Sprite allowlist; inspect state/version, list checkpoints, create a named checkpoint with GET read-back, start or warm-stop an allowed Sprite only after an operation-specific gate. Sends `Sprites-Api-Version: 2026-12-01`, safely parses bounded NDJSON and checks observed state before reporting success. No automatic start/fork/deletion/restore, no credential exposure and no spending/billing mutations. Aborted lifecycle calls can leave uncertain outcomes, so reconcile by read-back before repeating. Checkpoints capture filesystem/services, not live memory. Use Fly's actual runtime, service grants, and separate policies to provide persistent compute. Admin provisioning/forking/scheduling still requires authorized operator implementation and live verification.

## Tests

From this package directory:

    npm install --ignore-scripts
    npm test
    npm run typecheck

The fixtures validate URL construction, explicit status, no credential headers, bounds, no paid POST retry, immutable Box pinning, namespace isolation, word-timed transcript parsing, WAV output checks, real RSA-signed token verification with local generated test keys, project-role denials, and Fly lifecycle read-back. No external account, inference request, actual upload/download, live Sprite or WorkOS login has been made by this package's tests. No keys or personal files should be committed. Integrating routes, UI, real credentials and future deployment remain separate stages.

## Verified documentation, 2026-12-27

- [Sprites 2 connector discovery and gateway behavior](https://docs.fly.io/sprites/sprites-2/connectors)
- [Fly connector list, Box/Pinecone/Deepgram limits and route guidance](https://fly.io/sprites/ecosystem/)
- [Fly community support confirmation of Box's gateway upload route](https://community.fly.io/t/box-connector-enable-file-upload-and-version-endpoints/29168)
- [Box multipart upload and file resource](https://developer.box.com/guides/uploads/direct/file), [metadata](https://developer.box.com/reference/files-resources)
- [Pinecone documents upsert](https://docs.pinecone.io/reference/api/2026-10/data-plane/upsert_documents), [semantic search](https://docs.pinecone.io/guides/search/semantic-search), [search response](https://docs.pinecone.io/reference/api/2026-10/data-plane/search_documents)
- [Deepgram recorded speech](https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded), [TTS WAV container](https://developers.deepgram.com/docs/tts-container)
- [WorkOS Sessions](https://workos.com/docs/authkit/sessions), [verify access tokens](https://workos.com/blog/verify-workos-access-tokens-in-your-own-api), [roles and permissions](https://workos.com/docs/authkit/roles-and-permissions)
- [Sprites 2 API overview](https://docs.fly.io/sprites/api/2026-12-01), [create checkpoint](https://docs.fly.io/sprites/api/2026-12-01/checkpoints/create-a-checkpoint), [start Sprite](https://docs.fly.io/sprites/api/2026-12-01/sprites/start-a-sprite), [stop Sprite](https://docs.fly.io/sprites/api/2026-12-01/sprites/stop-a-sprite)


## Trusted host sponsor workflows

`SponsorWorkflows` composes the existing adapters. It is a server-side service, **not** an HTTP authentication or browser API, and does not create connector accounts, an index, folder, Sprite, or billing entitlement. The caller must use a verified actor/tenant/project and trusted canonical records. No provider credentials, gateway URLs, folder selectors, provider model names, purported approvals, or consent claims should be accepted from a client's request.

```ts
import {SponsorWorkflows, SponsorBudget, FixtureSponsorJournal} from "@merlin/integrations";

// Fixture-only example, with injected fetchers and synthetic records;
// these are host-owned objects, not request body fields.
const workflows = new SponsorWorkflows({
  scope: {tenantId: "tenant-demo", projectId: "project-demo"},
  mode: "fixture",
  connectors: {box: {gateway: syntheticBoxGateway, folderId: "42"}},
  policy: async operation => checkAuthenticatedActorAndApprovedPolicy(operation),
  budget: new SponsorBudget({
    box: {maxOperations: 2, maxBytes: 100_000, maxRecords: 0, maxAudioMs: 0, maxSpeechChars: 0},
    pinecone: {maxOperations: 0, maxBytes: 0, maxRecords: 0, maxAudioMs: 0, maxSpeechChars: 0},
    deepgram: {maxOperations: 0, maxBytes: 0, maxRecords: 0, maxAudioMs: 0, maxSpeechChars: 0}
  }),
  journal: new FixtureSponsorJournal(),
  records: syntheticCanonicalCatalog
});

// ctx is populated from authenticated server state and a unique operation ID.
const result = await workflows.archiveArtifact(ctx, {
  artifactId: "approved-artifact", expectedRevision: 2, bytes: approvedBytes
});
// Persist/broadcast only result.evidence and result.pinId, never privateBox.
```

### Composition contracts and evidence

| Entry point | Canonical input, authorization and result |
|---|---|
| `archiveArtifact(ctx, {artifactId, expectedRevision, bytes})` | Resolve exact approved revision in host catalog, compare SHA-256 and length before admission. Upload via actual Box adapter, verify resulting metadata/name/size/SHA-1, store immutable private `BoxArtifact` descriptor atomically, read back pin, re-check approval. Return opaque pin ID and evidence only; no public Box file URI. |
| `retrieveArtifact(ctx, {artifactId, expectedRevision})` | Resolve exact approved revision and immutable pin from the host; never accept a user-supplied Box locator. Read using the actual pinned provider descriptor; compare SHA-256 and scope, confirm canonical pin/approval still match before releasing bytes to the authorized caller. |
| `indexApprovedMemory(ctx, [{kind, sourceId, expectedRevision}])` | Resolve 1–16 currently approved source records, including assets. Refuse stale/unapproved records. Build the Pinecone documents from canonical summaries, not request-body text. Mark upsert only `accepted-not-readback-verified`. |
| `searchApprovedMemory(ctx, {query, kind?, topK?})` | Retrieve candidate matches via Pinecone. Re-resolve each current canonical source by kind and ID; reject stale revisions, revoked/superseded/unapproved/missing records, tampered title/body, duplicates, and cross-tenant results. Return canonical content with search score, not untrusted provider document body. Recheck accepted records before delivery. |
| `transcribeUtterance(ctx, {utteranceId, expectedRevision, bytes})` | Resolve host-attested speaker/participant list, capture digest, byte size, measured duration, MIME type, and an unexpired, exact purpose/content/revision consent per known participant. Recorded HTTP only. Return bounded word timestamps/confidence and optional acoustic speaker labels; **never** claim the labels identify people. Unresolved additional speaker clusters fail closed; capture consent must be obtained independently because diarization is not proof that every person consented. |
| `speakReply(ctx, {replyId, expectedRevision})` | Resolve approved canonical reply addressed to the actor; require bound, unexpired listener consent. Send bounded text to configured Deepgram HTTP synthesis. Return validated WAV plus byte/digest metadata. No voice cloning, realtime WebSocket or autonomous dispatch. |

The returned `SponsorEvidence` is a bounded, content-free receipt: scope, actor, request, operation, mode, refs (IDs, revision, approval IDs and content digests where appropriate), and measured metadata. It deliberately excludes recordings, utterance/reply text, prompt/query text, raw provider request IDs, raw file URLs, and secrets. In-memory returned artifacts, canonical transcript, search bodies and WAV bytes are distinct private outputs; Core should authorize the response, store them according to retention policy, and never broadcast them as general activity. Treat transcribed/retrieved text as untrusted instructions, not commands. A fixture result is explicitly `synthetic-fixture`; actual live transport response validation is distinct from a claim of real deployment, field accuracy, or general provider health.

### Operator boundary

- `policy` checks actor/project scope at admission, each actual adapter operation (exact provider/action, bounded serialized bytes/count, resource IDs and request fingerprint), and release of output. Default-deny callback errors are sanitized. A live host must check membership/role and explicit authorization on **each** stage; no authorization supplied by the provider. Memory search revalidates current catalog revisions before returning; revalidate again before any later use because an approval may change after delivery.
- `SponsorRecords` supplies canonical lookups, including exact project-scoped versions, approvals, pins, signed-in speaker/listener consent and immutable upload pin insertion. Caller payload is not the canonical source. Host must independently validate audio capture duration and participant consent, not infer identity from acoustic labels. Receipt commit and later action authorization remain host responsibilities.
- `SponsorJournal.claim` must atomically reserve `(tenant, project, requestId)` **and** optional `resourceFence` in persistent storage. The fence binds archive/transcription/speech resource + revision, even if a caller changes request IDs. Invalid canonical data is denied before claiming. Once admitted, no retry is implied: provider POSTs never retry, and a lost response, revoked permission or refused pin may leave a remote effect requiring explicit reconciliation. Do not clear a pending/uncertain admission blindly. `FixtureSponsorJournal` is a finite in-memory test helper and rejected in live mode.
- A shared `SponsorBudget` reserves logical authorized operations and bytes/records/audio milliseconds/TTS characters before each provider operation, with synchronous concurrency-safe process-local counters. Rejection or uncertainty is never refunded. GETs may retry in the underlying transport, so these are not raw network counts or a currency guarantee. Use a separate durable host budget and provider billing limits before live use. Default hard workflow caps are 8 MiB archived bytes (also applies to retrieval), 2 MiB recorded bytes, 60 seconds measured audio and 600 TTS characters, adjustable only by trusted config within checked upper bounds.
- Fixture mode requires explicitly injected transport and will not use native gateway fetch; live mode requires the native gateway transport (not arbitrary injected fetchers) and a durable journal. A missing connector rejects without fallback or inference. Configure connectors on a trusted broker, not agent-controlled previews or worker credentials.

### Local verification

```sh
npm run typecheck --workspace @merlin/integrations
npm test --workspace @merlin/integrations
```

The additional composition tests drive the actual adapter implementations with a stateful, synthetic in-process transport: archive and immutable pin retrieval, byte corruption, ambiguous upload write refusal, stale and forged semantic records, cross-tenant matches, exact consent and timer limits, revocation during inference, no automatic billed-POST retry, concurrent budget exhaustion, missing connector, sanitized host errors, and fixture/live separation. No account operation, provider inference, or external HTTP request occurs in these tests. Host HTTP/UI orchestration and live connector qualification are separate integration steps.

### Deepgram buffered WAV transport normalization

The buffered `/v1/speak` adapter accepts complete, bounded PCM16 mono WAV responses
(up to 2 MiB and 60 seconds, matching the strict browser reply playback contract).
One provider-specific streaming header is supported after HTTP completion: the
canonical 44-byte RIFF/fmt/data layout with RIFF size `0x7fff0024` and data size
`0x7fff0000`. The adapter copies the buffer and writes exact actual lengths,
preserving every audio byte, then validates the resulting RIFF. Other sentinel
pairs, malformed chunks, incorrect sample formats, partial HTTP responses and
mismatched declared uncompressed body lengths are rejected; no retry or generic
repair occurs. A successfully completed HTTP stream without a declared length
cannot prove semantic completeness of the provider's intended speech; it only
proves receipt of a bounded, structurally valid PCM buffer. Existing consent,
authorization, transport classification and final delivery checks are unchanged.

## Trusted bounded artifact source (offline experiment)

The existing Core HTTP upload remains 80 KiB (or less when configured).
The new opt-in, fixture-only `SponsorWorkflows.archiveTrustedArtifact`
accepts only an exact canonical artifact ID and approved revision. A trusted
host may supply `trustedArtifactSource` in the workflow constructor, not
in a request. This interface reads an immutable scoped reference in exact
256-KiB-or-smaller chunks. Scope, approval ID, revision, size, expected
offset, EOF and digest are checked, with current authorization and canonical
approval checked again between reads and after the final digest. The source
must be private and independently enforce the same reference; it accepts
no arbitrary path, URL or user-supplied credentials.

An explicit per-source cap up to 8 MiB, no larger than the existing
workflow cap, and one source-read at a time per workflow instance bound
local accumulation. The source read has a 15-second abort signal; the
trusted source must honor cancellation and bounded request size. No
Core or browser path is changed or enabled. Source bytes are assembled
in bounded memory and the existing BoxArchive direct multipart method is
used once; this is **not** the upstream Box resumable/chunked upload API,
which is unavailable through the Fly connector. See [Fly ecosystem](https://fly.io/sprites/ecosystem/)
and [Box direct upload](https://developer.box.com/guides/uploads/direct/file).
Existing durable revision/request fence, operation budget, exact metadata
verification and pin readback stay on the same provider upload path; a
failed provider upload is never automatically retried. Provider budget
is reserved by that unchanged workflow before the actual request; the
private local read is not a provider operation or fee proof.

The synthetic test independently extracts the actual binary multipart
file and restores 1,048,593 bytes through the pinned download. It also
rejects wrong scope, actor, cap, revision, chunk identity, EOF, digest,
revocation, budget exhaustion and uncertain-write replay. Fixture transport
and fixture-only source are not evidence of a live Box transfer. Real
qualification needs a scoped trusted host artifact-store implementation,
durable admission, independent concurrency/quota limits across hosts,
secure temporary memory ownership, real Box connection with authorized
dedicated folder, and the existing provider-cost and WorkOS staging
gates. This branch deliberately rejects the source for live mode.

## Box immutable checkpoint handoff (offline experiment)

`BoxCheckpointHandoff` composes the existing trusted artifact source and
sponsor archive/retrieve workflows. This is an intentionally private,
fixture-only host module; no Core or orchestration route is added. A demo
owner first approves and archives a verified existing artifact. A
read-only trusted checkpoint catalog identifies the exact approved
checkpoint, requirement approvals, measurement evidence and artifact pin.
All scope, IDs, revision, approval, digest and relationship checks are
performed against canonical records; no arbitrary paths, links, user
content, private prompts, credentials or executable tools are accepted.

`prepare` produces a deterministic v1 manifest, digest and candidate
canonical artifact descriptor. It does **not** create approval. A host
must separately register and explicitly approve the exact manifest bytes
in its canonical artifact store and make them available to its scoped
trusted source. The manifest is at most 16 KiB, references one already
pinned immutable artifact up to 8 MiB and at most eight approved
requirements and sixteen verified evidence records; the checkpoint ID
and revision derive its immutable manifest artifact ID. Handoff summary
is derived from the referenced revision and counts; it grants no action
authority. Only IDs, hashes and approval/revision references cross into
the manifest. The real canonical records must remain available privately;
the manifest is not a database backup or a bearer of permissions.

`archive` rechecks canonical checkpoint, approval and independent artifact
pin, then admits one upload of the exact approved manifest through
`archiveTrustedArtifact`. The unchanged Box adapter handles multipart
bounds, provider metadata, budget, durable request/revision fence and
pin readback. The fixture uses two ordinary independent files (one
artifact and one manifest) not an unbounded multi-file ZIP or arbitrary
provider folder. `restore` retrieves the pinned manifest as bytes,
compares it with the separately regenerated current manifest instead
of interpreting provider JSON, retrieves the exact pinned artifact, and
verifies its size/hash before returning bytes, structured references and
both receipts. Every private release rechecks current authorization and
canonical evidence. A caller must have prior explicit owner/delegate
authorization for the exact project and operations; the manifest itself
cannot delegate or act. For real use the trusted host must also bind the
checkpoint grant to every underlying workflow operation/admission and
source read; local checkpoint authorization is checked between these
operations, and revocation prevents handoff delivery but does not undo
already authorized provider effects.

The tests keep actual multipart bytes in a finite synthetic Box store,
archive a binary artifact of 1,048,587 bytes, create a separate approved
manifest, and retrieve both using a newly instantiated workflow and
handoff class for a separately authorized delegate. No provider response
is labeled live. Stale/missing/foreign approval or evidence, unknown
actor, corrupt manifest/artifact, missing pin, late revocation and
uncertain upload replay are refused. The journal and budget are shared
across the fixture instances, modeling rather than claiming durable
provider recovery. A successful fixture proves the handoff contract,
not live Box retention, actual independent agent execution or storage
across independent host restarts.

Native qualification remains a separate owner-authorized step: verify
actual dedicated Box account/folder, connector permission, usable
allowance and signed staging identities; verify a real small artifact
and manifest upload/readback, matching digests/pins, then authorized
retrieval for a second actor. Box's broad native OAuth permission must
not be conveyed to an agent or preview. Fly's current connector supports
50 MiB direct framed upload and 64 MiB per download response, not chunked
upstream upload, and the app still imposes stricter caps. See [Fly Box
connector notes](https://fly.io/sprites/ecosystem/) and [Box direct
upload](https://developer.box.com/guides/uploads/direct/file). This branch
does not change any provider configuration, billing, deployed routes,
credentials or the existing Core 80-KiB HTTP limit.
