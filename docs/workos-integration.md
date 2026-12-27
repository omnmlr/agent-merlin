# WorkOS staging Core integration: local verification

This candidate incorporates WorkOS Core checkpoint
`7de3e7a33f57002a236567504ab49b76f3a723dc` on the accepted managed canvas
baseline `78352537e59ff8b2ec933ea6ca42686541d3f4a8`. The lockfile adds the
exact JOSE 6.3.1 dependency. The nine original server files are otherwise
unchanged; the accepted canvas, intent compiler, managed adapter, licensing
and fixture behavior are preserved.

## Verification

- Clean npm ci, strict TypeScript, production build, test:all and replay passed.
- 177 automated tests passed, including all ten new WorkOS Core tests.
- All four actual Chromium suites (standalone canvas, authenticated fixture
  Core, managed synthetic worker, and original Astra layout) passed.
- The root fixture CLI reported local-fixture authentication, no external
  provider and managed agents disabled. Repeated demo:seed created then
  reused the same local synthetic project.
- The WorkOS tests use locally signed JWTs and explicitly mocked provider
  transport. They verify PKCE/state/cookie behavior, signature and claim
  checks, tenant/project access, role ceilings, session revocation and
  provider outage, same-origin mutating requests, stream reauthorization,
  migration and actual CLI startup. They do not contact a real WorkOS
  environment. The fixture/browser tests remain separate.

## Independent boundary review

The implementation pins the JWKS endpoint and issuer, verifies RS256
signatures and the exact application/client, requires an enrolled
organization and active session, and intersects the token's mapped role,
current provider membership and durable project ACL. It names principals
using immutable provider IDs scoped to the application and organization,
not email addresses. Separate local fixture projects retain their null
authentication scope across migration. Browser session cookies are
Secure/HttpOnly/SameSite; state is single-use and bound to a short-lived
PKCE login flow. Cookie-authenticated writes and WebSocket upgrades require
the configured exact origin. After stream admission, each new batch and
the heartbeat rechecks provider authorization before emitting events.
The standalone staging CLI disables managed providers and denies a mixed
fixture/external authentication configuration. No production key is accepted.

WorkOS public API documentation is consistent with the intended session
JWT claims, application binding, per-client JWKS endpoint, session
listing/revocation and organization membership lookup:
[session tokens](https://workos.com/docs/reference/authkit/session-tokens),
[session management](https://workos.com/docs/reference/authkit/session),
[organization memberships](https://workos.com/docs/reference/authkit/organization-membership/list),
and [AuthKit sessions](https://workos.com/docs/authkit/sessions).
That comparison is documentation review, not provider execution.

## Live qualification gap

A successful mocked test is not a live WorkOS authentication claim.
Before explicitly enabling staging, independently confirm the actual
environment's metadata issuer and JWKS, exact client ID and authorized
organization/primary-role mappings, configure access-token duration at or
below 300 seconds, and use an isolated staging database and trusted HTTPS
same-origin frontend, /auth and /api ingress with the configured callback.
Current strict validation intentionally rejects unsupported custom issuer,
claim, token, audience or impersonation configurations rather than
guessing a replacement. The existing fixture browser shell is not an
end-to-end hosted AuthKit sign-in/sign-out experience. An authorized
staging browser login, project privilege isolation, cookie scope,
logout/revocation, role downgrade and stream termination need real
operator-controlled verification.

The staging BFF deliberately does not retain refresh tokens: short-lived
access-token expiry requires a new sign-in. Because live session and
membership checks occur at authenticated requests and stream batches,
measure provider rate limits, latency and outage behavior before scaling.
Single-process in-memory state and a trusted reverse proxy are explicit
constraints, not a production distributed deployment design.
No active provider operation, public deployment, account/credential
access or expenditure was made in this integration.
