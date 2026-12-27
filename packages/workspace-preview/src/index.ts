import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, opendirSync, realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArtifactRef, parseSurface, type ArtifactRef, type Surface } from '@merlin/protocol';

export const PREVIEW_LIMITS = Object.freeze({
  projects: 8, pins: 16, files: 128, entries: 256, depth: 8,
  fileBytes: 8 * 1024 * 1024, revisionBytes: 16 * 1024 * 1024,
  totalBytes: 64 * 1024 * 1024,
});

const MIME: Readonly<Record<string, string>> = Object.freeze({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.svg': 'image/svg+xml',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
});

export type PreviewPin = Readonly<{ projectId: string; revision: number; sha256: string }>;
export type ManifestFile = Readonly<{ path: string; bytes: number; sha256: string }>;
export type PreviewManifest = Readonly<{ version: 1; entrypoint: string; scriptMode: 'disabled' | 'trusted-fixture'; files: readonly ManifestFile[] }>;
export type PublishedPreview = Readonly<{ pin: PreviewPin; artifact: Readonly<ArtifactRef>; manifest: PreviewManifest }>;
type Registration = { directory: string; entrypoint: string; allowScripts: boolean };
type Snapshot = { published: PublishedPreview; manifestBytes: Buffer; files: Map<string, Buffer>; bytes: number };

function fail(code: string): never { throw new Error(code); }
function hash(value: Buffer | string): string { return createHash('sha256').update(value).digest('hex'); }
function safeProject(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value)
    && !['__proto__', 'constructor', 'prototype'].includes(value);
}
function safeRevision(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
function safeHash(value: unknown): value is string { return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value); }
function safeRelative(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && value.split('/').length <= PREVIEW_LIMITS.depth
    && value.split('/').every(part => /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,126}$/.test(part) && !part.endsWith('.'));
}
function directoryInside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path !== '' && path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}
function fileType(path: string): string | undefined { return MIME[extname(path).toLowerCase()]; }
function requireDirectory(path: string): void {
  const info = lstatSync(path);
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(path) !== path) fail('unsafe_directory');
}
function pinKey(projectId: string, revision: number): string { return projectId + '\0' + revision; }
function prefix(pin: PreviewPin): string { return `/preview/${pin.projectId}/${pin.revision}/${pin.sha256}/`; }

function readBounded(path: string, remaining: number): Buffer {
  const before = lstatSync(path);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || realpathSync(path) !== path) fail('unsafe_file');
  if (before.size > PREVIEW_LIMITS.fileBytes || before.size > remaining) fail('preview_size_limit');
  // O_NOFOLLOW rejects replacement of the final component. O_NONBLOCK avoids
  // blocking on an unexpected special file. Host still publishes only on a
  // quiescent, trusted build directory (see README; no hostile concurrent writers).
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const start = fstatSync(fd);
    if (!start.isFile() || start.nlink !== 1 || start.dev !== before.dev || start.ino !== before.ino || start.size !== before.size) fail('changed_during_publish');
    const buffer = Buffer.alloc(start.size);
    let offset = 0;
    while (offset < buffer.length) {
      const n = readSync(fd, buffer, offset, buffer.length - offset, offset);
      if (n === 0) fail('changed_during_publish');
      offset += n;
    }
    const extra = Buffer.alloc(1);
    const end = fstatSync(fd);
    if (readSync(fd, extra, 0, 1, offset) || end.size !== start.size || end.mtimeMs !== start.mtimeMs
      || end.ctimeMs !== start.ctimeMs || realpathSync(path) !== path) fail('changed_during_publish');
    return buffer;
  } finally { closeSync(fd); }
}

/**
 * In-process, bounded immutable preview snapshots, registered only through a
 * trusted host. No browsing, network source fetch, provider or browser secrets.
 * Source files are never read by HTTP requests.
 */
export class PreviewPublisher {
  #root: string;
  #projects = new Map<string, Registration>();
  #snapshots = new Map<string, Snapshot>();
  #bytes = 0;
  constructor(trustedWorkspaceRoot: string) {
    this.#root = resolve(trustedWorkspaceRoot);
    requireDirectory(this.#root);
  }
  /** Invoke from a host-only project registry, NEVER from a request-supplied directory. */
  registerProject(input: { projectId: string; relativeBuildDirectory: string; entrypoint?: string; allowScripts?: boolean }): void {
    const {projectId, relativeBuildDirectory, entrypoint = 'index.html', allowScripts = false} = input;
    if (!safeProject(projectId) || !safeRelative(relativeBuildDirectory) || !safeRelative(entrypoint) || extname(entrypoint) !== '.html' || typeof allowScripts !== 'boolean') fail('invalid_registration');
    const directory = join(this.#root, relativeBuildDirectory);
    if (!directoryInside(this.#root, directory)) fail('invalid_registration');
    requireDirectory(directory);
    const existing = this.#projects.get(projectId);
    if (existing) {
      if (existing.directory !== directory || existing.entrypoint !== entrypoint || existing.allowScripts !== allowScripts) fail('registration_conflict');
      return;
    }
    if (this.#projects.size >= PREVIEW_LIMITS.projects) fail('preview_project_limit');
    for (const other of this.#projects.values()) {
      if (directory === other.directory || directoryInside(directory, other.directory) || directoryInside(other.directory, directory)) fail('overlapping_project_directory');
    }
    this.#projects.set(projectId, { directory, entrypoint, allowScripts });
  }
  /**
   * Exact revision publication. Required build outputs let host reject an
   * incomplete artifact before exposing it. Never substitute "latest".
   */
  publish(input: { projectId: string; revision: number; requiredFiles?: readonly string[] }): PublishedPreview {
    const {projectId, revision, requiredFiles = []} = input;
    if (!safeProject(projectId) || !safeRevision(revision) || requiredFiles.length > PREVIEW_LIMITS.files
      || requiredFiles.some(file => !safeRelative(file) || !fileType(file))) fail('invalid_publication');
    const project = this.#projects.get(projectId);
    if (!project) fail('unregistered_project');
    requireDirectory(this.#root);
    requireDirectory(project.directory);
    const files = new Map<string, Buffer>();
    let entries = 0;
    let bytes = 0;
    const visit = (directory: string, parent = '') => {
      requireDirectory(directory);
      // Stream directory entries, so even a huge tree has a finite scan budget.
      const dir = opendirSync(directory);
      try {
        for (let dirent = dir.readSync(); dirent; dirent = dir.readSync()) {
          entries++;
          if (entries > PREVIEW_LIMITS.entries) fail('preview_entry_limit');
          const path = parent ? parent + '/' + dirent.name : dirent.name;
          if (!safeRelative(path) || dirent.isSymbolicLink()) fail('unsafe_build_entry');
          const absolute = join(directory, dirent.name);
          if (dirent.isDirectory()) { visit(absolute, path); continue; }
          if (!dirent.isFile() || !fileType(path)) fail('unsupported_build_entry');
          if (files.size >= PREVIEW_LIMITS.files) fail('preview_file_limit');
          const contents = readBounded(absolute, PREVIEW_LIMITS.revisionBytes - bytes);
          files.set(path, contents);
          bytes += contents.length;
        }
      } finally { dir.closeSync(); }
    };
    visit(project.directory);
    for (const file of [project.entrypoint, ...requiredFiles]) {
      if (!files.has(file)) fail('missing_build_output');
    }
    // ASCII-only filenames, bytewise sorted order independent of readdir order,
    // exact raw bytes, explicit fixed property order, no host path/timestamp.
    const manifest: PreviewManifest = Object.freeze({
      version: 1,
      entrypoint: project.entrypoint,
      scriptMode: project.allowScripts ? 'trusted-fixture' : 'disabled',
      files: Object.freeze(Array.from(files.keys()).sort().map(path => {
        const value = files.get(path)!;
        return Object.freeze({path, bytes: value.length, sha256: hash(value)});
      })),
    });
    const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
    const sha256 = hash(manifestBytes);
    const key = pinKey(projectId, revision);
    const existing = this.#snapshots.get(key);
    if (existing) {
      if (existing.published.pin.sha256 !== sha256) fail('revision_already_pinned');
      return existing.published;
    }
    if (this.#snapshots.size >= PREVIEW_LIMITS.pins || this.#bytes + bytes > PREVIEW_LIMITS.totalBytes) fail('preview_registry_limit');
    const pin: PreviewPin = Object.freeze({projectId, revision, sha256});
    // ArtifactRef's SHA-256 refers to canonical manifest bytes, not index.html.
    const artifact = Object.freeze(parseArtifactRef({
      id: 'preview-' + hash(JSON.stringify([projectId, revision, sha256])),
      kind: 'static-preview-manifest',
      uri: prefix(pin) + project.entrypoint,
      sha256,
      revision,
    }));
    const published: PublishedPreview = Object.freeze({pin, artifact, manifest});
    this.#snapshots.set(key, {published, manifestBytes, files, bytes});
    this.#bytes += bytes;
    return published;
  }
  #exact(pin: PreviewPin): Snapshot | undefined {
    if (!safeProject(pin.projectId) || !safeRevision(pin.revision) || !safeHash(pin.sha256)) return;
    const snapshot = this.#snapshots.get(pinKey(pin.projectId, pin.revision));
    return snapshot?.published.pin.sha256 === pin.sha256 ? snapshot : undefined;
  }
  lookup(pin: PreviewPin): PublishedPreview | undefined { return this.#exact(pin)?.published; }
  /** Safe evidence/export input: copy of canonical manifest bytes, no secret paths. */
  manifestBytes(pin: PreviewPin): Buffer | undefined {
    const source = this.#exact(pin)?.manifestBytes;
    return source && Buffer.from(source);
  }
  /** Host-only exact lookup. Caller must authorize project/pin first. */
  readPinned(pin: PreviewPin, path: string): Buffer | undefined {
    if (!safeRelative(path)) return;
    const contents = this.#exact(pin)?.files.get(path);
    return contents && Buffer.from(contents);
  }
  /** Explicit host lifecycle operation; no silent eviction of historical pins. */
  removeProject(projectId: string): void {
    this.#projects.delete(projectId);
    for (const [key, snapshot] of this.#snapshots) {
      if (snapshot.published.pin.projectId !== projectId) continue;
      this.#bytes -= snapshot.bytes;
      this.#snapshots.delete(key);
    }
  }
}

/** A server-owned descriptor, not an agent-supplied forged surface. */
export function makePreviewSurface(publisher: PreviewPublisher, pin: PreviewPin, input: {surfaceId: string; title: string}): Surface {
  const published = publisher.lookup(pin);
  if (!published) fail('missing_exact_pin');
  return parseSurface({
    id: input.surfaceId, projectId: pin.projectId, title: input.title, kind: 'preview',
    revision: pin.revision, artifact: published.artifact,
    state: { previewKind: 'static-workspace', manifestSha256: pin.sha256, fileCount: published.manifest.files.length, scriptMode: published.manifest.scriptMode },
    actions: [],
  });
}

export type PreviewAuthorization = (request: IncomingMessage, pin: PreviewPin) => boolean | Promise<boolean>;
export type PreviewHandler = (request: IncomingMessage, response: ServerResponse) => Promise<boolean>;
function parsePath(url: string): {pin: PreviewPin; path: string} | undefined {
  const match = /^\/preview\/([^/]+)\/(0|[1-9][0-9]*)\/([0-9a-f]{64})\/(.+)$/.exec(url);
  if (!match) return;
  const [, projectId, revisionText, sha256, path] = match;
  const revision = Number(revisionText);
  if (!safeProject(projectId) || !safeRevision(revision) || !safeHash(sha256) || !safeRelative(path)) return;
  return { pin: Object.freeze({projectId, revision, sha256}), path };
}
function safeOrigin(origin: string): string {
  const parsed = new URL(origin);
  if (parsed.origin !== origin || parsed.username || parsed.password
    || !['http:', 'https:'].includes(parsed.protocol)) fail('invalid_preview_origin');
  return parsed.origin;
}
function responseHeaders(response: ServerResponse): void {
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
}
function deny(response: ServerResponse, status: number, body: string, request: IncomingMessage): void {
  responseHeaders(response);
  response.statusCode = status;
  response.setHeader('Content-Type','text/plain; charset=utf-8');
  response.setHeader('Content-Security-Policy', "default-src 'none'; sandbox; frame-ancestors 'none'");
  response.end(request.method === 'HEAD' ? undefined : body);
}

/**
 * Mount after the host's auth boundary. The trusted origin is configured by
 * the host, never taken from Host/absolute request URLs. Every served asset
 * invokes authorization with the exact project, revision and manifest digest.
 * No generic file server. A false return means the URL is outside /preview/.
 */
export function createPreviewHandler(input: {publisher: PreviewPublisher; origin: string; authorize: PreviewAuthorization}): PreviewHandler {
  const {publisher, authorize} = input;
  if (typeof authorize !== 'function') fail('preview_authorization_required');
  const origin = safeOrigin(input.origin);
  return async (request, response) => {
    const url = request.url ?? '';
    if (!url.startsWith('/preview/')) return false;
    if (!['GET','HEAD'].includes(request.method ?? '')) {
      response.setHeader('Allow', 'GET, HEAD');
      deny(response, 405, 'Method not allowed', request);
      return true;
    }
    const parsed = parsePath(url);
    if (!parsed) { deny(response, 404, 'Preview not found', request); return true; }
    let authorized = false;
    try { authorized = await authorize(request, parsed.pin) === true; } catch { /* fail closed */ }
    if (!authorized) { deny(response, 403, 'Preview not authorized', request); return true; }
    const published = publisher.lookup(parsed.pin);
    const contents = publisher.readPinned(parsed.pin, parsed.path);
    const mime = fileType(parsed.path);
    if (!published || !contents || !mime) { deny(response, 404, 'Preview not found', request); return true; }
    const source = origin + prefix(parsed.pin);
    responseHeaders(response);
    // Match only the current publication's URL prefix for static subresources,
    // not the entire same-origin site, API or another project's preview.
    const scripts = published.manifest.scriptMode === 'trusted-fixture';
    response.setHeader('Content-Security-Policy', [
      scripts ? "sandbox allow-scripts" : "sandbox", "default-src 'none'", scripts ? `script-src ${source} 'unsafe-inline'` : "script-src 'none'",
      `style-src ${source} 'unsafe-inline'`, `img-src ${source} data:`, `font-src ${source}`,
      "connect-src 'none'", "worker-src 'none'", "frame-src 'none'", "object-src 'none'",
      "form-action 'none'", "base-uri 'none'", "frame-ancestors 'self'",
    ].join('; '));
    response.statusCode = 200;
    response.setHeader('Content-Type', mime);
    response.setHeader('Content-Length', contents.length);
    response.setHeader('ETag', '"' + hash(contents) + '"');
    response.end(request.method === 'HEAD' ? undefined : contents);
    return true;
  };
}

/** Local-only test/host entry point; never listens on 0.0.0.0. */
export async function openLoopbackPreview(input: {
  publisher: PreviewPublisher; authorize: PreviewAuthorization;
  /** Optional trusted same-origin parent demo page handler. Not project files. */
  other?: (request: IncomingMessage, response: ServerResponse) => void;
}): Promise<{ origin: string; close: () => Promise<void> }> {
  let handler: PreviewHandler | undefined;
  const server = createServer((req,res) => {
    void (async () => {
      if (handler && await handler(req,res)) return;
      if (input.other) { input.other(req,res); return; }
      deny(res, 404, 'Not found', req);
    })().catch(() => { if (!res.headersSent) deny(res, 500, 'Preview unavailable', req); else res.destroy(); });
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  await new Promise<void>((okay, reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',() => { server.off('error',reject); okay(); }); });
  const address = server.address();
  if (!address || typeof address === 'string') { server.close(); fail('preview_listen_failed'); }
  const origin = 'http://127.0.0.1:' + address.port;
  handler = createPreviewHandler({ publisher: input.publisher, authorize: input.authorize, origin });
  return { origin, close: () => new Promise<void>((okay,reject) => { server.close(error => error ? reject(error) : okay()); server.closeAllConnections(); }) };
}
