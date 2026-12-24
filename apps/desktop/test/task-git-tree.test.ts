import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { gitOut } from "../electron/git-worker";
import { changeDetails, changedFiles, gitPlace, parseDiffLines, takeSnapshot, testedFiles } from "../electron/tasks/git-tree";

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
