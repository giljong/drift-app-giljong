import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseStatusV2, readGitOp } from "../electron/claude-projects";
import { gitMarks } from "../src/renderer/claude-projects-rail";

describe("parseStatusV2", () => {
  it("reads branch, upstream, ahead/behind and changes", () => {
    const st = parseStatusV2(
      [
        "# branch.oid 0123456789abcdef",
        "# branch.head feature/git-view",
        "# branch.upstream origin/feature/git-view",
        "# branch.ab +3 -1",
        "1 .M N... 100644 100644 100644 aaa bbb src/a.ts",
        "? new.txt",
        "",
      ].join("\n")
    );
    expect(st).toEqual({
      changes: 2,
      head: "feature/git-view",
      oid: "0123456789abcdef",
      upstream: true,
      ahead: 3,
      behind: 1,
    });
  });

  it("has no upstream or counts for a local-only branch", () => {
    const st = parseStatusV2("# branch.oid abc\n# branch.head wip\n");
    expect(st.upstream).toBe(false);
    expect(st.ahead).toBeUndefined();
    expect(st.changes).toBe(0);
  });

  it("drops the oid of an empty repo", () => {
    expect(parseStatusV2("# branch.oid (initial)\n# branch.head main\n").oid).toBeNull();
  });
});

describe("readGitOp", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });
  const gitDir = () => (dir = mkdtempSync(path.join(os.tmpdir(), "drift-gitop-")));

  it("reads rebase progress from rebase-merge", () => {
    const g = gitDir();
    mkdirSync(path.join(g, "rebase-merge"));
    writeFileSync(path.join(g, "rebase-merge", "msgnum"), "2\n");
    writeFileSync(path.join(g, "rebase-merge", "end"), "5\n");
    expect(readGitOp(g)).toEqual({ kind: "rebase", step: 2, total: 5 });
  });

  it("sees nothing in progress in a plain folder, nor in a rebase-apply left by git am", () => {
    const g = gitDir();
    expect(readGitOp(g)).toBeUndefined();
    mkdirSync(path.join(g, "rebase-apply"));
    expect(readGitOp(g)).toBeUndefined();
    writeFileSync(path.join(g, "rebase-apply", "rebasing"), "");
    expect(readGitOp(g)).toEqual({ kind: "rebase" });
  });

  it("detects merge and cherry-pick", () => {
    const g = gitDir();
    writeFileSync(path.join(g, "CHERRY_PICK_HEAD"), "x");
    expect(readGitOp(g)).toEqual({ kind: "cherry-pick" });
    writeFileSync(path.join(g, "MERGE_HEAD"), "x");
    expect(readGitOp(g)).toEqual({ kind: "merge" });
  });
});

describe("gitMarks", () => {
  const texts = (f: Parameters<typeof gitMarks>[0], label = "x") =>
    gitMarks(f, label).map((m) => `${m.text}:${m.tone}`);

  it("shows a check only when tracking a remote and fully in sync", () => {
    expect(texts({ path: "/r", branch: "main", upstream: true, ahead: 0, behind: 0, changes: 0 })).toEqual([
      "main:plain",
      "✓:ok",
    ]);
    expect(texts({ path: "/r", branch: "main", upstream: false })).toEqual(["main:plain"]);
  });

  it("hides the branch when it equals the row label", () => {
    expect(texts({ path: "/r", branch: "git-view", upstream: true }, "git-view")).toEqual(["✓:ok"]);
  });

  it("colors ahead/behind and warns when diverged", () => {
    expect(texts({ path: "/r", branch: "b", ahead: 3 })).toEqual(["b:plain", "↑3:plain"]);
    expect(texts({ path: "/r", branch: "b", behind: 2 })).toEqual(["b:plain", "↓2:pull"]);
    expect(texts({ path: "/r", branch: "b", ahead: 3, behind: 2 })).toEqual([
      "b:plain",
      "↑3:warn",
      "↓2:warn",
    ]);
  });

  it("shows changes, detached HEAD and an operation in progress", () => {
    expect(
      texts({
        path: "/r",
        branch: "(detached)",
        detachedAt: "a3f9c21",
        changes: 4,
        upstream: true,
        op: { kind: "rebase", step: 2, total: 5 },
      })
    ).toEqual(["a3f9c21:warn", "rebase 2/5:warn", "●4:warn"]);
  });
});
