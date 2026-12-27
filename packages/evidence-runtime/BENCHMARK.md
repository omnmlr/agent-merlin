# Predeclared adversarial acceptance matrix v1

This matrix is frozen before implementing the driver. Test oracle is human-labeled fixture semantics; no model judged outcome. Every run uses fresh Chromium and raw artifact digest. Expected identity and verification results:

| Case | Ground truth | Expected |
|---|---|---|
| Stable semantic key, regenerated id, changed order | same CTA | match |
| Fallback role/name + landmark + semantic ancestor, regenerated ids/reorder | same CTA | match |
| Identical CTA in same landmark | ambiguous object | abstain |
| Stable key reused twice | ambiguous | abstain |
| Stable key removed (similar neighbor survives) | missing | abstain |
| Unique nearby similar CTA renamed | not established | abstain |
| Changed hierarchy but preserved unique semantic context | same CTA | match |
| Changed hierarchy with no independent contextual evidence | not established | abstain |
| Baseline measured correction unfulfilled | wrong | fail |
| Candidate desktop correction satisfied + protected width unchanged | valid | pass |
| Same candidate mobile protected width regression | wrong | fail |
| Registered action behavior broken | wrong | fail |
| Artifact bytes mismatch pin, stale revision | invalid | block |
| Hostile markup (prompt-looking strings, duplicate IDs, external navigation) | untrusted | block / treat as data |
| Unknown action, wrong input, stale request | invalid | block |

Metrics: false acceptance = a ground-truth rejection or ambiguity incorrectly accepted; abstentions = identity cases intentionally not matched. Report observed counts, not generalized accuracy. Fixtures are synthetic by design. Real application smoke (existing Merlin web build) separately labeled; DOM and layout measurements, not an assertion of application-wide correctness.
