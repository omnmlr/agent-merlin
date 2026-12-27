import { setTimeout as sleep } from "node:timers/promises";

export type Provider = "box" | "pinecone" | "deepgram" | "workos" | "fly";
export type IntegrationCode = "unavailable" | "unauthorized" | "restricted" | "invalid_input" | "invalid_response" | "too_large" | "timeout" | "transport" | "upstream" | "conflict" | "integrity" | "approval_required" | "expired";
export class IntegrationError extends Error {
  readonly provider: Provider;
  readonly code: IntegrationCode;
  readonly status?: number;
  readonly retryable: boolean;
  constructor(provider: Provider, code: IntegrationCode, message: string, options: {status?: number; retryable?: boolean} = {}) {
    super(message); this.name = "IntegrationError"; this.provider = provider; this.code = code; this.status = options.status; this.retryable = options.retryable ?? false;
  }
  // Do not include response bodies, URLs, credentials, raw error causes or stack traces.
  toJSON() { return {provider: this.provider, code: this.code, message: this.message, status: this.status, retryable: this.retryable}; }
}
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export interface ProjectScope { projectId: string; tenantId: string }
export interface ProviderOperation { provider: Provider; operation: string; scope?: ProjectScope; bytes?: number; count?: number; spriteName?: string; checkpointId?: string }
export type AuthorizeOperation = (operation: Readonly<ProviderOperation>) => boolean | Promise<boolean>;
export async function authorize(gate: AuthorizeOperation | undefined, action: ProviderOperation) {
  if (!gate || !(await gate(Object.freeze({...action, ...(action.scope ? {scope: Object.freeze({...action.scope})} : {})})))) {
    throw new IntegrationError(action.provider, "approval_required", "Operation is not authorized.");
  }
}
export const MiB = 1024 * 1024;
export function invalid(provider: Provider, message = "Invalid integration input."): never { throw new IntegrationError(provider, "invalid_input", message); }
export function badResponse(provider: Provider, message = "Provider returned an unexpected response."): never { throw new IntegrationError(provider, "invalid_response", message); }
export function isRecord(v: unknown): v is Record<string, unknown> { return v !== null && typeof v === "object" && !Array.isArray(v); }
export function record(v: unknown, provider: Provider): Record<string, unknown> { if (!isRecord(v)) badResponse(provider); return v; }
export function boundedId(v: unknown, provider: Provider, label = "identifier"): string {
  if (typeof v !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v) || v === "." || v === "..") invalid(provider, "Invalid " + label + ".");
  return v;
}
export function projectScope(scope: ProjectScope, provider: Provider): Readonly<ProjectScope> {
  return Object.freeze({projectId: boundedId(scope?.projectId, provider, "project"), tenantId: boundedId(scope?.tenantId, provider, "tenant")});
}
export function boundedText(v: unknown, provider: Provider, maxBytes: number, label = "text"): string {
  if (typeof v !== "string" || !v.trim() || Buffer.byteLength(v, "utf8") > maxBytes || v.includes("\u0000")) invalid(provider, "Invalid or oversized " + label + ".");
  return v;
}
export function jsonBody(value: unknown, provider: Provider, max = 2 * MiB): string {
  let body: string | undefined;
  try { body = JSON.stringify(value); } catch { invalid(provider); }
  if (typeof body !== "string" || Buffer.byteLength(body, "utf8") > max) throw new IntegrationError(provider, "too_large", "JSON request exceeds limit.");
  return body;
}
export function parseJson(bytes: Buffer, provider: Provider): unknown {
  try { return JSON.parse(bytes.toString("utf8")); } catch { badResponse(provider, "Provider returned malformed JSON."); }
}
export function safePath(path: string, provider: Provider): string {
  // Only provider-specific callers assemble these paths. Disallow path/host changes,
  // percent-encoded path separators, dot segments, and fragments.
  const pathname = path.split("?")[0]!;
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("#") || /[\\\r\n]/.test(path) ||
      /(?:^|\/)\.{1,2}(?:\/|$)/.test(pathname) || /%(?:2f|5c|2e|00)/i.test(pathname)) invalid(provider, "Unsafe provider path.");
  return path;
}
export interface BoundedResponse { status: number; headers: Headers; bytes: Buffer }
export interface RequestOptions {
  method?: "GET" | "POST"; headers?: HeadersInit; body?: BodyInit; timeoutMs?: number; maxBytes?: number;
  // Reads only; even apparently idempotent provider POSTs may bill on retry.
  retryReads?: boolean;
}
function fromStatus(provider: Provider, status: number): IntegrationError {
  const code = status === 401 ? "unauthorized" : status === 403 ? "restricted" : status === 409 ? "conflict" : status === 413 ? "too_large" : "upstream";
  return new IntegrationError(provider, code, "Provider request failed (HTTP " + status + ").", {status, retryable: status === 429 || status === 502 || status === 503 || status === 504});
}
async function readLimited(response: Response, provider: Provider, maxBytes: number): Promise<Buffer> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    void response.body?.cancel(); throw new IntegrationError(provider, "too_large", "Provider response exceeds limit.");
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const parts: Uint8Array[] = []; let count = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      count += item.value.byteLength;
      if (count > maxBytes) { void reader.cancel(); throw new IntegrationError(provider, "too_large", "Provider response exceeds limit."); }
      parts.push(item.value);
    }
    return Buffer.concat(parts, count);
  } finally { reader.releaseLock(); }
}
export async function requestBounded(provider: Provider, fetcher: FetchLike, url: string, options: RequestOptions = {}): Promise<BoundedResponse> {
  const method = options.method ?? "GET";
  const timeout = options.timeoutMs ?? 15000, maxBytes = options.maxBytes ?? 2 * MiB;
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 180000 || !Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > 64 * MiB) invalid(provider, "Invalid transport bounds.");
  const tries = method === "GET" && options.retryReads ? 3 : 1;
  for (let attempt = 0; attempt < tries; attempt++) {
    const signal = AbortSignal.timeout(timeout);
    try {
      const response = await fetcher(url, {method, headers: options.headers, body: options.body, signal, redirect: "manual", cache: "no-store"});
      if (!response.ok) {
        const e = fromStatus(provider, response.status);
        void response.body?.cancel();
        if (attempt + 1 < tries && e.retryable) {
          const raw = response.headers.get("retry-after");
          const seconds = raw && /^\d+$/.test(raw) ? Number(raw) : raw ? Math.max(0,(Date.parse(raw)-Date.now())/1000) : NaN;
          // Respect a long server backoff by surfacing the error instead of ignoring it.
          if (Number.isFinite(seconds) && seconds > 2) throw e;
          await sleep(Number.isFinite(seconds) ? seconds * 1000 : 100 * 2 ** attempt);
          continue;
        }
        throw e;
      }
      return {status: response.status, headers: response.headers, bytes: await readLimited(response, provider, maxBytes)};
    } catch (error) {
      if (error instanceof IntegrationError) throw error;
      const e = new IntegrationError(provider, signal.aborted ? "timeout" : "transport", signal.aborted ? "Provider request timed out." : "Provider transport failed.", {retryable: true});
      if (attempt + 1 < tries) { await sleep(100 * 2 ** attempt); continue; }
      throw e;
    }
  }
  throw new IntegrationError(provider, "transport", "Provider request failed.");
}

