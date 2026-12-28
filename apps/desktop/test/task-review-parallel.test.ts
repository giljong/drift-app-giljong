/** Two reviewers at once, waiting for a limit, and going on after a stop: nothing twice, nothing on moving files. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settingsFromDisk } from "../src/shared/task-core";
import { world } from "./helpers/engine-world";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const both = { "src/a.py": "1", "src/a.css": "1" };
const count = (h: ReturnType<typeof world>, id: string, words: string): number => h.w.sent.filter((m) => m.taskId === id && m.text.includes(words)).length;
const EARLY = "another reviewer is still looking", ALL = "This is the complete list";
const limit = (h: ReturnType<typeof world>, id: string, inMs: number) =>
  h.e.signal(h.w.cards[id]!, { type: "error", error: { kind: "limit", text: "limit reached", resetsAt: Date.now() + inMs } });

async function reviewed(o: Parameters<typeof world>[0] = {}) {
  const h = world(o);
  const id = await h.start("Do it");
  await h.work(id);
  h.w.tree.files = { ...both };
  await h.report(id);
  await h.work("T1.Q1");
  await h.work("T1.Q2");
  return { h, id };
}

describe("a defect found while another reviewer is at work", () => {
  it("lets the lead prepare at once, and lets it change files only when all are through", async () => {
    const { h, id } = await reviewed();
    await h.endTurn(id);
    await h.failQa("T1.Q1", "Loses data");
    expect(h.w.sent.at(-1)).toMatchObject({ taskId: id, text: expect.stringMatching(/another reviewer is still looking[^]*Loses data[^]*change no file/) });
    expect(h.t(id)).toMatchObject({ status: "checking" });
    expect(h.t(id).qa[0]!.verdict).toBeUndefined();
    await h.sig(id, "working");
    expect(await h.report(id)).toMatchObject({ text: expect.stringContaining("Already recorded") });
    await h.endTurn(id);
    expect(h.t(id)).toMatchObject({ status: "checking" });
    await h.failQa("T1.Q2", "Button is hidden");
    expect(h.w.sent.at(-1)!.text).toMatch(/complete list[^]*Loses data[^]*Button is hidden/);
    expect(h.t(id)).toMatchObject({ status: "running", statusReason: "fixing", qa: [{ verdict: "fail" }] });
    expect([count(h, id, EARLY), count(h, id, ALL)]).toEqual([1, 1]);
    expect(h.t(id).qa[0]!.moved).toBeUndefined();
  });

  it("never sends the early word late: the complete list replaces it", async () => {
    const { h, id } = await reviewed();
    await h.sig(id, "working"); // still busy with its last words
    await h.failQa("T1.Q1");
    await h.pass("T1.Q2");
    await h.endTurn(id);
    expect([count(h, id, EARLY), count(h, id, "Independent QA found defects")]).toEqual([0, 1]);
  });

  it("does not reuse a pass that was given while the files moved", async () => {
    const { h, id } = await reviewed();
    await h.endTurn(id);
    await h.failQa("T1.Q1");
    await h.sig(id, "working");
    h.w.tree.files = { ...both, "src/a.py": "2" }; // against what it was told
    await h.pass("T1.Q2");
    expect(h.t(id).qa[0]).toMatchObject({ verdict: "fail", moved: true });
    await h.endTurn(id);
    await h.sig(id, "working");
    await h.report(id);
    expect(h.t(id).qa[1]).toMatchObject({ kinds: ["func", "ui"], carried: [] });
  });

  it("keeps still when nobody would be asked for a fix, or after a pass", async () => {
    const off = await reviewed({ settings: { policy: { autoFix: false } } });
    await off.h.endTurn(off.id);
    await off.h.failQa("T1.Q1");
    expect(count(off.h, off.id, EARLY)).toBe(0);
    const ok = await reviewed();
    await ok.h.endTurn(ok.id);
    await ok.h.pass("T1.Q1");
    expect(ok.h.w.sent).toEqual([]);
  });

  it("the review goes on when the lead runs out of quota while it prepares", async () => {
    const { h, id } = await reviewed();
    await h.endTurn(id);
    await h.failQa("T1.Q1");
    await h.sig(id, "working");
    limit(h, id, 3_600_000);
    await h.settle();
    expect(h.t(id)).toMatchObject({ status: "checking" });
    await h.pass("T1.Q2");
    await h.settle();
    expect(h.t(id)).toMatchObject({ status: "running" });
    // Its window shows the limit menu: the list goes to a new process of the same conversation.
    expect(h.w.prompts[id]!.at(-1)).toContain(ALL);
  });

  it("a new instruction or a stop takes the early word back", async () => {
    for (const act of ["instruct", "pause"] as const) {
      const { h, id } = await reviewed();
      await h.sig(id, "working");
      await h.failQa("T1.Q1");
      if (act === "instruct") h.e.instruct(id, "Other colour", false, [], undefined, { mode: "now" });
      else { h.e.pause(id); await h.settle(); h.e.resume(id); }
      await h.settle();
      await h.endTurn(id);
      expect(h.t(id).outbox.some((m) => m.kind === "early")).toBe(false);
      expect(count(h, id, EARLY)).toBe(0);
    }
  });

  it("keeps the remarks of a result the user takes as it is", async () => {
    const h = world({ settings: { policy: { autoFix: false } } });
    const id = await h.start("Do it");
    await h.work(id);
    h.w.tree.files = { "src/a.py": "1" };
    await h.report(id);
    await h.work("T1.Q1");
    const d = (title: string, severity: string) => ({ title, severity, steps: "1", expected: "a", actual: "b" });
    await h.call("T1.Q1", "qa_report", { verdict: "fail", summary: "결함", defects: [d("Loses data", "high"), d("Odd spacing", "low")] });
    expect(h.t(id)).toMatchObject({ status: "waiting", statusReason: "qa_fail" });
    h.e.accept(id);
    expect(h.t(id).proposals.map((p) => p.title)).toEqual(["Odd spacing"]);
  });
});

describe("waiting for a limit", () => {
  const wait = { settings: { policy: { handoff: "wait" } } };

  it("goes on once, also after more days than a timer can count", async () => {
    const h = world(wait);
    const id = await h.start();
    await h.work(id);
    limit(h, id, 30 * 86_400_000);
    await h.settle(120_000);
    expect(h.w.opened).toHaveLength(1);
    vi.setSystemTime(Date.now() + 30 * 86_400_000 - 600_000);
    await h.settle(60_000);
    expect(h.w.opened).toHaveLength(1);
    await h.settle(600_000);
    expect(h.w.opened).toHaveLength(2);
    await h.settle(3_600_000);
    expect(h.w.opened).toHaveLength(2);
  });

  it("goes on soon after the computer wakes: the clock counts, not the timer", async () => {
    const h = world(wait);
    const id = await h.start();
    await h.work(id);
    limit(h, id, 5 * 3_600_000);
    await h.settle(60_000);
    vi.setSystemTime(Date.now() + 8 * 3_600_000); // asleep
    await h.settle(61_000);
    expect(h.w.opened).toHaveLength(2);
  });

  it("does not ask again when the session went on by itself", async () => {
    const h = world(wait);
    const id = await h.start();
    await h.work(id);
    limit(h, id, 60_000);
    await h.settle(65_000);
    await h.sig(id, "working");
    await h.settle(600_000);
    expect(h.t(id)).toMatchObject({ status: "running" });
    expect([h.w.opened.length, h.w.sent.length]).toEqual([1, 0]);
  });

  it("a held part or reviewer stays put while the whole task is stopped by a restart", async () => {
    const a = world(wait);
    const id = await a.start();
    await a.work(id);
    await a.call(id, "task_delegate", { tasks: [{ goal: "Part", done_criteria: ["x"] }] });
    await a.endTurn(id);
    await a.work("T1.1");
    limit(a, "T1.1", 3_600_000);
    await a.settle();
    a.e.dispose();
    const b = world({ ...wait, state: a.w.saved });
    await b.settle(7_200_000);
    expect(b.w.opened).toEqual([]);
    expect(b.t(id)).toMatchObject({ status: "paused" });
    b.e.resume(id);
    await b.settle(1000);
    expect(b.w.opened.map((o) => o.taskId)).toEqual(["T1.1"]);

    const c = await reviewed(wait);
    limit(c.h, "T1.Q1", 3_600_000);
    await c.h.settle();
    c.h.e.dispose();
    const d = world({ ...wait, state: c.h.w.saved });
    d.w.tree = c.h.w.tree;
    await d.settle(7_200_000);
    expect(d.w.opened).toEqual([]);
    d.e.resume(c.id);
    await d.settle(120_000);
    expect(d.w.opened.map((o) => o.taskId).sort()).toEqual(["T1.Q1", "T1.Q2"]);
    expect(d.t(c.id).status).toBe("checking");
  });
});

describe("the choice for a usage limit", () => {
  const lead = (handoff: string) => [{ role: "lead", policy: { handoff } }] as never;
  it("is new only for new installations", () => {
    const of = (raw: unknown, tasks: never) => settingsFromDisk(raw, tasks).policy.handoff;
    expect(of(undefined, [] as never)).toBe("wait");
    for (const m of ["ask", "wait", "auto"]) expect(of({ policy: { handoff: m } }, lead("ask"))).toBe(m);
    expect(of({ policy: { qa: "auto" } }, [] as never)).toBe("ask");
    expect(of(undefined, lead("ask"))).toBe("ask");
    expect(of(undefined, lead("wait"))).toBe("wait");
  });
});
