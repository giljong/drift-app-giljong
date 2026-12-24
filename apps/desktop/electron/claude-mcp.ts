import { cliSpawnArgs } from "./agent-cli";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { localShellEnv } from "@drift/host-local";
import { detectClaudeCli } from "./claude-host";

/**
 * Read-only view of the MCP servers Claude Code would load in a folder.
 * Config comes straight from ~/.claude.json + <cwd>/.mcp.json (fast);
 * live health comes from `claude mcp list` (slow, ~5–10s).
 * Env values are never sent to the renderer — only their keys.
 */

export type McpScope = "local" | "project" | "user" | "drift";

export type McpServerConfig = {
  name: string;
  scope: McpScope;
  type: string;
  /** Command line (stdio) or URL (http/sse). */
  target: string;
  envKeys: string[];
  /** Project-scope server the user turned off / never approved. */
  disabled?: boolean;
};

export type McpHealthState = "connected" | "auth" | "failed" | "unknown";

export type McpServerHealth = {
  name: string;
  target: string;
  state: McpHealthState;
  detail?: string;
};

type RawServer = {
  type?: string;
  command?: string;
  args?: unknown[];
  url?: string;
  env?: Record<string, unknown>;
};

function asServers(v: unknown): Record<string, RawServer> {
  return v && typeof v === "object" ? (v as Record<string, RawServer>) : {};
}

function describe(name: string, scope: McpScope, raw: RawServer): McpServerConfig {
  const type = raw.type || (raw.url ? "http" : "stdio");
  const target = raw.url
    ? String(raw.url)
    : [raw.command, ...(Array.isArray(raw.args) ? raw.args : [])]
        .filter((x) => x != null && x !== "")
        .map(String)
        .join(" ");
  return {
    name,
    scope,
    type,
    target,
    envKeys: raw.env && typeof raw.env === "object" ? Object.keys(raw.env) : [],
  };
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return null;
  }
}

function findProjectEntry(
  projects: Record<string, unknown>,
  cwd: string
): Record<string, unknown> | null {
  const norm = (p: string) => path.resolve(p).replace(/\\/g, "/").replace(/\/+$/, "");
  const want = norm(cwd);
  for (const [key, val] of Object.entries(projects)) {
    if (norm(key) === want && val && typeof val === "object") {
      return val as Record<string, unknown>;
    }
  }
  return null;
}

export async function listMcpConfig(
  cwd: string | null
): Promise<{ servers: McpServerConfig[] }> {
  const servers: McpServerConfig[] = [];
  const home = await readJson(path.join(os.homedir(), ".claude.json"));

  const proj =
    cwd && home?.projects && typeof home.projects === "object"
      ? findProjectEntry(home.projects as Record<string, unknown>, cwd)
      : null;

  if (proj) {
    for (const [name, raw] of Object.entries(asServers(proj.mcpServers))) {
      servers.push(describe(name, "local", raw));
    }
  }

  if (cwd) {
    const mcpJson = await readJson(path.join(cwd, ".mcp.json"));
    const disabled = new Set(
      Array.isArray(proj?.disabledMcpjsonServers)
        ? (proj!.disabledMcpjsonServers as string[])
        : []
    );
    for (const [name, raw] of Object.entries(asServers(mcpJson?.mcpServers))) {
      const s = describe(name, "project", raw);
      if (disabled.has(name)) s.disabled = true;
      servers.push(s);
    }
  }

  for (const [name, raw] of Object.entries(asServers(home?.mcpServers))) {
    servers.push(describe(name, "user", raw));
  }

  // Injected per Claude card by Drift (claude-host writeMcpConfig).
  servers.push({
    name: "drift",
    scope: "drift",
    type: "stdio",
    target: "Drift (built-in)",
    envKeys: [],
  });

  return { servers };
}

const LINE_RE = /^(.+?): (.*) - ([✔✓!✘✗⚠])\s*(.*)$/u;

export function parseMcpList(stdout: string): McpServerHealth[] {
  const out: McpServerHealth[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = LINE_RE.exec(line.trim());
    if (!m) continue;
    const [, name, target, sym, rest] = m;
    const state: McpHealthState =
      sym === "✔" || sym === "✓"
        ? "connected"
        : sym === "!" || sym === "⚠"
          ? "auth"
          : "failed";
    out.push({ name, target, state, detail: rest.trim() || undefined });
  }
  return out;
}

const inflight: Map<string, Promise<McpHealthResult>> = new Map();

export type McpHealthResult =
  | { ok: true; servers: McpServerHealth[] }
  | { ok: false; error: string };

/** Runs `claude mcp list` in cwd. Concurrent calls for the same cwd share one run. */
export function checkMcpHealth(cwd: string | null): Promise<McpHealthResult> {
  const dir = cwd || os.homedir();
  const hit = inflight.get(dir);
  if (hit) return hit;
  const p = runMcpList(dir).finally(() => inflight.delete(dir));
  inflight.set(dir, p);
  return p;
}

function runMcpList(cwd: string): Promise<McpHealthResult> {
  const cli = detectClaudeCli();
  if (!cli.ok) return Promise.resolve({ ok: false, error: "claude_not_found" });
  const env = { ...localShellEnv(), ...process.env };
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let done = false;
    const finish = (r: McpHealthResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const child = spawn(...cliSpawnArgs(cli.path, ["mcp", "list"]), {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      child.kill();
      finish({ ok: false, error: "timeout" });
    }, 45_000);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err) => finish({ ok: false, error: err.message }));
    child.on("close", (code) => {
      const servers = parseMcpList(stdout);
      if (code !== 0 && !servers.length) {
        finish({ ok: false, error: (stderr || stdout).trim() || `exit ${code}` });
        return;
      }
      finish({ ok: true, servers });
    });
  });
}
