/** "Send result" to the service an issue is kept in: the user reads and edits exactly what is posted. */
import type { IssuesBridge } from "../../electron/preload";
import { SERVICE_NAMES, type IssueService } from "../shared/issues.js";
import { t } from "./i18n.js";
import { errorText } from "./issues-pane.js";
import { clockTime, esc } from "./tasks-format.js";
import { showToast } from "./toast.js";

export async function openIssueSheet(api: IssuesBridge, taskId: string, service: IssueService): Promise<void> {
  const r = await api.call("draft", taskId);
  if ("error" in r) return void showToast(t("ext.report"), "error", { detail: errorText(r.error, r.detail) });
  const title = t("ext.sheet", { key: r.key });
  const back = document.createElement("div");
  back.className = "modal-backdrop";
  back.setAttribute("role", "dialog");
  back.setAttribute("aria-modal", "true");
  back.setAttribute("aria-label", title);
  back.innerHTML = `
    <form class="modal tk-share">
      <h2>${esc(title)}</h2>
      <p class="lead">${esc(t("ext.sheetLead", { service: SERVICE_NAMES[service] }))}${r.last ? ` ${esc(t("ext.sheetLast", { time: clockTime(r.last.at) }))}` : ""}</p>
      <label class="tk-check"><input type="checkbox" data-say checked />${esc(t("ext.sheetSay"))}</label>
      <textarea data-text rows="13" maxlength="30000" spellcheck="false" aria-label="${esc(title)}"></textarea>
      <label class="tk-field"><span>${esc(t("ext.sheetState"))}</span><select data-to><option value="">${esc(t("ext.sheetKeep", { name: r.now.name }))}</option>${r.states.filter((s) => s.id !== r.now.id).map((s) => `<option value="${esc(s.id)}"${s.id === r.suggest ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
      <p class="tk-warn hidden" data-error role="alert"></p>
      <div class="actions"><button type="button" class="ghost" data-cancel>${esc(t("files.dialogCancel"))}</button><button type="submit" class="primary">${esc(t("ext.sheetGo"))}</button></div>
    </form>`;
  const q = <T extends HTMLElement>(s: string): T => back.querySelector<T>(s)!;
  const area = q<HTMLTextAreaElement>("[data-text]");
  const say = q<HTMLInputElement>("[data-say]");
  const to = q<HTMLSelectElement>("[data-to]");
  const go = q<HTMLButtonElement>("button[type=submit]");
  area.value = r.text;
  const fit = (): void => {
    area.disabled = !say.checked;
    go.disabled = !(say.checked && area.value.trim()) && !to.value;
  };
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
  back.addEventListener("input", fit);
  back.addEventListener("change", fit);
  q("[data-cancel]").addEventListener("click", close);
  q<HTMLFormElement>("form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (go.disabled) return;
    go.disabled = true;
    void api.call("send", { taskId, text: say.checked ? area.value : "", ...(to.value ? { to: to.value } : {}), from: r.now.id }).then((s) => {
      if ("error" in s) {
        const p = q("[data-error]");
        p.textContent = errorText(s.error, s.detail);
        p.classList.remove("hidden");
        return fit();
      }
      close();
      showToast(s.waiting ? t("ext.waiting") : t("ext.sent", { key: r.key }), s.waiting ? "info" : "ok");
    });
  });
  document.body.append(back);
  fit();
  area.focus();
  area.setSelectionRange(0, 0);
}
