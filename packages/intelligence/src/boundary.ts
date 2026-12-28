import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  parseId, parseJson, parseJsonRecord, parseProject, parseRequirement,
  parseSelection, parseSurface, type JsonValue, type Project, type Requirement, type Surface,
} from '@merlin/protocol';

export function check(ok: unknown, code: string): asserts ok {
  if (!ok) throw new Error(code);
}

// Fingerprints bind decisions to data. They confer no authority.
function stable(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stable(value[k]!)).join(',') + '}';
}
export function digest(value: unknown): string {
  return createHash('sha256').update(stable(parseJson(value))).digest('hex');
}

export const id = z.string().transform(parseId);
const rev = z.int().nonnegative();
const line = z.string().min(1).max(2048).refine(s => !!s.trim() && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(s));
const opaque = z.string().min(1).max(180).regex(/^[^\x00-\x1f\x7f]+$/);
const scalar = z.union([z.number(), z.boolean(), z.string().max(2048), z.null()]);
const ref = z.strictObject({ surfaceId: id, objectId: id, property: id });
const fact = ref.extend({ value: scalar });
export type Ref = z.infer<typeof ref>;
export type Fact = z.infer<typeof fact>;

const fields = {
  surfaceId: id.optional(), objectId: id.optional(),
  after: z.array(id).max(32).optional(), expect: z.array(fact).max(32).optional(),
};
const work = z.strictObject({
  kind: z.literal('work'), skill: id, task: line, ...fields,
  relation: z.enum(['new', 'edit', 'replace', 'after']).default('new'),
  jobId: id.optional(), intentId: id.optional(),
});
const tool = z.strictObject({
  kind: z.literal('use'), capability: id, input: z.unknown().transform(parseJsonRecord), ...fields,
});
const show = z.strictObject({
  kind: z.literal('show'), surfaceId: id, mode: z.enum(['inspect', 'edit', 'compare', 'timeline']).default('inspect'),
});
export const proposal = z.discriminatedUnion('kind', [work, tool, show]);
export type Proposal = z.infer<typeof proposal>;
const control = z.discriminatedUnion('kind', [
  work, tool, show,
  z.strictObject({ kind: z.literal('select'), selection: z.unknown().transform(parseSelection) }),
  z.strictObject({ kind: z.literal('protect'), ref }),
  z.strictObject({ kind: z.literal('stop'), jobId: id.optional() }),
  z.strictObject({ kind: z.literal('resume'), sessionId: id.optional() }),
  z.strictObject({ kind: z.literal('retry'), jobId: id }),
  z.strictObject({ kind: z.literal('rebind'), jobId: id, surfaceId: id, revision: rev }),
  z.strictObject({ kind: z.literal('status') }),
  z.strictObject({ kind: z.literal('choose'), questionId: id, choice: rev }),
  z.strictObject({ kind: z.literal('text'), text: line }),
  z.strictObject({ kind: z.literal('voice'), utterance: rev, part: rev, final: z.boolean(),
    confidence: z.number().min(0).max(1).optional(), text: line }),
  z.strictObject({ kind: z.literal('approve-intent'), intentId: id, planHash: id }),
]);
const envelope = z.strictObject({ projectId: id, actorId: id, id, seq: rev, body: control });
export type UserInput = z.input<typeof envelope>;
export type Direction = z.infer<typeof control>;
export function parseInput(input: unknown) { return envelope.parse(parseJson(input)); }

const worker = z.strictObject({ workerId: id, skills: z.array(id).min(1).max(64), resource: id.optional() });
const binding = z.strictObject({
  capability: id, surfaceId: id, actionId: id,
  // For deterministic writes a host can map an input value to a postcondition.
  writes: z.array(z.strictObject({ input: id, objectId: id, property: id })).max(32).default([]),
});
const route = z.strictObject({
  skill: id, kind: z.enum(['preview', 'simulator', 'document', 'tool', 'media', 'activity']),
  mode: z.enum(['inspect', 'edit', 'compare', 'timeline']),
  verbs: z.array(z.string().regex(/^[a-z][a-z-]{1,40}$/)).max(32).default([]),
});
const catalog = z.strictObject({
  routes: z.array(route).max(64).default([]),
  workers: z.array(worker).max(64), tools: z.array(binding).max(128),
});
export type Catalog = z.input<typeof catalog>;
export type Registry = z.infer<typeof catalog>;
export function parseCatalog(value: Catalog): Registry {
  const result = catalog.parse(parseJson(value));
  check(new Set(result.workers.map(w => w.workerId)).size === result.workers.length, 'duplicate_worker');
  check(new Set(result.routes.map(r => r.skill)).size === result.routes.length, 'duplicate_route');
  for (const path of result.routes) {
    check(path.mode !== 'timeline' || path.kind === 'media' || path.kind === 'activity', 'unsupported_view');
    check(result.workers.some(w => w.skills.includes(path.skill)), 'unknown_route_skill');
  }
  const keys = result.tools.map(t => digest([t.capability, t.surfaceId]));
  check(new Set(keys).size === keys.length, 'duplicate_binding');
  return result;
}

const agent = z.object({
  sessionId: id, projectId: id, workerId: id, threadId: opaque,
  activeTurnId: opaque.nullable(), lastTurnId: opaque.nullable(),
  phase: z.enum(['idle', 'starting', 'running', 'cancel-requested', 'completed', 'failed',
    'interrupted', 'disconnected', 'uncertain']),
  connection: z.enum(['attached', 'detached', 'lost']),
  mode: z.enum(['fixture', 'live']),
  activity: z.strictObject({
    seq: rev, stage: z.enum(['started', 'completed']),
    itemType: z.enum(['agentMessage', 'commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'plan', 'webSearch']),
  }).optional(),
  reviewIds: z.array(opaque).max(100).optional(),
  threadTotalTokens: rev.optional(),
  queue: z.array(z.object({ id, status: z.enum(['queued', 'dispatching', 'uncertain']) })).max(20),
});
export type Agent = z.infer<typeof agent>;
export interface Workspace {
  project: Project;
  surfaces: Surface[];
  requirements: Requirement[];
  agents: Agent[];
  cursor: number;
  managed?: import('./managed.ts').ManagedFacts;
}
export function parseAgent(raw: unknown, projectId: string): Agent {
  const a = agent.parse(parseJson(raw));
  check(a.projectId === projectId, 'foreign_session');
  if (['running', 'cancel-requested'].includes(a.phase)) check(a.activeTurnId, 'missing_turn');
  if (['idle', 'completed', 'interrupted', 'failed'].includes(a.phase)) check(!a.activeTurnId, 'invalid_turn');
  if (!a.activeTurnId || a.connection !== 'attached') {
    delete a.activity;
    delete a.reviewIds;
  }
  return a;
}

export function parseWorkspace(raw: Workspace, projectId: string): Workspace {
  const project = parseProject(raw.project);
  const cursor = rev.parse(raw.cursor);
  check(project.id === projectId, 'foreign_project');
  const surfaces = raw.surfaces.map(parseSurface);
  const requirements = raw.requirements.map(parseRequirement);
  const agents = raw.agents.map(a => parseAgent(a, projectId));
  for (const rows of [surfaces, requirements]) {
    check(rows.every(v => v.projectId === projectId), 'foreign_record');
    check(new Set(rows.map(v => v.id)).size === rows.length, 'duplicate_record');
  }
  check(new Set(agents.map(a => a.sessionId)).size === agents.length, 'duplicate_session');
  check(new Set(agents.map(a => a.workerId)).size === agents.length, 'duplicate_worker_session');
  return { project, surfaces, requirements, agents, cursor };
}

export const suggestion = z.strictObject({
  id, sessionId: id, threadId: opaque, turnId: opaque, projectId: id,
  surfaceRevision: rev, changes: z.array(fact).min(1).max(32),
});
export type Suggestion = z.infer<typeof suggestion>;
