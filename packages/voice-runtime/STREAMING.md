# Optional real-time voice transport (local qualification)

**Status:** the real browser streaming input/output pipeline and genuine local
bidirectional WebSocket are implemented and verified against an explicitly
synthetic fixture. Its scripted transcript is NOT speech recognition; reply
PCM is a deterministic synthetic tone, NOT synthesized speech. No live provider,
actual user microphone, external model, sponsor credit, paid request, deployed
Core or web workspace is connected by this package. The existing reviewed
prerecorded WAV path remains unchanged and usable independently.

## Why separate listening and speaking from intelligence

Deepgram's [Voice Agent API](https://developers.deepgram.com/reference/voice-agent/voice-agent)
can manage listening, thinking, speaking and function calls in one WebSocket.
That may be simpler for a generic managed voice assistant, but Merlin must retain
its own authenticated owner review, exact project/turn binding, approved tools
and separate intent/evidence gates. Replacing that authority with an external
agent's unaudited tool suggestions would be incorrect. The proposed production
architecture therefore uses independent audio-only STT and TTS ports behind a
trusted, authenticated Merlin host, while Merlin/Astra owns reasoning and actions.

- [Flux STT quickstart](https://developers.deepgram.com/docs/flux/quickstart) and
  [turn-based listen reference](https://developers.deepgram.com/reference/speech-to-text/listen-flux?explorer=true):
  Flux uses the `/v2/listen` endpoint. Its recommended transport is 80ms audio
  chunks; our normalized format is raw mono little-endian linear16 at 16kHz,
  1,280 samples / 2,560 bytes per full packet. It is not a WAV container. A
  bounded packetizer preserves fractional resampling state across worklet blocks.
  Map the provider's exact session and turn events at the **host**: start,
  interim, eager, resumed, final. Interim or eager words remain provisional;
  only a final turn can become a private review draft. Do not start a model
  speculatively on provisional speech or treat confidence as authorization.
- [Flux streaming TTS reference](https://developers.deepgram.com/reference/text-to-speech/speak-flux?explorer=true):
  `/v2/speak` accepts text and streams raw binary PCM, with Speak, Flush and
  Interrupt control. An Interrupt includes a playback offset. The live gateway
  must map each provider speech ID, flush, and interrupted generation to the
  exact Merlin reply ID; qualify its actual raw-frame and acknowledgement
  ordering before enabling it. The browser's played offset is elapsed audio
  context time (best effort audible playback, not proof of what a person heard).
- [User Started Speaking](https://developers.deepgram.com/docs/voice-agent-user-started-speaking)
  describes the need for immediate local audio interruption/discard of buffered
  reply audio. Merlin implements this on a normalized speech-start event:
  synchronously stop every active/scheduled Web Audio source before notifying
  the transport; invalidate the reply ID first; ignore only previously retired
  reply IDs, never unsolicited output. Provider acknowledgement is not a
  prerequisite for stopping local sound. No completion or cancel acknowledgement
  is fabricated. Late tagged audio is discarded, counted and subject to the same
  incoming byte budget.

A production adapter can implement `StreamingVoiceProvider` without changing
this controller, but this repository does **not** implement or authorize a
Deepgram live transport. Do not simply route fixture URLs to provider APIs.
The local fixture uses its own versioned JSON control messages and tagged binary
reply frames, explicitly not Deepgram's native wire format. The supplied
`LoopbackVoiceFixtureProvider` rejects every address except an exact
`ws://127.0.0.1:<unprivileged port>/merlin-voice-fixture` URI, no token/query.

## UI/host contract

Use one non-reusable `StreamingVoiceSession` per short owner-confirmed channel,
bound to exact `{projectId, tenantId, actorId}`, explicit provider `mode`, scope
and limits. `request()` is read-only metadata. Present the user with the actual
scope, source mode, destination, cap and exact pre-stream consent decision **before**
requesting microphone access or contacting an audio transport. Unlike prerecorded
WAV, continuous voice sends small audio packets while the user speaks; there is
no post-capture exact-byte preview before each packet. Make this distinction
clear; the prerecorded reviewed local flow remains the more private alternative.

```ts
import { StreamingVoiceSession } from '@merlin/voice-runtime';
// trustedHostAuthority and trustedAudioTransport are injected, already-authenticated
// ports. Both must be explicitly scoped and independently verified. For local
// tests only use LoopbackVoiceFixtureProvider and a synthetic authority.
const voice = new StreamingVoiceSession({
  scope: { projectId, tenantId, actorId },
  provider: trustedAudioTransport,
  authority: trustedHostAuthority,
  canUse: () => currentOwnerAndExactScopeAreStillValid(),
  onState: updatePrivateVoiceControls,
});
const request = voice.request();
// Only the owner's explicit affirmative streaming-consent interaction:
await voice.start({
  sessionId: request.sessionId, projectId, tenantId, actorId,
  mode: request.mode, purpose: 'streaming-transcription',
  selfRecorded: true, singleSpeaker: true, sendWhileSpeaking: true,
  allowReplyAudio: ownerExplicitlyAllowsReplyPlayback,
});
// No automatic action: render the private draft from the actual final event.
const draft = voice.snapshot().draft;
if (draft && ownerExplicitlyReviewedThisExactText) {
  const reviewed = voice.reviewFinal({
    sessionId: draft.sessionId, turnId: draft.turnId, sequence: draft.sequence,
    text: draft.text, confirm: true,
  });
  // `reviewed` is a private reviewed utterance, not an approval for an agent action.
  // An explicit owner action may send it to Merlin's independently authorized ingress.
  // For a separately approved, scoped conversational reply, if playback was enabled:
  // voice.speakApprovedReply({sessionId: reviewed.sessionId,
  //   turnId: reviewed.turnId, text: approvedReplyText, confirmPlayback: true});
}
// `finishListening()` ends mic input and allows the exact current final/reply to drain.
// `stopReply()` cuts a current reply without automatic replay.
// `stop()` / `dispose()` closes all local audio and transport, clears private text.
// On any project, tenant, actor or role change call stop('scope-changed') immediately.
```

`StreamAuthority.authorize(request, confirmation, signal)` must be a genuine
host-side admission decision, not a local boolean disguised as authorization.
The returned `StreamGrant` includes exact sessionId, grantId, projectId, tenantId,
actorId, mode, expiry, tighter-or-equal limits, and exact output playback choice.
The runtime checks binding, expiry, the owner usability predicate, well-formed
packet order and limits. The fixture authority is only a disposable synthetic
example. A real server independently reauthenticates and rechecks every grant
and stream operation. `canUse` is a browser usability guard, not security authority.
A stop or timer races even a stalled injected authorization/permission/open promise;
late local microphone resources or transports are disposed, never reattached.

`StreamEvent` is a normalized, per-session monotone sequenced union: speech-started,
partial/eager, speech-resumed, speech-final, reply-started, reply-audio (tagged
raw PCM), reply-ended, transport-error. The only output interface is private
snapshot/review; there is no tool dispatcher or model client. Duplicate and late
sequence values cannot replay effects; a gap, malformed scope or unsolicited reply
fails closed. `reviewFinal` returns the exact observed text only once, with
source mode, turn/sequence and actor/tenant/project. A new speech-start discards
an older draft and interrupts any active reply. `speakApprovedReply` requires
the current reviewed turn, pre-enabled playback and explicit confirmed text; only
one reply request per turn, no automatic reissue. Real host policy must separately
authorize any future outward TTS text transfer and agent direction/action.

The private snapshot exposes actual recording state, bytes/packet counts, final
review state, output buffering/stopped-chunk counts and local/remote status. A
`closed` phase means **local resources were closed**, not proof of remote audio
retention/deletion or provider admission. `remoteStatus:'local-closed'` is local
socket close only. On transport uncertainty use `uncertain`; do not reconnect,
retry a direction or manufacture a final transcript. A new explicit session and
grant is required. Do not broadcast snapshots/transcripts into public events,
store them in browser storage, log their contents or persist microphone PCM.

## Limits and host qualification

Default maximum 60s wall session (including permission), 30s input / 960,000
raw bytes, 15s total reply wire budget (including discarded late frames) / 480,000
raw bytes, maximum 800ms active/scheduled output buffer, six utterances. The
hard ceilings permit at most 30s input and reply each, 1s buffer, eight turns;
operators can restrict further. Audio is volatile bounded worklet/packet and
playback buffers, not a whole recording, document or database. Browser and
transport native buffers obey their own implementation; immediate local close
and zeroing app-owned buffers is not provable provider or OS data deletion.
No capture is retained for later upload. Capture permission denial and input
revoke stop locally, and player stop clears pending sources; sample-rate support,
autoplay restrictions, OS delivery, echo cancellation and physical microphone
behavior still need real device qualification.

Before integrating a live provider, the trusted Core/gateway must independently
bind a short-lived grant to authenticated actor/tenant/project, validate Origin,
roles and CSRF as applicable, enforce server-side time/byte/concurrency/cost
caps even when browser timers throttle, rate-limit frames, forward only scoped
audio/text, close/revoke on identity change, and verify exact provider model and
frame/turn/reply semantics. API keys stay in trusted host, not browser JS or
query strings. Never place an admin credential or allow arbitrary URL endpoints
in the runtime. Review actual provider retention/model-training/region options,
terms, budget and user authorization; local no-retention is **not** a provider
privacy guarantee. Externally observed live STT accuracy, synthesized voice
quality, end-to-end latency, provider interruption and sponsor use are untested.

## Reproducible local verification

From repo root, using existing locked Node and Playwright dependencies (`ws` is
already available in this repository, used only by the local test server):

```sh
npm run typecheck --workspace @merlin/voice-runtime
npm test --workspace @merlin/voice-runtime
MERLIN_CHROMIUM_EXECUTABLE=/path/to/chromium npm run test:browser:stream --workspace @merlin/voice-runtime
MERLIN_CHROMIUM_EXECUTABLE=/path/to/chromium npm run test:browser --workspace @merlin/voice-runtime
```

Unit tests exercise consent, exact tenant/scope/grant, stateful resampling across
irregular chunks at 8/16/44.1/48/96kHz, raw packet framing/zeroing, no automatic
reply, final-only review, event ordering, barge-in before network, retired late
reply audio, wire/playback/input cap, abort racing, expiry, lost transport,
reentrant shutdown and no restart. Browser test starts a real ephemeral
loopback HTTP + WebSocket fixture and a production Vite build, using an explicit
fake media file rather than a real mic. It measures nonzero raw captured PCM
and actual Web Audio scheduled/stopped reply nodes. One test ran Chromium 158
with ten 2,560-byte packets (25,600 input bytes; 12,636 nonzero samples),
four scheduled reply chunks, three stopped, a 131ms measured playback offset,
one retired late audio chunk discarded, exact control sequence hello/speak/
interrupt-reply/finish-input, ended mic tracks and one socket close. Zero external
requests, no browser persistence, no agent action messages or live providers.
Timing/capture count varies by local runtime, not a live benchmark. Existing
reviewed WAV browser suite also passes independently. No actual LLM, model,
STT/TTS network or account usage is invoked by these tests.
