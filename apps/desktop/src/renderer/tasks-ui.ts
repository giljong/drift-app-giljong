/**
 * Personal AI workspace UI: the task list with its composer (left panel), task
 * cards on the board, and the detail drawer. All state comes from the main
 * process (electron/tasks); this file only draws it and passes on user actions.
 */
import type { Workspace, Surface, Launch } from "./workspace.js";
import { portableSettings } from "./workspace.js";
import { localServer } from "../shared/preview.js";
import { currentLive, currentSteps, lastInstruction, queueHtml, receiptText, stepsHtml, stepTimes, type Receipt } from "./follow-up-ui.js";
import { reviewPending, shownState } from "./tasks-format.js";
import { canRetry, NO_REPLY, NOT_SAVED, Outbox, readOutbox, stampOf, type Unsent, writeOutbox } from "./outbox.js";
import { bindSend, fieldRoom, growField, sends as sendsKey, sendTiming, SendRequests, submitStart } from "./send-request.js";
import { askFsText } from "./files-tree.js";
import "./tasks.css";
import type { RequestStamp } from "../shared/request-ledger.js";
import type { RequestsView, ResourceView, TaskAction, TasksChange, TasksState, TaskView } from "../../electron/tasks/service";
import { asAsked, type Decision } from "../shared/decisions.js";
import { WORK_KINDS, type WorkKind } from "../shared/work-kind.js";
import { AUTO_PROFILE,
  FIRST_WORDS,
  fixableOf,
  roundDefects,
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
  type InstructionOptions,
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
  gitStanding,
} from "../shared/task-core.js";
import { crewOf, reviewNow, roundState, runsOf, pressedFor, standingOf, tookOver } from "../shared/task-standing.js";
import type { TaskBoardFamily } from "./board-pane.js";
import { attachDrawerResize } from "./drawer-resize.js";
import { askFsConfirm } from "./files-tree.js";
import { getLocale, t } from "./i18n.js";
import { conditionHtml } from "./review-evidence.js";
import { retryConditions } from "../shared/review-evidence.js";
import { icons } from "./icons.js";
import { renderMarkdown } from "./markdown.js";
import { beforeReview, teamStage, agentName, clockTime, dayTime, decisionLine, elapsed, checksSaid, errorLine, verifyFailed, esc, foundText, foundTitle, kindVerdictOf, plain, checkingNow, qaShort, reasonText, reviewOf, reviewTiles, sessionText, shortPath, statusOf, statusText, statusTone, roundStateText, standingText, taskClock, timeRows, verdictOf, verdictTone, versionLines } from "./tasks-format.js";
import { ago, eventText, gitOpen, gitSummary } from "./tasks-format.js";
import { capGit, GIT_LEVELS, looserGit, type GitLevel } from "../shared/git-policy.js";
import { decisionHtml, wireDecisions } from "./tasks-decisions.js";
import { mountMemoryView } from "./tasks-memory.js";
import { outputsHtml, wireOutputs } from "./tasks-outputs.js";
import { openShareSheet } from "./tasks-share.js";
import { errorText as issueError, mountIssues, originHtml } from "./issues-pane.js";
import { openIssueSheet } from "./issues-send.js";
import { mountUsageView } from "./tasks-usage.js";
import { mountTaskViews } from "./tasks-views.js";
import { mountProjectSide, type SessionRow } from "./tasks-home.js";
import { mountProgress } from "./tasks-progress.js";
import { familyLive, liveLine, planLine, taskName, waitLine, waitView } from "./tasks-flow.js";
import { envFacts, envHtml, placeLabel, projectEnvProblems } from "./tasks-env.js";
import { mountSpace } from "./tasks-space.js";
import { tellApart, alsoRow, folderName, joinOptions, moved, projectSettingsHtml, readProjectForm, saveProject, type ProjectSource } from "./tasks-projects.js";
import { projectsOf, START_HOW, waitOf, type StartHow } from "../shared/task-waits.js";
import { stageOf } from "../shared/task-views.js";
import type { Live } from "../shared/activity.js";
import { movesOf, type MoveGroup } from "../shared/collab.js";
import { modePolicy, TASK_MODES, type TaskMode } from "../shared/task-mode.js";
import { nextAllowed, permitted } from "../shared/project-access.js";
import { aiPicker, profileName } from "./ai-choice.js";
import { loadModels, modelsOf } from "./ai-models.js";
import { mountChat } from "./tasks-chat-view.js";
import { collabHtml, drawLinks, movesHtml, type CollabDeps } from "./tasks-collab.js";
import { askMode, keepForMode, settingsHtml, settingsSummary, type ChatSettings } from "./tasks-composer.js";
import { askMenu, sidebarHtml, type Chat, type SidebarInput, type MenuItem } from "./tasks-sidebar.js";
import { showToast } from "./toast.js";

const FOLDER_KEY = "drift.tasks.folder";
const WIDTH_KEY = "drift.tasks.drawerWidth";
const PROJECT_KEY = "drift.tasks.project";
/** Per project: the task that was open and the request being written. */
const ORDER_KEY = "drift.projects.order";
const PLACE_KEY = "drift.tasks.places";
const OUTBOX_KEY = "drift.tasks.outbox";
/** Per project: how the last new chat was done. Whether a chat fills the place of the work. */
const MODE_KEY = "drift.tasks.mode";
const WIDE_KEY = "drift.tasks.wide";
/** Projects folded up in the list, and whether archived chats show there. */
const FOLD_KEY = "drift.tasks.folded";
const TABS = ["chat", "team", "changes", "qa", "info"] as const;
type Tab = (typeof TABS)[number];

/** `cwd` "-": a new folder for this task. */
export type TaskSeed = { goal: string; cwd?: string; origin?: TaskOrigin; files?: Array<{ name: string; path: string }> };

export type TasksUi = {
  workspace: (bridge: Workspace | null) => Surface;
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
  /** The other computer is back: what it says now counts, and what waited for it goes out. */
  reload: () => Promise<void>;
  /** After the board is restored: drop cards of archived or unknown tasks. */
  tidyBoard: (cards: Array<{ id: string; taskId: string }>) => void;
};

export type TasksUiDeps = {
  /** The tasks of another computer (hosts-ui.ts): asked for over there, kept apart here, and without what needs this one. */
  remote?: { api: import("../../electron/preload").TasksBridge; store: Pick<Storage, "getItem" | "setItem">; bring: (files: Array<{ name: string; path: string }>) => Promise<Array<{ name: string; path: string }>>; /** Brings what a task made to this computer. */ receive: (taskId: string) => void };
  listHost: HTMLElement;
  stageHost: HTMLElement;
  viewBar: HTMLElement;
  viewStage: HTMLElement;
  boardStage: HTMLElement;
  onBadge: (needsUser: number) => void;
  show: () => void;
  /** `policy`: the setting to start at. */
  openSettings: (policy?: string) => void;
  /** Connections to other services. */
  openIssueSettings: () => void;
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
  let bridge: Workspace | null = null;
  let preparing = false;
  const api = deps.remote?.api ?? window.cursorTerm.tasks;
  const localStorage = deps.remote?.store ?? globalThis.localStorage;
  /** On this computer only: its board and its Git window. */
  const only = <T,>(items: T[]): T[] => (deps.remote ? items.filter((i) => !["board", "git"].includes(String((i as { id?: string }).id))) : items);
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
  let services: TasksState["services"] = {};
  let signedOut: string[] = [];
  let decisions: Decision[] = [];
  let sel: string | null = null;
  let view: "task" | "new" | "starting" | "usage" | "decisions" | "memory" | "project" | "issue" = "task";
  /** The chat fills the middle. Otherwise it stands beside the board or the views. */
  let wide = true;
  let mode: TaskMode | null = null;
  /** The mode the user picked, while a setting that does not go with it has turned it into another one. */
  let picked: TaskMode | null = null;
  const modes = new Map<string, TaskMode>();
  const folded = new Set<string>();
  const unfolded = new Set<string>();
  let find = "";
  let movesOnly: MoveGroup | "" = "";
  const live = new Map<string, Live>();
  const tabs = new Map<string, Tab>();
  /** Folder of the project the user is in; "" = all. */
  let project = "";
  /** What was open in each project. */
  const openIn = new Map<string, string | null>();
  /** What was being written for a new task in each project. */
  const goals = new Map<string, { text: string; criteria?: string; files: Array<{ name: string; path: string }>; origin?: TaskOrigin }>();
  /** Folder chosen by hand while a project is selected. */
  let other: string | null = null;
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
    const kept = JSON.parse(localStorage.getItem(PLACE_KEY) ?? "{}") as { open?: Record<string, string>; criteria?: Record<string, string>; goals?: Record<string, string>; says?: Record<string, string> };
    wide = localStorage.getItem(WIDE_KEY) !== "0";
    for (const [dir, m] of Object.entries(JSON.parse(localStorage.getItem(MODE_KEY) ?? "{}") as Record<string, TaskMode>)) if (TASK_MODES.includes(m)) modes.set(dir, m);
    const fold = JSON.parse(localStorage.getItem(FOLD_KEY) ?? "{}") as { dirs?: string[]; archived?: boolean };
    for (const dir of fold.dirs ?? []) if (typeof dir === "string") folded.add(dir);
    showArchived = fold.archived === true;
    for (const [dir, id] of Object.entries(kept.open ?? {})) if (typeof id === "string") openIn.set(dir, id);
    for (const [dir, text] of Object.entries(kept.goals ?? {})) if (typeof text === "string") goals.set(dir, { text, criteria: typeof kept.criteria?.[dir] === "string" ? kept.criteria[dir] : "", files: [] });
    for (const [id, text] of Object.entries(kept.says ?? {})) if (typeof text === "string") drafts.set(id, text);
  } catch {
    /* no storage */
  }

  const roots = (): TaskView[] =>
    [...tasks.values()].filter((x) => x.role === "lead").sort((a, b) => b.createdAt - a.createdAt);
  const family = (rootId: string): TaskView[] =>
    [...tasks.values()].filter((x) => x.rootId === rootId).sort((a, b) => a.createdAt - b.createdAt);
  const children = (rootId: string): TaskView[] => family(rootId).filter((x) => x.id !== rootId);
  const asTask = (x: TaskView): Task => asAsked(x as Task, decisions);
  const decisionsFor = (taskId: string): Decision[] => decisions.filter((d) => d.taskId === taskId);
  const familyNeedsUser = (root: TaskView): boolean => !root.archived && family(root.id).some((x) => needsUser(x) && !(x.id !== root.id && isFinished(root.status)));
  const labelOf = (w: { profileId: string; agent: Task["agent"] }): string =>
    settings?.profiles.find((p) => p.id === w.profileId)?.label ?? agentName(w.agent);
  const profileLabel = (x: TaskView): string => labelOf(x);
  const list_ = (): Task[] => [...tasks.values()] as Task[];
  const allProjects = () => projectsOf(roots() as Task[], ownProjects(settings?.projects ?? {}));
  const plainName = (dir: string): string => settings?.projects[dir]?.name || folderName(dir);
  /** Two folders called the same are told apart by the folder they lie in. */
  let twins: ReadonlyMap<string, string> | null = null;
  const projectName = (dir: string): string => (twins ??= tellApart(allProjects().map((p) => ({ dir: p.dir, name: plainName(p.dir) })))).get(dir) ?? plainName(dir);
  /** Status with the task that is in the way named, where one is. */
  const noted = (x: TaskView) => {
    const s = statusOf(asTask(x), tasks.get(x.rootId));
    const w = waitOf(asTask(x), list_());
    if (w) return { ...s, note: waitLine(w) };
    // "In progress" alone does not say why it is not done yet.
    const st = x.id === x.rootId && ["running", "delegated", "checking"].includes(x.status) ? standOf(x) : null;
    return st ? { ...s, note: st.line } : s;
  };
  const freshLive = (id: string): Live | undefined => {
    const x = tasks.get(id);
    return x && currentLive(x as Task, tasks.get(x.rootId) as Task | undefined, live.get(id));
  };
  const liveOf = (x: TaskView): string => liveLine(x as Task, freshLive(x.id));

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
    const others = (settings?.profiles ?? []).filter((p) => permitted(settings!, projectOf(root ?? x), p) && p.id !== x.profileId && canRun(p) && (!x.sessions.length || canTakeOver(p, x)) && !signedOut.includes(p.id));
    if (closed || !others.length) return "";
    return `<select class="tk-btn tk-handoff${primary ? " primary" : ""}" data-handoff="${esc(x.id)}" aria-label="${esc(t("task.act.handoff"))}">
      <option value="">${esc(t("task.act.handoff"))}</option>
      ${others.map((p) => `<option value="${esc(p.id)}">${esc([profileName(settings!, p), p.model, useText(p)].filter(Boolean).join(" · "))}</option>`).join("")}</select>`;
  }

  // ── list + composer ───────────────────────────────────────────────────

  deps.listHost.innerHTML = `
    <div class="ch-top"><button type="button" class="primary" data-new-chat></button><button type="button" class="ghost" data-overview></button></div>
    <label class="tv-search ch-find">${icons.search(13)}<input type="search" data-find spellcheck="false" /></label>
    <button type="button" class="tk-inbox hidden" data-decisions></button>
    <div class="ch-bar"><h3 data-projects-title></h3><button type="button" class="icon ghost" data-project-add></button></div>
    <div class="tk-list ch-tree" data-list role="navigation"></div>
    <div class="ch-tools"><button type="button" class="ghost" data-archived></button></div>
    <div class="tk-foot">
      <button type="button" class="ghost" data-memory></button>
      <button type="button" class="ghost" data-usage></button>
      <button type="button" class="ghost" data-team></button>
    </div>`;
  const l = <T extends HTMLElement>(s: string): T => deps.listHost.querySelector<T>(s)!;
  /** The page of a new chat: it stands in the middle while it is written, and keeps what was written otherwise. */
  const composerEl = document.createElement("div");
  composerEl.className = "nw";
  composerEl.innerHTML = `
    <h2 data-nw-title></h2>
    <div class="nw-unsent" data-unsent-new></div>
    <form class="tk-new" data-new>
      <div class="tk-new-origin hidden" data-origin></div>
      <textarea rows="4" data-goal spellcheck="false"></textarea>
      <div class="tk-files-in hidden" data-files></div>
      <div class="tk-new-row">
        <button type="button" class="tk-chip tk-chip-icon" data-attach>${icons.attach(13)}</button>
        <label class="tk-chip tk-chip-select">${icons.bot(14)}<span data-lead-name aria-hidden="true"></span>${icons.chevronDown(12)}<select data-lead></select></label><span class="ai-pick" data-lead-more></span>
        <button type="button" class="tk-chip" data-how aria-haspopup="menu"></button>
        <button type="submit" class="primary tk-start" data-start aria-live="polite"></button>
      </div>
    </form>
    <div class="nw-under">
      <button type="button" class="tk-chip" data-folder></button>
      <div data-run-at class="hidden"></div>
      <button type="button" class="tk-chip" data-settings aria-expanded="false"></button>
    </div>
    <section class="nw-set hidden" data-options>
      <div class="nw-set-head"><p class="tk-hint" data-set-scope></p><button type="button" class="tk-link hidden" data-set-reset></button><button type="button" class="tk-link" data-set-defaults></button></div>
      <label class="nw-group"><h3 data-criteria-label></h3><textarea rows="2" data-criteria spellcheck="false"></textarea></label>
      <div data-options-body></div>
      <p class="tk-hint" data-plan></p>
    </section>`;
  const q = <T extends HTMLElement>(s: string): T => composerEl.querySelector<T>(s)!;
  const goalEl = q<HTMLTextAreaElement>("[data-goal]");
  const criteriaEl = q<HTMLTextAreaElement>("[data-criteria]");
  function restoreCriteria(value = ""): void {
    criteriaEl.value = value;
  }
  const leadEl = q<HTMLSelectElement>("[data-lead]");
  const picker = aiPicker(leadEl, q("[data-lead-more]"), () => renderComposer());
  const startEl = q<HTMLButtonElement>("[data-start]");

  const modeNow = (): TaskMode => mode ?? modes.get(project) ?? "chat";

  /** The project whose settings this chat starts from, also when it was only chosen as its folder. */
  const ownDefaults = (): string => { const dir = cwdNow(); return dir && allProjects().some((p) => p.dir === dir) ? dir : project; };

  let lastTarget = "";
  const target = () => !deps.remote && !origin && bridge ? bridge.destination(cwdNow()) : "";
  function renderDestination(): void {
    const el = q("[data-run-at]");
    const options = bridge?.options() ?? [];
    const show = !deps.remote && !origin && options.length > 0;
    el.classList.toggle("hidden", !show);
    const id = target();
    if (id !== lastTarget) { picker.reset(); lastTarget = id; }
    if (!show) { delete el.dataset.key; el.innerHTML = ""; return; }
    const h = options.find((x) => x.id === id);
    const opt = (key: string, label: string, disabled = false) => `<option value="${esc(key)}"${id === key ? " selected" : ""}${disabled ? " disabled" : ""}>${esc(label)}</option>`;
    const html = `<label class="tk-chip tk-chip-select">${icons.terminal(16)}<small>${esc(t("hosts.where"))}</small><span>${esc(h?.name ?? t("hosts.here"))}</span>${icons.chevronDown(14)}
      <select data-target aria-label="${esc(t("hosts.scope"))}">${opt("", t("hosts.here"))}${options.map((x) => opt(x.id, x.name + " · " + t("hosts.is." + x.is), x.is !== "on" || x.level !== "all")).join("")}</select></label>
      ${cwdNow() && (id || bridge!.destination("")) ? `<div class="ho-default"><label><input type="checkbox" data-default ${bridge!.destination("") === id ? "checked" : ""} /> ${esc(t("hosts.default"))}</label></div>` : ""}
      ${h && cwdNow() ? `<p class="tk-hint">${esc(t("hosts.copyProject", { name: h.name }))}</p>
      <div class="ho-default"><label><input type="checkbox" data-share-memory ${bridge!.enabled(id, cwdNow(), "memory") ? "checked" : ""} /> ${esc(t("hosts.shareNotes"))}</label>
      ${bridge!.trusted(id, cwdNow()) ? `<label><input type="checkbox" data-trusted checked /> ${esc(t("hosts.remember"))}</label>` : ""}
      <label><input type="checkbox" data-auto-result ${bridge!.enabled(id, cwdNow(), "result") ? "checked" : ""} /> ${esc(t("hosts.autoResult"))}</label></div>` : ""}`;
    const key = JSON.stringify([cwdNow(), id, html]);
    if (el.dataset.key !== key) { el.dataset.key = key; el.innerHTML = html; }
  }

  function renderComposer(): void {
    renderDestination();
    const how = modeNow();
    q("[data-nw-title]").textContent = t("task.chat.ask");
    const work = q("[data-how]");
    work.innerHTML = `${icons.users(14)}<span>${esc(t(`task.mode.${how}`))}</span>${icons.chevronDown(12)}`;
    work.setAttribute("aria-label", `${t("task.mode")}: ${t(`task.mode.${how}`)}`);
    goalEl.placeholder = t("task.new.placeholder");
    q("[data-criteria-label]").textContent = t("task.sec.done");
    criteriaEl.placeholder = t("task.new.criteriaHint");
    criteriaEl.setAttribute("aria-label", t("task.sec.done"));
    goalEl.setAttribute("aria-label", t("task.new.placeholder"));
    const cwd = cwdNow();
    const f = q<HTMLButtonElement>("[data-folder]");
    f.innerHTML = `${icons.folder(16)}<small>${esc(t("task.new.project"))}</small><span>${esc(cwd ? (allProjects().some((p) => p.dir === cwd) ? projectName(cwd) : shortPath(cwd)) : t("task.new.autoFolder"))}</span>${cwd ? `<i data-no-folder title="${esc(t("task.new.noFolderUse"))}">${icons.close(12)}</i>` : ""}${icons.chevronRight(14)}`;
    f.title = cwd || t("task.new.autoFolderHint");
    const clip = q<HTMLButtonElement>("[data-attach]");
    clip.title = t("task.new.attach");
    clip.setAttribute("aria-label", t("task.new.attach"));
    const list = q("[data-files]");
    list.classList.toggle("hidden", !files.length);
    list.innerHTML = files.map((x, i) => `<span class="tk-file" title="${esc(x.path)}">${icons.file(11)}<span>${esc(x.name)}</span><button type="button" class="icon ghost" data-drop-file="${i}" aria-label="${esc(t("task.new.detach", { name: x.name }))}">${icons.close(10)}</button></span>`).join("");
    l("[data-memory]").textContent = t("task.mem.title");
    l("[data-usage]").textContent = t("task.usage");
    l("[data-team]").textContent = t("task.settings");
    l("[data-new-chat]").innerHTML = `${icons.plus(15)}<span>${esc(t("task.chat.new"))}</span>`;
    l("[data-overview]").innerHTML = `${icons.list(15)}<span>${esc(t("task.chat.overview"))}</span>`;
    l("[data-projects-title]").textContent = t("projects.title");
    l("[data-project-add]").innerHTML = icons.plus(14);
    l("[data-project-add]").title = t("project.add");
    l("[data-project-add]").setAttribute("aria-label", t("project.add"));
    l<HTMLInputElement>("[data-find]").placeholder = t("task.chat.find");
    l<HTMLInputElement>("[data-find]").setAttribute("aria-label", t("task.chat.find"));
    startEl.textContent = t("task.new.start");
    startEl.disabled = !goalEl.value.trim();
    renderUnsentNew();
    startEl.title = t("task.chat.keys");
    leadEl.title = t("task.new.lead");
    leadEl.setAttribute("aria-label", t("task.new.lead"));
    const o = q("[data-origin]");
    o.classList.toggle("hidden", !origin);
    if (origin) {
      o.innerHTML = `${icons.inbox(12)}<span>${esc(origin.kind === "ext" ? `${t("ext.title")}: ${origin.title}` : t("task.new.fromTeam", { title: origin.title }))}</span><button type="button" class="icon ghost" data-drop-origin title="${esc(t("task.new.dropTeam"))}" aria-label="${esc(t("task.new.dropTeam"))}">${icons.close(11)}</button>`;
    }
    if (!settings) return;
    const remote = target() ? bridge?.runtime(target()) : undefined;
    const baseSettings = remote?.settings;
    const effective = baseSettings ? settingsFor({ ...baseSettings, projects: { [cwd]: portableSettings(settings.projects[cwd] ?? {}, baseSettings) } }, cwd) : settingsFor(settings, cwd);
    const usable = remote?.canRun ?? canRun;
    const out = remote?.signedOut ?? signedOut;
    const available = remote?.services ?? services;
    const base = effective.roles.lead ?? effective.defaultProfileId;
    picker.render({ settings: effective, base, auto: { value: AUTO_PROFILE, name: t("task.set.autoPick") }, use: remote?.useText ?? useText, models: modelsOf,
      can: (p) => usable(p) && permitted(effective, cwd, p), out: (p) => out.includes(p.id) });
    const p = modePolicy(how, effective!.policy);
    const ko = getLocale() === "ko";
    const selected = effective.profiles.find(x => x.id === leadEl.value);
    const strategy = policy.handoff ?? p.handoff;
    // Another account of the same service may take over also where work is not handed to another AI.
    const next = policy.handoff !== "ask" && selected && nextAllowed(effective, cwd, selected, remote?.accounts ?? accounts, Date.now(),
      x => usable(x) && !out.includes(x.id) && (!x.connection || (available[x.connection]?.state === "ready" && !available[x.connection]?.overLimit)), new Set(), true, strategy);
    const fallback = strategy === "auto" && !selected ? (ko ? "배정 후 허용 목록 확인" : "Check allowed alternatives after assignment")
      : (ko ? "넘겨받을 수 있는 AI가 없어 초기화까지 기다립니다" : "no other AI may take over, so it waits for the reset");
    const hint = next ? [`${ko ? "이어서 작업할 계정이나 AI: " : "goes on with "}${profileName(effective, next.profile)}`, useText(next.profile)].filter(Boolean).join(" · ") : fallback;
    q("[data-plan]").textContent = strategy !== "auto" && !next ? "" : (ko ? "한도 도달 시 " : "At limit, ") + hint;
    const wt = worktree ?? settings.projects[cwd]?.worktree ?? false;
    const chosen: ChatSettings = { mode: how, base: p, own: policy, kind, worktree: wt, worktreeBase: settings.projects[cwd]?.worktree ?? false, criteria: criteriaEl.value.split("\n").filter((x) => x.trim()).length };
    q("[data-settings]").innerHTML = `${icons.sliders(16)}<small>${esc(t("task.new.options"))}</small><span>${esc(settingsSummary(chosen))}</span>${icons.chevronRight(14)}`;
    q("[data-options-body]").innerHTML = settingsHtml(chosen);
    q("[data-set-scope]").textContent = t("task.new.scope");
    q("[data-set-reset]").textContent = t("task.new.reset");
    q("[data-set-reset]").classList.toggle("hidden", !Object.keys(policy).length && !kind && worktree === null);
    q("[data-set-defaults]").textContent = t(ownDefaults() ? "task.new.projectDefaults" : "task.new.defaults");
  }

  const growGoal = (): void => {
    growField(goalEl, fieldRoom(deps.stageHost, 0.45, 140, 420));
  };
  goalEl.addEventListener("input", () => {
    growGoal();
    startEl.disabled = !goalEl.value.trim();
  });
  goalEl.addEventListener("keydown", (e) => {
    if (sendsKey(e)) {
      e.preventDefault();
      if (!e.repeat) start(e.timeStamp);
    }
  });
  composerEl.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    const name = el.dataset.opt as keyof TaskPolicy | undefined;
    if (el.matches("[data-target]")) {
      bridge?.prefer(cwdNow(), el.value);
      renderComposer();
      return;
    }
    if (el.matches("[data-default]")) {
      bridge?.prefer(cwdNow(), target());
      bridge?.prefer("", (el as HTMLInputElement).checked ? target() : "");
      renderComposer();
      return;
    }
    if (el.matches("[data-share-memory],[data-auto-result]")) {
      bridge?.enable(target(), cwdNow(), el.matches("[data-share-memory]") ? "memory" : "result", (el as HTMLInputElement).checked);
      return;
    }
    if (el.matches("[data-trusted]")) {
      bridge?.revoke(target(), cwdNow());
      renderComposer();
      return;
    }
    if (el === leadEl) { renderComposer(); return; }
    if (name) {
      policy = { ...policy, [name]: el.value };
      // "Careful" means that every change is reviewed, "quick" that one AI does it: otherwise it is ordinary teamwork.
      if ((name === "qa" && modeNow() === "careful" && el.value !== "always") || (modeNow() === "quick" && ((name === "delegation" && el.value !== "off") || (name === "qa" && el.value !== "risk")))) { picked = modeNow(); mode = "team"; }
    }
    else if (el.matches("[data-opt-fix]")) policy = { ...policy, autoFix: (el as HTMLInputElement).checked };
    else if (el.matches("[data-opt-confirm]")) policy = { ...policy, confirmResult: (el as HTMLInputElement).checked };
    else if (el.matches("[data-opt-kind]")) kind = el.value as WorkKind | "";
    else if (el.matches("[data-opt-wt]")) worktree = (el as HTMLInputElement).checked;
    else return;
    // The line that sums them up says what applies now.
    const id = el.dataset.opt ? `[data-opt="${el.dataset.opt}"]` : `[${[...el.attributes].find((a) => a.name.startsWith("data-opt-"))?.name}]`;
    renderComposer();
    q(id)?.focus();
  });
  criteriaEl.addEventListener("input", renderComposer);
  const newForm = q<HTMLFormElement>("[data-new]");
  const newStart = submitStart(newForm);
  newForm.addEventListener("submit", (e) => {
    e.preventDefault();
    start(newStart(e));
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
    const dropped = [...e.dataTransfer.files].map((f) => ({ name: f.name, path: window.cursorTerm.getPathForFile(f) }));
    if (deps.remote) void deps.remote.bring(dropped).then(addFiles);
    else addFiles(dropped);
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
    const row = (attr: string, name: string, small: string, on: boolean): string => `<div class="pj-row"><button type="button" data-pj ${attr} aria-current="${on}"><span><b>${esc(name)}</b>${small ? `<small>${esc(small)}</small>` : ""}</span>${on ? icons.check(13) : ""}</button></div>`;
    pop.innerHTML = `<div data-pj-list>${list.map((p) => row(`data-place="${esc(p.dir)}"`, projectName(p.dir), shortPath(p.dir, 3), p.dir === now)).join("")}</div>
      ${row("data-place-other", t("space.pick.other"), "", false)}${row("data-place-none", t("space.pick.none"), "", !now)}`;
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

  /** The composer as it stood when a chat was sent, to be put back if it could not be made. */
  type Composed = { project: string; criteria: string; files: Array<{ name: string; path: string }>; origin?: TaskOrigin; policy: Partial<TaskPolicy>; worktree: boolean | null; kind: WorkKind | ""; mode: TaskMode | null; picked: TaskMode | null; other: string | null };
  function start(started = performance.now()): void {
    const goal = goalEl.value.trim();
    const criteria = criteriaEl.value;
    const doneCriteria = criteria.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const message = modeNow() === "chat" && doneCriteria.length
      ? [goal, t("task.sec.done"), ...doneCriteria].join("\n") : goal;
    if (!goal || preparing) return;
    const cwd = cwdNow();
    const input = { goal: message, doneCriteria, mode: modeNow(), ...(cwd ? { cwd } : {}), ...(project && cwd !== project && !allProjects().some((p) => p.dir === cwd) ? { project } : {}), ...(kind ? { kind } : {}), profileId: leadEl.value || undefined, ...(picker.model ? { model: picker.model } : {}), policy, origin, worktree: Boolean(cwd) && (worktree ?? settings?.projects[cwd]?.worktree ?? false) };
    if (target() && bridge) {
      const from = project;
      const before = goalEl.value;
      const selected = files;
      preparing = composerEl.inert = true;
      startEl.textContent = t("hosts.pending");
      const option = (key: string) => composerEl.querySelector<HTMLInputElement>(key)?.checked ?? false;
      void bridge.launch(target(), { text: goal, criteria, input, files: [...files] }, option("[data-auto-result]"), option("[data-share-memory]")).then((ok) => {
        if (ok && from === project && goalEl.value === before && files === selected) {
          goals.delete(from);
          clearComposer();
          leavePlace();
          delete q("[data-run-at]").dataset.key;
        }
      }).catch((err: unknown) => showToast(t("task.act.failed"), "error", { detail: err instanceof Error ? err.message : "" })).finally(() => {
        preparing = composerEl.inert = false;
        renderComposer();
      });
      return;
    }
    const back: Composed = { project, criteria, files, ...(origin ? { origin } : {}), policy, worktree, kind, mode, picked, other };
    // Chats do not wait for each other: each has a lane of its own.
    const item = outbox.add(`new:${crypto.randomUUID()}`, goal, files.map((f) => f.path), { kind: "new", input, back });
    if (cwd && !project) setFolder(cwd);
    goals.delete(project);
    clearComposer();
    leavePlace();
    renderComposer();
    beginChat(item);
    const mark = sendTiming("create", started);
    marks.set(item.id, mark);
    mark("ipc");
  }
  function clearComposer(): void {
    other = null;
    picker.reset();
    files = [];
    kind = "";
    goalEl.value = "";
    restoreCriteria();
    growGoal();
    origin = undefined;
    policy = {};
    worktree = null;
    mode = picked = null;
  }

  // ── what was sent and is not taken over yet (outbox.ts) ───────────────

  type Sent = { kind: "say"; mode: Intent } | { kind: "new"; input: Omit<Parameters<typeof api.create>[0], "files">; back: Composed };
  const marks = new Map<string, ReturnType<typeof sendTiming>>();
  /** The user left a team task to whoever has it: what they wrote goes back into the field. */
  const declined = "declined";
  const failText = (error: string): string =>
    error === "no_folder" ? t("task.new.noFolder") : error === "ai_signed_out" ? t("task.new.signedOut") : error.startsWith("attachment_") ? t(`task.new.${error}`)
      : error === NO_REPLY ? t("task.send.noReply") : error === "no_task" ? t("task.send.noTask") : error === "interrupted" ? t("task.send.interrupted") : error === "save_failed" ? t("task.err.save_failed") : errorLine(error);
  /** Nothing was done with it yet: whether it still counts is for the user to say. */
  const asksAgain = (i: Unsent<Sent>): boolean => i.error === "request_confirm" || i.error === "interrupted";

  /** Waits no longer than a minute: then it counts as not answered, and the user can go on. The id keeps another try harmless. */
  const answered = <T,>(call: Promise<T>): Promise<T> => {
    let timer = 0;
    return Promise.race([call, new Promise<never>((_ok, no) => { timer = window.setTimeout(() => no(new Error("no reply")), 60_000); })]).finally(() => clearTimeout(timer));
  };
  async function sendNew(item: Unsent<Sent>, sent: Extract<Sent, { kind: "new" }>): Promise<{ ok: true } | { error: string; renew?: true }> {
    const input = { ...sent.input, files: item.files, requestId: item.id, stamp: stampOf(item) };
    let r = await answered(api.create(input));
    if ("error" in r && r.error === "busy") {
      if (!(await askFsConfirm({ title: t("team.takeOver"), body: t("team.takeOverBody", { by: r.by ?? "?" }), okLabel: t("team.takeOver"), cancelLabel: t("files.dialogCancel") }))) return { error: declined };
      r = await answered(api.create({ ...input, takeOver: true }));
    }
    marks.get(item.id)?.("reply");
    if ("error" in r) return r;
    const { back } = sent;
    if (back.origin?.kind === "inbox") void window.cursorTerm.inbox.markDelegated(back.origin.entryId, sent.input.cwd ?? "");
    const id = r.id;
    outbox.seen(item.lane, () => true);
    receipts.set(id, { requestId: "" });
    if (tasks.has(id)) connectChat(item.id, id);
    return { ok: true };
  }
  async function sendSay(item: Unsent<Sent>, sent: Extract<Sent, { kind: "say" }>): Promise<{ ok: true } | { error: string; renew?: true }> {
    const x = tasks.get(item.lane);
    const previous = x && lastInstruction(x)?.id;
    // What was meant for a running task is an ordinary instruction for one that has ended meanwhile.
    const mode = x && x.role === "lead" && !isFinished(x.status) ? sent.mode : "auto";
    const r = await answered(api.instruct(item.lane, item.text, item.files, item.id, { mode }, stampOf(item)));
    marks.get(item.id)?.("reply");
    if ("ok" in r) receipts.set(item.lane, { requestId: item.id, ...(previous ? { previous } : {}) });
    return r;
  }
  let left: Unsent<Sent>[] = [];
  try {
    left = readOutbox<Sent>(localStorage.getItem(OUTBOX_KEY));
  } catch {
    /* no storage */
  }
  const unsaved = new Set<string>();
  let looseTold = false;
  /** What was last heard of the computer that does the work: it goes along with what is sent to it. */
  let host = { hostSeen: 0, ledger: "" };
  let warned = "";
  function heardHost(r?: RequestsView): void {
    if (!r) return;
    host = { hostSeen: r.now, ledger: r.ledger };
    if (!r.problem || warned === r.problem) return;
    warned = r.problem;
    showToast(t(`task.host.${r.problem}`), "error", { detail: t(`task.host.${r.problem}.why`), ms: 15_000 });
  }
  const outbox = new Outbox<Sent>({
    host: () => host,
    send: async (item) => {
      const r = await (item.payload.kind === "new" ? sendNew(item, item.payload) : sendSay(item, item.payload));
      marks.delete(item.id);
      if ("ok" in r) unsaved.delete(item.id);
      else if (r.error === NOT_SAVED) {
        // It is tried again until it works; said once.
        if (!unsaved.has(item.id)) showToast(t("task.send.unsaved"), "error", { detail: failText(r.error) });
        unsaved.add(item.id);
      } else if (!item.seen) {
        if (r.error === declined) setTimeout(() => putBack(item.id), 0);
        else if (!drawerOpen || view !== "starting" || starting?.id !== item.id) showToast(t(item.payload.kind === "new" ? "task.new.failed" : "task.act.failed"), "error", { detail: failText(r.error) });
      }
      return r;
    },
    changed: (lane) => {
      if (lane.startsWith("new:")) return renderUnsentNew();
      const x = tasks.get(lane);
      if (x && sel === lane && view === "task" && drawerOpen) {
        if (tabOf(x) === "chat") chat.paintUnsent(x);
        renderInstructions(x);
      }
    },
    store: (items) => {
      // What an earlier run left is taken up only when the tasks are known; until then it must not be written over.
      const loose = writeOutbox([...left.filter((l) => !items.some((i) => i.id === l.id)), ...items], (raw) => localStorage.setItem(OUTBOX_KEY, raw));
      api.flushStorage();
      if (!loose.size) looseTold = false;
      else if (!looseTold) {
        looseTold = true;
        // Most are with the service in a moment. Said when one is not.
        setTimeout(() => {
          if (outbox.open().some((i) => outbox.isLoose(i.id))) showToast(t("task.send.loose"), "error", { detail: t("task.send.looseWhy") });
          else looseTold = false;
        }, 1000);
      }
      return loose;
    },
  });
  /** The task has it: as a message of its own, or in line for later. */
  const takenOver = (x: TaskView, id: string): boolean => x.instructionIds?.includes(id) || x.activeFollowUp?.requestId === id || x.followUps?.some((f) => f.requestId === id) || false;
  /** Where a new chat that did not start is shown and goes back to: its project may be gone by now. */
  const placeOf = (back: Composed): string => (allProjects().some((p) => p.dir === back.project) ? back.project : "");
  /** With them stands what was written to a task that is gone: it can go into the field, wherever that is. */
  const unsentNew = (): Unsent<Sent>[] => outbox.open().filter((i) => i.payload.kind === "new" ? placeOf(i.payload.back) === project : i.lane.startsWith("new:"));

  function unsentHtml(i: Unsent<Sent>): string {
    const failed = i.state === "failed";
    const names = i.files.length ? `<ul class="tk-files">${i.files.map((f) => `<li>${esc(f.split(/[\\/]/).pop()!)}</li>`).join("")}</ul>` : "";
    const button = (what: string, text: string): string => `<button type="button" class="ghost tk-btn" data-unsent="${esc(i.id)}" data-unsent-do="${what}">${esc(text)}</button>`;
    // The task shows the text itself; here stands only that it is not safe yet.
    const said = i.seen && i.payload.kind === "say";
    const state = !i.seen ? t(`task.send.${i.state}`) : i.error === NOT_SAVED ? t("task.send.unsaved") : t("task.send.checking");
    const why = [failed && i.error && !(i.seen && i.error === NO_REPLY) ? failText(i.error) : "", failed && i.renew ? t("task.send.renew") : "", failed && (asksAgain(i) || !canRetry(i)) && i.error !== "no_task" ? t("task.send.writtenAt", { time: new Date(i.at).toLocaleString() }) : "", outbox.isLoose(i.id) ? t("task.send.looseShort") : ""].filter(Boolean).join(" · ");
    return `<div class="cv-user cv-unsent is-${i.state}">${said ? "" : `<div class="cv-bubble md">${renderMarkdown(i.text)}${names}</div>`}<div class="cv-foot" role="status"><span>${esc([state, why].filter(Boolean).join(" · "))}</span>${failed && canRetry(i) ? button("retry", t(asksAgain(i) ? "task.send.now" : "task.act.retry")) : ""}${!i.seen && ((failed && i.error !== NOT_SAVED) || i.state === "waiting") ? button("back", t("task.send.back")) : ""}</div></div>`;
  }
  // The IPC receipt and the task snapshot can arrive in either order.
  let starting: Unsent<Sent> | undefined;
  const first = document.createElement("div");
  first.className = "tk-starting";
  first.innerHTML = '<div data-first></div><textarea rows="2" data-next></textarea>';
  const nextText = first.querySelector<HTMLTextAreaElement>("[data-next]")!;
  nextText.addEventListener("input", () => {
    if (starting) drafts.set(`new:${starting.id}`, nextText.value);
  });
  function beginChat(item: Unsent<Sent>): void {
    starting = item;
    nextText.value = drafts.get(`new:${item.id}`) ?? "";
    nextText.placeholder = t("task.input.instruct");
    nextText.setAttribute("aria-label", nextText.placeholder);
    showView("starting");
    nextText.focus();
  }
  function connectChat(request: string, id: string): void {
    const key = `new:${request}`;
    const text = drafts.get(key);
    if (text) drafts.set(id, text);
    drafts.delete(key);
    if (view !== "starting" || !drawerOpen || starting?.id !== request) return;
    if (!active) {
      openIn.set(project, id);
      close();
      return;
    }
    const focus = document.activeElement === nextText;
    starting = undefined;
    open(id, wide);
    if (focus && active) sayEl.focus();
  }
  function renderUnsentNew(): void {
    if (view === "starting" && starting) {
      d("[data-head] h2").textContent = t(starting.state === "failed" ? "task.new.failed" : "task.send.preparing");
      first.querySelector<HTMLElement>("[data-first]")!.innerHTML = unsentHtml(starting);
    }
    const at = q("[data-unsent-new]");
    const html = unsentNew().map(unsentHtml).join("");
    if (at.dataset.was === html) return;
    at.dataset.was = html;
    at.innerHTML = html;
  }

  /** Back into the field it came from, in front of what is written there by now. */
  function putBack(id: string): void {
    const item = outbox.take(id);
    if (!item) return;
    const nextDraft = drafts.get(`new:${id}`);
    drafts.delete(`new:${id}`);
    if (view === "starting" && drawerOpen && starting?.id === id) write();
    const join = (now: string): string => [item.text, nextDraft ?? "", now].filter((x) => x.trim()).join("\n\n");
    if (item.payload.kind === "say" && item.lane.startsWith("new:")) {
      goalEl.value = join(goalEl.value);
      files = [...files, ...item.files.filter((p) => !files.some((f) => f.path === p)).map((p) => ({ name: p.split(/[\\/]/).pop()!, path: p }))];
      growGoal();
      renderComposer();
      goalEl.focus();
      return;
    }
    if (item.payload.kind === "say") {
      const lane = item.lane;
      sayFiles.set(lane, [...new Set([...item.files, ...(sayFiles.get(lane) ?? [])])]);
      drafts.set(lane, join(sel === lane ? sayEl.value : drafts.get(lane) ?? ""));
      if (item.payload.mode !== "auto") intents.set(lane, item.payload.mode);
      if (sel !== lane) return;
      sayEl.value = drafts.get(lane)!;
      sayEl.focus();
      growSay();
      renderDrawer();
      return;
    }
    const { back } = item.payload;
    const named = [...back.files];
    const place = placeOf(back);
    if (project !== place || view !== "new") {
      const there = goals.get(place);
      goals.set(place, { text: join(project === place ? goalEl.value : there?.text ?? ""), criteria: [...new Set([back.criteria, project === place ? criteriaEl.value : there?.criteria ?? ""].filter((x) => x.trim()))].join("\n"), files: [...named, ...(there?.files ?? [])], ...(back.origin ? { origin: back.origin } : {}) });
      if (project !== place) return;
    }
    // The settings go with it only where nothing else is being written.
    if (!goalEl.value.trim() && !files.length) ({ policy, worktree, kind, mode, picked, other } = back);
    goalEl.value = join(goalEl.value);
    if (back.criteria) restoreCriteria([...new Set([back.criteria, criteriaEl.value].filter((x) => x.trim()))].join("\n"));
    files = [...named, ...files.filter((f) => !named.some((n) => n.path === f.path))];
    origin = back.origin ?? origin;
    growGoal();
    renderComposer();
    goalEl.focus();
  }
  deps.stageHost.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-unsent-do]");
    if (!el) return;
    e.stopPropagation();
    const id = el.dataset.unsent!;
    if (el.dataset.unsentDo === "retry") {
      const item = outbox.open().find(i => i.id === id);
      if (view === "new" && item?.payload.kind === "new" && !item.seen) beginChat(item);
      outbox.retry(id);
      // It goes out under a new number: what was written for after it goes along.
      const next = drafts.get(`new:${id}`);
      if (item && item.id !== id && next) {
        drafts.delete(`new:${id}`);
        drafts.set(`new:${item.id}`, next);
      }
      return;
    }
    const why = outbox.open().find((i) => i.id === id)?.error;
    // Another try is harmless, but written anew it is another instruction.
    if (why !== NO_REPLY && why !== "interrupted") return putBack(id);
    void askFsConfirm({ title: t("task.send.back"), body: t("task.send.backUnsure"), okLabel: t("task.send.back"), cancelLabel: t("files.dialogCancel") }).then((yes) => { if (yes) putBack(id); });
  }, true);

  /** A chat as it stands in the list: whoever waits for the user speaks for the whole. */
  function chatRow(root: TaskView): Chat {
    const all = family(root.id);
    const need = isFinished(root.status) ? undefined : all.find((x) => needsUser(x));
    const shown = need ?? root;
    const asked = decisions.find((d) => d.rootId === root.id);
    const doing = familyLive(root, all, liveOf, profileLabel);
    const kids = all.filter((k) => k.id !== root.id && !isQaRole(k.role) && k.status !== "cancelled");
    const p = progressOf(asTask(root), kids.map(asTask));
    const on = !isFinished(root.status) && all.some((x) => x.session === "working" || x.session === "starting");
    const status = statusText(asTask(shown));
    const quiet = isFinished(root.status) && !asked && root.status !== "failed";
    const s = shownState(asTask(shown));
    const qa = quiet ? qaShort(root) : null;
    return {
      x: root, on, status: s.check ? s.text : status, tone: asked ? "need" : s.tone, at: Math.max(...all.map((x) => x.updatedAt)),
      said: quiet ? (qa && qa.tone !== "ok" ? qa.text : "") : s.check ? s.text : status,
      line: asked ? decisionLine(asked) : quiet ? "" : [kids.length ? t("task.list.subs", { done: String(p.done), total: String(p.total) }) : "", doing].filter(Boolean).join(" · "),
    };
  }

  const here = (d: Decision): boolean => {
    const r = tasks.get(d.rootId);
    return !project || !r || projectOf(r) === project;
  };

  /** The projects where the user put them; new ones come first, so that nothing else moves. */
  let order: string[] = [];
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(ORDER_KEY) ?? "[]");
    if (Array.isArray(kept)) order = kept.filter((x): x is string => typeof x === "string");
  } catch {
    /* no storage */
  }
  function keepList(): void {
    try {
      localStorage.setItem(ORDER_KEY, JSON.stringify(order.slice(-300)));
      localStorage.setItem(FOLD_KEY, JSON.stringify({ dirs: [...folded].slice(-300), archived: showArchived }));
    } catch {
      /* no storage */
    }
  }
  let listDrawn = "";
  let listAt = "";
  function snapshot(includeArchived: boolean): ReturnType<Surface["snapshot"]> {
    const projects = allProjects();
    const put = includeArchived ? roots().filter((x) => x.archived) : [];
    for (const dir of new Set(put.map(projectOf))) if (!projects.some((p) => p.dir === dir)) projects.push({ dir, roots: [], lastAt: 0 });
    const byPath = new Map(projects.map((p) => [p.dir, p]));
    return {
      projects, name: projectName,
      chats: (dir) => [...(byPath.get(dir)?.roots as TaskView[] ?? []), ...put.filter((r) => projectOf(r) === dir)].map(chatRow),
      words: (x) => family(x.id).map((k) => `${k.id} ${k.title} ${k.goal} ${k.addenda.map((a) => a.text).join(" ")} ${k.report?.summary ?? ""}`).join(" "),
    };
  }

  function renderList(): void {
    twins = null;
    const all = allProjects();
    const news = arrived ? all.filter((p) => !order.includes(p.dir)).map((p) => p.dir) : [];
    if (news.length) {
      order = [...news, ...order];
      keepList();
    }
    const at = tasks.get(sel ?? "");
    const list: SidebarInput = {
      ...snapshot(showArchived || Boolean(find.trim())),
      current: project, open: drawerOpen && view === "task" && at ? at.rootId : null, writing: drawerOpen && view === "new",
      closed: folded, all: unfolded, archived: showArchived, find,
    };
    const tree = bridge && active ? bridge.merge(list) : list;
    tree.projects.sort((a, b) => order.indexOf(a.dir) - order.indexOf(b.dir));
    const html = sidebarHtml(tree);
    const host = l("[data-list]");
    host.setAttribute("aria-label", t("space.dock"));
    if (html !== listDrawn) {
      // The button under the keyboard keeps the focus when its row is drawn again.
      const was = host.contains(document.activeElement) ? [...host.querySelectorAll("button")].indexOf(document.activeElement as HTMLButtonElement) : -1;
      const top = host.scrollTop;
      host.innerHTML = listDrawn = html;
      host.scrollTop = top;
      if (was >= 0) host.querySelectorAll("button")[was]?.focus({ preventScroll: true });
    }
    // A chat opened from elsewhere is found in the list as well.
    const now = drawerOpen && view === "task" ? at?.rootId ?? "" : "";
    if (now !== listAt) host.querySelector(".ch-row.on")?.scrollIntoView({ block: "nearest" });
    listAt = now;
    l("[data-new-chat]").classList.toggle("on", drawerOpen && view === "new");
    l("[data-overview]").classList.toggle("on", !drawerOpen || !wide);
    const old = bridge && active ? bridge.archived() : roots().filter((r) => r.archived).length;
    const a = l("[data-archived]");
    a.classList.toggle("hidden", !old);
    a.setAttribute("aria-pressed", String(showArchived));
    a.innerHTML = `${icons.inbox(13)}<span>${esc(`${t("task.list.archived")} ${old}`)}</span>`;
    const open = l("[data-decisions]");
    open.classList.toggle("hidden", !decisions.length);
    const away = project ? decisions.filter((d) => !here(d)).length : 0;
    open.innerHTML = `<b>${esc(t("task.dec.title"))}</b>${away ? `<small>${esc(t("project.away", { n: String(away) }))}</small>` : ""}<em>${decisions.length}</em>`;
    deps.onBadge(roots().filter((r) => !r.archived && familyNeedsUser(r)).length);
    views.render();
  }

  composerEl.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!el) return;
    if ((e.target as HTMLElement).closest("[data-no-folder]")) {
      setFolder("-");
      renderComposer();
    } else if (el.matches("[data-attach]")) void api.pickFiles().then(addFiles);
    else if (el.dataset.dropFile) {
      files.splice(Number(el.dataset.dropFile), 1);
      renderComposer();
    } else if (el.matches("[data-folder]")) pickPlace(el);
    else if (el.matches("[data-how]")) {
      void askMode(el, modeNow(), settings ? { ...settingsFor(settings, cwdNow()).policy, ...(modeNow() === "team" ? policy : {}) } : undefined).then((m) => {
        if (!m) return;
        if (m !== modeNow()) policy = keepForMode(policy);
        mode = m;
        picked = null;
        modes.set(project, m);
        try {
          localStorage.setItem(MODE_KEY, JSON.stringify(Object.fromEntries(modes)));
        } catch {
          /* no storage */
        }
        renderComposer();
        el.focus();
      });
    } else if (el.matches("[data-settings]")) {
      const open = el.getAttribute("aria-expanded") !== "true";
      el.setAttribute("aria-expanded", String(open));
      q("[data-options]").classList.toggle("hidden", !open);
    } else if (el.matches("[data-set-reset]")) {
      policy = {};
      kind = "";
      worktree = null;
      mode = picked ?? mode;
      picked = null;
      renderComposer();
      q("[data-settings]").focus();
    } else if (el.matches("[data-set-defaults]")) {
      const at = ownDefaults();
      if (at) setUp(at);
      else deps.openSettings("decisions");
    } else if (el.matches("[data-drop-origin]")) {
      origin = undefined;
      renderComposer();
    }
  });

  /** A new chat: in the project given, or where the user is. */
  function write(dir?: string): void {
    if (dir !== undefined && dir !== project) pickProject(dir, true);
    wide = true;
    renderComposer();
    showView("new");
    if (!modelsOf("codex").length) void loadModels().then(() => { if (view === "new") renderComposer(); });
    growGoal();
    goalEl.focus();
  }

  deps.listHost.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (!el.matches("[data-find]")) return;
    find = el.value;
    renderList();
  });
  deps.listHost.addEventListener("keydown", (e) => {
    const el = e.target as HTMLElement;
    if (el.matches("[data-find]") && e.key === "Escape" && find) {
      e.stopPropagation();
      find = (el as HTMLInputElement).value = "";
      renderList();
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const all = [...l("[data-list]").querySelectorAll<HTMLElement>("[data-pick], [data-open], .ch-more, .ch-first")];
    const i = all.indexOf(el);
    if (i < 0 && !el.matches("[data-find]")) return;
    e.preventDefault();
    if (i === 0 && e.key === "ArrowUp") l("[data-find]").focus();
    else all[i + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
  });
  deps.listHost.addEventListener("contextmenu", (e) => {
    const row = (e.target as HTMLElement).closest(".ch-row, .ch-head");
    const more = row?.querySelector<HTMLElement>("[data-chat-menu], [data-project-menu]");
    if (!more) return;
    e.preventDefault();
    more.click();
  });
  let dragged = "";
  const dropAt = (e: DragEvent): { el: HTMLElement; after: boolean } | null => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-project]");
    if (!dragged || !el) return null;
    const box = el.getBoundingClientRect();
    return { el, after: e.clientY > box.top + box.height / 2 };
  };
  const unmark = (): void => l("[data-list]").querySelectorAll("[data-drop]").forEach((x) => x.removeAttribute("data-drop"));
  deps.listHost.addEventListener("dragstart", (e) => {
    dragged = (e.target as HTMLElement).closest(".ch-head") ? (e.target as HTMLElement).closest<HTMLElement>("[data-project]")!.dataset.project! : "";
    if (dragged) e.dataTransfer?.setData("text/x-drift-project", dragged);
  });
  deps.listHost.addEventListener("dragover", (e) => {
    const at = dropAt(e);
    if (!at) return;
    e.preventDefault();
    unmark();
    if (at.el.dataset.project !== dragged) at.el.dataset.drop = at.after ? "after" : "before";
  });
  deps.listHost.addEventListener("drop", (e) => {
    const at = dropAt(e);
    unmark();
    if (!at) return;
    e.preventDefault();
    order = moved(order, dragged, at.el.dataset.project!, at.after);
    keepList();
    renderList();
  });
  deps.listHost.addEventListener("dragend", () => { dragged = ""; unmark(); });

  deps.listHost.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!el) return;
    const dir = el.closest<HTMLElement>("[data-project]")?.dataset.project ?? "";
    if (bridge?.route(el, dir, project)) return;
    if (el.dataset.open) {
      const root = tasks.get(el.dataset.open);
      if (!root) return;
      if (projectOf(root) !== project) pickProject(projectOf(root), true);
      open(root.id, true);
    } else if (el.dataset.chatMenu) void chatMenu(el.dataset.chatMenu, el);
    else if (el.matches("[data-project-menu]")) void projectMenu(dir, el);
    else if (el.matches("[data-new-in]")) write(dir);
    else if (el.matches("[data-new-chat]")) write();
    else if (el.matches("[data-overview]")) {
      if (wide) close();
      views.show("home");
    } else if (el.matches("[data-fold]")) {
      if (!folded.delete(dir)) folded.add(dir);
      keepList();
      renderList();
    } else if (el.matches("[data-pick]")) {
      // Where the user is already, a click folds it.
      if (dir === project && !folded.has(dir)) folded.add(dir);
      else folded.delete(dir);
      keepList();
      if (dir === project) renderList();
      else pickProject(dir);
    } else if (el.matches("[data-all]")) {
      if (!unfolded.delete(dir)) unfolded.add(dir);
      renderList();
    } else if (el.matches("[data-project-add]")) void addProject();
    else if (el.matches("[data-archived]")) {
      showArchived = !showArchived;
      keepList();
      renderList();
    } else if (el.matches("[data-decisions]")) showView("decisions");
    else if (el.matches("[data-memory]")) showView("memory");
    else if (el.matches("[data-usage]")) showView("usage");
    else if (el.matches("[data-team]")) deps.openSettings();
  });

  async function projectMenu(dir: string, at: HTMLElement): Promise<void> {
    const what = await askMenu(at, only<MenuItem>([
      { id: "new", label: t("task.chat.new") }, { id: "terminal", label: t("task.chat.terminal") }, { id: "git", label: t("task.act.git") }, "-", { id: "settings", label: t("project.settings") },
    ]));
    if (!what) return;
    if (what === "new") { deps.show(); return write(dir); }
    if (dir !== project) pickProject(dir, true);
    if (what === "settings") return setUp(dir);
    if (what === "git") return deps.openGit(dir);
    close();
    views.show("board");
    deps.openSession(dir, "terminal");
  }

  /** Everything that is done with a chat as a whole. In the list and at its head the same. */
  async function chatMenu(id: string, at: HTMLElement): Promise<void> {
    const x = tasks.get(id);
    if (!x) return;
    const ended = isFinished(x.status);
    const canCheck = Boolean(x.report) && (x.status === "done" || x.status === "waiting") && x.waitingFor !== "decision" && x.mode !== "chat";
    const items: MenuItem[] = [
      { id: "rename", label: t("task.chat.rename") },
      { id: "board", label: t("task.act.board") },
      ...(deps.remote ? [{ id: "receive", label: t("hosts.receive") }] : []),
      ...((x.kind ?? "dev") === "dev" && x.git !== false ? [{ id: "git", label: t("task.act.git") }] : []),
      ...(canCheck ? [{ id: "recheck", label: t("task.act.recheck") }] : []),
      ...(x.grants?.length ? [{ id: "grants", label: t("task.chat.clearGrants") }] : []),
      "-",
      ...(ended ? [{ id: x.archived ? "unarchive" : "archive", label: t(`task.act.${x.archived ? "unarchive" : "archive"}`) }] : [{ id: "cancel", label: t("task.act.cancel"), danger: true }]),
      { id: "delete", label: t("task.chat.delete"), danger: true, ...(ended && family(id).every((k) => isFinished(k.status) && k.session !== "working") ? {} : { off: t("task.err.not_finished") }) },
    ];
    const what = await askMenu(at, only(items));
    if (!what) return;
    if (what === "receive") return deps.remote?.receive(id);
    if (what === "rename") {
      const title = await askFsText({ title: t("task.chat.rename"), initial: x.title, okLabel: t("task.save"), cancelLabel: t("files.dialogCancel") });
      if (title !== null && title.trim() !== x.title) say(await api.edit(id, { title }));
    } else if (what === "grants") say(await api.edit(id, { grants: false }));
    else if (what === "delete") {
      const branches = family(id).flatMap((k) => (k.worktree ? [k.worktree.branch] : []));
      if (!(await askFsConfirm({ title: t("task.chat.delete"), body: `${t("task.chat.deleteBody", { name: x.title })}${branches.length ? `\n${t("task.chat.deleteBranch", { list: branches.join(", ") })}` : ""}`, okLabel: t("task.chat.delete"), cancelLabel: t("files.dialogCancel"), danger: true }))) return;
      const cards = family(id).map((k) => deps.board.findTaskCard(k.id)?.id);
      const r = await api.remove(id);
      if ("error" in r) return say(r);
      for (const c of cards) if (c) deps.board.removeCard(c);
      for (const c of r.cards) deps.endSession(c);
      drafts.delete(id);
      showToast(t("task.chat.deleted"), "ok");
    } else void act(what, id);
  }
  function say(r: { ok: true } | { error: string }): void {
    if ("error" in r) showToast(t("task.act.failed"), "error", { detail: errorLine(r.error) });
  }

  const issues = mountIssues({
    api: window.cursorTerm.issues,
    project: () => project,
    projects: () => allProjects().map((p) => ({ dir: p.dir, name: projectName(p.dir) })),
    free: () => roots().filter((r) => !r.origin && !r.archived && r.status !== "cancelled").slice(0, 50).map((r) => ({ id: r.id, title: r.title })),
    openTask: (id) => open(id, false),
    compose: (seed) => compose(seed),
    openDetail: () => {
      wide = false;
      if (!drawerOpen || view !== "issue") showView("issue");
      else renderDrawer();
    },
    openSettings: deps.openIssueSettings,
  });
  issues.setLinked((uid) => roots().find((r) => r.origin?.ext?.uid === uid && r.status !== "cancelled" && !r.archived)?.id ?? "");
  issues.onView(() => { if (view === "task" && drawerOpen && sel && tasks.get(sel)?.origin?.ext && !held()) renderDrawer(); });

  function showView(next: "new" | "starting" | "usage" | "decisions" | "memory" | "project" | "issue"): void {
    view = next;
    drawerOpen = true;
    deps.onOpenDrawer();
    renderDrawer(true);
    renderList();
  }

  // ── drawer ────────────────────────────────────────────────────────────

  deps.stageHost.innerHTML = `
    <div class="ib-drawer-grip" data-grip></div>
    <div class="tk-pane">
      <header class="tk-head" data-head></header>
      <div class="tk-split"><div class="tk-main">
      <div class="tk-body" data-body tabindex="-1"></div>
      <form class="tk-say hidden" data-say>
        <div class="tk-follow" data-queue></div>
        <div class="tk-say-row" data-instructions>
          <label class="tk-hint tk-timing"><span></span><select class="tk-btn" data-intent></select></label>
          <span class="tk-hint" role="status" data-receipt></span>
        </div>
        <div class="tk-say-box" data-say-box>
        <textarea rows="1" data-say-text spellcheck="false"></textarea>
        <div class="tk-say-row">
          <button type="button" class="icon ghost" data-say-attach>${icons.attach(15)}</button>
          <span data-say-how></span>
          <span class="tk-hint" data-say-note></span>
          <button type="button" class="ghost" data-act="pause" data-say-stop></button>
          <button type="submit" class="primary" data-say-send aria-live="polite"></button>
        </div>
        </div>
      </form>
      </div><aside class="tk-peek hidden" data-peek-pane tabindex="-1"></aside></div>
    </div>`;
  const d = <T extends HTMLElement>(s: string): T => deps.stageHost.querySelector<T>(s)!;
  attachDrawerResize(deps.stageHost, d("[data-grip]"), WIDTH_KEY);
  const bodyEl = d("[data-body]");
  const peekEl = d("[data-peek-pane]");
  /** Another AI of the same task, read beside what is open. */
  let peek: string | null = null;
  const sayEl = d<HTMLTextAreaElement>("[data-say-text]");
  const usageView = mountUsageView({ api, tasks: () => [...tasks.values()], settings: () => settings, limits: deps.limits, signedOut: () => (settings?.profiles ?? []).filter((p) => canRun(p) && signedOut.includes(p.id)).map((p) => p.label), project: () => project, projectName });
  const progress = mountProgress({
    api,
    host: bodyEl,
    task: (id) => tasks.get(id),
    family,
    nameOf: (x) => `${taskName(x)} · ${profileLabel(x as TaskView)}`,
    projectName,
    live: freshLive,
    redraw: () => { if (view === "task" && drawerOpen && !held()) renderDrawer(); },
    openFile: (f) => {
      const x = sel ? tasks.get(sel) : undefined;
      aside();
      if (x) deps.openFile(`${x.worktree?.path ?? tasks.get(x.rootId)?.projectDir ?? x.cwd}/${f}`);
    },
  });
  const nameOf = (id: string): string => {
    if (id === "user") return t("task.dec.by.user");
    if (id.startsWith("profile:")) return settings?.profiles.find((p) => p.id === id.slice(8))?.label ?? "AI";
    const x = tasks.get(id);
    return !x ? id : x.id === x.rootId || isQaRole(x.role) ? `${t(`task.role.${x.role}`)} · ${profileLabel(x)}` : x.title.length > 48 ? `${x.title.slice(0, 48)}…` : x.title;
  };
  const chat = mountChat({
    api, host: bodyEl, family, nameOf, projectName,
    resultHtml: (x, r) => resultHtml(x, r),
    verdict: (x) => { const s = x.id === x.rootId ? qaShort(x) : null; return s && !shownState(asTask(x)).check ? tone(s.text, s.tone) : ""; },
    tail: (x) => tailHtml(x),
    unsent: (x) => outbox.of(x.id).map((i) => [`out:${i.id}`, unsentHtml(i)]),
    onLog: (id, log) => progress.know(id, log),
    redraw: () => { if (view === "task" && drawerOpen) renderDrawer(); },
  });
  const collab: CollabDeps = { family, nameOf, who: profileLabel, status: (x) => noted(x), live: liveOf, waits: (x) => { const w = waitOf(asTask(x), list_()); return w ? waitLine(w) : ""; }, toggled, peeked: () => peek };

  /** What goes on now, and what waits for the user: the end of the conversation. */
  function tailHtml(x: TaskView): string {
    const isRoot = x.id === x.rootId;
    const parts = isRoot ? family(x.id).filter((c) => c.id !== x.id && (decisionsFor(c.id).length > 0 || (c.status === "waiting" && c.waitingFor !== "peer")) && !isFinished(x.status)) : [];
    const beside = isFinished(x.status) ? undefined : roots().find((r) => r.id !== x.rootId && !isFinished(r.status) && family(r.id).some((k) => k.session === "working" && k.cwd === x.cwd));
    const now = x.status === "queued" || isFinished(x.status) ? "" : `${decisionsFor(x.id).length ? "" : standHtml(x)}${progress.nowHtml(x)}`;
    const other = beside && x.session === "working" ? `<p class="tk-hint tk-warn">${esc(t("task.chat.sameFolder", { name: beside.title }))}</p>` : "";
    const review = isRoot && (x.status === "checking" || x.statusReason === "fixing") ? reviewHtml(x) : "";
    const again = isRoot && x.status === "done" ? reviewOf(asTask(x)) : null;
    const recheck = again?.ask ? `<section class="tk-stand"><b>${esc(again.title)}</b><p>${esc(again.next)}</p><div class="tk-actions">${btn("recheck", "primary", t(again.ask === "again" ? "task.act.recheck" : "task.act.firstcheck"))}</div></section>` : "";
    return `${now}${review}${recheck}${other}${needHtml(x)}${parts.map((c) => `<div class="tk-child-need"><button type="button" class="tk-link" data-peek="${esc(c.id)}">${esc(nameOf(c.id))}</button>${needHtml(c).replace(/data-act="/g, `data-for="${esc(c.id)}" data-act="`)}</div>`).join("")}`;
  }

  /** The board, a file or a page is to be seen: the chat steps beside it. */
  function aside(): void {
    if (!wide) return;
    wide = false;
    place();
  }
  function place(): void {
    deps.stageHost.classList.toggle("is-wide", wide && active);
    try {
      localStorage.setItem(WIDE_KEY, wide ? "1" : "0");
    } catch {
      /* no storage */
    }
  }
  /** Something changed while the user marks text: drawn as soon as they let go of it. */
  let owed = false;
  document.addEventListener("selectionchange", () => {
    if (!owed || held()) return;
    owed = false;
    if (drawerOpen && view === "task") renderDrawer();
  });

  /** A redraw would close a list under the user's hand or drop the text they are marking. */
  const held = (): boolean => {
    const marked = window.getSelection();
    return Boolean(document.activeElement?.matches("[data-handoff], [data-set-project], [data-set-git], [data-out-compare], [data-dec-say] textarea") || (marked && !marked.isCollapsed && (bodyEl.contains(marked.anchorNode) || peekEl.contains(marked.anchorNode))));
  };

  const memoryView = mountMemoryView(api, () => [...new Set([...(cwdNow() ? [cwdNow()] : []), ...allProjects().map((p) => p.dir)])], projectName);
  memoryView.wire(bodyEl);
  wireOutputs(bodyEl, api, () => sel);
  const answers = wireDecisions(bodyEl, api, {
    taskOf: (id) => decisions.find((d) => d.id === id)?.taskId,
    onSession: (id) => void act("session", id),
    onStarted: (id) => open(id, wide),
  });

  const peekAnswers = wireDecisions(peekEl, api, {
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
        ${w.by.length ? `<div class="tk-members">${w.by.slice(0, 6).map((o) => { const v = o as TaskView; const s = shownStatus(v); return `<button type="button" class="tk-member" ${x.rootId === v.rootId ? "data-peek" : "data-open"}="${esc(v.id)}"><span class="tk-member-main"><b>${esc(taskName(o))}</b><small>${esc(liveOf(v) || profileLabel(v))}</small></span><span class="tk-member-side"><span class="tk-tone-${s.tone}">${esc(s.text)}</span><small>${esc(taskClock(o))}</small></span></button>`; }).join("")}</div>` : ""}
        ${w.how.length ? `<ul class="tk-how">${w.how.map((h, i) => `<li>${btn(h.id, i ? "ghost" : "primary", h.label)}<span>${esc(h.detail)}</span></li>`).join("")}</ul>` : ""}
        <p class="tk-hint">${esc(w.hint)}${why === "slots" ? ` <button type="button" class="tk-link" data-parallel>${esc(t("task.waitFor.slots.setting", { n: String(settings?.maxParallel ?? "") }))}</button>` : ""}</p>
      </div>`;
  }

  function needHtml(x: TaskView): string {
    const cards = decisionsFor(x.id);
    // The one question of the chat that is open is answered in the box below: one place to write, not two.
    const below = sel === x.id && tabOf(x) === "chat" && cards.length === 1 && cards[0]!.kind === "question" && x.waitingFor === "question" && !isQaRole(x.role) && !x.archived;
    if (cards.length) return cards.map((d) => decisionHtml(d, { below, draft: answers.draftOf(d.id) || peekAnswers.draftOf(d.id) })).join("");
    const wait = waitHtml(x);
    if (wait) return wait;
    const mine = needsUser(x) || x.hold || x.status === "paused";
    if (!mine || (x.id !== x.rootId && isFinished(tasks.get(x.rootId)?.status ?? "done"))) return "";
    // Stopped with defects is about the defects, here as on the review page.
    const failed = x.status === "paused" && !x.hold && x.id === x.rootId ? [reviewOf(asTask(x))].find((r) => r?.defects.length) : undefined;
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
                  fixableOf(asTask(x)) ? btn("fix", "primary") : "",
                  btn("recheck", fixableOf(asTask(x)) ? "ghost" : "primary"),
                  btn("accept"),
                ].join("")
              : x.status === "failed" || x.status === "blocked"
                ? btn("retry", "primary") + (x.status === "blocked" ? btn("accept") : "")
                : "";
    return `
      <div class="tk-need tk-need-${failed ? "bad" : statusTone(asTask(x))}" role="status">
        <b>${esc(failed?.title ?? statusText(asTask(x)))}</b>
        ${failed ? failed.defects.slice(0, 3).map((k) => `<p>${esc(k)}</p>`).join("") + `<p>${esc(failed.next)}</p>` : ask.length ? ask.map((k) => `<div class="msg-body md">${renderMarkdown(k.text)}</div>`).join("") : `<p>${esc([reasonText(asTask(x)), x.status === "paused" ? t("task.stand.paused.then") : ""].filter(Boolean).join(" · "))}</p>`}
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

  /** Who worked, from when to when, why it changed, and how far each one got. */
  function recoveryHtml(x: TaskView): string {
    const ko = getLocale() === "ko";
    const h = x.handoffs.at(-1);
    const handoff = !h ? "" : !h.delivered ? t("task.handoff.pending") : h.workStartedAt ?
      (ko ? "인계 전달 후 작업 시작" : "Handoff delivered and work started") : (ko ? "전달됨 · 작업 재개 미확인" : "Delivered · restart unconfirmed");
    const rows = (x.id === x.rootId ? family(x.id) : [x]).filter(v => !isFinished(v.status) && v.uncertainInstructions?.length);
    if (!rows.length && (!handoff || isFinished(x.status))) return "";
    return `<div class="tk-hint tk-unsure">
      ${esc(handoff)}
      ${rows.map(v => `<section><b>${esc(v.id)} · ${ko ? "전달 여부를 확인하고 재개하세요" : "Check delivery before resuming"}</b>
        <p>${ko ? "고를 때까지 Drift는 AI에 지시를 보내거나 세션을 자동으로 시작하지 않습니다. 새 지시는 대기합니다. 터미널은 직접 열 수 있으며, 열어도 대기 중인 지시는 전송되지 않습니다." : "Until you choose, Drift sends the AI nothing and starts no session by itself. New instructions wait. You can still open the terminal yourself; that does not send what waits."}</p>
        <div class="tk-unsure-text" tabindex="0" role="region" data-keep-scroll="unsure:${esc(v.id)}" aria-label="${ko ? "전달 여부를 모르는 지시" : "Instructions in doubt"}">${v.uncertainInstructions?.includes(FIRST_WORDS) ? `<p>${esc(v.goal)}</p>` : ""}${v.outbox.filter(m => v.uncertainInstructions?.includes(m.id)).map(m => `<p>${esc(m.text)}</p>`).join("")}</div>
        <div class="tk-actions"><button class="ghost tk-btn" type="button" data-act="keep-instructions" data-for="${esc(v.id)}">${ko ? "이미 전달됨" : "Already sent"}</button>
        <button class="ghost tk-btn" type="button" data-act="resend-instructions" data-for="${esc(v.id)}">${ko ? "재개할 때 다시 보내기" : "Resend on resume"}</button></div></section>`).join("")}</div>`;
  }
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
    latest = latest && r.n === root.qa.at(-1)?.n && !reviewPending(root);
    const key = `round:${root.id}:${r.n}`;
    const verdict = verdictOf(asTask(root), r);
    const kind = (k: QaKind): string => {
      const res = r.results[k];
      const v = kindVerdictOf(asTask(root), r, k);
      const reviewer = children(root.id).find((x) => x.role === qaRole(k));
      if (!res) return `<div class="tk-qa"><div class="tk-qa-head"><b>${esc(t(`task.role.qa-${k}`))}</b>${tone(t(`task.verdict.${v}`), verdictTone(v))}</div>${v === "running" && latest && reviewer && liveOf(reviewer) ? `<p class="tv-live">${esc(liveOf(reviewer))}</p>` : ""}</div>`;
      return `
        <div class="tk-qa">
          <div class="tk-qa-head"><b>${esc(t(`task.role.qa-${k}`))}</b>${tone(t(`task.verdict.${v}`), verdictTone(v))}</div>
          ${res.adjusted ? `<p class="tk-hint">${esc(t(`task.adjusted.${res.adjusted}`))}</p>` : ""}
          <p>${esc(foundText(res))}</p>
          ${res.defects.length ? `<h4>${esc(foundTitle(res))}</h4>${res.defects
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
    const found = roundDefects(r).map((d) => d.title);
    return `
      <details class="tk-round is-${state}" data-key="${esc(key)}" data-default="${latest}"${(toggled.get(key) ?? latest) ? " open" : ""}>
        <summary>${esc(t("task.qa.round", { n: String(r.n) }))}${tone(t(`task.verdict.${verdict}`), verdictTone(verdict))}<small>${esc([t(`task.qaWhy.${tookOver(r) ? "kept" : r.reason}`), ...(r.kinds.length ? (r.risks ?? []) : []).map((k) => t(`task.risk.${k}`))].join(" · "))}</small>${said ? `<em class="tk-was">${esc(said)}</em>` : ""}${latest ? "" : `<time>${esc(clockTime(r.finishedAt ?? r.startedAt))}</time>${found.length ? `<p>${esc(found.slice(0, 2).join(", "))}</p>` : ""}`}</summary>
        ${lines.length ? `<p class="tk-version">${icons.gitBranch(11)} ${esc(t("task.qa.of"))}: ${lines.map((l) => `<span>${esc(l)}</span>`).join("")} <time>${esc(clockTime(r.startedAt))}</time></p>` : ""}
        ${r.left?.length ? `<p class="tk-hint tk-warn">${esc(t("task.qa.left", { list: r.left.slice(0, 6).join(", ") }))}</p>` : ""}
        ${next?.verdict && !next.stopped && next.verdict !== "skipped" && r.verdict && r.verdict !== "skipped" ? `<p class="tk-hint">${esc(t(tookOver(next) ? "task.qa.keptBy" : "task.qa.after", { n: String(next.n) }))}</p>` : ""}
        ${r.verify ? `<div class="tk-qa"><div class="tk-qa-head"><b>${esc(t("task.qa.verify"))}</b>${tone(checksSaid(r.verify).text, checksSaid(r.verify).tone)}</div>
          <p>${esc(checksSaid(r.verify).why)}</p>${stepsHtml(r.verify.steps)}
          ${r.verify.detail && r.verify.status !== "passed" ? `<pre>${esc(r.verify.detail)}</pre>` : ""}
          ${!r.verify.steps?.length && r.verify.status !== "passed" ? `<p>${esc(t(r.verify.status === "skipped" ? "task.step.skip" : r.verify.cause === "timeout" ? "task.step.late" : "task.step.retry"))}</p>` : ""}</div>` : ""}
        ${kinds.map(kind).join("")}
      </details>`;
  }

  /** Who has checked what, what it means now, and the one thing to do about it. */
  function reviewHtml(x: TaskView): string {
    const r = reviewOf(asTask(x), decisions.some((d) => d.rootId === x.id));
    if (!r) return "";
    const files = r.changed.split(", ").filter(Boolean);
    const acts = [
      x.status === "paused" ? btn("resume", "primary") : "",
      r.ask ? btn("recheck", "primary", t(r.ask === "again" ? "task.act.recheck" : "task.act.firstcheck")) : r.later ? btn("recheck") : "",
      r.changed ? `<button type="button" class="ghost tk-btn" data-tab="changes">${esc(t("task.review.see"))}</button>` : "",
    ].join("");
    const some = (list: string[]): string => `${list.slice(0, 3).join(", ")}${list.length > 3 ? ` ${t("task.stand.more", { n: String(list.length - 3) })}` : ""}`;
    return `<div class="tk-checkup"><div class="tk-checkup-say tk-edge-${r.tone}${acts || r.tone === "bad" ? " is-boxed" : ""}"><h3>${esc(r.title)}</h3>
        ${r.defects.length ? `<ul>${r.defects.slice(0, 5).map((k) => `<li>${esc(k)}</li>`).join("")}</ul>` : ""}
        ${r.next ? `<p>${esc(r.next)}</p>` : ""}
        ${files.length ? `<p class="tk-hint">${esc(t("task.review.changed", { list: some(files) }))}</p>` : ""}
        ${acts ? `<div class="tk-actions">${acts}</div>` : ""}</div>
      <dl>${reviewTiles(asTask(x), r).map((k, i, all) => `<div><dt>${esc(k.name)}</dt><dd class="tk-tone-${k.tone}"><span>${esc(k.text)}</span></dd>${i === all.length - 1 && r.open.length ? `<dd class="tk-checkup-open">${r.open.map((o) => `<p>${esc(plain(o))}</p>`).join("")}</dd>` : ""}</div>`).join("")}</dl>
      ${currentSteps(asTask(x))}
      ${reviewPending(x) ? "" : conditionHtml(asTask(x), kind => children(x.id).find(c => c.role === `qa-${kind}`)?.id ?? x.id)}</div>`;
  }

  function qaHtml(root: TaskView): string {
    if (!root.qa.length) return root.status === "checking" ? reviewHtml(root) : `<p class="tk-hint">${esc(beforeReview(root))}</p>`;
    // While the result is being changed again there is no review of it yet: all there are belong to the past.
    const rounds = [...root.qa].reverse();
    const now = reviewPending(root) ? [] : rounds.slice(0, 1);
    const past = rounds.slice(now.length);
    return `${reviewHtml(root)}
      ${now.length ? `<section class="tk-rounds"><h3 class="tk-h">${esc(t("task.review.now"))}</h3>${now.map((round) => roundHtml(root, round, true)).join("")}</section>` : ""}
      ${past.length ? `<section class="tk-rounds is-past"><h3 class="tk-h">${esc(t("task.review.before"))}<em>${past.length}</em></h3>${past.map((round) => roundHtml(root, round, false)).join("")}</section>` : ""}`;
  }

  function resultHtml(x: TaskView, r = x.report): string {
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

  /** Keep root tabs stable across lifecycle changes. */
  const tabsOf = (x: TaskView): Tab[] => TABS.filter((k) => (
    k === "team" ? x.id === x.rootId
    : k === "qa" ? (x.id === x.rootId || isQaRole(x.role))
    : k !== "changes" || !isQaRole(x.role)));
  const tabOf = (x: TaskView): Tab => {
    const k = tabs.get(x.id) ?? "chat";
    return tabsOf(x).includes(k) ? k : "chat";
  };
  function tabsHtml(x: TaskView): string {
    const root = tasks.get(x.rootId);
    const s = root && qaShort(root);
    const crew = x.id === x.rootId ? crewOf(asTask(x), family(x.id).map(asTask)).active.length : 0;
    return `<div class="tk-tabs" role="tablist">${tabsOf(x).map((k) => `<button type="button" role="tab" aria-selected="${k === tabOf(x)}" class="${k === tabOf(x) ? "on" : ""}" data-tab="${k}">${esc(t(`task.tab.${k}`))}${k === "qa" && s ? `<i class="tk-dot tk-${s.tone}" title="${esc(s.text)}"></i>` : k === "team" && crew ? `<em>${crew}</em>` : ""}</button>`).join("")}</div>`;
  }

  function tabHtml(x: TaskView): string {
    const root = tasks.get(x.rootId) ?? x;
    switch (tabOf(x)) {
      case "team": {
        const kids = children(x.id);
        const stage = `<h3 class="tk-h">${esc(teamStage(x, kids))}</h3>`;
        return kids.length ? collabHtml(x, collab, movesOnly, stage) : stage;
      }
      case "changes": return progress.changesHtml(x);
      case "qa": return x.id === x.rootId
        ? qaHtml(x) || `<p class="tk-hint">${esc(t("task.qa.none"))}</p>`
        : root.qa.filter(round => round.kinds.includes(qaKindOf(x.role))).reverse()
          .map(round => roundHtml(root, { ...round, kinds: [qaKindOf(x.role)], carried: [], verify: undefined }, true)).join("")
          || `<p class="tk-hint">${esc(t("task.qa.none"))}</p>`;
      default: return detailHtml(x);
    }
  }

  function gitHtml(x: TaskView): string {
    if (!settings) return "";
    const root = tasks.get(x.rootId) ?? x;
    const g = gitStanding(settings, asTask(root), asTask(x));
    const words = `<p>${esc(gitSummary(asTask(x), g)).replaceAll("\n", "<br>")}</p>`;
    if (x.id !== x.rootId) return `${words}<p class="tk-hint">${esc(t("task.git.onRoot"))}</p>`;
    const over = GIT_LEVELS.some((v) => looserGit(v, g.cap));
    return `${words}
      <label class="tk-field"><span>${esc(t("task.git.change"))}</span><select data-set-git="${esc(x.id)}">${GIT_LEVELS.map((v) => `<option value="${v}"${v === g.level ? " selected" : ""}${looserGit(v, g.cap) ? " disabled" : ""}>${esc(t(`task.opt.git.${v}`))}</option>`).join("")}</select></label>
      ${over ? `<p class="tk-hint">${esc(t(`task.git.over.${g.by}`))} <button type="button" class="tk-link" data-git-cap="${g.by}">${esc(t(g.by === "global" ? "task.git.openGlobal" : "project.settings"))}</button></p>` : ""}
      ${gitOpen(asTask(x)) ? `<button type="button" class="ghost tk-btn" data-git-keep="${esc(x.id)}">${esc(t("task.git.keep"))}</button>` : ""}`;
  }

  function detailHtml(x: TaskView): string {
    const isRoot = x.id === x.rootId;
    const usd = x.sessions.reduce((n, s) => n + (s.costUsd ?? 0), 0);
    const o = x.origin;
    const qs = x.questions.filter((k) => k.answer && k.answer !== "-");
    return `
      ${isRoot || isQaRole(x.role) ? "" : section(t("task.team.goes", { n: String(runsOf(asTask(x)).length) }), runsHtml(x))}
      ${section(t("task.sec.outputs"), outputsHtml(x))}
      ${section([t("task.opt.git"), settings ? t(`task.opt.git.${gitStanding(settings, asTask(tasks.get(x.rootId) ?? x), asTask(x)).level}`) : ""].filter(Boolean).join(" · "), gitHtml(x), `git-policy:${x.id}`, x.events.some(e => e.type === "git:blocked"))}
      ${isRoot && (x.preview || (x.kind ?? "dev") === "dev") ? section(t("task.sec.preview"), previewHtml(x), `web:${x.id}`, Boolean(x.preview)) : ""}
      ${isQaRole(x.role) ? "" : section(t("task.sec.env"), envSection(x), `env:${x.id}`)}
      ${section(t("task.sec.workers"), workersHtml(x))}
      ${o?.ext ? section(t("ext.title"), originHtml(x.id, o, issues.view(), Boolean(x.report && x.status === "done"))) : ""}
      ${o && o.kind !== "ext" ? section(t("task.sec.team-origin"), `<p>${esc(o.title)}<br><small>${esc(o.from ? t("task.origin.from", { from: o.from, channel: o.channel }) : o.channel)}</small></p>${o.shared ? `<p class="tk-hint">${esc(t("task.origin.shared", { channel: o.shared.channel, time: when(o.shared.at) }))}</p>` : ""}${x.status === "cancelled" ? "" : `<div class="tk-actions">${x.report && x.status === "done" ? btn("share", o.shared ? "ghost" : "primary") : btn("share", "ghost", t("task.act.shareProgress"))}</div>`}`) : ""}
      ${x.proposals.length ? section(t("task.sec.proposals"), x.proposals.map((p) => `<div class="tk-proposal"><div><b>${esc(p.title)}</b>${p.reason ? `<p>${esc(p.reason)}</p>` : ""}${/* All that its AI will be told, before it is started. */ p.goal ? `<pre class="tk-dec-tool">${esc(p.goal)}</pre>` : ""}</div>${p.taken ? `<small>${esc(t("task.proposal.taken"))}</small>` : `<button type="button" class="ghost tk-btn" data-proposal="${esc(p.id)}">${esc(t("task.proposal.take"))}</button>`}</div>`).join("")) : ""}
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
        `meta:${x.id}`
      )}
      ${section(t("task.tab.flow"), toggled.get(`flow:${x.id}`) ? progress.flowHtml(x) : " ", `flow:${x.id}`, false)}`;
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
    if (x && checkingNow(x)) for (const el of bodyEl.querySelectorAll<HTMLElement>("[data-step-time]")) {
      const step = x.checkSteps?.[Number(el.dataset.stepTime)];
      if (step) el.textContent = stepTimes(step, Date.now());
    }
    if (!x || tabOf(x) !== "info") return;
    void measure(x).then(() => { if (sel === x.id && !held() && !document.activeElement?.matches("[data-handoff], [data-set-project], [data-set-git], [data-out-compare], [data-dec-say] textarea")) renderDrawer(); });
  }, 5000);

  const when = dayTime;

  function headHtml(x: TaskView): string {
    const root = tasks.get(x.rootId);
    const isRoot = x.id === x.rootId;
    return `
      <div class="tk-head-row">
        <div class="tk-crumb">${!isRoot && root ? `<button type="button" class="tk-link" data-open="${esc(root.id)}">${esc(root.title)}</button><span aria-hidden="true">›</span>` : `<span>${esc(projectName(projectOf(x)))}</span>`}</div>
        <span class="tk-head-tools"><button type="button" class="icon ghost" data-wide title="${esc(t(wide ? "task.chat.narrow" : "task.chat.wide"))}" aria-label="${esc(t(wide ? "task.chat.narrow" : "task.chat.wide"))}">${wide ? icons.panelRight(14) : icons.zoomFit(14)}</button><button type="button" class="icon ghost" data-close title="${esc(t("task.close"))}" aria-label="${esc(t("task.close"))}">${icons.close(14)}</button></span>
      </div>
      <div class="tk-title"><h2>${esc(isQaRole(x.role) ? `${t(`task.role.${x.role}`)} · ${root?.title ?? ""}` : x.title)}</h2></div>
      <div class="tk-head-meta">
        ${stateHtml(x)}
        <span>${esc(`${isRoot && x.mode ? t(`task.mode.${x.mode}`) : t(`task.role.${x.role}`)} · ${profileLabel(x)}${x.model ? ` · ${x.model}` : ""}`)}</span>
        ${sessionText(x) ? `<span>${esc(sessionText(x))}</span>` : ""}
        <span class="tk-head-acts">
          ${x.sessions.length ? btn("session") : ""}
          ${x.hold ? "" : handoffSelect(x)}
          ${x.status === "cancelled" ? btn("retry") : ""}
          ${isRoot && deps.remote ? `<button type="button" class="ghost tk-btn" data-receive>${icons.importConfig(13)} ${esc(t("hosts.receive"))}</button>` : ""}${isRoot ? `<button type="button" class="ghost tk-btn" data-menu aria-haspopup="menu" title="${esc(t("task.chat.menu"))}" aria-label="${esc(t("task.chat.menu"))}">${icons.more(14)}</button>` : `${deps.remote ? "" : btn("board")}${isFinished(x.status) ? "" : btn("cancel", "danger")}`}
        </span>
      </div>
      ${recoveryHtml(x)}
      ${tabsHtml(x)}`;
  }

  /** The first thing under the title: what state it is in. */
  function stateHtml(x: TaskView): string {
    const s = x.id === x.rootId ? shownState(asTask(x)) : { text: statusText(asTask(x)), tone: statusTone(asTask(x)), check: false };
    return `<span class="tk-state tk-tone-${s.tone}"><b>${esc(s.text)}</b></span>`;
  }

  /** One AI of the task beside the page: what goes on, what it was asked, gave and got. */
  function peekHtml(x: TaskView): string {
    const root = tasks.get(x.rootId) ?? x;
    const qa = isQaRole(x.role);
    const s = noted(x);
    const mine = movesOf(asTask(root), family(root.id).map(asTask)).filter((m) => m.kind !== "final" && (m.from === x.id || m.to === x.id));
    const goalKey = `pk-goal:${x.id}`;
    const rounds = qa ? root.qa.filter((r) => r.kinds.includes(qaKindOf(x.role))).reverse() : [];
    const live = liveOf(x);
    const stand = x.id === root.id ? standHtml(x) : "";
    const need = needHtml(x).replace(/data-act="/g, `data-for="${esc(x.id)}" data-act="`);
    const now = `${stand}${live ? `<p class="tv-live">${esc(live)}</p>` : ""}${need}`;
    return `<header><div class="tk-head-row"><span class="tk-crumb">${esc(t(`task.role.${x.role}`))} · ${esc(profileLabel(x))}${x.model ? ` · ${esc(x.model)}` : ""}</span>
        <span class="tk-head-tools">${x.id === sel ? "" : `<button type="button" class="ghost tk-btn" data-open="${esc(x.id)}">${icons.zoomFit(12)} ${esc(t("task.peek.open"))}</button>`}<button type="button" class="icon ghost" data-peek-close title="${esc(t("task.peek.close"))}" aria-label="${esc(t("task.peek.close"))}">${icons.close(14)}</button></span></div>
        <h2>${esc(qa || x.id === root.id ? `${t(`task.role.${x.role}`)}` : x.title)}</h2>
        <div class="tk-head-meta">${tone(s.text, s.tone)}${taskClock(asTask(x)) ? `<span>${esc(`${t("task.time.worked")} ${taskClock(asTask(x))}`)}</span>` : ""}${x.finishedAt ? `<span>${esc(t("task.team.endedAt", { time: dayTime(x.finishedAt) }))}</span>` : ""}</div></header>
      <div class="tk-peek-body tk-text">
        ${now.trim() ? section(t("task.peek.now"), now) : ""}
        ${qa ? section(t("task.peek.rounds"), rounds.map((r, i) => roundHtml(root, { ...r, kinds: [qaKindOf(x.role)], carried: [], verify: undefined }, i === 0)).join("")) : section(t("task.sec.result"), x.report ? resultHtml(x) : `<p class="tk-hint">${esc(t("task.peek.noResult"))}</p>`)}
        ${qa ? "" : section(t("task.team.goes", { n: String(runsOf(asTask(x)).length) }), runsHtml(x))}
        ${qa || !x.goal ? "" : section(t("task.peek.job"), `<div class="msg-body md">${renderMarkdown(x.goal)}</div>${x.doneCriteria.length ? `<h4>${esc(t("task.sec.done"))}</h4>${list(x.doneCriteria)}` : ""}`, goalKey, !x.report && x.id !== root.id)}
        ${mine.length ? section(t("task.peek.moves"), movesHtml(mine.slice(-40), collab, `pk:${x.id}`, x.id)) : ""}
      </div>`;
  }
  let peeking = "";
  function renderPeek(): void {
    const x = peek && view === "task" ? tasks.get(peek) : undefined;
    if (!x || x.rootId !== tasks.get(sel ?? "")?.rootId) peek = null;
    peekEl.classList.toggle("hidden", !peek);
    peekEl.setAttribute("aria-label", t("task.peek.title"));
    if (!peek || !x) return void (peekEl.innerHTML = peeking = "");
    // Nobody loses the answer they are writing, nor the place they read at.
    if (peeking === x.id && peekEl.contains(document.activeElement) && document.activeElement!.matches("input, textarea, select")) return;
    const top = peeking === x.id ? (peekEl.querySelector(".tk-peek-body")?.scrollTop ?? 0) : 0;
    peekEl.innerHTML = peekHtml(x);
    peekEl.querySelector(".tk-peek-body")!.scrollTop = top;
    peeking = x.id;
  }
  function openPeek(id: string | null): void {
    const was = peek;
    peek = id;
    renderDrawer();
    if (id) peekEl.focus({ preventScroll: true });
    else if (was) bodyEl.querySelector<HTMLElement>(`[data-peek="${CSS.escape(was)}"]`)?.focus();
  }
  /** Lines of the map: of the card somebody points at, else of the one that is open. */
  function links(id: string | null = peek): void {
    const map = bodyEl.querySelector<HTMLElement>(".cb-map");
    if (map) drawLinks(map, id);
  }
  for (const type of ["pointerover", "focusin"] as const)
    bodyEl.addEventListener(type, (e) => {
      const node = (e.target as Element).closest<HTMLElement>(".cb-node");
      if (node || (e.target as Element).closest(".cb-map")) links(node?.dataset.node ?? peek);
    });
  bodyEl.addEventListener("pointerout", (e) => { if ((e.target as Element).closest(".cb-map") && !(e.relatedTarget as Element | null)?.closest?.(".cb-map")) links(); });
  new ResizeObserver(() => links()).observe(bodyEl);

  function loadTab(x: TaskView, fresh = false): void {
    const tab = tabOf(x);
    if (tab === "chat") void chat.load(x.id);
    else progress.load(x.id, tab === "team" ? "info" : tab, fresh);
  }
  let drawnFor = "";
  function renderDrawer(reset = false): void {
    deps.stageHost.classList.toggle("open", drawerOpen);
    place();
    if (!drawerOpen) return;
    const say = d<HTMLFormElement>("[data-say]");
    if (view !== "task") {
      renderPeek();
      say.classList.add("hidden");
      bodyEl.classList.remove("is-chat", "is-diff");
      deps.stageHost.classList.toggle("is-new", view === "new");
      bodyEl.classList.toggle("is-form", view === "usage" || view === "project" || view === "decisions" || view === "memory");
      d("[data-head]").innerHTML = `<div class="tk-head-row"><h2>${esc(view === "project" ? t("project.settingsOf", { name: projectName(setupOf) }) : view === "issue" ? issues.title() : view === "new" ? "" : t(view === "usage" ? "task.use.title" : view === "memory" ? "task.mem.title" : "task.dec.title"))}</h2><button type="button" class="icon ghost" data-close title="${esc(t("task.close"))}" aria-label="${esc(t("task.close"))}">${icons.close(14)}</button></div>`;
      if (view === "starting" && starting) {
        if (first.parentElement !== bodyEl) bodyEl.replaceChildren(first);
        renderUnsentNew();
      } else if (view === "new") {
        renderUnsentNew();
        if (composerEl.parentElement !== bodyEl) bodyEl.replaceChildren(composerEl);
      } else if (view === "issue") {
        if (issues.detail.parentElement !== bodyEl) bodyEl.replaceChildren(issues.detail);
        if (reset) bodyEl.scrollTop = 0;
      } else if (view === "decisions") {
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
    const anew = reset || drawnFor !== x.id;
    const top = anew ? 0 : bodyEl.scrollTop;
    const read = new Map([...d("[data-head]").querySelectorAll<HTMLElement>("[data-keep-scroll]")].map((el) => [el.dataset.keepScroll, el.scrollTop]));
    d("[data-head]").innerHTML = headHtml(x);
    for (const el of d("[data-head]").querySelectorAll<HTMLElement>("[data-keep-scroll]")) el.scrollTop = read.get(el.dataset.keepScroll) ?? 0;
    if (anew) loadTab(x, true);
    bodyEl.dataset.task = x.id;
    bodyEl.classList.remove("is-form");
    deps.stageHost.classList.remove("is-new");
    bodyEl.classList.toggle("is-chat", tabOf(x) === "chat");
    bodyEl.classList.toggle("is-diff", tabOf(x) === "changes");
    if (tabOf(x) === "chat") chat.paint(x, anew);
    else {
      const focus = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-node]");
      const at = focus && bodyEl.contains(focus) ? focus.dataset.node! : "";
      bodyEl.innerHTML = tabHtml(x);
      bodyEl.scrollTop = top;
      if (at) bodyEl.querySelector<HTMLElement>(`[data-node="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
      if (tabOf(x) === "team") links();
    }
    renderPeek();
    // A reviewer is briefed by Drift only, so nobody steers its verdict.
    say.classList.toggle("hidden", isQaRole(x.role) || Boolean(x.archived));
    const clip = d("[data-say-attach]");
    clip.title = t("task.new.attach");
    clip.setAttribute("aria-label", t("task.new.attach"));
    clip.classList.toggle("on", Boolean(sayFiles.get(x.id)?.length));
    const answering = x.waitingFor === "question";
    sayEl.placeholder = t(answering ? "task.input.answer" : "task.input.instruct");
    sayEl.setAttribute("aria-label", sayEl.placeholder);
    const stop = d("[data-say-stop]");
    stop.textContent = t(x.status === "checking" ? "task.follow.pause" : "task.act.pause");
    stop.classList.toggle("hidden", isSettled(x.status) || x.status === "paused");
    const how = d("[data-say-how]");
    const choice = x.id === x.rootId && !x.archived ? `<button type="button" class="tk-btn ghost" data-say-mode aria-haspopup="menu" aria-label="${esc(`${t("task.mode")}: ${t(x.mode ? `task.mode.${x.mode}` : "task.mode.project")}`)}">${esc(t(x.mode ? `task.mode.${x.mode}` : "task.mode.project"))}${icons.chevronDown(12)}</button>` : "";
    if (how.dataset.was !== choice && !how.contains(document.activeElement)) {
      how.innerHTML = choice;
      how.dataset.was = choice;
    }
    d("[data-say-note]").textContent = sayFiles.get(x.id)?.length ? t("task.new.attached", { n: String(sayFiles.get(x.id)!.length) }) : x.tellMode ? t("task.chat.tellMode") : "";
    if (drawnFor !== x.id) {
      sayEl.value = drafts.get(x.id) ?? "";
      growSay();
    } else if (sayBox.classList.contains("is-open") !== sayOpen()) growSay();
    drawnFor = x.id;
    renderInstructions(x);
    showSending(x.id);
    loadImages();
    void loadUsage(x);
  }

  /** Files to go with the next message, per task. */
  const sayFiles = new Map<string, string[]>();
  const controls = new SendRequests();
  type Intent = "auto" | "now" | "after";
  const intents = new Map<string, Intent>();
  const intent = d<HTMLSelectElement>("[data-intent]");
  const queue = d("[data-queue]");
  const timing = d(".tk-timing");
  const receipts = new Map<string, Receipt>();
  let drawnQueue = "";

  function showTiming(x: TaskView): void {
    timing.hidden = x.role !== "lead" || isFinished(x.status) ||
      !(x.status === "checking" || sayEl.value.trim() || sayFiles.get(x.id)?.length || intents.has(x.id));
  }
  function renderInstructions(x: TaskView): void {
    const lead = x.role === "lead";
    const reviewing = x.status === "checking";
    // What is said to an open question is its answer: it does not wait for the end of the turn.
    const answering = !reviewing && x.waitingFor === "question";
    if (answering || (!reviewing && intents.get(x.id) === "now")) intents.delete(x.id);
    showTiming(x);
    timing.querySelector("span")!.textContent = t("task.follow.mode");
    const choices = (reviewing ? ["auto", "now"] : answering ? ["auto"] : ["auto", "after"]).map(mode =>
      `<option value="${mode}">${esc(t("task.follow." + (mode === "auto" && reviewing ? "queue" : mode)))}</option>`).join("");
    if (intent.dataset.was !== choices) {
      intent.innerHTML = choices;
      intent.dataset.was = choices;
    }
    intent.value = reviewing && intents.get(x.id) === "after" ? "auto" : intents.get(x.id) ?? "auto";
    // Beside the conversation itself they stand here.
    const unsent = tabOf(x) === "chat" ? "" : outbox.of(x.id).map(unsentHtml).join("");
    const html = unsent + (lead ? queueHtml(x.activeFollowUp, x.followUps) : "");
    if (queue.dataset.task !== x.id || drawnQueue !== html) {
      drawnQueue = html;
      queue.innerHTML = html;
      queue.dataset.task = x.id;
    }
    const ack = receipts.get(x.id);
    const event = x.events.at(-1);
    const status = event?.type === "progress:status" && (!ack || x.instructionIds?.at(-1) === ack.requestId);
    d("[data-receipt]").textContent = status ? [statusText(asTask(x)), taskClock(asTask(x)), liveOf(x)].filter(Boolean).join(" · ")
      : receiptText(x, ack);
  }
  intent.addEventListener("change", () => {
    if (!sel) return;
    if (intent.value === "auto") intents.delete(sel);
    else intents.set(sel, intent.value as Intent);
  });
  function showSending(id: string): void {
    const busy = controls.busy(id);
    for (const button of queue.querySelectorAll("button")) button.disabled = busy;
    d("[data-say-send]").textContent = t("task.input.send");
  }
  async function control(id: string, options: InstructionOptions, text: string, started: number): Promise<boolean> {
    const x = tasks.get(id);
    if (!x || x.archived || isQaRole(x.role) || sel !== id) return false;
    const requestId = controls.begin(id, text, [], options);
    if (!requestId) return false;
    showSending(id);
    const mark = sendTiming("instruct", started);
    let success = false;
    try {
      mark("ipc");
      const result = await api.instruct(id, text, [], requestId, options, askedNow().stamp);
      mark("reply");
      if ("error" in result) {
        showToast(t("task.act.failed"), "error", { detail: result.error === "not_ready" ? t("task.follow.changed") : errorLine(result.error) });
        return false;
      }
      success = true;
      if (options.mode === "cancel" && x.followUps?.find(f => f.id === options.id)?.requestId === receipts.get(id)?.requestId)
        receipts.delete(id);
      return true;
    } catch {
      showToast(t("task.act.failed"), "error");
      return false;
    } finally {
      controls.finish(id, success);
      if (sel === id) renderDrawer();
    }
  }
  queue.addEventListener("click", async e => {
    const button = (e.target as Element).closest<HTMLButtonElement>("[data-follow]");
    const id = sel;
    if (!id || !button || queue.dataset.task !== id || button.disabled) return;
    const item = tasks.get(id)?.followUps?.find(f => f.id === button.dataset.item && f.revision === Number(button.dataset.revision));
    if (!item) return showToast(t("task.follow.changed"), "error");
    const target = { id: item.id, revision: item.revision };
    if (button.dataset.follow === "cancel") {
      if (await askFsConfirm({ title: t("task.follow.cancel"), body: item.text || item.files?.map(f => f.name).join(", ") || "", okLabel: t("task.follow.cancel"), cancelLabel: t("files.dialogCancel"), danger: true }))
        await control(id, { mode: "cancel", ...target }, "", performance.now());
      return;
    }
    const dialog = document.createElement("dialog");
    dialog.className = "tk-follow-edit";
    dialog.innerHTML = `<form><label>${esc(t("task.follow.edit"))}<textarea rows="6" required></textarea></label>
      <button type="button" class="ghost">${esc(t("files.dialogCancel"))}</button>
      <button type="submit" class="primary">${esc(t("task.save"))}</button></form>`;
    const input = dialog.querySelector("textarea")!;
    input.value = item.text;
    const submit = dialog.querySelector<HTMLButtonElement>("[type=submit]")!;
    const updateSubmit = () => { submit.disabled = input.readOnly || !input.value.trim(); };
    input.addEventListener("input", updateSubmit);
    updateSubmit();
    dialog.oncancel = event => { if (input.readOnly) event.preventDefault(); };
    dialog.querySelector("button")!.onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    dialog.querySelector("form")!.onsubmit = async event => {
      event.preventDefault();
      if (!input.value.trim() || input.readOnly) return;
      input.readOnly = true;
      dialog.querySelector("button")!.disabled = true;
      updateSubmit();
      if (await control(id, { mode: "edit", ...target }, input.value.trim(), event.timeStamp)) dialog.close();
      input.readOnly = false;
      dialog.querySelector("button")!.disabled = false;
      updateSubmit();
    };
    document.body.append(dialog);
    dialog.showModal();
  });
  d("[data-say-how]").addEventListener("click", (e) => {
    const at = (e.target as HTMLElement).closest<HTMLElement>("[data-say-mode]");
    const id = sel;
    if (!at || !id) return;
    const x = tasks.get(id);
    void askMode(at, x?.mode, settings && x ? settingsFor(settings, projectOf(x)).policy : undefined).then((mode) => {
      if (!mode || mode === tasks.get(id)?.mode) return at.focus();
      void api.edit(id, { mode }).then((r) => {
        say(r);
        // What was not taken must not look chosen.
        const how = d("[data-say-how]");
        const focused = how.contains(document.activeElement) || document.activeElement === document.body;
        delete how.dataset.was;
        (document.activeElement as HTMLElement | null)?.blur();
        renderDrawer();
        if (focused) how.querySelector<HTMLElement>("[data-say-mode]")?.focus();
      });
    });
  });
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
    for (const img of deps.stageHost.querySelectorAll<HTMLImageElement>("img[data-img]")) {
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
        for (const el of deps.stageHost.querySelectorAll<HTMLImageElement>("img[data-img]")) if (el.dataset.img === key) el.src = r.dataUrl;
      });
    }
  }

  async function openEvidence(taskId: string, file: string): Promise<void> {
    const r = await api.evidence(taskId, file);
    if ("error" in r) {
      const root = tasks.get(taskId)?.rootId;
      if (root) void api.act("check", root);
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

  /** Something that costs the AI's time and is asked for by a button. */
  const askedNow = (): { requestId: string; stamp: RequestStamp } => ({ requestId: crypto.randomUUID(), stamp: { createdAt: Date.now(), sentAt: Date.now(), ...host } });
  async function act(action: string, id: string): Promise<void> {
    const x = tasks.get(id);
    if (!x) return;
    // As it stood when the button was pressed, not when the question after it was answered.
    const seen = pressedFor(action, asTask(x), asTask(tasks.get(x.rootId) ?? x));
    if (action === "board") {
      aside();
      return showOnBoard(id);
    }
    if (action === "git") return deps.openGit(x.cwd);
    const ext = x.origin?.ext;
    if (action === "share" && x.origin?.kind !== "ext") return openShareSheet(x, () => renderDrawer());
    if (ext && (action === "share" || action === "ext-report")) return openIssueSheet(window.cursorTerm.issues, x.id, ext.service);
    if (ext && action === "ext-look") return void issues.look(ext);
    if (ext && action === "ext-open") return void (ext.url && (await window.cursorTerm.openExternal(ext.url)));
    if (action === "ext-again" || action === "ext-drop") {
      const push = issues.view()?.pushes.filter((p) => p.taskId === x.id).at(-1);
      if (push) await window.cursorTerm.issues.call("settle", push.id, action === "ext-again");
      return;
    }
    if (action === "ext-unlink") {
      if (!(await askFsConfirm({ title: t("ext.unlink"), body: t("ext.unlinkBody"), okLabel: t("ext.unlink"), cancelLabel: t("files.dialogCancel") }))) return;
      const r = await window.cursorTerm.issues.call("part", x.id);
      if ("error" in r) showToast(t("task.act.failed"), "error", { detail: issueError(r.error) });
      return;
    }
    if (START_HOW.includes(action as StartHow)) {
      const how = waitView(asTask(x), list_())?.how.find((h) => h.id === action);
      if (how?.confirm && !(await askFsConfirm({ title: how.label, body: how.confirm, okLabel: how.label, cancelLabel: t("files.dialogCancel") }))) return;
    }
    if (action === "tidy" && !(await askFsConfirm({ title: t("task.act.tidy"), body: t("task.env.tidyConfirm"), okLabel: t("task.act.tidy"), cancelLabel: t("files.dialogCancel"), danger: true }))) return;
    if (action === "cancel") {
      const ok = await askFsConfirm({ title: t("task.cancelTitle"), body: t("task.cancelConfirm"), okLabel: t("task.cancelTitle"), cancelLabel: t("files.dialogCancel"), danger: true });
      if (!ok) return;
    }
    const again = ["retry", "recheck", "fix"].includes(action);
    const r = await api.act(action as TaskAction, id, { ...(seen === undefined ? {} : { seen }), ...(again ? askedNow() : {}) });
    if ("error" in r) {
      showToast(t("task.act.failed"), "error", { detail: r.error === "other_reason" ? t("task.how.changed") : errorLine(r.error) });
      return;
    }
    if (action === "session") {
      const card = (r as { cardId?: string }).cardId;
      if (card) {
        goTo(x);
        aside();
        views.show("board");
        deps.showSessionCard(card);
      }
    }
    if (action === "archive") {
      dropCards(id);
      if (sel && tasks.get(sel)?.rootId === id) close();
    }
  }

  async function handoff(id: string, profileId: string): Promise<void> {
    const p = settings?.profiles.find((k) => k.id === profileId);
    const x = tasks.get(id);
    if (!p || !x) return;
    const ok =
      !x.sessions.length ||
      (await askFsConfirm({ title: t("task.act.handoff"), body: t("task.handoff.confirm", { name: p.label }), okLabel: t("task.handoff.ok"), cancelLabel: t("files.dialogCancel") }));
    const r = ok ? await api.handoff(id, profileId, askedNow()) : null;
    if (r && "error" in r) showToast(t("task.act.failed"), "error", { detail: errorLine(r.error) });
    renderDrawer();
  }
  async function setGit(id: string, git: string): Promise<void> {
    const x = tasks.get(id);
    if (!x || !settings) return;
    const { level } = gitStanding(settings, asTask(x));
    const more = looserGit(git as GitLevel, level);
    const names = { from: t(`task.opt.git.${level}`), to: t(`task.opt.git.${git}`) };
    const ok = await askFsConfirm({ title: t(more ? "task.git.raise" : "task.git.lower"), body: `${t("task.git.fromTo", names)}\n${t(more ? "task.git.raiseBody" : "task.git.lowerBody")}`, okLabel: t("task.git.apply"), cancelLabel: t("files.dialogCancel"), danger: more });
    // Turned down: that is an answer, too, and is written down.
    say(await api.edit(id, { git: ok ? git : level }));
    renderDrawer();
  }
  deps.stageHost.addEventListener("change", (e) => {
    const el = e.target as HTMLSelectElement;
    if (el.dataset.setGit) {
      el.blur();
      return void setGit(el.dataset.setGit, el.value);
    }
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
        if (view === "project" && setupOf === dir) {
          // Only the closed lines are drawn anew: the fields keep what is being typed.
          const fresh = document.createElement("template");
          fresh.innerHTML = projectSettingsHtml(s, dir, true);
          for (const g of fresh.content.querySelectorAll<HTMLElement>("[data-pj-group]")) bodyEl.querySelector(`[data-pj-group="${g.dataset.pjGroup}"] > summary`)?.replaceChildren(...g.querySelector("summary")!.childNodes);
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
    if (goalEl.value.trim() || criteriaEl.value.trim() || files.length) goals.set(project, { text: goalEl.value, criteria: criteriaEl.value, files, ...(origin ? { origin } : {}) });
    else goals.delete(project);
    try {
      localStorage.setItem(PLACE_KEY, JSON.stringify({ open: Object.fromEntries([...openIn].filter(([, id]) => id)), criteria: Object.fromEntries([...goals].map(([dir, g]) => [dir, g.criteria ?? ''])), goals: Object.fromEntries([...goals].filter(([, g]) => g.text || g.criteria).map(([dir, g]) => [dir, g.text])), says: Object.fromEntries([...drafts].filter(([id, text]) => text.trim() && (!arrived || tasks.has(id) || id.startsWith("new:"))).slice(-50).map(([id, text]) => [id, text])) }));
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
    // Written before the project was chosen: it goes along.
    // What came from another project's request stays where it is.
    if (left && !project && !(left.origin && folder && folder !== "-" && folder !== dir) && !goals.has(dir)) {
      goals.set(dir, left);
      goals.delete(project);
    }
    goalEl.value = goals.get(dir)?.text ?? "";
    restoreCriteria(goals.get(dir)?.criteria);
    files = goals.get(dir)?.files ?? [];
    origin = goals.get(dir)?.origin;
    mode = picked = null;
    growGoal();
    project = dir;
    other = null;
    picker.reset();
    worktree = null;
    kind = "";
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
      else if (view === "task" || view === "starting" || view === "project" || view === "issue") close();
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
    else if (el.matches("[data-receive]")) { if (sel) deps.remote?.receive(sel); }
    else if (el.matches("[data-wide]")) {
      wide = !wide;
      renderDrawer();
      renderList();
    } else if (el.matches("[data-menu]") && sel) void chatMenu(tasks.get(sel)!.rootId, el);
    else if (el.dataset.cbOnly !== undefined) {
      movesOnly = el.dataset.cbOnly as MoveGroup | "";
      renderDrawer();
    } else if (el.dataset.tab && sel) {
      tabs.set(sel, el.dataset.tab as Tab);
      renderDrawer(true);
      d<HTMLElement>(`[data-head] [data-tab="${el.dataset.tab}"]`)?.focus();
    } else if (el.matches("[data-parallel]")) deps.openSettings("parallel");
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
    else if (el.matches("[data-peek-close]")) openPeek(null);
    else if (el.dataset.peek) openPeek(peek === el.dataset.peek ? null : el.dataset.peek === sel && tabOf(tasks.get(sel)!) !== "team" ? null : el.dataset.peek);
    else if (el.dataset.open) open(el.dataset.open);
    else if (el.dataset.web && sel) void web(el.dataset.web, sel, el.dataset.port);
    else if (el.dataset.act && sel) void act(el.dataset.act, el.dataset.for ?? sel);
    else if (el.dataset.retryConditions && el.dataset.retryConditions === sel) {
      const root = tasks.get(sel);
      const request = root && retryConditions(asTask(root), getLocale() === "ko");
      if (request) {
        if (!sayEl.value.includes(request)) sayEl.value = [sayEl.value, request].filter(Boolean).join("\n\n");
        sayEl.dispatchEvent(new Event("input"));
        sayEl.focus();
      }
    }
    else if (el.dataset.evidence) void openEvidence(el.dataset.task ?? sel ?? "", el.dataset.evidence);
    else if (el.dataset.attached && sel) void api.openOutput(sel, el.dataset.attached);
    else if (el.dataset.file && sel) {
      const f = el.dataset.file;
      const from = tasks.get((peekEl.contains(el) && peek) || sel)!;
      if (/^https?:\/\//.test(f)) void window.cursorTerm.openExternal(f);
      else {
        aside();
        deps.openFile(/^([A-Za-z]:|[\\/])/.test(f) ? f : `${from.cwd}/${f}`);
      }
    } else if (el.dataset.gitKeep) {
      const id = el.dataset.gitKeep;
      if (settings) void api.edit(id, { git: gitStanding(settings, asTask(tasks.get(id)!)).level }).then(say);
    } else if (el.dataset.gitCap && sel) {
      if (el.dataset.gitCap === "global") deps.openSettings("git");
      else setUp(projectOf(asTask(tasks.get(sel)!)));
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
      if (el.dataset?.key) {
        // Opening a new <details open> also emits toggle. Only remember user changes.
        if (el.dataset.default === undefined || toggled.has(el.dataset.key) || el.open !== (el.dataset.default === "true"))
          toggled.set(el.dataset.key, el.open);
        // The whole record is long: it is put together when somebody opens it.
        if (el.dataset.key.startsWith("flow:") && el.open && !el.querySelector(".tp-tools")) {
          progress.load(el.dataset.key.slice(5), "flow", true);
          renderDrawer();
        }
      }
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
  /** One line until it is used. What is read above it stays where it is, and the end of a chat stays in view. */
  const sayBox = d("[data-say-box]");
  let saying = false;
  const sayOpen = (): boolean => saying || Boolean(sayEl.value) || Boolean(sel && sayFiles.get(sel)?.length);
  const growSay = (): void => {
    const top = bodyEl.scrollTop;
    const end = bodyEl.classList.contains("is-chat") && bodyEl.scrollHeight - top - bodyEl.clientHeight < 8;
    sayBox.classList.toggle("is-open", sayOpen());
    sayBox.classList.toggle("is-used", saying);
    // Never more than the head, its own row of buttons and two lines to read leave: the send button stays in the window.
    const say = sayBox.closest<HTMLElement>(".tk-say")!;
    const left = deps.stageHost.clientHeight - d(".tk-head").offsetHeight - (say.offsetHeight - sayEl.offsetHeight) - 48;
    const room = Math.max(40, Math.min(left, saying ? fieldRoom(deps.stageHost, 0.4, 96, 360) : 92));
    sayEl.style.setProperty("--room", `${room}px`);
    growField(sayEl, room);
    sayBox.classList.toggle("is-empty", !sayEl.value.trim() && !(sel && sayFiles.get(sel)?.length));
    bodyEl.scrollTop = end ? bodyEl.scrollHeight : top;
  };
  sayEl.addEventListener("focus", () => { saying = true; growSay(); });
  let pressed = false;
  window.addEventListener("pointerdown", () => { pressed = true; }, true);
  for (const k of ["pointerup", "pointercancel"]) window.addEventListener(k, () => { pressed = false; }, true);
  sayBox.addEventListener("focusout", () => {
    const rest = (): void => {
      // A menu of its own, a file dialog and another window do not end the writing.
      if (sayBox.contains(document.activeElement) || !document.hasFocus() || document.querySelector(".ch-menu")) return;
      saying = false;
      growSay();
    };
    // Nothing moves away under a pressed button: what was clicked gets its click first.
    if (pressed) window.addEventListener("pointerup", () => setTimeout(rest, 0), { once: true, capture: true });
    else setTimeout(rest, 0);
  });
  sayEl.addEventListener("input", () => {
    if (sel) {
      drafts.set(sel, sayEl.value);
      const x = tasks.get(sel);
      if (x) showTiming(x);
    }
    growSay();
  });
  bindSend(d<HTMLFormElement>("[data-say]"), sayEl, started => {
    const text = sayEl.value.trim();
    const id = sel;
    const x = id ? tasks.get(id) : undefined;
    if (!id || !x || isQaRole(x.role) || x.archived) return;
    const extra = sayFiles.get(id) ?? [];
    if (!text && !extra.length) return;
    const mode = x.role === "lead" && !isFinished(x.status) ? intents.get(id) ?? "auto" : "auto";
    intents.delete(id);
    drafts.delete(id);
    sayFiles.delete(id);
    sayEl.value = "";
    const item = outbox.add(id, text, extra, { kind: "say", mode });
    const mark = sendTiming("instruct", started);
    marks.set(item.id, mark);
    mark("ipc");
    growSay();
    if (tabOf(x) === "chat") bodyEl.scrollTop = bodyEl.scrollHeight;
    if (extra.length) renderDrawer();
  });
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !drawerOpen || deps.stageHost.classList.contains("hidden")) return;
    // It closes the window in front, not what lies behind it.
    if (document.querySelector(".modal-backdrop:not(.hidden)")) return;
    if (!deps.stageHost.contains(document.activeElement)) return;
    if (peek) return openPeek(null);
    close();
  });

  // ── other views of the same tasks (tasks-views.ts) ────────────────────

  const viewAnswers = wireDecisions(deps.viewStage, api, {
    taskOf: (id) => decisions.find((d) => d.id === id)?.taskId,
    onSession: (id) => void act("session", id),
    onStarted: (id) => open(id, wide),
  });
  const views = mountTaskViews({
    ...(deps.remote ? { only: ["home", "work", "results"] as const, store: localStorage } : {}),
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
        write();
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
    issues,
    space: mountSpace({ api, roots, family, asTask, who: profileLabel, status: noted, live: liveOf, sessions: deps.sessions, projectName, redraw: () => views.render() }),
    live: liveOf,
    startBy: (x) => waitView(asTask(x), list_())?.how[0]?.id ?? "",
    selected: () => (drawerOpen && view === "task" ? sel : null),
    open: (id) => open(id, false),
    act: (action, id) => void act(action, id),
    example(goal) {
      write();
      goalEl.value = goal;
      restoreCriteria();
      growGoal();
      renderComposer();
      goalEl.focus();
      goalEl.setSelectionRange(goal.length, goal.length);
    },
  });
  const side = mountProjectSide({ api, roots, family, settings: () => settings, tokens: (dir) => usageView.tokensOfProject(dir), ...(deps.remote ? { git: async () => ({ repo: false }) as import("../../electron/git-changes").GitChanges } : {}), redraw: () => views.render() });
  // Next to an open drawer the views stay readable instead of running under it.
  const fitViews = (): void => {
    const w = !deps.stageHost.classList.contains("is-wide") && deps.stageHost.classList.contains("open") && !deps.stageHost.classList.contains("hidden") ? deps.stageHost.offsetWidth + 10 : 0;
    // Too little left to read: then the drawer lies over them, and they keep their lines.
    const left = (deps.stageHost.parentElement?.clientWidth ?? 0) - w;
    deps.viewStage.style.marginRight = deps.viewBar.style.marginRight = `${left < 300 ? 0 : w}px`;
  };
  // Another width breaks the lines anew, another height leaves other room: the fields follow the panel.
  let fitted = "";
  new ResizeObserver(() => {
    fitViews();
    const size = `${deps.stageHost.offsetWidth}x${deps.stageHost.offsetHeight}`;
    if (size === fitted) return;
    fitted = size;
    growSay();
    growGoal();
  }).observe(deps.stageHost);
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
    const last = isRoot && !reviewPending(x) ? reviewNow(asTask(x)) : null;
    const old = isRoot && reviewPending(x) ? qaShort(x) : null;
    const doing = liveOf(x);
    const why = doing || note.split("\n")[0]!;
    const plan = doing ? planLine(freshLive(x.id)) : "";
    body.innerHTML = `
      <div class="task-card-top"><span class="tk-pill tk-${tn}">${esc(text)}</span><span class="task-card-who">${esc(`${t(`task.role.${x.role}`)} · ${profileLabel(x)}`)}</span><time>${esc(taskClock(asTask(x)))}</time></div>
      <p class="task-card-why${doing ? " is-live" : ""}">${esc(plain(why))}</p>
      <div class="task-card-foot">
        ${plan ? `<small>${esc(plan)}</small>` : ""}
        ${kids.length ? `<span class="tk-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${p.total}" aria-valuenow="${p.done}"><i style="width:${Math.round((p.done / p.total) * 100)}%"></i></span><small>${p.done}/${p.total}</small>` : ""}
        ${last?.verify && verifyFailed(last) ? ((s) => `<span class="tk-mini tk-${s.tone}" title="${esc(`${s.text}: ${s.why}`)}">${esc(t("task.qa.verify"))} ${s.tone === "bad" ? "✕" : "?"}</span>`)(checksSaid(last.verify)) : ""}
        ${old ? `<span class="tk-mini tk-${old.tone}">${esc(old.text)}</span>` : last && last.verdict !== "skipped" ? [...last.carried, ...last.kinds].map((k) => { const v = last.carried.includes(k) ? "pass" : kindVerdictOf(asTask(x), last, k); return `<span class="tk-mini tk-${verdictTone(v)}" title="${esc(t(`task.verdict.${v}`))}">${esc(t(`task.role.qa-${k}`))} ${v === "pass" ? "✓" : v === "fail" ? "✕" : v === "running" ? "…" : v === "stopped" ? "–" : "?"}</span>`; }).join("") : ""}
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
    twins = null;
    accounts = p.accounts;
    decisions = p.decisions;
    heardHost(p.requests);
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
      for (const x of r.tasks) {
        tasks.set(x.id, x);
        outbox.seen(x.id, (id) => takenOver(x, id));
        if (x.requestId) for (const i of outbox.open()) if (i.id === x.requestId) outbox.seen(i.lane, () => true);
      }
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
    for (const root of p.roots) {
      for (const x of root.tasks) if (x.requestId && x.id === x.rootId) connectChat(x.requestId, x.id);
    }
    renderList();
    if (left) {
      if (sel) openIn.set(left, sel);
      close();
      showToast(t("space.movedTo", { name: projectName(left) }), "ok");
      return deps.onChange();
    }
    // A redraw would close the list of AIs under the user's hand.
    if (view === "usage" || view === "memory" || view === "project" || document.activeElement?.matches("[data-handoff], [data-set-project], [data-set-git], [data-out-compare]")) return deps.onChange();
    issues.tasksChanged();
    if (view === "new" || view === "issue") return deps.onChange();
    if (view === "task" && sel && tasks.has(sel) && tabOf(tasks.get(sel)!) !== "chat" && held()) {
      owed = true;
      return deps.onChange();
    }
    // Nor may it take the field away someone is writing an answer in.
    const writing = document.activeElement?.closest<HTMLElement>("[data-dec-say]") ? document.activeElement.closest<HTMLElement>("[data-decision]")?.dataset.decision : undefined;
    renderDrawer();
    if (writing) {
      const field = bodyEl.querySelector<HTMLTextAreaElement>(`[data-decision="${CSS.escape(writing)}"] [data-dec-say] textarea`);
      field?.focus();
      field?.setSelectionRange(field.value.length, field.value.length);
    }
    deps.onChange();
  }

  /** `fill`: in the middle, or beside what is there. Without it as it was. */
  function open(taskId: string, fill = wide): void {
    if (!tasks.has(taskId)) return;
    wide = fill;
    if (sel && sayEl.value) drafts.set(sel, sayEl.value);
    if (sel !== taskId) envLogs.clear();
    peek = null;
    sel = taskId;
    view = "task";
    drawerOpen = true;
    deps.onOpenDrawer();
    renderDrawer(true);
    renderList();
    // Others change files too: is the verdict still about what is there?
    const root = tasks.get(tasks.get(taskId)!.rootId);
    if (root && (root.status === "done" || root.status === "waiting") && root.qa.length) void api.act("check", root.id);
  }
  function close(): void {
    drawerOpen = false;
    envLogs.clear();
    peek = null;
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
        if (tab === "chat" || tab === "changes" ? stirred.has(x.id) || tab === "changes" : freshLive(x.id)?.plan && stirred.has(x.id)) loadTab(x);
        else if (tab === "chat" || !held()) renderDrawer();
      }
      stirred.clear();
      renderList();
    }, 1000);
  });
  api.onFocus((id) => {
    deps.show();
    open(id, true);
  });
  renderComposer();
  renderList();
  const read = (): Promise<void> => api.state().then((s) => {
    services = s.services;
    settings = s.settings;
    agents = s.agents;
    signedOut = s.signedOut;
    missing = s.missing;
    hosts = s.hosts;
    accounts = s.accounts;
    decisions = s.decisions;
    heardHost(s.requests);
    live.clear();
    for (const [id, l] of Object.entries(s.live)) live.set(id, l);
    // Read again after a time without contact: what is not in it is gone.
    const still = new Set(s.tasks.map((x) => x.id));
    for (const id of [...tasks.keys()]) if (!still.has(id)) tasks.delete(id);
    const was = project;
    if (project && !projectsOf(s.tasks.filter((x) => x.role === "lead") as Task[], ownProjects(s.settings.projects)).some((p) => p.dir === project)) project = "";
    for (const x of s.tasks) {
      tasks.set(x.id, x);
      known.add(x.id);
      if (x.requestId && x.id === x.rootId) connectChat(x.requestId, x.id);
    }
    owners = null;
    if (!arrived && !goalEl.value && !criteriaEl.value && !files.length) {
      goalEl.value = goals.get(project)?.text ?? "";
      restoreCriteria(goals.get(project)?.criteria);
      growGoal();
    }
    renderComposer();
    if (!arrived || project !== was) views.projectChanged();
    if (!arrived) {
      arrived = true;
      const before = lastIn(project);
      if (before && !sel && !drawerOpen) open(before);
      // The task may never have reached the disk, or be deleted: the words stay with the user.
      const earlier = left.map((i): Unsent<Sent> => i.payload.kind === "new" || i.state === "accepted" || tasks.has(i.lane) ? i : { ...i, lane: `new:${i.id}`, state: "failed", error: "no_task", seen: false });
      left = [];
      outbox.resume(earlier, (i) => i.payload.kind === "new" ? [...tasks.values()].some((x) => x.requestId === i.id) : takenOver(tasks.get(i.lane) ?? ({} as TaskView), i.id),
        (i) => i.lane.startsWith("new:") || tasks.has(i.lane));
      const stuck = outbox.open().filter((i) => i.state === "failed");
      if (stuck.length) showToast(t("task.send.left", { n: String(stuck.length) }), "info", { detail: stuck.map((i) => i.text.split("\n")[0]!.slice(0, 80)).join("\n") });
    }
    renderList();
    for (const x of tasks.values()) {
      deps.board.refreshTask(x.id, cardTitle(x));
      outbox.seen(x.id, (id) => takenOver(x, id));
    }
    deps.onChange();
  });
  // Of a computer that has never answered nothing is known yet: `reload` is called when it does.
  const ready = deps.remote ? read().catch(() => undefined) : read();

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

  function compose(seed: TaskSeed): void {
    deps.show();
    // A task for another project than the one on screen goes there; what was being written here stays here.
    write(project && seed.cwd && allProjects().some((p) => p.dir === seed.cwd) ? seed.cwd : undefined);
    goalEl.value = seed.goal;
    restoreCriteria();
    origin = seed.origin;
    files = seed.files ?? [];
    if (seed.cwd) setFolder(seed.cwd);
    renderComposer();
    growGoal();
    goalEl.focus();
    const blank = seed.goal.indexOf("___");
    goalEl.setSelectionRange(Math.max(blank, 0), blank < 0 ? 0 : blank + 3);
    goalEl.scrollTop = 0;
  }

  const surface: Surface = {
    snapshot, roots, write,
    runtime: () => ({ settings, accounts, services, signedOut, canRun, useText }),
    refresh() {
      if (!active) return;
      renderList();
      if (view === "new" && !preparing) renderComposer();
    },
    chat(id, menu) {
      const root = tasks.get(id);
      if (!root) return;
      if (menu) return void chatMenu(id, menu);
      pickProject(projectOf(root), true);
      open(id, true);
    },
    menu: (dir, at) => void projectMenu(dir, at),
    enqueue(job: Launch) {
      const { input, text, files, criteria } = job;
      const dir = input.cwd ?? "";
      pickProject(dir, true);
      const back: Composed = { project: dir, files, criteria, policy: input.policy ?? {}, worktree: input.worktree ?? null, kind: input.kind ?? "", mode: input.mode ?? null, picked: null, other: null };
      const item = outbox.add(`new:${crypto.randomUUID()}`, text, files.map((f) => f.path), { kind: "new", input, back });
      wide = true;
      beginChat(item);
      return item.id;
    },
  };
  return {
    workspace(next) { bridge = next; return surface; },
    setActive(on) {
      active = on;
      views.setActive(on);
      place();
      if (!active) return;
      if (bridge) renderList();
      renderComposer();
      void api.state().then((s) => {
        agents = s.agents;
        signedOut = s.signedOut;
        missing = s.missing;
        hosts = s.hosts;
        settings = s.settings;
        services = s.services;
        accounts = s.accounts;
        owners = null;
        renderComposer();
        views.render();
        // What the general limits allow this task is said there.
        if (drawerOpen && view === "task" && sel && tasks.has(sel) && tabOf(tasks.get(sel)!) !== "chat" && !held()) renderDrawer();
      }).catch((err: unknown) => { if (!deps.remote) throw err; });
    },
    open,
    close,
    compose,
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
      issues.relabel();
      views.relabel();
      for (const x of tasks.values()) deps.board.refreshTask(x.id, cardTitle(x));
    },
    ready,
    async reload() {
      await read();
      if (sel && !tasks.has(sel)) close();
      else if (!held()) renderDrawer();
      views.render();
      outbox.wake();
    },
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
