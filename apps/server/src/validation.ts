import { createHash } from 'node:crypto';
import { ProtocolError, parseSurface as sharedSurface, parseActionRequest as sharedActionRequest } from '@merlin/protocol';
import { fail } from './errors.ts';
import type { ActionDescriptor, ActionRequest, ArtifactRef, Json, JsonObject, Source, Surface, SurfaceKind } from './types.ts';

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const EVENT_TYPE = /^[A-Za-z][A-Za-z0-9._:/-]{0,127}$/;
/** Shared structural validation supplements (not replaces) tighter Core auth, payload,
 * transactional and endpoint-specific guardrails and stable error codes. */
export function protocolBoundary<T>(parse: (value: unknown) => T, value: unknown, label: string): T {
  try { return parse(value); }
  catch (error) {
    if (error instanceof ProtocolError) fail(400,'protocol_invalid',label+' violates the v0 protocol',{code:error.code,path:error.path});
    throw error;
  }
}
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
export const MAX_BODY_BYTES = 128 * 1024;
const MAX_JSON_DEPTH = 16;
const MAX_JSON_VALUES = 10_000;

export function isObject(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === 'object' && !Array.isArray(x) && (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
}

export function asObject(x: unknown, label = 'body'): Record<string, unknown> {
  if (!isObject(x)) fail(400, 'invalid_object', label + ' must be a JSON object');
  return x;
}

export function onlyKeys(o: Record<string, unknown>, allowed: readonly string[], label = 'body'): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) fail(400, 'unknown_field', label + ' has an unsupported field');
}

export function id(x: unknown, label: string): string {
  if (typeof x !== 'string' || !IDENTIFIER.test(x)) fail(400, 'invalid_id', label + ' must be a valid identifier');
  return x;
}

export function eventType(x: unknown): string {
  if (typeof x !== 'string' || !EVENT_TYPE.test(x)) fail(400, 'invalid_event_type', 'type must be a valid event identifier');
  return x;
}

export function str(x: unknown, label: string, max = 256): string {
  if (typeof x !== 'string' || x.trim().length === 0 || x.length > max) fail(400, 'invalid_string', label + ' must be a nonempty bounded string');
  return x;
}

export function revision(x: unknown, label = 'revision'): number {
  if (!Number.isSafeInteger(x) || (x as number) < 0) fail(400, 'invalid_revision', label + ' must be a nonnegative safe integer');
  return x as number;
}

export function boolean(x: unknown, label: string): boolean {
  if (typeof x !== 'boolean') fail(400, 'invalid_boolean', label + ' must be boolean');
  return x;
}

export function json(value: unknown, label = 'payload'): Json {
  let count = 0;
  function visit(v: unknown, depth: number): Json {
    if (++count > MAX_JSON_VALUES || depth > MAX_JSON_DEPTH) fail(400, 'json_too_complex', label + ' exceeds structural limits');
    if (v === null || typeof v === 'boolean') return v;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.length <= 64 * 1024) return v;
    if (Array.isArray(v)) return v.map(item => visit(item, depth + 1));
    if (isObject(v)) {
      const result: JsonObject = {};
      for (const [k, val] of Object.entries(v)) {
        if (FORBIDDEN_KEYS.has(k) || k.length > 128) fail(400, 'unsafe_key', label + ' contains an unsupported property');
        result[k] = visit(val, depth + 1);
      }
      return result;
    }
    fail(400, 'invalid_json', label + ' contains a non-JSON value or exceeds string limits');
  }
  const result = visit(value, 0);
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_BODY_BYTES) fail(413, 'payload_too_large', label + ' exceeds byte limit');
  return result;
}

export function jsonObject(value: unknown, label = 'payload'): JsonObject {
  asObject(value, label);
  return json(value, label) as JsonObject;
}

export function stableJson(value: Json): string {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (isObject(value)) return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + stableJson(value[k] as Json)).join(',') + '}';
  return JSON.stringify(value);
}

export function fingerprint(value: Json): string {
  return createHash('sha256').update(stableJson(value)).digest('hex');
}

const schemaKeywords = new Set(['type','properties','required','additionalProperties','items','minItems','maxItems','minLength','maxLength','minimum','maximum','enum','const','title','description']);
const schemaTypes = new Set(['object','array','string','number','integer','boolean','null']);
/** Deliberately bounded JSON Schema subset; unsupported keywords fail closed. */
export function validateSchema(raw: unknown, depth = 0): JsonObject {
  if (depth > 8) fail(400, 'unsupported_schema', 'action schema is too deeply nested');
  const schema = jsonObject(raw, 'inputSchema');
  for (const key of Object.keys(schema)) if (!schemaKeywords.has(key)) fail(400, 'unsupported_schema', 'action schema uses unsupported keyword ' + key);
  if (schema.type !== undefined && (typeof schema.type !== 'string' || !schemaTypes.has(schema.type))) fail(400, 'unsupported_schema', 'schema type must be a supported string');
  if (schema.properties !== undefined) {
    const props = asObject(schema.properties, 'schema.properties');
    if (Object.keys(props).length > 128) fail(400, 'unsupported_schema', 'too many schema properties');
    for (const value of Object.values(props)) validateSchema(value, depth + 1);
  }
  if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some(v => typeof v !== 'string' || v.length > 128 || FORBIDDEN_KEYS.has(v)) || new Set(schema.required).size !== schema.required.length)) fail(400, 'unsupported_schema', 'schema required must contain unique property names');
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') validateSchema(schema.additionalProperties, depth + 1);
  if (schema.items !== undefined) validateSchema(schema.items, depth + 1);
  for (const key of ['minItems','maxItems','minLength','maxLength']) {
    const val = schema[key];
    if (val !== undefined && (!Number.isSafeInteger(val) || (val as number) < 0 || (val as number) > 65_536)) fail(400, 'unsupported_schema', key + ' must be bounded');
  }
  for (const key of ['minimum','maximum']) if (schema[key] !== undefined && (typeof schema[key] !== 'number' || !Number.isFinite(schema[key]))) fail(400, 'unsupported_schema', key + ' must be finite');
  for (const [min,max] of [['minItems','maxItems'],['minLength','maxLength'],['minimum','maximum']]) {
    const lo=schema[min!],hi=schema[max!];
    if (typeof lo === 'number' && typeof hi === 'number' && lo > hi) fail(400, 'unsupported_schema', min + ' cannot exceed ' + max);
  }
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0 || schema.enum.length > 128)) fail(400, 'unsupported_schema', 'enum must be a bounded nonempty array');
  for (const k of ['title', 'description']) if (schema[k] !== undefined && typeof schema[k] !== 'string') fail(400, 'unsupported_schema', k + ' must be a string');
  return schema;
}

export function checkInput(input: Json, schema: JsonObject, path = 'input'): void {
  const type = schema.type;
  const matches = type === undefined || (type === 'object' && isObject(input)) || (type === 'array' && Array.isArray(input)) ||
    (type === 'string' && typeof input === 'string') || (type === 'number' && typeof input === 'number') ||
    (type === 'integer' && Number.isSafeInteger(input)) || (type === 'boolean' && typeof input === 'boolean') ||
    (type === 'null' && input === null);
  if (!matches) fail(400, 'invalid_action_input', path + ' has incorrect type');
  if (Array.isArray(schema.enum) && !schema.enum.some(v => stableJson(v) === stableJson(input))) fail(400, 'invalid_action_input', path + ' is not an allowed value');
  if ('const' in schema && stableJson(schema.const!) !== stableJson(input)) fail(400, 'invalid_action_input', path + ' does not equal the allowed value');
  if (typeof input === 'string') {
    if (typeof schema.minLength === 'number' && input.length < schema.minLength) fail(400, 'invalid_action_input', path + ' is too short');
    if (typeof schema.maxLength === 'number' && input.length > schema.maxLength) fail(400, 'invalid_action_input', path + ' is too long');
  }
  if (typeof input === 'number') {
    if (typeof schema.minimum === 'number' && input < schema.minimum) fail(400, 'invalid_action_input', path + ' is too small');
    if (typeof schema.maximum === 'number' && input > schema.maximum) fail(400, 'invalid_action_input', path + ' is too large');
  }
  if (Array.isArray(input)) {
    if (typeof schema.minItems === 'number' && input.length < schema.minItems) fail(400, 'invalid_action_input', path + ' has too few items');
    if (typeof schema.maxItems === 'number' && input.length > schema.maxItems) fail(400, 'invalid_action_input', path + ' has too many items');
    if (isObject(schema.items)) input.forEach((v, i) => checkInput(v, schema.items as JsonObject, path + '.' + i));
  }
  if (isObject(input)) {
    if (Array.isArray(schema.required)) for (const k of schema.required) if (typeof k === 'string' && !Object.hasOwn(input, k)) fail(400, 'invalid_action_input', path + ' is missing required property ' + k);
    const props = isObject(schema.properties) ? schema.properties : {};
    for (const [k,v] of Object.entries(input)) {
      if (Object.hasOwn(props,k)) checkInput(v as Json, props[k] as JsonObject, path + '.' + k);
      else if (schema.additionalProperties === false) fail(400, 'invalid_action_input', path + ' has an unexpected property');
      else if (isObject(schema.additionalProperties)) checkInput(v as Json, schema.additionalProperties as JsonObject, path + '.' + k);
    }
  }
}

const surfaceKinds: readonly SurfaceKind[] = ['preview','simulator','document','tool','media','activity'];
export function actionDescriptor(value: unknown): ActionDescriptor {
  const o = asObject(value, 'action');
  onlyKeys(o,['id','label','inputSchema','mutates'],'action');
  return { id:id(o.id,'action.id'), label:str(o.label,'action.label',128), inputSchema:validateSchema(o.inputSchema), mutates:boolean(o.mutates,'action.mutates') };
}

export function artifactRef(value: unknown): ArtifactRef {
  const o = asObject(value,'artifact');
  onlyKeys(o,['id','kind','uri','sha256','revision'],'artifact');
  const uri = str(o.uri,'artifact.uri',2048);
  if (/\s|\\|[\x00-\x1f\x7f]/.test(uri)) fail(400,'invalid_uri','artifact URI contains unsafe characters');
  if (uri.startsWith('/') && !uri.startsWith('//')) {
    // Same-origin path. This is a reference, never permission to render or fetch.
  } else if (/^https?:\/\//i.test(uri)) {
    try {
      const u = new URL(uri);
      if (u.username || u.password || !u.hostname) fail(400,'invalid_uri','artifact URI must not contain credentials');
    } catch { fail(400,'invalid_uri','artifact URI is invalid'); }
  } else if (!/^(?:artifact|merlin|box|sprite):\/\/[^/]|^urn:[A-Za-z0-9]/i.test(uri)) {
    fail(400,'invalid_uri','artifact URI scheme is not supported');
  }
  const result: ArtifactRef = { id:id(o.id,'artifact.id'), kind:str(o.kind,'artifact.kind',80),uri,revision:revision(o.revision,'artifact.revision') };
  if (o.sha256 !== undefined) {
    if (typeof o.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(o.sha256)) fail(400,'invalid_hash','artifact.sha256 must be 64 hexadecimal characters');
    result.sha256=o.sha256.toLowerCase();
  }
  return result;
}

export function surface(value: unknown, projectId: string): Surface {
  const o = asObject(value,'surface');
  onlyKeys(o,['id','projectId','kind','title','revision','state','actions','artifact'],'surface');
  if (o.projectId !== projectId) fail(400,'scope_mismatch','surface belongs to another project');
  if (typeof o.kind !== 'string' || !surfaceKinds.includes(o.kind as SurfaceKind)) fail(400,'invalid_surface_kind','surface kind is not supported');
  if (!Array.isArray(o.actions) || o.actions.length > 64) fail(400,'invalid_actions','surface actions must be a bounded array');
  const actions=o.actions.map(actionDescriptor);
  if (new Set(actions.map(a=>a.id)).size !== actions.length) fail(400,'duplicate_action','action IDs must be unique per surface');
  const s: Surface={ id:id(o.id,'surface.id'),projectId,kind:o.kind as SurfaceKind,title:str(o.title,'surface.title',140),revision:revision(o.revision),state:jsonObject(o.state,'surface.state'),actions };
  if (o.artifact !== undefined) s.artifact=artifactRef(o.artifact);
  return protocolBoundary(sharedSurface,s,'surface');
}

export function actionRequest(value: unknown, projectId: string): ActionRequest {
  const o=asObject(value);
  onlyKeys(o,['id','projectId','surfaceId','actionId','expectedRevision','input']);
  if (o.projectId !== projectId) fail(400,'scope_mismatch','action belongs to another project');
  return protocolBoundary(sharedActionRequest,{id:id(o.id,'id'),projectId,surfaceId:id(o.surfaceId,'surfaceId'),actionId:id(o.actionId,'actionId'),expectedRevision:revision(o.expectedRevision,'expectedRevision'),input:jsonObject(o.input,'input')},'action request');
}

export function eventPayload(source: Source, type: string, raw: unknown): JsonObject {
  const payload=jsonObject(raw,'payload');
  if (source !== 'user' && /(?:reasoning|chain[_-]?of[_-]?thought|(?:^|[._:/-])cot(?:$|[._:/-]))/i.test(type)) fail(400,'private_reasoning','private model reasoning is not an observable event');
  if (source !== 'user') {
    const check=(v:Json):void=>{ if(Array.isArray(v)) v.forEach(check); else if(isObject(v)) for(const [k,child] of Object.entries(v)) { if(/^(?:reasoning|rawReasoning|chain[_-]?of[_-]?thought)$/i.test(k)) fail(400,'private_reasoning','private model reasoning is not an observable event'); if(/^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|authorization|secret|credentials)$/i.test(k))fail(400,'credential_field','Credentials cannot be stored in observable agent events'); check(child as Json); } };
    check(payload);
  }
  return payload;
}
