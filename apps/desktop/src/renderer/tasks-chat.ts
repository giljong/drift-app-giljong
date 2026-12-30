/**
 * A task as a conversation: what the user said, what the AI answered, what it did in between (folded), what went on
 * between AIs, and its reports. Put together from what is recorded anyway; the phone draws the same items.
 */
import type { ActivityLog, Step } from "../shared/activity.js";
import { movesOf, type Move } from "../shared/collab.js";
import { isQaRole, type Task, type TaskReport } from "../shared/task-core.js";
import { t } from "./i18n.js";
import { eventText, plain, troubleText } from "./tasks-format.js";
import { stepItems, type FlowItem } from "./tasks-flow.js";

export type ChatItem = { key: string; at: number } & (
  | { k: "user"; text: string; files?: string[]; /** Said to a part, not to the whole. */ to?: string }
  | { k: "ai"; text: string }
  | { k: "steps"; items: FlowItem[] }
  | { k: "move"; move: Move; /** Given out in the same breath: one line, not one each. */ more?: Move[] }
  | { k: "note"; lines: string[]; tone: "" | "bad" | "need" }
  | { k: "report"; report: TaskReport; earlier: boolean }
);

/** What Drift, another AI or the CLI itself put into the session. The user's own words stand there as they said them. */
const NOT_TYPED = /^(\[(Drift|User|T\d)|<|# AGENTS|\[Request interrupted|Caveat:|Answer to ")/;
/** Of the engine's notes those that change something for the reader. Hand-outs and checks are moves. */
const NOTES = /^(decided|approval:(allow|deny|always|cleared)|mode|limit:|error:|handoff:none|hold:|origin:|retry|accepted|start:|folder:|place:|env:error|project|qa:(skipped|stale|missed|moved)|status:(failed|blocked|cancelled|paused))/;

const same = (a: string, b: string): boolean => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

export function chatOf(x: Task, family: readonly Task[], log: Pick<ActivityLog, "steps">, projectName?: (dir: string) => string): ChatItem[] {
  const isRoot = x.id === x.rootId;
  const root = family.find((o) => o.id === x.rootId) ?? x;
  const out: ChatItem[] = [];
  const files = (list: Task["attachments"]): { files?: string[] } => (list?.length ? { files: list.map((f) => f.path) } : {});
  /** Files sent with later words stand below them, as the AI got them. */
  const parts = (s: string): { text: string; files?: string[] } => {
    const m = /(?:^|\n\n)Attached:\n((?:- [^\n]+(?:\n|$))+)$/.exec(s);
    const sent = m?.[1]!.trim().split("\n").map((l) => l.slice(2)) ?? [];
    return sent.length && sent.every((f) => root.attachments?.some((a) => a.path === f)) ? { text: s.slice(0, m!.index), files: sent } : { text: s };
  };
  const later = new Set(family.flatMap((o) => o.addenda.flatMap((a) => parts(a.text).files ?? [])));
  if (isRoot) out.push({ k: "user", key: "goal", at: x.createdAt, text: x.goal, ...files(x.attachments?.filter((f) => !later.has(f.path))) });
  const answers = new Set(x.questions.map((q) => q.answeredAt).filter(Boolean));
  for (const a of x.addenda) if (!answers.has(a.at)) out.push({ k: "user", key: `u${a.at}`, at: a.at, ...parts(a.text) });

  // ── its own words and calls ──
  const told = [x.goal, ...x.addenda.map((a) => a.text)];
  let row: Step[] = [];
  let last = x.startedAt ?? x.createdAt;
  const flush = (): void => {
    if (!row.length) return;
    const items = stepItems(row, x.cwd);
    if (items.length) out.push({ k: "steps", key: `s${row[0]!.at ?? last}:${row[0]!.text.slice(0, 30)}`, at: row[0]!.at ?? last, items });
    row = [];
  };
  for (const s of log.steps) {
    const at = s.at || last;
    last = at;
    if (s.kind === "tool") {
      row.push({ ...s, at });
      continue;
    }
    if (s.kind === "user") {
      flush();
      // Typed into the terminal: everything else is there already.
      if (!NOT_TYPED.test(s.text) && !told.some((k) => same(s.text, k) || s.text.startsWith(k.slice(0, 400)))) out.push({ k: "user", key: `t${at}`, at, text: s.text });
      continue;
    }
    flush();
    out.push({ k: "ai", key: `a${at}:${s.text.slice(0, 40)}`, at, text: s.text });
  }
  flush();

  // ── between AIs ──
  for (const m of movesOf(root, family)) if (m.kind !== "request" && m.kind !== "final" && (isRoot || m.from === x.id || m.to === x.id) && !(isQaRole(x.role) && m.kind === "defects")) out.push({ k: "move", key: `m${m.key}`, at: m.at, move: m });

  // ── what was decided and what stopped it ──
  for (const e of x.events) {
    if (!NOTES.test(e.type)) continue;
    const line = eventText(e.type === "project" && projectName ? { ...e, text: projectName(e.text) } : e, x.report?.summary);
    if (line) out.push({ k: "note", key: `e${e.at}:${e.type}`, at: e.at, lines: [plain(line.split("\n")[0]!)], tone: /^(error:|status:(failed|blocked)|env:error|place:error)/.test(e.type) ? "bad" : /^limit:/.test(e.type) ? "need" : "" });
  }

  for (const r of x.earlier ?? []) out.push({ k: "report", key: `r${r.at}`, at: r.at, report: r, earlier: true });
  // The result stands where the whole ended, after the reviews that let it pass.
  if (x.report) out.push({ k: "report", key: `r${x.report.at}`, at: isRoot && x.status === "done" && x.statusReason !== "answered" ? Math.max(x.report.at, x.finishedAt ?? 0) : x.report.at, report: x.report, earlier: false });

  out.sort((a, b) => a.at - b.at);
  // Ten permissions in a row are one line to read, not ten.
  return out.reduce<ChatItem[]>((all, i) => {
    const p = all.at(-1);
    if (i.k === "note" && p?.k === "note" && !i.tone && !p.tone) p.lines.push(...i.lines);
    else if (i.k === "move" && p?.k === "move" && i.move.kind === "delegate" && p.move.kind === "delegate") (p.more ??= []).push(i.move);
    else all.push(i.k === "note" ? { ...i, lines: [...i.lines] } : i);
    return all;
  }, []);
}

/** A whole report as Markdown, to be pasted elsewhere. */
export function reportText(title: string, r: TaskReport): string {
  const list = (key: string, items: string[]): string => (items.length ? `\n\n## ${t(key)}\n${items.map((i) => `- ${i}`).join("\n")}` : "");
  return `# ${title}\n\n${r.summary.trim()}${list("task.sec.files", r.changedFiles)}${list("task.sec.artifacts", r.artifacts)}${list("task.sec.checks", r.checks)}${list("task.sec.unverified", r.unverified)}\n`;
}

/** What was done in a folded row, by kind: "명령 5 · 파일 수정 3". */
export function stepsText(items: readonly FlowItem[]): string {
  const n = new Map<string, number>();
  for (const i of items) for (const [k, c] of Object.entries(i.tools ?? {})) n.set(k, (n.get(k) ?? 0) + c);
  return [...n].map(([k, c]) => `${t(`task.tool.${k}`)} ${c}`).join(" · ");
}

/** Parts given out one after another, as one. */
export function movesTogether(list: readonly Move[]): Array<{ move: Move; more?: Move[] }> {
  return list.reduce<Array<{ move: Move; more?: Move[] }>>((all, m) => {
    const p = all.at(-1);
    if (p && m.kind === "delegate" && p.move.kind === "delegate" && m.from === p.move.from) (p.more ??= []).push(m);
    else all.push({ move: m });
    return all;
  }, []);
}

/** A row of the conversation: several parts given out at once are told together. */
export function movesText(i: { move: Move; more?: Move[] }, nameOf: (id: string) => string): { title: string; body: string; tone: string } {
  if (!i.more?.length) return moveText(i.move, nameOf);
  const all = [i.move, ...i.more];
  return { title: t("task.move.delegates", { n: String(all.length) }), body: all.map((m) => `- ${nameOf(m.to)}`).join("\n"), tone: "work" };
}

/** One step between AIs in words, with who and to whom. */
export function moveText(m: Move, nameOf: (id: string) => string): { title: string; body: string; tone: string } {
  const [a = "", b = "", why = ""] = m.kind === "takeover" ? m.text.split("|") : [];
  const v = { from: nameOf(m.from), to: nameOf(m.to), n: String(m.round ?? "") };
  if (m.kind === "takeover") return { title: t("task.move.takeover", { ...v, from: nameOf(`profile:${a}`), to: nameOf(`profile:${b}`), why: t(`task.handoff.why.${why}`) }), body: "", tone: "rest" };
  const key = m.kind === "verdict" ? `verdict.${m.state}` : m.kind === "question" && m.to === "user" ? "question.user" : m.kind === "answer" && m.auto ? "answer.auto" : m.kind === "answer" && m.from === "user" ? "answer.user" : m.kind;
  return { title: t(`task.move.${key}`, v), body: m.state === "error" && m.text ? troubleText(m.text) : m.text, tone: m.kind === "defects" || m.state === "fail" ? "bad" : m.state === "pass" ? "ok" : m.state === "open" ? "need" : m.state === "unclear" || m.state === "error" ? "need" : m.kind === "review" ? "review" : m.kind === "result" || m.kind === "final" ? "ok" : "work" };
}
