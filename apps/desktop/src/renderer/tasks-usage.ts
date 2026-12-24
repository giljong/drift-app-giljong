/** Token usage of personal tasks. Unknown values are named, never filled in. */
import type { TasksBridge } from "../../electron/preload";
import type { TaskView } from "../../electron/tasks/service";
import type { TaskUsage } from "../../electron/tasks/usage";
import { groupUsage, totalTokens, type TaskSettings, type UsageGroupBy, type UsageRow } from "../shared/task-core.js";
import { t } from "./i18n.js";
import { agentName, esc, shortPath } from "./tasks-format.js";

const GROUPS: UsageGroupBy[] = ["rootId", "taskId", "model", "agent", "profileId", "role", "phase", "project", "day"];
const PERIODS = [7, 30, 0];

const compact = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n);

export function mountUsageView(deps: {
  api: TasksBridge;
  tasks: () => TaskView[];
  settings: () => TaskSettings | null;
  limits: () => Array<{ label: string; left: number; reset?: string }>;
}) {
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
    if (by === "project") return shortPath(key);
    if (by === "model") return key.replace(/^\w+:/, "");
    return key;
  }

  function inPeriod(rows: UsageRow[]): UsageRow[] {
    if (!days) return rows;
    const from = new Date(Date.now() - (days - 1) * 86_400_000);
    const key = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, "0")}-${String(from.getDate()).padStart(2, "0")}`;
    return rows.filter((r) => r.day >= key);
  }

  async function render(host: HTMLElement): Promise<void> {
    host.innerHTML = `<p class="tk-hint">…</p>`;
    const u = await load();
    const rows = inPeriod(u.rows);
    const groups = groupUsage(rows, by);
    const max = Math.max(1, ...groups.map((g) => g.total));
    const total = rows.reduce((n, r) => n + totalTokens(r), 0);
    const usd = Object.values(u.estimatedUsd).reduce((a, b) => a + b, 0);
    const limits = deps.limits();
    const missing = [...new Set(u.missing.map((m) => t(`task.use.missing.${m.why}`, { agent: agentName(m.agent as "claude") })))];
    const stat = (name: string, value: string, hint: string, muted = false): string =>
      `<div class="tk-stat"><small>${esc(name)}</small><b${muted ? ' class="is-none"' : ""}>${esc(value)}</b><small>${esc(hint)}</small></div>`;
    host.innerHTML = `
      <div class="tk-stats">
        ${stat(t("task.use.tokens"), compact(total), t("task.use.tokensHint"))}
        ${stat(t("task.use.limits"), limits.length ? limits.map((l) => `${l.label} ${Math.round(l.left)}%`).join(" · ") : "—", limits.length ? "" : t("task.use.limitsNone"), !limits.length)}
        ${stat(t("task.use.estimate"), usd > 0 ? `≈ $${usd.toFixed(2)}` : "—", t("task.use.estimateHint"), usd <= 0)}
        ${stat(t("task.use.billed"), "—", t("task.use.billedNone"), true)}
      </div>
      <div class="tk-use-tools">
        <div class="ib-seg" role="radiogroup">${PERIODS.map((p) => `<button type="button" role="radio" aria-checked="${p === days}" class="${p === days ? "on" : ""}" data-days="${p}">${esc(t(`task.use.period.${p}`))}</button>`).join("")}</div>
        <label class="tk-field tk-inline"><span>${esc(t("task.use.by"))}</span><select data-by>${GROUPS.map((g) => `<option value="${g}"${g === by ? " selected" : ""}>${esc(t(`task.use.by.${g}`))}</option>`).join("")}</select></label>
      </div>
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
    host.querySelector<HTMLSelectElement>("[data-by]")!.onchange = (e) => {
      by = (e.target as HTMLSelectElement).value as UsageGroupBy;
      void render(host);
    };
  }

  return {
    render: (host: HTMLElement) => void render(host),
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
