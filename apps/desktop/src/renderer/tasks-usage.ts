/** Token usage of personal tasks. Unknown values are named, never filled in. */
import type { TasksBridge } from "../../electron/preload";
import type { TaskView } from "../../electron/tasks/service";
import type { TaskUsage } from "../../electron/tasks/usage";
import { groupUsage, totalTokens, type TaskSettings, type UsageGroupBy, type UsageRow } from "../shared/task-core.js";
import { getLocale, t } from "./i18n.js";
import { agentName, esc, elapsed } from "./tasks-format.js";
import { insights } from "../shared/task-insights.js";
import { projectOf } from "../shared/task-core.js";

function performanceTables(stats: ReturnType<typeof insights>): string {
  const tr = (ko: string, en: string) => getLocale() === "ko" ? ko : en;
  const who = (key: string) => key === "joint" ? tr("공동 작업", "Joint") : key === "unknown" ? "—" : esc(key);
  const table = (headers: string[], body: string[][]) =>
    `<div style="overflow:auto"><table class="tk-use"><thead><tr>${headers.map(h => `<th>${h}</th>`).join("")}</tr></thead>
    <tbody>${body.map(([name, ...cells]) => `<tr><th scope="row">${name}</th>${cells.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  if (!stats.details.length) return "";
  const time = (n?: number) => n == null ? "—" : elapsed(n);
  return `<details><summary>${tr("업무 성과와 대기 시간", "Outcomes and wait times")} · ${stats.details.length}</summary>
    <p class="tk-hint">${tr("기간 중 활동한 업무의 전체 기록입니다. AI 시간은 병렬 작업을 합산합니다. 개입과 대기는 요청과 응답이 연결된 기록만 셉니다. 인계는 전달 후 작업을 시작해야 성공입니다.", "Full histories of tasks active in the period. AI time sums parallel work. Only matched decisions count. Transfer success requires delivery and resumed work.")}</p>
    ${table(["AI", tr("첫 독립 검수 통과 (표본)", "First review pass (sample)"), tr("생략", "Skipped"), tr("중단", "Stopped"), tr("미확인", "Unknown")],
      Array.from(stats.quality, ([key,g]) => {
        const n = g.pass + g.fail;
        return [who(key), n ? Math.round(100*g.pass/n) + "% (" + g.pass + "/" + n + ")" : "— (0)", String(g.skipped), String(g.stopped), String(g.unknown)];
      }))}
    ${table(["AI", tr("작업 시간 합계 (검수 포함)", "Work time including reviews")],
      Array.from(stats.workedBy, ([key,ms]) => [who(key), time(ms)]))}
    ${table([tr("업무", "Task"), "AI", tr("경과", "Elapsed"), tr("AI 합계", "AI time"), tr("개입", "Decisions"), tr("승인 대기", "Approval"), tr("질문 대기", "Question"), tr("한도 대기", "Limit"), tr("재검수", "Retries"), tr("인계 시도 / 성공 / 실패 / 미확인", "Transfers / success / failed / unknown")],
      stats.details.map(x => [esc(x.id + " " + x.title), who(x.key), time(x.elapsed), time(x.work), String(x.decisions), time(x.approvals || undefined), time(x.questions || undefined), time(x.limit), String(x.retries), [x.attempts,x.success,x.failed,x.unknown].join(" / ")]))}
    </details>`;
}

const GROUPS: UsageGroupBy[] = ["rootId", "taskId", "model", "agent", "profileId", "role", "phase", "project", "day"];
const PERIODS = [7, 30, 0];

const compact = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);

export function mountUsageView(deps: {
  api: TasksBridge;
  tasks: () => TaskView[];
  settings: () => TaskSettings | null;
  limits: () => Array<{ label: string; left: number; reset?: string }>;
  /** The project the user is in, "" for all, and what a project is called. */
  project: () => string;
  projectName: (dir: string) => string;
}) {
  /** null: as the project on screen. */
  let only: string | null = null;
  let by: UsageGroupBy = "rootId";
  let days = 30;
  let data: Promise<TaskUsage> | null = null;
  let loadedAt = 0;
  const load = (): Promise<TaskUsage> => {
    if (!data) loadedAt = Date.now();
    return (data ??= deps.api.usage());
  };

  function label(key: string): string {
    if (by === "rootId" || by === "taskId") {
      const x = deps.tasks().find((k) => k.id === key);
      return x ? `${key} ${x.title}` : key;
    }
    if (by === "agent") return agentName(key as "claude");
    if (by === "profileId") return deps.settings()?.profiles.find((p) => p.id === key)?.label ?? key;
    if (by === "role") return t(`task.role.${key}`);
    if (by === "phase") return t(`task.use.phase.${key}`);
    if (by === "project") return deps.projectName(key);
    if (by === "model") return key.replace(/^\w+:/, "");
    return key;
  }

  function inPeriod(rows: UsageRow[]): UsageRow[] {
    if (!days) return rows;
    return rows.filter((r) => r.day >= dayBefore(days - 1));
  }
  function dayBefore(n: number): string {
    const from = new Date();
    from.setDate(from.getDate() - n);
    return `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, "0")}-${String(from.getDate()).padStart(2, "0")}`;
  }
  let sum: number | null = null;
  let sumAt = 0;
  const weekOf = (u: TaskUsage): number | null => {
    const from = dayBefore(6);
    const rows = u.rows.filter(r => r.day >= from);
    return rows.length ? rows.reduce((n, r) => n + totalTokens(r), 0) : null;
  };

  async function render(host: HTMLElement): Promise<void> {
    host.innerHTML = `<p class="tk-hint">…</p>`;
    const u = await load();
    const tasks = deps.tasks();
    const dirs = [...new Set([...u.rows.map((r) => r.project), ...tasks.filter(x => x.id === x.rootId).map(projectOf)])];
    const dir = only ?? deps.project();
    const rows = inPeriod(u.rows).filter((r) => !dir || r.project === dir);
    const groups = groupUsage(rows, by);
    const max = Math.max(1, ...groups.map((g) => g.total));
    const total = rows.reduce((n, r) => n + totalTokens(r), 0);
    const stats = insights(tasks, u.estimatedUsd, dir, days ? new Date(dayBefore(days - 1) + "T00:00:00").getTime() : 0, Date.now());
    const { usd, priced, eligible } = stats;
    const coverage = getLocale() === "ko" ? "기간 내 생성된 업무·하위 업무 중 Claude 추정치" : "Claude estimates for tasks and parts created in period";
    const limits = deps.limits();
    const missing = [...new Set(u.missing.filter(m => stats.included.has(m.taskId)).map((m) => t(`task.use.missing.${m.why}`, { agent: agentName(m.agent as "claude") })))];
    const stat = (name: string, value: string, hint: string, muted = false): string =>
      `<div class="tk-stat"><small>${esc(name)}</small><b${muted ? ' class="is-none"' : ""}>${esc(value)}</b><small>${esc(hint)}</small></div>`;
    host.innerHTML = `
      <div class="tk-stats">
        ${stat(t("task.use.tokens"), rows.length ? compact(total) : "—", t("task.use.tokensHint"))}
        ${stat(t("task.use.limits"), limits.length ? limits.map((l) => `${l.label} ${Math.round(l.left)}%`).join(" · ") : "—", limits.length ? "" : t("task.use.limitsNone"), !limits.length)}
        ${stat(t("task.use.estimate"), priced ? `≈ $${usd.toFixed(2)}` : "—", `${coverage} · ${priced}/${eligible}`, !priced)}
        ${stat(t("task.use.billed"), "—", t("task.use.billedNone"), true)}
      </div>
      <div class="tk-use-tools">
        <div class="ib-seg" role="radiogroup">${PERIODS.map((p) => `<button type="button" role="radio" aria-checked="${p === days}" class="${p === days ? "on" : ""}" data-days="${p}">${esc(t(`task.use.period.${p}`))}</button>`).join("")}</div>
        <label class="tk-field tk-inline"><span>${esc(t("task.use.by.project"))}</span><select data-only><option value="">${esc(t("project.all"))}</option>${[...new Set([...dirs, ...(dir ? [dir] : [])])].map((p) => `<option value="${esc(p)}"${p === dir ? " selected" : ""}>${esc(deps.projectName(p))}</option>`).join("")}</select></label>
        <label class="tk-field tk-inline"><span>${esc(t("task.use.by"))}</span><select data-by>${GROUPS.map((g) => `<option value="${g}"${g === by ? " selected" : ""}>${esc(t(`task.use.by.${g}`))}</option>`).join("")}</select></label>
      </div>
      ${performanceTables(stats)}
      ${groups.length ? `
      <table class="tk-use">
        <thead><tr><th>${esc(t(`task.use.by.${by}`))}</th><th>${esc(t("task.use.col.input"))}</th><th>${esc(t("task.use.col.cache"))}</th><th>${esc(t("task.use.col.output"))}</th><th>${esc(t("task.use.col.total"))}</th></tr></thead>
        <tbody>${groups.map((g) => `<tr><th scope="row"><span title="${esc(label(g.key))}">${esc(label(g.key))}</span><i style="width:${Math.max(1, Math.round((g.total / max) * 100))}%"></i></th><td>${compact(g.tokens.input)}</td><td>${compact(g.tokens.cacheRead + g.tokens.cacheWrite)}</td><td>${compact(g.tokens.output)}</td><td><b title="${g.total.toLocaleString()}">${compact(g.total)}</b></td></tr>`).join("")}</tbody>
      </table>` : `<p class="tk-hint">${esc(t("task.use.empty"))}</p>`}
      ${missing.length ? `<p class="tk-hint">${esc(t("task.use.missing", { list: missing.join(", ") }))}</p>` : ""}`;
    host.querySelectorAll<HTMLButtonElement>("[data-days]").forEach((b) => {
      b.onclick = () => {
        days = Number(b.dataset.days);
        void render(host);
      };
    });
    host.querySelector<HTMLSelectElement>("[data-only]")!.onchange = (e) => {
      only = (e.target as HTMLSelectElement).value;
      void render(host);
    };
    host.querySelector<HTMLSelectElement>("[data-by]")!.onchange = (e) => {
      by = (e.target as HTMLSelectElement).value as UsageGroupBy;
      void render(host);
    };
  }

  return {
    render: (host: HTMLElement) => {
      only = null;
      void render(host);
    },
    /** All projects in two lines, for the overview. Drawn again when the records have been read. */
    short(redraw: () => void): string {
      const limits = deps.limits();
      // The records grow all the time; for a number in passing once a minute is enough.
      if (Date.now() - sumAt > 60_000) {
        sumAt = Date.now();
        void load().then((u) => { sum = weekOf(u); redraw(); }, () => undefined);
      }
      return `<section><h2>${esc(t("task.usage"))}</h2><p>${esc(sum === null ? "…" : t("project.week", { n: compact(sum) }))}</p>${limits.length ? `<ul class="pj-limits">${limits.map((l) => `<li><span>${esc(l.label)}</span><span class="tk-bar"><i style="width:${Math.max(0, Math.min(100, Math.round(l.left)))}%"></i></span><b>${esc(t("task.use.left", { n: String(Math.round(l.left)) }))}</b></li>`).join("")}</ul>` : `<p class="tk-hint">${esc(t("task.use.limitsNone"))}</p>`}<div class="tk-actions"><button type="button" class="ghost tk-btn" data-pj-do="usage">${esc(t("project.usageMore"))}</button></div></section>`;
    },
    async tokensOfProject(dir: string): Promise<number | null> {
      const rows = (await load()).rows.filter((r) => r.project === dir && r.day >= dayBefore(29));
      return rows.length ? rows.reduce((n, r) => n + totalTokens(r), 0) : null;
    },
    /** Task events come in bursts; reading the records again every 10 s is enough. */
    invalidate: () => {
      if (Date.now() - loadedAt > 10_000) data = null;
    },
    async tokensOf(ids: string[]): Promise<number | null> {
      const u = await load();
      const rows = u.rows.filter((r) => ids.includes(r.taskId));
      return rows.length ? rows.reduce((n, r) => n + totalTokens(r), 0) : null;
    },
  };
}
