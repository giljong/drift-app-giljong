/**
 * Runs what a task's project needs in the task's own folder: copies, the setup command,
 * the development server on the task's port, and the clean-up. Only commands the user
 * wrote in the settings run; nothing is taken from files of the repository.
 *
 * Every command leads a process group of its own, and the group is what gets ended:
 * a shell or npm may be gone while the server it started still holds the port.
 */
import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { cp, lstat, mkdir, readlink, realpath, rm, symlink } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { envVars, fillVars, normalizeEnvConfig, taskUrl, type EnvConfig, type TaskEnv } from "../../src/shared/task-env";
import { isSecretName, maskSecrets } from "../../src/shared/task-handoff";
import { parseListeners } from "./dev-servers";
import { leadsTo } from "./real-path";

export type EnvRunnerDeps = {
  /** localShellEnv of @drift/host-local: the PATH of the user's terminal. */
  shellEnv: () => Record<string, string | undefined>;
  get: (id: string) => TaskEnv | undefined;
  /** On every change of state: store it and refresh the window. */
  set: (id: string, env: TaskEnv) => void;
  dataDir: (id: string) => string;
  /** Ports other tasks have. */
  takenPorts: () => number[];
  /** What was set is on the disk when this returns. */
  saveNow?: () => void;
  now?: () => number;
  /** Milliseconds: `term` until a program that ignores SIGTERM is ended by force, `look` between two looks at a running server, `otherPort` until another port than $PORT counts. */
  waits?: Partial<Record<"term" | "look" | "otherPort", number>>;
};

type Done = { ok: true } | { error: string };
type Started = { ok: true; url: string } | { error: string };

const WIN = process.platform === "win32";
const COMMAND_MS = 10 * 60_000;
const OPEN_MS = 60_000;
const TERM_MS = 3000;
const KILL_MS = 2000;
/** How often a server that runs is asked whether it still answers. */
const LOOK_MS = 2000;
/** Another port than $PORT counts only after this long: an API often opens before the page does. */
const OTHER_PORT_MS = 2000;
const MAX_LOG = 64 * 1024;
const MAX_TAIL = 2000;
/** Below the ports systems hand out on their own, above the usual ones of dev servers. */
const PORT_FROM = 21_000;
const PORT_COUNT = 8000;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const within = (dir: string, file: string): boolean => {
  const r = path.relative(dir, file);
  return r === "" || (r !== ".." && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r));
};

/* ---------- output ---------- */

const ANSI_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]{0,4096}(?:\x07|\x1b\\)|[()#][0-9A-Za-z]|[=>78A-Z\\^_])/g;
const SECRET_VALUE = `(?!\\[hidden\\])("[^"\\n]*"|'[^'\\n]*'|[^\\s"']+)`;
const KEY_RE = new RegExp(`((?<![\\w-])[\\w-]*(?:key|auth)["']?=)${SECRET_VALUE}`, "gi");

/** Terminal output as plain text without what looks like a secret. */
export function cleanOutput(raw: string, secrets: Iterable<string> = []): string {
  let s = raw
    .replace(ANSI_RE, "")
    .split("\n")
    // A progress line rewrites itself: only its last state is worth keeping.
    .map((l) => { const line = l.replace(/\r+$/, ""); return line.slice(line.lastIndexOf("\r") + 1); })
    .join("\n")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
  for (const v of secrets) s = s.split(v).join("[hidden]");
  return maskSecrets(s, true)
    .replace(/(\bauthorization["']?[ \t]*[=:][ \t]*)[^\n]+/gi, "$1[hidden]")
    .replace(/(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s:/@]{0,200}:)(?!\d{2,5}[?#,;(])[^\s/@]+@/gi, "$1[hidden]@")
    .replace(KEY_RE, "$1[hidden]");
}

/** The latest output of one task. `from` of a command counts from the very beginning. */
class Log {
  private text = "";
  private dropped = 0;
  readonly secrets = new Set<string>();

  add(chunk: string): void {
    this.text += chunk;
    if (this.text.length <= MAX_LOG) return;
    let cut = this.text.length - MAX_LOG;
    // Whole lines only: the rest of a cut "TOKEN=…" could not be recognised any more.
    const line = this.text.indexOf("\n", cut - 1);
    if (line >= 0 && line < this.text.length - 1) cut = line + 1;
    this.text = this.text.slice(cut);
    this.dropped += cut;
  }

  /** A line that Drift itself writes. */
  note(line: string): void {
    this.add(`${this.text && !this.text.endsWith("\n") ? "\n" : ""}${line}\n`);
  }

  get end(): number {
    return this.dropped + this.text.length;
  }

  read(from = 0): string {
    return cleanOutput(this.text.slice(Math.max(0, from - this.dropped)), this.secrets);
  }

  tail(from: number): string {
    return this.read(from).trim().slice(-MAX_TAIL);
  }
}

/* ---------- processes ---------- */

/** Output of a system tool, also when it exits with an error (lsof does when it finds nothing); `whole`: then none, it may have been cut. */
const ask = (cmd: string, args: string[], whole = false): Promise<string> =>
  new Promise((resolve) => {
    // The start time is compared with a stored one: language and time zone must not change it.
    execFile(cmd, args, { timeout: 5000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } }, (err, out) => resolve(whole && err ? "" : String(out ?? "")));
  });

function signalGroup(pgid: number, signal: NodeJS.Signals | 0): boolean {
  // -1 and -0 would reach every process of the user, or Drift's own group.
  if (!Number.isInteger(pgid) || pgid <= 1) return false;
  try {
    process.kill(-pgid, signal);
    return true;
  } catch {
    // ESRCH: nobody left. EPERM: macOS says so when only zombies are.
    return false;
  }
}

async function endGroup(pgid: number, alive: () => boolean, term: number): Promise<void> {
  for (const [signal, ms] of [["SIGTERM", term], ["SIGKILL", KILL_MS]] as const) {
    if (!alive()) return;
    signalGroup(pgid, signal);
    for (const until = performance.now() + ms; alive() && performance.now() < until; ) await sleep(20);
  }
}

/** Who a pid is: its group and the moment it started. */
async function identify(pid: number): Promise<{ pgid: number; mark: string } | null> {
  if (WIN || !Number.isInteger(pid) || pid <= 1) return null;
  const m = /^\s*(\d+)\s+(\S.*?)\s*$/m.exec(await ask("ps", ["-o", "pgid=,lstart=", "-p", String(pid)]));
  return m ? { pgid: Number(m[1]), mark: m[2] } : null;
}

const groupMembers = async (pgid: number): Promise<number[]> =>
  (await ask("ps", ["-axo", "pid=,pgid="])).split("\n").map((l) => l.trim().split(/\s+/).map(Number)).filter(([, g]) => g === pgid).map(([p]) => p);

const groupListeners = async (pgid: number): Promise<Map<number, number[]>> =>
  WIN ? new Map() : parseListeners(await ask("lsof", ["-nP", "-a", "-g", String(pgid), "-iTCP", "-sTCP:LISTEN", "-Fpn"]));

/** In the environment of everything that one command starts, also of what leaves its group. */
const RUN_VAR = "DRIFT_RUN";
/** Whether a process comes from this run; null when the system does not show its environment. */
async function comesFrom(pid: number, run: string): Promise<boolean | null> {
  const line = await ask("ps", ["eww", "-o", "command=", "-p", String(pid)]);
  return line.includes(`${RUN_VAR}=${run}`) ? true : /\sPATH=/.test(line) ? false : null;
}
/** Everything alive that comes from this run, with its group. macOS hides the environment of its own shells. */
async function ofRun(run: string): Promise<Array<{ pid: number; pgid: number }> | null> {
  if (WIN || !run) return [];
  const all = (await ask("ps", ["axeww", "-o", "pid=,pgid=,command="], true)).split("\n");
  // Not even Drift itself is in it: it could not be asked.
  if (!all.some((l) => parseInt(l, 10) === process.pid)) return null;
  return all.filter((l) => l.includes(`${RUN_VAR}=${run}`)).map((l) => l.trim().split(/\s+/, 2).map(Number)).map(([pid, pgid]) => ({ pid: pid!, pgid: pgid! }));
}
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Programs that open a port for a container: theirs is not the task's group, nor its folder. */
const CARRIER_RE = /docker|vpnkit|orbstack|colima|lima|podman|rancher|gvproxy|containerd/i;

/** Another program got the port first: its page is not the task's. Unknown counts as the task's own. */
const bornAt = (mark: string | undefined): number => (mark ? Date.parse(`${mark} UTC`) : NaN);

async function isForeign(port: number, pgid: number, cwd: string, run: string): Promise<boolean> {
  if (WIN) return false;
  const pids = [...(parseListeners(await ask("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpn"]))).keys()];
  if (!pids.length) return false;
  const own = new Set(await groupMembers(pgid));
  const dir = await realpath(cwd).catch(() => cwd);
  for (const pid of pids) {
    if (own.has(pid)) return false;
    const ours = await comesFrom(pid, run);
    if (ours) return false;
    if (ours === false && !CARRIER_RE.test(await ask("ps", ["-o", "comm=", "-p", String(pid)]))) continue;
    // One that left the group (a build daemon's server) still works in the task's folder.
    const at = /^n(.+)$/m.exec(await ask("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]))?.[1];
    // One that was there before the task's own command is another program in the same folder.
    if (at && within(dir, at)) {
      const [it, own] = await Promise.all([identify(pid), identify(pgid)]);
      if (!(bornAt(it?.mark) < bornAt(own?.mark))) return false;
      continue;
    }
    if (CARRIER_RE.test(await ask("ps", ["-o", "comm=", "-p", String(pid)]))) return false;
  }
  return true;
}

/* ---------- ports ---------- */

const connects = (host: string, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = net.connect({ host, port });
    const end = (ok: boolean) => { s.destroy(); resolve(ok); };
    s.setTimeout(1000, () => end(false));
    s.once("connect", () => end(true));
    s.once("error", () => end(false));
  });

const opens = async (port: number): Promise<boolean> => (await Promise.all([connects("127.0.0.1", port), connects("::1", port)])).some(Boolean);

const binds = (host: string, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", (e: NodeJS.ErrnoException) => resolve(e.code === "EADDRNOTAVAIL" || e.code === "EAFNOSUPPORT"));
    s.listen({ host, port, exclusive: true }, () => s.close(() => resolve(true)));
  });

/** Asked both ways: next to a server on all addresses, binding the loopback one still works on macOS. */
const isFree = async (port: number): Promise<boolean> => !(await opens(port)) && (await binds("127.0.0.1", port)) && (await binds("::1", port));

/* ---------- copies ---------- */

/** Git's own data, by whatever name one gets there. */
const holdsGit = (root: string, file: string): boolean => path.relative(root, file).split(path.sep).some((x) => /^\.git$/i.test(x));

const statOf = (file: string) => lstat(file).catch(() => null);

/**
 * Brings one file or folder over; true when something new arrived. Existing files stay, and
 * links that leave the original folder are left out, so nothing from outside comes along.
 */
async function copyEntry(source: string, cwd: string, rel: string, check: () => void): Promise<boolean> {
  const src = path.join(source, rel);
  const dst = path.join(cwd, rel);
  if (!(await statOf(src)) || within(src, cwd)) return false;
  // A linked folder on the way may lead outside on either side.
  const from = await realpath(path.dirname(src));
  if (!within(source, from) || holdsGit(source, from)) return false;
  let parent = path.dirname(dst);
  while (!(await statOf(parent))) parent = path.dirname(parent);
  const into = await realpath(parent);
  if (!within(cwd, into) || holdsGit(cwd, into)) return false;

  let made = false;
  const wanted = async (from: string, to: string): Promise<boolean> => {
    check();
    if (/^\.git$/i.test(path.basename(from))) return false;
    const [a, b] = await Promise.all([statOf(from), statOf(to)]);
    if (!a || (b && !(a.isDirectory() && b.isDirectory()))) return false;
    if (a.isSymbolicLink()) {
      const link = await readlink(from);
      // Also of a dangling link: where it aims decides.
      const real = leadsTo(from);
      if (!real || !within(source, real) || holdsGit(source, real)) return false;
      await mkdir(path.dirname(to), { recursive: true });
      // An absolute link would lead back into the original folder.
      const aimed = path.isAbsolute(link) ? path.relative(path.dirname(from), real) || "." : link;
      // The same words may lead elsewhere from here: a folder on the way can be a link in the new folder.
      const there = leadsTo(aimed, path.dirname(to));
      if (!there || !within(cwd, there) || holdsGit(cwd, there)) return false;
      // A Windows junction is a directory link. Recreate it only at the
      // already validated destination inside the copy, never back to source.
      if (WIN && (await statOf(real))?.isDirectory()) await symlink(there, to, "junction");
      else await symlink(aimed, to);
      made = true;
      return false;
    }
    // Sockets and pipes cannot be copied.
    if (!a.isDirectory() && !a.isFile()) return false;
    if (!b) made = true;
    return true;
  };
  if (await wanted(src, dst)) {
    await mkdir(path.dirname(dst), { recursive: true });
    // FICLONE: on APFS (and btrfs, xfs) a copy costs no space until it is changed.
    await cp(src, dst, { recursive: true, force: false, errorOnExist: false, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE, filter: wanted });
  }
  return made;
}

/* ---------- runner ---------- */

type Run = {
  id: string;
  kind: "server" | "command";
  /** Its name in the environment (RUN_VAR). */
  mark: string;
  /** Ports it answers on. */
  ports: Set<number>;
  pid: number;
  child: ChildProcess;
  /** The shell ended; others of its group may still be there. */
  exited: boolean;
  /** Nobody of the group is left. Its number may belong to somebody else from here on. */
  over: boolean;
  code: number | null;
  exit: Promise<void>;
  closed: Promise<void>;
  from: number;
  /** Who is left after the shell ended. */
  rest?: number[];
};

/** `opened`: it answered at its address at least once. */
/** `ours`: whether what answers there is still this one. */
type Server = { opened?: boolean; ours?: () => Promise<boolean>; stop: boolean; stopped: Promise<void>; halt: () => void; ready: Promise<Started>; gone: Promise<void> };

type Slot = { log: Log; server?: Server; prep?: Promise<Done>; cancel: boolean; closing?: Promise<Done> };

export function createEnvRunner(deps: EnvRunnerDeps) {
  const now = deps.now ?? Date.now;
  const waits = { term: TERM_MS, look: LOOK_MS, otherPort: OTHER_PORT_MS, ...deps.waits };
  const slots = new Map<string, Slot>();
  const runs = new Set<Run>();
  /** Ports given out in this session, also before the caller has stored them. */
  const reserved = new Map<string, number>();
  let ports: Promise<unknown> = Promise.resolve();
  let disposed = false;

  const slotOf = (id: string): Slot => {
    let s = slots.get(id);
    if (!s) slots.set(id, (s = { log: new Log(), cancel: false }));
    return s;
  };

  function patch(id: string, part: Partial<TaskEnv>): void {
    const cur = deps.get(id);
    if (cur && !disposed) deps.set(id, { ...cur, ...part });
  }
  const patchServer = (id: string, part: Partial<NonNullable<TaskEnv["server"]>>): void =>
    patch(id, { server: { phase: "off", ...deps.get(id)?.server, ...part } });

  const serving = (id: string): boolean => [...runs].some((r) => r.id === id && r.kind === "server");

  function alive(run: Run): boolean {
    if (!run.over && run.exited && (WIN || !signalGroup(run.pid, 0))) run.over = true;
    return !run.over;
  }

  async function end(run: Run): Promise<void> {
    if (alive(run)) {
      if (WIN) {
        await ask("taskkill", ["/pid", String(run.pid), "/T", "/F"]);
        await Promise.race([run.exit, sleep(TERM_MS)]);
      } else {
        await endGroup(run.pid, () => alive(run), waits.term);
      }
    }
    // One that left the group and still holds the task's port: the next server could not start.
    for (const port of WIN ? [] : run.ports) {
      for (const pid of parseListeners(await ask("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpn"])).keys()) {
        if (!(await comesFrom(pid, run.mark))) continue;
        for (const [signal, ms] of [["SIGTERM", waits.term], ["SIGKILL", KILL_MS]] as const) {
          if (!isAlive(pid)) break;
          try { process.kill(pid, signal); } catch { break; }
          for (const until = performance.now() + ms; isAlive(pid) && performance.now() < until; ) await sleep(20);
        }
      }
    }
    // The last lines may still be on their way. A daemon that left the group can hold the pipe open.
    await Promise.race([run.closed, sleep(300)]);
    runs.delete(run);
  }

  async function run(id: string, kind: Run["kind"], text: string, cwd: string, cfg: EnvConfig | undefined, mark: string, over: () => boolean = () => false): Promise<Run> {
    const port = await ensurePort(id);
    const data = deps.dataDir(id);
    await mkdir(data, { recursive: true });
    if (!existsSync(cwd)) throw new Error("folder_missing");
    // The last look before anything of the user's is started.
    if (disposed || over()) throw new Error("stopped");
    const log = slotOf(id).log;
    const vars = envVars(id, { port }, cfg, { data });
    for (const [k, v] of Object.entries(vars)) if (v.length >= 6 && (isSecretName(k) || /key$/i.test(k))) log.secrets.add(v);
    const env: Record<string, string | undefined> = { ...deps.shellEnv() };
    // With CI set, dev servers and installers behave as on a build machine.
    delete env.CI;
    Object.assign(env, vars, { [RUN_VAR]: mark });
    const shell = !WIN && env.SHELL && path.isAbsolute(env.SHELL) && existsSync(env.SHELL) ? env.SHELL : true;
    log.note(`$ ${text}`);
    const from = log.end;
    // cmd.exe does not know $PORT.
    // A value put into the line there would be read as part of the command.
    const unsafe = WIN && Object.entries(vars).find(([k, v]) => /[&|<>^"%!\r\n]/.test(v) && fillVars(text, { [k]: "" }) !== text);
    if (unsafe) throw new Error(`windows_value|${unsafe[0]}`);
    const child = spawn(WIN ? fillVars(text, vars) : text, { cwd, env: env as NodeJS.ProcessEnv, shell, detached: !WIN, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    child.on("error", (err) => log.note(err.message));
    if (!child.pid) throw new Error("spawn_failed");
    for (const s of [child.stdout, child.stderr]) {
      s?.setEncoding("utf8");
      if (!s) continue;
      // Whole lines: the two streams would otherwise cut into each other, and a cut secret is not recognised.
      let part = "";
      s.on("data", (d: string) => {
        part += d;
        const at = part.length > MAX_LOG ? part.length : part.lastIndexOf("\n") + 1;
        if (at) log.add(part.slice(0, at));
        part = part.slice(at);
      });
      s.once("close", () => { if (part) log.note(part); });
      s.on("error", () => undefined);
    }
    const r: Run = {
      id, kind, mark, ports: new Set(kind === "server" ? [port] : []), pid: child.pid, child, exited: false, over: false, code: null, from,
      closed: new Promise((resolve) => child.once("close", () => resolve())),
      exit: new Promise((resolve) => child.once("exit", (code) => {
        r.exited = true;
        r.code = code;
        alive(r);
        resolve();
      })),
    };
    runs.add(r);
    return r;
  }

  /** A command that ends on its own. What it leaves running in its group is ended with it. */
  async function finish(r: Run, cancelled: () => boolean): Promise<string | null> {
    const until = now() + COMMAND_MS;
    let error: string | null = null;
    while (!r.exited && !error) {
      await Promise.race([r.exit, sleep(100)]);
      if (cancelled()) error = "stopped";
      else if (!r.exited && now() > until) error = "timeout";
    }
    await end(r);
    if (error === "timeout") slotOf(r.id).log.note(`[drift] stopped after ${COMMAND_MS / 60_000} minutes`);
    return error ?? (r.code === 0 ? null : "failed");
  }

  /* ----- port ----- */

  async function pickPort(id: string): Promise<number> {
    const own = deps.get(id)?.port;
    // Its own server is what holds the port.
    if (own && serving(id)) return own;
    const others = new Set([...reserved].filter(([k]) => k !== id).map(([, p]) => p));
    let port = own && !others.has(own) && (await isFree(own)) ? own : 0;
    const taken = new Set([...others, ...deps.takenPorts()]);
    // The same task tends to get the same port, also on another computer.
    let at = 0;
    for (const c of id) at = (at * 31 + c.charCodeAt(0)) % PORT_COUNT;
    for (let i = 0; !port && i < PORT_COUNT; i++) {
      const p = PORT_FROM + ((at + i) % PORT_COUNT);
      if (!taken.has(p) && (await isFree(p))) port = p;
    }
    if (!port) throw new Error("no_free_port");
    reserved.set(id, port);
    if (port !== own && !disposed) deps.set(id, { ...deps.get(id), port });
    return port;
  }

  /** One at a time: two tasks must not find the same free port. */
  function ensurePort(id: string): Promise<number> {
    const p = ports.then(() => pickPort(id));
    ports = p.catch(() => undefined);
    return p;
  }

  /* ----- setup ----- */

  async function doPrepare(id: string, slot: Slot, p: { cwd: string; source: string; cfg: EnvConfig }): Promise<Done> {
    const at = now();
    const fail = (error: string, from: number, code?: number | null): Done => {
      patch(id, { setup: { state: "failed", at, ms: now() - at, ...(code === undefined ? {} : { code }), error: error.slice(0, 200), tail: slot.log.tail(from) } });
      return { error };
    };
    const cancelled = (): boolean => slot.cancel || disposed;
    const check = (): void => { if (cancelled()) throw new Error("stopped"); };
    const start = slot.log.end;
    try {
      await ensurePort(id);
      if (p.cfg.copy) {
        const [source, cwd] = await Promise.all([realpath(p.source), realpath(p.cwd)]);
        const copied: string[] = [];
        try {
          for (const rel of source === cwd ? [] : p.cfg.copy) if (await copyEntry(source, cwd, rel, check)) copied.push(rel);
        } finally {
          patch(id, { copied });
        }
      }
      check();
      if (!p.cfg.setup) return { ok: true };
      const mark = randomUUID();
      // Written down before it starts: after a crash of the app this tells whose process it is.
      patch(id, { setup: { state: "running", at, run: mark } });
      deps.saveNow?.();
      const r = await run(id, "command", p.cfg.setup, p.cwd, p.cfg, mark, cancelled);
      patch(id, { setup: { state: "running", at, run: mark, pid: r.pid } });
      let over = false;
      void identify(r.pid).then((who) => { if (who && !over) patch(id, { setup: { state: "running", at, run: mark, pid: r.pid, startMark: who.mark } }); });
      const error = await finish(r, cancelled).finally(() => { over = true; });
      if (error) return fail(error === "stopped" ? error : `setup_${error}`, r.from, r.code);
      patch(id, { setup: { state: "done", at, ms: now() - at, code: r.code, tail: slot.log.tail(r.from) } });
      return { ok: true };
    } catch (err) {
      slot.log.note(errorText(err));
      return fail(errorText(err), start);
    }
  }

  /* ----- server ----- */

  async function waitOpen(s: Server, r: Run, port: number, cwd: string): Promise<{ port: number } | { error: string }> {
    const until = now() + OPEN_MS;
    let looked = performance.now();
    let otherSince = 0;
    let foreign = false;
    let asked = -Infinity;
    for (;;) {
      const open = await opens(port);
      if (s.stop) return { error: "stopped" };
      if (!alive(r) || (r.exited && r.code !== 0)) return { error: "server_exited" };
      if (open && performance.now() - asked > 500) {
        foreign = await isForeign(port, r.pid, cwd, r.mark);
        asked = performance.now();
        if (s.stop) return { error: "stopped" };
        if (!foreign) return { port };
      }
      if (performance.now() - looked > 500) {
        const found = [...new Set([...(await groupListeners(r.pid)).values()].flat())].sort((a, b) => a - b);
        const answers: number[] = [];
        for (const p of found) if (await opens(p)) answers.push(p);
        looked = performance.now();
        if (!answers.length) otherSince = 0;
        else if (!otherSince) otherSince = looked;
        else if (looked - otherSince >= waits.otherPort) {
          // Of several, the one it told the user about.
          const said = slotOf(r.id).log.read(r.from);
          return { port: answers.find((p) => new RegExp(`:${p}\\b`).test(said)) ?? answers[0] };
        }
      }
      if (now() > until) return { error: foreign ? "port_taken" : "port_timeout" };
      await Promise.race([sleep(100), s.stopped, ...(r.exited ? [] : [r.exit])]);
    }
  }

  /** The shell ended but its server goes on ("npm run dev &"): from now on that one is the server. */
  async function adopt(r: Run): Promise<void> {
    const [members, listeners] = await Promise.all([groupMembers(r.pid), groupListeners(r.pid)]);
    if (!members.length) return;
    r.rest = members;
    const pid = members.find((m) => listeners.has(m)) ?? members[0];
    patchServer(r.id, { pid, startMark: (await identify(pid))?.mark });
  }

  /** Returns when the server is gone or no longer answers without its shell. */
  async function watch(s: Server, r: Run, port: number, cwd: string): Promise<void> {
    const { url } = deps.get(r.id)?.server ?? {};
    // The shell or a watcher goes on while nobody answers any more: said, until it is back.
    for (let misses = 0, looks = 0; !s.stop && !r.exited; ) {
      await Promise.race([sleep(waits.look), r.exit, s.stopped]);
      if (s.stop || r.exited) break;
      const open = await opens(port);
      const back = open && misses > 0;
      misses = open ? 0 : misses + 1;
      if (s.stop || r.exited) break;
      const phase = deps.get(r.id)?.server?.phase;
      // Another program may have taken the port in between, without a moment in which nobody answered.
      if (open && phase === "on" && (back || ++looks % 4 === 0)) await s.ours?.();
      else if (misses === 2 && phase === "on") patchServer(r.id, { phase: "starting", url: undefined });
      else if (open && phase === "starting" && !(await isForeign(port, r.pid, cwd, r.mark)) && !s.stop && !r.exited) patchServer(r.id, { phase: "on", url });
    }
    if (!s.stop && alive(r)) await adopt(r);
    for (let misses = 0; !s.stop && alive(r) && misses < 3; ) {
      misses = (await opens(port)) ? 0 : misses + 1;
      await Promise.race([sleep(300), s.stopped]);
    }
  }

  /** One server from start to end. Everything about it happens in here, so starts and stops cannot cross. */
  async function live(id: string, s: Server, before: Promise<void> | undefined, p: { cwd: string; cfg: EnvConfig & { dev: string } }, answer: (r: Started) => void): Promise<Started> {
    let r: Run | undefined;
    const log = slotOf(id).log;
    const start = log.end;
    // Before anybody hears of the end, so that a new start is not given this one's answer.
    const leave = (): void => { const slot = slots.get(id); if (slot?.server === s) slot.server = undefined; };
    try {
      await before;
      if (s.stop) return { error: "stopped" };
      await recoverOne(id);
      await ensurePort(id);
      if (s.stop) return { error: "stopped" };
      const name = randomUUID();
      patch(id, { server: { phase: "starting", startedAt: now(), run: name } });
      deps.saveNow?.();
      r = await run(id, "server", p.cfg.dev, p.cwd, p.cfg, name, () => s.stop);
      patchServer(id, { pid: r.pid });
      const mark = (await identify(r.pid))?.mark;
      if (mark) patchServer(id, { startMark: mark });
      deps.saveNow?.();
      const port = deps.get(id)?.port ?? reserved.get(id)!;
      const opened = s.stop ? { error: "stopped" } : await waitOpen(s, r, port, p.cwd);
      if ("port" in opened) {
        const url = taskUrl(id, opened.port);
        r.ports.add(opened.port);
        patchServer(id, { phase: "on", url });
        s.opened = true;
        const [run, at] = [r, opened.port];
        s.ours = async () => {
          if (!(await isForeign(at, run.pid, p.cwd, run.mark)) || s.stop || run.exited) return true;
          if (deps.get(id)?.server?.phase === "on") patchServer(id, { phase: "starting", url: undefined });
          return false;
        };
        answer({ ok: true, url });
        await watch(s, r, opened.port, p.cwd);
      }
      const byItself = r.exited;
      await end(r);
      if (!s.stop && "error" in opened && opened.error === "port_timeout") log.note(`[drift] no port opened within ${OPEN_MS / 1000} seconds`);
      leave();
      patch(id, {
        server: {
          ...deps.get(id)?.server,
          phase: s.stop || ("port" in opened && r.code === 0) ? "stopped" : "failed",
          pid: undefined, startMark: undefined, run: undefined, url: undefined,
          code: byItself ? r.code : null,
          tail: log.tail(r.from),
          error: s.stop || ("port" in opened && r.code === 0) ? undefined : "error" in opened ? opened.error : "server_exited",
        },
      });
      return { error: s.stop || !("error" in opened) ? "stopped" : opened.error };
    } catch (err) {
      if (r) await end(r);
      if (!s.stop) log.note(errorText(err));
      leave();
      patchServer(id, { phase: s.stop ? "stopped" : "failed", error: s.stop ? undefined : errorText(err).slice(0, 200), pid: undefined, startMark: undefined, run: undefined, tail: log.tail(start) });
      return { error: s.stop ? "stopped" : errorText(err) };
    }
  }

  function startServer(id: string, p: { cwd: string; cfg: EnvConfig }): Promise<Started> {
    const slot = slotOf(id);
    if (disposed || slot.closing) return Promise.resolve({ error: "stopped" });
    const before = slot.server;
    const cfg = normalizeEnvConfig(p.cfg);
    // It answered once and does not any more: whoever asks for it wants one that does.
    const dead = Boolean(before?.opened && cfg?.dev && deps.get(id)?.server?.phase === "starting");
    if (before && !before.stop && !dead) return before.ours ? before.ours().then((yes) => (yes ? before.ready : startServer(id, p))) : before.ready;
    if (!cfg?.dev) return Promise.resolve({ error: "no_command" });
    if (dead) before!.halt();
    let halt = (): void => undefined;
    let answer: (r: Started) => void = () => undefined;
    const s: Server = {
      stop: false,
      stopped: new Promise((r) => (halt = r)),
      halt: () => { s.stop = true; halt(); },
      ready: new Promise((r) => (answer = r)),
      gone: Promise.resolve(),
    };
    slot.server = s;
    s.gone = live(id, s, before?.gone, { cwd: p.cwd, cfg: { ...cfg, dev: cfg.dev } }, answer).then((r) => {
      if (slot.server === s) slot.server = undefined;
      answer(r);
    });
    return s.ready;
  }

  async function stopServer(id: string): Promise<void> {
    const s = slots.get(id)?.server;
    if (!s) return recoverOne(id);
    s.halt();
    await s.gone;
  }

  /** What a crash of the app left behind. Without the same start time the pid is somebody else's by now. */
  const recovering = new Map<string, Promise<void>>();
  /** Shared: whoever starts or stops something waits for the one look at what was left. */
  function recoverOne(id: string): Promise<void> {
    let p = recovering.get(id);
    if (!p) recovering.set(id, (p = doRecover(id).finally(() => recovering.delete(id))));
    return p;
  }
  /** False: this computer did not say what runs on it, so nothing is known, and it is looked at again next time. */
  async function endLeft(id: string, x: { pid?: number; startMark?: string; run?: string }): Promise<boolean> {
    const [who, me, marked] = await Promise.all([x.pid ? identify(x.pid) : null, identify(process.pid), ofRun(x.run ?? "")]);
    const sure = WIN || Boolean(me && marked);
    if (!sure) slotOf(id).log.note("[drift] could not look for processes of the last session; they may still run");
    if (!sure && !me) return false;
    const groups = new Set((marked ?? []).map((m) => m.pgid));
    if (who && x.startMark && who.mark === x.startMark && (!x.run || (await comesFrom(x.pid!, x.run)) !== false)) groups.add(who.pgid);
    for (const g of groups) if (g !== me?.pgid) await endGroup(g, () => signalGroup(g, 0), waits.term);
    // Only its number is known, and that may be anybody's by now.
    if (who && !x.startMark && !groups.has(who.pgid) && who.pgid === x.pid) slotOf(id).log.note(`[drift] a process of the last session may still run (pid ${x.pid}); it was not ended`);
    return sure;
  }
  async function doRecover(id: string): Promise<void> {
    const env = deps.get(id);
    if (!env) return;
    const over = { pid: undefined, startMark: undefined, run: undefined };
    if ((env.setup?.state === "running" || env.setup?.run) && !slots.get(id)?.prep) {
      const sure = await endLeft(id, env.setup);
      patch(id, { setup: { ...env.setup, state: "failed", code: null, error: "stopped", ...(sure ? over : {}) } });
    }
    if (env.cleaning && !slots.get(id)?.closing && (await endLeft(id, env.cleaning))) patch(id, { cleaning: undefined });
    const sv = env.server;
    if (!sv || (sv.phase !== "on" && sv.phase !== "starting" && !sv.run) || serving(id)) return;
    const sure = await endLeft(id, sv);
    // Somebody else's by now.
    if (deps.get(id)?.server?.pid !== sv.pid) return;
    patchServer(id, { phase: sv.phase === "failed" ? "failed" : "stopped", ...(sure ? over : {}), url: undefined });
  }

  /* ----- clean-up ----- */

  async function removeData(id: string, cwd: string): Promise<Done> {
    const dir = deps.dataDir(id);
    // Only what dataDir names, and never a folder that holds more than this task's data.
    const holds = [os.homedir(), cwd, process.cwd()].some((d) => within(path.resolve(dir), path.resolve(d)));
    // Nor through a link: what it leads to belongs to somebody else.
    const linked = (await Promise.all([path.dirname(dir), path.dirname(path.dirname(dir))].map(statOf))).some((st) => st?.isSymbolicLink());
    if (!id || !path.isAbsolute(dir) || holds || linked) return { error: "data_dir_refused" };
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    return { ok: true };
  }

  async function doCleanup(id: string, slot: Slot, p: { cwd: string; cfg: EnvConfig | undefined }): Promise<Done> {
    slot.cancel = true;
    try {
      await Promise.all([stopServer(id), slot.prep]);
      const cfg = normalizeEnvConfig(p.cfg);
      if (cfg?.cleanup && existsSync(p.cwd)) {
        const [mark, at] = [randomUUID(), now()];
        patch(id, { cleaning: { at, run: mark } });
        deps.saveNow?.();
        const r = await run(id, "command", cfg.cleanup, p.cwd, cfg, mark);
        patch(id, { cleaning: { pid: r.pid, at, run: mark } });
        void identify(r.pid).then((who) => { if (who && deps.get(id)?.cleaning?.run === mark) patch(id, { cleaning: { pid: r.pid, at, run: mark, startMark: who.mark } }); });
        const error = await finish(r, () => disposed);
        patch(id, { cleaning: undefined });
        // The data stays, so that the command can be tried again.
        if (error) return { error: error === "stopped" ? error : `cleanup_${error}` };
      }
      const removed = await removeData(id, p.cwd);
      if ("ok" in removed) {
        slots.delete(id);
        reserved.delete(id);
      }
      return removed;
    } catch (err) {
      slot.log.note(errorText(err));
      return { error: errorText(err) };
    } finally {
      slot.cancel = false;
      slot.closing = undefined;
    }
  }

  return {
    ensurePort,

    /** Copies, then the setup command. While it runs, a second call gets the same answer. */
    prepare(id: string, p: { cwd: string; source: string; cfg: EnvConfig | undefined }): Promise<Done> {
      const slot = slotOf(id);
      if (disposed || slot.closing) return Promise.resolve({ error: "stopped" });
      if (slot.prep) return slot.prep;
      const cfg = normalizeEnvConfig(p.cfg);
      if (!cfg) return Promise.resolve({ ok: true });
      slot.prep = (recovering.get(id) ?? Promise.resolve()).then(() => doPrepare(id, slot, { ...p, cfg })).finally(() => (slot.prep = undefined));
      return slot.prep;
    },

    startServer,
    stopServer,

    /** The task ended: neither its server nor its setup command goes on. */
    async stop(id: string): Promise<void> {
      const slot = slots.get(id);
      if (!slot || slot.closing) return stopServer(id);
      const { prep } = slot;
      if (prep) slot.cancel = true;
      await Promise.all([stopServer(id), prep]);
      if (prep && !slot.closing) slot.cancel = false;
    },

    log: (id: string): string => slots.get(id)?.log.read() ?? "",

    /** Server off, the user's command, then the task's data folder. The work folder is the caller's. */
    cleanup(id: string, p: { cwd: string; cfg: EnvConfig | undefined }): Promise<Done> {
      const slot = slotOf(id);
      if (disposed) return Promise.resolve({ error: "stopped" });
      return (slot.closing ??= doCleanup(id, slot, p));
    },

    async recover(ids: string[]): Promise<void> {
      await Promise.all(ids.filter((id) => !slots.get(id)?.server).map(recoverOne));
    },

    pids: (id: string): number[] => [...runs].filter((r) => r.id === id && alive(r)).flatMap((r) => (r.exited && r.rest ? r.rest : [r.pid])),

    /** The app quits: nothing can be awaited any more, so this blocks until all are gone. */
    dispose(): void {
      if (disposed) return;
      const left = [...runs].filter(alive);
      for (const [id, slot] of slots) {
        slot.server?.halt();
        const env = deps.get(id);
        if (slot.server && env?.server) patchServer(id, { phase: "stopped", pid: undefined, startMark: undefined, run: undefined, url: undefined });
        if (env?.setup?.state === "running") patch(id, { setup: { ...env.setup, state: "failed", code: null, error: "stopped" } });
      }
      disposed = true;
      if (WIN) {
        for (const r of left) spawnSync("taskkill", ["/pid", String(r.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      } else {
        // Nobody collects ended children while this blocks, and Linux counts those as alive.
        const living = (): Run[] => {
          const some = left.filter((r) => signalGroup(r.pid, 0));
          if (process.platform !== "linux" || !some.length) return some;
          const rows = String(spawnSync("ps", ["-axo", "pgid=,stat="], { encoding: "utf8" }).stdout ?? "").split("\n").map((l) => l.trim().split(/\s+/));
          return some.filter((r) => rows.some(([g, stat]) => Number(g) === r.pid && !stat?.startsWith("Z")));
        };
        for (const r of left) signalGroup(r.pid, "SIGTERM");
        for (const until = performance.now() + TERM_MS; living().length && performance.now() < until; ) spawnSync("sleep", ["0.05"]);
        for (const r of living()) signalGroup(r.pid, "SIGKILL");
        // One that left the group and still answers at the task's port.
        for (const r of left) for (const port of r.ports) {
          const out = String(spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpn"], { encoding: "utf8", timeout: 3000 }).stdout ?? "");
          for (const pid of parseListeners(out).keys()) {
            const line = String(spawnSync("ps", ["eww", "-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 3000 }).stdout ?? "");
            if (!line.includes(`${RUN_VAR}=${r.mark}`)) continue;
            try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
          }
        }
      }
      for (const r of left) r.over = true;
    },
  };
}
