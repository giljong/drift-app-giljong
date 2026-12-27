/** Work kept in other services: the list in the middle, one issue in the drawer. Looking never starts an AI. */
import type { IssuesBridge } from "../../electron/preload";
import { refOf, SERVICE_NAMES, type Issue, type IssueDetail, type IssueLink, type IssueList, type IssueRef, type IssuesView } from "../shared/issues.js";
import type { TaskOrigin } from "../shared/task-core.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { renderMarkdown } from "./markdown.js";
import { ago, clockTime, esc, type Tone } from "./tasks-format.js";
import { showToast } from "./toast.js";

export type IssuesDeps = {
  api: IssuesBridge;
  /** Folder of the project the user is in; "" = all. */
  project: () => string;
  projects: () => Array<{ dir: string; name: string }>;
  /** Own tasks an issue can be joined to. */
  free: () => Array<{ id: string; title: string }>;
  openTask: (id: string) => void;
  compose: (seed: { goal: string; cwd?: string; origin?: TaskOrigin; files?: Array<{ name: string; path: string }> }) => void;
  /** Shows the drawer with `detail` in it. */
  openDetail: () => void;
  openSettings: () => void;
};

export function errorText(code: string, detail = ""): string {
  if (code === "denied" && detail === "transition") return t("ext.needsTransition");
  const known = t(`ext.err.${code}`, { name: detail });
  const said = known === `ext.err.${code}` ? code : known;
  return detail && !["moved", "other_account"].includes(code) ? `${said} (${detail})` : said;
}
const toneOf = (x: Pick<Issue, "state">): Tone => (x.state.group === "done" ? "ok" : x.state.group === "doing" ? "work" : "rest");
const GROUPS = ["all", "todo", "doing"] as const;

export function mountIssues(deps: IssuesDeps) {
  const call = deps.api.call;
  let view: IssuesView | null = null;
  let active = false;
  let scope: "mine" | "project" = "mine";
  let openOnly = true;
  let group: (typeof GROUPS)[number] = "all";
  let service = "";
  let words = "";
  let found: IssueList | null = null;
  let loading = false;
  let asked = 0;
  let shownFor: string | null = null;
  /** The issue in the drawer. */
  let at: IssueRef | null = null;
  let got: Extract<Awaited<ReturnType<typeof deps.api.call<"look">>>, { ok: true }> | null = null;
  let problem = "";
  let busy = false;
  const pick = { dir: "" as string | null, comments: true, files: new Set<string>(), remember: false };

  const listEl = document.createElement("div");
  listEl.className = "xi-list";
  const detailEl = document.createElement("div");
  detailEl.className = "xi-detail";

  const linksHere = (): IssueLink[] => view?.links.filter((l) => l.dir === deps.project()) ?? [];

  // ── list ──────────────────────────────────────────────────────────────

  async function load(more = false, fresh = false): Promise<void> {
    if (!view?.connections.length) return render();
    const mine = ++asked;
    loading = true;
    render();
    const r = await call("list", { scope, dir: deps.project(), open: openOnly, text: words, fresh, ...(more && found ? { cursor: found.next } : {}) });
    if (mine !== asked) return;
    loading = false;
    if ("error" in (r as object)) problem = String((r as unknown as { error: string }).error);
    else {
      const seen = new Set(more ? found?.issues.map((x) => x.uid) : []);
      found = more && found ? { ...r, issues: [...found.issues, ...r.issues.filter((x) => !seen.has(x.uid))] } : r;
    }
    render();
  }

  const seg = (name: string, label: string, items: Array<[string, string]>, now: string): string =>
    `<div class="ib-seg ib-seg-inline" role="radiogroup" aria-label="${esc(label)}">${items.map(([v, l]) => `<button type="button" role="radio" aria-checked="${v === now}" class="${v === now ? "on" : ""}" data-x="${name}" data-arg="${v}">${esc(l)}</button>`).join("")}</div>`;

  function row(x: Issue): string {
    const task = linked(x.uid);
    const sub = [SERVICE_NAMES[x.service], x.project.name, x.state.name, x.priority, x.due ? t("ext.due", { date: x.due }) : "", x.mine && scope === "mine" ? "" : x.people.map((p) => p.name).join(", ") || t("ext.nobody")].filter(Boolean).join(" · ");
    return `<li><button type="button" class="tv-line${at?.uid === x.uid ? " on" : ""}" data-x="look" data-arg="${esc(x.uid)}"><i class="tk-dot tk-${toneOf(x)}"></i><span><b>${esc(x.key)} ${esc(x.title)}</b><small>${esc(sub)}</small></span></button>${task ? `<button type="button" class="tk-btn ghost" data-x="task" data-arg="${esc(task)}">${esc(t("ext.linked", { id: task }))}</button>` : ""}<time>${esc(ago(x.updatedAt))}</time></li>`;
  }
  let linked: (uid: string) => string = () => "";

  function listHtml(): string {
    if (!view) return `<p class="tv-none">${esc(t("ext.loading"))}</p>`;
    if (!view.connections.length)
      return `<div class="tv-first"><h2>${esc(t("ext.first"))}</h2><p>${esc(t("ext.firstLead"))}</p><button type="button" class="primary tk-btn" data-x="settings">${esc(t("ext.connect"))}</button></div>`;
    const dir = deps.project();
    const services = [...new Set(view.connections.map((c) => c.service))];
    const bar = `<div class="xi-bar">
        ${dir ? seg("scope", t("ext.scope"), [["project", t("ext.here")], ["mine", t("ext.mine")]], scope) : ""}
        ${seg("open", t("ext.state"), [["1", t("ext.open")], ["", t("ext.closed")]], openOnly ? "1" : "")}
        <select data-x-pick="group" aria-label="${esc(t("ext.state"))}"${openOnly ? "" : " disabled"}>${GROUPS.map((g) => `<option value="${g}"${g === group ? " selected" : ""}>${esc(t(`ext.group.${g}`))}</option>`).join("")}</select>
        ${services.length > 1 ? `<select data-x-pick="service" aria-label="${esc(t("ext.set.service"))}"><option value="">${esc(t("ext.service.all"))}</option>${services.map((s) => `<option value="${s}"${s === service ? " selected" : ""}>${SERVICE_NAMES[s]}</option>`).join("")}</select>` : ""}
        <form class="tv-search" data-x-find>${icons.search(13)}<input type="search" value="${esc(words)}" placeholder="${esc(t("ext.find"))}" aria-label="${esc(t("ext.find"))}" spellcheck="false" /></form>
        <span class="xi-side"><small>${loading ? esc(t("ext.loading")) : found ? esc(t("ext.asOf", { time: clockTime(found.at) })) : ""}</small>
        <button type="button" class="icon ghost" data-x="refresh" title="${esc(t("ext.refresh"))}" aria-label="${esc(t("ext.refresh"))}">${icons.refresh(13)}</button>
        <button type="button" class="icon ghost" data-x="settings" title="${esc(t("ext.setup"))}" aria-label="${esc(t("ext.setup"))}">${icons.settings(13)}</button></span></div>`;
    const wrong = (found?.problems ?? []).map((p) => `<p class="tk-warn xi-problem">${esc(t("ext.failed", { name: `${SERVICE_NAMES[p.service]} (${p.site.replace(/^https?:\/\//, "")})`, why: errorText(p.error, p.detail) }))}${["auth", "no_gh", "not_connected"].includes(p.error) ? ` <button type="button" class="tk-link" data-x="settings">${esc(t("ext.setup"))}</button>` : ""}</p>`).join("");
    if (scope === "project" && !linksHere().length)
      return `${bar}<div class="tv-none"><p>${esc(t("ext.noLink"))}</p><button type="button" class="tk-btn" data-x="settings">${esc(t("ext.link"))}</button></div>`;
    const rows = (found?.issues ?? []).filter((x) => (!openOnly || group === "all" || x.state.group === group) && (!service || x.service === service));
    const more = found && Object.keys(found.next).length ? `<button type="button" class="ghost tk-btn" data-x="more"${loading ? " disabled" : ""}>${esc(t("ext.more"))}</button>` : "";
    return `${bar}${wrong}${rows.length ? `<ul class="tv-lines">${rows.map(row).join("")}</ul>` : found && !loading ? `<p class="tv-none">${esc(t("ext.none"))}</p>` : found ? "" : `<p class="tv-none">${esc(t("ext.loading"))}</p>`}${more}`;
  }

  let drawn = "";
  function render(): void {
    if (!active) return;
    const html = listHtml();
    if (html === drawn) return;
    const field = listEl.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement ? document.activeElement : null;
    const typed = field ? [field.value, field.selectionStart ?? 0] as const : null;
    const focus = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-x]");
    const held = focus && listEl.contains(focus) ? `[data-x="${focus.dataset.x}"][data-arg="${CSS.escape(focus.dataset.arg ?? "")}"]` : "";
    listEl.innerHTML = drawn = html;
    if (typed) {
      const f = listEl.querySelector<HTMLInputElement>("[data-x-find] input");
      if (f) { f.value = typed[0]; f.focus(); f.setSelectionRange(typed[1], typed[1]); }
    } else if (held) listEl.querySelector<HTMLElement>(held)?.focus({ preventScroll: true });
  }

  // ── one issue ─────────────────────────────────────────────────────────

  async function look(ref: IssueRef, fresh = false): Promise<void> {
    if (at?.uid !== ref.uid) {
      got = null;
      Object.assign(pick, { dir: null, comments: true, files: new Set<string>(), remember: false });
    }
    at = refOf(ref);
    problem = "";
    deps.openDetail();
    renderDetail();
    render();
    const r = await call("look", at, fresh);
    if (at?.uid !== ref.uid) return;
    if ("error" in r) problem = errorText(r.error, r.detail);
    else got = r;
    renderDetail();
  }

  const sec = (title: string, html: string): string => (html ? `<section class="tk-sec"><h3>${esc(title)}</h3>${html}</section>` : "");
  function detailHtml(): string {
    if (!at) return "";
    if (!got) return problem ? `<p class="tk-warn">${esc(problem)}</p><div class="tk-actions">${at.url ? `<button type="button" class="ghost tk-btn" data-x="url" data-arg="${esc(at.url)}">${esc(t("ext.original"))}</button>` : ""}<button type="button" class="ghost tk-btn" data-x="again">${esc(t("ext.refresh"))}</button></div>` : `<p class="tk-hint">${esc(t("ext.loading"))}</p>`;
    const x: IssueDetail = got.issue;
    const facts: Array<[string, string]> = [["state", x.state.name], ["priority", x.priority], ["due", x.due], ["people", x.people.map((p) => p.name).join(", ") || t("ext.nobody")], ["labels", x.labels.join(", ")], ["project", `${SERVICE_NAMES[x.service]} · ${x.project.name}`], ["updated", ago(x.updatedAt)]];
    const task = linked(x.uid);
    const dir = pick.dir ?? (got.link?.dir || deps.project());
    const all = deps.projects();
    const choices = dir && !all.some((p) => p.dir === dir) ? [{ dir, name: dir.split(/[\\/]/).pop() ?? dir }, ...all] : all;
    const free = deps.free();
    const take = `
      <div class="xi-take">
        <label class="tk-field"><span>${esc(t("ext.where"))}</span><select data-x-pick="dir"><option value="">${esc(t("ext.noFolder"))}</option>${choices.map((p) => `<option value="${esc(p.dir)}"${p.dir === dir ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
        ${dir && got.link?.dir !== dir ? `<label class="tk-check"><input type="checkbox" data-x-pick="remember"${pick.remember ? " checked" : ""} />${esc(t("ext.remember", { name: x.project.name }))}</label>` : ""}
        ${x.comments.length ? `<label class="tk-check"><input type="checkbox" data-x-pick="comments"${pick.comments ? " checked" : ""} />${esc(t("ext.withComments"))}</label>` : ""}
        ${x.files.length ? `<fieldset class="tm-files"><legend>${esc(t("ext.filesPick"))}</legend>${x.files.slice(0, 30).map((f) => `<label class="tk-check"><input type="checkbox" data-x-pick="file" value="${esc(f.id)}"${pick.files.has(f.id) ? " checked" : ""} />${esc(f.name)}${f.size ? ` <small>${esc(size(f.size))}</small>` : ""}</label>`).join("")}</fieldset>` : ""}
        <div class="tk-actions"><button type="button" class="primary tk-btn" data-x="ai" title="${esc(t("ext.toAiTip"))}"${busy ? " disabled" : ""}>${esc(t("ext.toAi"))}</button><button type="button" class="ghost tk-btn" data-x="import" title="${esc(t("ext.importTip"))}"${busy ? " disabled" : ""}>${esc(t("ext.import"))}</button></div>
        <p class="tk-hint">${esc(t("ext.sendsTo"))}</p>
        ${free.length ? `<label class="tk-field"><span>${esc(t("ext.join"))}</span><select data-x-pick="join"><option value="">${esc(t("ext.joinPick"))}</option>${free.map((f) => `<option value="${esc(f.id)}">${esc(`${f.id} ${f.title}`)}</option>`).join("")}</select></label>` : ""}
      </div>`;
    return `
      ${problem ? `<p class="tk-warn">${esc(problem)}</p>` : ""}
      <h2 class="xi-title">${esc(x.title)}</h2>
      <dl class="tk-meta">${facts.filter(([, v]) => v).map(([k, v]) => `<dt>${esc(t(`ext.f.${k}`))}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
      <div class="tk-actions">${task ? `<button type="button" class="primary tk-btn" data-x="task" data-arg="${esc(task)}">${esc(t("ext.openTask", { id: task }))}</button>` : ""}<button type="button" class="ghost tk-btn" data-x="url" data-arg="${esc(x.url)}">${esc(t("ext.original"))}</button><button type="button" class="icon ghost" data-x="again" title="${esc(t("ext.refresh"))}" aria-label="${esc(t("ext.refresh"))}">${icons.refresh(13)}</button></div>
      ${task ? "" : sec(t("ext.take"), take)}
      ${sec(t("ext.body"), x.body.trim() ? `<div class="msg-body md">${renderMarkdown(x.body)}</div>` : `<p class="tk-hint">${esc(t("ext.noBody"))}</p>`)}
      ${sec(t("ext.relations"), x.relations.length ? `<ul class="xi-rel">${x.relations.map((r) => `<li><small>${esc(t(`ext.rel.${r.kind}`))}</small><button type="button" class="tk-link${r.done ? " is-done" : ""}" data-x="url" data-arg="${esc(r.url)}">${esc(`${r.key} ${r.title}`)}</button></li>`).join("")}</ul>` : "")}
      ${sec(t("ext.comments", { n: String(x.comments.length) }), x.comments.length ? `${x.moreComments ? `<p class="tk-hint">${esc(t("ext.moreComments"))}</p>` : ""}${x.comments.map((c) => `<div class="tm-said"><div class="tm-said-head"><b>${esc(c.author)}</b><time>${esc(clockTime(c.at))}</time></div><div class="msg-body md">${renderMarkdown(c.text)}</div></div>`).join("")}` : "")}
      ${x.missing.length ? `<p class="tk-hint">${esc(t("ext.missing", { parts: x.missing.map((m) => t(`ext.part.${m}`)).join(", ") }))}</p>` : ""}`;
  }
  const size = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
  let detailDrawn = "";
  function renderDetail(): void {
    const html = detailHtml();
    if (html === detailDrawn) return;
    detailEl.innerHTML = detailDrawn = html;
  }

  async function take(start: boolean): Promise<void> {
    if (!at || !got || busy) return;
    const x = got.issue;
    const dir = pick.dir ?? (got.link?.dir || deps.project());
    busy = true;
    renderDetail();
    if (pick.remember && dir) await call("saveLink", { ...(got.link ? { id: got.link.id } : {}), connectionId: x.connectionId, project: x.project, dir });
    const p = { ref: at, comments: pick.comments, files: [...pick.files] };
    const r = start ? await call("prepare", p) : await call("take", { ...p, dir, start: false });
    busy = false;
    if ("error" in r) {
      renderDetail();
      if (r.error === "linked" && r.task) return deps.openTask(r.task);
      return void showToast(t("ext.title"), "error", { detail: errorText(r.error, r.detail) });
    }
    if (r.lost.length) showToast(t("ext.lost", { names: r.lost.join(", ") }), "error");
    if ("goal" in r) return deps.compose({ goal: r.goal, origin: r.origin, files: r.files, ...(dir ? { cwd: dir } : {}) });
    showToast(t("ext.imported", { id: r.id }), "ok");
    renderDetail();
    render();
  }

  // ── doing ─────────────────────────────────────────────────────────────

  function act(what: string, arg: string): void {
    switch (what) {
      case "scope": scope = arg as typeof scope; found = null; return void load();
      case "open": openOnly = arg === "1"; found = null; return void load();
      case "refresh": return void load(false, true);
      case "more": return void load(true);
      case "settings": return deps.openSettings();
      case "task": return deps.openTask(arg);
      case "url": if (/^https?:\/\//.test(arg)) void window.cursorTerm.openExternal(arg); return;
      case "again": if (at) void look(at, true); return;
      case "ai": return void take(true);
      case "import": return void take(false);
      case "look": {
        const x = found?.issues.find((k) => k.uid === arg);
        if (x) void look(x);
      }
    }
  }
  let typing = 0;
  for (const host of [listEl, detailEl]) {
    host.addEventListener("click", (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>("[data-x]");
      if (!el) return;
      e.stopPropagation();
      act(el.dataset.x!, el.dataset.arg ?? "");
    });
    host.addEventListener("submit", (e) => {
      e.preventDefault();
      window.clearTimeout(typing);
      void load();
    });
    host.addEventListener("input", (e) => {
      const el = e.target as HTMLInputElement;
      if (!el.closest("[data-x-find]")) return;
      words = el.value.trim();
      window.clearTimeout(typing);
      // Each search is a request: it waits until the user has stopped typing.
      typing = window.setTimeout(() => void load(), 600);
    });
    host.addEventListener("change", (e) => {
      const el = e.target as HTMLInputElement;
      const name = el.dataset.xPick;
      if (!name) return;
      e.stopPropagation();
      if (name === "group") group = el.value as typeof group;
      else if (name === "service") service = el.value;
      else if (name === "dir") pick.dir = el.value;
      else if (name === "comments") pick.comments = el.checked;
      else if (name === "remember") pick.remember = el.checked;
      else if (name === "file") pick.files[el.checked ? "add" : "delete"](el.value);
      else if (name === "join" && el.value && at) {
        void call("join", el.value, at).then((r) => {
          if ("error" in r) showToast(t("ext.join"), "error", { detail: errorText(r.error.replace(/^linked:.*/, "linked"), r.detail) });
          else showToast(t("ext.joined"), "ok");
          renderDetail();
          render();
        });
        return;
      }
      if (["group", "service"].includes(name)) render();
      else renderDetail();
    });
  }

  const listeners: Array<(v: IssuesView) => void> = [];
  function take_(v: IssuesView): void {
    const was = JSON.stringify([view?.connections.map((c) => c.id), view?.links]);
    view = v;
    if (active && was !== JSON.stringify([v.connections.map((c) => c.id), v.links])) {
      found = null;
      void load();
    } else render();
    listeners.forEach((f) => f(v));
  }
  deps.api.onChanged(take_);
  const ready = call("state").then(take_);

  return {
    list: listEl,
    detail: detailEl,
    ready,
    view: () => view,
    onView: (f: (v: IssuesView) => void) => void listeners.push(f),
    title: () => at?.key ?? t("ext.title"),
    look,
    /** Which task stands for an issue; the tasks are known elsewhere. */
    setLinked(f: (uid: string) => string): void { linked = f; },
    show(): void {
      const dir = deps.project();
      const first = !active || shownFor !== dir;
      active = true;
      if (shownFor !== dir) {
        shownFor = dir;
        scope = dir && linksHere().length ? "project" : "mine";
        found = null;
      }
      // What is older than a minute is asked for again; the main process keeps the rest.
      if (first && (!found || Date.now() - found.at > 60_000)) void load();
      else render();
    },
    hide(): void { active = false; },
    tasksChanged(): void { render(); renderDetail(); },
    relabel(): void { drawn = detailDrawn = ""; render(); renderDetail(); },
  };
}
export type IssuesPane = ReturnType<typeof mountIssues>;

/** In a task's details: where it came from, and what has gone back. */
export function originHtml(taskId: string, o: TaskOrigin, v: IssuesView | null, done: boolean): string {
  const x = o.ext!;
  const push = v?.pushes.filter((p) => p.taskId === taskId).at(-1);
  const sent = v?.sent.filter((s) => s.taskId === taskId).at(-1);
  const btn = (act: string, label: string, cls = "ghost"): string => `<button type="button" class="${cls} tk-btn" data-act="${act}">${esc(label)}</button>`;
  const why = push?.error ? errorText(push.error, push.now ?? push.detail) : "";
  const waits = push && (!push.stopped && (!push.error || ["network", "server", "limit"].includes(push.error)));
  return `<p>${esc(`${x.key}`)}<br><small>${esc(`${SERVICE_NAMES[x.service]} · ${x.project.name || x.project.key}`)}</small></p>
    ${sent ? `<p class="tk-hint">${esc(t("ext.sentAt", { time: clockTime(sent.at) }))}${sent.state ? ` · ${esc(sent.state)}` : ""}</p>` : ""}
    ${push ? `<p class="${waits ? "tk-hint" : "tk-warn"}">${esc(waits ? t("ext.pend.waiting") : t(push.said ? "ext.pend.half" : "ext.pend.failed", { why }))}</p><div class="tk-actions">${btn("ext-again", t("ext.again"))}${btn("ext-drop", t("ext.drop"))}</div>` : ""}
    <div class="tk-actions">${btn("ext-report", t(done ? "ext.report" : "ext.reportProgress"), done && !sent && !push ? "primary" : "ghost")}${btn("ext-look", t("ext.title"))}${btn("ext-open", t("ext.original"))}${o.kind === "ext" ? btn("ext-unlink", t("ext.unlink")) : ""}</div>`;
}
