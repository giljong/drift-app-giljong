/** An ACP agent as the session of a task: where it runs, what it may do, and what it tells. */
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { LocalPtyBackend } from "@drift/host-local";
import { approvalRisks, type Approval } from "../../src/shared/decisions";
import { oneLine, type PlanItem, type Step } from "../../src/shared/activity";
import { maskSecrets } from "../../src/shared/task-handoff";
import type { AgentProfile, TaskPermission } from "../../src/shared/task-core";
import { createAcpBackend, type AcpEvents, type AcpPermission, type AcpTool } from "./acp";
import type { ApprovalAnswer, LaunchSpec, SessionSignal } from "./engine";
import { TASK_MCP } from "./launch";
import { commandOf, dockerArgs, dockerHost, gitDirOf, localProgram, removeContainer, seenFromBox, sshProgram } from "./place";
import { rec } from "./steps";
import { toolCall } from "./tool-call";
import type { SavedSession } from "@drift/core";

/** Variables that name folders of this computer. */
const HERE_ONLY = /^DRIFT_TASK_(DIR|DATA|URL)$/;

/**
 * OpenCode asks for nothing unless it is told to. The other agents bring their own rules and Drift
 * answers their questions; none of them is told to skip one.
 */
export function openCodeConfig(spec: Pick<LaunchSpec, "permission" | "readOnlyDir" | "addDirs" | "readDirs">, own: string | undefined): string {
  let base: Record<string, unknown> = {};
  try {
    base = rec(JSON.parse(own ?? "{}"));
  } catch {
    /* the user's own value is not readable; OpenCode would refuse it too */
  }
  const rules: Record<string, unknown> = {};
  if (spec.permission === "ask") Object.assign(rules, { edit: "ask", bash: "ask", webfetch: "ask" });
  if (spec.permission === "edits" || spec.permission === "auto") Object.assign(rules, { edit: "allow", bash: "ask" });
  if (spec.readOnlyDir) rules.edit = "deny";
  const dirs = [...spec.addDirs, ...spec.readDirs];
  if (dirs.length) rules.external_directory = { "*": "ask", ...Object.fromEntries(dirs.map((d) => [`${d}/**`, "allow"])) };
  const had = base.permission;
  const permission = typeof had === "string" ? { "*": had, ...rules } : { ...rec(had), ...rules };
  return JSON.stringify({ ...base, ...(Object.keys(permission).length ? { permission } : {}) });
}

const inside = (dir: string, file: string): boolean => {
  const r = path.relative(dir, path.resolve(dir, file));
  return r !== "" && !r.startsWith("..") && !path.isAbsolute(r);
};

/** What Drift may answer for the user: its own bookkeeping, and edits in the task's folder when they allowed those. */
export function answersItself(tool: Pick<AcpTool, "kind" | "title" | "paths">, permission: TaskPermission, cwd: string): boolean {
  if (tool.kind === "edit") return permission === "edits" && tool.paths.length > 0 && tool.paths.every((p) => inside(cwd, p));
  return !/^(execute|delete|move|fetch|switch_mode)$/.test(tool.kind) && new RegExp(`^(mcp__)?${TASK_MCP}[_:./ -]+[a-z_]+$`).test(tool.title.trim());
}

/** A call in the words a permission card uses. */
export function describeCall(tool: AcpTool, cwd: string): Pick<Approval, "tool" | "detail" | "risks"> {
  const i = rec(tool.input);
  const input: Record<string, unknown> = { ...i };
  const first = tool.diffs?.[0];
  if (tool.kind === "edit" || first) {
    const file = first?.path || tool.paths[0] || "";
    delete input.command;
    // The whole text is in the difference already.
    if (first) delete input.content;
    Object.assign(input, { file_path: file }, first ? { old_string: first.before, new_string: first.after } : { old_string: i.oldString ?? i.old_string, new_string: i.newString ?? i.new_string });
  }
  const name = { edit: "Edit", execute: "Bash", read: "Read", search: "Search", fetch: "WebFetch", delete: "Delete", move: "Move" }[tool.kind] ?? tool.title;
  const known = ["command", "file_path", "url", "query", "path"].some((k) => typeof input[k] === "string" && input[k]);
  const call = toolCall({ tool_name: name, tool_input: known ? input : { command: [tool.title, ...tool.paths].join(" ") } }, cwd);
  return { tool: name, detail: call.detail, risks: approvalRisks(name, call.target) };
}

/** A call as a line of what the AI did. */
export function stepOf(tool: AcpTool): Step & { id: string } {
  const i = rec(tool.input);
  const cmd = Array.isArray(i.command) ? i.command.join(" ") : i.command;
  const what = tool.kind === "execute" && typeof cmd === "string" ? cmd : tool.paths[0] || (typeof i.url === "string" ? i.url : "") || (typeof i.pattern === "string" ? i.pattern : "") || tool.title;
  const change = (tool.diffs ?? []).flatMap((d) => [...lines("-", d.before), ...lines("+", d.after)]);
  // toolGroup() knows the verbs of the CLIs; ACP's own kinds are named after them.
  const name = { execute: "exec", search: "search", fetch: "web_fetch", edit: "edit", delete: "delete", move: "move", read: "read" }[tool.kind] ?? tool.title;
  const out = change.length ? change.slice(0, 60).join("\n") : (tool.output ?? "").slice(-1600);
  return {
    id: tool.id,
    kind: "tool",
    tool: name,
    text: maskSecrets(what).slice(0, 4000),
    state: tool.status === "completed" ? "ok" : tool.status === "failed" ? "fail" : "run",
    ...(out && (change.length || tool.kind === "execute" || tool.status === "failed") ? { out: maskSecrets(out) } : {}),
    ...(typeof i.description === "string" && i.description ? { note: oneLine(i.description).slice(0, 300) } : {}),
  };
}
const lines = (mark: string, s: string): string[] => (s ? s.replace(/\n$/, "").split("\n").map((l) => `${mark}${l}`) : []);

/** Only this one time: a standing permission is given in the agent's own terminal, not from a card. */
export function pickOption(p: AcpPermission, answer: ApprovalAnswer): { optionId: string } | { cancelled: true } | null {
  if (answer.stop) return { cancelled: true };
  const want = answer.allow ? "allow_once" : "reject_once";
  const hit = p.options.find((o) => o.kind === want);
  if (hit) return { optionId: hit.id };
  return answer.allow ? null : { cancelled: true };
}

/** Started under another name (a wrapper, a script) it is OpenCode all the same: without its rules it would not ask. */
export const isOpenCode = (p: Pick<AgentProfile, "agent" | "command">): boolean => p.agent === "opencode" || /^opencode\b/.test(commandOf(p)[0]?.split(/[\\/]/).at(-1) ?? "");

export type AcpDeps = {
  env: () => Record<string, string>;
  /** Path the user gave for a known tool. */
  ownPath: () => string | null;
  host: (id: string) => SavedSession | undefined;
  find: (bin: string, env: Record<string, string>) => string | null;
  /** A folder for what an agent in a container keeps. */
  homeOf: (profileId: string) => string;
  locale: () => "ko" | "en";
  signal: (cardId: string, s: SessionSignal) => void;
  ask: (cardId: string, a: Pick<Approval, "tool" | "detail" | "risks">) => Promise<ApprovalAnswer | null>;
  /** Words that go with a no. */
  tell: (taskId: string, text: string) => void;
  step: (taskId: string, s: Step & { id?: string }) => void;
  plan: (taskId: string, plan: PlanItem[]) => void;
  cost: (cardId: string, usd: number) => void;
};

type Program = { file: string; args: string[]; spawnCwd: string; env: Record<string, string> };
type Ready = Program & { host: string; port: number; after?: () => void };

/** The process to start for a profile. `vars` go to the agent, wherever it runs. */
export async function programFor(deps: AcpDeps, p: AgentProfile, o: { name: string; cwd: string; placeCwd?: string; port: number; vars: Record<string, string>; readOnly?: boolean; write?: string[]; read?: string[] }): Promise<Ready | { error: "no_cli" | "no_host" | "no_docker" }> {
  const env = deps.env();
  const command = commandOf(p);
  if (!command.length) return { error: "no_cli" };
  const rt = p.runtime;
  if (rt.kind === "ssh") {
    const s = deps.host(rt.hostId);
    if (!s) return { error: "no_host" };
    const remotePort = 20_000 + Math.floor(Math.random() * 40_000);
    const vars = Object.fromEntries(Object.entries(o.vars).filter(([k]) => !HERE_ONLY.test(k)));
    return { ...sshProgram(s, { cwd: o.placeCwd ?? ".", command, vars, port: o.port, remotePort }, env), host: "127.0.0.1", port: remotePort };
  }
  if (rt.kind === "docker") {
    const docker = deps.find("docker", env);
    if (!docker) return { error: "no_docker" };
    const home = deps.homeOf(p.id);
    mkdirSync(home, { recursive: true });
    const git = o.cwd ? await gitDirOf(o.cwd) : null;
    const name = `drift-${o.name.replace(/[^\w.-]/g, "-")}`;
    const args = dockerArgs({ image: rt.image, command, name, cwd: o.cwd, readOnly: o.readOnly, write: [...(git ? [git] : []), ...(o.write ?? [])], read: o.read ?? [], home, vars: { ...o.vars, ...(o.vars.DRIFT_TASK_URL ? { DRIFT_TASK_URL: seenFromBox(o.vars.DRIFT_TASK_URL) } : {}) } });
    return { file: docker, args, spawnCwd: o.cwd, env, host: dockerHost(), port: o.port, after: () => removeContainer(docker, name) };
  }
  const here = localProgram(p, deps.ownPath(), o.cwd, { ...env, ...o.vars });
  return here ? { ...here, host: "127.0.0.1", port: o.port } : { error: "no_cli" };
}

export async function openAcpSession(deps: AcpDeps, cardId: string, spec: LaunchSpec, port: number): Promise<{ ok: true; backend: LocalPtyBackend } | { ok: false; error: string }> {
  const vars = { ...spec.env };
  if (isOpenCode(spec.profile)) {
    vars.OPENCODE_CONFIG_CONTENT = openCodeConfig(spec, vars.OPENCODE_CONFIG_CONTENT ?? (spec.profile.runtime.kind === "local" ? deps.env().OPENCODE_CONFIG_CONTENT : undefined));
  }
  const readOnly = Boolean(spec.readOnlyDir);
  const dataDirs = [spec.env.DRIFT_TASK_DIR, spec.env.DRIFT_TASK_DATA].filter((d): d is string => Boolean(d));
  const run = await programFor(deps, spec.profile, { name: cardId, cwd: spec.cwd, placeCwd: spec.placeCwd, port, vars, readOnly, write: [...new Set([...spec.addDirs, ...dataDirs])], read: spec.readDirs });
  if ("error" in run) return { ok: false, error: run.error };
  const cwd = spec.placeCwd ?? spec.cwd;
  const events: AcpEvents = {
    // A request Drift answers itself is no reason to call the user: ask() says so for the others.
    onState: (s) => { if (s !== "attention") deps.signal(cardId, { type: s }); },
    onSession: (id) => deps.signal(cardId, { type: "session-id", id }),
    onTool: (tool) => {
      if (!answersItself(tool, "cli", cwd)) deps.step(spec.taskId, stepOf(tool));
    },
    onText: (text) => deps.step(spec.taskId, { kind: "ai", text: maskSecrets(text.trim()).slice(0, 6000) }),
    onPlan: (list) => deps.plan(spec.taskId, list.map((e) => ({ text: e.text.slice(0, 300), state: e.status === "completed" ? "done" : e.status === "in_progress" ? "doing" : "todo" }))),
    onPermission: async (p) => {
      // Nothing in it can be allowed (a reviewer that wants to write): no reason to ask the user.
      if (!p.options.some((o) => /^allow/.test(o.kind))) return pickOption(p, { allow: false });
      if (answersItself(p.tool, spec.permission, cwd)) return pickOption(p, { allow: true });
      const answer = await deps.ask(cardId, describeCall(p.tool, cwd));
      if (!answer) return null;
      if (!answer.allow && answer.message) deps.tell(spec.taskId, answer.message);
      const choice = pickOption(p, answer);
      // It offers no "only this once": the question stays open in the terminal, and the task says so.
      if (!choice) deps.signal(cardId, { type: "attention", text: "prompt" });
      return choice;
    },
    onUsage: (u) => {
      if (u.costUsd) deps.cost(cardId, u.costUsd);
    },
    onError: (e) => deps.signal(cardId, { type: "error", error: { kind: e.kind === "auth" ? "account" : e.kind === "limit" ? "limit" : "transient", text: e.text.slice(0, 300) } }),
  };
  const backend = createAcpBackend(
    {
      ...run,
      sessionCwd: cwd,
      label: spec.profile.label,
      mcp: { name: TASK_MCP, url: `http://${run.host}:${run.port}/task/${spec.token}` },
      sessionId: spec.sessionId || undefined,
      prompt: spec.prompt || undefined,
      model: spec.profile.model,
      readOnly,
      locale: deps.locale(),
    },
    events
  );
  if (!run.after) return { ok: true, backend };
  const { after } = run;
  return { ok: true, backend: { ...backend, dispose: () => { const done = backend.dispose(); after(); return done; } } };
}
