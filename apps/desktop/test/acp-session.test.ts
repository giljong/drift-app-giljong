import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { KnownSecrets } from "../src/shared/secrets";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { AcpPermission, AcpTool } from "../electron/tasks/acp";
import type { LaunchSpec, SessionSignal } from "../electron/tasks/engine";
import { REVIEW_TOOL_NAMES } from "../electron/tasks/tools";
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
  it("looks through links before it lets an edit pass, and takes nothing for its own that changes files", () => {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "drift-acp-")));
    try {
      mkdirSync(path.join(dir, "w"));
      const link = (target: string, name: string) => symlinkSync(target, path.join(dir, "w", name), process.platform === "win32" ? "junction" : "dir");
      link(os.tmpdir(), "out");
      link(path.join(dir, "nowhere"), "dangling");
      const e = (p: string, far = false) => answersItself(tool({ kind: "edit", paths: [path.join(dir, "w", p)] }), "edits", path.join(dir, "w"), far);
      mkdirSync(path.join(dir, "away", "deep"), { recursive: true });
      link(path.join(dir, "away", "deep"), "far");
      link(process.platform === "win32" ? path.join(dir, "w", "later") : "later", "soon");
      // ".." after a link is the parent of what it leads to.
      expect([answersItself(tool({ kind: "edit", paths: [`${dir}/w/far/../x.js`] }), "edits", path.join(dir, "w")), e("soon")]).toEqual([false, true]);
      expect([e("new/a.js"), e("out/a.js"), e("dangling"), e("a.js", true)]).toEqual([true, false, false, false]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    for (const title of ["drift_tasks_fake", "drift_tasks_web_unknown", "drift_tasks_doc_delete"]) expect(answersItself(tool({ title }), "auto", cwd)).toBe(false);
    for (const title of ["drift_tasks_web_open", "mcp__drift_tasks__doc_read"]) expect(answersItself(tool({ title }), "ask", cwd)).toBe(true);
    expect(answersItself(tool({ title: "drift_tasks_task_report", diffs: [{ path: "/w/a", before: "", after: "x" }] }), "auto", cwd)).toBe(false);
  });
  it("lets a reviewer's calls pass only for what a reviewer has", () => {
    const t = (title: string) => answersItself(tool({ title }), "ask", cwd, false, REVIEW_TOOL_NAMES);
    expect([t("drift_tasks_qa_report"), t("drift_tasks_task_delegate"), t("drift_tasks_memory_save"), t("drift_tasks_doc_write")]).toEqual([true, false, false, false]);
  });
  it("shows both texts of an edit that names more than one file", () => {
    const c = JSON.stringify(describeCall(tool({ kind: "edit", paths: ["/w/one.js", "/w/two.js"], input: { filePath: "/w/one.js", oldString: "BEFORE", newString: "AFTER" } }), cwd));
    for (const x of ["one.js", "two.js", "BEFORE", "AFTER"]) expect(c).toContain(x);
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
    for (const permission of ["auto", "cli"]) expect(rules({ permission, readOnlyDir: "/w" })).toMatchObject({ edit: "deny", bash: "ask" });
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
  it("leaves out neither a word of a command nor a file of a change", () => {
    expect(describeCall(tool({ kind: "execute", title: "run", input: { command: ["rm", "-rf", "a b"] } }), "/w").detail).toContain('rm -rf "a b"');
    expect(describeCall(tool({ kind: "execute", title: "run", input: { command: "git", args: ["push", "--force"] } }), "/w").detail).toContain("git push --force");
    const d = describeCall(tool({ kind: "edit", title: "edit", paths: ["/w/a.js", "/etc/hosts"], diffs: [{ path: "/w/a.js", before: "x", after: "y" }, { path: "/etc/hosts", before: "", after: "z" }] }), "/w").detail;
    expect(d).toMatch(/2 files[\s\S]*a\.js[\s\S]*\+ y[\s\S]*\/etc\/hosts[\s\S]*\+ z/);
  });
  it("shows every place, and a command next to its changes", () => {
    expect(describeCall(tool({ kind: "edit", title: "edit", paths: ["/w/a.js", "/etc/hosts"] }), "/w").detail).toMatch(/2 files[\s\S]*a\.js[\s\S]*\/etc\/hosts/);
    expect(describeCall(tool({ kind: "delete", title: "rm", paths: ["/w/a", "/w/b"] }), "/w")).toMatchObject({ tool: "Delete", detail: expect.stringMatching(/a[\s\S]*b/) });
    const d = describeCall(tool({ kind: "execute", title: "run", input: { command: "git push --force" }, diffs: [{ path: "/w/a.js", before: "x", after: "y" }] }), "/w");
    expect(d.tool).toBe("Bash");
    expect(d.detail).toMatch(/git push --force[\s\S]*a\.js[\s\S]*\+ y/);
  });
  it("keeps secrets out of what is written down", () => {
    const s = stepOf(tool({ kind: "execute", input: { command: "x", description: "use ghp_abcdefghijklmnopqrstuvwxyz0123456789" } }));
    expect(s.note).not.toContain("ghp_abc");
  });
  it("reads a command as one, and knows what it was given when a program prints it again", () => {
    const known = new KnownSecrets();
    const run = (command: string, output = "") => stepOf(tool({ kind: "execute", input: { command }, status: "completed", output }), known);
    expect(run("mysql -pabcd").text).toBe("mysql -p[hidden]");
    expect(run("docker login -u bob -p p4ss456", "used p4ss456")).toMatchObject({ text: "docker login -u bob -p [hidden]", out: "used [hidden]" });
    expect(run("echo p4ss456").text).toBe("echo [hidden]");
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
      answered: () => undefined, tell: () => undefined, step: (_: string, s: { kind: string; text: string }) => { if (s.kind === "ai") said.push(s.text); }, plan: () => undefined, cost: () => undefined,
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
