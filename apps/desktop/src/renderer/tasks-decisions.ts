/** Decision cards: one look and one way to answer for questions, approvals, failed reviews and stopped accounts. */
import type { TasksBridge } from "../../electron/preload";
import type { Decision, DecisionOption } from "../shared/decisions.js";
import { t } from "./i18n.js";
import { renderMarkdown } from "./markdown.js";
import { clockTime, dayTime, decisionBody, decisionLine, decisionNote, decisionTitle, errorLine, esc, optionText } from "./tasks-format.js";
import { growField, sends } from "./send-request.js";
import { showToast } from "./toast.js";

export function decisionHtml(d: Decision, o: { showTask?: boolean; draft?: string; /** Written answers go into the box of the chat. */ below?: boolean } = {}): string {
  const long = decisionBody(d);
  const written = d.options.some((x) => x.detail || (x.label && !x.id.startsWith("handoff:")));
  const button = (x: DecisionOption): string =>
    `<button type="button" class="tk-btn ${x.recommended || x.tone === "primary" ? "primary" : x.tone === "danger" ? "danger" : "ghost"}" data-pick="${esc(x.id)}"${d.kind === "qa" ? ` title="${esc(t(`task.tip.${x.id}`))}"` : ""}>${esc(optionText(d, x))}</button>`;
  // A review offers what it found first; words of one's own are the other way, one click away.
  const more = d.kind === "qa" && d.freeText && !o.below;
  const writing = drafts.has(d.id);
  const row = (x: DecisionOption): string =>
    `<button type="button" class="tk-opt${x.recommended ? " is-rec" : ""}" data-pick="${esc(x.id)}"><b>${esc(optionText(d, x))}${x.recommended ? `<em>${esc(t("task.dec.recommended"))}</em>` : ""}</b>${x.detail ? `<small>${esc(x.detail)}</small>` : ""}</button>`;
  const fact = (label: string, text?: string): string => (text ? `<dt>${esc(label)}</dt><dd>${esc(text)}</dd>` : "");
  const facts = fact(t("task.dec.background"), d.background) + fact(t("task.dec.why"), d.why) + fact(t("task.dec.impact"), d.impact);
  const body =
    d.kind === "approval" && d.tool
      ? `${d.text ? `<p>${esc(d.text)}</p>` : ""}<pre class="tk-dec-tool">${esc(d.tool.detail)}</pre>`
      // What another AI will be told is shown as it is: Markdown may hide parts of it.
      : d.kind === "start" ? `<p>${esc(decisionLine(d))}</p><pre class="tk-dec-tool">${esc(long)}</pre>`
      : `${d.kind === "question" ? "" : `<p>${esc(decisionLine(d))}</p>`}${long && d.kind !== "origin" ? `<div class="msg-body md">${renderMarkdown(long)}</div>` : ""}${d.kind === "origin" && d.reason === "changed" ? `<details class="tk-more"><summary>${esc(t("task.origin.newText"))}</summary><div class="msg-body md">${renderMarkdown(d.text)}</div></details>` : ""}`;
  return `
    <article class="tk-dec tk-dec-${d.kind}" data-decision="${esc(d.id)}">
      <header><b>${esc(decisionTitle(d))}</b>
        ${o.showTask ? `<button type="button" class="tk-link" data-open="${esc(d.taskId)}">${esc(d.taskTitle)}</button>` : ""}
        <time title="${esc(clockTime(d.at))}">${esc(dayTime(d.at))}</time></header>
      ${body}
      ${d.tool?.risks.length ? `<p class="tk-dec-risk">${d.tool.risks.map((r) => esc(t(`task.dec.risk.${r}`))).join(" · ")}</p>` : ""}
      ${facts ? `<dl class="tk-dec-facts">${facts}</dl>` : ""}
      ${decisionNote(d) ? `<p class="tk-hint">${esc(decisionNote(d))}</p>` : ""}
      ${d.options.length ? `<div class="${written ? "tk-opts" : "tk-actions"}">${d.options.map(written ? row : button).join("")}${more ? `<button type="button" class="tk-btn ghost" data-say-open aria-expanded="${writing}" title="${esc(t("task.tip.more"))}">${esc(t("task.dec.more"))}</button>` : ""}</div>` : ""}
      ${d.consent && d.kind === "question" ? `<p class="tk-hint">${esc(t("task.dec.consent"))}</p>` : ""}
      ${d.freeText && !o.below ? `<form class="tk-dec-say" data-dec-say${more && !writing ? " hidden" : ""}><textarea rows="1" maxlength="4000" placeholder="${esc(t(d.kind === "question" ? "task.dec.write" : d.kind === "approval" ? "task.dec.denyWhy" : "task.dec.change"))}" aria-label="${esc(t("task.dec.write"))}">${esc(o.draft ?? "")}</textarea><button type="submit" class="ghost tk-btn">${esc(t("task.input.send"))}</button></form>` : ""}
    </article>`;
}

const FIELD_MAX = 200;

/** What is being written stands with the question, wherever its card is shown. */
const drafts = new Map<string, string>();
/** Being answered, on whichever of its cards: a second click is no second answer. */
const underway = new Set<string>();

/** Clicks and answers inside `host`. `onSession` opens the terminal for what only it can answer. */
export function wireDecisions(host: HTMLElement, api: TasksBridge, deps: { taskOf: (decisionId: string) => string | undefined; onSession: (taskId: string) => void; /** A task the user has just let start. */ onStarted?: (taskId: string) => void }): { draftOf: (id: string) => string } {
  const idOf = (el: Element): string => el.closest<HTMLElement>("[data-decision]")?.dataset.decision ?? "";

  async function send(id: string, input: { option?: string; text?: string }): Promise<void> {
    if (underway.has(id)) return;
    underway.add(id);
    const card = host.querySelector<HTMLElement>(`[data-decision="${CSS.escape(id)}"]`);
    card?.classList.add("is-busy");
    const r = await api.decide(id, input).catch((err: unknown) => {
      console.error("[tasks] decide", err);
      return { error: "unknown" };
    }).finally(() => underway.delete(id));
    if ("ok" in r) {
      drafts.delete(id);
      if (r.unsaved) showToast(t("task.send.unsaved"), "error", { detail: errorLine("save_failed") });
      if (r.id) deps.onStarted?.(r.id);
      return;
    }
    card?.classList.remove("is-busy");
    showToast(t(r.error === "gone" ? "task.dec.gone" : "task.act.failed"), r.error === "gone" ? "info" : "error", r.error === "gone" ? {} : { detail: errorLine(r.error) });
  }

  host.addEventListener("click", (e) => {
    const say = (e.target as HTMLElement).closest<HTMLElement>("[data-say-open]");
    if (say) {
      e.stopPropagation();
      const id = idOf(say);
      if (!drafts.has(id)) drafts.set(id, "");
      say.setAttribute("aria-expanded", "true");
      const form = say.closest("[data-decision]")!.querySelector<HTMLFormElement>("[data-dec-say]")!;
      form.hidden = false;
      form.querySelector("textarea")!.focus();
      return;
    }
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-pick]");
    if (!el) return;
    e.stopPropagation();
    const id = idOf(el);
    if (el.dataset.pick === "session") {
      const task = deps.taskOf(id);
      if (task) deps.onSession(task);
      return;
    }
    // Written beside it: why not, or how to fix it.
    const text = ["deny", "fix"].includes(el.dataset.pick!) ? drafts.get(id)?.trim() : undefined;
    void send(id, { option: el.dataset.pick!, ...(text ? { text } : {}) });
  });
  host.addEventListener("input", (e) => {
    const id = idOf(e.target as Element);
    if (!id) return;
    drafts.set(id, (e.target as HTMLTextAreaElement).value);
    growField(e.target as HTMLTextAreaElement, FIELD_MAX);
  });
  // A card may be drawn with a draft of several lines in it.
  host.addEventListener("focusin", (e) => {
    if (e.target instanceof HTMLTextAreaElement && e.target.closest("[data-dec-say]")) growField(e.target, FIELD_MAX);
  });
  host.addEventListener("keydown", (e) => {
    if (!sends(e) || !(e.target instanceof HTMLTextAreaElement)) return;
    const form = e.target.closest<HTMLFormElement>("[data-dec-say]");
    if (!form) return;
    e.preventDefault();
    if (!e.repeat) form.requestSubmit();
  });
  host.addEventListener("submit", (e) => {
    const form = (e.target as HTMLElement).closest<HTMLElement>("[data-dec-say]");
    if (!form) return;
    e.preventDefault();
    e.stopPropagation();
    const text = form.querySelector("textarea")!.value.trim();
    if (text) void send(idOf(form), { text });
  });
  return { draftOf: (id) => drafts.get(id) ?? "" };
}
