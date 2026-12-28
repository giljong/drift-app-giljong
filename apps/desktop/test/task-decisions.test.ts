import { describe, expect, it } from "vitest";
import { approvalRisks, needsConsent } from "../src/shared/decisions";
import { relevantNotes, type MemoryNote } from "../src/shared/memory";
import { planQa } from "../src/shared/qa-plan";
import { detectKind } from "../src/shared/work-kind";

describe("detectKind", () => {
  const none = { code: false };
  it.each([
    ["3분기 매출 엑셀을 분석해서 요약해줘", none, "research"],
    ["신규 서비스 제안서를 만들어줘", none, "plan"],
    ["회의록을 정리해서 문서로 만들어줘", none, "document"],
    ["로그인 버그를 고쳐줘", none, "dev"],
    ["왜 느린지 원인 파악해줘", { code: true }, "dev"],
    ["이거 봐줘", { code: true }, "dev"],
    ["이거 봐줘", { code: false, attachments: ["매출.xlsx"] }, "research"],
    ["Compare these two contracts", { code: true, attachments: ["a.pdf", "b.pdf"] }, "research"],
  ] as const)("%s → %s", (goal, ctx, kind) => {
    expect(detectKind(goal, ctx as { code: boolean; attachments?: string[] })).toBe(kind);
  });
  it("takes a request that names a source file for development, wherever it is made", () => {
    for (const goal of ["coupon.js에 할인을 넣어 줘", "shop/hello.js의 인사말을 바꿔 줘", "main.py 정리", "src/a.test.ts 고쳐 줘"]) expect(detectKind(goal, { code: false })).toBe("dev");
    for (const goal of ["Next.js 소개 문서를 작성해 줘", "Node.js와 Deno 비교 보고서", "회의록 정리", "report.json.md 요약", "v1.go-live 공지"]) expect(detectKind(goal, { code: false })).not.toBe("dev");
  });
});

describe("review of work that is not code", () => {
  const base = { policy: "auto" as const, work: "document" as const };
  it("reviews a written file by its content, not as a docs-only change", () => {
    expect(planQa({ ...base, changes: [{ path: "보고서.docx" }] })).toMatchObject({ kinds: ["doc"], reason: "content" });
    expect(planQa({ policy: "auto", changes: [{ path: "README.md" }] }).kinds).toEqual([]);
  });
  it("does not start a reviewer for an answer without a file", () => {
    expect(planQa({ ...base, changes: [] }).kinds).toEqual([]);
    expect(planQa({ ...base, changes: [], goal: "숫자를 검증해줘" }).kinds).toEqual(["doc"]);
  });
  it("checks code changed on the way in a repository as code", () => {
    const changes = [{ path: "report.md" }, { path: "src/a.ts", added: ["export const f = () => load();"], removed: [] }];
    expect(planQa({ ...base, changes, code: true }).kinds).toEqual(["func", "doc"]);
    expect(planQa({ ...base, changes }).kinds).toEqual(["doc"]);
  });
  it("stays off when the user turned review off", () => {
    expect(planQa({ ...base, policy: "off", changes: [{ path: "a.docx" }] }).kinds).toEqual([]);
  });
});

describe("consent", () => {
  it("is not left to the AI's own judgement of the subject", () => {
    expect(needsConsent({ text: "표를 세로로 둘까요?", options: [{ label: "세로" }, { label: "가로" }] })).toBe(false);
    expect(needsConsent({ text: "고객에게 메일을 발송할까요?" })).toBe(true);
    expect(needsConsent({ text: "Which one?", options: [{ label: "Delete the old rows" }, { label: "Keep" }] })).toBe(true);
    expect(needsConsent({ text: "Colour?", consent: true })).toBe(true);
  });
  it("names what a command could do", () => {
    expect(approvalRisks("Bash", "git push origin main")).toContain("publish");
    expect(approvalRisks("Bash", "rm -rf build")).toContain("delete");
    expect(approvalRisks("Bash", "ls -la")).toEqual([]);
  });
});

describe("project notes", () => {
  const n = (text: string, o: Partial<MemoryNote> = {}): MemoryNote => ({ id: text, kind: "decision", text, at: 0, from: "user", ...o });
  it("gives only what the request is about, plus rules and pinned notes", () => {
    const notes = [n("결제 화면은 파란 버튼을 쓴다"), n("보고서는 A4 두 쪽 이내", { kind: "rule" }), n("서버 주소는 내부망", { pinned: true }), n("로고는 SVG")];
    expect(relevantNotes(notes, "결제를 고쳐줘").map((x) => x.text)).toEqual(["서버 주소는 내부망", "보고서는 A4 두 쪽 이내", "결제 화면은 파란 버튼을 쓴다"]);
  });
  it("has a ceiling", () => {
    const many = Array.from({ length: 50 }, (_, i) => n(`규칙 ${i} ${"가".repeat(300)}`, { kind: "rule" }));
    expect(relevantNotes(many, "x").reduce((s, x) => s + x.text.length, 0)).toBeLessThanOrEqual(2400);
  });
});
