// Offline compatibility check with main's VoiceSession. No mic and no recognizer.
import assert from 'node:assert/strict';
import test from 'node:test';
import { VoiceSession } from '@merlin/voice-runtime';
import { recordingInput } from '@merlin/intelligence';
import { start, latch } from './lab.mjs';

test('the real voice state machine requires owner confirmation again at the instruction boundary', async t => {
  const { engine, host } = await start(t);
  const recording = latch(), preview = latch();
  const identity = { projectId: 'studio', tenantId: 'studio-org', actorId: 'director' };
  const reviewedText = 'film: assemble the trailer';
  const consentId = 'consent-a';
  const session = new VoiceSession({
    expectedMode: 'fixture', canApprove: () => true,
    onState: s => { if (s.phase === 'preview') preview.resolve(s.take); },
    source: { async begin() { return {
      result: recording.promise, cancel() {},
      stop() { recording.resolve({ sourceRate: 16000, end: 'user', samples: new Float32Array(8000).fill(0.05) }); },
    }; } },
    host: {
      projectId: identity.projectId,
      async register(take) {
        return { capture: { resourceId: take.utteranceId, revision: 1, sha256: take.sha256, consentId,
          consentStatus: 'pending', durationMs: take.durationMs, mimeType: 'audio/wav' } };
      },
      async grant() {
        return { consent: { consentId, status: 'granted', expiresAt: new Date(Date.now() + 60000).toISOString() } };
      },
      async transcribe(take, bytes, requestId) {
        assert.equal(Buffer.from(bytes).toString('ascii', 0, 4), 'RIFF');
        const { revision, utteranceId, sha256, durationMs } = take;
        return { transcript: { ...identity, revision, utteranceId, sha256, consentIds: [consentId],
          transcript: reviewedText, durationMs, mode: 'prerecorded-http', sourceMode: 'fixture',
          speakerLabels: 'unverified-acoustic-labels', words: reviewedText.split(' ').map((word, n) =>
            ({ word, channel: 0, start: n / 10, end: (n + 1) / 10, confidence: 0.97 })) },
        evidence: { ...identity, schema: 1, eventId: 'heard', timestamp: new Date().toISOString(),
          requestId, provider: 'deepgram', operation: 'transcribe-utterance', mode: 'fixture',
          result: 'synthetic-fixture', refs: [{ id: utteranceId, revision, sha256 }] } };
      },
      async revoke() { return { consentId, status: 'revoked' }; },
    },
  });
  t.after(() => session.dispose());
  await session.start();
  session.stop();
  const { utteranceId, sha256 } = await preview.promise;
  session.confirm({ utteranceId, sha256, selfRecorded: true, singleSpeaker: true, purpose: 'deepgram-transcription' });
  const result = await session.submit();
  assert.equal(result.phase, 'transcript-ready');
  const review = { ...identity, seq: 1, utterance: 1, part: 1, eventId: 'heard',
    mode: 'fixture', utteranceId, sha256, reviewedText, useAsInstruction: true };
  for (const change of [{ useAsInstruction: false }, { reviewedText: 'stop' }, { actorId: 'other' }, { mode: 'live' }]) {
    assert.throws(() => recordingInput(result, { ...review, ...change }));
  }
  const questionable = structuredClone(result);
  questionable.transcript.words[0].confidence = 0.55;
  assert.equal(recordingInput(questionable, review).body.confidence, 0.55);
  assert.equal(host.calls.length, 0);
  await engine.input(recordingInput(result, review));
  await engine.run();
  assert.equal(host.calls[0].sessionId, 's-cut');
  await assert.rejects(engine.input(recordingInput(result, { ...review, seq: 2 })), /conflicting_delivery/);
  assert.doesNotMatch(JSON.stringify(engine.snapshot()), /consent-a|unverified-acoustic-labels/);
  await session.revoke();
  assert.throws(() => recordingInput(session.snapshot(), review));
  assert.equal(host.calls.length, 1);
});
