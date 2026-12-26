import { describe, expect, it } from "vitest";
import type { QaRound, Task } from "../src/shared/task-core";
import { crewOf, reviewNow, roundState, runsOf, standingOf, timesOf } from "../src/shared/task-standing";
import { stageOf } from "../src/shared/task-views";

const task = (o: Partial<Task>): Task => ({ id: "T1", rootId: "T1", role: "lead", status: "running", session: "working", addenda: [], events: [], qa: [], questions: [], sessions: [], activeMs: 0, createdAt: 0, updatedAt: 0, ...o } as Task);
const part = (n: number, o: Partial<Task> = {}): Task => task({ id: `T1.${n}`, parentId: "T1", role: "implement", status: "done", session: "closed", ...o });
const code = (x: Task, kids: Task[] = []): string => standingOf(x, [x, ...kids]).code;

describe("why a task has not ended", () => {
  it("tells work that goes on from a report that is due", () => {
    expect(code(task({}))).toBe("working");
    expect(code(task({}), [part(1), part(2)])).toBe("combining");
    expect(code(task({ session: "idle" }), [part(1)])).toBe("report_due");
    expect(code(task({ session: "starting" }))).toBe("opening");
    expect(code(task({ statusReason: "fixing" }))).toBe("fixing");
  });
  it("says that it works on something asked for later, although every part is done", () => {
    const x = task({ addenda: [{ at: 50, text: "더" }], events: [{ at: 40, type: "reported", text: "" }] });
    const old = part(1, { finishedAt: 30, startedAt: 10 });
    expect(standingOf(x, [x, old])).toMatchObject({ code: "asked_more", done: 1, total: 1, asks: 1 });
    expect(code(x, [old, part(2, { startedAt: 60, finishedAt: 70 })])).toBe("combining");
  });
  it("names the parts that go on, and tells them from parts that are stuck", () => {
    const x = task({ status: "delegated", session: "idle" });
    const busy = part(1, { status: "running", session: "working" });
    const halt = part(2, { status: "paused", session: "closed" });
    const asks = part(3, { status: "waiting", waitingFor: "question" });
    expect(standingOf(x, [x, busy, halt]).by).toEqual([busy]);
    expect(standingOf(x, [x, halt, part(4)])).toMatchObject({ code: "parts_stuck", by: [halt] });
    expect(standingOf(x, [x, halt, asks])).toMatchObject({ code: "user", by: [asks] });
  });
  it("tells the project's checks from the reviewers", () => {
    const q = part(9, { role: "qa-func", status: "running", session: "working" });
    expect(code(task({ status: "checking", statusReason: "verify" }))).toBe("verifying");
    const x = task({ status: "checking", statusReason: "qa" });
    expect(standingOf(x, [x, q])).toMatchObject({ code: "reviewing", by: [q], total: 0 });
  });
  it("does not ask the user for a part that failed while its lead goes on", () => {
    const x = task({});
    const lost = part(1, { status: "blocked" });
    expect(stageOf(x, [x, lost])).toBe("working");
    expect(stageOf({ ...x, session: "idle" }, [x, lost])).toBe("need");
    expect(stageOf(x, [x, part(2, { status: "waiting", waitingFor: "question" })])).toBe("need");
  });
});

describe("which review counts", () => {
  const r = (n: number, o: Partial<QaRound> = {}): QaRound => ({ n, kinds: ["func"], carried: [], reason: "", files: [], results: {}, startedAt: n * 10, verdict: "pass", ...o });
  it("not the one from before more was asked for", () => {
    const x = task({ status: "done", qa: [r(1), r(2)] });
    expect(x.qa.map((k) => roundState(x, k))).toEqual(["replaced", "now"]);
    expect(roundState({ ...x, qaStale: true }, x.qa[1]!)).toBe("moved");
    // Nobody looked again: the verdict was taken over, also by a round of an earlier version.
    for (const reason of ["kept", "recheck"]) expect(roundState({ ...x, qa: [x.qa[0]!, r(2, { kinds: [], carried: ["func"], reason })] }, x.qa[0]!)).toBe("kept");
    // What it was taken over into does not count any more either.
    expect(roundState({ ...x, qaStale: true, qa: [x.qa[0]!, r(2, { kinds: [], carried: ["func"], reason: "kept" })] }, x.qa[0]!)).toBe("moved");
    expect(roundState({ ...x, qa: [x.qa[0]!, r(2, { kinds: [], carried: [], reason: "off", verdict: "skipped" })] }, x.qa[0]!)).toBe("earlier");
    const more = { ...x, status: "running" as const, addenda: [{ at: 25, text: "더" }] };
    expect(roundState(more, more.qa[1]!)).toBe("earlier");
    expect(reviewNow(more)).toBeNull();
    // The result is in, its own review has not begun.
    expect(reviewNow({ ...x, status: "checking", statusReason: "verify" })).toBeNull();
    expect(roundState({ ...x, qa: [r(1, { verdict: undefined })], status: "checking" }, r(1, { verdict: undefined }))).toBe("running");
  });
});

describe("who works, and how often", () => {
  it("keeps parts that ended apart from those at work", () => {
    const x = task({ status: "checking" });
    const kids = [part(1, { finishedAt: 5 }), part(2, { finishedAt: 9 }), part(3, { status: "running", session: "working" }), part(4, { status: "queued", session: "none" }), part(5, { role: "qa-func", status: "running", session: "working" })];
    const c = crewOf(x, [x, ...kids]);
    expect([c.active, c.waiting, c.ended].map((l) => l.map((k) => k.id))).toEqual([["T1.3", "T1.5"], ["T1.4"], ["T1.2", "T1.1"]]);
    expect(crewOf({ ...x, status: "done" }, [x, ...kids]).active).toEqual([]);
  });
  it("tells the goes of a part apart by what it reported each time", () => {
    const e = (at: number, type: string, text = "") => ({ at, type, text });
    const x = part(1, { events: [e(1, "status:queued"), e(2, "status:running"), e(5, "reported", "결함 2건"), e(5, "status:done"), e(9, "status:running"), e(12, "reported", "차단 없음"), e(12, "status:done"), e(20, "status:running")] });
    expect(runsOf(x)).toEqual([
      { n: 1, from: 2, to: 5, end: "done", said: "결함 2건" },
      { n: 2, from: 9, to: 12, end: "done", said: "차단 없음" },
      { n: 3, from: 20, end: "open", said: "" },
    ]);
    expect(runsOf(part(2, { startedAt: 3, finishedAt: 8 }))).toMatchObject([{ from: 3, to: 8, end: "done" }]);
  });
  it("tells work from waiting, and does not guess what was not recorded", () => {
    const x = task({ status: "waiting", startedAt: 100, activeMs: 40, spent: { queued: 20, running: 50, delegated: 30 }, statusAt: 180 });
    expect(timesOf(x, 200)).toEqual({ worked: 40, whole: 100, parts: { given: 30, user: 20, limit: 0, queue: 20, checking: 0, rested: 0 } });
    expect(timesOf(task({ startedAt: 100, finishedAt: 150, activeMs: 10, status: "done" }), 900)).toEqual({ worked: 10, whole: 50 });
  });
});
