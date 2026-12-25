/** Where agents run and what a task's folder needs: the parts of settings, project and task that show it. */
import type { ResourceView } from "../../electron/tasks/service";
import type { TaskView } from "../../electron/tasks/service";
import { MAX_COPY, MAX_VARS, normalizeEnvConfig, type EnvConfig, type TaskEnv } from "../shared/task-env.js";
import { commandKnown, IMAGE_RE, isFinished, placeWorks, speaksAcp, type AgentProfile, type TaskRuntime } from "../shared/task-core.js";
import { t } from "./i18n.js";
import { errorLine, esc } from "./tasks-format.js";

const options = (rows: Array<[string, string]>, now: string): string => rows.map(([v, l]) => `<option value="${esc(v)}"${v === now ? " selected" : ""}>${esc(l)}</option>`).join("");

// ── settings: one agent ───────────────────────────────────────────────────

/** Tools that speak ACP themselves. What they can do is asked, not assumed. */
export const ACP_COMMANDS = ["gemini --acp", "cursor-agent acp", "copilot --acp", "qwen --acp", "kimi acp", "goose acp", "claude-agent-acp", "codex-acp"];

/** A choice that is saved only once its field is filled. */
export function profilePlaceHtml(p: AgentProfile, hosts: Array<{ id: string; name: string }>, picked: string | undefined, checked: string, image?: string): string {
  const rt = p.runtime;
  if (!speaksAcp(p.agent) || p.connection) {
    // Kept from older settings: it runs nowhere until the user says where.
    if (rt.kind === "local") return "";
    return `<label class="tk-field"><span>${esc(t("task.set.place"))}</span><select data-place>${options([["", t("task.set.place.unsupported")], ["local", t("task.set.place.local")]], "")}</select></label><small class="tk-warn">${esc(t("task.set.place.onlyAcp"))}</small>`;
  }
  const now = picked ?? (rt.kind === "ssh" ? `ssh:${rt.hostId}` : rt.kind);
  const list: Array<[string, string]> = [["local", t("task.set.place.local")], ...hosts.map((h): [string, string] => [`ssh:${h.id}`, `SSH · ${h.name}`]), ["docker", t("task.set.place.docker")]];
  // On screen, but not stored yet: a check would try the old place.
  const open = picked !== undefined || !placeWorks(p);
  if (!list.some(([v]) => v === now)) list.push([now, `SSH · ${t("task.reason.no_host").split(".")[0]}`]);
  return `
    <label class="tk-field tk-grow"><span>${esc(t("task.set.command"))}</span><input data-f="command" list="tk-acp-commands" spellcheck="false" placeholder="${esc(p.agent === "opencode" ? "opencode acp" : t("task.set.commandHint"))}" value="${esc(p.command ?? "")}" /></label>
    <label class="tk-field"><span>${esc(t("task.set.place"))}</span><select data-place>${options(list, now)}</select></label>
    ${now === "docker" ? `<label class="tk-field tk-grow"><span>${esc(t("task.set.image"))}</span><input data-place-image spellcheck="false" placeholder="${esc(t("task.set.imageHint"))}" value="${esc(image ?? (rt.kind === "docker" ? rt.image : ""))}" /></label>${open ? `<small class="tk-warn">${esc(t(image?.trim() ? "task.set.imageBad" : "task.set.imageNone"))}</small>` : ""}` : ""}
    ${now.startsWith("ssh:") ? `<label class="tk-field tk-grow"><span>${esc(t("task.set.remoteCwd"))}</span><input data-place-cwd spellcheck="false" placeholder="~/.drift/work" value="${esc(rt.kind === "ssh" ? (rt.cwd ?? "") : "")}" /></label>` : ""}
    <button type="button" class="ghost tk-btn" data-check${commandKnown(p) && !open ? "" : " disabled"}>${esc(t("task.set.check"))}</button>
    ${commandKnown(p) ? "" : `<small class="tk-warn">${esc(t("task.set.commandNone"))}</small>`}
    <small class="tk-hint" role="status" data-checked${checked ? "" : " hidden"}>${esc(checked)}</small>
    <small class="tk-hint">${esc(t(now === "docker" ? "task.set.dockerHint" : now.startsWith("ssh:") ? "task.set.sshHint" : "task.set.acpHint"))}</small>`;
}

/** null: something is still missing. */
export function placeFrom(value: string, image: string, cwd: string): TaskRuntime | null {
  if (value.startsWith("ssh:")) return { kind: "ssh", hostId: value.slice(4), ...(cwd.trim() ? { cwd: cwd.trim() } : {}) };
  if (value === "docker") return IMAGE_RE.test(image.trim()) ? { kind: "docker", image: image.trim() } : null;
  return { kind: "local" };
}

// ── settings: one project ─────────────────────────────────────────────────

export function projectEnvHtml(e: EnvConfig | undefined): string {
  const line = (key: "setup" | "dev" | "cleanup", hint: string): string =>
    `<label class="tk-field"><span>${esc(t(`project.env.${key}`))}</span><input data-pj-env="${key}" spellcheck="false" placeholder="${esc(hint)}" value="${esc(e?.[key] ?? "")}"/></label>`;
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

/** What the form says. What cannot be kept (projectEnvProblems tells it) does not take the stored value with it. */
export function readProjectEnv(host: ParentNode, stored?: EnvConfig): EnvConfig | undefined {
  const out: EnvConfig = {};
  host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-pj-env]").forEach((el) => {
    const key = el.dataset.pjEnv!;
    const v = el.value.trim();
    if (key === "keepServer") {
      if ((el as HTMLInputElement).checked) out.keepServer = true;
    } else if (key === "copy" || key === "vars") {
      const rows = v.split("\n").map((r) => r.trim()).filter(Boolean);
      if (!rows.length) return;
      if (key === "copy") {
        // Which of them is one too many is not for Drift to choose.
        if (rows.length > MAX_COPY && stored?.copy) return void (out.copy = stored.copy);
        const good = rows.filter((r) => normalizeEnvConfig({ copy: [r] }));
        const all = good.length < rows.length ? [...new Set([...good, ...(stored?.copy ?? [])])] : good;
        if (all.length) out.copy = all.slice(0, MAX_COPY);
        return;
      }
      if (rows.length > MAX_VARS && stored?.vars) return void (out.vars = stored.vars);
      const vars: Record<string, string> = {};
      let bad = false;
      for (const r of rows) {
        const at = r.indexOf("=");
        const [name, value] = [r.slice(0, Math.max(0, at)).trim(), r.slice(at + 1).trim()];
        if (at > 0 && normalizeEnvConfig({ vars: { [name]: value } })) vars[name] = value;
        else bad = true;
      }
      const all = bad ? { ...stored?.vars, ...vars } : vars;
      if (Object.keys(all).length) out.vars = all;
    } else if (v && (key === "setup" || key === "dev" || key === "cleanup")) {
      const kept = normalizeEnvConfig({ [key]: v }) ? v : stored?.[key];
      if (kept) out[key] = kept;
    }
  });
  return Object.keys(out).length ? out : undefined;
}

/** What was typed but would not be kept, line by line, with the reason. */
export function projectEnvProblems(host: ParentNode): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const say = (line: string, why: string): void => { out.push(`${line.length > 60 ? `${line.slice(0, 60)}…` : line}: ${t(`project.env.bad.${why}`)}`); };
  host.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-pj-env]").forEach((el) => {
    const key = el.dataset.pjEnv!;
    const v = el.value.trim();
    if (!v || key === "keepServer") return;
    if (key !== "copy" && key !== "vars") {
      if (!normalizeEnvConfig({ [key]: v })) say(v, "long");
      return;
    }
    const rows = v.split("\n").map((r) => r.trim()).filter(Boolean);
    if (rows.length > (key === "copy" ? MAX_COPY : MAX_VARS)) say(t(`project.env.${key}`), "many");
    for (const row of rows) {
      if (key === "copy") {
        if (!normalizeEnvConfig({ copy: [row] })) say(row, "path");
        continue;
      }
      const name = row.slice(0, Math.max(0, row.indexOf("="))).trim();
      if (!name) say(row, "noValue");
      else if (seen.has(name)) say(name, "twice");
      else if (!normalizeEnvConfig({ vars: { [name]: row.slice(row.indexOf("=") + 1).trim() } })) say(name, "name");
      seen.add(name);
    }
  });
  return out;
}

// ── one task ──────────────────────────────────────────────────────────────

const PHASE_TONE = { off: "rest", starting: "work", on: "ok", failed: "bad", stopped: "rest" } as const;

export type EnvFacts = {
  rows: Array<[string, string]>;
  /** State of the server; null when the project has no start command. */
  server: { text: string; tone: string; url: string; canStart: boolean; canStop: boolean } | null;
  tidy: boolean;
};

/** Where the AI of a task runs, when that is not simply here: the place its session was opened in, not what the profile says by now. */
export function placeLabel(x: Pick<TaskView, "sessions" | "profileId">, profiles: readonly AgentProfile[], hosts: ReadonlyArray<{ id: string; name: string }>): string {
  const s = x.sessions.at(-1);
  // Earlier versions only noted that it was another computer, and which copy it worked in.
  if (s && !s.runtime && s.remote) return ["SSH", hosts.find((h) => h.id === s.copy?.hostId)?.name].filter(Boolean).join(" · ");
  const rt = s ? s.runtime : profiles.find((p) => p.id === x.profileId)?.runtime;
  if (rt?.kind === "ssh") return ["SSH", hosts.find((h) => h.id === rt.hostId)?.name ?? t("task.env.place.gone")].filter(Boolean).join(" · ");
  // The image's own name: before it can stand the address of a registry.
  return rt?.kind === "docker" ? `Docker · ${rt.image.split("/").at(-1)}` : "";
}

/** The same facts for the window and the phone. */
export function envFacts(x: TaskView, family: readonly TaskView[], cfg: EnvConfig | undefined, place: string): EnvFacts {
  const root = family.find((k) => k.id === x.rootId) ?? x;
  // Without a folder of its own a task shares the environment of its root.
  const env: TaskEnv | undefined = (x.worktree ? x : root).env;
  const rows: Array<[string, string]> = [];
  if (place) rows.push([t("task.env.place"), place]);
  if (x.worktree) rows.push([t("task.env.folder"), t(x.worktree.removed ? "task.env.folder.gone" : "task.env.folder.own", { branch: x.worktree.branch })]);
  if (env?.setup) rows.push([t("task.env.setup"), [t(`task.env.setup.${env.setup.state}`), env.setup.state === "failed" && env.setup.error ? errorLine(env.setup.error) : ""].filter(Boolean).join(" · ")]);
  if (env?.port && (env.server || cfg?.dev)) rows.push([t("task.env.port"), String(env.server?.phase === "on" && env.server.url ? new URL(env.server.url).port : env.port)]);
  const phase = env?.server?.phase ?? "off";
  const busy = phase === "on" || phase === "starting";
  if (phase === "failed" && env?.server?.error) rows.push([t("task.env.why"), errorLine(env.server.error)]);
  const gone = Boolean((x.worktree ? x : root).worktree?.removed);
  return {
    rows,
    server: cfg?.dev || env?.server ? { text: t(`task.env.phase.${phase}`), tone: PHASE_TONE[phase], url: phase === "on" ? (env?.server?.url ?? "") : "", canStart: Boolean(cfg?.dev) && !busy && !gone, canStop: busy } : null,
    tidy: x.id === x.rootId && isFinished(x.status) && family.some((k) => k.worktree && !k.worktree.removed),
  };
}

export function envHtml(f: EnvFacts, btn: (action: string, cls?: string) => string, use: ResourceView["use"][string] | undefined, log: string | undefined, id: string): string {
  if (!f.rows.length && !f.server && !f.tidy && !use) return "";
  const rows = use ? [...f.rows, [t("task.env.use"), t("task.env.useText", { cpu: String(use.cpu), mem: use.memMb.toLocaleString(), n: String(use.processes) })] as [string, string]] : f.rows;
  const s = f.server;
  return `<dl class="tk-meta">${s ? `<dt>${esc(t("task.env.server"))}</dt><dd><span class="tk-pill tk-${s.tone}">${esc(s.text)}</span> ${s.url ? esc(s.url) : ""}</dd>` : ""}${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
    <div class="tk-actions">${s?.canStart ? btn("server-start", "primary") : ""}${s?.canStop ? btn("server-stop") : ""}${f.tidy ? btn("tidy") : ""}</div>
    <details class="tk-more" data-key="envlog:${esc(id)}" data-env-log="${esc(id)}"${log === undefined ? "" : " open"}><summary>${esc(t("task.env.log"))}</summary><pre>${esc(log === undefined ? "…" : log || t("task.env.logEmpty"))}</pre></details>`;
}
