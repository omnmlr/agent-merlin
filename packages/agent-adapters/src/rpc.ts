import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { asRecord, isRpcId } from "./types.ts";
import type { JsonRecord, RpcId } from "./types.ts";

export type RpcErrorKind = "transport" | "timeout" | "remote" | "protocol";
export class RpcFailure extends Error {
  readonly kind: RpcErrorKind;
  readonly code?: number;
  constructor(kind: RpcErrorKind, message: string, code?: number) {
    super(message);
    this.name = "RpcFailure";
    this.kind = kind; this.code = code;
  }
}
interface Pending {
  resolve: (value: unknown) => void;
  reject: (reason: RpcFailure) => void;
  timer: NodeJS.Timeout;
}
export interface WireRequest { id: RpcId; method: string; params: JsonRecord; }
export interface WireNotification { method: string; params: JsonRecord; }
export interface AppServerTransport {
  request(method: string, params: JsonRecord, timeoutMs?: number): Promise<unknown>;
  notify(method: string, params?: JsonRecord): void;
  respond(id: RpcId, result: JsonRecord): void;
  reject(id: RpcId, code: number, message: string): void;
  close(): Promise<void>;
  onNotification?: (n: WireNotification) => void;
  onRequest?: (r: WireRequest) => void;
  onDisconnect?: () => void;
}
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const MAX_PENDING = 64;
export class StdioAppServer implements AppServerTransport {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly timeout: number;
  private readonly decoder = new StringDecoder("utf8");
  private buffer = "";
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private closed = false;
  private closePromise?: Promise<void>;
  onNotification?: (n: WireNotification) => void;
  onRequest?: (r: WireRequest) => void;
  onDisconnect?: () => void;

  constructor(command: string, args: string[], options: {cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number}) {
    this.timeout = options.timeoutMs ?? 20_000;
    this.child = spawn(command, args, {
      cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"], shell: false
    });
    this.child.stdout.on("data", (b: Buffer) => this.consume(this.decoder.write(b)));
    // Do not forward raw stderr: it may contain local paths, tokens, or private provider details.
    this.child.stderr.resume();
    this.child.stdin.on("error", () => this.fail("App-server input closed."));
    this.child.on("error", () => this.fail("App-server process could not start."));
    this.child.on("close", () => this.fail("App-server process ended."));
  }

  private send(message: JsonRecord): void {
    if (this.closed || this.child.stdin.destroyed) throw new RpcFailure("transport", "App-server is disconnected.");
    const line = JSON.stringify(message) + "\n";
    if (Buffer.byteLength(line) > MAX_LINE_BYTES) throw new RpcFailure("protocol", "Outbound message exceeds limit.");
    this.child.stdin.write(line);
  }

  request(method: string, params: JsonRecord, timeoutMs = this.timeout): Promise<unknown> {
    if (this.pending.size >= MAX_PENDING) return Promise.reject(new RpcFailure("protocol", "Too many pending requests."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcFailure("timeout", "App-server response timed out; outcome may be unknown."));
      }, timeoutMs);
      this.pending.set(id, {resolve, reject, timer});
      try { this.send({id, method, params}); }
      catch (error) {
        this.pending.delete(id); clearTimeout(timer); reject(error);
      }
    });
  }
  notify(method: string, params?: JsonRecord): void {
    this.send(params ? {method, params} : {method});
  }
  respond(id: RpcId, result: JsonRecord): void { this.send({id, result}); }
  reject(id: RpcId, code: number, message: string): void { this.send({id, error: {code, message}}); }

  private consume(chunk: string): void {
    if (this.closed) return;
    this.buffer += chunk;
    while (true) {
      const i = this.buffer.indexOf("\n");
      if (i === -1) {
        if (Buffer.byteLength(this.buffer) > MAX_LINE_BYTES) this.fail("App-server message exceeds limit.", "protocol");
        return;
      }
      const line = this.buffer.slice(0, i).trim();
      this.buffer = this.buffer.slice(i + 1);
      if (!line) continue;
      if (Buffer.byteLength(line) > MAX_LINE_BYTES) { this.fail("App-server message exceeds limit.", "protocol"); return; }
      let value: unknown;
      try { value = JSON.parse(line); } catch { this.fail("Invalid app-server JSON line.", "protocol"); return; }
      const message = asRecord(value);
      if (!message) { this.fail("Invalid app-server message.", "protocol"); return; }
      try { this.route(message); }
      catch { this.fail("App-server message handling failed.", "protocol"); return; }
      if (this.closed) return;
    }
  }

  private route(msg: JsonRecord): void {
    const params = asRecord(msg.params) ?? {};
    if (typeof msg.method === "string") {
      if (isRpcId(msg.id)) {
        if (this.onRequest) this.onRequest({id: msg.id, method: msg.method, params});
        else this.reject(msg.id, -32601, "No handler for server request.");
      } else this.onNotification?.({method: msg.method, params});
      return;
    }
    if (typeof msg.id !== "number") return;
    const pending = this.pending.get(msg.id);
    if (!pending) return; // late response after a timeout; never retry automatically.
    this.pending.delete(msg.id); clearTimeout(pending.timer);
    const error = asRecord(msg.error);
    if (error) {
      const code = typeof error.code === "number" ? error.code : undefined;
      // Do not trust or log the raw provider message or arbitrary error data.
      pending.reject(new RpcFailure("remote", "App-server rejected the request.", code));
    } else if ("result" in msg) pending.resolve(msg.result);
    else pending.reject(new RpcFailure("protocol", "App-server reply lacks result or error."));
  }

  private fail(message: string, kind: RpcErrorKind = "transport"): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new RpcFailure(kind, message)); }
    this.pending.clear();
    try { this.onDisconnect?.(); } catch { /* disconnection cannot be undone */ }
    if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill("SIGTERM");
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closePromise = new Promise(resolve => {
      if (this.child.exitCode !== null || this.child.signalCode !== null) { this.fail("App-server closed."); resolve(); return; }
      let timer: NodeJS.Timeout | undefined;
      this.child.once("close", () => { if (timer) clearTimeout(timer); resolve(); });
      timer = setTimeout(() => {
        this.child.kill("SIGKILL");
        resolve();
      }, 2_000);
      this.fail("App-server closed.");
      this.child.stdin.end();
    });
    return this.closePromise;
  }
}
