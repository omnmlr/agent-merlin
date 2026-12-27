# Agent Merlin voice runtime

**Browser-side recorded push-to-talk, not a streaming voice agent.** This package implements actual microphone capture, a private local preview and an explicit owner-approved upload to Merlin Core's sponsor host. It never connects to Deepgram directly, supplies a provider token, auto-starts recording, submits a prompt, or retries a possibly admitted operation. It has no runtime dependencies.

## What works

- A user gesture starts `navigator.mediaDevices.getUserMedia` in a secure context. Actual audio frames flow through a Web Audio `AudioWorklet` into bounded mono samples; the output is muted and the mic is never played back automatically. The microphone tracks and context are released on stop, cap, cancellation, error and dispose (including a late permission result).
- The recording is resampled to 16 kHz mono, signed 16-bit little-endian PCM, encoded as standard RIFF/WAVE, and hashed with browser Web Crypto SHA-256. Thirty seconds fits under one MiB (960,044 bytes including header). The snapshot exposes actual sample count, duration, byte length, digest, peak and clipping ratio; no raw recording is included in state events.
- Browser-only preview is a local Blob URL. The UI should offer a user-initiated Play control and clearly surface permissions, clipping or the automatic duration limit. The package never plays audio itself and revokes its local Blob URL on discard/revoke/dispose.
- Only after the owner reviews the **exact** take and confirms it is their own single-speaker recording does the session move to approved. Confirmation is local and does not send anything. A separate explicit Submit operation performs the exact register → grant → transcribe calls, with receipt matching and no automatic fallback. Core's current owner/authentication/consent/budget/provider policy remains authoritative.
- Transcripts retain time-stamped words and confidence, unverified acoustic speaker labels (not identity) and actual host fixture/live evidence. A transcript is not an agent prompt. A human must separately decide to send/use it.
- Pending, permission-denied, unavailable, rejected, interrupted/unknown and completed-without-recovered-transcript states are distinct. Cancel aborts the browser operation, not the provider. A lost answer is never treated as successful transcription, and the same take cannot be re-submitted. Explicit operation readback returns evidence only; explicit revocation targets a known exact consent.

## UI integration

All state is memory-only for the selected trusted project. Use the stable exported `VoiceSession`, `VoiceSnapshot` and `HttpVoiceHost`. The UI should create/dispose a controller when project/auth context changes. Do not expose a controller to untrusted generated canvas artifacts.

~~~ts
import { VoiceSession, HttpVoiceHost } from "@merlin/voice-runtime";

// Auth session stays memory-only or uses same-origin authenticated cookies.
// No provider key in this browser. Never put the bearer in a URL.
const host = new HttpVoiceHost(projectId, {token: memoryOnlyCoreToken});

// Explicit read-only Core capability discovery, not a sponsor health probe.
// Catch failures and show unavailable; do not make up a mode or operator cap.
const capability = await host.capabilities();
if (!capability.enabled || !capability.deepgram) {
  // Render voice transfer unavailable. Local-only recording can still be a
  // separate feature, but do not enable Submit.
} else {
  const voice = new VoiceSession({
    host, limits: capability.limits, expectedMode: capability.mode,
    canApprove: () => currentAuthenticatedProjectRole() === "owner",
    onState: snapshot => renderPrivateVoiceState(snapshot),
  });

  // Record button (explicit user gesture):
  // await voice.start()
  // Stop button:
  // voice.stop()
  // phase === "preview": audio.src = voice.previewUrl()
  // Render audio controls without autoplay; show actual duration, byte count,
  // clipping warning, source SHA-256 and exact provider destination/mode.
  // If there are any other speakers, do NOT confirm or upload.

  // Separate explicit owner confirmation AFTER local preview:
  // const take = voice.snapshot().take!
  // voice.confirm({
  //   utteranceId: take.utteranceId, sha256: take.sha256,
  //   selfRecorded: true, singleSpeaker: true,
  //   purpose: "deepgram-transcription",
  // })

  // Separate explicit Submit button:
  // const result = await voice.submit()
  // Display result.phase. Only "transcript-ready" contains a validated
  // private transcript; label result.transcript.sourceMode exactly.
  // A user must choose separately to use the words in a prompt.

  // On route close: voice.dispose()
}
~~~

`subscribe(listener)` returns an unsubscribe function and provides an initial snapshot. View callbacks cannot mutate canonical state; a callback that cancels before an operation does not cause subsequent calls. `start()` is async for microphone permission, `stop()` requests a final frame flush, then `encoding`/ `preview` arrive through snapshots. Auto-stop uses both a bounded worklet frame counter and wall limit. Tighter configured Core limits from `capabilities()` are applied to both recording and encoded output. If discovery or the requested sample-rate/worklet path is unavailable, show the actual error; there is no unverified fallback. The `expectedMode` receipt check prevents labelling a synthetic answer as live. The host's actual permission and billing gate must still be enforced in Core.

Suggested UI phase language:

- `requesting-permission`, `recording`, `stopping`, `encoding`: the raw frames are local; no host calls.
- `preview`: actual playable local recording, with metadata/duration and clipping/limit indicators.
- `approved`: owner confirmed exact reviewed bytes; not uploaded yet.
- `registering`, `granting`, `transcribing`: one explicit sequence pending. Disable duplicate prompts/buttons, but expose Cancel.
- `transcript-ready`: validated scoped transcript, with sourceMode fixture or live. Never claim streaming or speaker identity.
- `uncertain`: Core or provider may have acted. Display request/consent identifiers if known, don't retry. Explicit `await voice.reconcile()` is read-only and uses the same request ID. If Core confirms completion without returning transcript, `complete-no-transcript` is honest; do not generate words.
- `cancelled`, `permission-denied`, `unavailable`, `rejected`, `error`: no positive success signal. A denial during/after transcription may still have cost usage; unknown outcome is distinct from rejection.
- `await voice.revoke()` makes one explicit Core revocation of a known consent, even after uncertain provider response (it cancels the active transfer if necessary). `revoked` means Core acknowledged consent revocation, not that prior provider processing was erased.
- `discard()` removes only local bytes and preview. If any remote transfer was attempted, it requires the explicit `{acknowledgeRemoteState:true}` flag; UI must explain that prior Core consent/admission may remain. Use revoke separately if appropriate. `dispose()` aborts/reclaims local resources; a pending remote operation remains uncertain in its final in-memory snapshot, never claims rollback. Persist only authorized non-secret reconciliation identifiers if needed, not raw audio, Blob URLs or transcript text in shared activity/storage.

## Transport contract

The default browser transport only calls relative same-origin `/api/projects/:projectId/sponsors` with `credentials:"same-origin"`, `redirect:"error"`, no cache, bounded JSON and timeouts. Current Core routes:

| Explicit operation | Core route (under project sponsor path) |
|---|---|
| Capability read | GET root; validates `voiceCapture.maxBytes/maxDurationMs/maxJsonBytes` |
| Register | POST `voice/captures/register` with new utteranceId, revision 1, canonical padded base64 WAV, selfRecorded true |
| Grant | POST `voice/consents/grant` matching registered consentId/digest, confirm true |
| Transcribe | POST `voice/captures/transcribe` with stable request ID, utterance/revision, **identical reviewed bytes** |
| Read operation | GET `operations/:requestId` returns pending/complete/uncertain evidence, not transcript replay |
| Revoke | POST `voice/consents/revoke` of exact known consent |

The client validates exact receipt resource, revision, digest, measured duration, project, actor/tenant consistency, consent, request ID, operation, evidence source, result mode, bounded timed words and speaker-label semantics. No raw vendor error detail or provider response IDs are exposed. Inputs are copied to prevent mutation of canonical audio while upload is in progress. Core must independently authorize every actual request and use its larger voice-only ingress (1,048,576 decoded bytes, max 30,000 measured milliseconds, bounded JSON). A 30-second upload is not supported through the earlier 80 KiB generic body parser. Do not expand artifact/generic ingress merely for voice. Server stores canonical records and operation fences; browser confirmation is a UX gate, not a replacement for server authorization. Consent is for one's own voice only; no hidden recording or other-speaker identity claim.

This package deliberately does not wire browser UI, build a live connection, choose provider credentials, send an agent turn, synthesize an audible reply, or use an external STT/TTS fallback. Additional explicit reply approval and input/output consent in Core are separate from local user-controlled playback; future UI may play only a validated private response on user gesture. No synthesized audio is created by the prerecorded implementation.

## Verify offline

Node 22.13+ (tested 24.24.0). From this package with dependencies installed:

    npm run typecheck
    npm test
    npm run test:browser

The Chromium suite builds a production Vite bundle and serves it only on localhost. It uses Chromium's explicit fake media device and an original deterministic sine-wave input WAV, real getUserMedia/AudioContext/AudioWorklet, actual PCM conversion and browser digest. All Core receipts are deliberately synthetic; network requests outside the loopback fixture are aborted and counted. Browser output never claims actual sponsor qualification. Install the ordinary Playwright Chromium distribution locally, or set `MERLIN_CHROMIUM_EXECUTABLE` to an already verified compatible Chromium executable. No real device or live provider is contacted.

**Verified:** strict TypeScript including noUncheckedIndexedAccess; 12/12 unit tests covering canonical PCM, 30s cap, resampling/clipping, permission errors, local preview hash, exact owner consent sequence, cross-scope/receipt rejection, cancellation and mode mismatch, reentrant view callback race, unknown reconciliation and revocation, same-origin Core contract, tighter operator cap. Chromium 158 on the production bundle captured a fake-device WAV with 16kHz/16bit/mono, 4,174 non-zero samples and valid SHA-256 (one run 9,772 bytes); preview remained paused; tracks ended; no host call before confirmation/submit; register/grant/transcribe exact fixture sequence; 500ms cap produced 16,044 bytes and auto-stopped; external requests zero; live provider calls zero. Actual hardware/browser permission behavior across devices and real sponsor gateway remain unqualified.

## Optional real-time voice

The separate [streaming audio contract and local verification](STREAMING.md)
uses explicit pre-stream owner consent, bounded raw PCM, genuine WebSocket and
real WebAudio capture/playback with a deliberately synthetic local fixture. It
keeps final transcripts private for exact review; no automatic prompt/action
dispatch or live provider request. Barge-in stops local buffered output before
transport interruption. It does not change the reviewed prerecorded WAV flow.

## Explicit buffered replies

The separate `ReplySession` and `HttpReplyHost` support owner-reviewed text
through the existing scoped Core approve/grant/speak routes. See
[REPLY.md](./REPLY.md) for integration, bounds, manual playback and honest
uncertainty/revocation handling. The actual local browser fixture is synthetic
PCM playback, not live Deepgram or duplex speech.
