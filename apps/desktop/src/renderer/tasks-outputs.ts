/** Deliverables of a task: open, save, find in the folder, and compare with an earlier version. */
import type { TasksBridge } from "../../electron/preload";
import type { TaskView } from "../../electron/tasks/service";
import { lineDiff } from "./claude-conflicts.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { clockTime, esc } from "./tasks-format.js";
import { showToast } from "./toast.js";

const size = (n: number): string => (n < 1024 ? `${n} B` : n < 1_048_576 ? `${Math.ceil(n / 1024)} KB` : `${(n / 1_048_576).toFixed(1)} MB`);

export function outputsHtml(x: TaskView): string {
  const last = x.versions?.at(-1);
  if (!last) return "";
  const older = x.versions!.slice(0, -1);
  return `<ul class="tk-outs">${last.files
    .map((f) => {
      const before = older.filter((v) => v.files.some((o) => o.name === f.name && o.kept && o.hash !== f.hash));
      return `
      <li data-out="${esc(f.path)}">
        <button type="button" class="tk-out-open" data-out-do="open" title="${esc(f.path)}">${icons.file(15)}<b>${esc(f.name)}</b><small>${esc(size(f.size))}</small></button>
        <button type="button" class="ghost tk-btn" data-out-do="save">${esc(t("task.out.save"))}</button>
        <button type="button" class="ghost tk-btn" data-out-do="folder">${esc(t("task.evidence.reveal"))}</button>
        ${before.length ? `<select class="tk-handoff" data-out-compare="${esc(f.name)}" data-now="${last.n}" aria-label="${esc(t("task.out.compare"))}"><option value="">${esc(t("task.out.compare"))}</option>${before.map((v) => `<option value="${v.n}">${esc(t("task.out.version", { n: String(v.n), time: clockTime(v.at) }))}</option>`).join("")}</select>` : ""}
      </li>`;
    })
    .join("")}</ul>`;
}

export function wireOutputs(host: HTMLElement, api: TasksBridge, taskId: () => string | null): void {
  host.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-out-do]");
    const file = el?.closest<HTMLElement>("[data-out]")?.dataset.out;
    const id = taskId();
    if (!el || !file || !id) return;
    e.stopPropagation();
    const what = el.dataset.outDo;
    if (what === "folder") void api.reveal(id, file);
    else if (what === "save") void api.saveOutput(id, file);
    else void api.openOutput(id, file).then((ok) => { if (!ok) showToast(t("task.out.noOpen"), "error", { detail: file }); });
  });
  host.addEventListener("change", (e) => {
    const el = e.target as HTMLSelectElement;
    const id = taskId();
    if (!el.dataset?.outCompare || !el.value || !id) return;
    const name = el.dataset.outCompare;
    const [from, to] = [Number(el.value), Number(el.dataset.now)];
    el.value = "";
    void compare(api, id, name, from, to);
  });
}

async function compare(api: TasksBridge, id: string, name: string, from: number, to: number): Promise<void> {
  const [a, b] = await Promise.all([api.versionText(id, from, name), api.versionText(id, to, name)]);
  if (a === null || b === null) {
    showToast(t("task.out.noCompare"), "info");
    return;
  }
  const lines = lineDiff(a, b);
  const back = document.createElement("div");
  back.className = "modal-backdrop tk-viewer";
  back.setAttribute("role", "dialog");
  back.setAttribute("aria-modal", "true");
  back.innerHTML = `<div class="tk-viewer-box"><div class="tk-head-row"><b>${esc(name)}</b><small>v${from} → v${to}</small><button type="button" class="icon ghost" data-x aria-label="${esc(t("task.close"))}">${icons.close(14)}</button></div>
    <pre class="tk-diff">${lines.some((l) => l.op !== " ") ? lines.map((l) => `<span class="is-${l.op === "+" ? "add" : l.op === "-" ? "del" : "same"}">${esc(l.text) || " "}</span>`).join("") : esc(t("task.out.same"))}</pre></div>`;
  const close = (): void => {
    back.remove();
    window.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };
  window.addEventListener("keydown", onKey, true);
  back.addEventListener("click", (e) => {
    if (e.target === back || (e.target as HTMLElement).closest("[data-x]")) close();
  });
  document.body.append(back);
  back.querySelector<HTMLElement>("[data-x]")!.focus();
}
