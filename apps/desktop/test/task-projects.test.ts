import { describe, expect, it } from "vitest";
import { checksOf, eventText, preparing, qaShort, sessionText } from "../src/renderer/tasks-format";
import { moved } from "../src/renderer/tasks-projects";
import { busyLine, familyLive, flowOf, helpersOf, liveLine } from "../src/renderer/tasks-flow";
import { liveOf, type Step } from "../src/shared/activity";
import { normalizeSettings, settingsFor, type Task } from "../src/shared/task-core";
import { projectsOf } from "../src/shared/task-waits";

const task = (o: Partial<Task>): Task => ({ id: "T1", rootId: "T1", role: "lead", title: "Coupon", goal: "", projectDir: "/a", cwd: "/a", status: "running", session: "working", dependsOn: [], events: [], questions: [], updatedAt: 1, ...o }) as Task;

describe("projects", () => {
  it("are the folders of tasks and those the user added, each once, latest first", () => {
    const list = projectsOf([task({ updatedAt: 5 }), task({ id: "T2", projectDir: "/wt/x", home: "/a", updatedAt: 9 }), task({ id: "T3", projectDir: "/b", archived: true })], ["/c", "/a"]);
    expect(list.map((p) => [p.dir, p.roots.map((r) => r.id)])).toEqual([["/a", ["T1", "T2"]], ["/c", []]]);
  });
  it("change only what they set", () => {
    const s = normalizeSettings({ policy: { qa: "off" }, projects: { "/a": { name: " Shop ", policy: { qa: "always", nonsense: 1 } }, "": {} } });
    expect(Object.keys(s.projects)).toEqual(["/a"]);
    expect(settingsFor(s, "/a").policy).toEqual({ ...s.policy, qa: "always" });
    expect(settingsFor(s, "/b")).toBe(s);
    expect(normalizeSettings(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(normalizeSettings({}).projects).toEqual({});
  });
});

describe("the order of the projects", () => {
  it("is the user's: one is put before or after another", () => {
    expect(moved(["a", "b", "c"], "c", "a", false)).toEqual(["c", "a", "b"]);
    expect(moved(["a", "b", "c"], "a", "b", true)).toEqual(["b", "a", "c"]);
    expect(moved(["a", "b"], "a", "x", true)).toEqual(["a", "b"]);
    expect(moved(["a", "b"], "a", "a", true)).toEqual(["a", "b"]);
  });
});

describe("what a list says", () => {
  it("who cancelled is not told as a pause, and a move names the project without its folder", () => {
    expect(eventText({ type: "status:cancelled", text: "user" })).toBe("취소됨: 직접 취소했습니다");
    expect(eventText({ type: "status:paused", text: "user" })).toContain("일시 중지");
    expect(eventText({ type: "project", text: "/Users/me/work/shop" })).toBe("프로젝트 옮김: shop");
    expect(eventText({ type: "project", text: "가람/고객앱" })).toBe("프로젝트 옮김: 가람/고객앱");
  });
  const round = (o: object) => ({ status: "done", addenda: [], qa: [{ n: 1, kinds: ["func"], carried: [], reason: "always", results: { func: { verdict: "pass", summary: "", cases: [], defects: [], unverified: [], evidence: [], at: 1 } }, verdict: "pass", startedAt: 1, ...o }] }) as unknown as Pick<Task, "qa" | "status" | "addenda" | "statusReason">;
  it("a pass does not hide failing project checks, open points or later changes", () => {
    expect(qaShort(round({}))).toEqual({ text: "검수 통과", tone: "ok" });
    const bad = round({ verify: { status: "failed", summary: "typecheck ✗" } });
    expect(qaShort(bad)).toEqual({ text: "검수 통과 · 자동 검사 실패", tone: "need" });
    expect(checksOf(bad).map((c) => [c.text, c.tone])).toEqual([["실패: typecheck ✗", "bad"], ["통과", "ok"]]);
    // An AI can look again: that is not asking for the user.
    expect(qaShort({ ...round({}), qaStale: true })).toEqual({ text: "AI 재검수 필요", tone: "review" });
    const open = round({});
    open.qa[0]!.results.func!.unverified = ["a", "b"];
    expect(qaShort(open)?.text).toContain("미확인 2개");
    expect(qaShort({ status: "done", addenda: [], qa: [] })).toBeNull();
    // A new check has begun: what was found before is not today's result.
    const again = { ...bad, status: "checking" as const };
    expect(preparing(again)).toBe(true);
    expect(qaShort(again)).toEqual({ text: "검수 진행 중", tone: "review" });
    expect(checksOf(again).map((c) => c.text)).toEqual(["대기 중"]);
    expect(checksOf({ ...again, checkSteps: [{ command: "npm test", queuedAt: 1, status: "running" }] })
      .map(c => c.text)).toEqual(["실행 중"]);
    expect(eventText({ type: "qa:pass", text: "failed" })).toBe("독립 검수 종합: 통과 · 자동 검사 실패");
  });
  it("names whoever works, with their own task", () => {
    const root = task({ status: "delegated", session: "idle" });
    const kids = [task({ id: "T1.1", title: "Tests", profileId: "codex" }), task({ id: "T1.2", title: "Docs", profileId: "claude" })];
    const who = (x: Task) => x.profileId;
    expect(familyLive(root, [root, ...kids], (x) => x.title, who)).toBe("codex 외 AI 1개 · Tests");
    expect(familyLive(root, [root, kids[1]!], (x) => x.title, who)).toBe("claude · Docs");
    expect(busyLine(kids, who)).toBe("codex · Tests 외 1개");
    expect(sessionText(root)).toBe("맡긴 업무를 기다리는 중");
    expect(sessionText({ status: "done", session: "idle" })).toBe("");
    expect(sessionText({ status: "paused", session: "none" })).toBe("");
  });
  it("tells a running call from one that ended", () => {
    const at = (state: "run" | "ok" | "fail", more: Step[] = []) => liveLine(task({}), liveOf([{ kind: "tool", tool: "Bash", text: "npm test", state }, ...more], []));
    expect(at("run")).toMatch(/^실행 중 · .*npm test/);
    expect(at("ok")).toMatch(/^마지막 실행 · /);
    expect(at("fail")).toMatch(/^실패 · /);
    expect(at("fail", [{ kind: "ai", text: "I fix it" }])).toBe("I fix it");
    // The AI's own words about a call are not passed off as the command.
    expect(liveLine(task({}), liveOf([{ kind: "tool", tool: "Bash", text: "npm test", note: "Run the tests", state: "run" }], []))).toBe("실행 중 · Run the tests");
    // Of two calls at once the open one counts.
    expect(liveLine(task({}), liveOf([{ kind: "tool", tool: "Bash", text: "slow", state: "run" }, { kind: "tool", tool: "Bash", text: "fast", state: "ok" }], []))).toContain("slow");
  });
  it("keeps the whole of what a line cuts, and words for every state of a review", () => {
    const long = "x".repeat(255);
    const f = flowOf(task({}), [], { steps: [{ kind: "ai", text: long }, { kind: "tool", tool: "Bash", text: "a\nb", state: "ok" }] }, () => "");
    expect(f.map((i) => i.body)).toEqual([long, "a\nb"]);
    // With its label in front a shorter command is cut as well.
    const near = "y".repeat(178);
    expect(flowOf(task({}), [], { steps: [{ kind: "tool", tool: "Bash", text: near, state: "ok" }] }, () => "")[0]!.body).toBe(near);
    for (const [type, text] of [["qa:start", "func+ui"], ["qa:pass", ""], ["qa:fail", ""], ["qa:skipped", "docsOnly"]]) expect(eventText({ type: type!, text: text! })).toMatch(/검수 /);
  });
});

describe("history", () => {
  const ev = (at: number, type: string, text = "") => ({ at, type, text });
  it("names the AIs a task gave parts to, and who works while it rests", () => {
    const x = task({ status: "checking", session: "idle", events: [ev(5, "delegated", "T1.1, T1.2")] });
    const kids = [task({ id: "T1.1", title: "Tests", status: "done" }), task({ id: "T1.2", title: "Docs" }), task({ id: "T1.Q1", role: "qa-func", title: "QA" })];
    const titles = (family: Task[]) => flowOf(x, family, { steps: [] }, (k) => k.title).filter((f) => f.kind === "team").map((f) => f.title);
    expect(titles([x, ...kids])[0]).toContain("Tests, Docs");
    expect(titles([x])[0]).toContain("T1.1, T1.2");
    expect(helpersOf(x, [x, ...kids]).map((k) => k.id)).toEqual(["T1.2", "T1.Q1"]);
    expect(helpersOf({ ...x, status: "done" }, [x, ...kids])).toEqual([]);
  });
  it("puts records of the CLI and the engine in one order and folds looking around", () => {
    const x = task({ events: [ev(1, "created"), ev(50, "reported", "Done")] });
    const kid = task({ id: "T2", events: [ev(30, "status:running"), ev(31, "asked", "T1: Which API?")] });
    const f = flowOf(x, [x, kid], { steps: [
      { kind: "user", text: "[Drift task T1] brief", at: 2 },
      { kind: "tool", tool: "Read", text: "/a/x.ts", at: 10, state: "ok" },
      { kind: "tool", tool: "Grep", text: "sum", at: 11, state: "ok" },
      { kind: "tool", tool: "Bash", text: "cd /a && npm test", at: 20, state: "fail", out: "bad" },
      { kind: "ai", text: "- [x] **First**\nmore", at: 40 },
    ] }, (k) => k.id);
    expect(f.map((i) => [i.at, i.kind])).toEqual([[1, "team"], [11, "do"], [20, "do"], [31, "team"], [40, "say"], [50, "team"]]);
    expect(f[1]!.body!.split("\n")).toHaveLength(2);
    expect(f[2]).toMatchObject({ state: "fail", body: "bad" });
    expect(f[2]!.title).toMatch(/npm test$/);
    expect(f[2]!.title).not.toContain("cd /a");
    expect(f[3]!.who).toBe("T2");
    expect(f[4]).toMatchObject({ title: "First", md: true });
  });
  it("says why a state changed and never shows the name of a text", () => {
    for (const s of ["waiting", "queued", "blocked", "paused", "done"]) expect(eventText({ type: `status:${s}`, text: "" })).not.toContain("task.");
    expect(eventText({ type: "status:waiting", text: "attention:start" })).not.toMatch(/attention|task\./);
    for (const h of ["worktree", "first", "over", "start"]) expect(eventText({ type: `start:${h}`, text: "T9" })).not.toBe("");
  });
  it("has no current work for a session at rest", () => {
    const l = { at: 1, said: "I look", tool: "Bash", what: "ls", state: "ok" as const };
    expect(liveLine(task({}), l)).toBe("I look");
    expect(liveLine(task({ session: "idle", status: "done" }), l)).toBe("");
  });
});
