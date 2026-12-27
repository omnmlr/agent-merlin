# Offline provider conversation boundary

This pure server-only projection supplements the existing local fixture host
and browser voice runtime: neither supplied a host-side gate between an
untrusted upstream's raw events and private scoped output. It is intentionally
not imported by production or staging, and does not open a network connection.
The protocol fixtures use documented Deepgram Voice Agent event names:
https://developers.deepgram.com/reference/voice-agent/voice-agent.

A future trusted host stamps each frame with its admitted session, project,
tenant, owner, generation and monotonically increasing sequence; those values
are not taken from provider JSON or browser claims. Every admission, snapshot,
playback acknowledgement and queue release rechecks the current bound consent
and scope. Receipt of a user's final transcript is only a draft, assistant
prose is marked unverified, thought and diagnostics never leave the gate, and
none of those events can dispatch a tool, action or implicit approval. A typed
playback acknowledgement is a future trusted integration boundary, not proof
the user heard audio. Unknown events, invalid ordering and size/queue bounds
fail closed; timer checks require the host to poll or release regularly.

On barge-in before trusted playback drain, this conservative version erases
the queued draft, text and PCM, emits an interruption, and refuses **all**
further frames from that source, even valid-looking next-turn audio. Raw
provider PCM contains no reply identifier and cannot safely be attributed
across a subsequent speaking event. Real seamless call continuity needs a
provider ordering guarantee or an independently qualified fresh source
handoff; the fixture does not implement or authorize opening another source.
Already-released frames cannot be recalled; the downstream player must clear
its own queue and stop audible output. No genuine provider, microphone,
credential, token, network, real playback or live call was tested.
