/** Turns the records Claude Code and Codex keep of a session into steps, a few lines at a time. */
import type { PlanItem, Step } from "../../src/shared/activity";
import { KnownSecrets, maskCommand, maskData } from "../../src/shared/secrets";
import { maskSecrets } from "../../src/shared/task-handoff";

export type Row = Record<string, unknown>;
export const rec = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
export const str = (v: unknown): string => (typeof v === "string" ? v : "");
const arr = (v: unknown): Row[] => (Array.isArray(v) ? v.map(rec) : []);

const MAX_TEXT = 6000;
/** An answer is read and copied whole. */
const MAX_ANSWER = 60_000;
const MAX_OUT = 1600;
/** What is left out is said. */
const cap = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);
/** Errors and summaries stand at the end of an output. */
const tail = (s: string): string => (s.length > MAX_OUT ? `…${s.slice(-MAX_OUT)}` : s);
/** Commands are kept as they were written; whoever shows one line makes it one. */
const MAX_CALL = 4000;
const whole = (s: string): string => cap(s.trim(), MAX_CALL);
const words = (content: unknown, type = "text"): string => (typeof content === "string" ? content : arr(content).filter((c) => c.type === type).map((c) => str(c.text)).join("\n"));
const timeOf = (o: Row): number | undefined => { const at = Date.parse(str(o.timestamp)); return Number.isNaN(at) ? undefined : at; };
// Hidden before the signs are put in front: a file may hold signs of its own.
const signed = (mark: string, v: unknown): string[] => (str(v) ? maskSecrets(str(v)).replace(/\n$/, "").split("\n").map((l) => `${mark}${l}`) : []);

/** Drift records what goes through its own tools itself; only the page a reviewer looks at is news. */
const ownTool = (name: string): boolean => /^mcp__drift/.test(name) && !/__web_/.test(name);

export type StepReader = {
  push: (rows: Row[]) => void;
  steps: () => Step[];
  plan: () => PlanItem[];
};

const PLAN_STATE = (s: unknown): PlanItem["state"] => (s === "completed" || s === "done" ? "done" : s === "in_progress" ? "doing" : "todo");

export function createStepReader(codex: boolean, max = 400): StepReader {
  let list: Step[] = [];
  /** What a command was given may come back in its output, or in what the AI says of it. */
  const secrets = new KnownSecrets();
  const clean = (s: string): string => maskSecrets(secrets.hide(s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\s+$/, "")));
  /** Before it is cut: half a command is read as another one. */
  const run = (s: string): string => { secrets.learn(s); return whole(maskCommand(s)); };
  let plan: Array<PlanItem & { id?: string }> = [];
  const open = new Map<string, Step>();
  /** Claude's task list: the call that made an entry, until its number is known. */
  const making = new Map<string, PlanItem & { id?: string }>();
  /** This Codex writes finished items; the raw calls next to them would say the same twice. */
  let items = false;

  const add = (s: Step, id?: string): void => {
    const x: Step = { ...s, text: cap(clean(s.text), s.kind === "ai" ? MAX_ANSWER : MAX_TEXT), ...(s.out ? { out: tail(clean(s.out)) } : {}), ...(s.note ? { note: clean(s.note).slice(0, 300) } : {}) };
    list.push(x);
    if (id) open.set(id, x);
    if (list.length > max * 1.5) list = list.slice(-max);
  };
  const end = (id: string, at: number | undefined, ok: boolean, out: string): void => {
    const s = open.get(id);
    if (!s) return;
    open.delete(id);
    s.state = ok ? "ok" : "fail";
    if (at && s.at) s.ms = Math.max(0, at - s.at);
    // What was read is in the file; what a command said or why a call failed is only here.
    if (out && !s.out && (!ok || /^(Bash|exec|shell)/i.test(s.tool ?? ""))) s.out = tail(clean(out));
  };

  function claudeCall(name: string, i: Row, id: string, at: number | undefined): void {
    if (name === "TodoWrite") {
      plan = arr(i.todos).map((x) => ({ text: clean(str(x.content)).slice(0, 300), state: PLAN_STATE(x.status) })).filter((x) => x.text);
      return;
    }
    if (name === "TaskCreate") {
      const item: PlanItem & { id?: string } = { text: clean(str(i.subject) || str(i.description)).slice(0, 300), state: "todo" };
      // A new list after everything is done is a new piece of work.
      if (plan.length && plan.every((x) => x.state === "done")) plan = [];
      plan.push(item);
      making.set(id, item);
      return;
    }
    if (name === "TaskUpdate") {
      const item = plan.find((x) => x.id === String(i.taskId ?? ""));
      if (item && i.status === "deleted") plan = plan.filter((x) => x !== item);
      else if (item) {
        if (i.status) item.state = PLAN_STATE(i.status);
        if (str(i.subject)) item.text = clean(str(i.subject)).slice(0, 300);
      }
      return;
    }
    if (/^(TaskList|TaskGet|ToolSearch)$/.test(name) || ownTool(name)) return;
    const what = ["file_path", "notebook_path", "command", "pattern", "url", "query", "description", "skill"].map((k) => str(i[k])).find(Boolean) ?? "";
    const edits = Array.isArray(i.edits) ? arr(i.edits) : [i];
    const change = str(i.command) ? [] : [...edits.flatMap((e) => [...signed("-", e.old_string), ...signed("+", e.new_string)]), ...signed("+", i.content), ...signed("+", i.new_source)];
    add({ kind: "tool", tool: name, text: str(i.command) && str(i.command) === what ? run(what) : whole(what), at, state: "run", ...(str(i.command) && str(i.description) ? { note: str(i.description) } : {}), ...(change.length ? { out: [...change.slice(0, 60), ...(change.length > 60 ? ["…"] : [])].join("\n") } : {}) }, id);
  }

  function claude(o: Row): void {
    if (o.isSidechain) return;
    const at = timeOf(o);
    const content = rec(o.message).content;
    if (o.type === "user") {
      for (const c of arr(content)) {
        if (c.type !== "tool_result") continue;
        const id = str(c.tool_use_id);
        const made = making.get(id);
        if (made) {
          making.delete(id);
          made.id = String(rec(rec(o.toolUseResult).task).id ?? /#(\w+)/.exec(words(c.content))?.[1] ?? "");
        }
        end(id, at, c.is_error !== true, words(c.content));
      }
      const text = o.isMeta ? "" : words(content).trim();
      if (text) add({ kind: "user", text, at });
      return;
    }
    if (o.type !== "assistant" || o.isApiErrorMessage) return;
    for (const c of arr(content)) {
      if (c.type === "text" && str(c.text).trim()) add({ kind: "ai", text: str(c.text).trim(), at });
      if (c.type === "tool_use") claudeCall(str(c.name), rec(c.input), str(c.id), at);
    }
  }

  function codexItem(p: Row): void {
    const i = rec(p.item);
    const began = Number(p.started_at_ms);
    const at = began > 0 ? began : undefined;
    const ms = Number(p.completed_at_ms) - began;
    const took = ms >= 0 ? { ms } : {};
    const done = i.status === "failed" || i.status === "declined" || (Number.isFinite(Number(i.exit_code)) && i.exit_code !== null && i.exit_code !== undefined && Number(i.exit_code) !== 0) ? "fail" : "ok";
    // The finished item takes the place of the call that was still open.
    if (/^(CommandExecution|FileChange|McpToolCall|WebSearch)$/.test(str(i.type))) {
      for (const [id, s] of open) {
        open.delete(id);
        list = list.filter((x) => x !== s);
        break;
      }
    }
    switch (i.type) {
      case "UserMessage": return add({ kind: "user", text: arr(i.content).map((c) => str(c.text)).join("\n").trim(), at });
      case "AgentMessage": {
        const text = arr(i.content).map((c) => str(c.text)).join("\n").trim();
        return text ? add({ kind: "ai", text, at }) : undefined;
      }
      case "CommandExecution": {
        const cmd = arr(i.parsed_cmd).map((c) => str(c.cmd)).filter(Boolean).join(" && ") || (Array.isArray(i.command) ? String(i.command.at(-1) ?? "") : str(i.command));
        return add({ kind: "tool", tool: "exec", text: run(cmd), at, state: done, ...took, out: str(i.aggregated_output) });
      }
      case "FileChange": {
        const all = Object.entries(rec(i.changes));
        return add({ kind: "tool", tool: "apply_patch", text: all.map(([f]) => f).join(", "), at, state: done, ...took, out: all.flatMap(([f, c]) => [all.length > 1 ? `@@ ${f}` : "", str(rec(c).unified_diff) || signed(rec(c).type === "delete" ? "-" : "+", rec(c).content).slice(0, 60).join("\n")]).filter(Boolean).join("\n") });
      }
      case "McpToolCall": {
        const name = `mcp__${str(i.server)}__${str(i.tool)}`;
        if (ownTool(name)) return;
        const a = rec(i.arguments);
        return add({ kind: "tool", tool: name, text: whole(str(a.url) || str(a.query) || str(a.path) || (Object.keys(a).length ? JSON.stringify(maskData(a)) : "")), at, state: done, ...took });
      }
      case "WebSearch": return add({ kind: "tool", tool: "web_search", text: whole(str(i.query)), at, state: done, ...took });
    }
  }

  function codexRow(o: Row): void {
    const p = rec(o.payload);
    const at = timeOf(o);
    if (o.type === "event_msg") {
      if (p.type === "item_completed") {
        items = true;
        codexItem(p);
      } else if (p.type === "user_message" && !items && str(p.message).trim()) add({ kind: "user", text: str(p.message).trim(), at });
      return;
    }
    if (o.type !== "response_item") return;
    if (p.type === "message" && p.role === "assistant") {
      const text = arr(p.content).map((c) => str(c.text)).join("\n").trim();
      if (text && !items) add({ kind: "ai", text, at });
      return;
    }
    if (p.type === "function_call_output" || p.type === "custom_tool_call_output") {
      const id = str(p.call_id);
      const s = open.get(id);
      const out = str(p.output) || words(p.output, "input_text");
      const code = /(?:exit(?:ed with)? code:?|"exit_code":)\s*(\d+)/i.exec(out)?.[1];
      end(id, at, !code || code === "0", out);
      // With finished items, the raw call only stood for what was still running.
      if (s && items) list = list.filter((x) => x !== s);
      return;
    }
    if (p.type !== "function_call" && p.type !== "custom_tool_call") return;
    const name = str(p.name);
    const raw = str(p.arguments) || str(p.input);
    if (/^(task_|qa_|web_|memory_|doc_|wait$|write_stdin$)/.test(name) || str(p.namespace).includes("drift")) return;
    let a: Row = {};
    try {
      a = rec(JSON.parse(raw));
    } catch {
      /* a script or a patch */
    }
    if (name === "update_plan") {
      plan = arr(a.plan).map((x) => ({ text: clean(str(x.step)).slice(0, 300), state: PLAN_STATE(x.status) })).filter((x) => x.text);
      return;
    }
    const patched = [...raw.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((m) => m[1]!);
    // Newer versions wrap the command in a script.
    const inner = /\bcmd:\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/.exec(raw)?.[2]?.replace(/\\(.)/g, "$1");
    if (items && !patched.length && !inner) return;
    const what = patched.join(", ") || (Array.isArray(a.command) ? a.command.join(" ") : str(a.command) || str(a.cmd)) || inner || raw;
    add({ kind: "tool", tool: name, text: patched.length ? whole(what) : run(what), at, state: "run" }, str(p.call_id));
  }

  return {
    push(rows) {
      if (codex && !items) items = rows.some((o) => rec(o.payload).type === "item_completed");
      for (const o of rows) (codex ? codexRow : claude)(o);
    },
    steps: () => list,
    plan: () => plan.map(({ text, state }) => ({ text, state })),
  };
}
