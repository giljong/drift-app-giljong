import { expect, it } from "vitest";
import { insights } from "../src/shared/task-insights";
import type { TaskView } from "../electron/tasks/service";
import { createView, familyReceipt } from "../electron/mobile/view";
import { normalizeSettings } from "../src/shared/task-core";
import type { TasksState } from "../electron/tasks/service";

const task = (id: string, more: object = {}) => ({
  id, rootId: id, role: "lead", title: id, goal: "", projectDir: "/우리 팀", cwd: "/우리 팀",
  profileId: "opencode", agent: "opencode", status: "done", session: "idle", sessions: [],
  dependsOn: [], qa: [], events: [], addenda: [], activeMs: 75, createdAt: 10, updatedAt: 120,
  startedAt: 20, finishedAt: 120, questions: [], handoffs: [], ...more
}) as unknown as TaskView;
const review = { kinds: ["func"], results: { func: { verdict: "pass" } }, verdict: "pass", finishedAt: 120 };

it("병렬 실행과 실경과를 구별하고 요청에 대응한 판단과 실제 재개한 인계만 집계한다", () => {
  const root = task("T1", { qa: [review, review], events: [
    { type: "approval:asked", decisionId: "1", at: 21 }, { type: "approval:asked", decisionId: "2", at: 27 },
    { type: "approval:deny", decisionId: "1", at: 40 }, { type: "approval:allow", decisionId: "3", at: 50 }],
    questions: [{ to: "user", at: 10, answeredAt: 25 }, { to: "user", by: "ai", at: 25, answeredAt: 42 }],
    failedTransfers: 1, handoffs: [{ at: 40, delivered: true }, { at: 70, delivered: true, workStartedAt: 85 }] });
  const stats = insights([root, task("T2", { rootId: "T1", agent: "codex" })], {}, "", 0, 150);
  expect(stats.details).toMatchObject([{ elapsed: 100, work: 150, approvals: 19, questions: 15, decisions: 2, retries: 1,
    attempts: 3, success: 1, failed: 1, unknown: 1, limit: undefined }]);
  expect(stats.quality.get("joint")?.pass).toBe(1);
  expect(Object.fromEntries(stats.workedBy)).toEqual({ opencode: 75, codex: 75 });
});

it("두 프로젝트의 업무 천 건을 한 번씩만 집계한다", () => {
  const records = Array.from({ length: 1000 }, (_, i) => task(String(i), { projectDir: i % 2 ? "/a" : "/b", qa: [review] }));
  const start = performance.now();
  const stats = insights(records, {}, "", 0, 150);
  console.info("통계 계산 1,000건(ms)", (performance.now() - start).toFixed(2));
  expect(stats.details.length).toBe(1000);
  expect(stats.quality.get("opencode")?.pass).toBe(1000);
});

it("첫 검수 생략·중단·증거 누락과 기간 밖 비용을 분리한다", () => {
  const stats = insights([task("a", { qa: [{ ...review, stopped: true }, review] }),
    task("b", { qa: [{ verdict: "skipped", kinds: [] }] }), task("c", { qa: [{ ...review, results: {} }] }),
    task("d", { createdAt: 5, qa: [{ ...review, verdict: "fail", results: { func: { verdict: "fail" } } }, review] }),
    task("e", { projectDir: "/회사" })], { a: 2, d: 4, e: 9 }, "/우리 팀", 8, 130);
  expect(stats).toMatchObject({ usd: 2, priced: 1, eligible: 2 });
  expect(stats.quality.get("opencode")).toEqual({ pass: 0, fail: 1, stopped: 1, skipped: 1, unknown: 1 });
});

it("OpenCode 복귀 화면은 하위 업무 변경 뒤 이전 휴대폰 확인값을 재사용하지 않는다", () => {
  const tasks = [task("T1", { unseen: true, cursor: "1" }), task("T2", { rootId: "T1", unseen: true, cursor: "2" })];
  const state = { tasks, settings: normalizeSettings({}), decisions: [], live: {} } as unknown as TasksState;
  const [row] = createView(() => state).rows(state);
  expect(row).toMatchObject({ brief: "done", receipt: familyReceipt(tasks).receipt });
  tasks[1]!.cursor = "3";
  expect(row!.receipt).not.toBe(familyReceipt(tasks).receipt);
  expect(familyReceipt([]).receipt).toBe("");
});
