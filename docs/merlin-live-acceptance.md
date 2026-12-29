# Merlin release acceptance — private end-to-end run

Francis's intended experience: **open a real, authorized project; speak
naturally; point directly at what needs attention; hear Merlin respond in
context; review an actual action/result; preserve a useful artifact.** A
browser-local demonstration, a successful build, and a connection badge are
not sufficient evidence.

## Release-candidate gates

Run these against one pinned candidate, from the same URL and scope the
judge would use. Record the exact commit, build ID/hash, Sprite identity,
UTC timestamp, the actual observed result and an evidence reference for
each step. Keep private recordings, API keys, credentials, provider URLs
containing credentials, cookies and opaque focus tokens out of the public
repository and demo video. No new paid account, credit use, production
OpenChess mutation or externally shared test project is authorized by this
checklist.

| Gate | What must actually happen | What does **not** count |
| --- | --- | --- |
| Release | Running private Sprite serves the candidate's exact built assets and a healthy authenticated Core; logout/reload behaves correctly | A static hosted mock, stale release, CI-only build, or screenshot |
| Real task | Authorized OpenChess reviewed snapshot or sandboxed workspace opens without requiring a separate synthetic website; ordinary scrolling and page controls work | Forme, a synthetic chess-shaped page, a screenshot or an arbitrary external URL |
| Direct visual focus | On desktop, Shift-drag a closed circle over one visible real element; on mobile, the direct hold-and-circle gesture works alongside normal scroll; displayed confirmed target corresponds to independent evidence on the exact rendered revision | Selecting a preloaded label, asking Merlin to trust a screen coordinate, or spoofing a DOM message |
| Live intelligent reply | After explicit voice consent, use one's own microphone and ask an unpredictable question about that selected element. A real configured BYOK model response addresses its observable context; actual audible speech plays. Ask a materially different follow-up. | Typed prompt standing in for voice; prerecorded reply; hardcoded response; synthetic microphone tone; separate recorded STT and TTS receipts |
| Conversational loop | Capture → model → speech → natural next utterance twice without committing text manually. Mute, interrupt, end, reload, and recover cleanly; microphone is inactive before consent and after end | The word "Listening", a transcript, or separately tested components |
| Action and verification | Request a small approved reversible change to a disposable OpenChess derivative or reviewed sandbox artifact, inspect the exact proposal, explicitly approve, and independently verify the changed rendered output against the prior baseline. Production source stays unchanged. | A model's claimed action, displaying a proposed diff, or mutating the live site |
| Native Box | From the same authorized private project, explicitly save a bounded test artifact to the dedicated Box folder, read back its real item ID, and independently match its bytes/hash. Repeat read after reconnect or app restart. | An OAuth grant, stub response, simulated transport, listing without a byte readback |
| Boundary | A separate unauthenticated/view-only session cannot perform owner operations; scroll/resize/revision changes invalidate stale selection; permission denial is actionable; generic settings keep the main canvas clean | A client-side-only UI check |
| Responsive UX | The actual authenticated candidate works at 320×568, 390×844, 844×390, 1440×900; controls remain reachable, including with keyboard and reduced motion. An ordinary visitor can find the microphone and project without typing or opening a technical drawer. | Desktop-only screenshot or fixture-only mobile test |

## Local technical verification

These are repeatable development gates. They **do not** prove the live rows.
Use the protected Chrome/user sandbox required by the existing independent
browser evidence tests; do not replace their browser guards with an
unsandboxed browser to obtain a green result.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run typecheck
npm run test:all
npm run test:browser:core
npm run test:browser:voice-ui
node --experimental-strip-types apps/web/tests/owned-project-browser.mjs
node --experimental-strip-types apps/web/tests/buffered-call-browser.mjs
node apps/web/tests/quiet-layout-browser.mjs
node --experimental-strip-types apps/web/tests/quiet-owned-layout-browser.mjs
```

The final two commands are local visual/layout regressions: actual production-built
browser UI, explicit standalone and authenticated Core fixtures, no external
network, compressed/mobile/desktop geometry, keyboard and accessible primary
controls, and voice consent that does not obscure the reviewed local project.
They deliberately do not qualify real authentication, project import, model,
microphone or sponsor operation.

### Combined actual-project integration (operator-held bundle)

Once an owner has separately reviewed the exact OpenChess source-derived
output and pinned the manifest digest, run:

```sh
export MERLIN_REAL_OPENCHESS_APPROVED_DIR=/absolute/path/to/reviewed/bundle
export MERLIN_REAL_OPENCHESS_MANIFEST_SHA256='<reviewed-manifest-sha256>'
export CHROMIUM_PATH=/path/to/approved/sandboxed/chromium
node --experimental-strip-types apps/web/tests/openchess-merlin-cycle-browser.mjs
```

This cross-lane regression exercises the actual approved OpenChess lesson,
its real wrong-move feedback, touch and desktop direct circle, exact selection
preserved while voice consent opens, an authenticated owner BYOK **injected**
model response and **injected** browser speech events, explicitly reviewed
highlight action with actual on-page geometry, unchanged project revision,
focus invalidation on subsequent interaction, and the Box **fixture**
round-trip verified against exact reviewed checkpoint bytes. No external
provider or microphone is invoked. The approved project bundle is
operator-held and is not committed, fetched implicitly or published by CI.
CI explicitly reports this gate as not qualified if the private source
inputs are unavailable, while its other protected browser and model/action
gates still run. A live judge-facing release must pass the distinct native
provider and deployment gates above.

## One operator walkthrough

1. Open the private candidate in a normal desktop browser. Sign in and connect
   only your own authorized model key through trusted deployment settings.
   Confirm live mode and the pinned build. Open the real reviewed OpenChess
   project. Repeat on a physical mobile device if available.
2. Use direct point/circle selection on a real visible page element with
   ordinary page interaction enabled. Verify the displayed target corresponds
   to the selected rendered content. No text composer should be required.
3. Start an authorized voice call, ask for an explanation of that element using
   your own microphone, listen to the actual answer, and ask a fresh follow-up.
   Record the anonymized turn IDs/provider evidence and measured timing from
   final utterance to first audible reply. Measure at least three turns; keep
   the observed median and worst time without inventing performance targets.
4. Request one non-destructive correction in the disposable reviewed
   derivative. Read the proposed change; approve it explicitly; check the
   resulting artifact independently. Stop if a permission or scope mismatch
   is displayed rather than retrying an ambiguous action.
5. Save a scoped review artifact to the real dedicated Box folder, confirm its
   identity, fetch and compare bytes. Restart/reload and verify the same
   readback (do not treat a cache hit as Box evidence).
6. End the call. Confirm the mic is really inactive. Check mute/interrupt and
   project switch. Verify no owner operations appear in the viewer route.

Acceptance result format: each row is **PASS** (live evidence verified),
**FAIL** (observable mismatch), or **BLOCKED** (exact external requirement).
If one mandatory live gate is blocked or failed, label the candidate as such
and do not claim end-to-end completion, a production-ready deployment or
sponsor-prize qualification. A public submission may accurately describe
qualified components separately from unqualified end-to-end integration.
