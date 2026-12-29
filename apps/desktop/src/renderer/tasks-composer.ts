/** What a new chat is started with besides its words: how the AI works, and the settings that rarely change. */
import { capGit, GIT_LEVELS } from "../shared/git-policy.js";
import type { TaskPolicy } from "../shared/task-core.js";
import { TASK_MODES, type TaskMode } from "../shared/task-mode.js";
import { WORK_KINDS, type WorkKind } from "../shared/work-kind.js";
import { t } from "./i18n.js";
import { esc } from "./tasks-format.js";
import { askMenu } from "./tasks-sidebar.js";

export type ChatSettings = {
  mode: TaskMode;
  /** What holds without a choice of the user: the project's settings and the mode. */
  base: TaskPolicy;
  /** Only what was chosen for this chat. */
  own: Partial<TaskPolicy>;
  kind: WorkKind | "";
  worktree: boolean;
  worktreeBase: boolean;
  /** Conditions for being done, as many as were written. */
  criteria: number;
};

const gitOf = (s: ChatSettings): TaskPolicy["git"] => capGit(s.base.git, s.own.git);
const nowOf = <K extends keyof TaskPolicy>(s: ChatSettings, k: K): TaskPolicy[K] => (k === "git" ? gitOf(s) : s.own[k] ?? s.base[k]) as TaskPolicy[K];

/** What the user set apart from the defaults of this chat, each in a few words. */
export function changedSettings(s: ChatSettings): string[] {
  const differs = (k: keyof TaskPolicy): boolean => nowOf(s, k) !== s.base[k];
  const says = (k: "decisions" | "delegation" | "permission" | "handoff"): string => (differs(k) ? `${t(`task.opt.${k}`)} ${t(`task.opt.${k}.${nowOf(s, k)}`)}` : "");
  const yes = (on: boolean, key: string): string => t(on ? key : `${key}.not`);
  return [
    s.criteria ? t("task.new.nCriteria", { n: String(s.criteria) }) : "",
    s.kind ? t(`task.kind.${s.kind}`) : "",
    // A plain chat is neither reviewed nor split: what was chosen for another mode says nothing here.
    ...(s.mode === "chat" ? [] : [says("decisions"), says("delegation"), differs("autoFix") ? yes(nowOf(s, "autoFix"), "task.new.fixes") : "", differs("confirmResult") ? yes(nowOf(s, "confirmResult"), "task.new.confirms") : ""]),
    says("handoff"),
    s.worktree !== s.worktreeBase ? yes(s.worktree, "task.new.apart") : "",
  ].filter(Boolean);
}

/** One line of what applies now: what the AI may do to the repository and who checks, then what was changed. */
export function settingsSummary(s: ChatSettings): string {
  const changed = changedSettings(s);
  return [
    s.mode === "chat" ? "" : t(`task.new.qa.${nowOf(s, "qa")}`),
    t(`task.opt.git.${gitOf(s)}`),
    // What the AI may do without asking is seen before starting, whoever set it.
    nowOf(s, "permission") === "cli" && s.base.permission === "cli" ? "" : `${t("task.opt.permission")} ${t(`task.opt.permission.${nowOf(s, "permission")}`)}`,
    ...changed.slice(0, 2),
    changed.length > 2 ? t("task.stand.more", { n: String(changed.length - 2) }) : "",
  ].filter(Boolean).join(" · ");
}

/** The settings themselves, by what the user wants to say with them. */
export function settingsHtml(s: ChatSettings): string {
  const field = (label: string, attr: string, rows: Array<[string, string]>, now: string, own = false): string =>
    `<label class="tk-field"><span>${esc(label)}${own ? ` <em>${esc(t("task.new.own"))}</em>` : ""}</span><select ${attr}>${rows.map(([v, l]) => `<option value="${esc(v)}"${v === now ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`;
  const pick = (k: "decisions" | "qa" | "delegation" | "handoff" | "permission" | "git", values: readonly string[]): string =>
    field(t(`task.opt.${k}`), `data-opt="${k}"`, values.map((v) => [v, t(`task.opt.${k}.${v}`)]), String(nowOf(s, k)), nowOf(s, k) !== s.base[k]);
  const check = (attr: string, on: boolean, label: string): string => `<label class="tk-check"><input type="checkbox" ${attr} ${on ? "checked" : ""}/>${esc(label)}</label>`;
  const group = (title: string, html: string): string => `<div class="nw-group"><h3>${esc(title)}</h3>${html}</div>`;
  const chat = s.mode === "chat";
  return [
    chat ? "" : group(t("task.new.g.check"), pick("decisions", ["ask", "recommend", "auto"]) + pick("qa", ["auto", "risk", "always", "off"])
      + check("data-opt-fix", nowOf(s, "autoFix"), t("task.opt.autoFix")) + check("data-opt-confirm", nowOf(s, "confirmResult"), t("task.opt.confirmResult"))),
    group(t("task.new.g.may"), pick("permission", ["cli", "ask", "edits", "auto"]) + pick("git", GIT_LEVELS.filter((v) => capGit(s.base.git, v) === v))
      + check("data-opt-wt", s.worktree, t("task.opt.worktree"))),
    group(t("task.new.g.run"), field(t("task.opt.kind"), "data-opt-kind", ["", ...WORK_KINDS].map((k) => [k, t(`task.kind.${k || "auto"}`)]), s.kind)
      + (chat ? "" : pick("delegation", ["auto", "off"])) + pick("handoff", ["ask", "wait", "auto"])),
  ].join("");
}

/** What a mode comes to with the settings of the project: only "team" leaves the review and the splitting to them. */
export function modeHint(m: TaskMode, base?: Pick<TaskPolicy, "qa" | "delegation">): string {
  if (m !== "team" || !base || (base.qa === "auto" && base.delegation === "auto")) return t(`task.mode.${m}.hint`);
  return `${t(`task.mode.team.${base.delegation === "off" ? "alone" : "split"}`)} ${t("task.mode.team.asSet", { qa: t(`task.new.qa.${base.qa}`) })}`;
}

/** What was chosen by hand and stays when the mode changes: the review and the splitting are what a mode is about. */
export function keepForMode(own: Partial<TaskPolicy>): Partial<TaskPolicy> {
  const { qa: _qa, delegation: _delegation, ...rest } = own;
  return rest;
}

/** How the AI works, each with what it means: read when it is chosen, and only then. */
export async function askMode(anchor: HTMLElement, now: TaskMode | undefined, base?: TaskPolicy): Promise<TaskMode | null> {
  const id = await askMenu(anchor, TASK_MODES.map((m) => ({ id: m, label: t(`task.mode.${m}`), hint: modeHint(m, base), on: m === now })));
  return id as TaskMode | null;
}

