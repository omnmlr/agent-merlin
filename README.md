# Agent Merlin

An open-source, persistent visual collaboration environment for humans and their existing AI agents.

**Status:** early prototype in development for Fly.io Hack-mas 2026. Nothing here claims a live deployment or completed provider integration.

## Product goal

Merlin turns ongoing agent work into real, interactive workspaces. A person can converse with Merlin, inspect and directly manipulate the work being done, and translate an approved correction into a reproducible requirement. Existing agents such as Codex remain the workers. Merlin provides the shared environment, persistent context, coordination and verification.

## Architecture and ownership

- `apps/web` — responsive browser canvas, live working surfaces, voice and interaction shell.
- `apps/server` — session orchestration, durable project/event state, authenticated HTTP and streaming events, job lifecycle.
- `packages/protocol` — stable shared contracts for events, surfaces, artifacts, actions, selection and revisions.
- `packages/agent-adapters` — supported managed-agent interfaces, starting with Codex; future ACP/MCP adapters.
- `packages/integrations` — Fly/Sprites, Box, Pinecone, Deepgram, WorkOS adapters and explicit capability checks.
- `packages/intent` — verified visual-feedback-to-requirement and replay compiler (separate hard problem).
- `examples/` — synthetic, disposable sample projects whose behavior can be demonstrated and tested.
- `tests/` — integration, regression, permissions and end-to-end gates.
- `docs/` — decisions, demo plan, setup and limitations.

## Shared boundary v0

Use Node.js 22+, TypeScript, npm workspaces, React/Vite for the browser, and a lightweight HTTP/WebSocket server. An implementation may be independently runnable before monorepo integration. Represent a canvas as a revisioned collection of surfaces and objects, with stable identifiers and provenance. Events include id, projectId, timestamp, source, type and payload. All changes are scoped to the project and use expected revisions where applicable. Render a real artifact or clearly label a fixture. Stream actual observable work/tool events, never private model reasoning or fabricated progress.

The first end-to-end scenario must establish: a managed agent starts a real task; it produces an executable artifact; the canvas exposes a working interaction; a person's correction carries precise context; a verified requirement can be replayed against later output; a project survives disconnect/restart; unauthorized changes are denied.

## Safety and cost

No provider keys, tokens, personal recordings or sensitive data in source control. Generated code is sandboxed, not part of the trusted UI. External sends, destructive actions, deployments, account purchases and spending require explicit authorization. WorkOS roles and local authorization enforce project boundaries; provider keys stay in authorized server contexts. Use fixtures until a live integration is explicitly configured, and label fixtures accurately.

The Hack-mas requirements are an eligible new personal agent running on Fly Sprites with at least one actual connector; see [official rules](https://fly.io/hackmas/). Partner integrations are planned, not asserted live. Full film/website/game tooling is an ambition; the prototype should prove a narrowly chosen actual workflow.

Start from a clean branch and keep tests and checkpoint commits with each meaningful change. Do not publish fabricated benchmarks or imply completed tests. No third-party code reuse without checking and honoring its license, and disclose any pre-existing components.
