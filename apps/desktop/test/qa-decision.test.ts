import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createView, decisionView, forPhone } from "../electron/mobile/view";
import type { TasksState, TaskView } from "../electron/tasks/service";
import { createTaskService } from "../electron/tasks/service";
import { setLocale } from "../src/renderer/i18n";
import { decisionHtml } from "../src/renderer/tasks-decisions";
import { moveText } from "../src/renderer/tasks-chat";
import { checksOf, qaNotes, qaShort, reviewOf, decisionBody, decisionLine, decisionNote, foundText, errorLine, optionText, whyText } from "../src/renderer/tasks-format";
import { movesOf } from "../src/shared/collab";
import { checksOutcome, defectsText, recheckText, roundDefects, sameDefects, shareText, normalizeSettings, type LocalVerify, type Task } from "../src/shared/task-core";
import { world } from "./helpers/engine-world";

// Both listen on the page as soon as they are loaded.
vi.mock("../src/renderer/markdown.js", () => ({ renderMarkdown: (x: string) => x }));
vi.mock("../src/renderer/toast.js", () => ({ showToast: () => undefined }));

type World = ReturnType<typeof world>;
const FOUND = { title: "안내 문구가 다름", severity: "low", steps: "터미널을 연다", expected: "예외를 적는다", actual: "아무것도 열리지 않는다고 적음", evidence: "engine.ts:10" };

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-30T10:00:00Z")); });
afterEach(() => { vi.useRealTimers(); setLocale("ko"); });

/** A result under review, with its reviewer at work. */
async function underReview(o: Parameters<typeof world>[0] = {}): Promise<{ h: World; id: string; q: string }> {
  const h = world(o);
  const id = await h.start("설정 화면 고치기", { policy: { qa: "always" } });
  await h.work(id);
  h.w.tree.files["a.py"] = "1";
  await h.report(id);
  await h.settle();
  await h.endTurn(id);
  await h.work(`${id}.Q1`);
  return { h, id, q: `${id}.Q1` };
}
const unsure = (h: World, q: string, defects: object[] = []) => h.call(q, "qa_report", { verdict: "unverified", summary: "일부를 확인하지 못했습니다", unverified: ["실제 앱"], defects });
/** The same cards as a phone gets them. */
const state = (h: World) => ({ tasks: h.w.saved.tasks, decisions: h.e.decisions(), hosts: [], live: {}, settings: normalizeSettings({}), agents: {}, signedOut: [], missing: [], accounts: {}, services: {} }) as unknown as TasksState;
const onPhone = (h: World) => forPhone(state(h)).decisions.map(decisionView)[0]!;
const card = (h: World) => h.e.decisions()[0]!;
const defectsSent = (h: World, id: string) => h.t(id).outbox.filter((m) => m.kind === "defects");

describe("검수 뒤 결정", () => {
  it("판정이 '확인 못 함'이어도 구체적인 지적이 있으면 수정 버튼을 내고, 원문을 전달해 고친 뒤 자동으로 재검수한다", async () => {
    const { h, id, q } = await underReview();
    await unsure(h, q, [FOUND]);
    expect(h.t(id)).toMatchObject({ status: "waiting", statusReason: "qa_unverified" });
    expect(card(h).options.map((o) => [o.id, Boolean(o.recommended)])).toEqual([["fix", true], ["recheck", false], ["accept", false]]);
    expect(card(h).advice).toBe("fix");
    const before = h.w.sent.length;
    const old = card(h).id;
    expect(h.e.decide(old, { option: "fix" })).toEqual({ ok: true });
    // A second click, a second device and the button of the task itself: still one.
    expect(h.e.decide(old, { option: "fix" })).toEqual({ error: "gone" });
    expect(h.e.requestFix(id)).toEqual({ ok: true });
    await h.settle();
    expect(defectsSent(h, id)).toHaveLength(1);
    expect(h.w.sent.slice(before)).toHaveLength(1);
    const told = h.w.sent.at(-1)!.text;
    for (const s of [FOUND.title, FOUND.steps, FOUND.expected, FOUND.actual, FOUND.evidence]) expect(told).toContain(s);
    await h.work(id);
    h.w.tree.files["a.py"] = "2";
    await h.report(id);
    await h.settle();
    expect(h.t(id).status).toBe("checking");
    expect(h.t(id).qa).toHaveLength(2);
    h.e.dispose();
  });

  it("함께 적은 수정 방향도 지적과 같이 전달한다", async () => {
    const { h, id, q } = await underReview();
    await unsure(h, q, [FOUND]);
    h.e.decide(card(h).id, { option: "fix", text: "문구만 바꿔 주세요" });
    await h.settle();
    expect(h.w.sent.at(-1)!.text).toMatch(/안내 문구가 다름[\s\S]*문구만 바꿔 주세요/);
    expect(h.t(id).addenda.at(-1)!.text).toBe("문구만 바꿔 주세요");
    h.e.dispose();
  });

  it("지적이 없거나 검수를 실행하지 못했으면 수정 버튼 없이 이유를 구분해 말한다", async () => {
    const a = await underReview();
    await unsure(a.h, a.q);
    expect(card(a.h)).toMatchObject({ advice: "open", options: [{ id: "recheck", recommended: true }, { id: "accept" }] });
    expect(a.h.e.requestFix(a.id)).toEqual({ error: "nothing_to_fix" });
    const b = await underReview();
    await b.h.call(b.q, "qa_report", { verdict: "error", summary: "브라우저를 열 수 없습니다", defects: [FOUND] });
    expect(card(b.h)).toMatchObject({ advice: "env", options: [{ id: "recheck" }, { id: "accept" }] });
    a.h.e.dispose(); b.h.e.dispose();
  });

  it.each([
    [{ status: "failed", summary: "빌드 실패", cause: "environment" }, "env", false],
    [{ status: "failed", summary: "권한 오류", cause: "permission" }, "env", false],
    [{ status: "error", summary: "검사 실행 오류", cause: "unknown" }, "env", false],
    [{ status: "failed", summary: "종료 코드 1", cause: "unknown" }, "checks", false],
    [{ status: "failed", summary: "a.py 3행 문법 오류", detail: "SyntaxError", cause: "change" }, "fix", true],
  ] as Array<[LocalVerify, string, boolean]>)("자동 검사 실패 %o", async (verify, advice, fixable) => {
    const h = world({ verify, settings: { policy: { autoFix: false } } });
    const id = await h.start("고치기", { policy: { qa: "always", autoFix: false } });
    await h.work(id);
    h.w.tree.files["a.py"] = "1";
    await h.report(id);
    await h.settle();
    // Could not run, or found something: said apart on every screen.
    const ran = advice !== "env";
    expect(h.t(id).statusReason).toBe(ran ? "verify_failed" : "verify_error");
    expect(card(h)).toMatchObject(ran ? { advice, text: verify.summary } : { advice, text: "", trouble: [verify.summary] });
    expect(decisionBody(card(h))).toBe(verify.summary);
    const row = reviewOf(h.t(id))!.rows[0]!;
    expect(row).toMatchObject(ran ? { text: "실패", tone: "bad" } : { text: "실행 오류", tone: "need" });
    expect(checksOf(h.t(id))[0]).toMatchObject({ tone: row.tone });
    const phone = forPhone(state(h)).tasks[0]!;
    expect(reviewOf(phone as Task)!.rows[0]).toEqual(row);
    expect(JSON.stringify(createView(() => state(h)).detail(id, () => ""))).toContain(row.text);
    expect(card(h).options.some((o) => o.id === "fix")).toBe(fixable);
    expect(h.e.accept(id)).toEqual({ error: "checks_open" });
    if (fixable) {
      h.e.decide(card(h).id, { option: "fix" });
      expect(defectsSent(h, id).at(-1)!.text).toMatch(/3행 문법 오류\nSyntaxError/);
    }
    h.e.dispose();
  });

  it.each(["ko", "en"] as const)("검수를 취소하거나 Git 정책이 막으면 코드가 아니라 원인과 할 일을 말하고, 코드는 로그에 남긴다 (%s)", async (lang) => {
    const logged: unknown[] = [];
    const { h, q } = await underReview({ deps: { trouble: (_w: string, err: unknown) => { logged[logged.length] = err; } } });
    h.e.cancel(q);
    await h.settle();
    setLocale(lang);
    expect(card(h)).toMatchObject({ reason: "qa_error", text: "", trouble: ["cancelled"] });
    expect(logged).toContain("cancelled");
    const generic = errorLine("something_new");
    for (const code of ["cancelled", "git_policy", "no_report", "session_closed", "no_auto_profile", "save_failed", "not_usable", "brand_new", "strange", "Error: spawn x ENOENT"]) {
      const d = { ...card(h), trouble: [code] };
      for (const s of [decisionBody(d), decisionView(d).text, decisionHtml(d), foundText({ verdict: "error", summary: code })]) {
        // "cancelled" is an English word as well: as a code it would stand alone.
        if (code === "cancelled") expect(s.split(/[\n<>]/).map((l) => l.trim())).not.toContain(code);
        else expect(s, code).not.toContain(code);
        expect(s, code).not.toMatch(/task\.(reason|err|dec)/);
      }
      if (!["brand_new", "strange", "Error: spawn x ENOENT"].includes(code)) for (const s of [decisionBody(d), decisionView(d).text, foundText({ verdict: "error", summary: code })]) {
        expect(s, code).not.toContain(generic);
        expect(s, code).not.toContain(whyText("some_new_reason"));
      }
    }
    expect(decisionBody(card(h)).length).toBeGreaterThan(20);
    h.e.dispose();
  });

  it("휴대폰 카드에는 검사 이름과 PC에서 보라는 안내만 간다", async () => {
    const h = world({ verify: { status: "error", summary: ".: test ✗ / secret-client: ENOENT C:\\work\\secret-client\\run.js", cause: "unknown" } });
    const id = await h.start("고치기", { policy: { qa: "always" } });
    await h.work(id);
    h.w.tree.files["a.py"] = "1";
    await h.report(id);
    await h.settle(2000);
    expect(card(h)).toMatchObject({ reason: "verify_error" });
    expect(card(h).trouble!.join()).toContain("secret-client");
    const sent = onPhone(h);
    expect(JSON.stringify(sent)).not.toMatch(/secret-client|run\.js|ENOENT/);
    expect(sent.text).toBe(`test · ${whyText("on_pc")}`);
    h.e.dispose();
  });

  it("실행하지 못한 검수자의 지적은 담당 AI에 보내지 않고 따로 알린다", async () => {
    const h = world();
    const id = await h.start("화면 고치기", { policy: { qa: "always" } });
    await h.work(id);
    h.w.tree.files["a.tsx"] = "1";
    await h.report(id, { changed_files: ["a.tsx"] });
    await h.settle();
    await h.endTurn(id);
    const kinds = h.t(id).qa[0]!.kinds;
    expect(kinds).toEqual(["func", "ui"]);
    await h.work(`${id}.Q1`);
    await h.work(`${id}.Q2`);
    await unsure(h, `${id}.Q1`, [FOUND]);
    await h.call(`${id}.Q2`, "qa_report", { verdict: "error", summary: "브라우저를 열 수 없습니다 C:\\tools", defects: [{ ...FOUND, title: "Chrome이 없음", severity: "high" }] });
    await h.settle();
    const d = card(h);
    expect(d).toMatchObject({ reason: "qa_partial", text: FOUND.title, trouble: ["브라우저를 열 수 없습니다 C:\\tools", "Chrome이 없음"], options: [{ id: "fix" }, { id: "recheck" }, { id: "accept" }] });
    expect(decisionBody(d)).toMatch(/안내 문구가 다름\n\n실행하지 못한 검수[^\n]*\n브라우저를 열 수 없습니다/);
    expect(onPhone(h).text).not.toMatch(/tools|Chrome/);
    h.e.decide(d.id, { option: "fix" });
    await h.settle();
    const told = defectsSent(h, id).at(-1)!.text;
    expect(told).toContain(FOUND.title);
    expect(told).not.toMatch(/Chrome|브라우저/);
    // The automatic way uses the same list, whatever the others said.
    const round = structuredClone(h.t(id).qa[0]!);
    round.results.func!.verdict = "fail";
    expect(defectsText(round)).not.toMatch(/Chrome/);
    expect(roundDefects(round)).toHaveLength(1);
    const next = structuredClone(round);
    next.results.ui!.defects = [];
    expect(sameDefects(round, next)).toBe(true);
    h.e.dispose();
  });

  it("앞 검수의 지적이 있어도 재검수 준비가 실패했으면 고칠 일로 내지 않는다", async () => {
    const { h, id, q } = await underReview({ settings: { policy: { autoFix: false } } });
    h.t(id).policy.autoFix = false;
    await h.failQa(q);
    const saved = structuredClone(h.w.saved);
    saved.tasks.find((t) => t.id === id)!.statusReason = "env:setup_failed";
    const b = world({ state: saved });
    expect(card(b)).toMatchObject({ advice: "env", text: "" });
    expect(card(b).options.map((o) => o.id)).toEqual(["recheck", "accept"]);
    expect(b.e.requestFix(id)).toEqual({ error: "nothing_to_fix" });
    h.e.dispose(); b.e.dispose();
  });

  it("한 번 누르면 한 번만 고친다: 정한 횟수를 넘긴 뒤의 실패는 다시 사용자에게 묻는다", async () => {
    const { h, id, q } = await underReview();
    h.t(id).policy.maxFixRounds = 0;
    await h.failQa(q, "첫 결함");
    await h.endTurn(q);
    expect(card(h)).toMatchObject({ reason: "qa_limit", advice: "again" });
    h.e.decide(card(h).id, { option: "fix" });
    await h.settle();
    await h.work(id);
    h.w.tree.files["a.py"] = "2";
    await h.report(id);
    await h.settle();
    await h.endTurn(id);
    await h.work(q);
    await h.failQa(q, "다른 결함");
    await h.settle(60_000);
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "decision", statusReason: "qa_limit" });
    expect(defectsSent(h, id)).toHaveLength(1);
    h.e.dispose();
  });

  it("재검수는 담당 AI에 아무것도 보내지 않고, 이대로 완료는 그대로 끝낸다", async () => {
    const a = await underReview();
    await unsure(a.h, a.q, [FOUND]);
    a.h.e.decide(card(a.h).id, { option: "recheck" });
    await a.h.settle();
    expect(a.h.t(a.id).status).toBe("checking");
    expect(defectsSent(a.h, a.id)).toHaveLength(0);
    const b = await underReview();
    await unsure(b.h, b.q, [FOUND]);
    b.h.e.decide(card(b.h).id, { option: "accept" });
    expect(b.h.t(b.id)).toMatchObject({ status: "done", statusReason: "accepted" });
    a.h.e.dispose(); b.h.e.dispose();
  });

  it("저장하지 못하면 지적도 AI에 보내지 않는다", async () => {
    let disk = true;
    const { h, id, q } = await underReview({ deps: { checkpoint: () => disk } });
    await unsure(h, q, [FOUND]);
    const before = h.w.sent.length;
    disk = false;
    h.e.decide(card(h).id, { option: "fix" });
    await h.settle();
    expect(h.w.sent).toHaveLength(before);
    expect(h.t(id)).toMatchObject({ status: "paused", statusReason: "save_failed" });
    disk = true;
    h.e.resume(id);
    await h.settle();
    expect(h.w.sent.slice(before).filter((m) => m.text.includes(FOUND.title))).toHaveLength(1);
    h.e.dispose();
  });

  it.each([
    ["ko", ["지적 사항 수정 후 재검수", "AI에게 재검수 맡기기", "이대로 완료"], "추가 지시 입력"],
    ["en", ["Fix findings and review again", "Have AI review again", "Accept as is"], "Add instructions"],
  ] as const)("PC와 휴대폰의 버튼, 순서, 안내가 같다 (%s)", async (lang, labels, more) => {
    const { h, q } = await underReview();
    await unsure(h, q, [FOUND]);
    setLocale(lang);
    const d = card(h);
    const phone = decisionView(d);
    expect(d.options.map((o) => optionText(d, o))).toEqual(labels);
    expect(phone.options.map((o) => o.label)).toEqual(labels);
    expect(phone).toMatchObject({ write: more, note: decisionNote(d) });
    const html = decisionHtml(d);
    expect([...html.matchAll(/<button type="button"[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual([...labels, more]);
    expect(html).toMatch(/class="tk-btn primary" data-pick="fix"/);
    expect(html).toMatch(/data-dec-say hidden/);
    for (const advice of ["fix", "again", "moved", "open", "checks", "env"] as const) expect(decisionNote({ ...d, advice })).not.toMatch(/task\./);
    h.e.dispose();
  });
});

describe("실행하지 못한 검수와 제품 결함", () => {
  const ENV = "Chrome이 없음";
  /** Both reviewers are through: one found something, the other could not run and lists what kept it. */
  async function mixed(func: "fail" | "unverified" | "error"): Promise<{ h: World; id: string }> {
    const h = world({ settings: { policy: { autoFix: false } } });
    const id = await h.start("화면 고치기", { policy: { qa: "always", autoFix: false } });
    await h.work(id);
    h.w.tree.files["a.tsx"] = "1";
    await h.report(id, { changed_files: ["a.tsx"] });
    await h.settle();
    await h.endTurn(id);
    await h.work(`${id}.Q1`);
    await h.work(`${id}.Q2`);
    await h.call(`${id}.Q1`, "qa_report", { verdict: func, summary: "기능 검수 요약", defects: func === "error" ? [] : [{ ...FOUND, severity: "high" }] });
    await h.call(`${id}.Q2`, "qa_report", { verdict: "error", summary: "브라우저를 열 수 없습니다", defects: [{ ...FOUND, title: ENV, severity: "high" }] });
    await h.settle();
    return { h, id };
  }

  it.each(["fail", "unverified", "error"] as const)("검수 탭, 목록, 협업, 공유, 인계, 휴대폰이 같은 기준으로 센다 (기능 검수 %s)", async (func) => {
    const { h, id } = await mixed(func);
    const x = h.t(id);
    const count = func === "error" ? 0 : 1;
    expect(x.statusReason).toBe({ fail: "qa_fail", unverified: "qa_partial", error: "qa_error" }[func]);
    for (const s of [x, forPhone(state(h)).tasks[0]! as Task]) {
      expect(qaNotes(s)).toBe(count ? "결함 1개" : "");
      expect(qaShort(s)!.text).not.toContain("결함 2개");
      const r = reviewOf(s)!;
      expect(r.defects).toEqual(func === "fail" ? [FOUND.title] : []);
    }
    // A reviewer that could not run says so; it is not one that could not decide.
    const all = h.e.list().filter((k) => k.rootId === id);
    const said = movesOf(x, all).filter((m) => m.kind === "verdict");
    expect(said.map((m) => m.state)).toEqual([{ fail: "fail", unverified: "unclear", error: "error" }[func], "error"]);
    expect(moveText(said[1]!, (k) => k)).toMatchObject({ title: expect.stringContaining("실행하지 못함"), body: "브라우저를 열 수 없습니다", tone: "need" });
    expect(shareText(x)).toContain("화면: 실행하지 못함");
    expect(shareText(x)).not.toMatch(/Chrome|브라우저/);
    const again = recheckText({ ...x.qa[0]!, files: [] }, x.report!, x.qa[0]!.results.ui);
    expect(again).toContain("could not run");
    expect(again).not.toContain(ENV);
    if (func === "fail") {
      h.e.decide(card(h).id, { option: "fix" });
      await h.settle();
      const back = movesOf(h.t(id), all).filter((m) => m.kind === "defects");
      expect(back.map((m) => m.text)).toEqual([FOUND.title]);
    }
    const phone = JSON.stringify(createView(() => state(h)).detail(id, () => ""));
    expect(phone).not.toContain(ENV);
    h.e.dispose();
  });

  it("이대로 완료해도 실행하지 못한 이유는 후속 제안이 되지 않는다", async () => {
    const { h, id, q } = await underReview();
    await h.call(q, "qa_report", { verdict: "error", summary: "도구 없음", defects: [{ ...FOUND, title: ENV }] });
    expect(reviewOf(h.t(id))).toMatchObject({ defects: [] });
    expect(h.e.accept(id)).toEqual({ ok: true });
    expect(h.t(id).proposals).toEqual([]);
    h.e.dispose();
  });

  it("검사가 실제로 돌아 실패했으면, 출력에 환경 오류 같은 말이 있어도 실행 오류로 덮지 않는다", () => {
    const failed = (cause: LocalVerify["cause"], detail = ""): LocalVerify => ({ status: "failed", summary: "test ✗", cause, detail });
    for (const c of ["environment", "permission", "timeout", "transient"] as const) {
      expect(checksOutcome(failed(c)), c).toBe("error");
      for (const d of ["a.ts(3,1): error TS2304: x\nEACCES", "AssertionError: expected EPERM", "Tests  2 failed | 3 passed", " FAIL  test/a.test.ts\nEADDRINUSE"]) expect(checksOutcome(failed(c, d)), d).toBe("fail");
    }
    for (const c of ["change", "existing", "unknown", undefined] as const) expect(checksOutcome(failed(c))).toBe("fail");
    expect([undefined, "passed", "skipped", "error"].map((s) => checksOutcome(s ? ({ status: s, summary: "" } as LocalVerify) : undefined))).toEqual(["", "pass", "skipped", "error"]);
  });

  it("재검수로 드러난 실패는 고치라고 보내지 않고 묻는다. 새 지시로 한 일의 실패는 앞의 환경 문제와 상관없이 한 번 자동으로 고친다", async () => {
    const h = world({ verify: { status: "failed", summary: "test ✗", cause: "environment", detail: "command not found" } });
    const id = await h.start("고치기", { policy: { qa: "always" } });
    await h.work(id);
    h.w.tree.files["a.py"] = "1";
    await h.report(id);
    await h.settle();
    await h.endTurn(id);
    expect(h.t(id)).toMatchObject({ status: "waiting", statusReason: "verify_error" });
    expect(defectsSent(h, id)).toHaveLength(0);
    h.w.verify = { status: "failed", summary: "test ✗", cause: "change", detail: "Tests 1 failed" };
    h.e.decide(card(h).id, { option: "recheck" });
    await h.settle();
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "decision", statusReason: "verify_failed" });
    expect(defectsSent(h, id)).toHaveLength(0);
    expect(card(h).options.map((o) => o.id)).toContain("fix");
    // The fix they ask for is one fix: broken once more, they are asked again.
    h.e.decide(card(h).id, { option: "fix" });
    await h.settle();
    await h.work(id);
    h.w.tree.files["a.py"] = "2";
    await h.report(id);
    await h.settle();
    await h.endTurn(id);
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "decision", statusReason: "verify_failed" });
    expect(defectsSent(h, id)).toHaveLength(1);
    // Work of a new instruction goes by the policy again.
    h.w.verify = { status: "failed", summary: "test ✗", cause: "environment", detail: "command not found" };
    h.e.recheck(id);
    await h.settle();
    expect(h.t(id).statusReason).toBe("verify_error");
    h.w.verify = { status: "failed", summary: "test ✗", cause: "change", detail: "Tests 1 failed" };
    expect(h.e.instruct(id, "다른 방법으로")).toEqual({ ok: true });
    await h.settle();
    await h.work(id);
    h.w.tree.files["a.py"] = "3";
    await h.report(id);
    await h.settle();
    expect(h.t(id)).toMatchObject({ status: "running", statusReason: "verify_failed" });
    expect(defectsSent(h, id)).toHaveLength(2);
    h.e.dispose();
  });

  it.each([false, true])("기본 정책에서도 수동 수정 한 번과 재검수 한 번 뒤에는 사용자가 정한다 (중간에 다시 시작: %s)", async (restart) => {
    const { h, id, q } = await underReview();
    expect(h.t(id).policy).toMatchObject({ autoFix: true, maxFixRounds: 2 });
    await unsure(h, q, [FOUND]);
    await h.endTurn(q);
    h.e.decide(card(h).id, { option: "fix" });
    await h.settle();
    // What keeps the next review from fixing by itself is saved with the task.
    if (restart) expect(world({ state: structuredClone(h.w.saved) }).t(id).userRound).toBe(true);
    await h.work(id);
    h.w.tree.files["a.py"] = "2";
    await h.report(id);
    await h.settle();
    await h.endTurn(id);
    await h.work(q);
    await h.failQa(q, "남은 결함");
    await h.settle(60_000);
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "decision", statusReason: "qa_fail" });
    expect(card(h).text).toContain("남은 결함");
    expect(defectsSent(h, id)).toHaveLength(1);
    expect(h.t(id).outbox.filter((m) => m.kind === "early")).toHaveLength(0);
    h.e.dispose();
  });

  it("재검수에서 검수자가 결함을 찾아도 담당 AI에는 아무것도 보내지 않는다", async () => {
    const { h, id, q } = await underReview();
    await unsure(h, q, []);
    await h.endTurn(q);
    const before = h.t(id).outbox.length;
    h.e.decide(card(h).id, { option: "recheck" });
    await h.settle();
    await h.work(q);
    await h.failQa(q, "새 결함");
    await h.settle(60_000);
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "decision", statusReason: "qa_fail" });
    expect(h.t(id).outbox).toHaveLength(before);
    expect(h.t(id).userRound).toBeUndefined();
    h.e.dispose();
  });

  it("휴대폰은 출력 없이도 PC와 같은 판정을 보인다", async () => {
    const { h, id } = await underReview();
    for (const verify of [{ status: "failed", summary: "test ✗", cause: "permission", detail: "Tests  1 failed\nEACCES" }, { status: "failed", summary: "test ✗", cause: "permission", detail: "EACCES" }] as LocalVerify[]) {
      const s = structuredClone(state(h));
      s.tasks.find((k) => k.id === id)!.qa[0]!.verify = verify;
      const phone = forPhone(s).tasks.find((k: TaskView) => k.id === id)!.qa[0]!.verify!;
      expect(checksOutcome(phone)).toBe(checksOutcome(verify));
      expect(phone.detail).toBeUndefined();
    }
    h.e.dispose();
  });

  it("여러 저장소 중 하나라도 이번 변경으로 깨졌으면, 환경 문제에 가리지 않고 그 진단만 담당 AI에 보낸다", async () => {
    const results: Record<string, LocalVerify> = {
      "/p": { status: "failed", summary: "typecheck ✗", cause: "environment", detail: "command not found" },
      "/p/app": { status: "failed", summary: "test ✗", cause: "change", detail: "Tests 1 failed" },
    };
    const b = world({ settings: { maxParallel: 1 }, deps: { verify: async (dir: string) => results[dir.replaceAll("\\", "/")]!, changedFiles: async (_c: string, x: object, y: object) => (JSON.stringify(x) === JSON.stringify(y) ? [] : ["a.py", "app/b.py"]) } });
    b.w.tree.repos = { app: { git: true, head: "h", files: {} } } as never;
    const id = await b.start("고치기", { policy: { qa: "always" } });
    await b.work(id);
    b.w.tree = structuredClone(b.w.tree);
    b.w.tree.files["a.py"] = "1";
    b.w.tree.repos!.app!.files["b.py"] = "1";
    await b.report(id, { changed_files: ["a.py", "app/b.py"] });
    await b.settle();
    expect(b.t(id).qa.at(-1)!.verify).toMatchObject({ status: "failed", cause: "change" });
    const told = defectsSent(b, id).at(-1)!.text;
    expect(told).toContain("Tests 1 failed");
    expect(told).not.toContain("command not found");
    b.e.dispose();
  });
});

describe("사용자가 누른 수정과 재검수는 자동 수정 정책과 따로 센다", () => {
  const LIMITS = [0, 1, 2, 3];
  const BROKEN: LocalVerify = { status: "failed", summary: "test ✗", cause: "change", detail: "Tests 1 failed" };
  async function withLimit(maxFixRounds: number) {
    const r = await underReview();
    r.h.t(r.id).policy = { ...r.h.t(r.id).policy, autoFix: true, maxFixRounds };
    return r;
  }
  /** The AI does what it was told and reports; the reviewer comes to its end with a defect of its own. */
  async function fixed(h: World, id: string, q: string, n: number, wait?: number) {
    await h.work(id);
    h.w.tree.files["a.py"] = `fix ${n}`;
    await h.report(id);
    await h.settle();
    await h.endTurn(id);
    expect(h.t(id).status).toBe("checking");
    await failed(h, q, `결함 ${n}`, wait);
  }
  async function failed(h: World, q: string, title: string, wait = 60_000) {
    await h.work(q);
    await h.failQa(q, title);
    await h.endTurn(q);
    // Long enough for anything that would start by itself.
    await h.settle(wait);
  }
  /** What reached the AI at work, and what waits to be sent to it. */
  const told = (h: World, id: string) => ({ defects: defectsSent(h, id).length, early: h.t(id).outbox.filter((m) => m.kind === "early").length });
  const asks = (h: World, id: string) => expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "decision" });

  it.each(LIMITS)("재검수만 누르면 결함이 나와도 수정 요청은 0건이다 (autoFix, maxFixRounds=%i)", async (max) => {
    const { h, id, q } = await withLimit(max);
    await unsure(h, q);
    await h.endTurn(q);
    // Twice: the second one is no more a fix than the first.
    for (const title of ["첫 결함", "다른 결함"]) {
      const rounds = h.t(id).qa.length;
      h.e.decide(card(h).id, { option: "recheck" });
      await h.settle();
      await failed(h, q, title);
      expect(h.t(id).qa).toHaveLength(rounds + 1);
      expect(h.t(id).qa.at(-1)!.verdict).toBe("fail");
      expect(told(h, id)).toEqual({ defects: 0, early: 0 });
      asks(h, id);
      expect(card(h).options.map((o) => o.id)).toEqual(["fix", "recheck", "accept"]);
    }
    h.e.dispose();
  });

  it.each(LIMITS)("재검수에서 프로젝트 검사가 깨져도 수정 요청은 0건이다 (autoFix, maxFixRounds=%i)", async (max) => {
    const { h, id, q } = await withLimit(max);
    await unsure(h, q);
    await h.endTurn(q);
    h.w.verify = BROKEN;
    h.e.decide(card(h).id, { option: "recheck" });
    await h.settle(60_000);
    expect(h.t(id).statusReason).toBe("verify_failed");
    expect(told(h, id)).toEqual({ defects: 0, early: 0 });
    asks(h, id);
    h.e.dispose();
  });

  it.each(LIMITS)("수동 수정은 정확히 한 번이다. 재검수에서 새 결함이 나오면 사용자에게 묻는다 (autoFix, maxFixRounds=%i)", async (max) => {
    const { h, id, q } = await withLimit(max);
    await unsure(h, q, [FOUND]);
    await h.endTurn(q);
    for (const n of [1, 2]) {
      h.e.decide(card(h).id, { option: "fix" });
      await h.settle();
      await fixed(h, id, q, n);
      expect(h.t(id).qa.at(-1)!.verdict).toBe("fail");
      expect(told(h, id)).toEqual({ defects: n, early: 0 });
      asks(h, id);
      expect(card(h).text).toContain(`결함 ${n}`);
    }
    h.e.dispose();
  });

  it.each(LIMITS)("수동 수정 뒤 프로젝트 검사가 깨져도 다시 고치지 않는다 (autoFix, maxFixRounds=%i)", async (max) => {
    const { h, id, q } = await withLimit(max);
    await unsure(h, q, [FOUND]);
    await h.endTurn(q);
    h.e.decide(card(h).id, { option: "fix" });
    await h.settle();
    await h.work(id);
    h.w.tree.files["a.py"] = "2";
    h.w.verify = BROKEN;
    await h.report(id);
    await h.settle(60_000);
    expect(h.t(id).statusReason).toBe("verify_failed");
    expect(told(h, id)).toEqual({ defects: 1, early: 0 });
    asks(h, id);
    h.e.dispose();
  });

  it.each(LIMITS)("아무것도 누르지 않은 자동 수정은 정한 횟수만큼 그대로 돈다 (maxFixRounds=%i)", async (max) => {
    const { h, id, q } = await withLimit(max);
    // Not longer than the AI takes to begin with what it was sent.
    await failed(h, q, "결함 0", 1000);
    for (let n = 1; n <= max; n++) {
      expect(h.t(id)).toMatchObject({ status: "running", statusReason: "fixing" });
      expect(told(h, id).defects).toBe(n);
      await fixed(h, id, q, n, 1000);
    }
    asks(h, id);
    expect(h.t(id).statusReason).toBe("qa_limit");
    expect(told(h, id).defects).toBe(max);
    h.e.dispose();
  });
});

describe("오류 안내", () => {
  /** What kept a review from running → what happened, and what to do about it. */
  const TROUBLE: Record<string, { ko: [string, string]; en: [string, string] }> = {
    not_usable: { ko: ["선택한 AI를 사용할 수 없습니다", "연결 상태를 확인하거나 사용 가능한 AI를 선택한 뒤 재검수를 맡기세요"], en: ["The chosen AI cannot be used", "Check its connection in Settings › AI team, or choose an AI that can be used, then have it reviewed again"] },
    no_auto_profile: { ko: ["자동으로 고를 수 있는 AI가 없습니다", "설정 › AI 팀에서 허용하거나 AI를 직접 골라 주세요"], en: ["No AI may be chosen automatically", "Allow one in Settings › AI team, or pick one"] },
    ai_signed_out: { ko: ["로그인되지 않은 AI입니다", "설정 › AI 팀에서 로그인하거나 다른 AI를 고르세요"], en: ["This AI is not signed in", "Sign in under Settings › AI team, or choose another AI"] },
    git_policy: { ko: ["AI를 시작하지 않았습니다", "업무 정보나 프로젝트 설정에서 바꾼 뒤 다시 시도하세요"], en: ["no AI was started", "Change it in the task's details or the project's settings, then try again"] },
    session_closed: { ko: ["검수가 끝나기 전에 검수 AI의 세션이 닫혔습니다", "재검수를 맡기세요"], en: ["The reviewing AI's session was closed before the review was done", "Have it reviewed again"] },
    no_report: { ko: ["검수 AI가 결과를 보고하지 않고 멈췄습니다", "재검수를 맡기세요"], en: ["The reviewing AI stopped without reporting a result", "Have it reviewed again"] },
    cancelled: { ko: ["검수가 끝나기 전에 취소되었습니다", "재검수를 맡기세요"], en: ["The review was cancelled before it was done", "have it reviewed again"] },
    save_failed: { ko: ["이 PC에 저장하지 못해", "여유 공간을 확보한 뒤"], en: ["could not be saved on this computer", "Free some space"] },
  };
  it.each(Object.keys(TROUBLE).flatMap((c) => (["ko", "en"] as const).map((l) => [c, l] as const)))("검수를 막은 이유 %s: 원인과 해결 방법을 모든 화면이 똑같이 말한다 (%s)", async (code, lang) => {
    const { h, id, q } = await underReview();
    await h.call(q, "qa_report", { verdict: "error", summary: "열 수 없습니다", defects: [] });
    setLocale(lang);
    const x = h.t(id);
    // As the engine notes a reviewer that it could not start or lost.
    x.qa[0]!.results.func!.summary = code;
    const move = movesOf(x, h.e.list()).find((m) => m.kind === "verdict")!;
    const said = {
      card: decisionBody(card(h)), html: decisionHtml(card(h)).replaceAll("&#39;", "'"), tab: foundText(x.qa[0]!.results.func!),
      flow: moveText(move, (k) => k).body, phoneCard: onPhone(h).text, phoneDetail: JSON.stringify(createView(() => state(h)).detail(id, () => "")),
    };
    for (const [where, s] of Object.entries(said)) {
      for (const part of TROUBLE[code]![lang]) expect(s, where).toContain(part);
      expect(s, where).not.toContain(whyText("some_new_reason"));
      expect(s, where).not.toContain(errorLine("something_new"));
    }
    h.e.dispose();
  });

  it.each([
    ["ko", "선택한 AI를 사용할 수 없습니다. 설정 › AI 팀에서 연결 상태를 확인하거나 사용 가능한 AI를 선택하세요."],
    ["en", "The chosen AI cannot be used. Check its connection in Settings › AI team, or choose an AI that can be used."],
  ] as const)("업무 자체가 같은 이유로 멈춰도 원인 불명이라고 하지 않는다 (%s)", (lang, words) => {
    setLocale(lang);
    expect(whyText("not_usable")).toBe(words);
    expect(errorLine("not_usable")).toBe(words);
  });

  const CODES = ["delivery_unsure", "delivery_settled", "checks_open", "queue_open", "nothing_to_fix", "nothing_to_accept", "not_ready", "not_paused", "not_queued", "not_failed", "not_found", "not_usable", "not_saved", "no_session", "no_folder", "no_git", "git_policy", "ai_signed_out", "parent_finished", "review_closed", "terminal_only", "changed"];
  it.each(["ko", "en"] as const)("코드를 보이지 않고 원인과 할 일을 말한다 (%s)", (lang) => {
    setLocale(lang);
    const generic = errorLine("something_new");
    expect(generic.length).toBeGreaterThan(30);
    for (const c of CODES) {
      const s = errorLine(c);
      expect(s, c).not.toBe(generic);
      expect(s, c).not.toMatch(/[a-z]_[a-z]|task\.[a-z]/);
    }
    // The same code as the reason of a task or a review: never "unknown" when there are words for it.
    for (const c of CODES) for (const s of [whyText(c), foundText({ verdict: "error", summary: c })]) {
      expect(s, c).not.toBe(whyText("some_new_reason"));
      expect(s, c).not.toMatch(/[a-z]_[a-z]|task\.[a-z]/);
    }
    for (const c of ["unknown", "bad_request", "brand:new_code|C:\\secret", "", "Error: boom at x.ts:3", "EACCES: permission denied, open 'x'"]) expect(errorLine(c), c).toBe(generic);
    // What a person or a program said in words stays.
    expect(errorLine("Use an https:// address")).toBe("Use an https:// address");
    for (const r of ["gate: Cannot read properties of undefined", "some_new_reason"]) {
      expect(whyText(r)).not.toMatch(/gate|undefined|_/);
      expect(decisionLine({ kind: "qa", reason: r, text: "" } as never)).not.toMatch(/gate|undefined|_/);
    }
  });

  it("코드는 이 PC의 진단 로그에 남긴다", async () => {
    vi.useRealTimers();
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-log-"));
    try {
      const s = createTaskService({
        dataDir: () => dir, workFolder: () => dir, agentInstalled: () => false, team: { noteTasks: () => undefined }, hosts: () => [], shellEnv: () => ({}), send: () => true,
        secrets: { ready: async () => undefined, available: async () => true, has: () => false, get: () => "", set: async () => true },
      } as never);
      const on = new Map<string, (e: unknown, p: unknown) => unknown>();
      s.registerIpc({ handle: (c: string, f: never) => void on.set(c, f), on: () => undefined } as never);
      expect(await on.get("tasks:act")!(null, { action: "fix", id: "T9" })).toEqual({ error: "not_found" });
      expect(readFileSync(path.join(dir, "logs", "app.log"), "utf8")).toMatch(/\[tasks\] tasks:act: not_found/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
