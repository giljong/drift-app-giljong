import type { Task } from "../shared/task-core.js";
import { reviewEvidence } from "../shared/review-evidence.js";
import { getLocale, t } from "./i18n.js";
import { dayTime, esc } from "./tasks-format.js";

export function conditionHtml(task: Task, reviewer: (kind: string) => string): string {
  const round = task.qa.at(-1);
  if (!round) return "";
  const { rows, missing, obsolete } = reviewEvidence(task);
  const ko = getLocale() === "ko";
  const labels: Record<string, string> = ko
    ? { pass: "확인됨", fail: "실패", unverified: "미확인" }
    : { pass: "Verified", fail: "Failed", unverified: "Unverified" };
  const retry = round.verdict && !task.archived && (task.status === "done" || task.status === "waiting" && task.waitingFor === "decision") &&
    rows.some(row => row.status === "unverified");
  return [
    obsolete ? `<p class="tk-hint">${ko ? "이전 판정 · 재검수 필요" : "Previous review · recheck needed"} · ${esc(dayTime(round.finishedAt ?? round.startedAt))}</p>` : "",
    ...missing.map(f => `<p class="tk-hint">${esc(t("task.evidence.missing"))} · ${esc(f)}</p>`),
    ...rows.map(row => `<details class="tk-more"><summary>${row.id} · <b>${labels[row.status]}</b> · ${esc(row.text)}</summary>
      <ul class="tk-cases">${row.cases.map(c => `<li class="is-${c.result}"><b>${esc(c.name)}</b>
        ${c.evidence ? `<small>${esc(c.evidence)}</small>` : ""}
        ${(c.files ?? []).map(f => `<button type="button" class="tk-link" data-task="${esc(reviewer(c.kind))}" data-evidence="${esc(f)}">${esc(f)}</button>`).join(" ")}</li>`).join("")}</ul>
      ${round.files.length ? `<button type="button" class="ghost tk-btn" data-tab="changes">${esc(t("task.review.see"))}</button>` : ""}
      </details>`),
    retry ? `<button type="button" class="ghost tk-btn" data-retry-conditions="${esc(task.id)}">${ko ? "미확인 조건만 재요청" : "Request unverified conditions only"}</button>` : "",
  ].join("");
}
