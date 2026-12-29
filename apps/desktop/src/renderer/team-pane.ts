/**
 * Team server: shared tasks on the left, one of them (or the workspace itself) in the drawer.
 * Whatever is shown stays usable without a connection; what needs the server says so.
 */
import type { TeamView } from "../../electron/team/service";
import type { TaskOrigin } from "../shared/task-core.js";
import {
  isActive, originOf, teamEntryId, teamGoal,
  type Actor, type Member, type Op, type SessionInfo, type TeamActivity, type TeamCopy, type TeamStatus, type TeamTask,
} from "../shared/team-sync.js";
import { askFsConfirm } from "./files-tree.js";
import { attachDrawerResize } from "./drawer-resize.js";
import { getLocale, t } from "./i18n.js";
import { icons } from "./icons.js";
import { errorText as issueError } from "./issues-format.js";
import { renderMarkdown } from "./markdown.js";
import { growField, sends } from "./send-request.js";
import { clockTime, esc } from "./tasks-format.js";
import { mountTeamIssues } from "./team-issues.js";
import { showToast } from "./toast.js";
import type { ProjectSource } from "./tasks-projects.js";

const STATUSES: TeamStatus[] = ["todo", "doing", "review", "done", "cancelled"];
const TONE: Record<TeamStatus, string> = { todo: "rest", doing: "work", review: "review", done: "ok", cancelled: "rest" };
const RUN_TONE = { working: "work", waiting: "need", done: "ok", failed: "bad", stopped: "rest" } as const;
const SPACE_KEY = "drift.team.workspace";
/** Workspace → project on screen. */
const PROJECT_KEY = "drift.team.projects";
/** "issues": work of other services, read with the own connection. */
type Filter = "mine" | "open" | "closed" | "issues";
type Form = "password" | "join" | "reset";

export type TeamPane = {
  setActive: (on: boolean) => void;
  open: (workspaceId: string, taskId: string | null) => void;
  configured: () => boolean;
  /** Projects of the workspace on screen, for the switch in the title bar; null while signed out. */
  projects: () => ProjectSource | null;
  /** Team project of a team task, by the entry id its personal task remembers; "" = in none, null = not known here. */
  projectOfEntry: (entryId: string) => string | null;
  /** A personal task made from a team task changed. */
  refreshLinked: () => void;
  relabel: () => void;
};

/** The most a message being written takes of the height. */
const TALK_MAX = 200;

export function mountTeamPane(deps: {
  listHost: HTMLElement;
  stageHost: HTMLElement;
  onBadge: (n: number) => void;
  show: () => void;
  delegate: (seed: { goal: string; cwd?: string; origin: TaskOrigin }) => void;
  linkedTask: (entryId: string) => { id: string; status: string; dir: string } | null;
  openTask: (taskId: string) => void;
  /** Another project was chosen, or the team's data changed. */
  onProject: () => void;
  /** Settings of the connections to other services. */
  issueSettings: () => void;
}): TeamPane {
  const api = window.cursorTerm.team;
  let v: TeamView | null = null;
  let active = false;
  let spaceId = "";
  let filter: Filter = "mine";
  /** null: drawer closed. */
  let shown: { kind: "task"; id: string } | { kind: "space" } | { kind: "news" } | { kind: "issue" } | null = null;
  // Signing in
  let found: { url: string; name: string; password: boolean; sso: string | null } | null = null;
  let form: Form = "password";
  let busy = false;
  let problem = "";
  let ssoWaiting = false;
  // Things the server was asked for
  let sessions: SessionInfo[] | null = null;
  let invitation: { code: string; expiresAt: number } | null = null;
  let history: { taskId: string; list: TeamActivity[] } | null = null;
  let picked: Array<{ name: string; path: string }> = [];
  /** Notices already reported as read. */
  const told = new Set<string>();

  let chosen: Record<string, string> = {};
  try {
    spaceId = localStorage.getItem(SPACE_KEY) ?? "";
    chosen = JSON.parse(localStorage.getItem(PROJECT_KEY) ?? "{}") ?? {};
  } catch {
    /* no storage */
  }

  deps.listHost.innerHTML = `<div class="tm-list" data-paint></div>`;
  deps.stageHost.innerHTML = `<div class="ib-drawer-grip" role="separator" aria-orientation="vertical"></div><div class="tk-pane" data-paint></div>`;
  const listEl = deps.listHost.querySelector<HTMLElement>("[data-paint]")!;
  const stageEl = deps.stageHost.querySelector<HTMLElement>("[data-paint]")!;
  attachDrawerResize(deps.stageHost, deps.stageHost.querySelector<HTMLElement>(".ib-drawer-grip")!, "drift.team.drawerWidth");
  deps.stageHost.setAttribute("role", "dialog");

  const space = (): TeamCopy | undefined => v?.workspaces.find((w) => w.id === spaceId) ?? v?.workspaces[0];
  const me = (): string => v?.user?.id ?? "";
  const project = (w = space()): string => (w && w.projects.some((p) => p.id === chosen[w.id]) ? chosen[w.id]! : "");
  function pickProject(id: string): void {
    const w = space();
    if (!w) return;
    chosen = { ...chosen, [w.id]: id };
    try {
      localStorage.setItem(PROJECT_KEY, JSON.stringify(chosen));
    } catch {
      /* no storage */
    }
    if (shown?.kind === "task" && id && w.tasks.find((x) => shown?.kind === "task" && x.id === shown.id)?.projectId !== id) shown = null;
    render();
    const field = listEl.querySelector<HTMLSelectElement>('[data-keep="new-project"]');
    if (field) field.value = id;
    deps.onProject();
  }
  const online = (): boolean => v?.link.state === "online";
  const nameOf = (id: string | null, w = space()): string => w?.members.find((m) => m.id === id)?.name ?? "?";
  const who = (a: Actor): string => (a.agent ? t("team.byAi", { ai: a.agent, name: nameOf(a.userId) }) : nameOf(a.userId));
  const people = (w: TeamCopy): Member[] => w.members.filter((m) => m.active);
  const status = (s: TeamStatus): string => t(`team.status.${s}`);
  const errorText = (r: { error: string; message?: string }): string => {
    const key = `team.err.${r.error}`;
    const text = t(key);
    return text === key ? `${t("team.err.other")} (${r.error})` : text;
  };
  const failed = (r: { error: string; message?: string }): void => showToast(errorText(r), "error");

  /**
   * Draws only when something changed, and leaves what the user is typing alone: fields with
   * data-keep hold their text, focus and cursor over a redraw.
   */
  function paint(host: HTMLElement, html: string): void {
    if ((host as { drawn?: string }).drawn === html) return;
    (host as { drawn?: string }).drawn = html;
    type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    const kept = new Map([...host.querySelectorAll<Field>("[data-keep]")].map((f) => [f.dataset.keep!, { value: f.value, from: f.dataset.from }]));
    const now = document.activeElement as Field | null;
    const focus = now && host.contains(now) ? now.dataset.keep : undefined;
    const at = focus && "selectionStart" in now! ? [now.selectionStart, now.selectionEnd] : null;
    const scroll = [...host.querySelectorAll<HTMLElement>("[data-scroll]")].map((x) => [x.dataset.scroll, x.scrollTop] as const);
    const open = new Set([...host.querySelectorAll<HTMLDetailsElement>("details[open][data-d]")].map((x) => x.dataset.d));
    host.innerHTML = html;
    for (const f of host.querySelectorAll<Field>("[data-keep]")) {
      const old = kept.get(f.dataset.keep!);
      // Someone else's newer text wins over an untouched field.
      if (old && (f.dataset.from === undefined || old.from === undefined || old.value !== old.from)) f.value = old.value;
      if (f.dataset.keep === focus) {
        f.focus();
        if (at && at[0] !== null && "setSelectionRange" in f) try { f.setSelectionRange(at[0]!, at[1]!); } catch { /* not a text field */ }
      }
    }
    for (const [k, top] of scroll) host.querySelectorAll<HTMLElement>("[data-scroll]").forEach((x) => { if (x.dataset.scroll === k) x.scrollTop = top; });
    for (const d of host.querySelectorAll<HTMLDetailsElement>("details[data-d]")) if (open.has(d.dataset.d)) d.open = true;
  }

  // ── signing in ────────────────────────────────────────────────────────

  const input = (keep: string, label: string, attrs: string): string => `<label class="tk-field"><span>${esc(label)}</span><input data-keep="${keep}" ${attrs}/></label>`;

  function signInHtml(): string {
    const again = v?.link.state === "signed_out" && v.user;
    const server = found ?? (v?.server ? { url: v.server.url, name: v.server.name, password: v.server.auth.password, sso: v.server.auth.oidc?.label ?? null } : null);
    const warn = problem ? `<p class="tk-warn" role="alert">${esc(problem)}</p>` : "";
    if (!server) {
      return `
        <form class="tm-form" data-form="probe">
          <b>${esc(t("team.setup.title"))}</b>
          <p class="tk-hint">${esc(t("team.setup.lead"))}</p>
          ${input("url", t("team.setup.address"), `placeholder="https://drift.example.com" spellcheck="false" autocomplete="off" required`)}
          ${warn}
          <button type="submit" class="primary" ${busy ? "disabled" : ""}>${esc(t(busy ? "team.setup.checking" : "team.setup.next"))}</button>
        </form>`;
    }
    const pw = (label: string, isNew: boolean): string => input(isNew ? "newpw" : "pw", label, `type="password" autocomplete="off" required ${isNew ? 'minlength="10"' : ""}`);
    const email = input("email", t("team.in.email"), `type="email" autocomplete="off" spellcheck="false" required`);
    const code = input("code", t("team.in.code"), `spellcheck="false" autocomplete="off" required`);
    const fields = { password: email + pw(t("team.in.password"), false), join: code + input("name", t("team.in.name"), 'maxlength="80" required') + email + pw(t("team.in.newPassword"), true), reset: code + pw(t("team.in.newPassword"), true) }[form];
    const other = (["password", "join", "reset"] as Form[]).filter((f) => f !== form).map((f) => `<button type="button" class="tk-link" data-do="form" data-arg="${f}">${esc(t(`team.in.to.${f}`))}</button>`).join("");
    return `
      <div class="tm-form">
        <b>${esc(server.name)}</b>
        <p class="tk-hint">${esc(server.url)}</p>
        ${again && v?.link.state === "signed_out" ? `<p class="tk-warn">${esc(t(`team.link.${v.link.why}`))}</p>${v.waiting ? `<p class="tk-hint">${esc(t("team.waiting", { n: String(v.waiting) }))}</p>` : ""}` : ""}
        ${server.sso ? `<form data-form="sso">${ssoWaiting ? `<p class="tk-hint">${esc(t("team.in.ssoWait"))}</p><button type="button" class="ghost" data-do="cancel-sso">${esc(t("files.dialogCancel"))}</button>` : `<button type="submit" class="primary" ${busy ? "disabled" : ""}>${esc(t("team.in.sso", { label: server.sso }))}</button>${form === "join" ? `<p class="tk-hint">${esc(t("team.in.ssoCode"))}</p>` : ""}`}</form>` : ""}
        ${server.password && !ssoWaiting ? `<form data-form="${form}">${server.sso ? `<p class="tk-hint">${esc(t("team.in.or"))}</p>` : ""}${fields}${warn}<button type="submit" class="${server.sso ? "ghost" : "primary"}" ${busy ? "disabled" : ""}>${esc(t(`team.in.do.${form}`))}</button></form><div class="tm-links">${other}</div>` : ssoWaiting ? "" : `${code}${warn}`}
        <div class="tm-links"><button type="button" class="tk-link" data-do="other-server">${esc(t("team.in.otherServer"))}</button></div>
      </div>`;
  }

  // ── list ──────────────────────────────────────────────────────────────

  function linkHtml(): string {
    const l = v!.link;
    if (l.state === "online" || l.state === "signed_out") return "";
    const why = l.state === "offline" ? t(`team.link.${l.why}`) : t(`team.link.${l.state}`);
    return `<div class="tm-link" role="status"><span>${esc(why)}${v!.syncedAt && l.state !== "connecting" ? `<small>${esc(t("team.synced", { time: clockTime(v!.syncedAt) }))}</small>` : ""}${v!.waiting ? `<small>${esc(t("team.waiting", { n: String(v!.waiting) }))}</small>` : ""}</span>${l.state === "offline" ? `<button type="button" class="ghost tk-btn" data-do="retry">${esc(t("team.retry"))}</button>` : ""}</div>`;
  }

  function refusedHtml(o: Op): string {
    const w = v!.workspaces.find((x) => x.id === o.workspaceId);
    const task = "taskId" in o ? w?.tasks.find((x) => x.id === o.taskId) : undefined;
    const title = task?.title ?? (o.kind === "task" ? o.body.title : o.kind === "message" ? o.body.text : "");
    const f = o.failed!;
    const cur = f.current;
    const mine = o.kind === "edit" && cur
      ? (Object.keys(o.was) as Array<keyof TeamTask>).filter((k) => cur[k] !== o.was[k]).map((k) => {
          const say = (x: unknown): string => (k === "status" ? status(x as TeamStatus) : k === "assigneeId" ? (x ? nameOf(String(x), w) : t("team.nobody")) : k === "projectId" ? (w?.projects.find((p) => p.id === x)?.name ?? t("team.noProject")) : String(x).slice(0, 160));
          return `<small>${esc(t("team.refused.both", { field: t(`team.field.${k}`), theirs: say(cur[k]), mine: say(o.body[k as keyof typeof o.body]) }))}</small>`;
        }).join("")
      : "";
    const run = o.kind === "run" && cur?.run ? `<small>${esc(t("team.busy", { by: `${nameOf(cur.run.userId, w)} · ${cur.run.agent}` }))}</small>` : "";
    return `
      <div class="tk-need tk-need-need" data-op="${esc(o.id)}">
        <b>${esc(t(`team.refused.${o.kind}`))}</b><span>${esc(title.slice(0, 80))}</span>
        ${mine || run || `<small>${esc(errorText({ error: f.error }))}</small>`}
        <div class="tk-actions"><button type="button" class="primary tk-btn" data-do="again">${esc(t(o.kind === "run" ? "team.takeOver" : o.kind === "edit" ? "team.refused.mine" : "team.retry"))}</button><button type="button" class="ghost tk-btn" data-do="drop">${esc(t(o.kind === "run" ? "team.refused.leave" : "team.refused.drop"))}</button></div>
      </div>`;
  }

  function rowHtml(w: TeamCopy, x: TeamTask): string {
    const run = x.run && isActive(x.run.state) ? `<span class="tk-tone-${RUN_TONE[x.run.state]}">${esc(x.run.agent)} ${esc(t(`team.run.${x.run.state}`))}</span>` : "";
    const on = shown?.kind === "task" && shown.id === x.id;
    return `
      <button type="button" class="tk-row${on ? " on" : ""}" data-task="${esc(x.id)}">
        <span class="tk-row-top"><i class="tk-dot tm-${TONE[x.status]}"></i><b>${esc(x.title)}</b></span>
        <span class="tk-row-sub"><span>${x.number ? `#${x.number}` : esc(t("team.unsent"))}</span><span>${esc(x.assigneeId ? nameOf(x.assigneeId, w) : t("team.nobody"))}</span>${run}</span>
      </button>`;
  }

  const peopleOptions = (w: TeamCopy, now: string | null): string => {
    const gone = now && !people(w).some((m) => m.id === now) ? `<option value="${esc(now)}" selected>${esc(nameOf(now, w))}</option>` : "";
    return `<option value="">${esc(t("team.nobody"))}</option>${gone}${people(w).map((m) => `<option value="${esc(m.id)}"${m.id === now ? " selected" : ""}>${esc(m.name)}${m.id === me() ? ` (${esc(t("team.me"))})` : ""}</option>`).join("")}`;
  };
  const projectOptions = (w: TeamCopy, now: string | null): string =>
    `<option value="">${esc(t("team.noProject"))}</option>${w.projects.filter((p) => !p.archived || p.id === now).map((p) => `<option value="${esc(p.id)}"${p.id === now ? " selected" : ""}>${esc(p.name)}</option>`).join("")}`;

  /** A server from before this existed knows nothing of other services. */
  const outside = (): boolean => Boolean(v?.server?.features?.includes("external"));
  const issues = mountTeamIssues({
    api: window.cursorTerm.issues, space, project, me, online, ask,
    render: () => render(),
    openTask: (id) => show({ kind: "task", id }),
    settings: deps.issueSettings,
    wide: () => Boolean(v?.server?.features?.includes("external-mcp")),
    people: peopleOptions,
  });

  function listHtml(): string {
    if (!v) return "";
    if (!v.server || !v.user || v.link.state === "signed_out" || found) return signInHtml();
    const w = space();
    const unread = v.notices.filter((n) => !n.read).length;
    const head = `
      <div class="tm-head">
        ${v.workspaces.length > 1 ? `<select data-do-change="space" aria-label="${esc(t("team.workspace"))}">${v.workspaces.map((x) => `<option value="${esc(x.id)}"${x.id === w?.id ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select>` : `<b>${esc(w?.name ?? v.server.name)}</b>`}
        <button type="button" class="icon ghost" data-do="news" title="${esc(t("team.news"))}" aria-label="${esc(t("team.news"))}">${icons.inbox(14)}${unread ? `<em>${unread}</em>` : ""}</button>
        <button type="button" class="icon ghost" data-do="space" title="${esc(t("team.space"))}" aria-label="${esc(t("team.space"))}">${icons.settings(14)}</button>
      </div>${linkHtml()}`;
    if (!w) {
      return `${head}<div class="tk-empty"><p>${esc(t(online() ? "team.noSpace" : "team.link.connecting"))}</p>${online() ? `<button type="button" class="ghost" data-do="space">${esc(t("team.space"))}</button>` : ""}</div>`;
    }
    const only = project(w);
    const tasks = w.tasks.filter((x) => (!only || x.projectId === only) && (filter === "closed") === (x.status === "done" || x.status === "cancelled") && (filter !== "mine" || x.assigneeId === me() || (x.requesterId === me() && !x.assigneeId) || x.run?.userId === me()));
    tasks.sort((a, b) => (filter === "closed" ? b.updatedAt - a.updatedAt : STATUSES.indexOf(b.status) - STATUSES.indexOf(a.status) || b.updatedAt - a.updatedAt));
    const on = new Set(v.online[w.id] ?? []);
    const filters: Filter[] = ["mine", "open", "closed", ...(outside() && issues.any(w) ? ["issues" as const] : [])];
    if (!filters.includes(filter)) filter = "mine";
    return `${head}
      <form class="tk-new tm-new" data-form="task">
        <input data-keep="new" maxlength="200" placeholder="${esc(t("team.new"))}" aria-label="${esc(t("team.new"))}" />
        <div class="tk-new-row">
          <label class="tk-chip tk-chip-select"><select data-keep="new-who" aria-label="${esc(t("team.field.assigneeId"))}">${peopleOptions(w, null)}</select></label>
          ${w.projects.length ? `<label class="tk-chip tk-chip-select"><select data-keep="new-project" aria-label="${esc(t("team.field.projectId"))}">${projectOptions(w, only || null)}</select></label>` : ""}
          <button type="submit" class="primary tk-btn">${esc(t("team.add"))}</button>
        </div>
      </form>
      ${v.refused.map(refusedHtml).join("")}
      <div class="ib-seg" role="radiogroup">${filters.map((f) => `<button type="button" role="radio" aria-checked="${f === filter}" class="${f === filter ? "on" : ""}" data-do="filter" data-arg="${f}">${esc(t(`team.filter.${f}`))}</button>`).join("")}</div>
      ${filter === "issues" ? issues.listHtml(w) : `<div class="tk-list" data-scroll="list">${tasks.map((x) => rowHtml(w, x)).join("") || `<div class="tk-empty"><p>${esc(t(`team.empty.${filter}`))}</p></div>`}</div>`}
      <button type="button" class="tm-foot" data-do="space"><i class="tk-dot tm-${on.size ? "ok" : "rest"}"></i><span>${esc(online() ? t("team.online", { n: String(on.size) }) : t("team.offline"))}</span><small>${esc(people(w).filter((m) => on.has(m.id)).map((m) => m.name).join(", "))}</small></button>`;
  }

  // ── one task ──────────────────────────────────────────────────────────

  const section = (title: string, body: string): string => (body ? `<section class="tk-sec"><h3>${esc(title)}</h3>${body}</section>` : "");
  const closeBtn = (): string => `<button type="button" class="icon ghost" data-do="close" aria-label="${esc(t("team.close"))}">${icons.close(14)}</button>`;

  function eventText(w: TeamCopy, a: TeamActivity): string {
    const d = a.data;
    const p: Record<string, string> = { who: who(a.actor), title: d.title ?? "", name: d.name ?? "" };
    if (a.kind === "task.status") Object.assign(p, { from: status(d.from as TeamStatus), to: status(d.to as TeamStatus) });
    if (a.kind === "task.assigned") p.to = d.to ? nameOf(d.to, w) : t("team.nobody");
    if (a.kind === "run.state" || a.kind === "run.started") p.state = t(`team.run.${d.state ?? "working"}`);
    if (a.kind === "member.removed") p.name = nameOf(d.userId ?? null, w);
    return t(`team.log.${a.kind}`, p);
  }
  const eventsHtml = (w: TeamCopy, list: TeamActivity[]): string => (list.length ? `<ul class="tk-events">${list.map((a) => `<li><time>${esc(clockTime(a.at))}</time><span>${esc(eventText(w, a))}</span></li>`).join("")}</ul>` : "");

  function taskHtml(w: TeamCopy, x: TeamTask): string {
    const linked = deps.linkedTask(teamEntryId(x.id));
    const theirs = x.run && x.run.userId !== me() && isActive(x.run.state);
    const said = w.messages.filter((m) => m.taskId === x.id);
    const results = w.results.filter((r) => r.taskId === x.id);
    const log = history?.taskId === x.id ? history.list : w.activity.filter((a) => a.taskId === x.id).reverse();
    return `
      <header class="tk-head">
        <div class="tk-head-row"><div class="tk-crumb"><span>${esc(w.name)}</span><span>${x.number ? `#${x.number}` : esc(t("team.unsent"))}</span></div>${closeBtn()}</div>
        <input class="tm-title" data-keep="title-${x.id}" data-from="${esc(x.title)}" data-field="title" value="${esc(x.title)}" maxlength="200" aria-label="${esc(t("team.field.title"))}" />
        <div class="tm-fields">
          <label class="tk-field"><span>${esc(t("team.field.status"))}</span><select data-field="status">${STATUSES.map((s) => `<option value="${s}"${s === x.status ? " selected" : ""}>${esc(status(s))}</option>`).join("")}</select></label>
          <label class="tk-field"><span>${esc(t("team.field.assigneeId"))}</span><select data-field="assigneeId">${peopleOptions(w, x.assigneeId)}</select></label>
          <label class="tk-field"><span>${esc(t("team.field.projectId"))}</span><select data-field="projectId">${projectOptions(w, x.projectId)}</select></label>
        </div>
      </header>
      <div class="tk-body" data-scroll="task-${x.id}" tabindex="-1">
        <section class="tk-sec">
          ${x.run ? `<p><span class="tk-pill tk-${RUN_TONE[x.run.state]}">${esc(x.run.agent)} · ${esc(t(`team.run.${x.run.state}`))}</span> <small class="tk-hint">${esc(t("team.runBy", { name: nameOf(x.run.userId), time: clockTime(x.run.updatedAt) }))}</small></p>` : ""}
          <div class="tk-actions">
            ${linked ? `<button type="button" class="primary tk-btn" data-do="linked" data-arg="${esc(linked.id)}">${esc(t("team.openMine", { status: linked.status }))}</button>` : x.status === "done" || x.status === "cancelled" ? "" : `<button type="button" class="${theirs ? "ghost" : "primary"} tk-btn" data-do="delegate">${icons.bot(13)} ${esc(t("team.delegate"))}</button>`}
          </div>
          <p class="tk-hint">${esc(t("team.privacy"))}</p>
        </section>
        ${issues.taskHtml(x)}
        <section class="tk-sec"><h3>${esc(t("team.field.body"))}</h3>
          <textarea data-keep="body-${x.id}" data-from="${esc(x.body)}" data-field="body" rows="${Math.min(14, Math.max(3, x.body.split("\n").length + 1))}" placeholder="${esc(t("team.bodyHint"))}">${esc(x.body)}</textarea>
          <p class="tk-hint">${esc(t("team.requester", { name: nameOf(x.requesterId), time: clockTime(x.createdAt) }))}</p>
        </section>
        ${section(t("team.results"), results.map((r) => `
          <div class="tm-said"><div class="tm-said-head"><b>${esc(who(r.actor))}</b><time>${esc(clockTime(r.at))}</time>${r.seq ? "" : `<em>${esc(t("team.unsent"))}</em>`}</div>
          <div class="msg-body md">${renderMarkdown(r.text.replace(/<!--[\s\S]*?-->/g, ""))}</div>
          ${r.files.length ? `<div class="tk-actions">${r.files.map((f) => `<button type="button" class="ghost tk-btn" data-do="file" data-arg="${esc(f.id)}" data-name="${esc(f.name)}" ${r.seq ? "" : "disabled"}>${icons.file(13)} ${esc(f.name)}</button>`).join("")}</div>` : ""}</div>`).join(""))}
        <details class="tk-sec" data-d="result"><summary><h3>${esc(t("team.addResult"))}</h3></summary>
          <form data-form="result"><textarea data-keep="result-${x.id}" rows="3" placeholder="${esc(t("team.resultHint"))}" aria-label="${esc(t("team.addResult"))}"></textarea>
          <div class="tk-actions"><button type="button" class="ghost tk-btn" data-do="pick">${icons.attach(13)} ${esc(t("team.attach"))}</button>${picked.map((f, i) => `<button type="button" class="ghost tk-btn" data-do="unpick" data-arg="${i}">${esc(f.name)} ✕</button>`).join("")}<button type="submit" class="primary tk-btn">${esc(t("team.share"))}</button></div></form></details>
        ${section(t("team.talk"), said.map((m) => `<div class="tm-said"><div class="tm-said-head"><b>${esc(who(m.actor))}</b><time>${esc(clockTime(m.at))}</time>${m.seq ? "" : `<em>${esc(t("team.unsent"))}</em>`}</div><p>${esc(m.text)}</p></div>`).join(""))}
        <details class="tk-sec" data-d="log"><summary><h3>${esc(t("team.history"))}</h3></summary>${eventsHtml(w, log)}${history?.taskId === x.id ? "" : `<button type="button" class="tk-link" data-do="history">${esc(t("team.wholeHistory"))}</button>`}</details>
      </div>
      <form class="tk-say" data-form="say"><textarea data-keep="say-${x.id}" data-talk rows="2" placeholder="${esc(t("team.sayHint"))}" aria-label="${esc(t("team.sayHint"))}"></textarea><button type="submit" class="primary tk-btn">${esc(t("team.say"))}</button></form>`;
  }

  // ── the workspace, the account ────────────────────────────────────────

  function spaceHtml(): string {
    const w = space();
    const off = online() ? "" : "disabled";
    const on = new Set((w && v!.online[w.id]) ?? []);
    const talk = w?.messages.filter((m) => !m.taskId) ?? [];
    return `
      <header class="tk-head"><div class="tk-head-row"><h2>${esc(w?.name ?? v!.server!.name)}</h2>${closeBtn()}</div></header>
      <div class="tk-body" data-scroll="space">
        ${off ? `<p class="tk-hint">${esc(t("team.needOnline"))}</p>` : ""}
        ${w ? section(t("team.members"), `<div class="tk-members">${people(w).map((m) => `
          <div class="tk-member"><i class="tk-dot tm-${on.has(m.id) ? "ok" : "rest"}"></i><span class="tk-member-main"><b>${esc(m.name)}${m.id === me() ? ` (${esc(t("team.me"))})` : ""}</b><small>${esc(m.email)}</small></span><small>${esc(online() ? t(on.has(m.id) ? "team.here" : "team.away") : "")}</small><button type="button" class="ghost tk-btn" data-do="remove" data-arg="${esc(m.id)}" ${off}>${esc(t(m.id === me() ? "team.leave" : "team.remove"))}</button></div>`).join("")}</div>
          <div class="tk-actions"><button type="button" class="primary tk-btn" data-do="invite" ${off}>${esc(t("team.invite"))}</button></div>
          ${invitation ? `<p><code class="tm-code">${esc(invitation.code)}</code> <button type="button" class="tk-link" data-do="copy">${esc(t("team.copy"))}</button><br><small class="tk-hint">${esc(t("team.inviteHint", { url: v!.server!.url, time: clockTime(invitation.expiresAt) }))}</small></p>` : ""}`) : ""}
        ${w ? section(t("team.talkAll"), `${talk.slice(-50).map((m) => `<div class="tm-said"><div class="tm-said-head"><b>${esc(who(m.actor))}</b><time>${esc(clockTime(m.at))}</time>${m.seq ? "" : `<em>${esc(t("team.unsent"))}</em>`}</div><p>${esc(m.text)}</p></div>`).join("")}<form class="tm-row" data-form="say-all"><textarea data-keep="say-all" data-talk rows="1" placeholder="${esc(t("team.sayHint"))}" aria-label="${esc(t("team.sayHint"))}"></textarea><button type="submit" class="ghost tk-btn">${esc(t("team.say"))}</button></form>`) : ""}
        ${w ? section(t("team.projects"), `${w.projects.map((p) => `<div class="tm-row"><span>${esc(p.name)}</span><button type="button" class="ghost tk-btn" data-do="archive" data-arg="${esc(p.id)}" ${off}>${esc(t(p.archived ? "team.restore" : "team.archive"))}</button></div>${outside() && !p.archived ? `<div class="tx-links">${issues.linksHtml(p, off)}</div>` : ""}`).join("")}<form class="tm-row" data-form="project"><input data-keep="project" maxlength="120" placeholder="${esc(t("team.newProject"))}" aria-label="${esc(t("team.newProject"))}" ${off}/><button type="submit" class="ghost tk-btn" ${off}>${esc(t("team.add"))}</button></form>`) : ""}
        ${w ? `<details class="tk-sec" data-d="space-log"><summary><h3>${esc(t("team.history"))}</h3></summary>${eventsHtml(w, w.activity.slice(-100).reverse())}</details>` : ""}
        ${section(t("team.spaces"), `<form class="tm-row" data-form="accept"><input data-keep="accept" spellcheck="false" placeholder="${esc(t("team.in.code"))}" aria-label="${esc(t("team.in.code"))}" ${off}/><button type="submit" class="ghost tk-btn" ${off}>${esc(t("team.accept"))}</button></form><form class="tm-row" data-form="space"><input data-keep="space" maxlength="80" placeholder="${esc(t("team.newSpace"))}" aria-label="${esc(t("team.newSpace"))}" ${off}/><button type="submit" class="ghost tk-btn" ${off}>${esc(t("team.create"))}</button></form>`)}
        ${section(t("team.account"), `
          <p class="tk-hint">${esc(v!.user!.email)} · ${esc(v!.server!.url)}</p>
          <form class="tm-row" data-form="profile"><input data-keep="profile" data-from="${esc(v!.user!.name)}" value="${esc(v!.user!.name)}" maxlength="80" aria-label="${esc(t("team.in.name"))}" ${off}/><button type="submit" class="ghost tk-btn" ${off}>${esc(t("team.rename"))}</button></form>
          <details data-d="pw"><summary class="tk-hint">${esc(t("team.changePassword"))}</summary><form class="tm-row" data-form="change"><input data-keep="oldpw" type="password" autocomplete="off" placeholder="${esc(t("team.oldPassword"))}" aria-label="${esc(t("team.oldPassword"))}"/><input data-keep="nextpw" type="password" minlength="10" required autocomplete="off" placeholder="${esc(t("team.in.newPassword"))}" aria-label="${esc(t("team.in.newPassword"))}"/><button type="submit" class="ghost tk-btn" ${off}>${esc(t("team.change"))}</button></form></details>
          <details data-d="sessions"><summary class="tk-hint" data-do="sessions">${esc(t("team.sessions"))}</summary>${(sessions ?? []).map((s) => `<div class="tm-row"><span>${esc(s.device || "?")}${s.current ? ` (${esc(t("team.thisPc"))})` : ""} <small>${esc(clockTime(s.lastUsedAt))}</small></span>${s.current ? "" : `<button type="button" class="ghost tk-btn" data-do="end-session" data-arg="${esc(s.id)}">${esc(t("team.endSession"))}</button>`}</div>`).join("")}</details>
          <div class="tk-actions"><button type="button" class="ghost tk-btn" data-do="sign-out">${esc(t("team.signOut"))}</button></div>`)}
      </div>`;
  }

  function newsHtml(): string {
    return `
      <header class="tk-head"><div class="tk-head-row"><h2>${esc(t("team.news"))}</h2>${closeBtn()}</div></header>
      <div class="tk-body" data-scroll="news">${v!.notices.map((n) => `
        <button type="button" class="tk-row${n.read ? "" : " on"}" data-do="notice" data-arg="${esc(n.id)}"><span class="tk-row-top"><b>${esc(t(`team.notice.${n.kind}`, { who: nameOf(n.actor.userId, v!.workspaces.find((w) => w.id === n.workspaceId)) }))}</b></span><span class="tk-row-sub"><span class="tk-row-path">${esc(n.text)}</span><span>${esc(clockTime(n.at))}</span></span></button>`).join("") || `<div class="tk-empty"><p>${esc(t("team.noNews"))}</p></div>`}</div>`;
  }

  // ── drawing ───────────────────────────────────────────────────────────

  function render(): void {
    if (!v) return;
    deps.onBadge(v.notices.filter((n) => !n.read).length + v.refused.length);
    if (!active) return;
    paint(listEl, listHtml());
    const w = space();
    const x = shown?.kind === "task" ? w?.tasks.find((k) => k.id === (shown as { id: string }).id) : undefined;
    const ready = v.user && v.link.state !== "signed_out" && !found;
    const html = !ready || !shown ? "" : shown.kind === "space" ? spaceHtml() : shown.kind === "news" ? newsHtml() : shown.kind === "issue" ? (w ? issues.detailHtml(w, closeBtn()) : "") : w && x ? taskHtml(w, x) : "";
    deps.stageHost.classList.toggle("open", Boolean(html));
    if (html) paint(stageEl, html);
    // News about what is on screen has been seen.
    const seen = x && html && online() && document.hasFocus() ? v.notices.filter((n) => !n.read && n.taskId === x.id && !told.has(n.id)).map((n) => n.id) : [];
    if (seen.length) {
      seen.forEach((id) => told.add(id));
      void api.ask("readNotices", { ids: seen });
    }
  }
  function show(next: typeof shown): void {
    if (next?.kind !== "task" || shown?.kind !== "task" || next.id !== shown.id) {
      picked = [];
      history = null;
      invitation = null;
    }
    shown = next;
    render();
  }

  // ── doing ─────────────────────────────────────────────────────────────

  async function ask(what: string, args: unknown = {}): Promise<unknown> {
    const r = await api.ask(what, args);
    if ("error" in r) {
      failed(r);
      return undefined;
    }
    return r.value ?? null;
  }
  async function change(c: Parameters<typeof api.change>[0]): Promise<boolean> {
    const r = await api.change(c);
    if ("error" in r) failed(r);
    return !("error" in r);
  }
  const edit = (id: string, body: Partial<Pick<TeamTask, "title" | "body" | "status" | "assigneeId" | "projectId">>): Promise<boolean> => change({ workspaceId: space()!.id, kind: "edit", taskId: id, body });
  const field = (host: HTMLElement, keep: string): string => host.querySelector<HTMLInputElement>(`[data-keep="${keep}"]`)?.value.trim() ?? "";
  const clear = (host: HTMLElement, ...keeps: string[]): void => keeps.forEach((k) => { const f = host.querySelector<HTMLInputElement>(`[data-keep="${k}"]`); if (f) f.value = ""; });

  async function signIn(how: Parameters<typeof api.signIn>[1]): Promise<void> {
    busy = true;
    problem = "";
    ssoWaiting = how.how === "sso";
    render();
    const r = await api.signIn(found?.url ?? v!.server!.url, how);
    busy = ssoWaiting = false;
    if ("error" in r) problem = r.error === "cancelled" ? "" : errorText(r);
    else {
      found = null;
      form = "password";
      v = await api.state();
    }
    render();
  }

  async function submit(name: string, host: HTMLElement): Promise<void> {
    const w = space();
    switch (name) {
      case "probe": {
        busy = true;
        problem = "";
        const url = field(host, "url");
        render();
        const r = await api.probe(url);
        busy = false;
        if ("error" in r) problem = errorText(r);
        else found = { url: r.url, name: r.info.name, password: r.info.auth.password, sso: r.info.auth.oidc?.label ?? null };
        return render();
      }
      // Passwords are read raw: a space at the end belongs to them.
      case "password": return signIn({ how: "password", email: field(host, "email"), password: raw(host, "pw") });
      case "join": return signIn({ how: "join", code: field(host, "code"), name: field(host, "name"), email: field(host, "email"), password: raw(host, "newpw") });
      case "reset": return signIn({ how: "reset", code: field(host, "code"), password: raw(host, "newpw") });
      case "sso": {
        const code = form === "join" || !v?.server?.auth.password ? field(listEl, "code") : "";
        return signIn({ how: "sso", ...(code ? { code } : {}) });
      }
      case "task": {
        const title = field(host, "new");
        if (!w || !title) return;
        const id = crypto.randomUUID();
        clear(host, "new");
        await change({ workspaceId: w.id, kind: "task", body: { id, title, assigneeId: field(host, "new-who") || null, projectId: field(host, "new-project") || null } });
        if (filter === "closed" || (filter === "mine" && field(host, "new-who") && field(host, "new-who") !== me())) filter = "open";
        return show({ kind: "task", id });
      }
      case "say":
      case "say-all": {
        const id = shown?.kind === "task" && name === "say" ? shown.id : null;
        const keep = id ? `say-${id}` : "say-all";
        const text = field(host, keep);
        if (!w || !text) return;
        clear(host, keep);
        await change({ workspaceId: w.id, kind: "message", body: { id: crypto.randomUUID(), taskId: id, text } });
        return;
      }
      case "result": {
        const id = (shown as { id: string }).id;
        const text = field(host, `result-${id}`);
        if (!w || !text) return;
        if (await change({ workspaceId: w.id, kind: "result", taskId: id, text, files: picked.map((f) => f.path) })) {
          clear(host, `result-${id}`);
          picked = [];
          render();
        }
        return;
      }
      case "project": {
        const n = field(host, "project");
        if (w && n && (await ask("createProject", { workspaceId: w.id, id: crypto.randomUUID(), name: n })) !== undefined) clear(host, "project");
        return;
      }
      case "space": {
        const n = field(host, "space");
        const id = crypto.randomUUID();
        if (n && (await ask("createWorkspace", { id, name: n })) !== undefined) {
          clear(host, "space");
          pickSpace(id);
        }
        return;
      }
      case "accept": {
        const code = field(host, "accept");
        if (code && (await ask("accept", { code })) !== undefined) clear(host, "accept");
        return;
      }
      case "profile": {
        const n = field(host, "profile");
        if (n && n !== v!.user!.name) await ask("profile", { name: n });
        return;
      }
      case "change": {
        const r = await ask("password", { old: raw(host, "oldpw"), next: raw(host, "nextpw") });
        if (r === undefined) return;
        clear(host, "oldpw", "nextpw");
        showToast(t("team.passwordChanged"), "ok");
        return;
      }
    }
  }
  const raw = (host: HTMLElement, keep: string): string => host.querySelector<HTMLInputElement>(`[data-keep="${keep}"]`)?.value ?? "";

  function pickSpace(id: string): void {
    spaceId = id;
    try {
      localStorage.setItem(SPACE_KEY, id);
    } catch {
      /* no storage */
    }
    if (shown?.kind === "task" || shown?.kind === "issue") shown = null;
    invitation = null;
    render();
  }

  async function act(what: string, arg: string, el: HTMLElement): Promise<void> {
    const w = space();
    const x = shown?.kind === "task" ? w?.tasks.find((k) => k.id === (shown as { id: string }).id) : undefined;
    const op = el.closest<HTMLElement>("[data-op]")?.dataset.op;
    if (what === "tx-look") shown = { kind: "issue" };
    if (issues.act(what, arg, stageEl)) return;
    switch (what) {
      case "form": form = arg as Form; problem = ""; return render();
      case "other-server":
        if (v?.server && !found) {
          if (v.waiting && !(await askFsConfirm({ title: t("team.in.otherServer"), body: t("team.signOutWaiting", { n: String(v.waiting) }), okLabel: t("team.signOut"), cancelLabel: t("files.dialogCancel"), danger: true }))) return;
          await api.signOut(true);
          v = await api.state();
        }
        found = null;
        problem = "";
        return render();
      case "cancel-sso": return api.cancelSignIn();
      case "retry": return api.refresh();
      case "filter": filter = arg as Filter; return render();
      case "again": case "drop": if (op) await api.settle(op, what === "again"); return;
      case "news":
        show(shown?.kind === "news" ? null : { kind: "news" });
        return;
      case "space": return show(shown?.kind === "space" ? null : { kind: "space" });
      case "close": return show(null);
      case "notice": {
        const n = v!.notices.find((k) => k.id === arg);
        if (!n) return;
        if (!n.read && online()) void api.ask("readNotices", { ids: [n.id] });
        if (n.taskId) open(n.workspaceId, n.taskId);
        return;
      }
      case "linked": return deps.openTask(arg);
      case "delegate": {
        if (!w || !x) return;
        // The folder this computer used last for the same project. It is known here only.
        const before = issues.dirOf(x) || (x.projectId ?w.tasks.filter((k) => k.projectId === x.projectId).map((k) => deps.linkedTask(teamEntryId(k.id))?.dir).find(Boolean) : undefined);
        // The team has only the title unless somebody shared more. The rest is read with the own account, on this computer.
        const own = x.external && !x.body.trim() ? await window.cursorTerm.issues.call("prepare", { ref: x.external, comments: false, files: [] }) : null;
        if (own && "error" in own && own.error !== "linked") showToast(t("tx.unread"), "info", { detail: issueError(own.error, own.detail) });
        return deps.delegate({
          goal: own && "goal" in own ? own.goal : teamGoal(x, getLocale() !== "en"),
          ...(before ? { cwd: before } : {}),
          origin: originOf(w, x, crypto.randomUUID()),
        });
      }
      case "file": {
        const r = await api.download({ workspaceId: w!.id, fileId: arg, name: el.dataset.name ?? "file" });
        if ("error" in r) {
          if (r.error !== "cancelled") failed(r);
        } else showToast(t("team.saved"), "ok", { detail: r.path });
        return;
      }
      case "pick": picked = [...picked, ...(await window.cursorTerm.tasks.pickFiles())]; return render();
      case "unpick": picked = picked.filter((_, i) => i !== Number(arg)); return render();
      case "history": {
        const list = x && ((await ask("history", { workspaceId: w!.id, taskId: x.id })) as TeamActivity[] | undefined);
        if (x && list) history = { taskId: x.id, list };
        return render();
      }
      case "invite": invitation = ((await ask("invite", { workspaceId: w!.id })) as typeof invitation) ?? null; return render();
      case "copy": await navigator.clipboard.writeText(invitation!.code); return void showToast(t("team.copied"), "ok");
      case "remove": {
        const mine = arg === me();
        if (await askFsConfirm({ title: t(mine ? "team.leave" : "team.remove"), body: t(mine ? "team.leaveBody" : "team.removeBody", { name: nameOf(arg), space: w!.name }), okLabel: t(mine ? "team.leave" : "team.remove"), cancelLabel: t("files.dialogCancel"), danger: true })) await ask("removeMember", { workspaceId: w!.id, userId: arg });
        return;
      }
      case "archive": {
        const p = w!.projects.find((k) => k.id === arg)!;
        await ask("editProject", { workspaceId: w!.id, id: p.id, version: p.version, archived: !p.archived });
        return;
      }
      case "sessions": sessions = ((await ask("sessions")) as SessionInfo[] | undefined) ?? sessions; return render();
      case "end-session":
        if ((await ask("endSession", { id: arg })) !== undefined) sessions = sessions?.filter((s) => s.id !== arg) ?? null;
        return render();
      case "sign-out":
        if (!(await askFsConfirm({ title: t("team.signOut"), body: v!.waiting ? t("team.signOutWaiting", { n: String(v!.waiting) }) : t("team.signOutBody"), okLabel: t("team.signOut"), cancelLabel: t("files.dialogCancel"), danger: v!.waiting > 0 }))) return;
        shown = null;
        return api.signOut(false);
    }
  }

  for (const host of [listEl, stageEl]) {
    host.addEventListener("click", (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>("[data-do],[data-task]");
      if (!el) return;
      if (el.dataset.task) return show({ kind: "task", id: el.dataset.task });
      void act(el.dataset.do!, el.dataset.arg ?? "", el);
    });
    host.addEventListener("submit", (e) => {
      e.preventDefault();
      const f = (e.target as HTMLElement).closest<HTMLElement>("[data-form]");
      if (f && !busy) void submit(f.dataset.form!, f);
    });
    host.addEventListener("change", (e) => {
      const el = e.target as HTMLSelectElement;
      if (el.dataset.doChange === "space") return pickSpace(el.value);
      if (el.dataset.tx) return issues.changed(el as unknown as HTMLInputElement);
      const name = el.dataset.field as "title" | "body" | "status" | "assigneeId" | "projectId" | undefined;
      if (!name || shown?.kind !== "task") return;
      const value = name === "title" ? el.value.trim() : el.value;
      if (name === "title" && !value) return;
      if (el.dataset.from !== undefined) el.dataset.from = el.value;
      void edit(shown.id, { [name]: name === "assigneeId" || name === "projectId" ? value || null : value });
    });
    host.addEventListener("input", (e) => {
      issues.typed(e.target as HTMLInputElement);
      if ((e.target as HTMLElement).matches("[data-talk]")) growField(e.target as HTMLTextAreaElement, TALK_MAX);
    });
    host.addEventListener("keydown", (e) => {
      const el = e.target as HTMLElement;
      // A message goes with Enter, as everywhere; a result is a text of its own and keeps its lines.
      if (el.matches("[data-talk]") && sends(e)) { e.preventDefault(); if (!e.repeat) el.closest("form")?.requestSubmit(); }
      else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && el.tagName === "TEXTAREA") el.closest("form")?.requestSubmit();
      else if (e.key === "Enter" && el.classList.contains("tm-title")) el.blur();
    });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && active && shown && stageEl.contains(document.activeElement)) show(null);
  });

  function open(workspaceId: string, taskId: string | null): void {
    deps.show();
    if (workspaceId !== spaceId) pickSpace(workspaceId);
    if (taskId) show({ kind: "task", id: taskId });
  }

  api.onChanged((next) => {
    v = next;
    render();
    deps.onProject();
  });
  api.onFocus((p) => open(p.workspaceId, p.taskId));
  void api.state().then((s) => {
    v = s;
    render();
    deps.onProject();
  });

  function projects(): ProjectSource | null {
    const w = space();
    if (!w || !v?.user || v.link.state === "signed_out" || !w.projects.length) return null;
    return {
      rows: () => w.projects.filter((p) => !p.archived).map((p) => {
        const own = w.tasks.filter((x) => x.projectId === p.id);
        return {
          id: p.id, name: p.name, path: "",
          // In review and asked for by this user: they are the one to look at it.
          need: own.filter((x) => x.status === "review" && x.requesterId === me()).length,
          live: own.filter((x) => x.status === "doing" || (x.run && isActive(x.run.state))).length,
        };
      }),
      current: () => project(w),
      pick: pickProject,
      add: () => { if (shown?.kind !== "space") show({ kind: "space" }); },
    };
  }

  return {
    projects,
    projectOfEntry(entryId) {
      for (const w of v?.workspaces ?? []) {
        const x = w.tasks.find((k) => teamEntryId(k.id) === entryId);
        if (x) return x.projectId ?? "";
      }
      return null;
    },
    setActive(on) {
      active = on;
      deps.stageHost.classList.toggle("hidden", !on);
      render();
    },
    open,
    configured: () => Boolean(v?.server),
    refreshLinked: () => { if (shown?.kind === "task") render(); },
    relabel() {
      for (const h of [listEl, stageEl]) delete (h as { drawn?: string }).drawn;
      render();
    },
  };
}
