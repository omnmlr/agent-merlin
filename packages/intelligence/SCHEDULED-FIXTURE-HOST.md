# Isolated, fixed scheduled checkpoint fixture host

This module is a separate local-only qualification of the recovered Astra
scheduler. It is not exported from the package entrypoint, mounted in Core,
enabled by any application or connected to a model, external worker,
microphone, shell, arbitrary executable instruction, or provider. The
production/legacy fixture HTTP receipt schema is unchanged: its strict v1
parser rejects the scheduler's new fence field. The test demonstrates that
actual mismatch without issuing an HTTP mutation.

The new explicit `scheduled-fixture-v2` protocol is intentionally narrower:
one registered synthetic checkpoint worker/resource and exact `checkpoint` capability, fixed template, exact
session, immutable scheduler grant UUID and current generation/binding/deadline, prior-turn identity, and
open, submit or exact interrupt only. It rejects all other instructions,
tools, selections, review fields, and command types; no path or credential
parameters exist. Current owner/tenant/project authority and the exact
`Coordinator.current(command)` pending fence are independently supplied by
the trusted fixture host, not from a browser or provider. Both are checked
before the atomic commit; expiry, local clock regression, unrelated
predecessor, replay and bounded admission/interrupt counts fail closed.
The small dedicated SQLite database fixes its immutable scope, actual scheduler grant UUID and allowance. The trusted host takes the UUID and expiry from `Coordinator.lease()` before starting the coordinator; it refuses reopening a ledger with a different grant. A mismatched command cannot execute or read back a receipt, even if its shape is valid.
There is no generic transport dispatch or actual provider cost.

The complete strict command envelope, version, scope and fingerprint bind
each accepted historical receipt. The synthetic state change and its receipt
commit atomically. Duplicate dispatch never reapplies the state. Exact
read-only lookup recovers an original receipt after a synthetic lost reply,
including after reopening the private journal and fixture database; missing
or mismatched proof remains unknown. Terminal observation joins the exact
stored submit receipt with its canonical current synthetic turn and records
immutable checkpoint provenance. An interrupt acknowledgement is not
terminal; separate observation closes the exact turn. An owner must separately
accept the completed checkpoint. This is **not** an independently verified
preview, a real agent artifact, or proof that any external work happened.

Tests run the actual recovered Coordinator over the isolated local fixture
host with synthetic state only. The host does not support preview publication,
approved visual plans, measurements, live Codex, or real WorkOS owner sessions.
Existing Core's current owner/receipt/preview/verification joins, manager
serializer fence integration, authenticated browser scenario, provider
entitlements and real execution remain unqualified. No production routes,
existing authority paths or user-owned Astra source checkpoint were changed.
