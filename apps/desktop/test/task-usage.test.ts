import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { markOfSession, markOfWords } from "../electron/tasks/first-words";
import { createUsageReader, findCodexSession, parseClaudeLines, parseCodexLines } from "../electron/tasks/usage";
import type { Task } from "../src/shared/task-core";

const claude = (id: string, at: string, output: number, model = "claude-x") =>
  JSON.stringify({ type: "assistant", timestamp: at, message: { id, model, usage: { input_tokens: 10, output_tokens: output, cache_read_input_tokens: 5 } } });

describe("parseClaudeLines", () => {
  it("counts a message written in several lines once, at its final size", () => {
    const r = parseClaudeLines([claude("a", "2026-01-02T00:00:00Z", 1), claude("a", "2026-01-02T00:00:01Z", 40), claude("b", "2026-01-02T00:00:02Z", 2)]);
    expect(r.map((x) => x.output)).toEqual([40, 2]);
  });
  it("skips broken lines and the CLI's own synthetic messages", () => {
    expect(parseClaudeLines(['{"usage" "assistant"', claude("s", "2026-01-02T00:00:00Z", 9, "<synthetic>")])).toEqual([]);
  });
});

describe("parseCodexLines", () => {
  const tok = (total: number, input: number, cached: number) =>
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-01-02T00:00:00Z",
      payload: { type: "token_count", info: { total_token_usage: { total }, last_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: 3 } } },
    });
  it("splits cached input off and ignores a repeated total", () => {
    const r = parseCodexLines([JSON.stringify({ type: "turn_context", payload: { model: "gpt-x" } }), tok(1, 100, 60), tok(1, 100, 60), tok(2, 50, 0)]);
    expect(r.map((x) => [x.model, x.input, x.cacheRead])).toEqual([["gpt-x", 40, 60], ["gpt-x", 50, 0]]);
  });
});

describe("createUsageReader", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "drift-usage-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  it("adds up a session per task and says what it could not collect", async () => {
    const p = path.join(dir, "projects", "proj");
    mkdirSync(path.join(p, "sid", "subagents"), { recursive: true });
    writeFileSync(path.join(p, "sid.jsonl"), claude("a", "2026-01-02T10:00:00Z", 7));
    writeFileSync(path.join(p, "sid", "subagents", "x.jsonl"), claude("c", "2026-01-02T10:00:00Z", 3));
    const s = (o: object) => ({ cardId: "c", startedAt: 0, agent: "claude", sessionId: "sid", configDir: dir, ...o });
    const task = (id: string, sessions: object[]) =>
      ({ id, rootId: "T1", projectDir: "/p", role: id === "T1" ? "lead" : "implement", profileId: "claude", qa: [], sessions }) as unknown as Task;
    const r = await createUsageReader().collect([
      task("T1", [s({ costUsd: 0.5 })]),
      task("T1.1", [s({ agent: "gemini", sessionId: "g" }), s({ sessionId: "nope" })]),
    ]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ taskId: "T1", output: 10, input: 20 });
    expect(r.estimatedUsd).toEqual({ T1: 0.5 });
    expect(r.missing).toEqual([
      { taskId: "T1.1", agent: "gemini", why: "unsupported" },
      { taskId: "T1.1", agent: "claude", why: "no_file" },
    ]);
  });
});

describe("markOfSession", () => {
  it("knows a chat of an earlier version by its words, but no later session of it and no task", () => {
    const sessions = [{ startedAt: 1 }, { startedAt: 2 }] as never;
    expect(markOfSession({ mode: "chat", goal: "Explain  this", sessions }, { startedAt: 1 })).toBe(markOfWords("Explain this"));
    expect(markOfSession({ mode: "chat", goal: "Explain this", sessions }, { startedAt: 2 })).toBeUndefined();
    expect(markOfSession({ goal: "Explain this", sessions }, { startedAt: 1 })).toBeUndefined();
    expect(markOfSession({ mode: "chat", goal: "x", sessions }, { startedAt: 1, first: "noted" })).toBe("noted");
  });
});

describe("findCodexSession", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "drift-codex-"));
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const startedAt = new Date(2026, 0, 2, 12).getTime();
  const log = (id: string, o: { cwd?: string; at?: number; text: string }) => {
    const dir = path.join(home, "sessions", "2026", "01", "02");
    mkdirSync(dir, { recursive: true });
    const rows = [
      { type: "session_meta", payload: { id, cwd: o.cwd ?? "/p", timestamp: new Date(o.at ?? startedAt + 500).toISOString() } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: o.text }] } },
    ];
    writeFileSync(path.join(dir, `rollout-x-${id}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n"));
  };
  const s = { cardId: "c", startedAt, agent: "codex", sessionId: "", profileId: "codex", configDir: home } as const;

  it("finds the conversation Drift briefed for this task, and no other", () => {
    log("other-task", { text: "[Drift task T51] You lead this task.\n" });
    log("other-folder", { cwd: "/q", text: "[Drift task T5] You lead this task.\n" });
    log("earlier-run", { at: startedAt - 60_000, text: "[Drift task T5] You lead this task.\n" });
    log("typed-by-user", { text: "What is [Drift task T5]?" });
    expect(findCodexSession(s, "/p", "T5")).toBe("");
    log("mine", { text: "[Drift task T5] You lead this task.\n\n## Goal" });
    log("reviewer", { text: "[Drift QA T5.Q1] You are the independent functional reviewer." });
    expect(findCodexSession(s, "/p", "T5")).toBe("mine");
    expect(findCodexSession(s, "/p", "T5.Q1")).toBe("reviewer");
    expect(findCodexSession({ ...s, agent: "claude" }, "/p", "T5")).toBe("");
    expect(findCodexSession({ ...s, remote: true }, "/p", "T5")).toBe("");
  });
  it("finds a plain chat by the very words it was given, however it began", () => {
    const find = (words: string, others?: Parameters<typeof findCodexSession>[3], more = {}) => findCodexSession({ ...s, first: markOfWords(words), ...more }, "/p", "T7", others);
    const none = new Set<string>();
    const files = (dir: string) => `\n\n## Files the user attached\n- x.txt: ${dir}/x.txt`;
    const goal = 'Choose a "color"\nplease';
    log("chat-longer", { text: `${goal}\n\nIn three words.` });
    log("alpha", { text: goal + files("/att/a") });
    expect(find(goal)).toBe("");
    log("chat-a", { at: startedAt + 900, text: goal });
    log("beta", { at: startedAt + 900, text: goal + files("/att/b") });
    expect(find(goal)).toBe("chat-a");
    expect(find(goal + files("/att/b"))).toBe("beta");
    expect(find(goal, { taken: new Set(["chat-a"]), rivals: [] })).toBe("");
    // Taken over from another AI, and words that look like the CLI's own notes.
    log("taken-over", { text: `${goal}\n\n---\n\n## You are taking over this task` });
    expect(find(`${goal}\n\n---\n\n## You are taking over this task`)).toBe("taken-over");
    log("markup", { text: "<div>more</div> as a button" });
    expect(find("<div>more</div> as a button")).toBe("markup");
    expect(findCodexSession(s, "/p", "T7")).toBe("");
    // The same words twice: by who began when, and not at all where that does not tell.
    log("one", { at: startedAt - 1000, text: "Say hi" });
    expect(find("Say hi")).toBe("one");
    expect(find("Say hi", { taken: none, rivals: [startedAt - 1500] })).toBe("");
    log("two", { at: startedAt + 700, text: "Say hi" });
    expect(find("Say hi")).toBe("two");
    expect(find("Say hi", { taken: none, rivals: [startedAt - 1500] })).toBe("two");
    expect(find("Say hi", { taken: none, rivals: [startedAt + 100] })).toBe("");
  });
});
