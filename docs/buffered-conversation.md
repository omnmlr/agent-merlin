# Merlin conversational voice session

Merlin now has a short, opt-in conversational transport through Core. After a
single explicit call-start decision, the browser detects speech locally and
sends completed utterances; the host transcribes them, asks the configured
model for a brief contextual answer and synthesizes that answer. No typing,
record-button-per-message, transcript approval dialog or play-button-per-reply
is needed. The owner can mute, interrupt and hang up. Actual device audio,
model availability and provider latency still need qualification.

The [Fly native Deepgram connector](https://fly.io/sprites/ecosystem/) exposes
prerecorded speech recognition and HTTP synthesis, not a supported
Deepgram realtime WebSocket gateway. This is buffered, turn-based
conversation with local VAD (not true speech-to-speech streaming). It does
not silently switch to a different provider or direct provider key.

## Operator setup

Default is disabled, including the browser-only Sites fixture. Configure the
existing owner-authenticated Sponsor host, with Deepgram explicitly allowed
for both `transcribe-utterance` and `speak-reply`; verify the dedicated Sprite
grant and provider-side spending ceilings first. The existing durable
Deepgram operation, byte, audio-duration and speech-character ceilings apply.
Each model attempt requires a fresh successfully admitted speech-transcription
operation; there is no retry or separate unbounded inference endpoint.

For **local fixture-only** testing, add the following to a configured project
entry in the existing `MERLIN_SPONSOR_CONFIG_JSON`:

```json
"callModel": { "provider": "fixture" }
```

This uses the existing synthetic speech transport (fixed synthetic transcript,
silent WAV) and a deterministic rehearsal response. It is never genuine
microphone recognition or generated speech.

For a real owner-operated installation, explicitly authorize serving with
WorkOS and the dedicated Deepgram account connector as documented in the
existing operator contract. Add the following to the exact bound project,
using **the actual** connector gateway and a verified, budgeted owner BYOK
model; the placeholders below are not functional values.

```json
"callModel": {
  "provider": "openrouter",
  "gatewayBaseUrl": "<reviewed exact Sprite OpenRouter connector base>",
  "model": "<approved provider/model>",
  "confirmByok": true
}
```

The OpenRouter gateway is limited to its fixed chat completion HTTP route,
plain text output, one configured model, bounded context and max output,
data-collection denial, no tool calls, no redirect or fallback and a strict
timeout. The credential stays in Fly's control plane. The literal config
fields do not attest to a valid provider account, pricing, entitlement or
real endpoint support; the operator must independently verify these and
explicitly authorize live calls before serving. No paid provider calls were
made in development. See [OpenRouter API](https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion).

## Integration contract

- `HttpBufferedCallHost({projectId, authToken?, request?})` uses same-origin
  authenticated Core; `capability()` is read-only and returns availability,
  source mode and no audio usage.
- `BufferedCallSession({host, canUse, selection?, onState?})` starts on a
  direct user gesture with explicit own-audio send, automatic reply and
  selected-object context confirmation. State: idle, connecting, listening,
  thinking, speaking, closed or error. The fixture mode stays clearly labeled.
- The optional selection must match a current **server-verified** registered
  object and its exact surface revision. A stale or unverified selection
  stops the affected turn. Selected object observations and completed recent
  call context go to the explicitly configured response model. The model is
  read-only: speech conversation is not approval to change code, dispatch an
  agent, or perform an external action.
- An optional trusted approved-project preview host may verify a private focus
  receipt. The call revalidates the exact original opaque receipt, owner,
  current artifact/selection and validity before and after each provider stage.
  Only sanitized measured selection observations go to the model; the private
  receipt/token never does. This private-only focus does not generate a shared
  correction draft or write anything to project history. Its transient turn
  text also does not enter later reusable model history, so an expired focus
  cannot be implicitly reused in ordinary conversation.
- A verified canonical shared selected object plus final transcript yields a private
  correction draft tied to that exact call turn. The user can explicitly
  choose **Save as shared requirement**; `preserveCorrection({confirmSharedRequirement:true})`
  atomically preserves only that visible transcript as the existing
  `user.feedback` evidence and creates one **proposed**, uncompiled requirement.
  A stale selection, another workspace, missing confirmation or superseded
  turn cannot create it. Replaying the exact draft returns its existing
  requirement, never a second write. Actual approval, compilation,
  verification or mutation remains separate. No provider work is triggered
  by saving the draft.
- `interrupt()` immediately stops local playback, retires the current turn,
  cancels pending model processing and fences stale audio. Already accepted
  finite provider requests may finish remotely; their results are withheld and
  a consumed reservation is not refunded. No automatic replay.
- `setMuted(true)` prevents capture packets from being accepted into a
  speech segment. `stop()` closes the mic and playback locally, clears text
  and requests session closure; the server also enforces a hard expiry.
- Maximum 60 seconds of session time, 30 seconds of microphone capture/input,
  8 seconds per utterance, 6 turns per call; actual operator caps may be
  smaller. Context is in memory only, cleared on call expiry/hangup; provider
  data policies apply separately. Only the existing private provider operation
  digests and bounded usage evidence persist. No broad transcripts in shared
  events except the owner's explicitly saved feedback, and no raw audio in the database.

## Qualification

`apps/server/test/buffered-call.test.ts` exercises actual local Core HTTP
owner authentication, the browser-session runtime with injected PCM and
playback, multiple automatic VAD turns, mute, interruption and hangup,
duplicate admission and foreign-owner denial, plus the exact bounded model
HTTP contract using an injected transport. These are local software checks;
not real provider inference, physical microphone tests, native connector
qualification, or a deployment claim.
