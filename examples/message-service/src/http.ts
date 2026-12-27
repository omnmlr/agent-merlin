import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { makeMessageSurface, executeMessageAction } from './surface.ts';
import { runRegression } from './evaluate.ts';

const MAX_BODY_BYTES = 4096;

function send(res: ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(payload));
}

class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function readObject(req: IncomingMessage): Promise<Record<string, unknown>> {
  const contentType = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') throw new RequestError(415, 'Expected application/json');
  const declaredLength = req.headers['content-length'];
  if (declaredLength && Number(declaredLength) > MAX_BODY_BYTES) throw new RequestError(413, 'Request too large');
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > MAX_BODY_BYTES) {
      // Continue consuming bounded-size incoming chunks without storing any;
      // response remains an error. This service is intended for loopback only.
      continue;
    }
    chunks.push(bytes);
  }
  if (length > MAX_BODY_BYTES) throw new RequestError(413, 'Request too large');
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new RequestError(400, 'Malformed JSON'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new RequestError(400, 'Expected JSON object');
  return parsed as Record<string, unknown>;
}

/**
 * Deliberately minimal loopback fixture server: in-memory session, no UI,
 * provider, credentials, outbound requests, or production use.
 */
export function createFixtureServer() {
  let surface = makeMessageSurface('synthetic-studio');
  const server = createServer(async (req, res) => {
    try {
      const bound = server.address();
      const allowedHost = bound && typeof bound !== 'string' ? `127.0.0.1:${bound.port}` : '';
      if (!allowedHost || req.headers.host !== allowedHost) throw new RequestError(403, 'Loopback host required');
      if (req.headers.origin && req.headers.origin !== `http://${allowedHost}`) {
        throw new RequestError(403, 'Cross-origin action denied');
      }
      const url = new URL(req.url ?? '/', `http://${allowedHost}`);
      const method = req.method ?? 'GET';
      if (method === 'GET' && url.pathname === '/health') {
        return send(res, 200, { mode: 'synthetic_fixture', ready: true, persistence: 'memory-only' });
      }
      if (method === 'GET' && url.pathname === '/surface') return send(res, 200, surface);
      if (method === 'GET' && url.pathname === '/regression') return send(res, 200, runRegression());
      if (method === 'POST' && url.pathname === '/actions') {
        const request = await readObject(req);
        if (Object.keys(request).sort().join(',') !== 'actionId,expectedRevision,input' ||
            typeof request.actionId !== 'string' || !Number.isSafeInteger(request.expectedRevision) ||
            !request.input || typeof request.input !== 'object' || Array.isArray(request.input)) {
          throw new RequestError(400, 'Invalid action request');
        }
        if (request.expectedRevision !== surface.revision) {
          return send(res, 409, { error: 'Stale revision', currentRevision: surface.revision });
        }
        let result;
        try { result = executeMessageAction(surface, request.actionId, request.input as Record<string, unknown>); }
        catch (error) { throw new RequestError(400, error instanceof Error ? error.message : 'Invalid action'); }
        // No awaits between revision check, reducer and state commit.
        surface = { ...result.surface, revision: surface.revision + 1 };
        return send(res, 200, { ...result, surface });
      }
      return send(res, 404, { error: 'Not found' });
    } catch (error) {
      if (res.headersSent || res.destroyed) return;
      return send(res, error instanceof RequestError ? error.status : 500,
        { error: error instanceof RequestError ? error.message : 'Internal fixture error' });
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 5_000;
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT ?? '4201');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer from 0 to 65535');
  const server = createFixtureServer();
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address !== 'string') {
      console.log(`Synthetic fixture only · http://127.0.0.1:${address.port}`);
    }
  });
}
