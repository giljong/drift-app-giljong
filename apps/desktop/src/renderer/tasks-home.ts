/** What belongs to a project besides its tasks: git, sessions, web pages, files, notes, usage and how it runs. */
import type { TasksBridge } from "../../electron/preload";
import type { TaskView } from "../../electron/tasks/service";
import type { GitChanges } from "../../electron/git-changes";
import type { MemoryNote } from "../shared/memory.js";
import { projectOf, settingsFor, type Task, type TaskSettings } from "../shared/task-core.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { esc, plain } from "./tasks-format.js";

export type SessionRow = { cardId: string; title: string; kind: "claude" | "terminal"; status: string };

export function mountProjectSide(deps: {
  api: TasksBridge;
  roots: () => TaskView[];
  family: (rootId: string) => TaskView[];
  settings: () => TaskSettings | null;
  sessions: (dir: string) => SessionRow[];
  tokens: (dir: string) => Promise<number | null>;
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
      window.cursorTerm.readGitChanges({ repo: dir }).catch(() => ({ repo: false }) as GitChanges),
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
    const trees = roots.flatMap((r) => deps.family(r.id)).filter((x) => x.worktree);
    const sessions = deps.sessions(dir);
    const pages = roots.filter((r) => r.preview);
    const seen = new Set<string>();
    const files = roots
      .flatMap((r) => (r.versions?.at(-1)?.files ?? []).map((f) => ({ f, r })))
      .sort((p, q) => q.r.updatedAt - p.r.updatedAt)
      .filter(({ f }) => !seen.has(f.path) && seen.add(f.path))
      .slice(0, 6);
    const e = s && settingsFor(s, dir);
    const who = e ? (e.roles.lead ?? e.defaultProfileId) : "";
    return [
      sec(t("project.git"), !k?.git ? hint("…") : k.git.repo
        ? `<p>${icons.gitBranch(12)} <b>${esc(k.git.branch ?? t("project.detached"))}</b></p>${hint(k.git.files.length ? t("project.dirty", { n: String(k.git.files.length) }) : t("project.clean"))}${trees.length ? `<ul class="tv-lines">${trees.map((x) => link("task", x.worktree!.branch, x.id, esc(`${t("task.meta.worktree")} · ${x.id}`))).join("")}</ul>` : ""}`
        : hint(t("project.noGit")), k?.git?.repo ? b("git", t("task.act.git")) : ""),
      sec(t("project.sessions"), sessions.length ? `<ul class="tv-lines">${sessions.slice(0, 8).map((c) => link("card", c.title, c.cardId, c.kind === "terminal" ? esc(t("project.terminal")) : c.status === "running" || c.status === "waiting" ? `<span class="tk-tone-${c.status === "running" ? "work" : "need"}">${esc(t(`project.session.${c.status}`))}</span>` : esc(t("project.session.idle")))).join("")}</ul>` : hint(t("project.noSessions")), b("terminal", t("project.newTerminal"), "", icons.terminal(12)) + b("session", t("project.newSession"), "", icons.bot(12))),
      pages.length ? sec(t("task.sec.preview"), `<ul class="tv-lines">${pages.map((r) => link("web", r.preview!, r.id, esc(r.title))).join("")}</ul>`) : "",
      files.length ? sec(t("task.sec.outputs"), `<ul class="tv-lines">${files.map(({ f, r }) => link("output", f.name, `${r.id}|${f.path}`, esc(r.title))).join("")}</ul>`) : "",
      sec(t("task.mem.title"), k?.notes.length ? `<ul class="pj-notes">${[...k.notes].sort((p, q) => Number(q.pinned ?? false) - Number(p.pinned ?? false)).slice(0, 3).map((n) => `<li><small>${esc(t(`task.mem.${n.kind}`))}</small> ${esc(plain(n.text))}</li>`).join("")}</ul>` : hint(t("project.noNotes")), b("memory", k?.notes.length ? t("project.allNotes", { n: String(k.notes.length) }) : t("project.addNote"))),
      sec(t("task.usage"), hint(k?.tokens == null ? t("project.noUsage") : t("project.tokens", { n: compact(k.tokens) })), b("usage", t("project.usageMore"))),
      e ? sec(t("project.run"), hint([`${t("task.new.lead")} ${e.profiles.find((p) => p.id === who)?.label ?? t("task.set.autoPick")}`, `${t("task.opt.qa")} ${t(`task.opt.qa.${e.policy.qa}`)}`, `${t("task.opt.permission")} ${t(`task.opt.permission.${e.policy.permission}`)}`, s!.projects[dir]?.worktree ? t("project.byWorktree") : ""].filter(Boolean).join(" · ")), b("settings", t("project.settings"))) : "",
    ].join("");
  }

  return { html, forget: (dir: string) => void known.delete(dir) };
}
