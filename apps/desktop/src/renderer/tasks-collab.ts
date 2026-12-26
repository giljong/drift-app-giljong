/**
 * How the AIs of one task work together: who stands where, who did what when, and what they gave, asked, told and
 * sent back to each other. All of it from src/shared/collab.ts.
 */
import type { TaskView } from "../../electron/tasks/service";
import { chaptersOf, groupOf, MOVE_GROUPS, movesOf, teamMap, type Chapter, type Move, type MoveGroup } from "../shared/collab.js";
import { isFinished, isQaRole, qaKindOf, type Task } from "../shared/task-core.js";
import { spansOf } from "../shared/task-views.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { renderMarkdown } from "./markdown.js";
import { moveIcon, moveText } from "./tasks-chat-view.js";
import { clockTime, dayTime, elapsed, esc, plain, taskClock, verdictTone, type Tone } from "./tasks-format.js";

export type CollabDeps = {
  family: (rootId: string) => TaskView[];
  nameOf: (id: string) => string;
  who: (x: TaskView) => string;
  status: (x: TaskView) => { text: string; tone: Tone; note: string };
  live: (x: TaskView) => string;
  /** Why it waits, with the task that is in the way. */
  waits: (x: TaskView) => string;
  toggled: Map<string, boolean>;
  /** The one whose details are open beside it. */
  peeked: () => string | null;
  now?: () => number;
};

/** Ended before what the user asked for last: it belongs to an earlier request. */
const isPast = (x: TaskView, since: number): boolean => isFinished(x.status) && (x.finishedAt ?? x.updatedAt) < since;

/** What a reviewer said, round by round, as recorded. */
function roundsOf(root: TaskView, x: TaskView): Array<{ text: string; tone: Tone }> {
  const kind = qaKindOf(x.role);
  return root.qa.filter((r) => r.kinds.includes(kind)).map((r) => {
    const v = r.results[kind]?.verdict ?? (r.verdict ? "unverified" : "running");
    return { text: `${t("task.qa.round", { n: String(r.n) })} ${t(`task.verdict.${v}`)}`, tone: verdictTone(v) };
  });
}

/**
 * Who works on it, from the lead down to the reviewers. Every step is a row that uses the whole width; what a card
 * hangs on is written on it, and drawn when somebody points at the card or opens it.
 */
export function mapHtml(root: TaskView, deps: CollabDeps, since = 0): string {
  const all = deps.family(root.id);
  const map = teamMap(root as Task, all as Task[]);
  const get = (id: string): TaskView => all.find((k) => k.id === id)!;
  const parts = map.columns.map((c) => c.map(get).filter((x) => x.id !== root.id && !isQaRole(x.role)));
  const steps = parts.map((c) => c.filter((x) => !isPast(x, since))).filter((c) => c.length);
  const old = parts.flat().filter((x) => isPast(x, since));
  const checks = map.columns.flat().map(get).filter((x) => isQaRole(x.role));
  const card = (x: TaskView): string => {
    const s = deps.status(x);
    const on = x.session === "working" || x.session === "starting";
    const qa = isQaRole(x.role);
    const live = on ? deps.live(x) : "";
    // Only what is in the way, or what it says of itself: the state is there already.
    const line = live || deps.waits(x) || (isFinished(x.status) && !qa ? plain(x.report?.summary.split("\n").find((l) => l.trim()) ?? "") : "") || plain(s.note.split("\n")[0] ?? "");
    const from = x.dependsOn.filter((d) => all.some((o) => o.id === d)).map(deps.nameOf);
    const rounds = qa ? roundsOf(root, x) : [];
    const kids = x.id === root.id ? all.filter((k) => k.id !== root.id && !isQaRole(k.role) && k.status !== "cancelled") : [];
    return `<button type="button" class="cb-node tk-edge-${s.tone}${on ? " is-on" : ""}${deps.peeked() === x.id ? " is-open" : ""}" data-peek="${esc(x.id)}" data-node="${esc(x.id)}" aria-expanded="${deps.peeked() === x.id}">
      <span class="cb-top"><i class="tk-dot tk-${s.tone}${on ? " is-on" : ""}"></i><em class="tk-tone-${s.tone}">${esc(s.text)}</em><time>${esc(taskClock(x))}</time></span>
      <b>${esc(qa || x.id === root.id ? t(`task.role.${x.role}`) : x.title)}</b>
      <small class="cb-ai">${esc([deps.who(x), kids.length ? t("task.stand.progress", { done: String(kids.filter((k) => k.status === "done").length), total: String(kids.length) }) : ""].filter(Boolean).join(" · "))}</small>
      ${from.length ? `<small class="cb-from">${icons.arrowRight(11)}<span>${esc(t(x.startedAt === undefined ? "task.collab.fromWait" : "task.collab.from", { name: from[0]!, more: from.length > 1 ? ` ${t("task.stand.more", { n: String(from.length - 1) })}` : "" }))}</span></small>` : ""}
      ${rounds.length ? `<span class="cb-rounds">${rounds.slice(-4).map((r) => `<em class="tk-pill tk-${r.tone}">${esc(r.text)}</em>`).join("")}</span>` : ""}
      ${line ? `<small class="cb-line${live ? " is-live" : ""}">${esc(line)}</small>` : ""}</button>`;
  };
  const row = (title: string, hint: string, xs: TaskView[], cls = ""): string => `<section class="cb-step${cls}"><h4>${esc(title)}${xs.length > 1 ? `<em>${xs.length}</em>` : ""}<small>${esc(hint)}</small></h4><div class="cb-row">${xs.map(card).join("")}</div></section>`;
  const key = `cb-old:${root.id}`;
  return `<div class="cb-map" data-links="${esc(map.links.map((l) => `${l.from}>${l.to}>${l.kind}`).join(" "))}"><svg aria-hidden="true"></svg>
    ${row(t("task.collab.step.lead"), t("task.collab.step.lead.hint"), [root], " is-lead")}
    ${steps.map((c, i) => row(steps.length > 1 ? t("task.collab.step.n", { n: String(i + 1) }) : t("task.collab.step.parts"), t(c.some((x) => x.dependsOn.length) ? "task.collab.step.after" : "task.collab.step.first"), c)).join("")}
    ${checks.length ? row(t("task.collab.step.check"), t("task.collab.step.check.hint"), checks) : ""}
    ${old.length ? `<details class="tk-more cb-old" data-key="${esc(key)}"${deps.toggled.get(key) ? " open" : ""}><summary>${esc(t("task.collab.old", { n: String(old.length) }))}</summary><div class="cb-row">${old.map(card).join("")}</div></details>` : ""}</div>`;
}

/** Draws what one card gives to and gets from others; without a card the drawing is empty. */
export function drawLinks(map: HTMLElement, id: string | null): void {
  const svg = map.querySelector("svg")!;
  const links = (map.dataset.links ?? "").split(" ").filter(Boolean).map((l) => l.split(">") as [string, string, string]).filter(([a, b]) => a === id || b === id);
  const near = new Set(links.flatMap(([a, b]) => [a, b]));
  // A card in a folded list has a place, too, but nobody sees it.
  const nodes = new Map([...map.querySelectorAll<HTMLElement>("[data-node]")].filter((el) => !el.closest("details:not([open])")).map((el) => [el.dataset.node!, el]));
  for (const [k, el] of nodes) { el.classList.toggle("is-near", near.has(k) && k !== id); el.classList.toggle("is-far", near.size > 0 && !near.has(k) && k !== id); }
  const o = map.getBoundingClientRect();
  svg.innerHTML = links.map(([a, b, kind]) => {
    const p = nodes.get(a)?.getBoundingClientRect(), q = nodes.get(b)?.getBoundingClientRect();
    if (!p?.width || !q?.width) return "";
    const down = p.bottom <= q.top;
    const x1 = p.left + p.width / 2 - o.left, x2 = q.left + q.width / 2 - o.left + (kind === "defects" ? 16 : 0);
    const y1 = (down ? p.bottom : p.top) - o.top, y2 = (down ? q.top : q.bottom) - o.top, m = (y2 - y1) / 2;
    return `<path class="cb-link is-${kind}" d="M${x1} ${y1} C${x1} ${y1 + m} ${x2} ${y2 - m} ${x2} ${y2}"/><circle class="cb-link is-${kind}" cx="${x2}" cy="${y2}" r="3"/>`;
  }).join("");
}

/** Who worked when: side by side or one after the other, and what each one waited for. */
export function lanesHtml(root: TaskView, deps: CollabDeps, from: number): string {
  const now = deps.now?.() ?? Date.now();
  const rows = deps.family(root.id).map((x) => ({ x, s: spansOf(x as Task, now).filter((s) => s.to > from).map((s) => ({ ...s, from: Math.max(s.from, from) })) })).filter((r) => r.s.length);
  if (rows.length < 2) return "";
  const a = Math.min(...rows.flatMap((r) => r.s.map((s) => s.from))), b = Math.max(...rows.flatMap((r) => r.s.map((s) => s.to)));
  const pct = (at: number): string => `${(((at - a) / Math.max(1, b - a)) * 100).toFixed(2)}%`;
  return `<div class="cb-lanes">${rows.map(({ x, s }) => `<button type="button" data-peek="${esc(x.id)}"><span title="${esc(deps.nameOf(x.id))}">${esc(isQaRole(x.role) || x.id === root.id ? t(`task.role.${x.role}`) : x.title)}</span><i>${s.map((k) => `<b class="is-${k.kind}" style="left:${pct(k.from)};width:max(2px,${pct(a + k.to - k.from)})" title="${esc(`${t(`task.collab.lane.${k.kind}`)} ${elapsed(k.to - k.from)}\n${clockTime(k.from)} – ${clockTime(k.to)}`)}"></b>`).join("")}</i></button>`).join("")}<p><time>${esc(dayTime(a))}</time><span>${(["work", "check", "need", "rest"] as const).map((k) => `<b class="is-${k}"></b>${esc(t(`task.collab.lane.${k}`))}`).join("")}</span><time>${esc(dayTime(b))}</time></p></div>`;
}

/** What went back and forth, one entry a line; the words themselves unfold. */
export function movesHtml(all: Move[], deps: CollabDeps, scope: string, self = ""): string {
  if (!all.length) return `<p class="tk-hint">${esc(t("task.collab.none"))}</p>`;
  const chip = (id: string): string => (id === "user" || id === self ? `<span class="cb-who">${esc(deps.nameOf(id))}</span>` : `<button type="button" class="cb-who" data-peek="${esc(id)}">${esc(deps.nameOf(id))}</button>`);
  /** Next to the one it is about, only the other one has to be named. */
  const wayTo = (m: Move, me: string): string => m.auto ? `<span class="cb-to">${esc(t("task.peek.auto"))}</span>` : `<span class="cb-to">${esc(t(m.from === me ? "task.peek.to" : "task.peek.from", { name: "\n" })).replace("\n", chip(m.from === me ? m.to : m.from))}</span>`;
  return `<ol class="cb-moves">${all.map((m) => {
    const s = moveText(m, deps.nameOf);
    const first = plain(m.kind === "takeover" ? s.title : s.body.split("\n").find((l) => l.trim()) ?? "");
    const key = `mv:${scope}:${m.key}`;
    const long = s.body && (s.body.trim().includes("\n") || first.length > 140);
    const said = m.state && m.kind === "verdict" ? ` · ${t(`task.verdict.${m.state === "unclear" ? "unverified" : m.state}`)}` : m.state === "open" ? ` · ${t("task.collab.open")}` : "";
    return `<li class="tk-edge-${s.tone}"><div class="cb-head"><span class="cb-kind tk-tone-${s.tone}">${moveIcon(m)}${esc(`${t(`task.collab.kind.${m.kind}`)}${m.round ? ` ${t("task.qa.round", { n: String(m.round) })}` : ""}${said}`)}</span><span class="cb-way">${m.auto && !self ? `${chip(m.to)}<span class="cb-to">${esc(t("task.peek.auto"))}</span>` : self && m.from !== m.to ? wayTo(m, self) : `${chip(m.from)}${m.from === m.to ? "" : `${icons.arrowRight(11)}${chip(m.to)}`}`}</span><time title="${esc(clockTime(m.at))}">${esc(dayTime(m.at))}</time></div>${long ? `<details data-key="${esc(key)}"${deps.toggled.get(key) ? " open" : ""}><summary>${esc(first.slice(0, 140))}</summary><div class="msg-body md">${renderMarkdown(s.body)}</div></details>` : first ? `<p>${esc(first)}</p>` : ""}</li>`;
  }).join("")}</ol>`;
}

export function collabHtml(root: TaskView, deps: CollabDeps, only: MoveGroup | "", standing: string): string {
  const all = deps.family(root.id);
  const chapters = chaptersOf(root as Task, movesOf(root as Task, all as Task[])).filter((c, i, l) => c.moves.length || i === l.length - 1);
  const [now, ...past] = [...chapters].reverse();
  const n = (c: Chapter): string => t("task.collab.moves", { n: String(c.moves.length) });
  const ask = (c: Chapter): string => esc(plain(c.ask.text.split("\n").find((l) => l.trim()) ?? "").slice(0, 120));
  const some = (c: Chapter): Move[] => c.moves.filter((m) => !only || groupOf(m.kind) === only);
  const since = now && past.length ? now.at : 0;
  const lanes = lanesHtml(root, deps, since);
  const laneKey = `lanes:${root.id}`;
  return `<p class="cb-intro">${esc(t("task.collab.intro"))}</p>${standing}
    ${past.length && now ? `<p class="cb-ask"><b>${esc(t("task.collab.current"))}</b><span>${ask(now)}</span></p>` : ""}
    <section class="tk-sec">${mapHtml(root, deps, since)}</section>
    ${lanes ? `<details class="tk-sec" data-key="${esc(laneKey)}"${deps.toggled.get(laneKey) ? " open" : ""}><summary><h3>${esc(t("task.collab.time"))}</h3></summary>${lanes}</details>` : ""}
    <section class="tk-sec"><div class="cb-bar"><h3>${esc(t("task.collab.talk"))}</h3>
      <div class="ib-seg" role="radiogroup" aria-label="${esc(t("task.collab.talk"))}">${(["", ...Object.keys(MOVE_GROUPS)] as Array<MoveGroup | "">).map((g) => `<button type="button" role="radio" aria-checked="${g === only}" class="${g === only ? "on" : ""}" data-cb-only="${g}">${esc(t(`task.collab.group.${g || "all"}`))}</button>`).join("")}</div></div>
      ${now ? movesHtml(some(now), deps, root.id) : ""}
      ${past.map((c) => { const key = `ch:${root.id}:${c.at}`; return `<details class="tk-more cb-past" data-key="${esc(key)}"${deps.toggled.get(key) ? " open" : ""}><summary><b>${esc(t("task.collab.past"))}</b> ${ask(c)} <small>${esc(n(c))} · ${esc(dayTime(c.at))}</small></summary>${movesHtml(some(c), deps, root.id)}</details>`; }).join("")}
    </section>`;
}
