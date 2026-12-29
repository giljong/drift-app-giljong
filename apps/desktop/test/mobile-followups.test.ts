import { expect, it } from "vitest";
import { createView, forPhone } from "../electron/mobile/view";
import type { TasksState, TaskView } from "../electron/tasks/service";
import { normalizeSettings } from "../src/shared/task-core";
import { getLocale, setLocale } from "../src/renderer/i18n";

it("기능 검수가 먼저 통과한 뒤 자동 검사가 실패한 최신 회차를 펼친다", () => {
  const { task, detail } = fixture();
  task.status = "waiting";
  task.statusReason = "verify_failed";
  task.waitingFor = "decision";
  const r = task.qa.at(-1)!;
  r.stopped = true;
  r.verdict = "unverified";
  r.results.func = { verdict: "pass", summary: "기능 확인", cases: [], defects: [], unverified: [], evidence: [], at: 15 };
  const sections = detail().sections;
  const active = sections.find(s => s.id === "qa-2");
  expect(active?.open).toBe(true);
  expect(active?.title).toMatch(/자동 검사 실패|Automatic checks Failed/);
  expect(JSON.stringify(active)).toMatch(/실패|Failed/);
  expect(JSON.stringify(active)).toContain("기능 확인");
  expect(sections.some(s => s.id === "recheck-pending")).toBe(false);
  expect(sections.find(s => s.id === "qa-1")?.open).toBe(false);
});

function fixture() {
  const task = {
    id: "T1", rootId: "T1", role: "lead", title: "작업", goal: "", projectDir: "/a", cwd: "/a", profileId: "claude",
    agent: "claude", status: "checking", session: "idle", sessions: [], dependsOn: [], scope: [], events: [], questions: [],
    proposals: [], handoffs: [], addenda: [], doneCriteria: [], activeMs: 0, updatedAt: 10,
    followUps: [{ id: "f", text: "추가", revision: 2, files: [{ path: "/private/secret" }], requestId: "internal" }],
    activeFollowUp: { id: "a", revision: 1, text: "TOKEN=secret /private/path" },
    qa: [
      { n: 1, kinds: ["func"], carried: [], reason: "always", results: {}, verdict: "fail", startedAt: 1 },
      { n: 2, kinds: ["func"], carried: [], reason: "always", results: {}, startedAt: 10,
        verify: { status: "failed", summary: "secret", steps: [
          { command: "npm run test /private/path --token secret", queuedAt: 10, startedAt: 1010, finishedAt: 4010, status: "timeout" },
          { command: "lint", queuedAt: 10, status: "skipped", reason: "unchanged", reused: true },
        ] } },
    ],
  } as unknown as TaskView;
  const state = { tasks: [task], settings: normalizeSettings({}), decisions: [], live: { T1: { at: 2, said: "이전 출력" } },
    agents: {}, signedOut: [], missing: [], hosts: [], accounts: {}, services: {} } as unknown as TasksState;
  const view = createView(() => state);
  return { task, state, view, detail: () => view.detail("T1", () => "")! };
}

it("지시 번호와 버전 및 첨부 개수만 전달하고 가려진 본문 수정을 막는다", () => {
  const { detail, task } = fixture();
  const d = detail();
  expect(d.instructionModes?.map(m => m.id)).toEqual(["auto", "after", "now"]);
  expect(d.instructionReview).toBe(true);
  expect(d.instructionModes?.[0].label).toMatch(/검수 종료 후 실행|After this review/);
  task.status = "running";
  expect(detail().instructionReview).toBe(false);
  expect(detail().instructionModes?.[0].label).toMatch(/바로 전달|Send now/);
  task.status = "checking";
  expect(d.followUps).toEqual([{ id: "f", revision: 2, text: "추가", editable: true, attachments: 1 }]);
  expect(d.activeFollowUp?.editable).toBe(false);
  expect(JSON.stringify(d)).not.toMatch(/private|secret|internal|이전 출력/);
  task.archived = true;
  expect(detail().instructionModes).toEqual([]);
});

it("응답을 잃은 휴대폰에는 스스로 물은 지시가 도착했는지만 알린다", () => {
  const { view, task } = fixture();
  const [mine, waits, never] = ["1", "2", "3"].map((n) => `${n.repeat(8)}-0000-4000-8000-000000000000`) as [string, string, string];
  Object.assign(task, { instructionIds: [`phone:${mine}`, "other-phone:4"] });
  task.followUps![0]!.requestId = `phone:${waits}`;
  expect(view.detail("T1", () => "", undefined, [mine, waits, never])!.arrived).toEqual([mine, waits]);
  expect(view.detail("T1", () => "")!.arrived).toEqual([]);
});

it("현재 회차를 먼저 열고 자동 검사 시간과 생략 사유를 독립 검수와 구분한다", () => {
  const { detail, task } = fixture();
  const rounds = () => detail().sections.filter(s => s.id.startsWith("qa-"));
  expect(rounds().map(r => [r.id, r.open])).toEqual([["qa-2", true], ["qa-1", false]]);
  const text = JSON.stringify(rounds()[0]);
  expect(text).toContain("npm run test");
  expect(text).toMatch(/Timed out|시간 초과/);
  expect(text).toMatch(/3s|3초/);
  expect(text).toContain("unchanged");
  expect(text).toMatch(/Independent review|독립 검수/);
  task.requirementRevision = 1;
  expect(rounds().every(r => !r.open)).toBe(true);
  expect(detail().sections.some(s => s.id === "recheck-pending")).toBe(true);
});

it("검사 전환 시 새로고침하고 이전 회차의 실시간 출력을 지운다", () => {
  const { task, state, view, detail } = fixture();
  const pulse = () => view.rows(forPhone(state))[0]!.pulse;
  const before = pulse();
  delete task.qa[1]!.verify;
  task.checkSteps = [{ command: "npm test", status: "running", queuedAt: 11, startedAt: 12 }];
  expect(pulse()).not.toBe(before);
  expect(detail().sections.find(s => s.id === "automatic")?.open).toBe(true);
  const log = view.activity("T1", { source: "none", steps: [{ kind: "ai", text: "이전 출력", at: 2 }], plan: [] });
  expect(log?.said).toBe("");
  expect(log?.now).not.toContain("이전 출력");
});

it("진행 조회와 AI 전달 여부를 한국어와 영어로 구별한다", () => {
  const original = getLocale();
  try {
    for (const locale of ["ko", "en"] as const) {
      setLocale(locale);
      const { task, detail } = fixture();
      task.outbox = [{ id: "i", from: "user", kind: "instruction", at: 10, text: "지시", open: true }];
      expect(detail().instructionState).toContain(locale === "ko" ? "미확인" : "unconfirmed");
      delete task.outbox[0]!.open;
      task.outbox[0]!.sentAt = 11;
      expect(detail().instructionState).toContain(locale === "ko" ? "전달됨" : "delivered");
      task.events.push({ type: "progress:status", at: 12, text: "checking" });
      expect(detail().instructionState).toContain(detail().status.text);
    }
  } finally {
    setLocale(original);
  }
});

it("협업과 검수 시작 전, 단독 수행과 기록 없는 완료를 구별한다", () => {
  const { task, detail } = fixture();
  task.qa = [];
  const stage = (id: string) => JSON.stringify(detail().sections.find(s => s.id === id));
  task.status = "queued";
  expect(stage("team-stage")).toMatch(/판단 전|Awaiting assignment/);
  task.status = "running";
  expect(stage("team-stage")).toMatch(/단독 수행|independently/);
  expect(stage("qa-stage")).toMatch(/구현 완료 대기|Waiting for implementation/);
  task.status = "done";
  expect(stage("team-stage")).toMatch(/하위 업무 없음|No subtasks/);
  expect(stage("qa-stage")).toMatch(/기록 없음|No review recorded/);
});
