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

`availability()` distinguishes "connected-unverified" from a successfully validated operation. Discovery alone never certifies data-plane functionality; in particular, it never sends a Deepgram sample transcript or any inference request for health. A validated operation subsequently failing still needs to be surfaced to the user. Status in mocked tests describes synthetic transport only, never actual availability.

## Box archive

Configure a non-root folder dedicated to the project; use a dedicated demo Box account. The Fly Box connector's OAuth root_readwrite scope is broader than any one folder, so app-level scoping is essential and not a replacement for isolated credentials. Trusted Core must fetch `BoxArtifact` references from its database only after authorization, not accept user-supplied folder/file IDs as authority. `upload` creates a fresh item with an artifact ID, revision and SHA-256 in its name. It validates the resulting metadata and SHA-1 and returns a pinned SHA-256 reference with URI `box://files/<id>`. Do not share signed URLs or rely on Box versions (some plans do not support version history).

The Box gateway distinguishes `/2.0/files/...` reads from `/upload/files/content` upload. Multipart attributes precede the file. The exact serialized payload may not exceed 50 MiB, and individual downloads may not exceed 64 MiB. For previously imported files with a trusted hash the adapter makes exact 32-MiB range requests, bounded by an application maximum of 128 MiB total. A new upload that times out or returns a conflict is **not** automatically retried or reported as success. Reconcile the expected name and hash manually before repeating.

Metadata and bytes are read back and validated when downloaded; the app must keep ownership and approval records in Core. Return a safe media stream through a server-side authorized route, never the connector URL or arbitrary HTML as trusted UI.

## Pinecone

Use a document index with schema field `body` of type string and hosted text embedding; configure it in the operator dashboard with an appropriate free/authorized model. The connector accepts `X-Pinecone-Api-Version: 2026-10` for documents. Data-plane routes are index-prefixed through the gateway: `/indexes/<index>/namespaces/<namespace>/documents/upsert` and `.../documents/search`. Do not use the public index-host returned by describe: gateway resolves the host.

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

