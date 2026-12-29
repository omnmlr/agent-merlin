import { parseAgent, parseAgentList, parseApproval, promptReceipt } from './managed.ts';
import type { Agent, Operation, Decision } from './managed.ts';
import { HttpVoiceHost,HttpReplyHost,HttpBufferedCallHost } from '@merlin/voice-runtime';
import { WorkspacePreviewClient } from './preview-client.ts';
import {OwnedProjectPreviewClient} from './owned-project-client.ts';
import {parseReplyCapability} from './reply-capability.ts';
import { ModelClient } from './model-client.ts';
import { asData } from './types.ts';
import { BoxCheckpointClient } from './box-checkpoint-client.ts';
import { ProtocolError, parseProject, parseSurface, parseEvent, parseRequirement, parseRevision } from '@merlin/protocol';
import type { ActionRequest, Data, LinkStatus, Project, WorkspaceClient, WorkspaceEvent, WorkspaceSnapshot } from './types.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) { super(message); this.name = 'ApiError'; this.status=status; this.code=code; }
}

function checked<T>(parse: (value: unknown)=>T, value: unknown): T {
  try { return parse(value); }
  catch (error) {
    if(error instanceof ProtocolError)throw new ApiError('Core returned an invalid v0 protocol value.',502,'protocol_invalid');
    throw error;
  }
}
function projectList(value: unknown): Project[] {
  const items = Array.isArray(value) ? value : asData(value).projects;
  if (!Array.isArray(items)) throw new ApiError('Core returned an invalid project list.', 502);
  // The Core list wraps each Project with the caller's role; project itself
  // has the exact shared v0 shape. Do not let arbitrary list fields leak into UI.
  return items.map(item=>{const p=asData(item);return checked(parseProject,{id:p.id,title:p.title,revision:p.revision});});
}
function unpack(value: unknown, key: string): unknown {
  const obj = asData(value);
  return obj[key] ?? value;
}
function scoped<T extends {projectId:string}>(value:T,projectId:string):T {
  if(value.projectId!==projectId)throw new ApiError('Core returned a value for another workspace.',502,'scope_mismatch');
  return value;
}
function checkedEvent(value:unknown,projectId:string):WorkspaceEvent {
  const event=scoped(checked(parseEvent,value),projectId);
  if(event.seq===undefined)throw new ApiError('Core event has no committed sequence.',502,'event_order');
  return event;
}
function history(value: unknown, projectId:string, after?:number): WorkspaceEvent[] {
  const items = Array.isArray(value) ? value : asData(value).events;
  if (!Array.isArray(items)) throw new ApiError('Core returned an invalid event stream.', 502);
  let cursor=after;
  const ids=new Set<string>();
  return items.map(item=>{
    const event=checkedEvent(item,projectId);
    const seq=event.seq!;
    if(ids.has(event.id)||(cursor!==undefined&&(seq<=cursor||(after!==undefined&&seq!==cursor+1)))) {
      throw new ApiError('Core returned duplicate or out-of-order events.',502,'event_order');
    }
    ids.add(event.id);cursor=seq;return event;
  });
}

/** Core requests are intentionally same-origin. The local bearer is memory-only. */
export class HttpWorkspace implements WorkspaceClient {
  readonly mode = 'api' as const;
  private readonly token: string;
  private readonly request: typeof fetch;
  constructor(token = '', request: typeof fetch = (input,init)=>globalThis.fetch(input,init)) {
    // A browser's native fetch must retain its Window receiver. Node-backed
    // test fetch does not expose this WebIDL requirement.
    this.token=token; this.request=request;
  }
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
  modelClient(projectId:string):ModelClient {return new ModelClient(projectId,this.token,this.request);}
  bufferedCallHost(projectId:string):HttpBufferedCallHost {
    return new HttpBufferedCallHost({projectId,authToken:this.token,request:(input,init)=>this.request(input,{...init,redirect:'error'})});
  }
  voiceHost(projectId:string):HttpVoiceHost {
    return new HttpVoiceHost(projectId,{token:this.token,request:this.request});
  }
  async replyCapability(projectId:string,signal?:AbortSignal){
    return parseReplyCapability(await this.call('/projects/'+encodeURIComponent(projectId)+'/sponsors/voice/replies/capability',{signal,redirect:'error'}),projectId);
  }
  replyHost(projectId:string):HttpReplyHost {
    return new HttpReplyHost(projectId,{token:this.token,request:(input,init)=>this.request(input,{...init,redirect:'error'})});
  }
  ownedProjectPreview():OwnedProjectPreviewClient {return new OwnedProjectPreviewClient(this.token,this.request);}
  workspacePreview():WorkspacePreviewClient {
    return new WorkspacePreviewClient(this.token,this.request);
  }
  boxCheckpoint(projectId:string) {return new BoxCheckpointClient(projectId,this.token,this.request);}
  async listProjects() { return projectList(await this.call('/projects')); }
  async createProject(title: string) { return checked(parseProject,unpack(await this.call('/projects', { method: 'POST', body: JSON.stringify({ title }) }), 'project')); }
  async getProject(id: string): Promise<WorkspaceSnapshot> {
    const v = await this.call('/projects/' + encodeURIComponent(id));
    const data = asData(v);
    if (!data.project || !Array.isArray(data.surfaces) || !Array.isArray(data.events) || !Array.isArray(data.requirements)) throw new ApiError('Core returned an invalid project snapshot.', 502);
    const project=checked(parseProject,data.project);
    if(project.id!==id)throw new ApiError('Core returned another workspace.',502,'scope_mismatch');
    const surfaces=(data.surfaces as unknown[]).map(item=>scoped(checked(parseSurface,item),id));
    const requirements=(data.requirements as unknown[]).map(item=>scoped(checked(parseRequirement,item),id));
    const events=history(data.events,id);
    const latestSeq=data.latestSeq===undefined?undefined:checked(parseRevision,data.latestSeq);
    if(latestSeq!==undefined && (events.at(-1)?.seq??0)>latestSeq)throw new ApiError('Core snapshot cursor is inconsistent.',502,'event_order');
    const role=data.role==='owner'||data.role==='collaborator'||data.role==='viewer'?data.role:undefined;
    return {project,surfaces,events,requirements,role,...(latestSeq===undefined?{}:{latestSeq}),...(Array.isArray(data.sessions)?{sessions:data.sessions}:{})};
  }
  async eventsSince(id: string, after: number) {
    const cursor=checked(parseRevision,after);
    return history(await this.call('/projects/' + encodeURIComponent(id) + '/events?after=' + cursor),id,cursor);
  }
  async appendEvent(projectId: string, type: string, payload: Data, clientEventId?:string) {
    const event = checkedEvent(unpack(await this.call('/projects/' + encodeURIComponent(projectId) + '/events', {
      method: 'POST', body: JSON.stringify({ type, payload, ...(clientEventId?{clientEventId}:{}) }),
    }), 'event'),projectId);
    if(event.source!=='user'||event.type!==type)throw new ApiError('Core returned an inconsistent event receipt.',502);
    return event;
  }
  async applyAction(req: ActionRequest) {
    const value = await this.call('/projects/' + encodeURIComponent(req.projectId) + '/actions', {
      method: 'POST', body: JSON.stringify(req),
    });
    const body = asData(value);
    const surface=scoped(checked(parseSurface,body.surface),req.projectId);
    if(surface.id!==req.surfaceId||surface.revision<req.expectedRevision)throw new ApiError('Core returned an inconsistent action receipt.',502);
    return surface;
  }
  async proposeRequirement(projectId: string, title: string, spec: Data, evidenceIds: string[]) {
    const result=scoped(checked(parseRequirement,unpack(await this.call('/projects/' + encodeURIComponent(projectId) + '/requirements', {
      method: 'POST', body: JSON.stringify({ title, spec, evidenceIds }),
    }), 'requirement')),projectId);
    if(result.status!=='proposed')throw new ApiError('Core returned an inconsistent proposal.',502);
    return result;
  }
  async approveRequirement(projectId: string, requirementId: string) {
    const result=scoped(checked(parseRequirement,unpack(await this.call('/projects/' + encodeURIComponent(projectId) + '/requirements/' + encodeURIComponent(requirementId) + '/approve', {
      method: 'POST', body: '{}',
    }), 'requirement')),projectId);
    if(result.id!==requirementId||result.status!=='approved')throw new ApiError('Core returned an inconsistent approval.',502);
    return result;
  }

  private agentPath(projectId:string,sessionId?:string){
    return '/projects/'+encodeURIComponent(projectId)+'/agents'+(sessionId?'/'+encodeURIComponent(sessionId):'');
  }
  async listAgents(projectId:string){return parseAgentList(await this.call(this.agentPath(projectId)),projectId);}
  async getAgent(projectId:string,sessionId:string){return parseAgent(asData(await this.call(this.agentPath(projectId,sessionId))).agent,projectId,sessionId);}
  async openAgent(projectId:string,requestId:string,workerId:string){
    const v=asData(await this.call(this.agentPath(projectId),{method:'POST',body:JSON.stringify({requestId,workerId})}));
    const agent=parseAgent(v.agent,projectId);
    if(agent.workerId!==workerId||v.status!=='available'||v.mode!==agent.mode||typeof v.replayed!=='boolean')throw new ApiError('Worker did not confirm a scoped session.',502);
    return agent;
  }
  async controlAgent(agent:Agent,operation:Operation,requestId:string,args:Data={}){
    const v=asData(await this.call(this.agentPath(agent.projectId,agent.sessionId)+'/'+operation,{method:'POST',body:JSON.stringify({requestId,...args})}));
    const next=parseAgent(v.agent,agent.projectId,agent.sessionId);
    if(next.threadId!==agent.threadId||next.workerId!==agent.workerId||next.mode!==agent.mode||typeof v.replayed!=='boolean')throw new ApiError('Managed operation receipt does not match the session.',502);
    if(operation==='resume'&&(v.status!=='available'||v.mode!==next.mode)||operation!=='resume'&&v.operation!==operation)throw new ApiError('Managed operation receipt does not match the request.',502);
    const submission=operation==='submit'||operation==='steer'||operation==='queue'?promptReceipt(v.result,operation,agent.activeTurnId):undefined;
    return {agent:next,submission,result:v.result,replayed:v.replayed};
  }
  async getApproval(agent:Agent,approvalId:string){
    return parseApproval(asData(await this.call(this.agentPath(agent.projectId,agent.sessionId)+'/approvals/'+encodeURIComponent(approvalId))).approval,agent,approvalId);
  }
  async decideApproval(agent:Agent,approvalId:string,requestId:string,expectedDigest:string,decision:Decision){
    const v=asData(await this.call(this.agentPath(agent.projectId,agent.sessionId)+'/approvals/'+encodeURIComponent(approvalId)+'/decide',{method:'POST',body:JSON.stringify({requestId,expectedDigest,decision})}));
    if(v.status!=='decision-sent'||v.approvalId!==approvalId||v.decision!==decision||typeof v.replayed!=='boolean')throw new ApiError('Approval receipt does not match the request.',502);
    const next=parseAgent(v.agent,agent.projectId,agent.sessionId);
    if(next.threadId!==agent.threadId||next.mode!==agent.mode||next.workerId!==agent.workerId)throw new ApiError('Approval receipt does not match the session.',502);
    return next;
  }

  subscribe(projectId: string, after: number, onEvent: (event: WorkspaceEvent) => void, onStatus: (status: LinkStatus) => void) {
    let stopped = false;
    let cursor = after;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let socket: WebSocket | undefined;
    let abort: AbortController | undefined;
    const seen = new Set<string>();
    const deliver = (value: unknown) => {
      if(stopped)return;
      const event=checkedEvent(value,projectId), seq=event.seq!;
      if(seq<=cursor)return;
      if(seq!==cursor+1||seen.has(event.id))throw new ApiError('Live event sequence is inconsistent.',502,'event_order');
      seen.add(event.id);
      if(seen.size>2048)seen.delete(seen.values().next().value!);
      cursor=seq;onEvent(event);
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
            if (data) deliver(JSON.parse(data));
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
        socket.onmessage = msg => { try { deliver(JSON.parse(String(msg.data))); } catch { socket?.close(); /* reconnect from last observed sequence */ } };
        socket.onerror = () => { socket?.close(); };
        socket.onclose = () => { if (!stopped) retry(); };
      } catch { retry(); }
    };
    void connect();
    return () => { stopped = true; if (timer) clearTimeout(timer); abort?.abort(); socket?.close(); };
  }
}
