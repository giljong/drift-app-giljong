/** Decision cards: one look and one way to answer for questions, approvals, failed reviews and stopped accounts. */
import type { TasksBridge } from "../../electron/preload";
import type { Decision, DecisionOption } from "../shared/decisions.js";
import { t } from "./i18n.js";
import { renderMarkdown } from "./markdown.js";
import { clockTime, esc } from "./tasks-format.js";
import { showToast } from "./toast.js";

const known = (key: string, vars?: Record<string, string>): string => {
  const s = t(key, vars);
  return s === key ? "" : s;
};

function optionText(d: Decision, o: DecisionOption): string {
  if (o.id.startsWith("handoff:")) return t("task.dec.handoff", { name: o.label ?? "" });
  if (o.label) return o.label;
  if (d.kind === "result" && o.id === "accept") return t("task.dec.confirm");
  if (o.id === "resume") return t("task.act.tryNow");
  if (o.id === "origin-seen") return t("task.act.originKeep");
  return known(`task.dec.${o.id}`) || t(`task.act.${o.id}`);
}

/** What it is about, in one line: list rows and notifications. */
export function decisionLine(d: Decision): string {
  if (d.kind === "approval") return d.tool ? `${d.tool.name}: ${d.tool.detail.split("\n")[0]}` : t(`task.reason.${d.reason === "start" || d.reason === "submit" ? d.reason : "prompt"}`);
  if (d.kind === "question") return d.text.split("\n")[0]!;
  if (d.kind === "account") return d.resetsAt ? t("task.hold.reset", { time: clockTime(d.resetsAt) }) : t("task.hold.unknown");
  if (d.kind === "origin") return t(`task.origin.${d.reason}`, { by: d.text });
  if (d.kind === "result") return t("task.dec.resultLine");
  return known(`task.reason.${d.reason}`) || d.text.split("\n")[0] || t(`task.status.${d.reason}`);
}

export function decisionHtml(d: Decision, o: { showTask?: boolean; draft?: string } = {}): string {
  const long = d.kind === "question" || d.kind === "stuck" || d.kind === "origin" || (d.kind === "qa" && d.text);
  const written = d.options.some((x) => x.detail || (x.label && !x.id.startsWith("handoff:")));
  const button = (x: DecisionOption): string =>
    `<button type="button" class="tk-btn ${x.recommended || x.tone === "primary" ? "primary" : x.tone === "danger" ? "danger" : "ghost"}" data-pick="${esc(x.id)}">${esc(optionText(d, x))}</button>`;
  const row = (x: DecisionOption): string =>
    `<button type="button" class="tk-opt${x.recommended ? " is-rec" : ""}" data-pick="${esc(x.id)}"><b>${esc(optionText(d, x))}${x.recommended ? `<em>${esc(t("task.dec.recommended"))}</em>` : ""}</b>${x.detail ? `<small>${esc(x.detail)}</small>` : ""}</button>`;
  const fact = (label: string, text?: string): string => (text ? `<dt>${esc(label)}</dt><dd>${esc(text)}</dd>` : "");
  const facts = fact(t("task.dec.background"), d.background) + fact(t("task.dec.why"), d.why) + fact(t("task.dec.impact"), d.impact);
  const body =
    d.kind === "approval" && d.tool
      ? `${d.text ? `<p>${esc(d.text)}</p>` : ""}<pre class="tk-dec-tool">${esc(d.tool.detail)}</pre>`
      : `${d.kind === "question" ? "" : `<p>${esc(decisionLine(d))}</p>`}${long && d.kind !== "origin" ? `<div class="msg-body md">${renderMarkdown(d.text)}</div>` : ""}${d.kind === "origin" && d.reason === "changed" ? `<details class="tk-more"><summary>${esc(t("task.origin.newText"))}</summary><div class="msg-body md">${renderMarkdown(d.text)}</div></details>` : ""}`;
  return `
    <article class="tk-dec tk-dec-${d.kind}" data-decision="${esc(d.id)}">
      <header><b>${esc(d.kind === "approval" && d.tool ? t("task.dec.kind.approvalOf", { tool: d.tool.name }) : t(`task.dec.kind.${d.kind}`))}</b>
        ${o.showTask ? `<button type="button" class="tk-link" data-open="${esc(d.taskId)}">${esc(d.taskTitle)}</button>` : ""}
        <time>${esc(clockTime(d.at))}</time></header>
      ${body}
      ${d.tool?.risks.length ? `<p class="tk-dec-risk">${d.tool.risks.map((r) => esc(t(`task.dec.risk.${r}`))).join(" · ")}</p>` : ""}
      ${facts ? `<dl class="tk-dec-facts">${facts}</dl>` : ""}
      ${d.options.length ? `<div class="${written ? "tk-opts" : "tk-actions"}">${d.options.map(written ? row : button).join("")}</div>` : ""}
      ${d.consent && d.kind === "question" ? `<p class="tk-hint">${esc(t("task.dec.consent"))}</p>` : ""}
      ${d.freeText ? `<form class="tk-dec-say" data-dec-say><input type="text" maxlength="4000" value="${esc(o.draft ?? "")}" placeholder="${esc(t(d.kind === "question" ? "task.dec.write" : d.kind === "approval" ? "task.dec.denyWhy" : "task.dec.change"))}" aria-label="${esc(t("task.dec.write"))}"/><button type="submit" class="ghost tk-btn">${esc(t("task.input.send"))}</button></form>` : ""}
    </article>`;
}

/** Clicks and answers inside `host`. `onSession` opens the terminal for what only it can answer. */
export function wireDecisions(host: HTMLElement, api: TasksBridge, deps: { taskOf: (decisionId: string) => string | undefined; onSession: (taskId: string) => void }): { draftOf: (id: string) => string } {
  const drafts = new Map<string, string>();
  const idOf = (el: Element): string => el.closest<HTMLElement>("[data-decision]")?.dataset.decision ?? "";

  async function send(id: string, input: { option?: string; text?: string }): Promise<void> {
    const card = host.querySelector<HTMLElement>(`[data-decision="${CSS.escape(id)}"]`);
    card?.classList.add("is-busy");
    const r = await api.decide(id, input);
    if ("ok" in r) {
      drafts.delete(id);
      return;
    }
    card?.classList.remove("is-busy");
    showToast(t(r.error === "gone" ? "task.dec.gone" : "task.act.failed"), r.error === "gone" ? "info" : "error", r.error === "gone" ? {} : { detail: r.error });
  }

  host.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-pick]");
    if (!el) return;
    e.stopPropagation();
    const id = idOf(el);
    if (el.dataset.pick === "session") {
      const task = deps.taskOf(id);
      if (task) deps.onSession(task);
      return;
    }
    const text = el.dataset.pick === "deny" ? drafts.get(id) : undefined;
    void send(id, { option: el.dataset.pick!, ...(text ? { text } : {}) });
  });
  host.addEventListener("input", (e) => {
    const id = idOf(e.target as Element);
    if (id) drafts.set(id, (e.target as HTMLInputElement).value);
  });
  host.addEventListener("submit", (e) => {
    const form = (e.target as HTMLElement).closest<HTMLElement>("[data-dec-say]");
    if (!form) return;
    e.preventDefault();
    e.stopPropagation();
    const text = form.querySelector("input")!.value.trim();
    if (text) void send(idOf(form), { text });
  });
  return { draftOf: (id) => drafts.get(id) ?? "" };
}
