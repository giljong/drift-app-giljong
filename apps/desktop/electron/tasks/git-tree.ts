/**
 * What a task changed, measured from the working tree instead of taken from the
 * AI's word: a snapshot when the task starts, compared when it reports.
 * Folders without git fall back to file size + mtime.
 */
import { lstat, readdir, readFile, readlink } from "node:fs/promises";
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

async function walk(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  let count = 0;
  const visit = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (count >= MAX_FILES) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await visit(full);
      } else if (e.isFile()) {
        count++;
        files[path.relative(root, full).replace(/\\/g, "/")] = await statId(full);
      }
    }
  };
  await visit(root);
  return files;
}

export async function takeSnapshot(cwd: string): Promise<TreeSnapshot> {
  const root = await gitRootOf(cwd);
  if (!root) return { git: false, head: "", files: await walk(cwd) };
  const head = (await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]))?.trim() ?? "";
  const raw = (await git(root, ["status", "--porcelain=v1", "-z", "-uall"])) ?? "";
  const names = new Set<string>();
  for (const r of parsePorcelain(raw)) {
    names.add(r.path);
    if (r.oldPath) names.add(r.oldPath);
  }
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
  return { git: true, head, files, ...(process.platform === "win32" ? {} : { modes: true }) };
}

/** Files that differ between two snapshots of the same folder, commits included. */
export async function changedFiles(cwd: string, from: TreeSnapshot, to: TreeSnapshot): Promise<string[]> {
  const out = new Set(changedBetween(from, to));
  if (from.git && to.git && from.head !== to.head && from.head && to.head) {
    const root = (await gitRootOf(cwd)) ?? cwd;
    const names = await git(root, ["diff", "--name-only", "-z", from.head, to.head]);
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
  return [...out].sort();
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
  const root = from.git ? ((await gitRootOf(cwd)) ?? cwd) : cwd;
  const textOf = async (f: string): Promise<string | undefined> => {
    const text = await contentOf(root, f, 4 * MAX_TEXT);
    return text === null || text.includes("\0") ? undefined : text.slice(0, MAX_TEXT);
  };
  // Dirty before the task: git cannot tell its edits from the older ones.
  const clean = from.git && from.head ? files.filter((f) => !from.files[f]) : [];
  const diff = clean.length
    ? await git(root, ["-c", "core.quotePath=false", "diff", "-U0", "--no-ext-diff", "--no-color", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", from.head, "--", ...clean])
    : null;
  const parsed = diff === null ? null : parseDiffLines(diff);
  return Promise.all(
    files.map(async (f): Promise<FileChange> => {
      const text = await textOf(f);
      const base: FileChange = { path: f, ...(text === undefined ? {} : { text }) };
      if (!parsed || !clean.includes(f)) return base;
      const d = parsed.get(f);
      if (d) return d.binary ? base : { ...base, added: d.added, removed: d.removed };
      // Not in the diff: a new file git does not track yet.
      return text === undefined ? base : { ...base, added: text.split(/\r?\n/), removed: [] };
    })
  );
}

/** Which of these files the project's tests mention by name. */
export async function testedFiles(cwd: string, files: string[]): Promise<string[]> {
  const root = await gitRootOf(cwd);
  const names = [...new Set(files.map((f) => path.posix.basename(f).replace(/\.[^.]+$/, "")))].filter((n) => n.length > 1);
  if (!root || !names.length || names.length > 50) return [];
  const out = await git(root, [
    "grep", "--untracked", "-hoFw", ...names.flatMap((n) => ["-e", n]), "--",
    ":(glob)**/test/**", ":(glob)**/tests/**", ":(glob)**/__tests__/**", ":(glob)**/*.test.*", ":(glob)**/*.spec.*", ":(glob)**/test_*.py", ":(glob)**/*_test.*",
  ]);
  const found = new Set((out ?? "").split(/\r?\n/));
  return files.filter((f) => found.has(path.posix.basename(f).replace(/\.[^.]+$/, "")));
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

/** What is different in the folder since the task began, with the size of each change. */
export async function changesSince(cwd: string, from: TreeSnapshot, only?: string[]): Promise<TaskChanges> {
  const to = await takeSnapshot(cwd);
  const root = from.git ? ((await gitRootOf(cwd)) ?? cwd) : cwd;
  let all = await changedFiles(cwd, from, to);
  if (only?.length) {
    // Reports name files from the folder of the task, which may lie below the repository's root.
    const own = only.map((f) => (path.isAbsolute(f) ? path.relative(root, f) : f).replace(/\\/g, "/").replace(/^\.\//, ""));
    all = all.filter((f) => own.some((o) => f === o || f.endsWith(`/${o}`)));
  }
  const files = all.slice(0, MAX_LISTED);
  const inBase = new Set<string>();
  const count = new Map<string, [number, number]>();
  if (from.git && from.head && files.length) {
    ((await git(root, ["ls-tree", "-r", "--name-only", "-z", from.head, "--", ...files])) ?? "").split("\0").forEach((f) => f && inBase.add(f));
    for (const l of ((await git(root, ["diff", "--numstat", "-z", "--no-renames", from.head, "--", ...files])) ?? "").split("\0")) {
      const m = /^(\d+)\t(\d+)\t(.+)$/s.exec(l);
      if (m) count.set(m[3]!, [Number(m[1]), Number(m[2])]);
    }
  }
  const out = await Promise.all(files.map(async (f): Promise<TaskChange> => {
    const size = (await cutOff(root, f)) ? -1 : await lstat(path.join(root, f)).then((s) => s.size, () => -1);
    const had = from.git ? inBase.has(f) || (from.files[f] !== undefined && from.files[f] !== "gone") : from.files[f] !== undefined;
    const c: TaskChange = { path: f, kind: size < 0 ? "gone" : had ? "changed" : "new", ...(from.git && from.files[f] ? { before: true } : {}) };
    const n = count.get(f);
    if (n) [c.added, c.removed] = n;
    else if (c.kind === "new" && size < MAX_DIFF) {
      const text = (await contentOf(root, f)) ?? "\0";
      if (!text.includes("\0")) [c.added, c.removed] = [text ? text.replace(/\n$/, "").split("\n").length : 0, 0];
    }
    return c;
  }));
  const branch = from.git ? ((await git(root, ["branch", "--show-current"]))?.trim() ?? "") : "";
  return { git: from.git, branch, files: out, more: all.length - files.length };
}

/** One file since the task began. The caller has checked that the file is in the list above. */
export async function diffSince(cwd: string, from: TreeSnapshot, file: string): Promise<{ diff: string; truncated: boolean } | { error: string }> {
  const root = from.git ? ((await gitRootOf(cwd)) ?? cwd) : cwd;
  const known = from.git && from.head ? await git(root, ["diff", "--no-ext-diff", "--no-color", "--no-renames", "-U3", from.head, "--", file]) : "";
  if (known) return { diff: known.slice(0, MAX_DIFF), truncated: known.length > MAX_DIFF };
  // Without git there is nothing to compare with; a new file is all new.
  if (!from.git && from.files[file] !== undefined) return { error: "no_before" };
  const text = await contentOf(root, file);
  if (text === null) return { error: "gone" };
  if (text.includes("\0")) return { error: "binary" };
  const lines = text.replace(/\n$/, "").split("\n");
  const diff = `--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join("\n")}\n`;
  return { diff: diff.slice(0, MAX_DIFF), truncated: diff.length > MAX_DIFF };
}
