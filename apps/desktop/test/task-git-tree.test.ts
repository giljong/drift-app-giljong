import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gitOut } from "../electron/git-worker";
import { changeDetails, changedFiles, changesSince, diffSince, gitPlace, parseDiffLines, takeSnapshot, testedFiles } from "../electron/tasks/git-tree";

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
