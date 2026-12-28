import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  buildChanges,
  cleanMessage,
  commitMessageOk,
  commitStaged,
  discardPaths,
  parseNumstat,
  parsePorcelain,
  readChangeDiff,
  readChanges,
  resolveConflictFile,
  safePaths,
  stagePaths,
  unstagePaths,
} from "../electron/git-changes";
import { removeWorktree } from "../electron/claude-projects";

describe("parsePorcelain", () => {
  it("reads staged, unstaged, untracked and renames", () => {
    const out = ["M  a.ts", " M b.ts", "MM c.ts", "?? new dir/x.txt", "R  new.ts", "old.ts", "A  d.ts", ""].join("\0");
    expect(parsePorcelain(out)).toEqual([
      { x: "M", y: " ", path: "a.ts" },
      { x: " ", y: "M", path: "b.ts" },
      { x: "M", y: "M", path: "c.ts" },
      { x: "?", y: "?", path: "new dir/x.txt" },
      { x: "R", y: " ", path: "new.ts", oldPath: "old.ts" },
      { x: "A", y: " ", path: "d.ts" },
    ]);
  });
});

describe("parseNumstat", () => {
  it("reads counts, binaries and renames", () => {
    const out = ["3\t1\ta.ts", "-\t-\timg.png", "5\t0\t", "old.ts", "new.ts", ""].join("\0");
    const m = parseNumstat(out);
    expect(m.get("a.ts")).toEqual({ add: 3, del: 1, binary: false });
    expect(m.get("img.png")).toEqual({ add: 0, del: 0, binary: true });
    expect(m.get("new.ts")).toEqual({ add: 5, del: 0, binary: false });
  });
});

describe("buildChanges", () => {
  it("splits a file into staged and unstaged sides with counts", () => {
    const staged = new Map([["c.ts", { add: 2, del: 1, binary: false }]]);
    const unstaged = new Map([["c.ts", { add: 7, del: 0, binary: false }]]);
    const files = buildChanges(
      parsePorcelain(["MM c.ts", "?? n.txt", "?? .claude/worktrees/x/", "!! ignored.log", ""].join("\0")),
      staged,
      unstaged
    );
    expect(files).toEqual([
      {
        path: "c.ts",
        staged: { status: "M", add: 2, del: 1, binary: false },
        unstaged: { status: "M", add: 7, del: 0, binary: false },
      },
      { path: "n.txt", unstaged: { status: "U", add: 0, del: 0, binary: false } },
    ]);
  });
});

describe("safePaths", () => {
  it("accepts repo-relative paths only", () => {
    expect(safePaths(["a/b.ts", "c.ts"])).toEqual(["a/b.ts", "c.ts"]);
    expect(safePaths(["../x"])).toBeNull();
    expect(safePaths(["/etc/passwd"])).toBeNull();
    expect(safePaths(["C:\\x"])).toBeNull();
    expect(safePaths([])).toBeNull();
    expect(safePaths("a")).toBeNull();
  });
});

describe("commit message helpers", () => {
  it("rejects empty messages", () => {
    expect(commitMessageOk("  ")).toBe(false);
    expect(commitMessageOk("fix: x")).toBe(true);
  });
  it("strips code fences from generated text", () => {
    expect(cleanMessage("```\nfeat: add x\n```")).toBe("feat: add x");
  });
});

describe("working tree flow (real git repo)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  function sh(cwd: string, ...args: string[]): void {
    execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore" });
  }

  it("shows, stages, unstages and commits", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-gc-"));
    dirs.push(dir);
    sh(dir, "init", "-q", "-b", "main");
    writeFileSync(path.join(dir, "a.txt"), "one\n");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-q", "-m", "init");

    writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
    writeFileSync(path.join(dir, "b.txt"), "new\n");

    let ch = await readChanges(dir);
    if (!ch.repo) throw new Error("not a repo");
    expect(ch.branch).toBe("main");
    expect(ch.files.map((f) => [f.path, f.staged?.status, f.unstaged?.status])).toEqual([
      ["a.txt", undefined, "M"],
      ["b.txt", undefined, "U"],
    ]);
    expect(ch.files[0].unstaged).toMatchObject({ add: 1, del: 0 });

    expect(await stagePaths(dir, ["a.txt", "b.txt"])).toEqual({ ok: true });
    ch = await readChanges(dir);
    if (!ch.repo) throw new Error("not a repo");
    expect(ch.files.map((f) => [f.path, f.staged?.status, f.unstaged?.status])).toEqual([
      ["a.txt", "M", undefined],
      ["b.txt", "A", undefined],
    ]);

    expect(await unstagePaths(dir, ["b.txt"])).toEqual({ ok: true });
    const diff = await readChangeDiff(dir, "b.txt", "unstaged", true);
    expect("diff" in diff && diff.diff).toContain("+new");

    const done = await commitStaged(dir, "feat: add two");
    expect("ok" in done && done.hash.length).toBeGreaterThan(0);
    ch = await readChanges(dir);
    if (!ch.repo) throw new Error("not a repo");
    expect(ch.files.map((f) => f.path)).toEqual(["b.txt"]);
  });

  it("discards working-tree changes but keeps staged ones", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-gc-"));
    dirs.push(dir);
    sh(dir, "init", "-q", "-b", "main");
    writeFileSync(path.join(dir, "a.txt"), "one\n");
    writeFileSync(path.join(dir, "b.txt"), "keep\n");
    writeFileSync(path.join(dir, "c.txt"), "gone\n");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-q", "-m", "init");

    writeFileSync(path.join(dir, "a.txt"), "one\nstaged\n");
    sh(dir, "add", "a.txt");
    writeFileSync(path.join(dir, "a.txt"), "one\nstaged\nwork\n");
    writeFileSync(path.join(dir, "b.txt"), "changed\n");
    rmSync(path.join(dir, "c.txt"));
    writeFileSync(path.join(dir, "new.txt"), "x\n");
    mkdirSync(path.join(dir, "newdir"));
    writeFileSync(path.join(dir, "newdir", "y.txt"), "y\n");

    const sub = path.join(dir, "newdir");
    expect(await discardPaths(sub, ["a.txt", "b.txt", "c.txt", "new.txt", "newdir/"])).toEqual({ ok: true });
    expect(readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("one\nstaged\n");
    expect(readFileSync(path.join(dir, "b.txt"), "utf8")).toBe("keep\n");
    expect(readFileSync(path.join(dir, "c.txt"), "utf8")).toBe("gone\n");
    expect(existsSync(path.join(dir, "new.txt"))).toBe(false);
    expect(existsSync(path.join(dir, "newdir"))).toBe(false);
    const ch = await readChanges(dir);
    if (!ch.repo) throw new Error("not a repo");
    expect(ch.files.map((f) => [f.path, f.staged?.status, f.unstaged?.status])).toEqual([["a.txt", "M", undefined]]);
  });

  it("discards cleanly where git writes CRLF (Git for Windows default)", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-gc-"));
    dirs.push(dir);
    sh(dir, "init", "-q", "-b", "main");
    sh(dir, "config", "core.autocrlf", "true");
    writeFileSync(path.join(dir, "a.txt"), "one\r\n");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-q", "-m", "init");
    writeFileSync(path.join(dir, "a.txt"), "changed\r\n");
    expect(await discardPaths(dir, ["a.txt"])).toEqual({ ok: true });
    expect(readFileSync(path.join(dir, "a.txt"), "utf8")).toBe("one\r\n");
    expect(await readChanges(dir)).toMatchObject({ files: [] });
  });

  it("lists untracked files one by one and hides nested repos", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-gc-"));
    dirs.push(dir);
    sh(dir, "init", "-q", "-b", "main");
    mkdirSync(path.join(dir, "newdir"));
    writeFileSync(path.join(dir, "newdir", "y.txt"), "y\n");
    const nested = path.join(dir, ".claude", "worktrees", "x");
    mkdirSync(nested, { recursive: true });
    sh(nested, "init", "-q");
    writeFileSync(path.join(nested, "z.txt"), "z\n");
    const ch = await readChanges(dir);
    if (!ch.repo) throw new Error("not a repo");
    expect(ch.files.map((f) => f.path)).toEqual(["newdir/y.txt"]);
  });

  it("removes a worktree, but neither the main folder nor unsaved work", async () => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "drift-gc-")));
    dirs.push(root);
    const [main, wt] = [path.join(root, "main"), path.join(root, "wt")];
    mkdirSync(main);
    sh(main, "init", "-q");
    writeFileSync(path.join(main, ".gitignore"), "secret\n");
    sh(main, "add", "-A");
    sh(main, "commit", "-qm", "init");
    sh(main, "worktree", "add", "-q", "-b", "side", wt);
    expect(await removeWorktree(main)).toHaveProperty("error");
    writeFileSync(path.join(wt, "new.txt"), "x");
    expect(await removeWorktree(wt)).toHaveProperty("error");
    rmSync(path.join(wt, "new.txt"));
    writeFileSync(path.join(wt, "secret"), "ignored by git");
    expect(await removeWorktree(wt)).toEqual({ ok: true });
    expect([existsSync(main), existsSync(wt)]).toEqual([true, false]);
    expect(execFileSync("git", ["-C", main, "branch", "--list", "side"], { encoding: "utf8" })).toContain("side");
  });

  it("reports a non-repo folder", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-gc-"));
    dirs.push(dir);
    expect(await readChanges(dir)).toEqual({ repo: false });
  });
});

describe("merge conflicts in a real repo", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  /** Built once: every git call is a new process, and those are slow on a busy Windows. */
  let made = "";
  afterAll(() => rmSync(made, { recursive: true, force: true }));
  function conflicted(): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-merge-"));
    dirs.push(dir);
    made ||= makeConflict();
    cpSync(made, dir, { recursive: true });
    return dir;
  }
  function makeConflict(): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-merge-"));
    const g = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "pipe" });
    g("init", "-q", "-b", "main");
    g("config", "user.email", "t@t");
    g("config", "user.name", "t");
    writeFileSync(path.join(dir, "f.txt"), "one\n");
    g("add", ".");
    g("commit", "-qm", "base");
    g("checkout", "-qb", "other");
    writeFileSync(path.join(dir, "f.txt"), "incoming\n");
    g("commit", "-qam", "other");
    g("checkout", "-q", "main");
    writeFileSync(path.join(dir, "f.txt"), "current\n");
    g("commit", "-qam", "main");
    try {
      g("merge", "other");
    } catch {
      /* the conflict is the point */
    }
    return dir;
  }

  it("reports the merge, its message, and the conflicted file", async () => {
    const dir = conflicted();
    const res = await readChanges(dir);
    if (!res.repo) throw new Error("not a repo");
    expect(res.merge?.message).toMatch(/Merge branch 'other'/);
    expect(res.files).toEqual([{ path: "f.txt", conflict: "UU" }]);
  });

  it("refuses to stage a file that still has markers, then accepts it once resolved", async () => {
    const dir = conflicted();
    expect(await stagePaths(dir, ["f.txt"])).toEqual({ error: "conflict_markers" });
    writeFileSync(path.join(dir, "f.txt"), "merged\n");
    expect(await stagePaths(dir, ["f.txt"])).toEqual({ ok: true });
    const res = await readChanges(dir);
    if (!res.repo) throw new Error("not a repo");
    expect(res.files.some((f) => f.conflict)).toBe(false);
    const done = await commitStaged(dir, res.merge!.message);
    expect("ok" in done).toBe(true);
    const after = await readChanges(dir);
    expect(after.repo && after.merge).toBeFalsy();
  });

  it("takes a whole side for a file", async () => {
    const dir = conflicted();
    expect(await resolveConflictFile(dir, "f.txt", "incoming")).toEqual({ ok: true });
    expect(readFileSync(path.join(dir, "f.txt"), "utf8")).toBe("incoming\n");
  });
});
