import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { Task, QaRound, CheckStep } from "../src/shared/task-core";
import { currentLive, currentSteps, queueHtml, receiptText, stepsHtml, stepTimes } from "../src/renderer/follow-up-ui";
import { standingText } from "../src/renderer/tasks-format";
import { standingOf } from "../src/shared/task-standing";
import { checksOf, eventText, qaShort, reviewOf, reviewPending } from "../src/renderer/tasks-format";
import { setLocale } from "../src/renderer/i18n";

vi.hoisted(() => { (globalThis as { document?: unknown }).document = { addEventListener() {}, documentElement: { style: {} } }; });
beforeEach(() => setLocale("ko"));
afterEach(() => setLocale("en"));

const round: QaRound = { n: 2, kinds: ["func"], carried: [], startedAt: 100, results: {}, reason: "codeOnly", files: [] };
const root = { role: "lead", status: "checking", qa: [round], events: [], addenda: [] } as unknown as Task;

it("병렬 검수 중 자동 검사와 대기 중인 화면 검수, 후속 실행을 구분한다", () => {
  const r: QaRound = { ...round, kinds: ["func", "ui"], checksPending: true, results: {} };
  const x: Task = { ...root, statusReason: "qa", qa: [r],
    followUps: [{ id: "a", revision: 1, text: "다음 단계", at: 1, source: "user" }],
    checkSteps: [{ command: "npm test", status: "running", queuedAt: 1, startedAt: 5 },
      { command: "npm run build", status: "queued", queuedAt: 1 }] };
  expect(checksOf(x).map(s => s.text)).toEqual(["실행 중", "진행 중", "자동 검사 결과 대기"]);
  expect(currentLive({ role: "qa-ui" } as Task, x, { at: 102 })).toBeUndefined();
  expect(standingText(standingOf(x, []), () => "")?.then).toContain("예약한 지시 1건");
  for (const ready of [false, true]) {
    if (ready) r.results.func = { verdict: "pass", summary: "ok", cases: [], defects: [], unverified: [], evidence: [], at: 110 };
    expect(reviewOf(x)?.rows[0]?.text).toBe("실행 중");
    expect(currentSteps(x)).toContain("npm test");
    expect(currentSteps(x)).toContain("npm run build");
    expect(currentSteps(x)).toContain('data-step-time="0"');
  }
  expect(standingOf(x, []).code).toBe("verifying");
  expect(reviewOf(x)?.rows[1]?.text).toBe("자동 검사 결과 대기");
  delete r.checksPending;
  expect(currentSteps(x)).toBe("");
  expect(checksOf(x).at(-1)?.text).toBe("진행 중");
});

it("이전 지시와 전송 준비 기록만으로 AI 전달을 확정하지 않는다", () => {
  const ack = { requestId: "요청", previous: "이전" };
  const last = { id: "새 지시", from: "user", text: "내용", kind: "instruction", at: 1, sentAt: 2 } as const;
  const x = { ...root, instructionIds: ["요청"], outbox: [last] };
  expect(receiptText({ ...x, outbox: [{ ...last, id: "이전" }] }, ack)).toContain("미확인");
  expect(receiptText({ ...x, outbox: [{ ...last, open: true }] }, ack)).toContain("미확인");
  expect(receiptText({ ...x, uncertainInstructions: [last.id] }, ack)).toContain("미확인");
  expect(receiptText(x, ack)).toContain("전달됨");
});

it("실행 중인 항목은 읽기 전용이고 예약 항목은 버전과 첨부 이름만 표시한다", () => {
  const item = { source: "user", id: "가", revision: 2, text: "<script>", at: 1, files: [{ name: "가.txt", path: "/비공개", size: 1 }] } as const;
  const entry = { ...item, files: [...item.files] };
  const html = queueHtml(entry, [{ ...entry, id: "나" }]);
  expect(html).toContain("가.txt");
  expect(html).not.toContain("비공개");
  expect(html).not.toContain("<script>");
  expect(html).not.toContain('data-item="가"');
  expect(html.match(/data-item="나" data-revision="2"/g)).toHaveLength(2);
});

it("이전 회차와 참여하지 않은 검수자의 출력을 숨긴다", () => {
  const reviewer = { role: "qa-func" } as Task;
  expect(currentLive(reviewer, root, { at: 99 })).toBeUndefined();
  expect(currentLive(reviewer, root, { at: 101 })).toEqual({ at: 101 });
  expect(currentLive({ role: "qa-ui" } as Task, root, { at: 101 })).toBeUndefined();
  expect(currentLive(reviewer, { ...root, status: "paused" }, { at: 101 })).toBeUndefined();
  expect(currentLive(root, root, { at: 99 })).toBeUndefined();
  expect(currentLive({ ...root, qa: [] }, root, { at: 101 })).toBeUndefined();
});

it("수정 중에는 지난 실패를 현재 검사로 집계하지 않는다", () => {
  const x: Task = { ...root, status: "running", statusReason: "fixing", qa: [{ ...round, verdict: "fail", verify: { status: "failed", summary: "오류" } }] };
  expect(reviewPending(x)).toBe(true);
  expect(checksOf(x)).toEqual([]);
  expect(qaShort(x)?.text).toContain("확인 대기");
  expect(reviewOf(x)?.rows[1]?.text).toContain("확인 대기");
  expect(reviewPending({ ...root, requirementRevision: 2 })).toBe(true);
});

it("검사 명령과 시간 초과 조치, 재사용 및 생략 사유를 구분한다", () => {
  const step: CheckStep = { command: "검사 <입력>", queuedAt: 0, startedAt: 2000, status: "running" };
  expect(stepTimes(step, 5000)).toBe("대기 2초 · 실행 3초");
  const html = stepsHtml([{ ...step, status: "timeout", finishedAt: 6000 }, { ...step, status: "skipped", reason: "변경 없음", reused: true }]);
  for (const text of ["시간 초과", "다시 시도", "실행 4초", "결과 재사용", "생략", "변경 없음", "&lt;입력&gt;"]) expect(html).toContain(text);
  expect(eventText({ type: "progress:status", text: "checking" })).toBe("진행 상황 조회");
});

it("자동 검사 대기와 독립 검수 대기를 별도로 표시한다", () => {
  const x: Task = { ...root, qa: [], checkSteps: [{ command: "검사", status: "queued", queuedAt: 1 }] };
  expect(reviewOf(x)?.rows.slice(0, 2).map(row => row.text)).toEqual(["대기 중", "대기"]);
});

it("새 회차 시작 직후에는 이전 통과나 실행 중으로 표시하지 않는다", () => {
  const x: Task = { ...root, qa: [{ ...round, verdict: "pass" }], checkSteps: [] };
  expect(reviewOf(x)?.rows.slice(0, 2).map(row => row.text)).toEqual(["대기 중", "대기"]);
  expect(reviewOf(x)?.next).toContain("검수 준비");
  expect(reviewOf(x, true)?.next).toContain("결정");
});
