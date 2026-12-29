# Connected-model voice conversation

Merlin uses a connected owner BYOK model for short conversations by default
when no live Sponsor voice transport is available. Connect the key via **AI
model** under Workspace options, then tap the floating microphone and start
the call. An explicitly configured live Deepgram sponsor transport takes
precedence. Synthetic provider rehearsals remain described as rehearsals.

The browser's speech recognition and speech synthesis APIs handle audio. This
can use a browser/OS speech service, with browser-specific locale, connectivity
and mic permission requirements. A user gesture and explicit consent are
required before recording. Only completed recognized text and the current
verified selection are sent through the same authenticated owner-only model
endpoint as typed Ask Merlin. There is no microphone recording in the Core
server, and browser speech recognition is not a guarantee of offline or
on-device audio processing. BYOK charges/allowance and privacy policy are those
of the selected provider; no bundled API quota is implied.

Merlin automatically speaks an answer and starts listening again when playback
ends. Recognition remains off during playback to avoid acoustic self-trigger.
An explicit Interrupt button stops playback or cancels a pending model request;
no automatic replay or retry is made when inference fails. Mute closes
recognition. Hangup, page hiding, expired workspace scope or changed project
close local capture and playback. Voice is bounded to at most ten minutes, 30
local attempts and the server's lower configured allowance. The selected
object is validated by Core. Voice conversation itself does not approve edits. The model may suggest highlighting the exact current, independently verified owned-preview selection, but the highlight only appears after explicit user confirmation and a matching live Core receipt.

If speech permission or playback fails, the visible pause controls allow
explicit retry, replay or switching to typed conversation. Browser support and
device microphone/audio quality vary. The owner may also choose **Record
direction** to preserve typed direction through the existing workspace flow
without asking the model.

## Verification

The offline runtime test covers explicit consent, final utterances, automatic
turns, no recognition during playback, mute, interruption, stale scope,
permission error and replay. The browser test drives the actual desktop and
mobile workspace, real local Core owner authentication and BYOK endpoint, while
injecting clearly labeled synthetic browser speech and model-provider
responses. The tests exercise the real orchestration path without any paid or
external inference. Physical microphone recognition and real external model
replies must be qualified with the owner's actual browser and authorized key.
