import type { Live } from "../shared/activity.js";
import { isQaRole, qaKindOf, type CheckStep, type FollowUp, type Task } from "../shared/task-core.js";
import { checkingNow, elapsed, esc, preparing, reviewPending } from "./tasks-format.js";
import { t } from "./i18n.js";

export type Receipt = { requestId: string; previous?: string; status?: boolean };
export const lastInstruction = (x: Pick<Task, "outbox">) =>
  x.outbox?.filter(m => m.kind === "instruction" && m.from === "user").at(-1);

export function receiptText(x: Pick<Task, "outbox" | "session" | "report" | "followUps" | "uncertainInstructions" | "instructionIds">, ack?: Receipt): string {
  if (ack && x.followUps?.some(f => f.requestId === ack.requestId)) return t("task.event.follow:queued");
  const last = lastInstruction(x);
  if (!ack && !last) return "";
  // sentAt alone is persisted before dispatch. The engine clears open on confirmation.
  const delivered = ack?.requestId === "" && !last ? x.session === "working" || !!x.report :
    last && last.sentAt !== undefined && !last.open && !x.uncertainInstructions?.includes(last.id)
    && (!ack?.requestId || (last.id !== ack.previous && x.instructionIds?.includes(ack.requestId)));
  return t(delivered ? "task.follow.sent" : "task.follow.accepted");
}

export function currentLive(x: Task, root: Task | undefined, live?: Live): Live | undefined {
  if (!live) return;
  if (!isQaRole(x.role)) {
    if (x.role === "lead" && (live.at < (x.addenda.at(-1)?.at ?? 0) ||
        (x.status === "checking" && (preparing(x) || live.at < x.qa.at(-1)!.startedAt)))) return;
    return live;
  }
  const round = root?.qa.at(-1);
  if (!root || root.status !== "checking" || !round || round.verdict || round.stopped ||
      reviewPending(root) || live.at < round.startedAt) return;
  const kind = qaKindOf(x.role);
  if (round.checksPending && kind !== "func") return;
  return round.kinds.includes(kind) && !round.results[kind] ? live : undefined;
}

export function queueHtml(active?: FollowUp, queue: FollowUp[] = []): string {
  const content = (item: FollowUp) => `<p>${esc(item.text)}</p>${item.files?.map(f => `<small>${esc(f.name)}</small>`).join(" ") ?? ""}`;
  return (active ? `<b>${esc(t("task.follow.active"))}</b>${content(active)}` : "") +
    (queue.length ? `<b>${esc(t("task.follow.list"))} (${queue.length})</b><ol>${queue.map(item =>
      `<li>${content(item)}${(["edit", "cancel"] as const).map(mode =>
        `<button type="button" class="ghost tk-btn" data-follow="${mode}" data-item="${esc(item.id)}" data-revision="${item.revision}">${esc(t("task.follow." + mode))}</button>`
      ).join("")}</li>`).join("")}</ol>` : "");
}

export function stepTimes(step: CheckStep, now: number): string {
  const waitEnd = step.startedAt ?? step.finishedAt ?? (step.status === "queued" ? now : undefined);
  const end = step.finishedAt ?? (step.status === "running" ? now : undefined);
  return [
    waitEnd !== undefined ? t("task.step.wait") + " " + elapsed(waitEnd - step.queuedAt) : "",
    step.startedAt !== undefined && end !== undefined ? t("task.step.run") + " " + elapsed(end - step.startedAt) : "",
  ].filter(Boolean).join(" · ");
}

export function stepsHtml(steps: CheckStep[] = [], ticking = false): string {
  if (!steps.length) return "";
  return `<ol class="tk-steps">${steps.map((step, i) => {
    const action = step.status === "timeout" ? "late" : step.status === "skipped" ? "skip" :
      step.status === "error" || step.status === "failed" ? "retry" : "";
    const ongoing = ticking && (step.status === "queued" || step.status === "running");
    return `<li><code>${esc(step.command)}</code> <b>${esc(t("task.step." + step.status))}</b>
      ${step.reused ? esc(t("task.step.reused")) : ""}
      <small${ongoing ? ` data-step-time="${i}"` : ""}>${esc(stepTimes(step, Date.now()))}</small>
      ${step.reason ? `<p>${esc(step.reason)}</p>` : ""}${action ? `<p>${esc(t("task.step." + action))}</p>` : ""}</li>`;
  }).join("")}</ol>`;
}

export function currentSteps(x: Task): string {
  return checkingNow(x) ? stepsHtml(x.checkSteps, true) : "";
}
