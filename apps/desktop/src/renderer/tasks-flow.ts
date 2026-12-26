/**
 * One story out of what is recorded in different places: the AI's words and calls
 * (its CLI's record), and what the engine noted (hand-outs, messages between AIs,
 * decisions, checks). Used by the drawer and, through electron/mobile/view.ts, the phone.
 */
import { oneLine, toolGroup, type ToolGroup, type ActivityLog, type Live, type Step } from "../shared/activity.js";
import { isFinished, isQaRole, type Task } from "../shared/task-core.js";
import { isShort, waitOf, type Wait } from "../shared/task-waits.js";
import { t } from "./i18n.js";
import { eventText, plain } from "./tasks-format.js";

/** `say`: the AI's words. `do`: what it ran, read or changed. `team`: between AIs, checks, decisions, state. */
export type FlowKind = "say" | "do" | "team";
export type FlowItem = {
  key: string;
  at: number;
  kind: FlowKind;
  /** Whose it is, when not of the task itself. */
  who?: string;
  title: string;
  /** Shown after opening the line. */
  body?: string;
  md?: boolean;
  /** The body is changed lines, marked + and -. */
  diff?: boolean;
  state?: Step["state"];
  ms?: number;
  /** How many calls of which kind stand in this line. */
  tools?: Partial<Record<ToolGroup, number>>;
};

/** What tells how AIs work together; of the parts of a task the whole shows only these. */
const TOGETHER = /^(delegated|asked|messaged|reported|decided|proposal|handoff:|qa:|start:|error:|status:(blocked|failed|cancelled)$)/;

const lineOf = (s: string): string => plain(s.split("\n").find((l) => l.trim())?.trim() ?? "").replace(/^[-*] (\[[ x]\] )?/, "");
const cut = (s: string, n = 180): string => (s.length > n ? `${s.slice(0, n)}…` : s);

/** What a call was, in words; the CLI's own name for tools nobody has a word for. */
export function toolText(s: Pick<Step, "tool">): string {
  const g = toolGroup(s.tool);
  return g === "other" ? (s.tool ?? "").replace(/^mcp__(\w+?)__/, "$1 · ") : t(`task.tool.${g}`);
}

/** Paths are read from the folder the task works in. */
export function nearPath(s: string, cwd: string): string {
  if (!cwd) return s;
  const dir = cwd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Only where a path begins: "/x/repo" may also be the end of another one.
  return s.replace(new RegExp(`(^|[\\s;&|(])cd ${dir}(?: && |; )`), "$1").replace(new RegExp(`(^|[\\s"'\`=:,;&|()<>\\[\\]{}])${dir}[\\\\/]`, "g"), "$1");
}

export function stepItems(steps: readonly Step[], cwd: string): FlowItem[] {
  const out: FlowItem[] = [];
  let looks: Step[] = [];
  /** Looking around comes in long rows that say little one by one. */
  const flush = (): void => {
    if (!looks.length) return;
    const names = looks.map((s) => oneLine(nearPath(s.text, cwd)));
    const first = looks[0]!;
    out.push({
      key: `r${first.at}:${first.text}`, at: looks.at(-1)!.at ?? 0, kind: "do", state: looks.at(-1)!.state, tools: looks.reduce<Partial<Record<ToolGroup, number>>>((n, k) => ({ ...n, [toolGroup(k.tool)]: (n[toolGroup(k.tool)] ?? 0) + 1 }), {}),
      title: looks.length === 1 ? `${toolText(first)}: ${cut(names[0]!)}` : t("task.flow.looks", { n: String(looks.length) }),
      ...(looks.length > 1 ? { body: looks.map((s, i) => `${toolText(s)}: ${names[i]}`).join("\n") } : {}),
    });
    looks = [];
  };
  steps.forEach((s, i) => {
    const at = s.at ?? 0;
    const g = toolGroup(s.tool);
    if (s.kind === "tool" && (g === "read" || g === "search") && s.state !== "fail") {
      looks.push(s);
      return;
    }
    flush();
    if (s.kind === "user") {
      // Drift's briefs and the CLI's own notes are not something the user typed.
      if (!/^(\[Drift|<|# AGENTS|\[Request interrupted|Caveat:)/.test(s.text)) out.push({ key: `u${at}:${i}`, at, kind: "team", title: `${t("task.flow.typed")}: ${cut(lineOf(s.text))}`, ...(s.text.length > 180 || s.text.includes("\n") ? { body: s.text } : {}) });
      return;
    }
    if (s.kind === "ai") {
      const line = lineOf(s.text);
      out.push({ key: `a${at}:${line.slice(0, 40)}`, at, kind: "say", title: cut(line, 240), ...((s.text.trim() !== line && s.text.length > line.length) || line.length > 240 ? { body: s.text, md: true } : {}) });
      return;
    }
    const what = nearPath(s.text, cwd);
    const title = s.note ? oneLine(s.note) : `${toolText(s)}: ${oneLine(what) || (s.tool ?? "")}`;
    // What the line leaves out is there after opening it.
    const body = [s.note || title.length > 180 || oneLine(what) !== what ? what : "", s.out ?? ""].filter(Boolean).join("\n\n");
    out.push({ key: `t${at}:${s.text.slice(0, 60)}`, at, kind: "do", title: cut(title), state: s.state, tools: { [g]: 1 }, ...(s.ms !== undefined ? { ms: s.ms } : {}), ...(body ? { body } : {}), ...(body && g === "edit" ? { diff: true } : {}) });
  });
  flush();
  return out;
}

/** Who works for a task while its own session rests: a reviewer, or an AI it gave a part to. */
export function helpersOf<T extends Task>(x: T, family: readonly T[]): T[] {
  if (x.id !== x.rootId || isFinished(x.status)) return [];
  return family.filter((o) => o.id !== x.id && o.session === "working" && !isFinished(o.status));
}

export function flowOf(x: Task, family: readonly Task[], log: Pick<ActivityLog, "steps">, nameOf: (x: Task) => string, projectName?: (dir: string) => string): FlowItem[] {
  const out = stepItems(log.steps, x.cwd);
  const events = (of: Task, take: (type: string, text: string) => boolean, who?: string): void => {
    for (const e of of.events) {
      if (!take(e.type, e.text)) continue;
      // "Delegated: T3.1" says nothing to somebody who does not know the numbers.
      const names = e.type === "delegated" ? e.text.split(", ").map((id) => family.find((o) => o.id === id)).map((o) => o && nameOf(o)) : [];
      const text = eventText(names.length && names.every(Boolean) ? { ...e, text: names.join(", ") } : e.type === "project" && projectName ? { ...e, text: projectName(e.text) } : e, of.report?.summary);
      if (!text) continue;
      out.push({ key: `e${of.id}:${e.at}:${e.type}`, at: e.at, kind: "team", ...(who ? { who } : {}), title: cut(lineOf(text)), ...(text.length > 180 || text.includes("\n") ? { body: text } : {}) });
    }
  };
  events(x, () => true);
  for (const o of family) {
    if (o.id === x.id) continue;
    if (x.id === x.rootId) events(o, (type) => TOGETHER.test(type), nameOf(o));
    // Of the others only what was said to this one.
    else events(o, (type, text) => (type === "asked" || type === "messaged") && text.startsWith(`${x.id}:`), nameOf(o));
  }
  return out.sort((a, b) => a.at - b.at);
}

// ── what it waits for ─────────────────────────────────────────────────────

export const taskName = (x: Task): string => (isQaRole(x.role) ? `${x.id} ${t(`task.role.${x.role}`)}` : `${x.id} ${x.title}`);

/** One line with the task that is in the way. */
export function waitLine(w: Wait): string {
  if (!w.by.length) return t(`task.waitFor.${w.why}.none`);
  const more = w.by.length - 1;
  return t(`task.waitFor.${w.why}`, { task: cut(taskName(w.by[0]!), 60) + (more ? ` ${t("task.waitFor.more", { n: String(more) })}` : "") });
}

export type WaitView = {
  line: string;
  /** The same without the task, for where that stands below. */
  short: string;
  /** Why the best way out is not offered, or what happens by itself. */
  hint: string;
  by: Task[];
  how: Array<{ id: Wait["how"][number]; label: string; detail: string; confirm: string }>;
};

export function waitView(x: Task, all: readonly Task[]): WaitView | null {
  const w = waitOf(x, all);
  if (!w) return null;
  const names = w.by.map((o) => `‘${cut(taskName(o), 60)}’`).join(", ") || t("task.waitFor.other");
  const short = isShort(w.why);
  const nameOf = (id: string): string => (id === "start" && w.why === "scope" ? "startScope" : id === "over" && short ? "overShort" : id);
  return {
    line: waitLine(w),
    short: t(`task.waitFor.${w.why}.none`),
    hint: w.why === "folder" && !w.how.includes("worktree") && !x.worktree ? t("task.waitFor.noSplit") : t(`task.waitFor.${w.why}.then`),
    by: w.by,
    how: w.how.map((id) => ({
      id,
      label: t(`task.act.${nameOf(id)}`),
      detail: t(`task.how.${nameOf(id)}`),
      // Going past a limit is said again before it happens; the two others change nothing for anybody else.
      confirm: id === "start" ? t("task.how.start.confirm", { tasks: names }) : id === "over" ? t(`task.how.${nameOf(id)}.confirm`) : "",
    })),
  };
}

// ── now ───────────────────────────────────────────────────────────────────

/** What the AI does at the moment, in one line: its own words about the call, or the call. */
export function liveLine(x: Pick<Task, "cwd" | "session" | "status">, l: Live | undefined): string {
  if (!l || (x.session !== "working" && x.status !== "running")) return "";
  const said = plain(l.said ?? "");
  const call = callLine(x, l);
  if (call && (l.state === "run" || (l.state === "fail" && !l.spoke))) return call;
  return said || call;
}
/** The newest call and how it stands: a command that has ended is not shown as if it still ran. */
export function callLine(x: Pick<Task, "cwd" | "session">, l: Live): string {
  if (!l.tool) return "";
  const how = l.state === "fail" ? "failed" : l.state === "run" && x.session === "working" ? "running" : "lastCall";
  return `${t(`task.flow.${how}`)} · ${l.note || `${toolText(l)}: ${nearPath(l.what ?? "", x.cwd)}`}`;
}
/** What goes on in a whole task, with the name of whoever does it when that is not its lead. */
export function familyLive<T extends Task>(root: T, family: readonly T[], live: (x: T) => string, who: (x: T) => string): string {
  if (isFinished(root.status)) return "";
  const at = family.filter((x) => x.session === "working" && !isFinished(x.status) && live(x));
  const x = at[0];
  if (!x) return "";
  const name = at.length > 1 ? t("task.flow.others", { who: who(x), n: String(at.length - 1) }) : x.id === root.id ? "" : who(x);
  return [name, live(x)].filter(Boolean).join(" · ");
}
/** Who works in a project: one with its task, and how many more. */
export function busyLine<T extends Task>(busy: readonly T[], who: (x: T) => string): string {
  const x = busy[0];
  if (!x) return "";
  return `${who(x)} · ${isQaRole(x.role) ? t(`task.role.${x.role}`) : x.title}${busy.length > 1 ? ` ${t("task.waitFor.more", { n: String(busy.length - 1) })}` : ""}`;
}
export const planLine = (l: Live | undefined): string => (l?.plan ? t("task.flow.plan", { done: String(l.plan.done), total: String(l.plan.total) }) : "");
