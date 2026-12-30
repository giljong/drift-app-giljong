import { describe, expect, it } from "vitest";
import { normalizeLayout, PERSONAL_LAYOUT, DEFAULT_LAYOUT } from "../src/renderer/rail-layout";
import { setLocale } from "../src/renderer/i18n";
import { toolRow } from "../src/renderer/support-ui";
import { envFacts, envHtml, projectEnvProblems } from "../src/renderer/tasks-env";
import { decisionLine, elapsed, errorLine, esc, statusTone, taskClock, whyText } from "../src/renderer/tasks-format";
import { tasksEn, tasksKo } from "../src/renderer/tasks-i18n";

describe("modes", () => {
  it("personal mode starts with tasks and still reaches every team tab", () => {
    expect(PERSONAL_LAYOUT.rail[0]).toBe("tasks");
    const all = [...PERSONAL_LAYOUT.rail, ...PERSONAL_LAYOUT.more];
    for (const id of [...DEFAULT_LAYOUT.rail, ...DEFAULT_LAYOUT.more]) expect(all).toContain(id);
    expect(normalizeLayout({ rail: ["files"], more: [] }, PERSONAL_LAYOUT).rail).toContain("tasks");
  });
});

describe("task text", () => {
  it("시작 안내와 도움말의 진단은 한 줄 경로 밖에 표시하고 계정 조회 실패 시 다시 확인을 제공한다", () => {
    setLocale("ko");
    expect(whyText("cursor_sqlite_blocked")).toMatch(/node_sqlite3\.node.*3077/);
    for (const installed of [true, false]) {
      const html = toolRow({ agent: "cursor", installed, login: "unknown", version: "2026.12.23", issue: "policy", exitCode: 1 });
      expect(html).toMatch(/<\/div><p class="sp-tool-issue" role="status">[^<]*공식 CLI[^<]*3077[^<]*종료 코드 1[^<]*<\/p>/);
      expect(html).not.toContain("data-login=");
      expect(html).toContain(installed ? "data-tool-refresh" : "data-install=");
      expect(html.includes("계정 상태를 확인하지 못했습니다")).toBe(installed);
    }
  });
  it("has every string in both languages", () => {
    expect(Object.keys(tasksKo).sort()).toEqual(Object.keys(tasksEn).sort());
  });
  it("escapes what an AI wrote", () => {
    expect(esc(`<img src=x onerror="a">&'`)).not.toMatch(/[<>"]/);
  });
  it("shows waiting for the user differently from waiting for another AI", () => {
    expect(statusTone({ status: "waiting", waitingFor: "approval" })).toBe("need");
    expect(statusTone({ status: "waiting", waitingFor: "peer" })).not.toBe("need");
    expect(statusTone({ status: "failed" })).toBe("bad");
  });
  it("says every known failure in words, on a card as in the list, and tidies whatever has ended", () => {
    for (const lang of ["ko", "en"] as const) {
      setLocale(lang);
      for (const code of ["env:setup_failed", "env:spawn_failed", "env:data_dir_refused", "place:unreachable|x", "place:not_root", "place:not_committed", "place:unsupported", "place:busy", "no_docker"]) {
        const d = { kind: "stuck", reason: "failed", text: code } as never;
        for (const s of [whyText(code), decisionLine(d)]) expect(s, `${lang} ${code}`).not.toMatch(/\w+:\w+_|^\w+$|task\./);
      }
      for (const code of ["no_worktree", "tidying", "port_taken", "no_auto_profile", "place:failed|x"]) expect(errorLine(code), code).not.toContain("_");
    }
    setLocale("ko");
    const x = { id: "T1", rootId: "T1", role: "lead", status: "failed", worktree: { path: "/w", branch: "b" }, sessions: [] } as never;
    const btn = (a: string): string => `[${a}]`;
    expect(envHtml(envFacts(x, [x], undefined, ""), btn, undefined, undefined, "T1")).toContain("[tidy]");
    const root = { id: "T1", rootId: "T1", role: "lead", status: "done", sessions: [] } as never;
    const sub = { id: "T1.1", rootId: "T1", role: "implement", status: "done", worktree: { path: "/w", branch: "b" }, sessions: [] } as never;
    expect(envHtml(envFacts(root, [root, sub], undefined, ""), btn, undefined, undefined, "T1")).toContain("[tidy]");
    const gone = { id: "T1", rootId: "T1", role: "lead", status: "done", worktree: { path: "/w", branch: "b", removed: true }, sessions: [] } as never;
    const shares = { id: "T1.2", rootId: "T1", role: "implement", status: "done", sessions: [] } as never;
    expect(envFacts(shares, [gone, shares], { dev: "x" }, "").server!.canStart).toBe(false);
  });
  it("names the lines of a project that cannot be kept", () => {
    const field = (key: string, value: string) => ({ dataset: { pjEnv: key }, value });
    const host = { querySelectorAll: () => [field("dev", "x".repeat(4001)), field("copy", ".env\n../up"), field("vars", "A=1\nnothing\nPORT=3\nA=2\nB=one=two")] } as unknown as ParentNode;
    expect(projectEnvProblems(host).map((l) => l.split(":")[0]!.slice(0, 10))).toEqual(["xxxxxxxxxx", "../up", "nothing", "PORT", "A"]);
  });
  it("counts working time only", () => {
    expect(taskClock({ activeMs: 61_000 }, 0)).toBe(elapsed(61_000));
    expect(taskClock({ activeMs: 1_000, workingSince: 10_000 }, 70_000)).toBe(elapsed(61_000));
  });
});
