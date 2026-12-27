# Merlin live call + shared canvas — interaction spec

**Status:** proposed product behavior, not a claim of released functionality. Native recorded speech-to-text has been verified from the Fly Sprite using a short synthetic recording. Full-duplex voice, actual live agent orchestration and the complete voice-to-canvas experience are not yet qualified. The private structured-design candidate separately demonstrated owner-reviewed dimension changes and independent browser measurement under local synthetic authentication; it is not a live release.

## Product thesis

Calling Merlin should feel like talking to a capable collaborator, while the canvas makes the work itself tangible. Rather than narrating every agent step or describing a picture in chat, Merlin can bring the actual artifact into view, explain a decision, focus the relevant detail and accept a correction grounded in that exact object. The conversation and the work continue independently: a user can interrupt the conversation without losing work, and ending the call need not end an already authorized task.

This is inspired by publicly documented interaction patterns, not copied product internals or UI assets:
- [Introducing GPT-Live](https://openai.com/index/introducing-gpt-live/) discusses natural interruptions, listening through pauses and visual responses.
- [Introducing GPT-Live 1.2](https://openai.com/index/introducing-gpt-live-1-2/) describes simultaneous audio/visual interaction.
- [Introducing dots](https://openai.com/index/introducing-dots/) and [the official Dot walkthrough](https://developers.openai.com/training/walkthroughs/dots/get-started) describe ongoing work, visible activity, user review and continuity beyond a call.

## 1. The call

- The quiet starting surface is the current Merlin canvas and its small presence indicator, not a chat dashboard. Begin an explicitly consented live call from that presence; expose an accessible end-call and microphone mute control. An inactive microphone must look inactive. Never record in the background merely because the canvas is open.
- Distinguish **listening**, **speaking**, **thinking**, **working**, and **waiting for you** in ordinary language. The mic and audio state follow actual device/playback state; background work status comes from real task events. No fake typing or worker animation. Preserve the approved identity and sparse resting screen.
- Treat pauses as thinking space. Short acknowledgments can reassure a user when needed, not mechanically after every phrase. Ask for clarification only when necessary; honor requests to stay quiet, slow down or switch to text.
- Speaking and task execution are separate. When the user interrupts, promptly stop queued and playing speech, listen to their correction, and carry forward the conversation. Do not silently cancel unrelated running tasks, nor silently continue an explicitly cancelled task.
- Default to conversational, brief replies and meaningful updates. Do not narrate terminal output, expose private reasoning, or announce work that has not occurred. Voice can report a significant result, blocker or question; the canvas can silently update in the meantime. A calm British baritone is a candidate voice direction, to be confirmed by listening tests rather than assumed from a model name.

## 2. Materialization — two distinct kinds of surface

| Surface | Purpose | Trust |
| --- | --- | --- |
| **Working artifact** | Live preview of an agent-produced site, document, image, chart or other authorized output. It can be selected, inspected and compared. | Bind each preview to an actual artifact identifier, project, revision and source. Show pending or failed render honestly; don't replace it with a fake success. |
| **Explanatory visual** | A temporary diagram, labeled callout, comparison, sketch or roadmap generated to clarify an idea while Merlin speaks. | Explicitly label it an explanation/illustration, not observed agent output. A diagram generated to explain a proposed architecture does not prove that architecture was implemented. |

Prefer opening one relevant surface, pointing to it or focusing a single detail; allow the user to dismiss, pin or compare it. On-demand context should not obstruct the artifact. When the user asks “what are they doing?”, show actual task status and a useful result/checkpoint rather than invented internal thoughts.

## 3. Point, speak, review, verify

1. The user selects an actual rendered object with pointer/touch/keyboard, or Merlin proposes a highlight for confirmation. Capture the selected object and current artifact revision before binding an utterance to it.
2. The user can say an ordinary deictic instruction such as “Make this button wider, hold the height.” If multiple objects match or the artifact changed since selection, stop and clarify rather than guess.
3. Show a compact proposal identifying the object, requested change and preserved constraints. Gather explicit owner review/approval under the project's permission boundary before any state-changing action. A spoken request or generated suggestion is not automatically approval.
4. After execution, independently measure or otherwise verify the actual resulting artifact. Show the before/after revision and verification result; report failed or inconclusive checks as such. The explanatory visual is never a substitute for this evidence.
5. Handle a dropped response by reconnecting and reconciling the durable operation receipt/current revision. Do not silently repeat a mutation.

### Merlin Ink — signature visual direction

Ink should make pointing at a shared artifact feel like drawing on a collaborator's sketchboard, not like opening a separate toolbar.

- The persistent blue trail is an expressive, decorative response to ordinary pointer movement across content. It never selects, blocks clicking, steals focus, interrupts scrolling, or authorizes a change.
- Deliberate press-and-draw (mouse/pen or touch) engages Ink selection, with a subtle state cue; a deliberate closed circle or enclosed stroke proposes a visible element or region. Release ends the gesture. Provide a keyboard-accessible selection equivalent and a clear cancel/deselect action. Ordinary taps, drags and swipes retain their normal application behavior; accidental movement or a scroll is not an Ink gesture.
- A resolved selection becomes a thin, retained luminous outline/lock over the actual target. Fade the transient stroke rather than covering the content. The lock follows the authoritative object or selected region on resize/scroll and is visibly invalidated if its revision or identity changes. Decorative trail and locked selection must remain visually distinct.
- Bind the deliberate gesture to the corresponding utterance (or typed instruction), exact project/surface/object and artifact revision, not to whichever object happens to be under the pointer when the utterance ends. An enclosed region without a known element may be highlighted for explanation or inspection; it does not establish permission to modify arbitrary content. If multiple objects, a changed revision or an ambiguous gesture prevents resolution, show candidates or ask a short clarification, with no mutation.
- A selection is context, not approval. Highlight the proposed target and preserve it through review; commit only a separately reviewed, authorized operation. Ink never executes a command on release.

## 4. Continuity

A call is one way to interact with the same persistent project. Typing and talking share the conversation; artifact revisions and task states are kept in the same workspace. On reopening a project, show the last actual revision, current job state and any outstanding decision. Merlin may give a short factual recap: what changed, what remains, and what needs the user's answer. No raw hidden reasoning or replay of private audio is required. Closing the call ends listening; already approved independent work may continue within its authority.

## 5. Measurable acceptance targets (not benchmark results)

| Scenario | Pass condition |
| --- | --- |
| Listening and interruptions | During 10 scripted exchanges with intentional 1–3s pauses and at least 5 barge-ins, no premature reply on pauses; on barge-in the browser stops old speech within a target 250ms of local detection and discards queued old speech. Measure device playback, not just a server cancel event. |
| Call controls | Mute visibly disables/suppresses capture; end-call tears down mic and call transport; user can switch to typed input. Test reconnect and permission-denied behavior without claiming a microphone is active. |
| Status truth | A replay of actual task events yields the displayed state; missing/stale connection shows unknown or reconnecting, not fabricated progress. An interruption of speech does not cancel a separate task unless directed. |
| Explain vs. prove | Ask for a diagram and then a real artifact; the two are distinguishable at a glance. A fake or mismatched revision is never presented as verified work. |
| Ink gesture discrimination | In 20 ordinary cursor movements, 10 clicks and 10 scrolls/swipes over content, no selection or mutation occurs. A deliberate press-and-circle over a single known element selects that object with a thin retained lock; a circle spanning two plausible objects requests clarification. On resize/scroll the lock tracks the target; after revision change it becomes invalid until resolved again. Test touch plus mouse/pen and one keyboard equivalent; no changes on release, cancel or ambiguous selection. |
| Grounded visual correction | In the bounded demo, select a 148×44 CTA and say “make this 180 wide, keep its height.” An authorized reviewed action resolves only that object and revision; independent observation must produce 180×44. Reject stale selection, absent or unauthorized review; preserve other geometry. |
| Durable result | Disconnect during the controlled operation and reopen. Reconcile exactly one result/receipt, current artifact revision and truthful status; no repeated mutation. End-call alone neither records more audio nor impersonates authorization. |

The first row is a target for a qualified live voice implementation, not a measured provider latency. The following voice/tasks demo is a future acceptance sequence, not footage to fabricate.

## 6. Three proof moments for a demo

1. **Materialize**: start a call on a quiet canvas; request the current RSVP page, then reveal the agent's actual rendered output and explain a concrete detail. If the user asks for an architecture sketch, show a separately labeled illustrative visual.
2. **Point and interrupt**: while Merlin is explaining, deliberately circle the CTA using Ink, see the thin blue lock, and interrupt with the 180×44 correction. Stop speech, show the bound proposal, obtain review, render the result, and independently verify the preserved dimension.
3. **Resume**: end the call while a permitted task is in progress, later reopen the workspace, and show the durable revision and verified receipt. Ask Merlin for a brief recap, then continue talking or typing without starting over.

A compelling demonstration should show those actions and their actual receipts, not imply full-duplex, arbitrary agent execution, or live deployment before they are independently proven.
