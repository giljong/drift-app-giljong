/** Project notes: what later tasks are told about a project. The user has the last word on every one. */
import type { TasksBridge } from "../../electron/preload";
import { MAX_NOTE_CHARS, MEMORY_KINDS, type MemoryNote } from "../shared/memory.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { esc } from "./tasks-format.js";

export function mountMemoryView(api: TasksBridge, projects: () => string[], nameOf: (dir: string) => string) {
  let dir = "";
  let notes: MemoryNote[] = [];

  const kinds = (now: string): string => MEMORY_KINDS.map((k) => `<option value="${k}"${k === now ? " selected" : ""}>${esc(t(`task.mem.${k}`))}</option>`).join("");

  function draw(host: HTMLElement): void {
    const all = [...new Set([...(dir ? [dir] : []), ...projects()])];
    host.innerHTML = `
      <p class="tk-hint">${esc(t("task.mem.hint"))}</p>
      <label class="tk-field tk-mem-project"><span>${esc(t("task.use.by.project"))}</span><select data-mem-dir>${all.map((p) => `<option value="${esc(p)}"${p === dir ? " selected" : ""} title="${esc(p)}">${esc(nameOf(p))}</option>`).join("")}</select></label>
      ${dir ? `
        <form class="tk-mem-add" data-mem-add>
          <select data-mem-kind aria-label="${esc(t("task.mem.kind"))}">${kinds("rule")}</select>
          <input type="text" maxlength="${MAX_NOTE_CHARS}" placeholder="${esc(t("task.mem.add"))}" aria-label="${esc(t("task.mem.add"))}"/>
          <button type="submit" class="ghost tk-btn">${icons.plus(12)}</button>
        </form>
        <ul class="tk-mem">${notes
          .map(
            (n) => `<li data-note="${esc(n.id)}">
              <select data-mem-set aria-label="${esc(t("task.mem.kind"))}">${kinds(n.kind)}</select>
              <input type="text" maxlength="${MAX_NOTE_CHARS}" value="${esc(n.text)}" title="${esc(n.from === "user" ? t("task.mem.byYou") : t("task.mem.byTask", { id: n.from }))}" aria-label="${esc(t("task.mem.text"))}"/>
              <label class="tk-check" title="${esc(t("task.mem.pinHint"))}"><input type="checkbox" data-mem-pin ${n.pinned ? "checked" : ""}/>${esc(t("task.mem.pin"))}</label>
              <button type="button" class="icon ghost" data-mem-del title="${esc(t("task.mem.del"))}" aria-label="${esc(t("task.mem.del"))}">${icons.trash(13)}</button>
            </li>`
          )
          .join("")}</ul>${notes.length ? "" : `<p class="tk-hint">${esc(t("task.mem.empty"))}</p>`}` : `<p class="tk-hint">${esc(t("task.mem.noProject"))}</p>`}`;
  }

  async function load(host: HTMLElement): Promise<void> {
    notes = dir ? await api.memory(dir) : [];
    draw(host);
  }

  return {
    render(host: HTMLElement, project?: string): void {
      dir = project || dir || projects()[0] || "";
      void load(host);
    },
    wire(host: HTMLElement): void {
      const edit = async (id: string | null, change: { text?: string; kind?: string; pinned?: boolean }): Promise<void> => {
        notes = await api.editMemory(dir, id, change);
        draw(host);
      };
      host.addEventListener("change", (e) => {
        const el = e.target as HTMLInputElement;
        const id = el.closest<HTMLElement>("[data-note]")?.dataset.note;
        if (el.matches("[data-mem-dir]")) {
          dir = el.value;
          void load(host);
        } else if (!id) return;
        else if (el.matches("[data-mem-set]")) void edit(id, { kind: el.value });
        else if (el.matches("[data-mem-pin]")) void edit(id, { pinned: el.checked });
        else if (el.value.trim()) void edit(id, { text: el.value });
        else draw(host);
      });
      host.addEventListener("click", (e) => {
        const el = (e.target as HTMLElement).closest("[data-mem-del]");
        const id = el?.closest<HTMLElement>("[data-note]")?.dataset.note;
        if (id) void edit(id, { text: "" });
      });
      host.addEventListener("submit", (e) => {
        const form = (e.target as HTMLElement).closest<HTMLElement>("[data-mem-add]");
        if (!form) return;
        e.preventDefault();
        const text = form.querySelector("input")!.value.trim();
        if (text) void edit(null, { text, kind: form.querySelector("select")!.value });
      });
    },
  };
}
