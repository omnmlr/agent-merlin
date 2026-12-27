# Offline call protocol qualification

`LoopbackCallFixtureSession` is a separate, explicitly local, synthetic protocol
fixture. Its socket is restricted to `ws://127.0.0.1:<port>/merlin-call-fixture`;
there is no real endpoint, token, secret, microphone, model invocation, action
dispatcher, account manipulation or deployment. Existing reviewed recorded and
streaming modes remain unchanged.

The fixture models the documented Deepgram Voice Agent message shape with
fixed Flux v2 English end-of-turn listening, managed Standard GPT-5.4-mini,
Draco Aura-2, PCM16 16 kHz, and MIP opt-out. No user or provider event may
forward arbitrary settings, tools, function calls, prompts or endpoints.
A user must explicitly consent to automatic synthetic spoken replies before
opening a single bounded socket. The call checks current owner scope before
each step and on a timer, closes on idle, expiry, disconnect, invalid event,
or backpressure, and drops private transcript/reply text on close. Input
and output bytes, turns, duration and buffered audio have hard local bounds.
The socket's provider-shaped `ConversationText` is a transient draft, not a
dispatch. Only exact explicit review returns a scoped draft; it is not an
agent command. Assistant text is not proof of words actually heard. An
`AgentAudioDone` event cannot mark audio drained until local playback drains.
During barge-in the local playback queue stops synchronously, and late
untagged audio is dropped before the next response. No raw diagnostics or
provider thinking are published. Text is not persisted.

Run the existing package test command to exercise the actual loopback
WebSocket and fake playback using purely synthetic packets. This is not real
audio recognition, synthesis, browser playback or streaming qualification.
Deepgram raw PCM messages lack per-reply identity and wire sequence numbers;
identical recurring user phrases may be legitimate, and late data arriving
after a subsequent `AgentStartedSpeaking` cannot be attributed by this simple
fixture. The test enforces allowed event state and ignores duplicate final
text within the same turn. It does not pretend to detect provider replay
across turns, overstate playback, or establish a production ordering
contract.

Future integration: a separately qualified owner-authenticated server media
boundary is required, with fixed settings, no generic provider JSON forwarding,
strict frame validation, actual playback/interrupt acknowledgment, current
authority checks, budget/session/idle enforcement, and explicit user approval.
Verify actual provider transport and event semantics independently, including
late output ordering. Long-lived keys and short-lived billable usage tokens
must not reach untrusted artifacts or workers. Existing native HTTP
transcription does not qualify provider WebSocket handling. The fixture's
local limits are not provider billing or token restrictions.

Official references:
- https://developers.deepgram.com/reference/voice-agent/voice-agent
- https://developers.deepgram.com/docs/voice-agent-llm-models
- https://developers.deepgram.com/docs/voice-agent-stt-models
- https://developers.deepgram.com/docs/tts-models
- https://developers.deepgram.com/guides/fundamentals/token-based-authentication
