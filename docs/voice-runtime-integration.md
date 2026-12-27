# Browser voice runtime integration checkpoint

2026-12-27. Exact accepted base `2b9c1aafe0923062531f4bfc86cb4b4fc88c603e`; frozen voice-runtime package `c0dcb945c04bbe9dde4d06ea6659450db5bbdc2d`. The package tree is unchanged from that commit. All prior Main lanes were preserved. Root lockfile adds only the voice-runtime workspace link/package metadata; root and CI include `test:browser:voice` against the explicit fake-device local fixture.

## Verified locally

Node 24.24.0, Chromium 158.0.8127.0 from existing local compatible executable.

- Clean `npm ci --offline --ignore-scripts --no-audit --no-fund` passed (42 packages).
- Strict all-workspace `npm run typecheck`, `npm run build`, `npm run test:all` passed: **251/251, zero skipped** (239 prior + 12 voice-runtime).
- `npm run replay` passed the fixture harness, ten committed events; does not claim the deliberately illustrated service regression passed.
- All seven local Chromium suites passed: production web fixture, authenticated loopback Core, managed canvas/synthetic worker, intent layout (1/1), pinned browser evidence (6/6, zero skipped), workspace preview, and actual voice fake-device.
- `git diff --check` and exact frozen package comparison passed.

## Actual browser voice capture proof (synthetic input and receipts)

The browser test built a production Vite bundle, used real getUserMedia, AudioContext, AudioWorklet, PCM conversion and browser hashing against an explicitly generated local WAV fake device; no real microphone access. Observed:

| Measurement or assertion | Result |
| --- | --- |
| Actual WAV | 12,076 bytes, 16,000 Hz, mono, 16-bit PCM |
| Nonzero samples | 5,181 |
| Maximum PCM magnitude | 1,948 |
| Local preview paused, no autoplay | Pass |
| Capture tracks ended | Pass |
| No host call before explicit confirmation and send | Pass |
| Exact synthetic Core register/grant/transcribe sequence | Pass |
| Bounded 500 ms automatic stop | 16,044 bytes |
| External requests | 0 |
| Live provider calls | 0 |

The fixture measured real audio mechanics, consent and bounded transport sequencing, not actual speech recognition, audible reply, device permission behavior on a user's phone, or Deepgram live qualification. The browser runtime and Core voice ingress are in the same source tree, but browser UI integration and an actual authenticated session with the provider remain separate. Preview publisher and prior evidence/runtime checks remain independently verified. No public deployment, real recording, external provider or paid service was used. CI workflow was updated and its equivalent local tests ran; remote CI execution not claimed.

## Reproduce

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck && npm run build && npm run test:all && npm run replay
MERLIN_CHROMIUM_EXECUTABLE=/path/to/chromium npm run test:browser:voice
```

Prior six browser commands are documented in [preview/voice ingress integration](preview-voice-ingress-integration.md). The voice fixture's explicit fake-device flags and generated test WAV are necessary to reproduce local measurement without requesting a real microphone.
