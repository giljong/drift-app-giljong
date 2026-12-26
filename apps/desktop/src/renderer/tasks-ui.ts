/**
 * Personal AI workspace UI: the task list with its composer (left panel), task
 * cards on the board, and the detail drawer. All state comes from the main
 * process (electron/tasks); this file only draws it and passes on user actions.
 */
import { localServer } from "../shared/preview.js";
import { askFsText } from "./files-tree.js";
import "./tasks.css";
import type { ResourceView, TaskAction, TasksChange, TasksState, TaskView } from "../../electron/tasks/service";
import type { Decision } from "../shared/decisions.js";
import { WORK_KINDS, type WorkKind } from "../shared/work-kind.js";
import { AUTO_PROFILE,
  accountKey,
  accountUse,
  isFinished,
  isQaRole,
  isSettled,
  needsUser,
  qaKindOf,
  qaRole,
  progressOf,
  type AgentProfile,
  type QaKind,
  type QaRound,
  type Task,
  type TaskHandoff,
  type TaskOrigin,
  type TaskPolicy,
  type ProjectSettings, type TaskSettings,
  projectOf, ownProjects,
  settingsFor,
  canRunProfile,
  canTakeOver,
} from "../shared/task-core.js";
import { crewOf, reviewNow, roundState, runsOf, standingOf, tookOver } from "../shared/task-standing.js";
import type { TaskBoardFamily } from "./board-pane.js";
import { attachDrawerResize } from "./drawer-resize.js";
import { askFsConfirm } from "./files-tree.js";
import { t } from "./i18n.js";
import { icons } from "./icons.js";
import { renderMarkdown } from "./markdown.js";
import { agentName, checksOf, clockTime, decisionLine, elapsed, errorLine, esc, eventText, foundText, plain, preparing, qaNotes, qaShort, reasonText, sessionText, shortPath, statusOf, statusText, statusTone, roundStateText, standingText, taskClock, timeRows, verdictTone, versionLines, type Tone } from "./tasks-format.js";
import { ago } from "./tasks-progress.js";
import { decisionHtml, wireDecisions } from "./tasks-decisions.js";
import { mountMemoryView } from "./tasks-memory.js";
import { outputsHtml, wireOutputs } from "./tasks-outputs.js";
import { openShareSheet } from "./tasks-share.js";
import { mountUsageView } from "./tasks-usage.js";
import { mountTaskViews } from "./tasks-views.js";
import { mountProjectSide, type SessionRow } from "./tasks-home.js";
import { mountProgress } from "./tasks-progress.js";
import { familyLive, liveLine, planLine, taskName, waitLine, waitView } from "./tasks-flow.js";
import { envFacts, envHtml, placeLabel, projectEnvProblems } from "./tasks-env.js";
import { mountSpace } from "./tasks-space.js";
import { alsoRow, folderName, joinOptions, projectMark, projectSettingsHtml, readProjectForm, saveProject, type ProjectSource } from "./tasks-projects.js";
import { projectsOf, START_HOW, waitOf, type StartHow } from "../shared/task-waits.js";
import { stageOf } from "../shared/task-views.js";
import type { Live } from "../shared/activity.js";
import { showToast } from "./toast.js";

const FOLDER_KEY = "drift.tasks.folder";
const WIDTH_KEY = "drift.tasks.drawerWidth";
const PROJECT_KEY = "drift.tasks.project";
/** Per project: the task that was open and the request being written. */
const PLACE_KEY = "drift.tasks.places";
const TABS = ["info", "flow", "changes", "qa"] as const;
type Tab = (typeof TABS)[number];

/** `cwd` "-": a new folder for this task. */
export type TaskSeed = { goal: string; cwd?: string; origin?: TaskOrigin; files?: Array<{ name: string; path: string }> };

export type TasksUi = {
  setActive: (on: boolean) => void;
  open: (taskId: string) => void;
  close: () => void;
  /** Fill the composer (from the team inbox); the user edits and starts it. */
  compose: (seed: TaskSeed) => void;
  renderCard: (taskId: string, el: HTMLElement) => void;
  families: () => TaskBoardFamily[];
  /** Session cards of finished or paused work are not reopened at launch. */
  shouldRestoreSession: (cardId: string) => boolean;
  /** Task made from this inbox entry, if any. */
  linkedTo: (entryId: string) => { id: string; status: string; dir: string } | null;
  projects: () => ProjectSource;
  /** Project of a task's card or of a session a task opened. */
  projectOfCard: (cardId: string, taskId?: string) => string | null;
  /** Where the task behind a card came from (origin of its root): "" = from nowhere, null = no task's card. */
  entryOfCard: (cardId: string, taskId?: string) => string | null;
  /** Where each personal task came from, with the project folder it works in. */
  linkedDirs: () => Array<{ entry: string; dir: string }>;
  /** Project a folder lies in, worktrees of its tasks included. */
  projectOfPath: (dir: string) => string | null;
  settings: () => TaskSettings | null;
  relabel: () => void;
  ready: Promise<void>;
  /** After the board is restored: drop cards of archived or unknown tasks. */
  tidyBoard: (cards: Array<{ id: string; taskId: string }>) => void;
};

export type TasksUiDeps = {
  listHost: HTMLElement;
  stageHost: HTMLElement;
  viewBar: HTMLElement;
  viewStage: HTMLElement;
  boardStage: HTMLElement;
  onBadge: (needsUser: number) => void;
  show: () => void;
  openSettings: () => void;
  pickFolder: (from?: string) => Promise<string | null>;
  defaultFolder: () => string | undefined;
  openFile: (path: string) => void;
  openGit: (cwd: string) => void;
  openWeb: (url: string, task: { id: string; cardId?: string }) => void;
  /** Bring a session's card up, expanded and focused. */
  showSessionCard: (cardId: string) => void;
  /** Close a session card nobody is looking at (its task has ended). */
  retireSession: (cardId: string) => void;
  /** Take a card away whose session was handed over: its process is gone for good. */
  endSession: (cardId: string) => void;
  /** The engine knows this session's turn is over. */
  settleSession: (cardId: string) => void;
  board: {
    addTask: (input: { taskId: string; title: string; parentTaskId?: string; activate?: boolean }) => { id: string };
    refreshTask: (taskId: string, title: string) => void;
    findTaskCard: (taskId: string) => { id: string } | undefined;
    focusCard: (cardId: string) => void;
    removeCard: (cardId: string) => void;
    findCard: (cardId: string) => { id: string } | undefined;
  };
  onChange: () => void;
  /** The user went to another project ("" = all). */
  onProject: (dir: string) => void;
  /** `null`: all there are. */
  sessions: (dir: string | null) => SessionRow[];
  openSession: (dir: string, kind: "terminal" | "session") => void;
  onOpenDrawer: () => void;
  limits: () => Array<{ label: string; left: number; reset?: string }>;
};

export function mountTasksUi(deps: TasksUiDeps): TasksUi {
  const api = window.cursorTerm.tasks;
  const tasks = new Map<string, TaskView>();
  let settings: TaskSettings | null = null;
  let agents: TasksState["agents"] = { claude: true, codex: true, gemini: true, cursor: true, opencode: true, acp: true };
  let missing: string[] = [];
  let hosts: TasksState["hosts"] = [];
  /** What the tasks use, and output of their servers: asked for while it is on screen. */
  let resources: ResourceView | null = null;
  const envLogs = new Map<string, string>();
  let logAsked = 0;
  const canRun = (p: AgentProfile): boolean => canRunProfile(p, { agents, missing });
  let accounts: TasksState["accounts"] = {};
  let signedOut: string[] = [];
  let decisions: Decision[] = [];
  let sel: string | null = null;
  let view: "task" | "usage" | "decisions" | "memory" | "project" = "task";
  const live = new Map<string, Live>();
  const tabs = new Map<string, Tab>();
  /** Folder of the project the user is in; "" = all. */
  let project = "";
  /** What was open in each project. */
  const openIn = new Map<string, string | null>();
  /** What was being written for a new task in each project. */
  const goals = new Map<string, { text: string; files: Array<{ name: string; path: string }> }>();
  /** Folder chosen by hand while a project is selected. */
  let other: string | null = null;
  let leadPicked = false;
  let setupOf = "";
  /** What the open project form was filled with, or last saved: only a difference to this is a change. */
  let form: { was: ProjectSettings | undefined } = { was: undefined };
  let drawerOpen = false;
  let active = false;
  let showArchived = false;
  let origin: TaskOrigin | undefined;
  let folder = "";
  let policy: Partial<TaskPolicy> = {};
  /** null = as the project has it. */
  let worktree: boolean | null = null;
  let kind: WorkKind | "" = "";
  let files: Array<{ name: string; path: string }> = [];
  const drafts = new Map<string, string>();
  /** <details> the user opened or closed, so a redraw keeps them. */
  const toggled = new Map<string, boolean>();
  const evidenceCache = new Map<string, string | null>();

  try {
    folder = localStorage.getItem(FOLDER_KEY) ?? "";
    project = localStorage.getItem(PROJECT_KEY) ?? "";
    const kept = JSON.parse(localStorage.getItem(PLACE_KEY) ?? "{}") as { open?: Record<string, string>; goals?: Record<string, string>; says?: Record<string, string> };
    for (const [dir, id] of Object.entries(kept.open ?? {})) if (typeof id === "string") openIn.set(dir, id);
    for (const [dir, text] of Object.entries(kept.goals ?? {})) if (typeof text === "string") goals.set(dir, { text, files: [] });
    for (const [id, text] of Object.entries(kept.says ?? {})) if (typeof text === "string") drafts.set(id, text);
  } catch {
    /* no storage */
  }

  const roots = (): TaskView[] =>
    [...tasks.values()].filter((x) => x.role === "lead").sort((a, b) => b.createdAt - a.createdAt);
  const family = (rootId: string): TaskView[] =>
    [...tasks.values()].filter((x) => x.rootId === rootId).sort((a, b) => a.createdAt - b.createdAt);
  const children = (rootId: string): TaskView[] => family(rootId).filter((x) => x.id !== rootId);
  /** A question asked through the CLI's own prompt reads as a question, not as a permission. */
  const asTask = (x: TaskView): Task =>
    x.waitingFor === "approval" && decisions.some((d) => d.taskId === x.id && d.kind === "question") ? ({ ...x, waitingFor: "question", statusReason: undefined } as Task) : (x as Task);
  const decisionsFor = (taskId: string): Decision[] => decisions.filter((d) => d.taskId === taskId);
  const familyNeedsUser = (root: TaskView): boolean => !root.archived && family(root.id).some((x) => needsUser(x) && !(x.id !== root.id && isFinished(root.status)));
  const labelOf = (w: { profileId: string; agent: Task["agent"] }): string =>
    settings?.profiles.find((p) => p.id === w.profileId)?.label ?? agentName(w.agent);
  const profileLabel = (x: TaskView): string => labelOf(x);
  const list_ = (): Task[] => [...tasks.values()] as Task[];
  const inProject = (root: TaskView): boolean => !project || projectOf(root) === project;
  const allProjects = () => projectsOf(roots() as Task[], ownProjects(settings?.projects ?? {}));
  const projectName = (dir: string): string => settings?.projects[dir]?.name || folderName(dir);
  /** Status with the task that is in the way named, where one is. */
  const noted = (x: TaskView) => {
    const s = statusOf(asTask(x), tasks.get(x.rootId));
    const w = waitOf(asTask(x), list_());
    if (w) return { ...s, note: waitLine(w) };
    // "In progress" alone does not say why it is not done yet.
    const st = x.id === x.rootId && ["running", "delegated", "checking"].includes(x.status) ? standOf(x) : null;
    return st ? { ...s, note: st.line } : s;
  };
  const liveOf = (x: TaskView): string => liveLine(x as Task, live.get(x.id));

  /** What is known about a profile's plan, in a few words. Nothing when nothing is known. */
  function useText(p: { agent: Task["agent"]; configDir?: string }): string {
    const u = accountUse(accounts[accountKey(p)], Date.now());
    if (u.state === "out") return u.resetsAt ? t("task.use.out", { time: clockTime(u.resetsAt) }) : t("task.use.broken");
    return u.left === undefined ? "" : t("task.use.left", { n: String(Math.round(u.left)) });
  }

  /** "Change AI": every profile that can run here, with what is left of its plan. */
  function handoffSelect(x: TaskView, primary = false): string {
    const root = tasks.get(x.rootId);
    const closed = x.status === "cancelled" || root?.archived || (x.id !== x.rootId && (!root || isFinished(root.status))) || (isQaRole(x.role) && root?.status !== "checking");
    const others = (settings?.profiles ?? []).filter((p) => p.id !== x.profileId && canRun(p) && (!x.sessions.length || canTakeOver(p, x)) && !signedOut.includes(p.id));
    if (closed || !others.length) return "";
    return `<select class="tk-btn tk-handoff${primary ? " primary" : ""}" data-handoff="${esc(x.id)}" aria-label="${esc(t("task.act.handoff"))}">
      <option value="">${esc(t("task.act.handoff"))}</option>
      ${others.map((p) => `<option value="${esc(p.id)}">${esc([p.label, p.model, useText(p)].filter(Boolean).join(" · "))}</option>`).join("")}</select>`;
  }

  // ── list + composer ───────────────────────────────────────────────────

  deps.listHost.innerHTML = `
    <form class="tk-new" data-new>
      <div class="tk-new-origin hidden" data-origin></div>
      <textarea rows="3" data-goal spellcheck="false"></textarea>
      <div class="tk-files-in hidden" data-files></div>
      <div class="tk-new-row">
        <button type="button" class="tk-chip tk-chip-icon" data-attach>${icons.attach(13)}</button>
        <button type="button" class="tk-chip" data-folder></button>
        <label class="tk-chip tk-chip-select">${icons.bot(12)}<select data-lead></select></label>
      </div>
      <details class="tk-options" data-options>
        <summary><span data-options-label></span></summary>
        <div class="tk-options-body" data-options-body></div>
      </details>
      <button type="submit" class="primary tk-start" data-start></button>
    </form>
    <button type="button" class="tk-inbox hidden" data-decisions></button>
    <div class="tk-list" data-list></div>
    <div class="tk-foot">
      <button type="button" class="ghost" data-memory></button>
      <button type="button" class="ghost" data-usage></button>
      <button type="button" class="ghost" data-team></button>
    </div>`;
  const q = <T extends HTMLElement>(s: string): T => deps.listHost.querySelector<T>(s)!;
  const goalEl = q<HTMLTextAreaElement>("[data-goal]");
  const leadEl = q<HTMLSelectElement>("[data-lead]");
  const startEl = q<HTMLButtonElement>("[data-start]");

  function select(name: keyof TaskPolicy, values: string[], base: TaskPolicy): string {
    const now = String(policy[name] ?? base[name]);
    return `<label class="tk-field"><span>${esc(t(`task.opt.${name}`))}</span><select data-opt="${name}">${values
      .map((v) => `<option value="${v}"${v === now ? " selected" : ""}>${esc(t(`task.opt.${name}.${v}`))}</option>`)
      .join("")}</select></label>`;
  }

  function renderComposer(): void {
    goalEl.placeholder = t("task.new.placeholder");
    goalEl.setAttribute("aria-label", t("task.new.placeholder"));
    const cwd = cwdNow();
    const f = q<HTMLButtonElement>("[data-folder]");
    f.innerHTML = `${icons.folder(12)}<span>${esc(cwd ? (allProjects().some((p) => p.dir === cwd) ? projectName(cwd) : shortPath(cwd)) : t("task.new.autoFolder"))}</span>${cwd ? `<i data-no-folder title="${esc(t("task.new.noFolderUse"))}">${icons.close(10)}</i>` : ""}`;
    f.title = cwd || t("task.new.autoFolderHint");
    const clip = q<HTMLButtonElement>("[data-attach]");
    clip.title = t("task.new.attach");
    clip.setAttribute("aria-label", t("task.new.attach"));
    const list = q("[data-files]");
    list.classList.toggle("hidden", !files.length);
    list.innerHTML = files.map((x, i) => `<span class="tk-file" title="${esc(x.path)}">${icons.file(11)}<span>${esc(x.name)}</span><button type="button" class="icon ghost" data-drop-file="${i}" aria-label="${esc(t("task.new.detach", { name: x.name }))}">${icons.close(10)}</button></span>`).join("");
    q("[data-memory]").textContent = t("task.mem.title");
    q("[data-usage]").textContent = t("task.usage");
    q("[data-team]").textContent = t("task.settings");
    startEl.textContent = t("task.new.start");
    startEl.disabled = !goalEl.value.trim();
    leadEl.title = t("task.new.lead");
    leadEl.setAttribute("aria-label", t("task.new.lead"));
    const o = q("[data-origin]");
    o.classList.toggle("hidden", !origin);
    if (origin) {
      o.innerHTML = `${icons.inbox(12)}<span>${esc(t("task.new.fromTeam", { title: origin.title }))}</span><button type="button" class="icon ghost" data-drop-origin title="${esc(t("task.new.dropTeam"))}" aria-label="${esc(t("task.new.dropTeam"))}">${icons.close(11)}</button>`;
    }
    if (!settings) return;
    const keep = leadEl.value;
    const effective = settingsFor(settings, cwd);
    const base = effective.roles.lead ?? effective.defaultProfileId;
    leadEl.innerHTML =
      `<option value="${AUTO_PROFILE}">${esc(t("task.set.autoPick"))}</option>` +
      settings.profiles
        .filter(canRun)
        .map((p) => `<option value="${esc(p.id)}"${signedOut.includes(p.id) ? " disabled" : ""}>${esc([p.label, p.model, signedOut.includes(p.id) ? t("ai.state.out") : ""].filter(Boolean).join(" · "))}</option>`)
        .join("");
    const open = (id: string): boolean => [...leadEl.options].some((x) => x.value === id && !x.disabled);
    leadEl.value = leadPicked && open(keep) ? keep : open(base) ? base : AUTO_PROFILE;
    if (!leadEl.value && leadEl.options.length) leadEl.selectedIndex = 0;
    const p = effective!.policy;
    const wt = worktree ?? settings.projects[cwd]?.worktree ?? false;
    q("[data-options-label]").textContent = [
      `${t("task.opt.qa")} ${t(`task.opt.qa.${policy.qa ?? p.qa}`)}`,
      `${t("task.opt.delegation")} ${t(`task.opt.delegation.${policy.delegation ?? p.delegation}`)}`,
    ].join(" · ");
    q("[data-options-body]").innerHTML = `
      <label class="tk-field"><span>${esc(t("task.opt.kind"))}</span><select data-opt-kind>${["", ...WORK_KINDS].map((k) => `<option value="${k}"${k === kind ? " selected" : ""}>${esc(t(`task.kind.${k || "auto"}`))}</option>`).join("")}</select></label>
      ${select("decisions", ["ask", "recommend", "auto"], p)}
      ${select("qa", ["auto", "always", "off"], p)}
      ${select("delegation", ["auto", "off"], p)}
      ${select("handoff", ["ask", "wait", "auto"], p)}
      ${select("permission", ["cli", "ask", "edits", "auto"], p)}
      <p class="tk-hint">${esc(t("task.opt.permission.hint"))}</p>
      <label class="tk-check"><input type="checkbox" data-opt-fix ${policy.autoFix ?? p.autoFix ? "checked" : ""}/>${esc(t("task.opt.autoFix"))}</label>
      <label class="tk-check"><input type="checkbox" data-opt-confirm ${policy.confirmResult ?? p.confirmResult ? "checked" : ""}/>${esc(t("task.opt.confirmResult"))}</label>
      <label class="tk-check"><input type="checkbox" data-opt-wt ${wt ? "checked" : ""}/>${esc(t("task.opt.worktree"))}</label>`;
  }

  const growGoal = (): void => {
    goalEl.style.height = "auto";
    if (goalEl.value) goalEl.style.height = `${Math.min(goalEl.scrollHeight + 2, 260)}px`;
  };
  goalEl.addEventListener("input", () => {
    growGoal();
    startEl.disabled = !goalEl.value.trim();
  });
  goalEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing) {
      e.preventDefault();
      void start();
    }
  });
  deps.listHost.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const name = el.dataset.opt as keyof TaskPolicy | undefined;
    if (el === leadEl) leadPicked = true;
    if (name) policy = { ...policy, [name]: el.value };
    else if (el.matches("[data-opt-fix]")) policy = { ...policy, autoFix: (el as HTMLInputElement).checked };
    else if (el.matches("[data-opt-confirm]")) policy = { ...policy, confirmResult: (el as HTMLInputElement).checked };
    else if (el.matches("[data-opt-kind]")) kind = el.value as WorkKind | "";
    else if (el.matches("[data-opt-wt]")) worktree = (el as HTMLInputElement).checked;
    else return;
    if (name) renderComposer();
  });
  q<HTMLFormElement>("[data-new]").addEventListener("submit", (e) => {
    e.preventDefault();
    void start();
  });

  /** "-" = the user wants no folder: Drift makes one for the task. */
  const cwdNow = (): string => {
    if (project) return other === "-" ? "" : (other ?? project);
    return folder === "-" ? "" : folder || deps.defaultFolder() || "";
  };

  function addFiles(list: Array<{ name: string; path: string }>): void {
    for (const f of list) if (f.path && !files.some((x) => x.path === f.path)) files.push({ name: f.name, path: f.path });
    renderComposer();
  }
  const dropZone = q<HTMLFormElement>("[data-new]");
  dropZone.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    dropZone.classList.add("is-drop");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("is-drop"));
  dropZone.addEventListener("drop", (e) => {
    dropZone.classList.remove("is-drop");
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    e.stopPropagation();
    addFiles([...e.dataTransfer.files].map((f) => ({ name: f.name, path: window.cursorTerm.getPathForFile(f) })));
  });

  async function pickFolder(): Promise<string | null> {
    const picked = await deps.pickFolder(cwdNow() || undefined);
    if (!picked) return null;
    setFolder(picked);
    renderComposer();
    return picked;
  }
  function setFolder(next: string): void {
    if (project) {
      other = next === project ? null : next;
      return;
    }
    folder = next;
    try {
      localStorage.setItem(FOLDER_KEY, next);
    } catch {
      /* no storage */
    }
  }

  /** Where a new task goes: the projects first, as they are meant most of the time. */
  let placePop: HTMLElement | null = null;
  function pickPlace(anchor: HTMLElement): void {
    if (placePop) return closePlace();
    const now = cwdNow();
    const list = [...allProjects()].sort((a, b) => Number(b.dir === project) - Number(a.dir === project)).slice(0, 12);
    const pop = document.createElement("div");
    placePop = pop;
    pop.className = "pj-pop pj-place";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", t("space.pick"));
    const row = (attr: string, icon: string, name: string, small: string, on: boolean): string => `<div class="pj-row"><button type="button" data-pj ${attr} aria-current="${on}">${icon}<span><b>${esc(name)}</b>${small ? `<small>${esc(small)}</small>` : ""}</span>${on ? icons.check(13) : ""}</button></div>`;
    pop.innerHTML = `<div data-pj-list>${list.map((p) => row(`data-place="${esc(p.dir)}"`, projectMark(p.dir, projectName(p.dir)), projectName(p.dir), shortPath(p.dir, 3), p.dir === now)).join("")}</div>
      ${row("data-place-other", icons.folderPlus(14), t("space.pick.other"), "", false)}${row("data-place-none", icons.plus(14), t("space.pick.none"), "", !now)}`;
    const at = anchor.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - 340))}px`;
    document.body.append(pop);
    // Above the button when there is no room below it.
    const h = pop.offsetHeight;
    pop.style.top = `${at.bottom + 6 + h < window.innerHeight ? at.bottom + 6 : Math.max(8, at.top - h - 6)}px`;
    const buttons = [...pop.querySelectorAll<HTMLElement>("button")];
    (buttons.find((x) => x.getAttribute("aria-current") === "true") ?? buttons[0])?.focus();
    pop.addEventListener("click", (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>("button");
      if (!el) return;
      closePlace();
      if (el.matches("[data-place-other]")) return void pickFolder();
      setFolder(el.dataset.place ?? "-");
      renderComposer();
      goalEl.focus();
    });
    pop.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closePlace();
        q("[data-folder]").focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const i = buttons.indexOf(document.activeElement as HTMLElement);
        buttons[(i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
      }
    });
    window.addEventListener("pointerdown", outsidePlace, true);
  }
  function outsidePlace(e: Event): void {
    const el = e.target as Element;
    if (!placePop?.contains(el) && !el.closest?.("[data-folder]")) closePlace();
  }
  function closePlace(): void {
    window.removeEventListener("pointerdown", outsidePlace, true);
    placePop?.remove();
    placePop = null;
  }

  let starting = false;
  async function start(takeOver = false): Promise<void> {
    const goal = goalEl.value.trim();
    if (!goal || starting) return;
    const cwd = cwdNow();
    starting = true;
    startEl.disabled = true;
    const r = await api.create({ goal, ...(cwd ? { cwd } : {}), ...(project && cwd !== project && !allProjects().some((p) => p.dir === cwd) ? { project } : {}), ...(kind ? { kind } : {}), files: files.map((f) => f.path), profileId: leadEl.value || undefined, policy, origin, worktree: Boolean(cwd) && (worktree ?? settings?.projects[cwd]?.worktree ?? false), ...(takeOver ? { takeOver } : {}) });
    starting = false;
    if ("error" in r) {
      startEl.disabled = false;
      if (r.error === "busy") {
        if (await askFsConfirm({ title: t("team.takeOver"), body: t("team.takeOverBody", { by: r.by ?? "?" }), okLabel: t("team.takeOver"), cancelLabel: t("files.dialogCancel") })) await start(true);
        return;
      }
      showToast(t("task.new.failed"), "error", { detail: r.error === "no_folder" ? t("task.new.noFolder") : r.error === "ai_signed_out" ? t("task.new.signedOut") : r.error.startsWith("attachment_") ? t(`task.new.${r.error}`) : errorLine(r.error) });
      return;
    }
    if (origin?.kind === "inbox") void window.cursorTerm.inbox.markDelegated(origin.entryId, cwd);
    if (cwd && !project) setFolder(cwd);
    goals.delete(project);
    other = null;
    leadPicked = false;
    files = [];
    kind = "";
    goalEl.value = "";
    growGoal();
    origin = undefined;
    policy = {};
    worktree = null;
    renderComposer();
    open(r.id);
  }

  function rowHtml(root: TaskView): string {
    const kids = children(root.id).filter((k) => !isQaRole(k.role) && k.status !== "cancelled");
    const p = progressOf(asTask(root), kids.map(asTask));
    const need = family(root.id).find((x) => needsUser(x));
    const shown = need && !isFinished(root.status) ? need : root;
    const asked = decisions.find((d) => d.rootId === root.id);
    const doing = familyLive(root, family(root.id), liveOf, profileLabel);
    const reason = asked ? decisionLine(asked) : shown === root && doing ? "" : noted(shown).note;
    return `
      <button type="button" title="${esc(`${root.id} · ${root.title}`)}" class="tk-row${sel === root.id || (sel && tasks.get(sel)?.rootId === root.id) ? " on" : ""}" data-open="${esc(root.id)}">
        <span class="tk-row-top"><i class="tk-dot tk-${statusTone(asTask(shown))}"></i><b>${esc(root.title)}</b></span>
        <span class="tk-row-sub">
          <span class="tk-tone-${statusTone(asTask(shown))}">${esc(statusText(asTask(shown)))}</span>
          ${likeAnother(root) ? `<span>${esc(root.id)}</span>` : ""}
          ${kids.length ? `<span>${esc(t("task.list.subs", { done: String(p.done), total: String(p.total) }))}</span>` : ""}
          ${project ? "" : `<span class="tk-row-path" title="${esc(projectOf(root))}">${esc(projectName(projectOf(root)))}</span>`}
        </span>
        ${isFinished(root.status) && qaShort(root) && (qaShort(root)!.tone !== "ok" || qaNotes(root)) ? `<span class="tk-row-why tk-tone-${qaShort(root)!.tone}">${esc(qaShort(root)!.text)}</span>` : ""}
        ${doing && !asked ? `<span class="tk-row-why tk-row-live">${esc(doing)}</span>` : ""}
        ${reason && !isFinished(root.status) ? `<span class="tk-row-why">${esc(plain(reason))}</span>` : ""}
      </button>`;
  }

  const here = (d: Decision): boolean => {
    const r = tasks.get(d.rootId);
    return !project || !r || projectOf(r) === project;
  };

  function renderList(): void {
    const all = roots().filter(inProject);
    const kept = all.filter((r) => !r.archived);
    const need = kept.filter(familyNeedsUser);
    const running = kept.filter((r) => !need.includes(r) && !isFinished(r.status));
    const ended = kept.filter((r) => !need.includes(r) && isFinished(r.status));
    const archived = all.filter((r) => r.archived);
    const group = (label: string, list: TaskView[]) =>
      list.length ? `<h3 class="tk-group">${esc(label)}<span>${list.length}</span></h3>${list.map(rowHtml).join("")}` : "";
    const host = q("[data-list]");
    const top = host.scrollTop;
    host.innerHTML = kept.length || archived.length
      ? group(t("task.list.need"), need) +
        group(t("task.list.active"), running) +
        group(t("task.list.finished"), ended) +
        (archived.length
          ? `<button type="button" class="tk-group tk-group-btn" data-archived aria-expanded="${showArchived}">${esc(t("task.list.archived"))}<span>${archived.length}</span></button>${showArchived ? archived.map(rowHtml).join("") : ""}`
          : "")
      : `<div class="tk-empty"><p>${esc(t("task.list.empty"))}</p><small>${esc(t("task.list.emptyHint"))}</small></div>`;
    host.scrollTop = top;
    const open = q("[data-decisions]");
    open.classList.toggle("hidden", !decisions.length);
    const away = project ? decisions.filter((d) => !here(d)).length : 0;
    open.innerHTML = `<b>${esc(t("task.dec.title"))}</b>${away ? `<small>${esc(t("project.away", { n: String(away) }))}</small>` : ""}<em>${decisions.length}</em>`;
    deps.onBadge(roots().filter((r) => !r.archived && familyNeedsUser(r)).length);
    views.render();
  }

  deps.listHost.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!el) return;
    if (el.dataset.open) open(el.dataset.open);
    else if ((e.target as HTMLElement).closest("[data-no-folder]")) {
      setFolder("-");
      renderComposer();
    } else if (el.matches("[data-attach]")) void api.pickFiles().then(addFiles);
    else if (el.dataset.dropFile) {
      files.splice(Number(el.dataset.dropFile), 1);
      renderComposer();
    } else if (el.matches("[data-decisions]")) showView("decisions");
    else if (el.matches("[data-memory]")) showView("memory");
    else if (el.matches("[data-folder]")) pickPlace(el);
    else if (el.matches("[data-drop-origin]")) {
      origin = undefined;
      renderComposer();
    } else if (el.matches("[data-archived]")) {
      showArchived = !showArchived;
      renderList();
    } else if (el.matches("[data-usage]")) showView("usage");
    else if (el.matches("[data-team]")) deps.openSettings();
  });

  function showView(next: "usage" | "decisions" | "memory" | "project"): void {
    view = next;
    drawerOpen = true;
    deps.onOpenDrawer();
    renderDrawer(true);
  }

  // ── drawer ────────────────────────────────────────────────────────────

  deps.stageHost.innerHTML = `
    <div class="ib-drawer-grip" data-grip></div>
    <div class="tk-pane">
      <header class="tk-head" data-head></header>
      <div class="tk-body" data-body tabindex="-1"></div>
      <form class="tk-say hidden" data-say>
        <button type="button" class="icon ghost" data-say-attach>${icons.attach(15)}</button>
        <textarea rows="2" data-say-text spellcheck="false"></textarea>
        <button type="submit" class="primary" data-say-send></button>
      </form>
    </div>`;
  const d = <T extends HTMLElement>(s: string): T => deps.stageHost.querySelector<T>(s)!;
  attachDrawerResize(deps.stageHost, d("[data-grip]"), WIDTH_KEY);
  const bodyEl = d("[data-body]");
  const sayEl = d<HTMLTextAreaElement>("[data-say-text]");
  const usageView = mountUsageView({ api, tasks: () => [...tasks.values()], settings: () => settings, limits: deps.limits, project: () => project, projectName });
  const progress = mountProgress({
    api,
    host: bodyEl,
    task: (id) => tasks.get(id),
    family,
    nameOf: (x) => `${taskName(x)} · ${profileLabel(x as TaskView)}`,
    projectName,
    live: (id) => live.get(id),
    redraw: () => { if (view === "task" && drawerOpen && !held()) renderDrawer(); },
    openFile: (f) => {
      const x = sel ? tasks.get(sel) : undefined;
      if (x) deps.openFile(`${x.worktree?.path ?? tasks.get(x.rootId)?.projectDir ?? x.cwd}/${f}`);
    },
  });
  /** A redraw would close a list under the user's hand or drop the text they are marking. */
  const held = (): boolean => {
    const marked = window.getSelection();
    return Boolean(document.activeElement?.matches("[data-handoff], [data-set-project], [data-out-compare], [data-dec-say] input") || (marked && !marked.isCollapsed && bodyEl.contains(marked.anchorNode)));
  };

  const memoryView = mountMemoryView(api, () => [...new Set([...(cwdNow() ? [cwdNow()] : []), ...allProjects().map((p) => p.dir)])]);
  memoryView.wire(bodyEl);
  wireOutputs(bodyEl, api, () => sel);
  const answers = wireDecisions(bodyEl, api, {
    taskOf: (id) => decisions.find((d) => d.id === id)?.taskId,
    onSession: (id) => void act("session", id),
  });

  const btn = (action: TaskAction | string, cls = "ghost", label = t(`task.act.${action}`)): string =>
    `<button type="button" class="${cls} tk-btn" data-act="${action}"${tip(action)}>${esc(label)}</button>`;
  /** What will happen, before it does. */
  const tip = (action: string): string => {
    const s = t(`task.tip.${action}`);
    return s === `task.tip.${action}` ? "" : ` title="${esc(s)}"`;
  };
  const section = (title: string, html: string, key = "", openByDefault = true): string => {
    if (!html) return "";
    if (!key) return `<section class="tk-sec"><h3>${esc(title)}</h3>${html}</section>`;
    const isOpen = toggled.get(key) ?? openByDefault;
    return `<details class="tk-sec" data-key="${esc(key)}"${isOpen ? " open" : ""}><summary><h3>${esc(title)}</h3></summary>${html}</details>`;
  };
  const list = (items: string[]): string => (items.length ? `<ul class="tk-ul">${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");
  const fileList = (files: string[]): string =>
    files.length
      ? `<ul class="tk-files">${files.map((f) => `<li><button type="button" class="tk-link" data-file="${esc(f)}">${esc(f)}</button></li>`).join("")}</ul>`
      : "";
  const tone = (label: string, cls: string): string => `<span class="tk-pill tk-${cls}">${esc(label)}</span>`;

  /** Why it does not go on, the task that is in the way, and only what would change that. */
  function waitHtml(x: TaskView): string {
    const w = waitView(asTask(x), list_());
    if (!w) return "";
    const why = waitOf(asTask(x), list_())!.why;
    return `
      <div class="tk-need tk-need-rest" role="status">
        <b>${esc(statusText(asTask(x)))}</b><p>${esc(w.by.length ? w.short : w.line)}</p>
        ${w.by.length ? `<div class="tk-members">${w.by.slice(0, 6).map((o) => { const v = o as TaskView; const s = shownStatus(v); return `<button type="button" class="tk-member" data-open="${esc(v.id)}"><i class="tk-dot tk-${s.tone}"></i><span class="tk-member-main"><b>${esc(taskName(o))}</b><small>${esc(liveOf(v) || profileLabel(v))}</small></span><span class="tk-member-side"><span class="tk-tone-${s.tone}">${esc(s.text)}</span><small>${esc(taskClock(o))}</small></span></button>`; }).join("")}</div>` : ""}
        ${w.how.length ? `<ul class="tk-how">${w.how.map((h, i) => `<li>${btn(h.id, i ? "ghost" : "primary", h.label)}<span>${esc(h.detail)}</span></li>`).join("")}</ul>` : ""}
        <p class="tk-hint">${esc(w.hint)}${why === "slots" ? ` <button type="button" class="tk-link" data-parallel>${esc(t("task.waitFor.slots.setting", { n: String(settings?.maxParallel ?? "") }))}</button>` : ""}</p>
      </div>`;
  }

  function needHtml(x: TaskView): string {
    const cards = decisionsFor(x.id);
    if (cards.length) return cards.map((d) => decisionHtml(d, { draft: answers.draftOf(d.id) })).join("");
    const wait = waitHtml(x);
    if (wait) return wait;
    const mine = needsUser(x) || x.hold || x.status === "paused";
    if (!mine || (x.id !== x.rootId && isFinished(tasks.get(x.rootId)?.status ?? "done"))) return "";
    const ask = x.waitingFor === "question" ? x.questions.filter((k) => k.to === "user" && !k.answer) : [];
    const actions =
      x.hold
        ? `${handoffSelect(x, true)}${x.hold.resetsAt && !x.hold.auto && x.hold.resetsAt > Date.now() ? btn("wait") : ""}${btn("resume", "ghost", t("task.act.tryNow"))}`
        : x.status === "paused"
        ? btn("resume", "primary")
        : x.waitingFor === "approval"
            ? btn("session", "primary")
            : x.waitingFor === "decision"
              ? [
                  x.qa.at(-1)?.verdict === "fail" ? btn("fix", "primary") : "",
                  btn("recheck", x.qa.at(-1)?.verdict === "fail" ? "ghost" : "primary"),
                  btn("accept"),
                ].join("")
              : x.status === "failed" || x.status === "blocked"
                ? btn("retry", "primary") + (x.status === "blocked" ? btn("accept") : "")
                : "";
    return `
      <div class="tk-need tk-need-${statusTone(asTask(x))}" role="status">
        <b>${esc(statusText(asTask(x)))}</b>
        ${ask.length ? ask.map((k) => `<div class="msg-body md">${renderMarkdown(k.text)}</div>`).join("") : `<p>${esc(reasonText(asTask(x)))}</p>`}
        ${actions ? `<div class="tk-actions">${actions}</div>` : ""}
      </div>`;
  }

  const standOf = (x: TaskView) => standingText(standingOf(asTask(x), family(x.rootId).map(asTask)), (k) => (isQaRole(k.role) ? `${t(`task.role.${k.role}`)} (${profileLabel(k as TaskView)})` : `${k.id} ${k.title}`));

  /** Why a task has not ended and what will end it: the first thing its details say. */
  function standHtml(x: TaskView): string {
    if (x.id !== x.rootId || isFinished(x.status)) return "";
    const s = standOf(x);
    if (!s) return "";
    const st = standingOf(asTask(x), family(x.id).map(asTask));
    const facts = [st.total ? t("task.stand.progress", { done: String(st.done), total: String(st.total) }) : "", st.asks ? t("task.stand.asks", { n: String(st.asks) }) : ""].filter(Boolean);
    const stuck = st.code === "parts_stuck" ? st.by.map((k) => `<button type="button" class="ghost tk-btn" data-act="resume" data-for="${esc(k.id)}">${esc(`${k.id} ${t("task.act.resume")}`)}</button>`).join("") : "";
    return `<section class="tk-stand is-${st.code}" role="status"><b>${esc(s.line)}</b><p>${esc(s.then)}</p>${facts.length ? `<small>${esc(facts.join(" · "))}</small>` : ""}${stuck ? `<div class="tk-actions">${stuck}</div>` : ""}</section>`;
  }

  /** Every time a part was given work, with what came of it. */
  function runsHtml(x: TaskView): string {
    const runs = runsOf(asTask(x));
    if (runs.length < 2) return "";
    return `<ol class="tk-runs">${[...runs].reverse().map((r) => `<li><b>${esc(t("task.team.go", { n: String(r.n) }))}</b><small>${esc([clockTime(r.from), r.to === undefined ? t("task.team.go.open") : elapsed(r.to - r.from)].join(" · "))}</small><p>${esc(r.to === undefined ? liveOf(x) : plain(r.said.split("\n")[0] ?? "") || t("task.team.go.nothing"))}</p></li>`).join("")}</ol>`;
  }

  /** Who is at it now, who waits and for what; what has ended is folded away as history. */
  function teamHtml(root: TaskView): string {
    const crew = crewOf(asTask(root), family(root.id).map(asTask));
    const all = [...crew.active, ...crew.waiting, ...crew.ended];
    if (!all.length) return "";
    const note = (x: TaskView): string => {
      const runs = runsOf(asTask(x));
      const w = waitOf(asTask(x), list_());
      const why = crew.waiting.includes(x as Task) ? (w ? waitLine(w) : plain(shownStatus(x).note.split("\n")[0] ?? "")) : "";
      return [liveOf(x) ? `<small class="tv-live">${esc(liveOf(x))}</small>` : why ? `<small>${esc(why)}</small>` : "", crew.ended.includes(x as Task) && !isQaRole(x.role) && x.report ? `<small class="tk-said">${esc(plain(x.report.summary.split("\n").find((l) => l.trim()) ?? ""))}</small>` : "", runs.length > 1 ? `<small>${esc(t("task.team.goes", { n: String(runs.length) }))}</small>` : ""].join("");
    };
    const line = (k: Task): string => { const x = tasks.get(k.id)!; return `
      <button type="button" class="tk-member" data-open="${esc(x.id)}">
        <i class="tk-dot tk-${shownStatus(x).tone}"></i>
        <span class="tk-member-main">
          <b>${esc(isQaRole(x.role) ? t(`task.role.${x.role}`) : x.title)}</b>
          <small>${esc([isQaRole(x.role) ? "" : t(`task.role.${x.role}`), profileLabel(x), x.dependsOn.length ? t("task.meta.after", { ids: x.dependsOn.join(", ") }) : ""].filter(Boolean).join(" · "))}</small>
          ${note(x)}
        </span>
        <span class="tk-member-side"><span class="tk-tone-${shownStatus(x).tone}">${esc(shownStatus(x).text)}</span><small>${esc(crew.ended.includes(k) && x.finishedAt ? ago(x.finishedAt) : taskClock(asTask(x)))}</small></span>
      </button>`; };
    const group = (label: string, list: Task[]): string => (list.length ? `<h4>${esc(label)}</h4><div class="tk-members">${list.map(line).join("")}</div>` : "");
    const key = `ended:${root.id}`;
    // Of a task that has ended, the few parts are its story; of one that goes on they are in the way.
    const open = toggled.get(key) ?? (isFinished(root.status) && crew.ended.length <= 4);
    return `${group(t("task.team.active"), crew.active)}${group(t("task.team.waiting"), crew.waiting)}${!crew.active.length && !crew.waiting.length && !isFinished(root.status) ? `<p class="tk-hint">${esc(t("task.team.none"))}</p>` : ""}${crew.ended.length ? `<details class="tk-more tk-past" data-key="${esc(key)}"${open ? " open" : ""}><summary>${esc(t("task.team.ended", { n: String(crew.ended.length) }))}</summary><div class="tk-members">${crew.ended.map(line).join("")}</div></details>` : ""}`;
  }

  /** Who worked, from when to when, why it changed, and how far each one got. */
  function workersHtml(x: TaskView): string {
    if (!x.handoffs.length) return "";
    const line = (label: string, from: number, to: number | undefined, h?: TaskHandoff, i = 0): string => `
      <li>
        <div class="tk-worker"><i class="tk-dot tk-${to === undefined ? shownStatus(x).tone : "rest"}"></i><b>${esc(label)}</b><small>${esc(clockTime(from))} – ${to === undefined ? "" : esc(clockTime(to))}</small></div>
        ${h ? `<p>${esc(t(`task.handoff.${h.by === "policy" ? "auto" : "user"}`, { why: t(`task.handoff.why.${h.reason}`) }))} · ${esc(t("task.handoff.files", { n: String(h.files.length) }))}${h.delivered ? "" : ` · ${esc(t("task.handoff.pending"))}`}</p>
        <details class="tk-more" data-key="note:${esc(x.id)}:${i}"${toggled.get(`note:${x.id}:${i}`) ? " open" : ""}><summary>${esc(t("task.handoff.note"))}</summary><pre>${esc(h.note)}</pre></details>` : ""}
      </li>`;
    const name = (w: TaskHandoff["from"]): string => [labelOf(w), w.model].filter(Boolean).join(" · ");
    let since = x.startedAt ?? x.createdAt;
    const rows = x.handoffs.map((h, i) => {
      const row = line(name(h.from), since, h.at, h, i);
      since = h.at;
      return row;
    });
    return `<ol class="tk-workers">${rows.join("")}${line(name(x), since, isFinished(x.status) ? x.finishedAt : undefined)}</ol>`;
  }

  function evidenceHtml(taskId: string, files: string[]): string {
    if (!files.length) return "";
    const isImg = (f: string) => /\.(png|jpe?g|gif|webp)$/i.test(f);
    const imgs = files.filter(isImg);
    const rest = files.filter((f) => !isImg(f));
    return `
      ${imgs.length ? `<div class="tk-shots">${imgs.map((f) => `<button type="button" class="tk-shot" data-evidence="${esc(f)}" data-task="${esc(taskId)}" title="${esc(f)}"><img alt="${esc(f.split(/[\\/]/).pop() ?? f)}" data-img="${esc(`${taskId}|${f}`)}" /></button>`).join("")}</div>` : ""}
      ${rest.length ? `<ul class="tk-files">${rest.map((f) => `<li>${/^[\w.\-:\\/ ~()]+\.\w{1,8}$/.test(f) ? `<button type="button" class="tk-link" data-evidence="${esc(f)}" data-task="${esc(taskId)}">${esc(f)}</button>` : esc(f)}</li>`).join("")}</ul>` : ""}`;
  }

  function roundHtml(root: TaskView, r: QaRound, latest: boolean): string {
    const verdict = r.verdict ?? "running";
    const kind = (k: QaKind): string => {
      const res = r.results[k];
      const v = r.carried.includes(k) ? "carried" : (res?.verdict ?? (r.verdict ? "unverified" : "running"));
      const reviewer = children(root.id).find((x) => x.role === qaRole(k));
      if (!res) return `<div class="tk-qa"><div class="tk-qa-head"><b>${esc(t(`task.role.qa-${k}`))}</b>${tone(t(`task.verdict.${v}`), verdictTone(v))}</div>${v === "running" && latest && reviewer && liveOf(reviewer) ? `<p class="tv-live">${esc(liveOf(reviewer))}</p>` : ""}</div>`;
      return `
        <div class="tk-qa">
          <div class="tk-qa-head"><b>${esc(t(`task.role.qa-${k}`))}</b>${tone(t(`task.verdict.${v}`), verdictTone(v))}</div>
          ${res.adjusted ? `<p class="tk-hint">${esc(t(`task.adjusted.${res.adjusted}`))}</p>` : ""}
          <p>${esc(foundText(res))}</p>
          ${res.defects.length ? `<h4>${esc(t("task.sec.defects"))}</h4>${res.defects
            .map(
              (x) => `<details class="tk-defect" data-key="def:${esc(root.id)}:${r.n}:${k}:${esc(x.title)}"${toggled.get(`def:${root.id}:${r.n}:${k}:${x.title}`) ?? latest ? " open" : ""}><summary><i class="tk-sev tk-sev-${x.severity}"></i>${esc(x.title)}</summary><dl>${(["steps", "expected", "actual", "cause", "evidence"] as const)
                .filter((f) => x[f])
                .map((f) => `<dt>${esc(t(`task.defect.${f}`))}</dt><dd>${esc(x[f]!)}</dd>`)
                .join("")}</dl></details>`
            )
            .join("")}` : ""}
          ${res.cases.length ? `<details class="tk-more" data-key="cases:${esc(root.id)}:${r.n}:${k}"${toggled.get(`cases:${root.id}:${r.n}:${k}`) ? " open" : ""}><summary>${esc(t("task.sec.cases"))} ${res.cases.filter((c) => c.result === "pass").length}/${res.cases.length}</summary><ul class="tk-cases">${res.cases.map((c) => `<li class="is-${c.result}"><b>${esc(c.name)}</b>${c.evidence ? `<small>${esc(c.evidence)}</small>` : ""}</li>`).join("")}</ul></details>` : ""}
          ${res.unverified.length ? `<h4>${esc(t("task.sec.unverified"))}</h4>${list(res.unverified)}` : ""}
          ${res.evidence.length ? `<h4>${esc(t("task.sec.evidence"))}</h4>${evidenceHtml(reviewer?.id ?? root.id, res.evidence)}` : ""}
        </div>`;
    };
    const kinds = [...r.carried, ...r.kinds];
    const state = roundState(asTask(root), r);
    const said = roundStateText(state);
    const next = root.qa.find((k) => k.n === r.n + 1);
    const lines = versionLines(r);
    return `
      <div class="tk-round is-${state}">
        <div class="tk-round-head">${esc(t("task.qa.round", { n: String(r.n) }))} ${tone(t(`task.verdict.${verdict}`), verdictTone(verdict))}<small>${esc([t(`task.qaWhy.${tookOver(r) ? "kept" : r.reason}`), ...(r.kinds.length ? (r.risks ?? []) : []).map((k) => t(`task.risk.${k}`))].join(" · "))}</small>${said ? `<em class="tk-was">${esc(said)}</em>` : ""}</div>
        ${lines.length ? `<p class="tk-version">${icons.gitBranch(11)} ${esc(t("task.qa.of"))}: ${lines.map((l) => `<span>${esc(l)}</span>`).join("")} <time>${esc(clockTime(r.startedAt))}</time></p>` : ""}
        ${r.left?.length ? `<p class="tk-hint tk-warn">${esc(t("task.qa.left", { list: r.left.slice(0, 6).join(", ") }))}</p>` : ""}
        ${next && r.verdict && r.verdict !== "skipped" ? `<p class="tk-hint">${esc(t(tookOver(next) ? "task.qa.keptBy" : r.verdict === "fail" ? "task.qa.fixed" : "task.qa.after", { n: String(next.n) }))}</p>` : ""}
        ${r.verify && r.verify.status !== "skipped" ? `<div class="tk-qa"><div class="tk-qa-head"><b>${esc(t("task.qa.verify"))}</b>${tone(t(r.verify.status === "passed" ? "task.verdict.pass" : r.verify.status === "failed" ? "task.verdict.fail" : "task.verdict.error"), r.verify.status === "passed" ? "ok" : "bad")}</div><p>${esc(r.verify.summary)}</p>${r.verify.detail && r.verify.status !== "passed" ? `<pre>${esc(r.verify.detail)}</pre>` : ""}</div>` : ""}
        ${kinds.map(kind).join("")}
      </div>`;
  }

  function qaHtml(root: TaskView): string {
    if (!root.qa.length) return root.report || isSettled(root.status) ? "" : `<p class="tk-hint">${esc(t("task.qa.none"))}</p>`;
    const [last, ...older] = [...root.qa].reverse();
    return `
      ${root.qaStale ? `<p class="tk-hint tk-warn">${esc(t("task.qa.stale"))}</p>` : ""}
      ${!preparing(root) && roundState(asTask(root), last!) === "earlier" ? `<p class="tk-hint tk-warn">${esc(t("task.qa.earlierNote"))}</p>` : ""}
      ${preparing(root) ? `<p class="tk-hint">${esc(t("task.qa.preparing"))}</p>` : ""}
      ${roundHtml(root, last!, true)}
      ${older.length ? `<details class="tk-more" data-key="rounds:${esc(root.id)}"${toggled.get(`rounds:${root.id}`) ? " open" : ""}><summary>${older.map((r) => esc(`${t("task.qa.round", { n: String(r.n) })} ${t(`task.verdict.${r.verdict ?? "running"}`)}`)).join(" · ")}</summary>${older.map((r) => roundHtml(root, r, false)).join("")}</details>` : ""}`;
  }

  function resultHtml(x: TaskView): string {
    const r = x.report;
    if (!r) return "";
    // Kept files have their own section with open and save.
    const kept = new Set((x.versions?.at(-1)?.files ?? []).map((f) => f.name));
    const rest = r.artifacts.filter((a) => !kept.has(a.split(/[\\/]/).pop()!));
    return `
      <div class="msg-body md">${renderMarkdown(r.summary)}</div>
      ${r.changedFiles.length ? `<h4>${esc(t("task.sec.files"))}</h4>${fileList(r.changedFiles)}` : ""}
      ${rest.length ? `<h4>${esc(t("task.sec.artifacts"))}</h4>${fileList(rest)}` : ""}
      ${r.checks.length ? `<h4>${esc(t("task.sec.checks"))}</h4>${list(r.checks)}` : ""}
      ${r.unverified.length ? `<h4>${esc(t("task.sec.unverified"))}</h4>${list(r.unverified)}` : ""}`;
  }

  /** What was reported before more was asked for: to be read, and no answer to it. */
  const earlierHtml = (x: TaskView): string =>
    [...(x.earlier ?? [])].reverse().map((r) => `<details class="tk-more" data-key="earlier:${esc(x.id)}:${r.at}"${toggled.get(`earlier:${x.id}:${r.at}`) ? " open" : ""}><summary>${esc(clockTime(r.at))} · ${esc(plain(r.summary.split("\n").find((l) => l.trim()) ?? "").slice(0, 120))}</summary><div class="msg-body md">${renderMarkdown(r.summary)}</div>${r.checks.length ? `<h4>${esc(t("task.sec.checks"))}</h4>${list(r.checks)}` : ""}${r.unverified.length ? `<h4>${esc(t("task.sec.unverified"))}</h4>${list(r.unverified)}` : ""}</details>`).join("");

  /** Ports found for a task when the user asked. */
  const found = new Map<string, number[]>();
  function previewHtml(x: TaskView): string {
    const ports = found.get(x.id);
    const b = (what: string, label: string, cls = "ghost", extra = ""): string => `<button type="button" class="${cls} tk-btn" data-web="${what}"${extra}>${esc(label)}</button>`;
    return `
      <p>${x.preview ? `<b>${esc(x.preview)}</b>` : esc(t("task.web.none"))}</p>
      <div class="tk-actions">${x.preview ? b("open", t("task.web.open"), "primary") + b("set", t("task.web.change")) + b("off", t("task.web.off")) : b("set", t("task.web.set"))}${navigator.platform.startsWith("Win") ? "" : b("find", t("task.web.find"))}</div>
      ${ports ? (ports.length ? `<div class="tk-actions">${ports.map((p) => b("use", `localhost:${p}`, "ghost", ` data-port="${p}"`)).join("")}</div>` : `<p class="tk-hint">${esc(t("task.web.notFound"))}</p>`) : ""}
      ${x.preview && !localServer(x.preview) ? `<p class="tk-hint">${esc(t("task.web.pcOnly"))}</p>` : ""}`;
  }

  async function web(what: string, id: string, port?: string): Promise<void> {
    const x = tasks.get(id);
    if (!x) return;
    if (what === "open") {
      views.show("board");
      return deps.openWeb(x.preview!, { id, cardId: deps.board.findTaskCard(id)?.id });
    }
    if (what === "find") {
      found.set(id, await api.devServers(id));
      return renderDrawer();
    }
    const url = what === "off" ? "" : what === "use" ? `http://localhost:${port}` : await askFsText({ title: t("task.web.address"), initial: x.preview ?? "http://localhost:", okLabel: t("task.web.save"), cancelLabel: t("files.dialogCancel") });
    if (url === null) return;
    const r = await api.setPreview(id, url);
    if ("error" in r) showToast(t("task.web.bad"), "error");
    else found.delete(id);
  }

  const tabsOf = (x: TaskView): Tab[] => TABS.filter((k) => (k === "qa" ? x.id === x.rootId || isQaRole(x.role) : k !== "changes" || !isQaRole(x.role)));
  const tabOf = (x: TaskView): Tab => {
    const k = tabs.get(x.id) ?? "info";
    return tabsOf(x).includes(k) ? k : "info";
  };
  function tabsHtml(x: TaskView): string {
    const root = tasks.get(x.rootId);
    const s = root && qaShort(root);
    return `<div class="tk-tabs" role="tablist">${tabsOf(x).map((k) => `<button type="button" role="tab" aria-selected="${k === tabOf(x)}" class="${k === tabOf(x) ? "on" : ""}" data-tab="${k}">${esc(t(`task.tab.${k}`))}${k === "qa" && s ? `<i class="tk-dot tk-${s.tone}" title="${esc(s.text)}"></i>` : ""}</button>`).join("")}</div>`;
  }

  function tabHtml(x: TaskView): string {
    const root = tasks.get(x.rootId) ?? x;
    switch (tabOf(x)) {
      case "flow": return progress.flowHtml(x);
      case "changes": return progress.changesHtml(x);
      case "qa": return x.id === x.rootId
        ? qaHtml(x) || `<p class="tk-hint">${esc(t("task.qa.none"))}</p>`
        : root.qa.length ? roundHtml(root, { ...root.qa.at(-1)!, kinds: [qaKindOf(x.role)], carried: [], verify: undefined }, true) : "";
      default: return detailHtml(x);
    }
  }

  function detailHtml(x: TaskView): string {
    const isRoot = x.id === x.rootId;
    const usd = x.sessions.reduce((n, s) => n + (s.costUsd ?? 0), 0);
    const o = x.origin;
    const qs = x.questions.filter((k) => k.answer && k.answer !== "-");
    return `
      ${needHtml(x)}
      ${isRoot ? family(x.id).filter((c) => c.id !== x.id && (decisionsFor(c.id).length > 0 || (c.status === "waiting" && c.waitingFor !== "peer")) && !isFinished(x.status)).map((c) => `<div class="tk-child-need"><button type="button" class="tk-link" data-open="${esc(c.id)}">${esc(c.id)} ${esc(c.title)}</button>${needHtml(c).replace(/data-act="/g, `data-for="${esc(c.id)}" data-act="`)}</div>`).join("") : ""}
      ${standHtml(x)}
      ${progress.nowHtml(x)}
      ${isRoot && (x.qa.length || x.status === "checking") ? section(t("task.sec.qa"), x.status === "checking" ? checksHtml(x) : x.qa.at(-1)!.verdict ? qaLine(x) : "") : ""}
      ${isRoot || isQaRole(x.role) ? "" : section(t("task.team.goes", { n: String(runsOf(asTask(x)).length) }), runsHtml(x))}
      ${section(t(isRoot && x.status === "checking" ? "task.sec.resultClaimed" : "task.sec.result"), resultHtml(x))}
      ${section(t("task.sec.earlier"), earlierHtml(x))}
      ${section(t("task.sec.outputs"), outputsHtml(x))}
      ${isRoot && (x.preview || (x.kind ?? "dev") === "dev") ? section(t("task.sec.preview"), previewHtml(x), `web:${x.id}`, Boolean(x.preview)) : ""}
      ${isQaRole(x.role) ? "" : section(t("task.sec.env"), envSection(x), `env:${x.id}`)}
      ${section(t("task.sec.workers"), workersHtml(x))}
      ${isRoot ? section(t("task.sec.team"), teamHtml(x)) : ""}
      ${o ? section(t("task.sec.team-origin"), `<p>${esc(o.title)}<br><small>${esc(o.from ? t("task.origin.from", { from: o.from, channel: o.channel }) : o.channel)}</small></p>${o.shared ? `<p class="tk-hint">${esc(t("task.origin.shared", { channel: o.shared.channel, time: when(o.shared.at) }))}</p>` : ""}${x.status === "cancelled" ? "" : `<div class="tk-actions">${x.report && x.status === "done" ? btn("share", o.shared ? "ghost" : "primary") : btn("share", "ghost", t("task.act.shareProgress"))}</div>`}`) : ""}
      ${x.proposals.length ? section(t("task.sec.proposals"), x.proposals.map((p) => `<div class="tk-proposal"><div><b>${esc(p.title)}</b>${p.reason ? `<p>${esc(p.reason)}</p>` : ""}</div>${p.taken ? `<small>${esc(t("task.proposal.taken"))}</small>` : `<button type="button" class="ghost tk-btn" data-proposal="${esc(p.id)}">${esc(t("task.proposal.take"))}</button>`}</div>`).join("")) : ""}
      ${isQaRole(x.role) ? "" : section(t(isRoot ? "task.sec.goal" : "task.sec.subgoal"), `<div class="msg-body md">${renderMarkdown(x.goal)}</div>${x.attachments?.length ? `<h4>${esc(t("task.sec.attachments"))}</h4><ul class="tk-files">${x.attachments.map((a) => `<li><button type="button" class="tk-link" data-attached="${esc(a.path)}">${esc(a.name)}</button></li>`).join("")}</ul>` : ""}${x.doneCriteria.length ? `<h4>${esc(t("task.sec.done"))}</h4>${list(x.doneCriteria)}` : ""}${x.addenda.length ? `<h4>${esc(t("task.sec.addenda"))}</h4>${list(x.addenda.map((a) => a.text))}` : ""}`, `goal:${x.id}`, !x.report)}
      ${qs.length ? section(t("task.sec.questions"), qs.map((k) => `<div class="tk-qna"><p>${esc(k.text)}</p><p>${esc(k.answer!)}</p></div>`).join(""), `qs:${x.id}`, false) : ""}
      ${section(
        t("task.sec.details"),
        `<dl class="tk-meta">
          ${isRoot ? `<dt>${esc(t("task.opt.kind"))}</dt><dd>${esc(t(`task.kind.${x.kind ?? "dev"}`))}</dd>` : ""}
          <dt>${esc(t("task.new.folder"))}</dt><dd title="${esc(x.cwd)}">${esc(shortPath(x.cwd, 4))}</dd>
          ${x.worktree ? `<dt>${esc(t("task.meta.worktree"))}</dt><dd>${esc(x.worktree.branch)}</dd>` : ""}
          ${x.scope.length ? `<dt>${esc(t("task.meta.scope"))}</dt><dd>${esc(x.scope.join(", "))}</dd>` : ""}
          ${x.relatedIds.length ? `<dt>${esc(t("task.meta.related"))}</dt><dd>${x.relatedIds.map((id) => `<button type="button" class="tk-link" data-open="${esc(id)}">${esc(id)}</button>`).join(" ")}</dd>` : ""}
          ${isRoot ? `<dt>${esc(t("task.meta.project"))}</dt><dd><select data-set-project="${esc(x.id)}" title="${esc(t("task.meta.projectHint"))}">${[...new Set([projectOf(x), ...allProjects().map((p) => p.dir)])].map((d) => `<option value="${esc(d)}"${d === projectOf(x) ? " selected" : ""}>${esc(projectName(d))}</option>`).join("")}</select></dd>` : ""}
          ${timeRows(asTask(x), Date.now()).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}
          <dt>${esc(t("task.usage"))}</dt><dd data-usage-of="${esc(x.id)}">…</dd>
          ${usd > 0 ? `<dt>${esc(t("task.use.estimate"))}</dt><dd>${esc(t("task.meta.estimate", { usd: usd.toFixed(2) }))}</dd>` : ""}
        </dl>`,
        `meta:${x.id}`,
        false
      )}`;
  }

  /** Where the AI of a task runs, when that is not simply here. */
  const placeText = (x: TaskView): string => placeLabel(x, settings?.profiles ?? [], hosts);
  const envSection = (x: TaskView): string => {
    const root = tasks.get(x.rootId) ?? x;
    return envHtml(envFacts(x, family(x.rootId), settings?.projects[projectOf(root)]?.env, placeText(x)), btn, x.id === x.rootId ? resources?.use[x.id] : undefined, envLogs.get(x.id), x.id);
  };
  let measuring = false;
  async function measure(x: TaskView): Promise<void> {
    if (measuring || document.hidden || x.id !== x.rootId) return;
    measuring = true;
    try {
      resources = await api.resources();
      const mine = envLogs.has(x.id) ? ++logAsked : logAsked;
      const text = envLogs.has(x.id) ? await api.serverLog(x.id) : "";
      if (mine !== logAsked) return;
      // Folded, or another task opened, while the answer was on its way.
      if (envLogs.has(x.id)) envLogs.set(x.id, text);
    } finally {
      measuring = false;
    }
  }
  // Only while the details of a task are open in front of somebody.
  window.setInterval(() => {
    const x = active && drawerOpen && view === "task" && sel ? tasks.get(sel) : undefined;
    if (!x || tabOf(x) !== "info") return;
    void measure(x).then(() => { if (sel === x.id && !held() && !document.activeElement?.matches("[data-handoff], [data-set-project], [data-out-compare], [data-dec-say] input")) renderDrawer(); });
  }, 5000);

  const seeQa = (): string => `<div class="tk-actions"><button type="button" class="ghost tk-btn" data-tab="qa">${esc(t("task.qa.see"))}</button></div>`;
  function checksHtml(x: TaskView): string {
    const r = checksOf(x);
    return r.length ? `<ul class="tk-checks">${r.map((c) => `<li><b>${esc(c.name)}</b>${tone(c.text, c.tone)}</li>`).join("")}</ul>${seeQa()}` : "";
  }
  /** The last check in short; its own tab has all of it. */
  function qaLine(x: TaskView): string {
    const r = x.qa.at(-1)!;
    const s = qaShort(x);
    if (!s && roundState(asTask(x), r) === "earlier") return `<p class="tk-hint">${esc(`${t("task.qa.round", { n: String(r.n) })} ${t(`task.verdict.${r.verdict!}`)} · ${t("task.qa.state.earlier")}`)}</p><p class="tk-hint">${esc(t("task.qa.earlierNote"))}</p>${seeQa()}`;
    return `<p>${s ? tone(s.text, s.tone) : tone(t(`task.verdict.${r.verdict!}`), verdictTone(r.verdict!))} ${esc([t("task.qa.round", { n: String(r.n) }), r.verdict === "skipped" ? t(`task.qaWhy.${r.reason}`) : ""].filter(Boolean).join(" · "))}</p>${s ? `<ul class="tk-checks">${checksOf(x).map((c) => `<li><b>${esc(c.name)}</b>${tone(c.text, c.tone)}</li>`).join("")}</ul>` : ""}${x.qaStale ? `<p class="tk-hint tk-warn">${esc(t("task.qa.stale"))}</p>` : ""}${seeQa()}`;
  }

  const when = clockTime;

  function headHtml(x: TaskView): string {
    const root = tasks.get(x.rootId);
    const isRoot = x.id === x.rootId;
    const canStop = !isSettled(x.status) && x.status !== "paused";
    return `
      <div class="tk-head-row">
        <div class="tk-crumb">${!isRoot && root ? `<button type="button" class="tk-link" data-open="${esc(root.id)}">${esc(root.id)} ${esc(root.title)}</button><span aria-hidden="true">›</span>` : ""}<span>${esc(x.id)}</span></div>
        <button type="button" class="icon ghost" data-close title="${esc(t("task.close"))}" aria-label="${esc(t("task.close"))}">${icons.close(14)}</button>
      </div>
      <h2>${esc(isQaRole(x.role) ? `${t(`task.role.${x.role}`)} · ${root?.title ?? ""}` : x.title)}</h2>
      <div class="tk-head-meta">
        ${tone(statusText(asTask(x)), statusTone(asTask(x)))}
        <span>${esc(`${t(`task.role.${x.role}`)} · ${profileLabel(x)}${x.model ? ` · ${x.model}` : ""}`)}</span>
        ${sessionText(x) ? `<span>${esc(sessionText(x))}</span>` : ""}
      </div>
      <div class="tk-actions">
        ${x.sessions.length ? btn("session") : ""}
        ${canStop ? btn("pause") : ""}
        ${x.hold ? "" : handoffSelect(x)}
        ${isRoot && x.report && (x.status === "done" || x.status === "waiting") && x.waitingFor !== "decision" ? btn("recheck") : ""}
        ${x.status === "cancelled" ? btn("retry") : ""}
        ${btn("board")}
        ${(root?.kind ?? "dev") === "dev" && root?.git !== false ? btn("git") : ""}
        ${isRoot && isFinished(x.status) ? btn(x.archived ? "unarchive" : "archive") : ""}
        ${!isFinished(x.status) ? btn("cancel", "danger") : ""}
      </div>
      ${tabsHtml(x)}`;
  }

  let drawnFor = "";
  function renderDrawer(reset = false): void {
    deps.stageHost.classList.toggle("open", drawerOpen);
    if (!drawerOpen) return;
    const say = d<HTMLFormElement>("[data-say]");
    if (view !== "task") {
      say.classList.add("hidden");
      d("[data-head]").innerHTML = `<div class="tk-head-row"><h2>${esc(view === "project" ? t("project.settingsOf", { name: projectName(setupOf) }) : t(view === "usage" ? "task.use.title" : view === "memory" ? "task.mem.title" : "task.dec.title"))}</h2><button type="button" class="icon ghost" data-close title="${esc(t("task.close"))}" aria-label="${esc(t("task.close"))}">${icons.close(14)}</button></div>`;
      if (view === "decisions") {
        const top = bodyEl.scrollTop;
        const cards = (ds: Decision[]): string => ds.map((d) => decisionHtml(d, { showTask: true, draft: answers.draftOf(d.id) })).join("");
        // Of every project; the one the user is in comes first.
        const groups = new Map<string, Decision[]>();
        for (const d of [...decisions].sort((a, b) => Number(here(b)) - Number(here(a)))) {
          const r = tasks.get(d.rootId);
          const dir = r ? projectOf(r) : "";
          groups.set(dir, [...(groups.get(dir) ?? []), d]);
        }
        bodyEl.innerHTML = decisions.length ? [...groups].map(([dir, ds]) => `${groups.size > 1 && dir ? `<h4 class="pj-group">${esc(projectName(dir))}</h4>` : ""}${cards(ds)}`).join("") : `<p class="tk-hint">${esc(t("task.dec.empty"))}</p>`;
        bodyEl.scrollTop = top;
      } else if (reset || drawnFor !== view) {
        if (view === "usage") usageView.render(bodyEl);
        else if (view === "project") (form = { was: settings?.projects[setupOf] }, bodyEl.innerHTML = settings ? projectSettingsHtml(settings, setupOf, allProjects().some((p) => p.dir === setupOf && p.roots.length > 0), joinable(setupOf)) : "");
        else memoryView.render(bodyEl, cwdNow() || undefined);
      }
      drawnFor = view;
      return;
    }
    const x = sel ? tasks.get(sel) : undefined;
    if (!x) {
      drawerOpen = false;
      deps.stageHost.classList.remove("open");
      return;
    }
    const top = reset || drawnFor !== x.id ? 0 : bodyEl.scrollTop;
    d("[data-head]").innerHTML = headHtml(x);
    if (reset || drawnFor !== x.id) progress.load(x.id, tabOf(x), true);
    bodyEl.dataset.task = x.id;
    bodyEl.innerHTML = tabHtml(x);
    bodyEl.scrollTop = top;
    // A reviewer is briefed by Drift only, so nobody steers its verdict.
    say.classList.toggle("hidden", isQaRole(x.role) || Boolean(x.archived));
    const clip = d("[data-say-attach]");
    clip.title = t("task.new.attach");
    clip.setAttribute("aria-label", t("task.new.attach"));
    clip.classList.toggle("on", Boolean(sayFiles.get(x.id)?.length));
    const answering = x.waitingFor === "question";
    sayEl.placeholder = t(answering ? "task.input.answer" : "task.input.instruct");
    sayEl.setAttribute("aria-label", sayEl.placeholder);
    d("[data-say-send]").textContent = t("task.input.send");
    if (drawnFor !== x.id) sayEl.value = drafts.get(x.id) ?? "";
    drawnFor = x.id;
    loadImages();
    void loadUsage(x);
  }

  /** Files to go with the next message, per task. */
  const sayFiles = new Map<string, string[]>();
  d("[data-say-attach]").addEventListener("click", () => {
    const id = sel;
    if (!id) return;
    void api.pickFiles().then((list) => {
      sayFiles.set(id, list.map((f) => f.path));
      if (list.length) showToast(t("task.new.attached", { n: String(list.length) }), "ok", { detail: list.map((f) => f.name).join(", ") });
      renderDrawer();
    });
  });

  async function loadUsage(x: TaskView): Promise<void> {
    const n = await usageView.tokensOf(x.id === x.rootId ? family(x.id).map((k) => k.id) : [x.id]);
    const el = bodyEl.querySelector<HTMLElement>(`[data-usage-of="${CSS.escape(x.id)}"]`);
    if (el) el.textContent = n === null ? "—" : t("task.meta.tokens", { n: n.toLocaleString() });
  }

  function loadImages(): void {
    for (const img of bodyEl.querySelectorAll<HTMLImageElement>("img[data-img]")) {
      const key = img.dataset.img!;
      const cached = evidenceCache.get(key);
      if (cached) {
        img.src = cached;
        continue;
      }
      if (cached === null) continue;
      evidenceCache.set(key, null);
      const cut = key.indexOf("|");
      void api.evidence(key.slice(0, cut), key.slice(cut + 1)).then((r) => {
        if (!("kind" in r) || r.kind !== "image") return;
        evidenceCache.set(key, r.dataUrl);
        for (const el of bodyEl.querySelectorAll<HTMLImageElement>("img[data-img]")) if (el.dataset.img === key) el.src = r.dataUrl;
      });
    }
  }

  async function openEvidence(taskId: string, file: string): Promise<void> {
    const r = await api.evidence(taskId, file);
    if ("error" in r) {
      showToast(t("task.evidence.missing"), "error", { detail: file });
      return;
    }
    const back = document.createElement("div");
    back.className = "modal-backdrop tk-viewer";
    back.setAttribute("role", "dialog");
    back.setAttribute("aria-modal", "true");
    back.innerHTML = `<div class="tk-viewer-box"><div class="tk-head-row"><code>${esc(r.path)}</code><button type="button" class="ghost tk-btn" data-reveal>${esc(t("task.evidence.reveal"))}</button><button type="button" class="icon ghost" data-x aria-label="${esc(t("task.close"))}">${icons.close(14)}</button></div>${r.kind === "image" ? `<img alt="" src="${r.dataUrl}" />` : `<pre>${esc(r.text)}</pre>`}</div>`;
    const close = () => {
      back.remove();
      window.removeEventListener("keydown", onKey, true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    back.addEventListener("click", (e) => {
      const el = e.target as HTMLElement;
      if (el.closest("[data-reveal]")) void api.reveal(taskId, r.path);
      else if (el === back || el.closest("[data-x]")) close();
    });
    document.body.append(back);
    back.querySelector<HTMLElement>("[data-x]")!.focus();
  }

  async function act(action: string, id: string): Promise<void> {
    const x = tasks.get(id);
    if (!x) return;
    if (action === "board") return showOnBoard(id);
    if (action === "git") return deps.openGit(x.cwd);
    if (action === "share") return openShareSheet(x, () => renderDrawer());
    if (START_HOW.includes(action as StartHow)) {
      const how = waitView(asTask(x), list_())?.how.find((h) => h.id === action);
      if (how?.confirm && !(await askFsConfirm({ title: how.label, body: how.confirm, okLabel: how.label, cancelLabel: t("files.dialogCancel") }))) return;
    }
    if (action === "tidy" && !(await askFsConfirm({ title: t("task.act.tidy"), body: t("task.env.tidyConfirm"), okLabel: t("task.act.tidy"), cancelLabel: t("files.dialogCancel"), danger: true }))) return;
    if (action === "cancel") {
      const ok = await askFsConfirm({ title: t("task.cancelTitle"), body: t("task.cancelConfirm"), okLabel: t("task.cancelTitle"), cancelLabel: t("files.dialogCancel"), danger: true });
      if (!ok) return;
    }
    const r = await api.act(action as TaskAction, id);
    if ("error" in r) {
      showToast(t("task.act.failed"), "error", { detail: r.error === "other_reason" ? t("task.how.changed") : errorLine(r.error) });
      return;
    }
    if (action === "session") {
      const card = (r as { cardId?: string }).cardId;
      if (card) {
        goTo(x);
        views.show("board");
        deps.showSessionCard(card);
      }
    }
    if (action === "archive") {
      dropCards(id);
      close();
    }
  }

  async function handoff(id: string, profileId: string): Promise<void> {
    const p = settings?.profiles.find((k) => k.id === profileId);
    const x = tasks.get(id);
    if (!p || !x) return;
    const ok =
      !x.sessions.length ||
      (await askFsConfirm({ title: t("task.act.handoff"), body: t("task.handoff.confirm", { name: p.label }), okLabel: t("task.handoff.ok"), cancelLabel: t("files.dialogCancel") }));
    const r = ok ? await api.handoff(id, profileId) : null;
    if (r && "error" in r) showToast(t("task.act.failed"), "error", { detail: errorLine(r.error) });
    renderDrawer();
  }
  deps.stageHost.addEventListener("change", (e) => {
    const el = e.target as HTMLSelectElement;
    if (el.dataset.handoff && el.value) void handoff(el.dataset.handoff, el.value);
    else if (el.dataset.setProject) {
      const id = el.dataset.setProject;
      void api.setProject(id, el.value).then((r) => {
        if ("error" in r) showToast(t("task.act.failed"), "error", { detail: errorLine(r.error) });
      });
    } else if (el.matches("[data-pj-join]")) {
      if (el.value) joinFolder(el.value);
    } else if (view === "project" && el.closest("[data-body]")) {
      const dir = setupOf;
      const mine = form;
      const now = readProjectForm(bodyEl, mine.was);
      void saveProject(api, dir, now, projectEnvProblems(bodyEl), () => mine.was).then((s) => {
        mine.was = now;
        settings = s;
        renderComposer();
        renderList();
        const pick = view === "project" && setupOf === dir ? bodyEl.querySelector<HTMLSelectElement>("[data-pj-join]") : null;
        if (pick && document.activeElement !== pick) {
          const free = joinable(dir).filter((o) => ![...bodyEl.querySelectorAll<HTMLInputElement>("[data-pj-folder]")].some((f) => f.value === o.dir));
          pick.innerHTML = joinOptions(free);
          pick.classList.toggle("hidden", !free.length);
        }
        if (view === "project" && setupOf === dir) d("[data-head] h2").textContent = t("project.settingsOf", { name: projectName(setupOf) });
        deps.onChange();
      }).catch((err) => {
        // Not kept: the next change takes it along.
        showToast(t("task.set.notKept"), "error", { detail: String(err instanceof Error ? err.message : err).slice(0, 300) });
      });
    }
  });

  function dropCards(rootId: string): void {
    for (const k of family(rootId)) {
      const c = deps.board.findTaskCard(k.id);
      if (c) deps.board.removeCard(c.id);
      for (const s of k.sessions) deps.retireSession(s.cardId);
    }
  }

  /** Something of another project is put on the board: go there, so that it can be seen. */
  function goTo(x: TaskView): void {
    if (project && projectOf(tasks.get(x.rootId) ?? x) !== project) pickProject(projectOf(tasks.get(x.rootId) ?? x), true);
  }

  /** The task that was open in a project, if it still belongs there. */
  function lastIn(dir: string): string | null {
    const x = tasks.get(openIn.get(dir) ?? "");
    return x && (!dir || projectOf(tasks.get(x.rootId) ?? x) === dir) ? x.id : null;
  }
  /** Until the tasks have come, there is nothing open that could be noted. */
  let arrived = false;
  function leavePlace(): void {
    if (arrived) openIn.set(project, drawerOpen && view === "task" ? sel : null);
    if (sel && drawnFor === sel) drafts.set(sel, sayEl.value);
    if (goalEl.value.trim() || files.length) goals.set(project, { text: goalEl.value, files });
    else goals.delete(project);
    try {
      localStorage.setItem(PLACE_KEY, JSON.stringify({ open: Object.fromEntries([...openIn].filter(([, id]) => id)), goals: Object.fromEntries([...goals].filter(([, g]) => g.text).map(([dir, g]) => [dir, g.text])), says: Object.fromEntries([...drafts].filter(([id, text]) => text.trim() && (!arrived || tasks.has(id))).slice(-50).map(([id, text]) => [id, text])) }));
    } catch {
      /* no storage */
    }
  }
  window.addEventListener("pagehide", leavePlace);

  function pickProject(dir: string, keepOpen = false): void {
    if (dir === project) return;
    leavePlace();
    if (sel && sayEl.value) drafts.set(sel, sayEl.value);
    const left = goals.get(project);
    // Written before the project was chosen, or for a team task: it goes along.
    if (left && (origin || !project) && !goals.get(dir)?.text) {
      goals.set(dir, left);
      goals.delete(project);
    }
    goalEl.value = goals.get(dir)?.text ?? "";
    files = goals.get(dir)?.files ?? [];
    growGoal();
    project = dir;
    other = null;
    leadPicked = false;
    worktree = null;
    policy = {};
    try {
      localStorage.setItem(PROJECT_KEY, dir);
    } catch {
      /* no storage */
    }
    views.projectChanged();
    if (!keepOpen) {
      const before = lastIn(dir);
      if (before) open(before);
      else if (view === "task" || view === "project") close();
      else renderDrawer(true);
    }
    renderComposer();
    renderList();
    deps.onProject(dir);
  }

  async function addProject(): Promise<void> {
    const dir = await deps.pickFolder(project || undefined);
    if (!dir) return;
    if (!settings?.projects[dir]) settings = await saveProject(api, dir, settings?.projects[dir] ?? {});
    pickProject(dir);
  }

  /** Projects that can become part of this one: those that have no other folders themselves. */
  const joinable = (dir: string) => allProjects().filter((p) => p.dir !== dir && !settings?.projects[p.dir]?.also?.length).map((p) => ({ dir: p.dir, name: projectName(p.dir) }));

  /** Puts a folder into the open form; saving it is the form's own way. */
  function joinFolder(dir: string): void {
    const list = d<HTMLElement>("[data-pj-also]");
    if (!list) return;
    const has = [...list.querySelectorAll<HTMLInputElement>("[data-pj-folder]")].some((el) => el.value === dir);
    const other = allProjects().find((p) => p.dir !== setupOf && settings?.projects[p.dir]?.also?.includes(dir));
    if (dir === setupOf || has) return;
    if (other || settings?.projects[dir]?.also?.length) return showToast(t("space.alsoTaken", { name: projectName(other?.dir ?? dir) }), "error");
    list.insertAdjacentHTML("beforeend", alsoRow(dir));
    list.querySelector("li:last-child input")!.dispatchEvent(new Event("change", { bubbles: true }));
    bodyEl.querySelector(`[data-pj-join] option[value="${CSS.escape(dir)}"]`)?.remove();
    const pick = bodyEl.querySelector<HTMLSelectElement>("[data-pj-join]");
    if (pick) pick.value = "";
  }

  function setUp(dir: string): void {
    setupOf = dir;
    drawnFor = "";
    deps.show();
    showView("project");
  }

  function showOnBoard(id: string): void {
    const x = tasks.get(id);
    if (!x) return;
    ensureCards(x.rootId, true);
    const card = deps.board.findTaskCard(id) ?? deps.board.findTaskCard(x.rootId);
    if (!card) return;
    goTo(x);
    views.show("board");
    deps.board.focusCard(card.id);
  }

  deps.stageHost.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!el) return;
    if (el.matches("[data-close]")) close();
    else if (el.dataset.tab && sel) {
      tabs.set(sel, el.dataset.tab as Tab);
      renderDrawer(true);
      d<HTMLElement>(`[data-head] [data-tab="${el.dataset.tab}"]`)?.focus();
    } else if (el.matches("[data-parallel]")) deps.openSettings();
    else if (el.matches("[data-pj-also-add]")) void deps.pickFolder(setupOf || undefined).then((dir) => { if (dir && view === "project") joinFolder(dir); });
    else if (el.matches("[data-pj-drop]")) {
      const list = el.closest("[data-pj-also]")!;
      el.closest("li")!.remove();
      list.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (el.matches("[data-pj-remove]")) void saveProject(api, setupOf, null).then((s) => {
      settings = s;
      if (project === setupOf) pickProject("");
      else close();
      deps.onChange();
    });
    else if (el.dataset.open) open(el.dataset.open);
    else if (el.dataset.web && sel) void web(el.dataset.web, sel, el.dataset.port);
    else if (el.dataset.act && sel) void act(el.dataset.act, el.dataset.for ?? sel);
    else if (el.dataset.evidence) void openEvidence(el.dataset.task ?? sel ?? "", el.dataset.evidence);
    else if (el.dataset.attached && sel) void api.openOutput(sel, el.dataset.attached);
    else if (el.dataset.file && sel) {
      const f = el.dataset.file;
      if (/^https?:\/\//.test(f)) void window.cursorTerm.openExternal(f);
      else deps.openFile(/^([A-Za-z]:|[\\/])/.test(f) ? f : `${tasks.get(sel)!.cwd}/${f}`);
    } else if (el.dataset.proposal && sel) {
      void api.takeProposal(tasks.get(sel)!.rootId, el.dataset.proposal).then((r) => {
        if ("error" in r) showToast(t("task.act.failed"), "error", { detail: r.error });
        else open(r.id);
      });
    }
  });
  deps.stageHost.addEventListener(
    "toggle",
    (e) => {
      const el = e.target as HTMLDetailsElement;
      if (el.dataset?.key) toggled.set(el.dataset.key, el.open);
      const id = el.dataset?.envLog;
      if (!id || el.open === envLogs.has(id)) return;
      if (!el.open) return void envLogs.delete(id);
      envLogs.set(id, "");
      const mine = ++logAsked;
      void api.serverLog(id).then((text) => {
        // Closed and opened again meanwhile: the later answer is the one to show.
        if (!envLogs.has(id) || mine !== logAsked) return;
        envLogs.set(id, text);
        if (sel === id) renderDrawer();
      });
    },
    true
  );
  sayEl.addEventListener("input", () => {
    if (sel) drafts.set(sel, sayEl.value);
  });
  sayEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      d<HTMLFormElement>("[data-say]").requestSubmit();
    }
  });
  d<HTMLFormElement>("[data-say]").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = sayEl.value.trim();
    const id = sel;
    const extra = (id && sayFiles.get(id)) || [];
    if ((!text && !extra.length) || !id) return;
    void api.instruct(id, text, extra).then((r) => {
      if ("error" in r) {
        showToast(t("task.act.failed"), "error", { detail: errorLine(r.error) });
        return;
      }
      drafts.delete(id);
      sayFiles.delete(id);
      if (sel === id) sayEl.value = "";
      showToast(t("task.input.sent"), "ok");
    });
  });
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !drawerOpen || deps.stageHost.classList.contains("hidden")) return;
    if (!deps.stageHost.contains(document.activeElement)) return;
    close();
  });

  // ── other views of the same tasks (tasks-views.ts) ────────────────────

  const viewAnswers = wireDecisions(deps.viewStage, api, {
    taskOf: (id) => decisions.find((d) => d.id === id)?.taskId,
    onSession: (id) => void act("session", id),
  });
  const views = mountTaskViews({
    bar: deps.viewBar,
    stage: deps.viewStage,
    board: deps.boardStage,
    roots,
    family,
    asTask,
    status: noted,
    who: profileLabel,
    decisions: () => decisions,
    decision: (d) => decisionHtml(d, { showTask: true, draft: viewAnswers.draftOf(d.id) }),
    ais: () =>
      (settings?.profiles ?? [])
        .filter(canRun)
        .map((p) => ({ id: p.id, label: [p.label, p.model].filter(Boolean).join(" · "), use: useText(p), out: signedOut.includes(p.id) })),
    tokens: (ids) => usageView.tokensOf(ids),
    project: () => project,
    projects: allProjects,
    projectName,
    pickProject: (dir) => pickProject(dir),
    addProject: () => void addProject(),
    side: (dir) => side.html(dir),
    sideAction(what, arg) {
      if (what === "decisions" || what === "memory" || what === "usage") showView(what);
      else if (what === "new") {
        deps.show();
        goalEl.focus();
      } else if (what === "settings") setUp(project);
      else if (what === "git") deps.openGit(project);
      else if (what === "terminal" || what === "session") {
        views.show("board");
        deps.openSession(project, what);
      } else if (what === "card") {
        views.show("board");
        deps.showSessionCard(arg);
      } else if (what === "task") open(arg);
      else if (what === "web") void web("open", arg);
      else if (what === "output") {
        const cut = arg.indexOf("|");
        void api.openOutput(arg.slice(0, cut), arg.slice(cut + 1)).then((ok) => { if (!ok) showToast(t("task.out.noOpen"), "error", { detail: arg.slice(cut + 1) }); });
      }
    },
    usage: () => usageView.short(() => views.render()),
    space: mountSpace({ api, roots, family, asTask, who: profileLabel, status: noted, live: liveOf, sessions: deps.sessions, projectName, redraw: () => views.render() }),
    live: liveOf,
    startBy: (x) => waitView(asTask(x), list_())?.how[0]?.id ?? "",
    selected: () => (drawerOpen && view === "task" ? sel : null),
    open: (id) => open(id),
    act: (action, id) => void act(action, id),
    example(goal) {
      goalEl.value = goal;
      growGoal();
      renderComposer();
      goalEl.focus();
      goalEl.setSelectionRange(goal.length, goal.length);
    },
  });
  const side = mountProjectSide({ api, roots, family, settings: () => settings, tokens: (dir) => usageView.tokensOfProject(dir), redraw: () => views.render() });
  // Next to an open drawer the views stay readable instead of running under it.
  const fitViews = (): void => {
    const w = deps.stageHost.classList.contains("open") && !deps.stageHost.classList.contains("hidden") ? deps.stageHost.offsetWidth + 10 : 0;
    deps.viewStage.style.marginRight = deps.viewBar.style.marginRight = `${w}px`;
  };
  new ResizeObserver(fitViews).observe(deps.stageHost);
  new MutationObserver(fitViews).observe(deps.stageHost, { attributes: true, attributeFilter: ["class"] });

  // ── board cards ───────────────────────────────────────────────────────

  const shownStatus = noted;

  function renderCard(taskId: string, el: HTMLElement): void {
    const x = tasks.get(taskId);
    const body = el.querySelector<HTMLElement>(".task-card-body")!;
    if (!x) {
      body.textContent = "";
      return;
    }
    const { text, tone: tn, note } = shownStatus(x);
    el.dataset.tone = tn;
    const isRoot = x.id === x.rootId;
    const kids = isRoot ? children(x.id).filter((k) => !isQaRole(k.role) && k.status !== "cancelled") : [];
    const p = progressOf(asTask(x), kids.map(asTask));
    // Only what counts for the result as it is: a pass for what was there before is none.
    const last = isRoot ? (reviewNow(asTask(x)) ?? undefined) : undefined;
    const old = last && last.verdict && x.qaStale ? qaShort(x) : null;
    const doing = liveOf(x);
    const why = doing || note.split("\n")[0]!;
    const plan = doing ? planLine(live.get(x.id)) : "";
    body.innerHTML = `
      <div class="task-card-top"><span class="tk-pill tk-${tn}">${esc(text)}</span><span class="task-card-who">${esc(`${t(`task.role.${x.role}`)} · ${profileLabel(x)}`)}</span><time>${esc(taskClock(asTask(x)))}</time></div>
      <p class="task-card-why${doing ? " is-live" : ""}">${esc(plain(why))}</p>
      <div class="task-card-foot">
        ${plan ? `<small>${esc(plan)}</small>` : ""}
        ${kids.length ? `<span class="tk-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${p.total}" aria-valuenow="${p.done}"><i style="width:${Math.round((p.done / p.total) * 100)}%"></i></span><small>${p.done}/${p.total}</small>` : ""}
        ${last?.verify && (last.verify.status === "failed" || last.verify.status === "error") ? `<span class="tk-mini tk-bad" title="${esc(last.verify.summary)}">${esc(t("task.qa.verify"))} ✕</span>` : ""}
        ${old ? `<span class="tk-mini tk-${old.tone}">${esc(old.text)}</span>` : last && last.verdict !== "skipped" ? [...last.carried, ...last.kinds].map((k) => { const v = last.carried.includes(k) ? "pass" : (last.results[k]?.verdict ?? (last.verdict ? "unverified" : "running")); return `<span class="tk-mini tk-${verdictTone(v)}" title="${esc(t(`task.verdict.${v}`))}">${esc(t(`task.role.qa-${k}`))} ${v === "pass" ? "✓" : v === "fail" ? "✕" : v === "running" ? "…" : "?"}</span>`; }).join("") : ""}
        ${x.sessions.length ? `<button type="button" class="ghost tk-btn" data-session>${esc(t("task.act.session"))}</button>` : ""}
      </div>`;
    body.querySelector("[data-session]")?.addEventListener("click", (e) => {
      e.stopPropagation();
      void act("session", x.id);
    });
  }

  /** Cards appear when work is created; a card the user hid stays hidden. */
  function ensureCards(rootId: string, force = false): void {
    const root = tasks.get(rootId);
    if (!root || root.archived) return;
    const rootShown = deps.board.findTaskCard(rootId);
    if (!rootShown && !force && known.has(rootId)) return;
    for (const x of family(rootId)) {
      if (!force && known.has(x.id)) continue;
      known.add(x.id);
      deps.board.addTask({ taskId: x.id, title: cardTitle(x), ...(x.id === rootId ? {} : { parentTaskId: rootId }), activate: x.id === rootId && !force });
    }
  }
  const known = new Set<string>();
  const cardTitle = (x: TaskView): string =>
    isQaRole(x.role) ? `${x.id} ${t(`task.role.${x.role}`)}` : `${x.id} ${x.title}`;

  function families(): TaskBoardFamily[] {
    const out: TaskBoardFamily[] = [];
    for (const root of roots()) {
      if (root.archived) continue;
      const cardOf = (id: string) => deps.board.findTaskCard(id)?.id;
      const rootCard = cardOf(root.id);
      if (!rootCard) continue;
      const fam: TaskBoardFamily = { items: [], links: [] };
      for (const x of family(root.id)) {
        const card = cardOf(x.id);
        if (!card) continue;
        const sessionCardIds = [...new Set(x.sessions.map((s) => s.cardId))].filter((id) => deps.board.findCard(id));
        fam.items.push({ cardId: card, sessionCardIds });
        const busy = x.status === "running" || x.status === "checking";
        const deps2 = x.dependsOn.map(cardOf).filter((c): c is string => Boolean(c));
        if (x.id !== root.id && !deps2.length) fam.links.push({ from: rootCard, to: card, active: busy });
        for (const from of deps2) fam.links.push({ from, to: card, active: busy, dep: true });
        for (const s of sessionCardIds) fam.links.push({ from: card, to: s, active: false });
      }
      out.push(fam);
    }
    return out;
  }

  // ── events ────────────────────────────────────────────────────────────

  function apply(p: TasksChange): void {
    accounts = p.accounts;
    decisions = p.decisions;
    if (signedOut.join() !== p.signedOut.join() || missing.join() !== p.missing.join()) {
      signedOut = p.signedOut;
      missing = p.missing;
      renderComposer();
    }
    /** The open task has just been counted to another project: its window goes with it. */
    let left = "";
    for (const r of p.roots) {
      const was = tasks.get(r.id);
      const is = r.tasks.find((x) => x.id === r.id);
      if (project && drawerOpen && view === "task" && was && is && tasks.get(sel ?? "")?.rootId === r.id && projectOf(was) === project && projectOf(is) !== project) left = projectOf(is);
      const before = tasks.get(r.id)?.status;
      for (const id of family(r.id).map((x) => x.id)) if (!r.tasks.some((x) => x.id === id)) tasks.delete(id);
      for (const x of r.tasks) tasks.set(x.id, x);
      ensureCards(r.id);
      for (const x of r.tasks) deps.board.refreshTask(x.id, cardTitle(x));
      const root = tasks.get(r.id);
      // Escape ends a CLI's turn without telling anyone; the card would spin on.
      for (const x of r.tasks) if (x.session === "idle") for (const s of x.sessions) deps.settleSession(s.cardId);
      for (const x of r.tasks) for (const s of x.sessions) if (s.endedAt) deps.endSession(s.cardId);
      if (root?.archived) dropCards(r.id);
      // Idle CLIs hold a lot of memory; a click reopens the conversation.
      else if (root && before && !isFinished(before) && isFinished(root.status)) {
        window.setTimeout(() => {
          const now = tasks.get(r.id);
          if (!now || !isFinished(now.status)) return;
          for (const x of now.status === "cancelled" ? family(r.id) : children(r.id)) {
            for (const s of x.sessions) deps.retireSession(s.cardId);
          }
        }, 5000);
      }
    }
    owners = null;
    usageView.invalidate();
    renderList();
    if (left) {
      if (sel) openIn.set(left, sel);
      close();
      showToast(t("space.movedTo", { name: projectName(left) }), "ok");
      return deps.onChange();
    }
    // A redraw would close the list of AIs under the user's hand.
    if (view === "usage" || view === "memory" || view === "project" || document.activeElement?.matches("[data-handoff], [data-set-project], [data-out-compare]")) return deps.onChange();
    // Nor may it take the field away someone is writing an answer in.
    const writing = document.activeElement?.closest<HTMLElement>("[data-dec-say]") ? document.activeElement.closest<HTMLElement>("[data-decision]")?.dataset.decision : undefined;
    renderDrawer();
    if (writing) {
      const field = bodyEl.querySelector<HTMLInputElement>(`[data-decision="${CSS.escape(writing)}"] [data-dec-say] input`);
      field?.focus();
      field?.setSelectionRange(field.value.length, field.value.length);
    }
    deps.onChange();
  }

  /** Whether another task of the list begins the same way, so that a cut title does not tell them apart. */
  const likeAnother = (root: TaskView): boolean => {
    const head = root.title.slice(0, 18);
    return head.length === 18 && roots().some((r) => r !== root && !r.archived && r.title.startsWith(head));
  };

  function open(taskId: string): void {
    if (!tasks.has(taskId)) return;
    if (sel && sayEl.value) drafts.set(sel, sayEl.value);
    if (sel !== taskId) envLogs.clear();
    sel = taskId;
    view = "task";
    drawerOpen = true;
    deps.onOpenDrawer();
    renderDrawer(true);
    renderList();
    // Others change files too: is the verdict still about what is there?
    const root = tasks.get(tasks.get(taskId)!.rootId);
    if (root?.status === "done" && root.qa.length && !root.qaStale) void api.act("check", root.id);
  }
  function close(): void {
    drawerOpen = false;
    envLogs.clear();
    sel = null;
    deps.stageHost.classList.remove("open");
    renderList();
  }

  // Working times tick without any request to an AI or the main process.
  window.setInterval(() => {
    if (document.hidden) return;
    for (const x of tasks.values()) {
      if (x.workingSince) deps.board.refreshTask(x.id, cardTitle(x));
    }
  }, 10_000);

  api.onChanged(apply);
  // Steps of AIs come often: one look a second is as fast as anybody reads.
  const stirred = new Set<string>();
  let stirring = 0;
  api.onLive((p) => {
    if (p.live) live.set(p.id, p.live);
    else live.delete(p.id);
    stirred.add(p.id);
    stirring ||= window.setTimeout(() => {
      stirring = 0;
      for (const id of stirred) {
        const x = tasks.get(id);
        if (x) deps.board.refreshTask(id, cardTitle(x));
      }
      const x = sel && drawerOpen && view === "task" ? tasks.get(sel) : undefined;
      if (x && family(x.rootId).some((k) => stirred.has(k.id))) {
        const tab = tabOf(x);
        if (tab !== "info" ? stirred.has(x.id) || tab === "changes" : live.get(x.id)?.plan && stirred.has(x.id)) progress.load(x.id, tab);
        else if (tab === "info" && !held()) renderDrawer();
      }
      stirred.clear();
      renderList();
    }, 1000);
  });
  api.onFocus((id) => {
    deps.show();
    open(id);
  });
  renderComposer();
  renderList();
  const ready = api.state().then((s) => {
    settings = s.settings;
    agents = s.agents;
    signedOut = s.signedOut;
    missing = s.missing;
    hosts = s.hosts;
    accounts = s.accounts;
    decisions = s.decisions;
    live.clear();
    for (const [id, l] of Object.entries(s.live)) live.set(id, l);
    if (project && !projectsOf(s.tasks.filter((x) => x.role === "lead") as Task[], ownProjects(s.settings.projects)).some((p) => p.dir === project)) project = "";
    for (const x of s.tasks) {
      tasks.set(x.id, x);
      known.add(x.id);
    }
    owners = null;
    if (!goalEl.value && !files.length) {
      goalEl.value = goals.get(project)?.text ?? "";
      growGoal();
    }
    renderComposer();
    views.projectChanged();
    if (!arrived) {
      arrived = true;
      const before = lastIn(project);
      if (before && !sel) open(before);
    }
    renderList();
    for (const x of tasks.values()) deps.board.refreshTask(x.id, cardTitle(x));
    deps.onChange();
  });

  /** Session card → project, worked out again after every change. */
  let owners: { cards: Map<string, string>; entries: Map<string, string>; dirs: Array<[string, string]> } | null = null;
  function ownersNow(): NonNullable<typeof owners> {
    if (owners) return owners;
    const cards = new Map<string, string>();
    const entries = new Map<string, string>();
    const dirs: Array<[string, string]> = allProjects().flatMap((p) => [p.dir, ...(settings?.projects[p.dir]?.also ?? [])].map((d): [string, string] => [d, p.dir]));
    for (const x of tasks.values()) {
      const root = tasks.get(x.rootId) ?? x;
      const dir = projectOf(root);
      for (const s of x.sessions) {
        cards.set(s.cardId, dir);
        entries.set(s.cardId, root.origin?.entryId ?? "");
      }
      if (x.worktree) dirs.push([x.worktree.path, dir]);
      // Joined to a project from another folder, which no other project has.
      else if (x.id === x.rootId && x.project && !x.projectSet) dirs.push([x.projectDir, dir]);
    }
    // The deepest folder wins: a project may lie inside another one.
    owners = { cards, entries, dirs: dirs.sort((a, b) => b[0].length - a[0].length) };
    return owners;
  }

  return {
    setActive(on) {
      active = on;
      views.setActive(on);
      if (!active) return;
      renderComposer();
      void api.state().then((s) => {
        agents = s.agents;
        signedOut = s.signedOut;
        missing = s.missing;
        hosts = s.hosts;
        settings = s.settings;
        accounts = s.accounts;
        owners = null;
        renderComposer();
        views.render();
      });
    },
    open,
    close,
    compose(seed) {
      deps.show();
      goalEl.value = seed.goal;
      origin = seed.origin;
      if (seed.cwd) {
        // A task for another project than the one on screen goes there.
        if (project && seed.cwd !== project && allProjects().some((p) => p.dir === seed.cwd)) pickProject(seed.cwd);
        setFolder(seed.cwd);
      }
      if (seed.files) files = seed.files;
      renderComposer();
      growGoal();
      goalEl.focus();
      const blank = seed.goal.indexOf("___");
      goalEl.setSelectionRange(Math.max(blank, 0), blank < 0 ? 0 : blank + 3);
      goalEl.scrollTop = 0;
    },
    renderCard,
    families,
    shouldRestoreSession(cardId) {
      const x = [...tasks.values()].find((k) => k.sessions.some((s) => s.cardId === cardId));
      // Not a task's session, or the lead of unfinished work: as before.
      if (!x) return !cardId.startsWith("task-");
      // A session that was handed over never comes back by itself.
      const s = x.sessions.at(-1);
      return x.role === "lead" && !isFinished(x.status) && s?.cardId === cardId && !s.endedAt && !x.hold;
    },
    linkedTo(entryId) {
      const x = roots().find((r) => r.origin?.entryId === entryId && r.status !== "cancelled");
      return x ? { id: x.id, status: statusText(asTask(x)), dir: projectOf(x) } : null;
    },
    projects: () => ({
      rows: () => allProjects().map((p) => {
        const at = p.roots.map((r) => stageOf(asTask(r as TaskView), family(r.id).map(asTask)));
        return { id: p.dir, name: projectName(p.dir), path: p.dir, need: at.filter((k) => k === "need").length, live: at.filter((k) => k === "working" || k === "checking").length };
      }),
      current: () => project,
      pick: (dir) => pickProject(dir),
      add: () => void addProject(),
      settings: setUp,
    }),
    projectOfCard(cardId, taskId) {
      const x = taskId ? tasks.get(taskId) : undefined;
      return x ? projectOf(tasks.get(x.rootId) ?? x) : (ownersNow().cards.get(cardId) ?? null);
    },
    entryOfCard(cardId, taskId) {
      const x = taskId ? tasks.get(taskId) : undefined;
      return x ? ((tasks.get(x.rootId) ?? x).origin?.entryId ?? "") : (ownersNow().entries.get(cardId) ?? null);
    },
    linkedDirs: () => roots().flatMap((x) => (x.origin?.entryId ? [{ entry: x.origin.entryId, dir: projectOf(x) }] : [])),
    projectOfPath: (dir) => ownersNow().dirs.find(([p]) => dir === p || dir.startsWith(`${p}/`) || dir.startsWith(`${p}\\`))?.[1] ?? null,
    settings: () => settings,
    relabel() {
      renderComposer();
      renderList();
      renderDrawer();
      views.relabel();
      for (const x of tasks.values()) deps.board.refreshTask(x.id, cardTitle(x));
    },
    ready,
    tidyBoard(cards) {
      for (const c of cards) {
        const x = tasks.get(c.taskId);
        const root = x && tasks.get(x.rootId);
        if (!root || root.archived) deps.board.removeCard(c.id);
        else deps.board.refreshTask(x.id, cardTitle(x));
      }
      deps.onChange();
    },
  };
}
