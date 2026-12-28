import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { world } from "./helpers/engine-world";
import { setLocale } from "../src/renderer/i18n";
import { conditionHtml } from "../src/renderer/review-evidence";
import { reviewEvidence, retryConditions } from "../src/shared/review-evidence";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); setLocale("ko"); });

async function review(criteria: string[], cases: object[], evidence: string[] = []) {
  const h = world();
  const id = await h.start("파일 처리 개선", { doneCriteria: criteria });
  await h.work(id);
  h.w.tree.files = { "src/a.py": "1" };
  await h.report(id, { summary: "파일 처리를 개선했습니다" });
  await h.work("T1.Q1");
  await h.pass("T1.Q1", { summary: "검수 결과입니다", cases, evidence });
  return { h, root: h.t(id) };
}

const first = { name: "읽기 검사", condition_ids: ["C1"], result: "pass", evidence: "세 줄을 읽음" };
it("PC 결과에 두 언어로 확인 상태와 파일 차이 링크를 표시하고 조건 문자를 이스케이프한다", async () => {
  const { root } = await review(["<읽기>", "저장"], [first]);
  const html = () => conditionHtml(root, () => "T1.Q1");
  expect(html()).toContain("확인됨");
  expect(html()).toContain("&lt;읽기&gt;");
  expect(html()).toContain('data-tab="changes"');
  expect(html()).toContain("미확인 조건만 재요청");
  setLocale("en");
  expect(html()).toContain("Verified");
  expect(html()).toContain("Unverified");
});
it("실패한 조건은 미확인 재요청에 섞지 않는다", async () => {
  const { root } = await review(["읽기", "저장"], [{ ...first, result: "fail", evidence: "한 줄 누락" }]);
  expect(reviewEvidence(root).rows.map(r => r.status)).toEqual(["fail", "unverified"]);
  expect(retryConditions(root, true).split("\n").slice(1)).toEqual(["C2 · 저장"]);
});
it("조건 ID와 사례를 연결하고 미확인 조건만 추가 지시로 만든다", async () => {
  const { root, h } = await review(["읽기", "저장", "닫기"], [
    { name: "", condition_ids: ["C3"] }, first,
    { ...first, name: "저장 검사", condition_ids: ["C2", "C9"], evidence: "저장 확인" },
  ]);
  expect(h.w.prompts["T1.Q1"]?.[0]).toContain("C3 · 닫기");
  expect(reviewEvidence(root).rows.map(r => r.status)).toEqual(["pass", "pass", "unverified"]);
  expect(root.qa[0]?.verdict).toBe("unverified");
  expect(retryConditions(root, true).split("\n").slice(1)).toEqual(["C3 · 닫기"]);
  expect(retryConditions(root, false)).toContain("C3 · 닫기");
});
it("검수 뒤 파일이 바뀌면 이전 통과를 무효화한다", async () => {
  const { root, h } = await review(["읽기"], [first]);
  expect(reviewEvidence(root).eligible).toBe(true);
  h.w.tree.files["src/a.py"] = "2";
  await h.e.checkCurrent(root.id);
  expect(root.qaStale).toBe(true);
  expect(reviewEvidence(root).rows[0]?.status).toBe("unverified");
});
it("검수 대상 버전을 잃은 경우 자동 완료를 보류한다", async () => {
  const { root, h } = await review(["읽기"], [first]);
  root.reviewed = undefined;
  await h.e.checkCurrent(root.id);
  expect(reviewEvidence(root).eligible).toBe(false);
});
it("조건이 바뀐 뒤에는 같은 번호라도 이전 검수의 통과를 쓰지 않는다", async () => {
  const { root } = await review(["읽기"], [first]);
  root.doneCriteria = ["파일 두 개 읽기"];
  expect(reviewEvidence(root)).toMatchObject({ obsolete: true, eligible: false });
});
it("연결한 증거가 유실되면 현재 판정으로 사용하지 않는다", async () => {
  const { root, h } = await review(["읽기"], [{ ...first, evidence_files: ["누락.png"] }], ["누락.png"]);
  expect(reviewEvidence(root).rows[0]?.cases[0]?.files).toEqual(["누락.png"]);
  await h.e.checkCurrent(root.id);
  expect(reviewEvidence(root)).toMatchObject({ eligible: false, missing: ["누락.png"] });
});
it("같은 시각의 추가 지시와 중단된 회차 모두 판정을 무효화한다", async () => {
  const { root } = await review(["읽기"], [first]);
  const round = root.qa[0]!;
  root.addenda.push({ at: round.startedAt, text: "한 줄 더 읽기" });
  expect(reviewEvidence(root).obsolete).toBe(true);
  root.addenda = [];
  round.stopped = true;
  expect(reviewEvidence(root).obsolete).toBe(true);
});
it("조건과 연결 정보가 없는 기존 보고는 그대로 읽는다", async () => {
  const { root } = await review([], [{ name: "기존 검사", result: "pass" }]);
  expect(root.qa[0]?.results.func?.cases).toEqual([{ name: "기존 검사", result: "pass" }]);
  expect(retryConditions(root, true)).toBe("");
});
