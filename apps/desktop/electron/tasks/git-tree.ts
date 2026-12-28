/**
 * What a task changed, measured from the working tree instead of taken from the
 * AI's word: a snapshot when the task starts, compared when it reports.
 * Folders without git fall back to file size + mtime.
 */
import { lstat, readdir, readFile, readlink, realpath } from "node:fs/promises";
import path from "node:path";
import type { FileChange } from "../../src/shared/qa-plan";
import { changedBetween, type TreeSnapshot } from "../../src/shared/task-core";
import { parsePorcelain } from "../git-changes";
import { gitOut } from "../git-worker";

const MAX_FILES = 5_000;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", ".cache", "coverage", "target", "__pycache__", ".venv", "venv"]);

function git(cwd: string, args: string[], input?: string): Promise<string | null> {
  return gitOut(cwd, ["-c", "core.quotepath=off", ...args], { input, maxBuffer: 64 * 1024 * 1024 });
}

export async function gitRootOf(cwd: string): Promise<string | null> {
  const out = (await git(cwd, ["rev-parse", "--show-toplevel"]))?.trim();
  return out ? path.resolve(out) : null;
}

/** Whether a link, or a file, stands where a folder of this path was: the file itself is gone then, whatever is behind the link. */
async function cutOff(root: string, f: string): Promise<boolean> {
  for (let d = path.dirname(f); d !== "." && d !== path.dirname(d); d = path.dirname(d)) {
    const st = await lstat(path.join(root, d)).catch(() => null);
    if (st && !st.isDirectory()) return true;
  }
  return false;
}

/** What a file says. A link is only where it points to: what is there may lie outside, and belongs to nobody here. */
async function contentOf(root: string, f: string, max = Infinity): Promise<string | null> {
  const file = path.join(root, f);
  try {
    if (await cutOff(root, f)) return null;
    const st = await lstat(file);
    if (st.isSymbolicLink()) return await readlink(file);
    return st.isFile() && st.size <= max ? await readFile(file, "utf8") : null;
  } catch {
    return null;
  }
}

async function statId(file: string): Promise<string> {
  try {
    const st = await lstat(file);
    if (st.isSymbolicLink()) return `link:${await readlink(file)}`;
    return `${st.size}:${Math.round(st.mtimeMs)}`;
  } catch {
    return "gone";
  }
}

type Walked = { files: Record<string, string>; repos: string[]; cut: boolean };
const MAX_REPOS = 80;
const MAX_DEPTH = 8;

/**
 * Every file of a folder without git, the nearest first. A repository in it is only named: git knows
 * more about it than sizes and times, commits included.
 */
async function walk(root: string): Promise<Walked> {
  const out: Walked = { files: {}, repos: [], cut: false };
  let count = 0;
  let level = [""];
  for (let depth = 0; level.length && !out.cut; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      const entries = await readdir(path.join(root, dir), { withFileTypes: true }).catch(() => null);
      if (!entries) {
        if (dir) out.cut = true;
        continue;
      }
      if (dir && entries.some((e) => e.name === ".git")) {
        if (out.repos.length < MAX_REPOS) out.repos.push(dir);
        else out.cut = true;
        continue;
      }
      for (const e of entries) {
        const f = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (SKIP_DIRS.has(e.name)) continue;
          if (depth < MAX_DEPTH) next.push(f);
          else out.cut = true;
        } else if (e.isFile()) {
          if (++count > MAX_FILES) out.cut = true;
          else out.files[f] = await statId(path.join(root, f));
        }
      }
    }
    level = next;
  }
  return out;
}

/** The other folders of this repository (`git worktree`), named from `root`. */
async function linkedTo(root: string): Promise<string[]> {
  const out = (await git(root, ["worktree", "list", "--porcelain", "-z"])) ?? "";
  // Older versions of git cannot separate with NUL.
  const list = out ? out.split("\0") : ((await git(root, ["worktree", "list", "--porcelain"])) ?? "").split("\n");
  const here = await realpath(root).catch(() => root);
  const dirs: string[] = [];
  for (const l of list) {
    if (!l.startsWith("worktree ")) continue;
    const real = await realpath(l.slice(9)).catch(() => "");
    if (real && real !== here) dirs.push(path.relative(here, real).replace(/\\/g, "/"));
  }
  return dirs.slice(0, MAX_REPOS);
}

/** Repositories within a repository that are none of its worktrees: submodules, and those git leaves out or shows as one folder. */
async function innerOf(root: string): Promise<Map<string, NonNullable<TreeSnapshot["kind"]>>> {
  const isRepo = async (d: string): Promise<boolean> => (await lstat(path.join(root, d, ".git")).catch(() => null)) !== null;
  const [status, ignored, modules] = await Promise.all([
    git(root, ["ls-files", "-z", "--others", "--exclude-standard", "--directory", "--no-empty-directory"]),
    git(root, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]),
    (await lstat(path.join(root, ".gitmodules")).catch(() => null)) ? git(root, ["config", "-z", "-f", ".gitmodules", "--get-regexp", "\\.path$"]) : null,
  ]);
  const found = new Map<string, NonNullable<TreeSnapshot["kind"]>>();
  const sure = (modules ?? "").split("\0").map((l) => l.slice(l.indexOf("\n") + 1)).filter(Boolean);
  const foldersOf = (out: string | null, kind: "loose" | "ignored") => (out ?? "").split("\0").filter((d) => d.endsWith("/")).map((d) => ({ d: d.slice(0, -1), kind }));
  for (const d of sure) if (await isRepo(d)) found.set(d, "module");
  // Only where git itself stops looking, and a little below that: the rest of the tree has none.
  let level = [...foldersOf(status, "loose"), ...foldersOf(ignored, "ignored")].filter(({ d }) => !SKIP_DIRS.has(path.posix.basename(d))).slice(0, 400);
  for (let depth = 0; depth < 3 && level.length && found.size < MAX_REPOS; depth++) {
    const next: typeof level = [];
    for (const { d, kind } of level) {
      if (found.has(d)) continue;
      if (await isRepo(d)) { found.set(d, kind); continue; }
      const entries = await readdir(path.join(root, d), { withFileTypes: true }).catch(() => []);
      if (next.length < 400) for (const e of entries) if (e.isDirectory() && !SKIP_DIRS.has(e.name)) next.push({ d: `${d}/${e.name}`, kind });
    }
    level = next;
  }
  return found;
}

async function eachOf<T, R>(list: T[], fn: (x: T) => Promise<R>, wide = 6): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(wide, list.length) }, async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i]!);
    }
  }));
  return out;
}

/** The folder as it is now. `alone`: a worktree of the task's own, where the other folders of the repository are not its work. */
export async function takeSnapshot(cwd: string, alone = false, also: string[] = []): Promise<TreeSnapshot> {
  const at = Date.now();
  const root = await gitRootOf(cwd);
  const [linked, kinds, current] = await Promise.all([
    root ? linkedTo(root) : [] as string[],
    root ? innerOf(root) : new Map<string, NonNullable<TreeSnapshot["kind"]>>(),
    root ? snapshotOf(root) : null,
  ]);
  const inner = root ? [...kinds.keys()].filter((r) => !linked.includes(r)).slice(0, MAX_REPOS) : [];
  const more: string[] = [];
  if (root) for (const r of also) if (!r.startsWith("..") && !inner.includes(r) && (alone || !linked.includes(r)) && (await lstat(path.join(root, r, ".git")).catch(() => null))) more.push(r);
  const found: Walked = root ? { files: {}, repos: [...(alone ? [] : linked), ...inner, ...more], cut: false } : await walk(cwd);
  const own = current ?? { git: false, head: "", files: found.files };
  const states = await eachOf(found.repos, async (r) => [r, { ...(await snapshotOf(path.join(root ?? cwd, r))), ...(linked.includes(r) ? { linked: true as const } : kinds.has(r) ? { kind: kinds.get(r)! } : more.includes(r) ? { kind: "ignored" as const, deep: true as const } : {}) }] as const);
  return { ...own, at, ...(root ? { inner: true as const } : {}), repos: Object.fromEntries(states), ...(found.cut || own.cut ? { cut: true as const } : {}) };
}

/** NUL-delimited v2 keeps HEAD, branch and paths in the same Git observation.
 * Only split metadata fields: even the first byte of a name can be a space. */
export function snapshotStatus(raw: string) {
  const records = raw.split("\0");
  const names = new Set<string>();
  let head: string | undefined, branch: string | undefined;
  for (let i = 0; i < records.length; i++) {
    const row = records[i]!;
    if (row.startsWith("# branch.oid ")) {
      head = row.slice(13);
      if (head === "(initial)") head = "";
      else if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) return null;
    } else if (row.startsWith("# branch.head ")) {
      branch = row.slice(14);
      if (branch === "(detached)") branch = "";
    } else if (row && !row.startsWith("# ")) {
      const fields = row.startsWith("? ") ? 1 : row.startsWith("1 ") ? 8 : row.startsWith("2 ") ? 9 : row.startsWith("u ") ? 10 : 0;
      if (!fields) return null;
      let pos = 0;
      for (let n = 0; n < fields; n++) {
        pos = row.indexOf(" ", pos) + 1;
        if (!pos) return null;
      }
      const name = row.slice(pos);
      if (!name) return null;
      if (!name.endsWith("/")) names.add(name);
      if (fields === 9) {
        const old = records[++i];
        if (!old) return null;
        names.add(old);
      }
    }
  }
  return head === undefined || branch === undefined ? null : { head, branch, names, cut: false };
}

async function readStatus(root: string) {
  const raw = await git(root, ["status", "--porcelain=v2", "--branch", "--no-ahead-behind", "-z", "-uall"]);
  const parsed = raw && snapshotStatus(raw);
  if (parsed) return parsed;
  // Keep the old path for versions without v2 or unknown record formats.
  const head = (await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]))?.trim() ?? "";
  const [status, branch] = await Promise.all([
    git(root, ["status", "--porcelain=v1", "-z", "-uall"]),
    git(root, ["branch", "--show-current"]),
  ]);
  const names = new Set<string>();
  for (const r of parsePorcelain(status ?? "")) {
    // A folder is a repository of its own, which is looked at as one.
    if (!r.path.endsWith("/")) names.add(r.path);
    if (r.oldPath) names.add(r.oldPath);
  }
  return { head, branch, names, cut: status === null };
}

async function snapshotOf(root: string): Promise<TreeSnapshot> {
  const { head, branch, names, cut } = await readStatus(root);
  const list = [...names].sort().slice(0, MAX_FILES);
  const files: Record<string, string> = {};
  const present: string[] = [];
  const runs = new Set<string>();
  for (const f of list) {
    const id = (await cutOff(root, f)) ? "gone" : await statId(path.join(root, f));
    if (id === "gone" || id.startsWith("link:")) files[f] = id;
    else present.push(f);
    if (id === "gone") continue;
    const st = await lstat(path.join(root, f)).catch(() => null);
    if (process.platform !== "win32" && st?.isFile() && st.mode & 0o100) runs.add(f);
  }
  // Content ids, not mtimes: a file rewritten with the same content is unchanged.
  const ids = present.length
    ? (await git(root, ["hash-object", "--no-filters", "--stdin-paths"], `${present.join("\n")}\n`))?.trim().split("\n")
    : [];
  for (const [i, f] of present.entries()) {
    files[f] = `${ids && ids.length === present.length ? ids[i]!.trim() : await statId(path.join(root, f))}${runs.has(f) ? ":x" : ""}`;
  }
  return {
    git: true, head, files, ...(process.platform === "win32" ? {} : { modes: true }), ...(branch?.trim() ? { branch: branch.trim() } : {}),
    // Not read is not "clean".
    ...(cut || names.size > MAX_FILES ? { cut: true as const } : {}),
  };
}

/** `git diff` with nothing. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const inside = (repo: string, f: string): string => (repo ? `${repo}/${f}` : f);
/** Where the paths of a snapshot start. */
const topOf = async (cwd: string, git: boolean): Promise<string> => (git ? ((await gitRootOf(cwd)) ?? cwd) : cwd);
const hasCommit = async (root: string, id: string): Promise<boolean> => id === EMPTY_TREE || (await git(root, ["cat-file", "-e", `${id}^{commit}`])) !== null;

/** How a repository was at that time, from its own history: for one that was not looked at then. `guess`: its files then are not known. */
type Base = TreeSnapshot & { guess?: true };
async function baseAt(root: string, at: number): Promise<Base> {
  // Git counts in seconds: a commit of the same second may be the task's own.
  const head = at ? (await git(root, ["rev-list", "-1", `--before=${Math.floor(at / 1000) - 1}`, "HEAD"]))?.trim() : "";
  return { git: true, head: head || EMPTY_TREE, files: {}, at, guess: true };
}

/** What a repository of the folder (`repo`; "" = the folder itself) is compared with. */
async function baseOf(top: string, repo: string, from: TreeSnapshot, deep = false): Promise<Base> {
  const root = path.join(top, repo);
  const was = repo ? from.repos?.[repo] : from;
  if (!was && (deep || (repo.split("/").length > 3 && !repo.startsWith("..") && from.git && !(await linkedTo(top)).includes(repo)))) return baseAt(root, from.at ?? 0);
  // Earlier versions did not look for a repository within a repository: that it is missing says nothing.
  if (!was && repo && from.git && !from.inner && !repo.startsWith("..") && !(await linkedTo(top)).includes(repo)) return baseAt(root, from.at ?? 0);
  if (was?.git && was.head && (await hasCommit(root, was.head))) return was;
  // Its first commit came later. What lay there before is known by content.
  if (was?.git && !was.head) return { ...was, head: EMPTY_TREE };
  // Rewritten so that the commit is gone: the last one before the task.
  if (was?.git) return { ...(await baseAt(root, from.at ?? 0)), files: was.files };
  // Not there when the task began, as far as that is known.
  if (from.repos && !from.cut) {
    // Another folder of the same repository: what its branch added.
    if (from.git && from.head && (await hasCommit(root, from.head))) return { git: true, head: (await git(root, ["merge-base", from.head, "HEAD"]))?.trim() || from.head, files: {} };
    // A copy of something published: only what came on top.
    const origin = (await git(root, ["rev-parse", "--verify", "--quiet", "origin/HEAD"]))?.trim();
    const shared = origin ? (await git(root, ["merge-base", "HEAD", origin]))?.trim() : "";
    return { git: true, head: shared || EMPTY_TREE, files: {} };
  }
  return baseAt(root, from.at ?? 0);
}

/** One repository: what differs from `from`, commits included. */
async function changedIn(root: string, from: Base, to: TreeSnapshot): Promise<string[]> {
  const out = new Set(changedBetween(from, to).filter((f) => !f.endsWith("/")));
  if (from.guess)
    for (const f of [...out]) {
      if (from.files[f]) continue;
      // Uncommitted, and not known since when: its own time says it.
      const st = await lstat(path.join(root, f)).catch(() => null);
      if (st && st.mtimeMs < (from.at ?? 0)) out.delete(f);
    }
  if (from.head !== to.head && from.head && to.head) {
    const names = await git(root, ["diff", "--name-only", "--no-renames", "-z", from.head, to.head]);
    for (const f of (names ?? "").split("\0")) if (f) out.add(f);
    // Dirty before, committed unchanged since: the task did not touch it.
    for (const f of Object.keys(from.files)) {
      if (to.files[f] || !out.has(f)) continue;
      const [mode = "", , blob = ""] = (await git(root, ["ls-tree", to.head, "--", f]))?.trim().split(/\s+/) ?? [];
      const now = mode === "120000" ? `link:${await git(root, ["cat-file", "blob", blob])}` : `${blob}${mode === "100755" ? ":x" : ""}`;
      // Earlier versions did not note whether it can be run.
      if (blob && (now === from.files[f] || (!from.modes && blob === from.files[f]))) out.delete(f);
    }
  }
  return [...out];
}

/**
 * Files that differ between two snapshots of the same folder: commits included, and those of the repositories
 * in it or next to it. Paths start at the folder (at the repository's root, when it is one).
 */
export async function changedFiles(cwd: string, from: TreeSnapshot, to: TreeSnapshot): Promise<string[]> {
  const top = await topOf(cwd, to.git);
  const repos = Object.keys(to.repos ?? {});
  const out = new Set<string>();
  if (to.git) {
    if (from.git) (await changedIn(top, await baseOf(top, "", from), to)).forEach((f) => out.add(f));
    else {
      // The folder became a repository meanwhile: compared as the folder it was.
      const now = (await walk(top)).files;
      for (const f of changedBetween({ ...from, files: from.files }, { ...to, files: now })) out.add(f);
    }
  } else {
    // Earlier versions stopped at that many without saying so.
    const gaps = from.cut || (!from.repos && Object.keys(from.files).length >= MAX_FILES);
    // Seen as plain files before, as a repository now: git has the better answer.
    const mine = (f: string): boolean => !repos.some((r) => f.startsWith(`${r}/`));
    for (const f of changedBetween(from, to)) {
      if (!mine(f)) continue;
      if (gaps && from.files[f] === undefined) {
        const st = await lstat(path.join(top, f)).catch(() => null);
        if (!st || st.mtimeMs < (from.at ?? 0)) continue;
      }
      // Cut off this time: not seen is not gone.
      if (to.cut && to.files[f] === undefined && (await statId(path.join(top, f))) === from.files[f]) continue;
      out.add(f);
    }
  }
  const parts = await eachOf(repos, async (r) => {
    const now = to.repos![r]!;
    const was = from.repos?.[r];
    if (was && was.head === now.head && !changedBetween(was, now).length) return [];
    const base = await baseOf(top, r, from, now.deep);
    const list = await changedIn(path.join(top, r), base, now);
    if (was || from.git) return list.map((f) => inside(r, f));
    // Made a repository from files that were there already.
    const kept = await Promise.all(list.map(async (f) => from.files[inside(r, f)] === undefined || from.files[inside(r, f)] !== (await statId(path.join(top, r, f)))));
    return list.filter((_, i) => kept[i]).map((f) => inside(r, f));
  });
  for (const f of parts.flat()) out.add(f);
  // A whole repository is gone; the other folders of one come and go.
  if (!from.git && !to.cut) for (const r of Object.keys(from.repos ?? {})) if (!to.repos?.[r]) out.add(r);
  return [...out].sort();
}

/** The repository of the folder each of these files is in, the deepest one. */
async function byRepo(top: string, files: string[], isGit: boolean): Promise<Map<string, string[]>> {
  const known = new Map<string, string | null>();
  const repoOf = async (dir: string): Promise<string | null> => {
    if (dir === "." || dir === "" || /^(\.\.\/?)+$/.test(dir)) return isGit ? "" : null;
    const had = known.get(dir);
    if (had !== undefined) return had;
    const r = (await lstat(path.join(top, dir, ".git")).catch(() => null)) ? dir : await repoOf(path.posix.dirname(dir));
    known.set(dir, r);
    return r;
  };
  const out = new Map<string, string[]>();
  for (const f of files) {
    const r = (await repoOf(path.posix.dirname(f))) ?? "-";
    out.set(r, [...(out.get(r) ?? []), r === "" || r === "-" ? f : f.slice(r.length + 1)]);
  }
  return out;
}

/** Runs `fn` for each repository among the files, with what it is compared with; `null`: files that no git knows. */
async function perRepo<T>(cwd: string, from: TreeSnapshot, files: string[], fn: (root: string, base: Base | null, files: string[], repo: string) => Promise<T[]>): Promise<T[]> {
  const top = await topOf(cwd, true);
  const isGit = (await gitRootOf(cwd)) !== null;
  const groups = [...(await byRepo(isGit ? top : cwd, files, isGit))];
  return (await eachOf(groups, async ([r, list]) => {
    const at = isGit ? top : cwd;
    if (r === "-" || (r === "" && !from.git)) return fn(at, null, list, "");
    return fn(path.join(at, r), await baseOf(at, r, from), list, r);
  }, 4)).flat();
}

const MAX_DETAIL_FILES = 200;
const MAX_TEXT = 200_000;

/** Added and removed lines per file of a `git diff -U0`. */
export function parseDiffLines(diff: string): Map<string, { added: string[]; removed: string[]; binary: boolean }> {
  const out = new Map<string, { added: string[]; removed: string[]; binary: boolean }>();
  // -z is not available for patches; quoted names are turned off by the caller.
  for (const part of diff.split(/^diff --git /m).slice(1)) {
    const lines = part.split("\n");
    const cut = lines.findIndex((l) => l.startsWith("@@"));
    const head = cut < 0 ? lines : lines.slice(0, cut);
    const nameOf = (mark: string): string | undefined => {
      const l = head.find((x) => x.startsWith(mark))?.slice(mark.length).replace(/\t$/, "");
      return l && l !== "/dev/null" ? l.slice(2) : undefined;
    };
    const name = nameOf("+++ ") ?? nameOf("--- ") ?? head[0]!.slice(2, 2 + (head[0]!.length - 5) / 2);
    const rec = { added: [] as string[], removed: [] as string[], binary: head.some((l) => /^(Binary files|GIT binary)/.test(l)) };
    for (const l of cut < 0 ? [] : lines.slice(cut)) {
      if (l.startsWith("+")) rec.added.push(l.slice(1).replace(/\r$/, ""));
      else if (l.startsWith("-")) rec.removed.push(l.slice(1).replace(/\r$/, ""));
    }
    out.set(name, rec);
  }
  return out;
}

/** What changed in each file, for deciding which checks it needs (qa-plan.ts). */
export async function changeDetails(cwd: string, from: TreeSnapshot, files: string[]): Promise<FileChange[]> {
  if (files.length > MAX_DETAIL_FILES) return files.map((path) => ({ path }));
  const found = await perRepo(cwd, from, files, async (root, was, mine, repo) => {
    const textOf = async (f: string): Promise<string | undefined> => {
      const text = await contentOf(root, f, 4 * MAX_TEXT);
      return text === null || text.includes("\0") ? undefined : text.slice(0, MAX_TEXT);
    };
    // Dirty before the task: git cannot tell its edits from the older ones.
    const clean = was?.head ? mine.filter((f) => !was.files[f]) : [];
    const diff = was?.head && mine.length
      ? await git(root, ["-c", "core.quotePath=false", "diff", "-U0", "--no-ext-diff", "--no-color", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", was.head, "--", ...mine])
      : null;
    const parsed = diff === null ? null : parseDiffLines(diff);
    // Renamed before the task: its older lines stand under the old name.
    const left = was?.head ? Object.keys(was.files).filter((f) => was.files[f] === "gone").slice(0, 50) : [];
    const older = async (f: string, text: string): Promise<string[]> => {
      // Which of several alike it was cannot be known, least of all once it has been edited: what any of them had counts.
      const all = new Set<string>();
      const now = new Set(text.split(/\r?\n/).map((l) => l.trim()));
      for (const o of left) {
        if (path.extname(o) !== path.extname(f)) continue;
        const lines = ((await git(root, ["show", `${was!.head}:${o}`])) ?? "").slice(0, MAX_TEXT).split(/\r?\n/).filter((l) => l.trim());
        const gone = lines.filter((l) => !now.has(l.trim()));
        if (gone.length * 2 <= lines.length) for (const l of gone) all.add(l);
      }
      return [...all];
    };
    return Promise.all(
      mine.map(async (f): Promise<FileChange> => {
        const text = await textOf(f);
        const base: FileChange = { path: inside(repo, f), ...(text === undefined ? {} : { text }) };
        if (!parsed) return base;
        const d = parsed.get(f);
        if (!clean.includes(f)) {
          const gone = d?.removed.length ? d.removed : left.length && text !== undefined ? await older(f, text) : [];
          return gone.length ? { ...base, gone } : base;
        }
        if (d) return d.binary ? base : { ...base, added: d.added, removed: d.removed };
        // Not in the diff: a new file git does not track yet.
        return text === undefined ? base : { ...base, added: text.split(/\r?\n/), removed: [] };
      })
    );
  });
  const at = new Map(files.map((f, i) => [f, i]));
  return found.sort((x, y) => (at.get(x.path) ?? 0) - (at.get(y.path) ?? 0));
}

/** Which of these files git keeps track of: a new one that it does not may be left over from running something. */
export async function trackedOf(cwd: string, files: string[]): Promise<string[]> {
  return perRepo(cwd, { git: true, head: "", files: {} }, files, async (root, was, mine, repo) => {
    if (!was) return [];
    const list = new Set<string>();
    for (let i = 0; i < mine.length; i += 500) {
      const out = await git(root, ["ls-files", "-z", "--", ...mine.slice(i, i + 500).map((f) => `:(literal)${f}`)]);
      // Not known is not "a leftover".
      for (const f of out === null ? mine.slice(i, i + 500) : out.split("\0")) list.add(f);
    }
    return mine.filter((f) => list.has(f)).map((f) => inside(repo, f));
  });
}

/** Which of these files the project's tests mention by name. */
export async function testedFiles(cwd: string, files: string[]): Promise<string[]> {
  return perRepo(cwd, { git: true, head: "", files: {} }, files, async (root, was, mine, repo) => {
    const names = [...new Set(mine.map((f) => path.posix.basename(f).replace(/\.[^.]+$/, "")))].filter((n) => n.length > 1);
    if (!was || !names.length || names.length > 50) return [];
    const out = await git(root, [
      "grep", "--untracked", "-hoFw", ...names.flatMap((n) => ["-e", n]), "--",
      ":(glob)**/test/**", ":(glob)**/tests/**", ":(glob)**/__tests__/**", ":(glob)**/*.test.*", ":(glob)**/*.spec.*", ":(glob)**/test_*.py", ":(glob)**/*_test.*",
    ]);
    const found = new Set((out ?? "").split(/\r?\n/));
    return mine.filter((f) => found.has(path.posix.basename(f).replace(/\.[^.]+$/, ""))).map((f) => inside(repo, f));
  });
}

/** Where the work stands in git, for whoever takes it over. */
export async function gitPlace(cwd: string): Promise<{ root: string; branch: string; head: string; dirty: number } | null> {
  const root = await gitRootOf(cwd);
  if (!root) return null;
  const [branch, head, status] = await Promise.all([
    git(root, ["branch", "--show-current"]),
    git(root, ["rev-parse", "--short", "--verify", "--quiet", "HEAD"]),
    git(root, ["status", "--porcelain=v1", "-z", "-uall"]),
  ]);
  return { root, branch: branch?.trim() ?? "", head: head?.trim() ?? "", dirty: parsePorcelain(status ?? "").length };
}

export type TaskChange = {
  path: string;
  kind: "new" | "changed" | "gone";
  added?: number;
  removed?: number;
  /** It had uncommitted edits before the task: they show in the diff, too. */
  before?: boolean;
};
export type TaskChanges = { git: boolean; branch: string; files: TaskChange[]; more: number };

const MAX_LISTED = 300;
const MAX_DIFF = 400_000;

/**
 * What is different in the folder since the task began, with the size of each change.
 * `only`: the files its report names. `mine`: leaves out what is known to be somebody else's.
 */
export async function changesSince(cwd: string, from: TreeSnapshot, only?: string[], mine?: (all: string[], to: TreeSnapshot, top: string) => string[], alone = false): Promise<TaskChanges> {
  const to = await takeSnapshot(cwd, alone);
  const root = await topOf(cwd, to.git);
  let all = await changedFiles(cwd, from, to);
  if (mine) all = mine(all, to, root);
  if (only?.length) {
    // Reports name files from the folder of the task, which may lie below the repository's root.
    const own = only.map((f) => (path.isAbsolute(f) ? path.relative(root, f) : f).replace(/\\/g, "/").replace(/^\.\//, ""));
    all = all.filter((f) => own.some((o) => f === o || f.endsWith(`/${o}`)));
  }
  const found = await perRepo(cwd, from, all.slice(0, MAX_LISTED), async (at, was, files, repo) => {
    const inBase = new Set<string>();
    const count = new Map<string, [number, number]>();
    if (was?.head) {
      ((await git(at, ["ls-tree", "-r", "--name-only", "-z", was.head, "--", ...files])) ?? "").split("\0").forEach((f) => f && inBase.add(f));
      for (const l of ((await git(at, ["diff", "--numstat", "-z", "--no-renames", was.head, "--", ...files])) ?? "").split("\0")) {
        const m = /^(\d+)\t(\d+)\t(.+)$/s.exec(l);
        if (m) count.set(m[3]!, [Number(m[1]), Number(m[2])]);
      }
    }
    const before = was?.files ?? from.files;
    return Promise.all(files.map(async (f): Promise<TaskChange> => {
      const size = (await cutOff(at, f)) ? -1 : await lstat(path.join(at, f)).then((s) => s.size, () => -1);
      const had = was ? inBase.has(f) || (before[f] !== undefined && before[f] !== "gone") : before[f] !== undefined;
      const c: TaskChange = { path: inside(repo, f), kind: size < 0 ? "gone" : had ? "changed" : "new", ...(was && before[f] ? { before: true } : {}) };
      const n = count.get(f);
      if (n) [c.added, c.removed] = n;
      else if (c.kind === "new" && size < MAX_DIFF) {
        const text = (await contentOf(at, f)) ?? "\0";
        if (!text.includes("\0")) [c.added, c.removed] = [text ? text.replace(/\n$/, "").split("\n").length : 0, 0];
      }
      return c;
    }));
  });
  return { git: to.git, branch: to.branch ?? "", files: found.sort((a, b) => (a.path < b.path ? -1 : 1)), more: Math.max(0, all.length - MAX_LISTED) };
}

/** One file since the task began. The caller has checked that the file is in the list above. */
export async function diffSince(cwd: string, from: TreeSnapshot, file: string): Promise<{ diff: string; truncated: boolean } | { error: string }> {
  const [r] = await perRepo<{ diff: string; truncated: boolean } | { error: string }>(cwd, from, [file], async (root, was, [f]) => {
    const known = was?.head ? await git(root, ["diff", "--no-ext-diff", "--no-color", "--no-renames", "-U3", was.head, "--", f!]) : "";
    if (known) return [{ diff: known.slice(0, MAX_DIFF), truncated: known.length > MAX_DIFF }];
    // Without git there is nothing to compare with; a new file is all new.
    if (!was && from.files[f!] !== undefined) return [{ error: "no_before" }];
    const text = await contentOf(root, f!);
    if (text === null) return [{ error: "gone" }];
    if (text.includes("\0")) return [{ error: "binary" }];
    const lines = text.replace(/\n$/, "").split("\n");
    const diff = `--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}\n`;
    return [{ diff: diff.slice(0, MAX_DIFF), truncated: diff.length > MAX_DIFF }];
  });
  return r ?? { error: "gone" };
}
