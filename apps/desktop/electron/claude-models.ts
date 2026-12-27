import { cliSpawnArgs } from "./agent-cli";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { localShellEnv } from "@drift/host-local";
import { detectClaudeCli } from "./claude-host";

/** One row of the CLI's `/model` list (stream-json `initialize` response). */
export type ClaudeCliModel = {
  /** Value passed to `/model` (alias like `opus` or a pinned id). */
  value: string;
  resolvedModel?: string;
  displayName: string;
  description?: string;
  supportedEffortLevels?: string[];
};

export type ClaudeModelCatalog = {
  models: ClaudeCliModel[];
  cliVersion?: string;
  fetchedAt: number;
};

/** Pick the model list out of the CLI's `initialize` control response. */
export function parseClaudeInitModels(
  line: unknown
): { models: ClaudeCliModel[]; cliVersion?: string } | null {
  if (!line || typeof line !== "object") return null;
  const msg = line as Record<string, unknown>;
  if (msg.type !== "control_response") return null;
  const outer = msg.response as Record<string, unknown> | undefined;
  const inner = outer?.response as Record<string, unknown> | undefined;
  if (!inner || !Array.isArray(inner.models)) return null;
  const models: ClaudeCliModel[] = [];
  for (const raw of inner.models) {
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Record<string, unknown>;
    if (typeof m.value !== "string" || !m.value.trim()) continue;
    const displayName =
      typeof m.displayName === "string" && m.displayName.trim()
        ? m.displayName.trim()
        : m.value;
    models.push({
      value: m.value.trim(),
      displayName,
      resolvedModel:
        typeof m.resolvedModel === "string" ? m.resolvedModel : undefined,
      description:
        typeof m.description === "string" ? m.description : undefined,
      supportedEffortLevels: Array.isArray(m.supportedEffortLevels)
        ? m.supportedEffortLevels.filter(
            (x): x is string => typeof x === "string"
          )
        : undefined,
    });
  }
  if (!models.length) return null;
  const cliVersion =
    typeof inner.claude_code_version === "string"
      ? inner.claude_code_version
      : undefined;
  return { models, cliVersion };
}

/**
 * Ask the local `claude` CLI which models it offers. Sends only the
 * `initialize` control request — no prompt, so no model call or tokens.
 * Hooks are off and no session is saved.
 */
export function queryClaudeCliModels(
  timeoutMs = 20_000
): Promise<{ models: ClaudeCliModel[]; cliVersion?: string } | null> {
  const cli = detectClaudeCli();
  if (!cli.ok) return Promise.resolve(null);
  const env = localShellEnv();

  return new Promise((resolve) => {
    let settled = false;
    let buf = "";
    const child = spawn(
      ...cliSpawnArgs(cli.path, [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        "--no-session-persistence",
        "--settings",
        JSON.stringify({ disableAllHooks: true }),
        "--tools",
        "",
      ]),
      { cwd: os.homedir(), env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true }
    );

    const finish = (
      result: { models: ClaudeCliModel[]; cliVersion?: string } | null
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        /* already gone */
      }
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);

    child.stdout?.on("data", (chunk: Buffer | string) => {
      buf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("{")) continue;
        try {
          const parsed = parseClaudeInitModels(JSON.parse(line));
          if (parsed) return finish(parsed);
        } catch {
          /* not JSON */
        }
      }
    });
    child.on("error", () => finish(null));
    child.on("close", () => finish(null));

    try {
      child.stdin?.write(
        JSON.stringify({
          type: "control_request",
          request_id: "drift-models",
          request: { subtype: "initialize" },
        }) + "\n"
      );
      child.stdin?.end();
    } catch {
      finish(null);
    }
  });
}

/** Re-ask the CLI at most this often (picks up `claude` updates). */
const REFRESH_MS = 30 * 60_000;

/**
 * Cached model list: memory → disk, refreshed in the background.
 * `get()` answers right away with what it has and refreshes when stale.
 */
export function createClaudeModelStore(
  cacheFile: () => string,
  /** Called when a refresh brings a model list different from the one served. */
  onChange?: (catalog: ClaudeModelCatalog) => void
) {
  let current: ClaudeModelCatalog | null = null;
  let inflight: Promise<ClaudeModelCatalog | null> | null = null;
  let lastAttempt = 0;

  function readDisk(): ClaudeModelCatalog | null {
    try {
      const raw = JSON.parse(readFileSync(cacheFile(), "utf8"));
      if (raw && Array.isArray(raw.models) && raw.models.length) {
        return raw as ClaudeModelCatalog;
      }
    } catch {
      /* no cache yet */
    }
    return null;
  }

  function refresh(): Promise<ClaudeModelCatalog | null> {
    if (inflight) return inflight;
    lastAttempt = Date.now();
    inflight = queryClaudeCliModels()
      .then((res) => {
        if (!res) return current;
        const changed =
          JSON.stringify(current?.models) !== JSON.stringify(res.models);
        current = { ...res, fetchedAt: Date.now() };
        if (changed) onChange?.(current);
        try {
          mkdirSync(path.dirname(cacheFile()), { recursive: true });
          writeFileSync(cacheFile(), JSON.stringify(current), "utf8");
        } catch {
          /* cache is optional */
        }
        return current;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  /** Current list; waits for the first CLI answer only when nothing is cached. */
  async function get(): Promise<ClaudeModelCatalog | null> {
    if (!current) current = readDisk();
    const stale = Date.now() - lastAttempt > REFRESH_MS;
    if (!current) return stale || inflight ? refresh() : null;
    if (stale) void refresh();
    return current;
  }

  return { get, refresh };
}
