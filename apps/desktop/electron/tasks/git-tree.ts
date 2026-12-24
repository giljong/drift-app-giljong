/**
 * What a task changed, measured from the working tree instead of taken from the
 * AI's word: a snapshot when the task starts, compared when it reports.
 * Folders without git fall back to file size + mtime.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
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

async function statId(file: string): Promise<string> {
  try {
    const st = await stat(file);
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
  for (const f of list) {
    const id = await statId(path.join(root, f));
    if (id === "gone") files[f] = "gone";
    else present.push(f);
  }
  // Content ids, not mtimes: a file rewritten with the same content is unchanged.
  const ids = present.length
    ? (await git(root, ["hash-object", "--no-filters", "--stdin-paths"], `${present.join("\n")}\n`))?.trim().split("\n")
    : [];
  for (const [i, f] of present.entries()) {
    files[f] = ids && ids.length === present.length ? ids[i]!.trim() : await statId(path.join(root, f));
  }
  return { git: true, head, files };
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
      const now = (await git(root, ["rev-parse", "--verify", "--quiet", `${to.head}:${f}`]))?.trim();
      if (now && now === from.files[f]) out.delete(f);
    }
  }
  return [...out].sort();
}

/** Added + removed lines, or undefined when it cannot be told apart from older edits. */
export async function changedLines(cwd: string, from: TreeSnapshot, files: string[]): Promise<number | undefined> {
  if (!from.git || !from.head || !files.length || files.length > 50) return undefined;
  if (files.some((f) => from.files[f])) return undefined;
  const root = (await gitRootOf(cwd)) ?? cwd;
  const out = await git(root, ["diff", "--numstat", "-z", "--no-renames", from.head, "--", ...files]);
  if (out === null) return undefined;
  let total = 0;
  const seen = new Set<string>();
  for (const row of out.split("\0")) {
    const m = row.match(/^(\d+|-)\t(\d+|-)\t([\s\S]+)$/);
    if (!m) continue;
    seen.add(m[3]!);
    if (m[1] === "-") return undefined; // binary
    total += Number(m[1]) + Number(m[2]);
  }
  for (const f of files) {
    if (seen.has(f)) continue;
    try {
      total += (await readFile(path.join(root, f), "utf8")).split("\n").length;
    } catch {
      /* gone and never committed */
    }
  }
  return total;
}
