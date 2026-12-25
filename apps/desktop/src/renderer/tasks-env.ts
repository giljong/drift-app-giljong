/** Where agents run and what a task's folder needs: the parts of settings, project and task that show it. */
import type { ResourceView } from "../../electron/tasks/service";
import type { TaskView } from "../../electron/tasks/service";
import type { EnvConfig, TaskEnv } from "../shared/task-env.js";
import { commandKnown, speaksAcp, type AgentProfile, type TaskRuntime } from "../shared/task-core.js";
import { t } from "./i18n.js";
import { esc } from "./tasks-format.js";

const options = (rows: Array<[string, string]>, now: string): string => rows.map(([v, l]) => `<option value="${esc(v)}"${v === now ? " selected" : ""}>${esc(l)}</option>`).join("");

// ── settings: one agent ───────────────────────────────────────────────────

/** Tools that speak ACP themselves. What they can do is asked, not assumed. */
export const ACP_COMMANDS = ["gemini --acp", "cursor-agent acp", "copilot --acp", "qwen --acp", "kimi acp", "goose acp", "claude-agent-acp", "codex-acp"];

/** A choice that is saved only once its field is filled. */
export function profilePlaceHtml(p: AgentProfile, hosts: Array<{ id: string; name: string }>, picked: string | undefined, checked: string): string {
  if (!speaksAcp(p.agent) || p.connection) return "";
  const rt = p.runtime;
  const now = picked ?? (rt.kind === "ssh" ? `ssh:${rt.hostId}` : rt.kind);
  const list: Array<[string, string]> = [["local", t("task.set.place.local")], ...hosts.map((h): [string, string] => [`ssh:${h.id}`, `SSH · ${h.name}`]), ["docker", t("task.set.place.docker")]];
  if (!list.some(([v]) => v === now)) list.push([now, `SSH · ${t("task.reason.no_host").split(".")[0]}`]);
  return `
    <label class="tk-field tk-grow"><span>${esc(t("task.set.command"))}</span><input data-f="command" list="tk-acp-commands" spellcheck="false" placeholder="${esc(p.agent === "opencode" ? "opencode acp" : t("task.set.commandHint"))}" value="${esc(p.command ?? "")}" /></label>
    <label class="tk-field"><span>${esc(t("task.set.place"))}</span><select data-place>${options(list, now)}</select></label>
    ${now === "docker" ? `<label class="tk-field tk-grow"><span>${esc(t("task.set.image"))}</span><input data-place-image spellcheck="false" placeholder="${esc(t("task.set.imageHint"))}" value="${esc(rt.kind === "docker" ? rt.image : "")}" /></label>` : ""}
    ${now.startsWith("ssh:") ? `<label class="tk-field tk-grow"><span>${esc(t("task.set.remoteCwd"))}</span><input data-place-cwd spellcheck="false" placeholder="~/.drift/work" value="${esc(rt.kind === "ssh" ? (rt.cwd ?? "") : "")}" /></label>` : ""}
    <button type="button" class="ghost tk-btn" data-check${commandKnown(p) ? "" : " disabled"}>${esc(t("task.set.check"))}</button>
    ${commandKnown(p) ? "" : `<small class="tk-warn">${esc(t("task.set.commandNone"))}</small>`}
    ${checked ? `<small class="tk-hint" role="status">${esc(checked)}</small>` : ""}
    <small class="tk-hint">${esc(t(now === "docker" ? "task.set.dockerHint" : now.startsWith("ssh:") ? "task.set.sshHint" : "task.set.acpHint"))}</small>`;
}

/** null: something is still missing. */
export function placeFrom(value: string, image: string, cwd: string): TaskRuntime | null {
  if (value.startsWith("ssh:")) return { kind: "ssh", hostId: value.slice(4), ...(cwd.trim() ? { cwd: cwd.trim() } : {}) };
  if (value === "docker") return image.trim() ? { kind: "docker", image: image.trim() } : null;
  return { kind: "local" };
}

// ── settings: one project ─────────────────────────────────────────────────

export function projectEnvHtml(e: EnvConfig | undefined): string {
  const line = (key: "setup" | "dev" | "cleanup", hint: string): string =>
    `<label class="tk-field"><span>${esc(t(`project.env.${key}`))}</span><input data-pj-env="${key}" spellcheck="false" maxlength="4000" placeholder="${esc(hint)}" value="${esc(e?.[key] ?? "")}"/></label>`;
  const area = (key: "copy" | "vars", hint: string, value: string): string =>
    `<label class="tk-field"><span>${esc(t(`project.env.${key}`))}</span><textarea data-pj-env="${key}" rows="3" spellcheck="false" placeholder="${esc(hint)}">${esc(value)}</textarea></label>`;
  return `<section class="tk-sec"><h3>${esc(t("project.env"))}</h3><p class="tk-hint">${esc(t("project.envHint"))}</p>
    <div class="tk-env-form">
      ${line("setup", "npm ci")}
      ${area("copy", t("project.env.copyHint"), (e?.copy ?? []).join("\n"))}
      ${line("dev", t("project.env.devHint"))}
      ${area("vars", "DATABASE_URL=file:$DRIFT_TASK_DATA/dev.db", Object.entries(e?.vars ?? {}).map(([k, v]) => `${k}=${v}`).join("\n"))}
      <p class="tk-hint">${esc(t("project.env.varsHint"))}</p>
      ${line("cleanup", "")}
      <label class="tk-check"><input type="checkbox" data-pj-env="keepServer" ${e?.keepServer ? "checked" : ""}/>${esc(t("project.env.keep"))}</label>
    </div></section>`;
}

/** What the form says. The main process checks it once more (normalizeEnvConfig). */
export function readProjectEnv(host: ParentNode): EnvConfig | undefined {
  const out: EnvConfig = {};
  host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-pj-env]").forEach((el) => {
    const key = el.dataset.pjEnv!;
    const v = el.value.trim();
    if (key === "keepServer") {
      if ((el as HTMLInputElement).checked) out.keepServer = true;
    } else if (key === "copy" || key === "vars") {
      const rows = v.split("\n").map((r) => r.trim()).filter(Boolean);
      if (!rows.length) return;
      if (key === "copy") out.copy = rows;
      else out.vars = Object.fromEntries(rows.filter((r) => r.indexOf("=") > 0).map((r) => [r.slice(0, r.indexOf("=")).trim(), r.slice(r.indexOf("=") + 1).trim()]));
    } else if (v && (key === "setup" || key === "dev" || key === "cleanup")) out[key] = v;
  });
  return Object.keys(out).length ? out : undefined;
}

// ── one task ──────────────────────────────────────────────────────────────

const PHASE_TONE = { off: "rest", starting: "work", on: "ok", failed: "bad", stopped: "rest" } as const;

export type EnvFacts = {
  rows: Array<[string, string]>;
  /** State of the server; null when the project has no start command. */
  server: { text: string; tone: string; url: string; canStart: boolean; canStop: boolean } | null;
  tidy: boolean;
};

/** The same facts for the window and the phone. */
export function envFacts(x: TaskView, family: readonly TaskView[], cfg: EnvConfig | undefined, place: string): EnvFacts {
  const root = family.find((k) => k.id === x.rootId) ?? x;
  // Without a folder of its own a task shares the environment of its root.
  const env: TaskEnv | undefined = (x.worktree ? x : root).env;
  const rows: Array<[string, string]> = [];
  if (place) rows.push([t("task.env.place"), place]);
  if (x.worktree) rows.push([t("task.env.folder"), t(x.worktree.removed ? "task.env.folder.gone" : "task.env.folder.own", { branch: x.worktree.branch })]);
  if (env?.setup) rows.push([t("task.env.setup"), t(`task.env.setup.${env.setup.state}`)]);
  if (env?.port && (env.server || cfg?.dev)) rows.push([t("task.env.port"), String(env.server?.phase === "on" && env.server.url ? new URL(env.server.url).port : env.port)]);
  const phase = env?.server?.phase ?? "off";
  const busy = phase === "on" || phase === "starting";
  const gone = Boolean(x.worktree?.removed);
  return {
    rows,
    server: cfg?.dev || env?.server ? { text: t(`task.env.phase.${phase}`), tone: PHASE_TONE[phase], url: phase === "on" ? (env?.server?.url ?? "") : "", canStart: Boolean(cfg?.dev) && !busy && !gone, canStop: busy } : null,
    tidy: x.id === x.rootId && /^(done|cancelled)$/.test(x.status) && family.some((k) => k.worktree && !k.worktree.removed),
  };
}

export function envHtml(f: EnvFacts, btn: (action: string, cls?: string) => string, use: ResourceView["use"][string] | undefined, log: string | undefined, id: string): string {
  if (!f.rows.length && !f.server) return "";
  const rows = use ? [...f.rows, [t("task.env.use"), t("task.env.useText", { cpu: String(use.cpu), mem: use.memMb.toLocaleString(), n: String(use.processes) })] as [string, string]] : f.rows;
  const s = f.server;
  return `<dl class="tk-meta">${s ? `<dt>${esc(t("task.env.server"))}</dt><dd><span class="tk-pill tk-${s.tone}">${esc(s.text)}</span> ${s.url ? esc(s.url) : ""}</dd>` : ""}${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
    <div class="tk-actions">${s?.canStart ? btn("server-start", "primary") : ""}${s?.canStop ? btn("server-stop") : ""}${f.tidy ? btn("tidy") : ""}</div>
    <details class="tk-more" data-key="envlog:${esc(id)}" data-env-log="${esc(id)}"${log === undefined ? "" : " open"}><summary>${esc(t("task.env.log"))}</summary><pre>${esc(log === undefined ? "…" : log || t("task.env.logEmpty"))}</pre></details>`;
}
