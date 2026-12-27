# Local preview read-host experiment

This is deliberately **not** a deployment entrypoint. It is not exported by the
Core app, CLI or any package. It defaults disabled and requires explicit
enablement, the existing WorkOS staging authenticator, an HTTPS `.invalid`
test origin and an actual loopback TLS socket. It accepts only one fixed
metadata-read request and no browser-supplied authority or transport settings.
The browser's cookie remains with the local host; the synthetic peer receives
only a scoped authority fingerprint, exact input, authenticated one-use
request binding and two phases. The existing WorkOS authenticator is checked
before prepare, before finalize, and before private metadata release.

The integration test provisions independent test-only TLS certificates and
generated signing keys, reuses the signed synthetic WorkOS fixture and tests
the extracted host against an independent Core ACL and revision check.
No real provider, browser, keys, public network, authenticated real tenant or
production transport is exercised. The injected function is **not** a generic
proxy or production trust boundary. It exists only to test this one read
lifecycle; real deployment requires the independently reviewed transport and
workload proof, verified session/user identity (the current principal does not
expose a verified sid or separately query user status), durable bounded
replay/receipt handling, operator-owned credential provisioning, exact private
ingress and separate qualification of caller role/revocation.
