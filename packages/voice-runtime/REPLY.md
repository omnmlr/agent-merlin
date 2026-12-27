# Buffered speech reply (existing Core, not duplex)

This client is for the existing owner-scoped Deepgram **buffered HTTP** reply
path, not a continuous conversation. It uses the authenticated same-origin Core
routes and does not open a provider connection, own a key, or dispatch agent
actions. It does not decide the answer to speak. Only the host supplies draft
text that the current owner can read and explicitly approve.

## UI lifecycle

1. Instantiate `ReplySession({host:new HttpReplyHost(projectId),scope:{projectId,tenantId,actorId},mode:'fixture'|'live',isCurrentOwner,limits,onState})`.
   Use the authoritative authenticated scope and Core's discovered sponsor mode.
   Do not invent tenant/actor or assume the connector is enabled. The local
   predicate is a usability fence; server authorization and quotas remain
   authoritative. Host limits must never be relaxed by a client.
2. Call `review(text)` on a local edit or explicit review action. Render the
   exact returned text as text (not markup), including whitespace, and show
   synthesis purpose, mode and configured usage caps. The returned revision
   and SHA-256 bind the displayed text, not a trimmed or reformatted version.
   Another local edit invalidates the previous confirmation.
3. On the owner's explicit approval and speech consent, call
   `confirm({...scope,replyId:draft.replyId,revision:draft.revision,text:draft.text,sha256:draft.sha256,mode,purpose:'buffered-speech-reply',approvedExactText:true,sendForSynthesis:true})`.
   Both review and confirmation are local only. Use a separate, explicit
   Send/Synthesize action for `submit()`. It does exactly one approve, grant,
   speech sequence:
   - POST `/api/projects/:projectId/sponsors/voice/replies/approve`
     `{replyId,revision,text}`
   - POST `/voice/consents/grant` relative to that sponsor base
     `{consentId,sha256,confirm:true}`
   - POST `/voice/replies/speak` `{requestId,replyId,expectedRevision}`.
4. Display `audio-ready` only after validating the actual WAV and matching
   scope, request, source digest, revision, server approval ID, provider,
   mode, operation and evidence audio SHA/length/character count. Fixture and
   live are distinct throughout. No audio element, object URL or playback is
   created by review, registration, consent, speech or receipt lookup.
5. The owner explicitly selects Play, invoking `play()` directly from the
   gesture, not a state observer or delayed effect. Native user activation is
   required when the browser exposes it. `stopPlayback()` pauses and removes
   the audio source and revokes its Blob URL. Each subsequent playback is
   explicit. Playback errors do not retry or use browser speech synthesis.
6. Offer `revoke()` for a known consent, `cancel()` for local cancellation and
   `dispose()` for leaving the private UI. App calls `refreshAuthority()` or
   disposes immediately on owner/project/tenant/mode or source change. Consent
   expiry also discards local audio, with a bounded periodic owner recheck
   during playback. Core doesn't expose a remote consent-status subscription:
   a separately revoked consent already delivered to another browser isn't
   automatically discoverable. Do not represent local stop/dispose as remote
   revocation, provider cancellation, or deletion of provider/Core records.

## Bounded data and honest state

Default text cap is deliberately 160 Unicode characters for a small explicit
demo, tighter than Core's normal 600-character default. Hard client cap is 2,000
UTF-16 units and 8,000 UTF-8 bytes, rejecting empty text, invisible control/bidi
override characters and unpaired surrogates. An operator may tighten the
reply envelope further. Speech response requires canonical padded standard
base64, at most 2 MiB decoded, a complete RIFF/WAVE envelope, PCM format 1
mono 16-bit samples, consistent byte rate/block alignment, 8–48 kHz sample
rate, at most 60 seconds, a single fmt/data chunk and limited known ancillary
chunks. Unknown or ambiguous codecs/layouts and inconsistent hashes are refused.
This parser is deliberately conservative; not every possible RIFF variant is
accepted. This is not a live Deepgram compatibility qualification.

Private snapshot fields must stay within the authorized owner UI. No persistence,
analytics, shared activity/event broadcast, raw audio exports or speech-agent
fallback are implemented. The Core retains its approved text and minimal
operation evidence in its own authorized journal; local discard cannot erase
those records, browser internals, or provider retained data. JS garbage collection
doesn't guarantee memory erasure.

After any remote submission begins, the session never repeats it. An ambiguous
result after speech dispatch remains `uncertain` even if Core returns a
downstream denial, because delivery can fail after provider work. A lost
response does not imply no usage. `reconcile()` only GETs the original scoped
request ID; pending, unknown, missing and invalid evidence cannot create a
success. A matching completed receipt is `complete-no-audio`: Core does not
replay the missing private audio. No automatic retry. An explicit conflicting
source has to be newly reviewed; do not create a fresh ID just to retry an
uncertain provider side effect. Revocation drops local audio immediately and
only labels `revoked` on an actual matching successful Core route response;
`revoke-unknown` stays distinct.

The existing capture/transcribe path and the optional separate local duplex
transport remain unchanged. The native Fly Deepgram connector buffers audio to
completion and does not support WebSocket realtime speech or Voice Agent.
See [Fly ecosystem Deepgram documentation](https://fly.io/sprites/ecosystem/)
and `STREAMING.md`; true duplex requires an independently authorized supported
transport, never a connector bypass.

## Tests

- `npm run typecheck -w @merlin/voice-runtime`
- `npm run test -w @merlin/voice-runtime`
- `MERLIN_CHROMIUM_EXECUTABLE=/path/to/chromium npm run test:browser:reply -w @merlin/voice-runtime`

The browser qualification builds the actual package with Vite, serves synthetic
Core-shaped responses via private loopback HTTP, and decodes/plays a deterministic
PCM test tone through native HTML audio on a real Playwright click. It verifies
exact route sequencing, no pre-consent request, no automatic playback, actual
play clock advancement and local Blob URL disposal. This is a synthetic test,
not model-generated speech, provider validation, a real microphone or a live
paid request.
