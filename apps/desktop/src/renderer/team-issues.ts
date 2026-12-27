/**
 * Work of other services in a team's workspace. The team server knows which projects belong together and which
 * issue a task stands for; everything else is read by each member with their own connection.
 */
import type { IssuesBridge } from "../../electron/preload";
import { isMcp, refOf, SERVICE_NAMES, sharedRef, type Issue, type IssueList, type IssueProject, type IssuesView } from "../shared/issues.js";
import type { ExternalProject, TeamCopy, TeamProject, TeamTask } from "../shared/team-sync.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { whoOfIssue } from "./issues-format.js";
import { errorText } from "./issues-pane.js";
import { ago, esc } from "./tasks-format.js";
import { showToast } from "./toast.js";

type Deps = {
  api: IssuesBridge;
  space: () => TeamCopy | undefined;
  /** Team project on screen; "" = all. */
  project: () => string;
  me: () => string;
  online: () => boolean;
  /** Asks the server; undefined when it refused (the user has been told). */
  ask: (what: string, args: unknown) => Promise<unknown>;
  render: () => void;
  openTask: (id: string) => void;
  settings: () => void;
  /** The server knows the services that came later as well. */
  wide: () => boolean;
  people: (w: TeamCopy, now: string | null) => string;
};
const same = (a: ExternalProject, b: Pick<ExternalProject, "service" | "site" | "id">): boolean => a.service === b.service && a.site === b.site && a.id === b.id;

export function mountTeamIssues(deps: Deps) {
  let view: IssuesView | null = null;
  let found: IssueList | null = null;
  /** What `found` answers. */
  let shownFor = "";
  let loading = false;
  let asked = 0;
  let person = "";
  let openOnly = true;
  let words = "";
  let at: Issue | null = null;
  let body: string | null = null;
  let problem = "";
  let busy = false;
  /** The user lets everyone in the workspace read the description too. */
  let withBody = false;
  /** Choosing a project of another service for a team project. */
  let linking: { projectId: string; connectionId: string; list: IssueProject[] | null; error: string } | null = null;
  let typing = 0;

  const projects = (w: TeamCopy): TeamProject[] => w.projects.filter((p) => !p.archived && (!deps.project() || p.id === deps.project()));
  const links = (w: TeamCopy): ExternalProject[] => projects(w).flatMap((p) => p.links ?? []).filter((l, i, all) => all.findIndex((k) => same(k, l)) === i);
  const taskOf = (w: TeamCopy, uid: string): TeamTask | undefined => w.tasks.find((x) => x.external?.uid === uid);
  const place = (l: Pick<ExternalProject, "service" | "name" | "key">): string => `${SERVICE_NAMES[l.service]} · ${l.name || l.key}`;

  async function load(o: { more?: boolean; fresh?: boolean } = {}): Promise<void> {
    const w = deps.space();
    if (!w) return;
    const list = links(w);
    shownFor = keyOf(w);
    const mine = ++asked;
    if (!list.length) {
      found = null;
      loading = false;
      return deps.render();
    }
    loading = true;
    deps.render();
    const r = await deps.api.call("list", {
      scope: "project", open: openOnly, text: words, fresh: o.fresh === true, ...(o.more && found ? { cursor: found.next } : {}),
      projects: list.map((l) => ({ service: l.service, site: l.site, project: { id: l.id, key: l.key, name: l.name, url: l.url } })),
    });
    if (mine !== asked) return;
    loading = false;
    const seen = new Set(o.more ? found?.issues.map((x) => x.uid) : []);
    found = o.more && found ? { ...r, issues: [...found.issues, ...r.issues.filter((x) => !seen.has(x.uid))] } : r;
    deps.render();
  }
  const keyOf = (w: TeamCopy): string => JSON.stringify([w.id, links(w), openOnly, words, view?.connections.map((c) => [c.id, c.state])]);

  function listHtml(w: TeamCopy): string {
    if (shownFor !== keyOf(w) && !loading) queueMicrotask(() => void load());
    const list = links(w);
    if (!list.length) return `<div class="tk-empty"><p>${esc(t("tx.none"))}</p><button type="button" class="ghost" data-do="space">${esc(t("ext.link"))}</button></div>`;
    const names = [...new Set((found?.issues ?? []).flatMap((x) => x.people.map((p) => p.name)))].sort();
    const rows = (found?.issues ?? []).filter((x) => (!person || (person === "me" ? x.mine : person === "none" ? !x.people.length : x.people.some((p) => `=${p.name}` === person))));
    const wrong = (found?.problems ?? []).map((p) => `<p class="tk-warn xi-problem">${esc(t("ext.failed", { name: `${SERVICE_NAMES[p.service]} (${p.site.replace(/^https?:\/\//, "")})`, why: errorText(p.error, p.detail) }))}${["auth", "no_gh", "not_connected"].includes(p.error) ? ` <button type="button" class="tk-link" data-do="tx-settings">${esc(t("ext.connect"))}</button>` : ""}</p>`).join("");
    const option = (k: string, l: string): string => `<option value="${esc(k)}"${k === person ? " selected" : ""}>${esc(l)}</option>`;
    return `
      <div class="tx-bar">
        <select data-tx="person" aria-label="${esc(t("ext.f.people"))}">${option("", t("tx.everyone"))}${option("me", t("ext.mine"))}${option("none", t("ext.nobody"))}${names.map((n) => option(`=${n}`, n)).join("")}</select>
        <select data-tx="open" aria-label="${esc(t("ext.state"))}"><option value="1"${openOnly ? " selected" : ""}>${esc(t("ext.open"))}</option><option value=""${openOnly ? "" : " selected"}>${esc(t("ext.closed"))}</option></select>
        <button type="button" class="icon ghost" data-do="tx-refresh" title="${esc(t("ext.refresh"))}" aria-label="${esc(t("ext.refresh"))}">${icons.refresh(13)}</button>
        <label class="tv-search">${icons.search(13)}<input type="search" data-keep="tx-find" data-tx="find" placeholder="${esc(t("ext.find"))}" aria-label="${esc(t("ext.find"))}" spellcheck="false" /></label>
      </div>${wrong}
      <div class="tk-list" data-scroll="issues">${rows.map((x) => {
        const task = taskOf(w, x.uid);
        return `<button type="button" class="tk-row${at?.uid === x.uid ? " on" : ""}" data-do="tx-look" data-arg="${esc(x.uid)}">
          <span class="tk-row-top"><i class="tk-dot tm-${x.state.group === "done" ? "ok" : x.state.group === "doing" ? "work" : "rest"}"></i><b>${esc(x.key)} ${esc(x.title)}</b></span>
          <span class="tk-row-sub"><span>${esc(x.state.name)}</span><span>${esc(whoOfIssue(x))}</span>${task ? `<span class="tk-tone-ok">${esc(t("tx.has", { n: task.number ? `#${task.number}` : "" }))}</span>` : ""}</span></button>`;
      }).join("") || `<div class="tk-empty"><p>${esc(t(loading || !found ? "ext.loading" : "ext.none"))}</p></div>`}
      ${found && Object.keys(found.next).length ? `<button type="button" class="ghost tk-btn" data-do="tx-more"${loading ? " disabled" : ""}>${esc(t("ext.more"))}</button>` : ""}</div>`;
  }

  const named = (x: Issue): string => `${x.key} ${x.title}`.replace(/\s+/g, " ").trim().slice(0, 200);
  /** One issue: what it says, and making a team task of it. */
  function detailHtml(w: TeamCopy, close: string): string {
    if (!at) return "";
    const x = at;
    const task = taskOf(w, x.uid);
    const here = w.projects.filter((p) => !p.archived && p.links?.some((l) => same(l, { service: x.service, site: x.site, id: x.project.id })));
    const facts: Array<[string, string]> = [["state", x.state.name], ["priority", x.priority], ["due", x.due], ["people", whoOfIssue(x)], ["labels", x.labels.join(", ")], ["project", place({ service: x.service, ...x.project })], ["updated", ago(x.updatedAt)]];
    const off = deps.online() && body !== null && !busy ? "" : " disabled";
    return `
      <header class="tk-head"><div class="tk-head-row"><div class="tk-crumb"><span>${esc(w.name)}</span><span>${esc(x.key)}</span></div>${close}</div><h2 class="xi-title">${esc(x.title)}</h2></header>
      <div class="tk-body" data-scroll="issue-${esc(x.uid)}" tabindex="-1">
        <section class="tk-sec"><dl class="tk-meta">${facts.filter(([, v]) => v).map(([k, v]) => `<dt>${esc(t(`ext.f.${k}`))}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
          <div class="tk-actions">${task ? `<button type="button" class="primary tk-btn" data-do="tx-task" data-arg="${esc(task.id)}">${esc(t("tx.open"))}</button>` : ""}<button type="button" class="ghost tk-btn" data-do="tx-url" data-arg="${esc(x.url)}">${esc(t("ext.original"))}</button></div></section>
        ${problem ? `<p class="tk-warn">${esc(problem)}</p>` : ""}
        ${task ? "" : `<section class="tk-sec"><h3>${esc(t("tx.make"))}</h3><div class="tm-fields">
          <label class="tk-field"><span>${esc(t("tx.title"))}</span><input data-keep="tx-title-${esc(x.uid)}" data-from="${esc(named(x))}" maxlength="200" value="${esc(named(x))}" /></label>
          <label class="tk-field"><span>${esc(t("team.field.assigneeId"))}</span><select data-keep="tx-who-${esc(x.uid)}">${deps.people(w, x.mine ? deps.me() : null)}</select></label>
          ${here.length > 1 ? `<label class="tk-field"><span>${esc(t("team.field.projectId"))}</span><select data-keep="tx-project-${esc(x.uid)}">${here.map((p) => `<option value="${esc(p.id)}"${p.id === deps.project() ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>` : ""}</div>
          <p class="tk-hint">${esc(t("tx.shares", { place: place({ service: x.service, ...x.project }) }))}</p>
          ${body?.trim() ? `<label class="tk-check"><input type="checkbox" data-tx="body"${withBody ? " checked" : ""} />${esc(t("tx.withBody"))}</label>` : ""}
          <p class="tk-hint">${esc(t(withBody ? "tx.bodyShared" : "tx.bodyKept"))}</p>
          <div class="tk-actions"><button type="button" class="primary tk-btn" data-do="tx-make"${off}>${esc(t("tx.make"))}</button></div></section>`}
        <section class="tk-sec"><h3>${esc(t("ext.body"))}</h3>${body === null ? (problem ? "" : `<p class="tk-hint">${esc(t("ext.loading"))}</p>`) : body.trim() ? `<p class="tx-body">${esc(body)}</p>` : `<p class="tk-hint">${esc(t("ext.noBody"))}</p>`}</section>
      </div>`;
  }

  /** Under a project in the workspace's drawer: which projects elsewhere belong to it. */
  function linksHtml(p: TeamProject, off: string): string {
    const rows = (p.links ?? []).map((l, i) => `<div class="tm-row tx-link"><span>${esc(place(l))}<small>${esc(l.site.replace(/^https?:\/\//, ""))}</small></span><button type="button" class="icon ghost" data-do="tx-unlink" data-arg="${esc(p.id)} ${i}" title="${esc(t("ext.set.removeLink"))}" aria-label="${esc(t("ext.set.removeLink"))}" ${off}>${icons.trash(13)}</button></div>`).join("");
    if (linking?.projectId !== p.id) return `${rows}<button type="button" class="tk-link tx-add" data-do="tx-link" data-arg="${esc(p.id)}" ${off}>${esc(t("tx.link"))}</button>`;
    const have = linking.list?.filter((k) => !p.links?.some((l) => same(l, { ...conn()!, id: k.id })));
    return `${rows}<div class="xi-find">
      ${usable().length > 1 ? `<select data-tx="connection" aria-label="${esc(t("ext.set.service"))}">${usable().map((c) => `<option value="${esc(c.id)}"${c.id === linking!.connectionId ? " selected" : ""}>${esc(`${SERVICE_NAMES[c.service]} · ${c.account.name}`)}</option>`).join("")}</select>` : ""}
      <label class="tv-search">${icons.search(13)}<input type="search" data-keep="tx-projects" data-tx="projects" placeholder="${esc(t("ext.set.findProject"))}" aria-label="${esc(t("ext.set.findProject"))}" spellcheck="false" /></label>
      ${linking.error ? `<p class="tk-warn">${esc(linking.error)}</p>` : !have ? `<p class="tk-hint">${esc(t("ext.loading"))}</p>` : have.length ? `<ul class="xi-found">${have.slice(0, 50).map((k) => `<li><button type="button" class="ghost" data-do="tx-add" data-arg="${esc(k.id)}"><b>${esc(k.name)}</b>${k.key !== k.name ? `<small>${esc(k.key)}</small>` : ""}</button></li>`).join("")}</ul>` : `<p class="tk-hint">${esc(t("ext.none"))}</p>`}
      <button type="button" class="tk-link" data-do="tx-cancel">${esc(t("files.dialogCancel"))}</button></div>`;
  }
  /** An older server refuses what it does not know. */
  const usable = (): IssuesView["connections"] => view?.connections.filter((c) => !isMcp(c.service) || c.service === "asana" || deps.wide()) ?? [];
  const conn = () => view?.connections.find((c) => c.id === linking?.connectionId);

  /** On a team task that stands for an issue. */
  const taskHtml = (x: TeamTask): string => (x.external ? `<section class="tk-sec"><h3>${esc(t("ext.title"))}</h3><p>${esc(x.external.key)}<br><small class="tk-hint">${esc(place({ service: x.external.service, ...x.external.project }))}</small></p><div class="tk-actions"><button type="button" class="ghost tk-btn" data-do="tx-url" data-arg="${esc(x.external.url)}">${esc(t("ext.original"))}</button></div><p class="tk-hint">${esc(t("tx.report"))}</p></section>` : "");

  async function find(text: string): Promise<void> {
    const l = linking;
    if (!l) return;
    const r = await deps.api.call("projects", l.connectionId, text);
    if (linking !== l) return;
    linking = "ok" in r ? { ...l, list: r.projects, error: "" } : { ...l, error: errorText(r.error, r.detail) };
    deps.render();
  }
  async function look(uid: string): Promise<void> {
    const x = found?.issues.find((k) => k.uid === uid);
    if (!x) return;
    at = x;
    body = null;
    withBody = false;
    problem = "";
    deps.render();
    const r = await deps.api.call("look", refOf(x));
    if (at?.uid !== uid) return;
    if ("error" in r) problem = errorText(r.error, r.detail);
    else {
      at = r.issue;
      body = r.issue.body;
    }
    deps.render();
  }
  async function make(host: HTMLElement): Promise<void> {
    const w = deps.space();
    if (!w || !at || body === null || busy) return;
    const x = at;
    const value = (keep: string): string => host.querySelector<HTMLSelectElement>(`[data-keep="${CSS.escape(`${keep}-${x.uid}`)}"]`)?.value ?? "";
    const home = w.projects.find((p) => p.id === (value("tx-project") || deps.project()) && p.links?.some((l) => same(l, { ...x, id: x.project.id }))) ?? w.projects.find((p) => !p.archived && p.links?.some((l) => same(l, { ...x, id: x.project.id })));
    const title = (host.querySelector<HTMLInputElement>(`[data-keep="${CSS.escape(`tx-title-${x.uid}`)}"]`)?.value ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    if (!title) return;
    busy = true;
    deps.render();
    const r = (await deps.ask("importTask", {
      workspaceId: w.id,
      body: { id: crypto.randomUUID(), title, body: withBody ? body.slice(0, 100_000) : "", projectId: home?.id ?? null, assigneeId: value("tx-who") || null, external: sharedRef(x) },
    })) as TeamTask | undefined;
    busy = false;
    if (r) {
      showToast(t("tx.made", { n: String(r.number) }), "ok");
      return deps.openTask(r.id);
    }
    deps.render();
  }
  const saveLinks = (p: TeamProject, next: ExternalProject[]): Promise<unknown> => deps.ask("editProject", { workspaceId: deps.space()!.id, id: p.id, version: p.version, links: next });

  /** True when the click was meant for this part. */
  function act(what: string, arg: string, host: HTMLElement): boolean {
    if (!what.startsWith("tx-")) return false;
    const w = deps.space();
    switch (what) {
      case "tx-settings": deps.settings(); break;
      case "tx-refresh": void load({ fresh: true }); break;
      case "tx-more": void load({ more: true }); break;
      case "tx-look": void look(arg); break;
      case "tx-url": if (/^https?:\/\//i.test(arg)) void window.cursorTerm.openExternal(arg); break;
      case "tx-task": deps.openTask(arg); break;
      case "tx-make": void make(host); break;
      case "tx-cancel": linking = null; deps.render(); break;
      case "tx-link": {
        const c = usable()[0];
        if (!c) { deps.settings(); break; }
        linking = { projectId: arg, connectionId: c.id, list: null, error: "" };
        deps.render();
        void find("");
        break;
      }
      case "tx-add": {
        const p = w?.projects.find((k) => k.id === linking?.projectId);
        const k = linking?.list?.find((l) => l.id === arg);
        const c = conn();
        if (!p || !k || !c) break;
        linking = null;
        void saveLinks(p, [...(p.links ?? []), { service: c.service, site: c.site, id: k.id, key: k.key, name: k.name, url: k.url }]).then(deps.render);
        break;
      }
      case "tx-unlink": {
        const [id, i] = arg.split(" ");
        const p = w?.projects.find((k) => k.id === id);
        if (p) void saveLinks(p, (p.links ?? []).filter((_, n) => n !== Number(i)));
      }
    }
    return true;
  }
  function changed(el: HTMLInputElement): void {
    switch (el.dataset.tx) {
      case "person": person = el.value; return deps.render();
      case "open": openOnly = el.value === "1"; found = null; return void load();
      case "body": withBody = el.checked; return deps.render();
      case "connection": linking = { ...linking!, connectionId: el.value, list: null, error: "" }; deps.render(); return void find("");
    }
  }
  function typed(el: HTMLInputElement): void {
    if (el.dataset.tx !== "find" && el.dataset.tx !== "projects") return;
    window.clearTimeout(typing);
    typing = window.setTimeout(() => {
      if (el.dataset.tx === "projects") return void find(el.value.trim());
      words = el.value.trim();
      void load();
    }, 600);
  }

  const take = (v: IssuesView): void => { view = v; deps.render(); };
  deps.api.onChanged(take);
  void deps.api.call("state").then(take);
  /** Folder of this computer that the issue's project is linked to. */
  const dirOf = (x: TeamTask): string => view?.links.find((l) => l.project.id === x.external?.project.id && view!.connections.some((c) => c.id === l.connectionId && c.service === x.external!.service && c.site === x.external!.site))?.dir ?? "";
  return { dirOf, listHtml, detailHtml, linksHtml, taskHtml, act, changed, typed, any: (w: TeamCopy): boolean => links(w).length > 0 || Boolean(view?.connections.length) };
}
