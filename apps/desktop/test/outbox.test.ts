import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Outbox, readOutbox, type Unsent } from "../src/renderer/outbox";

type Reply = { ok: true } | { error: string };

/** The service's side: takes an id once, answers when the test says so. */
function world() {
  const disk = { raw: "[]" };
  const taken: string[] = [];
  const calls: Array<{ item: Unsent<{}>; answer: (r: Reply) => void; lose: () => void }> = [];
  const box = new Outbox<{}>({
    send: (item) => new Promise((ok, no) => calls.push({
      item: { ...item },
      answer: (r) => { if ("ok" in r && !taken.includes(item.id)) taken.push(item.id); ok(r); },
      lose: () => { if (!taken.includes(item.id)) taken.push(item.id); no(new Error("gone")); },
    })),
    changed: () => {},
    store: (items) => { disk.raw = JSON.stringify(items); },
  });
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const states = (lane = "T1") => box.of(lane).map((i) => `${i.text}:${i.state}`);
  return { box, calls, taken, disk, settle, states, stored: () => readOutbox<{}>(disk.raw) };
}

describe("outbox", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("shows and writes down a message before the service has answered", () => {
    const h = world();
    h.box.add("T1", "하나", ["/a"], {});
    expect(h.states()).toEqual(["하나:sending"]);
    expect(h.stored()).toMatchObject([{ text: "하나", files: ["/a"], state: "sending" }]);
  });

  it("keeps the order within a task while other tasks go on", async () => {
    const h = world();
    for (const text of ["하나", "둘", "셋"]) h.box.add("T1", text, [], {});
    h.box.add("T2", "다른 업무", [], {});
    expect(h.states()).toEqual(["하나:sending", "둘:waiting", "셋:waiting"]);
    expect(h.calls.map((c) => c.item.text)).toEqual(["하나", "다른 업무"]);
    h.calls[0]!.answer({ ok: true });
    await h.settle();
    expect(h.calls.map((c) => c.item.text)).toEqual(["하나", "다른 업무", "둘"]);
  });

  it("goes on when only the answer was lost, whichever comes first: the task with the message, or the failure", async () => {
    for (const early of [true, false]) {
      const h = world();
      h.box.add("T1", "하나", [], {});
      h.box.add("T1", "둘", [], {});
      if (early) h.box.seen("T1", (id) => id === h.calls[0]!.item.id);
      h.calls[0]!.lose();
      await h.settle();
      if (!early) h.box.seen("T1", (id) => h.taken.includes(id));
      expect(h.states()).toEqual(["둘:sending"]);
      expect(h.calls.map((c) => c.item.text)).toEqual(["하나", "둘"]);
    }
  });

  it("keeps what is in the task but not on disk, whatever the task shows, until it is", async () => {
    const h = world();
    const item = h.box.add("T1", "하나", [], {});
    h.box.seen("T1", () => true);
    h.calls[0]!.answer({ error: "save_failed" });
    await h.settle();
    h.box.seen("T1", () => true);
    expect(h.states()).toEqual(["하나:failed"]);
    // Written anew it would arrive twice.
    expect(h.box.take(item.id)).toBeUndefined();
    // Another run of the window asks again, too.
    const next = world();
    next.box.resume(h.stored(), () => true, () => true);
    expect(next.calls.map((c) => c.item.id)).toEqual([item.id]);
    await vi.advanceTimersByTimeAsync(6000);
    expect(h.calls.map((c) => c.item.id)).toEqual([item.id, item.id]);
    h.calls[1]!.answer({ ok: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.stored()).toEqual([]);
  });

  it("holds what follows a failed message and retries under the same id", async () => {
    const h = world();
    const first = h.box.add("T1", "하나", [], {});
    h.box.add("T1", "둘", [], {});
    h.calls[0]!.lose();
    await h.settle();
    expect(h.states()).toEqual(["하나:failed", "둘:waiting"]);
    h.box.retry(first.id);
    h.box.retry(first.id);
    expect(h.calls).toHaveLength(2);
    h.calls[1]!.answer({ ok: true });
    await h.settle();
    h.calls[2]!.answer({ ok: true });
    await h.settle();
    expect(h.taken).toHaveLength(2);
    expect(h.taken[0]).toBe(first.id);
  });

  it("gives back only what has not gone out, and lets the next one pass", async () => {
    const h = world();
    const first = h.box.add("T1", "하나", [], {});
    const second = h.box.add("T1", "둘", [], {});
    expect(h.box.take(first.id)).toBeUndefined();
    h.calls[0]!.answer({ error: "tidying" });
    await h.settle();
    expect(h.box.take(first.id)).toMatchObject({ text: "하나" });
    expect(h.states()).toEqual(["둘:sending"]);
    expect(h.box.take(second.id)).toBeUndefined();
  });

  it("keeps an accepted message on disk until the service has saved it, without showing it twice", async () => {
    const h = world();
    const item = h.box.add("T1", "하나", [], {});
    h.calls[0]!.answer({ ok: true });
    await h.settle();
    h.box.seen("T1", (id) => id === item.id);
    expect(h.states()).toEqual([]);
    expect(h.stored()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.stored()).toEqual([]);
  });

  it("sends what a closed app left behind, but not what arrived, has no place or is old", async () => {
    const a = world();
    for (const text of ["접수됨", "저장 전 종료", "대기"]) a.box.add("T1", text, [], {});
    a.box.add("T9", "지운 업무", [], {});
    const old = { ...a.stored()[0]!, id: "old", text: "오래됨", lane: "T2", at: Date.now() - 3_600_000 };
    const unsaved = { ...old, id: "unsaved", text: "저장 못 함", lane: "T3", state: "failed" as const, error: "save_failed" };
    const left = [...a.stored(), old, unsaved];
    const b = world();
    b.box.resume(left, (i) => i.text === "접수됨", (i) => i.lane !== "T9");
    expect(b.states()).toEqual(["저장 전 종료:sending", "대기:waiting"]);
    expect(b.states("T2")).toEqual(["오래됨:failed"]);
    expect(b.box.of("T3")).toMatchObject([{ state: "failed", error: "interrupted" }]);
    expect(b.calls).toHaveLength(1);
    expect(b.calls[0]!.item.id).toBe(left[1]!.id);
  });

  it("reads nothing from damaged storage", () => {
    expect(readOutbox("{")).toEqual([]);
    expect(readOutbox('[null,{"id":1}]')).toEqual([]);
  });
});
