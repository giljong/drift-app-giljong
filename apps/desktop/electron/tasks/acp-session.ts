/** An ACP agent as the session of a task: where it runs, what it may do, and what it tells. */
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { LocalPtyBackend } from "@drift/host-local";
import { approvalRisks, type Approval } from "../../src/shared/decisions";
import { oneLine, type PlanItem, type Step } from "../../src/shared/activity";
import { KnownSecrets, maskCommand } from "../../src/shared/secrets";
import { maskSecrets } from "../../src/shared/task-handoff";
import type { AgentProfile, TaskPermission } from "../../src/shared/task-core";
import { createAcpBackend, type AcpEvents, type AcpPermission, type AcpTool } from "./acp";
import type { ApprovalAnswer, LaunchSpec, SessionSignal } from "./engine";
import { TASK_MCP } from "./launch";
import { commandOf, dockerArgs, dockerHost, gitDirOf, localProgram, removeContainer, seenFromBox, sshProgram } from "./place";
import { cleanOutput } from "./env-runner";
import { leadsTo } from "./real-path";
import { rec } from "./steps";
import { toolCall, type ToolCallRef } from "./tool-call";
import { REVIEW_TOOL_NAMES, TOOL_NAMES } from "./tools";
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
  // A reviewer changes nothing; a command could, so the user sees each one, whatever the mode.
  if (spec.readOnlyDir) Object.assign(rules, { edit: "deny", bash: "ask" });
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

function reallyInside(dir: string, file: string): boolean {
  try {
    const to = leadsTo(file, dir);
    return Boolean(to) && inside(dir, file) && inside(leadsTo(dir), to);
  } catch {
    // Not readable (a file where a folder should be, no permission): nobody can say where it leads.
    return false;
  }
}

/**
 * What Drift may answer for the user: its own bookkeeping, and edits in the task's folder when they
 * allowed those. `far`: the folder is on another computer, where links cannot be looked at.
 */
export function answersItself(tool: Pick<AcpTool, "kind" | "title" | "paths" | "diffs">, permission: TaskPermission, cwd: string, far = false, tools: ReadonlySet<string> = TOOL_NAMES): boolean {
  if (tool.kind === "edit") {
    const files = [...tool.paths, ...(tool.diffs ?? []).map((d) => d.path)];
    return permission === "edits" && !far && files.length > 0 && files.every((p) => reallyInside(cwd, p));
  }
  if (tool.diffs?.length || /^(execute|delete|move|fetch|switch_mode)$/.test(tool.kind)) return false;
  // Each of them is checked again where it runs.
  return tools.has(new RegExp(`^(?:mcp__)?${TASK_MCP}[_:./ -]+([a-z_]+)$`).exec(tool.title.trim())?.[1] ?? "");
}

/** Words of a command as one line that shows where each begins and ends. */
const commandLine = (v: unknown): string => (Array.isArray(v) ? v.map(String).map((w) => (/^[\w@%+=:,./-]+$/.test(w) ? w : JSON.stringify(w))).join(" ") : typeof v === "string" ? v : "");

/** A call in the words a permission card uses. */
export function describeCall(tool: AcpTool, cwd: string): Pick<Approval, "tool" | "detail" | "risks"> {
  const i = rec(tool.input);
  const input: Record<string, unknown> = { ...i };
  const args = Array.isArray(i.args) ? commandLine(i.args) : "";
  const line = [commandLine(i.command), args].filter(Boolean).join(" ");
  if (line) input.command = line;
  // Said only in what it passes on: which text goes, and which comes.
  const [before, after] = [i.oldString ?? i.old_string, i.newString ?? i.new_string ?? i.patchText ?? i.patch ?? i.content];
  const own = tool.kind === "edit" && !tool.diffs?.length && tool.paths.length > 1 && (typeof before === "string" || typeof after === "string") ? [{ path: tool.paths[0]!, before: typeof before === "string" ? before : "", after: typeof after === "string" ? after : "" }] : [];
  const diffs = tool.diffs?.length ? tool.diffs : own;
  const runs = tool.kind === "execute" ? line : "";
  // Allowed as one, so all of it is shown: every file, and a command next to them.
  const others = /^(edit|delete|move|read)$/.test(tool.kind) || (diffs.length && runs) ? tool.paths.filter((p) => !diffs.some((d) => d.path === p)) : [];
  if (diffs.length + others.length + (runs ? 1 : 0) > 1) {
    const name = { delete: "Delete", move: "Move", read: "Read" }[tool.kind] ?? "Edit";
    const command = runs ? toolCall({ tool_name: "Bash", tool_input: { command: runs } }, cwd) : null;
    const all = diffs.map((d) => toolCall({ tool_name: "Edit", tool_input: { file_path: d.path, old_string: d.before, new_string: d.after } }, cwd));
    const more = others.map((p) => toolCall({ tool_name: name, tool_input: { file_path: p } }, cwd).target);
    const room = Math.floor(4000 / Math.max(1, Math.min(all.length, 20)));
    const shown = all.slice(0, 20).map((c) => (c.detail.length > room ? `${c.detail.slice(0, room)}\n… (+${c.detail.length - room})` : c.detail));
    const files = all.length + more.length;
    return {
      tool: command ? "Bash" : name,
      detail: [...(command ? [command.detail] : []), ...(files > 1 ? [`${files} files`] : []), ...shown, [...all.slice(20).map((c) => c.target), ...more].join("\n")].filter(Boolean).join("\n\n"),
      risks: [...new Set([...(command ? approvalRisks("Bash", command.target) : []), ...all.flatMap((c) => approvalRisks("Edit", c.target)), ...more.flatMap((p) => approvalRisks(name, p))])],
    };
  }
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
export function stepOf(tool: AcpTool, known = new KnownSecrets()): Step & { id: string } {
  const i = rec(tool.input);
  const cmd = commandLine(i.command);
  const what = tool.kind === "execute" && cmd ? cmd : tool.paths[0] || (typeof i.url === "string" ? i.url : "") || (typeof i.pattern === "string" ? i.pattern : "") || tool.title;
  if (tool.kind === "execute") known.learn(what);
  const change = (tool.diffs ?? []).flatMap((d) => [...lines("-", d.before), ...lines("+", d.after)]);
  // toolGroup() knows the verbs of the CLIs; ACP's own kinds are named after them.
  const name = { execute: "exec", search: "search", fetch: "web_fetch", edit: "edit", delete: "delete", move: "move", read: "read" }[tool.kind] ?? tool.title;
  // Masked before it is cut: half a secret is not recognised.
  const out = change.length ? cleanOutput(change.slice(0, 60).join("\n")) : cleanOutput(known.hide(tool.output ?? "")).slice(-1600);
  return {
    id: tool.id,
    kind: "tool",
    tool: name,
    // A command is read as one, before it is cut; the rules for output would take the rest of its line, too.
    text: (tool.kind === "execute" ? maskCommand(known.hide(what)) : cleanOutput(what)).slice(0, 4000),
    state: tool.status === "completed" ? "ok" : tool.status === "failed" ? "fail" : "run",
    ...(out && (change.length || tool.kind === "execute" || tool.status === "failed") ? { out } : {}),
    ...(typeof i.description === "string" && i.description ? { note: maskSecrets(oneLine(i.description)).slice(0, 300) } : {}),
  };
}
// Hidden before the signs are put in front: a file may hold signs of its own.
const lines = (mark: string, s: string): string[] => (s ? maskSecrets(s).replace(/\n$/, "").split("\n").map((l) => `${mark}${l}`) : []);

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
  checkGit?: (cardId: string, tool: string, input: unknown) => string | undefined;
  env: () => Record<string, string>;
  /** Path the user gave for a known tool. */
  ownPath: () => string | null;
  host: (id: string) => SavedSession | undefined;
  find: (bin: string, env: Record<string, string>) => string | null;
  /** A folder for what an agent in a container keeps. */
  homeOf: (profileId: string) => string;
  locale: () => "ko" | "en";
  signal: (cardId: string, s: SessionSignal) => void;
  /** The task still wants it to begin; and it is still the one that works on the task. */
  wanted?: () => boolean;
  current?: () => boolean;
  ask: (cardId: string, a: Pick<Approval, "tool" | "detail" | "risks">, call: ToolCallRef) => Promise<ApprovalAnswer | null>;
  /** Answered in the session's own terminal, or taken back by the agent. */
  answered: (cardId: string, call: ToolCallRef) => void;
  /** Words that go with a no. */
  tell: (taskId: string, text: string) => void;
  step: (taskId: string, s: Step & { id?: string }) => void;
  plan: (taskId: string, plan: PlanItem[]) => void;
  cost: (cardId: string, usd: number) => void;
};

type Program = { file: string; args: string[]; spawnCwd: string; env: Record<string, string> };
type Ready = Program & { host: string; port: number; after?: () => boolean };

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
    // Never the name of another container: this one is removed by it.
    const name = `drift-${o.name.replace(/[^\w.-]/g, "-")}-${randomBytes(4).toString("hex")}`;
    // Docker writes the container's id there once it has made it.
    // Beside its home, not in it: what runs in there must not be able to name another one.
    const made = path.join(`${home}.run`, `${name}.cid`);
    mkdirSync(`${home}.run`, { recursive: true });
    const args = dockerArgs({ image: rt.image, command, name, cidfile: made, cwd: o.cwd, readOnly: o.readOnly, write: [...(git && !o.readOnly ? [git] : []), ...(o.write ?? [])], read: [...(git && o.readOnly ? [git] : []), ...(o.read ?? [])], home, vars: { ...o.vars, ...(o.vars.DRIFT_TASK_URL ? { DRIFT_TASK_URL: seenFromBox(o.vars.DRIFT_TASK_URL) } : {}) } });
    return { file: docker, args, spawnCwd: o.cwd, env, host: dockerHost(), port: o.port, after: () => removeContainer(docker, made) };
  }
  const here = localProgram(p, deps.ownPath(), o.cwd, { ...env, ...o.vars });
  return here ? { ...here, host: "127.0.0.1", port: o.port } : { error: "no_cli" };
}

const sessions = new Map<string, ReturnType<typeof createAcpBackend>>();
/** The messages a session was given and has not asked its agent yet. null: there is no session (yet). */
export const unsentOf = (cardId: string): string[] | null => sessions.get(cardId)?.unsent() ?? null;
/** The messages in what was just typed into its line. */
export const nameTyped = (cardId: string, ids: string[]): void => sessions.get(cardId)?.name(ids);
export const isTyping = (cardId: string): boolean => sessions.get(cardId)?.typing() ?? false;
export const hasDraft = (cardId: string): boolean => sessions.get(cardId)?.draft() ?? false;
export const enterTyped = (cardId: string): void => sessions.get(cardId)?.enter();

export async function openAcpSession(all: AcpDeps, cardId: string, spec: LaunchSpec, port: number): Promise<{ ok: true; backend: LocalPtyBackend } | { ok: false; error: string }> {
  // One that was replaced has nothing to say about the card any more.
  const deps: AcpDeps = { ...all, signal: (id, s) => { if (all.current?.() ?? true) all.signal(id, s); } };
  const vars = { ...spec.env };
  if (isOpenCode(spec.profile)) {
    vars.OPENCODE_CONFIG_CONTENT = openCodeConfig(spec, vars.OPENCODE_CONFIG_CONTENT ?? (spec.profile.runtime.kind === "local" ? deps.env().OPENCODE_CONFIG_CONTENT : undefined));
  }
  const readOnly = Boolean(spec.readOnlyDir);
  const dataDirs = [spec.env.DRIFT_TASK_DIR, spec.env.DRIFT_TASK_DATA].filter((d): d is string => Boolean(d));
  const run = await programFor(deps, spec.profile, { name: cardId, cwd: spec.cwd, placeCwd: spec.placeCwd, port, vars, readOnly, write: [...new Set([...spec.addDirs, ...dataDirs])], read: spec.readDirs });
  if ("error" in run) return { ok: false, error: run.error };
  const cwd = spec.placeCwd ?? spec.cwd;
  const known = new KnownSecrets();
  const events: AcpEvents = {
    // A request Drift answers itself is no reason to call the user: ask() says so for the others.
    onState: (s) => { if (s !== "attention") deps.signal(cardId, { type: s }); },
    onSession: (id, anew) => deps.signal(cardId, { type: "session-id", id, ...(anew ? { anew } : {}) }),
    onTool: (tool) => {
      if (!answersItself(tool, "cli", cwd)) deps.step(spec.taskId, stepOf(tool, known));
    },
    onText: (text) => deps.step(spec.taskId, { kind: "ai", text: maskSecrets(known.hide(text.trim())).slice(0, 6000) }),
    onPlan: (list) => deps.plan(spec.taskId, list.map((e) => ({ text: maskSecrets(e.text).slice(0, 300), state: e.status === "completed" ? "done" : e.status === "in_progress" ? "doing" : "todo" }))),
    onPermission: async (p) => {
      if (deps.checkGit?.(cardId, p.tool.title, p.tool.input) ||
          deps.checkGit?.(cardId, "shell", p.tool.title)) return pickOption(p, { allow: false }) ?? { cancelled: true };
      // Nothing in it can be allowed (a reviewer that wants to write): no reason to ask the user.
      if (!p.options.some((o) => /^allow/.test(o.kind))) return pickOption(p, { allow: false });
      const far = spec.profile.runtime.kind === "ssh";
      const card = describeCall(p.tool, cwd);
      const answer = answersItself(p.tool, spec.permission, cwd, far, readOnly ? REVIEW_TOOL_NAMES : TOOL_NAMES) ? { allow: true } : await deps.ask(cardId, card, { tool: card.tool, id: p.tool.id, input: {} });
      if (!answer) return null;
      if (!answer.allow && answer.message) deps.tell(spec.taskId, answer.message);
      const choice = pickOption(p, answer);
      // It offers no "only this once": the question stays open in the terminal, and the task says so.
      if (!choice) deps.signal(cardId, { type: "attention", text: "prompt" });
      return choice;
    },
    onAnswered: (p) => deps.answered(cardId, { tool: describeCall(p.tool, cwd).tool, id: p.tool.id, input: {} }),
    onUsage: (u) => {
      if (u.costUsd) deps.cost(cardId, u.costUsd);
    },
    onError: (e) => deps.signal(cardId, { type: "error", error: { kind: e.kind === "auth" ? "account" : e.kind === "limit" ? "limit" : "transient", text: maskSecrets(e.text).slice(0, 300) } }),
  };
  const backend = createAcpBackend(
    {
      ...run,
      sessionCwd: cwd,
      label: spec.profile.label,
      mcp: { name: TASK_MCP, url: `http://${run.host}:${run.port}/task/${spec.token}` },
      sessionId: spec.sessionId || undefined,
      prompt: spec.prompt || undefined,
      freshPrompt: spec.freshPrompt,
      ids: spec.ids,
      model: spec.profile.model,
      strictModel: Boolean(spec.profile.connection),
      readOnly,
      wanted: deps.wanted,
      locale: deps.locale(),
    },
    events
  );
  sessions.set(cardId, backend);
  const over = (): void => { if (sessions.get(cardId) === backend) sessions.delete(cardId); };
  backend.onExit(over);
  const { after } = run;
  return { ok: true, backend: { ...backend, dispose: () => { over(); const done = backend.dispose(); if (after && !after()) void Promise.resolve(done).then(after); return done; } } };
}
