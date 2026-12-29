# Direct workspace and voice integration

This candidate combines the reviewed quiet-workspace, bounded voice and approved local project-preview lanes. It does **not** establish a public live provider deployment.

## Interaction

- Merlin stays at the top of the black grid. Its mic control is directly reachable without opening the text composer. The public standalone canvas is blank at rest, labelled Demo; a small explicit example action or query opts into the example. Ordinary taps and scrolling work normally.
- Hold briefly and draw a closed circle on a touch screen; on desktop, Shift-drag. The temporary glow is visible over the page. A successful gesture leaves a small selection indicator, not a forced inspector. Accessible explicit object selection is still available in the local example's workspace menu.
- In a configured private owner-local Core, an approved immutable project can be opened from the empty canvas or workspace options. The actual HTML/CSS and explicitly reviewed local scripts render in an opaque iframe. A fixed trusted derivative bridge binds a direct gesture to the host-issued nonce and pinned revision. The browser's hint is not evidence: Core independently replays the approved bundle at that CSS viewport and scroll position, matches the target, and only then returns a short-lived read-only private focus handle. Scroll, resize, ordinary clicks, application DOM changes, project/scope change or close remove the focus. A mismatch is refused.
- On a call-capable owner workspace, one explicit consent starts a bounded microphone/WebAudio conversation. The user can mute, interrupt and hang up. Call state remains compact; transcript is optional. The public demo has no provider call path and does not pretend to.
- A verified private project focus can be used for read-only conversation context, not source edits or durable shared feedback. Only an independent canonical Core selection can produce a spoken correction proposal; the explicit Save action creates a proposed requirement, never an approval or applied change.

## Boundaries

The approved local project host remains loopback-only and fixture-authenticated. Public standalone demo has no arbitrary URL access, account credentials, or native provider access. No provider traffic is used by the browser tests. Project preview's 120-second access and private focus's maximum 30-second lifetime remain enforced server-side. Private focus handles are retained in memory only and are not rendered, shared or sent to the responder. This integration is not unrestricted browsing, a remote desktop, production authentication, or source modification.

The real OpenChess source bundle has separately been checked at its exact approved asset bytes. The combined browser tests use an owner-reviewed synthetic practice page, not a claim that an arbitrary or current external OpenChess page has been qualified.

## Reproduce

Use the existing repository quality workflow with a sandbox-qualified Chromium. In addition to prior tests it runs `node --experimental-strip-types apps/web/tests/buffered-call-browser.mjs` and `node --experimental-strip-types apps/web/tests/owned-project-browser.mjs`: actual phone-sized Chromium with original synthetic microphone tone/silence, a local provider fixture, real iframe interaction and scroll, CDP touch drawing, protected replay, scoped voice and explicit canonical requirement preservation. Neither test claims production provider behavior or a physical microphone test.

## Exact integration parents

- Baseline: `fa56ec5bbb3b53c696de611958823deab31a5e7c`
- Quiet workspace: `a29d49580d79f1cb13efb017fc21c2fc47c2cbdc` (PR 32; natural run 52442594668 passed)
- Approved project host: `1e697b2dfa1779706912ffc8322f85fd9c044d2b` (PR 33)
- Voice, canonical correction, and private-focus context: `fe3c75902cbdd5b686aa72f21278ac10bf51f3d3` (PR 36)

Both host owners reviewed the sole shared server-file resolution: construct the approved project host first, pass its exact owner-checked private-focus verifier to SponsorHost, keep the loopback/coexistence/scope checks and all existing routes, keep the voice capability-query guard, and close sponsors before the private preview on shutdown. The new UI exposes only reviewed local project capability, opaque-frame focus evidence, and bounded voice call controls. The existing CI gates are retained; new browser checks add end-to-end flows.

## Follow-up qualification

The initial combined natural run 52444956493 was red: the new real browser voice test reached contextual response, explicit Save, one proposed requirement and untouched surface revision, then called `.filter` on the documented event-page object instead of its `.events` array. The assertion is retained with the correct accessor. That red run remains evidence; the owned-page browser test had not yet executed.

Independent approved project run 52444190157 was also red: the opaque sandbox loaded the authorized entry but path-scoped Strict cookies were not sent for relative assets. Source-pinned project fix `6377b50d35d5b491f2666cd192b0ae94b99294f2` uses a self-contained reviewed derivative with intersecting CSP hashes, preserving the sandbox, HttpOnly ticket and originally reviewed bytes. Unsupported resource/import/navigation patterns fail closed. This is not broader browser authority.

The follow-up adds desktop native wheel and Shift-drag evidence on an ordinary semantic button, keeps the mobile direct-flow test, and arms only the initial known iframe load. An unexpected navigation/reload revokes the ticket and requires explicit reopen. No external site is automatically framed. The public landing CTA opens the empty field first; the old Forme example is now an explicit opt-in.
