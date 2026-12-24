/**
 * Views over the same tasks, in place of the free board: overview, stages, list,
 * timeline and who works for whom. They only show and pass actions on; the
 * engine decides what a task's state is, so nothing here can be dragged into one.
 */
import type { TaskAction, TaskView } from "../../electron/tasks/service";
import type { Decision } from "../shared/decisions.js";
import { isFinished, isQaRole, needsUser, type Task } from "../shared/task-core.js";
import { chainOf, matches, spansOf, stageOf, STAGES, type Stage, type WorkFilter } from "../shared/task-views.js";
import { getLocale, t } from "./i18n.js";
import { icons } from "./icons.js";
import { clockTime, decisionLine, elapsed, esc, plain, shortPath, taskClock, verdictTone, type Tone } from "./tasks-format.js";

export const VIEWS = ["home", "stages", "list", "time", "chain", "board"] as const;
export type ViewId = (typeof VIEWS)[number];
const KEY = "drift.tasks.view";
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
  selected: () => string | null;
  open: (id: string) => void;
  act: (action: TaskAction, id: string) => void;
  example: (goal: string) => void;
};

export type TaskViews = { setActive: (on: boolean) => void; show: (v: ViewId) => void; render: () => void; relabel: () => void };

const compact = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

export function mountTaskViews(deps: TaskViewsDeps): TaskViews {
  let view: ViewId = "home";
  let active = false;
  let hours = 24;
  const filter: WorkFilter = { text: "", project: "", ended: false };
  const openRows = new Set<string>();
  try {
    const kept = localStorage.getItem(KEY) as ViewId;
    if (VIEWS.includes(kept)) view = kept;
  } catch {
    /* no storage */
  }

  deps.bar.innerHTML = `
    <div class="ib-seg ib-seg-inline" role="tablist" data-tabs></div>
    <div class="tv-filter" data-filter>
      <label class="tv-search">${icons.search(13)}<input type="search" data-text spellcheck="false" /></label>
      <select data-project></select>
      <label class="tk-check"><input type="checkbox" data-ended /><span data-ended-label></span></label>
    </div>`;
  deps.stage.setAttribute("role", "tabpanel");
  const b = <T extends HTMLElement>(s: string): T => deps.bar.querySelector<T>(s)!;

  const kidsOf = (r: TaskView): TaskView[] => deps.family(r.id).filter((k) => k.id !== r.id && !isQaRole(k.role) && k.status !== "cancelled");
  const famTasks = (r: TaskView): Task[] => deps.family(r.id).map(deps.asTask);
  const stage = (r: TaskView): Stage => stageOf(deps.asTask(r), famTasks(r));
  const activeMs = (r: TaskView): string => {
    const now = Date.now();
    const ms = deps.family(r.id).reduce((n, x) => n + x.activeMs + (x.workingSince ? now - x.workingSince : 0), 0);
    return ms > 0 ? elapsed(ms) : "";
  };
  const outputs = (r: TaskView): number => r.versions?.at(-1)?.files.length ?? r.report?.artifacts.length ?? 0;
  const ago = (at: number): string => {
    const min = Math.round((Date.now() - at) / 60_000);
    const f = new Intl.RelativeTimeFormat(getLocale() === "ko" ? "ko" : "en", { numeric: "auto" });
    return min < 60 ? f.format(-min, "minute") : min < 1440 ? f.format(-Math.round(min / 60), "hour") : f.format(-Math.round(min / 1440), "day");
  };
  /** The part that explains the state: whoever waits for the user speaks for the whole. */
  const speaker = (r: TaskView): TaskView => (isFinished(r.status) && r.status !== "failed" ? r : (deps.family(r.id).find((x) => needsUser(x)) ?? r));
  const workers = (r: TaskView): string => [...new Set(deps.family(r.id).filter((x) => x.sessions.length || x.id === r.id).map(deps.who))].join(", ");
  const qa = (r: TaskView): string => {
    const last = r.qa.at(-1);
    if (!last || last.verdict === "skipped") return "";
    const v = last.verdict ?? "running";
    return `<span class="tk-mini tk-${verdictTone(v)}">${esc(t("task.sec.qa"))} ${esc(t(`task.verdict.${v}`))}</span>`;
  };
  /** The one thing that makes sense to do without looking closer. */
  function quick(r: TaskView): string {
    const x = speaker(r);
    const [act, always]: [TaskAction | "", boolean] =
      x.status === "paused" ? ["resume", true] : x.status === "failed" ? ["retry", true] : x.status === "queued" && x.statusReason === "files" ? ["start", true] : x.status === "running" || x.status === "delegated" ? ["pause", false] : ["", false];
    return act ? `<button type="button" class="tk-btn ghost tv-quick${always ? "" : " is-quiet"}" data-act="${act}" data-for="${esc(x.id)}">${esc(t(`task.act.${act}`))}</button>` : "";
  }
  const empty = (text: string): string => `<p class="tv-none">${esc(text)}</p>`;
  const on = (r: TaskView): string => (deps.selected() === r.id ? " on" : "");

  // ── overview ────────────────────────────────────────────────────────────

  function home(list: TaskView[]): string {
    const roots = new Set(list.map((r) => r.id));
    const asks = deps.decisions().filter((d) => roots.has(d.rootId));
    const asked = new Set(asks.map((d) => d.rootId));
    const rest = list.filter((r) => !asked.has(r.id));
    const stopped = rest.filter((r) => stage(r) === "need");
    const paused = rest.filter((r) => r.status === "paused" && stage(r) !== "need");
    const halted = (r: TaskView): string => {
      const x = speaker(r);
      const s = deps.status(x);
      return line(r, r.title, `<span class="tk-tone-${s.tone}">${esc(s.text)}</span> ${esc(plain(s.note.split("\n")[0]!))}`, quick(r), s.tone, x.id);
    };
    const busy = list.flatMap((r) => deps.family(r.id).filter((x) => x.session === "working" || x.status === "running").map((x) => ({ x, r })));
    const next = list.filter((r) => r.status === "queued");
    const ended = list.filter((r) => r.finishedAt && stage(r) === "finished" && r.status !== "cancelled").sort((p, q) => q.finishedAt! - p.finishedAt!).slice(0, 6);
    const line = (r: TaskView, title: string, sub: string, side: string, tone: Tone, id = r.id): string => `
      <li><button type="button" class="tv-line${on(r)}" data-open="${esc(id)}"><i class="tk-dot tk-${tone}"></i><span><b>${esc(title)}</b><small>${sub}</small></span></button>${side}</li>`;
    const sec = (title: string, n: number, html: string): string => (html ? `<section><h2>${esc(title)}${n ? `<em>${n}</em>` : ""}</h2>${html}</section>` : "");
    const ul = (rows: string[]): string => (rows.length ? `<ul class="tv-lines">${rows.join("")}</ul>` : "");
    const projects = [...new Set(deps.roots().filter((r) => !r.archived).map((r) => r.projectDir))].map((dir) => {
      const rs = deps.roots().filter((r) => !r.archived && r.projectDir === dir);
      const need = rs.filter((r) => stage(r) === "need").length;
      const live = rs.filter((r) => ["working", "checking", "waiting"].includes(stage(r))).length;
      return `<li><button type="button" class="tv-line${filter.project === dir ? " on" : ""}" data-pick-project="${esc(dir)}" title="${esc(dir)}"><span><b>${esc(shortPath(dir, 1).replace(/^…\//, ""))}</b><small>${[need ? `<span class="tk-tone-need">${esc(t("task.view.nNeed", { n: String(need) }))}</span>` : "", esc(t("task.view.nLive", { n: String(live) })), esc(t("task.view.nAll", { n: String(rs.length) }))].filter(Boolean).join(" · ")}</small></span></button></li>`;
    });
    const all = deps.roots().filter((r) => !r.archived).flatMap((r) => deps.family(r.id));
    const ais = deps.ais().map((p) => {
      const doing = all.filter((x) => x.profileId === p.id && x.session === "working").length;
      return `<li class="tv-ai"><b>${esc(p.label)}</b><small>${[p.out ? `<span class="tk-tone-need">${esc(t("ai.state.out"))}</span>` : doing ? `<span class="tk-tone-work">${esc(t("task.view.nDoing", { n: String(doing) }))}</span>` : esc(t("task.view.idle")), esc(p.use)].filter(Boolean).join(" · ")}</small></li>`;
    });
    return `<div class="tv-home"><div class="tv-main">
        <section><h2>${esc(t("task.view.asks"))}${asks.length + stopped.length ? `<em>${asks.length + stopped.length}</em>` : ""}</h2>
          ${asks.map((d) => deps.decision(d)).join("")}
          ${ul(stopped.map(halted))}
          ${asks.length + stopped.length ? "" : empty(t("task.view.asksNone"))}</section>
        ${sec(t("task.view.now"), busy.length, ul(busy.map(({ x, r }) => line(r, x.id === r.id ? r.title : `${isQaRole(x.role) ? t(`task.role.${x.role}`) : x.title}`, [esc(deps.who(x)), x.id === r.id ? "" : esc(r.title), esc(deps.status(x).text)].filter(Boolean).join(" · "), `<time>${esc(taskClock(deps.asTask(x)))}</time>`, deps.status(x).tone, x.id))))}
        ${sec(t("task.view.paused"), paused.length, ul(paused.map(halted)))}
        ${sec(t("task.view.next"), next.length, ul(next.map((r) => line(r, r.title, esc(deps.status(r).note || deps.status(r).text), quick(r), "rest"))))}
        ${sec(t("task.view.results"), 0, ul(ended.map((r) => line(r, r.title, esc(plain(r.report?.summary.split("\n")[0] ?? "")), `${qa(r)}${outputs(r) ? `<span>${esc(t("task.view.files", { n: String(outputs(r)) }))}</span>` : ""}<time title="${esc(clockTime(r.finishedAt!))}">${esc(ago(r.finishedAt!))}</time>`, "ok"))))}
      </div><aside class="tv-side">
        ${sec(t("task.view.projects"), 0, ul(projects))}
        ${sec(t("task.view.ais"), 0, ul(ais))}
      </aside></div>`;
  }

  // ── stages ──────────────────────────────────────────────────────────────

  function card(r: TaskView): string {
    const x = speaker(r);
    const s = deps.status(x);
    const ask = deps.decisions().find((d) => d.rootId === r.id);
    const kids = kidsOf(r);
    const why = plain((ask ? decisionLine(ask) : s.note).split("\n")[0]!);
    return `
      <li class="tv-card${on(r)}">
        <button type="button" class="tv-card-open" data-open="${esc(r.id)}">
          <b>${esc(r.title)}</b>
          <span class="tk-tone-${s.tone}">${esc(s.text)}</span>
          ${why ? `<span class="tv-why">${esc(why)}</span>` : ""}
          <small>${esc([deps.who(x), shortPath(r.projectDir, 1).replace(/^…\//, ""), activeMs(r)].filter(Boolean).join(" · "))}</small>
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
    if (!list.length) return empty(t("task.view.none"));
    const order = [...list].sort((p, q) => STAGES.indexOf(stage(p)) - STAGES.indexOf(stage(q)) || q.updatedAt - p.updatedAt);
    const cols = ["task", "state", "who", "subs", "qa", "out", "time", "tokens", "moved"];
    const row = (x: TaskView, r: TaskView, sub: boolean): string => {
      const said = sub ? x : speaker(x);
      const s = deps.status(said);
      const kids = sub ? [] : deps.family(x.id).filter((k) => k.id !== x.id);
      const parts = sub ? [] : kidsOf(x);
      return `<tr class="${sub ? "is-sub" : ""}${on(x)}">
        <th scope="row">${kids.length ? `<button type="button" class="icon ghost tv-fold" data-fold="${esc(x.id)}" aria-expanded="${openRows.has(x.id)}" aria-label="${esc(t("task.view.parts"))}">${icons.chevronRight(12)}</button>` : `<i class="tv-fold"></i>`}<button type="button" class="tv-name" data-open="${esc(x.id)}"><b>${esc(sub && isQaRole(x.role) ? t(`task.role.${x.role}`) : x.title)}</b>${sub ? "" : `<small>${esc([shortPath(r.projectDir, 1).replace(/^…\//, ""), r.worktree?.branch, r.origin?.from ? t("task.view.from", { name: r.origin.from }) : ""].filter(Boolean).join(" · "))}</small>`}</button></th>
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
      return `<div class="tv-trow${sub ? " is-sub" : ""}${on(x)}"><button type="button" class="tv-name" data-open="${esc(x.id)}"><b>${esc(isQaRole(x.role) ? t(`task.role.${x.role}`) : x.title)}</b><small><span class="tk-tone-${s.tone}">${esc(s.text)}</span> · ${esc(deps.who(x))}</small></button><div class="tv-track">${bars}</div></div>`;
    };
    const rows = list.filter((r) => deps.family(r.id).some(seen));
    return `<div class="tv-time">
      <div class="tv-time-head"><div class="ib-seg ib-seg-inline" role="radiogroup" aria-label="${esc(t("task.view.range"))}">${RANGES.map((h) => `<button type="button" role="radio" aria-checked="${h === hours}" class="${h === hours ? "on" : ""}" data-hours="${h}">${esc(t(`task.view.range.${h}`))}</button>`).join("")}</div>
        <p class="tv-key">${(["work", "check", "need", "rest"] as const).map((k) => `<span><i class="tv-span is-${k}"></i>${esc(t(`task.span.${k}`))}</span>`).join("")}</p></div>
      ${rows.length ? `<div class="tv-axis"><span></span><div>${ticks.join("")}<b>${esc(t("task.view.nowMark"))}</b></div></div>${rows.map((r) => row(r, false) + deps.family(r.id).filter((x) => x.id !== r.id && seen(x)).map((x) => row(x, true)).join("")).join("")}` : empty(t("task.view.noneRange"))}
    </div>`;
  }

  // ── who works for whom ──────────────────────────────────────────────────

  function chain(list: TaskView[]): string {
    if (!list.length) return empty(t("task.view.none"));
    return `<div class="tv-chains">${list
      .map((r) => {
        const fam = famTasks(r);
        const levels = chainOf(deps.asTask(r), fam);
        const node = (x: Task): string => {
          const v = x as TaskView;
          const s = deps.status(v);
          const asked = x.questions?.filter((k) => k.to !== "user").length ?? 0;
          const before = [...new Set(x.handoffs.map((h) => h.from.profileId))].filter((p) => p !== x.profileId);
          return `<button type="button" class="tv-node${on(v)}" data-open="${esc(x.id)}" data-node="${esc(x.id)}"><span class="tv-node-who"><i class="tk-dot tk-${s.tone}"></i><b>${esc(deps.who(v))}</b><small>${esc(t(`task.role.${x.role}`))}</small></span>${x.id === r.id ? "" : `<span class="tv-node-what">${esc(isQaRole(x.role) ? "" : x.title)}</span>`}<small><span class="tk-tone-${s.tone}">${esc(s.text)}</span>${[taskClock(x), asked ? t("task.view.asked", { n: String(asked) }) : "", before.length ? t("task.view.tookOver") : ""].filter(Boolean).map((k) => ` · ${esc(k)}`).join("")}</small></button>`;
        };
        const links = fam.filter((x) => x.id !== r.id).flatMap((x) => (x.dependsOn.length ? x.dependsOn.map((d) => `${d}>${x.id}>dep`) : [`${r.id}>${x.id}>${isQaRole(x.role) ? "check" : "give"}`]));
        return `<section class="tv-chain" data-links="${esc(links.join(" "))}"><h2><button type="button" class="tv-name" data-open="${esc(r.id)}"><b>${esc(r.title)}</b></button></h2><div class="tv-flow"><svg aria-hidden="true"></svg>${levels.map((l) => `<div class="tv-level">${l.map(node).join("")}</div>`).join("")}</div></section>`;
      })
      .join("")}</div><p class="tv-key"><span><i class="tv-wire"></i>${esc(t("task.wire.give"))}</span><span><i class="tv-wire is-dep"></i>${esc(t("task.wire.dep"))}</span><span><i class="tv-wire is-check"></i>${esc(t("task.wire.check"))}</span></p>`;
  }
  function drawWires(): void {
    deps.stage.querySelectorAll<HTMLElement>(".tv-chain").forEach((sec) => {
      const flow = sec.querySelector<HTMLElement>(".tv-flow")!;
      const o = flow.getBoundingClientRect();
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
          const mid = x2 - 18;
          return `<path class="is-${kind}" d="M${x1} ${y1}H${mid}V${y2}H${x2 - 2}"/>`;
        })
        .join("");
    });
  }

  // ── drawing ─────────────────────────────────────────────────────────────

  function renderBar(): void {
    b("[data-tabs]").innerHTML = VIEWS.map((v) => `<button type="button" role="tab" aria-selected="${v === view}" class="${v === view ? "on" : ""}" data-view="${v}">${esc(t(`task.view.${v}`))}</button>`).join("");
    b("[data-filter]").classList.toggle("hidden", view === "board");
    const text = b<HTMLInputElement>("[data-text]");
    text.placeholder = t("task.view.search");
    text.setAttribute("aria-label", t("task.view.search"));
    const dirs = [...new Set(deps.roots().filter((r) => !r.archived).map((r) => r.projectDir))];
    if (filter.project && !dirs.includes(filter.project)) filter.project = "";
    const pick = b<HTMLSelectElement>("[data-project]");
    if (document.activeElement !== pick) pick.innerHTML = `<option value="">${esc(t("task.view.allProjects"))}</option>${dirs.map((d) => `<option value="${esc(d)}"${d === filter.project ? " selected" : ""}>${esc(shortPath(d))}</option>`).join("")}`;
    pick.setAttribute("aria-label", t("task.view.projects"));
    b("[data-ended-label]").textContent = t("task.view.ended");
    b<HTMLInputElement>("[data-ended]").checked = filter.ended;
    // The overview always ends with the latest results.
    b("[data-ended]").closest("label")!.classList.toggle("hidden", view === "home");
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
    if (!covered) return;
    // Nobody loses the field they write in, nor the button they are about to press.
    if (deps.stage.contains(document.activeElement) && document.activeElement!.matches("input, textarea, select")) return;
    const held = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-open]");
    const focus = held && deps.stage.contains(held) ? held.dataset.open : undefined;
    const top = deps.stage.scrollTop;
    const left = deps.stage.firstElementChild?.scrollLeft ?? 0;
    const list = deps.roots().filter((r) => matches(deps.asTask(r), famTasks(r), view === "home" ? { ...filter, ended: true } : filter));
    const none = !deps.roots().some((r) => !r.archived);
    deps.stage.innerHTML = none
      ? `<div class="tv-first"><h2>${esc(t("task.view.first"))}</h2><p>${esc(t("task.view.firstHint"))}</p>${["fix", "doc", "look"].map((k) => `<button type="button" class="ghost" data-example="${k}">${esc(t(`task.example.${k}`))}</button>`).join("")}</div>`
      : view === "home" ? home(list) : view === "stages" ? stages(list) : view === "list" ? table(list) : view === "time" ? timeline(list) : chain(list);
    deps.stage.scrollTop = top;
    if (deps.stage.firstElementChild) deps.stage.firstElementChild.scrollLeft = left;
    if (focus) deps.stage.querySelector<HTMLElement>(`[data-open="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
    if (view === "list") fillTokens();
    if (view === "chain") drawWires();
  }

  function show(v: ViewId): void {
    view = v;
    try {
      localStorage.setItem(KEY, v);
    } catch {
      /* no storage */
    }
    deps.stage.scrollTop = 0;
    draw();
  }

  deps.bar.addEventListener("click", (e) => {
    const v = (e.target as HTMLElement).closest<HTMLElement>("[data-view]")?.dataset.view;
    if (!v) return;
    show(v as ViewId);
    b(`[data-view="${v}"]`).focus();
  });
  deps.bar.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step || !(e.target as HTMLElement).matches("[data-view]")) return;
    e.preventDefault();
    show(VIEWS[(VIEWS.indexOf(view) + step + VIEWS.length) % VIEWS.length]!);
    b(`[data-view="${view}"]`).focus();
  });
  deps.bar.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.matches("[data-text]")) filter.text = el.value;
    else if (el.matches("[data-project]")) filter.project = el.value;
    else if (el.matches("[data-ended]")) filter.ended = el.checked;
    render();
  });
  deps.stage.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!el) return;
    const d = el.dataset;
    if (d.act) deps.act(d.act as TaskAction, d.for!);
    else if (d.open) deps.open(d.open);
    else if (d.fold) {
      if (!openRows.delete(d.fold)) openRows.add(d.fold);
      draw();
    } else if (d.hours) {
      hours = Number(d.hours);
      draw();
    } else if (d.pickProject !== undefined) {
      filter.project = filter.project === d.pickProject ? "" : d.pickProject;
      draw();
    } else if (el.matches("[data-show-ended]")) {
      filter.ended = true;
      draw();
    } else if (d.example) deps.example(t(`task.example.${d.example}`));
  });
  new ResizeObserver(() => { if (active && view === "chain") drawWires(); }).observe(deps.stage);
  // Times on screen move on without any request to an AI.
  window.setInterval(() => { if (!document.hidden) render(); }, 15_000);

  return {
    setActive(next) {
      active = next;
      draw();
    },
    show,
    render,
    relabel: () => { if (active) draw(); },
  };
}
