/**
 * Shared, browser-safe Merlin protocol boundaries. No provider, storage, DOM,
 * authentication or network calls are performed here. Callers authorize
 * the project and actor independently before accepting any parsed value.
 */
export type JsonPrimitive = null | boolean | number | string;
export type JsonValue = JsonPrimitive | JsonValue[] | JsonRecord;
export interface JsonRecord { [key: string]: JsonValue }
export type SurfaceKind = 'preview' | 'simulator' | 'document' | 'tool' | 'media' | 'activity';
export type EventSource = 'user' | 'merlin' | 'agent' | 'system';
export type RequirementStatus = 'proposed' | 'approved' | 'superseded';

export interface Project { id: string; title: string; revision: number }
export interface ActionDescriptor {
  id: string; label: string; inputSchema: JsonRecord; mutates: boolean;
}
export interface ArtifactRef {
  id: string; kind: string; uri: string; sha256?: string; revision: number;
}
export interface Surface {
  id: string; projectId: string; kind: SurfaceKind; title: string;
  revision: number; state: JsonRecord; actions: ActionDescriptor[]; artifact?: ArtifactRef;
}
export interface Selection {
  projectId: string; surfaceId: string; objectId: string; surfaceRevision: number;
  properties: JsonRecord;
}
export interface Event {
  id: string; projectId: string; timestamp: string; source: EventSource;
  type: string; payload: JsonRecord; seq?: number;
}
export interface ActionRequest {
  id: string; projectId: string; surfaceId: string; actionId: string;
  expectedRevision: number; input: JsonRecord;
}
export interface Requirement {
  id: string; projectId: string; title: string; status: RequirementStatus;
  evidenceIds: string[]; spec: JsonRecord;
}

export const LIMITS = Object.freeze({
  idLength: 128,
  titleLength: 300,
  eventTypeLength: 128,
  uriLength: 4096,
  jsonDepth: 12,
  jsonNodes: 10000,
  jsonBytes: 524288,
  jsonStringLength: 65536,
  jsonKeyLength: 256,
  jsonObjectKeys: 512,
  jsonArrayLength: 2048,
  surfaceActions: 64,
  evidenceIds: 128,
  schemaDepth: 8,
  schemaBranches: 16,
  schemaValidationSteps: 50000,
  eventPageLength: 256,
} as const);

export type ProtocolErrorCode =
  | 'invalid_type' | 'invalid_value' | 'unknown_field' | 'missing_field'
  | 'limit_exceeded' | 'invalid_schema' | 'schema_mismatch'
  | 'scope_mismatch' | 'stale_revision' | 'unknown_action' | 'event_order';

export class ProtocolError extends Error {
  readonly code: ProtocolErrorCode;
  readonly path: string;
  constructor(code: ProtocolErrorCode, path: string, message: string) {
    // Do not put attacker-controlled values or raw payloads in error logs.
    super(path + ': ' + message);
    this.name = 'ProtocolError';
    this.code = code;
    this.path = path;
  }
}

function fail(code: ProtocolErrorCode, path: string, message: string): never {
  throw new ProtocolError(code, path, message);
}
export function safeParse<T>(parser: (value: unknown) => T, value: unknown):
  { success: true; data: T } | { success: false; error: ProtocolError } {
  try { return { success: true, data: parser(value) }; }
  catch (error) {
    if (error instanceof ProtocolError) return { success: false, error };
    // Programmer errors should never masquerade as invalid user input.
    throw error;
  }
}

const has = (obj: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(obj, key);
const blockedKeys = new Set(['__proto__', 'constructor', 'prototype']);
const encoder = new TextEncoder();
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const tokenPattern = /^[A-Za-z0-9][A-Za-z0-9_./:-]*$/;
const noControl = /^[^\u0000-\u001f\u007f]*$/u;

function childPath(path: string, key: string | number): string {
  if (typeof key === 'number') return path + '[' + String(key) + ']';
  // JSON pointer-like escaping and bounded path segments avoid unsafe logs.
  if (key.length > 64 || !noControl.test(key)) return path + '.[key]';
  return /^[A-Za-z0-9_-]+$/.test(key) ? path + '.' + key : path + '[' + JSON.stringify(key) + ']';
}
function stringValue(value: unknown, path: string, max: number): string {
  if (typeof value !== 'string') fail('invalid_type', path, 'expected a string');
  if (value.length > max) fail('limit_exceeded', path, 'string exceeds limit');
  return value;
}
function title(value: unknown, path: string): string {
  const result = stringValue(value, path, LIMITS.titleLength);
  if (!result.trim() || !noControl.test(result)) fail('invalid_value', path, 'expected a nonempty, single-line title');
  return result;
}
function id(value: unknown, path: string): string {
  const result = stringValue(value, path, LIMITS.idLength);
  if (!idPattern.test(result) || blockedKeys.has(result)) fail('invalid_value', path, 'expected a safe identifier');
  return result;
}
export function parseId(value: unknown): string { return id(value, '$'); }
function token(value: unknown, path: string): string {
  const result = stringValue(value, path, LIMITS.eventTypeLength);
  if (!tokenPattern.test(result)) fail('invalid_value', path, 'expected a safe type token');
  return result;
}
function integer(value: unknown, path: string): number {
  if (typeof value !== 'number') fail('invalid_type', path, 'expected a number');
  if (!Number.isSafeInteger(value) || value < 0) fail('invalid_value', path, 'expected a non-negative safe integer');
  return value;
}
export function parseRevision(value: unknown): number { return integer(value, '$'); }
export function nextRevision(value: unknown): number {
  const revision = parseRevision(value);
  if (revision === Number.MAX_SAFE_INTEGER) fail('limit_exceeded', '$', 'revision cannot be incremented safely');
  return revision + 1;
}
function bool(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail('invalid_type', path, 'expected a boolean');
  return value;
}
function oneOf<const T extends readonly string[]>(value: unknown, allowed: T, path: string): T[number] {
  if (typeof value !== 'string' || !allowed.includes(value)) fail('invalid_value', path, 'unsupported enum value');
  return value as T[number];
}
function isRecord(value: JsonValue | undefined): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function ownPlainObject(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

interface Budget { nodes: number; bytes: number; ancestors: WeakSet<object> }
function charge(budget: Budget, bytes: number, path: string): void {
  budget.bytes += bytes;
  if (budget.bytes > LIMITS.jsonBytes) fail('limit_exceeded', path, 'JSON payload exceeds byte budget');
}
function chargeEncoded(budget: Budget, value: JsonPrimitive, path: string): void {
  charge(budget, encoder.encode(JSON.stringify(value)).byteLength, path);
}
function cloneJson(input: unknown, path: string, depth: number, budget: Budget): JsonValue {
  if (++budget.nodes > LIMITS.jsonNodes) fail('limit_exceeded', path, 'JSON payload exceeds node budget');
  if (depth > LIMITS.jsonDepth) fail('limit_exceeded', path, 'JSON payload exceeds nesting limit');
  if (input === null || typeof input === 'boolean') {
    chargeEncoded(budget, input, path); return input;
  }
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) fail('invalid_value', path, 'JSON number must be finite');
    // Normalize -0 as JSON.stringify would.
    const normalized = Object.is(input, -0) ? 0 : input;
    chargeEncoded(budget, normalized, path); return normalized;
  }
  if (typeof input === 'string') {
    if (input.length > LIMITS.jsonStringLength) fail('limit_exceeded', path, 'JSON string exceeds limit');
    chargeEncoded(budget, input, path); return input;
  }
  if (typeof input !== 'object') fail('invalid_type', path, 'expected JSON-compatible data');
  if (budget.ancestors.has(input)) fail('invalid_value', path, 'cyclic JSON data is not allowed');
  if (Object.getOwnPropertySymbols(input).length) fail('invalid_type', path, 'symbol properties are not JSON data');
  budget.ancestors.add(input);
  try {
    if (Array.isArray(input)) {
      if (Object.getPrototypeOf(input) !== Array.prototype) fail('invalid_type', path, 'expected a plain array');
      if (input.length > LIMITS.jsonArrayLength) fail('limit_exceeded', path, 'JSON array exceeds limit');
      if (Object.getOwnPropertyNames(input).length !== input.length + 1) fail('invalid_value', path, 'arrays must be dense with no custom properties');
      charge(budget, 2 + Math.max(0, input.length - 1), path);
      const result: JsonValue[] = [];
      for (let i = 0; i < input.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(input, String(i));
        if (!descriptor || !descriptor.enumerable || !has(descriptor, 'value')) {
          fail('invalid_value', childPath(path, i), 'expected an own array data property');
        }
        result.push(cloneJson(descriptor.value, childPath(path, i), depth + 1, budget));
      }
      return result;
    }
    if (!ownPlainObject(input)) fail('invalid_type', path, 'expected a plain JSON object');
    const keys = Object.getOwnPropertyNames(input);
    if (keys.length > LIMITS.jsonObjectKeys) fail('limit_exceeded', path, 'JSON object exceeds property limit');
    charge(budget, 2 + Math.max(0, keys.length - 1), path);
    const result: JsonRecord = {};
    for (const key of keys) {
      if (blockedKeys.has(key)) fail('invalid_value', path, 'unsafe object property');
      if (key.length > LIMITS.jsonKeyLength || !noControl.test(key)) fail('limit_exceeded', path, 'invalid JSON property name');
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !descriptor.enumerable || !has(descriptor, 'value')) {
        fail('invalid_type', childPath(path, key), 'expected an enumerable data property');
      }
      chargeEncoded(budget, key, path); charge(budget, 1, path);
      // Safe because reserved prototype-changing property names were rejected.
      result[key] = cloneJson(descriptor.value, childPath(path, key), depth + 1, budget);
    }
    return result;
  } finally { budget.ancestors.delete(input); }
}
export function parseJson(value: unknown): JsonValue {
  return cloneJson(value, '$', 0, { nodes: 0, bytes: 0, ancestors: new WeakSet() });
}
export function parseJsonRecord(value: unknown): JsonRecord {
  const result = parseJson(value);
  if (!isRecord(result)) fail('invalid_type', '$', 'expected a JSON object');
  return result;
}
function record(value: JsonValue | undefined, path: string): JsonRecord {
  if (!isRecord(value)) fail('invalid_type', path, 'expected a JSON object');
  return value;
}
function array(value: JsonValue | undefined, path: string, max: number): JsonValue[] {
  if (!Array.isArray(value)) fail('invalid_type', path, 'expected an array');
  if (value.length > max) fail('limit_exceeded', path, 'array exceeds limit');
  return value;
}
function exact(value: JsonValue | undefined, path: string, required: readonly string[], optional: readonly string[] = []): JsonRecord {
  const result = record(value, path);
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(result)) {
    if (!allowed.has(key)) fail('unknown_field', childPath(path, key), 'unknown protocol field');
  }
  for (const key of required) {
    if (!has(result, key)) fail('missing_field', childPath(path, key), 'required field is missing');
  }
  return result;
}
function distinct(values: readonly string[], path: string): void {
  if (new Set(values).size !== values.length) fail('invalid_value', path, 'duplicate values are not allowed');
}

const surfaceKinds = ['preview', 'simulator', 'document', 'tool', 'media', 'activity'] as const;
const eventSources = ['user', 'merlin', 'agent', 'system'] as const;
const requirementStatuses = ['proposed', 'approved', 'superseded'] as const;

export function parseProject(value: unknown): Project {
  const r = exact(parseJson(value), '$', ['id', 'title', 'revision']);
  return { id: id(r.id, '$.id'), title: title(r.title, '$.title'), revision: integer(r.revision, '$.revision') };
}
function uri(value: unknown, path: string): string {
  const raw = stringValue(value, path, LIMITS.uriLength);
  if (!raw || !noControl.test(raw) || /\s|\\/.test(raw) || /%(?:00|0a|0d|5c)/i.test(raw)) {
    fail('invalid_value', path, 'invalid artifact reference');
  }
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  let parsed: URL;
  try { parsed = new URL(raw); }
  catch { fail('invalid_value', path, 'expected a same-origin path or supported absolute URI'); }
  const supported = ['http:', 'https:', 'artifact:', 'merlin:', 'box:', 'sprite:', 'urn:'];
  if (!supported.includes(parsed.protocol) || parsed.username || parsed.password) {
    fail('invalid_value', path, 'unsupported or credential-bearing artifact URI');
  }
  if (['http:', 'https:'].includes(parsed.protocol) && !/^https?:\/\//i.test(raw)) {
    fail('invalid_value', path, 'expected an absolute HTTP(S) URI');
  }
  // A parsed URI is a reference, NOT authorization to fetch or execute it.
  return raw;
}
function artifact(value: JsonValue | undefined, path: string): ArtifactRef {
  const r = exact(value, path, ['id', 'kind', 'uri', 'revision'], ['sha256']);
  const out: ArtifactRef = {
    id: id(r.id, childPath(path, 'id')), kind: token(r.kind, childPath(path, 'kind')),
    uri: uri(r.uri, childPath(path, 'uri')), revision: integer(r.revision, childPath(path, 'revision')),
  };
  if (has(r, 'sha256')) {
    const hash = stringValue(r.sha256, childPath(path, 'sha256'), 64);
    if (!/^[0-9a-f]{64}$/i.test(hash)) fail('invalid_value', childPath(path, 'sha256'), 'expected 64 hexadecimal digits');
    out.sha256 = hash.toLowerCase();
  }
  return out;
}
export function parseArtifactRef(value: unknown): ArtifactRef { return artifact(parseJson(value), '$'); }

const schemaTypes = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'] as const;
const schemaKeywords = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
  'minItems', 'maxItems', 'minProperties', 'maxProperties', 'uniqueItems',
  'description', 'title', '$schema', 'default', 'examples',
  'allOf', 'anyOf', 'oneOf', 'not',
]);
function schemaList(value: JsonValue | undefined, path: string): JsonValue[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > LIMITS.schemaBranches) {
    fail('invalid_schema', path, 'expected a nonempty bounded schema array');
  }
  return value;
}
function schemaCheck(value: JsonValue | undefined, path: string, depth = 0): JsonRecord {
  if (depth > LIMITS.schemaDepth) fail('limit_exceeded', path, 'action schema nesting exceeds limit');
  if (!isRecord(value)) fail('invalid_schema', path, 'expected an object schema');
  const s = value;
  for (const keyword of Object.keys(s)) {
    if (!schemaKeywords.has(keyword)) fail('invalid_schema', childPath(path, keyword), 'unsupported JSON Schema keyword');
  }
  if (has(s, 'type')) {
    const types = Array.isArray(s.type) ? schemaList(s.type, path + '.type') : [s.type];
    const parsed = types.map((type, i) => oneOf(type, schemaTypes, childPath(path + '.type', i)));
    distinct(parsed, path + '.type');
  }
  if (has(s, 'properties')) {
    for (const [key, sub] of Object.entries(record(s.properties, path + '.properties'))) {
      schemaCheck(sub, childPath(path + '.properties', key), depth + 1);
    }
  }
  if (has(s, 'required')) {
    const required = array(s.required, path + '.required', LIMITS.jsonObjectKeys).map((item, i) => {
      const key = stringValue(item, childPath(path + '.required', i), LIMITS.jsonKeyLength);
      if (!noControl.test(key) || blockedKeys.has(key)) fail('invalid_schema', path + '.required', 'unsafe required property');
      return key;
    });
    distinct(required, path + '.required');
  }
  if (has(s, 'additionalProperties') && typeof s.additionalProperties !== 'boolean') {
    schemaCheck(s.additionalProperties, path + '.additionalProperties', depth + 1);
  }
  if (has(s, 'items')) schemaCheck(s.items, path + '.items', depth + 1);
  for (const keyword of ['allOf', 'anyOf', 'oneOf'] as const) {
    if (has(s, keyword)) {
      schemaList(s[keyword], childPath(path, keyword)).forEach(
        (sub, i) => schemaCheck(sub, childPath(childPath(path, keyword), i), depth + 1),
      );
    }
  }
  if (has(s, 'not')) schemaCheck(s.not, path + '.not', depth + 1);
  if (has(s, 'enum')) schemaList(s.enum, path + '.enum');
  for (const key of ['minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties'] as const) {
    if (has(s, key)) integer(s[key], childPath(path, key));
  }
  for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'] as const) {
    if (has(s, key) && typeof s[key] !== 'number') fail('invalid_schema', childPath(path, key), 'expected a finite numeric boundary');
  }
  for (const [low, high] of [['minLength','maxLength'], ['minItems','maxItems'], ['minProperties','maxProperties'], ['minimum','maximum']] as const) {
    if (typeof s[low] === 'number' && typeof s[high] === 'number' && s[low] > s[high]) {
      fail('invalid_schema', path, 'minimum boundary exceeds maximum');
    }
  }
  if (has(s, 'uniqueItems')) bool(s.uniqueItems, path + '.uniqueItems');
  for (const key of ['title','description','$schema'] as const) {
    if (has(s, key)) stringValue(s[key], childPath(path, key), LIMITS.jsonStringLength);
  }
  if (has(s, 'examples')) array(s.examples, path + '.examples', LIMITS.jsonArrayLength);
  return s;
}
export function parseActionSchema(value: unknown): JsonRecord { return schemaCheck(parseJson(value), '$'); }
function descriptor(value: JsonValue | undefined, path: string): ActionDescriptor {
  const r = exact(value, path, ['id', 'label', 'inputSchema', 'mutates']);
  return {
    id: id(r.id, childPath(path,'id')), label: title(r.label, childPath(path,'label')),
    inputSchema: schemaCheck(r.inputSchema, childPath(path, 'inputSchema')),
    mutates: bool(r.mutates, childPath(path,'mutates')),
  };
}
export function parseActionDescriptor(value: unknown): ActionDescriptor { return descriptor(parseJson(value), '$'); }

export function parseSurface(value: unknown): Surface {
  const r = exact(parseJson(value), '$', ['id','projectId','kind','title','revision','state','actions'], ['artifact']);
  const actions = array(r.actions, '$.actions', LIMITS.surfaceActions).map((a, i) => descriptor(a, childPath('$.actions', i)));
  distinct(actions.map(a => a.id), '$.actions');
  const out: Surface = {
    id: id(r.id,'$.id'), projectId: id(r.projectId,'$.projectId'),
    kind: oneOf(r.kind,surfaceKinds,'$.kind'), title: title(r.title,'$.title'),
    revision: integer(r.revision,'$.revision'), state: record(r.state,'$.state'), actions,
  };
  if (has(r,'artifact')) out.artifact = artifact(r.artifact,'$.artifact');
  return out;
}

export function parseSelection(value: unknown): Selection {
  const r = exact(parseJson(value), '$', ['projectId','surfaceId','objectId','surfaceRevision','properties']);
  return {
    projectId: id(r.projectId,'$.projectId'), surfaceId: id(r.surfaceId,'$.surfaceId'),
    objectId: id(r.objectId,'$.objectId'), surfaceRevision: integer(r.surfaceRevision,'$.surfaceRevision'),
    properties: record(r.properties,'$.properties'),
  };
}
function timestamp(value: unknown, path: string): string {
  const raw = stringValue(value, path, 40);
  const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.exec(raw);
  if (!match || !Number.isFinite(Date.parse(raw))) fail('invalid_value', path, 'expected a valid RFC3339 timestamp with timezone');
  const [,ys,ms,ds,hs,mins,ss] = match;
  const y=Number(ys), m=Number(ms), d=Number(ds), h=Number(hs), min=Number(mins), sec=Number(ss);
  const leap=y%4===0 && (y%100!==0 || y%400===0);
  const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  if (m<1 || m>12 || d<1 || d>(days[m-1]??0) || h>23 || min>59 || sec>59) {
    fail('invalid_value', path, 'invalid calendar timestamp');
  }
  return raw;
}
export function parseEvent(value: unknown): Event {
  const r = exact(parseJson(value), '$', ['id','projectId','timestamp','source','type','payload'], ['seq']);
  const out: Event = {
    id:id(r.id,'$.id'), projectId:id(r.projectId,'$.projectId'), timestamp:timestamp(r.timestamp,'$.timestamp'),
    source:oneOf(r.source,eventSources,'$.source'), type:token(r.type,'$.type'), payload:record(r.payload,'$.payload'),
  };
  if (has(r,'seq')) out.seq=integer(r.seq,'$.seq');
  return out;
}
export function parseActionRequest(value: unknown): ActionRequest {
  const r = exact(parseJson(value), '$', ['id','projectId','surfaceId','actionId','expectedRevision','input']);
  return {
    id:id(r.id,'$.id'), projectId:id(r.projectId,'$.projectId'), surfaceId:id(r.surfaceId,'$.surfaceId'),
    actionId:id(r.actionId,'$.actionId'), expectedRevision:integer(r.expectedRevision,'$.expectedRevision'),
    input:record(r.input,'$.input'),
  };
}
export function parseRequirement(value: unknown): Requirement {
  const r = exact(parseJson(value), '$', ['id','projectId','title','status','evidenceIds','spec']);
  const evidenceIds=array(r.evidenceIds,'$.evidenceIds',LIMITS.evidenceIds).map((item,i)=>id(item,childPath('$.evidenceIds',i)));
  distinct(evidenceIds,'$.evidenceIds');
  return {
    id:id(r.id,'$.id'), projectId:id(r.projectId,'$.projectId'), title:title(r.title,'$.title'),
    status:oneOf(r.status,requirementStatuses,'$.status'), evidenceIds, spec:record(r.spec,'$.spec'),
  };
}

function equals(a: JsonValue | undefined,b: JsonValue | undefined): boolean {
  if (a===b) return true;
  if (a===undefined || b===undefined || a===null || b===null || typeof a!=='object' || typeof b!=='object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length===b.length && a.every((v,i)=>equals(v,b[i]));
  }
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length && keys.every(key=>has(b,key)&&equals(a[key],b[key]));
}
function canonical(value: JsonValue): string {
  if (value===null || typeof value!=='object') return JSON.stringify(value);
  if (Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
  return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key]!)).join(',')+'}';
}

/**
 * A v0 uncompiled visual correction is evidence, not an executable check.
 * Bind it to the exact committed user.feedback message and selection (including
 * the recorded properties). The caller separately authorizes the actor and
 * checks the current surface revision atomically before creating a proposal.
 */
export function validateUncompiledFeedbackEvidence(spec: unknown, evidence: unknown): {direction:string;selection:Selection} {
  const r=exact(parseJson(spec),'$.spec',['kind','direction','selection']);
  if(r.kind!=='uncompiled-feedback')fail('invalid_value','$.spec.kind','expected uncompiled feedback');
  const direction=stringValue(r.direction,'$.spec.direction',LIMITS.jsonStringLength);
  if(!direction.trim())fail('invalid_value','$.spec.direction','feedback must not be empty');
  const selection=parseSelection(r.selection),event=parseEvent(evidence);
  if(event.source!=='user'||event.type!=='user.feedback'||event.seq===undefined||event.seq<1)fail('invalid_value','$.evidence','expected a committed user feedback event');
  if(event.projectId!==selection.projectId)fail('scope_mismatch','$.evidence.projectId','feedback belongs to another project');
  if(event.payload.text!==direction)fail('invalid_value','$.spec.direction','direction differs from recorded feedback');
  const observed=parseSelection(event.payload.selection);
  if(canonical(parseJson(selection))!==canonical(parseJson(observed)))fail('invalid_value','$.spec.selection','selection differs from recorded feedback');
  return {direction,selection};
}

function typeMatches(value: JsonValue, type: JsonValue | undefined): boolean {
  switch(type) {
    case 'object': return isRecord(value);
    case 'array': return Array.isArray(value);
    case 'string': return typeof value==='string';
    case 'number': return typeof value==='number';
    case 'integer': return typeof value==='number' && Number.isInteger(value);
    case 'boolean': return typeof value==='boolean';
    case 'null': return value===null;
    default: return false;
  }
}
type Mismatch = { path: string; message: string };
interface SchemaBudget { steps: number }
function bounded(n:number,s:JsonRecord,low:string,high:string):boolean {
  return !(typeof s[low]==='number'&&n<s[low])&&!(typeof s[high]==='number'&&n>s[high]);
}
function mismatch(value: JsonValue, schema: JsonRecord, path: string, budget: SchemaBudget): Mismatch | undefined {
  if (++budget.steps>LIMITS.schemaValidationSteps) fail('limit_exceeded',path,'action schema validation budget exceeded');
  const bad=(message:string):Mismatch=>({path,message});
  if (has(schema,'type')) {
    const types=Array.isArray(schema.type)?schema.type:[schema.type];
    if (!types.some(t=>typeMatches(value,t))) return bad('value does not match the declared type');
  }
  if (has(schema,'const')&&!equals(value,schema.const)) return bad('value does not match the required constant');
  if (Array.isArray(schema.enum)&&!schema.enum.some(v=>equals(value,v))) return bad('value is not an allowed enum member');
  if (typeof value==='string'&&!bounded(Array.from(value).length,schema,'minLength','maxLength')) return bad('string length outside allowed range');
  if (typeof value==='number') {
    if (!bounded(value,schema,'minimum','maximum')
      || (typeof schema.exclusiveMinimum==='number'&&value<=schema.exclusiveMinimum)
      || (typeof schema.exclusiveMaximum==='number'&&value>=schema.exclusiveMaximum)) return bad('number outside allowed range');
  }
  if (Array.isArray(value)) {
    if (!bounded(value.length,schema,'minItems','maxItems')) return bad('array length outside allowed range');
    if (schema.uniqueItems===true&&new Set(value.map(canonical)).size!==value.length) return bad('array items must be unique');
    if (isRecord(schema.items)) {
      for (const [index,item] of value.entries()) {
        const error=mismatch(item,schema.items,childPath(path,index),budget); if(error)return error;
      }
    }
  }
  if (isRecord(value)) {
    const keys=Object.keys(value);
    if (!bounded(keys.length,schema,'minProperties','maxProperties'))return bad('object property count outside allowed range');
    if (Array.isArray(schema.required)) {
      for(const key of schema.required) {
        if(typeof key==='string'&&!has(value,key))return {path:childPath(path,key),message:'required input is missing'};
      }
    }
    const props=isRecord(schema.properties)?schema.properties:undefined;
    for (const key of keys) {
      const sub=props&&has(props,key)?props[key]:undefined;
      const current=value[key]!;
      if (isRecord(sub)) {
        const error=mismatch(current,sub,childPath(path,key),budget); if(error)return error;
      } else if (schema.additionalProperties===false) {
        return {path:childPath(path,key),message:'unexpected input property'};
      } else if (isRecord(schema.additionalProperties)) {
        const error=mismatch(current,schema.additionalProperties,childPath(path,key),budget); if(error)return error;
      }
    }
  }
  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      const error=mismatch(value,sub as JsonRecord,path,budget); if(error)return error;
    }
  }
  if (Array.isArray(schema.anyOf)&&!schema.anyOf.some(sub=>!mismatch(value,sub as JsonRecord,path,budget))) {
    return bad('input satisfies none of the allowed schemas');
  }
  if (Array.isArray(schema.oneOf)) {
    let count=0;
    for(const sub of schema.oneOf)if(!mismatch(value,sub as JsonRecord,path,budget))count++;
    if(count!==1)return bad('input must satisfy exactly one schema');
  }
  if (isRecord(schema.not)&&!mismatch(value,schema.not,path,budget))return bad('input matches a disallowed schema');
  return undefined;
}

/** Validate JSON Schema v0 subset; unsupported keywords fail closed. */
export function validateActionInput(schema: unknown, input: unknown): JsonRecord {
  const s=parseActionSchema(schema), value=parseJsonRecord(input);
  const error=mismatch(value,s,'$.input',{steps:0});
  if(error)fail('schema_mismatch',error.path,error.message);
  return value;
}
function mustMatchScope(projectId:string,surfaceId:string,otherProject:string,otherSurface:string):void {
  if(projectId!==otherProject)fail('scope_mismatch','$.projectId','request and surface projects differ');
  if(surfaceId!==otherSurface)fail('scope_mismatch','$.surfaceId','request targets another surface');
}
function mustMatchRevision(current:number,expected:number,path:string):void {
  if(current!==expected)fail('stale_revision',path,'surface revision has changed; refresh and retry');
}
export function assertActionRevision(surface: Surface, request: ActionRequest): void {
  mustMatchScope(surface.projectId,surface.id,request.projectId,request.surfaceId);
  mustMatchRevision(parseRevision(surface.revision),parseRevision(request.expectedRevision),'$.expectedRevision');
}
export function assertSelectionRevision(surface: Surface, selection: Selection): void {
  mustMatchScope(surface.projectId,surface.id,selection.projectId,selection.surfaceId);
  mustMatchRevision(parseRevision(surface.revision),parseRevision(selection.surfaceRevision),'$.surfaceRevision');
}

/**
 * Validate a registered action against the observed surface revision before
 * dispatch. Caller must authorize the actor, then compare the revision again
 * atomically with the write; this function alone cannot reserve a revision.
 */
export function validateActionRequest(surface: unknown, rawRequest: unknown): {
  request: ActionRequest; action: ActionDescriptor;
} {
  const parsedSurface=parseSurface(surface),request=parseActionRequest(rawRequest);
  assertActionRevision(parsedSurface,request);
  const action=parsedSurface.actions.find(candidate=>candidate.id===request.actionId);
  if(!action)fail('unknown_action','$.actionId','action is not registered on this surface');
  request.input=validateActionInput(action.inputSchema,request.input);
  return {request,action};
}

/**
 * Validate replay page ownership, unique event IDs and strictly increasing
 * server sequence. If after is provided, require a contiguous page starting
 * at after+1. No sorting or deduping: out-of-order input is rejected.
 */
export function parseEventStream(values: unknown, projectId?: string, after?: number): Event[] {
  // Whole page is independently bounded, not only each event.
  const raw=array(parseJson(values),'$',LIMITS.eventPageLength);
  const expectedProject=projectId===undefined?undefined:id(projectId,'$.projectId');
  let last=after===undefined?undefined:integer(after,'$.after');
  let scope=expectedProject;
  const ids=new Set<string>();
  const result:Event[]=[];
  for(const [i,item] of raw.entries()){
    const event=parseEvent(item);
    scope??=event.projectId;
    if(event.projectId!==scope)fail('scope_mismatch',childPath('$',i),'event belongs to another project');
    if(ids.has(event.id))fail('event_order',childPath('$',i),'duplicate event ID');
    ids.add(event.id);
    if(event.seq===undefined)fail('event_order',childPath('$',i),'replay event must have a server sequence');
    if(last!==undefined&&(event.seq<=last||(after!==undefined&&event.seq!==last+1))) {
      fail('event_order',childPath('$',i),'non-monotonic or non-contiguous event sequence');
    }
    last=event.seq;
    result.push(event);
  }
  return result;
}
