# Sprites 2 deployment qualification kit

**Status: offline planning and private fixture verified.** No Sprite was provisioned, no Fly API was contacted by the kit, no Fly credit was claimed or spent by this kit, and no live model/sponsor operation was run. This is an operator runbook, not an automatic deployment or a completed hackathon entry.

For the separately scoped, not-yet-authorized single trusted Sprite and one recorded-speech native-connector qualification, see [Single Sprite qualification](./SINGLE_SPRITE_QUALIFICATION.md). That checklist does not bypass or replace this two-role fixture gate.

Agent Merlin's current standalone Core is explicitly local-fixture/loopback only. A private review of that fixture is deployable in principle using the procedure below. Public sign-in, the actual managed Codex worker, remote artifact transport, and real sponsor operations need separate qualification, approval, and application wiring. Do not put the current fixture on a public URL, or call it live Codex work.

## Zero-risk local plan

From a reviewed repository checkout, use Node 22.13+ (verified locally on Node 24.24.0).

    node infra/sprites/operator.mjs --offline-demo
    node infra/sprites/operator.mjs --dry-run --spec infra/sprites/spec.example.json
    node --test infra/sprites/*.test.mjs

The first command uses a deterministic **synthetic** control-plane snapshot; expected cases are allow, unknown cap hold, soft stop, and runner egress drift hold. The second prints explicit argv lists, purpose, pins and manual gates. Neither command invokes a subprocess, reads credentials, connects to Fly or changes state. There is intentionally **no** --apply, --execute, arbitrary CLI command, deletion, cap removal/increase, URL publication, unattended scheduler, or token input. Do not pipe its output into a shell.

The example has fictional organization/names and a historical timestamp and pin for the verified source benchmark. It is not a ready-to-run live deployment spec. For authorized deployment, create a private, untracked copy containing the exact newly reviewed full 40-character Git commit SHA **including this kit**, your actual dedicated Sprites 2 organization name and unused role-specific Sprite names, the remaining free credit and its expiry. Reobserve credit just before every active phase. The kit will reject missing/unknown caps, wrong identity, missing role/access-policy labels, old metering, unsupported version, incorrect isolation, over-budget spec, and mismatched release evidence. The result is evidence consistency only, not a signed provider attestation or authorization to execute.

### Budget rules (read this first)

Fly currently advertises $1 new-account welcome credit, lasting seven days, without a credit card; this is not proof that Francis's account has that credit. Verify actual dashboard balance, expiry, plan, no card or paid/auto-funded plan, and no other workloads before using anything. No credit or availability assumption. The [Sprites pricing page](https://fly.io/sprites/) and [Fly pricing table](https://fly.io/pricing/) describe the current offers; do not rely on older $30 trial descriptions. Stop if the account cannot be used free.

Use flyctl stable **v0.5.34 or later** (for pushes above 16 MiB, v0.5.39+). Sprites 1's legacy `sprite` CLI is not a substitute. The official [spend limits guide](https://docs.fly.io/sprites/sprites-2/spend-limits) states that the cap is per Sprite, gross list-price spend in the current UTC month. The cap currently includes CPU, memory, hot storage and storage requests, but not retained cold storage or storage egress. Enforcement checks around every five minutes and may overshoot. It is **not a hard instantaneous account charge ceiling**; at month rollover the same limit applies anew. A cap stop cold-stops the Sprite and loses in-memory state, even though durable disk survives. Never increase/remove a cap to recover a demo automatically.

Default example allocation of the verified $1:

| Zone | Per-Sprite gross cap | Earlier manual soft stop | Spec |
|---|---:|---:|---|
| Trusted Core fixture | $0.35 | $0.28 | 1 vCPU, max 2 GiB RAM, durable |
| Untrusted artifact runner placeholder | $0.15 | $0.10 | 1 vCPU, max 1 GiB RAM, ephemeral |
| Unallocated reserve | $0.50 | N/A | Overshoot/cold storage/other costs; not a second budget |

At least 40 cents remain outside the configured caps. The earlier threshold is cap minus the greater of 5 cents and 20% of cap. If the actual remaining free credit cannot satisfy the remaining conservative allocation, stop; do not assume credits reset with monthly gross spend. Check estimated usage more frequently than the provider's five-minute metering interval during active review, and check authoritative account usage separately. With a known in-flight task and unknown meter, stop or cancel safely and reconcile; do not keep waking a Sprite to "check" it. Incur no idle compute intentionally.

## Deployment checklist (manual steps, only after explicit operator authorization)

Every argv in the plan is for **an authorized operator** to review and run separately, never for generated code or a web client. The operator authenticates flyctl using the official method in their own trusted environment. Never submit an admin token via a browser prompt, repository file, command-line option, Docker image, agent environment, or logs. Do not copy a credentials directory to a Sprite. Do not generate real credentials using this kit.

1. **Preflight.** Review `fly version`, then `fly sprites list -o ORG --json` and dashboard. Select a dedicated Sprites 2 org (do not migrate another org), confirm the two intended names are absent, and record the account's real remaining credit, expiry, no card, admin authority and existing workload status. Use exact approved commit and names. A conflicting name is a blocker, not permission to update it.
2. **Create one stopped Sprite, immediately install its limit.** The plan has `--no-start --skip-console`, resource/role labels, and `--required-label`. The durable Core and ephemeral runner have separate caps. After each initial creation, set the approved dollar amount using `fly sprites spend-limit set -o ORG NAME 0.35` (runner 0.15 in the example), display the limit and inspect exact raw GET. Do this before exec, opening a console, uploads, service registration or policies. If cap wasn't accepted or metadata is unknown, stop; do not start "to see whether it works." Repeat separately for runner. A name already existing/cap already present requires reconciliation; do not raise a lower cap.
3. **Qualify identity, budget, privacy.** Use `fly sprites config update` with private admin-only URL auth and auto-idle at 30s; no named service registration. Use `fly sprites info` to inspect actual access policies, services, inbound/outbound grants and connector scope. The fixture stage must have no connectors or service grants in either role. Do not grant any Fly private-network access to the runner. Do not grant wildcard organization connector access, including "all Sprites." The per-role `required-label` supports narrow future scoped tokens (see [scoped tokens](https://docs.fly.io/sprites/sprites-2/scoped-tokens)); it is not a replacement for project authorization. Admin operations happen outside both VMs. No admin or reusable management capability belongs inside them.
4. **Apply host-enforced egress after cap.** Trusted bootstrap permits only registry.npmjs.org, the package-lock host at the benchmark pin. Runner gets deny-all. Use the included policy files (actual CLI syntax verified against official [egress policy docs](https://docs.fly.io/sprites/sprites-2/egress-policies) and [migration CLI examples](https://docs.fly.io/sprites/sprites-2/move-from-sprites-1)). First policy changes may cold-restart the Sprite, which is why cap comes first. Read the policy back without waking. A new release with a different registry or dependency host requires review; no wildcard expansion or default bundle. After installing/building, seal trusted Core to deny-all for this synthetic demo as well. Test actual host isolation separately before trusting it with generated code.
5. **Validate fresh evidence at each barrier.** Read exact pinned API responses at 2026-12-01 using trusted flyctl:
  
       fly sprites api -o ORG /v1/sprites/NAME -H 'Sprites-Api-Version: 2026-12-01'
       fly sprites api -o ORG /v1/sprites/NAME/policy/network -H 'Sprites-Api-Version: 2026-12-01'

   These are GET only, no wake needed. See [Get Sprite](https://docs.fly.io/sprites/api/2026-12-01/sprites/get-a-sprite), [network policy GET](https://docs.fly.io/sprites/api/2026-12-01/network-policy/get-the-network-policy) and [fly sprites api](https://docs.fly.io/flyctl/cmd/fly_sprites_api). Retain the data privately, not in Git, chat or an artifact runner. Build an evidence JSON with current UTC read times and the operator-observed flags. The fields mirror the documented GET schema; if the server shape differs, do **not** invent defaults. The checker expects read/estimated times within six minutes, actual credit observation within fifteen minutes, and at least fifteen minutes before credit expiry. Check for unexpected URL auth, grants or config independently. JSON format (schematic; replace with actual readbacks, never actual secrets):

       {
         "cliVersion": "flyctl v0.5.39 linux/amd64",
         "noCardConfirmed": true,
         "dedicatedOrgConfirmed": true,
         "archiveBytes": 234442,
         "core": {
           "readAt": "YYYY-MM-DDTHH:mm:ssZ",
           "adminOnlyConfirmed": true,
           "noGrantsConfirmed": true,
           "noCredentialsConfirmed": true,
           "snapshot": { "name": "ACTUAL_CORE", "...": "actual GET response" },
           "policy": { "rules": [{"domain":"registry.npmjs.org","action":"allow"}] }
         },
         "runner": {
           "readAt": "YYYY-MM-DDTHH:mm:ssZ",
           "adminOnlyConfirmed": true,
           "noGrantsConfirmed": true,
           "noCredentialsConfirmed": true,
           "snapshot": { "name": "ACTUAL_RUNNER", "...": "actual GET response" },
           "policy": { "rules": [{"domain":"*","action":"deny"}] }
         },
         "release": {
           "sourceCommit": "EXACT_40_HEX",
           "localSha256": "EXACT_64_HEX",
           "remoteSha256": "SAME_EXACT_64_HEX",
           "releaseDirectory": "/home/sprite/merlin-EXACT_40_HEX",
           "reviewed": true,
           "buildPassed": true,
           "integrationPassed": true
         }
       }

   Run `node infra/sprites/operator.mjs --verify --spec /PRIVATE/spec.json --evidence /PRIVATE/evidence.json --stage configure` before policy changes; reuse it with fresh files and `--stage bootstrap` before uploading/installing, `--stage extract` before extraction (requires exact reviewed local/remote SHA-256), and `--stage sealed` before fixture review (requires build/integration PASS and deny-all on both). The configure stage expects the verified private settings, caps and role labels already applied. The explicit spec/manual create steps permit a first cap readback before the second Sprite exists; never use a synthetic sample to replace a real readback. Any hold is nonzero and blocks further active work. Stop decisions mean shut down known matching owned Sprites gracefully and inspect; never stop an unrelated name discovered in an invalid response.

6. **Pinned archive only.** Inspect the exact source commit and tracked paths (no keys, tokens, private state, private recordings, untrusted/generated executable code or unsafe archive entries). Use the plan's `git cat-file -e SHA^{commit}` and `git archive` with exact SHA, not a working tree or `main`. Ensure a new local archive name; record its digest and byte count. Transfer only this archive to the trusted Core using `fly sprites file push`. It is root-owned after push; verify it is readable by the worker before extraction. Compare remote SHA-256 to the local recorded value and confirm `--stage extract`; create a new directory, never overwrite a release; extract as the unprivileged default `sprite` user. Check Node >=22.13 (tested 24.24.0); if not present, stop and qualify an explicit pinned supported runtime, not an unreviewed install script. Run `npm ci --ignore-scripts --no-audit --no-fund`, then `npm run build` and `npm run test:integration`, as separate bounded execs. Reobserve spend between phases, even a failed phase. Do not install/run arbitrary user-generated packages on trusted Core. The runner stays empty and isolated. No operator token travels in archive.
7. **Private owner fixture review only.** Seal Core egress and confirm deny policy, source digest and tests. Create a *new* private state directory outside release (mode 0700), with a fixture-only, random URL-safe bearer in file `owner-token` (mode 0600, owner is `sprite`). Operator creates/stores the bearer in a private password manager or trusted local protected file without printing it, provides it through approved protected stdin to a fixed `cat` destination under the newly created state directory, and never puts it in arguments or a URL. File push is root-owned, so do not rely on it for a user-owned secret. Example of a non-secret remote path pattern (use exact validated names/pin, authenticate locally; local secret input is redirected privately):
  
       fly sprites exec -o ORG -s CORE --timeout 2m --no-port-forward -- mkdir -m 700 /home/sprite/.merlin-state-SHA
       fly sprites exec -o ORG -s CORE --timeout 2m --no-port-forward --stdin -- sh -c 'umask 077; set -C; cat > /home/sprite/.merlin-state-SHA/owner-token' < /PRIVATE/fixture-owner-token

   The launcher refuses permissive directories, symlink/malformed tokens, source-tree state, unsafe flags or an occupied port. It launches the reviewed local Core with `local-fixture` auth and managed agents disabled, checks unauthenticated HTTP is rejected, seeds actual synthetic data via authenticated loopback, runs built Vite preview on loopback, and emits only a bounded, non-secret readiness summary. It keeps the session no more than 10 minutes, then terminates its own children; it does not register a service or keep-awake daemon. Run the plan's fixture-review step in a terminal, then the private proxy in a second terminal. Open `http://127.0.0.1:4711` and connect to the fixture Core using the secure owner bearer. No third-party or model calls occur. Close the tunnel after review; active exec or open proxy/WebSocket/SSE connections keep the Sprite awake. See [proxy](https://docs.fly.io/flyctl/cmd/fly_sprites_proxy), [service URLs](https://docs.fly.io/sprites/concepts/services), and [sleep/wake](https://docs.fly.io/sprites/concepts/lifecycle). The approved HTTP endpoints are loopback only. An assigned private URL is not an invitation to publish or expose a token; do not register the current fixture as `http` on it. Future actual demo URL must have separately approved end-user authorization, service registration and data/sponsor safety review before publication.
8. **Stop/reconcile.** Disconnect proxy and exec; when no active task, allow 30s idle or issue the plan's exact graceful warm-stop commands on known owned Sprites. Inspect readback until cold/warm/suspended (no auto-retry, no destructive cleanup). An ephemeral runner may lose disk across cold stop/host move: export only reviewed non-secret artifacts by hash before stopping; never trust it for persistent Core state. Durable Core data and SQLite survive, but in-memory sessions aren't guaranteed; test recovery from persisted state. This kit deliberately cannot destroy, restore, fork, or remove spending caps. Storage at rest still bills even after stop; a later explicit cleanup decision is necessary, not just leaving indefinite retention. Monitor credit expiry and UTC month boundary. No auto-start/scheduled wake.

## Separation and real-provider qualification

`trusted Core`: authenticated app data, approval records, session/persistence and only explicitly approved connector operations. The current private fixture runs with all real providers disabled. To qualify a future trusted Box/Pinecone/Deepgram/WorkOS operation, choose a dedicated authorized sandbox account, grant exact designated role only through the supported connector/dashboard, keep credentials off generated code and prefer Fly's managed gateway; verify scoped access, actual data-plane readback, budget and consent. No credential URLs flow to the browser. This guide and plan do not grant, discover, store, or invoke those accounts. See [Sprites 2 connectors](https://docs.fly.io/sprites/sprites-2/connectors).

`artifact runner`: separate hardware-isolated ephemeral Sprite, deny-all public egress, no connector or service/private-network grants in either direction, no secrets, no management token, no Core DB or shared home, no private URLs forwarded, only reviewed code/bytes per an eventual scoped transfer. No fork from a credential-bearing Core image. Host-managed egress is not sufficient if an internal gateway is granted or service grants expose a trusted endpoint. Its placeholder can remain stopped; the current Merlin code has not qualified a remote artifact execution protocol. Do not run generated code on Core and do not retrofit a broad access grant to make it work.

A **real managed Codex** demo needs a separately authorized isolated managed-worker role with only the Codex connector (not the other sponsor credentials), exact account/permission and consumption gate, and qualified separate artifact runner. Do not run arbitrary generated code in the provider-bearing worker. A third Sprite would need its own explicit budget and reviewed limits, or redesign using fewer trusted roles only after passing threat modeling. No such Sprite is provisioned here. The Fly connector must be verified live, with an authorized synthetic task and observed evidence, before saying the hackathon's actual connector requirement is met. No claims of actual sponsored inference, credentials, deployment, production auth, public service URL, or award eligibility from this kit alone.

### Errors and evidence

- 401/403: verify correct org and roles, account activation, scope and backend. If `sprite_spend_limit_reached`, stop; never auto-raise/remove the limit or wait for month reset as a workaround.
- 429: reconcile actual plan limit and resources; don't fork/create more or upgrade paid plan to get around quota.
- 124 or `exec_timeout`, `exec_stream_lost`, `operation_timeout`: outcome may be uncertain. Inspect exact Sprite status and existing files/session, compare pin/digest, and preserve intended work before any separately approved retry. A successful HTTP status is not proof a streaming action succeeded; inspect final NDJSON/CLI status and subsequent GET. Don't blindly repeat create, cap changes, uploads or prompt execution.
- New policy cold-restart, `service_unreachable`, unexpected 503: inspect state, spend stop reason, configured listener and permitted private tunnel; don't make URL public or loosen network policy as a remedy. See [official troubleshooting](https://docs.fly.io/sprites/sprites-2/troubleshooting).
- Secret redaction: the tools never accept tokens or print raw response/error bodies. An operator still must protect raw GET responses (these can contain sensitive config), avoid debug/verbose CLI output, and report only role, confirmed status, non-secret commit/file/checksum, budget status and sanitized error code/request id. No secrets in this repo or generated workspace.

## Measured local workload and estimated Fly cost

Clean local checkout of **91bbaf8ad6358547bbdf9aff52ae29d5db322593** on Node 24.24.0, with cached offline npm dependencies (36 installed). All tracked code remained byte-identical; only the new launcher was added in isolated scratch to qualify the same Core and static build. Measured using shell time; no live Fly meter.

| Local phase | Wall seconds | CPU seconds (user+system) | Verification |
|---|---:|---:|---|
| Build all workspaces | 9.719 | 19.261 | PASS |
| Integration + Intent compatibility | 3.862 | 6.881 | 11/11 PASS |
| Replay | 0.417 | 0.650 | harness verified; intentionally failing baseline 4/5 scenario groups |
| Private launcher check-only | 0.825 | 0.976 | actual local authenticated readback; unauthorized denied; built web served |
| Total measured, excluding install | 14.823 | 27.768 | no live provider or Fly |

Source archive 234,442 bytes; source plus installed dependencies and built files 99,976 KiB (about 0.095 GiB), excluding Git; durable fixture state 120 KiB. The cached install took approximately one second but was not timed in the CPU total. Local host concurrency differs from the proposed 1-vCPU Sprite, Node availability, package fetch and start overhead; RAM usage and remote storage requests were **not** measured. Thus the measured CPU component is a local benchmark, not a promised remote cost.

At listed rates CPU $0.0385/CPU-hour, memory $0.021875/GiB-hour, hot storage $0.000683/GiB-hour and retained cold storage $0.000027/GiB-hour. Applying the rates to local measured CPU, assuming serialized wall time equal to CPU time, max 2 GiB RAM and 0.1 GiB data retained seven days gives roughly $0.0011 subtotal. This does not account for remote install, base/image overlay, idle review time, storage requests or provider use.

For a much more conservative operator **planning scenario**, assume 20 active minutes at full 1 CPU / 2 GiB Core, 5 GiB hot and retained for seven days, plus five active minutes full 1 CPU / 1 GiB ephemeral runner. At the current list rates:

- Core subtotal $0.051235 = CPU $0.012833 + memory $0.014583 + hot $0.001138 + cold $0.022680.
- Ephemeral runner subtotal $0.005031 = CPU $0.003208 + memory $0.001823; no durable storage.
- Combined estimated subtotal $0.056266 (about **5.63 cents**, not a hard maximum). Storage request counts/egress, actual used disk, other platform/plan expenses, model/sponsor inference, tax and billing variance are excluded; the provider cap also excludes cold storage. Keep the 40+ cent reserve, recheck actual account and stop at the soft threshold. The separate checks and observed usage matter more than this illustrative estimate. No live price or credit balance was verified.

## Local private fixture smoke

With the built candidate and local dependencies already present, create a new disposable state directory outside the source root (mode 0700) and privately generate a password-manager-compatible random test bearer into its owner-token file (mode 0600). Run:

    node infra/sprites/run-private-fixture.mjs --fixture-only --state-dir /ABSOLUTE/PRIVATE/STATE --check-only

Optional distinct `--core-port PORT --web-port PORT` flags are allowed only with `--check-only` to avoid local concurrent-test collisions; live private review uses the fixed 8787/4711 loopback pair. Check-only verifies the actual fixture and exits, shutting down its own child processes. No live credentials, model, Fly API or real provider usage. Tests include invalid mode, arbitrary/public host, private-path/token permission and symlink guards, release pin/digest, soft-cap and credential non-disclosure, dry-run fake-executable trap and deterministic synthetic control-plane decisions. A local green result is not successful live deployment.
