/**
 * The pages of a project beside its tasks: who is in session, what came out, what happened lately and what the
 * computer has left. With no project chosen they show the same for all. Everything here is worked out from what
 * the app already holds; no AI is asked for it.
 */
import type { TasksBridge } from "../../electron/preload";
import type { ResourceView, TaskView } from "../../electron/tasks/service";
import type { MemoryNote } from "../shared/memory.js";
import { isFinished, isQaRole, projectOf, type Task } from "../shared/task-core.js";
import { roundState, reviewNow } from "../shared/task-standing.js";
import { getLocale, t } from "./i18n.js";
import { icons } from "./icons.js";
import type { SessionRow } from "./tasks-home.js";
import { markHtml } from "./task-mark.js";
import { shownState, type Mark } from "./tasks-format.js";
import { clockTime, esc, eventText, plain, reportLine, roundStateText, shortPath, taskClock, verdictOf, verdictTone, type Tone } from "./tasks-format.js";
import { ago } from "./tasks-format.js";

export type SpaceDeps = {
  api: TasksBridge;
  roots: () => TaskView[];
  family: (rootId: string) => TaskView[];
  asTask: (x: TaskView) => Task;
  who: (x: TaskView) => string;
  status: (x: TaskView) => { text: string; tone: Tone; note: string };
  live: (x: TaskView) => string;
  /** `null`: those of every project and of none. */
  sessions: (dir: string | null) => SessionRow[];
  projectName: (dir: string) => string;
  redraw: () => void;
};

const MAX_ROWS = 40;
const AGAIN_MS = 15_000;

export function mountSpace(deps: SpaceDeps) {
  const mine = (dir: string): TaskView[] => deps.roots().filter((r) => !dir || projectOf(r) === dir);
  const none = (s: string): string => `<p class="tv-none">${esc(s)}</p>`;
  const sec = (title: string, n: number, html: string, side = ""): string => `<section><h2>${esc(title)}${n ? `<em>${n}</em>` : ""}${side}</h2>${html}</section>`;
  const where = (r: TaskView, dir: string): string => (dir ? "" : deps.projectName(projectOf(r)));
  const line = (o: { data: string; title: string; subs: string[]; tone?: Tone; mark?: Mark; now?: string; side?: string; tip?: string }): string =>
    `<li><button type="button" class="tv-line" ${o.data}${o.tip ? ` title="${esc(o.tip)}"` : ""}>${o.tone ? (o.mark ? markHtml(o.mark, o.tone) : `<i class="tk-dot tk-${o.tone}"></i>`) : ""}<span><b>${esc(o.title)}</b><small>${o.subs.filter(Boolean).join(" · ")}</small>${o.now ? `<small class="tv-live">${esc(o.now)}</small>` : ""}</span></button>${o.side ?? ""}</li>`;
  const ul = (rows: string[]): string => `<ul class="tv-lines">${rows.join("")}</ul>`;
  const roleName = (x: TaskView): string => (x.id === x.rootId ? t("task.team.lead") : isQaRole(x.role) ? t(`task.role.${x.role}`) : x.title);

  function sessions(dir: string): string {
    const roots = mine(dir).filter((r) => !r.archived);
    const all = roots.flatMap((r) => deps.family(r.id).map((x) => ({ x, r })));
    const busy = all.filter(({ x }) => !isFinished(x.status) && x.session === "working");
    // A page of a server that is off leads nowhere.
    const pages = roots.filter((r) => r.preview && !(r.previewAuto && all.some(({ x }) => x.rootId === r.id && x.env?.server && x.env.server.phase !== "on")));
    const servers = all.filter(({ x }) => x.env?.server && !["off", "stopped"].includes(x.env.server.phase));
    // One and the same page is one row.
    const others = pages.filter((r) => !servers.some(({ x }) => x.env!.server!.url === r.preview));
    const open = deps.sessions(dir || null);
    const shown = new Set(open.map((c) => c.cardId));
    const past = all
      .filter(({ x }) => x.sessions.length && x.session !== "working" && !x.sessions.some((s) => shown.has(s.cardId)))
      .sort((p, q) => q.x.updatedAt - p.x.updatedAt)
      .slice(0, MAX_ROWS);
    const at = (x: TaskView, r: TaskView): string => (x.id === r.id ? r.title : `${roleName(x)} · ${r.title}`);
    /** The task a session belongs to says more than the name of the AI. */
    const ownerOf = (cardId: string) => all.find(({ x }) => x.sessions.some((s) => s.cardId === cardId));
    const openRow = (cardId: string, title: string): { title: string; who: string } => { const o = ownerOf(cardId); return o ? { title: at(o.x, o.r), who: esc(deps.who(o.x)) } : { title, who: "" }; };
    return `<div class="tv-page"><div>
      ${sec(t("space.sessions.now"), busy.length, busy.length
        ? ul(busy.map(({ x, r }) => line({ data: `data-open="${esc(x.id)}"`, title: at(x, r), tone: "work", subs: [esc(deps.who(x)), esc(where(r, dir)), esc(taskClock(deps.asTask(x)))], now: deps.live(x) })))
        : none(t("space.sessions.none")))}
      ${sec(t("space.sessions.open"), open.length, open.length
        ? ul(open.slice(0, MAX_ROWS).map((c) => line({ data: `data-pj-do="card" data-arg="${esc(c.cardId)}"`, title: openRow(c.cardId, c.title).title, subs: [openRow(c.cardId, c.title).who, c.kind === "terminal" ? esc(t("project.terminal")) : esc(t(c.status === "running" ? "project.session.running" : c.status === "waiting" ? "project.session.waiting" : "project.session.idle"))], tone: c.kind === "terminal" ? undefined : c.status === "running" ? "work" : c.status === "waiting" ? "need" : "rest" })))
        : none(t("space.sessions.noneOpen")))}
      </div><div>
      ${servers.length + others.length ? sec(t("space.sessions.servers"), servers.length + others.length, ul([
        ...servers.map(({ x, r }) => line({ data: `data-open="${esc(x.id)}"`, title: x.env!.server!.url ?? t("task.env.server"), tone: x.env!.server!.phase === "on" ? "ok" : x.env!.server!.phase === "failed" ? "bad" : "work", subs: [esc(where(r, dir)), esc(r.title)] })),
        ...others.map((r) => line({ data: `data-pj-do="web" data-arg="${esc(r.id)}"`, title: r.preview!, subs: [esc(where(r, dir)), esc(r.title)] })),
      ])) : ""}
      ${past.length ? sec(t("space.sessions.past"), past.length, ul(past.map(({ x, r }) => line({ data: `data-open="${esc(x.id)}"`, title: at(x, r), subs: [esc(deps.who(x)), esc(where(r, dir))], side: `<time title="${esc(clockTime(x.updatedAt))}">${esc(ago(x.updatedAt))}</time>` })))) : ""}
      ${computer()}
      </div></div>`;
  }

  // ── results ───────────────────────────────────────────────────────────

  const notes = new Map<string, { at: number; list: MemoryNote[] }>();
  function notesOf(dir: string): MemoryNote[] {
    const k = notes.get(dir);
    if (!k || Date.now() - k.at > AGAIN_MS) {
      notes.set(dir, { at: Date.now(), list: k?.list ?? [] });
      void deps.api.memory(dir).then((list) => {
        const same = JSON.stringify(list) === JSON.stringify(k?.list ?? []);
        notes.set(dir, { at: Date.now(), list });
        if (!same) deps.redraw();
      }, () => undefined);
    }
    return notes.get(dir)!.list;
  }

  function results(dir: string, text: string): string {
    const words = text.toLowerCase().trim();
    const has = (...s: string[]): boolean => !words || s.join(" ").toLowerCase().includes(words);
    const roots = mine(dir).sort((p, q) => (q.finishedAt ?? q.updatedAt) - (p.finishedAt ?? p.updatedAt));
    const done = roots.filter((r) => r.report && has(r.title, r.report.summary));
    const reviewed = roots.filter((r) => r.qa.some((k) => k.verdict && k.verdict !== "skipped") && has(r.title));
    const seen = new Set<string>();
    const files = roots
      .flatMap((r) => (r.versions?.at(-1)?.files ?? []).map((f) => ({ f, r })))
      .filter(({ f, r }) => has(f.name, r.title) && !seen.has(f.path) && seen.add(f.path));
    const kept = dir ? notesOf(dir).filter((n) => has(n.text)) : [];
    const review = (r: TaskView): string => {
      const last = r.qa.filter((k) => k.verdict && k.verdict !== "skipped").at(-1)!;
      // Files that changed since are said also when the check of them was stopped.
      const state = reviewNow(deps.asTask(r)) === last && !r.qaStale ? "" : roundStateText(roundState(deps.asTask(r), last));
      const verdict = verdictOf(deps.asTask(r), last);
      // It no longer says anything about the files as they are; the user has nothing to do about that.
      const tone = state ? (r.qaStale && !r.qaLater ? "review" : "rest") : verdictTone(verdict);
      return line({
        data: `data-open="${esc(r.id)}"`, title: r.title, tone, mark: tone === "review" ? "again" : tone === "bad" ? "fail" : tone === "ok" ? "done" : tone === "need" ? "need" : "off",
        subs: [esc(where(r, dir)), `<span class="tk-tone-${tone}">${esc(`${t("task.qa.round", { n: String(last.n) })} ${t(`task.verdict.${verdict}`)}`)}</span>`, state ? `<span class="tk-tone-${tone}">${esc(state)}</span>` : ""],
        side: `<time title="${esc(clockTime(last.startedAt))}">${esc(ago(last.startedAt))}</time>`,
      });
    };
    return `<div class="tv-page"><div>
      ${sec(t("space.results.reports"), done.length, done.length
        ? ul(done.slice(0, MAX_ROWS).map((r) => line({ data: `data-open="${esc(r.id)}"`, title: r.title, tone: shownState(deps.asTask(r)).tone, mark: shownState(deps.asTask(r)).mark, subs: [esc(where(r, dir)), esc(reportLine(r.report!.summary))], side: `<time title="${esc(clockTime(r.finishedAt ?? r.updatedAt))}">${esc(ago(r.finishedAt ?? r.updatedAt))}</time>` })))
        : none(t("space.results.none")))}
      </div><div>
      ${sec(t("space.results.reviews"), reviewed.length, reviewed.length ? ul(reviewed.slice(0, MAX_ROWS).map(review)) : none(t("space.results.noReview")))}
      ${files.length ? sec(t("space.results.outputs"), files.length, ul(files.slice(0, MAX_ROWS).map(({ f, r }) => line({ data: `data-pj-do="output" data-arg="${esc(`${r.id}|${f.path}`)}"`, title: f.name, tip: f.path, subs: [esc(where(r, dir)), esc(r.title)] })))) : ""}
      ${dir ? sec(t("space.results.memory"), kept.length, `${kept.length ? `<ul class="pj-notes">${kept.slice(0, 12).map((n) => `<li><small>${esc(t(`task.mem.${n.kind}`))}</small> ${esc(plain(n.text))}</li>`).join("")}</ul>` : none(t("project.noNotes"))}<div class="tk-actions"><button type="button" class="ghost tk-btn" data-pj-do="memory" data-arg="">${esc(t("project.addNote"))}</button></div>`) : ""}
      </div></div>`;
  }

  // ── lately, and the computer ──────────────────────────────────────────

  /** The latest steps of all tasks here, newest first. */
  function activity(dir: string, n = 8): string {
    const rows = mine(dir)
      .flatMap((r) => deps.family(r.id).flatMap((x) => x.events.slice(-3 * n).map((e) => ({ e, x, r }))))
      .sort((p, q) => q.e.at - p.e.at)
      .map((k) => ({ ...k, text: eventText(k.e.type === "project" ? { ...k.e, text: deps.projectName(k.e.text) } : k.e, k.x.report?.summary) }))
      // "At work", "done": the lists above say that. Here is what was said, decided or went wrong.
      .filter((k) => k.text && !(/^status:(running|delegated|checking|queued|done)$/.test(k.e.type)))
      .slice(0, n);
    return rows.length
      ? `<ul class="tv-feed">${rows.map(({ e, x, r, text }) => `<li><button type="button" data-open="${esc(x.id)}"><time title="${esc(clockTime(e.at))}">${esc(ago(e.at))}</time><span><b>${esc(plain(text).slice(0, 200))}</b><small>${esc([where(r, dir), x.id === r.id ? r.title : `${roleName(x)} · ${r.title}`].filter(Boolean).join(" · "))}</small></span></button></li>`).join("")}</ul>`
      : none(t("space.activityNone"));
  }

  let machine: { at: number; view: ResourceView | null } = { at: 0, view: null };
  function computer(): string {
    if (Date.now() - machine.at > AGAIN_MS) {
      machine = { ...machine, at: Date.now() };
      void deps.api.resources().then((view) => { machine = { at: Date.now(), view }; deps.redraw(); }, () => undefined);
    }
    const v = machine.view;
    if (!v) return "";
    const gb = (mb: number): string => `${(mb / 1024).toLocaleString(getLocale() === "ko" ? "ko-KR" : "en-US", { maximumFractionDigits: mb < 10_240 ? 1 : 0 })} GB`;
    const use = Object.values(v.use).reduce((a, u) => ({ cpu: a.cpu + u.cpu, memMb: a.memMb + u.memMb }), { cpu: 0, memMb: 0 });
    // How busy the computer is as a whole stands in the top bar; here is the part that the tasks take.
    return use.memMb ? `<section><h2>${esc(t("space.taskUse"))}</h2><p class="tk-hint">CPU ${Math.round(use.cpu)}% · ${gb(use.memMb)}</p></section>` : "";
  }

  /** The project's name with what is started from it. */
  const head = (dir: string): string => `<header class="pj-head"><div><h1>${esc(deps.projectName(dir))}</h1><small title="${esc(dir)}">${esc(shortPath(dir, 4))}</small></div>
    <div class="pj-head-do">${([["new", icons.plus(13), "space.new"], ["session", icons.bot(13), "space.session"], ["terminal", icons.terminal(13), "space.terminal"], ["git", icons.gitBranch(13), "space.git"], ["settings", icons.settings(13), "space.settings"]] as const)
      .map(([what, icon, label]) => `<button type="button" class="tk-btn ghost" data-pj-do="${what}" data-arg="">${icon}${esc(t(label))}</button>`).join("")}</div></header>`;

  const seen = (rows: TaskView[]) => {
    const receipts = rows.filter(x => x.unseen && x.cursor).map(({ id, cursor }) => ({ id, cursor }));
    if (receipts.length) void deps.api.act("seen", JSON.stringify(receipts));
  };
  return { sessions, results, activity, head, seen };
}
