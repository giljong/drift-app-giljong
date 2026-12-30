/** What belongs to a project besides its tasks: git, notes, usage and how it runs. Sessions and results have pages of their own (tasks-space.ts). */
import type { TasksBridge } from "../../electron/preload";
import type { TaskView } from "../../electron/tasks/service";
import type { GitChanges } from "../../electron/git-changes";
import type { MemoryNote } from "../shared/memory.js";
import { isFinished, projectOf, settingsFor, type Task, type TaskSettings } from "../shared/task-core.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { esc, plain } from "./tasks-format.js";

export type SessionRow = { cardId: string; title: string; kind: "claude" | "terminal"; status: string };

export function mountProjectSide(deps: {
  api: TasksBridge;
  roots: () => TaskView[];
  family: (rootId: string) => TaskView[];
  settings: () => TaskSettings | null;
  tokens: (dir: string) => Promise<number | null>;
  /** Not for folders of another computer: here they are other folders, or none. */
  git?: (dir: string) => Promise<GitChanges>;
  redraw: () => void;
}) {
  type Known = { at: number; git: GitChanges | null; notes: MemoryNote[]; tokens: number | null };
  const known = new Map<string, Known>();
  const AGAIN_MS = 30_000;

  async function load(dir: string): Promise<void> {
    const old = known.get(dir);
    if (old && Date.now() - old.at < AGAIN_MS) return;
    known.set(dir, { git: null, notes: [], tokens: null, ...old, at: Date.now() });
    const [git, notes, tokens] = await Promise.all([
      (deps.git ?? ((d) => window.cursorTerm.readGitChanges({ repo: d })))(dir).catch(() => ({ repo: false }) as GitChanges),
      deps.api.memory(dir).catch(() => []),
      deps.tokens(dir).catch(() => null),
    ]);
    known.set(dir, { at: Date.now(), git, notes, tokens });
    deps.redraw();
  }

  const compact = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
  const b = (what: string, label: string, arg = "", icon = ""): string => `<button type="button" class="ghost tk-btn" data-pj-do="${what}" data-arg="${esc(arg)}">${icon}${esc(label)}</button>`;
  const link = (what: string, label: string, arg: string, small = ""): string => `<li><button type="button" class="tv-line" data-pj-do="${what}" data-arg="${esc(arg)}" title="${esc(arg)}"><span><b>${esc(label)}</b>${small ? `<small>${small}</small>` : ""}</span></button></li>`;
  const sec = (title: string, html: string, actions = ""): string => `<section><h2>${esc(title)}</h2>${html}${actions ? `<div class="tk-actions">${actions}</div>` : ""}</section>`;
  const hint = (s: string): string => `<p class="tk-hint">${esc(s)}</p>`;

  function html(dir: string): string {
    void load(dir);
    const k = known.get(dir);
    const s = deps.settings();
    const roots = deps.roots().filter((r) => !r.archived && projectOf(r as Task) === dir);
    const trees = roots.flatMap((r) => deps.family(r.id)).filter((x) => x.worktree && !x.worktree.removed && (!isFinished(x.status) || x.status === "failed")).slice(0, 5);
    const e = s && settingsFor(s, dir);
    const who = e ? (e.roles.lead ?? e.defaultProfileId) : "";
    return [
      sec(t("project.git"), !k?.git ? hint("…") : k.git.repo
        ? `<p>${icons.gitBranch(12)} <b>${esc(k.git.branch ?? t("project.detached"))}</b></p>${hint(k.git.files.length ? t("project.dirty", { n: String(k.git.files.length) }) : t("project.clean"))}${trees.length ? `<ul class="tv-lines">${trees.map((x) => link("task", x.worktree!.branch, x.id, esc(`${t("task.meta.worktree")} · ${x.id}`))).join("")}</ul>` : ""}`
        : hint(t("project.noGit")), k?.git?.repo ? b("git", t("task.act.git")) : ""),
      sec(t("task.mem.title"), k?.notes.length ? `<ul class="pj-notes">${[...k.notes].sort((p, q) => Number(q.pinned ?? false) - Number(p.pinned ?? false)).slice(0, 3).map((n) => `<li><small>${esc(t(`task.mem.${n.kind}`))}</small> ${esc(plain(n.text))}</li>`).join("")}</ul>` : hint(t("project.noNotes")), b("memory", k?.notes.length ? t("project.allNotes", { n: String(k.notes.length) }) : t("project.addNote"))),
      sec(t("task.usage"), hint(k?.tokens == null ? t("project.noUsage") : t("project.tokens", { n: compact(k.tokens) })), b("usage", t("project.usageMore"))),
      e ? sec(t("project.run"), hint([`${t("task.new.lead")} ${e.profiles.find((p) => p.id === who)?.label ?? t("task.set.autoPick")}`, `${t("task.opt.qa")} ${t(`task.opt.qa.${e.policy.qa}`)}`, `${t("task.opt.permission")} ${t(`task.opt.permission.${e.policy.permission}`)}`, s!.projects[dir]?.worktree ? t("project.byWorktree") : ""].filter(Boolean).join(" · "))) : "",
    ].join("");
  }

  return { html, forget: (dir: string) => void known.delete(dir) };
}
