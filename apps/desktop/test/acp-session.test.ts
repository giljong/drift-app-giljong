import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { AcpPermission, AcpTool } from "../electron/tasks/acp";
import type { LaunchSpec, SessionSignal } from "../electron/tasks/engine";
import { type AcpDeps, answersItself, describeCall, isOpenCode, openAcpSession, openCodeConfig, pickOption, stepOf } from "../electron/tasks/acp-session";

const tool = (o: Partial<AcpTool>): AcpTool => ({ id: "1", kind: "other", title: "", paths: [], status: "pending", ...o }) as AcpTool;

describe("what Drift answers for the user", () => {
  const cwd = "/w";
  it("lets edits pass only inside the folder and only when they were allowed", () => {
    const e = (p: string) => tool({ kind: "edit", title: "edit", paths: [p] });
    expect(answersItself(e("/w/a.js"), "edits", cwd)).toBe(true);
    expect(answersItself(e("/w/a.js"), "cli", cwd)).toBe(false);
    expect(answersItself(e("/w/a.js"), "ask", cwd)).toBe(false);
    for (const p of ["/etc/hosts", "/w/../x", "/w2/a"]) expect(answersItself(e(p), "edits", cwd)).toBe(false);
    expect(answersItself(tool({ kind: "edit" }), "edits", cwd)).toBe(false);
  });
  it("never answers for a command, whatever it is called", () => {
    for (const kind of ["execute", "delete", "move", "fetch"]) for (const p of ["edits", "auto"] as const) expect(answersItself(tool({ kind, title: "drift_tasks_task_report" }), p, cwd)).toBe(false);
    expect(answersItself(tool({ title: "drift_tasks_task_report" }), "ask", cwd)).toBe(true);
    expect(answersItself(tool({ title: "drift_tasks_x && rm -rf /" }), "ask", cwd)).toBe(false);
  });
  it("gives leave once, never for good", () => {
    const p = (...kinds: string[]) => ({ options: kinds.map((kind) => ({ id: kind, kind, name: kind })) }) as unknown as AcpPermission;
    expect(pickOption(p("allow_always", "allow_once", "reject_once"), { allow: true })).toEqual({ optionId: "allow_once" });
    expect(pickOption(p("allow_always", "reject_once"), { allow: true })).toBeNull();
    expect(pickOption(p("allow_once"), { allow: false })).toEqual({ cancelled: true });
    expect(pickOption(p("allow_once", "reject_once"), { allow: false, stop: true })).toEqual({ cancelled: true });
  });
});

describe("OpenCode's rules", () => {
  const spec = { permission: "ask" as const, readOnlyDir: undefined, addDirs: [], readDirs: [] };
  const rules = (o: object, own?: string) => JSON.parse(openCodeConfig({ ...spec, ...o } as Parameters<typeof openCodeConfig>[0], own)).permission;
  it("asks before commands in every mode but the tool's own", () => {
    expect(rules({})).toMatchObject({ edit: "ask", bash: "ask" });
    expect(rules({ permission: "auto" })).toMatchObject({ edit: "allow", bash: "ask" });
    expect(rules({ permission: "cli" })).toBeUndefined();
    expect(rules({ permission: "cli" }, '{"permission":{"bash":"deny"}}')).toEqual({ bash: "deny" });
  });
  it("holds for a wrapper of OpenCode too, and is left out for other programs", () => {
    for (const p of [{ agent: "opencode" as const }, { agent: "opencode" as const, command: "/x/my-wrapper acp" }, { agent: "acp" as const, command: "/usr/bin/opencode acp" }]) expect(isOpenCode(p)).toBe(true);
    expect(isOpenCode({ agent: "acp", command: "gemini --acp" })).toBe(false);
  });
  it("keeps a reviewer from editing and keeps the user's other settings", () => {
    expect(rules({ permission: "auto", readOnlyDir: "/w" }).edit).toBe("deny");
    expect(JSON.parse(openCodeConfig(spec as never, '{"model":"m"}')).model).toBe("m");
  });
});

describe("words for a call", () => {
  it("shows the command or the change that is asked for", () => {
    expect(describeCall(tool({ kind: "execute", title: "shell", input: { command: "npm test" } }), "/w")).toMatchObject({ tool: "Bash", detail: expect.stringContaining("npm test") });
    const d = describeCall(tool({ kind: "edit", title: "edit", paths: ["/w/a.js"], diffs: [{ path: "/w/a.js", before: "x", after: "y" }] } as Partial<AcpTool>), "/w");
    expect(d.tool).toBe("Edit");
    expect(d.detail).toContain("+ y");
  });
  it("turns calls into steps with their result", () => {
    expect(stepOf(tool({ kind: "execute", input: { command: "ls" }, status: "failed", output: "no" }))).toMatchObject({ text: "ls", state: "fail", out: "no" });
  });
});

describe("a reviewer's session", () => {
  const agent = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url));
  async function review(prompt: string) {
    const asked: string[] = [];
    const said: string[] = [];
    const deps = {
      env: () => ({ PATH: process.env.PATH ?? "" }), ownPath: () => null, host: () => undefined, find: () => null, homeOf: () => "", locale: () => "ko",
      signal: (_: string, s: SessionSignal) => { if (s.type === "attention") asked.push("terminal"); },
      ask: async (_: string, a: { tool: string }) => { asked.push(a.tool); return { allow: true }; },
      tell: () => undefined, step: (_: string, s: { kind: string; text: string }) => { if (s.kind === "ai") said.push(s.text); }, plan: () => undefined, cost: () => undefined,
    } as unknown as AcpDeps;
    const profile = { id: "a", label: "A", agent: "acp", command: `"${process.execPath}" "${agent}"`, runtime: { kind: "local" } };
    const r = await openAcpSession(deps, "c1", { taskId: "T1.Q1", token: "x", cwd: process.cwd(), env: {}, profile, permission: "auto", readOnlyDir: process.cwd(), addDirs: [], readDirs: [], prompt } as unknown as LaunchSpec, 1);
    if (!r.ok) throw new Error(r.error);
    try {
      await vi.waitFor(() => expect(said).toHaveLength(1), 5000);
    } finally {
      await r.backend.dispose();
    }
    return { asked, said };
  }
  it("runs a command the user allowed", async () => {
    expect(await review("명령")).toEqual({ asked: ["Bash"], said: ["yes"] });
  });
  it("is refused a change to files without troubling the user", async () => {
    expect(await review("쓰기")).toEqual({ asked: [], said: ["no"] });
  });
});
