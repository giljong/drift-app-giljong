/**
 * Local verify gate runner: runs configured (or package.json-auto-detected)
 * checks in the card's project with zero LLM tokens and returns a compact
 * result the renderer shows as a header badge / log modal.
 *
 * Config lives in userData/verify-config.json keyed by git root:
 *   { version: 1, projects: { [root]: { commands?: string[], autoRun?: boolean, autoRetry?: boolean } } }
 * `commands` omitted/null = auto-detect. Configured commands run from the git
 * root (the config is per repo); auto-detected ones run in the folder whose
 * package.json they came from. `autoRun` (verify when a turn ends) is ON unless
 * set to false. `autoRetry` is OFF by default and the
 * runner never loops: it only reports the result; the renderer caps any
 * manual/auto send-back at 1.
 */
import type { IpcMain } from "electron";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { localShellEnv } from "@drift/host-local";
import {
  buildVerifySummary,
  changedSinceSnapshot,
  detectVerifyCommands,
  extractErrorSummary,
  filterCodeFiles,
  normalizeVerifyCommands,
  type VerifyCommandResult,
  type VerifyConfigView,
  type VerifyRunResult,
  type VerifyTrigger,
} from "../src/shared/verify-core";
import type { LocalVerify } from "../src/shared/task-core";
import { resolveGitRoot } from "./claude-projects";
import { parsePorcelain } from "./git-changes";

type VerifyRunnerDeps = { dataDir: () => string };

type StoredProjectConfig = {
  commands?: string[] | null;
  autoRun?: boolean;
  autoRetry?: boolean;
};
type StoredFile = { version: 1; projects: Record<string, StoredProjectConfig> };

const MAX_OUTPUT_CHARS = 160_000;
const MAX_LOG_TAIL_CHARS = 60_000;
const VERIFY_TIMEOUT_MS = 240_000;
/** Fingerprinting stops here; larger dirty sets fall back to "all dirty files". */
const MAX_SNAPSHOT_FILES = 5_000;

function capText(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = 4_000;
  const tail = Math.max(0, max - head - 40);
  return `${text.slice(0, head)}\n… (중간 생략: 전체 ${text.length.toLocaleString()}자) …\n${text.slice(-tail)}`;
}

function keyFor(dir: string): string {
  const resolved = path.resolve(dir);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

async function readPackageJson(dir: string): Promise<{ pkg: unknown; exists: boolean }> {
  const file = path.join(dir, "package.json");
  if (!existsSync(file)) return { pkg: null, exists: false };
  try {
    return { pkg: JSON.parse(await readFile(file, "utf8")), exists: true };
  } catch {
    return { pkg: null, exists: false };
  }
}

/**
 * Package.json commands for a card's cwd (falls back to the repo root), with
 * the folder they must run in: npm resolves scripts from the cwd's package.json.
 */
async function detectedCommandsFor(
  cwd: string,
  root: string | null
): Promise<{ commands: string[]; dir: string }> {
  const local = await readPackageJson(cwd);
  const localCmds = local.exists ? detectVerifyCommands(local.pkg) : [];
  if (localCmds.length) return { commands: localCmds, dir: cwd };
  if (root && keyFor(root) !== keyFor(cwd)) {
    const atRoot = await readPackageJson(root);
    if (atRoot.exists) return { commands: detectVerifyCommands(atRoot.pkg), dir: root };
  }
  return { commands: localCmds, dir: cwd };
}

/** Dirty paths (untracked files listed one by one, not as `dir/`). */
function dirtyFiles(root: string): Promise<string[] | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", root, "status", "--porcelain=v1", "-z", "-uall"],
      { windowsHide: true, maxBuffer: 32 * 1024 * 1024 },
      (err, out) => {
        if (err) return resolve(null);
        const files = new Set<string>();
        for (const r of parsePorcelain(String(out ?? ""))) {
          files.add(r.path);
          if (r.oldPath) files.add(r.oldPath);
        }
        resolve([...files].sort());
      }
    );
  });
}

/** path → "mtime:size" ("gone" when deleted) for the dirty files. */
async function fingerprint(root: string, files: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    files.map(async (f) => {
      try {
        const st = await stat(path.join(root, f));
        out[f] = `${st.mtimeMs}:${st.size}`;
      } catch {
        out[f] = "gone";
      }
    })
  );
  return out;
}

function killTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } catch {
      /* ignore */
    }
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
  }
}

function runShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number
): Promise<VerifyCommandResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    let buf = "";
    let timedOut = false;
    let settled = false;
    const env = {
      // An app opened from Finder has a bare PATH; checks need the one the user's terminal has.
      ...localShellEnv(),
      CI: "1",
      FORCE_COLOR: "0",
      NO_COLOR: "1",
    };
    let child: ChildProcess;
    try {
      child = spawn(command, {
        cwd,
        shell: true,
        windowsHide: true,
        detached: process.platform !== "win32",
        env,
      });
    } catch (err) {
      resolve({
        command,
        exitCode: null,
        durationMs: 0,
        output: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    const append = (chunk: Buffer | string) => {
      buf += String(chunk);
      // Keep memory bounded while the command runs; keep the tail (errors at the end).
      if (buf.length > MAX_OUTPUT_CHARS * 2) buf = buf.slice(-MAX_OUTPUT_CHARS);
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      // Give the shell a moment, then make sure it is gone.
      setTimeout(() => {
        if (!settled) killTree(child);
      }, 2000).unref?.();
    }, timeoutMs);
    const finish = (code: number | null, errMsg?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let output = buf;
      if (timedOut) {
        output += `\n[verify] timed out after ${Math.round(timeoutMs / 1000)}s`;
      }
      if (errMsg) output += `\n[verify] ${errMsg}`;
      resolve({
        command,
        exitCode: timedOut ? null : code,
        durationMs: Date.now() - started,
        output: capText(output, MAX_OUTPUT_CHARS),
        ...(timedOut ? { timedOut: true } : {}),
      });
    };
    child.on("error", (err) => finish(null, err.message));
    child.on("close", (code) => finish(code));
  });
}

/** Run in order, stop at the first failure. */
async function runCommands(
  commands: string[],
  dir: string
): Promise<{ results: VerifyCommandResult[]; failed?: VerifyCommandResult }> {
  const results: VerifyCommandResult[] = [];
  for (const command of commands) {
    const r = await runShellCommand(command, dir, VERIFY_TIMEOUT_MS);
    results.push(r);
    if (r.exitCode !== 0 || r.timedOut) return { results, failed: r };
  }
  return { results };
}

/** The project's checks for one folder, for callers in the main process. */
/** `fresh`: run them, whatever is known already. */
export type ProjectChecks = (cwd: string, o?: { fresh?: boolean }) => Promise<LocalVerify>;

/** How long a passed run speaks for the same files: what lies outside of them changes, too. */
const REUSE_MS = 30 * 60_000;

/**
 * Name of everything git would commit of a folder right now, the same before and after a commit. Built in an index
 * and an object store of its own: nothing is written into the repository. Null: it cannot be told (no git, or
 * repositories within it, whose files are not part of it).
 */
export async function contentId(root: string, dir = root): Promise<string | null> {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "drift-tree-"));
  const git = (args: string[], env: NodeJS.ProcessEnv = {}): Promise<string> =>
    new Promise((resolve, reject) => execFile("git", ["-C", root, ...args], { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 20_000, env: { ...process.env, ...env } }, (err, out) => (err ? reject(err) : resolve(String(out).trim()))));
  try {
    const at = async (what: string): Promise<string> => path.resolve(root, await git(["rev-parse", "--git-path", what]));
    const [index, objects] = [await at("index"), await at("objects")];
    const env = { GIT_INDEX_FILE: path.join(tmp, "index"), GIT_OBJECT_DIRECTORY: path.join(tmp, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
    await mkdir(env.GIT_OBJECT_DIRECTORY);
    if (existsSync(index)) {
      // Git distrusts entries as young as its index. A copy that looks younger would hide an edit of the same second.
      const { mtimeMs } = await stat(index);
      await copyFile(index, env.GIT_INDEX_FILE);
      const second = Math.floor(mtimeMs / 1000);
      await utimes(env.GIT_INDEX_FILE, second, second);
    }
    await git(["add", "-A", "."], env);
    if (/^160000 /m.test(await git(["ls-files", "-s"], env))) return null;
    const tree = await git(["write-tree"], env);
    // Git leaves these out, but the checks read them.
    const beside = await Promise.all([...new Set([root, dir])].map(async (d) => {
      const names = [...(await readdir(d)).filter((f) => f.startsWith(".env")).sort(), "node_modules/.package-lock.json", "node_modules/.modules.yaml", "node_modules/.yarn-state.yml"];
      return JSON.stringify(await fingerprint(d, names), names);
    }));
    return [tree, ...beside].join("\n");
  } catch {
    return null;
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function registerVerifyIpc(ipc: IpcMain, deps: VerifyRunnerDeps): { runChecks: ProjectChecks } {
  const configFile = () => path.join(deps.dataDir(), "verify-config.json");
  const queues = new Map<string, Promise<unknown>>();

  async function loadConfig(): Promise<StoredFile> {
    try {
      const raw = JSON.parse(await readFile(configFile(), "utf8")) as unknown;
      if (raw && typeof raw === "object") {
        const projects = (raw as { projects?: unknown }).projects;
        if (projects && typeof projects === "object") {
          return { version: 1, projects: projects as Record<string, StoredProjectConfig> };
        }
      }
    } catch {
      /* first run */
    }
    return { version: 1, projects: {} };
  }

  async function saveConfig(file: StoredFile): Promise<void> {
    const target = configFile();
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  }

  async function configView(cwd: string): Promise<VerifyConfigView> {
    const root = (await resolveGitRoot(cwd)) || null;
    const key = keyFor(root || cwd);
    const stored = (await loadConfig()).projects[key] ?? {};
    const detected = (await detectedCommandsFor(cwd, root)).commands;
    const configured = Array.isArray(stored.commands)
      ? normalizeVerifyCommands(stored.commands)
      : null;
    const effective = configured !== null ? configured : detected;
    const source = configured !== null ? (configured.length ? "config" : "none") : detected.length ? "auto" : "none";
    return {
      cwd,
      root,
      detected,
      configured,
      effective,
      source,
      autoRun: stored.autoRun !== false,
      autoRetry: stored.autoRetry === true,
    };
  }

  ipc.handle(
    "verify:get-config",
    async (_e, payload: { cwd?: string }): Promise<VerifyConfigView | { error: string }> => {
      const cwd = typeof payload?.cwd === "string" ? payload.cwd.trim() : "";
      if (!cwd || !existsSync(cwd)) return { error: "not_found" };
      return configView(cwd);
    }
  );

  ipc.handle(
    "verify:set-config",
    async (
      _e,
      payload: {
        cwd?: string;
        commands?: string[] | null;
        autoRun?: boolean;
        autoRetry?: boolean;
      }
    ): Promise<VerifyConfigView | { error: string }> => {
      const cwd = typeof payload?.cwd === "string" ? payload.cwd.trim() : "";
      if (!cwd || !existsSync(cwd)) return { error: "not_found" };
      const root = (await resolveGitRoot(cwd)) || null;
      const key = keyFor(root || cwd);
      const file = await loadConfig();
      const next: StoredProjectConfig = { ...(file.projects[key] ?? {}) };
      if (payload && "commands" in payload) {
        const normalized = normalizeVerifyCommands(payload.commands);
        if (normalized === null) delete next.commands;
        else next.commands = normalized;
      }
      if (payload && typeof payload.autoRun === "boolean") {
        next.autoRun = payload.autoRun;
      }
      if (payload && typeof payload.autoRetry === "boolean") {
        next.autoRetry = payload.autoRetry;
      }
      file.projects[key] = next;
      await saveConfig(file);
      return configView(cwd);
    }
  );

  const enqueue = <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const prev = queues.get(key) ?? Promise.resolve();
    const run = prev.then(() => fn());
    const tail = run.then(
      () => undefined,
      () => undefined
    );
    queues.set(key, tail);
    void tail.then(() => {
      if (queues.get(key) === tail) queues.delete(key);
    });
    return run;
  };

  /** cardId → dirty-file fingerprints taken when that card's turn started. */
  const turnSnapshots = new Map<string, { root: string; files: Record<string, string> }>();

  ipc.handle(
    "verify:turn-start",
    async (_e, payload: { cardId?: string; cwd?: string }): Promise<{ ok: true } | { error: string }> => {
      const cardId = typeof payload?.cardId === "string" ? payload.cardId : "";
      const cwd = typeof payload?.cwd === "string" ? payload.cwd.trim() : "";
      if (!cardId) return { error: "missing" };
      turnSnapshots.delete(cardId);
      if (!cwd || !existsSync(cwd)) return { error: "not_found" };
      const root = (await resolveGitRoot(cwd)) || null;
      if (!root) return { error: "not_repo" };
      const files = await dirtyFiles(root);
      if (!files || files.length > MAX_SNAPSHOT_FILES) return { error: "too_many" };
      turnSnapshots.set(cardId, { root: keyFor(root), files: await fingerprint(root, files) });
      return { ok: true };
    }
  );

  ipc.handle(
    "verify:run",
    async (
      _e,
      payload: { cardId?: string; cwd?: string; trigger?: VerifyTrigger }
    ): Promise<VerifyRunResult> => {
      const cwd = typeof payload?.cwd === "string" ? payload.cwd.trim() : "";
      const cardId = typeof payload?.cardId === "string" ? payload.cardId : "";
      const trigger: VerifyTrigger = payload?.trigger === "manual" ? "manual" : "auto";
      // A turn snapshot is consumed by the run that ends that turn.
      const snapshot = cardId ? turnSnapshots.get(cardId) : undefined;
      if (cardId && trigger === "auto") turnSnapshots.delete(cardId);
      const at0 = Date.now();
      const base = { at: at0, trigger, cwd, commands: [] as VerifyCommandResult[], changedFiles: [] as string[], summary: "", logTail: "" };
      if (!cwd || !existsSync(cwd)) {
        return { ...base, status: "error", message: "Folder not found" };
      }
      const root = (await resolveGitRoot(cwd)) || null;
      if (!root) {
        return { ...base, status: "skipped", reason: "not_repo" };
      }
      return enqueue(keyFor(root), async (): Promise<VerifyRunResult> => {
        const at = Date.now();
        try {
          const stored =
            (await loadConfig()).projects[keyFor(root)] ?? {};
          if (trigger === "auto" && stored.autoRun === false) {
            return { ...base, at, status: "skipped", reason: "auto_off", root };
          }
          const dirty = (await dirtyFiles(root)) ?? [];
          // With a turn-start snapshot, only what this turn touched counts;
          // older uncommitted edits do not re-trigger verify on every turn.
          const allChanged =
            snapshot && snapshot.root === keyFor(root)
              ? changedSinceSnapshot(snapshot.files, await fingerprint(root, dirty))
              : dirty;
          const codeChanged = filterCodeFiles(allChanged);
          // Auto runs only when code files changed (skip pure Q&A / docs-only turns).
          if (trigger === "auto" && codeChanged.length === 0) {
            return { ...base, at, status: "skipped", reason: "no_code_changes", root, changedFiles: allChanged };
          }
          const detected = await detectedCommandsFor(cwd, root);
          const configured = Array.isArray(stored.commands)
            ? normalizeVerifyCommands(stored.commands)
            : null;
          const commands = configured !== null ? configured : detected.commands;
          const runDir = configured !== null ? root : detected.dir;
          if (!commands.length) {
            return {
              ...base,
              at,
              status: "skipped",
              reason: "no_commands",
              root,
              changedFiles: codeChanged.length ? codeChanged : allChanged,
            };
          }
          const { results, failed } = await runCommands(commands, runDir);
          const log = results
            .map((r) => `$ ${r.command}\n${r.output}`)
            .join("\n\n");
          const logTail = capText(log, MAX_LOG_TAIL_CHARS);
          const errorSummary = failed ? extractErrorSummary(failed.output) : "";
          return {
            status: failed ? "failed" : "passed",
            at: Date.now(),
            trigger,
            cwd,
            root,
            commands: results,
            changedFiles: codeChanged.length ? codeChanged : allChanged,
            summary: buildVerifySummary(results),
            ...(errorSummary ? { errorSummary } : {}),
            logTail,
          };
        } catch (err) {
          return {
            ...base,
            at: Date.now(),
            status: "error",
            root,
            message: err instanceof Error ? err.message : String(err),
          };
        }
      });
    }
  );

  /** Checks that passed: folder and commands → the files they passed on. */
  const passed = new Map<string, { id: string; at: number; result: LocalVerify }>();

  return {
    // Same commands, config and per-repo queue as the card's verify gate.
    async runChecks(cwd, o = {}) {
      const root = (await resolveGitRoot(cwd)) || null;
      const view = await configView(cwd);
      if (!view.effective.length) return { status: "skipped", summary: "" };
      const dir = view.configured !== null ? (root ?? cwd) : (await detectedCommandsFor(cwd, root)).dir;
      return enqueue(keyFor(root || cwd), async () => {
        try {
          const key = JSON.stringify([keyFor(dir), view.effective]);
          const id = root ? await contentId(root, dir) : null;
          const known = passed.get(key);
          if (!o.fresh && id && known?.id === id && Date.now() - known.at < REUSE_MS) return { ...known.result };
          const { results, failed } = await runCommands(view.effective, dir);
          const result: LocalVerify = {
            status: failed ? "failed" : "passed",
            summary: buildVerifySummary(results),
            ...(failed ? { detail: extractErrorSummary(failed.output) } : {}),
          };
          // Files that were changed meanwhile were not all checked. A failure is always looked at again.
          if (!failed && id && (await contentId(root!, dir)) === id) passed.set(key, { id, at: Date.now(), result });
          else passed.delete(key);
          return result;
        } catch (err) {
          return { status: "error", summary: err instanceof Error ? err.message : String(err) };
        }
      });
    },
  };
}
