/**
 * Views over the same tasks, in place of the free board: overview, stages, list,
 * timeline and who works for whom. They only show and pass actions on; the
 * engine decides what a task's state is, so nothing here can be dragged into one.
 */
import type { TaskAction, TaskView } from "../../electron/tasks/service";
import type { Decision } from "../shared/decisions.js";
import { projectOf, isFinished, isQaRole, needsUser, type Task } from "../shared/task-core.js";
import { chainOf, matches, spansOf, stageOf, STAGES, type Stage, type WorkFilter } from "../shared/task-views.js";
import type { ProjectView } from "../shared/task-waits.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { clockTime, decisionLine, elapsed, esc, plain, shortPath, qaShort, taskClock, type Tone } from "./tasks-format.js";
import { busyLine, familyLive } from "./tasks-flow.js";
import { ago } from "./tasks-format.js";
import { getLocale } from "./i18n.js";
import { returnGroup } from "../shared/return-brief.js";

export const VIEWS = ["home", "work", "issues", "sessions", "results", "board"] as const;
export type ViewId = (typeof VIEWS)[number];
/** The tasks in different layouts: one place, so the project's pages stay few. */
export const LAYOUTS = ["stages", "list", "time", "chain"] as const;
export type LayoutId = (typeof LAYOUTS)[number];
/** What was looked at last, per project; "" is the overview of all. */
const KEY = "drift.tasks.views";
const OLD_KEY = "drift.tasks.view";
type Look = { view: ViewId; layout: LayoutId; ended: boolean; hours: number };
/** Also what an earlier version kept: there every layout was a view of its own. */
export function lookOf(raw: unknown): Look | null {
  const l = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const layout = LAYOUTS.find((k) => k === l.view) ?? LAYOUTS.find((k) => k === l.layout);
  const view = LAYOUTS.some((k) => k === l.view) ? "work" : VIEWS.find((k) => k === l.view);
  return view ? { view, layout: layout ?? "stages", ended: Boolean(l.ended), hours: RANGES.includes(l.hours as number) ? (l.hours as number) : 24 } : null;
}
const HOUR = 3_600_000;
const RANGES = [6, 24, 72, 168];

export type TaskViewsDeps = {
  bar: HTMLElement;
  stage: HTMLElement;
  /** The free board below: out of reach while something covers it. */
  board: HTMLElement;
  roots: () => TaskView[];
  family: (rootId: string) => TaskView[];
  asTask: (x: TaskView) => Task;
  status: (x: TaskView) => { text: string; tone: Tone; note: string };
  who: (x: TaskView) => string;
  decisions: () => Decision[];
  decision: (d: Decision) => string;
  /** AIs that can work here, with what is known of their plan. */
  ais: () => Array<{ id: string; label: string; use: string; out: boolean }>;
  tokens: (ids: string[]) => Promise<number | null>;
  /** Folder of the project the user is in; "" = all of them. */
  project: () => string;
  projects: () => ProjectView[];
  projectName: (dir: string) => string;
  pickProject: (dir: string) => void;
  addProject: () => void;
  /** Git, sessions, notes and more of one project. */
  side: (dir: string) => string;
  sideAction: (what: string, arg: string) => void;
  /** Tokens of all projects lately, and what is left of the plans. */
  usage: () => string;
  space: { seen?: (rows: TaskView[]) => void; sessions: (dir: string) => string; results: (dir: string, text: string) => string; activity: (dir: string) => string; computer: () => string; head: (dir: string) => string };
  /** Work of other services: draws itself, in an element of its own. */
  issues: { list: HTMLElement; show: () => void; hide: () => void };
  /** What its AI does right now, in one line; "" when nothing is known. */
  live: (x: TaskView) => string;
  /** The first thing that would get a held task going. */
  startBy: (x: TaskView) => TaskAction | "";
  selected: () => string | null;
  open: (id: string) => void;
  act: (action: TaskAction, id: string) => void;
  example: (goal: string) => void;
};

export type TaskViews = { setActive: (on: boolean) => void; show: (v: ViewId) => void; render: () => void; relabel: () => void; /** Another project was chosen. */ projectChanged: () => void };

const compact = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

export function mountTaskViews(deps: TaskViewsDeps): TaskViews {
  let view: ViewId = "home";
  let layout: LayoutId = "stages";
  let active = false;
  let hours = 24;
  const filter: WorkFilter = { text: "", project: "", ended: false };
  const openRows = new Set<string>();
  const looks = new Map<string, Look>();
  const tops = new Map<string, number>();
  try {
    for (const [dir, l] of Object.entries(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>)) { const look = lookOf(l); if (look) looks.set(dir, look); }
    const old = lookOf({ view: localStorage.getItem(OLD_KEY) });
    if (!looks.size && old) looks.set("", old);
  } catch {
    /* no storage */
  }
  let shownFor = "";
  function take(dir: string): void {
    const l = looks.get(dir);
    view = l?.view ?? "home";
    layout = l?.layout ?? "stages";
    hours = l?.hours ?? 24;
    Object.assign(filter, { project: dir, ended: l?.ended ?? false, text: "" });
    shownFor = dir;
  }
  function keep(): void {
    looks.set(shownFor, { view, layout, ended: filter.ended, hours });
    try {
      localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(looks)));
    } catch {
      /* no storage */
    }
  }

  deps.bar.innerHTML = `
    <div class="ib-seg ib-seg-inline" role="tablist" data-tabs></div>
    <div class="ib-seg ib-seg-inline tv-layouts" role="radiogroup" data-layouts></div>
    <div class="tv-filter" data-filter>
      <label class="tv-search">${icons.search(13)}<input type="search" data-text spellcheck="false" /></label>
      <label class="tk-check"><input type="checkbox" data-ended /><span data-ended-label></span></label>
    </div>`;
  deps.stage.setAttribute("role", "tabpanel");
  const b = <T extends HTMLElement>(s: string): T => deps.bar.querySelector<T>(s)!;
  take(deps.project());

  const kidsOf = (r: TaskView): TaskView[] => deps.family(r.id).filter((k) => k.id !== r.id && !isQaRole(k.role) && k.status !== "cancelled");
  const famTasks = (r: TaskView): Task[] => deps.family(r.id).map(deps.asTask);
  const stage = (r: TaskView): Stage => stageOf(deps.asTask(r), famTasks(r));
  const activeMs = (r: TaskView): string => {
    const now = Date.now();
    const ms = deps.family(r.id).reduce((n, x) => n + x.activeMs + (x.workingSince ? now - x.workingSince : 0), 0);
    return ms > 0 ? elapsed(ms) : "";
  };
  const outputs = (r: TaskView): number => r.versions?.at(-1)?.files.length ?? r.report?.artifacts.length ?? 0;
  /** Named only where tasks of several projects stand together. */
  const place = (r: TaskView): string => (deps.project() ? "" : deps.projectName(projectOf(r)));
  /** The part that explains the state: whoever waits for the user speaks for the whole. */
  const speaker = (r: TaskView): TaskView => (isFinished(r.status) && r.status !== "failed" ? r : (deps.family(r.id).find((x) => needsUser(x)) ?? r));
  const workers = (r: TaskView): string => [...new Set(deps.family(r.id).filter((x) => x.sessions.length || x.id === r.id).map(deps.who))].join(", ");
  const qa = (r: TaskView): string => {
    const s = qaShort(r);
    return s ? `<span class="tk-mini tk-${s.tone}" title="${esc(s.text)}">${esc(s.text)}</span>` : "";
  };
  /** The one thing that makes sense to do without looking closer. */
  function quick(r: TaskView): string {
    const x = speaker(r);
    const [act, always]: [TaskAction | "", boolean] =
      x.status === "paused" ? ["resume", true] : x.status === "failed" ? ["retry", true] : x.status === "queued" && deps.startBy(x) ? [deps.startBy(x), true] : x.status === "running" || x.status === "delegated" ? ["pause", false] : ["", false];
    return act ? `<button type="button" class="tk-btn ghost tv-quick${always ? "" : " is-quiet"}" data-act="${act}" data-for="${esc(x.id)}">${esc(t(`task.act.${act}`))}</button>` : "";
  }
  const empty = (text: string): string => `<p class="tv-none">${esc(text)}</p>`;
  /** Nothing to show because what has ended is hidden: said, with the way to see it. */
  const noTask = (): string => {
    const hidden = !filter.ended && !filter.text && deps.roots().some((r) => isFinished(r.status) && (!deps.project() || projectOf(r) === deps.project()));
    return hidden ? `<div class="tv-none"><p>${esc(t("task.view.endedHidden"))}</p><button type="button" class="tk-btn" data-show-ended>${esc(t("task.view.showEnded"))}</button></div>` : empty(t("task.view.none"));
  };
  const on = (r: TaskView): string => (deps.selected() === r.id ? " on" : "");

  // ── overview ────────────────────────────────────────────────────────────

  let shown = new Map<string, TaskView[]>();
  function home(list: TaskView[]): string {
    shown = new Map();
    const roots = new Set(list.map((r) => r.id));
    const asks = deps.decisions().filter((d) => roots.has(d.rootId));
    const asked = new Set(asks.map((d) => d.rootId));
    const rest = list.filter((r) => !asked.has(r.id));
    const stopped = rest.filter((r) => stage(r) === "need");
    const broke = (r: TaskView): boolean => ["failed", "blocked"].includes(speaker(r).status);
    const stuck = stopped.filter(broke);
    const waits = stopped.filter((r) => !broke(r));
    const paused = rest.filter((r) => r.status === "paused" && stage(r) !== "need");
    const halted = (r: TaskView): string => {
      const x = speaker(r);
      const s = deps.status(x);
      return line(r, r.title, `${at(r)}<span class="tk-tone-${s.tone}">${esc(s.text)}</span> ${esc(plain(s.note.split("\n")[0]!))}`, quick(r), s.tone, x.id);
    };
    const busy = list.flatMap((r) => deps.family(r.id).filter((x) => !isFinished(x.status) && (x.session === "working" || x.status === "running")).map((x) => ({ x, r })));
    const next = list.filter((r) => r.status === "queued");
    const ended = list.filter((r) => r.finishedAt && stage(r) === "finished" && r.status !== "cancelled").sort((p, q) => q.finishedAt! - p.finishedAt!).slice(0, 6);
    const line = (r: TaskView, title: string, sub: string, side: string, tone: Tone, id = r.id, now = ""): string => `
      <li><button type="button" class="tv-line${on(r)}" data-open="${esc(id)}"><i class="tk-dot tk-${tone}"></i><span><b>${esc(title)}</b><small>${sub}</small>${now ? `<small class="tv-live">${esc(now)}</small>` : ""}</span></button>${side}</li>`;
    const at = (r: TaskView): string => (place(r) ? `${esc(place(r))} · ` : "");
    const sec = (title: string, n: number, html: string): string => (html ? `<section><h2>${esc(title)}${n ? `<em>${n}</em>` : ""}</h2>${html}</section>` : "");
    const ul = (rows: string[]): string => (rows.length ? `<ul class="tv-lines">${rows.join("")}</ul>` : "");
    const dir = deps.project();
    const week = Date.now() - 7 * 24 * HOUR;
    const stats = (): string => {
      const n = (...s: Stage[]): number => list.filter((r) => s.includes(stage(r))).length;
      const rows: Array<[string, number, Tone]> = [
        ["need", asks.length ? new Set([...asked, ...waits.map((r) => r.id)]).size : waits.length, "need"],
        ["live", n("working", "checking"), "work"],
        ["stuck", list.filter((r) => broke(r) && stage(r) === "need").length, "bad"],
        ["wait", n("waiting"), "rest"],
        ["done", list.filter((r) => r.status === "done" && (r.finishedAt ?? 0) > week).length, "ok"],
      ];
      return list.length ? `<dl class="tv-stats">${rows.map(([k, v, tone]) => `<div${v ? "" : ' class="is-zero"'}><dt>${esc(t(`space.stat.${k}`))}</dt><dd class="tk-tone-${tone}">${v}</dd></div>`).join("")}</dl>` : "";
    };
    /** Every project with what goes on there; choosing one goes into it. */
    const projects = (): string => {
      const cards = deps.projects().map((p) => {
        const rs = p.roots as TaskView[];
        const n = (...s: Stage[]): number => rs.filter((r) => s.includes(stage(r))).length;
        const busyHere = rs.flatMap((r) => deps.family(r.id).filter((x) => x.session === "working" && !isFinished(x.status)));
        const last = rs.filter((r) => r.status === "done" && r.finishedAt).sort((a, c) => c.finishedAt! - a.finishedAt!)[0];
        const counts = [
          n("need") ? `<span class="tk-tone-need">${esc(t("task.view.nNeed", { n: String(n("need")) }))}</span>` : "",
          n("working", "checking") ? `<span class="tk-tone-work">${esc(t("task.view.nLive", { n: String(n("working", "checking")) }))}</span>` : "",
          n("waiting") ? esc(t("task.view.nWait", { n: String(n("waiting")) })) : "",
        ].filter(Boolean);
        const now = busyHere[0];
        // What the user has to look at comes before what goes on by itself.
        const first = rs.find((r) => stage(r) === "need") ?? (now ? undefined : rs.find((r) => stage(r) === "waiting"));
        const asks = first ? `<small${stage(first) === "need" ? ' class="tk-tone-need"' : ""}>${esc(`${deps.status(first).text}: ${first.title}`)}</small>` : "";
        return `<li><button type="button" class="pj-card" data-pick-project="${esc(p.dir)}" title="${esc(p.dir)}"><b>${esc(deps.projectName(p.dir))}</b><small>${counts.join(" · ") || esc(t(rs.length ? "project.quiet" : "project.empty"))}</small>
          ${asks}${now ? `<small class="tv-live">${esc(busyLine(busyHere, deps.who))}</small>` : last && !asks ? `<small>${esc(t("project.lastDone", { title: last.title, time: ago(last.finishedAt!) }))}</small>` : ""}</button></li>`;
      });
      return `<section><h2>${esc(t("task.view.projects"))}<em>${cards.length}</em></h2><ul class="pj-cards">${cards.join("")}<li><button type="button" class="pj-card is-add" data-add-project>${icons.folderPlus(14)}<b>${esc(t("project.add"))}</b></button></li></ul></section>`;
    };
    const others = dir ? deps.decisions().filter((d) => !roots.has(d.rootId) && projectOf(deps.roots().find((r) => r.id === d.rootId) ?? ({ projectDir: dir } as TaskView)) !== dir) : [];
    const all = deps.roots().filter((r) => !r.archived).flatMap((r) => deps.family(r.id));
    const ais = deps.ais().map((p) => {
      const doing = all.filter((x) => x.profileId === p.id && x.session === "working" && !isFinished(x.status)).length;
      return `<li class="tv-ai"><b>${esc(p.label)}</b><small>${[p.out ? `<span class="tk-tone-need">${esc(t("ai.state.out"))}</span>` : doing ? `<span class="tk-tone-work">${esc(t("task.view.nDoing", { n: String(doing) }))}</span>` : esc(t("task.view.idle")), esc(p.use)].filter(Boolean).join(" · ")}</small></li>`;
    });
    const ko = getLocale() === "ko";
    const brief = rest.flatMap(r => {
      const family = deps.family(r.id);
      const group = returnGroup(family, false);
      if (!group) return [];
      shown.set(r.id, family);
      const label = group === "done" ? (ko ? "완료" : "Done") : (ko ? "중단·실패" : "Interrupted");
      return [line(r, r.title, at(r) + esc(label), "", group === "done" ? "ok" : "need")];
    });
    return `<div class="tv-home"><div class="tv-main">
        ${dir ? deps.space.head(dir) : ""}
        ${stats()}
        ${others.length ? `<button type="button" class="pj-others" data-pj-do="decisions" data-arg="">${esc(t("project.elsewhere", { n: String(others.length) }))}<span>${esc(t("project.look"))}</span></button>` : ""}
        <section><h2>${esc(t("task.view.asks"))}${asks.length + waits.length ? `<em>${asks.length + waits.length}</em>` : ""}</h2>
          ${asks.slice(0, dir ? 5 : 2).map((d) => deps.decision(d)).join("")}
          ${asks.length > (dir ? 5 : 2) ? `<button type="button" class="ghost tk-btn" data-pj-do="decisions" data-arg="">${esc(t("space.asksAll", { n: String(asks.length) }))}</button>` : ""}
          ${ul(waits.map(halted))}
          ${asks.length + waits.length ? "" : empty(t("task.view.asksNone"))}</section>
        ${brief.length ? `<section><h2>${ko ? "지난 확인 이후" : "Since you last checked"}<em>${brief.length}</em><button type="button" class="ghost tk-btn" data-seen>${ko ? "표시된 업무 확인" : "Mark shown tasks as read"}</button></h2>${ul(brief)}</section>` : ""}
        ${sec(t("space.stuck"), stuck.length, ul(stuck.map(halted)))}
        ${dir ? "" : projects()}
        ${sec(t("task.view.now"), busy.length, ul(busy.map(({ x, r }) => line(r, x.id === r.id ? r.title : `${isQaRole(x.role) ? t(`task.role.${x.role}`) : x.title}`, [esc(place(r)), esc(deps.who(x)), x.id === r.id ? "" : esc(r.title), esc(deps.status(x).text)].filter(Boolean).join(" · "), `<time>${esc(taskClock(deps.asTask(x)))}</time>`, deps.status(x).tone, x.id, deps.live(x)))))}
        ${sec(t("task.view.paused"), paused.length, ul(paused.map(halted)))}
        ${sec(t("task.view.next"), next.length, ul(next.map((r) => line(r, r.title, at(r) + esc(deps.status(r).note || deps.status(r).text), quick(r), "rest"))))}
        ${sec(t("task.view.results"), 0, ul(ended.map((r) => line(r, r.title, at(r) + esc(plain(r.report?.summary.split("\n")[0] ?? "")), `${qa(r)}${outputs(r) ? `<span>${esc(t("task.view.files", { n: String(outputs(r)) }))}</span>` : ""}<time title="${esc(clockTime(r.finishedAt!))}">${esc(ago(r.finishedAt!))}</time>`, "ok"))))}
        ${sec(t("space.activity"), 0, deps.space.activity(dir))}
      </div><aside class="tv-side">
        ${dir ? deps.side(dir) : ""}
        ${dir ? "" : deps.space.computer()}
        ${sec(t("task.view.ais"), 0, ul(ais))}
        ${dir ? "" : deps.usage()}
      </aside></div>`;
  }

  // ── stages ──────────────────────────────────────────────────────────────

  function card(r: TaskView): string {
    const x = speaker(r);
    const s = deps.status(x);
    const ask = deps.decisions().find((d) => d.rootId === r.id);
    const kids = kidsOf(r);
    const why = (!ask && !needsUser(x) && familyLive(r, deps.family(r.id), deps.live, deps.who)) || plain((ask ? decisionLine(ask) : s.note).split("\n")[0]!);
    return `
      <li class="tv-card${on(r)}">
        <button type="button" class="tv-card-open" data-open="${esc(r.id)}">
          <b>${esc(r.title)}</b>
          <span class="tk-tone-${s.tone}">${esc(s.text)}</span>
          ${why ? `<span class="tv-why">${esc(why)}</span>` : ""}
          <small>${esc([deps.who(x), place(r), activeMs(r)].filter(Boolean).join(" · "))}</small>
        </button>
        <div class="tv-card-foot">${kids.length ? `<span>${esc(t("task.list.subs", { done: String(kids.filter((k) => k.status === "done").length), total: String(kids.length) }))}</span>` : ""}${qa(r)}${outputs(r) ? `<span>${esc(t("task.view.files", { n: String(outputs(r)) }))}</span>` : ""}${quick(r)}</div>
      </li>`;
  }
  function stages(list: TaskView[]): string {
    return `<div class="tv-stages">${STAGES.map((s) => {
      const rows = list.filter((r) => stage(r) === s);
      return `<section class="tv-col" data-stage="${s}"><h2>${esc(t(`task.stage.${s}`))}<em>${rows.length}</em></h2><ul>${rows.slice(0, 50).map(card).join("")}</ul>${s === "finished" && !filter.ended ? `<button type="button" class="ghost tk-btn" data-show-ended>${esc(t("task.view.showEnded"))}</button>` : ""}</section>`;
    }).join("")}</div>`;
  }

  // ── list ────────────────────────────────────────────────────────────────

  function table(list: TaskView[]): string {
    if (!list.length) return noTask();
    const order = [...list].sort((p, q) => STAGES.indexOf(stage(p)) - STAGES.indexOf(stage(q)) || q.updatedAt - p.updatedAt);
    const cols = ["task", "state", "who", "subs", "qa", "out", "time", "tokens", "moved"];
    const row = (x: TaskView, r: TaskView, sub: boolean): string => {
      const said = sub ? x : speaker(x);
      const s = deps.status(said);
      const kids = sub ? [] : deps.family(x.id).filter((k) => k.id !== x.id);
      const parts = sub ? [] : kidsOf(x);
      return `<tr class="${sub ? "is-sub" : ""}${on(x)}">
        <th scope="row">${kids.length ? `<button type="button" class="icon ghost tv-fold" data-fold="${esc(x.id)}" aria-expanded="${openRows.has(x.id)}" aria-label="${esc(t("task.view.parts"))}">${icons.chevronRight(12)}</button>` : `<i class="tv-fold"></i>`}<button type="button" class="tv-name" data-open="${esc(x.id)}"><b>${esc(sub && isQaRole(x.role) ? t(`task.role.${x.role}`) : x.title)}</b>${sub ? "" : `<small>${esc([place(r), r.worktree?.branch, r.origin?.from ? t("task.view.from", { name: r.origin.from }) : ""].filter(Boolean).join(" · "))}</small>`}</button></th>
        <td><span class="tk-tone-${s.tone}">${esc(s.text)}</span></td>
        <td>${esc(sub ? deps.who(x) : workers(x))}</td>
        <td class="n">${parts.length ? `${parts.filter((k) => k.status === "done").length}/${parts.length}` : ""}</td>
        <td>${sub ? "" : qa(x)}</td>
        <td class="n">${outputs(x) || ""}</td>
        <td class="n">${esc(sub ? taskClock(deps.asTask(x)) : activeMs(x))}</td>
        <td class="n" data-tokens="${esc(x.id)}"></td>
        <td class="n" title="${esc(clockTime(x.updatedAt))}">${esc(ago(x.updatedAt))}</td></tr>`;
    };
    return `<table class="tv-table"><thead><tr>${cols.map((c, i) => `<th scope="col"${i === 3 || i > 4 ? ' class="n"' : ""}>${esc(t(`task.col.${c}`))}</th>`).join("")}</tr></thead>
      <tbody>${order.map((r) => row(r, r, false) + (openRows.has(r.id) ? deps.family(r.id).filter((x) => x.id !== r.id).map((x) => row(x, r, true)).join("") : "")).join("")}</tbody></table>`;
  }
  function fillTokens(): void {
    deps.stage.querySelectorAll<HTMLElement>("[data-tokens]").forEach((el) => {
      const id = el.dataset.tokens!;
      const root = deps.roots().some((r) => r.id === id);
      const ids = root ? deps.family(id).map((x) => x.id) : [id];
      // Nothing recorded is not the same as nothing used.
      void deps.tokens(ids).then((n) => { if (el.isConnected) el.textContent = n === null ? "–" : compact(n); });
    });
  }

  // ── timeline ────────────────────────────────────────────────────────────

  function timeline(list: TaskView[]): string {
    const now = Date.now();
    const from = now - hours * HOUR;
    const pct = (at: number): number => ((Math.max(at, from) - from) / (now - from)) * 100;
    const step = hours <= 6 ? 1 : hours <= 24 ? 4 : hours <= 72 ? 12 : 24;
    const ticks: string[] = [];
    const first = new Date(from);
    first.setMinutes(0, 0, 0);
    first.setHours(Math.ceil((first.getHours() + 1) / step) * step);
    for (let at = first.getTime(); at < now; at += step * HOUR) {
      const label = new Date(at).toLocaleString(getLocale() === "ko" ? "ko-KR" : "en-US", hours > 24 ? { month: "numeric", day: "numeric", ...(step < 24 ? { hour: "numeric" } : {}) } : { hour: "numeric" });
      ticks.push(`<i style="left:${pct(at).toFixed(2)}%"><span${pct(at) > 93 ? " hidden" : ""}>${esc(label)}</span></i>`);
    }
    const seen = (x: TaskView): boolean => spansOf(deps.asTask(x), now).some((s) => s.to > from);
    const row = (x: TaskView, sub: boolean): string => {
      const s = deps.status(x);
      const bars = spansOf(deps.asTask(x), now)
        .filter((k) => k.to > from)
        .map((k) => `<i class="tv-span is-${k.kind}" style="left:${pct(k.from).toFixed(2)}%;width:max(3px,${(pct(k.to) - pct(k.from)).toFixed(2)}%)" title="${esc(`${t(`task.span.${k.kind}`)} · ${clockTime(k.from)} – ${clockTime(k.to)} · ${elapsed(k.to - k.from)}`)}"></i>`)
        .join("");
      return `<div class="tv-trow${sub ? " is-sub" : ""}${on(x)}"><button type="button" class="tv-name" data-open="${esc(x.id)}"><b>${esc(isQaRole(x.role) ? t(`task.role.${x.role}`) : x.title)}</b><small><span class="tk-tone-${s.tone}">${esc(s.text)}</span> · ${esc([deps.who(x), taskClock(deps.asTask(x), now)].filter(Boolean).join(" · "))}</small></button><div class="tv-track">${bars}</div></div>`;
    };
    const rows = list.filter((r) => deps.family(r.id).some(seen));
    return `<div class="tv-time">
      <div class="tv-time-head"><div class="ib-seg ib-seg-inline" role="radiogroup" aria-label="${esc(t("task.view.range"))}">${RANGES.map((h) => `<button type="button" role="radio" aria-checked="${h === hours}" class="${h === hours ? "on" : ""}" data-hours="${h}">${esc(t(`task.view.range.${h}`))}</button>`).join("")}</div>
        <p class="tv-key">${(["work", "check", "need", "rest"] as const).map((k) => `<span><i class="tv-span is-${k}"></i>${esc(t(`task.span.${k}`))}</span>`).join("")}</p></div>
      ${rows.length ? `<div class="tv-axis"><span></span><div>${ticks.join("")}<b>${esc(t("task.view.nowMark"))}</b></div></div>${rows.map((r) => row(r, false) + deps.family(r.id).filter((x) => x.id !== r.id && seen(x)).map((x) => row(x, true)).join("")).join("")}` : list.length || filter.ended ? empty(t("task.view.noneRange")) : noTask()}
    </div>`;
  }

  // ── who works for whom ──────────────────────────────────────────────────

  function chain(list: TaskView[]): string {
    if (!list.length) return noTask();
    return `<div class="tv-chains">${list
      .map((r) => {
        const fam = famTasks(r);
        const levels = chainOf(deps.asTask(r), fam);
        const node = (x: Task): string => {
          const v = x as TaskView;
          const s = deps.status(v);
          const asked = x.questions?.filter((k) => k.to !== "user").length ?? 0;
          const before = [...new Set(x.handoffs.map((h) => h.from.profileId))].filter((p) => p !== x.profileId);
          return `<button type="button" class="tv-node${on(v)}" data-open="${esc(x.id)}" data-node="${esc(x.id)}"><span class="tv-node-who"><i class="tk-dot tk-${s.tone}"></i><b>${esc(deps.who(v))}</b><small>${esc(t(`task.role.${x.role}`))}</small></span>${x.id === r.id ? "" : `<span class="tv-node-what">${esc(isQaRole(x.role) ? "" : x.title)}</span>`}<small><span class="tk-tone-${s.tone}">${esc(s.text)}</span>${[taskClock(x), asked ? t("task.view.asked", { n: String(asked) }) : "", before.length ? t("task.view.tookOver") : ""].filter(Boolean).map((k) => ` · ${esc(k)}`).join("")}</small>${v.session === "working" && deps.live(v) ? `<small class="tv-live">${esc(deps.live(v))}</small>` : ""}</button>`;
        };
        const links = fam.filter((x) => x.id !== r.id).flatMap((x) => (x.dependsOn.length ? x.dependsOn.map((d) => `${d}>${x.id}>dep`) : [`${r.id}>${x.id}>${isQaRole(x.role) ? "check" : "give"}`]));
        return `<section class="tv-chain" data-root="${esc(r.id)}" data-links="${esc(links.join(" "))}"><h2><button type="button" class="tv-name" data-open="${esc(r.id)}"><b>${esc(r.title)}</b></button></h2><div class="tv-flow"><svg aria-hidden="true"></svg>${levels.map((l) => `<div class="tv-level">${l.map(node).join("")}</div>`).join("")}</div></section>`;
      })
      .join("")}</div><p class="tv-key"><span><i class="tv-wire"></i>${esc(t("task.wire.give"))}</span><span><i class="tv-wire is-dep"></i>${esc(t("task.wire.dep"))}</span><span><i class="tv-wire is-check"></i>${esc(t("task.wire.check"))}</span></p>`;
  }
  function drawWires(): void {
    deps.stage.querySelectorAll<HTMLElement>(".tv-chain").forEach((sec) => {
      const flow = sec.querySelector<HTMLElement>(".tv-flow")!;
      // The lines scroll with the cards, so they are measured from where the drawing begins.
      const o = flow.querySelector("svg")!.getBoundingClientRect();
      const at = (id: string): DOMRect | undefined => flow.querySelector(`[data-node="${CSS.escape(id)}"]`)?.getBoundingClientRect();
      flow.querySelector("svg")!.innerHTML = (sec.dataset.links ?? "")
        .split(" ")
        .filter(Boolean)
        .map((l) => {
          const [from, to, kind] = l.split(">");
          const p = at(from!);
          const q = at(to!);
          if (!p || !q) return "";
          const [x1, y1, x2, y2] = [p.right - o.left, p.top + p.height / 2 - o.top, q.left - o.left, q.top + q.height / 2 - o.top];
          // Past the cards between them, not behind: it would look like their work.
          if (x2 - x1 > 60) {
            const low = o.height - 7;
            return `<path class="is-${kind}" d="M${x1 - 24} ${p.bottom - o.top}V${low}H${x2 + 24}V${q.bottom - o.top + 1}"/>`;
          }
          const mid = x2 - 18;
          return `<path class="is-${kind}" d="M${x1} ${y1}H${mid}V${y2}H${x2 - 2}"/>`;
        })
        .join("");
    });
  }

  // ── drawing ─────────────────────────────────────────────────────────────

  function renderBar(): void {
    b("[data-tabs]").innerHTML = VIEWS.map((v) => `<button type="button" role="tab" aria-selected="${v === view}" class="${v === view ? "on" : ""}" data-view="${v}">${esc(t(`space.tab.${v}`))}</button>`).join("");
    const forms = b("[data-layouts]");
    forms.classList.toggle("hidden", view !== "work");
    forms.setAttribute("aria-label", t("task.view.layout"));
    forms.innerHTML = LAYOUTS.map((v) => `<button type="button" role="radio" aria-checked="${v === layout}" class="${v === layout ? "on" : ""}" data-layout="${v}">${esc(t(`task.view.${v}`))}</button>`).join("");
    b("[data-filter]").classList.toggle("hidden", view === "board" || view === "sessions" || view === "issues");
    const text = b<HTMLInputElement>("[data-text]");
    const find = t(view === "results" ? "space.find.results" : "task.view.search");
    text.placeholder = find;
    text.setAttribute("aria-label", find);
    b("[data-ended-label]").textContent = t("task.view.ended");
    b<HTMLInputElement>("[data-ended]").checked = filter.ended;
    // The overview always ends with the latest results.
    b("[data-ended]").closest("label")!.classList.toggle("hidden", view !== "work");
  }

  let queued = 0;
  function render(): void {
    if (!active || queued) return;
    queued = requestAnimationFrame(() => {
      queued = 0;
      draw();
    });
  }
  function draw(): void {
    renderBar();
    const covered = active && view !== "board";
    deps.stage.classList.toggle("hidden", !covered);
    deps.bar.classList.toggle("hidden", !active);
    deps.board.inert = covered;
    deps.board.classList.toggle("is-covered", covered);
    if (covered && view === "issues") {
      if (deps.issues.list.parentElement !== deps.stage) deps.stage.replaceChildren(deps.issues.list);
      return deps.issues.show();
    }
    deps.issues.hide();
    if (!covered) return;
    // Nobody loses the field they write in, nor the button they are about to press.
    if (deps.stage.contains(document.activeElement) && document.activeElement!.matches("input, textarea, select")) return;
    const held = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-open]");
    const focus = held && deps.stage.contains(held) ? held.dataset.open : undefined;
    const top = deps.stage.scrollTop;
    const left = deps.stage.firstElementChild?.scrollLeft ?? 0;
    const flows = new Map([...deps.stage.querySelectorAll<HTMLElement>(".tv-chain")].map((s) => [s.dataset.root, s.querySelector(".tv-flow")!.scrollLeft]));
    const list = deps.roots().filter((r) => matches(deps.asTask(r), famTasks(r), view === "home" ? { ...filter, ended: true } : filter));
    // An empty project still has its folder, git and notes to show.
    const none = !deps.project() && !deps.projects().length;
    deps.stage.innerHTML = none
      ? `<div class="tv-first"><h2>${esc(t("task.view.first"))}</h2><p>${esc(t("task.view.firstHint"))}</p>${["fix", "doc", "look"].map((k) => `<button type="button" class="ghost" data-example="${k}">${esc(t(`task.example.${k}`))}</button>`).join("")}</div>`
      : view === "home" ? home(list) : view === "sessions" ? deps.space.sessions(deps.project()) : view === "results" ? deps.space.results(deps.project(), filter.text) : layout === "stages" ? stages(list) : layout === "list" ? table(list) : layout === "time" ? timeline(list) : chain(list);
    deps.stage.scrollTop = top;
    if (deps.stage.firstElementChild) deps.stage.firstElementChild.scrollLeft = left;
    if (focus) deps.stage.querySelector<HTMLElement>(`[data-open="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
    if (view === "work" && layout === "list") fillTokens();
    if (view === "work" && layout === "chain") {
      deps.stage.querySelectorAll<HTMLElement>(".tv-chain").forEach((s) => { s.querySelector(".tv-flow")!.scrollLeft = flows.get(s.dataset.root) ?? 0; });
      drawWires();
    }
  }

  function arrange(v: LayoutId): void {
    layout = v;
    keep();
    draw();
    b(`[data-layout="${v}"]`).focus();
  }
  function show(v: ViewId): void {
    view = v;
    keep();
    deps.stage.scrollTop = 0;
    draw();
  }

  deps.bar.addEventListener("click", (e) => {
    const form = (e.target as HTMLElement).closest<HTMLElement>("[data-layout]")?.dataset.layout;
    if (form) return arrange(form as LayoutId);
    const v = (e.target as HTMLElement).closest<HTMLElement>("[data-view]")?.dataset.view;
    if (!v) return;
    show(v as ViewId);
    b(`[data-view="${v}"]`).focus();
  });
  deps.bar.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (step && (e.target as HTMLElement).matches("[data-layout]")) {
      e.preventDefault();
      return arrange(LAYOUTS[(LAYOUTS.indexOf(layout) + step + LAYOUTS.length) % LAYOUTS.length]!);
    }
    if (!step || !(e.target as HTMLElement).matches("[data-view]")) return;
    e.preventDefault();
    show(VIEWS[(VIEWS.indexOf(view) + step + VIEWS.length) % VIEWS.length]!);
    b(`[data-view="${view}"]`).focus();
  });
  deps.bar.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.matches("[data-text]")) filter.text = el.value;
    else if (el.matches("[data-ended]")) {
      filter.ended = el.checked;
      keep();
    }
    render();
  });
  deps.stage.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!el) return;
    const d = el.dataset;
    if (d.act) deps.act(d.act as TaskAction, d.for!);
    else if (d.seen !== undefined) deps.space.seen?.([...shown.values()].flat());
    else if (d.open) {
      if (view === "home" && shown.has(d.open)) deps.space.seen?.(shown.get(d.open)!);
      deps.open(d.open);
    }
    else if (d.fold) {
      if (!openRows.delete(d.fold)) openRows.add(d.fold);
      draw();
    } else if (d.hours) {
      hours = Number(d.hours);
      keep();
      draw();
    } else if (d.pickProject !== undefined) deps.pickProject(d.pickProject);
    else if (d.addProject !== undefined) deps.addProject();
    else if (d.pjDo) deps.sideAction(d.pjDo, d.arg ?? "");
    else if (el.matches("[data-show-ended]")) {
      filter.ended = true;
      keep();
      draw();
    } else if (d.example) deps.example(t(`task.example.${d.example}`));
  });
  new ResizeObserver(() => { if (active && view === "work" && layout === "chain") drawWires(); }).observe(deps.stage);
  // Times on screen move on without any request to an AI.
  window.setInterval(() => { if (!document.hidden) render(); }, 15_000);

  return {
    setActive(next) {
      active = next;
      draw();
    },
    show,
    render,
    projectChanged() {
      tops.set(shownFor, deps.stage.scrollTop);
      take(deps.project());
      b<HTMLInputElement>("[data-text]").value = "";
      draw();
      deps.stage.scrollTop = tops.get(shownFor) ?? 0;
    },
    relabel: () => { if (active) draw(); },
  };
}
