# Observed benchmark results

2026-12-27. Baseline repository 78352537e59ff8b2ec933ea6ca42686541d3f4a8; matrix recorded before implementation at 1c69294ecd653e1f1f849b01ac614a87c4e8b605.

Environment: Node 24.24.0, Chromium 158.0.8127.0 (sandbox enabled), Playwright Core 1.62.1. The system Chromium launcher lacked its underlying executable in this environment; tests used an existing sandbox-capable local extracted Chromium binary via CHROMIUM_PATH, not an unsandboxed fallback.

- Strict TS build and unit tests: **2/2** (10 identity cases and immutable byte-manifest/path rejection).
- Real Chromium suite: **6/6, zero skipped**, with actual repository web build supplied.
- Synthetic real-browser identity decisions: **12**, 7 correct matches, 5 correct abstentions, **0 false acceptance** on this labeled matrix. These are finite fixture counts, not population-level accuracy.
- Baseline measured correction: failed. Fixed candidate: passed at 768×480 and 360×640. Candidate with protected sidebar-width mobile regression: desktop passed, mobile failed. Wrong viewport under an existing approved setup: blocked.
- Real typed click verified the resolved action target. Candidate with corrected width and intact protected text: passed; candidate with protected receipt/health regression: failed. Typed fill verified actual focus and input value; invalid scope, unknown action and incorrect input were rejected and the run tainted. Artifact mismatch, stale pin, stale action and external navigation blocked. Page-main-world getBoundingClientRect monkeypatch did not falsify isolated-world width. Prompt-looking text stayed data.
- Separately, unmodified existing @merlin/web Vite production artifact loaded offline in its explicitly local fixture UI: measured actual "Focus Website preview" button **27×27 CSS px** at 1280×800; exact logical object recaptured and re-observed. Bundle digest b48eb6bbd5e8db1b4fe6e0188e2b4193dd64017cf35a3dd2fe185e31725eb7d8. This is an existing application render, not a live Core/agent or hosted provider demonstration.

No external calls, inference, real account operations or paid services in the browser tests. Test assertions and fixtures are reproducible; no judge inputs or hidden metrics manipulated.

Follow-up compatibility review: shared protocol parseArtifactRef/parseSurface/parseSelection/parseEvent and validateActionRequest succeeded on the real capture; existing Core validation artifactRef/surface/actionRequest/eventPayload succeeded on the same shapes. The canonical reference is merlin://bundle/<digest>. Concurrent mutation of the caller request (oversized text, different project/revision/request ID) did not alter the actual typed value or trace. Native bundle brand rejects subclass/proxy/forged prototypes.
