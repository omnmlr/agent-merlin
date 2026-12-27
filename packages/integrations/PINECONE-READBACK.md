# Pinecone approved memory: explicit readback qualification

This adds an isolated adapter capability, not a public Core operation. No live
Pinecone request, hosted embedding, account, credential or deployment is used
by this implementation or its tests.

## Why

The existing canonical workflow admits approved requirements, writes a bounded
batch using Pinecone Documents upsert, and returns
`accepted-not-readback-verified`. A search uses hosted text embedding and
returns candidates, not authoritative records. Core separately checks the
current canonical approval, scope, revision and exact title/body before
delivery, and rejects stale, revoked, tampered or foreign results.

Pinecone documents are eventually visible after a write. Reissuing the upsert
or running repeated embedded searches is not an appropriate verification
mechanism, particularly when each embedding can incur usage. A distinct
fetch-by-ID request can establish exact document content observed at a point
in time, without generating another embedding.

## Bounded readback

`PineconeMemory.verifyReadback(approvedSnapshots)`:

- Accepts 1–16 exact, trusted approved snapshots and uses the adapter's existing
  tenant/project namespace, deterministic source-kind-revision ID and admitted
  metadata/content bounds. All snapshots must carry explicit approval; this
  flag is supplied by the trusted host, never a client or provider response.
- Requires a distinct `memory-readback` authorization (including scoped
  record count/request size) before issuing one POST
  `/indexes/{index}/namespaces/{namespace}/documents/fetch` via the existing
  connector, with the pinned API version and explicit document IDs and fields.
  This is a separate metered read; no implicit retry, pagination, search,
  additional embedding or re-upsert on an error or missing record.
- Checks the returned namespace, requested map keys, exact document IDs,
  tenant/project, kind, source/revision, title and body. Unexpected keys,
  malformed responses, foreign scope or mismatched data fail closed.
- Returns only deterministic IDs classified as observed or not observed.
  Missing IDs result in `documents-not-observed`, not a fabricated success or
  a declaration that writes failed. All exact IDs observed returns
  `exact-documents-observed`. No raw provider document text is returned.
- Does not assert index-wide freshness, the existence/quality of vectors,
  retrieval ranking quality, arbitrary embedding dimensions or a live
  connection from synthetic evidence. Search uses the documented hosted
  text embedding clause (vectors/dimensions are managed by the configured
  embedded string field); finite provider rankings are not assumed to be
  normalized confidence. Provider-returned candidate IDs/text now obey the
  same identifier and UTF-8 field bounds as upsert.

A future host integration must resolve approved snapshots through authoritative
Core state, validate the configured embedded `body` field and scope, grant
this additional operation explicitly via a durable budget/journal, and
revalidate current approval and canonical revisions before releasing evidence.
This adapter does not change existing Core's two allowed memory operations.
Never let an expired/revoked scope, a missing document, an ambiguous response
or a retry reuse an earlier write's authority. No automatic polling is added.
If the operator explicitly requests another readback after a delay, that is
a new read authorization/budget reservation, never a repeated embedding write.

## Verification

```sh
npm run typecheck --workspace @merlin/integrations
npm run test --workspace @merlin/integrations
```

The new tests use an actual HTTP loopback server, reached only through the
injected transport with a validated synthetic Sprite connector URL. They
cover a delayed partial readback followed by a separate complete readback,
denied or malformed snapshots, foreign namespace/scope, an unrequested ID,
tampered identity/revision/title/body, unexpected pagination and 503 without
retry. They also check search result byte/ID/finite-score bounds. The fixture
never computes an embedding or claims live semantic search.

Official references (reviewed 2026-12-27):

- [Pinecone Fetch documents, API 2026-10](https://docs.pinecone.io/reference/api/2026-10/data-plane/fetch_documents)
- [Pinecone Upsert documents, API 2026-10](https://docs.pinecone.io/reference/api/2026-10/data-plane/upsert_documents)
- [Pinecone Fetch data and visibility](https://docs.pinecone.io/guides/data/fetch-data)
- [Pinecone Semantic search](https://docs.pinecone.io/guides/search/semantic-search)
- [Fly Sprites Pinecone connector](https://fly.io/sprites/ecosystem/)

Live qualification remains a separate operator-approved task: verify actual
connector availability/default-deny scope, index schema/metadata filters,
usage budget, native request/response shape, and exact canonical approved
upsert/readback/search with safe synthetic records. No sponsor-prize or
production claim follows from this local implementation.


## Core fixture wiring

The Core HTTP route `POST /api/projects/{projectId}/sponsors/memory/readback`
is synthetic-only and disabled by default. The operator's fixture Pinecone
configuration must explicitly list `readback-approved-memory`. WorkOS staging
rejects that operation, even in validation-only mode. The request accepts only
`requestId`, `requirementId`, `expectedRevision`, and the exact memory
`approvalId` previously issued by the current owner-approved grant.
No caller-supplied document, provider locator, index, namespace, or embedding
is accepted.

A single bounded fetch-by-ID is separately admitted, charged, and journaled.
The canonical grant and revision are checked before dispatch, after the
synthetic response, and again when persisting the receipt. The receipt records
only a canonical reference and whether the exact document was observed or not
observed. It never updates an earlier write admission, including an uncertain
one. A new manually authorized request may check again within budget, but
there is no automatic polling, retry, embedding or upsert. The fixture
retains records in memory, whereas the Core grant, admission and logical
budget persist in the database. No real provider, billing, or semantic
retrieval qualification is implied.
