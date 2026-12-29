/**
 * Draws a conversation. Only what is new or different is drawn again, so that text the user is marking, lists they
 * opened and answers they are writing stay as they are while the AI goes on.
 */
import type { TasksBridge } from "../../electron/preload";
import type { TaskView } from "../../electron/tasks/service";
import type { ActivityLog } from "../shared/activity.js";
import type { Move } from "../shared/collab.js";
import { isFinished, isQaRole, type Task, type TaskReport } from "../shared/task-core.js";
import { copyText } from "./clipboard.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { renderMarkdown } from "./markdown.js";
import { chatOf, reportText, stepsText, type ChatItem, movesText, moveText } from "./tasks-chat.js";
import { clockTime, dayTime, elapsed, esc, plain, reportLine } from "./tasks-format.js";
import { diffHtml } from "./tasks-progress.js";
import { showToast } from "./toast.js";

/** So much of a long conversation is drawn at first. */
const PAGE = 80;

export const copied = (ok: boolean): void => showToast(t(ok ? "chat.copied" : "chat.copyFail"), ok ? "ok" : "error", { ms: 1500 });
const copyButtons = (what: "text" | "report"): string =>
  `<span class="cv-copy"><button type="button" class="ghost" data-cv-copy="text" title="${esc(t(what === "report" ? "task.chat.copyReport" : "task.chat.copyText"))}">${icons.copy(12)}<span>${esc(t(what === "report" ? "task.chat.copyReport" : "task.chat.copy"))}</span></button><button type="button" class="ghost" data-cv-copy="md" title="${esc(t("task.chat.copyMd"))}">Markdown</button></span>`;

export { moveText };
export const moveIcon = (m: Move): string =>
  ({ request: icons.message, delegate: icons.arrowRight, input: icons.arrowRight, question: icons.help, answer: icons.message, message: icons.message, result: icons.checkCircle, review: icons.search, verdict: m.state === "pass" ? icons.checkCircle : icons.alert, defects: icons.alert, takeover: icons.users, final: icons.checkCircle })[m.kind](13);

export type ChatDeps = {
  api: TasksBridge;
  host: HTMLElement;
  family: (rootId: string) => TaskView[];
  nameOf: (id: string) => string;
  projectName: (dir: string) => string;
  /** Files and checks of a report, as elsewhere. */
  resultHtml: (x: TaskView, r: TaskReport) => string;
  verdict: (x: TaskView) => string;
  /** What stands below the conversation: what goes on now, and what waits for the user. */
  tail: (x: TaskView) => string;
  /** Sent and not in the conversation yet, by key. */
  unsent: (x: TaskView) => Array<[string, string]>;
  /** What was read of a session is of use elsewhere, too. */
  onLog: (id: string, log: ActivityLog) => void;
  redraw: () => void;
};

export function mountChat(deps: ChatDeps) {
  const logs = new Map<string, ActivityLog>();
  const more = new Map<string, number>();
  /** Markdown of what can be copied, by the item's key. */
  const sources = new Map<string, string>();
  let drawn = new Map<string, string>();
  let shownFor = "";
  /** Where the user was reading in each conversation, when that was not its end. */
  const tops = new Map<string, number>();
  deps.host.addEventListener("scroll", () => {
    const h = deps.host;
    if (!h.querySelector(":scope > .cv") || !h.clientHeight) return;
    if (h.scrollHeight - h.scrollTop - h.clientHeight < 90) tops.delete(shownFor);
    else tops.set(shownFor, h.scrollTop);
  }, { passive: true });
  // A narrower window makes the text longer: who was at the end stays there.
  new ResizeObserver(() => { const h = deps.host; if (!tops.has(shownFor) && h.clientHeight && h.querySelector(":scope > .cv")) h.scrollTop = h.scrollHeight; }).observe(deps.host);

  function itemHtml(x: TaskView, i: ChatItem): string {
    const time = `<time title="${esc(clockTime(i.at))}">${esc(dayTime(i.at))}</time>`;
    switch (i.k) {
      case "user":
        sources.set(i.key, i.text);
        return `<div class="cv-user"><div class="cv-bubble md">${renderMarkdown(i.text)}${i.files?.length ? `<ul class="tk-files">${i.files.map((f) => `<li><button type="button" class="tk-link" data-attached="${esc(f)}">${esc(f.split(/[\\/]/).pop()!)}</button></li>`).join("")}</ul>` : ""}</div><div class="cv-foot">${copyButtons("text")}${time}</div></div>`;
      case "ai":
        sources.set(i.key, i.text);
        return `<div class="cv-ai"><div class="msg-body md" data-cv-text>${renderMarkdown(i.text)}</div><div class="cv-foot">${copyButtons("text")}${time}</div></div>`;
      case "steps": {
        const ms = i.items.reduce((n, s) => n + (s.ms ?? 0), 0);
        const bad = i.items.filter((s) => s.state === "fail").length;
        const on = i.items.at(-1)!.state === "run" && x.session === "working";
        return `<details class="cv-steps"><summary>${icons.terminal(12)}<span>${esc(on || i.items.length === 1 ? i.items.at(-1)!.title : stepsText(i.items))}</span>${on ? `<b class="tk-tone-work">${esc(t("task.flow.running"))}</b>` : ""}${bad ? `<b class="tk-tone-bad">${esc(t("task.chat.failed", { n: String(bad) }))}</b>` : ""}${ms >= 1000 ? `<small>${esc(elapsed(ms))}</small>` : ""}<i class="tp-more">${icons.chevronRight(12)}</i></summary>
          <ol>${i.items.map((s) => { const line = `<span>${esc(s.title)}</span>${s.state === "fail" ? `<b class="tk-tone-bad">${esc(t("task.flow.failed"))}</b>` : ""}${(s.ms ?? 0) >= 1000 ? `<small>${esc(elapsed(s.ms!))}</small>` : ""}`; return s.body ? `<li><details><summary>${line}</summary>${s.diff ? diffHtml(s.body, true) : `<pre>${esc(s.body)}</pre>`}</details></li>` : `<li><div>${line}</div></li>`; }).join("")}</ol></details>`;
      }
      case "move": {
        const m = movesText(i, deps.nameOf);
        const other = i.more ? undefined : [i.move.from, i.move.to].find((id) => id !== x.id && id !== "user" && !id.startsWith("profile:"));
        if (i.more) return `<div class="cv-move tk-edge-${m.tone}">${moveIcon(i.move)}<div><b>${esc(m.title)}</b><p class="cv-parts">${[i.move, ...i.more].map((k) => `<button type="button" class="cb-who" data-peek="${esc(k.to)}">${esc(deps.nameOf(k.to))}</button>`).join("")}</p></div>${time}</div>`;
        const long = m.body.length > 160 || m.body.includes("\n");
        return `<div class="cv-move tk-edge-${m.tone}">${moveIcon(i.move)}<div><b>${esc(m.title)}</b>${m.body ? (long ? `<details><summary>${esc(plain(m.body.split("\n").find((l) => l.trim()) ?? "").slice(0, 160))}</summary><div class="msg-body md">${renderMarkdown(m.body)}</div></details>` : `<p>${esc(plain(m.body))}</p>`) : ""}</div>${other ? `<button type="button" class="ghost tk-btn" data-peek="${esc(other)}">${esc(t("task.chat.see"))}</button>` : ""}${time}</div>`;
      }
      case "note":
        return i.lines.length > 2 ? `<details class="cv-note"><summary>${esc(i.lines[0]!)} ${esc(t("task.chat.notes", { n: String(i.lines.length - 1) }))}</summary>${i.lines.slice(1).map((l) => `<p>${esc(l)}</p>`).join("")}</details>` : `<div class="cv-note${i.tone ? ` tk-tone-${i.tone}` : ""}">${i.lines.map((l) => `<p>${esc(l)}</p>`).join("")}</div>`;
      case "report": {
        sources.set(i.key, reportText(isQaRole(x.role) ? deps.nameOf(x.id) : x.title, i.report));
        const head = `<b>${esc(t(i.earlier ? "task.chat.earlier" : x.id !== x.rootId ? "task.chat.partReport" : x.status === "done" ? "task.chat.final" : "task.chat.report"))}</b>${i.earlier ? "" : deps.verdict(x)}`;
        const body = `<div data-cv-text>${deps.resultHtml(x, i.report)}</div>`;
        return i.earlier ? `<details class="cv-report is-earlier"><summary>${head}<span>${esc(reportLine(i.report.summary).slice(0, 100))}</span></summary>${body}<div class="cv-foot">${copyButtons("report")}${time}</div></details>` : `<section class="cv-report"><header>${head}${time}</header>${body}<div class="cv-foot">${copyButtons("report")}</div></section>`;
      }
    }
  }

  /** `reset`: another conversation, or opened anew. */
  function paint(x: TaskView, reset: boolean): void {
    const host = deps.host;
    const known = logs.get(x.id);
    let box = host.querySelector<HTMLElement>(":scope > .cv");
    const fresh = reset || !box || shownFor !== x.id;
    const near = host.scrollHeight - host.scrollTop - host.clientHeight < 90;
    if (fresh) {
      if (shownFor !== x.id) { sources.clear(); }
      host.innerHTML = `<div class="cv"></div>`;
      box = host.firstElementChild as HTMLElement;
      drawn = new Map();
      shownFor = x.id;
    }
    // An open question stands at the end with its answers: not also as a step above them.
    const all = chatOf(x as Task, deps.family(x.rootId) as Task[], known ?? { steps: [] }, deps.projectName)
      .filter((i) => isFinished(x.status) || i.k !== "move" || i.move.kind !== "question" || i.move.to !== "user" || i.move.state !== "open");
    const n = more.get(x.id) ?? PAGE;
    const rows: Array<[string, string]> = [];
    if (all.length > n) rows.push(["more", `<button type="button" class="ghost tk-btn cv-more" data-cv-more>${esc(t("task.chat.older", { n: String(all.length - n) }))}</button>`]);
    const seen = new Set<string>();
    for (const i of all.slice(-n)) {
      // Two things said in the same moment.
      let key = i.key;
      while (seen.has(key)) key += "+";
      seen.add(key);
      rows.push([key, itemHtml(x, { ...i, key })]);
    }
    if (!known) rows.push(["wait", `<p class="tk-hint">${esc(t("task.flow.loading"))}</p>`]);
    const none = known && known.source === "none" && x.session === "working" ? t("task.flow.noRecord") : known?.source === "calls" ? t("task.flow.callsOnly") : "";
    if (none) rows.push(["none", `<p class="tk-hint">${esc(none)}</p>`]);
    rows.push(...deps.unsent(x));
    const tail = deps.tail(x);
    if (tail) rows.push(["tail", tail]);
    // Keyed: what is the same keeps its element, and with it what the user marked or opened.
    const els = new Map([...box!.children].map((el) => [(el as HTMLElement).dataset.cv!, el as HTMLElement]));
    const next = new Map<string, string>();
    let at: ChildNode | null = box!.firstChild;
    for (const [key, html] of rows) {
      next.set(key, html);
      let el = els.get(key);
      if (!el || drawn.get(key) !== html) {
        const made = document.createElement("div");
        made.dataset.cv = key;
        made.className = "cv-item";
        made.innerHTML = html;
        // What was open stays open when something is added to it.
        const old = el?.querySelectorAll("details");
        if (old) made.querySelectorAll("details").forEach((d, k) => { if (old[k]?.open) d.open = true; });
        if (el) { if (at === el) at = el.nextSibling; el.replaceWith(made); }
        el = made;
      }
      els.delete(key);
      if (el === at) at = at.nextSibling;
      else box!.insertBefore(el, at);
    }
    for (const el of els.values()) el.remove();
    drawn = next;
    const kept = fresh ? tops.get(x.id) : undefined;
    if (kept !== undefined) host.scrollTop = kept;
    else if (fresh || near) host.scrollTop = host.scrollHeight;
  }

  /** Only what is on its way: a message shows without the whole conversation being drawn again. */
  function paintUnsent(x: TaskView): void {
    const box = deps.host.querySelector<HTMLElement>(":scope > .cv");
    if (!box || shownFor !== x.id) return;
    const near = deps.host.scrollHeight - deps.host.scrollTop - deps.host.clientHeight < 90;
    const rows = deps.unsent(x);
    const els = new Map([...box.children].map((el) => [(el as HTMLElement).dataset.cv!, el as HTMLElement]));
    for (const [key, el] of els) if (key.startsWith("out:") && !rows.some(([k]) => k === key)) {
      el.remove();
      drawn.delete(key);
    }
    const tail = els.get("tail") ?? null;
    for (const [key, html] of rows) {
      if (drawn.get(key) === html) continue;
      const made = document.createElement("div");
      made.dataset.cv = key;
      made.className = "cv-item";
      made.innerHTML = html;
      const old = els.get(key);
      if (old) old.replaceWith(made);
      else box.insertBefore(made, tail);
      drawn.set(key, html);
    }
    if (near) deps.host.scrollTop = deps.host.scrollHeight;
  }

  async function load(id: string): Promise<void> {
    const r = await deps.api.activity(id).catch(() => null);
    if (!r) return;
    const first = !logs.has(id);
    logs.set(id, r);
    deps.onLog(id, r);
    if (shownFor !== id || !deps.host.querySelector(":scope > .cv")) return;
    deps.redraw();
    if (first && !tops.has(id)) deps.host.scrollTop = deps.host.scrollHeight;
  }

  deps.host.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-cv-copy], [data-cv-more]");
    if (!el) return;
    e.stopPropagation();
    if (el.matches("[data-cv-more]")) {
      const from = deps.host.scrollHeight - deps.host.scrollTop;
      more.set(shownFor, (more.get(shownFor) ?? PAGE) + PAGE * 2);
      deps.redraw();
      deps.host.scrollTop = deps.host.scrollHeight - from;
      return;
    }
    const item = el.closest<HTMLElement>("[data-cv]")!;
    const md = sources.get(item.dataset.cv!) ?? "";
    const seen = item.querySelector<HTMLElement>("[data-cv-text], .cv-bubble");
    void copyText(el.dataset.cvCopy === "md" || !seen ? md : readable(seen)).then(copied);
  });

  return { paint, paintUnsent, load };
}

/** The text as it reads, without buttons and labels that stand in it, and with what is folded. */
export function readable(el: HTMLElement): string {
  const copy = el.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("button:not(.tk-link), .md-code-bar").forEach((b) => b.remove());
  copy.querySelectorAll("li").forEach((li) => {
    const n = li.parentElement?.tagName === "OL" ? `${[...li.parentElement.children].indexOf(li) + Number((li.parentElement as HTMLOListElement).start || 1)}. ` : "- ";
    li.prepend(n);
  });
  // Laid out where nobody sees it: only then does innerText know its lines.
  copy.style.cssText = "position:fixed;left:-99999px;top:0;width:900px;white-space:normal";
  document.body.append(copy);
  const s = copy.innerText.replace(/\n{3,}/g, "\n\n").trim();
  copy.remove();
  return s;
}
