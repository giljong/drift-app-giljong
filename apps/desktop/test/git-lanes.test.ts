import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseLog, parseWorktreeList } from "../electron/git-graph";
import { MAIN_COLOR, dateGroup, firstParentLine, layoutLanes } from "../src/renderer/git-lanes";

const c = (hash: string, ...parents: string[]) => ({ hash, parents });

describe("layoutLanes", () => {
  it("keeps a straight history in one column", () => {
    const rows = layoutLanes([c("c", "b"), c("b", "a"), c("a")]);
    expect(rows.map((r) => r.col)).toEqual([0, 0, 0]);
    expect(rows[0].up).toEqual([]);
    expect(rows[1].up).toEqual([expect.objectContaining({ from: 0, to: 0 })]);
    expect(rows[2].down).toEqual([]);
  });

  it("opens a lane for a branch, lists it for headers inserted between the rows, and joins it at the fork point", () => {
    // f (feature) and m (main) both branch from a.
    const rows = layoutLanes([c("f", "a"), c("m", "a"), c("a")]);
    expect(rows.map((r) => r.col)).toEqual([0, 1, 0]);
    // At a, the feature lane (0) and the main lane (1) both come into column 0.
    expect(rows[2].up.map((s) => [s.from, s.to])).toEqual([
      [0, 0],
      [1, 0],
    ]);
    // m's row passes the feature lane straight through.
    expect(rows[1].down.map((s) => [s.from, s.to])).toContainEqual([0, 0]);
    expect(rows[1].through.map((s) => s.from)).toEqual([0, 1]);
    expect(rows[2].through).toEqual([]);
  });

  it("draws a merge from the dot to the second parent's lane", () => {
    const rows = layoutLanes([c("m", "a", "f"), c("f", "a"), c("a")]);
    expect(rows[0].col).toBe(0);
    expect(rows[0].down.map((s) => [s.from, s.to])).toEqual([
      [0, 0],
      [0, 1],
    ]);
    expect(rows[1].col).toBe(1);
    expect(rows[2].up.map((s) => [s.from, s.to])).toEqual([
      [0, 0],
      [1, 0],
    ]);
    expect(rows[2].width).toBe(2);
  });

  it("reuses a freed column", () => {
    const rows = layoutLanes([c("x", "a"), c("y", "a"), c("a", "z"), c("w", "z"), c("z")]);
    expect(rows[3].col).toBe(1);
  });

  it("colors the default branch line and dashes pending rows", () => {
    const commits = [{ hash: "wt", parents: ["f"], pending: true }, c("f", "a"), c("m", "a"), c("a")];
    const main = firstParentLine(commits, "m");
    expect([...main]).toEqual(["m", "a"]);
    const rows = layoutLanes(commits, main);
    expect(rows[0].down[0].dashed).toBe(true);
    expect(rows[0].color).toBe(rows[1].color);
    expect(rows[1].up[0].dashed).toBe(true);
    expect(rows[1].color).not.toBe(MAIN_COLOR);
    expect(rows[2].color).toBe(MAIN_COLOR);
    expect(rows[3].color).toBe(MAIN_COLOR);
  });
});

describe("dateGroup", () => {
  // Wed 2026-12-09 15:00 local
  const now = new Date(2026, 11, 9, 15, 0).getTime();
  it("buckets by day and week", () => {
    expect(dateGroup(new Date(2026, 11, 9, 9).getTime(), now).group).toBe("today");
    expect(dateGroup(new Date(2026, 11, 8, 23).getTime(), now).group).toBe("yesterday");
    expect(dateGroup(new Date(2026, 11, 7, 10).getTime(), now).group).toBe("week");
    expect(dateGroup(new Date(2026, 11, 1, 10).getTime(), now).group).toBe("lastWeek");
    expect(dateGroup(new Date(2026, 10, 20).getTime(), now)).toEqual({ group: "month", key: "2026-10" });
  });
});

describe("splitRows (side-by-side diff)", () => {
  it("numbers lines and pairs removed with added", async () => {
    const { splitRows } = await import("../src/renderer/git-detail");
    const rows = splitRows([
      { kind: "hunk", text: "@@ -10,3 +10,4 @@" },
      { kind: "ctx", text: " keep" },
      { kind: "del", text: "-old" },
      { kind: "add", text: "+new" },
      { kind: "add", text: "+extra" },
      { kind: "ctx", text: " tail" },
    ]);
    expect(rows).toEqual([
      { hunk: "@@ -10,3 +10,4 @@" },
      { left: { no: 10, text: "keep", kind: "ctx" }, right: { no: 10, text: "keep", kind: "ctx" } },
      { left: { no: 11, text: "old", kind: "del" }, right: { no: 11, text: "new", kind: "add" } },
      { left: null, right: { no: 12, text: "extra", kind: "add" } },
      { left: { no: 12, text: "tail", kind: "ctx" }, right: { no: 13, text: "tail", kind: "ctx" } },
    ]);
  });
});

describe("git graph parsing", () => {
  it("parses log records with refs and Claude trailers", () => {
    const out =
      "\x1eaaaaaaa\x1fbbbbbbb ccccccc\x1f1700000000\x1fdw\x1fMerge it\x1fHEAD -> main, origin/main, tag: v1\x1fClaude Opus <noreply@anthropic.com>\n" +
      "\x1ebbbbbbb\x1f\x1f1690000000\x1fdw\x1fFirst\x1f\x1f\n";
    const commits = parseLog(out);
    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({
      parents: ["bbbbbbb", "ccccccc"],
      at: 1700000000000,
      refs: ["HEAD -> main", "origin/main", "tag: v1"],
      claude: true,
    });
    expect(commits[1]).toMatchObject({ parents: [], refs: [], claude: false });
  });

  it("parses worktree list with detached heads", () => {
    const list = parseWorktreeList(
      "worktree /r\nHEAD 1111111\nbranch refs/heads/main\n\nworktree /r.wt/x\nHEAD 2222222\ndetached\n"
    );
    expect(list).toEqual([
      { path: path.resolve("/r"), head: "1111111", branch: "main" },
      { path: path.resolve("/r.wt/x"), head: "2222222", branch: null },
    ]);
  });
});

describe("commit detail parsing", async () => {
  const { parseChangedFiles, stripTrailers, claudeProjectDirName, scanTranscript } = await import("../electron/git-commit");
  it("joins name-status and numstat, including renames and binaries", () => {
    const files = parseChangedFiles(
      "M\0src/a.ts\0R087\0old/b.ts\0new/b.ts\0A\0img.png\0",
      "3\t1\tsrc/a.ts\0" + "2\t0\t\0old/b.ts\0new/b.ts\0" + "-\t-\timg.png\0"
    );
    expect(files).toEqual([
      { path: "src/a.ts", status: "M", add: 3, del: 1, binary: false },
      { path: "new/b.ts", oldPath: "old/b.ts", status: "R", add: 2, del: 0, binary: false },
      { path: "img.png", status: "A", add: 0, del: 0, binary: true },
    ]);
  });

  it("drops trailers from the body", () => {
    expect(stripTrailers("Explain why.\n\nCo-Authored-By: Claude <x@anthropic.com>\nClaude-Session: https://x\n")).toBe("Explain why.");
    expect(stripTrailers("")).toBe("");
  });

  it("names Claude project folders like Claude Code does", () => {
    if (process.platform === "win32") {
      expect(claudeProjectDirName("C:\\Users\\me\\Github\\01. side\\drift-app")).toBe("C--Users-me-Github-01--side-drift-app");
    } else {
      expect(claudeProjectDirName("/Users/me/Github/side/drift-app")).toBe("-Users-me-Github-side-drift-app");
    }
  });

  it("finds the request that led to a commit in a transcript", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-tx-"));
    const file = path.join(dir, "s.jsonl");
    const lines = [
      { type: "user", cwd: "/r", message: { content: "Add the sidebar marks" } },
      { type: "assistant", message: { content: [{ type: "text", text: "ok" }] } },
      { type: "user", cwd: "/r", message: { content: "커밋해줘" } },
      { type: "user", message: { content: [{ type: "tool_result", content: "[main abc1234] Add marks\n 2 files changed" }] } },
    ];
    writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    expect(await scanTranscript(file, "abc1234", "Add marks")).toEqual({
      cwd: "/r",
      title: "Add the sidebar marks",
      request: "Add the sidebar marks",
    });
    expect(await scanTranscript(file, "fff0000", "Something else")).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("foldMerged", async () => {
  const { foldMerged } = await import("../src/renderer/git-lanes");
  // main: m2 (merge of f2) → m1 → base ; feature: f2 → f1 → base
  const commits = [c("m2", "m1", "f2"), c("f2", "f1"), c("m1", "base"), c("f1", "base"), c("base")];

  it("hides a merged side branch behind its merge commit", () => {
    const { commits: out, folds } = foldMerged(commits, ["m2"]);
    expect(out.map((x) => x.hash)).toEqual(["m2", "m1", "base"]);
    expect(out[0].parents).toEqual(["m1"]);
    expect(folds.get("m2")).toEqual({ count: 2, expanded: false });
    expect(Math.max(...layoutLanes(out).map((r) => r.width))).toBe(1);
  });

  it("shows the side branch when the merge is expanded", () => {
    const { commits: out, folds } = foldMerged(commits, ["m2"], new Set(["m2"]));
    expect(out.map((x) => x.hash)).toEqual(["m2", "f2", "m1", "f1", "base"]);
    expect(out[0].parents).toEqual(["m1", "f2"]);
    expect(folds.get("m2")).toEqual({ count: 2, expanded: true });
  });

  it("keeps a branch that is itself a tip", () => {
    const { commits: out, folds } = foldMerged(commits, ["m2", "f2"]);
    expect(out).toHaveLength(5);
    expect(folds.size).toBe(0);
  });

  it("keeps a first parent beyond the loaded page but drops hidden second parents", () => {
    const { commits: out } = foldMerged([c("m", "old", "gone")], ["m"]);
    expect(out[0].parents).toEqual(["old"]);
  });
});
