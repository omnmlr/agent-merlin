# Combined offline voice candidate

Base: main at `78821561056268a3aa62d81f2990d900fd57e259`. Reviewed source
patches applied in this order, retaining exact resulting source bytes:

- `51023aa3d15868784785f88d8554d8cc63bda91e` — isolated synthetic Voice Agent relay.
- `53f0a495178aab56aa9c909dadda64ceef856a0d` — conservative speculative turn ordering.
- `b09e66aceaa673087123e619c790b9df41439860` — dedicated durable local aggregate admission ledger.
- `7bd5f4f57e17e67e27f8238eb538a1fe8103fa5f` — scoped browser fixture transport/playback client.

The original browser fixture workflow is retained exactly. One separate
push-only, read-permission qualification workflow targets this branch, using
the existing official protected Chrome qualification and the exact synthetic
browser test. CI executes the workspace typecheck and unit/integration suites,
then actual loopback WebSocket and browser Web Audio playback. The browser
qualification is independent of the server relay/admission tests; it does
not demonstrate that all three are wired together into a single live call.

These are offline candidate components, not product activation. No live
provider, inference, microphone, credentials, token minting, production route,
app wiring, deployment or spending is involved. The output audio is fixed
silence and synthetic markers, not speech recognition or synthesis.
Aggregate admission/relay tests and browser playback may qualify independently;
a real authorized media transport, host wiring, provider ordering and stale
audio attribution, real entitlement/termination reconciliation, and production
call qualification remain separate gates.
