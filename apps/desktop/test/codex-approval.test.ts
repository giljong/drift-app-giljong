/** Codex asks Drift for its approvals: only through a hook the user has trusted, one call at a time. */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CODEX_APPROVAL_SOURCE, buildAgentCommand, codexApprovalHook } from "../electron/agent-cli";
import { mayAskDrift, trusted, userApproves } from "../electron/codex-hooks";
import { codexAsks } from "../electron/tasks/launch";
import { createTaskService } from "../electron/tasks/service";

const dir = mkdtempSync(path.join(os.tmpdir(), "drift-codex-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("what is passed to Codex", () => {
  const hook = { source: "sessionFlags", eventName: "permissionRequest", enabled: true, trustStatus: "trusted" };
  const list = (...hooks: object[]) => ({ data: [{ hooks }] });
  it("takes the hook only when Codex says that the user trusts exactly it", () => {
    expect(trusted(list(hook))).toBe(true);
    expect(trusted(list(hook, { ...hook, source: "user", trustStatus: "untrusted" }))).toBe(true);
    for (const h of [{ ...hook, trustStatus: "untrusted" }, { ...hook, trustStatus: "modified" }, { ...hook, enabled: false }, { ...hook, source: "user" }]) expect(trusted(list(h))).toBe(false);
    for (const r of [null, {}, { data: [] }, list()]) expect(trusted(r)).toBe(false);
  });
  it("leaves approvals alone that the user gave to Codex's own reviewer", () => {
    expect(userApproves({ config: { approvals_reviewer: null } })).toBe(true);
    expect(userApproves({ config: { approvals_reviewer: "user" } })).toBe(true);
    expect(userApproves({ config: { approvals_reviewer: "auto_review" } })).toBe(false);
    expect(userApproves(null)).toBe(false);
  });
  it.skipIf(process.platform === "win32")("asks the app server, and takes silence, an error and an old version for no", async () => {
    const fake = (name: string, body: string): string => {
      const f = path.join(dir, name);
      writeFileSync(f, `#!/usr/bin/env node\n${body}`, { mode: 0o755 });
      return f;
    };
    const answer = (status: string) => `require("readline").createInterface({input:process.stdin}).on("line",(l)=>{const m=JSON.parse(l);if(!m.id)return;const result=m.method==="hooks/list"?{data:[{hooks:[{source:"sessionFlags",eventName:"permissionRequest",enabled:true,trustStatus:"${status}"}]}]}:m.method==="config/read"?{config:{approvals_reviewer:null}}:{};console.log(JSON.stringify({id:m.id,result}))})`;
    const ask = (cli: string) => mayAskDrift(cli, "hooks.PermissionRequest=[]", dir, process.env, 3000);
    expect(await ask(fake("yes", answer("trusted")))).toBe(true);
    expect(await ask(fake("no", answer("untrusted")))).toBe(false);
    expect(await ask(fake("old", "console.error('unknown command');process.exit(2)"))).toBe(false);
    expect(await mayAskDrift(fake("silent", "setInterval(()=>{},1000)"), "x", dir, process.env, 300)).toBe(false);
    expect(await ask(path.join(dir, "missing"))).toBe(false);
  });
  it("never goes past Codex's own trust, and is the same in every session", () => {
    const cmd = buildAgentCommand({ agent: "codex", cliPath: "/bin/codex", hookCommand: "", approvalHook: codexApprovalHook("run it"), platform: "darwin" });
    expect(cmd).toBe(`'/bin/codex' -c 'hooks.PermissionRequest=[{hooks=[{type="command",command="run it",timeout=86400}]}]'`);
    expect(cmd).not.toContain("bypass");
  });
  it("knows its folder trust and its hook review from a permission", () => {
    const osc = (s: string) => `\x1b]7501;state=blocked:app=codex:kind=permission${s}\x07`;
    expect([codexAsks(osc(":id=startup/trust")), codexAsks(osc(":id=startup/hooks")), codexAsks(osc("")), codexAsks("")]).toEqual(["trust", "hooks", "prompt", "prompt"]);
  });
});

describe("the hook's own program", () => {
  const file = path.join(dir, "hook.cjs");
  writeFileSync(file, CODEX_APPROVAL_SOURCE);
  const run = (env: Record<string, string>): Promise<{ out: string; code: number | null }> =>
    new Promise((resolve) => {
      const p = spawn(process.execPath, [file], { env: { ...process.env, DRIFT_HOOK_PORT: "", DRIFT_CARD_ID: "", ...env } });
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.on("close", (code) => resolve({ out, code }));
      p.stdin.on("error", () => undefined);
      p.stdin.end(JSON.stringify({ hook_event_name: "PermissionRequest", tool_name: "Bash" }));
    });
  const against = async (status: number, body: string) => {
    const s = createServer((req, res) => { req.resume(); req.on("end", () => { res.statusCode = status; res.end(body); }); });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    try {
      return await run({ DRIFT_HOOK_PORT: String((s.address() as AddressInfo).port), DRIFT_CARD_ID: "c" });
    } finally {
      s.close();
    }
  };
  it("passes on a yes and a no, without anything Codex does not take", async () => {
    const say = (decision: object) => JSON.stringify({ hookSpecificOutput: { decision } });
    expect(JSON.parse((await against(200, say({ behavior: "allow", updatedInput: { a: 1 } }))).out)).toEqual({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });
    expect(JSON.parse((await against(200, say({ behavior: "deny", message: "no", interrupt: true }))).out).hookSpecificOutput.decision).toEqual({ behavior: "deny", message: "no" });
  });
  it("says nothing otherwise, so that Codex asks by itself", async () => {
    for (const [status, body] of [[200, "{}"], [500, JSON.stringify({ hookSpecificOutput: { decision: { behavior: "allow" } } })], [200, "no json"]] as const) expect(await against(status, body)).toEqual({ out: "", code: 0 });
    expect(await run({})).toEqual({ out: "", code: 0 });
    expect(await run({ DRIFT_HOOK_PORT: "1", DRIFT_CARD_ID: "c" })).toEqual({ out: "", code: 0 });
  });
});

describe("the card in Drift", () => {
  const open = (agent: string) => {
    const data = mkdtempSync(path.join(dir, "state-"));
    const task = { id: "T1", rootId: "T1", role: "lead", agent, status: "paused", cwd: dir, sessions: [{ cardId: "card", agent, sessionId: "s", startedAt: 1 }], events: [], outbox: [], questions: [], qa: [] };
    mkdirSync(path.join(data, "tasks"));
    writeFileSync(path.join(data, "tasks", "state.json"), JSON.stringify({ seq: 1, tasks: [task] }));
    return createTaskService({ dataDir: () => data, agentInstalled: () => false, hosts: () => [], shellEnv: () => ({}), send: () => true, notify: () => {}, cardState: () => {}, team: { noteTasks: () => {} } } as unknown as Parameters<typeof createTaskService>[0]);
  };
  const raw = { tool_name: "Bash", tool_input: { command: "touch /tmp/x", description: "why", sandbox_permissions: "require_escalated" } };
  it("shows what would run and that it leaves the sandbox, and never offers more than this once", async () => {
    const s = open("codex");
    try {
      const reply = s.askPermission("card", raw);
      const [d] = s.client.state().decisions;
      expect(d).toMatchObject({ kind: "approval", text: "why", tool: { name: "Bash", detail: "touch /tmp/x", risks: ["sandbox"] } });
      expect(d!.options.map((o) => o.id)).toEqual(["allow", "deny"]);
      // Codex shows no prompt meanwhile, and calls itself at work: neither answers it.
      s.typed("card", "y\r");
      s.signal("card", { type: "working" });
      expect(s.client.state().decisions).toHaveLength(1);
      s.client.decide(d!.id, { option: "allow" });
      expect(await reply).toEqual({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } });
    } finally {
      s.dispose();
    }
  });
  it("is gone without an answer when the turn is", async () => {
    const s = open("codex");
    try {
      const reply = s.askPermission("card", raw);
      s.signal("card", { type: "idle" });
      expect(await reply).toBeNull();
      expect(s.client.state().decisions).toHaveLength(0);
    } finally {
      s.dispose();
    }
  });
});
