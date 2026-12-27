import { mkdir, readFile, open, rename, unlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { asRecord } from "./types.ts";
import type { SessionRecord, SessionStore } from "./types.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const phases = new Set(["idle", "starting", "running", "cancel-requested", "completed", "failed", "interrupted", "disconnected", "uncertain"]);
export function validSessionRecord(value: unknown): value is SessionRecord {
  const r = asRecord(value);
  if (!r || r.schema !== 1 || r.provider !== "codex" || !["live", "fixture"].includes(String(r.mode))) return false;
  if (typeof r.sessionId !== "string" || !UUID.test(r.sessionId)) return false;
  for (const k of ["projectId", "workerId", "workspaceRoot", "homeBinding", "threadId", "updatedAt"]) {
    if (typeof r[k] !== "string" || !r[k]) return false;
  }
  if (!phases.has(String(r.phase))) return false;
  if (r.activeTurnId !== null && typeof r.activeTurnId !== "string") return false;
  if (r.lastTurnId !== null && typeof r.lastTurnId !== "string") return false;
  if (r.interruptTurnId !== undefined && (typeof r.interruptTurnId !== "string" ||
    r.interruptTurnId !== r.activeTurnId)) return false;
  if (r.pendingStart !== undefined && r.pendingStart !== true) return false;
  if (r.observedTotalTokens !== undefined && (!Number.isSafeInteger(r.observedTotalTokens) ||
    Number(r.observedTotalTokens) < 0)) return false;
  const queue = r.queue;
  if (!Array.isArray(queue) || queue.length > 20) return false;
  return queue.every(q => {
    const x = asRecord(q);
    return x && typeof x.id === "string" && UUID.test(x.id) &&
      typeof x.prompt === "string" && x.prompt.length > 0 && x.prompt.length <= 24_000 &&
      ["queued", "dispatching", "uncertain"].includes(String(x.status));
  });
}

/**
 * One trusted, private directory per managed worker. Core must hold a single-writer
 * lease per session; this atomic store is not a cross-process job scheduler.
 */
export class FileSessionStore implements SessionStore {
  private readonly directory: string;
  constructor(directory: string) { this.directory = resolve(directory); }
  private path(sessionId: string): string {
    if (!UUID.test(sessionId)) throw new Error("Invalid managed session ID.");
    return join(this.directory, sessionId + ".json");
  }
  async load(sessionId: string): Promise<SessionRecord | undefined> {
    let text: string;
    try { text = await readFile(this.path(sessionId), "utf8"); }
    catch (e: unknown) {
      if (asRecord(e)?.code === "ENOENT") return undefined;
      throw e;
    }
    if (Buffer.byteLength(text) > 2 * 1024 * 1024) throw new Error("Managed session record exceeds limit.");
    const value: unknown = JSON.parse(text);
    if (!validSessionRecord(value) || value.sessionId !== sessionId) throw new Error("Invalid managed session record.");
    return value;
  }
  async save(record: SessionRecord): Promise<void> {
    if (!validSessionRecord(record)) throw new Error("Invalid managed session record.");
    await mkdir(this.directory, {recursive: true, mode: 0o700});
    const path = this.path(record.sessionId);
    const temp = path + "." + randomUUID() + ".tmp";
    const file = await open(temp, "wx", 0o600);
    try {
      try {
        await file.writeFile(JSON.stringify(record) + "\n", "utf8");
        await file.sync();
      } finally { await file.close(); }
      await rename(temp, path);
    } catch(e) { await unlink(temp).catch(() => {}); throw e; }
    // Sync the directory on platforms that support it; atomic replacement remains the invariant.
    const dir = await open(this.directory, "r").catch(() => undefined);
    if (dir) try { await dir.sync().catch(() => {}); } finally { await dir.close(); }
  }
}
