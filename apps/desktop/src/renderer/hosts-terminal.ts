/**
 * The terminal of a session on another computer. Everybody who is connected sees it; keys go in only from the one who
 * has taken over the typing (src/shared/terminal-lease.ts). Nothing typed without a connection is kept for later.
 */
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal, type ITerminalOptions } from "@xterm/xterm";
import { BEAT_MS, type Lease } from "../shared/terminal-lease.js";
import type { HostsBridge } from "../../electron/preload";
import { askFsConfirm } from "./files-tree.js";
import { hostError } from "./hosts-format.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { esc } from "./tasks-format.js";
import { showToast } from "./toast.js";

type Seen = { tabId: string; data: string; at: number; cols: number; rows: number; holder: Lease | null; unfinished: boolean };

export function openHostTerminal(o: { host: { id: string; name: string }; cardId: string; title: string; api: HostsBridge; look: ITerminalOptions; openExternal: (url: string) => void }): void {
  const { api, host, cardId } = o;
  const back = document.createElement("div");
  back.className = "modal-backdrop";
  back.setAttribute("role", "dialog");
  back.setAttribute("aria-modal", "true");
  back.setAttribute("aria-label", t("hosts.term.title", { title: o.title, name: host.name }));
  back.innerHTML = `<div class="modal ho-term"><header><b>${esc(t("hosts.term.title", { title: o.title, name: host.name }))}</b><small data-who role="status"></small><button type="button" class="tk-btn" data-take></button><button type="button" class="icon ghost" data-x title="${esc(t("task.close"))}" aria-label="${esc(t("task.close"))}">${icons.close(14)}</button></header><p class="sp-note hidden" data-note></p><div class="ho-term-view" data-view></div></div>`;
  const q = <T extends HTMLElement>(s: string): T => back.querySelector<T>(s)!;
  document.body.append(back);
  const ask = <T,>(what: string, more: Record<string, unknown> = {}): Promise<T> => api.call(host.id, `host:term-${what}`, { cardId, ...more }) as Promise<T>;

  const term = new Terminal({ ...o.look, disableStdin: true, scrollback: 5000 });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
  // An address in the output is opened by a click only, and only when it is a web page.
  term.loadAddon(new WebLinksAddon((_e, url) => { if (/^https?:\/\//.test(url)) o.openExternal(url); }));
  // What runs over there does not get at the clipboard of this computer.
  term.parser.registerOscHandler(52, () => true);
  term.open(q("[data-view]"));

  /** Number of my turn at typing; 0 = watching. */
  let no = 0;
  let holder: Lease | null = null;
  let at = 0;
  let tab = "";
  let is: "on" | "away" | "over" = "away";
  let beat = 0;

  function paint(): void {
    q("[data-who]").textContent = is === "over" ? t("hosts.term.over") : is === "away" ? t("hosts.term.away") : no ? t("hosts.term.mine") : holder ? t("hosts.term.held", { by: holder.name }) : t("hosts.term.watch");
    const take = q<HTMLButtonElement>("[data-take]");
    take.textContent = t(no ? "hosts.term.free" : "hosts.term.take");
    take.disabled = is !== "on";
    take.classList.toggle("primary", !no);
    term.options.disableStdin = !no || is !== "on";
    back.querySelector(".ho-term")!.classList.toggle("is-mine", Boolean(no) && is === "on");
  }
  function note(text: string): void {
    q("[data-note]").textContent = text;
    q("[data-note]").classList.toggle("hidden", !text);
  }
  function watching(): void {
    no = 0;
    window.clearInterval(beat);
    paint();
  }
  /** Whoever types says how wide it is: one terminal cannot have two sizes. */
  function size(): void {
    if (!no) return;
    fit.fit();
    void ask("resize", { cols: term.cols, rows: term.rows }).catch(() => undefined);
  }
  async function watch(): Promise<void> {
    let r: Seen | { error: string };
    try { r = await ask<Seen | { error: string }>("watch", { after: at }); } catch { is = "away"; return watching(); }
    if ("error" in r) { is = "over"; return watching(); }
    // Another process on the same card: what it wrote is not the rest of what is here.
    if (r.tabId !== tab && at) {
      at = 0;
      tab = r.tabId;
      term.reset();
      return watch();
    }
    tab = r.tabId;
    if (r.at < at) term.reset();
    term.resize(r.cols, r.rows);
    term.write(r.data);
    at = r.at;
    holder = r.holder;
    is = "on";
    watching();
  }
  async function take(force = false): Promise<void> {
    let r: { ok: true; no: number; unfinished: boolean } | { error: string; by?: string };
    try { r = await ask<typeof r>("take", { force }); } catch (err) { return showToast(hostError((err as Error).message), "error"); }
    if ("error" in r) {
      if (r.error !== "held") return showToast(hostError(r.error), "error");
      if (await askFsConfirm({ title: t("hosts.term.take"), body: t("hosts.term.force", { by: r.by ?? "?" }), okLabel: t("hosts.term.take"), cancelLabel: t("files.dialogCancel") })) await take(true);
      return;
    }
    no = r.no;
    note(r.unfinished ? t("hosts.term.unfinished") : "");
    window.clearInterval(beat);
    beat = window.setInterval(() => void ask<{ error?: string }>("beat", { no }).then((x) => { if (x.error) watching(); }, watching), BEAT_MS);
    paint();
    size();
    term.focus();
  }
  function free(): void {
    if (!no) return;
    void ask("free", { no }).catch(() => undefined);
    note("");
    watching();
  }

  // Keys go one after another: two requests under way at once could change places.
  let line = "";
  let going = false;
  async function send(): Promise<void> {
    if (going) return;
    going = true;
    while (line && no) {
      const data = line;
      line = "";
      try {
        const r = await ask<{ error?: string }>("type", { no, data });
        if (r.error) { line = ""; watching(); showToast(hostError(r.error), "error"); }
      } catch { line = ""; is = "away"; watching(); }
    }
    going = false;
  }
  term.onData((d) => { if (no && is === "on") { line += d; void send(); } });
  const seen = new ResizeObserver(() => size());
  seen.observe(q("[data-view]"));

  const off = [
    api.onEvent((e) => {
      if (e.id !== host.id) return;
      if (e.channel === "host:fresh") return void watch();
      const p = e.payload as { cardId?: string; type?: string; data?: string; at?: number; holder?: Lease | null } | null;
      if (p?.cardId !== cardId) return;
      if (e.channel === "host:terminal") {
        if (p.type === "closed") { is = "over"; at = 0; watching(); }
        else if (p.type === "data" && p.at! > at) { term.write(p.data!.slice(-(p.at! - at))); at = p.at!; }
      } else if (e.channel === "host:lease") {
        holder = p.holder ?? null;
        if (no && holder?.no !== no) { note(""); watching(); }
        else paint();
      }
    }),
    api.onChanged((all) => {
      const now = all.find((h) => h.id === host.id);
      if (!now) return close();
      if (now.is !== "on" && is === "on") { is = "away"; line = ""; watching(); }
    }),
  ];
  function close(): void {
    window.clearInterval(beat);
    for (const f of off) f();
    seen.disconnect();
    void ask("leave").catch(() => undefined);
    term.dispose();
    back.remove();
  }
  q("[data-x]").addEventListener("click", close);
  q("[data-take]").addEventListener("click", () => (no ? free() : void take()));
  // Escape belongs to the program in the terminal while somebody types there.
  back.addEventListener("keydown", (e) => { if (e.key === "Escape" && !no) { e.stopPropagation(); close(); } });
  paint();
  void watch();
  q("[data-take]").focus();
}
