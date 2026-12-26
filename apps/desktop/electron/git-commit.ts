/**
 * One commit, for the Git drawer's detail panel: changed files with line
 * counts, the diff of one file, and the Claude Code conversation that made
 * the commit (found in ~/.claude/projects transcripts).
 */
import { gitBin } from "./git-bin";
import { execFile } from "node:child_process";
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const DIFF_MAX_BYTES = 256 * 1024;

export type CommitFile = {
  path: string;
  /** Previous path for a rename or copy. */
  oldPath?: string;
  /** A, M, D, R, C, T */
  status: string;
  add: number;
  del: number;
  binary: boolean;
};

export type CommitDetail = {
  hash: string;
  parents: string[];
  author: string;
  email: string;
  at: number;
  subject: string;
  /** Message after the subject, trailers removed. */
  body: string;
  files: CommitFile[];
};

export type CommitSession = {
  sessionId: string;
  cwd: string;
  /** First real prompt of the session (its title elsewhere in Drift). */
  title: string;
  /** The last thing the user asked before the commit. */
  request: string | null;
};

function git(cwd: string, args: string[], maxBuffer = 16 * 1024 * 1024): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(gitBin(), ["-C", cwd, ...args], { windowsHide: true, maxBuffer }, (err, out) =>
      resolve(err ? null : String(out ?? ""))
    );
  });
}

const HASH = /^[0-9a-f]{7,64}$/;

/** `git diff --name-status -z` and `--numstat -z`, joined per file. */
export function parseChangedFiles(nameStatus: string, numstat: string): CommitFile[] {
  const files: CommitFile[] = [];
  const ns = nameStatus.split("\0");
  for (let i = 0; i < ns.length; ) {
    const code = ns[i++];
    if (!code) continue;
    const status = code[0];
    if (status === "R" || status === "C") {
      const oldPath = ns[i++];
      const p = ns[i++];
      if (p) files.push({ path: p, oldPath, status, add: 0, del: 0, binary: false });
    } else {
      const p = ns[i++];
      if (p) files.push({ path: p, status, add: 0, del: 0, binary: false });
    }
  }
  // numstat -z: "add\tdel\tpath\0" or, for renames, "add\tdel\t\0old\0new\0".
  const nums = numstat.split("\0");
  for (let i = 0; i < nums.length; ) {
    const head = nums[i++];
    if (!head) continue;
    const [a, d, p] = head.split("\t");
    let target = p;
    if (!p) {
      i++; // old path
      target = nums[i++];
    }
    const f = files.find((x) => x.path === target);
    if (!f) continue;
    f.binary = a === "-";
    f.add = f.binary ? 0 : Number(a) || 0;
    f.del = f.binary ? 0 : Number(d) || 0;
  }
  return files;
}

/** Strip `Key: value` trailer lines from the end of a commit body. */
export function stripTrailers(body: string): string {
  const lines = body.replace(/\s+$/, "").split("\n");
  while (lines.length && /^[A-Za-z][\w-]*: .+/.test(lines[lines.length - 1])) lines.pop();
  return lines.join("\n").trim();
}

export async function readCommit(repo: string, hash: string): Promise<CommitDetail | { error: string }> {
  if (!HASH.test(hash)) return { error: "Invalid commit id" };
  const meta = await git(repo, ["show", "-s", "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%ct%x1f%s%x1f%b", hash]);
  if (meta == null) return { error: "Commit not found" };
  const [full, parents, author, email, at, subject, body] = meta.replace(/\n$/, "").split("\x1f");
  const parentList = parents ? parents.split(" ").filter(Boolean) : [];
  const base = parentList[0] ?? EMPTY_TREE;
  const [ns, num] = await Promise.all([
    git(repo, ["diff", "--name-status", "-z", "-M", base, full]),
    git(repo, ["diff", "--numstat", "-z", "-M", base, full]),
  ]);
  return {
    hash: full,
    parents: parentList,
    author: author ?? "",
    email: email ?? "",
    at: Number(at) * 1000,
    subject: subject ?? "",
    body: stripTrailers(body ?? ""),
    files: ns != null && num != null ? parseChangedFiles(ns, num) : [],
  };
}

export async function readFileDiff(
  repo: string,
  hash: string,
  filePath: string,
  oldPath?: string
): Promise<{ diff: string; truncated: boolean } | { error: string }> {
  if (!HASH.test(hash)) return { error: "Invalid commit id" };
  const parents = (await git(repo, ["show", "-s", "--format=%P", hash]))?.trim();
  if (parents == null) return { error: "Commit not found" };
  const base = parents.split(" ").filter(Boolean)[0] ?? EMPTY_TREE;
  const paths = oldPath && oldPath !== filePath ? [oldPath, filePath] : [filePath];
  const out = await git(repo, ["diff", "--no-color", "-M", "-U3", base, hash, "--", ...paths], 8 * 1024 * 1024);
  if (out == null) return { error: "Could not read the diff" };
  const truncated = out.length > DIFF_MAX_BYTES;
  return { diff: truncated ? out.slice(0, DIFF_MAX_BYTES) : out, truncated };
}

/** Claude Code's folder name for a project path under ~/.claude/projects. */
export function claudeProjectDirName(cwd: string): string {
  return path.resolve(cwd).replace(/[^A-Za-z0-9]/g, "-");
}

function promptText(j: Record<string, unknown>): string | null {
  if (j.type !== "user" || j.isMeta) return null;
  const c = (j.message as { content?: unknown } | undefined)?.content;
  let text: unknown = null;
  if (typeof c === "string") text = c;
  else if (Array.isArray(c)) {
    // Tool results also arrive as user messages; only a text part is a prompt.
    if (c.some((x) => x && typeof x === "object" && (x as { type?: string }).type === "tool_result")) return null;
    text = (c.find((x) => x && typeof x === "object" && (x as { type?: string }).type === "text") as { text?: string } | undefined)?.text;
  }
  if (typeof text !== "string") return null;
  const s = text.trim();
  if (!s || s.startsWith("<")) return null;
  return s.replace(/\s+/g, " ").slice(0, 200);
}

/** A short "commit / push it" instruction with no content of its own. */
export function isCommitOnly(prompt: string): boolean {
  return prompt.length <= 40 && /커밋|푸시|배포|릴리스|commit|push|release|ship/i.test(prompt);
}

/**
 * Scan one transcript for the commit: git's "[branch abc1234] subject" output,
 * or a `git commit` command carrying the subject when the output isn't there.
 */
export async function scanTranscript(
  file: string,
  shortHash: string,
  subject: string
): Promise<Omit<CommitSession, "sessionId"> | null> {
  const outputMark = new RegExp(`\\[[^\\]\\s"]+ (?:\\(root-commit\\) )?${shortHash}\\]`);
  const subj = subject.replace(/["\\]/g, "").slice(0, 40);
  let cwd = "";
  let title: string | null = null;
  let lastPrompt: string | null = null;
  let found: { request: string | null } | null = null;
  let byCommand: { request: string | null } | null = null;
  const rl = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    const hit = line.includes(shortHash) && outputMark.test(line);
    const cmd = !hit && !byCommand && subj.length >= 8 && line.includes("git commit") && line.includes(subj);
    if (!hit && !cmd && (cwd && title) && !line.includes('"type":"user"')) continue;
    let j: Record<string, unknown> | null = null;
    try {
      j = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!cwd && typeof j.cwd === "string") cwd = j.cwd;
    const p = promptText(j);
    if (p) {
      if (!title) title = p;
      // "커밋해줘" says nothing about why; keep the last request that does.
      if (!isCommitOnly(p) || !lastPrompt) lastPrompt = p;
    }
    if (hit) {
      found = { request: lastPrompt };
      break;
    }
    if (cmd) byCommand = { request: lastPrompt };
  }
  rl.close();
  const match = found ?? byCommand;
  if (!match) return null;
  return { cwd, title: title ?? "", request: match.request };
}

/** Found sessions stay cached; a miss is retried after a minute (the transcript may still be written). */
const sessionCache = new Map<string, { value: CommitSession | null; at: number }>();
const MISS_TTL = 60_000;

export async function findCommitSession(input: {
  hash: string;
  subject: string;
  at: number;
  /** Repo root and worktree paths. */
  paths: string[];
}): Promise<CommitSession | null> {
  if (!HASH.test(input.hash)) return null;
  const cached = sessionCache.get(input.hash);
  if (cached && (cached.value || Date.now() - cached.at < MISS_TTL)) return cached.value;
  const root = path.join(os.homedir(), ".claude", "projects");
  const dirs = [...new Set(input.paths.map(claudeProjectDirName))]
    .map((d) => path.join(root, d))
    .filter((d) => existsSync(d));
  // A transcript keeps growing after the commit, so it was written to since then.
  const since = input.at - 60_000;
  const files: Array<{ p: string; at: number }> = [];
  for (const dir of dirs) {
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((n) => /^[0-9a-f-]{36}\.jsonl$/i.test(n));
    } catch {
      continue;
    }
    for (const n of names) {
      const p = path.join(dir, n);
      try {
        const m = statSync(p).mtimeMs;
        if (m >= since) files.push({ p, at: m });
      } catch {
        /* gone */
      }
    }
  }
  // Closest to the commit first: the session that made it usually stopped soon after.
  files.sort((a, b) => a.at - b.at);
  const short = input.hash.slice(0, 7);
  let result: CommitSession | null = null;
  for (const f of files.slice(0, 40)) {
    const hit = await scanTranscript(f.p, short, input.subject);
    if (hit) {
      result = { sessionId: path.basename(f.p, ".jsonl"), ...hit };
      break;
    }
  }
  sessionCache.set(input.hash, { value: result, at: Date.now() });
  return result;
}
