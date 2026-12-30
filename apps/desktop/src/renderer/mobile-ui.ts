/** Settings › Phone: turn the link on, add a phone by QR code, what each phone may do, history. */
import qrcode from "qrcode-generator";
import type { MobileBridge } from "../../electron/preload";
import { isPrivateNet, LEVELS, type Level, type MobileView } from "../shared/mobile.js";
import { askFsConfirm } from "./files-tree.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { clockTime, esc, shortPath } from "./tasks-format.js";
import { showToast } from "./toast.js";

export type MobileUi = { show: () => Promise<void>; close: () => void };

function qr(text: string): string {
  const q = qrcode(0, "M");
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

const TAILSCALE = "https://tailscale.com/download/";

/** `away`: the name of the other computer whose phones these are (hosts-settings.ts). */
export function mountMobile(host: HTMLElement, api: MobileBridge, openExternal: (url: string) => void, away?: () => string): MobileUi {
  let v: MobileView | null = null;
  let timer = 0;
  const seen = (): boolean => host.offsetParent !== null;
  const levels = (attr: string, now: Level): string =>
    `<select ${attr} aria-label="${esc(t("mb.level"))}">${LEVELS.map((l) => `<option value="${l}"${l === now ? " selected" : ""}>${esc(t(`mb.level.${l}`))}</option>`).join("")}</select>`;
  const check = (attr: string, on: boolean, title: string, hint = ""): string =>
    `<label class="tk-check"><input type="checkbox" ${attr}${on ? " checked" : ""} /><span>${esc(title)}</span></label>${hint ? `<p class="tk-hint">${esc(hint)}</p>` : ""}`;
  const what = (w: string): string => { const own = t(`mb.log.${w}`); return own === `mb.log.${w}` ? t(`task.act.${w}`) : own; };

  /** From outside: what is still missing, step by step. */
  function outsideHtml(x: MobileView): string {
    const at = x.addresses.find(isPrivateNet);
    const step = (done: boolean, text: string, more = ""): string => `<li class="${done ? "is-done" : ""}">${done ? icons.check(12) : ""}<span>${esc(text)}</span>${more}</li>`;
    const get = (what: string, label: string): string => `<button type="button" class="ghost tk-btn" data-do="get" data-for="${what}">${esc(label)}</button>`;
    return `<section><h3>${esc(t("mb.out"))}</h3><p class="tk-hint">${esc(t("mb.out.sub"))}</p>
      <ol class="mb-steps">
        ${step(Boolean(at), at ? t("mb.out.pc.done", { address: at }) : t("mb.out.pc"), at ? "" : `<span class="sp-actions">${get(/Mac/i.test(navigator.platform) ? "mac" : /Win/i.test(navigator.platform) ? "windows" : "linux", t("mb.out.get"))}<button type="button" class="ghost tk-btn" data-do="look">${esc(t("mb.out.again"))}</button></span>`)}
        ${step(false, t("mb.out.phone"))}
        ${step(false, t(x.devices.length ? "mb.out.known" : "mb.out.pair"))}
        ${step(false, t("mb.out.try"))}
      </ol><p class="tk-hint">${esc(t("mb.out.safe"))}</p></section>`;
  }

  /** One that may be reachable from the internet listens on one private address, and the user may say which. */
  function onlyHtml(o: NonNullable<MobileView["only"]>): string {
    if (!o.from.length) return "";
    return `<label class="tk-field"><span>${esc(t("mb.only"))}</span><select data-address><option value="">${esc(t("mb.only.vpn"))}</option>${o.from.map((a) => `<option value="${esc(a)}"${a === o.chosen ? " selected" : ""}>${esc(a)}</option>`).join("")}</select></label><p class="tk-hint">${esc(t("mb.only.hint"))}</p>`;
  }

  function paint(): void {
    if (!v || !seen()) return;
    const x = v;
    const asked = x.ask;
    host.innerHTML = `
      <section><p class="tk-hint">${esc(away ? t("mb.away.sub", { name: away() }) : t("mb.sub"))}</p>
        ${check("data-on", x.on, t("mb.on"), t(away ? "mb.away.hint" : "mb.on.hint"))}
        ${x.problem ? `<p class="sp-note">${esc(t(away && x.problem === "secrets" ? "mb.away.secrets" : `mb.problem.${x.problem}`, { port: String(x.port) }))}</p>` : ""}
        ${x.problem === "key_lost" || x.problem === "key_open" ? `<div class="sp-actions"><button type="button" class="primary tk-btn" data-do="rekey">${esc(t("mb.rekey"))}</button></div>` : ""}
        ${x.only ? onlyHtml(x.only) : ""}
      </section>
      ${asked ? `<section class="sp-note" role="alertdialog" aria-label="${esc(t("mb.ask", { name: asked.name }))}"><b>${esc(t("mb.ask", { name: asked.name }))}</b><span class="mb-check">${esc(asked.check)}</span><p>${esc(t("mb.ask.sub"))}</p>
        <div class="sp-actions">${levels("data-ask-level", "full")}<button type="button" class="primary tk-btn" data-do="allow">${esc(t("mb.allow"))}</button><button type="button" class="ghost tk-btn" data-do="deny">${esc(t("mb.deny"))}</button></div><p class="tk-hint">${esc(t("mb.level.hint"))}</p></section>` : ""}
      ${x.running ? `<section><h3>${esc(t("mb.devices"))}</h3>
        ${x.devices.length ? `<ul class="sp-list">${x.devices.map((d) => `<li class="sp-row" data-device="${esc(d.id)}"><b>${esc(d.name)}</b><small>${esc(d.online ? t("mb.online") : t("mb.seen", { time: clockTime(d.lastSeen) }))}</small>${levels("data-level", d.level)}<button type="button" class="icon ghost" data-do="remove" title="${esc(t("mb.remove"))}" aria-label="${esc(t("mb.remove"))}">${icons.trash(13)}</button></li>`).join("")}</ul><p class="tk-hint">${esc(t("mb.level.hint"))}</p>` : asked ? "" : `<p class="tk-hint">${esc(t("mb.none"))}</p>`}
        ${x.pairing ? `<div class="mb-qr" role="img" aria-label="QR">${qr(x.pairing.link)}</div><p class="tk-hint">${esc(t("mb.scan"))}</p><div class="sp-actions"><button type="button" class="ghost tk-btn" data-do="copy">${icons.copy(12)} ${esc(t("mb.copy"))}</button><button type="button" class="ghost tk-btn" data-do="end">${esc(t("mb.cancel"))}</button></div>`
          : !x.addresses.length ? `<p class="sp-note">${esc(t("mb.noAddress"))}</p>` : asked ? "" : `<div class="sp-actions"><button type="button" class="tk-btn" data-do="add">${icons.phone(13)} ${esc(t("mb.add"))}</button></div>`}
        ${x.addresses.length ? `<p class="tk-hint">${esc(t("mb.addresses", { list: x.addresses.map((a) => `${a}:${x.port}`).join(", ") }))}</p>` : ""}
      </section>
      ${away ? "" : outsideHtml(x)}
      <section><h3>${esc(t("mb.folders"))}</h3>
        ${x.folders.length ? `<ul class="sp-list">${x.folders.map((f) => `<li class="sp-row" data-folder="${esc(f)}"><b title="${esc(f)}">${esc(shortPath(f, 3))}</b><button type="button" class="icon ghost" data-do="folder-off" title="${esc(t("mb.folders.off"))}" aria-label="${esc(t("mb.folders.off"))}">${icons.close(12)}</button></li>`).join("")}</ul>` : ""}
        <p class="tk-hint">${esc(t("mb.folders.hint"))}</p><div class="sp-actions"><button type="button" class="ghost tk-btn" data-do="folder">${icons.folderPlus(13)} ${esc(t("mb.folders.add"))}</button></div>
      </section>
      ${away ? "" : `<section>${check("data-background", x.background, t("mb.background"), t(/Mac/i.test(navigator.platform) ? "mb.background.hint.mac" : "mb.background.hint"))}${check("data-awake", x.awake, t("mb.awake"))}</section>`}` : ""}
      ${away && x.running ? `<section><h3>${esc(t("mb.key"))}</h3><p class="tk-hint">${esc(t("mb.key.hint"))}</p><div class="sp-actions"><button type="button" class="ghost tk-btn" data-do="rekey">${esc(t("mb.rekey"))}</button></div></section>` : ""}
      ${x.log.length ? `<details><summary><b>${esc(t("mb.log"))}</b></summary><ul class="sp-list">${x.log.map((l) => `<li class="sp-row"><b>${esc(what(l.what))}${l.task ? ` ${esc(l.task.split(":")[0]!)}` : ""}</b><small>${esc(l.device)} · ${esc(clockTime(l.at))}${l.ok || l.what === "refused" ? "" : ` · ${esc(t("mb.log.failed"))}`}</small></li>`).join("")}</ul></details>` : ""}`;
    window.clearTimeout(timer);
    // A code past its time goes from the screen by itself.
    if (x.pairing) timer = window.setTimeout(() => void api.state().then(take), Math.max(500, x.pairing.until - Date.now() + 200));
  }
  function take(next: MobileView): void {
    const open = host.querySelector("details")?.open;
    v = next;
    paint();
    const log = host.querySelector("details");
    if (log && open) log.open = true;
  }

  host.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement & HTMLSelectElement;
    if (el.matches("[data-on]")) void api.set({ on: el.checked }).then(take);
    else if (el.matches("[data-address]")) void api.set({ address: el.value }).then(take);
    else if (el.matches("[data-background]")) void api.set({ background: el.checked }).then(take);
    else if (el.matches("[data-awake]")) void api.set({ awake: el.checked }).then(take);
    else if (el.matches("[data-level]")) void api.setLevel(el.closest<HTMLElement>("[data-device]")!.dataset.device!, el.value as Level).then(take);
  });
  host.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-do]");
    if (!el || !v) return;
    const ask = v.ask;
    switch (el.dataset.do) {
      case "add": return void api.pair().then(take);
      case "folder": return void api.addFolder().then(take);
      case "folder-off": return void api.removeFolder(el.closest<HTMLElement>("[data-folder]")!.dataset.folder!).then(take);
      case "get": return openExternal(`${TAILSCALE}${el.dataset.for}`);
      case "look": return void api.state().then((next) => { take(next); if (!next.addresses.some(isPrivateNet)) showToast(t("mb.out.notYet"), "error"); });
      case "end": return void api.endPairing().then(take);
      case "copy": return void navigator.clipboard.writeText(v.pairing?.link ?? "").then(() => showToast(t("mb.copied"), "ok"));
      case "allow": return void (ask && api.answer(ask.id, host.querySelector<HTMLSelectElement>("[data-ask-level]")!.value as Level).then(take));
      case "deny": return void (ask && api.answer(ask.id, null).then(take));
      case "rekey": {
        const n = v.devices.length;
        return void askFsConfirm({ title: t("mb.rekey"), body: t(n ? "mb.rekey.confirm" : "mb.rekey.none", { n: String(n) }), okLabel: t("mb.rekey"), cancelLabel: t("mb.cancel"), danger: true }).then((yes) => { if (yes) void api.rekey().then(take); });
      }
      case "remove": {
        const d = v.devices.find((x) => x.id === el.closest<HTMLElement>("[data-device]")?.dataset.device);
        if (d) void askFsConfirm({ title: t("mb.remove"), body: t("mb.remove.confirm", { name: d.name }), okLabel: t("mb.remove"), cancelLabel: t("mb.cancel"), danger: true }).then((yes) => { if (yes) void api.remove(d.id).then(take); });
      }
    }
  });
  const off = api.onChanged((next) => { if (seen()) take(next); });
  return { show: async () => { if (seen()) take(await api.state()); }, close: () => { window.clearTimeout(timer); off(); } };
}
