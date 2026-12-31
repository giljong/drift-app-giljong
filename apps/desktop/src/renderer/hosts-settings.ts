/** Settings › Other computers: which there are, what is installed there, and how work is done there. */
import type { SavedSession } from "@drift/core";
import type { HostsBridge, MobileBridge } from "../../electron/preload";
import type { HostView } from "../../electron/hosts/service";
import type { MobileView } from "../shared/mobile.js";
import type { AiTool } from "../shared/support.js";
import { askFsConfirm, askFsText } from "./files-tree.js";
import { bytes, hostError } from "./hosts-format.js";
import { pickHostFolder } from "./hosts-transfer.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { mountMobile } from "./mobile-ui.js";
import { askMenu, type MenuItem } from "./tasks-sidebar.js";
import { mountTaskSettings } from "./tasks-settings.js";
import { agentName, dayTime, esc } from "./tasks-format.js";
import { showToast } from "./toast.js";

type Probe = Awaited<ReturnType<HostsBridge["probe"]>>;
export type HostSettingsDeps = {
  api: HostsBridge;
  sessions: () => Promise<SavedSession[]>;
  openTerminal: (at: { sessionId: string } | { distro: string }) => void;
  openExternal: (url: string) => void;
  /** How work is done there was changed. */
  reloaded: (id: string) => void;
};

export function mountHostSettings(host: HTMLElement, deps: HostSettingsDeps) {
  const { api } = deps;
  let all: HostView[] = [];
  let sessions: SavedSession[] = [];
  let distros: string[] = [];
  const probes = new Map<string, Probe>();
  const tools = new Map<string, AiTool[]>();
  /** This Drift brings no program for it: the name of the file the user has to choose. */
  const wanting = new Map<string, string>();
  /** What is under way there, in words. */
  const busy = new Map<string, string>();
  /** What is open below one of them: how work is done there, or its phones. It stays when the list is drawn again. */
  type Part = "work" | "phone";
  let open: { id: string; part: Part; el: HTMLElement; show: (policy?: string) => Promise<void>; close?: () => void } | null = null;
  const seen = (): boolean => host.offsetParent !== null;
  const b = (what: string, label: string, cls = "ghost", extra = ""): string => `<button type="button" class="${cls} tk-btn" data-do="${what}"${extra}>${label}</button>`;

  function hostHtml(h: HostView): string {
    const p = probes.get(h.id);
    const now = busy.get(h.id);
    const state = [t(`hosts.is.${h.is}`), h.is === "on" ? (h.busy ? t("hosts.busy", { n: String(h.busy) }) : "") : h.seenAt ? t("hosts.seen", { time: dayTime(h.seenAt) }) : ""].filter(Boolean).join(" · ");
    const notes: string[] = [];
    if (h.error && h.is !== "on") notes.push(hostError(h.error));
    if (h.level === "basic") notes.push(t("hosts.basic"));
    if (h.update) notes.push(t(`hosts.update.${h.update}`, { app: h.app ?? "" }));
    if (h.kind === "wsl") notes.push(t("hosts.wsl.work"));
    else if (h.is === "on" && h.stays === "no") notes.push(t("hosts.stays.no"));
    if (wanting.has(h.id)) notes.push(hostError("no_package", { detail: wanting.get(h.id) }));
    const known = p && !("error" in p) ? p : null;
    const installed = known ? known.installed : (h.app ?? null);
    const acts: string[] = [];
    if (h.error === "host_key_changed" || h.error === "host_key") acts.push(b("trust", esc(t("hosts.check")), "primary"));
    else if (wanting.has(h.id)) acts.push(b("package", esc(t("hosts.pickPackage")), "primary"));
    else if (h.error === "not_installed" || (known && !known.installed)) acts.push(b("install", esc(t("hosts.install")), "primary"));
    else if (h.update === "host") acts.push(b("install", esc(known ? t("hosts.updateTo", { version: known.app }) : t("hosts.updateNow")), "primary"));
    if (h.is === "off" || h.is === "lost") acts.push(b("connect", esc(t(h.is === "off" ? "hosts.connect" : "hosts.again"))));
    acts.push(b("check", esc(t("hosts.check"))));
    if (h.is === "on" && h.level === "all") for (const [part, label] of [["work", "hosts.settings"], ["phone", "hosts.phone"]] as const) acts.push(b(part, esc(t(label)), "ghost", ` aria-expanded="${open?.id === h.id && open.part === part}"`));
    acts.push(b("terminal", esc(t("hosts.terminal"))), `<button type="button" class="icon ghost" data-do="more" aria-haspopup="menu" title="${esc(t("hosts.more"))}" aria-label="${esc(t("hosts.more"))}">${icons.more(14)}</button>`);
    const ai = tools.get(h.id);
    return `<section class="ho-host" data-host="${esc(h.id)}">
      <div class="sp-row"><span class="ho-dot is-${h.is}" aria-hidden="true"></span><b>${esc(h.name)}</b><small title="${esc(h.address)}">${esc([h.kind === "wsl" ? "WSL2" : h.address, state].join(" · "))}</small></div>
      ${notes.map((n) => `<p class="tk-hint">${esc(n)}</p>`).join("")}
      ${h.detail && h.error && !["auth", "not_installed"].includes(h.error) ? `<details><summary>${esc(t("hosts.more"))}</summary><pre class="sp-log">${esc(h.detail)}</pre></details>` : ""}
      ${p && "error" in p ? `<p class="sp-note">${esc(hostError(p.error))}</p>` : ""}
      ${known ? `<div class="sp-note"><p>${esc(t("hosts.check.system", { os: known.os, arch: known.arch, user: known.user, free: bytes(known.freeBytes) }))}</p><p>${esc(installed ? t("hosts.check.installed", { version: installed }) : t("hosts.check.notInstalled"))}</p>${known.no ? `<p class="tk-warn">${esc(t(`hosts.check.no.${known.no}`))}</p>` : ""}
        ${known.todo.map((x) => `<p>${esc(t(`hosts.todo.${x.what}`))}</p><p class="ho-command"><code>${esc(x.command)}</code><button type="button" class="ghost tk-btn" data-do="copy" data-text="${esc(x.command)}">${icons.copy(12)} ${esc(t("hosts.copy"))}</button></p>`).join("")}</div>` : ""}
      ${ai ? `<h4>${esc(t("hosts.ai"))}</h4><ul class="sp-list">${ai.map((x) => `<li class="sp-row"><b>${esc(agentName(x.agent))}</b><small>${esc(!x.installed ? t("hosts.ai.missing") : [x.version, t(`hosts.ai.${x.login === "in" || x.login === "out" ? x.login : "unknown"}`)].filter(Boolean).join(" · "))}</small></li>`).join("")}</ul><p class="tk-hint">${esc(t("hosts.ai.hint"))}</p>` : ""}
      ${now ? `<p class="tk-hint" role="status">${icons.loading(12)} <span data-busy>${esc(now)}</span></p>` : `<div class="sp-actions">${acts.join("")}</div>`}
      <div data-part></div>
    </section>`;
  }

  let adding = false;
  let owed = false;
  function paint(): void {
    if (!seen()) return;
    // Nobody loses the menu they have open.
    if (host.contains(document.activeElement) && document.activeElement!.matches("select, input, textarea")) return void (owed = true);
    owed = false;
    const free = sessions.filter((s) => !all.some((h) => h.sessionId === s.id));
    const wsl = distros.filter((d) => !all.some((h) => h.kind === "wsl" && h.address === d));
    const top = host.closest(".settings-body")?.scrollTop ?? 0;
    host.innerHTML = `<section><p class="tk-hint">${esc(t("hosts.sub"))}</p></section>
      ${all.length ? all.map(hostHtml).join("") : `<p class="tk-hint">${esc(t("hosts.none"))}</p>`}
      <section><h3>${esc(t("hosts.add"))}</h3>
        ${free.length || wsl.length ? `<form class="ho-add" data-add><label class="tk-field"><span>${esc(t("hosts.add.session"))}</span><select data-pick required><option value="">${esc(t("hosts.add.pick"))}</option>${free.map((s) => `<option value="ssh:${esc(s.id)}">${esc(`${s.name || s.host} (${s.user}@${s.host})`)}</option>`).join("")}${wsl.length ? `<optgroup label="${esc(t("hosts.add.wsl"))}">${wsl.map((d) => `<option value="wsl:${esc(d)}">${esc(d)}</option>`).join("")}</optgroup>` : ""}</select></label><button type="submit" class="tk-btn primary"${adding ? " disabled" : ""}>${esc(t(adding ? "hosts.checking" : "hosts.add.go"))}</button></form>` : `<p class="tk-hint">${esc(t("hosts.add.noSession"))}</p>`}
      </section>`;
    if (open) {
      const at = host.querySelector(`[data-host="${CSS.escape(open.id)}"] [data-part]`);
      if (at) at.replaceWith(open.el);
      else shut();
    }
    host.closest(".settings-body")?.scrollTo({ top });
  }

  /** The key the user compares and says yes to; only a computer with that key is talked to afterwards. */
  async function trusted(sessionId: string, address: string, again: boolean): Promise<string | null> {
    const f = await api.fingerprint(sessionId);
    if ("error" in f) { showToast(hostError(f.error, f), "error"); return null; }
    const yes = await askFsConfirm({ title: t("hosts.trust.title"), body: t(again ? "hosts.trust.again" : "hosts.trust.body", { address, type: f.type, sha256: f.sha256 }), okLabel: t("hosts.trust.ok"), cancelLabel: t("files.dialogCancel"), danger: again });
    return yes ? f.sha256 : null;
  }
  async function add(value: string): Promise<void> {
    const [kind, id = ""] = [value.slice(0, 3), value.slice(4)];
    let more: { sessionId: string; fingerprint: string } | { distro: string } = { distro: id };
    if (kind === "ssh") {
      const s = sessions.find((x) => x.id === id);
      const fingerprint = s && (await trusted(id, `${s.user}@${s.host}`, false));
      if (!fingerprint) return;
      more = { sessionId: id, fingerprint };
    }
    const r = await api.add({ kind: kind === "wsl" ? "wsl" : "ssh", ...more });
    if ("error" in r) return void showToast(hostError(r.error), "error");
    await check(r.id);
    const p = probes.get(r.id);
    if (p && !("error" in p) && p.installed) await api.connect(r.id);
  }
  const during = async (id: string, text: string, work: () => Promise<void>): Promise<void> => {
    if (busy.has(id)) return;
    busy.set(id, text);
    paint();
    try { await work(); } catch (err) { showToast(hostError((err as Error).message), "error"); } finally { busy.delete(id); paint(); }
  };
  const check = (id: string): Promise<void> => during(id, t("hosts.checking"), async () => {
    probes.set(id, await api.probe(id));
    if (all.find((h) => h.id === id)?.is !== "on") return void tools.delete(id);
    const c = (await api.call(id, "host:check").catch(() => null)) as { tools?: AiTool[] } | null;
    if (c?.tools) tools.set(id, c.tools);
  });
  async function install(h: HostView, pick = false): Promise<void> {
    if (!pick && !(await askFsConfirm({ title: t("hosts.install"), body: t("hosts.install.body", { name: h.name }), okLabel: t("hosts.install"), cancelLabel: t("files.dialogCancel") }))) return;
    await during(h.id, t("hosts.installing", { n: "0" }), async () => {
      const r = await api.install(h.id, pick);
      if ("ok" in r) {
        wanting.delete(h.id);
        showToast(t("hosts.installed", { name: h.name }), "ok");
        probes.set(h.id, await api.probe(h.id));
      } else if (r.error !== "cancelled") {
        if (r.error === "no_package") wanting.set(h.id, r.detail ?? "");
        else showToast(hostError(r.error, r), "error");
      }
    });
  }
  async function more(h: HostView, at: HTMLElement): Promise<void> {
    const p = probes.get(h.id);
    const known = p && !("error" in p) ? p : null;
    const items: MenuItem[] = [
      { id: "rename", label: t("hosts.rename") },
      { id: "package", label: t("hosts.pickPackage") },
      ...(known?.previous ? [{ id: "back", label: t("hosts.back", { version: known.previous }) }] : []),
      ...(h.is === "off" ? [] : [{ id: "disconnect", label: t("hosts.disconnect") }]),
      "-",
      { id: "remove", label: t("hosts.remove"), danger: true },
      { id: "forget", label: t("hosts.forget"), danger: true },
    ];
    const sure = (what: string, danger = true): Promise<boolean> => askFsConfirm({ title: t(`hosts.${what}`, { version: known?.previous ?? "" }), body: t(`hosts.${what}.body`, { name: h.name }), okLabel: t(`hosts.${what}`, { version: known?.previous ?? "" }), cancelLabel: t("files.dialogCancel"), danger });
    switch (await askMenu(at, items)) {
      case "rename": {
        const name = await askFsText({ title: t("hosts.rename"), initial: h.name, okLabel: t("hosts.rename"), cancelLabel: t("files.dialogCancel") });
        if (name?.trim()) await api.rename(h.id, name);
        return;
      }
      case "package": return install(h, true);
      case "disconnect": return api.disconnect(h.id);
      case "back":
        if (await sure("back", false)) await during(h.id, t("hosts.checking"), async () => { const r = await api.back(h.id); if ("error" in r) showToast(hostError(r.error), "error"); probes.set(h.id, await api.probe(h.id)); });
        return;
      case "remove":
        if (await sure("remove")) await during(h.id, t("hosts.checking"), async () => { const ok = await api.removeProgram(h.id); showToast(t(ok ? "hosts.removed" : "hosts.err.failed"), ok ? "ok" : "error"); probes.set(h.id, await api.probe(h.id)); });
        return;
      case "forget":
        if (await sure("forget")) { probes.delete(h.id); tools.delete(h.id); await api.forget(h.id); }
    }
  }
  function shut(): void {
    open?.close?.();
    open = null;
  }
  /** The phones of that computer, asked for over the connection to it. */
  function phonesOf(id: string): MobileBridge {
    let last: MobileView | null = null;
    const took = (v: MobileView): MobileView => (last = v);
    const act = (what: string, more: object = {}): Promise<MobileView> => api.call(id, "host:mobile-act", { ...more, what }).then(took, (err: Error) => {
      showToast(hostError(err.message), "error");
      if (last) return last;
      throw err;
    });
    return {
      state: () => api.call(id, "host:mobile").then(took),
      set: (p) => act("set", p),
      addFolder: async () => { const add = await pickHostFolder(api, { id, name: all.find((h) => h.id === id)?.name ?? "" }); return add || !last ? act("folder", { add }) : last; },
      removeFolder: (remove) => act("folder", { remove }),
      pair: () => act("pair"),
      endPairing: () => act("pair-end"),
      answer: (phone, level) => act("answer", { id: phone, level }),
      setLevel: (phone, level) => act("level", { id: phone, level }),
      remove: (phone) => act("remove", { id: phone }),
      rekey: () => act("rekey"),
      onChanged: (cb) => api.onEvent((e) => { if (e.id === id && e.channel === "host:mobile-changed") cb(took(e.payload as MobileView)); }),
    };
  }
  function show(id: string, part: Part, policy?: string, keep = false): void {
    const same = open?.id === id && open.part === part;
    if (!same || !keep) shut();
    if (!same) {
      const el = document.createElement("div");
      el.className = "ho-part";
      el.dataset.part = "";
      open = { id, part, el, ...(part === "work" ? { show: mountTaskSettings(el, api.tasks(id), () => deps.reloaded(id), true).show } : mountMobile(el, phonesOf(id), deps.openExternal, () => all.find((h) => h.id === id)?.name ?? "")) };
    }
    paint();
    if (open) void open.show(policy).then(paint, (err: Error) => showToast(hostError(err.message), "error"));
  }

  host.addEventListener("submit", (e) => {
    if (!(e.target as HTMLElement).matches("[data-add]")) return;
    e.preventDefault();
    const pick = host.querySelector<HTMLSelectElement>("[data-pick]")!.value;
    if (!pick || adding) return;
    adding = true;
    (document.activeElement as HTMLElement | null)?.blur();
    paint();
    void add(pick).finally(() => { adding = false; paint(); });
  });
  host.addEventListener("focusout", () => { if (owed) setTimeout(paint, 0); });
  host.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-do]");
    const h = all.find((x) => x.id === el?.closest<HTMLElement>("[data-host]")?.dataset.host);
    if (!el || !h) return;
    switch (el.dataset.do) {
      case "connect": return void api.connect(h.id);
      case "check": return void check(h.id);
      case "install": return void install(h);
      case "package": return void install(h, true);
      case "work": case "phone": return show(h.id, el.dataset.do as Part);
      case "terminal": return h.kind === "wsl" ? deps.openTerminal({ distro: h.address }) : h.sessionId ? deps.openTerminal({ sessionId: h.sessionId }) : undefined;
      case "copy": return void navigator.clipboard.writeText(el.dataset.text!).then(() => showToast(t("hosts.copied"), "ok"));
      case "trust": return void (h.sessionId && trusted(h.sessionId, h.address, true).then(async (sha) => { if (!sha) return; const r = await api.trust(h.id, sha); if ("error" in r) showToast(hostError(r.error), "error"); }));
      case "more": return void more(h, el);
    }
  });
  api.onInstalling(({ id, share }) => {
    if (!busy.has(id)) return;
    busy.set(id, t("hosts.installing", { n: String(Math.round(share * 100)) }));
    const line = host.querySelector(`[data-host="${CSS.escape(id)}"] [data-busy]`);
    if (line) line.textContent = busy.get(id)!;
  });

  return {
    take(next: HostView[]): void { all = next; paint(); },
    async show(): Promise<void> {
      paint();
      [sessions, distros] = await Promise.all([deps.sessions().then((s) => s ?? []), api.distros().then((d) => d ?? [], () => [])]);
      paint();
    },
    /** Opens how work is done there, at one of its settings. */
    tune: (id: string, policy?: string): void => show(id, "work", policy, true),
    relabel: paint,
  };
}
