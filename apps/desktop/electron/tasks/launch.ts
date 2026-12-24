/**
 * How a task's session is started: the role, account, model, permission mode
 * and Drift's task tools, expressed as each CLI's own flags. Drift only uses
 * modes the CLI offers and never a bypass flag.
 */
import os from "node:os";
import path from "node:path";
import { tomlString } from "../agent-cli";
import type { LaunchSpec } from "./engine";

export const TASK_MCP = "drift_tasks";

/** What the PTY launcher (claude-host.ts) needs, already resolved per CLI. */
export type TaskLaunch = {
  mcpUrl: string;
  model?: string;
  args: string[];
  env: Record<string, string>;
  configDir?: string;
  /** Claude: extra permission rules for the session's settings file. */
  allow: string[];
  deny: string[];
};

/** `Edit(//c/dir/**)`: Claude's absolute-path rule form; covers Write too. */
export function claudePathRule(tool: "Edit" | "Read", dir: string): string {
  const p = dir.replace(/\\/g, "/").replace(/\/+$/, "").replace(/^([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}`);
  return `${tool}(/${p}/**)`;
}

export function buildTaskLaunch(spec: LaunchSpec, mcpUrl: string): TaskLaunch {
  const model = spec.profile.model;
  const configDir = spec.profile.configDir?.replace(/^~(?=[\\/]|$)/, os.homedir()) || undefined;
  const out: TaskLaunch = {
    mcpUrl,
    ...(model ? { model } : {}),
    args: [],
    env: { ...spec.env },
    ...(configDir ? { configDir: path.resolve(configDir) } : {}),
    // --add-dir makes Claude ask "do you trust this directory?" in every new
    // session; rules for Drift's own evidence folder say the same without a stop.
    allow: [`mcp__${TASK_MCP}`, ...spec.addDirs.flatMap((d) => [claudePathRule("Read", d), claudePathRule("Edit", d)]), ...spec.readDirs.map((d) => claudePathRule("Read", d))],
    deny: [...(spec.readOnlyDir ? [spec.readOnlyDir] : []), ...spec.readDirs].map((d) => claudePathRule("Edit", d)),
  };
  if (spec.agent === "claude") {
    if (configDir) out.env.CLAUDE_CONFIG_DIR = configDir;
    if (model) out.args.push("--model", model);
    const mode = { cli: "", ask: "default", edits: "acceptEdits", auto: "auto" }[spec.permission];
    if (mode) out.args.push("--permission-mode", mode);
    return out;
  }
  if (spec.agent === "codex") {
    if (configDir) out.env.CODEX_HOME = configDir;
    out.args.push(
      "-c", `mcp_servers.${TASK_MCP}.url=${tomlString(mcpUrl)}`,
      // Drift's own bookkeeping tools; everything else keeps Codex's approval rules.
      "-c", `mcp_servers.${TASK_MCP}.default_tools_approval_mode="approve"`,
      // A tool may wait for the user; the default gives up after a minute.
      "-c", `mcp_servers.${TASK_MCP}.tool_timeout_sec=1800`
    );
    if (model) out.args.push("-m", model);
    if (spec.permission === "ask") out.args.push("-s", "read-only", "-a", "on-request");
    if (spec.permission === "edits") out.args.push("-s", "workspace-write", "-a", "on-request");
    if (spec.permission === "auto") out.args.push("--approve-for-me");
    return out;
  }
  if (model) out.args.push("-m", model);
  if (spec.permission === "edits") out.args.push("--approval-mode", "auto_edit");
  if (spec.permission === "ask") out.args.push("--approval-mode", "default");
  return out;
}

/** Gemini has no flag for MCP servers; it reads this extra settings file. */
export function geminiTaskSettings(mcpUrl: string): string {
  return JSON.stringify({ mcpServers: { [TASK_MCP]: { httpUrl: mcpUrl, trust: true } } });
}

/** Status Codex reports itself (OSC 7501), without needing trusted hooks. */
export function codexState(chunk: string): "working" | "attention" | "idle" | null {
  let last: string | null = null;
  for (const m of chunk.matchAll(/\x1b\]7501;([^\x07\x1b]*)(?:\x07|\x1b\\)/g)) {
    const state = m[1]!.match(/(?:^|[:;])state=(\w+)/)?.[1];
    if (state) last = state;
  }
  if (last === "working") return "working";
  if (last === "blocked") return "attention";
  if (last === "idle" || last === "done") return "idle";
  return null;
}

