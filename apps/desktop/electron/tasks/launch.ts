/**
 * How a task's session is started: the role, account, model, permission mode
 * and Drift's task tools, expressed as each CLI's own flags. Drift only uses
 * modes the CLI offers and never a bypass flag.
 */
import os from "node:os";
import path from "node:path";
import { LOGIN_OVERRIDES } from "../../src/shared/ai-accounts";
import { tomlString } from "../agent-cli";
import type { Connection } from "../../src/shared/connections";
import type { LaunchSpec } from "./engine";

export const TASK_MCP = "drift_tasks";

/** What the PTY launcher (claude-host.ts) needs, already resolved per CLI. */
export type TaskLaunch = {
  stripEnvKeys?: string[];
  mcpUrl: string;
  model?: string;
  args: string[];
  env: Record<string, string>;
  configDir?: string;
  /** Claude: extra permission rules for the session's settings file. */
  allow: string[];
  deny: string[];
  /** Codex: whatever it asks for may be asked in Drift. Not where its own reviewer answers: the hook would come first. */
  approvals?: boolean;
};

/** `Edit(//c/dir/**)`: Claude's absolute-path rule form; covers Write too. */
export function claudePathRule(tool: "Edit" | "Read", dir: string): string {
  const p = dir.replace(/\\/g, "/").replace(/\/+$/, "").replace(/^([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}`);
  return `${tool}(/${p}/**)`;
}

/** A connected service as the CLI sees it: Drift's local relay, which holds the key. */
export type LaunchService = { connection: Connection; url: string };

/** What Claude Code reads to talk to another Anthropic-compatible service. */
function claudeServiceEnv({ connection: c, url }: LaunchService, model: string): Record<string, string> {
  const small = c.smallModel || model;
  return {
    ANTHROPIC_BASE_URL: url,
    // The relay ignores it; the CLI only needs to find one, or it would offer a login.
    ANTHROPIC_AUTH_TOKEN: "drift-local",
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_MODEL: model,
    // Unset, these would name models the service does not have, or map to its dearest one.
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: small,
    CLAUDE_CODE_SUBAGENT_MODEL: small,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ...(c.effort ? { CLAUDE_CODE_EFFORT_LEVEL: c.effort } : {}),
    ...(c.contextTokens ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(Math.floor(c.contextTokens * 0.78)) } : {}),
  };
}

export function buildTaskLaunch(spec: LaunchSpec, mcpUrl: string, service?: LaunchService): TaskLaunch {
  const model = spec.profile.model || service?.connection.model;
  const home = spec.profile.configDir?.replace(/^~(?=[\\/]|$)/, os.homedir());
  const configDir = home && !path.isAbsolute(home) ? path.resolve(home) : home;
  const out: TaskLaunch = {
    mcpUrl,
    ...(model ? { model } : {}),
    args: [],
    env: { ...spec.env },
    ...(configDir ? { configDir } : {}),
    // --add-dir makes Claude ask "do you trust this directory?" in every new
    // session; rules for Drift's own evidence folder say the same without a stop.
    allow: [`mcp__${TASK_MCP}`, ...spec.addDirs.flatMap((d) => [claudePathRule("Read", d), claudePathRule("Edit", d)]), ...spec.readDirs.map((d) => claudePathRule("Read", d))],
    deny: [...(spec.readOnlyDir ? [spec.readOnlyDir] : []), ...spec.readDirs].map((d) => claudePathRule("Edit", d)),
  };
  if (configDir && !service && (spec.agent === "claude" || spec.agent === "codex")) {
    out.stripEnvKeys = [...LOGIN_OVERRIDES, spec.agent === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"];
    for (const key of Object.keys(out.env)) if (out.stripEnvKeys.includes(key.toUpperCase())) delete out.env[key];
  }
  if (spec.agent === "claude") {
    if (configDir && !service) Object.assign(out.env, { ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "", CLAUDE_CODE_OAUTH_TOKEN: "" });
    if (configDir) out.env.CLAUDE_CONFIG_DIR = configDir;
    if (service) Object.assign(out.env, claudeServiceEnv(service, model ?? ""));
    if (model) out.args.push("--model", model);
    const mode = { cli: "", ask: "default", edits: "acceptEdits", auto: "auto" }[spec.permission];
    if (mode) out.args.push("--permission-mode", mode);
    return out;
  }
  if (spec.agent === "codex") {
    if (configDir && !service) Object.assign(out.env, { OPENAI_API_KEY: "", CODEX_API_KEY: "" });
    if (configDir) out.env.CODEX_HOME = configDir;
    out.approvals = spec.permission !== "auto";
    out.args.push(
      "-c", `mcp_servers.${TASK_MCP}.url=${tomlString(mcpUrl)}`,
      // Drift's own bookkeeping tools; everything else keeps Codex's approval rules.
      "-c", `mcp_servers.${TASK_MCP}.default_tools_approval_mode="approve"`,
      // A tool may wait for the user; the default gives up after a minute.
      "-c", `mcp_servers.${TASK_MCP}.tool_timeout_sec=1800`
    );
    if (service) {
      out.args.push(
        "-c", `model_providers.drift={name=${tomlString(service.connection.label)},base_url=${tomlString(service.url)},wire_api="responses"}`,
        "-c", `model_provider="drift"`
      );
      const effort = service.connection.effort;
      if (effort) out.args.push("-c", `model_reasoning_effort="${effort === "max" ? "xhigh" : effort}"`);
    } else if (spec.profile.effort) out.args.push("-c", `model_reasoning_effort=${tomlString(spec.profile.effort)}`);
    if (model) out.args.push("-m", model);
    if (spec.permission === "ask") out.args.push("-s", "read-only", "-a", "on-request");
    if (spec.permission === "edits") out.args.push("-s", "workspace-write", "-a", "on-request");
    if (spec.permission === "auto") out.args.push("--approve-for-me");
    return out;
  }
  if (spec.agent === "cursor") {
    // Cursor has no "edits only" mode; it asks as usual then.
    if (model) out.args.push("--model", model);
    if (spec.permission === "auto") out.args.push("--auto-review");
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

/** Which question of its own Codex shows: its folder trust or its hook review before it starts, else a permission. */
export function codexAsks(chunk: string): "trust" | "hooks" | "prompt" {
  const last = [...chunk.matchAll(/\x1b\]7501;([^\x07\x1b]*state=blocked[^\x07\x1b]*)/g)].at(-1)?.[1] ?? "";
  return last.includes("id=startup/trust") ? "trust" : last.includes("id=startup/hooks") ? "hooks" : "prompt";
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

