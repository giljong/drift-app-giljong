/** The projects with their chats, as a tree: what there is, what goes on in it, and what it can be asked to do. */
import type { TaskView } from "../../electron/tasks/service";
import type { ProjectView } from "../shared/task-waits.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { esc, shortPath, type Tone } from "./tasks-format.js";
import { ago } from "./tasks-format.js";

/** So many chats of a project stand there at first. */
export const FEW = 6;

export type Chat = { owner?: string; environment?: string; x: TaskView; tone: Tone; status: string; /** An AI is at it now. */ on: boolean; /** Its state, when that is worth a word: what is done is not. */ said: string; /** What it waits for or does. */ line: string; at: number };
export type SidebarInput = {
  owner?: string;
  projects: ProjectView[];
  chats: (dir: string) => Chat[];
  name: (dir: string) => string;
  /** "" = all. */
  current: string;
  open: string | null;
  /** Writing a new chat right now. */
  writing: boolean;
  closed: ReadonlySet<string>;
  all: ReadonlySet<string>;
  archived: boolean;
  find: string;
  /** The words of a chat, for the search. */
  words: (x: TaskView) => string;
};

function chatHtml(c: Chat, open: boolean, tag = ""): string {
  tag = [c.environment, tag].filter(Boolean).join(" · ");
  return `<div data-owner="${esc(c.owner ?? "")}" class="ch-row${open ? " on" : ""}"><button type="button" data-open="${esc(c.x.id)}"${open ? ` aria-current="true"` : ""} title="${esc(`${c.x.title}\n${c.status}`)}"><span><b>${esc(c.x.title)}</b>${tag || c.said || c.line ? `<small>${[esc(tag), c.said ? `<em class="tk-tone-${c.tone}">${esc(c.said)}</em>` : "", esc(c.line)].filter(Boolean).join(" · ")}</small>` : `<span class="ib-sr">${esc(c.status)}</span>`}</span><time>${esc(ago(c.at))}</time></button><button type="button" class="icon ghost" data-chat-menu="${esc(c.x.id)}" aria-haspopup="menu" title="${esc(t("task.chat.menu"))}" aria-label="${esc(`${c.x.title}: ${t("task.chat.menu")}`)}">${icons.more(14)}</button></div>`;
}

export function sidebarHtml(s: SidebarInput): string {
  const words = s.find.toLowerCase().split(/\s+/).filter(Boolean);
  const isOpen = (c: Chat): boolean => c.x.id === s.open && c.owner === s.owner;
  if (words.length) {
    const hits = s.projects.flatMap((p) => s.chats(p.dir).filter((c) => { const all = `${s.name(p.dir)} ${s.words(c.x)}`.toLowerCase(); return words.every((w) => all.includes(w)); }).map((c) => ({ c, p }))).sort((a, b) => b.c.at - a.c.at);
    return hits.length ? `<h3 class="tk-group">${esc(t("task.chat.found"))}<span>${hits.length}</span></h3>${hits.slice(0, 60).map(({ c, p }) => chatHtml(c, isOpen(c), [s.name(p.dir), c.x.archived ? t("task.list.archived") : ""].filter(Boolean).join(" · "))).join("")}` : `<p class="tk-hint ch-none">${esc(t("task.chat.notFound"))}</p>`;
  }
  if (!s.projects.length) return `<div class="tk-empty"><p>${esc(t("task.chat.noProject"))}</p><small>${esc(t("task.chat.noProjectHint"))}</small><button type="button" class="primary tk-btn" data-project-add>${icons.folderPlus(13)}${esc(t("project.add"))}</button></div>`;
  return s.projects.map((p) => {
    const chats = s.chats(p.dir);
    const kept = chats.filter((c) => !c.x.archived).sort((a, b) => b.at - a.at);
    const old = chats.filter((c) => c.x.archived).sort((a, b) => b.at - a.at);
    const open = !s.closed.has(p.dir);
    // What waits for the user or runs is never hidden behind "more".
    const first = s.all.has(p.dir) ? kept : kept.filter((c, i) => i < FEW || isOpen(c) || c.tone === "need" || c.on);
    const need = kept.filter((c) => c.tone === "need").length;
    const check = kept.filter((c) => c.tone === "bad" || c.tone === "review" && !c.on).length;
    const on = kept.filter((c) => c.on).length;
    const name = s.name(p.dir);
    return `<section class="ch-project${s.current === p.dir ? " is-now" : ""}" data-project="${esc(p.dir)}">
      <div class="ch-head" draggable="true"><button type="button" class="icon ghost" data-fold aria-expanded="${open}" aria-label="${esc(t(open ? "task.chat.fold" : "task.chat.unfold", { name }))}">${open ? icons.chevronDown(12) : icons.chevronRight(12)}</button><button type="button" class="ch-name" data-pick title="${esc(shortPath(p.dir, 5))}"><b>${esc(name)}</b>${/* Open, the chats say it themselves. */ need && !open ? `<em class="is-need" >${esc(t("task.view.nNeed", { n: String(need) }))}</em>` : ""}${check && !open && !need ? `<em class="is-check">${esc(t("task.view.nCheck", { n: String(check) }))}</em>` : ""}${/* The most urgent one only: the name keeps its room. */ on && !open && !need && !check ? `<em>${esc(t("task.view.nLive", { n: String(on) }))}</em>` : ""}</button><button type="button" class="icon ghost" data-project-menu aria-haspopup="menu" title="${esc(t("task.chat.projectMenu"))}" aria-label="${esc(`${name}: ${t("task.chat.projectMenu")}`)}">${icons.more(14)}</button><button type="button" class="icon ghost" data-new-in title="${esc(t("task.chat.newIn", { name }))}" aria-label="${esc(t("task.chat.newIn", { name }))}">${icons.plus(14)}</button></div>
      ${open ? `<div class="ch-list">${first.map((c) => chatHtml(c, isOpen(c))).join("") || `<button type="button" class="ch-first" data-new-in>${esc(t("task.chat.first"))}</button>`}${kept.length > first.length ? `<button type="button" class="ch-more" data-all>${esc(t("task.chat.more", { n: String(kept.length - first.length) }))}</button>` : s.all.has(p.dir) && kept.length > FEW ? `<button type="button" class="ch-more" data-all>${esc(t("task.chat.less"))}</button>` : ""}${s.archived && old.length ? `<h4>${esc(t("task.list.archived"))}</h4>${old.map((c) => chatHtml(c, isOpen(c))).join("")}` : ""}</div>` : ""}
    </section>`;
  }).join("");
}

export type MenuItem = { id: string; label: string; danger?: boolean; off?: string; /** What it means, below its name. */ hint?: string; /** Chosen now; the menu then is a choice of one. */ on?: boolean } | "-";
/** A small menu at a button. Resolves with what was chosen, or null. */
export function askMenu(anchor: HTMLElement, items: MenuItem[]): Promise<string | null> {
  document.querySelector(".ch-menu")?.dispatchEvent(new Event("close-menu"));
  return new Promise((resolve) => {
    const pop = document.createElement("div");
    pop.className = `pj-pop ch-menu${items.some((i) => i !== "-" && i.hint) ? " has-hints" : ""}`;
    pop.setAttribute("role", "menu");
    pop.innerHTML = items.map((i) => (i === "-" ? `<hr/>` : `<button type="button" role="${i.on === undefined ? "menuitem" : "menuitemradio"}"${i.on === undefined ? "" : ` aria-checked="${i.on}"`} data-id="${esc(i.id)}" class="${i.danger ? "is-danger" : ""}"${i.off ? ` disabled title="${esc(i.off)}"` : ""}>${i.hint ? `<span><b>${esc(i.label)}</b><small>${esc(i.hint)}</small></span>${i.on ? icons.check(14) : ""}` : esc(i.label)}</button>`)).join("");
    document.body.append(pop);
    const at = anchor.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - pop.offsetWidth - 8))}px`;
    pop.style.top = `${at.bottom + 4 + pop.offsetHeight < window.innerHeight ? at.bottom + 4 : Math.max(8, at.top - pop.offsetHeight - 4)}px`;
    const buttons = [...pop.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const done = (id: string | null): void => {
      window.removeEventListener("pointerdown", outside, true);
      pop.remove();
      if (id === null && document.activeElement === document.body) anchor.focus();
      resolve(id);
    };
    const outside = (e: Event): void => { if (!pop.contains(e.target as Node)) done(null); };
    window.addEventListener("pointerdown", outside, true);
    pop.addEventListener("close-menu", () => done(null));
    pop.addEventListener("click", (e) => { const el = (e.target as HTMLElement).closest<HTMLButtonElement>("button"); if (el && !el.disabled) done(el.dataset.id!); });
    pop.addEventListener("keydown", (e) => {
      const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); done(null); }
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); buttons[(i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus(); }
      else if (e.key === "Home" || e.key === "End") { e.preventDefault(); buttons.at(e.key === "Home" ? 0 : -1)?.focus(); }
    });
    (buttons.find((b) => b.getAttribute("aria-checked") === "true") ?? buttons[0])?.focus();
  });
}
