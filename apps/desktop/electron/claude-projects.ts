/**
 * Claude project / worktree discovery and git helpers for the Sessions rail.
 * Sources: ~/.claude.json projects + optional board Claude cwds.
 */
import { execFile } from "node:child_process";
import {
  existsSync,
  openSync,
  readSync,
  closeSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  statSync,
  unlinkSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitOut as git } from "./git-worker";

export type ClaudeProjectFolder = {
  path: string;
  branch?: string;
  /** Parent repo path when this folder is a linked worktree. */
  worktreeOf?: string;
  changes?: number;
  ahead?: number;
  behind?: number;
  /** The branch tracks a remote branch (ahead/behind are relative to it). */
  upstream?: boolean;
  /** Short commit id when HEAD is detached. */
  detachedAt?: string;
  /** A rebase / merge / cherry-pick / revert left in progress in this worktree. */
  op?: GitOp;
  trusted?: boolean;
  /** Present in ~/.claude.json — can be removed from the list. */
  listedInClaude?: boolean;
};

export type GitOp = {
  kind: "rebase" | "merge" | "cherry-pick" | "revert";
  step?: number;
  total?: number;
};

export type GitStatusSummary = {
  changes: number;
  head: string | null;
  oid: string | null;
  upstream: boolean;
  ahead?: number;
  behind?: number;
};

export type ClaudeTranscriptSession = {
  id: string;
  cwd: string;
  title: string;
  at: number;
};

const SESSION_LIMIT = 150;
const HEAD_BYTES = 256 * 1024;

function claudeJsonPath(): string {
  return path.join(os.homedir(), ".claude.json");
}

function claudeProjectsDir(): string {
  return path.join(os.homedir(), ".claude", "projects");
}

function normPath(p: string): string {
  return path.resolve(p).toLowerCase();
}

type GitPlace = { root: string; gitDir: string };
const NO_GIT_TTL_MS = 30_000;
const places = new Map<string, { at: number; place: GitPlace | null }>();

/**
 * Repo root and git dir of a folder. They almost never move, so the answer is
 * kept while the git dir exists; "not a repository" is asked again after 30 s.
 */
async function gitPlace(cwd: string): Promise<GitPlace | null> {
  const key = normPath(cwd);
  const hit = places.get(key);
  if (hit) {
    if (hit.place ? existsSync(hit.place.gitDir) : Date.now() - hit.at < NO_GIT_TTL_MS && !existsSync(path.join(cwd, ".git"))) {
      return hit.place;
    }
  }
  const out = await git(cwd, ["rev-parse", "--show-toplevel", "--absolute-git-dir"]);
  const [root, gitDir] = (out ?? "").split(/\r?\n/).map((l) => l.trim());
  const place = root && gitDir && existsSync(root) ? { root: path.resolve(root), gitDir: path.resolve(gitDir) } : null;
  places.set(key, { at: Date.now(), place });
  return place;
}

function parsePorcelainWorktrees(
  out: string,
  rootPath: string
): Array<{ path: string; branch: string; worktreeOf?: string }> {
  const results: Array<{ path: string; branch: string; worktreeOf?: string }> =
    [];
  for (const block of out.split(/\r?\n\r?\n/)) {
    const wt = block.match(/^worktree (.+)$/m)?.[1];
    if (!wt) continue;
    const branch =
      block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? "(detached)";
    const resolved = path.resolve(wt);
    const isRoot = normPath(resolved) === normPath(rootPath);
    results.push({
      path: resolved,
      branch,
      worktreeOf: isRoot ? undefined : rootPath,
    });
  }
  return results;
}

/** Parse `git status --porcelain=v2 --branch` output. */
export function parseStatusV2(out: string): GitStatusSummary {
  const ab = out.match(/^# branch\.ab \+(\d+) -(\d+)$/m);
  const oid = out.match(/^# branch\.oid (\S+)$/m)?.[1] ?? null;
  return {
    changes: out.split("\n").filter((l) => l && !l.startsWith("#")).length,
    head: out.match(/^# branch\.head (.+)$/m)?.[1] ?? null,
    oid: oid && oid !== "(initial)" ? oid : null,
    upstream: /^# branch\.upstream /m.test(out),
    ...(ab ? { ahead: Number(ab[1]), behind: Number(ab[2]) } : {}),
  };
}

function readNum(file: string): number | undefined {
  try {
    const n = Number(readFileSync(file, "utf8").trim());
    return Number.isFinite(n) && n > 0 ? n : undefined;
  } catch {
    return undefined;
  }
}

/** Detect an operation left in progress, from the worktree's own git dir. */
export function readGitOp(gitDir: string): GitOp | undefined {
  const at = (name: string) => path.join(gitDir, name);
  for (const dir of ["rebase-merge", "rebase-apply"]) {
    if (!existsSync(at(dir))) continue;
    const merge = dir === "rebase-merge";
    const step = readNum(path.join(at(dir), merge ? "msgnum" : "next"));
    const total = readNum(path.join(at(dir), merge ? "end" : "last"));
    // rebase-apply also backs `git am`; only call it a rebase when it is one.
    if (!merge && !existsSync(path.join(at(dir), "rebasing"))) continue;
    return { kind: "rebase", ...(step && total ? { step, total } : {}) };
  }
  if (existsSync(at("MERGE_HEAD"))) return { kind: "merge" };
  if (existsSync(at("CHERRY_PICK_HEAD"))) return { kind: "cherry-pick" };
  if (existsSync(at("REVERT_HEAD"))) return { kind: "revert" };
  return undefined;
}

async function attachGitMeta(folder: ClaudeProjectFolder): Promise<void> {
  const place = await gitPlace(folder.path);
  if (!place) return;
  const out = await git(folder.path, ["status", "--porcelain=v2", "--branch"]);
  if (out == null) return;
  const st = parseStatusV2(out);
  folder.changes = st.changes;
  folder.upstream = st.upstream;
  if (st.ahead != null) folder.ahead = st.ahead;
  if (st.behind != null) folder.behind = st.behind;
  if (st.head === "(detached)") {
    folder.branch = "(detached)";
    if (st.oid) folder.detachedAt = st.oid.slice(0, 7);
  } else if (st.head && !folder.branch) {
    folder.branch = st.head;
  }
  const op = readGitOp(place.gitDir);
  if (op) folder.op = op;
}

function readClaudeJsonProjects(): Array<{
  path: string;
  trusted: boolean;
  lastStartTime: number;
}> {
  try {
    const raw = JSON.parse(readFileSync(claudeJsonPath(), "utf8")) as {
      projects?: Record<
        string,
        { hasTrustDialogAccepted?: boolean; lastStartTime?: number }
      >;
    };
    const projects = raw.projects || {};
    return Object.entries(projects)
      .filter(([p]) => existsSync(p))
      .map(([p, v]) => ({
        path: path.resolve(p),
        trusted: !!v.hasTrustDialogAccepted,
        lastStartTime: v.lastStartTime || 0,
      }))
      .sort((a, b) => b.lastStartTime - a.lastStartTime);
  } catch {
    return [];
  }
}

/** Resolve the main worktree / repo root for a path (or null if not git). */
export async function resolveGitRoot(
  cwd: string
): Promise<string | null> {
  const out = await git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!out) return null;
  const root = out.trim();
  return root && existsSync(root) ? path.resolve(root) : null;
}

export function worktreeTargetDir(repo: string, branch: string): string {
  const safe = branch.replace(/[\\/]/g, "-");
  return path.join(
    path.dirname(repo),
    `${path.basename(repo)}.worktrees`,
    safe
  );
}

/**
 * List Claude-known folders + extra board cwds, expanded with worktrees.
 */
export function listClaudeProjectFolders(
  extraCwds: string[] = []
): Promise<ClaudeProjectFolder[]> {
  // Several cards finishing together ask for the same list.
  const key = JSON.stringify(extraCwds);
  const running = listing.get(key);
  if (running) return running;
  const next = readProjectFolders(extraCwds).finally(() => listing.delete(key));
  listing.set(key, next);
  return next;
}

const listing = new Map<string, Promise<ClaudeProjectFolder[]>>();

async function readProjectFolders(extraCwds: string[]): Promise<ClaudeProjectFolder[]> {
  const fromJson = readClaudeJsonProjects();
  const seen = new Map<string, ClaudeProjectFolder>();

  for (const e of fromJson) {
    seen.set(normPath(e.path), {
      path: e.path,
      trusted: e.trusted,
      listedInClaude: true,
    });
  }

  for (const raw of extraCwds) {
    if (!raw || typeof raw !== "string") continue;
    const p = path.resolve(raw);
    if (!existsSync(p)) continue;
    const key = normPath(p);
    if (!seen.has(key)) {
      seen.set(key, { path: p });
    }
  }

  // For every path that is (or is inside) a git repo, expand worktrees from the root.
  const rootPaths: string[] = [];
  const resolved = await Promise.all(
    [...seen.values()].map(async (folder) => (await gitPlace(folder.path))?.root ?? null)
  );
  for (const root of resolved) {
    if (root && !rootPaths.some((r) => normPath(r) === normPath(root))) {
      rootPaths.push(root);
    }
  }

  for (const root of rootPaths) {
    const out = await git(root, ["worktree", "list", "--porcelain"]);
    if (!out) {
      // Still keep the folder even if worktree list fails
      const key = normPath(root);
      if (!seen.has(key)) seen.set(key, { path: root });
      continue;
    }
    for (const wt of parsePorcelainWorktrees(out, root)) {
      const key = normPath(wt.path);
      const existing = seen.get(key);
      if (existing) {
        existing.branch = wt.branch;
        if (wt.worktreeOf) existing.worktreeOf = wt.worktreeOf;
      } else {
        seen.set(key, {
          path: wt.path,
          branch: wt.branch,
          worktreeOf: wt.worktreeOf,
          listedInClaude: false,
        });
      }
    }
    // Ensure root entry has branch from HEAD if missing
    const rootEntry = seen.get(normPath(root));
    if (rootEntry && !rootEntry.branch) {
      const head = await git(root, ["branch", "--show-current"]);
      if (head?.trim()) rootEntry.branch = head.trim();
    }
  }

  const all = [...seen.values()];
  await Promise.all(all.map((f) => attachGitMeta(f)));
  return all;
}

/**
 * Remove a folder from Claude’s project index (~/.claude.json).
 * Does not delete anything on disk or any conversation transcripts.
 */
export function forgetClaudeProject(
  folderPath: string
): { ok: true; removed: string[] } | { error: string } {
  const target = path.resolve(folderPath.trim());
  if (!target) return { error: "Folder path is required" };
  const file = claudeJsonPath();
  if (!existsSync(file)) {
    return { error: "Claude project list not found (~/.claude.json)" };
  }
  let raw: {
    projects?: Record<string, unknown>;
    [key: string]: unknown;
  };
  try {
    raw = JSON.parse(readFileSync(file, "utf8")) as typeof raw;
  } catch {
    return { error: "Could not read ~/.claude.json" };
  }
  const projects = raw.projects;
  if (!projects || typeof projects !== "object") {
    return { error: "No projects in ~/.claude.json" };
  }
  const removed: string[] = [];
  for (const key of Object.keys(projects)) {
    try {
      if (normPath(key) === normPath(target)) {
        delete projects[key];
        removed.push(key);
      }
    } catch {
      /* ignore bad keys */
    }
  }
  if (!removed.length) {
    return {
      error:
        "This folder is not in Claude’s project list (it may only be on the board or a git worktree).",
    };
  }
  try {
    writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : String(err),
    };
  }
  return { ok: true, removed };
}

export async function listLocalBranches(
  repo: string
): Promise<{ branches: string[]; current: string | null }> {
  const root = (await resolveGitRoot(repo)) || repo;
  const out = await git(root, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname:short)%09%(HEAD)",
    "refs/heads",
  ]);
  if (out == null) return { branches: [], current: null };
  const branches: string[] = [];
  let current: string | null = null;
  for (const line of out.split("\n")) {
    const [name, head] = line.split("\t");
    if (!name?.trim()) continue;
    branches.push(name.trim());
    if (head?.trim() === "*") current = name.trim();
  }
  if (!current) {
    const show = await git(root, ["branch", "--show-current"]);
    current = show?.trim() || null;
  }
  return { branches, current };
}

export function previewWorktreePath(
  repo: string,
  branch: string
): { path: string } | { error: string } {
  const b = String(branch || "").trim();
  if (!b) return { error: "Branch name is required" };
  if (b.startsWith("-")) {
    return { error: `Invalid branch name: ${b}` };
  }
  const dir = worktreeTargetDir(repo, b);
  return { path: dir };
}

export async function addWorktree(
  repo: string,
  branch: string,
  baseRef?: string
): Promise<{ path: string } | { error: string }> {
  const b = String(branch || "").trim();
  if (!b) return { error: "Branch name is required" };
  if (b.startsWith("-")) {
    return { error: `Invalid branch name: ${b}` };
  }
  const root = (await resolveGitRoot(repo)) || path.resolve(repo);
  const check = await git(root, ["check-ref-format", "--branch", b]);
  if (check == null) {
    return { error: `Invalid branch name: ${b}` };
  }
  const dir = worktreeTargetDir(root, b);
  if (existsSync(dir)) {
    return { error: `Folder already exists: ${dir}` };
  }
  const exists =
    (await git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${b}`])) !=
    null;
  const base = (baseRef || "HEAD").trim() || "HEAD";

  return new Promise((resolve) => {
    const args = exists
      ? ["worktree", "add", dir, b]
      : ["worktree", "add", "-b", b, dir, base];
    execFile(
      "git",
      ["-C", root, ...args],
      { windowsHide: true },
      (err, _out, stderr) => {
        if (err) {
          resolve({
            error: String(stderr || err.message || "worktree add failed").trim(),
          });
          return;
        }
        resolve({ path: dir });
      }
    );
  });
}

export async function removeWorktree(
  worktreePath: string
): Promise<{ ok: true } | { error: string }> {
  const wt = path.resolve(worktreePath);
  if (!existsSync(wt)) {
    return { error: `Path not found: ${wt}` };
  }
  // The first one listed is the main folder; asked from inside a worktree, git's "top level" is that worktree itself.
  const root = (await git(wt, ["worktree", "list", "--porcelain"]))?.match(/^worktree (.+)$/m)?.[1];
  if (!root) return { error: "Not a git worktree" };
  if (normPath(root) === normPath(realpathSync(wt))) {
    return { error: "Cannot remove the main worktree" };
  }
  const dirty = await git(wt, ["status", "--porcelain"]);
  if (dirty == null) {
    return { error: "Could not read worktree status" };
  }
  if (dirty.trim()) {
    return {
      error:
        "Worktree has uncommitted changes. Commit or stash them first, then remove.",
    };
  }
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", root, "worktree", "remove", wt],
      { windowsHide: true },
      (err, _out, stderr) => {
        if (err) {
          resolve({
            error: String(
              stderr || err.message || "worktree remove failed"
            ).trim(),
          });
          return;
        }
        resolve({ ok: true });
      }
    );
  });
}

function headLines(file: string, bytes = HEAD_BYTES): string[] {
  const fd = openSync(file, "r");
  try {
    const size = statSync(file).size;
    const buf = Buffer.alloc(Math.min(bytes, size));
    readSync(fd, buf, 0, buf.length, 0);
    return buf.toString("utf8").split("\n").slice(0, -1);
  } finally {
    closeSync(fd);
  }
}

function parseJsonLine(line: string): Record<string, unknown> | null {
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function realPrompt(t: unknown): string | null {
  if (typeof t !== "string") return null;
  const s = t.trim();
  if (!s || s.startsWith("<")) return null;
  return s.replace(/\s+/g, " ").slice(0, 120);
}

function newestTranscriptFiles(
  root: string,
  match: (name: string) => boolean,
  depth: number
): Array<{ p: string; at: number }> {
  const out: Array<{ p: string; at: number }> = [];
  const walk = (dir: string, d: number) => {
    let ents: import("node:fs").Dirent[] = [];
    try {
      ents = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      const name = String(ent.name);
      const p = path.join(dir, name);
      if (ent.isDirectory() && d > 0) walk(p, d - 1);
      else if (ent.isFile() && match(name)) {
        try {
          out.push({ p, at: statSync(p).mtimeMs });
        } catch {
          /* skip */
        }
      }
    }
  };
  walk(root, depth);
  return out.sort((a, b) => b.at - a.at).slice(0, SESSION_LIMIT);
}

export function listClaudeTranscripts(): ClaudeTranscriptSession[] {
  const root = claudeProjectsDir();
  if (!existsSync(root)) return [];
  return newestTranscriptFiles(
    root,
    (n) => /^[0-9a-f-]{36}\.jsonl$/i.test(n),
    1
  )
    .map(({ p, at }) => {
      let cwd = "";
      let title: string | null = null;
      for (const j of headLines(p).map(parseJsonLine)) {
        if (!j) continue;
        if (!cwd && typeof j.cwd === "string") cwd = j.cwd;
        if (!title && j.type === "user" && !j.isMeta) {
          const message = j.message as
            | { content?: unknown }
            | undefined;
          const c = message?.content;
          if (typeof c === "string") title = realPrompt(c);
          else if (Array.isArray(c)) {
            const textPart = c.find(
              (x): x is { type: string; text?: string } =>
                !!x &&
                typeof x === "object" &&
                (x as { type?: string }).type === "text"
            );
            title = realPrompt(textPart?.text);
          }
        }
        if (cwd && title) break;
      }
      if (!title) return null;
      return {
        id: path.basename(p, ".jsonl"),
        cwd,
        title,
        at,
      };
    })
    .filter((s): s is ClaudeTranscriptSession => !!s);
}

/** Locate ~/.claude/projects/<project>/<sessionId>.jsonl. */
export function findClaudeTranscriptPath(sessionId: string): string | null {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null;
  const root = claudeProjectsDir();
  if (!existsSync(root)) return null;
  try {
    for (const dir of readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const p = path.join(root, String(dir.name), `${sessionId}.jsonl`);
      if (existsSync(p)) return p;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Delete a Claude Code transcript from disk. Irreversible.
 * Refuses invalid ids; returns not_found when the file is already gone.
 */
export function deleteClaudeTranscript(
  sessionId: string
): { ok: true; path: string } | { error: string } {
  const id = String(sessionId || "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return { error: "Invalid session id" };
  }
  const file = findClaudeTranscriptPath(id);
  if (!file) return { error: "Transcript not found" };
  try {
    unlinkSync(file);
    return { ok: true, path: file };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
