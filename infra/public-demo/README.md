# Public live demo

This is a distinct, no-login workspace build, not a change to the private operator review. It reuses the existing Merlin interface, the actual public OpenChess website in an isolated, fixed-origin frame and direct microphone capture and native Deepgram speech transport. A real local CPU model can answer text or native Deepgram-transcribed speech about OpenChess using its public documentation context, or general questions in empty/visitor-created workspaces; no managed Codex execution, authenticated projects, provider keys or arbitrary connector access is exposed here. A one-time Start call consent allows visitors’ own voice to be sent through the Fly native Deepgram gateway for transcription; replies are synthesized by Deepgram. No browser SpeechRecognition dependency, no overall call timer. Only speech turns are transmitted; 30 seconds maximum per turn. Muting, ending or hiding the page stops capture or prevents transfer. The existing shared attempt budget is reserved before each voice turn.

Build with locked dependencies:
```sh
npm ci
npm run typecheck --workspace @merlin/web
npm exec -w @merlin/web -- vite build --mode public-live-demo
node --test infra/public-demo/server.test.mjs
./node_modules/.bin/esbuild infra/public-demo/native-voice.ts --bundle --platform=node --format=esm --outfile=infra/public-demo/native-voice.bundle.mjs
```

Use a dedicated static build directory, an independently operator-provisioned durable budget file initially containing 0, and a pinned local llama.cpp/compatible GGUF model. Do not symlink private files into the static tree. The server listens on 8081; only its exact configured origin is accepted. Example command placeholders are deliberately not production paths:
```sh
node infra/public-demo/server.mjs https://demo--sprite--default--org.sprites.app /approved/dist-public-live-demo /approved/demo-budget /approved/llama-server /approved/model.gguf /approved/llama-lib
```

Public model requests are globally serialized, same-origin, bounded to 2,000 characters and 96 output tokens, with a durable maximum of 24 attempts and no external inference fallback. Restart does not reset the file. The model binds only loopback port 18082 and stops after inactivity. The page has no owner-code prompt or time countdown; when model capacity is spent, the public OpenChess site and local workspace controls remain usable. Host charge limits are independent and must be enforced. The cross-origin live site is read-only from Merlin’s perspective; no DOM inspection or remote edits are claimed. The frame is restricted to the actual public project origin. No personal data or model prompts are written by this server; its only writable durable state is the attempt counter.

Before opening a service, confirm the original private core remains admin-only, use an independently named route, run real inference on the host, reject all private project/auth routes, and verify the app in an anonymous browser. Native speech starts only with an independently verified existing Deepgram grant and available promotional balance; the operator creates the private marker native-voice-enabled beside the static root containing approved-existing-credits. The validated native gateway adapter only allows one transcription and one speech synthesis per admitted turn, with no retry or paid fallback. Never expose arbitrary gateway calls. Managed Codex remains out of scope.
