# Public live demo

This is a distinct, no-login workspace build, not a change to the private operator review. It reuses the existing Merlin interface, the actual public OpenChess website in an isolated, fixed-origin frame and browser voice transport. A real local CPU model can answer text or browser-transcribed speech about OpenChess using its public documentation context, or general questions in empty/visitor-created workspaces; no managed Codex execution, authenticated projects, provider keys or native sponsor connector access is exposed here. Browser/device speech processing may leave the device. The UI explains this before recording.

Build with locked dependencies:
```sh
npm ci
npm run typecheck --workspace @merlin/web
npm exec -w @merlin/web -- vite build --mode public-live-demo
node --test infra/public-demo/server.test.mjs
```

Use a dedicated static build directory, an independently operator-provisioned durable budget file initially containing 0, and a pinned local llama.cpp/compatible GGUF model. Do not symlink private files into the static tree. The server listens on 8081; only its exact configured origin is accepted. Example command placeholders are deliberately not production paths:
```sh
node infra/public-demo/server.mjs https://demo--sprite--default--org.sprites.app /approved/dist-public-live-demo /approved/demo-budget /approved/llama-server /approved/model.gguf /approved/llama-lib
```

Public model requests are globally serialized, same-origin, bounded to 2,000 characters and 96 output tokens, with a durable maximum of 24 attempts and no external inference fallback. Restart does not reset the file. The model binds only loopback port 18082 and stops after inactivity. The page has no owner-code prompt or time countdown; when model capacity is spent, the public OpenChess site and local workspace controls remain usable. Host charge limits are independent and must be enforced. The cross-origin live site is read-only from Merlin’s perspective; no DOM inspection or remote edits are claimed. The frame is restricted to the actual public project origin. No personal data or model prompts are written by this server; its only writable durable state is the attempt counter.

Before opening a service, confirm the original private core remains admin-only, use an independently named route, run real inference on the host, reject all private project/auth routes, and verify the app in an anonymous browser. Do not claim native sponsor or managed-agent integration from this demo. Demonstrate those accurately through separate verified engineering evidence.
