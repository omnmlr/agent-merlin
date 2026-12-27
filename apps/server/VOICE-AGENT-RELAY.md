# Isolated offline Voice Agent relay qualification

This server-only class complements the existing provider event boundary. It
is not mounted in Core, a staging service or a browser. A trusted host must
explicitly construct one with its current exact owner/project/tenant/session
consent callback, source generation, synthetic confirmation, and injected
local synthetic transport. The class does not define or accept a provider URL,
API key, access token, credential, model endpoint or arbitrary Settings.
No upstream connection is opened before scope and consent have been checked.

The protocol sequence follows the official Deepgram documentation:
- https://developers.deepgram.com/docs/voice-agent-message-flow
- https://developers.deepgram.com/docs/voice-agent-settings
- https://developers.deepgram.com/docs/voice-agent-outputs/
- https://developers.deepgram.com/docs/voice-agent-agent-audio-done
- https://developers.deepgram.com/reference/voice-agent/voice-agent

Only after a validated Welcome is the preexisting fixed Flux/managed standard
LLM/Draco fixture configuration sent. PCM waits for SettingsApplied; input
accepts only the known 80-ms synthetic marker, not microphone audio. Fixed
KeepAlive after five seconds without sending does not renew consent, idle or
lifetime limits. Current ownership is checked before each send and release.
The bounded provider event gate stamps the host's admitted scope/sequence,
reports truthful protocol status, exposes user text only as a draft and
assistant text as unverified, drops private diagnostics and rejects tool
requests. AgentAudioDone is not playback completion. Only a separately
trusted playback acknowledgement can complete the draining phase.

On UserStartedSpeaking while thinking/speaking/draining, queued old output
is erased, the interrupted source is closed and a single interruption
notification requests a fresh source. There is no automatic reconnection.
Untagged raw provider PCM cannot be proven to belong to a new turn across
interruption, and a client must stop its own already-released playback.
A future real host needs provider ordering guarantees or separately approved
new-source admission, real authenticated media ingress, aggregate concurrent
session/budget enforcement, trusted playback callbacks and provider qualification.
The injected transport is a trusted local-test boundary, not a security claim
about arbitrary transport implementations; real credentials must remain in
the trusted service and out of browser or artifact contexts.

The tests use actual 127.0.0.1 WebSocket transport and a fake upstream with
synthetic PCM: no real speech synthesis, speech recognition, microphone,
provider account, token minting, external service, deployment or spending.
The fixed fixture voice is not a product voice selection.
