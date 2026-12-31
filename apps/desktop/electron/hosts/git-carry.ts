/**
 * A Git project on its way between two computers, as a bundle with exactly one ref. Used by both sides.
 *
 * What comes in is not trusted: it goes into a store of its own first, is looked at there without being checked out, and
 * only then becomes a branch of the user's repository. Nothing of it runs, and no other ref can come along.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFile, lstat, mkdir, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gitBin } from "../git-bin";
import { isSecretName } from "./pack";
import { faultOfName, faultOfNames, influences, type NameFault } from "../../src/shared/received-names";

type Done = { ok: boolean; out: string; err: string };
export type CarryError = "no_git" | "nothing_new" | "unexpected_refs" | "damaged" | "bad_link" | "failed" | "too_big" | `name_${NameFault}`;
export type Failed = { error: CarryError; text?: string };

const WHO = { GIT_AUTHOR_NAME: "Drift", GIT_AUTHOR_EMAIL: "drift@localhost", GIT_COMMITTER_NAME: "Drift", GIT_COMMITTER_EMAIL: "drift@localhost" };
/** No hook, no helper program and no other repository is reached by anything here. */
const SAFE = ["-c", `core.hooksPath=${os.devNull}`, "-c", "core.fsmonitor=false", "-c", "protocol.allow=never", "-c", "protocol.file.allow=always", "-c", "submodule.recurse=false", "-c", "fetch.recurseSubmodules=false",
  "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "core.quotepath=off", "-c", "transfer.bundleURI=false"];
const CHECKED = ["-c", "transfer.fsckObjects=true", "-c", "fetch.fsckObjects=true"];
export const MAX_BUNDLE = 1024 * 1024 * 1024;

export function git(dir: string, args: string[], o: { index?: string; input?: string; checked?: boolean } = {}): Promise<Done> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...WHO, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", ...(o.index ? { GIT_INDEX_FILE: o.index } : {}) };
    // Of a repository around this process, not of the one that is meant.
    for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", ...(o.index ? [] : ["GIT_INDEX_FILE"])]) delete env[k];
    const c = spawn(gitBin(), ["-C", dir, ...SAFE, ...(o.checked ? CHECKED : []), ...args], { env, windowsHide: true, timeout: 10 * 60_000 });
    const out: Buffer[] = [], err: Buffer[] = [];
    let size = 0;
    // A part of a list of names would be judged as if it were all of it.
    const over = (): boolean => size >= 256 * 1024 * 1024;
    c.stdout.on("data", (d: Buffer) => { size += d.length; if (over()) c.kill(); else out.push(d); });
    c.stderr.on("data", (d: Buffer) => err.push(d));
    c.on("error", (e) => resolve({ ok: false, out: "", err: e.message }));
    c.on("close", (code) => resolve({ ok: code === 0 && !over(), out: Buffer.concat(out).toString("utf8"), err: Buffer.concat(err).toString("utf8").slice(-2000) }));
    c.stdin.on("error", () => undefined);
    c.stdin.end(o.input ?? "");
  });
}
const failed = (r: Done, error: CarryError = "failed"): Failed => ({ error, text: r.err.trim().slice(-400) });
const SHA_RE = /^[0-9a-f]{40,64}$/;
export const isRepo = async (dir: string): Promise<boolean> => (await git(dir, ["rev-parse", "--is-inside-work-tree"])).out.trim() === "true";
export const topOf = async (dir: string): Promise<string | null> => (await git(dir, ["rev-parse", "--show-toplevel"])).out.trim() || null;

/** The commits this side has, so that the other sends only what is new. */
export async function havesOf(dir: string): Promise<string[]> {
  const [tips, line] = await Promise.all([git(dir, ["for-each-ref", "--sort=-committerdate", "--count=200", "--format=%(objectname)", "refs/heads", "refs/remotes"]), git(dir, ["rev-list", "--max-count=200", "HEAD"])]);
  return [...new Set(`${tips.out}\n${line.out}`.split("\n").filter((x) => SHA_RE.test(x)))];
}

/** A commit of everything in the folder as it is now. Ignored files are left out, and new ones that look like secrets. The user's index and branch are not touched. */
async function withChanges(dir: string, message: string): Promise<{ commit: string; head: string; changed: boolean; left: string[] } | Failed> {
  const head = (await git(dir, ["rev-parse", "--verify", "--quiet", "HEAD"])).out.trim();
  const tmp = await mkdtemp(path.join(os.tmpdir(), "drift-carry-"));
  try {
    const index = path.join(tmp, "index");
    const mine = (await git(dir, ["rev-parse", "--path-format=absolute", "--git-path", "index"])).out.trim();
    if (!mine) return { error: "no_git" };
    // With its time: git sees by it which files it has to read again.
    await copyFile(mine, index).then(async () => { const s = await stat(mine); await utimes(index, s.atime, s.mtime); }).catch(() => undefined);
    const top = (await topOf(dir)) ?? dir;
    const added = await git(top, ["add", "-A"], { index });
    if (!added.ok) return failed(added);
    const names = await git(top, head ? ["diff", "--cached", "--name-only", "--no-renames", "--diff-filter=A", "-z", head] : ["ls-files", "-z"], { index });
    if (!names.ok) return failed(names);
    const left = names.out.split("\0").filter((f) => f && isSecretName(f));
    if (left.length) {
      const out = await git(top, ["update-index", "--force-remove", "-z", "--stdin"], { index, input: left.map((f) => `${f}\0`).join("") });
      if (!out.ok) return failed(out);
    }
    const tree = (await git(top, ["write-tree"], { index })).out.trim();
    if (!tree) return { error: "failed" };
    if (head && (await git(dir, ["rev-parse", "HEAD^{tree}"])).out.trim() === tree) return { commit: head, head, changed: false, left };
    const made = await git(dir, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", message]);
    return made.ok ? { commit: made.out.trim(), head, changed: true, left } : failed(made);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export type Bundled = { ok: true; branch: string; /** The last commit holds what was not committed. */ changes: boolean; commit: string; /** New files that look like secrets. They stay where they are. */ left: string[] };
/** `ref`: the one name it holds. `have`: commits the other side has already. */
export async function makeBundle(dir: string, file: string, ref: string, o: { have?: string[]; changes?: boolean; message?: string } = {}): Promise<Bundled | Failed> {
  if (!(await isRepo(dir))) return { error: "no_git" };
  const branch = (await git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"])).out.trim();
  let commit = (await git(dir, ["rev-parse", "--verify", "--quiet", "HEAD"])).out.trim();
  let changes = false;
  let left: string[] = [];
  if (o.changes) {
    const w = await withChanges(dir, o.message ?? "Drift: changes that were not committed");
    if ("error" in w) return w;
    ({ commit, changed: changes, left } = w);
  }
  if (!commit) return { error: "nothing_new" };
  const known = (o.have ?? []).filter((x) => SHA_RE.test(x)).slice(0, 500);
  const here = known.length ? (await git(dir, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], { input: `${known.join("\n")}\n` })).out.split("\n").filter((l) => l.endsWith(" commit")).map((l) => l.split(" ")[0]!) : [];
  const set = await git(dir, ["update-ref", ref, commit]);
  if (!set.ok) return failed(set);
  try {
    if (here.length && !(await git(dir, ["rev-list", "--max-count=1", commit, "--not", ...here])).out.trim()) return { error: "nothing_new" };
    const r = await git(dir, ["bundle", "create", "--quiet", file, ref, ...(here.length ? ["--not", ...here] : [])]);
    if (!r.ok) return failed(r);
    if ((await stat(file)).size > MAX_BUNDLE) { await rm(file, { force: true }); return { error: "too_big" }; }
    return { ok: true, branch, changes, commit, left };
  } finally {
    await git(dir, ["update-ref", "-d", ref]);
  }
}

/** Only this one ref, or nothing at all: what else it holds is not dropped but a reason to refuse it. */
async function onlyRef(dir: string, file: string, ref: string): Promise<string | Failed> {
  const heads = await git(dir, ["bundle", "list-heads", file]);
  if (!heads.ok) return failed(heads, "damaged");
  const lines = heads.out.split("\n").filter(Boolean);
  const [sha, name] = lines[0]?.split(/ (.*)/) ?? [];
  if (lines.length !== 1 || name !== ref || !sha || !SHA_RE.test(sha)) return { error: "unexpected_refs", text: lines.slice(0, 5).join("\n") };
  return sha;
}

/** A step up after a name. */
const climbs = (to: string): boolean => { const steps = to.split("/").filter((p) => p && p !== "."); const first = steps.findIndex((p) => p !== ".."); return first >= 0 && steps.indexOf("..", first) >= 0; };
export type Received = { ok: true; branch: string; commit: string; files: string[]; influence: string[]; more: number };

/** Compare with the exact tree sent, including local edits. --index checks whole
 * files against that tree, using a disposable index so staging stays untouched. */
export async function syncGit(repo: string, sent: string, result: string, branch: string): Promise<number | null> {
  if (!SHA_RE.test(sent) || !SHA_RE.test(result) || !branch || path.resolve(await topOf(repo) ?? ".") !== path.resolve(repo)) return null;
  const diff = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--no-color"];
  const raw = await git(repo, [...diff, "--raw", "-z", sent, result, "--"]);
  if (!raw.ok || raw.out.includes("\ufffd")) return null;
  const fields = raw.out.split("\0");
  if (fields.pop() !== "" || fields.length % 2 || fields.length > 1000) return null;
  const names: string[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const name = fields[i + 1]!;
    const mode = fields[i]!;
    // No deletion, link, submodule or mode changes. Missing locally is an edit too.
    if (!/^:(?:000000 100644|100644 100644|100755 100755) [a-f0-9]+ [a-f0-9]+ [AM]$/.test(mode)
      || faultOfName(name) || isSecretName(name) || influences([name, name.toLowerCase()]).length) return null;
    const file = await lstat(path.join(repo, name)).catch(() => null);
    if (mode.endsWith(" A") ? file !== null : !file?.isFile()) return null;
    names.push(name);
  }
  if (!names.length) return 0;
  if (faultOfNames(names)) return null;
  const tmp = await mkdtemp(path.join(os.tmpdir(), "drift-sync-"));
  try {
    const index = path.join(tmp, "index");
    const patch = path.join(tmp, "changes");
    if (!(await git(repo, ["read-tree", sent], { index })).ok) return null;
    if (!(await git(repo, [...diff, "--src-prefix=a/", "--dst-prefix=b/", "--binary", "--full-index", "--output=" + patch, sent, result, "--"])).ok) return null;
    if ((await git(repo, ["symbolic-ref", "--quiet", "--short", "HEAD"])).out.trim() !== branch) return null;
    // Populate stat data in the temporary index. Unrelated local changes may return status 1.
    await git(repo, ["update-index", "--ignore-missing", "--refresh"], { index });
    const apply = ["apply", "--index", "--whitespace=nowarn"];
    const r = await git(repo, [...apply, patch], { index });
    return r.ok ? names.length : null;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
export const resultRef = (taskId: string): string => `refs/drift/result/${taskId.replace(/[^\w-]/g, "-")}/${randomBytes(8).toString("hex")}`;
/** Letters a branch may have; the name comes from another computer. */
export const branchPart = (s: string): string => s.normalize("NFC").replace(/[^\p{L}\p{N}._/-]+/gu, "-").replace(/\.{2,}/g, ".").replace(/\/{2,}/g, "/").replace(/(^|\/)[.-]+/g, "$1").replace(/(\.lock|[./-])+(?=\/|$)/g, "").slice(0, 80) || "result";

/**
 * Brings the one ref of a bundle into the user's repository as `drift/<host>/<branch>`. Refused as a whole when anything
 * about it is wrong; their refs, their files and their index stay as they are.
 */
export async function receiveBundle(repo: string, file: string, ref: string, name: { host: string; branch: string }, quarantineRoot: string): Promise<Received | Failed> {
  const objects = (await git(repo, ["rev-parse", "--path-format=absolute", "--git-path", "objects"])).out.trim();
  if (!objects) return { error: "no_git" };
  await mkdir(quarantineRoot, { recursive: true, mode: 0o700 });
  const box = await mkdtemp(path.join(quarantineRoot, "in-"));
  try {
    const sha256 = (await git(repo, ["rev-parse", "--show-object-format"])).out.trim() === "sha256";
    const init = await git(box, ["init", "--quiet", "--bare", ...(sha256 ? ["--object-format=sha256"] : []), "--template=", "."]);
    if (!init.ok) return failed(init);
    const commit = await onlyRef(box, file, ref);
    if (typeof commit !== "string") return commit;
    // What the bundle builds on lies in the user's repository. It is read from there and not written to.
    const { writeFile } = await import("node:fs/promises");
    await mkdir(path.join(box, "objects/info"), { recursive: true });
    await writeFile(path.join(box, "objects/info/alternates"), `${objects.replace(/\\/g, "/")}\n`);
    const tips = (await git(repo, ["for-each-ref", "--format=%(objectname) %(objecttype)", "refs/heads", "refs/remotes"])).out.split("\n").filter((l) => l.endsWith(" commit")).map((l) => l.split(" ")[0]!);
    const head = (await git(repo, ["rev-parse", "--verify", "--quiet", "HEAD"])).out.trim();
    const bases = [...new Set([...tips, ...(head ? [head] : [])])];
    if (bases.length) await git(box, ["update-ref", "--stdin"], { input: bases.map((b, i) => `create refs/base/${i} ${b}\n`).join("") });
    const got = await git(box, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", file, `${ref}:refs/in`], { checked: true });
    if (!got.ok) return failed(got, "damaged");
    if ((await git(box, ["rev-parse", "refs/in"])).out.trim() !== commit) return { error: "unexpected_refs" };
    if ((await git(box, ["cat-file", "-t", commit])).out.trim() !== "commit") return { error: "unexpected_refs" };

    // Every name and link any of its new commits brings in, not only those of the last one: each can be checked out.
    const raw = await git(box, ["log", "-m", "--root", "--raw", "--no-renames", "--no-abbrev", "-z", "--format=", "refs/in", ...(bases.length ? ["--not", "--glob=refs/base/*"] : [])]);
    if (!raw.ok) return failed(raw);
    const parts = raw.out.split("\0").filter(Boolean);
    const links: Array<{ sha: string; name: string }> = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const m = /^\s*:+(?:\d{6} )+(?:[0-9a-f]+ )*([0-9a-f]+) ([A-Z]+)/.exec(parts[i]!);
      const file2 = parts[i + 1]!;
      const mode = /^\s*:\d{6} (\d{6})/.exec(parts[i]!)?.[1];
      if (!m || !mode) return { error: "damaged" };
      if (m[2] === "D") continue;
      const fault = faultOfName(file2);
      if (fault) return { error: `name_${fault}`, text: file2 };
      if (mode === "120000") links.push({ sha: m[1]!, name: file2 });
    }
    // A link that leads out of the project would let a later write go anywhere.
    for (const l of links) {
      const to = (await git(box, ["cat-file", "blob", l.sha])).out;
      const at = path.posix.normalize(path.posix.join(path.posix.dirname(l.name), to));
      // ".." after a name goes up from wherever that name leads, which may be another link: only at the start is it what it says.
      // Windows reads "\" as a way up as well.
      if (!to || to.startsWith("/") || /[\\:\0]/.test(to) || climbs(to) || at === ".." || at.startsWith("../") || at.split("/").some((p) => faultOfName(p) === "git")) return { error: "bad_link", text: `${l.name} -> ${to.slice(0, 200)}` };
    }
    const names = async (...which: string[]): Promise<string[]> => (await git(box, ["ls-tree", "-r", "-z", "--name-only", ...which])).out.split("\0").filter(Boolean);
    const all = await names("refs/in");
    const clash = faultOfNames(all.filter((n) => faultOfName(n) === null));
    if (clash) return { error: `name_${clash.fault}`, text: clash.name };

    const base = bases.length ? (await git(box, ["merge-base", "refs/in", ...(head ? [head] : bases.slice(0, 1))])).out.trim() : "";
    const changed = base ? (await git(box, ["diff", "--name-only", "--no-renames", "-z", base, "refs/in"])).out.split("\0").filter(Boolean) : all;

    const want = `drift/${branchPart(name.host).replace(/\//g, "-")}/${branchPart(name.branch)}`;
    const used = new Set((await git(repo, ["worktree", "list", "--porcelain"])).out.split("\n").filter((l) => l.startsWith("branch ")).map((l) => l.slice(7)));
    for (let i = 1; i < 100; i++) {
      const branch = i > 1 ? `${want}-${i}` : want;
      const full = `refs/heads/${branch}`;
      const old = (await git(repo, ["rev-parse", "--verify", "--quiet", full])).out.trim();
      // Theirs, or gone another way since: it stays, and this one gets a name of its own.
      if (old && (used.has(full) || (old !== commit && !(await git(box, ["merge-base", "--is-ancestor", old, commit])).ok))) continue;
      const r = await git(repo, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", box, `refs/in:${full}`], { checked: true });
      if (!r.ok) return failed(r);
      return { ok: true, branch, commit, files: changed.slice(0, 500), influence: influences(changed).slice(0, 200), more: Math.max(0, changed.length - 500) };
    }
    return { error: "failed", text: "no free name" };
  } finally {
    await rm(box, { recursive: true, force: true });
  }
}

/** Add a new chat to a host repository without checking out or resetting any
 * existing branch. The bundle's optional transport commit stays unstaged. */
export async function importChat(root: string, dir: string, file: string, ref: string, changes: boolean): Promise<{ ok: true } | Failed> {
  if (!/^refs\/drift\/send\/[a-f0-9]{16}$/.test(ref)) return { error: "unexpected_refs" };
  const commit = await onlyRef(root, file, ref);
  if (typeof commit !== "string") return commit;
  const got = await git(root, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", file, ref]);
  if (!got.ok) return failed(got, "damaged");
  const parent = changes ? (await git(root, ["rev-parse", "--verify", "--quiet", commit + "^"])).out.trim() : "";
  const branch = "drift-chat-" + randomBytes(10).toString("hex");
  const added = await git(root, ["worktree", "add", "--quiet", "-b", branch, dir, parent || commit]);
  if (!added.ok) return failed(added);
  if (!changes) return { ok: true };
  const put = parent
    ? await git(dir, ["read-tree", "-m", "-u", parent, commit])
    : await git(dir, ["update-ref", "-d", "refs/heads/" + branch, commit]);
  const reset = put.ok ? await git(dir, parent ? ["reset", "--quiet"] : ["rm", "-r", "--cached", "--quiet", "--ignore-unmatch", "."]) : put;
  if (reset.ok) return { ok: true };
  // Only this just-created worktree and its unique, still unmodified ref.
  await git(root, ["worktree", "remove", "--force", dir]);
  await git(root, ["update-ref", "-d", "refs/heads/" + branch, parent || commit]);
  return failed(reset);
}

/** On the host: a new folder out of a bundle. `changes`: its last commit was made only to carry them, and is undone into the folder. */
export async function importBundle(dir: string, file: string, ref: string, o: { branch: string; changes: boolean }): Promise<{ ok: true } | Failed> {
  const init = await git(dir, ["init", "--quiet", "--template=", "."]);
  if (!init.ok) return failed(init);
  const commit = await onlyRef(dir, file, ref);
  if (typeof commit !== "string") return commit;
  const got = await git(dir, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", file, `${ref}:refs/drift/in`]);
  if (!got.ok) return failed(got, "damaged");
  const branch = branchPart(o.branch || "main");
  const parent = o.changes ? (await git(dir, ["rev-parse", "--verify", "--quiet", "refs/drift/in^"])).out.trim() : "";
  const out = o.changes && !parent
    // There was no commit yet over there: neither is there here.
    ? await git(dir, ["read-tree", "-u", "--reset", "refs/drift/in"])
    : await git(dir, ["checkout", "--quiet", "-B", branch, parent || "refs/drift/in"]);
  if (!out.ok) return failed(out);
  if (o.changes && !parent) { await git(dir, ["symbolic-ref", "HEAD", `refs/heads/${branch}`]); await git(dir, ["rm", "-r", "--cached", "--quiet", "."]); }
  if (parent) {
    const put = await git(dir, ["read-tree", "-m", "-u", parent, "refs/drift/in"]);
    if (!put.ok) return failed(put);
    await git(dir, ["reset", "--quiet"]);
  }
  await git(dir, ["update-ref", "-d", "refs/drift/in"]);
  return { ok: true };
}
