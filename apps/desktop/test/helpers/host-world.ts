import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Call = { kind: "start" | "prompt" | "tool" | "answer"; text: string; session: string; pid: number };

/**
 * A home of its own with a stand-in for Claude Code in it. No other AI program can be found from there: neither the
 * PATH nor the login files of whoever runs the tests are read, so nothing real is ever started.
 */
export function hostWorld() {
  const root = mkdtempSync(path.join(os.tmpdir(), "drift-host-"));
  const home = path.join(root, "home");
  const bin = path.join(home, ".local", "bin");
  const project = path.join(root, "project");
  for (const d of [bin, project]) mkdirSync(d, { recursive: true });
  const script = (name: string, text: string): string => {
    const file = path.join(bin, name);
    writeFileSync(file, `#!/bin/sh\n${text}\n`);
    chmodSync(file, 0o755);
    return file;
  };
  const fixture = fileURLToPath(new URL("../fixtures/fake-claude.mjs", import.meta.url));
  script("claude", `exec '${process.execPath}' '${fixture}' "$@"`);
  symlinkSync(process.execPath, path.join(bin, "node"));
  // Not as a login shell: that would read the PATH of this computer.
  const shell = script("bash", 'a="$1"; case "$a" in -ilc) shift; set -- -ic "$@";; -il) shift; set -- -i "$@";; esac; exec /bin/bash "$@"');
  const env: Record<string, string> = {
    HOME: home, SHELL: shell, PATH: `${bin}:/usr/bin:/bin`, LANG: "en_US.UTF-8", TERM: "xterm-256color",
    ...(process.env.GIT_CONFIG_GLOBAL ? { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: "1" } : {}),
  };
  const log = path.join(home, "calls.log");
  const calls = (kind?: Call["kind"]): Call[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call) : []).filter((c) => !kind || c.kind === kind);
  return {
    root, home, project, env, calls,
    data: path.join(root, "data"),
    /** How often an AI was given these words. */
    given: (words: string): number => calls("prompt").filter((c) => c.text.includes(words)).length,
    /** Work that was asked to HOLD goes on. */
    go: () => writeFileSync(path.join(home, "go"), ""),
    remove(): void {
      for (const pid of new Set(calls().map((c) => c.pid))) try { process.kill(pid, "SIGKILL"); } catch { /* has ended */ }
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
export type HostWorld = ReturnType<typeof hostWorld>;
