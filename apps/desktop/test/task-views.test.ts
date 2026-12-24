import { describe, expect, it } from "vitest";
import type { Task } from "../src/shared/task-core";
import { chainOf, matches, spansOf, stageOf } from "../src/shared/task-views";

const task = (o: Partial<Task>): Task => ({ id: "T1", rootId: "T1", role: "lead", title: "Coupon", goal: "", projectDir: "/a", status: "running", dependsOn: [], events: [], ...o }) as Task;

describe("stages", () => {
  it("puts work whose part waits for the user first", () => {
    const root = task({ status: "delegated" });
    expect(stageOf(root, [root, task({ id: "T2", status: "running" })])).toBe("working");
    expect(stageOf(root, [root, task({ id: "T2", status: "waiting", waitingFor: "approval" })])).toBe("need");
    expect(stageOf(task({ status: "failed" }), [task({ status: "failed" })])).toBe("need");
  });
  it("does not ask for attention after the work has ended or while it continues by itself", () => {
    const done = task({ status: "done" });
    expect(stageOf(done, [done, task({ id: "T2", status: "failed" })])).toBe("finished");
    const held = task({ status: "waiting", waitingFor: "limit", hold: { text: "", auto: true } });
    expect(stageOf(held, [held])).toBe("waiting");
  });
});

describe("filter", () => {
  const f = { text: "", project: "", ended: false };
  it("finds words of a part, hides ended work unless asked, keeps failures", () => {
    const root = task({});
    expect(matches(root, [root, task({ id: "T2", title: "입력 화면" })], { ...f, text: "coupon 화면" })).toBe(true);
    expect(matches(root, [root], { ...f, text: "refund" })).toBe(false);
    expect(matches(task({ status: "done" }), [], f)).toBe(false);
    expect(matches(task({ status: "failed" }), [], f)).toBe(true);
    expect(matches(root, [root], { ...f, project: "/b" })).toBe(false);
  });
});

describe("timeline", () => {
  const at = (t: number, s: string) => ({ at: t, type: `status:${s}`, text: "" });
  it("draws recorded states and ends at now", () => {
    expect(spansOf(task({ events: [at(10, "running"), { at: 12, type: "created", text: "" }, at(20, "delegated"), at(30, "waiting")] }), 40)).toEqual([
      { from: 10, to: 30, kind: "work" },
      { from: 30, to: 40, kind: "need" },
    ]);
  });
  it("draws nothing after the end or before the start", () => {
    expect(spansOf(task({ status: "done", events: [at(10, "running"), at(20, "done")] }), 90)).toEqual([{ from: 10, to: 20, kind: "work" }]);
    expect(spansOf(task({ status: "queued" }), 90)).toEqual([]);
    expect(spansOf(task({ status: "done", startedAt: 5, finishedAt: 8 }), 90)).toEqual([{ from: 5, to: 8, kind: "work" }]);
  });
});

describe("chain", () => {
  it("orders parts by what they wait for, reviewers last, and survives a circle", () => {
    const root = task({});
    const fam = [root, task({ id: "T4", role: "qa-func" }), task({ id: "T3", role: "implement", dependsOn: ["T2"] }), task({ id: "T2", role: "research" })];
    expect(chainOf(root, fam).map((l) => l.map((x) => x.id))).toEqual([["T1"], ["T2"], ["T3"], ["T4"]]);
    const ring = [root, task({ id: "T2", role: "implement", dependsOn: ["T3"] }), task({ id: "T3", role: "implement", dependsOn: ["T2"] })];
    expect(chainOf(root, ring).flat()).toHaveLength(3);
  });
});
