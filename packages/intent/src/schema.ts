import { z } from 'zod';

// Structural copies of docs/contracts-v0.md. Keep extensions inside payload, state and spec.
const record = z.record(z.string(), z.unknown());
const reserved = new Set(['__proto__', 'prototype', 'constructor']);
export const id = z.string().regex(/^[\p{L}\p{N}_:.@/-]{1,160}$/u).refine(s => !reserved.has(s));
const key = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/).refine(s => !reserved.has(s));
export const plainText = z.string().max(2048).refine(s =>
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]|<\/?[a-z][^>]*>|^\s*(?:javascript|vbscript|data):/i.test(s));
const text = plainText.refine(s => s.trim().length > 0);
const revision = z.int().nonnegative();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const surfaceKind = z.enum(['preview', 'simulator', 'document', 'tool', 'media', 'activity']);

export const project = z.object({ id, title: text, revision });
export const artifact = z.object({ id, kind: id, uri: text, revision, sha256: digest.optional() });
const action = z.object({ id, label: text, inputSchema: record, mutates: z.boolean() });
export const surface = z.object({
  id, projectId: id, kind: surfaceKind, title: text, revision, state: record,
  actions: z.array(action).max(128), artifact: artifact.optional(),
});
const selection = z.object({
  projectId: id, surfaceId: id, objectId: id, surfaceRevision: revision, properties: record,
});
const request = z.object({
  id, projectId: id, surfaceId: id, actionId: id, expectedRevision: revision, input: record,
});
const stamp = z.strictObject({ timestamp: z.iso.datetime({ offset: true }), seq: revision.optional() });
export const event = z.object({
  id, projectId: id, ...stamp.shape,
  source: z.enum(['user', 'merlin', 'agent', 'system']), type: text, payload: record,
});
export const requirement = z.object({
  id, projectId: id, title: text, status: z.enum(['proposed', 'approved', 'superseded']),
  evidenceIds: z.array(id).max(128), spec: record,
});

export type Project = z.infer<typeof project>;
export type ArtifactRef = z.infer<typeof artifact>;
export type Surface = z.infer<typeof surface>;
export type Selection = z.infer<typeof selection>;
export type ActionDescriptor = z.infer<typeof action>;
export type ActionRequest = z.infer<typeof request>;
export type Event = z.infer<typeof event>;
export type Requirement = z.infer<typeof requirement>;

// v0 extensions. Only the instrumented, flat scalar projection of a surface is evidence.
export const scalar = z.union([plainText, z.number().min(-Number.MAX_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER), z.boolean(), z.null()]);
export const fields = z.record(key, scalar);
export const objects = z.record(id, fields);
const target = z.strictObject({ objectId: id, property: key });
const channel = z.enum(['voice', 'text']);
const outcome = z.enum(['completed', 'interrupted', 'failed']);
export const observation = z.strictObject({
  objectId: id, projectRevision: revision, surfaceId: id, surfaceRevision: revision,
  artifact, objects, setupId: id, initialRevision: revision, status: outcome,
  steps: z.array(z.strictObject({ request, status: outcome, resultRevision: revision })).max(64),
});
export const correction = z.strictObject({ observationId: id, channel, text });
export const answer = z.strictObject({ correctionId: id, choiceId: digest });
export const review = z.strictObject({ reviewId: digest, decision: z.enum(['approve', 'reject']) });
export const capture = z.strictObject({
  project, surface, selection, observation: event, correction: event, answer: event.optional(),
  protected: z.array(target).max(64).optional(), requirements: z.array(requirement).max(64).optional(),
});

export type Scalar = z.infer<typeof scalar>;
export type Objects = z.infer<typeof objects>;
export type Target = z.infer<typeof target>;
export type ObservationPayload = z.infer<typeof observation>;
export type CorrectionPayload = z.infer<typeof correction>;
export type AnswerPayload = z.infer<typeof answer>;
export type ReviewPayload = z.infer<typeof review>;
export type CompileInput = z.infer<typeof capture>;

const step = z.strictObject({ actionId: id, input: fields, mutates: z.boolean(), inputSchema: record });
const check = target.extend({
  role: z.enum(['change', 'preserve', 'guard']), op: z.enum(['eq', 'gte', 'lte']),
  baseline: scalar, expected: scalar,
});
export const plan = z.strictObject({
  format: z.literal('merlin.intent/v0'),
  captured: stamp,
  scope: z.strictObject({
    surfaceId: id, kind: surfaceKind, objectId: id, projectRevision: revision,
    surfaceRevision: revision, artifact,
  }),
  correction,
  replay: z.strictObject({ setupId: id, initialRevision: revision, steps: z.array(step).max(64) }),
  checks: z.array(check).max(256), preferences: z.array(text).max(16),
  dependsOn: z.array(id).max(64),
});
export const spec = plan.extend({ planHash: digest });
export const candidate = z.strictObject({
  projectId: id, projectRevision: revision, surfaceId: id, initialRevision: revision, artifact,
});
export type Step = z.infer<typeof step>;
export type Check = z.infer<typeof check>;
export type Plan = z.infer<typeof plan>;
export type IntentSpec = z.infer<typeof spec>;
export type IntentRequirement = Requirement & { spec: IntentSpec };
export type Candidate = z.infer<typeof candidate>;
