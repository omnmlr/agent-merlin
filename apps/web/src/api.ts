import { asData, isEvent } from './types.ts';
import type { ActionRequest, Data, LinkStatus, Project, Requirement, Surface, WorkspaceClient, WorkspaceEvent, WorkspaceSnapshot } from './types.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) { super(message); this.name = 'ApiError'; this.status=status; this.code=code; }
}

function projectList(value: unknown): Project[] {
  const items = Array.isArray(value) ? value : asData(value).projects;
  if (!Array.isArray(items)) throw new ApiError('Core returned an invalid project list.', 502);
  return items as Project[];
}
function unpack<T>(value: unknown, key: string): T {
  const obj = asData(value);
  return (obj[key] ?? value) as T;
}
function history(value: unknown): WorkspaceEvent[] {
  const items = Array.isArray(value) ? value : asData(value).events;
  if (!Array.isArray(items) || !items.every(isEvent)) throw new ApiError('Core returned an invalid event stream.', 502);
  return items;
}

/** Core requests are intentionally same-origin. The local bearer is memory-only. */
export class HttpWorkspace implements WorkspaceClient {
  readonly mode = 'api' as const;
  private readonly token: string;
  private readonly request: typeof fetch;
  constructor(token = '', request: typeof fetch = fetch) { this.token=token; this.request=request; }
  private headers(json = true): Headers {
    const headers = new Headers(json ? { Accept: 'application/json', 'Content-Type': 'application/json' } : { Accept: 'text/event-stream' });
    if (this.token) headers.set('Authorization', 'Bearer ' + this.token);
    return headers;
  }
  private async call(path: string, init: RequestInit = {}): Promise<unknown> {
    const response = await this.request('/api' + path, { ...init, headers: this.headers(), credentials: 'same-origin', cache: 'no-store' });
    const contentType = response.headers.get('content-type') || '';
    const value: unknown = contentType.includes('json') ? await response.json() : undefined;
    if (!response.ok) {
      const body = asData(value);
      const err = asData(body.error);
      const msg = [err.message, body.message, typeof body.error === 'string' ? body.error : null].find(v => typeof v === 'string') as string | undefined;
      throw new ApiError(msg || ('Core returned HTTP ' + response.status), response.status, typeof err.code === 'string' ? err.code : typeof body.code === 'string' ? body.code : undefined);
    }
    if (value === undefined) throw new ApiError('Core did not return JSON.', 502);
    return value;
  }
  async listProjects() { return projectList(await this.call('/projects')); }
  async createProject(title: string) { return unpack<Project>(await this.call('/projects', { method: 'POST', body: JSON.stringify({ title }) }), 'project'); }
  async getProject(id: string): Promise<WorkspaceSnapshot> {
    const v = await this.call('/projects/' + encodeURIComponent(id));
    const data = asData(v);
    if (!data.project || !Array.isArray(data.surfaces) || !Array.isArray(data.events) || !Array.isArray(data.requirements)) throw new ApiError('Core returned an invalid project snapshot.', 502);
    return data as unknown as WorkspaceSnapshot;
  }
  async eventsSince(id: string, after: number) {
    return history(await this.call('/projects/' + encodeURIComponent(id) + '/events?after=' + Math.max(0, after)));
  }
  async appendEvent(projectId: string, type: string, payload: Data) {
    const event = unpack<WorkspaceEvent>(await this.call('/projects/' + encodeURIComponent(projectId) + '/events', {
      method: 'POST', body: JSON.stringify({ type, payload }),
    }), 'event');
    if (!isEvent(event)) throw new ApiError('Core returned an invalid event receipt.', 502);
    return event;
  }
  async applyAction(req: ActionRequest) {
    const value = await this.call('/projects/' + encodeURIComponent(req.projectId) + '/actions', {
      method: 'POST', body: JSON.stringify(req),
    });
    const body = asData(value);
    return body.surface as Surface | undefined;
  }
  async proposeRequirement(projectId: string, title: string, spec: Data, evidenceIds: string[]) {
    return unpack<Requirement>(await this.call('/projects/' + encodeURIComponent(projectId) + '/requirements', {
      method: 'POST', body: JSON.stringify({ title, spec, evidenceIds }),
    }), 'requirement');
  }
  async approveRequirement(projectId: string, requirementId: string) {
    return unpack<Requirement>(await this.call('/projects/' + encodeURIComponent(projectId) + '/requirements/' + encodeURIComponent(requirementId) + '/approve', {
      method: 'POST', body: '{}',
    }), 'requirement');
  }

  subscribe(projectId: string, after: number, onEvent: (event: WorkspaceEvent) => void, onStatus: (status: LinkStatus) => void) {
    let stopped = false;
    let cursor = after;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let socket: WebSocket | undefined;
    let abort: AbortController | undefined;
    const seen = new Set<string>();
    const deliver = (event: unknown) => {
      if (stopped || !isEvent(event) || event.projectId !== projectId || seen.has(event.id)) return;
      if (typeof event.seq === 'number' && event.seq <= cursor) return;
      seen.add(event.id);
      if (seen.size > 2048) seen.delete(seen.values().next().value!);
      if (typeof event.seq === 'number') cursor = Math.max(cursor, event.seq);
      onEvent(event);
    };
    const retry = () => {
      if (stopped) return;
      onStatus('reconnecting');
      timer = setTimeout(connect, Math.min(8000, 500 * 2 ** Math.min(failures++, 4)));
    };
    const stream = async () => {
      abort = new AbortController();
      try {
        const res = await this.request('/api/projects/' + encodeURIComponent(projectId) + '/stream?after=' + cursor, {
          headers: this.headers(false), credentials: 'same-origin', cache: 'no-store', signal: abort.signal,
        });
        if (!res.ok || !res.body || !res.headers.get('content-type')?.includes('text/event-stream')) throw new Error('Live stream unavailable');
        if (stopped) return;
        failures = 0; onStatus('live');
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
          if (buffer.length > 2_000_000) throw new Error('Live event exceeded limit');
          let boundary: number;
          while ((boundary = buffer.indexOf('\n\n')) >= 0) {
            const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
            const data = frame.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
            if (data) { try { deliver(JSON.parse(data)); } catch { /* invalid frames don't mutate UI */ } }
          }
        }
      } catch { /* reconnect via replay */ }
      if (!stopped) retry();
    };
    const connect = async () => {
      if (stopped) return;
      onStatus(failures ? 'reconnecting' : 'connecting');
      try {
        for (const event of await this.eventsSince(projectId, cursor)) deliver(event);
      } catch { if (!stopped) retry(); return; }
      if (stopped) return;
      // Avoid putting bearer tokens into URLs; bearer-authenticated clients use SSE.
      if (this.token || typeof WebSocket === 'undefined' || failures > 0) { void stream(); return; }
      try {
        const wsUrl = new URL('/api/live', window.location.href);
        wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
        wsUrl.searchParams.set('projectId', projectId);
        wsUrl.searchParams.set('after', String(cursor));
        socket = new WebSocket(wsUrl, ['merlin.v0']);
        socket.onopen = () => { if (!stopped) { failures = 0; onStatus('live'); } };
        socket.onmessage = msg => { try { deliver(JSON.parse(String(msg.data))); } catch { /* ignore malformed */ } };
        socket.onerror = () => { socket?.close(); };
        socket.onclose = () => { if (!stopped) retry(); };
      } catch { retry(); }
    };
    void connect();
    return () => { stopped = true; if (timer) clearTimeout(timer); abort?.abort(); socket?.close(); };
  }
}
