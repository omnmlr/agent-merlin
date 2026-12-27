# Local-only continuous-call host qualification

`src/local-call-host.ts` is an opt-in standalone loopback-only fixture, **not**
a route in Core, the private WorkOS staging host, or any production service.
It requires explicit trusted configuration with the existing synchronous local
fixture Authenticator, CoreStore owner ACL, fixed project/tenant/actor/session
confirmation, and a current consent check. It binds a new ephemeral
`127.0.0.1` listener with no HTTP routes and only admits a single same-origin
WebSocket after rechecking authentication and owner scope. Every outbound event
rechecks that same scope/consent; loss of authority terminates its socket.

The fixture accepts only the exact existing call-fixture Settings, followed
by one exact 80 ms synthetic marker (all bytes 17) per turn. It emits labeled
synthetic transcript markers and fixed silence, not transcription or generated
speech. A new marker while a reply is queued cancels unsent packets, supplies
the existing barge-in event, and begins a new synthetic turn. Client hangup,
scope/consent loss, invalid messages, idle/session/turn limits and queue or PCM
bounds end the one-use socket. Already-sent frames cannot be withdrawn, so the
client's separate playback interruption and scope check remain necessary.

No provider, microphone, tool dispatch, action execution, token minting,
persistent transcript, or application auth changes are present. The local tests
use the existing fixture Bearer auth with explicit Origin headers from the
Node WebSocket test client; the browser's unauthenticated loopback fixture
transport is deliberately not bridged to this listener. A later browser
integration requires a legitimately authenticated same-origin host and separately
qualified media/playback delivery; this is not evidence of a live voice call.
