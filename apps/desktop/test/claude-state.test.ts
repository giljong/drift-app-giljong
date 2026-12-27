/** Ends and questions of Claude Code that none of its hooks tells of. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { missedByHooks, readClaudeState, type ClaudeState } from "../electron/tasks/claude-state";
import { decisionView, forPhone } from "../electron/mobile/view";
import { setLocale } from "../src/renderer/i18n";
import { reasonText, statusText, whyText } from "../src/renderer/tasks-format";
import { asAsked, decisionsOf } from "../src/shared/decisions";
import type { Task } from "../src/shared/task-core";
import { world } from "./helpers/engine-world";

const at = (status: ClaudeState["status"], dialog = false): ClaudeState => ({ status, dialog, at: 5 });

describe("the state Claude writes down", () => {
  it("is read for this session only, and unknown words are no state", () => {
    const row = (o: object) => JSON.stringify({ sessionId: "s", status: "waiting", waitingFor: "dialog open", statusUpdatedAt: 5, ...o });
    expect(readClaudeState(row({}), "s")).toEqual({ status: "waiting", dialog: true, at: 5 });
    expect(readClaudeState(row({ waitingFor: "permission prompt" }), "s")?.dialog).toBe(false);
    for (const t of [row({ sessionId: "x" }), row({ status: "new" }), "", "{"]) expect(readClaudeState(t, "s")).toBeNull();
  });
  it("adds only what the hooks missed", () => {
    const f = (session: string, state: ClaudeState | null, quiet = 0, why?: string, asked = false) => missedByHooks({ session, why, state, asked }, quiet);
    expect(f("working", at("waiting", true))).toBe("dialog");
    // The hook of a normal end gets its time.
    expect([f("working", at("idle"), 1), f("working", at("idle"), 2)]).toEqual([null, "unanswered"]);
    expect([f("attention", at("busy"), 0, "dialog"), f("attention", at("idle"), 2, "dialog"), f("attention", at("waiting", true), 0, "dialog")]).toEqual(["working", "unanswered", null]);
    expect([f("attention", at("idle"), 9, "start"), f("attention", at("idle"), 9, "submit"), f("working", at("idle"), 9, "", true), f("working", null, 9), f("working", at("busy")), f("idle", at("idle"), 9)]).toEqual([null, null, null, null, null, null]);
  });
});

describe("a turn without an answer", () => {
  beforeEach(() => { vi.useFakeTimers(); setLocale("ko"); });
  afterEach(() => { vi.useRealTimers(); setLocale("en"); });
  it("no longer counts as at work, and goes on with the next instruction", async () => {
    const h = world();
    const id = await h.start("say hi", { mode: "chat" });
    await h.work(id);
    await h.sig(id, "attention");
    h.e.signal(h.w.cards[id]!, { type: "unanswered" });
    await h.settle(10_000);
    expect(h.t(id)).toMatchObject({ status: "waiting", session: "idle", statusReason: "attention:unanswered" });
    expect(h.t(id).workingSince).toBeUndefined();
    expect(statusText(h.t(id))).toBe("세션 확인 필요");
    h.e.instruct(id, "다시");
    await h.settle(100);
    expect(h.w.sent.at(-1)?.text).toContain("다시");
    expect(h.t(id).status).toBe("running");
  });
  it("leaves one alone that ended as usual or was stopped", async () => {
    const h = world();
    const id = await h.start("say hi", { mode: "chat" });
    await h.work(id);
    await h.endTurn(id);
    h.e.signal(h.w.cards[id]!, { type: "unanswered" });
    expect(h.t(id)).toMatchObject({ status: "done", statusReason: "answered" });
  });
});

describe("waiting for an answer is not waiting for a permission", () => {
  beforeEach(() => setLocale("ko"));
  afterEach(() => setLocale("en"));
  const task = (statusReason: string, agent = "claude"): Task => ({ id: "T1", rootId: "T1", role: "lead", title: "t", status: "waiting", waitingFor: "approval", statusReason, agent, updatedAt: 1, questions: [], qa: [], events: [], addenda: [], sessions: [] }) as unknown as Task;
  const of = (t: Task) => decisionView(decisionsOf({ tasks: [t], approvals: [], handoverTo: () => [] })[0]!);
  it.each([
    ["attention:prompt", "claude", "승인 필요", "AI 도구의 승인 요청"],
    ["attention:prompt", "codex", "승인 필요", "AI 도구의 승인 요청"],
    ["attention:question", "claude", "답변 필요", "질문"],
    ["attention:dialog", "claude", "세션 확인 필요", "세션 확인 필요"],
    ["attention:trust", "codex", "세션 확인 필요", "세션 확인 필요"],
  ])("%s of %s: %s", (reason, agent, status, title) => {
    const t = task(reason, agent);
    expect(statusText(t)).toBe(status);
    expect(of(t)).toMatchObject({ title, options: [] });
    expect(whyText(reason)).not.toMatch(/task\.|attention/);
  });
  it("says for Codex what makes it answerable from here, and why its folder trust is not", () => {
    expect(of(task("attention:prompt", "codex")).line).toContain("Hooks need review");
    expect(of(task("attention:trust", "codex")).line).toContain("PC에서만");
  });
  it("shows the AI's own question as a question on the phone, too", () => {
    const x = task("attention:prompt");
    expect(statusText(asAsked(x, [{ taskId: "T1", kind: "question", reason: "question" }]))).toBe("답변 필요");
    const here = asAsked(x, [{ taskId: "T1", kind: "approval", reason: "permission" }]);
    // Answered right here: nobody is sent to the session.
    expect([statusText(here), reasonText(here)]).toEqual(["승인 필요", ""]);
    expect(reasonText(asAsked(x, [{ taskId: "T1", kind: "approval", reason: "prompt" }]))).toContain("세션");
    const s = { tasks: [{ ...x }], hosts: [], live: {}, settings: { profiles: [], projects: {} }, accounts: {}, decisions: [{ id: "d", taskId: "T1", rootId: "T1", taskTitle: "t", kind: "question", reason: "question", text: "색은?", options: [], at: 1 }] } as unknown as Parameters<typeof forPhone>[0];
    expect(statusText(forPhone(s).tasks[0] as unknown as Task)).toBe("답변 필요");
  });
});
