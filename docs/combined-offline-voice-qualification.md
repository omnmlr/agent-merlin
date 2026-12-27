# Combined offline voice source qualification

The clean integration candidate is based on verified merged main
`0b4aaafcd0e598926018311c8cf773ca04ed4e5b`. Its reviewed voice code, tests
and component documentation retain the exact resulting source bytes from
the historical combined candidate
`bbff2c2889ea1443de9f4afbcfb392b61674a2f7` (base
`78821561056268a3aa62d81f2990d900fd57e259`).

Reviewed source patches were originally applied in this order:

- `51023aa3d15868784785f88d8554d8cc63bda91e` — isolated synthetic Voice Agent relay.
- `53f0a495178aab56aa9c909dadda64ceef856a0d` — conservative speculative turn ordering.
- `b09e66aceaa673087123e619c790b9df41439860` — dedicated durable local aggregate admission ledger.
- `7bd5f4f57e17e67e27f8238eb538a1fe8103fa5f` — scoped browser fixture transport/playback client.

The two branch-only diagnostic workflows are intentionally not included in
this clean candidate. The historical combined candidate passed the natural
[combined offline qualification run](https://github.com/omnmlr/agent-merlin/actions/runs/52135113182)
against its exact prior tree: strict workspace TypeScript, 458 offline
unit/integration/Sprite tests, protected official Chrome with actual PID and
network namespace and Seccomp-BPF sandbox diagnostics, and local loopback
WebSocket with browser Web Audio playback. The browser scheduled 40 silent
PCM packets, stopped eight on interruption, acknowledged one playback drain,
blocked muted input and stale generation, and stopped on revoke/disconnect.
Its explicit consent fixture measured zero microphone attempts, external
application requests and agent messages.

The browser qualification was independent of the server relay/admission
tests; it does not demonstrate that all three are wired together into a single
live call. These are offline components, not product activation. No live
provider, inference, microphone, credentials, token minting, production route,
app wiring, deployment or spending is involved. The output audio is fixed
silence and synthetic markers, not speech recognition or synthesis.
A real authorized media transport, host wiring, provider ordering and stale
audio attribution, real entitlement/termination reconciliation, and production
call qualification remain separate gates.
