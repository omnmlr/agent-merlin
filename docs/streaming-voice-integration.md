# Local two-way streaming voice checkpoint

Integrated the frozen scoped voice-runtime branch `3009088c68aa46fa35226621d8b56161252044f9` against main `505d416a72834c01c0a2d6dbc9f24b3829ec2805`. All runtime source/test files remain unchanged; root scripts and CI add the new browser gate.

Independent verification: fresh locked install, strict typecheck, production build and **343/343** standard/integration/Sprite tests passed with no skips or failures. Both actual Chromium audio suites passed. The new local WebSocket fixture delivered 10 measured 80ms PCM packets with non-zero audio samples and five reply frames; real WebAudio playback stopped three scheduled sources during barge-in. No live provider, action dispatch or external network request occurred. Existing recorded WAV workflow also passed.

This is a synthetic full-duplex transport and genuine local browser audio handling, not production speech recognition or model inference. The native Fly Deepgram connector supports HTTP prerecorded transcription and buffered TTS, not WebSocket streaming or the Voice Agent API (see https://fly.io/sprites/ecosystem/). Production bidirectional speech still requires a separate explicitly authorized trusted streaming gateway, privacy/consent policy, and qualification within free credit limits. Do not claim live sponsor execution from fixture results.
