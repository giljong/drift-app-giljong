/** Projects on their way to another computer and back: what goes, what stays here, and what the user takes over. */
import type { HostsBridge } from "../../electron/preload";
import type { ReceiveResult } from "../../electron/hosts/service";
import { bytes, hostError } from "./hosts-format.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { esc } from "./tasks-format.js";
import { showToast } from "./toast.js";

type Host = { id: string; name: string; hostId?: string };
const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;

/** A dialog that is closed by one of its buttons, by Escape, or by `close`. `done` runs once. */
function sheet(title: string, body: string, actions: string, cls = ""): { el: HTMLElement; q: <T extends HTMLElement>(s: string) => T; close: () => void; closed: Promise<void> } {
  const back = document.createElement("div");
  back.className = "modal-backdrop";
  back.setAttribute("role", "dialog");
  back.setAttribute("aria-modal", "true");
  back.setAttribute("aria-label", title);
  back.innerHTML = `<div class="modal ho-sheet ${cls}"><h2>${esc(title)}</h2><div class="ho-sheet-body" data-body>${body}</div><div class="actions" data-actions>${actions}</div></div>`;
  const was = document.activeElement as HTMLElement | null;
  let over: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => { over = resolve; });
  const close = (): void => {
    if (!back.isConnected) return;
    window.removeEventListener("keydown", onKey, true);
    back.remove();
    was?.focus?.();
    over();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };
  window.addEventListener("keydown", onKey, true);
  document.body.append(back);
  (back.querySelector<HTMLElement>("[data-go]") ?? back.querySelector<HTMLElement>("button"))?.focus();
  return { el: back, q: (s) => back.querySelector(s)!, close, closed };
}
const cancel = (): string => `<button type="button" class="ghost" data-no>${esc(t("files.dialogCancel"))}</button>`;
const some = (title: string, names: string[]): string => (names.length ? `<details class="ho-names"${names.length <= 5 ? " open" : ""}><summary>${esc(title)} ${names.length}</summary><ul>${names.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></details>` : "");
const failed = (r: { error: string; text?: string; detail?: string }): void => showToast(hostError(r.error, r), "error", r.text ? { detail: r.text } : undefined);

/** A folder over there. Only names of folders come across. */
export function pickHostFolder(api: HostsBridge, host: Host): Promise<string | null> {
  type Answer = { dir: string; up: string | null; folders: string[]; git: boolean; on: string | null } | { error: string };
  return new Promise((resolve) => {
    const s = sheet(t("hosts.folder.title", { name: host.name }), "", `${cancel()}<button type="button" class="primary" data-go>${esc(t("hosts.folder.use"))}</button>`);
    let now = "";
    let picked: string | null = null;
    async function go(dir: string): Promise<void> {
      const r = (await api.call(host.id, "host:folders", { dir }).catch((err: Error) => ({ error: err.message }))) as Answer;
      if ("error" in r) return failed(r);
      now = r.dir;
      const at = (name: string): string => (r.dir === "/" ? `/${name}` : `${r.dir}/${name}`);
      s.q("[data-body]").innerHTML = `<p class="ho-path"><button type="button" class="icon ghost" data-dir="${esc(r.up ?? "")}"${r.up ? "" : " disabled"} title="${esc(t("hosts.folder.up"))}" aria-label="${esc(t("hosts.folder.up"))}">${icons.back(14)}</button><code>${esc(r.dir)}</code>${r.git ? `<span class="tk-pill">${esc(t("hosts.folder.git"))}</span>` : ""}</p>
        ${r.on ? `<p class="sp-note">${esc(t(`hosts.folder.slow.${r.on}`))}</p>` : ""}
        ${r.folders.length ? `<ul class="ho-folders">${r.folders.map((f) => `<li><button type="button" class="ghost" data-dir="${esc(at(f))}">${icons.folder(13)} ${esc(f)}</button></li>`).join("")}</ul>` : `<p class="tk-hint">${esc(t("hosts.folder.empty"))}</p>`}`;
    }
    s.el.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
      if (!b || b.disabled) return;
      if (b.dataset.dir) return void go(b.dataset.dir);
      if (b.matches("[data-go]")) picked = now || null;
      if (b.matches("[data-go], [data-no]")) s.close();
    });
    void s.closed.then(() => resolve(picked));
    void go("");
  });
}

/** The folder over there, once it has arrived. */
export async function sendProject(api: HostsBridge, host: Host, pick: (title: string) => Promise<string | null>, launch?: { attachments: number; trustKey: string; memory: boolean; sync: boolean; valid: () => boolean }): Promise<string | null> {
  const local = await pick(t("hosts.send"));
  if (!local) return null;
  const plan = await api.planSend(local);
  if ("error" in plan) { failed(plan); return null; }
  const canRemember = launch?.sync && launch.memory && !launch.attachments && (plan.kind === "git"
    ? !plan.secrets.length : !plan.left.secrets.length && !plan.left.odd.length && !plan.left.tooBig.length);
  if (canRemember && launch.valid() && localStorage.getItem(launch.trustKey) === "1") {
    const r = await api.sendProject(host.id, { local, hostId: host.hostId, changes: true });
    if ("error" in r) { failed(r); return null; }
    return r.dir;
  }
  let body = plan.kind === "git"
    ? `<p>${esc(t("hosts.send.git", { branch: plan.branch || "HEAD" }))}</p>${plan.changed ? `<label class="tk-check"><input type="checkbox" data-changes checked /><span>${esc(t("hosts.send.changes", { n: String(plan.changed) }))}</span></label>` : ""}${some(t("hosts.send.secrets"), plan.secrets)}${some(t("hosts.send.ignored"), plan.ignored)}`
    : `<p>${esc(t("hosts.send.folder", { n: String(plan.files), size: bytes(plan.bytes) }))}</p>${some(t("hosts.send.secrets"), plan.left.secrets)}${some(t("hosts.send.odd"), plan.left.odd)}${some(t("hosts.send.big"), plan.left.tooBig)}`;
  if (launch) {
    body += `<p>${esc(t("hosts.copyProject", { name: host.name }))}</p>`;
    if (launch.attachments) body += `<p>${esc(t("hosts.copyFiles", { n: String(launch.attachments) }))}</p>`;
    if (launch.memory) body += `<p>${esc(t("hosts.shareNotes"))}</p>`;
    if (launch.sync) body += `<p>${esc(t("hosts.autoResult"))}</p>`;
    if (canRemember) body += `<label class="tk-check"><input type="checkbox" data-remember ${localStorage.getItem(launch.trustKey) === "0" ? "" : "checked"} /><span>${esc(t("hosts.remember"))}</span></label>`;
  }
  const s = sheet(t("hosts.send.title", { name: baseName(local), host: host.name }), body, `${cancel()}<button type="button" class="primary" data-go>${esc(t(launch ? "hosts.startCopy" : "hosts.send.go"))}</button>`);
  let dir: string | null = null;
  s.el.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (b?.matches("[data-no]")) return s.close();
    if (!b?.matches("[data-go]")) return;
    if (launch && !launch.valid()) { failed({ error: "host_offline" }); return s.close(); }
    const changes = s.el.querySelector<HTMLInputElement>("[data-changes]")?.checked ?? !!launch;
    const remember = canRemember && changes && s.el.querySelector<HTMLInputElement>("[data-remember]")?.checked;
    b.disabled = true;
    b.textContent = t("hosts.sending");
    void api.sendProject(host.id, { local, changes, hostId: launch ? host.hostId : undefined }).then((r) => {
      if ("error" in r) failed(r);
      else {
        if (!s.el.isConnected) return;
        dir = r.dir;
        if (canRemember && launch.valid()) localStorage.setItem(launch.trustKey, remember ? "1" : "0");
        if (!launch) showToast(t("hosts.sent", { name: baseName(local), host: host.name }), "ok", { detail: r.dir });
      }
      s.close();
    }).catch(() => { failed({ error: "failed" }); s.close(); });
  });
  await s.closed;
  return dir;
}

export async function receiveResult(api: HostsBridge, host: Host, taskId: string, pick: (title: string) => Promise<string | null>): Promise<void> {
  showToast(t("hosts.receiving"), "info");
  let r: ReceiveResult = await api.receive(host.id, taskId);
  if ("error" in r && r.error === "no_local") {
    const into = await pick(t("hosts.receive.where"));
    if (!into) return;
    r = await api.receive(host.id, taskId, into);
  }
  if ("error" in r) return failed(r);
  if (r.kind === "git") {
    const s = sheet(t("hosts.receive.git", { branch: r.branch }), `<p>${esc(t("hosts.receive.git.body"))}</p>${r.influence.length ? `<div class="sp-note"><b>${esc(t("hosts.receive.influence"))}</b><ul>${r.influence.map((f) => `<li>${esc(f)}</li>`).join("")}</ul></div>` : ""}${some(t("hosts.receive.files", { n: "" }).trim(), r.files)}${some(t("hosts.receive.left"), r.left)}`, `<button type="button" class="primary" data-go>${esc(t("task.close"))}</button>`);
    s.q("[data-go]").addEventListener("click", s.close);
    return s.closed;
  }
  const { staged, gone, left } = r;
  const files = r.files.filter((f) => f.stand !== "same");
  const rest = `${gone.length ? some(t("hosts.receive.gone"), gone) : ""}${some(t("hosts.receive.left"), left)}`;
  if (!files.length && !rest) {
    showToast(t("hosts.receive.same"), "ok");
    return void (await api.takeFiles(staged, null));
  }
  const s = sheet(t("hosts.receive.pick"), files.length ? `<p>${esc(t("hosts.receive.both.hint"))}</p>${files.some((f) => f.influence) ? `<p class="sp-note">${esc(t("hosts.receive.influence"))} ${esc(files.filter((f) => f.influence).map((f) => f.path).join(", "))}</p>` : ""}
    <ul class="ho-files">${files.map((f, i) => `<li><label class="tk-check"><input type="checkbox" data-file="${i}"${f.influence ? "" : " checked"} /><span>${esc(f.path)}</span></label><span class="tk-pill${f.stand === "both" || f.influence ? " tk-warn" : ""}">${esc(t(`hosts.receive.${f.stand}`))}</span></li>`).join("")}</ul>${rest}` : `<p>${esc(t("hosts.receive.same"))}</p>${rest}`,
    `<button type="button" class="ghost" data-no>${esc(t("hosts.receive.none"))}</button>${files.length ? `<button type="button" class="primary" data-go>${esc(t("hosts.receive.take"))}</button>` : ""}`);
  let only: string[] | null = null;
  s.el.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-no], [data-go]");
    if (!b) return;
    if (b.matches("[data-go]")) only = files.filter((_f, i) => s.el.querySelector<HTMLInputElement>(`[data-file="${i}"]`)?.checked).map((f) => f.path);
    s.close();
  });
  await s.closed;
  const done = await api.takeFiles(staged, only);
  if ("error" in done) return failed(done);
  if (!only) return;
  showToast(t("hosts.receive.done", { n: String(done.written.length + done.beside.length) }), "ok", done.beside.length ? { detail: t("hosts.receive.beside", { list: done.beside.map((b) => b.as).join(", ") }) } : undefined);
}
