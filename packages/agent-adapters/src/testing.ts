/**
 * Explicit deterministic fixture transport. Never selected by openManagedCodex.
 * The caller must label this mode in UI/demo and use only synthetic data.
 */
import { createHash } from "node:crypto";
import { StdioAppServer } from "./rpc.ts";
import { connectCodex } from "./codex.ts";
import type { AdapterOpenOptions } from "./types.ts";

export function openFixtureCodex(options: AdapterOpenOptions & {
  fixture: true; command: string; args: string[]; fixtureEnv?: Record<string,string>;
}) {
  if (options.fixture !== true) throw new Error("Fixture mode must be explicitly selected.");
  const binding = createHash("sha256").update(JSON.stringify([options.command, options.args, options.fixtureEnv ?? {}, "fixture"])).digest("hex");
  return connectCodex(options, "fixture", binding, () => new StdioAppServer(options.command, options.args, {
    cwd: options.workspaceRoot,
    env: {PATH: process.env.PATH ?? "/usr/bin:/bin", ...options.fixtureEnv},
    timeoutMs: options.requestTimeoutMs
  }), "fixture");
}
