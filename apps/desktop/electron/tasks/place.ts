/**
 * Where an ACP agent runs: on this computer, in a container, or on another computer over SSH.
 *
 * A container sees the task's own folder. Over SSH the agent works in a copy, and git carries the
 * files both ways: what is checked, reviewed and shown stays the folder on this computer.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SavedSession } from "@drift/core";
import { buildSshArgs, sshBinary } from "@drift/host-ssh";
import type { AgentProfile } from "../../src/shared/task-core";
import { maskSecrets } from "../../src/shared/task-handoff";
import { cliSpawnArgs, findProgram } from "../agent-cli";

/** `opencode acp`, or a program with "quoted words". */
export function splitCommand(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(/(?:[^\s"']+|"([^"]*)"|'([^']*)')+/g)) out.push(m[0].replace(/"([^"]*)"|'([^']*)'/g, (_a, d?: string, q?: string) => d ?? q ?? ""));
  return out;
}

export const commandOf = (p: Pick<AgentProfile, "agent" | "command">): string[] => splitCommand(p.command || (p.agent === "opencode" ? "opencode acp" : ""));

export const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

type Program = { file: string; args: string[]; spawnCwd: string; env: Record<string, string> };

/** Null: the program is not on this computer. */
export function localProgram(p: Pick<AgentProfile, "agent" | "command">, own: string | null, cwd: string, env: Record<string, string>): Program | null {
  const [name, ...args] = commandOf(p);
  if (!name) return null;
  const found = p.agent === "opencode" && name === "opencode" && own ? own : findProgram(name, env);
  if (!found) return null;
  const [file, all] = cliSpawnArgs(found, args);
  return { file, args: all, spawnCwd: cwd, env };
}

// ── container ───────────────────────────────────────────────────────────

const HOME_IN = "/drift-home";

/**
 * Only the folders of the task are visible in there. The agent's own settings, login and
 * conversations are kept in `home`, apart from those of this computer.
 */
export function dockerArgs(p: { image: string; command: string[]; name: string; cwd: string; readOnly?: boolean; write: string[]; read: string[]; home: string; vars: Record<string, string>; platform?: NodeJS.Platform }): string[] {
  const platform = p.platform ?? process.platform;
  const mount = (dir: string, ro = false, at = dir): string[] => ["--mount", `type=bind,"source=${dir}","target=${at}"${ro ? ",readonly" : ""}`];
  return [
    "run", "--rm", "-i", "--init", "--name", p.name,
    ...(platform === "linux" ? ["--network", "host", "--user", `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`] : []),
    ...mount(p.cwd, p.readOnly),
    ...p.write.flatMap((d) => mount(d)),
    ...p.read.flatMap((d) => mount(d, true)),
    ...mount(p.home, false, HOME_IN),
    "-e", `HOME=${HOME_IN}`,
    ...Object.entries(p.vars).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
    "-w", p.cwd, p.image, ...p.command,
  ];
}

/** Drift's local server as seen from inside. */
export const dockerHost = (platform: NodeJS.Platform = process.platform): string => (platform === "linux" ? "127.0.0.1" : "host.docker.internal");

/** A task's server runs on this computer; in there `localhost` is the container. */
export function seenFromBox(url: string, platform: NodeJS.Platform = process.platform): string {
  const u = new URL(url);
  if (dockerHost(platform) !== "127.0.0.1") u.hostname = dockerHost(platform);
  return u.href;
}

/** The folder that holds a worktree's git data, when it is not inside the folder itself. */
export async function gitDirOf(cwd: string): Promise<string | null> {
  const out = (await run("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"])).out.trim();
  return out && path.relative(cwd, out).startsWith("..") ? out : null;
}

// ── another computer ────────────────────────────────────────────────────

type Done = { ok: boolean; out: string; err: string; code?: number };

function run(file: string, args: string[], opts: { env?: NodeJS.ProcessEnv; ms?: number; input?: string } = {}): Promise<Done> {
  return new Promise((resolve) => {
    const child = execFile(file, args, { timeout: opts.ms ?? 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: opts.env ?? process.env }, (err, out, stderr) =>
      resolve({ ok: !err, ...(typeof err?.code === "number" ? { code: err.code } : {}), out: String(out), err: String(stderr).trim() || (err ? err.message : "") })
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(opts.input ?? "");
  });
}

/** Login without questions, on a connection of its own: ending it ends the agent. */
function sshOptions(s: SavedSession): { options: string[]; target: string } {
  const args = buildSshArgs(s, { tty: false, batch: true });
  // The first value of an option wins, so these stand before the shared-connection ones.
  return { options: ["-T", "-o", "ControlMaster=no", "-o", "ControlPath=none", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4", ...args.slice(0, -1)], target: args.at(-1)! };
}

const REMOTE_BASE = ".drift/work";
/** A path for the other computer's shell: `~` still means its home folder. */
const remotePath = (dir: string): string => (/^~(\/|$)/.test(dir) ? dir.slice(2) || "." : dir);
export const remoteDir = (base: string | undefined, name: string): string => path.posix.join(remotePath(base || REMOTE_BASE), name.replace(/[^\w.-]+/g, "-"));

/** The program over there, started by the login shell so that it is found where the user's own terminal finds it. */
export function sshProgram(s: SavedSession, p: { cwd: string; command: string[]; vars: Record<string, string>; port: number; remotePort: number }, env: Record<string, string>): Program {
  const { options, target } = sshOptions(s);
  const line = ["exec", "env", ...Object.entries(p.vars).map(([k, v]) => quote(`${k}=${v}`)), ...p.command.map(quote)].join(" ");
  return {
    file: sshBinary(),
    args: ["-o", "ExitOnForwardFailure=yes", "-R", `127.0.0.1:${p.remotePort}:127.0.0.1:${p.port}`, ...options, target, `cd ${quote(p.cwd)} && exec "\${SHELL:-/bin/sh}" -lic ${quote(line)}`],
    spawnCwd: os.homedir(),
    env,
  };
}

export type PlaceError = "no_git" | "unreachable" | "both_changed" | "no_remote_git" | "busy" | "failed";
/**
 * `tree`: the files over there when they were last read; "" when nothing there is the agent's.
 * `raw`: a folder of Drift's where the files never arrived in full.
 */
type Synced = { ok: true; cwd: string; tree: string; raw?: true } | { error: PlaceError; text: string };

/** On the other side. IN: what was sent. DONE: what its folder was last made equal to. TURN: that is under way. OUT: what is there now. */
const IN = "refs/drift/in";
const DONE = "refs/drift/done";
const TURN = "refs/drift/turn";
const OUT = "refs/drift/out";
/** Marks a folder as one that Drift made and may remove. */
const MARK = ".git/drift-work";
const WHO = { GIT_AUTHOR_NAME: "Drift", GIT_AUTHOR_EMAIL: "drift@localhost", GIT_COMMITTER_NAME: "Drift", GIT_COMMITTER_EMAIL: "drift@localhost" };
const WHO_SH = Object.entries(WHO).map(([k, v]) => `${k}=${v}`).join(" ");
const REF = "git rev-parse -q --verify";

/** The other side's files as a commit upon DONE. Its own index and branch stay as the agent left them. */
const COLLECT = `git update-ref -d ${OUT}; i=.git/drift-index; cp -p .git/index $i 2>/dev/null; GIT_INDEX_FILE=$i git add -A && t=$(GIT_INDEX_FILE=$i git write-tree) && p=$(${REF} ${DONE}) && c=$(${WHO_SH} git commit-tree $t -p $p -m drift) && git update-ref ${OUT} $c`;
/** Copies of earlier versions have no DONE: their branch starts at what the folder was made equal to. */
const OLDER = `if ! ${REF} ${DONE} >/dev/null && ${REF} refs/heads/drift >/dev/null; then o=$(git rev-list --max-parents=0 refs/heads/drift | tail -1); [ "$(git show -s --format=%cn $o)" = Drift ] || { echo "The state of the copy is not known." >&2; exit 6; }; git update-ref ${DONE} $o || exit 6; fi`;

export function createSshPlace(p: { session: SavedSession; dir: string; local: string; ssh?: string }) {
  const { options, target } = sshOptions(p.session);
  const ssh = p.ssh ?? sshBinary();
  const gitSsh = [ssh, ...options].map((x) => (process.platform === "win32" ? `"${x.replace(/\\/g, "/")}"` : quote(x))).join(" ");
  const at = p.dir.startsWith("/") ? p.dir : `./${p.dir}`;
  const url = `${target}:${p.dir}`;
  // One per copy: the same folder name on two computers, behind two ports or below two folders, are two copies.
  const mine = `refs/drift/${path.posix.basename(p.dir)}-${createHash("sha256").update(JSON.stringify([options, url])).digest("hex").slice(0, 12)}`;

  const say = (script: string, ms?: number): Promise<Done> => run(ssh, [...options, target, `sh -c ${quote(script)}`], { ms });
  const git = (args: string[], index?: string): Promise<Done> =>
    // No hooks of the user's repository: these are Drift's own copies, not their commits.
    run("git", ["-C", p.local, "-c", `core.hooksPath=${os.devNull}`, "-c", "push.recurseSubmodules=no", "-c", "gc.auto=0", ...args], {
      ms: 10 * 60_000,
      env: { ...process.env, ...WHO, GIT_SSH_COMMAND: gitSsh, GIT_SSH_VARIANT: "ssh", GIT_TERMINAL_PROMPT: "0", ...(index ? { GIT_INDEX_FILE: index } : {}) },
    });
  const bad = (error: PlaceError, r: Done): Synced => ({ error, text: maskSecrets(r.err).slice(-600) });
  const id = async (ref: string): Promise<string> => (await git(["rev-parse", "--verify", "--quiet", ref])).out.trim();

  /** The files here, ignored ones left out, without touching the user's index. */
  async function withTree<T>(fn: (tree: string, index: string) => Promise<T>): Promise<T | { error: PlaceError; text: string }> {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "drift-place-"));
    try {
      const index = path.join(tmp, "index");
      const own = (await git(["rev-parse", "--path-format=absolute", "--git-path", "index"])).out.trim();
      if (!own) return { error: "no_git", text: "" };
      // With its time: git looks into a file changed in the same second as the index only when it can see that.
      await copyFile(own, index).then(async () => { const at = await stat(own); await utimes(index, at.atime, at.mtime); }).catch(() => undefined);
      const added = await git(["add", "-A"], index);
      const tree = (await git(["write-tree"], index)).out.trim();
      if (!added.ok || !tree) return { error: "no_git", text: added.err.slice(-600) };
      return await fn(tree, index);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  const setRef = async (ref: string, to: string): Promise<Done> => git(["update-ref", ref, to]);

  const commit = async (tree: string): Promise<string> => (await git(["commit-tree", tree, "-m", "drift"])).out.trim();

  /**
   * Brings back what the agent changed. Changes made here meanwhile are kept; the same lines changed on both sides stop it.
   * What the folder over there was given is asked there, never guessed: files that did not arrive are not files the agent deleted.
   */
  async function pull(): Promise<Synced> {
    const there = await say(`[ -d ${quote(at)} ] || { echo gone; exit 0; }; cd ${quote(at)} || exit 4; [ -f ${MARK} ] || { echo gone; exit 0; }; pwd -P; ${OLDER}; if ${REF} ${TURN} >/dev/null || ! ${REF} ${DONE} >/dev/null; then echo raw; exit 0; fi; { ${COLLECT}; } || exit 8; git rev-parse ${DONE}`, 5 * 60_000);
    if (!there.ok) return bad(there.code === 255 || there.code === undefined ? "unreachable" : "failed", there);
    const said = there.out.trim().split("\n");
    const last = said.at(-1)!;
    if (last === "gone") return { ok: true, cwd: "", tree: "" };
    const cwd = said.at(-2)!;
    if (last === "raw") return { ok: true, cwd, tree: "", raw: true };
    const got = await git(["fetch", "--no-tags", "--quiet", "--no-write-fetch-head", url, `+${OUT}:${mine}-out`]);
    if (!got.ok) return bad("failed", got);
    const theirs = await id(`${mine}-out^{tree}`);
    if (!theirs) return bad("failed", got);
    // The note here says what already came back. It counts only when it stands on what the folder was last given.
    const note = await id(mine);
    const from = note && (note === last || (await id(`${mine}^`)) === last) ? note : last;
    const base = await id(`${from}^{tree}`);
    if (!base) return bad("failed", got);
    if (theirs === base) return { ok: true, cwd, tree: theirs };
    return withTree<Synced>(async (here, index) => {
      let next = theirs;
      if (here !== base) {
        const both = await git(["merge-tree", "--write-tree", "--name-only", `--merge-base=${from}`, await commit(here), `${mine}-out`]);
        if (!both.ok) return bad("both_changed", { ...both, err: both.out.split("\n").slice(1, 12).join("\n") || both.err });
        next = both.out.trim().split("\n")[0]!;
      }
      // Refuses, and changes nothing, when a file moved on since the index was read.
      const put = await git(["read-tree", "-m", "-u", here, next], index);
      if (!put.ok) return bad("both_changed", put);
      // The files are here. Without the note the next time merges the same changes once more, which changes nothing.
      const noted = await setRef(mine, `${mine}-out`);
      // Said over there too: with other connection settings, or on another day, the note here may not be found again.
      if (noted.ok) await say(`cd ${quote(at)} && git update-ref ${DONE} ${await id(mine)} ${last}`);
      return noted.ok ? { ok: true, cwd, tree: theirs } : bad("failed", noted);
    });
  }

  /** Goes on only while the files over there are still those that came back. 9: something was written since. */
  const unchanged = (tree: string): string => `{ ${COLLECT}; } || exit 8; [ "$(git rev-parse ${OUT}^{tree})" = ${tree} ] || exit 9`;

  /** Makes the other side equal to this one, after its own changes came back. `made`: its folder is there, before anything is sent. */
  async function push(made?: () => void, tries = 3): Promise<Synced> {
    const back = await pull();
    if ("error" in back) return back;
    const r = await withTree<Synced | "again">(async (tree) => {
      const dir = await say(`command -v git >/dev/null || { echo nogit; exit 3; }; mkdir -p ${quote(at)} && cd ${quote(at)} || exit 4; if [ ! -f ${MARK} ]; then [ -z "$(ls -A)" ] || exit 5; git init -q . && : > ${MARK}; fi; pwd -P`);
      if (!dir.ok) return bad(dir.out.trim() === "nogit" ? "no_remote_git" : dir.code === 255 || dir.code === undefined ? "unreachable" : "failed", dir);
      made?.();
      const cwd = dir.out.trim().split("\n").at(-1)!;
      const c = await commit(tree);
      if (!c) return bad("failed", dir);
      const sent = await git(["push", "--quiet", "--no-verify", url, `+${c}:${IN}`]);
      if (!sent.ok) return bad("failed", sent);
      const done = `git symbolic-ref HEAD refs/heads/drift && git update-ref ${DONE} ${c} && git update-ref -d ${TURN} && echo set`;
      // TURN stays when the files arrive only in part: then none of them says anything about the agent.
      const set = await say(`cd ${quote(at)} || exit 4; ${back.tree
        // Refuses file by file what was written since the look, so that nothing of it is lost.
        ? `${unchanged(back.tree)}; git update-ref ${TURN} ${OUT} || exit 7; e=$(LC_ALL=C GIT_INDEX_FILE=$i git read-tree -m -u ${OUT} ${c} 2>&1) || { echo "$e" >&2; case "$e" in *uptodate*|*"would be"*) git update-ref -d ${TURN}; exit 9;; esac; exit 7; }; mv -f $i .git/index && git update-ref refs/heads/drift ${c} && ${done} || exit 7`
        : `git update-ref ${TURN} ${c} && git add -A && git symbolic-ref HEAD refs/heads/drift && git reset -q --hard ${c} && ${done} || exit 7`}`, 5 * 60_000);
      if (!set.ok) return set.code === 9 && tries > 1 ? "again" : bad(set.code === 9 ? "busy" : "failed", set);
      // Only saves a look next time: an older note does not stand on what was given now.
      await setRef(mine, c);
      return { ok: true, cwd, tree };
    });
    return r === "again" ? push(made, tries - 1) : r;
  }

  /** Removes the copy over there: only a folder that Drift made, and only when all of it is here. */
  async function remove(tries = 3): Promise<{ ok: true } | { error: PlaceError; text: string }> {
    const back = await pull();
    if ("error" in back) return back;
    if (back.tree || back.raw) {
      // Out of the way first: whoever still writes to its path does not write into what is being removed.
      const away = quote(`${at}.gone`);
      const r = await say(`[ ! -e ${away} ] && mv ${quote(at)} ${away} || exit 7; h=$PWD; if (cd ${away} || exit 4; ${back.tree ? unchanged(back.tree) : `[ -f ${MARK} ] || exit 7`}); then cd "$h" && rm -rf ${away}; else r=$?; cd "$h"; [ -e ${quote(at)} ] || mv ${away} ${quote(at)}; exit $r; fi`, 5 * 60_000);
      if (!r.ok) return r.code === 9 && tries > 1 ? remove(tries - 1) : (bad(r.code === 9 ? "busy" : "failed", r) as { error: PlaceError; text: string });
    }
    for (const ref of [mine, `${mine}-out`]) await git(["update-ref", "-d", ref]);
    return { ok: true };
  }

  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const r = queue.then(fn);
    queue = r.catch(() => undefined);
    return r;
  };
  return {
    where: url,
    pull: () => inTurn(pull),
    push: (made?: () => void) => inTurn(() => push(made)),
    remove: () => inTurn(() => remove()),
  };
}
export type SshPlace = ReturnType<typeof createSshPlace>;

/** Ends a container that outlived its client. */
export function removeContainer(docker: string, name: string): void {
  spawn(docker, ["rm", "-f", name], { stdio: "ignore", windowsHide: true, detached: true }).on("error", () => undefined).unref();
}
