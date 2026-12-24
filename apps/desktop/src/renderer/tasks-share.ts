/** "Send result to team": the user sees and edits exactly what is sent. */
import type { TaskView } from "../../electron/tasks/service";
import { t } from "./i18n.js";
import { esc } from "./tasks-format.js";
import { showToast } from "./toast.js";

const CHANNELS = ["aos", "ios", "web", "back"];

export async function openShareSheet(task: TaskView, done: () => void): Promise<void> {
  const api = window.cursorTerm.tasks;
  const text = await api.sharePreview(task.id);
  const first = task.origin?.replyTo ?? task.origin?.channel.split(",")[0]?.trim();
  const back = document.createElement("div");
  back.className = "modal-backdrop";
  back.setAttribute("role", "dialog");
  back.setAttribute("aria-modal", "true");
  back.setAttribute("aria-label", t("task.share.title"));
  back.innerHTML = `
    <form class="modal tk-share">
      <h2>${esc(t("task.share.title"))}</h2>
      <p class="lead">${esc(t("task.share.lead"))}</p>
      <div class="tk-share-row">
        <label class="tk-field"><span>${esc(t("task.share.channel"))}</span><select data-ch>${CHANNELS.map((c) => `<option${c === first ? " selected" : ""}>${c}</option>`).join("")}</select></label>
        <label class="tk-field tk-grow"><span>${esc(t("task.share.name"))}</span><input data-name maxlength="80" /></label>
      </div>
      <textarea data-text rows="14" spellcheck="false" aria-label="${esc(t("task.share.title"))}"></textarea>
      <div class="actions"><button type="button" class="ghost" data-cancel>${esc(t("files.dialogCancel"))}</button><button type="submit" class="primary">${esc(t("task.share.send"))}</button></div>
    </form>`;
  const q = <T extends HTMLElement>(s: string): T => back.querySelector<T>(s)!;
  const name = q<HTMLInputElement>("[data-name]");
  const area = q<HTMLTextAreaElement>("[data-text]");
  // One file per task: sending again updates it, and two people's results don't collide.
  name.value = task.origin?.shared?.name ?? `${task.title} 결과 ${(task.uid ?? task.id).slice(0, 4)}`;
  area.value = text;
  const close = () => {
    back.remove();
    window.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };
  window.addEventListener("keydown", onKey, true);
  q("[data-cancel]").addEventListener("click", close);
  q<HTMLFormElement>("form").addEventListener("submit", (e) => {
    e.preventDefault();
    const send = q<HTMLButtonElement>("button[type=submit]");
    const channel = q<HTMLSelectElement>("[data-ch]").value;
    if (!area.value.trim() || !name.value.trim() || send.disabled) return;
    send.disabled = true;
    void api.share({ id: task.id, channel, name: name.value.trim(), text: area.value }).then((r) => {
      send.disabled = false;
      if ("error" in r) {
        showToast(t("task.share.failed"), "error", { detail: r.error });
        return;
      }
      close();
      showToast(t("task.share.sent", { channel }), "ok");
      done();
    });
  });
  document.body.append(back);
  area.focus();
  area.setSelectionRange(0, 0);
}
