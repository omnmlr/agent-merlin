# Scoped local synthetic call client (browser boundary only)

This isolated module bridges the server-side typed conversation boundary to the
existing `BrowserStreamingReplyPlayback`. It is not connected to App, Core,
a real provider, microphone, or an agent. The existing raw call fixture and
reviewed streaming controller remain unchanged.

`ScopedSyntheticCallClient` is disabled unless constructed with
`enabled: true`; opening its exact `ws://127.0.0.1:<port>/merlin-scoped-call-fixture`
socket requires current exact owner scope, source generation, and explicit
synthetic-input/automatic-reply confirmation. It accepts no arbitrary provider
URL, key, settings, prompt, tool command, private recording or microphone.
Input is a fixed synthetic pulse request; output accepts only bounded silent
PCM16 packets at 16 kHz, up to 80 ms at a time, within the existing playback
buffer limit. The test host may split larger typed host audio chunks into
those packets. The wire is a local test convention, not a deployed API.

A trusted synthetic host stamps a contiguous sequence onto its typed
`status`, `user-draft`, `assistant-text`, `audio`, and `interrupt` events,
with an exact project/tenant/actor/session/sourceGeneration and turn. The
browser validates the envelope, allowed transitions and exact scope before
any scheduling; duplicate sequences are ignored and gaps, foreign/stale scope,
unexpected kinds or invalid PCM fail closed. Assistant text remains private
and delivery-unverified, not proof of heard words or an action. Text clears
on interruption, revocation, hangup, disconnect or error; nothing is stored.

During speaking/draining, local playback uses the existing Web Audio
scheduler. A host's draining status is not proof of playback completion.
Only the local queue drain yields one exact scoped acknowledgement; listening
resumes only on the host's subsequent matching status. Mute blocks synthetic
input pulses, not a real microphone. Explicit or host interruption immediately
stops scheduled nodes and closes the source generation. No late frame may
restart it; a fresh scoped client and confirmation are required. Revocation,
disconnect and local limits also stop/close output.

Verification:

```sh
npm run typecheck --workspace @merlin/voice-runtime
npm run test --workspace @merlin/voice-runtime
# Supply an independently qualified sandboxed Chrome executable.
CHROMIUM_PATH=/path/to/qualified/chrome node --experimental-strip-types packages/voice-runtime/test/scoped-call-browser.mjs
```

The browser harness builds an isolated local page, opens real loopback
WebSockets, schedules silent PCM through actual Web Audio, and checks local
drain, explicit interruption, stale-generation failure, mute, revocation,
disconnect, no microphone/storage/external requests or agent messages. It
requires the browser sandbox: no disabling flags. It does not prove actual
speech, provider transport, live calls, model intelligence or a production
client/host connection.
