import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canRetry, Outbox, readOutbox, stampOf, type Unsent, writeOutbox } from "../src/renderer/outbox";

type Reply = { ok: true } | { error: string; renew?: true };

/** The service's side: takes an id once, answers when the test says so. */
function world(host?: () => { hostSeen: number; ledger: string }) {
  /** `room`: how many characters can be written down. */
  const disk = { raw: "[]", room: Infinity };
  const taken: string[] = [];
  const calls: Array<{ item: Unsent<{}>; answer: (r: Reply) => void; lose: () => void }> = [];
  const box = new Outbox<{}>({
    send: (item) => new Promise((ok, no) => calls.push({
      item: { ...item },
      answer: (r) => { if ("ok" in r && !taken.includes(item.id)) taken.push(item.id); ok(r); },
      lose: () => { if (!taken.includes(item.id)) taken.push(item.id); no(new Error("gone")); },
    })),
    changed: () => {},
    ...(host ? { host } : {}),
    store: (items) => writeOutbox(items, (raw) => { if (raw.length > disk.room) throw new Error("QuotaExceededError"); disk.raw = raw; }),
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

  it("once the computer with the tasks is back, sends what did not go out, as it was written and under its id", async () => {
    const h = world(() => ({ hostSeen: 5, ledger: "L" }));
    const item = h.box.add("T1", "하나", [], {});
    h.box.add("T2", "거절됨", [], {});
    h.calls[0]!.answer({ error: "host_offline" });
    h.calls[1]!.answer({ error: "no_task" });
    await h.settle();
    h.box.wake();
    expect(h.calls.map((c) => c.item.text)).toEqual(["하나", "거절됨", "하나"]);
    // Nobody has said that they still want it: whether it is too old is judged there.
    expect(h.calls[2]!.item).toMatchObject({ id: item.id, at: item.at, seenHost: { hostSeen: 5, ledger: "L" } });
    expect(stampOf(h.calls[2]!.item).confirmed).toBeUndefined();
    // Said again while it was still away: that holds for a while, not for the day it comes back.
    h.calls[2]!.answer({ error: "host_offline" });
    await h.settle();
    h.box.retry(item.id);
    expect(stampOf(h.calls[3]!.item).confirmed).toBe(true);
    h.calls[3]!.answer({ error: "host_offline" });
    await vi.advanceTimersByTimeAsync(5 * 24 * 3_600_000);
    h.box.wake();
    expect(h.calls[4]!.item.id).toBe(item.id);
    expect(stampOf(h.calls[4]!.item).confirmed).toBeUndefined();
  });

  it("does not take what the task shows for saved: it asks again until the service says so, then goes on", async () => {
    // Whichever comes first: the task with the message, or the lost answer.
    for (const early of [true, false]) {
      const h = world();
      const item = h.box.add("T1", "하나", [], {});
      h.box.add("T1", "둘", [], {});
      if (early) h.box.seen("T1", (id) => id === item.id);
      h.calls[0]!.lose();
      await h.settle();
      if (!early) h.box.seen("T1", (id) => h.taken.includes(id));
      expect(h.states()).toEqual(["하나:failed", "둘:waiting"]);
      // Sent from the field again it would arrive twice.
      expect(h.box.take(item.id)).toBeUndefined();
      await vi.advanceTimersByTimeAsync(6000);
      // Again without an answer: however long it takes, it stays written down.
      h.calls[1]!.lose();
      await vi.advanceTimersByTimeAsync(6000);
      expect(h.calls.map((c) => c.item.id)).toEqual([item.id, item.id, item.id]);
      expect(h.stored().map((i) => i.text)).toEqual(["하나", "둘"]);
      h.calls[2]!.answer({ ok: true });
      await h.settle();
      expect(h.states()).toEqual(["둘:sending"]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(h.stored().map((i) => i.text)).toEqual(["둘"]);
    }
  });

  it("says after a moment that something the task shows already is not saved yet", async () => {
    const h = world();
    h.box.add("T1", "하나", [], {});
    h.box.seen("T1", () => true);
    expect(h.states()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1500);
    expect(h.states()).toEqual(["하나:sending"]);
    h.calls[0]!.answer({ ok: true });
    await h.settle();
    expect(h.states()).toEqual([]);
  });

  it("knows which messages could not be written down, and keeps the others", async () => {
    const h = world();
    const small = h.box.add("T1", "하나", [], {});
    h.disk.room = 600;
    const big = h.box.add("T1", "둘".repeat(600), [], {});
    const next = h.box.add("T1", "셋", [], {});
    expect([small, big, next].map((i) => h.box.isLoose(i.id))).toEqual([false, true, false]);
    expect(h.stored().map((i) => i.text)).toEqual(["하나", "셋"]);
    // With the service it is safe.
    h.calls[0]!.answer({ ok: true });
    await h.settle();
    h.calls[1]!.answer({ ok: true });
    await h.settle();
    expect(h.box.isLoose(big.id)).toBe(false);
    // Nothing can be written at all.
    h.disk.room = 0;
    const last = h.box.add("T2", "넷", [], {});
    expect(h.box.isLoose(last.id)).toBe(true);
    h.disk.room = Infinity;
    h.box.add("T2", "다섯", [], {});
    expect(h.box.isLoose(last.id)).toBe(false);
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

  it("sends what a closed app left behind, asks about what the task has, and leaves what has no place or is old", async () => {
    const a = world();
    for (const text of ["접수됨", "저장 전 종료", "대기"]) a.box.add("T1", text, [], {});
    a.box.add("T9", "지운 업무", [], {});
    const old = { ...a.stored()[0]!, id: "old", text: "오래됨", lane: "T2", at: Date.now() - 3_600_000 };
    const unsaved = { ...old, id: "unsaved", text: "저장 못 함", lane: "T3", state: "failed" as const, error: "save_failed" };
    const left = [...a.stored(), old, unsaved];
    const b = world();
    b.box.resume(left, (i) => i.text === "접수됨", (i) => i.lane !== "T9");
    // Only the window may have been closed: that the service has it does not say that it is on disk.
    expect(b.states()).toEqual(["저장 전 종료:waiting", "대기:waiting"]);
    expect(b.stored().map((i) => i.text)).toContain("접수됨");
    expect(b.calls.map((c) => c.item.id)).toEqual([left[0]!.id]);
    b.calls[0]!.answer({ ok: true });
    await b.settle();
    expect(b.states()).toEqual(["저장 전 종료:sending", "대기:waiting"]);
    expect(b.states("T2")).toEqual(["오래됨:failed"]);
    expect(b.box.of("T3")).toMatchObject([{ state: "failed", error: "interrupted" }]);
    expect(b.calls.map((c) => c.item.id)).toEqual([left[0]!.id, left[1]!.id]);
  });

  it("reads nothing from damaged storage", () => {
    expect(readOutbox("{")).toEqual([]);
    expect(readOutbox('[null,{"id":1}]')).toEqual([]);
  });

  it("작성 시각과 번호는 다시 보내도 그대로이고, 확인은 사용자가 눌렀을 때만 붙는다. 실행됐을 수 있는 것은 새 번호로 나간다", async () => {
    vi.setSystemTime(1_000_000);
    let host = { hostSeen: 7, ledger: "L1" };
    const h = world(() => host);
    const item = h.box.add("T1", "하나", [], {});
    host = { hostSeen: 9, ledger: "L2" };
    h.calls[0]!.answer({ error: "request_confirm" });
    await h.settle();
    vi.setSystemTime(2_000_000);
    h.box.retry(item.id);
    expect(h.calls[1]!.item.id).toBe(h.calls[0]!.item.id);
    expect(stampOf(h.calls[1]!.item)).toEqual({ createdAt: 1_000_000, sentAt: 2_000_000, hostSeen: 7, ledger: "L1", confirmed: true });
    h.calls[1]!.answer({ error: "request_confirm", renew: true });
    await h.settle();
    h.box.retry(item.id);
    expect(h.calls[2]!.item.id).not.toBe(h.calls[0]!.item.id);
    expect(stampOf(h.calls[2]!.item)).toEqual({ createdAt: 2_000_000, sentAt: 2_000_000, hostSeen: 9, ledger: "L2" });
    // For good: only its words can go back to the field.
    h.calls[2]!.answer({ error: "request_expired" });
    await h.settle();
    h.box.retry(item.id);
    expect(h.calls).toHaveLength(3);
    expect(canRetry(item)).toBe(false);
    expect(h.box.take(item.id)?.text).toBe("하나");
  });
});
