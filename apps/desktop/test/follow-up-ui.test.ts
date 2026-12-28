import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { Task, QaRound, CheckStep } from "../src/shared/task-core";
import { currentLive, queueHtml, receiptText, stepsHtml, stepTimes } from "../src/renderer/follow-up-ui";
import { checksOf, eventText, qaShort, reviewOf, reviewPending } from "../src/renderer/tasks-format";
import { setLocale } from "../src/renderer/i18n";

vi.hoisted(() => { (globalThis as { document?: unknown }).document = { addEventListener() {}, documentElement: { style: {} } }; });
beforeEach(() => setLocale("ko"));
afterEach(() => setLocale("en"));

const round: QaRound = { n: 2, kinds: ["func"], carried: [], startedAt: 100, results: {}, reason: "codeOnly", files: [] };
const root = { role: "lead", status: "checking", qa: [round], events: [], addenda: [] } as unknown as Task;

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
