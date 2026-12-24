import { describe, expect, it } from "vitest";
import { buildTaskLaunch, claudePathRule, codexState, geminiTaskSettings } from "../electron/tasks/launch";
import { handleRpc, toolsFor } from "../electron/tasks/tools";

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
    for (const agent of ["claude", "codex", "gemini"]) {
      for (const permission of ["cli", "ask", "edits", "auto"]) {
        const l = buildTaskLaunch(spec({ agent, permission, profile: { id: "p", label: "P", agent, model: "m", runtime: { kind: "local" } } }), URL_);
        expect(l.args.join(" ")).not.toMatch(/dangerous|bypass|yolo|danger-full-access|never/i);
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
    expect(await handleRpc({ method: "notifications/initialized" }, { tools: null, call })).toBeNull();
  });
});
