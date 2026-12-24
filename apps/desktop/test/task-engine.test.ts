import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTaskEngine, type EngineState, type OpenRequest } from "../electron/tasks/engine";
import { normalizeSettings, type LocalVerify, type TreeSnapshot } from "../src/shared/task-core";

/** The engine with a fake board, working tree and AI sessions. */
function world(o: { settings?: unknown; state?: EngineState; verify?: LocalVerify } = {}) {
  let n = 0;
  const w = {
    opened: [] as OpenRequest[],
    prompts: {} as Record<string, string[]>,
    sent: [] as Array<{ taskId: string; text: string }>,
    interrupted: [] as string[],
    notices: [] as string[],
    tree: { git: true, head: "h", files: {} } as TreeSnapshot,
    lines: undefined as number | undefined,
    saved: { seq: 0, tasks: [] } as EngineState,
    openError: "",
    tokens: {} as Record<string, string>,
    cards: {} as Record<string, string>,
    verify: o.verify ?? ({ status: "passed", summary: "ok" } as LocalVerify),
  };
  const e = createTaskEngine({
    settings: () => normalizeSettings(o.settings ?? {}),
    load: () => structuredClone(o.state ?? { seq: 0, tasks: [] }),
    save: (s) => { w.saved = structuredClone(s); },
    changed: () => undefined,
    open: async (r) => {
      if (w.openError) return { error: w.openError };
      w.opened.push(r);
      const spec = e.launchFor(r.cardId)!;
      w.tokens[r.taskId] = spec.token;
      w.cards[r.taskId] = r.cardId;
      (w.prompts[r.taskId] ??= []).push(spec.prompt);
      return { ok: true };
    },
    send: (cardId, text) => {
      w.sent.push({ taskId: e.taskByCard(cardId)!.id, text });
      return true;
    },
    pressEnter: () => undefined,
    interrupt: (cardId) => { w.interrupted.push(e.taskByCard(cardId)!.id); },
    snapshot: async () => structuredClone(w.tree),
    changedFiles: async (_c, a, b) =>
      [...new Set([...Object.keys(a.files), ...Object.keys(b.files)])].filter((f) => a.files[f] !== b.files[f]),
    changedLines: async () => w.lines,
    verify: async () => w.verify,
    addWorktree: async (_r, branch) => ({ path: `/wt/${branch}` }),
    taskDir: (id) => `/data/${id}`,
    freePort: async () => 5000 + ++n,
    notify: (t, k) => { w.notices.push(`${t.id}:${k}`); },
    newId: () => `id-${++n}-abcdefgh`,
  });
  const settle = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); };
  const h = {
    ...w,
    w,
    e,
    settle,
    t: (id: string) => e.get(id)!,
    sig: async (id: string, type: "working" | "idle" | "closed" | "attention") => {
      e.signal(w.cards[id]!, { type });
      await settle();
    },
    sid: (id: string) => e.signal(w.cards[id]!, { type: "session-id", id: `sid-${id}` }),
    call: async (id: string, name: string, args: unknown) => {
      const r = await e.callTool(w.tokens[id]!, name, args);
      await settle();
      return r;
    },
    /** The AI starts its turn. */
    work: async (id: string) => { h.sid(id); await h.sig(id, "working"); },
    endTurn: async (id: string) => { await h.sig(id, "idle"); await settle(2000); },
    start: async (goal = "Do it", extra = {}) => {
      const r = e.create({ goal, cwd: "/p", ...extra });
      await settle();
      if ("error" in r) throw new Error(r.error);
      return r.id;
    },
    report: (id: string, o: object = {}) => h.call(id, "task_report", { summary: `done ${id}`, ...o }),
    pass: (id: string) => h.call(id, "qa_report", { verdict: "pass", summary: "ok", cases: [{ name: "main", result: "pass" }] }),
    failQa: (id: string, title = "Broken") =>
      h.call(id, "qa_report", { verdict: "fail", summary: "bad", defects: [{ title, severity: "high", steps: "1", expected: "a", actual: "b" }] }),
  };
  return h;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const plan = (...tasks: object[]) => ({ tasks: tasks.map((t, i) => ({ goal: `part ${i}`, done_criteria: ["ok"], scope: [`d${i}`], ...t })) });

describe("simple task", () => {
  it("one session, no subtasks, no QA when nothing changed", async () => {
    const h = world();
    const id = await h.start("이 함수가 뭐 하는지 설명해줘");
    expect(h.w.prompts[id]![0]).toContain("이 함수가 뭐 하는지 설명해줘");
    await h.work(id);
    await h.report(id);
    expect(h.t(id)).toMatchObject({ status: "done", qa: [{ verdict: "skipped", reason: "noChanges" }] });
    expect(h.w.opened).toHaveLength(1);
    expect(h.w.notices).toEqual(["T1:done"]);
  });

  it("the end of a session is not a result: one nudge, then the user decides", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.endTurn(id);
    expect(h.w.sent).toHaveLength(1);
    expect(h.w.sent[0]!.text).toContain("task_report");
    await h.sig(id, "working");
    await h.endTurn(id);
    expect(h.t(id)).toMatchObject({ status: "blocked", statusReason: "no_report" });
    expect(h.w.sent).toHaveLength(1);
    expect(h.w.notices).toEqual(["T1:needsUser"]);
  });
});

describe("delegation", () => {
  it("runs parts in parallel, holds dependants, wakes the lead once with everything", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    const r = await h.call(id, "task_delegate", plan({ key: "a", agent: "codex" }, { key: "b" }, { key: "c", depends_on: ["a", "b"] }));
    expect(r).toHaveProperty("text");
    expect(h.w.opened.map((o) => [o.taskId, o.agent])).toEqual([["T1", "claude"], ["T1.1", "codex"], ["T1.2", "claude"]]);
    await h.endTurn(id);
    expect(h.t(id).status).toBe("delegated");
    await h.work("T1.1");
    await h.work("T1.2");
    await h.report("T1.1", { summary: "API ready", changed_files: ["d0/api.ts"] });
    expect(h.t("T1.3").status).toBe("queued");
    await h.report("T1.2");
    expect(h.t("T1.3").status).toBe("running");
    expect(h.w.prompts["T1.3"]![0]).toContain("API ready"); // only the dependency's result, not a transcript
    expect(h.w.sent).toHaveLength(0);
    await h.work("T1.3");
    expect(await h.report(id)).toHaveProperty("error"); // still open
    await h.report("T1.3");
    await h.endTurn(id);
    expect(h.w.sent.filter((s) => s.taskId === id)).toHaveLength(1);
    expect(h.w.sent[0]!.text).toContain("API ready");
  });

  it("a failed part does not hang the rest", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", plan({ key: "a" }, { key: "b", depends_on: ["a"] }));
    await h.endTurn(id);
    await h.work("T1.1");
    await h.report("T1.1", { outcome: "failed", summary: "no access" });
    expect(h.t("T1.2")).toMatchObject({ status: "blocked", statusReason: "dependency:T1.1" });
    expect(h.w.sent.at(-1)).toMatchObject({ taskId: id, text: expect.stringContaining("no access") });
    // The user retries it: the dependant gets its chance back.
    h.e.retry("T1.1");
    await h.settle();
    expect(h.t("T1.2").status).toBe("queued");
  });

  it("only the lead delegates, and only when the task allows it", async () => {
    const h = world();
    const id = await h.start("x", { policy: { delegation: "off" } });
    await h.work(id);
    expect(await h.call(id, "task_delegate", plan({}))).toHaveProperty("error");
    const id2 = await h.start("y", { cwd: "/q" });
    await h.work(id2);
    await h.call(id2, "task_delegate", plan({}));
    await h.work("T2.1");
    expect(await h.call("T2.1", "task_delegate", plan({}))).toHaveProperty("error");
  });

  it("gives worktree parts their own branch and tells the lead about it", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", plan({ workspace: "worktree" }));
    expect(h.t("T1.1").cwd).toMatch(/^\/wt\/drift\/t1-1-/);
    await h.endTurn(id);
    await h.work("T1.1");
    await h.report("T1.1");
    expect(h.w.sent.at(-1)!.text).toContain(h.t("T1.1").worktree!.branch);
  });

  it("asks between AIs reach an idle session and come back as an answer", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", plan({}));
    await h.endTurn(id);
    await h.work("T1.1");
    await h.call("T1.1", "task_ask", { to: "lead", text: "Which port?" });
    expect(h.w.sent.at(-1)).toMatchObject({ taskId: id, text: expect.stringContaining("Which port?") });
    await h.endTurn("T1.1");
    expect(h.t("T1.1")).toMatchObject({ status: "waiting", waitingFor: "peer" });
    await h.sig(id, "working");
    await h.call(id, "task_message", { to: "T1.1", text: "8080" });
    expect(h.w.sent.at(-1)).toMatchObject({ taskId: "T1.1", text: expect.stringContaining("8080") });
    expect(h.t("T1.1")).toMatchObject({ status: "running", questions: [{ answer: "8080" }] });
    await h.endTurn(id);
    expect(h.t(id).status).toBe("delegated"); // not nudged while a part is open
  });
});

describe("independent QA", () => {
  const changed = async (h: ReturnType<typeof world>, files: Record<string, string>) => {
    const id = await h.start("화면 만들기");
    await h.work(id);
    h.w.tree.files = files;
    await h.report(id);
    return id;
  };

  it("runs functional and screen QA in parallel on the same result; done only when both pass", async () => {
    const h = world();
    const id = await changed(h, { "src/a.ts": "1", "src/a.css": "1" });
    expect(h.t(id).status).toBe("checking");
    expect(h.w.opened.slice(1).map((o) => o.taskId)).toEqual(["T1.Q1", "T1.Q2"]);
    const ports = ["T1.Q1", "T1.Q2"].map((q) => h.w.prompts[q]![0]!.match(/port (\d+)/)![1]);
    expect(new Set(ports).size).toBe(2);
    await h.work("T1.Q1");
    await h.work("T1.Q2");
    await h.pass("T1.Q1");
    expect(h.t(id).status).toBe("checking");
    await h.pass("T1.Q2");
    expect(h.t(id)).toMatchObject({ status: "done", qa: [{ verdict: "pass" }] });
  });

  it("sends defects to the lead, then repeats only the failed kind", async () => {
    const h = world();
    const id = await changed(h, { "src/a.py": "1", "src/a.css": "1" });
    await h.work("T1.Q1");
    await h.work("T1.Q2");
    await h.pass("T1.Q2");
    await h.endTurn(id);
    await h.failQa("T1.Q1", "Crash on empty input");
    expect(h.w.sent.at(-1)).toMatchObject({ taskId: id, text: expect.stringContaining("Crash on empty input") });
    expect(h.t(id).status).toBe("running");
    await h.endTurn("T1.Q1");
    await h.sig(id, "working");
    h.w.tree.files = { "src/a.py": "2", "src/a.css": "1" };
    await h.report(id);
    expect(h.t(id).qa[1]).toMatchObject({ kinds: ["func"], carried: ["ui"], files: ["src/a.py"] });
    // Same reviewer session, short follow-up instead of a new briefing.
    expect(h.w.opened).toHaveLength(3);
    expect(h.w.sent.at(-1)).toMatchObject({ taskId: "T1.Q1", text: expect.stringContaining("Crash on empty input") });
    await h.sig("T1.Q1", "working");
    await h.pass("T1.Q1");
    expect(h.t(id).status).toBe("done");
  });

  it("stops the fix loop when the same defects return", async () => {
    const h = world();
    const id = await changed(h, { "src/a.py": "1" });
    await h.work("T1.Q1");
    await h.failQa("T1.Q1");
    await h.endTurn("T1.Q1");
    await h.endTurn(id);
    await h.sig(id, "working");
    h.w.tree.files = { "src/a.py": "2" };
    await h.report(id);
    await h.sig("T1.Q1", "working");
    await h.failQa("T1.Q1");
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "decision", statusReason: "qa_same" });
    expect(h.e.accept(id)).toEqual({ ok: true });
    expect(h.t(id)).toMatchObject({ status: "done", statusReason: "accepted" });
    expect(h.t(id).qa.at(-1)!.verdict).toBe("fail"); // accepting does not rewrite the verdict
  });

  it("asks first when automatic fixing is off", async () => {
    const h = world({ settings: { policy: { autoFix: false } } });
    const id = await changed(h, { "src/a.py": "1" });
    await h.work("T1.Q1");
    await h.failQa("T1.Q1");
    expect(h.t(id)).toMatchObject({ status: "waiting", statusReason: "qa_fail" });
    await h.endTurn(id);
    expect(h.w.sent).toHaveLength(0);
    h.e.requestFix(id);
    await h.settle();
    expect(h.w.sent.at(-1)!.text).toContain("Broken");
  });

  it("a reviewer that dies is an execution error, not a pass", async () => {
    const h = world();
    const id = await changed(h, { "src/a.py": "1" });
    await h.work("T1.Q1");
    await h.sig("T1.Q1", "closed");
    expect(h.t(id)).toMatchObject({ status: "waiting", statusReason: "qa_error", qa: [{ verdict: "error" }] });
    h.e.recheck(id);
    await h.settle();
    expect(h.t("T1.Q1").status).toBe("running");
    expect(h.t("T1.Q1").sessions).toHaveLength(2); // a fresh reviewer, old usage kept
    await h.work("T1.Q1");
    await h.pass("T1.Q1");
    expect(h.t(id).status).toBe("done");
  });

  it("does not trust a pass when the source moved during the review", async () => {
    const h = world();
    const id = await changed(h, { "src/a.py": "1" });
    await h.work("T1.Q1");
    h.w.tree.files = { "src/a.py": "tampered" };
    await h.pass("T1.Q1");
    expect(h.t(id)).toMatchObject({ status: "waiting", statusReason: "qa_moved", qaStale: true });
  });

  it("marks a finished result stale when the user keeps changing it in the session", async () => {
    const h = world();
    const id = await changed(h, { "src/a.py": "1" });
    await h.work("T1.Q1");
    await h.pass("T1.Q1");
    await h.sig(id, "idle");
    await h.sig(id, "working");
    h.w.tree.files = { "src/a.py": "3" };
    await h.endTurn(id);
    expect(h.t(id)).toMatchObject({ status: "done", qaStale: true });
  });

  it("with QA off, failing project checks still reach the user", async () => {
    const h = world({ settings: { policy: { qa: "off" } }, verify: { status: "failed", summary: "test failed" } });
    const id = await changed(h, { "src/a.py": "1" });
    expect(h.t(id)).toMatchObject({ status: "waiting", statusReason: "verify_failed" });
    expect(h.w.opened).toHaveLength(1);
  });

  it("reviewers cannot talk to the implementer or report as one", async () => {
    const h = world();
    await changed(h, { "src/a.py": "1" });
    await h.work("T1.Q1");
    expect(await h.call("T1.Q1", "task_message", { to: "T1", text: "looks good?" })).toHaveProperty("error");
    expect(await h.report("T1.Q1")).toHaveProperty("error");
  });
});

describe("user control", () => {
  it("keeps an instruction until the AI can read it", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    h.e.instruct(id, "파란색으로");
    await h.settle();
    expect(h.w.sent).toHaveLength(0);
    await h.sig(id, "attention"); // a permission prompt is open: never type into it
    await h.settle(20_000);
    expect(h.w.sent).toHaveLength(0);
    await h.sig(id, "working");
    await h.sig(id, "idle");
    expect(h.w.sent).toEqual([{ taskId: id, text: "[User] 파란색으로" }]);
  });

  it("question to the user: waits, then continues with the answer", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_ask", { to: "user", text: "A or B?" });
    await h.endTurn(id);
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "question" });
    h.e.instruct(id, "B");
    await h.settle();
    expect(h.t(id)).toMatchObject({ status: "running", questions: [{ answer: "B" }] });
  });

  it("pause stops every session of the task; resume continues without restarting it", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", plan({}, {}, { depends_on: ["s1"] }));
    await h.endTurn(id);
    await h.work("T1.1");
    await h.work("T1.2");
    h.e.pause(id);
    await h.settle(60_000);
    expect(h.w.interrupted.sort()).toEqual(["T1.1", "T1.2"]);
    expect([id, "T1.1", "T1.2", "T1.3"].map((x) => h.t(x).status)).toEqual(["paused", "paused", "paused", "queued"]);
    expect(h.w.sent).toHaveLength(0);
    h.e.resume(id);
    await h.settle();
    expect(h.t(id).status).toBe("delegated");
    expect(h.w.sent.map((s) => s.taskId).sort()).toEqual(["T1.1", "T1.2"]);
  });

  it("cancel is final: late reports are refused and nothing restarts", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_delegate", plan({}));
    h.e.cancel(id);
    await h.settle(60_000);
    expect(await h.report("T1.1")).toHaveProperty("error");
    expect([h.t(id).status, h.t("T1.1").status]).toEqual(["cancelled", "cancelled"]);
    expect(h.w.sent).toHaveLength(0);
  });

  it("a closed session pauses the task; resume reopens the same conversation", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.sig(id, "closed");
    await h.sig(id, "closed"); // duplicate event
    expect(h.t(id)).toMatchObject({ status: "paused", statusReason: "session_closed" });
    h.e.resume(id);
    await h.settle();
    expect(h.w.opened.at(-1)).toMatchObject({ sessionId: "sid-T1", cardId: h.w.opened[0]!.cardId });
    expect(h.w.prompts[id]!.at(-1)).not.toContain("## Goal"); // no second briefing
  });

  it("a session that never starts asks for the user", async () => {
    const h = world();
    const id = await h.start();
    await h.settle(26_000);
    expect(h.t(id)).toMatchObject({ status: "waiting", waitingFor: "approval", session: "attention" });
    await h.work(id);
    expect(h.t(id).status).toBe("running");
  });

  it("reports a CLI that cannot be opened, and can be retried", async () => {
    const h = world();
    h.w.openError = "CLI not found";
    const id = await h.start();
    expect(h.t(id)).toMatchObject({ status: "failed", statusReason: "CLI not found" });
    h.w.openError = "";
    h.e.retry(id);
    await h.settle();
    expect(h.t(id).status).toBe("running");
  });

  it("proposals are never started by the AI", async () => {
    const h = world();
    const id = await h.start();
    await h.work(id);
    await h.call(id, "task_propose", { title: "리팩터링", reason: "길어요" });
    expect(h.e.list()).toHaveLength(1);
    const p = h.t(id).proposals[0]!;
    await h.report(id);
    expect(h.e.takeProposal(id, p.id)).toMatchObject({ ok: true, id: "T2" });
    expect(h.t("T2").relatedIds).toEqual([id]);
  });
});

describe("restart", () => {
  it("re-checks only what had not passed when the code is the same", async () => {
    const a = world();
    const id = await a.start();
    await a.work(id);
    a.w.tree.files = { "index.html": "1", "src/a.js": "1" };
    await a.report(id);
    await a.work("T1.Q1");
    await a.pass("T1.Q1");
    await a.work("T1.Q2");
    await a.sig("T1.Q2", "closed");
    expect(a.t(id)).toMatchObject({ status: "waiting", statusReason: "qa_error" });
    a.e.dispose();
    const b = world({ state: a.w.saved });
    b.w.tree = a.w.tree;
    await b.settle(60_000);
    b.e.recheck(id);
    await b.settle();
    expect(b.t(id).qa.at(-1)).toMatchObject({ kinds: ["ui"], carried: ["func"] });
  });

  it("pauses active work instead of spending tokens, and resumes QA by running the gate again", async () => {
    const a = world();
    const id = await a.start();
    await a.work(id);
    a.w.tree.files = { "a.py": "1" };
    await a.report(id);
    await a.work("T1.Q1");
    a.e.dispose();
    const b = world({ state: a.w.saved });
    b.w.tree = a.w.tree;
    await b.settle(60_000);
    expect(b.w.opened).toHaveLength(0);
    expect(b.t(id)).toMatchObject({ status: "paused", statusReason: "restart", qa: [{ verdict: "unverified" }] });
    b.e.resume(id);
    await b.settle();
    expect(b.t(id).status).toBe("checking");
    expect(b.w.opened.map((o) => o.taskId)).toEqual(["T1.Q1"]);
    await b.work("T1.Q1");
    await b.pass("T1.Q1");
    expect(b.t(id).status).toBe("done");
    expect((await b.start())).toBe("T2"); // ids go on
  });
});
