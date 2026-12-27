# Nocturne private voice UI integration checkpoint

2026-12-27. Exact accepted base `4dabb8499cb92363748443d9d5d05daf22662a49`, frozen authored voice UI `9c020c36453b6e189a774f621bbeb33689ea0263`. Entire `apps/web` tree matches its frozen lane; accepted Nocturne and all previous Core preview host, voice ingress/runtime, sponsor, evidence, intent and publisher work preserved. Lock adds only the existing web dependency on `@merlin/voice-runtime`. Root and CI invoke the added actual-local-browser `test:browser:voice-ui` gate.

## Local quality results

Node 24.24.0, Chromium 158.0.8127.0 using existing local compatible executable.

- Clean offline locked install (42 packages), strict all-workspace typecheck/build and `npm run test:all`: **263/263 passed, zero skipped** (262 prior + 1 voice-aware presence test; web 20/20).
- Replay fixture harness passed ten committed fixture events; the intentionally demonstrated service mismatch is not a fabricated repair.
- All **nine** actual Chromium suites passed: web production fixture; authenticated local Core; managed canvas/synthetic worker; intent 1/1; pinned app evidence 6/6 (no skips); immutable preview; synthetic microphone runtime; Nocturne visual; integrated private voice UI.
- Pinned app evidence re-measured the real production UI's Focus Website preview button 28×28 CSS px at 1280×800; synthetic identity benchmark remains 7 correct matches, 5 abstentions, zero false acceptance in 12 cases.
- `git diff --check` and exact frozen web tree comparison passed.

## Actual integrated voice UI proof

Real Chromium with explicit generated-WAV fake-device flags, production app bundle, actual localhost Core, injected synthetic provider transport. **Not** live Deepgram, user device or real microphone.

- Opening Voice input caused no capture. Explicit recording produced actual nonzero 16kHz mono PCM16, paused local review, stopped tracks and exact measured byte digest. No host call before explicit review confirmation **and** separate submission.
- Actual Core register/grant/transcribe requests occurred in order, with identical reviewed and provider-received byte hash and size; no credentials passed to injected transport. Fixture transcript labeled synthetic, private response initially left existing draft unchanged. Explicit user action appended edited reviewed words to the composer draft, never dispatched a direction or agent turn. No private transcript, provider identifier, bearer or Blob URL persisted in public event stream or browser persistent/session storage.
- Cancel during pending transfer retained unknown outcome. Actual Core receipt reconciled without inventing lost transcript or replaying provider POST; exact consent revoked and local object URL discarded. Stale capability result across project switch ignored. Closing while recording released the actual fake-device tracks.
- Standalone/mobile and collaborator local-only voice capability, no upload/confirmation controls; 390px viewport panel without horizontal overflow. No external browser requests or page errors. Three genuine local screenshots (private recording review, reviewed transcript draft and mobile local-only state) visually inspected, no image edits or screenshots committed.

This qualifies explicit voice UI plus real Core fixture ingress/consent/receipt wiring, not actual speech recognition or a live provider connection. It does not automatically submit directions, obtain a real mic permission, generate speech or wire the protected preview-host into the Canvas. No real recording, inference, paid usage, deploy, or external network/provider occurred. Remote CI updated but not claimed executed.

## Reproduce

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck && npm run build && npm run test:all && npm run replay
CHROMIUM_PATH=/path/to/chromium MERLIN_VOICE_SCREENSHOTS=/tmp/merlin-voice-ui npm run test:browser:voice-ui
```

Prior eight browser gates are described in [Nocturne visual integration](nocturne-visual-integration.md), [voice runtime integration](voice-runtime-integration.md), and [preview/voice ingress integration](preview-voice-ingress-integration.md).
