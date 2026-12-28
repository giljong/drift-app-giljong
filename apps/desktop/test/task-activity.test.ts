import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createActivity } from "../electron/tasks/activity";
import { createStepReader, type Row } from "../electron/tasks/steps";
import { liveOf, toolGroup } from "../src/shared/activity";
import type { TaskSession } from "../src/shared/task-core";

const at = (s: number): string => new Date(1_800_000_000_000 + s * 1000).toISOString();
const say = (s: number, content: unknown[]): Row => ({ type: "assistant", timestamp: at(s), message: { content } });
const got = (s: number, id: string, content: string, is_error = false, extra: Row = {}): Row => ({ type: "user", timestamp: at(s), message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] }, ...extra });
const use = (id: string, name: string, input: Row): Row => ({ type: "tool_use", id, name, input });

describe("steps of a Claude session", () => {
  it("joins a call with its result, time and the AI's own reason", () => {
    const r = createStepReader(false);
    r.push([
      say(0, [{ type: "thinking", thinking: "secret plan" }, { type: "text", text: "테스트부터 돌려 봅니다." }, use("a", "Bash", { command: "npm test", description: "Run the tests" })]),
    ]);
    expect(r.steps().at(-1)).toMatchObject({ tool: "Bash", text: "npm test", note: "Run the tests", state: "run" });
    r.push([got(4, "a", "1 failed\nexit 1", true)]);
    expect(r.steps().at(-1)).toMatchObject({ state: "fail", ms: 4000, out: "1 failed\nexit 1" });
    // What the CLI keeps to itself is not shown as progress.
    expect(JSON.stringify(r.steps())).not.toContain("secret plan");
  });
  it("shows what an edit changed and hides secrets", () => {
    const r = createStepReader(false);
    r.push([say(0, [use("e", "Edit", { file_path: "/p/a.ts", old_string: "a", new_string: "api_key=abcdef123456" })]), got(1, "e", "ok")]);
    expect(r.steps()[0]).toMatchObject({ tool: "Edit", text: "/p/a.ts", state: "ok", out: "-a\n+api_key=[hidden]" });
  });
  it("follows the AI's checklist, in both forms", () => {
    const r = createStepReader(false);
    r.push([
      say(0, [use("1", "TaskCreate", { subject: "원인 찾기" }), use("2", "TaskCreate", { subject: "고치기" })]),
      got(1, "1", "Task #1 created successfully: 원인 찾기"),
      got(1, "2", "Task #2 created successfully: 고치기", false, { toolUseResult: { task: { id: "2" } } }),
      say(2, [use("3", "TaskUpdate", { taskId: "1", status: "completed" }), use("4", "TaskUpdate", { taskId: "2", status: "in_progress" })]),
    ]);
    expect(r.plan()).toEqual([{ text: "원인 찾기", state: "done" }, { text: "고치기", state: "doing" }]);
    expect(r.steps()).toEqual([]);
    expect(liveOf(r.steps(), r.plan())?.plan).toEqual({ done: 1, total: 2, now: "고치기" });
    r.push([say(3, [use("5", "TodoWrite", { todos: [{ content: "새 목록", status: "pending" }] })])]);
    expect(r.plan()).toEqual([{ text: "새 목록", state: "todo" }]);
  });
  it("leaves out Drift's own tools, which the engine records", () => {
    const r = createStepReader(false);
    r.push([say(0, [use("a", "mcp__drift_tasks__task_report", { summary: "x" }), use("b", "mcp__drift_tasks__web_open", { url: "http://localhost:1" })])]);
    expect(r.steps().map((s) => s.text)).toEqual(["http://localhost:1"]);
  });
});

describe("steps of a Codex session", () => {
  const item = (s: number, item: Row, ms = 100): Row => ({ type: "event_msg", timestamp: at(s), payload: { type: "item_completed", started_at_ms: Date.parse(at(s)), completed_at_ms: Date.parse(at(s)) + ms, item } });
  const call = (s: number, payload: Row): Row => ({ type: "response_item", timestamp: at(s), payload });
  it("shows the running command from the raw call, then the finished item instead of it", () => {
    const r = createStepReader(true);
    r.push([
      item(0, { type: "UserMessage", content: [{ type: "text", text: "[Drift task T1] Do it" }] }),
      item(1, { type: "AgentMessage", phase: "commentary", content: [{ type: "Text", text: "먼저 확인하겠습니다." }] }),
      call(1, { type: "message", role: "assistant", content: [{ type: "output_text", text: "먼저 확인하겠습니다." }] }),
      call(2, { type: "custom_tool_call", name: "exec", call_id: "c", input: "text(await tools.exec_command({cmd:'npm test'}))" }),
    ]);
    expect(r.steps().map((s) => [s.kind, s.text, s.state])).toEqual([["user", "[Drift task T1] Do it", undefined], ["ai", "먼저 확인하겠습니다.", undefined], ["tool", "npm test", "run"]]);
    r.push([
      item(2, { type: "CommandExecution", command: ["/bin/zsh", "-lc", "npm test"], parsed_cmd: [{ type: "unknown", cmd: "npm test" }], status: "failed", exit_code: 1, aggregated_output: "not ok 1" }),
      call(3, { type: "custom_tool_call_output", call_id: "c", output: [{ type: "input_text", text: "Script completed" }] }),
      item(4, { type: "FileChange", status: "completed", changes: { "/p/sum.js": { type: "update", unified_diff: "@@ -1 +1 @@\n-a\n+b\n" } } }),
    ]);
    expect(r.steps().slice(2)).toEqual([
      expect.objectContaining({ tool: "exec", text: "npm test", state: "fail", ms: 100, out: "not ok 1" }),
      expect.objectContaining({ tool: "apply_patch", text: "/p/sum.js", state: "ok", out: "@@ -1 +1 @@\n-a\n+b" }),
    ]);
  });
  it("reads the older record without finished items, and its plan", () => {
    const r = createStepReader(true);
    r.push([
      call(0, { type: "function_call", name: "update_plan", call_id: "p", arguments: JSON.stringify({ plan: [{ step: "읽기", status: "completed" }, { step: "쓰기", status: "in_progress" }] }) }),
      call(1, { type: "function_call", name: "exec_command", call_id: "x", arguments: JSON.stringify({ cmd: "ls" }) }),
      call(2, { type: "function_call_output", call_id: "x", output: "Process exited with code 2\nno" }),
    ]);
    expect(r.plan()).toEqual([{ text: "읽기", state: "done" }, { text: "쓰기", state: "doing" }]);
    expect(r.steps()).toEqual([expect.objectContaining({ text: "ls", state: "fail" })]);
  });
});

describe("following sessions", () => {
  const dirs: string[] = [];
  afterEach(() => { vi.useRealTimers(); dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })); });
  const setup = (agent: "claude" | "codex" | "gemini") => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-act-"));
    dirs.push(dir);
    const file = path.join(dir, "s.jsonl");
    writeFileSync(file, "");
    const heard: string[] = [];
    const t = { sessions: [{ cardId: "c", sessionId: "s", agent, startedAt: 0 } as TaskSession], working: true };
    const a = createActivity({ subject: () => t, changed: (_id, l) => heard.push(l?.what ?? l?.said ?? ""), files: () => (agent === "gemini" ? [] : [file]) });
    return { file, heard, t, a };
  };
  it("reads on from where it stopped, also when a line was cut in the middle of a letter", async () => {
    const { file, a } = setup("claude");
    const line = Buffer.from(`${JSON.stringify(say(0, [{ type: "text", text: "가나다" }]))}\n`);
    const cut = line.indexOf(Buffer.from("나")) + 1;
    appendFileSync(file, line.subarray(0, cut));
    expect((await a.log("T1")).steps).toEqual([]);
    appendFileSync(file, line.subarray(cut));
    expect((await a.log("T1")).steps.map((s) => s.text)).toEqual(["가나다"]);
    expect((await a.log("T1")).steps).toHaveLength(1);
    a.dispose();
  });
  it("tells news once per change, and watches a Codex log only while it works", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const { file, heard, t, a } = setup("codex");
    const says = (text: string) => appendFileSync(file, `${JSON.stringify({ type: "response_item", timestamp: at(0), payload: { type: "message", role: "assistant", content: [{ text }] } })}\n`);
    // Every look that began before is over once the log was asked for.
    const later = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); return (await a.log("T1")).steps.length; };
    a.noteTask("T1");
    says("시작합니다");
    expect(await later(2000)).toBe(1);
    expect(heard).toEqual(["시작합니다"]);
    expect(a.live().T1).toMatchObject({ said: "시작합니다" });
    t.working = false;
    a.noteTask("T1");
    expect(await later(300)).toBe(1);
    says("다른 창에서 이어서 합니다");
    expect(await later(10_000)).toBe(2);
    expect(heard).toHaveLength(1);
    a.dispose();
  });
  it("keeps the calls of two ACP sessions apart, though they count alike", async () => {
    const t = { sessions: [{ cardId: "a", sessionId: "", agent: "opencode", startedAt: 1 } as TaskSession], working: true };
    const a = createActivity({ subject: () => t, changed: () => undefined, files: () => [] });
    a.noteStep("T1", { id: "1", kind: "tool", tool: "bash", text: "old", state: "ok", out: "old output" });
    a.noteStep("T1", { id: "2", kind: "tool", tool: "bash", text: "left open", state: "run" });
    a.notePlan("T1", [{ text: "old plan", state: "doing" }]);
    t.sessions.push({ cardId: "b", sessionId: "", agent: "opencode", startedAt: 2 } as TaskSession);
    expect(await a.log("T1")).toMatchObject({ plan: [] });
    a.noteStep("T1", { id: "1", kind: "tool", tool: "bash", text: "new", state: "run" });
    const log = await a.log("T1");
    expect(log.steps.map((s) => [s.text, s.state, s.out])).toEqual([["old", "ok", "old output"], ["left open", undefined, undefined], ["new", "run", undefined]]);
    // The same card, but the program could not go on and began another conversation; there, a number is used twice.
    t.sessions[1]!.sessionId = "next";
    a.noteStep("T1", { id: "1", kind: "tool", tool: "bash", text: "third", state: "ok" });
    a.noteStep("T1", { id: "1", kind: "tool", tool: "bash", text: "fourth", state: "run" });
    expect((await a.log("T1")).steps.map((s) => s.text)).toEqual(["old", "left open", "new", "third", "fourth"]);
    a.dispose();
  });
  it("forgets what the session before it did last", () => {
    const t = { sessions: [{ cardId: "a", sessionId: "s", agent: "opencode", startedAt: 1 } as TaskSession], working: true };
    const said: unknown[] = [];
    const a = createActivity({ subject: () => t, changed: (_id, l) => said.push(l), files: () => [] });
    a.noteTask("T1");
    a.noteStep("T1", { id: "1", kind: "tool", tool: "bash", text: "old", state: "run" });
    a.noteTask("T1");
    expect(a.live().T1).toBeTruthy();
    t.sessions.push({ cardId: "b", sessionId: "", agent: "opencode", startedAt: 2 } as TaskSession);
    a.noteTask("T1");
    expect([a.live().T1, said.at(-1)]).toEqual([undefined, null]);
    a.dispose();
  });
  it("forgets what it did in the round before when it is given the next one", async () => {
    const t = { sessions: [{ cardId: "a", sessionId: "s", agent: "opencode", startedAt: 1 } as TaskSession], working: true };
    const said: unknown[] = [];
    let clock = 100;
    const a = createActivity({ subject: () => t, changed: (_id, l) => said.push(l), files: () => [], now: () => clock });
    a.noteStep("T1", { kind: "ai", text: "round 1 passed" });
    clock = 200;
    a.renew("T1");
    expect([a.live().T1, said.at(-1)]).toEqual([undefined, null]);
    // Its record is read again before anything new stands in it.
    a.notePlan("T1", [{ text: "old plan", state: "done" }]);
    expect(a.live().T1).toBeUndefined();
    clock = 300;
    a.noteStep("T1", { kind: "ai", text: "round 2" });
    expect(a.live().T1?.said).toBe("round 2");
    // Nothing is lost from what can be read back.
    expect((await a.log("T1")).steps.map((s) => s.text)).toEqual(["round 1 passed", "round 2"]);
    a.dispose();
  });
  it("says where the information comes from when a CLI keeps no readable record", async () => {
    const { a, heard } = setup("gemini");
    expect((await a.log("T1")).source).toBe("none");
    a.noteCall("T1", { tool: "run_shell_command", text: "ls" });
    expect(heard).toEqual(["ls"]);
    expect(await a.log("T1")).toMatchObject({ source: "calls", steps: [{ text: "ls" }] });
    a.dispose();
  });
});

it("groups the CLIs' different names for the same thing", () => {
  expect(["Bash", "exec", "run_shell_command"].map(toolGroup)).toEqual(["run", "run", "run"]);
  expect(["Edit", "apply_patch", "MultiEdit"].map(toolGroup)).toEqual(["edit", "edit", "edit"]);
  expect(toolGroup("mcp__drift_tasks__web_open")).toBe("web");
  expect(toolGroup()).toBe("other");
});

it("finds the log of a Codex that has not named its conversation yet", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "drift-act-"));
  try {
    const file = path.join(dir, "log.jsonl");
    writeFileSync(file, `${JSON.stringify({ type: "event_msg", timestamp: at(0), payload: { type: "item_completed", started_at_ms: 1, completed_at_ms: 2, item: { type: "AgentMessage", content: [{ type: "Text", text: "읽는 중" }] } } })}\n`);
    const session = { cardId: "c", sessionId: "", agent: "codex", profileId: "codex", startedAt: 0 } as TaskSession;
    let asked = 0;
    const a = createActivity({ subject: () => ({ sessions: [session], working: false }), changed: () => undefined, find: () => (asked++, "sid"), files: (s) => (s.sessionId === "sid" ? [file] : []) });
    expect((await a.log("T1")).steps.map((x) => x.text)).toEqual(["읽는 중"]);
    await a.log("T1");
    expect(asked).toBe(1);
    expect(session.sessionId).toBe("");
    a.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it("puts right what an earlier version wrote down", () => {
  const at = path.join(mkdtempSync(path.join(os.tmpdir(), "drift-record-")), "a.jsonl");
  writeFileSync(at, `${JSON.stringify({ kind: "tool", tool: "execute", text: "check --token SAMPLE_DEMO_987", at: 1, state: "ok" })}\n{"half`);
  const t = { sessions: [], working: false } as never;
  const a = createActivity({ subject: () => t, changed: () => undefined, files: () => [], record: () => at });
  a.noteStep("T1", { kind: "ai", text: "그다음", at: 2 } as never);
  expect(readFileSync(at, "utf8")).not.toContain("SAMPLE");
  expect(readFileSync(at, "utf8").trim().split("\n").filter((l) => l !== '{"half').map((l) => (JSON.parse(l) as { text: string }).text)).toEqual(["check --token [hidden]", "그다음"]);
  // A line that was cut off, with a whole step written behind it: it stays in the file, without its secret, and once.
  const glued = `{"kind":"tool","text":"check --token SAMPLE_DEMO_987","a{"kind":"ai","text":"붙은 단계","at":3}`;
  writeFileSync(at, `${glued}\n`);
  for (const id of ["T2", "T3"]) a.noteStep(id, { kind: "ai", text: id, at: 4 } as never);
  const kept = readFileSync(at, "utf8");
  expect(kept).toContain("붙은 단계");
  expect(kept).not.toContain("SAMPLE");
  expect(kept.trim().split("\n")).toHaveLength(3);
});
