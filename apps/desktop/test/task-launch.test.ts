import { describe, expect, it } from "vitest";
import { buildTaskLaunch, claudePathRule, codexState, geminiTaskSettings } from "../electron/tasks/launch";
import { handleRpc, instructionsFor, toolsFor } from "../electron/tasks/tools";
import { normalizeSettings, TASK_AGENTS } from "../src/shared/task-core";
import type { Connection } from "../src/shared/connections";

type Spec = Parameters<typeof buildTaskLaunch>[0];
const spec = (o: object): Spec =>
  ({
    agent: "claude",
    permission: "cli",
    profile: { id: "p", label: "P", agent: "claude", runtime: { kind: "local" } },
    env: {},
    addDirs: [],
    readDirs: [],
    ...o,
  }) as unknown as Spec;
const URL_ = "http://127.0.0.1:1/task/tok";

describe("buildTaskLaunch", () => {
  it("leaves permissions to the CLI unless the user picked a mode", () => {
    expect(buildTaskLaunch(spec({}), URL_).args).toEqual([]);
    expect(buildTaskLaunch(spec({ permission: "ask" }), URL_).args).toEqual(["--permission-mode", "default"]);
    expect(buildTaskLaunch(spec({ permission: "edits" }), URL_).args).toEqual(["--permission-mode", "acceptEdits"]);
  });

  it("never passes a flag that switches approvals off", () => {
    for (const agent of TASK_AGENTS) {
      for (const permission of ["cli", "ask", "edits", "auto"]) {
        const l = buildTaskLaunch(spec({ agent, permission, profile: { id: "p", label: "P", agent, model: "m", runtime: { kind: "local" } } }), URL_);
        expect(l.args.join(" ")).not.toMatch(/dangerous|bypass|yolo|danger-full-access|never|force|approve-mcps|--trust/i);
      }
    }
  });

  it("denies a reviewer edits in the project and allows only its evidence folder", () => {
    const l = buildTaskLaunch(spec({ readOnlyDir: "C:\\work\\app", addDirs: ["C:\\data\\ev"] }), URL_);
    expect(l.deny).toEqual(["Edit(//c/work/app/**)"]);
    expect(l.allow).toEqual(["mcp__drift_tasks", "Read(//c/data/ev/**)", "Edit(//c/data/ev/**)"]);
    expect(claudePathRule("Edit", "/home/u/app/")).toBe("Edit(//home/u/app/**)");
  });

  it("keeps accounts apart through each CLI's own config folder", () => {
    const p = (agent: string) => ({ id: "p", label: "P", agent, configDir: "/acc/work", runtime: { kind: "local" } });
    expect(buildTaskLaunch(spec({ profile: p("claude") }), URL_).env.CLAUDE_CONFIG_DIR).toBe("/acc/work");
    expect(buildTaskLaunch(spec({ agent: "codex", profile: p("codex") }), URL_).env.CODEX_HOME).toBe("/acc/work");
  });

  it("starts Codex with the profile's reasoning effort", () => {
    const p = { id: "p", label: "P", agent: "codex", model: "gpt-x", effort: "high", runtime: { kind: "local" } };
    expect(buildTaskLaunch(spec({ agent: "codex", profile: p }), URL_).args).toEqual(expect.arrayContaining(['model_reasoning_effort="high"', "-m", "gpt-x"]));
    expect(normalizeSettings({ profiles: [p, { ...p, id: "q", effort: 'x"y' }, { ...p, id: "r", agent: "claude" }] }).profiles.filter((x) => x.effort).map((x) => x.id)).toEqual(["p"]);
  });

  it("runs a connected service through the local relay, without its key", () => {
    const connection: Connection = { id: "ds", label: "DS", api: "anthropic", baseUrl: "https://api.example.com", auth: "bearer", model: "big[1m]", smallModel: "small", effort: "max", contextTokens: 1_000_000 };
    const url = "http://127.0.0.1:1/ai/tok";
    const profile = (agent: string) => ({ id: "p", label: "P", agent, connection: "ds", configDir: "/svc", runtime: { kind: "local" } });
    const claude = buildTaskLaunch(spec({ profile: profile("claude") }), URL_, { connection, url });
    expect(claude.env).toMatchObject({ ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: "", ANTHROPIC_MODEL: "big[1m]", ANTHROPIC_DEFAULT_HAIKU_MODEL: "small", CLAUDE_CODE_EFFORT_LEVEL: "max", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "780000", CLAUDE_CONFIG_DIR: "/svc" });
    const codex = buildTaskLaunch(spec({ agent: "codex", profile: profile("codex") }), URL_, { connection: { ...connection, api: "responses" }, url });
    expect(codex.args).toContain('model_provider="drift"');
    expect(codex.args.find((a) => a.startsWith("model_providers.drift="))).toContain(url);
    expect(JSON.stringify([claude, codex])).not.toContain("api.example.com");
  });

  it("gives Gemini its tools through a settings file", () => {
    expect(JSON.parse(geminiTaskSettings(URL_)).mcpServers.drift_tasks.httpUrl).toBe(URL_);
  });
});

describe("codexState", () => {
  const osc = (s: string) => `\x1b]7501;id=1:state=${s}\x07`;
  it("reads the last state in a chunk and ignores other output", () => {
    expect(codexState(`text${osc("working")}more${osc("blocked")}`)).toBe("attention");
    expect(codexState(osc("done"))).toBe("idle");
    expect(codexState("state=working")).toBeNull();
  });
});

describe("task tools", () => {
  const names = (r: Parameters<typeof toolsFor>[0], d = true) => toolsFor(r, { delegation: d }).map((x) => x.name);
  it("only lets the lead delegate, and only when delegation is on", () => {
    expect(names("lead")).toContain("task_delegate");
    expect(names("lead", false)).not.toContain("task_delegate");
    expect(names("implement")).not.toContain("task_delegate");
  });
  it("gives reviewers a verdict tool and no task tools", () => {
    expect(names("qa-func")).toContain("qa_report");
    expect(names("qa-func")).not.toContain("task_report");
    expect(names("qa-func").some((n) => n.startsWith("web_"))).toBe(false);
    expect(names("qa-ui")).toContain("web_screenshot");
  });

  it("answers calls, refuses tools of other roles and detached sessions", async () => {
    const call = async (name: string) => ({ text: `ran ${name}` });
    const rpc = (method: string, params: object, tools = toolsFor("implement", { delegation: true }) as ReturnType<typeof toolsFor> | null) =>
      handleRpc({ id: 1, method, params: params as Record<string, unknown> }, { tools, call }) as Promise<{ result: { isError?: boolean; content: Array<{ text: string }> } }>;
    expect((await rpc("tools/call", { name: "task_report" })).result.content[0]!.text).toBe("ran task_report");
    expect((await rpc("tools/call", { name: "task_delegate" })).result.isError).toBe(true);
    expect((await rpc("tools/call", { name: "task_report" }, null)).result.isError).toBe(true);
    // What a session is told about the tools names only those it has.
    const told = (r: Parameters<typeof toolsFor>[0], delegation: boolean) => instructionsFor(r, toolsFor(r, { delegation }));
    expect(told("lead", true)).toContain("task_delegate");
    expect(told("lead", false)).not.toContain("task_delegate");
    expect(told("qa-func", true)).not.toContain("task_propose");
    const hello = await handleRpc({ id: 1, method: "initialize", params: {} }, { tools: [], instructions: told("lead", true), call }) as { result: { instructions?: string } };
    expect(hello.result.instructions).toContain("task_propose with start: true");
    expect(await handleRpc({ method: "notifications/initialized" }, { tools: null, call })).toBeNull();
  });
});
