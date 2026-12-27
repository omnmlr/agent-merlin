# Dedicated synthetic voice call admission ledger

This new provider-independent local broker boundary is not imported by Core,
staging, a browser, an agent scheduler or any real-provider transport. Existing
SponsorState accounts discrete provider workflow operations, not continuous
source concurrency or aggregate duration reservations. This separate
SQLite ledger closes that gap without modifying the existing sponsor budget.
It requires explicit enabled local-synthetic mode, a dedicated local database,
an immutable evidence-bound no-charge allowance and a trusted synchronous
allowance verifier. No real sponsor account or billing claim is made.

Every admitted call binds exact tenant, project, owner, session, source
generation, consent id and consent revision. A trusted callback rechecks
current ownership/session/consent and current allowance before admission,
every media operation, renewal and cleanup sweep. BEGIN IMMEDIATE serializes
the full requested duration reservation and aggregate slot check; a unique
active owner constraint serializes calls across projects in the same tenant.
The same session/source generation can never be re-admitted. Allowance settings
cannot be replaced in an existing ledger to reset usage. The full reservation
is charged once and never refunded, even after observed zero-cost disconnect.
This is conservative duration accounting, not measured provider billing.

An admitted process also owns its termination hook. Other instances cannot
renew or adopt that source. Renewal never extends the hard call deadline.
The host must call allowIO before opening/sending/releasing media and sweep
on a bounded independent timer; false/exception means stop the actual
transport. The gate cannot itself force an unknown external provider socket
to stop. Explicit hangup requests stop, and lost consent, expired lease,
clock rollback, exhausted allowance validity or unresolved termination mark
the source uncertain. The callback attempts local termination outside the
database transaction. Failure or process loss never releases the slot.
A trusted exact-fence disconnect verifier is the only way to close the
record and release occupancy, even if owner authorization was revoked.
Uncertainty remains recorded for the whole reservation after closure; stale
acknowledgements cannot release a newer source. A restarted broker can
reopen the exact ledger for cleanup but cannot adopt another process's
admission. No automatic reconnect or retry is permitted.

The tests exercise actual local SQLite connections and process-like reopen,
and actual 127.0.0.1 WebSocket disconnect, stop and revoke events. This is not
a real provider call or measured production allowance. A future production
broker will need authorized live transport, globally shared durable storage
and trusted verified entitlement/cost evidence, a physical deadline and
disconnect scheduler, and real provider termination reconciliation. No live
network, provider, microphone, credential, token or spending is implemented.
