/**
 * Where an ACP agent runs: on this computer, in a container, or on another computer over SSH.
 *
 * A container sees the task's own folder. Over SSH the agent works in a copy, and git carries the
 * files both ways: what is checked, reviewed and shown stays the folder on this computer.
 */
import { gitBin } from "../git-bin";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
export function dockerArgs(p: { image: string; command: string[]; name: string; cidfile?: string; cwd: string; readOnly?: boolean; write: string[]; read: string[]; home: string; vars: Record<string, string>; platform?: NodeJS.Platform }): string[] {
  const platform = p.platform ?? process.platform;
  const mount = (dir: string, ro = false, at = dir): string[] => ["--mount", `type=bind,"source=${dir}","target=${at}"${ro ? ",readonly" : ""}`];
  return [
    "run", "--rm", "-i", "--init", "--name", p.name, ...(p.cidfile ? ["--cidfile", p.cidfile] : []),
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
  const out = (await run(gitBin(), ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"])).out.trim();
  return out && path.relative(cwd, out).startsWith("..") ? out : null;
}

// ── another computer ────────────────────────────────────────────────────

/** A list of all files of a large project. */
export const MAX_LIST = 256 * 1024 * 1024;

type Done = { ok: boolean; out: string; err: string; code?: number };

function run(file: string, args: string[], opts: { env?: NodeJS.ProcessEnv; ms?: number; input?: string } = {}): Promise<Done> {
  return new Promise((resolve) => {
    const child = execFile(file, args, { timeout: opts.ms ?? 60_000, maxBuffer: MAX_LIST, windowsHide: true, env: opts.env ?? process.env }, (err, out, stderr) =>
      // Not `err.message`: it holds the whole script.
      resolve({ ok: !err, ...(typeof err?.code === "number" ? { code: err.code } : {}), out: String(out), err: String(stderr).trim() || (!err ? "" : typeof err.code === "number" ? `exit ${err.code}` : err.killed ? "timeout" : err.code ?? "") })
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

export type PlaceError = "no_git" | "unreachable" | "both_changed" | "no_remote_git" | "busy" | "failed" | "lost" | "not_ours" | "unknown_state" | "left_over" | "submodule";
type Bad = { error: PlaceError; text: string };
/** `tree`: the files over there when they were last read; "" when there is no copy. `id`: which copy it is. */
type Synced = { ok: true; cwd: string; tree: string; id: string } | Bad;
/** What is known of a copy that was made earlier. With it, a folder that is missing or another one is told, never passed over. */
export type KnownCopy = { id?: string; maybe?: boolean };
/** `sure`: it is there. Before that it is about to be made, and the answer may not arrive. */
type Made = (id: string, sure: boolean) => void;

/** On the other side. IN: what was sent. DONE: what its folder was last made equal to. TURN: how it was before a change that is under way. OUT: what is there now. */
const IN = "refs/drift/in";
const DONE = "refs/drift/done";
const TURN = "refs/drift/turn";
const OUT = "refs/drift/out";
/** Marks a folder as one that Drift made and may remove. Holds the name of the copy; empty in earlier versions. */
const MARK = ".git/drift-work";
/** Made when a copy is about to be removed: whatever is newer was written by somebody since. */
const SINCE = ".git/drift-at";
/** What was written into the folder since then, in $x; also what was moved in, where the system can tell. Fails when it cannot be looked at. */
const newer = (but: string): string =>
  // Asked twice: failing once is not that this `find` does not know the word.
  `c() { find . -maxdepth 0 -cnewer ${SINCE} >/dev/null 2>&1; }; if c || c; then x=$(find . -path ./.git -prune -o ${but} '(' -newer ${SINCE} -o -cnewer ${SINCE} ')' -print); else x=$(find . -path ./.git -prune -o ${but} -newer ${SINCE} -print); fi`;
/** Everything that was in the folder when its removal began, each with its number on the disk: what is not in here was put there since. */
const ALL = ".git/drift-all";
const listTo = (file: string): string => `find . -path ./.git -prune -o ! -path . -exec ls -di {} + > ${file}.raw && sed 's/^ *//' ${file}.raw > ${file}.new && LC_ALL=C sort ${file}.new > ${file}`;
/**
 * Empties the folder, unless something came since: then it fails. Also after a removal that was cut off, when folders have
 * changed because their files are gone. What is removed is named before the last look at it, so that nothing newer is among it.
 * Its own notes go last: as long as they are there, it is known whose folder this was.
 */
const EMPTY_IT = [
  `[ -f ${SINCE} ] && [ ! -L ${SINCE} ] && [ ! -L ${ALL} ]`,
  "find . -mindepth 1 -maxdepth 1 ! -name .git -print0 > .git/drift-top",
  `{ [ -f ${ALL} ] || { ${listTo(".git/drift-new")} && { ${newer("! -path .")}; } && [ -z "$x" ] && mv .git/drift-new ${ALL}; }; }`,
  `{ ${newer("! -type d")}; } && [ -z "$x" ]`,
  `${listTo(".git/drift-now")} && x=$(LC_ALL=C comm -23 .git/drift-now ${ALL}) && [ -z "$x" ]`,
  "xargs -0 rm -rf < .git/drift-top",
  `x=$(find . -mindepth 1 -maxdepth 1 ! -name .git) && [ -z "$x" ]`,
  `find .git -mindepth 1 -maxdepth 1 ! -name drift-work ! -name drift-at ! -name drift-all -exec rm -rf {} +`,
].join(" && ");
const WHO = { GIT_AUTHOR_NAME: "Drift", GIT_AUTHOR_EMAIL: "drift@localhost", GIT_COMMITTER_NAME: "Drift", GIT_COMMITTER_EMAIL: "drift@localhost" };
const WHO_SH = Object.entries(WHO).map(([k, v]) => `${k}=${v}`).join(" ");
const REF = "git rev-parse -q --verify";

/**
 * The other side's files as a commit upon DONE. Its own index and branch stay as the agent left them.
 * Marks that hide a file from git do not count, and on a disk that ignores case a name counts as it is written.
 */
const COLLECT = [
  `git update-ref -d ${OUT}`,
  "i=.git/drift-index",
  "rm -f $i",
  "cp -p .git/index $i 2>/dev/null",
  "export GIT_INDEX_FILE=$i",
  // Never the end of a pipe: that a list could not be read is not that there is nothing in it.
  "git ls-files -v > .git/drift-raw || exit 8",
  "sed -n 's/^[a-zS] //p' .git/drift-raw > .git/drift-list || exit 8",
  "if [ -s .git/drift-list ]; then git update-index --no-assume-unchanged --stdin < .git/drift-list && git update-index --no-skip-worktree --stdin < .git/drift-list || exit 8; fi",
  `if [ "$(git config --bool core.ignorecase)" = true ]; then git -c core.quotepath=off ls-files -s > .git/drift-raw || exit 8; grep -v '^160000' .git/drift-raw | cut -f2- | LC_ALL=C sort > .git/drift-list; find . -name .git -prune -o -name node_modules -prune -o ! -type d -print | sed 's|^\\./||' | LC_ALL=C sort | LC_ALL=C comm -23 .git/drift-list - | grep -v node_modules/ | while IFS= read -r f; do if [ -e "$f" ] || [ -L "$f" ]; then printf '%s\\n' "$f"; fi; done | git update-index --force-remove --stdin || exit 8; fi`,
  "git -c core.ignorecase=false add -A || exit 8",
  `t=$(git write-tree) && p=$(${REF} ${DONE} || :) && c=$(${WHO_SH} git commit-tree $t \${p:+-p $p} -m drift) && git update-ref ${OUT} $c || exit 8`,
  "unset GIT_INDEX_FILE",
].join("; ");

/** Files of a repository within the folder are not in its tree: they would be left behind, and removed with it. */
const INNER = `GIT_INDEX_FILE=$i git diff-files --ignore-submodules=none > .git/drift-raw || exit 8; : > .git/drift-list; [ -z "$p" ] || git diff-tree -r $p ${OUT} > .git/drift-list || exit 8; awk -F '\\t' '(FILENAME ~ /raw$/ ? $1 ~ /^:160000/ : $1 ~ /^:[0-9]+ 160000/) && !had[$2]++ { print "inner " $2 }' .git/drift-raw .git/drift-list || exit 8`;

type Entries = Map<string, string>;
/** A path, and whether a file is to stand there or only a folder on the way to it. */
type Asked = [string, boolean];
const EMPTY = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export function createSshPlace(p: { session: SavedSession; dir: string; local: string; ssh?: string }) {
  const { options, target } = sshOptions(p.session);
  const ssh = p.ssh ?? sshBinary();
  const gitSsh = [ssh, ...options].map((x) => (process.platform === "win32" ? `"${x.replace(/\\/g, "/")}"` : quote(x))).join(" ");
  const at = p.dir.startsWith("/") ? p.dir : `./${p.dir}`;
  const url = `${target}:${p.dir}`;
  /** Of one copy, whatever the connection to it looks like: the same folder name on two computers are two copies. */
  const noteOf = (copy: string): string => `refs/drift/${copy}`;
  /** Notes of earlier versions, named after the folder and the connection. */
  const oldNotes = `refs/drift/${path.posix.basename(p.dir)}-*`;
  /** The copy this object made or found itself. */
  let own = "";

  const say = (script: string, ms?: number): Promise<Done> => run(ssh, [...options, target, `sh -c ${quote(script)}`], { ms });
  const gitArgs = (args: string[]): string[] => ["-C", p.local, "-c", `core.hooksPath=${os.devNull}`, "-c", "push.recurseSubmodules=no", "-c", "gc.auto=0", "-c", "core.quotepath=off", ...args];
  const gitEnv = (index?: string): NodeJS.ProcessEnv => ({ ...process.env, ...WHO, GIT_SSH_COMMAND: gitSsh, GIT_SSH_VARIANT: "ssh", GIT_TERMINAL_PROMPT: "0", ...(index ? { GIT_INDEX_FILE: index } : {}) });
  const git = (args: string[], index?: string, input?: string): Promise<Done> =>
    // No hooks of the user's repository: these are Drift's own copies, not their commits.
    run(gitBin(), gitArgs(args), { ms: 10 * 60_000, env: gitEnv(index), ...(input === undefined ? {} : { input }) });
  const bad = (error: PlaceError, r: { err: string }): Bad => ({ error, text: maskSecrets(r.err).slice(-600) });
  const far = (r: Done, codes: Record<number, PlaceError> = {}): Bad => bad(codes[r.code ?? -1] ?? (r.code === 255 || r.code === undefined ? "unreachable" : "failed"), r);
  const id = async (ref: string): Promise<string> => (await git(["rev-parse", "--verify", "--quiet", ref])).out.trim();
  const list = (out: string): string[] => out.split("\0").filter(Boolean);

  /** The files here, ignored ones left out, without touching the user's index. */
  async function withTree<T>(fn: (tree: string, index: string) => Promise<T>): Promise<T | Bad> {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "drift-place-"));
    try {
      const index = path.join(tmp, "index");
      const mine = (await git(["rev-parse", "--path-format=absolute", "--git-path", "index"])).out.trim();
      if (!mine) return { error: "no_git", text: "" };
      // With its time: git looks into a file changed in the same second as the index only when it can see that.
      await copyFile(mine, index).then(async () => { const s = await stat(mine); await utimes(index, s.atime, s.mtime); }).catch(() => undefined);
      if (!(await seeAll(index))) return { error: "failed", text: "" };
      const added = await git(["-c", "core.ignorecase=false", "add", "-A"], index);
      const tree = (await git(["write-tree"], index)).out.trim();
      if (!added.ok || !tree) return { error: "no_git", text: added.err.slice(-600) };
      return await fn(tree, index);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  const foldHere = async (): Promise<boolean> => (await git(["config", "--bool", "core.ignorecase"])).out.trim() === "true";

  /** As COLLECT does over there: no mark hides a file, and names count as they are written. */
  async function seeAll(index: string): Promise<boolean> {
    const [marks, staged] = [await git(["ls-files", "-v", "-z"], index), await git(["ls-files", "-s", "-z"], index)];
    if (!marks.ok || !staged.ok) return false;
    const hidden = list(marks.out).filter((l) => /^[a-zS] /.test(l)).map((l) => ({ skip: /^s/i.test(l), file: l.slice(2) }));
    // Left out on purpose (a sparse checkout) is not removed; one that is there is looked at.
    const shown = hidden.filter((h) => !h.skip || lstatSync(path.join(p.local, h.file), { throwIfNoEntry: false })).map((h) => h.file);
    if (shown.length) for (const flag of ["--no-assume-unchanged", "--no-skip-worktree"]) if (!(await git(["update-index", flag, "-z", "--stdin"], index, shown.join("\0") + "\0")).ok) return false;
    if (!(await foldHere())) return true;
    const names = new Map<string, Set<string>>();
    const inDir = (dir: string): Set<string> => {
      let n = names.get(dir);
      if (!n) {
        try {
          n = new Set(readdirSync(path.join(p.local, dir)).map((x) => x.normalize("NFC")));
        } catch {
          n = new Set();
        }
        names.set(dir, n);
      }
      return n;
    };
    const asWritten = (file: string): boolean => {
      for (let f = file; f !== "."; f = path.posix.dirname(f)) if (!inDir(path.posix.dirname(f)).has(path.posix.basename(f).normalize("NFC"))) return false;
      return true;
    };
    // A submodule is a folder, and may be an empty one: it is not a file under another name.
    const renamed = list(staged.out).filter((l) => !l.startsWith("160000")).map((l) => l.slice(l.indexOf("\t") + 1)).filter((f) => !asWritten(f) && lstatSync(path.join(p.local, f), { throwIfNoEntry: false }));
    return !renamed.length || (await git(["update-index", "--force-remove", "-z", "--stdin"], index, renamed.join("\0") + "\0")).ok;
  }

  const commit = async (tree: string): Promise<string> => (await git(["commit-tree", tree, "-m", "drift"])).out.trim();
  const added = async (from: string, to: string): Promise<{ added: string[]; gone: Set<string> } | null> => {
    const r = await git(["diff-tree", "-r", "-z", "--no-renames", "--name-status", from, to]);
    if (!r.ok) return null;
    const words = list(r.out);
    const out = { added: [] as string[], gone: new Set<string>() };
    for (let i = 0; i + 1 < words.length; i += 2) if (words[i] === "A") out.added.push(words[i + 1]!); else if (words[i] === "D") out.gone.add(words[i + 1]!);
    return out;
  };
  /**
   * A file git leaves out of its trees that stands where a new one is to go. git itself would write over ignored ones.
   * `others`: what is not in the tree on that side; a folder with nothing else in it ends in "/".
   */
  async function inTheWay(from: string, to: string, others: string[], fold: boolean, has: (files: Asked[]) => Promise<string>): Promise<string> {
    const change = await added(from, to);
    if (!change) return "?";
    // On a disk that ignores case, another spelling is the same file.
    const as = (f: string): string => (fold ? f.normalize("NFC").toLowerCase() : f);
    if (fold && change.added.length) {
      // Both are in the tree, but the disk can hold only one of them.
      const all = await git(["ls-tree", "-r", "-z", "--name-only", "--full-tree", to]);
      if (!all.ok) return "?";
      const [files, dirs] = [new Map<string, string[]>(), new Map<string, string>()];
      for (const f of list(all.out)) {
        files.set(as(f), [...(files.get(as(f)) ?? []), f]);
        for (let d = path.posix.dirname(f); d !== "." && !dirs.has(as(d)); d = path.posix.dirname(d)) dirs.set(as(d), f);
      }
      for (const a of change.added) {
        const twin = files.get(as(a))?.find((f) => f !== a) ?? dirs.get(as(a));
        if (twin) return `${a} ↔ ${twin}`;
        for (let d = path.posix.dirname(a); d !== "."; d = path.posix.dirname(d)) {
          const file = files.get(as(d))?.[0];
          if (file) return `${a} ↔ ${file}`;
        }
      }
    }
    if (!change.added.length || !others.length) return "";
    const files = new Set(others.filter((o) => !o.endsWith("/")).map(as));
    const dirs = others.filter((o) => o.endsWith("/")).map(as);
    const all = others.map(as);
    const ask = new Map<string, boolean>();
    for (const a of change.added) {
      for (let f = a; f !== "."; f = path.posix.dirname(f)) if (files.has(as(f))) return f;
      const at = all.findIndex((o) => o.startsWith(`${as(a)}/`));
      if (at >= 0) return others[at]!;
      const dir = dirs.find((d) => as(a).startsWith(d));
      // What is in there is not listed one by one. Also a file or a link where a folder is needed is in the way.
      if (dir) for (let f = a; as(f).length >= dir.length; f = path.posix.dirname(f)) ask.set(f, f === a || Boolean(ask.get(f)));
    }
    return ask.size ? has([...ask]) : "";
  }

  /** Holds the note about a copy while the files are changed: when it cannot be written, nothing is changed. */
  function noting(ref: string, to: string, change: () => Promise<Done>): Promise<{ done: Done; noted: boolean }> {
    return new Promise((resolve) => {
      const child = spawn(gitBin(), gitArgs(["update-ref", "--stdin"]), { env: gitEnv(), windowsHide: true });
      let [out, err] = ["", ""];
      let result: Done | null = null;
      let asked = false;
      child.stdin.on("error", () => undefined);
      child.on("error", (e) => resolve({ done: { ok: false, out: "", err: String(e) }, noted: false }));
      child.stderr.on("data", (d) => (err += d));
      child.stdout.on("data", (d) => {
        out += d;
        if (asked || !out.includes("prepare: ok")) return;
        asked = true;
        void change().catch((e) => ({ ok: false, out: "", err: String(e) })).then((r) => {
          result = r;
          child.stdin.end(r.ok ? "commit\n" : "abort\n");
        });
      });
      child.on("close", (code) => resolve({ done: result ?? { ok: false, out: "", err }, noted: Boolean(result?.ok) && code === 0 }));
      child.stdin.write(`start\nupdate ${ref} ${to}\nprepare\n`);
    });
  }

  type Look = { state: string; id: string; cwd: string; done: string; out: string; turn: string; sent: string; have: string[]; inner: string[]; others: string[]; fold: boolean };
  /** What is over there. `any`: an earlier session worked there, but its copy had no name yet. Finishes what an interrupted removal left, and gives copies of earlier versions what they lack. */
  async function look(known: string, any: boolean): Promise<Look | Bad> {
    const fresh = randomBytes(8).toString("hex");
    const old = (await git(["for-each-ref", "--format=%(objectname) %(refname)", path.posix.dirname(oldNotes) + "/" + path.posix.basename(p.dir), oldNotes])).out.split("\n").filter((l) => l && !/-(out|next)$/.test(l)).map((l) => l.split(" ")[0]!);
    const a = quote(at);
    const [gone, del] = [quote(`${at}.gone`), quote(`${at}.${known}.del`)];
    const r = await say(
      [
        `if [ -L ${a} ]; then echo state other; exit 0; fi`,
        `if [ ! -e ${a} ]; then if [ ! -L ${gone} ] && [ -f ${gone}/${MARK} ] && ${known || any ? `m=$(cat ${gone}/${MARK}) && [ "$m" = "${known}" ]` : "false"}; then mv ${gone} ${a} || exit 7; ${known ? `elif rmdir ${del} 2>/dev/null; then echo state removed; exit 0; elif [ -e ${del} ] || [ -L ${del} ]; then if [ ! -L ${del} ] && (cd ${del} && [ "$(cat ${MARK})" = ${known} ] && ${EMPTY_IT}); then rm -rf ${del}/.git && rmdir ${del} || exit 7; echo state removed; else echo state left; fi; exit 0; ` : ""}else echo state none; exit 0; fi; fi`,
        `cd ${a} || exit 4`,
        `[ -f ${MARK} ] || { echo state other; exit 0; }`,
        `m=$(cat ${MARK}) || exit 7`,
        // Only the copy that is meant. One without a name is of an earlier version, and so is the session that asks for it.
        ...(known ? [`[ "$m" = ${known} ] || { echo state other; exit 0; }`] : any ? [] : ["echo state other; exit 0"]),
        // Of an earlier version: what the folder was made equal to is the first commit of what it is on, and Drift's.
        `if [ -z "$m" ]; then if ! ${REF} ${DONE} >/dev/null && ! ${REF} ${TURN} >/dev/null; then for b in HEAD refs/heads/drift; do for o in $(git rev-list --max-parents=0 $b 2>/dev/null); do if [ "$(git show -s --format=%cn $o)" = Drift ]; then git update-ref ${DONE} $o; break 2; fi; done; done; ${REF} ${DONE} >/dev/null || { echo state unknown; exit 0; }; fi; m=${fresh}; printf %s $m > ${MARK}.new && mv -f ${MARK}.new ${MARK} || exit 7; echo old; fi`,
        `{ ${COLLECT}; }`,
        `echo "id $m"; echo "cwd $(pwd -P)"; echo "done $(${REF} ${DONE})"; echo "turn $(${REF} ${TURN})"; echo "sent $(${REF} ${IN})"; echo "out $(git rev-parse ${OUT})"; echo "fold $(git config --bool core.ignorecase)"`,
        ...(old.length ? [`for c in ${old.join(" ")}; do git cat-file -e $c^{commit} 2>/dev/null && echo "have $(git show -s --format=%ct $c) $c"; done`] : []),
        INNER,
        `GIT_INDEX_FILE=$i git -c core.quotepath=off ls-files -o --directory -z > .git/drift-raw || exit 8`,
        "echo state here; echo others",
        // The last part, one a line: a line break in a name comes as the one sign that no name can hold.
        `tr '\\0\\n' '\\n\\0' < .git/drift-raw`,
      ].join("; "),
      5 * 60_000
    );
    if (!r.ok) return far(r);
    const end = r.out.indexOf("\nothers\n");
    const lines = (end < 0 ? r.out : r.out.slice(0, end)).split("\n");
    const others = end < 0 ? [] : r.out.slice(end + 8).split("\n").filter(Boolean).map((f) => f.replaceAll("\0", "\n"));
    const all = (key: string): string[] => lines.filter((l) => l.startsWith(`${key} `)).map((l) => l.slice(key.length + 1));
    const one = (key: string): string => all(key).at(-1) ?? "";
    return { state: one("state"), id: one("id"), cwd: one("cwd"), done: one("done"), turn: one("turn"), sent: one("sent"), out: one("out"), have: lines.includes("old") || !(await id(noteOf(one("id")))) ? all("have") : [], inner: all("inner"), others, fold: one("fold") === "true" };
  }

  /** On the other side: goes on only while the files are still those of `tree`. 9: something was written since. */
  const unchanged = (tree: string): string => `{ ${COLLECT}; }; [ "$(git rev-parse ${OUT}^{tree})" = ${tree} ] || exit 9`;
  /** From OUT to the commit `to`. Refuses file by file what was written since the look, so that nothing of it is lost. */
  const change = (tree: string, to: string): string =>
    `cd ${quote(at)} || exit 4; ${unchanged(tree)}; ${REF} ${TURN} >/dev/null || git update-ref ${TURN} ${OUT} || exit 7; e=$(LC_ALL=C GIT_INDEX_FILE=$i git read-tree -m -u ${OUT} ${to} 2>&1) || { echo "$e" >&2; exit 9; }; mv -f $i .git/index`;
  const settle = (to: string): string => `git symbolic-ref HEAD refs/heads/drift && git update-ref refs/heads/drift ${to} && git update-ref ${DONE} ${to} && git update-ref -d ${TURN}`;
  const hasThere = async (asked: Asked[]): Promise<string> => {
    for (let i = 0; i < asked.length; i += 400) {
      const part = asked.slice(i, i + 400);
      const names = (leaf: boolean): string => part.filter((x) => x[1] === leaf).map((x) => quote(x[0])).join(" ");
      const r = await say(`cd ${quote(at)} || exit 4; for f in ${names(true)}; do if [ -e "$f" ] || [ -L "$f" ]; then echo "$f"; exit 0; fi; done; for f in ${names(false)}; do if [ -L "$f" ] || { [ -e "$f" ] && [ ! -d "$f" ]; }; then echo "$f"; exit 0; fi; done`);
      if (!r.ok) return "?";
      if (r.out.trim()) return r.out.trim();
    }
    return "";
  };
  const hasHere = async (asked: Asked[]): Promise<string> =>
    // From the top: below a file or a link nothing can be asked.
    [...asked].sort((x, y) => x[0].length - y[0].length).find(([f, leaf]) => {
      const st = lstatSync(path.join(p.local, f), { throwIfNoEntry: false });
      return st && (leaf || !st.isDirectory());
    })?.[0] ?? "";

  const entries = async (tree: string): Promise<Entries | null> => {
    const r = await git(["ls-tree", "-r", "-z", "--full-tree", tree]);
    return r.ok ? new Map(list(r.out).map((l) => { const [head, file] = [l.slice(0, l.indexOf("\t")), l.slice(l.indexOf("\t") + 1)]; const [mode, , blob] = head.split(" "); return [file, `${mode} ${blob}`]; })) : null;
  };

  /**
   * A change of the folder over there that was cut off. Each file is as before, as it was to become, or somebody's own
   * work since then. The first two become what was sent; the third stays, and counts as a change of what it was before.
   */
  async function finishTurn(l: Look, note: string): Promise<Bad | null> {
    // The very first one of earlier versions began with nothing there.
    const from = l.turn === l.sent ? "" : l.turn;
    const got = await git(["fetch", "--no-tags", "--quiet", "--no-write-fetch-head", url, `+${OUT}:${note}-out`, `+${IN}:${note}-in`, ...(from ? [`+${TURN}:${note}-turn`] : [])]);
    if (!got.ok) return bad("failed", got);
    const [now, aim, was] = await Promise.all([entries(l.out), entries(l.sent), from ? entries(from) : (new Map() as Entries)]);
    if (!now || !aim || !was) return bad("failed", got);
    const NONE = "0 0000000000000000000000000000000000000000";
    const keep = [...new Set([...now.keys(), ...was.keys(), ...aim.keys()])].filter((f) => now.get(f) !== was.get(f) && now.get(f) !== aim.get(f));
    const tmp = await mkdtemp(path.join(os.tmpdir(), "drift-place-"));
    try {
      const index = path.join(tmp, "index");
      const sentBut = async (files: string[], as: Entries): Promise<string> => {
        const ok = (await git(["read-tree", l.sent], index)).ok && (await git(["update-index", "-z", "--index-info"], index, files.map((f) => `${as.get(f) ?? NONE}\t${f}\0`).join(""))).ok;
        const tree = ok ? (await git(["write-tree"], index)).out.trim() : "";
        return tree && commit(tree);
      };
      const c = await sentBut(keep, now);
      const given = await sentBut(keep.filter((f) => was.get(f) !== aim.get(f)), was);
      if (!c || !given) return { error: "failed", text: "" };
      const block = await inTheWay(l.out, c, l.others, l.fold, hasThere);
      if (block) return bad("both_changed", { err: block });
      const sent = await git(["push", "--quiet", "--no-verify", url, `+${c}:refs/drift/fix`, `+${given}:refs/drift/given`]);
      if (!sent.ok) return bad("failed", sent);
      const nowTree = await id(`${l.out}^{tree}`);
      const set = await say(`${change(nowTree, c)} && ${settle(given)} && git update-ref -d refs/drift/fix && git update-ref -d refs/drift/given || exit 7`, 5 * 60_000);
      return set.ok ? null : far(set, { 9: "busy" });
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  /** `none`: there is no copy, and none is missed. */
  async function there(known: KnownCopy | undefined, again = 2): Promise<(Look & { base: string }) | "none" | Bad> {
    const want = /^[0-9a-f]{16}$/.test(known?.id ?? "") ? known!.id! : known ? "" : own;
    const l = await look(want, Boolean(known) && !want);
    if ("error" in l) return l;
    if (l.state === "removed") return "none";
    // About to be made when it was last heard of: nothing was sent to it.
    if (known?.maybe && ["none", "other", "unknown"].includes(l.state)) return "none";
    if (l.state === "none") return known || want ? { error: "lost", text: at } : "none";
    if (l.state === "left") return { error: "left_over", text: `${at}.${want}.del` };
    if (l.state === "unknown") return { error: "unknown_state", text: at };
    if (l.state !== "here" || !l.id || !l.out) return { error: l.state === "other" ? "not_ours" : "failed", text: at };
    own = l.id;
    const note = noteOf(l.id);
    if (l.turn) {
      const no = await finishTurn(l, note);
      if (no && (no.error !== "busy" || !again)) return no;
      return again ? there(known, again - 1) : { error: "busy", text: at };
    }
    const got = await git(["fetch", "--no-tags", "--quiet", "--no-write-fetch-head", url, `+${OUT}:${note}-out`]);
    if (!got.ok) return bad("failed", got);
    if (l.have.length) {
      // What an earlier version had brought back or given last. Taken over into the names of today.
      const at0 = Number((await git(["show", "-s", "--format=%ct", l.done])).out.trim() || 0);
      const had = l.have.map((h) => h.split(" ") as [string, string]).sort((x, y) => Number(x[0]) - Number(y[0]));
      // What came back stands on what the folder was given. Only without that the clocks of two computers are compared.
      let next: [string, string] | undefined;
      for (const h of had) if ((await id(`${h[1]}^`)) === l.done) next = h;
      const [when, last] = next ?? had.at(-1)!;
      if ((next || Number(when) >= at0) && last !== l.done) {
        const took = await say(`cd ${quote(at)} && git update-ref ${DONE} ${last} ${l.done}`);
        if (!took.ok) return far(took);
        const kept = await git(["update-ref", note, last]);
        return kept.ok ? there({ id: l.id }, again) : bad("failed", kept);
      }
    }
    // The note here says what already came back. It counts only when it stands on what the folder was last given.
    const mine = await id(note);
    return { ...l, base: mine && (mine === l.done || (await id(`${note}^`)) === l.done) ? mine : l.done };
  }

  /**
   * Brings back what the agent changed. Changes made here meanwhile are kept; the same lines changed on both sides stop it.
   * What the folder over there was given is asked there, never guessed: files that did not arrive are not files the agent deleted.
   */
  async function pull(known?: KnownCopy): Promise<Synced & { others?: string[]; fold?: boolean }> {
    const l = await there(known);
    if (l === "none") return { ok: true, cwd: "", tree: "", id: "" };
    if ("error" in l) return l;
    if (l.inner.length) return { error: "submodule", text: l.inner.slice(0, 5).join(", ") };
    const note = noteOf(l.id);
    const theirs = await id(`${l.out}^{tree}`);
    const base = await id(`${l.base}^{tree}`);
    if (!base || !theirs) return { error: "failed", text: "" };
    const fine = { ok: true as const, cwd: l.cwd, tree: theirs, id: l.id, others: l.others, fold: l.fold };
    if (theirs === base) return fine;
    return withTree<Synced>(async (here, index) => {
      let next = theirs;
      if (here !== base) {
        const both = await git(["merge-tree", "--write-tree", "--name-only", `--merge-base=${l.base}`, await commit(here), l.out]);
        if (!both.ok) return bad("both_changed", { err: both.out.split("\n").slice(1, 12).join("\n") || both.err });
        next = both.out.trim().split("\n")[0]!;
      }
      const others = await git(["ls-files", "-o", "--directory", "-z"], index);
      if (!others.ok) return bad("failed", others);
      const block = await inTheWay(here, next, list(others.out), await foldHere(), hasHere);
      if (block) return bad("both_changed", { err: block });
      // Refuses, and changes nothing, when a file moved on since the index was read.
      const { done, noted } = await noting(note, l.out, () => git(["read-tree", "-m", "-u", here, next], index));
      if (!done.ok) return bad(/uptodate|would be|overwritten/.test(done.err) ? "both_changed" : "failed", done);
      if (!noted) return bad("failed", { err: "The state could not be written down." });
      // Said over there too, for the day the note here is not found. It is not needed as long as there is one.
      await say(`cd ${quote(at)} && git update-ref ${DONE} ${l.out} ${l.done}`);
      return fine;
    });
  }

  /**
   * Makes the other side equal to this one, after its own changes came back. `made`: its folder is there, before anything is sent.
   * `lostOk`: the user knows that an earlier copy is gone, and goes on from what is here.
   */
  async function push(o: { known?: KnownCopy; lostOk?: boolean; made?: Made } = {}, tries = 3): Promise<Synced> {
    const back = await pull(o.known);
    if ("error" in back && !(back.error === "lost" && o.lostOk) && !(back.error === "not_ours" && !o.known && !own)) return back;
    const old = "error" in back || !back.tree ? null : back;
    const r = await withTree<Synced | "again">(async (tree) => {
      const c = await commit(tree);
      if (!c) return { error: "no_git", text: "" };
      let [copy, from, others, cwd, fold] = [old?.id ?? "", old?.tree ?? EMPTY, old?.others ?? [], old?.cwd ?? "", old?.fold ?? false];
      if (!old) {
        copy = randomBytes(8).toString("hex");
        o.made?.(copy, false);
        // The mark comes last: a folder without it was never given anything, and may only hold what an unfinished start left.
        const made = await say(`command -v git >/dev/null || { echo nogit; exit 3; }; [ ! -L ${quote(at)} ] && mkdir -p ${quote(at)} && cd ${quote(at)} || exit 4; [ ! -e ${MARK} ] || exit 5; l=$(ls -A); [ -z "$l" ] || { [ "$l" = .git ] && [ ! -L .git ] && ! ${REF} HEAD >/dev/null && [ -z "$(git for-each-ref | grep -v refs/drift/)" ]; } || { echo "The folder is not empty." >&2; exit 5; }; git init -q . && t=$(git mktree < /dev/null) && c=$(${WHO_SH} git commit-tree $t -m drift) && git update-ref ${DONE} $c && printf %s ${copy} > ${MARK}.new && mv ${MARK}.new ${MARK} || exit 7; echo "fold $(git config --bool core.ignorecase)"; echo "cwd $(pwd -P)"`);
        if (!made.ok) return made.out.trim() === "nogit" ? bad("no_remote_git", made) : far(made, { 5: "not_ours" });
        await forget(o.known?.id || own);
        cwd = made.out.split("\n").filter((x) => x.startsWith("cwd ")).at(-1)!.slice(4);
        fold = /^fold true$/m.test(made.out);
        own = copy;
      }
      o.made?.(copy, true);
      if (old && from === tree) return { ok: true, cwd, tree, id: copy };
      const sent = await git(["push", "--quiet", "--no-verify", url, `+${c}:${IN}`]);
      if (!sent.ok) return bad("failed", sent);
      const block = await inTheWay(from, tree, others, fold, hasThere);
      if (block) return bad("both_changed", { err: block });
      // TURN stays when the files arrive only in part: the next look finishes it.
      const set = await say(`${change(from, c)} && ${settle(c)} || exit 7`, 5 * 60_000);
      if (!set.ok) return set.code === 9 && tries > 1 ? "again" : far(set, { 9: "busy" });
      // Only saves a look next time: an older note does not stand on what was given now.
      await git(["update-ref", noteOf(copy), c]);
      return { ok: true, cwd, tree, id: copy };
    });
    return r === "again" ? push({ ...o, known: { id: own }, lostOk: false }, tries - 1) : r;
  }

  const forget = async (copy: string): Promise<void> => {
    if (copy) for (const x of ["", "-out", "-in", "-turn"]) await git(["update-ref", "-d", `${noteOf(copy)}${x}`]);
  };

  /** Removes the copy over there: only the one that is meant, only when all of it is here. */
  async function remove(known?: KnownCopy, tries = 3): Promise<{ ok: true } | Bad> {
    const back = await pull(known);
    if ("error" in back) return back;
    if (back.tree) {
      const [a, gone, del] = [quote(at), quote(`${at}.gone`), quote(`${at}.${back.id}.del`)];
      // Out of the way first: whoever still writes to its path does not write into what is being removed. ".del": looked through, only to be removed.
      const r = await say(
        [
          `for x in ${gone} ${del}; do if [ -e "$x" ] || [ -L "$x" ]; then echo "There is another folder: $x" >&2; exit 7; fi; done`,
          `mv ${a} ${gone} || exit 7`,
          `if (cd ${gone} || exit 4; rm -f ${SINCE} ${ALL} && : > ${SINCE} || exit 7; ${unchanged(back.tree)}; [ "$(cat ${MARK})" = ${back.id} ] || exit 7); then :; else r=$?; [ -e ${a} ] || mv ${gone} ${a}; exit $r; fi`,
          `mv ${gone} ${del} || exit 7`,
          `(cd ${del} && ${EMPTY_IT}) || { [ -f ${del}/${ALL} ] && exit 7; [ -e ${a} ] || mv ${del} ${a}; exit 9; }`,
          `rm -rf ${del}/.git && rmdir ${del} || exit 7`,
        ].join("; "),
        5 * 60_000
      );
      if (!r.ok) return r.code === 9 && tries > 1 ? remove({ id: back.id }, tries - 1) : far(r, { 9: "busy" });
    }
    const copy = back.id || known?.id || own;
    await forget(back.id || known?.id || own);
    own = "";
    return { ok: true };
  }

  /** Whether the copy that was about to be made is there. Changes nothing; null: nobody could be asked. */
  async function holds(copy: string): Promise<boolean | null> {
    const r = await say(`for x in ${[at, `${at}.gone`, `${at}.${copy}.del`].map(quote).join(" ")}; do if [ ! -L "$x" ] && [ "$(cat "$x"/${MARK} 2>/dev/null)" = ${quote(copy)} ]; then echo yes; exit 0; fi; done; echo no`);
    return r.ok ? r.out.trim() === "yes" : null;
  }

  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const r = queue.then(fn);
    queue = r.catch(() => undefined);
    return r;
  };
  return {
    where: url,
    holds: (copy: string) => inTurn(() => holds(copy)),
    pull: (known?: KnownCopy): Promise<Synced> => inTurn(() => pull(known)),
    push: (o?: { known?: KnownCopy; lostOk?: boolean; made?: Made }): Promise<Synced> => inTurn(() => push(o)),
    remove: (known?: KnownCopy) => inTurn(() => remove(known)),
  };
}
export type SshPlace = ReturnType<typeof createSshPlace>;

/** Ends a container that outlived its client. */
/** False: there is none, or not yet. */
export function removeContainer(docker: string, cidfile: string): boolean {
  let id = "";
  try {
    id = readFileSync(cidfile, "utf8").trim();
    rmSync(cidfile, { force: true });
  } catch {
    /* it was never made, so there is none to remove */
  }
  if (!/^[0-9a-f]{64}$/.test(id)) return false;
  spawn(docker, ["rm", "-f", id], { stdio: "ignore", windowsHide: true, detached: true }).on("error", () => undefined).unref();
  return true;
}
