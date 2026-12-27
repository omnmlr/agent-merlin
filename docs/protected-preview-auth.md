# Protected Preview authentication host (qualification proposal)

**Decision:** qualify offline first. This is a design for the existing private WorkOS staging host and Sprite Core, not deployed code or new authority. Baseline `8f24bab293c6f3f4d7c1545c264e34c78a691236`. Do not change resources, read credentials, incur costs, switch plans or expose staging from this document.

## Architecture

Prefer an existing, owner-controlled, Merlin-only Vercel project **if** its private noncommercial test use is eligible. Its protected Preview serves the browser UI and trusted authentication backend (BFF). The existing private Sprite retains authoritative project state, local membership/role ceilings, operation/approval policy, revisions, journal, receipts and agent compute. Browser requests remain same-origin at the exact Preview HTTPS origin; no direct browser-to-Core route, public workspace, or unrestricted proxy.

| Boundary | Authority |
| --- | --- |
| Browser | WorkOS hosted sign-in, same-origin private UI, explicit owner decisions. No provider, service or signing credential; no self-asserted role or tenant. |
| Auth host | Confidential WorkOS exchange and protected session storage; verified identity, live user/membership/role/session status; typed, authorized operation requests only. |
| Sprite Core | Independent project/tenant/role/approval checks, serialized admission, exact typed effect, durable receipt and evidence. Does not receive the WorkOS management key or trust forwarded identity headers. |
| Artifact and agent runner | No host keys, trusted browser session, proxy credential or approval capability. Generated artifacts are data/evidence, not authority. |

Keep [existing Core's stage refusal of fixture, custom-action and executable/managed authority](../apps/server/src/server.ts), the [exact HTTPS stage shell](../apps/server/src/staging-web.ts) and [WorkOS project authorization contract](../packages/integrations/src/workos.ts) intact. The separate BFF integration requires explicit review; it is not a generic delegation, auth bypass, or expanded action catalog.

## Provider-supported transport, secret and identity boundaries

- **Owner-controlled secrets.** [Vercel Secrets](https://vercel.com/docs/environment-variables/sensitive-environment-variables) are write-only after saving and can target a project/Preview branch; trusted deployed code can still read them. In a later authorized phase, the owner personally enters the existing *staging* WorkOS key into the official Secret UI, targeting only the reviewed Preview branch; deploy only the reviewed immutable revision. Any session/signing material or narrow service credential follows the approved official secret workflow. No secret in chat, code, browser, Sprite, other projects, public/build output or command logs. Verify presence via metadata only, restrict deploy authority, revoke old credentials and retire old deployments. Do not enable an untrusted branch that can read these secrets.
- **Private stage.** [Vercel Authentication](https://vercel.com/docs/deployment-protection) protects Preview; [All Deployments](https://vercel.com/changelog/protect-production-deployments-for-free-on-every-plan) also protects production domains free on all plans. Preserve an unrelated project and existing public landing; no access exception, share link, or automation bypass for the authenticated stage. Verify gate on all stage UI/API/stream/callback URLs before testing. Register one exact HTTPS WorkOS callback and sign-out URL on the stage application. Browser first passes Vercel Authentication, then WorkOS; the callback is a browser navigation, not authority to remove protection. Keep secure HttpOnly cookies, state/PKCE, CSRF, local redirects, private no-store responses, and same-origin request checks.
- **WorkOS identity.** Use independently configured issuer and JWKS from [official discovery/session docs](https://workos.com/docs/authkit/sessions), exact application Client ID, signature, time, subject, session, org and impersonation checks. Default access tokens do not carry `aud`; validate `client_id`, not a guessed audience/issuer or the AuthKit UI hostname. [Staging](https://workos.com/docs/authkit/environments) is for internal development/testing, not customer traffic.
- **Private Sprite transport.** Fly [scoped child tokens](https://docs.fly.io/sprites/sprites-2/scoped-tokens) support expiring, individually revocable proxy access on an exact existing Sprite ID and named service/port. If separately approved, grant only that private HTTPS access to the host, without exec, files, read/admin, create/config or other resources. Remain admin/private as in [service URL docs](https://docs.fly.io/sprites/concepts/services). This is transport admission, not ownership, consent, or endpoint/method privilege.
- **Trust the actual auth host.** Official [Vercel outbound workload OIDC](https://vercel.com/docs/oidc/api) is available on all plans. Verify its public JWKS, issuer, dedicated audience, subject, immutable owner/project/deployment IDs, environment and validity as documented in the [OIDC reference](https://vercel.com/docs/oidc/reference); pin the reviewed deployment, not every preview. This verifies the workload, not a user/operation. Function tokens can last two hours. Require additional cryptographically authenticated one-use request binding. Fly strips its own Authorization bearer, so independently qualify a separate valid application proof without duplicate/ambiguous credentials. No assumption that Vercel OIDC itself opens private Sprite ingress or authenticates WorkOS management operations. Stop if the scoped transport and application proof cannot both be established.

## Admission, reconciliation and revocation contract

Only independently approved existing typed operations may enter this boundary. First scope it to one bounded project operation already admitted by staging, with no managed agent or arbitrary mutation enabled.

1. **Live authority:** authenticate the exact browser session and re-read authoritative WorkOS user, active organization membership, current permissions and session revocation. Personal tenant is the verified user; organizational tenant is the selected verified organization. Independently bind the actual project membership and role ceiling in Core. A token role, email, workload identity or provider organization role alone does not convey project ownership. Require the exact owner's affirmative approval for the existing operation when necessary.
2. **Bound request:** from verified server facts, construct a canonical record covering actor/session, tenant/project, operation, exact normalized input digest, selected object/surface and expected revisions, approval/evidence digest if applicable, pinned host/deployment/audience, unique request ID, issued time and short one-use expiry. Qualify standard cryptographic request authentication, not a custom secret-transfer mechanism. Never accept a browser-created envelope as authority.
3. **Admission:** verify host and operation proof, exact input/request fingerprint, local current owner/role/policy and prior state inside Core's serialized admission; the fresh WorkOS authority must be checked immediately before that boundary. If work waits or asynchronously defers the effect, a fresh live host authorization and new bound continuation are required. Initially refuse unattended sensitive effects beyond the request. There is no distributed atomic transaction with WorkOS; bound the check-to-commit window and fail closed on any stale/unknown authorization.
4. **Receipt:** the exact effect, revision transition and durable receipt/request fingerprint commit together, preserving existing transaction semantics. A lost response is uncertain, not success or permission to replay. Exact repeats return only the authorized historical receipt, conflicting fingerprints or stale/revoked context fail, and a private read-only historical lookup reconciles without re-executing. Never fabricate completion.
5. **Recheck:** after asynchronous waits and before any subsequent effect or release of private data, verify current WorkOS membership/session/role again and recheck Core project authority. Deny/close expired or revoked authority; reconcile a may-have-committed operation only for a currently authorized owner. No retroactive rollback claims or blind retry. Streams have bounded authorization refresh/reconnect, not an unlimited connection-level grant. Log redacted metadata only.

## Qualification gates (each blocks the next)

| Phase | Required proof |
| --- | --- |
| 0. Offline design | Explicit trust, request, authority and receipt schema; review proposed boundary; no provider/account/resource changes. |
| 1. Synthetic local integration | Real local BFF/Core HTTPS/browser, synthetic WorkOS and service proofs, existing fixture-only/controlled owner workflow and canonical receipts, restart and response loss. Test anonymous/direct-Core/pinned-workload denial; forged or foreign tenant/actor, stale selected revision, wrong role, missing exact approval; revoked membership/session before admission and during delay; expiry, conflicting replay, unknown receipt, no retry, no secret in logs/assets. Keep exact existing staging feature refusals. No live provider, no claims hosted auth. |
| 2. Eligibility + approval | Verify exact existing Merlin-only project, private noncommercial plan eligibility, owner privileges, current allowances/credit and no auto-charge; protected origin, pinned code and narrowly scoped private service access. Separately obtain approval for real secret entry/configuration/deploy; do not provision here. |
| 3. Private hosted auth | Owner-controlled provisioning, actual authorized sign-in and callback, current owner/project/tenant binding, logout and revoked/changed-role denial, direct Core/wrong-workload rejection, exact authorized operation and durable receipt, no unauthorized effect or disclosure. Use only expressly authorized staging test identities/records, no external write-denial probes or unapproved operations. Stop on any uncertain state or charge risk. |
| 4. Later product proof | A genuinely authorized real owner-project agent workflow, independent evidence and actual Fly connector receipt; authentication alone isn't agent/connector qualification. Public production is a separate decision. |

**Stop** if current role/membership, exact identity/pin, scoped ingress, secret owner-entry, approval/receipt integrity, protection, provenance, plan eligibility or spend bound is unknown. Do not disable checks to make a demo pass.

## Limits, rejected paths and fallback

- [Vercel Hobby terms](https://vercel.com/legal/terms) §4 limit use to personal/noncommercial. Private development qualification may fit but a prize-seeking or commercial startup deployment cannot be assumed eligible. [Hobby plan](https://vercel.com/docs/plans/hobby) and [function limits](https://vercel.com/docs/functions/limitations) cap shared usage, max duration 300s and standard request 4.5MB. Preserve state/compute on Sprite, short bounded request/reconciliation and event streams; the existing bounded recorded-voice ingress fits the payload ceiling, not unrestricted media streaming. [WebSockets](https://vercel.com/docs/functions/websockets) require Fluid Compute, consume memory/transfer and reconnect at duration limits. No actual plan/account/credit cost verified in this design; no paid add-ons or upgrades.
- WorkOS environment API keys are broadly privileged ([API authentication](https://workos.com/docs/reference/api-authentication)). User/customer granular keys are for our application's API rather than read-only WorkOS administration. A [Fly custom connector](https://docs.fly.io/sprites/concepts/connectors) securely holds bearer credentials but documents path-based restrictions, while [membership reads and writes share WorkOS resource paths](https://workos.com/docs/reference/authkit/organization-membership). No proof of read-only methods/query identity isolation: do not grant a broad key to Sprite. Public PKCE alone cannot preserve current revocation; already issued JWTs may remain locally valid until expiry ([session resilience](https://workos.com/docs/authkit/session-resilience)). [WorkOS workload federation](https://workos.com/docs/reference/workload-identity) is early access for selected GitHub/GCP/AWS workload identities/endpoints, not a documented Vercel/Fly issuer path.
- **Alternative later:** an ordinary dedicated Fly App owns the WorkOS credential using its official [encrypted app secret vault](https://docs.fly.io/apps/secrets); credential values are injected into trusted Machines, not Sprite. A private narrow broker may keep the existing Sprite-hosted same-origin UI using the [private-network connector](https://docs.fly.io/sprites/sprites-2/fly-private-network) from one trusted Sprite to one designated Fly app host/port. The link is one-way Sprite→app, default org network only, one connector per org; it grants connectivity, not application/session authorization. A reverse host→Sprite call needs scoped private HTTPS ingress. Require the same exact authorization/receipt checks and never expose a general API proxy, replace an existing private-network connection, or widen its grants. New App/Machine uses metered [Fly resources](https://fly.io/pricing/); no creation, credit consumption or secret provisioning authorized now.

**Recommendation:** retain the current fail-closed host. Review and locally test the protected-preview architecture first, then qualify it privately only after owner-controlled secrets, exact deployment/transport, current authority and eligibility are verified. Otherwise defer; no broad connector or authentication weakening.

### Offline in-process owner-read contract experiment

The separately tested `apps/server/test/protected-preview-auth-contract.test.ts`
is a **test-only** lower-bound architectural experiment, not an authentication
host implementation or completion of Phase 1. No production export, route,
server, staging configuration, bearer, JWT, provider key, cryptographic request
protocol, HTTPS, browser transport or proxy is added. The private test harness
models independently verified workload and current directory facts with local
synthetic state and process-local object references. Those references cannot
survive serialization or authorize anything outside the test; they deliberately
stand in for already-verified facts rather than implementing a real proof.
There is no generic operation dispatch, session delegation, receipt or durable
replay service.

The sole fixed operation reads minimal owner project metadata (ID, title,
revision) from a fresh isolated SQLite CoreStore fixture. It derives actor and
organization scope using the existing pure WorkOS staging namespace and
intersects current role ceilings with actual Core ACLs. The trusted synthetic
auth host binds a short, one-use reference to the exact typed read input and
current synthetic session/workload facts. At admission and again immediately
before release after a controlled asynchronous test hold, the harness rechecks
the pinned workload, active session/user/membership/current role, exact local
tenant and owner, and unchanged project revision. A rejected/revoked/expired
read returns no private data. The only fixture state writes are test setup and
explicitly controlled revision changes; the read path changes no project or
event state.

Tests cover unknown and copied references, wrong pinned host facts, forged
browser authority fields, same user in distinct organizations, deliberately
inconsistent local ACL/tenant seed, active provider owner with local
collaborator, stale signed/current role, changed input and project revision,
identity drift, user/membership/session/workload revocation, expiry, authority
unavailability, one-use reference consumption, and revocation during a
simulated private-data hold. They exercise ordinary existing Core read and
membership semantics rather than new application authority. For clarity,
cross-instance reference denial is **not** durable crash/restart reconciliation.

Run the ordinary strict server typecheck and focused offline test:

```sh
npm run typecheck --workspace @merlin/server
node --experimental-strip-types --test apps/server/test/protected-preview-auth-contract.test.ts
```

Actual protected Preview login/session transport, WorkOS/JWKS and workload OIDC
verification, cryptographic request binding, private Fly ingress, distributed
freshness, durable operation admission/receipts, browser/HTTPS and account
eligibility remain independent unresolved gates. Do not enable or deploy any
authentication mode on the basis of this experiment.

### Loopback HTTPS follow-up (test-only, not Phase 1)

The additional test in `apps/server/test/workos-auth.test.ts` uses local
OpenSSL (also required by the existing staging-browser test). It is a deliberately
small serialized-transport lower bound on the preceding in-process experiment.
It uses two temporary loopback HTTPS fixture servers, separately generated and
explicitly trusted local test certificates, the existing real AuthKit staging
authenticator and its **signed synthetic** WorkOS PKCE/JWKS/session/membership
fixture, ordinary JOSE signatures with ephemeral test keys, and the existing
isolated CoreStore owner/tenant/revision check. No external endpoint is called,
no production source, dependency, route, secret or configuration is changed.

A fixed read of only project ID/title/revision prepares without returning private
data; the trusted test BFF rechecks its synthetic session and membership,
finalizes the exact one-use signed request, and rechecks again before any browser-
side response. The local Core fixture verifies the pinned synthetic workload and
bound read proof, and independently checks current owner/tenant/revision. The
actual browser cookie stays in the BFF. Tests verify scoped success, wrong
certificate rejection, direct/anonymous/foreign requests, stale or replayed
binding, and revocation/outage while waiting. No real browser is used: the caller
is a TLS-verifying Node HTTP client. The existing authenticator supplies the
verified scoped principal, not a separately exposed verified provider session
ID, and checks session/membership but does not separately read current provider
user status. The test binds only a fingerprint of the exact authenticated
synthetic cookie, **not** a verified provider session ID.

This is not a production request-authentication protocol, Vercel OIDC or
Fly ingress qualification, provider user-status coverage, a distributed atomic
authorization claim, durable replay/receipt, browser login or restart
qualification. Its in-memory one-use bookkeeping and ephemeral test proofs
cannot authorize operations outside the test. All the remaining Phase 1/hosted
gates and current refusal behavior remain intact.
