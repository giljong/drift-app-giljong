import { describe, expect, it } from "vitest";
import {
  aggregateQa,
  builtinProfiles,
  canMove,
  decideStarts,
  DEFAULT_POLICY,
  groupUsage,
  MAX_CHILDREN,
  normalizeSettings,
  parseDelegation,
  parseQaReport,
  phaseAt,
  planQa,
  planRecheck,
  profileFor,
  sameDefects,
  shareText,
  type QaReport,
  type QaRound,
  type Task,
  type UsageRow,
} from "../src/shared/task-core";

const task = (o: Partial<Task>): Task => ({
  id: "T1", rootId: "T1", role: "lead", title: "t", goal: "g", doneCriteria: [], scope: [], materials: [],
  cwd: "/p", projectDir: "/p", workspace: "shared", dependsOn: [], relatedIds: [], profileId: "claude",
  agent: "claude", status: "queued", session: "none", sessions: [], questions: [], outbox: [], nudges: 0,
  policy: DEFAULT_POLICY, qa: [], proposals: [], events: [], activeMs: 0, createdAt: 0, updatedAt: 0, ...o,
});
const report = (o: Partial<QaReport>): QaReport => ({
  verdict: "pass", summary: "s", cases: [], defects: [], unverified: [], evidence: [], at: 0, ...o,
});
const round = (o: Partial<QaRound>): QaRound => ({
  n: 1, kinds: ["func", "ui"], carried: [], reason: "", files: [], results: {}, startedAt: 0, ...o,
});
const defect = (title: string) => ({ title, severity: "high" as const, steps: "", expected: "", actual: "" });

describe("planQa", () => {
  const plan = (files: string[], o = {}) => planQa({ policy: "auto", files, ...o });
  it("runs only the checks the change needs, and says why", () => {
    expect(plan([])).toEqual({ kinds: [], reason: "noChanges" });
    expect(plan(["README.md", "docs/a.txt"])).toEqual({ kinds: [], reason: "docsOnly" });
    expect(plan(["src/a.ts"])).toEqual({ kinds: ["func"], reason: "codeOnly" });
    expect(plan(["a.css"])).toEqual({ kinds: ["ui"], reason: "uiOnly" });
    expect(plan(["src/App.tsx", "src/api.ts"]).kinds).toEqual(["func", "ui"]);
    expect(plan(["config.json"]).kinds).toEqual(["func"]);
    expect(plan(["dist/a.js", "node_modules/x/i.js"])).toEqual({ kinds: [], reason: "noChanges" });
    expect(plan(["logo.png"])).toEqual({ kinds: [], reason: "assetsOnly" });
  });
  it("skips a tiny change, unless the project's own checks fail", () => {
    expect(plan(["src/a.ts"], { lines: 3, verify: "passed" }).reason).toBe("tiny");
    expect(plan(["src/a.ts"], { lines: 3 }).kinds).toEqual(["func"]);
    // A dead button: a few lines in two files, project checks green.
    expect(plan(["index.html", "src/app.js"], { lines: 6, verify: "passed" }).kinds).toEqual(["func", "ui"]);
    expect(plan(["src/a.ts"], { lines: 3, verify: "failed" }).kinds).toEqual(["func"]);
    expect(plan(["src/a.ts"], { lines: 80 }).kinds).toEqual(["func"]);
  });
  it("follows the policy", () => {
    expect(planQa({ policy: "off", files: ["a.ts"] })).toEqual({ kinds: [], reason: "off" });
    expect(planQa({ policy: "always", files: ["a.ts"], lines: 1 }).kinds).toEqual(["func"]);
    expect(planQa({ policy: "always", files: [] }).kinds).toEqual([]);
  });
});

describe("planRecheck", () => {
  it("repeats the failed kind and carries an untouched pass over", () => {
    const last = round({ results: { func: report({ verdict: "fail" }), ui: report({}) } });
    expect(planRecheck(last, ["src/a.py"], "auto")).toEqual({ kinds: ["func"], carried: ["ui"] });
    expect(planRecheck(last, ["src/a.css"], "auto").kinds.sort()).toEqual(["func", "ui"]);
  });
});

describe("QA verdicts", () => {
  const good = { verdict: "pass", summary: "ok" };
  it("does not accept a pass without an executed case", () => {
    expect(parseQaReport({ ...good }, 0)).toMatchObject({ verdict: "unverified", adjusted: "no_executed_case" });
    expect(parseQaReport({ ...good, cases: [{ name: "a", result: "skipped" }] }, 0)).toMatchObject({ verdict: "unverified" });
    expect(parseQaReport({ ...good, cases: [{ name: "a", result: "pass" }] }, 0)).toMatchObject({ verdict: "pass" });
  });
  it("turns a pass with a failed case or a real defect into a fail", () => {
    const r = parseQaReport({ ...good, cases: [{ name: "a", result: "fail", evidence: "boom" }] }, 0);
    expect(r).toMatchObject({ verdict: "fail", defects: [{ title: "a", actual: "boom" }] });
    expect(parseQaReport({ ...good, cases: [{ name: "a", result: "pass" }], defects: [{ title: "x" }] }, 0)).toMatchObject({ verdict: "fail" });
    expect(parseQaReport({ ...good, cases: [{ name: "a", result: "pass" }], defects: [{ title: "x", severity: "low" }] }, 0)).toMatchObject({ verdict: "pass" });
  });
  it("wants a defect for a fail", () => {
    expect(parseQaReport({ verdict: "fail", summary: "bad" }, 0)).toHaveProperty("error");
  });
  it("aggregates to the worst result; a missing one is an error", () => {
    const agg = (func?: QaReport, ui?: QaReport) => aggregateQa(round({ results: { ...(func && { func }), ...(ui && { ui }) } }));
    expect(agg(report({}), report({}))).toBe("pass");
    expect(agg(report({}), report({ verdict: "unverified" }))).toBe("unverified");
    expect(agg(report({ verdict: "error" }), report({ verdict: "fail" }))).toBe("fail");
    expect(agg(report({}))).toBe("error");
  });
  it("notices that a fix changed nothing", () => {
    const a = round({ results: { func: report({ defects: [defect("Save fails!")] }) } });
    const b = round({ results: { func: report({ defects: [defect("save fails")] }) } });
    expect(sameDefects(a, b)).toBe(true);
    expect(sameDefects(a, round({}))).toBe(false);
  });
});

describe("parseDelegation", () => {
  const item = (o = {}) => ({ goal: "Build the API", done_criteria: ["works"], ...o });
  it("accepts a plan with dependencies by key", () => {
    const r = parseDelegation([item({ key: "api" }), item({ goal: "Build UI", key: "ui", depends_on: ["api"], agent: "codex" })], []);
    expect(r).toMatchObject({ items: [{ key: "api", role: "implement" }, { dependsOn: ["api"], agent: "codex" }] });
  });
  it("refuses the whole plan when one part is wrong", () => {
    expect(parseDelegation([], [])).toHaveProperty("error");
    expect(parseDelegation([item({ done_criteria: [] })], [])).toHaveProperty("error");
    expect(parseDelegation([item({ role: "qa-func" })], [])).toHaveProperty("error");
    expect(parseDelegation([item(), item({ goal: "build the api." })], [])).toHaveProperty("error");
    expect(parseDelegation([item({ depends_on: ["zz"] })], [])).toHaveProperty("error");
    expect(parseDelegation([item({ key: "a", depends_on: ["b"] }), item({ goal: "x", key: "b", depends_on: ["a"] })], [])).toMatchObject({ error: expect.stringContaining("cycle") });
  });
  it("refuses repeats of existing work and too many subtasks", () => {
    const have = [task({ id: "T1.1", goal: "Build the API" })];
    expect(parseDelegation([item()], have)).toMatchObject({ error: expect.stringContaining("T1.1") });
    const many = Array.from({ length: MAX_CHILDREN + 1 }, (_, i) => item({ goal: `g${i}` }));
    expect(parseDelegation(many, [])).toHaveProperty("error");
  });
});

describe("decideStarts", () => {
  const child = (id: string, o: Partial<Task> = {}) => task({ id, parentId: "T1", role: "implement", scope: [`src/${id}`], ...o });
  it("runs independent work in parallel and holds dependants back", () => {
    const d = decideStarts([child("a"), child("b"), child("c", { dependsOn: ["a"] })], 3);
    expect(d.start).toEqual(["a", "b"]);
    expect(d.held.c).toBe("deps");
  });
  it("does not let two AIs edit the same files at once", () => {
    const same = [child("a", { scope: ["src"] }), child("b", { scope: ["src/x.ts"] })];
    expect(decideStarts(same, 3)).toMatchObject({ start: ["a"], held: { b: "files" } });
    expect(decideStarts([same[0]!, { ...same[1]!, workspace: "worktree" }], 3).start).toEqual(["a", "b"]);
    expect(decideStarts([same[0]!, { ...same[1]!, role: "review" }], 3).start).toEqual(["a", "b"]);
  });
  it("respects the slot limit; a waiting lead frees its slot", () => {
    expect(decideStarts([child("a", { status: "running" }), child("b")], 1).held.b).toBe("slots");
    expect(decideStarts([task({ status: "delegated" }), child("b")], 1).start).toEqual(["b"]);
  });
  it("blocks a task whose dependency failed", () => {
    expect(decideStarts([child("a", { status: "failed" }), child("b", { dependsOn: ["a"] })], 3).blocked).toEqual([{ id: "b", by: "a" }]);
  });
  it("runs one root task per folder unless forced or in a worktree", () => {
    const busy = task({ id: "T1", status: "checking" });
    const next = task({ id: "T2", rootId: "T2", projectDir: "/P/" });
    expect(decideStarts([busy, next], 3).held.T2).toBe("files");
    expect(decideStarts([busy, { ...next, force: true }], 3).start).toEqual(["T2"]);
    expect(decideStarts([busy, { ...next, workspace: "worktree" }], 3).start).toEqual(["T2"]);
    expect(decideStarts([busy, { ...next, projectDir: "/q" }], 3).start).toEqual(["T2"]);
  });
});

describe("settings", () => {
  it("keeps valid input, drops the rest and always has the built-in AIs", () => {
    const s = normalizeSettings({
      profiles: [
        { id: "work", label: "Work", agent: "claude", model: "opus", configDir: "~/.claude-work" },
        { id: "bad", agent: "nope" },
        { id: "inj", agent: "codex", model: "x; rm -rf" },
        { id: "srv", agent: "claude", runtime: { kind: "ssh", hostId: "h1", cwd: "/srv" } },
      ],
      roles: { implement: "work", review: "ghost" },
      maxParallel: 99,
      policy: { qa: "always", maxFixRounds: -3 },
    });
    expect(s.profiles.map((p) => p.id)).toEqual(["work", "inj", "srv", "claude", "codex", "gemini"]);
    expect(s.profiles[1]).not.toHaveProperty("model");
    expect(s.roles).toEqual({ implement: "work" });
    expect(s.maxParallel).toBe(8);
    expect(s.policy).toMatchObject({ qa: "always", maxFixRounds: 0, permission: "cli" });
  });
  it("picks the profile: explicit, then role, then default", () => {
    const s = normalizeSettings({ roles: { implement: "codex" } });
    expect(profileFor(s, "implement").id).toBe("codex");
    expect(profileFor(s, "lead").id).toBe("claude");
    expect(profileFor(s, "implement", { agent: "claude" }).id).toBe("claude");
    expect(profileFor(s, "review", { profileId: "gemini" }).id).toBe("gemini");
    expect(builtinProfiles()).toHaveLength(3);
  });
});

describe("usage", () => {
  const row = (o: Partial<UsageRow>): UsageRow => ({
    day: "2026-01-01", taskId: "T1", rootId: "T1", project: "/p", agent: "claude", model: "opus", profileId: "claude",
    role: "lead", phase: "work", input: 1, output: 2, cacheRead: 3, cacheWrite: 4, ...o,
  });
  it("sums by any axis", () => {
    const rows = [row({}), row({ agent: "codex", model: "gpt", input: 100 }), row({ day: "2026-01-02" })];
    expect(groupUsage(rows, "agent").map((g) => [g.key, g.total])).toEqual([["codex", 109], ["claude", 20]]);
    expect(groupUsage(rows, "day").map((g) => g.key)).toEqual(["2026-01-01", "2026-01-02"]);
  });
  it("counts the lead's work after a failed round as fixing", () => {
    const rounds = [round({ verdict: "fail", finishedAt: 50 })];
    expect([phaseAt("lead", 10, rounds), phaseAt("lead", 60, rounds), phaseAt("qa-ui", 60, rounds)]).toEqual(["work", "fix", "qa"]);
  });
});

describe("shareText", () => {
  it("has the result only: no prompt, session or usage", () => {
    const t = task({
      title: "버튼 추가", goal: "SECRET PROMPT",
      sessions: [{ cardId: "c", sessionId: "SID-1", agent: "claude", startedAt: 0 }],
      report: { outcome: "done", summary: "추가했습니다", changedFiles: ["a.ts"], artifacts: [], checks: [], unverified: ["IE"], at: 0 },
      qa: [round({ verdict: "pass", results: { func: report({ summary: "정상" }) } })],
    });
    const s = shareText(t);
    expect(s).toContain("추가했습니다");
    expect(s).toContain("기능: 정상");
    expect(s).toContain("- IE");
    expect(s).not.toMatch(/SECRET|SID-1/);
  });
});

describe("canMove", () => {
  it("does not let a finished task move on by itself", () => {
    expect(canMove("done", "failed")).toBe(false);
    expect(canMove("cancelled", "done")).toBe(false);
    expect(canMove("queued", "done")).toBe(false);
    expect(canMove("done", "running")).toBe(true);
  });
});
