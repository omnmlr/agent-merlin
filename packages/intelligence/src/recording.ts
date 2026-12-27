import { z } from 'zod';
import { check, digest, id, parseInput, type UserInput } from './boundary.ts';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const mode = z.enum(['fixture', 'live']);
const text = z.string().min(1).max(2048);
const take = z.object({ utteranceId: id, revision: z.literal(1), sha256: hash, durationMs: z.int().positive() });
const snapshot = z.object({
  projectId: id, phase: z.literal('transcript-ready'), take, consentId: id, requestId: id,
  transcript: take.extend({
    projectId: id, tenantId: id, actorId: id, consentIds: z.array(id).length(1),
    transcript: text, mode: z.literal('prerecorded-http'), sourceMode: mode,
    speakerLabels: z.literal('unverified-acoustic-labels'),
    words: z.array(z.object({ confidence: z.number().min(0).max(1), channel: z.literal(0),
      speaker: z.int().nonnegative().optional() })).min(1).max(5000),
    evidence: z.object({ eventId: id, requestId: id, mode,
      result: z.enum(['synthetic-fixture', 'provider-response-validated']) }),
  }),
});
const confirmation = z.strictObject({
  projectId: id, tenantId: id, actorId: id, seq: z.int().positive(), utterance: z.int().nonnegative(),
  part: z.int().positive(), mode, utteranceId: id, sha256: hash, eventId: id, reviewedText: text,
  useAsInstruction: z.literal(true),
});
export type RecordingConfirmation = z.input<typeof confirmation>;

/**
 * A private VoiceSession.snapshot() is already validated by the trusted voice
 * runtime. Require a separate authenticated owner decision on the exact text.
 * This adapter performs no recording, consent, identity or network operation.
 */
export function recordingInput(raw: unknown, review: RecordingConfirmation): UserInput {
  const s = snapshot.parse(raw);
  const r = confirmation.parse(review);
  const t = s.transcript;
  const e = t.evidence;
  check(s.projectId === r.projectId && t.projectId === r.projectId && t.tenantId === r.tenantId &&
    t.actorId === r.actorId && t.sourceMode === r.mode && e.mode === r.mode &&
    e.result === (r.mode === 'fixture' ? 'synthetic-fixture' : 'provider-response-validated'), 'recording_scope');
  check(e.eventId === r.eventId && e.requestId === s.requestId && t.consentIds[0] === s.consentId &&
    s.take.utteranceId === r.utteranceId && t.utteranceId === r.utteranceId &&
    s.take.sha256 === r.sha256 && t.sha256 === r.sha256 && s.take.durationMs === t.durationMs &&
    t.transcript === r.reviewedText, 'recording_changed');
  check(new Set(t.words.map(w => w.speaker)).size === 1, 'mixed_speakers');
  const confidence = Math.min(...t.words.map(w => w.confidence));
  // The same take cannot become a second instruction via another channel sequence.
  return parseInput({
    projectId: r.projectId, actorId: r.actorId, seq: r.seq,
    id: digest(['recording', r.tenantId, r.projectId, r.actorId, r.utteranceId]),
    body: { kind: 'voice', text: r.reviewedText, utterance: r.utterance, part: r.part, final: true, confidence },
  });
}
