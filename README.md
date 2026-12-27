# Agent Merlin

An open-source, persistent visual collaboration environment for humans and their existing AI agents.

**Status:** local integration prototype in development for Fly.io Hack-mas 2026. Shared protocol, authenticated Core, adaptive canvas, managed-agent transport, sponsor adapters and a synthetic message-service demonstrator have been assembled. No live provider inference, deployed Sprite, or completed sponsor integration is claimed.

## Try Merlin locally — no account or model key needed

Use Node 24.24.0 (Node 22.13+ required). From a new checkout:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run demo:web
```

Open **http://127.0.0.1:4711/?fixture=1**. This is an interactive browser-local
fixture, not a running model: select an object in the included website,
change its color or corners, apply the change, and inspect the resulting
revision. No provider, Core connection, or cloud account is required.

## Verify the real local workflow

```sh
npm run typecheck
npm run build
npm run test:all
npm run replay
```

The replay deliberately keeps the original synthetic message-service defect
(4/5 behavior groups pass). A zero harness exit confirms it observed the
mismatch and preserved the approval; it does **not** mean a worker fixed it.

For a distinct real browser verification of managed synthetic worker output,
immutable previews, owner-reviewed correction evidence and local duplex
audio, see [the judge/demo guide](docs/judge-demo.md). These workflows have
independent tests, not a live model or sponsor claim. To interact with the
authenticated persistent message fixture, follow the
[local integration demo](docs/integration-demo.md). The
[verification guide](docs/verification.md) details the test gates and
[specific hosted CI results](https://github.com/omnmlr/agent-merlin/actions/workflows/ci.yml).

**License:** [MIT](LICENSE). Third-party dependencies and any separately identified assets remain subject to their own licenses.

## Product goal

Merlin turns ongoing agent work into real, interactive workspaces. A person can converse with Merlin, inspect and directly manipulate the work being done, and translate an approved correction into a reproducible requirement. Existing agents such as Codex remain the workers. Merlin provides the shared environment, persistent context, coordination and verification.

## Architecture and ownership

- `apps/web` — responsive browser canvas, live working surfaces, voice and interaction shell.
- `apps/server` — session orchestration, durable project/event state, authenticated HTTP and streaming events, job lifecycle.
- `packages/protocol` — stable shared contracts for events, surfaces, artifacts, actions, selection and revisions.
- `packages/agent-adapters` — supported managed-agent interfaces, starting with Codex; future ACP/MCP adapters.
- `packages/integrations` — Fly/Sprites, Box, Pinecone, Deepgram, WorkOS adapters and explicit capability checks.
- `packages/intent` — visual-feedback compiler with explicit owner review and independently measured verification.
- `packages/evidence-runtime` — pinned, bounded Chromium observation of local reviewed artifacts.
- `packages/intelligence` — local intent coordination and durable fixture receipt reconciliation; Core includes a default-disabled owner-only fixture host.
- `packages/workspace-preview` — immutable, scoped preview publication.
- `packages/voice-runtime` — private recorded audio, reviewed reply playback and tested local duplex transport.
- `packages/presence-visual` — the approved blue Merlin character, lossless local artwork, accessible animated presence and state.
- `examples/` — synthetic, disposable sample projects whose behavior can be demonstrated and tested.
- `tests/` — integration, regression, permissions and end-to-end gates.
- `docs/` — decisions, demo plan, setup and limitations.

## Shared boundary v0

Use Node.js 22+, TypeScript, npm workspaces, React/Vite for the browser, and a lightweight HTTP/WebSocket server. An implementation may be independently runnable before monorepo integration. Represent a canvas as a revisioned collection of surfaces and objects, with stable identifiers and provenance. Events include id, projectId, timestamp, source, type and payload. All changes are scoped to the project and use expected revisions where applicable. Render a real artifact or clearly label a fixture. Stream actual observable work/tool events, never private model reasoning or fabricated progress.

The first end-to-end scenario must establish: a managed agent starts a real task; it produces an executable artifact; the canvas exposes a working interaction; a person's correction carries precise context; a verified requirement can be replayed against later output; a project survives disconnect/restart; unauthorized changes are denied.

## Safety and cost

No provider keys, tokens, personal recordings or sensitive data in source control. Generated code is sandboxed, not part of the trusted UI. External sends, destructive actions, deployments, account purchases and spending require explicit authorization. Local authorization enforces project boundaries; WorkOS is a separate, unqualified authentication adapter. Provider keys stay in authorized server contexts. Use fixtures until a live integration is explicitly configured, and label fixtures accurately.

The Hack-mas requirements are an eligible new personal agent running on Fly Sprites with at least one actual connector; see [official rules](https://fly.io/hackmas/). Partner integrations are planned, not asserted live. Full film/website/game tooling is an ambition; the prototype should prove a narrowly chosen actual workflow.

Start from a clean branch and keep tests and checkpoint commits with each meaningful change. Do not publish fabricated benchmarks or imply completed tests. No third-party code reuse without checking and honoring its license, and disclose any pre-existing components.
