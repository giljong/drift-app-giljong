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
import { createHash } from "node:crypto";
import { selectVerifyCommands } from "./verify-scope";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { localShellEnv } from "@drift/host-local";
import {
  buildVerifySummary,
  cleanVerifyText,
  verifyFailure,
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
import type { CheckOptions, CheckStep, LocalVerify } from "../src/shared/task-core";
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

/** Include change time for edits that restore the original modification time. */
async function fingerprint(root: string, files: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    files.map(async (f) => {
      try {
        const st = await stat(path.join(root, f));
        out[f] = `${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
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
      }).on("error", () => child.kill()).once("close", code => {
        if (code !== 0 && child.exitCode === null && !child.signalCode) child.kill();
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

// Keep a direct handle for explicit executables. If taskkill /T is denied,
// killing a shell wrapper alone cannot stop its children.
function launch(command: string, cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  const options = { cwd, windowsHide: true, detached: process.platform !== "win32", env };
  if (process.platform === "win32") {
    const match = /^(?:"([^"%!]+\.exe)"|([\w.:\\/-]+\.exe))((?: +[\w.:\\/=-]+)*)$/i.exec(command);
    if (match && path.isAbsolute(match[1] || match[2])) {
      return spawn(match[1] || match[2], match[3].split(/ +/).filter(Boolean), options);
    }
  }
  return spawn(command, { ...options, shell: true });
}

function runShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv
): Promise<VerifyCommandResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    let buf = "";
    let timedOut = false;
    let settled = false;
    let child: ChildProcess;
    try {
      child = launch(command, cwd, env);
    } catch (err) {
      resolve({
        command: cleanVerifyText(command),
        exitCode: null,
        durationMs: 0,
        output: cleanVerifyText(String(err)),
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
    const stop = () => {
      killTree(child);
      // Give the shell a moment, then make sure it is gone.
      setTimeout(() => {
        if (!settled && child.pid) {
          if (process.platform === "win32") killTree(child);
          else try { process.kill(-child.pid, "SIGKILL"); } catch { /* 종료됨 */ }
        }
      }, 2000).unref?.();
    };
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    const finish = (code: number | null, errMsg?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      let output = buf;
      if (timedOut) {
        output += `\n[verify] timed out after ${Math.round(timeoutMs / 1000)}s`;
      }
      if (errMsg) output += `\n[verify] ${errMsg}`;
      resolve({
        command: cleanVerifyText(command),
        exitCode: timedOut ? null : code,
        durationMs: Date.now() - started,
        output: capText(cleanVerifyText(output), MAX_OUTPUT_CHARS),
        ...(timedOut ? { timedOut: true } : {}),
      });
    };
    child.on("error", (err) => finish(null, err.message));
    child.on("close", (code) => finish(code));
  });
}

type Batch = LocalVerify & { results: VerifyCommandResult[]; steps: CheckStep[] };
type Job = {
  steps: CheckStep[];
  controller: AbortController;
  listeners: Set<() => void>;
  result: Promise<Batch>;
};

function snapshot(steps: CheckStep[]): CheckStep[] {
  return steps.map(s => ({ ...s }));
}

function stopped(steps: CheckStep[], reason = "검사 취소됨"): Batch {
  return {
    status: "error", summary: reason, cause: "unknown", results: [],
    steps: steps.map(s => s.status === "running" || s.status === "queued"
      ? { ...s, status: "skipped", finishedAt: Date.now(), reason } : { ...s }),
  };
}

function observe(job: Job, options: CheckOptions, shared: boolean): Promise<Batch> {
  const { signal, progress } = options;
  return new Promise(resolve => {
    const view = () => snapshot(job.steps).map(s => shared ? { ...s, reused: true, reason: s.reason ?? "동시 요청 공유" } : s);
    const notify = () => progress?.(view());
    const detach = () => {
      job.listeners.delete(notify);
      signal?.removeEventListener("abort", abort);
    };
    const abort = () => {
      detach();
      if (!job.listeners.size) job.controller.abort();
      const result = stopped(view());
      resolve(result);
      progress?.(snapshot(result.steps));
    };
    job.listeners.add(notify);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    else if (shared) notify();
    void job.result.then(result => {
      detach();
      resolve({ ...result, steps: shared ? view() : snapshot(result.steps) });
    });
  });
}

const relatedTest = (command: string) => command.startsWith("npm test -- ") || command.startsWith("npm run test:related -w @drift/desktop -- ");

async function runCommands(commands: string[], dir: string, job: Job, env: NodeJS.ProcessEnv, scoped: boolean): Promise<Batch> {
  const results: VerifyCommandResult[] = [];
  const { steps, controller: { signal } } = job;
  const notify = () => job.listeners.forEach(fn => fn());
  for (let i = 0; i < commands.length; i++) {
    const step = steps[i];
    if (signal.aborted) return stopped(steps);
    step.status = "running";
    step.startedAt = Date.now();
    notify();
    if (signal.aborted) return stopped(steps);
    const r = await runShellCommand(commands[i], dir, VERIFY_TIMEOUT_MS, signal, env);
    if (signal.aborted) return stopped(steps);
    step.finishedAt = Date.now();
    // A runner unable to locate related tests cannot certify a partial pass.
    if (scoped && !r.timedOut && relatedTest(commands[i]) && /^no test(?: files| suites|s)? found/im.test(r.output)) {
      step.status = "skipped";
      step.reason = "관련 테스트를 찾지 못해 전체 테스트 실행";
      commands.splice(i + 1, 0, "npm test");
      steps.splice(i + 1, 0, { command: "npm test", status: "queued", queuedAt: Date.now(), reused: false });
      notify();
      continue;
    }
    results.push(r);
    if (r.exitCode !== 0 || r.timedOut) {
      const { cause, reason } = verifyFailure(r);
      step.status = r.timedOut ? "timeout" : r.exitCode === null ? "error" : "failed";
      step.reason = reason;
      for (const later of steps.slice(i + 1)) {
        later.status = "skipped";
        later.finishedAt = Date.now();
        later.reason = "앞선 검사 실패";
      }
      notify();
      return { status: "failed", results, steps, cause, summary: buildVerifySummary(results), detail: extractErrorSummary(r.output) || reason };
    }
    step.status = "passed";
    notify();
  }
  const scope = scoped && steps.some(s => relatedTest(s.command) && s.status === "passed") ? "부분 검사 · " :
    scoped && commands.includes("npm test") ? "전체 테스트 · " : "";
  return { status: "passed", results, steps, summary: scope + buildVerifySummary(results) };
}

/** The project's checks for one folder, for callers in the main process. */
/** `fresh`: run them, whatever is known already. */
export type ProjectChecks = (cwd: string, o?: CheckOptions) => Promise<LocalVerify>;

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
    const paths = await git(["rev-parse", "--git-path", "index", "--git-path", "objects"]);
    const [index, objects] = paths.split(/\r?\n/).map(p => path.resolve(root, p));
    const env = { GIT_INDEX_FILE: path.join(tmp, "index"), GIT_OBJECT_DIRECTORY: path.join(tmp, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
    await mkdir(env.GIT_OBJECT_DIRECTORY);
    if (existsSync(index)) {
      // Git distrusts entries as young as its index. A copy that looks younger would hide an edit of the same second.
      const { mtimeMs } = await stat(index);
      await copyFile(index, env.GIT_INDEX_FILE);
      const second = Math.floor(mtimeMs / 1000);
      await utimes(env.GIT_INDEX_FILE, second, second);
    }
    // Capture the staged delta before flattening the temporary index. A clean
    // commit of the same content still has an empty delta on both sides.
    const staged = await git(["diff", "--cached", "--raw", "--no-abbrev", "--no-renames", "--no-ext-diff", "-z"], env);
    await git(["add", "-A", "."], env);
    if (/^160000 /m.test(await git(["ls-files", "-s"], env))) return null;
    const tree = await git(["write-tree"], env);
    // Git leaves these out, but the checks read them.
    const beside = await Promise.all([...new Set([root, dir])].map(async (d) => {
      const names = (await readdir(d)).filter(f =>
        /^(?:\.env|\.npmrc|\.yarnrc|\.pnp\.|tsconfig|jsconfig)|\.config\.|^(?:package.*\.json|.*lock(?:b|\.yaml|\.json)?)$/i.test(f)
      ).sort();
      names.push("node_modules/.package-lock.json", "node_modules/.modules.yaml", "node_modules/.yarn-state.yml");
      const hash = createHash("sha256");
      for (const name of names) {
        const file = path.join(d, name);
        try {
          const info = await lstat(file);
          if (!info.isFile() || info.size > 32 * 1024 * 1024) throw new Error("검사 입력을 확인할 수 없음");
          hash.update(JSON.stringify(name)).update(createHash("sha256").update(await readFile(file)).digest());
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
          hash.update("missing");
        }
      }
      const modules = await stat(path.join(d, "node_modules")).catch((err) => {
        if (err.code !== "ENOENT") throw err;
        return null;
      });
      return hash.update(String(modules?.mtimeMs)).digest("hex");
    }));
    return [tree, createHash("sha256").update(staged).digest("hex"), ...beside].join("\n");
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
      const base = { at: at0, trigger, cwd, steps: [], commands: [] as VerifyCommandResult[], changedFiles: [] as string[], summary: "", logTail: "" };
      if (!cwd || !existsSync(cwd)) {
        return { ...base, status: "error", message: "Folder not found" };
      }
      const root = (await resolveGitRoot(cwd)) || null;
      if (!root) {
        return { ...base, status: "skipped", reason: "not_repo" };
      }
      const at = Date.now();
      try {
        const stored =
          (await loadConfig()).projects[keyFor(root)] ?? {};
        if (trigger === "auto" && stored.autoRun === false) {
          return { ...base, at, status: "skipped", reason: "auto_off", root };
        }
        const listed = await dirtyFiles(root);
        const dirty = listed ?? [];
        // With a turn-start snapshot, only what this turn touched counts;
        // older uncommitted edits do not re-trigger verify on every turn.
        const allChanged =
          snapshot && snapshot.root === keyFor(root)
            ? changedSinceSnapshot(snapshot.files, await fingerprint(root, dirty))
            : dirty;
        const codeChanged = filterCodeFiles(allChanged);
        // Auto runs only when code files changed (skip pure Q&A / docs-only turns).
        if (trigger === "auto" && listed && codeChanged.length === 0 && !allChanged.some(f => /(^|\/)(\.env.*|\.npmrc|.*lock(?:b|\.json|\.yaml)?)$/i.test(f))) {
          return { ...base, at, status: "skipped", reason: "no_code_changes", root, changedFiles: allChanged };
        }
        const batch = await check(cwd, root, stored, { fresh: trigger === "manual", files: listed ? allChanged : undefined });
        if (batch.status === "skipped") {
          return {
            ...base,
            at,
            status: "skipped",
            reason: "no_commands",
            root,
            changedFiles: codeChanged.length ? codeChanged : allChanged,
          };
        }
        const { results, steps, cause, detail: errorSummary } = batch;
        const log = results
          .map((r) => `$ ${r.command}\n${r.output}`)
          .join("\n\n");
        const logTail = capText(log, MAX_LOG_TAIL_CHARS);
        return {
          status: batch.status,
          steps,
          cause,
          ...(batch.status === "error" ? { message: batch.summary } : {}),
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
          message: cleanVerifyText(String(err)),
        };
      }
    }
  );

  const active = new Map<string, Job>();
  const passed = new Map<string, { key: string; id: string; at: number; result: Batch }>();

  async function check(cwd: string, root: string | null, stored: StoredProjectConfig, options: CheckOptions): Promise<Batch> {
    const queuedAt = Date.now();
    const repo = keyFor(root || cwd);
    const configured = normalizeVerifyCommands(stored.commands);
    if (configured === null && options.configuredOnly) {
      return { status: "skipped", summary: "문서 변경, 지정 검사 없음", steps: [], results: [] };
    }
    const detected = configured === null ? await detectedCommandsFor(cwd, root) : null;
    const dir = detected?.dir ?? root ?? cwd;
    const original = configured ?? detected?.commands ?? [];
    if (!original.length) {
      options.progress?.([]);
      return { status: "skipped", summary: "", steps: [], results: [] };
    }
    const commands = detected && root && options.files?.length
      ? await selectVerifyCommands(original, (await readPackageJson(dir)).pkg, dir, root, options)
      : original;
    const queued = (plan: string[]): CheckStep[] => plan.map(command => ({
      command: cleanVerifyText(command), status: "queued", queuedAt, reused: false,
      ...(plan !== original && relatedTest(command) ? { reason: "부분 검사 · 변경 관련 테스트" } : command === "npm test" && detected ? { reason: "전체 테스트" } : {}),
    }));
    const steps = queued(commands);
    options.progress?.(snapshot(steps));
    const cancel = () => {
      const result = stopped(steps);
      options.progress?.(snapshot(result.steps));
      return result;
    };
    if (options.signal?.aborted) return cancel();
    const env = { ...localShellEnv(), CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" };
    const key = createHash("sha256").update(JSON.stringify([repo, keyFor(dir), stored, commands, env])).digest("hex");
    const identify = () => root ? contentId(root, dir).catch(() => null) : null;
    const id = await identify();
    if (options.signal?.aborted) return cancel();
    const token = key + id;
    const other = id && !options.fresh && active.get(token);
    if (other && !other.controller.signal.aborted) return observe(other, options, true);

    const waiting = queues.has(repo);
    const controller = new AbortController();
    const job: Job = { steps, controller, listeners: new Set(), result: enqueue(repo, async (): Promise<Batch> => {
      try {
        if (controller.signal.aborted) return stopped(steps);
        const before = waiting ? await identify() : id;
        if (controller.signal.aborted) return stopped(steps);
        const known = passed.get(repo);
        const stable = !!before && before === id;
        if (!options.fresh && stable && known?.key === key && known.id === before && Date.now() - known.at < REUSE_MS) {
          const now = Date.now();
          job.steps = known.result.steps.map(s => ({
            ...s, queuedAt, startedAt: now, finishedAt: now, reused: true, reason: "동일 조건 성공 결과 재사용",
          }));
          job.listeners.forEach(fn => fn());
          return { ...known.result, steps: job.steps };
        }
        passed.delete(repo);
        const plan = stable ? commands : original;
        if (plan !== commands) {
          job.steps = queued(plan);
          job.listeners.forEach(fn => fn());
        }
        const result = await runCommands([...plan], dir, job, env, plan !== original);
        if (result.status === "passed" && stable && !controller.signal.aborted && await identify() === before && !controller.signal.aborted) {
          if (passed.size >= 32) passed.delete(passed.keys().next().value!);
          passed.set(repo, { key, id: before, at: Date.now(), result });
        }
        return result;
      } catch (err) {
        const result = stopped(job.steps, cleanVerifyText(String(err)));
        job.steps = result.steps;
        job.listeners.forEach(fn => fn());
        return result;
      } finally {
        if (active.get(token) === job) active.delete(token);
      }
    }) };
    if (id && !options.fresh) active.set(token, job);
    return observe(job, options, false);
  }

  return {
    async runChecks(cwd, options = {}) {
      try {
        if (options.signal?.aborted) {
          options.progress?.([]);
          return { status: "error", cause: "unknown", summary: "검사 취소됨", steps: [] };
        }
        const root = (await resolveGitRoot(cwd)) || null;
        const stored = (await loadConfig()).projects[keyFor(root || cwd)] ?? {};
        const { results: _results, ...result } = await check(cwd, root, stored, options);
        return result;
      } catch (err) {
        return { status: "error", cause: "unknown", summary: cleanVerifyText(String(err)), steps: [] };
      }
    },
  };
}
