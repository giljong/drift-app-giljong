/**
 * How the AIs of one task work together: who stands where, who did what when, and what they gave, asked, told and
 * sent back to each other. All of it from src/shared/collab.ts.
 */
import type { TaskView } from "../../electron/tasks/service";
import { chaptersOf, groupOf, MOVE_GROUPS, movesOf, teamMap, type Chapter, type Link, type MoveGroup } from "../shared/collab.js";
import { isQaRole, type Task } from "../shared/task-core.js";
import { spansOf } from "../shared/task-views.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { renderMarkdown } from "./markdown.js";
import { moveIcon, moveText } from "./tasks-chat-view.js";
import { clockTime, elapsed, esc, plain, taskClock, type Tone } from "./tasks-format.js";

export type CollabDeps = {
  family: (rootId: string) => TaskView[];
  nameOf: (id: string) => string;
  who: (x: TaskView) => string;
  status: (x: TaskView) => { text: string; tone: Tone; note: string };
  live: (x: TaskView) => string;
  /** Why it waits, with the task that is in the way. */
  waits: (x: TaskView) => string;
  toggled: Map<string, boolean>;
  now?: () => number;
};

const W = 196, H = 74, GAP_X = 58, GAP_Y = 14;
/** Which way a link goes around: side by side from left to right, defects back below. */
function linkPath(l: Link, at: Map<string, { x: number; y: number }>, floor: number): string {
  const a = at.get(l.from)!, b = at.get(l.to)!;
  if (l.kind === "defects") {
    const x1 = a.x + W / 2, x2 = b.x + W / 2, y = floor + 16;
    return `M${x1} ${a.y + H} V${y - 8} Q${x1} ${y} ${x1 - 8} ${y} H${x2 + 8} Q${x2} ${y} ${x2} ${y - 8} V${b.y + H + 3}`;
  }
  const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x - 3, y2 = b.y + H / 2, m = Math.max(20, (x2 - x1) / 2);
  return `M${x1} ${y1} C${x1 + m} ${y1} ${x2 - m} ${y2} ${x2} ${y2}`;
}

export function mapHtml(root: TaskView, deps: CollabDeps): string {
  const all = deps.family(root.id);
  const map = teamMap(root as Task, all as Task[]);
  const rows = Math.max(...map.columns.map((c) => c.length));
  const at = new Map<string, { x: number; y: number }>();
  map.columns.forEach((c, i) => c.forEach((id, k) => at.set(id, { x: i * (W + GAP_X), y: (k + (rows - c.length) / 2) * (H + GAP_Y) })));
  const floor = rows * (H + GAP_Y) - GAP_Y;
  const back = map.links.some((l) => l.kind === "defects");
  const width = map.columns.length * (W + GAP_X) - GAP_X, height = floor + (back ? 26 : 0);
  const node = (id: string): string => {
    const x = all.find((k) => k.id === id)!;
    const s = deps.status(x);
    const p = at.get(id)!;
    const on = x.session === "working" || x.session === "starting";
    const line = (on && deps.live(x)) || deps.waits(x) || plain(s.note.split("\n")[0] ?? "");
    return `<button type="button" class="cb-node tk-edge-${s.tone}${on ? " is-on" : ""}" data-open="${esc(id)}" style="left:${p.x}px;top:${p.y}px" title="${esc([deps.nameOf(id), s.text, line].filter(Boolean).join("\n"))}"><span><b>${esc(isQaRole(x.role) || id === root.id ? t(`task.role.${x.role}`) : x.title)}</b><time>${esc(taskClock(x))}</time></span><small>${esc(deps.who(x))} · <em class="tk-tone-${s.tone}">${esc(s.text)}</em></small><small>${esc(line)}</small></button>`;
  };
  const kinds = [...new Set(map.links.map((l) => l.kind))];
  return `<div class="cb-map"><div style="width:${width}px;height:${height}px">
      <svg width="${width}" height="${height}" aria-hidden="true"><defs>${kinds.map((k) => `<marker id="cb-${k}" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0 0 L8 4 L0 8 z" class="is-${k}"/></marker>`).join("")}</defs>
      ${map.links.map((l) => `<path d="${linkPath(l, at, floor)}" class="cb-link is-${l.kind}${all.find((x) => x.id === l.to)?.session === "working" ? " is-on" : ""}" marker-end="url(#cb-${l.kind})"/>`).join("")}</svg>
      ${map.columns.flat().map(node).join("")}</div></div>
    <p class="cb-key">${kinds.map((k) => `<span><i class="is-${k}"></i>${esc(t(`task.collab.link.${k}`))}</span>`).join("")}</p>`;
}

/** Who worked when: side by side or one after the other, and what each one waited for. */
export function lanesHtml(root: TaskView, deps: CollabDeps, from: number): string {
  const now = deps.now?.() ?? Date.now();
  const rows = deps.family(root.id).map((x) => ({ x, s: spansOf(x as Task, now).filter((s) => s.to > from).map((s) => ({ ...s, from: Math.max(s.from, from) })) })).filter((r) => r.s.length);
  if (rows.length < 2) return "";
  const a = Math.min(...rows.flatMap((r) => r.s.map((s) => s.from))), b = Math.max(...rows.flatMap((r) => r.s.map((s) => s.to)));
  const pct = (at: number): string => `${(((at - a) / Math.max(1, b - a)) * 100).toFixed(2)}%`;
  return `<div class="cb-lanes">${rows.map(({ x, s }) => `<button type="button" data-open="${esc(x.id)}"><span title="${esc(deps.nameOf(x.id))}">${esc(isQaRole(x.role) || x.id === root.id ? t(`task.role.${x.role}`) : x.title)}</span><i>${s.map((k) => `<b class="is-${k.kind}" style="left:${pct(k.from)};width:max(2px,${pct(a + k.to - k.from)})" title="${esc(`${t(`task.collab.lane.${k.kind}`)} ${elapsed(k.to - k.from)}\n${clockTime(k.from)} – ${clockTime(k.to)}`)}"></b>`).join("")}</i></button>`).join("")}<p><time>${esc(clockTime(a))}</time><span>${(["work", "check", "need", "rest"] as const).map((k) => `<b class="is-${k}"></b>${esc(t(`task.collab.lane.${k}`))}`).join("")}</span><time>${esc(clockTime(b))}</time></p></div>`;
}

function chapterHtml(c: Chapter, deps: CollabDeps, only: MoveGroup | "", rootId: string): string {
  const moves = c.moves.filter((m) => !only || groupOf(m.kind) === only);
  if (!moves.length) return `<p class="tk-hint">${esc(t("task.collab.none"))}</p>`;
  const chip = (id: string): string => (id === "user" ? `<span class="cb-who">${esc(deps.nameOf(id))}</span>` : `<button type="button" class="cb-who" data-open="${esc(id)}">${esc(deps.nameOf(id))}</button>`);
  return `<ol class="cb-moves">${moves.map((m) => {
    const s = moveText(m, deps.nameOf);
    const first = plain(m.kind === "takeover" ? s.title : s.body.split("\n").find((l) => l.trim()) ?? "");
    const key = `mv:${rootId}:${m.key}`;
    const long = s.body && (s.body.trim().includes("\n") || first.length > 140);
    const head = `<span class="cb-kind tk-tone-${s.tone}">${moveIcon(m)}${esc(t(`task.collab.kind.${m.kind}`))}${m.state && m.kind === "verdict" ? ` · ${esc(t(`task.verdict.${m.state === "unclear" ? "unverified" : m.state}`))}` : m.state === "open" ? ` · ${esc(t("task.collab.open"))}` : ""}</span><span class="cb-way">${chip(m.from)}${m.from === m.to ? "" : `${icons.arrowRight(11)}${chip(m.to)}`}</span><time title="${esc(clockTime(m.at))}">${esc(clockTime(m.at))}</time>`;
    return `<li class="tk-edge-${s.tone}"><div class="cb-head">${head}</div>${long ? `<details data-key="${esc(key)}"${deps.toggled.get(key) ? " open" : ""}><summary>${esc(first.slice(0, 140))}</summary><div class="msg-body md">${renderMarkdown(s.body)}</div></details>` : first ? `<p>${esc(first)}</p>` : ""}</li>`;
  }).join("")}</ol>`;
}

export function collabHtml(root: TaskView, deps: CollabDeps, only: MoveGroup | "", standing: string): string {
  const all = deps.family(root.id);
  const chapters = chaptersOf(root as Task, movesOf(root as Task, all as Task[])).filter((c, i, l) => c.moves.length || i === l.length - 1);
  const [now, ...past] = [...chapters].reverse();
  const n = (c: Chapter): string => t("task.collab.moves", { n: String(c.moves.length) });
  const ask = (c: Chapter): string => esc(plain(c.ask.text.split("\n").find((l) => l.trim()) ?? "").slice(0, 120));
  return `${standing}
    <section class="tk-sec"><h3>${esc(t("task.collab.map"))}</h3>${mapHtml(root, deps)}</section>
    ${((l) => (l ? `<section class="tk-sec"><h3>${esc(t("task.collab.time"))}</h3>${l}</section>` : ""))(lanesHtml(root, deps, now && past.length ? now.at : 0))}
    <section class="tk-sec"><h3>${esc(t("task.collab.talk"))}</h3>
      <div class="ib-seg" role="radiogroup" aria-label="${esc(t("task.collab.talk"))}">${(["", ...Object.keys(MOVE_GROUPS)] as Array<MoveGroup | "">).map((g) => `<button type="button" role="radio" aria-checked="${g === only}" class="${g === only ? "on" : ""}" data-cb-only="${g}">${esc(t(`task.collab.group.${g || "all"}`))}</button>`).join("")}</div>
      ${now ? `${past.length ? `<p class="cb-ask"><b>${esc(t("task.collab.current"))}</b> ${ask(now)}</p>` : ""}${chapterHtml(now, deps, only, root.id)}` : ""}
      ${past.map((c) => { const key = `ch:${root.id}:${c.at}`; return `<details class="tk-more cb-past" data-key="${esc(key)}"${deps.toggled.get(key) ? " open" : ""}><summary><b>${esc(t("task.collab.past"))}</b> ${ask(c)} <small>${esc(n(c))} · ${esc(clockTime(c.at))}</small></summary>${chapterHtml(c, deps, only, root.id)}</details>`; }).join("")}
    </section>`;
}
