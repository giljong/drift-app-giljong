/** What a finished or running task says about who has checked it, and small things every screen shares. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.hoisted(() => { (globalThis as { document?: unknown }).document = { addEventListener() {}, documentElement: { style: {} } }; });
import { setLocale } from "../src/renderer/i18n";
import { chatOf, movesText } from "../src/renderer/tasks-chat";
import { mapHtml, movesHtml, type CollabDeps } from "../src/renderer/tasks-collab";
import { checksOf, dayTime, elapsed, qaShort, reviewOf, reviewTiles, shownState, verdictOf } from "../src/renderer/tasks-format";
import { tellApart } from "../src/renderer/tasks-projects";
import { tipPlace } from "../src/renderer/tips";
import { movesOf } from "../src/shared/collab";
import type { TaskView } from "../electron/tasks/service";
import type { Task } from "../src/shared/task-core";

beforeEach(() => setLocale("ko"));
afterEach(() => setLocale("en"));

const task = (o: Partial<Task>): Task => ({ id: "T1", rootId: "T1", role: "lead", title: "Lead", goal: "Do it", status: "done", session: "idle", qa: [], addenda: [], events: [], questions: [], outbox: [], handoffs: [], dependsOn: [], sessions: [], scope: [], activeMs: 0, createdAt: 1, updatedAt: 1, profileId: "claude", agent: "claude", ...o }) as unknown as Task;
const report = (unverified: string[] = []): Task["report"] => ({ at: 5, outcome: "done", summary: "s", changedFiles: [], artifacts: [], checks: [], unverified }) as unknown as Task["report"];
const round = (o: object): Task["qa"][number] => ({ n: 1, kinds: ["func"], carried: [], reason: "codeOnly", files: [], startedAt: 10, finishedAt: 20, verdict: "pass", verify: { status: "passed", summary: "npm test" }, results: { func: { verdict: "pass", summary: "", defects: [], cases: [], unverified: [], evidence: [] } }, ...o }) as unknown as Task["qa"][number];
const texts = (x: Task): string[] => reviewOf(x)!.rows.map((r) => r.text);

describe("a task's state in lists", () => {
  it("ended with its review out of date is not done, and stopped with defects is not only paused", () => {
    expect(shownState(task({ qa: [round({})] }))).toMatchObject({ text: "완료", mark: "done", check: false });
    expect(shownState(task({ qa: [round({})], qaStale: true }))).toMatchObject({ text: "AI 재검수 필요", tone: "review", mark: "again", check: true });
    // A later task had the change reviewed: nothing is left to do.
    expect(shownState(task({ qa: [round({})], qaStale: true, qaLater: ["T4"] }))).toMatchObject({ mark: "done", check: false });
    expect(shownState(task({ status: "paused", qa: [round({ verdict: "fail", results: { func: { verdict: "fail", defects: [{ title: "d", severity: "high" }], unverified: [], cases: [] } } })] }))).toMatchObject({ text: "검수 실패", tone: "bad", check: true });
    expect(shownState(task({ status: "paused", qa: [] }))).toMatchObject({ text: "일시 중지됨", mark: "paused", check: false });
  });
});

describe("who has checked a task", () => {
  it("tells automatic checks, the AI review and the user apart", () => {
    const x = task({ qa: [round({})], report: report() });
    expect(texts(x)).toEqual(["통과", "통과", "없음"]);
    expect(reviewOf(x)).toMatchObject({ title: "검수를 통과했습니다", tone: "ok", ask: "", changed: "" });
  });
  it("names each reviewer only while its word is about the result as it is now", () => {
    const names = (x: ReturnType<typeof task>): string[] => reviewTiles(x, reviewOf(x)!).map((k) => `${k.name}: ${k.text}`);
    expect(names(task({ qa: [round({})], report: report() }))).toEqual(["자동 검사: 통과", "기능 QA: 통과", "내가 볼 것: 없음"]);
    expect(names(task({ qa: [round({})], report: report(), qaStale: true }))[1]).toBe("다른 AI의 검수: 변경 전 파일만 통과");
  });
  it("a pass before a later change counts for nothing now, and an AI can look again", () => {
    const x = task({ qa: [round({})], report: report(["실제 결제"]), qaStale: true, events: [{ at: 30, type: "qa:stale", text: "a.ts, b.ts" }] });
    const r = reviewOf(x)!;
    expect(texts(x)).toEqual(["통과 (변경 전 기준)", "변경 전 파일만 통과", "AI가 확인하지 못한 항목 1개"]);
    expect(r).toMatchObject({ ask: "again", changed: "a.ts, b.ts", open: ["실제 결제"] });
    expect(r.next).toContain("AI에게 재검수를 맡길 수 있습니다");
    expect(r.title).toBe("다시 검수해야 합니다");
    expect(qaShort(x)!.tone).not.toBe("need");
  });
  it("changed by a later task that passed its own review: said quietly, and the old pass still does not count", () => {
    const x = task({ qa: [round({})], report: report(), qaStale: true, qaLater: ["T4"], events: [{ at: 30, type: "qa:stale", text: "a.ts" }] });
    expect(qaShort(x)).toEqual({ text: "이후 T4에서 변경됨", tone: "rest" });
    expect(texts(x).slice(0, 2)).toEqual(["통과 (변경 전 기준)", "통과 (변경 전 기준)"]);
    expect(reviewOf(x)).toMatchObject({ ask: "", later: true, changed: "a.ts" });
    expect(reviewOf(x)!.next).toContain("T4");
    expect(checksOf(x)).toEqual([]);
  });
  it("does not speak of a review that never took place", () => {
    const x = task({ qa: [round({ kinds: [], results: {}, verify: undefined, verdict: "skipped", reason: "noChanges" })], report: report(), qaStale: true });
    expect(texts(x).slice(0, 2)).toEqual(["실행 안 함", "받지 않음"]);
    expect(reviewOf(x)).toMatchObject({ ask: "first" });
    expect(qaShort(x)!.text).toBe("AI 검수 전 변경 있음");
  });
  it("while it is reviewed, fixed, asked more or paused it says who is at it", () => {
    expect(reviewOf(task({ status: "checking", statusReason: "verify" }))!.next).toContain("직접 할 일은 없으며");
    expect(reviewOf(task({ status: "running", statusReason: "fixing", qa: [round({ verdict: "fail" })] }))!.next).toContain("자동으로 다시 검수");
    const more = { qa: [round({})], report: report(), addenda: [{ at: 40, text: "more" }] };
    expect(reviewOf(task({ status: "running", ...more }))!.rows[1]!.text).toBe("이전 결과만 검수함");
    expect(reviewOf(task({ status: "paused", ...more }))!.next).toContain("멈춰 있습니다");
    expect(reviewOf(task({ status: "waiting", waitingFor: "decision", qa: [round({ verdict: "unverified" })] }))!.rows[2]).toMatchObject({ text: "지금 필요", tone: "need" });
    expect(reviewOf(task({}))).toBeNull();
  });
  it("a check that ended before it was over has not passed, and its reviewer is not at work any more", () => {
    const open = round({ verdict: undefined, finishedAt: undefined, results: {} });
    for (const status of ["paused", "cancelled"] as const) {
      const x = task({ status, qa: [open], report: report() });
      expect(texts(x)[1]).toBe("끝나지 않음");
      expect(qaShort(x)).toMatchObject({ text: expect.stringContaining("끝나지 않음"), tone: "rest" });
      expect(checksOf(x).map((c) => c.text)).not.toContain("진행 중");
    }
    expect(checksOf(task({ status: "checking", qa: [open] })).map((c) => c.text)).toContain("진행 중");
    expect(verdictOf(task({ status: "checking", qa: [open, round({ n: open.n + 1 })] }), open)).toBe("stopped");
    const given = task({ status: "cancelled", qa: [round({})], report: report(), addenda: [{ at: 40, text: "more" }] as never });
    expect(reviewOf(given)!.next).toBe("");
  });
  it("says that it is the user's turn when a reviewer asks, and not when a limit runs out by itself", () => {
    const x = task({ status: "checking", qa: [round({ verdict: undefined, finishedAt: undefined, results: {} })] });
    expect(reviewOf(x)!.next).toContain("직접 할 일은 없으며");
    expect(reviewOf(x, true)).toMatchObject({ next: "업무가 사용자의 결정을 기다리고 있습니다." });
    expect(reviewOf(x, true)!.rows[2]).toMatchObject({ text: "지금 필요", tone: "need" });
    expect(reviewOf(task({ status: "waiting", waitingFor: "decision", hold: { auto: true } as never, qa: [round({})] }))!.rows[2]!.tone).not.toBe("need");
  });
  it("a review broken off by a pause or a new instruction is nobody's judgement", () => {
    const cut = round({ verdict: "unverified", stopped: true, results: {} });
    expect(qaShort(task({ status: "paused", qa: [cut] }))).toEqual({ text: "검수 끝나지 않음", tone: "rest" });
    expect(reviewOf(task({ status: "running", qa: [cut], addenda: [{ at: 999, text: "more" }] as never }))!.rows[1]).toMatchObject({ text: "끝나지 않음", tone: "rest" });
    expect(qaShort(task({ status: "waiting", waitingFor: "decision", qa: [round({ verdict: "unverified", results: {} })] }))!.text).toContain("판단 보류");
  });
  it("failed checks show although nobody was asked to review", () => {
    const x = task({ status: "waiting", waitingFor: "decision", qa: [round({ kinds: [], results: {}, verdict: "skipped", verify: { status: "failed", summary: "typecheck" } })], report: report() });
    expect(qaShort(x)).toEqual({ text: "자동 검사 실패", tone: "need" });
    expect(checksOf(x).map((c) => c.text)).toEqual(["실패: typecheck"]);
  });
  it("a task that stopped with defects left says that first, not only that it stopped", () => {
    const bad = round({ verdict: "fail", results: { func: { verdict: "fail", summary: "", defects: [{ title: "합계가 음수가 됨", severity: "high" }], cases: [], unverified: [], evidence: [] } } });
    const r = reviewOf(task({ status: "paused", statusReason: "restart", qa: [bad] }))!;
    expect(r).toMatchObject({ title: "결함이 남은 채 멈춰 있습니다", tone: "bad", defects: ["합계가 음수가 됨"] });
    expect(r.next).toContain("재개하면");
    expect(reviewOf(task({ status: "paused", qa: [round({})] }))!.title).toBe("멈춰 있습니다");
  });
});

describe("the page of how AIs work together", () => {
  const lead = task({ addenda: [{ at: 100, text: "more" }], qa: [round({ startedAt: 120 })], status: "running", outbox: [] });
  const part = (id: string, o: Partial<Task>): Task => task({ id, role: "implement", title: `Part ${id}`, goal: `Goal ${id}\nin two lines`, ...o } as Partial<Task>);
  const family = [lead, part("T1.1", { createdAt: 5, finishedAt: 50 }), part("T1.2", { createdAt: 110, status: "running", session: "working" }), part("T1.3", { createdAt: 110, status: "queued", dependsOn: ["T1.2"] }), task({ id: "T1.Q", role: "qa-func", title: "QA" } as Partial<Task>)] as unknown as TaskView[];
  const deps: CollabDeps = { family: () => family, nameOf: (id) => family.find((x) => x.id === id)?.title ?? id, who: () => "AI", status: (x) => ({ text: x.status, tone: "work", note: "" }), live: () => "", waits: () => "", toggled: new Map(), peeked: () => "T1.2", now: () => 200 };
  it("shows steps, what a part hangs on, and folds what belongs to an earlier request", () => {
    const html = mapHtml(family[0]!, deps, 100);
    expect(html).toContain("하위 업무 1단계");
    expect(html).toContain("하위 업무 2단계");
    expect(html).toContain("Part T1.2 결과를 기다림");
    expect(mapHtml({ ...family[0]! }, { ...deps, family: () => family.map((x) => (x.id === "T1.3" ? { ...x, startedAt: 150 } : x)) }, 100)).toContain("Part T1.2 결과를 이어받음");
    expect(html).toContain("1차 통과");
    expect(html.indexOf('data-node="T1.1"')).toBeGreaterThan(html.indexOf("이전 요청에서 끝난 하위 업무 1개"));
    // A card opens beside the page and never leads away from it.
    expect(html).not.toContain("data-open=");
    expect(html).toMatch(/is-open" data-peek="T1\.2"/);
  });
  it("names only the other side in the details of one AI", () => {
    const mine = movesOf(family[0] as Task, family as unknown as Task[]).filter((m) => m.to === "T1.2" || m.from === "T1.2");
    const html = movesHtml(mine, deps, "x", "T1.2");
    expect(html).toContain("Lead</button>에게서");
    expect(html).not.toContain('data-peek="T1.2"');
  });
  it("parts given out together are one line in the conversation", () => {
    const row = chatOf(family[0] as Task, family as unknown as Task[], { steps: [] }).filter((i) => i.k === "move" && i.move.kind === "delegate");
    expect(row).toHaveLength(2);
    expect(movesText(row[1] as never, deps.nameOf)).toMatchObject({ title: "하위 업무 2개를 맡김", body: "- Part T1.2\n- Part T1.3" });
  });
});

describe("what the records say of who did what", () => {
  const base = { rootId: "T1", session: "idle" } as Partial<Task>;
  it("an answer that an AI gave itself does not come from the user, and each reviewer's defects are its own", () => {
    const res = (title: string) => ({ verdict: "fail", summary: "", defects: [{ title }], cases: [], unverified: [], evidence: [] });
    const lead = task({ questions: [{ id: "q", at: 3, from: "T1", to: "user", text: "A or B?", answer: "A", answeredAt: 4, by: "ai" }] as never, outbox: [{ id: "m", at: 21, kind: "defects", from: "drift", text: "" }] as never, qa: [round({ kinds: ["func", "ui"], verdict: "fail", results: { func: res("one"), ui: res("two") } })] });
    const all = [lead, task({ ...base, id: "T1.Q1", role: "qa-func" }), task({ ...base, id: "T1.Q2", role: "qa-ui" })];
    const moves = movesOf(lead, all);
    expect(moves.filter((m) => m.kind === "defects").map((m) => [m.from, m.text])).toEqual([["T1.Q1", "one"], ["T1.Q2", "two"]]);
    const deps = { family: () => all, nameOf: (id: string) => (id === "user" ? "나" : id), toggled: new Map() } as unknown as CollabDeps;
    const said = movesHtml(moves.filter((m) => m.kind === "answer"), deps, "x", "T1");
    expect(said).toContain("추천안으로 직접 결정");
    expect(said).not.toContain("에게서");
  });
});

describe("words and places every screen shares", () => {
  it("says lengths and times in the language of the window", () => {
    expect([elapsed(9_000), elapsed(240_000), elapsed(252_000), elapsed(3_900_000), elapsed(7_200_000)]).toEqual(["9초", "4분", "4분 12초", "1시간 5분", "2시간"]);
    const now = new Date(2026, 11, 26, 22, 0).getTime();
    // The words for the half of the day come from the runtime: Electron says 오후 where Node with newer language data says PM.
    expect(dayTime(now - 3_600_000, now)).toBe(new Date(now - 3_600_000).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" }));
    expect(dayTime(now - 86_400_000, now)).toContain("25");
  });
  it("tells folders with the same name apart by the nearest folder that differs", () => {
    const m = tellApart([{ dir: "/a/demo/shop", name: "shop" }, { dir: "/b/check/shop", name: "shop" }, { dir: "/a/blog", name: "blog" }]);
    expect([...m]).toEqual([["/a/demo/shop", "shop · demo"], ["/b/check/shop", "shop · check"]]);
    expect(tellApart([{ dir: "/x/dev/app", name: "app" }, { dir: "/y/dev/app", name: "app" }]).get("/x/dev/app")).toBe("app · x");
  });
  it("tells three apart that no single folder does", () => {
    const names = tellApart(["/a/one/app", "/b/one/app", "/a/two/app"].map((dir) => ({ dir, name: "app" })));
    expect([...names.values()]).toEqual(["app · a/one", "app · b/one", "app · a/two"]);
  });
  it("a tooltip stays inside the window", () => {
    const win = { w: 1000, h: 600 };
    expect(tipPlace({ left: 0, top: 100, right: 50, bottom: 130 }, 80, 30, win, true)).toEqual({ x: 60, y: 100, side: "right" });
    expect(tipPlace({ left: 960, top: 570, right: 990, bottom: 590 }, 200, 30, win, false)).toEqual({ x: 792, y: 532, side: "above" });
  });
});
