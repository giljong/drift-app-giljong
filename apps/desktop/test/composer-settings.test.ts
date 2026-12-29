/** What a new chat says of its settings while they are closed: what holds, then only what was changed. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.hoisted(() => { (globalThis as { document?: unknown }).document = { addEventListener() {}, documentElement: { style: {} } }; });
import { setLocale } from "../src/renderer/i18n";
import { changedSettings, settingsHtml, settingsSummary, type ChatSettings } from "../src/renderer/tasks-composer";
import { reportLine } from "../src/renderer/tasks-format";
import type { TaskPolicy } from "../src/shared/task-core";

beforeEach(() => setLocale("ko"));
afterEach(() => setLocale("en"));

const base = { decisions: "recommend", qa: "auto", delegation: "auto", handoff: "ask", permission: "cli", git: "commit", autoFix: true, confirmResult: false } as TaskPolicy;
const chat = (o: Partial<ChatSettings> = {}): ChatSettings => ({ mode: "team", base, own: {}, kind: "", worktree: false, worktreeBase: false, criteria: 0, ...o });

describe("settings of a new chat in one line", () => {
  it("names the review and the Git permission, and nothing that is as usual", () => {
    expect(settingsSummary(chat())).toBe("필요할 때 검수 · 로컬 커밋까지");
  });
  it("shows two changes and counts the rest", () => {
    const s = chat({ own: { qa: "always", permission: "ask", handoff: "wait" }, criteria: 2, kind: "plan" });
    expect(changedSettings(s)).toHaveLength(4);
    expect(settingsSummary(s)).toMatch(/^항상 검수 · 로컬 커밋까지 · 완료 조건 2개 · .+ · 외 2개$/);
  });
  it("a choice equal to the default is no change", () => {
    expect(changedSettings(chat({ own: { permission: "cli", autoFix: true }, worktree: true, worktreeBase: true }))).toEqual([]);
  });
  it("never promises more Git rights than the project allows, nor offers them", () => {
    const s = chat({ base: { ...base, git: "edit" }, own: { git: "merge" } });
    expect(settingsSummary(s)).toContain("코드 수정만");
    expect(settingsHtml(s)).not.toContain('value="merge"');
  });
  it("a plain chat neither shows nor offers a review", () => {
    const s = chat({ mode: "chat", own: { qa: "always", decisions: "ask" } });
    expect(settingsSummary(s)).toBe("로컬 커밋까지");
    expect(settingsHtml(s)).not.toContain('data-opt="qa"');
  });
});

describe("the line a list takes from a report", () => {
  it.each([
    ["## 바꾼 것\n- 문구를 `둘`로 나눴습니다.\n", "문구를 둘로 나눴습니다."],
    ["**결과**\n\n1. 표를 만들었습니다.", "표를 만들었습니다."],
    ["| 회사 | 배송 |\n| --- | --- |\n| 가 | 1일 |", ""],
    ["완료", "완료"],
  ])("%j", (report, line) => expect(reportLine(report)).toBe(line));
});
