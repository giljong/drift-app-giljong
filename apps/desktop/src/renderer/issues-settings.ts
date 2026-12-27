/** Settings › External issues: who is signed in where, and which project belongs to which folder. */
import type { IssuesBridge } from "../../electron/preload";
import { CALLBACK_URL, ISSUE_SERVICES, isMcp, OWN_APP, SERVICE_CAN, SERVICE_NAMES, SERVICE_SITES, slackManifest, SYNC_MODES, tokenPage, type IssueConnection, type IssueLink, type IssueProject, type IssueService, type IssueState, type IssuesView, type McpService } from "../shared/issues.js";
import { askFsConfirm } from "./files-tree.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { errorText } from "./issues-pane.js";
import { esc } from "./tasks-format.js";
import { showToast } from "./toast.js";

export function mountIssuesSettings(host: HTMLElement, api: IssuesBridge, deps: { projects: () => Array<{ dir: string; name: string }>; pickFolder: () => Promise<string | null> }) {
  let v: IssuesView | null = null;
  /** The form for a connection: a new one, or an old one to sign in to again. */
  let form: { id?: string; service: IssueService; gh: boolean; error: string; busy: boolean } | null = null;
  /** The connection a project is being chosen for. */
  let linking: { id: string; list: IssueProject[] | null; error: string } | null = null;
  const states = new Map<string, IssueState[]>();
  const day = (ms: number): string => new Date(ms).toLocaleDateString();
  const options = (items: Array<[string, string]>, now: string): string => items.map(([k, l]) => `<option value="${esc(k)}"${k === now ? " selected" : ""}>${esc(l)}</option>`).join("");

  function formHtml(): string {
    if (!form) return "";
    const s = form.service;
    const old = v?.connections.find((c) => c.id === form!.id);
    const gh = s === "github" && v?.gh;
    if (isMcp(s)) return mcpHtml(s, old);
    return `<form class="tk-profile xi-form" data-xs-form>
      <label class="tk-field"><span>${esc(t("ext.set.service"))}</span>${old ? `<output>${SERVICE_NAMES[s]}</output>` : `<select data-xs="service">${options(ISSUE_SERVICES.map((k) => [k, SERVICE_NAMES[k]]), s)}</select>`}</label>
      <label class="tk-field"><span>${esc(t("ext.set.site"))}</span>${old || !SERVICE_CAN[s].selfHosted ? `<output>${esc((old?.site ?? SERVICE_SITES[s]).replace(/^https?:\/\//, ""))}</output>` : `<input name="site" spellcheck="false" placeholder="${esc(t(`ext.set.siteHint.${s}`))}" />`}</label>
      ${s === "jira" && !old?.own ? `<label class="tk-field"><span>${esc(t("ext.set.email"))}</span><input name="email" type="email" autocomplete="off" value="${esc(old?.email ?? "")}" /></label>` : ""}
      ${gh ? `<label class="tk-check"><input type="checkbox" data-xs="gh"${form.gh ? " checked" : ""} />${esc(t("ext.set.gh"))}</label>` : ""}
      ${gh && form.gh ? "" : `<label class="tk-field"><span>${esc(t("ext.set.token"))}</span><input name="token" type="password" autocomplete="off" spellcheck="false" placeholder="${old?.auth === "token" ? esc(t("ext.set.tokenKept")) : ""}" /></label>
      <button type="button" class="ghost tk-btn" data-xs="make">${esc(t("ext.set.makeToken"))}</button>
      <small>${esc(t(`ext.set.scope.${s}`))}</small>`}
      <label class="tk-check"><input type="checkbox" name="write"${old?.write ? " checked" : ""} />${esc(t("ext.set.write"))}</label>
      <small>${esc(t("ext.set.writeHint"))}</small>
      ${form.error ? `<small class="tk-warn" role="alert">${esc(form.error)}</small>` : ""}
      <button type="submit" class="primary tk-btn"${form.busy ? " disabled" : ""}>${esc(t(form.busy ? "ext.set.connecting" : "ext.set.connect"))}</button>
      <button type="button" class="ghost tk-btn" data-xs="cancel">${esc(t("files.dialogCancel"))}</button>
    </form>`;
  }

  /** Signing in at the service itself. Where it wants an app made first, the steps for that. */
  function mcpHtml(s: McpService, old?: IssueConnection): string {
    const app = OWN_APP[s];
    return `<form class="tk-profile xi-form" data-xs-form>
      <label class="tk-field"><span>${esc(t("ext.set.service"))}</span>${old ? `<output>${SERVICE_NAMES[s]}</output>` : `<select data-xs="service">${options(ISSUE_SERVICES.map((k) => [k, SERVICE_NAMES[k]]), s)}</select>`}</label>
      <small>${esc(t(`ext.set.mcp.${s}`))}</small>
      ${s === "slack" ? `<label class="tk-check"><input type="checkbox" name="dm"${old?.dm ? " checked" : ""} />${esc(t("ext.set.dm"))}</label>` : ""}
      <label class="tk-check"><input type="checkbox" name="write"${old?.write ? " checked" : ""} />${esc(t("ext.set.write"))}</label>
      <small>${esc(t("ext.set.writeHint"))}</small>
      ${app ? `<ol class="xi-steps">${[1, 2, 3].map((n) => `<li>${esc(t(`ext.set.app.${s}.${n}`))}</li>`).join("")}</ol>
      <div class="tk-actions"><button type="button" class="ghost tk-btn" data-xs="make">${esc(t("ext.set.app.open"))}</button>${s === "slack" ? `<button type="button" class="ghost tk-btn" data-xs="manifest">${esc(t("ext.set.app.manifest"))}</button>` : ""}<button type="button" class="ghost tk-btn" data-xs="callback" title="${esc(CALLBACK_URL)}">${esc(t("ext.set.app.callback"))}</button></div>
      <label class="tk-field"><span>Client ID</span><input name="clientId" autocomplete="off" spellcheck="false" value="${esc(old?.clientId ?? "")}" /></label>
      ${app.secret ? `<label class="tk-field"><span>Client secret</span><input name="clientSecret" type="password" autocomplete="off" spellcheck="false" placeholder="${old?.clientId ? esc(t("ext.set.tokenKept")) : ""}" /></label>` : ""}` : ""}
      ${form!.error ? `<small class="tk-warn" role="alert">${esc(form!.error)}</small>` : ""}
      ${form!.busy ? `<small role="status">${esc(t("ext.set.browser"))}</small>` : ""}
      <button type="submit" class="primary tk-btn"${form!.busy ? " disabled" : ""}>${esc(t(form!.busy ? "ext.set.connecting" : "ext.set.signIn"))}</button>
      <button type="button" class="ghost tk-btn" data-xs="cancel">${esc(t("files.dialogCancel"))}</button>
    </form>`;
  }

  function linkHtml(l: IssueLink, c: IssueConnection): string {
    const all = deps.projects();
    const own = l.dir && !all.some((p) => p.dir === l.dir) ? [{ dir: l.dir, name: l.dir }] : [];
    const list = states.get(l.id);
    const pick = (k: "working" | "done"): string => `<label class="tk-field"><span>${esc(t(`ext.set.state.${k}`))}</span><select data-xl-state="${k}"${list ? "" : " disabled"}>${options([["", t("ext.set.state.none")], ...(list ?? []).map((s): [string, string] => [s.id, s.name])], l.states[k] ?? "")}</select></label>`;
    const may = c.write && c.mayWrite !== false;
    return `<div class="xi-link" data-link="${esc(l.id)}">
      <label class="tk-field"><span>${esc(l.project.name || l.project.key)}${l.project.key && l.project.key !== l.project.name ? ` <small>${esc(l.project.key)}</small>` : ""}</span>
        <select data-xl="dir" aria-label="${esc(t("ext.set.dir"))}">${options([["", t("ext.set.noDir")], ...[...own, ...all].map((p): [string, string] => [p.dir, p.name]), ["+", t("ext.set.pickDir")]], l.dir)}</select></label>
      <label class="tk-field"><span>${esc(t("ext.set.sync"))}</span><select data-xl="sync"${may ? "" : " disabled"}>${options(SYNC_MODES.map((m) => [m, t(`ext.set.sync.${m}`)]), may ? l.sync : "read")}</select></label>
      <button type="button" class="icon ghost" data-xs="unlink" data-arg="${esc(l.id)}" title="${esc(t("ext.set.removeLink"))}" aria-label="${esc(t("ext.set.removeLink"))}">${icons.trash(13)}</button>
      ${may && l.sync !== "read" && SERVICE_CAN[c.service].states !== "none" ? `<div class="xi-states">${pick("working")}${pick("done")}</div>` : ""}
      ${may && l.sync === "auto" ? `<label class="tk-check"><input type="checkbox" data-xl="comment"${l.auto.comment ? " checked" : ""} />${esc(t("ext.set.auto.comment"))}</label>${SERVICE_CAN[c.service].states === "none" ? "" : `<label class="tk-check"><input type="checkbox" data-xl="states"${l.auto.states ? " checked" : ""} />${esc(t("ext.set.auto.states"))}</label>`}<small>${esc(t("ext.set.autoHint"))}</small>` : ""}
      ${l.dir ? `<label class="tk-check" title="${esc(t("ext.set.aiHint"))}"><input type="checkbox" data-xl="ai"${l.ai ? " checked" : ""} />${esc(t("ext.set.ai"))}</label>${l.ai ? `<small>${esc(t("ext.set.aiHint"))}</small>` : ""}` : ""}
    </div>`;
  }

  function connectionHtml(c: IssueConnection): string {
    const ok = c.state === "ok";
    const links = v!.links.filter((l) => l.connectionId === c.id);
    const soon = c.expiresAt && c.expiresAt - Date.now() < 14 * 86_400_000;
    return `<section class="xi-conn" data-conn="${esc(c.id)}">
      <div class="xi-conn-head"><i class="tk-dot tk-${ok ? "ok" : "bad"}"></i><span><b>${SERVICE_NAMES[c.service]} · ${esc(c.account.name)}</b><small>${esc([c.space?.name || c.site.replace(/^https?:\/\//, ""), isMcp(c.service) ? t("ext.set.viaMcp") : "", ok ? t("ext.set.ok") : errorText(c.state), t("ext.set.calls", { n: String(v!.calls[c.id] ?? 0) })].filter(Boolean).join(" · "))}</small>${c.expiresAt ? `<small class="${soon ? "tk-warn" : ""}">${esc(t("ext.set.expires", { date: day(c.expiresAt) }))}</small>` : ""}</span>
        <div class="tk-actions"><button type="button" class="ghost tk-btn" data-xs="check">${esc(t("ext.set.check"))}</button><button type="button" class="ghost tk-btn" data-xs="renew">${esc(t("ext.set.renew"))}</button><button type="button" class="ghost tk-btn" data-xs="remove">${esc(t("ext.set.remove"))}</button></div></div>
      <label class="tk-check"><input type="checkbox" data-xs="write"${c.write && c.mayWrite !== false ? " checked" : ""}${c.mayWrite === false ? " disabled" : ""} />${esc(t("ext.set.write"))}</label>
      <small class="tk-hint">${esc(t(c.mayWrite === false ? "ext.set.cannotWrite" : "ext.set.writeHint"))}</small>
      ${c.lacks?.length ? `<small class="tk-hint">${esc(t("ext.set.lacks", { parts: c.lacks.map((k) => t(`ext.lack.${k}`)).join(", ") }))}</small>` : ""}
      ${form?.id === c.id ? formHtml() : ""}
      <h4>${esc(t("ext.set.links"))}</h4>${links.length ? "" : `<small class="tk-hint">${esc(t("ext.set.linksHint"))}</small>`}
      ${links.map((l) => linkHtml(l, c)).join("")}
      ${linking?.id === c.id ? `<div class="xi-find"><label class="tv-search">${icons.search(13)}<input type="search" data-xs-find spellcheck="false" placeholder="${esc(t("ext.set.findProject"))}" aria-label="${esc(t("ext.set.findProject"))}" /></label><div data-xs-found>${foundHtml()}</div></div>` : `<button type="button" class="ghost tk-btn" data-xs="link">${icons.plus(12)} ${esc(t("ext.set.addLink"))}</button>`}
    </section>`;
  }
  function foundHtml(): string {
    if (!linking) return "";
    if (linking.error) return `<p class="tk-warn">${esc(linking.error)}</p>`;
    if (!linking.list) return `<p class="tk-hint">${esc(t("ext.loading"))}</p>`;
    const have = new Set(v!.links.filter((l) => l.connectionId === linking!.id).map((l) => l.project.id));
    const left = linking.list.filter((p) => !have.has(p.id));
    return left.length ? `<ul class="xi-found">${left.slice(0, 50).map((p) => `<li><button type="button" class="ghost" data-xs="add-link" data-arg="${esc(p.id)}"><b>${esc(p.name)}</b>${p.key !== p.name ? `<small>${esc(p.key)}</small>` : ""}</button></li>`).join("")}</ul>` : `<p class="tk-hint">${esc(t("ext.set.noProjects"))}</p>`;
  }

  let drawn = "";
  function render(): void {
    if (!v || host.classList.contains("hidden")) return;
    const html = `<div class="tk-settings"><h3>${esc(t("ext.set.title"))}</h3><p class="tk-hint">${esc(t("ext.set.lead"))}</p>
      ${v.connections.map(connectionHtml).join("") || `<p class="tk-hint">${esc(t("ext.set.none"))}</p>`}
      ${form && !form.id ? formHtml() : `<button type="button" class="primary tk-btn" data-xs="add">${icons.plus(12)} ${esc(t("ext.set.add"))}</button>`}</div>`;
    if (html === drawn) return;
    // What is typed in a form stays when something else on the page changes.
    const kept = [...host.querySelectorAll<HTMLInputElement>("[data-xs-form] input[name], [data-xs-find]")].map((f) => [f.name || "find", f.type === "checkbox" ? f.checked : f.value, f === document.activeElement] as const);
    host.innerHTML = drawn = html;
    for (const [name, value, focus] of kept) {
      const f = host.querySelector<HTMLInputElement>(name === "find" ? "[data-xs-find]" : `[data-xs-form] input[name="${name}"]`);
      if (!f) continue;
      if (typeof value === "boolean") f.checked = value;
      else f.value = value;
      if (focus) f.focus();
    }
  }
  async function loadStates(): Promise<void> {
    for (const l of v?.links ?? []) {
      const c = v!.connections.find((x) => x.id === l.connectionId);
      if (states.has(l.id) || l.sync === "read" || (c && SERVICE_CAN[c.service].states === "none") || !c?.write || c.state !== "ok") continue;
      states.set(l.id, []);
      const r = await api.call("states", l.connectionId, l.project);
      if ("ok" in r) states.set(l.id, r.states);
      else states.delete(l.id);
      render();
      if (!("ok" in r)) return;
    }
  }
  const say = (r: { ok: true } | { error: string; detail?: string }): boolean => {
    if ("error" in r) showToast(t("ext.set.title"), "error", { detail: errorText(r.error, r.detail) });
    return !("error" in r);
  };
  let finding = 0;
  async function find(text: string): Promise<void> {
    if (!linking) return;
    const mine = ++finding;
    const r = await api.call("projects", linking.id, text);
    if (!linking || mine !== finding) return;
    linking = { ...linking, list: "ok" in r ? r.projects : [], error: "ok" in r ? "" : errorText(r.error, r.detail) };
    // Only the answers: the field is being typed in.
    const at = host.querySelector("[data-xs-found]");
    if (at) at.innerHTML = foundHtml();
  }

  host.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!form || form.busy) return;
    const data = new FormData(e.target as HTMLFormElement);
    const get = (k: string): string => String(data.get(k) ?? "").trim();
    const input = { ...(form.id ? { id: form.id } : {}), service: form.service, site: get("site"), auth: isMcp(form.service) ? ("oauth" as const) : form.service === "github" && form.gh ? ("gh" as const) : ("token" as const), clientId: get("clientId"), clientSecret: get("clientSecret"), dm: data.get("dm") === "on", email: get("email"), token: get("token"), write: data.get("write") === "on" };
    form = { ...form, busy: true, error: "" };
    render();
    void api.call("connect", input).then((r) => {
      if ("error" in r) {
        // Given up here, or another try has taken its place.
        if (form && form.service === input.service && r.error !== "cancelled") form = { ...form, busy: false, error: errorText(r.error, r.detail) };
        else if (form?.service === input.service) form = { ...form, busy: false };
      } else {
        form = null;
        showToast(t("ext.set.connected", { name: v?.connections.find((c) => c.id === r.id)?.account.name ?? "" }), "ok");
        if (!input.id) {
          linking = { id: r.id, list: null, error: "" };
          void find("");
        }
      }
      render();
    });
  });
  host.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("button[data-xs]");
    if (!el || !v) return;
    const id = el.closest<HTMLElement>("[data-conn]")?.dataset.conn ?? "";
    const c = v.connections.find((x) => x.id === id);
    switch (el.dataset.xs) {
      case "add": form = { service: "asana", gh: v.gh, error: "", busy: false }; return render();
      case "cancel":
        if (form?.busy) void api.call("cancelConnect");
        form = null;
        return render();
      case "callback": return void navigator.clipboard.writeText(CALLBACK_URL).then(() => showToast(t("ext.set.app.copied"), "ok", { detail: CALLBACK_URL }));
      case "manifest": {
        const on = (name: string): boolean => host.querySelector<HTMLInputElement>(`[data-xs-form] input[name="${name}"]`)?.checked === true;
        return void navigator.clipboard.writeText(slackManifest({ write: on("write"), dm: on("dm") })).then(() => showToast(t("ext.set.app.copied"), "ok"));
      }
      case "make": {
        const site = host.querySelector<HTMLInputElement>('[data-xs-form] input[name="site"]')?.value.trim() ?? "";
        return void window.cursorTerm.openExternal(tokenPage(form!.service, c?.site ?? (site && !/^https?:\/\//.test(site) ? `https://${site}` : site)));
      }
      case "renew": form = { id, service: c!.service, gh: c!.auth === "gh", error: "", busy: false }; return render();
      case "check": el.setAttribute("disabled", ""); return void api.call("check", id).then((r) => { if (say(r)) showToast(t("ext.set.ok"), "ok"); drawn = ""; render(); });
      case "remove":
        return void askFsConfirm({ title: t("ext.set.remove"), body: t("ext.set.removeBody"), okLabel: t("ext.set.remove"), cancelLabel: t("files.dialogCancel"), danger: true }).then(async (ok) => { if (ok) say(await api.call("disconnect", id)); });
      case "link": linking = { id, list: null, error: "" }; render(); host.querySelector<HTMLInputElement>("[data-xs-find]")?.focus(); return void find("");
      case "add-link": {
        const p = linking?.list?.find((x) => x.id === el.dataset.arg);
        if (!p) return;
        // A folder of the same name is most likely the one that is meant; it can be changed right below.
        const name = (p.key.split("/").pop() ?? "").toLowerCase();
        const dir = deps.projects().find((x) => [name, p.name.toLowerCase()].includes((x.dir.split(/[\\/]/).pop() ?? "").toLowerCase()))?.dir ?? "";
        const conn = linking!.id;
        linking = null;
        return void api.call("saveLink", { connectionId: conn, project: p, dir }).then(say);
      }
      case "unlink": return void api.call("removeLink", el.dataset.arg!);
    }
  });
  host.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (!el.matches("[data-xs-find]")) return;
    window.clearTimeout(finding_);
    finding_ = window.setTimeout(() => void find(el.value), 400);
  });
  let finding_ = 0;
  host.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.xs === "service") { form = { ...form!, service: el.value as IssueService, error: "" }; return render(); }
    if (el.dataset.xs === "gh") { form = { ...form!, gh: el.checked }; return render(); }
    if (el.dataset.xs === "write") return void api.call("setWrite", el.closest<HTMLElement>("[data-conn]")!.dataset.conn!, el.checked).then(say);
    const l = v?.links.find((x) => x.id === el.closest<HTMLElement>("[data-link]")?.dataset.link);
    if (!l) return;
    const save = (p: Partial<IssueLink>): void => void api.call("saveLink", { ...l, ...p }).then(say);
    if (el.dataset.xl === "dir" && el.value === "+") void deps.pickFolder().then((dir) => { if (dir) save({ dir }); else { drawn = ""; render(); } });
    else if (el.dataset.xl === "dir") save({ dir: el.value });
    else if (el.dataset.xl === "sync") save({ sync: el.value as IssueLink["sync"] });
    else if (el.dataset.xl === "ai") save({ ai: el.checked });
    else if (el.dataset.xl === "comment") save({ auto: { ...l.auto, comment: el.checked } });
    else if (el.dataset.xl === "states") save({ auto: { ...l.auto, states: el.checked } });
    else if (el.dataset.xlState) save({ states: { ...l.states, [el.dataset.xlState]: el.value || undefined } });
  });

  const take = (next: IssuesView): void => {
    v = next;
    render();
    if (!host.classList.contains("hidden")) void loadStates();
  };
  api.onChanged(take);
  return {
    show: (): void => void api.call("state").then((s) => { drawn = ""; take(s); }),
    relabel: (): void => { drawn = ""; render(); },
  };
}
