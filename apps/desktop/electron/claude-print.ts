import { cliSpawnArgs } from "./agent-cli";
import { spawn } from "node:child_process";
import os from "node:os";
import { localShellEnv } from "@drift/host-local";
import { detectClaudeCli } from "./claude-host";

export type ClaudePrintResult =
  | { ok: true; text: string }
  | { ok: false; error: string };

/**
 * One-shot Claude Code CLI call (`claude -p`) for ask-style work like
 * journal/meeting summaries.
 */
export async function runClaudePrint(opts: {
  prompt: string;
  cwd?: string;
  /** Soft timeout; default 3 minutes. */
  timeoutMs?: number;
  /** Allow only read tools (Read, Grep, Glob) so Claude can look at the folder's code without changing it. No session is saved. */
  readOnlyTools?: boolean;
  /** Explicit tool allow-list (e.g. ["Read","Grep","Bash(git log:*)"]); wins over readOnlyTools. */
  allowedTools?: string[];
}): Promise<ClaudePrintResult> {
  const cli = detectClaudeCli();
  if (!cli.ok) {
    return { ok: false, error: "claude_not_found" };
  }

  const prompt = opts.prompt.trim();
  if (!prompt) return { ok: false, error: "no_content" };

  const cwd = opts.cwd || os.homedir();
  const allowed = (opts.allowedTools ?? []).map((x) => x.trim()).filter(Boolean);
  const timeoutMs = opts.timeoutMs ?? 180_000;
  // Dock-launched Electron has a thin PATH; match Terminal so `claude`
  // finds node + auth helpers the same way interactive sessions do.
  const env = { ...localShellEnv(), ...process.env };

  return new Promise((resolve) => {
    const child = spawn(
      ...cliSpawnArgs(cli.path, [
        "-p",
        "--output-format",
        "text",
        // Disable tools + auto-deny prompts so -p cannot hang waiting for TTY.
        "--tools",
        allowed.length
          ? [...new Set(allowed.map((x) => x.replace(/\(.*$/, "")))].join(",")
          : opts.readOnlyTools ? "Read,Grep,Glob" : "",
        // With dontAsk, only pre-approved tools may run; mirror the allow-list.
        ...(allowed.length ? ["--allowedTools", allowed.join(",")] : []),
        ...(allowed.length || opts.readOnlyTools ? ["--no-session-persistence"] : []),
        "--permission-mode",
        "dontAsk",
        "--permission-prompts",
        "none",
      ]),
      {
        cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      }
    );

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (result: ClaudePrintResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      finish({ ok: false, error: "timeout" });
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });
    child.on("error", (err) => {
      finish({ ok: false, error: err.message || "spawn_failed" });
    });
    child.on("close", (code) => {
      const text = stdout.trim();
      if (text) {
        finish({ ok: true, text });
        return;
      }
      const detail = stderr.trim() || `exit ${code ?? "?"}`;
      finish({ ok: false, error: detail.slice(0, 500) || "empty" });
    });

    try {
      child.stdin?.write(prompt, "utf8");
      child.stdin?.end();
    } catch (err) {
      finish({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
