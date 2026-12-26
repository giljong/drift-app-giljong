import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gitOut } from "../electron/git-worker";
import { changeDetails, changedFiles, changesSince, diffSince, gitPlace, parseDiffLines, takeSnapshot, testedFiles, trackedOf } from "../electron/tasks/git-tree";

const dirs: string[] = [];
let dir = "";
const git = (...args: string[]) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args], { stdio: "pipe" });
const put = (f: string, text: string) => {
  mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  writeFileSync(path.join(dir, f), text);
};

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "drift-tree-"));
  dirs.push(dir);
});
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("gitOut", { timeout: 30_000 }, () => {
  it("returns stdout, null on failure, and answers parallel calls in their own slot", async () => {
    git("init", "-q");
    const [a, bad, b] = await Promise.all([
      gitOut(dir, ["rev-parse", "--is-inside-work-tree"]),
      gitOut(dir, ["no-such-command"]),
      gitOut(dir, ["hash-object", "--stdin"], { input: "" }),
    ]);
    expect(a?.trim()).toBe("true");
    expect(bad).toBeNull();
    expect(b?.trim()).toBe("e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
  });
});

describe("what a task changed", { timeout: 30_000 }, () => {
  it("counts from the task's start, also over a commit, and says what was dirty before", async () => {
    git("init", "-q", "-b", "main");
    put("a.txt", "1\n");
    put("b.txt", "1\n");
    git("add", "-A");
    git("commit", "-qm", "one");
    put("b.txt", "mine\n");
    const from = await takeSnapshot(dir);
    put("a.txt", "1\n2\n");
    git("add", "a.txt");
    git("commit", "-qm", "two");
    put("b.txt", "mine\nAI\n");
    put("새 파일.md", "hello\n");
    const c = await changesSince(dir, from);
    expect(c).toMatchObject({ git: true, branch: "main", more: 0 });
    expect(c.files.map((f) => [f.path, f.kind, Boolean(f.before)]).sort()).toEqual([["a.txt", "changed", false], ["b.txt", "changed", true], ["새 파일.md", "new", false]]);
    expect(c.files.find((f) => f.path === "a.txt")).toMatchObject({ added: 1, removed: 0 });
    expect(await diffSince(dir, from, "a.txt")).toMatchObject({ diff: expect.stringContaining("+2") });
    expect(await diffSince(dir, from, "새 파일.md")).toMatchObject({ diff: expect.stringContaining("+hello") });
    expect((await changesSince(dir, from, ["a.txt"])).files.map((f) => f.path)).toEqual(["a.txt"]);
  });
  it("works in a folder without Git, and says that there is nothing to compare with", async () => {
    put("a.txt", "1");
    const from = await takeSnapshot(dir);
    put("a.txt", "22");
    expect(await changesSince(dir, from)).toMatchObject({ git: false, files: [{ path: "a.txt", kind: "changed" }] });
    expect(await diffSince(dir, from, "a.txt")).toEqual({ error: "no_before" });
  });
});

describe("task snapshots", { timeout: 30_000 }, () => {
  it("reports only what changed after the task began", async () => {
    git("init", "-q");
    put("a.txt", "one\n");
    put("한글 이름.txt", "x\n");
    git("add", "-A");
    git("commit", "-qm", "init");
    put("mine.txt", "the user's own edit\n");
    const before = await takeSnapshot(dir);
    put("a.txt", "one\ntwo\n");
    put("한글 이름.txt", "y\n");
    put("src/new.js", "1\n2\n");
    const after = await takeSnapshot(dir);
    expect(await changedFiles(dir, before, after)).toEqual(["a.txt", "src/new.js", "한글 이름.txt"].sort());
    const details = await changeDetails(dir, before, ["a.txt", "src/new.js", "한글 이름.txt", "mine.txt"]);
    expect(details).toMatchObject([
      { path: "a.txt", added: ["two"], removed: [] },
      { path: "src/new.js", added: ["1", "2", ""], removed: [] },
      { path: "한글 이름.txt", added: ["y"], removed: ["x"] },
      { path: "mine.txt" },
    ]);
    // Dirty before the task: whose lines these are is unknown, so nothing is claimed.
    expect(details[3]!.added).toBeUndefined();
    expect(await gitPlace(dir)).toMatchObject({ dirty: 4 });
  });

  it("sees work the AI committed, but not older edits it only swept into the commit", async () => {
    git("init", "-q");
    git("config", "core.autocrlf", "false");
    put("a.txt", "one\n");
    git("add", "-A");
    git("commit", "-qm", "init");
    put("mine.txt", "mine\n");
    const before = await takeSnapshot(dir);
    put("a.txt", "two\n");
    git("add", "-A");
    git("commit", "-qm", "work");
    expect(await changedFiles(dir, before, await takeSnapshot(dir))).toEqual(["a.txt"]);
  });

  it("tells what is gone from a file that was edited before the task", async () => {
    git("init", "-q");
    put("users.ts", "guard();\nrun();\n");
    git("add", "-A");
    git("commit", "-qm", "init");
    put("users.ts", "// mine\nguard();\nrun();\n");
    const before = await takeSnapshot(dir);
    put("users.ts", "// mine\nrun();\n");
    expect(await changeDetails(dir, before, ["users.ts"])).toEqual([{ path: "users.ts", text: "// mine\nrun();\n", gone: ["guard();"] }]);
    // Under another name since (the one it has most of, where files are alike): moved with git or without.
    git("checkout", "-q", "--", "users.ts");
    git("mv", "users.ts", "people.ts");
    const moved = await takeSnapshot(dir);
    put("people.ts", "run();\n");
    expect(await changeDetails(dir, moved, ["people.ts"])).toEqual([{ path: "people.ts", text: "run();\n", gone: ["guard();"] }]);
  });

  it("works in a folder without git", async () => {
    put("a.txt", "one");
    put("node_modules/x.js", "skip");
    const before = await takeSnapshot(dir);
    put("b.txt", "new");
    const after = await takeSnapshot(dir);
    expect(before.git).toBe(false);
    expect(await changedFiles(dir, before, after)).toEqual(["b.txt"]);
    const [d] = await changeDetails(dir, before, ["b.txt"]);
    expect(d).toEqual({ path: "b.txt", text: "new" });
    expect(await gitPlace(dir)).toBeNull();
  });

  it("finds which files the tests mention", async () => {
    git("init", "-q");
    put("src/limits.ts", "x");
    put("src/other.ts", "x");
    put("test/limits.test.ts", 'import { MAX } from "../src/limits";');
    expect(await testedFiles(dir, ["src/limits.ts", "src/other.ts"])).toEqual(["src/limits.ts"]);
  });
});

it("parseDiffLines keeps lines that look like headers, deletions and binaries apart", () => {
  const d = parseDiffLines(
    [
      "diff --git a/a.sql b/a.sql", "--- a/a.sql", "+++ b/a.sql", "@@ -1 +1 @@", "--- old", "+++ new", "\\ No newline at end of file",
      "diff --git a/gone.ts b/gone.ts", "deleted file mode 100644", "--- a/gone.ts", "+++ /dev/null", "@@ -1 +0,0 @@", "-x",
      "diff --git a/p.png b/p.png", "Binary files a/p.png and b/p.png differ", "",
    ].join("\n")
  );
  expect(d.get("a.sql")).toMatchObject({ added: ["++ new"], removed: ["-- old"] });
  expect(d.get("gone.ts")).toMatchObject({ removed: ["x"] });
  expect(d.get("p.png")).toMatchObject({ binary: true });
});

describe.skipIf(process.platform === "win32")("links and what may be run", { timeout: 30_000 }, () => {
  it("never reads what a link leads to, and sees both when they change", async () => {
    const outside = mkdtempSync(path.join(os.tmpdir(), "drift-tree-out-"));
    dirs.push(outside);
    writeFileSync(path.join(outside, "key"), "TOP SECRET");
    git("init", "-q");
    put("run.sh", "echo hi\n");
    git("add", "-A");
    git("commit", "-qm", "one");
    const before = await takeSnapshot(dir);
    symlinkSync(path.join(outside, "key"), path.join(dir, "link"));
    chmodSync(path.join(dir, "run.sh"), 0o755);
    const after = await takeSnapshot(dir);
    expect(await changedFiles(dir, before, after)).toEqual(["link", "run.sh"]);
    expect(JSON.stringify([await changesSince(dir, before), await diffSince(dir, before, "link"), await changeDetails(dir, before, ["link"])])).not.toContain("TOP SECRET");
    // Where it leads to is no change of this folder.
    writeFileSync(path.join(outside, "key"), "ANOTHER");
    expect(await changedFiles(dir, after, await takeSnapshot(dir))).toEqual([]);
    // Neither is it one when they are committed as they were.
    git("add", "-A");
    git("commit", "-qm", "two");
    expect(await changedFiles(dir, after, await takeSnapshot(dir))).toEqual([]);
  });

  it("takes what stands behind a link for none of the files that were in the folder", async () => {
    const outside = mkdtempSync(path.join(os.tmpdir(), "drift-tree-out-"));
    dirs.push(outside);
    git("init", "-q");
    put("sub/a.txt", "one\n");
    git("add", "sub");
    git("commit", "-qm", "sub");
    const had = await takeSnapshot(dir);
    rmSync(path.join(dir, "sub"), { recursive: true });
    writeFileSync(path.join(outside, "a.txt"), "TOP SECRET");
    symlinkSync(outside, path.join(dir, "sub"));
    expect((await takeSnapshot(dir)).files["sub/a.txt"]).toBe("gone");
    expect(JSON.stringify([await changeDetails(dir, had, ["sub/a.txt", "sub"]), await changesSince(dir, had)])).not.toContain("TOP SECRET");
  });

  it("sees that an edited file may be run now, also after it was committed", async () => {
    git("init", "-q");
    put("a", "x");
    git("add", "-A");
    git("commit", "-qm", "one");
    put("run.sh", "echo hi\n");
    const before = await takeSnapshot(dir);
    chmodSync(path.join(dir, "run.sh"), 0o755);
    git("add", "-A");
    git("commit", "-qm", "two");
    const after = await takeSnapshot(dir);
    expect(await changedFiles(dir, before, after)).toEqual(["run.sh"]);
    expect(await changedFiles(dir, { ...before, modes: undefined }, after)).toEqual([]);
  });
});

describe("work that was committed, or done in another folder", { timeout: 30_000 }, () => {
  const repo = (d: string, ...a: string[]) => execFileSync("git", ["-C", path.join(dir, d), "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" }).toString().trim();
  const made = (d: string, files: Record<string, string>) => {
    for (const [f, text] of Object.entries(files)) put(`${d}/${f}`, text);
    repo(d, "init", "-q", "-b", "main");
    repo(d, "add", "-A");
    repo(d, "commit", "-qm", "one");
  };

  it("sees commits in the repositories of a folder that is none itself", async () => {
    made("app", { "a.ts": "1\n", "sub/b.ts": "1\n" });
    made("other", { "c.ts": "1\n" });
    put("notes.md", "x\n");
    const from = await takeSnapshot(dir);
    expect(from).toMatchObject({ git: false, repos: { app: { git: true, branch: "main" }, other: {} } });
    expect(Object.keys(from.files)).toEqual(["notes.md"]);
    expect(await changedFiles(dir, from, await takeSnapshot(dir))).toEqual([]);
    put("app/a.ts", "2\n");
    repo("app", "commit", "-qam", "two");
    put("app/sub/b.ts", "2\n");
    repo("app", "commit", "-qam", "three");
    put("app/new.ts", "n\n");
    const to = await takeSnapshot(dir);
    expect(await changedFiles(dir, from, to)).toEqual(["app/a.ts", "app/new.ts", "app/sub/b.ts"]);
    const details = await changeDetails(dir, from, ["app/a.ts", "app/new.ts"]);
    expect(details).toMatchObject([{ path: "app/a.ts", added: ["2"], removed: ["1"] }, { path: "app/new.ts", added: ["n", ""] }]);
    expect((await changesSince(dir, from)).files.map((f) => [f.path, f.kind])).toEqual([["app/a.ts", "changed"], ["app/new.ts", "new"], ["app/sub/b.ts", "changed"]]);
    expect(await diffSince(dir, from, "app/a.ts")).toMatchObject({ diff: expect.stringContaining("+2") });
  });

  it("sees a repository that is new: made from files that were there, or copied", async () => {
    put("site/old.html", "old\n");
    const from = await takeSnapshot(dir);
    put("site/new.html", "new\n");
    repo("site", "init", "-q", "-b", "main");
    repo("site", "add", "-A");
    repo("site", "commit", "-qm", "one");
    expect(await changedFiles(dir, from, await takeSnapshot(dir))).toEqual(["site/new.html"]);
    execFileSync("git", ["clone", "-q", path.join(dir, "site"), path.join(dir, "copy")], { stdio: "pipe" });
    put("copy/mine.html", "m\n");
    expect((await changedFiles(dir, from, await takeSnapshot(dir))).filter((f) => f.startsWith("copy"))).toEqual(["copy/mine.html"]);
  });

  it("sees the first commit of a folder that became a repository, and of one without commits", async () => {
    put("a.ts", "1\n");
    const plain = await takeSnapshot(dir);
    git("init", "-q", "-b", "main");
    const empty = await takeSnapshot(dir);
    expect(await changedFiles(dir, plain, empty)).toEqual([]);
    put("b.ts", "1\n");
    git("add", "-A");
    git("commit", "-qm", "one");
    const to = await takeSnapshot(dir);
    expect(await changedFiles(dir, plain, to)).toEqual(["b.ts"]);
    expect(await changedFiles(dir, empty, to)).toEqual(["b.ts"]);
  });

  it("sees another worktree of the repository, unless the task has one of its own", async () => {
    made("app", { "a.ts": "1\n" });
    const from = await takeSnapshot(path.join(dir, "app"));
    repo("app", "worktree", "add", "-q", "-b", "feature", "../app-wt");
    put("app-wt/a.ts", "2\n");
    execFileSync("git", ["-C", path.join(dir, "app-wt"), "-c", "user.name=t", "-c", "user.email=t@e.x", "commit", "-qam", "two"]);
    const to = await takeSnapshot(path.join(dir, "app"));
    expect(await changedFiles(path.join(dir, "app"), from, to)).toEqual(["../app-wt/a.ts"]);
    expect(await changeDetails(path.join(dir, "app"), from, ["../app-wt/a.ts"])).toMatchObject([{ added: ["2"], removed: ["1"] }]);
    expect((await takeSnapshot(path.join(dir, "app"), true)).repos).toEqual({});
    // Merged and put away: what is left is the change itself.
    repo("app", "merge", "-q", "feature");
    repo("app", "worktree", "remove", "../app-wt");
    expect(await changedFiles(path.join(dir, "app"), from, await takeSnapshot(path.join(dir, "app")))).toEqual(["a.ts"]);
  });

  it("a commit of what was reviewed is no change; a rewritten history is compared by its files", async () => {
    made("app", { "a.ts": "1\n" });
    const app = path.join(dir, "app");
    const from = await takeSnapshot(app);
    put("app/a.ts", "2\n");
    const seen = await takeSnapshot(app);
    repo("app", "commit", "-qam", "two");
    expect(await changedFiles(app, seen, await takeSnapshot(app))).toEqual([]);
    repo("app", "checkout", "-q", "--orphan", "again");
    repo("app", "commit", "-qm", "all anew");
    repo("app", "branch", "-qD", "main");
    repo("app", "reflog", "expire", "--expire=now", "--all");
    repo("app", "gc", "-q", "--prune=now");
    // The commit it started from is gone: nothing may be said to be unchanged.
    expect(await changedFiles(app, from, await takeSnapshot(app))).toContain("a.ts");
  });

  it("knows a repository that an earlier version had not looked into by its history", async () => {
    made("app", { "a.ts": "1\n", "b.ts": "1\n" });
    const at = Date.now();
    await new Promise((r) => setTimeout(r, 1100));
    put("app/a.ts", "2\n");
    const when = { GIT_COMMITTER_DATE: new Date(at + 60_000).toISOString() };
    execFileSync("git", ["-C", path.join(dir, "app"), "-c", "user.name=t", "-c", "user.email=t@e.x", "commit", "-qam", "two"], { env: { ...process.env, ...when } });
    const old = { git: false, head: "", files: { "app/a.ts": "2:1", "app/b.ts": "2:1" }, at: at + 1000 };
    expect(await changedFiles(dir, old, await takeSnapshot(dir))).toEqual(["app/a.ts"]);
  });
});

describe("changes that are easy to miss", { timeout: 30_000 }, () => {
  it("sees a commit in a repository within the repository, also in an ignored folder", async () => {
    git("init", "-q");
    put(".gitignore", "vendor/\n");
    put("a.ts", "1");
    git("add", "-A");
    git("commit", "-qm", "1");
    const inner = ["안", "vendor/lib"];
    for (const d of inner) {
      put(`${d}/main.ts`, "1");
      git("-C", d, "init", "-q");
      git("-C", d, "add", "-A");
      git("-C", d, "commit", "-qm", "1");
    }
    const from = await takeSnapshot(dir);
    expect(await changedFiles(dir, from, await takeSnapshot(dir))).toEqual([]);
    for (const d of inner) {
      put(`${d}/main.ts`, "2");
      git("-C", d, "commit", "-qam", "2");
    }
    expect(Object.fromEntries(Object.entries(from.repos!).map(([r, x]) => [r, x.kind]))).toEqual({ "안": "loose", "vendor/lib": "ignored" });
    const files = ["vendor/lib/main.ts", "안/main.ts"];
    expect(await changedFiles(dir, from, await takeSnapshot(dir))).toEqual(files);
    // One that an earlier version had not looked for is compared by its own history: nothing older is counted.
    const { inner: _i, ...old } = { ...from, repos: {}, at: Date.now() + 10_000 };
    expect(await changedFiles(dir, old, await takeSnapshot(dir))).toEqual([]);
  });
  it("a repository that a report named is compared from then on, however deep it lies", async () => {
    git("init", "-q");
    put(".gitignore", "cache/\n");
    git("add", "-A");
    git("commit", "-qm", "1");
    const d = "cache/one/two/three";
    put(`${d}/main.ts`, "1");
    put(`${d}/other.ts`, "1");
    git("-C", d, "init", "-q");
    git("-C", d, "add", "-A");
    git("-C", d, "commit", "-qm", "1");
    const from = { ...(await takeSnapshot(dir)), at: Date.now() + 5000 };
    expect(from.repos).toEqual({});
    put(`${d}/main.ts`, "2");
    const seen = await takeSnapshot(dir, false, [d, "cache/none"]);
    expect(Object.keys(seen.repos!)).toEqual([d]);
    utimesSync(path.join(dir, d, "main.ts"), new Date(Date.now() + 9000), new Date(Date.now() + 9000));
    // What was committed before the task is not its work.
    expect(await changedFiles(dir, from, seen)).toEqual([`${d}/main.ts`]);
    put(`${d}/main.ts`, "3");
    expect(await changedFiles(dir, seen, await takeSnapshot(dir, false, [d]))).toEqual([`${d}/main.ts`]);
  });
  it("code that was renamed to a document is gone as code", async () => {
    git("init", "-q");
    put("main.ts", "a\nb\nc\n");
    git("add", "-A");
    git("commit", "-qm", "1");
    const from = await takeSnapshot(dir);
    git("mv", "main.ts", "메모.md");
    git("commit", "-qm", "2");
    expect(await changedFiles(dir, from, await takeSnapshot(dir))).toEqual(["main.ts", "메모.md"]);
  });
  it("of two files made after one pattern, the one it has more of is what it was", async () => {
    git("init", "-q");
    put("a.ts", "export function run() {\n  checkPermission();\n  load();\n  render();\n}\n");
    put("b.ts", "export function run() {\n  render();\n}\n");
    git("add", "-A");
    git("commit", "-qm", "1");
    git("mv", "a.ts", "page.ts");
    git("mv", "b.ts", "list.ts");
    const from = await takeSnapshot(dir);
    put("page.ts", "export function run() {\n  load();\n  render();\n}\n");
    expect((await changeDetails(dir, from, ["page.ts"]))[0]!.gone).toEqual(["  checkPermission();"]);
    // Edited so that it is now more like the other one.
    put("page.ts", "export function run() {\n  load();\n  render();\n  track();\n}\n");
    expect((await changeDetails(dir, from, ["page.ts"]))[0]!.gone).toContain("  checkPermission();");
    // As much of the one as of the other: what either has lost is looked at.
    put("page.ts", "export function run() {\n  render();\n}\n");
    expect((await changeDetails(dir, from, ["page.ts"]))[0]!.gone).toContain("  checkPermission();");
  });
  it("knows which files git keeps track of", async () => {
    git("init", "-q");
    put("a.ts", "1");
    git("add", "-A");
    put("run.log", "1");
    expect(await trackedOf(dir, ["a.ts", "run.log"])).toEqual(["a.ts"]);
    expect(await trackedOf(dir, [...Array.from({ length: 1100 }, (_, i) => `n${i}.log`), "a.ts"])).toEqual(["a.ts"]);
  });
});
