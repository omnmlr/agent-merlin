# Managed workspace preview host integration checkpoint

2026-12-27. Accepted base `9ad033b99f3c58740fbb18532e3d02982512d2f5`, frozen Core preview host `9a504232c31bae4c7ba233edd1bc2b86635e58c5`. Entire `apps/server` matches the frozen host lane; previously accepted voice ingress is already included and unchanged. Nocturne, browser voice runtime, separate preview publisher, evidence, intent, sponsor and managed adapter packages preserved. Root lock changes only the existing server dependency on `@merlin/workspace-preview`.

## Observed local quality gates

Node 24.24.0, Chromium 158.0.8127.0 using existing compatible local executable.

- Clean locked offline install (42 packages), strict root typecheck, build, `npm run test:all`: **262/262 passed, zero skipped** (257 prior + 5 Core preview host tests; Core 57/57).
- Replay fixture harness verified ten committed events. Demonstrated service mismatch remains a mismatch.
- All eight previous actual Chromium suites passed: production web, authenticated loopback Core, managed canvas/synthetic worker, intent layout 1/1, pinned evidence 6/6 with no skips, immutable workspace preview, voice fake device and Nocturne visual. Real Nocturne production fixture still measured 28×28 CSS px at 1280×800 for the selected Focus Website preview button; synthetic identity matrix retained 7 matches, 5 abstentions, zero false accepts.
- `git diff --check` and exact frozen Core comparison passed.

## Actual local Core HTTP publication tests

The five new tests use an actual disposable synthetic worker subprocess, loopback HTTP, current fixture roles, durable private SQLite and the real publisher:

1. Two completed turns publish r0/r1 with different manifest SHA-256 and accurate separate raw HTML SHA-256, exact accepted/file/completed lineage, authoritative surface events, exact historical GET/HEAD bytes across restart, idempotent original receipt and no additional duplicate event. Caller-chosen path, stale revision, wrong turn, unauthenticated/non-owner access, mismatched pin, missing asset and query-token URL are rejected. Cache controls and CSP script-off verified.
2. Active/unknown/interrupted turns, missing/symlink/changed post-completion file cannot publish. Restoring exact captured completed file permits the valid publication.
3. Fixture ticket is an exact-pin, two-minute HttpOnly SameSite=Strict cookie; it is not a bearer passed to the iframe or URL, does not survive restart and never overrides a current role downgrade. Owner membership is revalidated; viewer/collaborator/outsider denied.
4. Corrupt persisted raw bytes cause startup failure, never fallback to latest workspace bytes.
5. Host disabled by default, staging isolation enforced, unqualified external auth mode is serve-only and cannot publish; external mode needs HTTPS.

## Scope and limitations

Publication is enabled only via trusted host fixture configuration, not a public request or default CLI. Owner must explicitly publish an exact completed attached fixture turn with empty queue and durable nonambiguous admission/lineage; subsequent publication requires current authoritative surface revision. Only the fixed canonical ordinary single-link `preview.html`, nonempty UTF-8 and at most 512 KiB, can be read; symlinks and changed-during-read data fail closed. Host stages the one file in its private isolated 0700 directory rather than exposing the worker tree; scripts disabled. Publisher bounded to 8 projects/16 retained revisions, no silent eviction; private durable SQLite contains actual retained bytes and manifests. Protected owner-scoped same-origin URLs serve those exact retained bytes, with no arbitrary path, latest fallback, credentials/event serialization, or unauthenticated CORS. Fixture loopback only; external auth mode is serve-only, with existing verified tenant/role and HTTPS requirements. Production isolation, protected ingress and live identity/provider remain unqualified.

This verifies the actual Core HTTP publication path independently of the separately verified preview iframe/publisher and Nocturne browsers. It does **not** claim the Canvas now automatically publishes or embeds the Core-protected output; UI wiring and live provider qualification are separate. No real microphone, provider/API inference, production deployment, credentials, or spend occurred.

## Reproduce

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck && npm run build && npm run test:all && npm run replay
# Focus on the new actual loopback fixture publication tests:
npm test --workspace @merlin/server
```

The eight actual browser commands are documented in [Nocturne](nocturne-visual-integration.md), [voice runtime](voice-runtime-integration.md), and [preview and voice ingress](preview-voice-ingress-integration.md). All existing CI gates remain unchanged; equivalent local tests ran, remote CI not claimed.
