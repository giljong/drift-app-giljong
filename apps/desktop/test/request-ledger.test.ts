import { describe, expect, it } from "vitest";
import { cleanStamp, createLedger, EXPIRE_MS, FRESH_MS, KEEP_MS, type LedgerState, type RequestStamp } from "../src/shared/request-ledger";

const DAY = 24 * 3_600_000;
const T0 = 1_800_000_000_000;
function world(saved?: LedgerState, at = T0) {
  let now = at;
  let n = 0;
  const ledger = createLedger(saved, { now: () => now, newId: () => `ledger-${++n}` });
  return { ledger, to: (t: number) => { now = t; }, stamp: (age: number, more: RequestStamp = {}): RequestStamp => ({ createdAt: 5_000, sentAt: 5_000 + age, hostSeen: now, ledger: ledger.id, ...more }) };
}

describe("요청을 받을지 정하는 규칙", () => {
  it("F7a·F7b: 정확히 10분과 30일은 앞 구간에 넣고, 확인받은 요청만 10분을 넘겨도 받는다", () => {
    const { ledger, stamp } = world();
    const judge = (age: number, more?: RequestStamp) => ledger.judge("r", "h", stamp(age, more));
    expect(judge(FRESH_MS)).toEqual({ take: true });
    expect(judge(FRESH_MS + 1000)).toEqual({ error: "request_confirm" });
    expect(judge(FRESH_MS + 1000, { confirmed: true })).toEqual({ take: true });
    expect(judge(EXPIRE_MS)).toEqual({ error: "request_confirm" });
    expect(judge(EXPIRE_MS, { confirmed: true })).toEqual({ take: true });
    expect(judge(EXPIRE_MS + 1000, { confirmed: true })).toEqual({ error: "request_expired" });
  });

  it("F7c·F7f: 받은 요청은 나이와 관계없이 저장된 결과를 답하고, 내용이 다르면 거절한다", () => {
    const { ledger, stamp } = world();
    ledger.note({ id: "r", hash: "h", kind: "instruct" });
    ledger.settle("r", { ok: true });
    expect(ledger.judge("r", "h", stamp(31 * DAY))).toMatchObject({ row: { result: { ok: true } } });
    expect(ledger.judge("r", "other", stamp(0))).toEqual({ error: "request_conflict" });
  });

  it("F7d: 기록이 지워진 요청은 기기 시계를 되돌려 보내도 받지 않는다", () => {
    const { ledger, to, stamp } = world();
    const first = stamp(0);
    ledger.note({ id: "r", hash: "h", kind: "instruct" });
    ledger.settle("r", { ok: true });
    // Used now and then, so its clock is known to be right.
    for (let d = 20; d <= 100; d += 20) { to(T0 + d * DAY); ledger.prune(() => false); }
    expect(ledger.get("r")).toBeUndefined();
    expect(ledger.judge("r", "h", { ...first, confirmed: true })).toEqual({ error: "request_confirm", renew: true });
  });

  it("F7e: 다른 장부에 보낸 요청, 시각이 없거나 거꾸로 된 요청은 새 번호로만 다시 보낼 수 있다", () => {
    const { ledger, stamp } = world();
    for (const s of [stamp(0, { ledger: "other" }), stamp(-1), stamp(0, { createdAt: undefined }), stamp(0, { hostSeen: undefined }), {}])
      expect(ledger.judge("r", "h", { ...s, confirmed: true })).toEqual({ error: "request_confirm", renew: true });
  });

  it("시각을 보내지 않는 이전 앱의 요청은 받되, 시각이 있어야 하는 연결에서는 받지 않는다", () => {
    const { ledger } = world();
    expect(ledger.judge("r", "h")).toEqual({ take: true });
    expect(ledger.judge("r", "h", undefined, true)).toEqual({ error: "request_confirm", renew: true });
    expect(cleanStamp({ createdAt: "1", sentAt: NaN, ledger: 3, confirmed: "yes" })).toEqual({});
  });

  it("상태 조회는 받은 적 없음, 다른 장부, 결과를 구분한다", () => {
    const { ledger } = world();
    expect(ledger.status("r", "h", ledger.id)).toBeNull();
    expect(ledger.status("r", "h", "other")).toEqual({ error: "request_confirm", renew: true });
    ledger.note({ id: "r", hash: "h", kind: "create" });
    expect(ledger.status("r", "h", "other")).toMatchObject({ row: { id: "r" } });
  });
});

describe("기록을 지우는 규칙", () => {
  const done = (w: ReturnType<typeof world>, id: string): void => { w.ledger.note({ id, hash: "h", kind: "instruct" }); w.ledger.settle(id, { ok: true }); };

  it("끝난 지 90일이 지난 것만 지운다. 결과를 모르거나 업무가 남은 것은 두고, 개수로는 지우지 않는다", () => {
    const w = world();
    for (let i = 0; i < 1000; i++) done(w, `r${i}`);
    w.ledger.note({ id: "unknown", hash: "h", kind: "instruct" });
    w.to(T0 + 29 * DAY); w.ledger.prune(() => false);
    w.to(T0 + 58 * DAY); w.ledger.prune(() => false);
    w.to(T0 + 87 * DAY); w.ledger.prune(() => false);
    w.to(T0 + KEEP_MS);
    expect(w.ledger.prune(() => false)).toBe(0);
    w.to(T0 + KEEP_MS + 1);
    expect(w.ledger.prune((r) => r.id === "r1")).toBe(999);
    expect(w.ledger.get("unknown")).toBeDefined();
    expect(w.ledger.get("r1")).toBeDefined();
  });

  it("F7g: 시계가 뒤로 가거나 1년 앞으로 가도 지우지 않고, 앞으로 간 것은 알린다", () => {
    const w = world();
    done(w, "r");
    w.to(T0 - DAY);
    expect(w.ledger.clock()).toBe(T0);
    expect(w.ledger.prune(() => false)).toBe(0);
    expect(w.ledger.clockAhead()).toBe(false);

    w.to(T0 + 365 * DAY);
    expect(w.ledger.prune(() => false)).toBe(0);
    expect(w.ledger.clockAhead()).toBe(true);
    // Also after a restart, and once the clock is right again.
    const again = world(structuredClone(w.ledger.state()), T0 + 365 * DAY + 3_600_000);
    expect(again.ledger.prune(() => false)).toBe(0);
    again.to(T0 + DAY);
    expect(again.ledger.prune(() => false)).toBe(0);
    expect(again.ledger.clockAhead()).toBe(false);
    expect(again.ledger.get("r")).toBeDefined();
  });

  it("오래 쓰지 않은 컴퓨터의 시계는 하루 더 이어지면 믿는다", () => {
    const w = world();
    done(w, "r");
    w.to(T0 + 200 * DAY);
    expect(w.ledger.prune(() => false)).toBe(0);
    w.to(T0 + 201 * DAY);
    expect(w.ledger.prune(() => false)).toBe(1);
    expect(w.ledger.clockAhead()).toBe(false);
  });
});
