/**
 * Tasks on other computers. Each of them gets the same screens as this one, over its own connection and with its own
 * drafts: numbers of tasks and names of folders are the same on two computers, so nothing of them is ever mixed.
 */
import type { ITerminalOptions } from "@xterm/xterm";
import type { SavedSession } from "@drift/core";
import type { HostsBridge } from "../../electron/preload";
import type { HostView } from "../../electron/hosts/service";
import "./hosts.css";
import { createWorkspace } from "./workspace-controller.js";
import { hostError } from "./hosts-format.js";
import { mountHostSettings } from "./hosts-settings.js";
import { openHostTerminal } from "./hosts-terminal.js";
import { pickHostFolder, receiveResult, sendProject } from "./hosts-transfer.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { dayTime, esc } from "./tasks-format.js";
import { mountTasksUi, type TasksUi } from "./tasks-ui.js";
import { showToast } from "./toast.js";

const CHOSEN = "drift.host.chosen";
const prefix = (id: string): string => `drift.host.${id}.`;

export type HostsUiDeps = {
  api: HostsBridge;
  /** Above the list of tasks. */
  bar: HTMLElement;
  /** The list and the panels of this computer; those of another one stand beside them. */
  listHost: HTMLElement;
  stageHost: HTMLElement;
  viewStage: HTMLElement;
  boardStage: HTMLElement;
  settingsHost: HTMLElement;
  local: () => TasksUi | null;
  /** Brings the tasks on screen. */
  show: () => void;
  openSettings: () => void;
  sessions: () => Promise<SavedSession[]>;
  /** A terminal of that computer, on the board. */
  openTerminal: (at: { sessionId: string } | { distro: string }) => void;
  pickFolder: (title: string) => Promise<string | null>;
  openExternal: (url: string) => void;
  onNeed: (n: number) => void;
  onChange: () => void;
  look: () => ITerminalOptions;
};
type Place = { ui: TasksUi; list: HTMLElement; stage: HTMLElement; viewBar: HTMLElement; viewStage: HTMLElement };

export function mountHosts(deps: HostsUiDeps) {
  const { api } = deps;
  let all: HostView[] = [];
  let chosen = "";
  let active = false;
  const places = new Map<string, Place>();
  try { chosen = localStorage.getItem(CHOSEN) ?? ""; } catch { /* no storage */ }

  const settings = mountHostSettings(deps.settingsHost, {
    api, sessions: deps.sessions, openTerminal: deps.openTerminal, openExternal: deps.openExternal,
    reloaded: (id) => { const p = places.get(id); if (p && id === chosen && active) p.ui.setActive(true); },
  });
  const find = (id: string): HostView | undefined => all.find((h) => h.id === id);

  const workspace = createWorkspace(api, () => all, () => chosen, (id) => id ? places.get(id)?.ui : deps.local() ?? undefined, choose);
  function placeOf(id: string): Place {
    const have = places.get(id);
    if (have) return have;
    const el = (cls: string, before: Element): HTMLElement => {
      const x = document.createElement("div");
      x.className = `${cls} hidden`;
      x.dataset.env = id;
      before.before(x);
      return x;
    };
    const list = el("tk-env", deps.listHost);
    const viewBar = el("tv-bar", deps.viewStage);
    const viewStage = el("tv-stage", deps.viewStage);
    const stage = el("inbox-stage task-stage", deps.stageHost);
    const store: Pick<Storage, "getItem" | "setItem"> = { getItem: (k) => localStorage.getItem(prefix(id) + k), setItem: (k, v) => localStorage.setItem(prefix(id) + k, v) };
    const name = (): string => find(id)?.name ?? "";
    const tasks = api.tasks(id);
    const terminal = (cardId: string): void => openHostTerminal({ host: { id, name: name() }, cardId, title: t("hosts.term.name"), api, look: deps.look(), openExternal: deps.openExternal });
    const nothing = (): void => undefined;
    const ui = mountTasksUi({
      remote: {
        api: tasks, store,
        async bring(files) {
          const r = await api.bring(id, files.map((f) => f.path));
          if ("files" in r) return r.files;
          showToast(t("task.act.failed"), "error", { detail: hostError(r.error) });
          return [];
        },
        receive: (taskId) => void receiveResult(api, { id, name: name() }, taskId, deps.pickFolder),
      },
      listHost: list, stageHost: stage, viewBar, viewStage, boardStage: deps.boardStage,
      // Counted from the list of computers, which is also there for one that was not looked at yet.
      onBadge: nothing,
      show: () => { choose(id); deps.show(); },
      openSettings: (policy) => { deps.openSettings(); settings.tune(id, policy); },
      openIssueSettings: nothing,
      pickFolder: () => pickHostFolder(api, { id, name: name() }),
      defaultFolder: () => undefined,
      openFile: (file) => showToast(t("hosts.err.not_here"), "info", { detail: file }),
      openGit: () => showToast(t("hosts.noGit"), "info"),
      openWeb: (url) => void openWeb(id, url),
      showSessionCard: terminal,
      retireSession: nothing, endSession: nothing, settleSession: nothing,
      board: { addTask: () => ({ id: "" }), refreshTask: nothing, findTaskCard: () => undefined, focusCard: nothing, removeCard: nothing, findCard: () => undefined },
      onChange: () => { workspace.refresh(id); deps.onChange(); },
      onProject: () => deps.onChange(),
      sessions: () => [],
      openSession: () => shell(id),
      onOpenDrawer: nothing,
      limits: () => [],
    });
    const place = { ui, list, stage, viewBar, viewStage };
    places.set(id, place);
    workspace.attach(id, ui);
    return place;
  }
  function shell(id: string): void {
    const h = find(id);
    if (h?.kind === "wsl") deps.openTerminal({ distro: h.address });
    else if (h?.sessionId) deps.openTerminal({ sessionId: h.sessionId });
  }
  async function openWeb(id: string, url: string): Promise<void> {
    showToast(t("hosts.web.opening", { name: find(id)?.name ?? "" }), "info");
    const r = await api.openWeb(id, url);
    if ("error" in r) showToast(t("task.act.failed"), "error", { detail: hostError(r.error, r) });
  }

  function choose(id: string): void {
    const next = find(id) ? id : "";
    if (next === chosen && (!next || places.has(next))) return;
    chosen = next;
    try { localStorage.setItem(CHOSEN, chosen); } catch { /* no storage */ }
    draw();
    deps.onChange();
  }

  // ── above the list ────────────────────────────────────────────────────

  const seenAt = (h: HostView): string => (h.seenAt ? dayTime(h.seenAt) : "");
  /** What there is to say about the connection; "" when everything is as it should be. */
  function noteHtml(h: HostView): string {
    const b = (what: string, label: string, cls = "ghost"): string => `<button type="button" class="${cls} tk-btn" data-host-do="${what}">${esc(label)}</button>`;
    if (h.is !== "on") {
      const lines = [t("hosts.away"), h.seenAt ? t("hosts.away.seen", { time: seenAt(h) }) : t("hosts.away.never"), ...(h.stays === "yes" ? [t("hosts.away.stays")] : []), ...(h.error ? [hostError(h.error)] : [])];
      return `<div class="sp-note ho-away" role="status">${lines.map((l, i) => (i ? `<p>${esc(l)}</p>` : `<b>${esc(h.is === "connecting" && !h.error ? t("hosts.is.connecting") : l)}</b>`)).join("")}<div class="sp-actions">${h.is === "connecting" ? "" : b("connect", t(h.is === "off" ? "hosts.connect" : "hosts.again"), "primary")}${b("manage", t("hosts.manage"))}</div></div>`;
    }
    if (h.level === "basic") return `<div class="sp-note ho-away" role="status"><b>${esc(t("hosts.basic"))}</b><div class="sp-actions">${b("manage", t("hosts.manage"), "primary")}</div></div>`;
    const more = h.before && h.before.ended !== "stopped" && !told.has(`${h.id}:${h.before.at}`) ? t(`hosts.before.${h.before.ended}`, { time: dayTime(h.before.at) }) : h.kind !== "wsl" && h.stays === "no" ? t("hosts.stays.no") : h.update ? t(`hosts.update.${h.update}`, { app: h.app ?? "" }) : "";
    return more ? `<div class="sp-note" role="status"><p>${esc(more)}</p><div class="sp-actions">${h.before && h.before.ended !== "stopped" && !told.has(`${h.id}:${h.before.at}`) ? b("told", t("task.close")) : b("manage", t("hosts.manage"))}</div></div>` : "";
  }
  /** That it had stopped was read already. */
  const told = new Set<string>();

  let barWas = "";
  function drawBar(): void {
    deps.bar.classList.toggle("hidden", !all.length);
    if (!all.length) return;
    const h = find(chosen);
    const label = (x: HostView): string => [x.name, t(`hosts.is.${x.is}`), x.need ? t("hosts.need", { n: String(x.need) }) : ""].filter(Boolean).join(" · ");
    const html = `<label class="ho-pick"><span class="ho-dot is-${h ? h.is : "on"}" aria-hidden="true"></span><select data-host-pick aria-label="${esc(t("hosts.where"))}"><option value="">${esc(t("hosts.here"))}</option>${all.map((x) => `<option value="${esc(x.id)}"${x.id === chosen ? " selected" : ""}>${esc(label(x))}</option>`).join("")}</select>
      ${h?.is === "on" && h.level === "all" ? `<button type="button" class="icon ghost" data-host-do="send" title="${esc(t("hosts.send"))}" aria-label="${esc(t("hosts.send"))}">${icons.upload(14)}</button>` : ""}
      <button type="button" class="icon ghost" data-host-do="manage" title="${esc(t("hosts.manage"))}" aria-label="${esc(t("hosts.manage"))}">${icons.settings(14)}</button></label>${h ? noteHtml(h) : ""}`;
    // The list of an open menu would close when it is drawn again.
    if (html === barWas || document.activeElement?.matches("[data-host-pick]") && deps.bar.contains(document.activeElement) && barWas) { if (html !== barWas) late = true; return; }
    barWas = html;
    deps.bar.innerHTML = html;
  }
  let late = false;
  deps.bar.addEventListener("focusout", () => { if (late) { late = false; setTimeout(drawBar, 0); } });
  deps.bar.addEventListener("change", (e) => {
    const el = e.target as HTMLSelectElement;
    if (!el.matches("[data-host-pick]")) return;
    el.blur();
    workspace.prefer("", el.value);
    choose(el.value);
  });
  deps.bar.addEventListener("click", (e) => {
    const what = (e.target as HTMLElement).closest<HTMLElement>("[data-host-do]")?.dataset.hostDo;
    const h = find(chosen);
    if (what === "manage") deps.openSettings();
    else if (what === "connect" && h) void api.connect(h.id);
    else if (what === "told" && h?.before) { told.add(`${h.id}:${h.before.at}`); drawBar(); }
    else if (what === "send" && h) void sendProject(api, h, deps.pickFolder).then((dir) => { if (dir) placeOf(h.id).ui.compose({ goal: "", cwd: dir }); });
  });

  function draw(): void {
    drawBar();
    const h = find(chosen);
    if (h) placeOf(h.id);
    // Whoever goes lets go of the board first; whoever comes covers it then.
    if (h) deps.local()?.setActive(false);
    for (const [id, p] of places) {
      const on = active && id === chosen;
      if (!on) p.ui.setActive(false);
      p.list.classList.toggle("hidden", id !== chosen);
      p.stage.classList.toggle("hidden", !on);
      const away = find(id)?.is !== "on";
      for (const el of [p.list, p.stage, p.viewStage]) el.classList.toggle("is-away", away);
    }
    deps.listHost.classList.toggle("hidden", Boolean(h));
    if (active) deps.stageHost.classList.toggle("hidden", Boolean(h));
    if (h) { if (active) places.get(h.id)!.ui.setActive(true); }
    else deps.local()?.setActive(active);
  }

  function take(next: HostView[] | null): void {
    all = next ?? [];
    for (const [id, p] of places) {
      if (find(id)) continue;
      p.ui.setActive(false);
      for (const el of [p.list, p.stage, p.viewBar, p.viewStage]) el.remove();
      places.delete(id);
      workspace.detach(id);
      for (const k of Object.keys(localStorage)) if (k.startsWith(prefix(id))) localStorage.removeItem(k);
    }
    const local = deps.local();
    if (local) {
      if (all.length) workspace.attach("", local);
      else { local.workspace(null).refresh(); workspace.detach(""); }
    }
    for (const h of all) {
      placeOf(h.id);
      workspace.checkResults(h.id);
    }
    if (all.length && (!chosen || find(chosen))) workspace.refresh();
    deps.onNeed(all.reduce((n, h) => n + h.need, 0));
    settings.take(all);
    if (chosen && !find(chosen)) choose("");
    else {
      drawBar();
      const p = places.get(chosen);
      if (p) for (const el of [p.list, p.stage, p.viewStage]) el.classList.toggle("is-away", find(chosen)?.is !== "on");
    }
  }
  api.onChanged(take);
  api.onEvent((e) => {
    // Its notification was clicked before anybody had looked at that computer here: nobody listens there yet.
    if (e.channel === "tasks:focus" && find(e.id) && !places.has(e.id)) {
      const { ui } = placeOf(e.id);
      void ui.ready.then(() => { choose(e.id); deps.show(); ui.open(String(e.payload)); });
    } else if (e.channel === "host:fresh") void places.get(e.id)?.ui.reload();
    else if (e.channel === "host:slept") showToast(t("hosts.slept", { name: find(e.id)?.name ?? "", n: String(Math.max(1, Math.round(((e.payload as { ms?: number })?.ms ?? 0) / 60_000))) }), "info");
  });
  // Nothing of it is shown before the list is there: until then the tasks of this computer are.
  const ready = api.view().then((v) => {
    take(v);
    // One that was left with something unsent sends it when it is back, also when nobody looks at it.
    for (const h of all) if (localStorage.getItem(`${prefix(h.id)}drift.tasks.outbox`)?.includes('"id"')) placeOf(h.id);
    if (find(chosen)) draw();
  }, () => undefined);

  return {
    ready,
    projects: () => all.length ? workspace.projects : deps.local()?.projects(),
    localChanged() { if (all.length && chosen) workspace.refresh(); },
    /** The tasks are on screen, or not any more. */
    setActive(on: boolean): void { active = on; draw(); },
    /** The other computer whose tasks are shown; null = this one's. */
    current: (): TasksUi | null => (find(chosen) ? (places.get(chosen)?.ui ?? null) : null),
    here: (): void => choose(""),
    settings,
    relabel(): void { barWas = ""; drawBar(); settings.relabel(); for (const p of places.values()) p.ui.relabel(); },
  };
}
export type HostsUi = ReturnType<typeof mountHosts>;
