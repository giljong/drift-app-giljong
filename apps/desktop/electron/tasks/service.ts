/** Connects the task engine to Electron: files, git, PTYs, the board and IPC. */
import { markOfSession } from "./first-words";
import { loginChecks } from "../ai-accounts";
import { gitGuard, gitRestrictions } from "./git-guard";
import { gitAction, gitDenied, gitMessage, type GitLevel } from "../../src/shared/git-policy";
import { settingsFor } from "../../src/shared/task-core";
import type { IpcMain } from "electron";
import { keepCommands, mergeSettings } from "../../src/shared/settings-merge";
import { cleanPreview } from "../../src/shared/preview";
import { devServers } from "./dev-servers";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { createLog } from "../support/log";
import {
  normalizeSettings,
  settingsFromDisk,
  AGENT_NAMES,
  shareText,
  type AccountState,
  type AgentProfile,
  type LocalVerify,
  type Task,
  type TaskSession,
  type TaskAgent,
  type TaskSettings,
  isQaRole,
  titleFromGoal,
  CLI_AGENTS,
  envOwner,
  isFinished,
  homeOf,
  projectOf,
  projectKey,
  speaksAcp,
  placeWorks,
  commandKnown,
} from "../../src/shared/task-core";
import { TypedLine } from "../../src/shared/typed-line";
import { claudeState, missedByHooks } from "./claude-state";
import type { StartHow } from "../../src/shared/task-waits";
import type { ClaudeAgentStatus } from "../claude-hooks";
import { addWorktree, removeWorktree } from "../claude-projects";
import { isOwnWorktree, mainWorktree, markWorktree } from "./worktree";
import { measured, prepareIntake } from "./intake";
import { gitOut } from "../git-worker";
import { findProgram, lookAgain } from "../agent-cli";
import { ownCliPath } from "../cli-paths";
import { probeAcp } from "./acp";
import { openAcpSession, enterTyped, hasDraft, isTyping, nameTyped, programFor, unsentOf, type AcpDeps } from "./acp-session";
import { cleanOutput, createEnvRunner } from "./env-runner";
import { createSshPlace, localProgram, MAX_LIST, remoteDir, seenFromBox, type SshPlace } from "./place";
import { readMachine, readTreeUse, shouldHold, type Machine, type Use } from "./resources";
import { agentVars, envVars, taskUrl, type EnvConfig } from "../../src/shared/task-env";
import type { LocalPtyBackend } from "@drift/host-local";
import type { SavedSession } from "@drift/core";
import { approvalRisks, type Approval, type Decision } from "../../src/shared/decisions";
import type { TeamService } from "../team/service";
import type { DocWindow } from "../doc-window";
import { openState, withFormat } from "./state-file";
import { createRequests, hashOfRequest, type Asked } from "./requests";
import { pressedFor } from "../../src/shared/task-standing";
import { createTaskFiles, inside, safeName, type IncomingFile } from "./files";
import { createMemoryStore } from "./memory";
import { createTaskEngine, type CreateInput, type EngineState, type OpenRequest, type SessionSignal, type TaskNotice } from "./engine";
import { changeDetails, changedFiles, changesSince, diffSince, gitPlace, gitRootOf, takeSnapshot, testedFiles, trackedOf, type TaskChanges } from "./git-tree";
import { MAX_ASK, MAX_TEAM_ASK, tooLong, type TreeSnapshot } from "../../src/shared/task-core";
import { connectionState, normalizeConnections, paysPerCall, type Connection, type ConnectionState } from "../../src/shared/connections";
import { createAiRelay, type MonthUse } from "../ai-relay";
import { isolatedEnvironment, managedOpenCode } from "./provider-runtime";
import { readPositions, type Receipt } from "../../src/shared/return-brief";
import type { SecretStore } from "../secret-store";
import { buildTaskLaunch, geminiTaskSettings, type TaskLaunch } from "./launch";
import { claudeErrorKind, claudeLimitReset, codexTurnEnd, sessionTail } from "./session-log";
import { createActivity } from "./activity";
import type { ActivityLog, Live } from "../../src/shared/activity";
import { handleRpc, instructionsFor, toolsFor, type ToolResult } from "./tools";
import { toolCall, toolCallRef } from "./tool-call";
import { createUsageReader, findCodexSession, type TaskUsage } from "./usage";

/** What the renderer sees: everything but the file lists of the trees (can be large). */
/** `git`: the folder was a Git repository when the task began; not known before that. */
export type TaskView = Omit<Task, "baseline" | "reviewed" | "qaMoved"> & { git?: boolean; cursor?: string; unseen?: boolean };

export type TaskAction =
  | "seen" | "resend-instructions" | "keep-instructions"
  | "pause" | "resume" | "cancel" | "retry" | "recheck" | "fix" | "accept" | "archive" | "unarchive" | "session" | "wait" | "check" | "origin-seen" | "origin-tell" | "server-start" | "server-stop" | "tidy" | StartHow;

/** A session that has been opened. */
export type TaskOpenRequest = OpenRequest & { tabId: string };

export type TasksState = {
  tasks: TaskView[];
  settings: TaskSettings;
  services: Record<string, ServiceInfo>;
  /** Installed CLIs on this computer. */
  agents: Record<TaskAgent, boolean>;
  /** Profiles whose CLI says nobody is signed in. Not chosen by themselves, and not started. */
  signedOut: string[];
  /** Profiles whose program or container tool is not on this computer. */
  missing: string[];
  /** Saved SSH connections an agent can run on. */
  /** `bare`: it has no name, so this is its address. */
  hosts: Array<{ id: string; name: string; bare?: true }>;
  /** What the CLIs reported about each login (accountKey). */
  accounts: Record<string, AccountState>;
  /** Everything that waits for the user, most urgent first. */
  decisions: Decision[];
  /** Task → what its AI was last seen doing. */
  live: Record<string, Live>;
  requests: RequestsView;
};

/** What a device writes down with a request, so that it is judged rightly when it arrives (src/shared/request-ledger.ts). */
export type RequestsView = { ledger: string; now: number; /** The tasks are of a later version of Drift, or the clock of this computer looks wrong. */ problem?: "state_newer" | "clock_ahead" };

export type TasksChange = { roots: Array<{ id: string; tasks: TaskView[] }>; accounts: Record<string, AccountState>; decisions: Decision[]; signedOut: string[]; missing: string[]; requests: RequestsView };

/** `cwd` may be left out: the task then gets a folder of its own in the user's documents. */
export type NewTaskInput = Omit<CreateInput, "cwd" | "attachments"> & { cwd?: string; files?: string[]; /** Take a team task over from another person's AI. */ takeOver?: boolean; stamp?: import("../../src/shared/request-ledger").RequestStamp };

export type TaskEvidence =
  | { kind: "image"; dataUrl: string; path: string }
  | { kind: "text"; text: string; path: string }
  | { error: string };

/** What a task and this computer use at the moment. */
export type ResourceView = { machine: Machine; short: string | null; use: Record<string, Use> };
export type AgentCheck = { ok: true; name: string; version: string; resume: boolean; tools: boolean; login: boolean } | { ok: false; error: string };

type Deps = {
  dataDir: () => string;
  send: (channel: string, payload: unknown) => boolean;
  /** Starts the session's process with what `launchFor` says. No window is needed for it. */
  openSession: (req: OpenRequest) => Promise<{ tabId: string } | { error: string }>;
  writeToCard: (cardId: string, data: string) => boolean;
  /** End a card's terminal with everything that runs in it. */
  closeCard: (cardId: string) => void;
  verify: (cwd: string, o?: import("../../src/shared/task-core").CheckOptions) => Promise<LocalVerify>;
  webTool: (cardId: string, tool: string, args: unknown) => Promise<ToolResult>;
  /** What the user opened of other services for the work in a folder (electron/issues). */
  external?: { offers: (taskId: string) => boolean; lookUp: (taskId: string, what: { text?: string; id?: string }) => Promise<ToolResult> };
  agentInstalled: (agent: TaskAgent) => boolean;
  /** Environment of the user's terminal, without what a surrounding AI session left in it. */
  shellEnv: () => Record<string, string>;
  hosts: () => SavedSession[];
  locale: () => "ko" | "en";
  /** Process of a card's session on this computer. */
  cardPid: (cardId: string) => number;
  /** An ACP agent has no hooks: this shows its state on the card. */
  cardState: (cardId: string, agent: TaskAgent, state: "working" | "attention" | "idle") => void;
  /** The CLI's own status command says that nobody is signed in. Uses no AI. */
  signedOut: (agent: TaskAgent, configDir?: string) => Promise<boolean>;
  notify: (task: Task, kind: TaskNotice) => void;
  upload: (req: { channels: string[]; name: string; text: string }) => Promise<{ ok: true } | { error: string }>;
  reveal: (file: string) => void;
  /** To the trash of the system, where the user can still get it back. */
  trash: (file: string) => Promise<void>;
  docs: DocWindow;
  secrets: SecretStore;
  /** Where tasks without a folder keep their files. */
  workFolder: () => string;
  /** Whether a folder is none a task may work in: a host keeps its keys there. */
  notHere?: (folder: string) => boolean;
  pickFiles: () => Promise<string[]>;
  saveCopy: (file: string) => Promise<boolean>;
  openFile: (file: string) => Promise<boolean>;
  /** The team server, for tasks that came from one. */
  team: Pick<TeamService, "claim" | "release" | "noteTasks" | "change">;
};

const CODE_MARKS = [".git", "package.json", "pyproject.toml", "requirements.txt", "go.mod", "Cargo.toml", "pom.xml", "build.gradle", "build.gradle.kts", "composer.json", "Gemfile", "CMakeLists.txt"];
/** A folder that holds source code, itself or as part of a repository. */
export function isCodeFolder(dir: string): boolean {
  if (CODE_MARKS.some((m) => existsSync(path.join(dir, m)))) return true;
  for (let d = path.dirname(path.resolve(dir)); d !== path.dirname(d); d = path.dirname(d)) if (existsSync(path.join(d, ".git"))) return true;
  return false;
}

/** Files that run when they are opened. */
const RUNNABLE_RE = /\.(exe|com|bat|cmd|ps1|vbs|js|jse|wsf|msi|msp|scr|pif|lnk|url|hta|cpl|reg|jar|sh|command|app|appref-ms|psm1|desktop)$/i;

/** A connected AI service, without its key. */
export type ServiceInfo = { state: ConnectionState; hasKey: boolean; use: MonthUse; overLimit: boolean };

type PlanWindow = { usedPercent: number; resetsAt?: number };

const OPEN_MS = 45_000;
/** An error for the log: its words may name folders. */
const codeOf = (err: unknown): string => String((err as NodeJS.ErrnoException)?.code ?? (err instanceof Error ? err.name : typeof err));
/** PTY input that a TUI takes as one paste, then submits. */
const pasteOf = (text: string): string => `\x1b[200~${text.replace(/\x1b/g, "")}\x1b[201~`;

export function createTaskService(deps: Deps) {
  const dir = () => path.join(deps.dataDir(), "tasks");
  const stateFile = () => path.join(dir(), "state.json");
  /** The windows say what went wrong in words; the code itself is only kept here. */
  const appLog = createLog(() => path.join(deps.dataDir(), "logs"));
  const trouble = (where: string, err: unknown): void => appLog.add("tasks", `${where}: ${err instanceof Error ? (err.stack ?? err.message) : String(err).split("|")[0]!.slice(0, 200)}`);
  const noted = (where: string, r: unknown): void => {
    if (r && typeof r === "object" && "error" in r && r.error) trouble(where, r.error);
  };
  const settingsFile = () => path.join(dir(), "settings.json");

  function writeJson(file: string, value: unknown): void {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    // Flushed before the move: after a power cut the new name must not stand for an empty file.
    writeFileSync(tmp, JSON.stringify(value), { encoding: "utf8", flush: true });
    renameSync(tmp, file);
  }

  let settings: TaskSettings = normalizeSettings({});

  // ── connected AI services ─────────────────────────────────────────────

  const serviceDir = (id: string): string => path.join(dir(), "services", id);
  const secretName = (id: string): string => `ai-${id}`;
  /** Which key was entered for which address, one a line: no other pair is used, whatever could not be saved in between. None: a key of an earlier version. */
  const pairName = (id: string): string => `ai-${id}-for`;
  const pairOf = (c: Connection, key: string): string => `${createHash("sha256").update(key).digest("hex")} ${new URL(c.baseUrl).origin}`;
  const fits = (c: Connection): boolean => !deps.secrets.has(pairName(c.id)) || deps.secrets.get(pairName(c.id)).split("\n").includes(pairOf(c, deps.secrets.get(secretName(c.id))));
  const keep = async (name: string, value: string): Promise<boolean> => {
    try {
      return await deps.secrets.set(name, value);
    } catch (err) {
      console.warn("[tasks] a key could not be saved", codeOf(err));
      return false;
    }
  };
  const keyOf = (c: Connection | undefined): string => (c && fits(c) ? deps.secrets.get(secretName(c.id)) : "");
  const hasKey = (c: Connection): boolean => deps.secrets.has(secretName(c.id)) && fits(c);
  const dropKey = async (id: string): Promise<void> => {
    // In this order: a key alone would pass for one of an earlier version.
    if (await keep(secretName(id), "")) await keep(pairName(id), "");
  };
  const relay = createAiRelay({
    dir: () => path.join(dir(), "services"),
    connections: () => settings.connections,
    key: (id) => keyOf(settings.connections.find((c) => c.id === id)),
  });
  /** Its own CLI home: conversations, memory files and login of the user's normal account stay out of it. */
  const withHomes = (s: TaskSettings): TaskSettings => ({
    ...s,
    profiles: s.profiles.map((p) => (p.connection ? { ...p, configDir: serviceDir(p.connection) } : p)),
  });
  function seedConfig(c: Connection): void {
    const file = path.join(serviceDir(c.id), ".claude.json");
    if (c.api !== "anthropic" || existsSync(file)) {
      mkdirSync(serviceDir(c.id), { recursive: true });
      return;
    }
    // Skips the look-and-feel questions only. Trusting a folder is still asked.
    writeJson(file, { hasCompletedOnboarding: true });
  }
  const connectionOf = (p: AgentProfile): Connection | undefined => settings.connections.find((c) => c.id === p.connection);
  const stateOf = (c: Connection): ConnectionState => connectionState(c, hasKey(c));
  const services = (): Record<string, ServiceInfo> =>
    Object.fromEntries(settings.connections.map((c) => [c.id, { state: stateOf(c), hasKey: hasKey(c), use: relay.use(c.id), overLimit: relay.overLimit(c) }]));

  /** `base`: what the writer had read; only its own changes since then are taken over. */
  function saveSettings(raw: unknown, base?: unknown): TaskSettings {
    const asked = base ? mergeSettings(settings, base as TaskSettings, raw as TaskSettings) : (raw as TaskSettings);
    const next = withHomes(base ? keepCommands(asked, normalizeSettings(asked), settings) : normalizeSettings(asked));
    // First written, then in force: what could not be kept must not come along with a later change.
    writeJson(settingsFile(), next);
    settings = next;
    sortProjects();
    gone.at = 0;
    void engine.tick();
    return settings;
  }
  /** `key`: undefined keeps the stored one, "" removes it. It is never sent back. */
  async function saveConnection(raw: unknown, key?: string): Promise<{ settings: TaskSettings; services: Record<string, ServiceInfo> } | { error: string }> {
    const [c] = normalizeConnections([raw]);
    if (!c) return { error: "bad_address" };
    const before = settings.connections.find((x) => x.id === c.id);
    // The removal is the later word, also when it came while the key was being stored or checked.
    const removed = (): boolean => Boolean(before) && !settings.connections.some((x) => x.id === c.id);
    const over = (): { settings: TaskSettings; services: Record<string, ServiceInfo> } => {
      void dropKey(c.id);
      return { settings, services: services() };
    };
    // A stored key goes only where the user entered it for.
    if (before && key === undefined && new URL(before.baseUrl).origin !== new URL(c.baseUrl).origin && hasKey(before)) return { error: "key_again" };
    const given = key?.trim();
    const ready = c.model && (c.auth === "none" || (given === undefined ? hasKey(c) : given));
    const rebind = before && (given !== undefined || before.baseUrl !== c.baseUrl || before.api !== c.api || before.auth !== c.auth);
    if (rebind && engine.list().some(t => !["done", "cancelled", "failed"].includes(t.status) &&
      settings.profiles.some(p => p.id === t.profileId && p.connection === c.id))) return { error: "busy" };
    const check = ready ? await relay.check(c, given ?? keyOf(c)) : undefined;
    const next = check ? { ...c, check } : c;
    if (removed()) return over();
    if (rebind) relay.forget(c.id);
    const old = before ? keyOf(before) : "";
    if (given === "") await dropKey(c.id);
    else if (given) {
      // Both pairs first: at every moment until the settings are written, the stored key fits its own address and no other.
      if (!(await keep(pairName(c.id), [...(before && old ? [pairOf(before, old)] : []), pairOf(c, given)].join("\n")))) return { error: "no_key_store" };
      if (!(await keep(secretName(c.id), given))) return { error: "no_key_store" };
      if (removed()) return over();
    }
    try {
      saveSettings({ ...settings, connections: settings.connections.some((x) => x.id === c.id) ? settings.connections.map((x) => (x.id === c.id ? next : x)) : [...settings.connections, next] });
    } catch (err) {
      console.warn("[tasks] connection could not be saved", codeOf(err));
      if (given && old) await keep(secretName(c.id), old);
      else if (given) await dropKey(c.id);
      return { error: "not_saved" };
    }
    return { settings, services: services() };
  }
  function removeConnection(id: string): { settings: TaskSettings; services: Record<string, ServiceInfo> } {
    // First the settings: when they cannot be written, the connection stays, with its key.
    saveSettings({ ...settings, connections: settings.connections.filter((c) => c.id !== id), profiles: settings.profiles.filter((p) => p.connection !== id) });
    void dropKey(id);
    relay.forget(id);
    return { settings, services: services() };
  }

  let pending: EngineState | null = null;
  let saved: unknown;
  try {
    saved = JSON.parse(readFileSync(settingsFile(), "utf8"));
  } catch {
    /* first run */
  }
  const opened = openState(stateFile());
  const initial = opened.state;
  /** The file is of a later version of Drift: it is left as it is, and nothing is started. */
  const newer = Boolean(opened.newer);
  if (newer) trouble("state", "written by a later version");
  settings = withHomes(settingsFromDisk(saved, initial.tasks));
  const marksFile = path.join(dir(), "read-positions.json");
  let previous: Record<string, string> | undefined;
  try {
    const data = JSON.parse(readFileSync(marksFile, "utf8"));
    if (data && typeof data === "object" && !Array.isArray(data)) previous = data;
  } catch { /* First use starts with the existing history read. */ }
  const positions = readPositions(initial.tasks, previous);
  function savePositions() {
    try { writeJson(marksFile, positions.snapshot()); }
    catch (err) { console.warn("[tasks] read positions", codeOf(err)); }
  }
  if (!previous && !newer) savePositions();
  function acknowledge(rows: Receipt[]) {
    const changed = new Set<string>();
    for (const row of rows) {
      const x = engine.get(row?.id);
      if (x && positions.acknowledge(x, row.cursor)) changed.add(x.rootId);
    }
    if (changed.size) { savePositions(); tell([...changed]); }
    return { ok: true as const };
  }
  let saveTimer: NodeJS.Timeout | null = null;
  /** Counts the writes of the state, so that a slow one never lands on top of a later one. */
  let writes = 0;
  let writing: Promise<boolean> | null = null;
  /** The ordinary way: a slow disk or a virus scanner must not hold up the window. */
  function saveSoon(): Promise<boolean> {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    if (newer) return Promise.resolve(false);
    const what = pending;
    if (!what) return Promise.resolve(true);
    if (writing) {
      saveTimer = setTimeout(() => void saveSoon(), 300);
      return writing;
    }
    return (writing = write(what).finally(() => { writing = null; }));
  }
  /** Until what was just changed is on disk. Only then may the one who sent it be told that it has arrived. */
  async function onDisk<T extends object>(answer: T | Promise<T>): Promise<T | { error: string }> {
    const r = await answer;
    if (newer) return { error: "state_newer" };
    await Promise.resolve(); // the engine hands its state over at the end of the turn
    // One that is under way began before the change.
    if (writing) await writing;
    if (pending && !(await (writing ?? saveSoon())) && pending && !("error" in r)) return { error: "save_failed" };
    return r;
  }
  /** For what is done once and cannot be asked again: the answer stands, and says when it is not on disk yet. */
  async function done<T extends object>(answer: T | Promise<T>): Promise<T & { unsaved?: true }> {
    const r = await answer;
    return !("error" in r) && "error" in (await onDisk(r)) ? { ...r, unsaved: true } : r;
  }
  async function write(what: EngineState): Promise<boolean> {
    const n = ++writes;
    const file = stateFile();
    const tmp = `${file}.${process.pid}.${n}.tmp`;
    try {
      const text = measured("save", () => JSON.stringify(withFormat(what)));
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(tmp, text, { encoding: "utf8", flush: true });
      // Without a pause between the look and the move: `flushSave` may have written something newer meanwhile.
      if (n !== writes) {
        await rm(tmp, { force: true });
        return true;
      }
      renameSync(tmp, file);
      if (pending === what) pending = null;
      return true;
    } catch (err) {
      console.error("[tasks] state could not be saved", codeOf(err));
      await rm(tmp, { force: true }).catch(() => {});
      saveTimer ??= setTimeout(() => void saveSoon(), 5000);
      return false;
    }
  }
  /** At once, for what must be on disk before anything else happens. */
  function flushSave(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    if (!pending || newer) return;
    try {
      measured("save", () => writeJson(stateFile(), withFormat(pending!)));
      // Only now: one that is under way must not give way to a write that failed.
      writes++;
      pending = null;
    } catch (err) {
      console.error("[tasks] state could not be saved", codeOf(err));
      saveTimer ??= setTimeout(() => void saveSoon(), 5000);
    }
  }

  const view = (t: Task): TaskView => {
    const { baseline, reviewed: _omit2, qaMoved: _omit3, ...rest } = t;
    return { ...rest, ...positions.view(t), ...(baseline ? { git: baseline.git } : {}) };
  };

  const files = createTaskFiles({ filesDir: () => path.join(dir(), "files"), docs: deps.docs });
  const memory = createMemoryStore(() => path.join(dir(), "memory"));
  /** A project of several folders remembers what was noted in any of them. */
  const notes = {
    dirs: (d: string): string[] => [d, ...(settings.projects[d]?.also ?? [])],
    list: (d: string) => notes.dirs(d).flatMap((x) => memory.list(x)),
    recall: (d: string, request: string): string[] => [...new Set(notes.dirs(d).flatMap((x) => memory.recall(x, request)))],
    edit: (d: string, id: string, change: Parameters<typeof memory.edit>[2]) => {
      memory.edit(notes.dirs(d).find((x) => memory.list(x).some((n) => n.id === id)) ?? d, id, change);
      return notes.list(d);
    },
  };
  /** Sessions a window that comes later has not been told of. */
  const openNow = new Map<string, TaskOpenRequest>();
  const usage = createUsageReader();

  const taskDir = (taskId: string): string => {
    const [root, ...rest] = taskId.split(".");
    const p = path.join(dir(), "files", root!, rest.join(".") || "lead");
    mkdirSync(p, { recursive: true });
    return p;
  };

  /**
   * Text that was pasted into a card and is entered in a moment. `sent`: the user pressed Enter first.
   * `asked`: the terminal asked something meanwhile. Which question is open then, and what an Enter
   * went to, cannot be told from outside, so ours waits for the end of the turn.
   * `maybe`: the user pressed Enter then, for an answer or for this.
   */
  const entering = new Map<string, { ids: string[]; timer: NodeJS.Timeout; sent?: boolean; asked?: boolean; maybe?: boolean }>();
  const forget = (cardId: string): void => {
    clearTimeout(entering.get(cardId)?.timer);
    entering.delete(cardId);
  };
  /** Enter for what was pasted. In an ACP session never for the question that may be open there. */
  const enter = (cardId: string): void => {
    if (speaksAcp(engine.taskByCard(cardId)?.agent ?? "claude")) enterTyped(cardId);
    else void deps.writeToCard(cardId, "\r");
  };
  const enterSoon = (cardId: string): NodeJS.Timeout => setTimeout(() => {
    const t = engine.taskByCard(cardId);
    const e = entering.get(cardId);
    if (t && e && !e.sent && !speaksAcp(t.agent)) {
      if (t.session === "attention") e.asked = true;
      if (e.asked && t.session !== "idle") {
        e.timer = enterSoon(cardId);
        return;
      }
    }
    entering.delete(cardId);
    if (t && !e?.sent) enter(cardId);
  }, 300);
  /** What the user has begun to write in the terminals of sessions. */
  const lines = new Map<string, TypedLine>();
  /** Claude's line may hold words that it was sent and has not answered. */
  const left = new Set<string>();
  /** An ACP session knows its own line; of the other programs only the keys are known. */
  const halfTyped = (cardId: string): boolean =>
    speaksAcp(engine.taskByCard(cardId)?.agent ?? "claude") ? hasDraft(cardId) : lines.get(cardId)?.open === true;
  const engine = createTaskEngine({
    settings: () => settings,
    trouble,
    load: () => initial,
    checkpoint: s => {
      pending = s;
      flushSave();
      return pending === null;
    },
    save: (s) => {
      pending = s;
      saveTimer ??= setTimeout(() => void saveSoon(), 300);
    },
    changed: (rootIds) => {
      for (const id of rootIds) for (const t of engine.family(id)) activity.noteTask(t.id);
      deps.team.noteTasks(rootIds.flatMap((id) => engine.get(id) ?? []), (t) => AGENT_NAMES[t.agent]);
      tell(rootIds);
    },
    open: async (req) => {
      // Opened to work, not only to be looked at: also a conversation that goes on is at something new.
      if (engine.get(req.taskId)?.session === "starting") activity.renew(req.taskId);
      let timer: NodeJS.Timeout | undefined;
      const slow = new Promise<{ error: string }>((r) => { timer = setTimeout(() => r({ error: "The session did not open." }), OPEN_MS); });
      const r = await Promise.race([deps.openSession(req), slow]).finally(() => clearTimeout(timer));
      if ("error" in r) {
        // The two causes the user can put right are named instead of "could not open".
        const cause = !existsSync(req.cwd) ? "folder_gone" : !speaksAcp(req.agent) && !deps.agentInstalled(req.agent) ? "no_cli" : "";
        return cause ? { error: cause } : r;
      }
      // Whoever shows terminals can show this one now. Nobody has to.
      const open: TaskOpenRequest = { ...req, tabId: r.tabId };
      openNow.set(req.cardId, open);
      deps.send("tasks:open", open);
      return { ok: true };
    },
    send: (cardId, text, ids) => {
      // Claude puts back into its line what it was not going to answer: Ctrl+C empties it, or the next words would follow that.
      if (left.delete(cardId)) void deps.writeToCard(cardId, "\x03");
      if (!deps.writeToCard(cardId, pasteOf(text))) return false;
      const to = engine.taskByCard(cardId);
      if (to) activity.renew(to.id);
      nameTyped(cardId, ids);
      const before = entering.get(cardId);
      clearTimeout(before?.timer);
      entering.set(cardId, {
        ids: [...(before?.ids ?? []), ...ids],
        timer: enterSoon(cardId),
      });
      return true;
    },
    halfTyped,
    pressEnter: (cardId) => enter(cardId),
    // To an ACP session Esc only refuses the question that is open; Ctrl+C ends the turn.
    interrupt: (cardId) => {
      const acp = speaksAcp(engine.taskByCard(cardId)?.agent ?? "claude");
      // Pasted, not entered yet: Ctrl+C empties the line, so that nothing is left there to be sent later.
      const wiped = acp ? isTyping(cardId) : entering.has(cardId) && !entering.get(cardId)!.sent;
      forget(cardId);
      const cursor = engine.taskByCard(cardId)?.agent === "cursor";
      void deps.writeToCard(cardId, acp || wiped || cursor ? "\x03" : "\x1b");
      if (!wiped && engine.taskByCard(cardId)?.agent === "claude") left.add(cardId);
      if (acp || wiped) lines.delete(cardId);
      if (wiped) return "wiped";
    },
    // An ACP session gets one request after the other: what waits for its turn is still held here.
    unheard: (cardId) => {
      return speaksAcp(engine.taskByCard(cardId)?.agent ?? "claude") ? unsentOf(cardId) : entering.get(cardId)?.ids ?? [];
    },
    snapshot: takeSnapshot,
    topOf: async (dir) => (await gitRootOf(dir)) ?? dir,
    close: (cardId) => {
      forget(cardId);
      lines.delete(cardId);
      openNow.delete(cardId);
      deps.closeCard(cardId);
    },
    // Claude says it in a hook (onHook); Codex only in its log.
    turnError: async (s) => {
      if (s.agent !== "codex") return null;
      const end = await codexTurnEnd(s);
      engine.noteAccount(s, end.windows.map((w) => ({ name: `${w.windowMinutes}m`, usedPercent: w.usedPercent, ...(w.resetsAt ? { resetsAt: w.resetsAt * 1000 } : {}) })));
      return end.error;
    },
    findSession,
    sessionTail,
    gitPlace,
    changedFiles,
    changeDetails,
    testedFiles,
    trackedOf,
    // Kept with the task: what a check printed may hold what it was given.
    verify: async (cwd, o) => {
      const r = await deps.verify(cwd, o);
      return { ...r, summary: cleanOutput(r.summary), ...(r.detail ? { detail: cleanOutput(r.detail) } : {}) };
    },
    canSplit: async (dir) => {
      const g = await gitPlace(dir);
      // A worktree starts from a commit, and holds the whole repository.
      return Boolean(g?.head) && realpathSync(g!.root) === realpathSync(dir);
    },
    addWorktree: async (repo, branch) => {
      const r = await addWorktree(repo, branch);
      if ("path" in r) await markWorktree(r.path, branch);
      return r;
    },
    taskDir,
    prepare: (t) => {
      const cfg = envOf(t);
      if (!t.worktree || !(cfg?.setup || cfg?.copy) || t.env?.setup?.state === "done") return null;
      return runner.prepare(t.id, { cwd: t.worktree.path, source: homeOf(rootOf(t)), cfg });
    },
    ensureEnv: async (owner) => {
      if (!owner.worktree && !envOf(owner)) return;
      await runner.ensurePort(owner.id);
      mkdirSync(envDir(owner.id), { recursive: true });
    },
    envVars: (owner) => (owner.env?.port ? agentVars(envVars(owner.id, owner.env, envOf(owner), { data: envDir(owner.id) })) : {}),
    ended: (t) => {
      if (t.status !== "cancelled" && envOf(t)?.keepServer) return;
      halted.set(t.id, (halted.get(t.id) ?? 0) + 1);
      void runner.stop(t.id);
    },
    tidy: tidyFolder,
    shortOf: async (running) => shouldHold(await machineNow(), running),
    push: async (t, p, copy, began) => {
      const at = copyBy(t, p);
      if (!at) return { error: "place:no_host" };
      if (!(await isOwnWorktree(t.worktree!.path, t.worktree!.branch, homeOf(rootOf(t))))) return { error: "place:other_folder" };
      // An AI that had this place before left its copy there, and what it did.
      const known = (copy ? [copy] : []).concat(worked(t).reverse().flatMap((s) => copyOf(t, s) ?? [])).filter((c) => c.hostId === at.hostId && samePlace(c.dir, at.dir));
      let last = known.find((c) => !c.gone && !c.maybe);
      // One that was about to be made counts only when it is there: otherwise the settings of today say where.
      for (const c of last ? [] : known.filter((x) => !x.gone)) {
        const there = await isThere(t, c);
        if (there === null) return { error: "place:unreachable" };
        if (there) {
          last = { ...c, maybe: undefined };
          break;
        }
      }
      // It stays where it was made, also when the settings name another folder by now.
      const to = last ? { hostId: last.hostId, dir: last.dir } : at;
      const place = placeAt(t, to);
      if (!place) return { error: "place:no_host" };
      let begun: Copy | undefined;
      const r = await place.push({
        known: last, lostOk: !last && known.length > 0,
        made: (id, sure) => {
          begun = { ...to, id, ...(sure ? {} : { maybe: true }) };
          began(begun);
        },
      });
      if ("error" in r && begun?.maybe) await isThere(t, begun);
      if ("error" in r && r.error === "lost" && last) markCopy(t, last, { missing: true });
      if (!("error" in r) && last) foundCopy(t, last, r.id);
      return "error" in r ? { error: `place:${r.error}${r.text ? `|${r.text}` : ""}` } : { ok: true, cwd: r.cwd, copy: { ...to, id: r.id } };
    },
    pull: async (t, s) => {
      const at = copyOf(t, s);
      // Never made: it ended before that. Or put away, and nothing was left in it.
      if (at ? at.gone : !s.placeCwd) return { ok: true };
      const place = at && placeAt(t, at);
      if (!place) return { error: "place:no_host" };
      if (!(await isOwnWorktree(t.worktree!.path, t.worktree!.branch, homeOf(rootOf(t))))) return { error: "place:other_folder" };
      const r = await place.pull(at);
      if ("error" in r && r.error === "lost") markCopy(t, at, { missing: true });
      if (!("error" in r)) foundCopy(t, at, r.id);
      if ("error" in r) return { error: `place:${r.error}${r.text ? `|${r.text}` : ""}` };
      // Its lead merges the branch, and over there it has none to commit to.
      // The folder is this subtask's alone, so all of it belongs to the branch, also what another AI left before a handover.
      if (t.id !== t.rootId) {
        // Asked in full: the user's settings may hide files that are not in git yet.
        const left = (): Promise<string | null> => gitOut(t.cwd, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"]);
        if ((await left()) !== "") {
          const made = (await gitOut(t.cwd, ["add", "-A"])) !== null && (await gitOut(t.cwd, ["commit", "--no-verify", "-m", `${t.id} ${t.title}`])) !== null;
          if (!made || (await left()) !== "") return { error: "place:not_committed" };
        }
      }
      return { ok: true };
    },
    freePort: () =>
      new Promise((resolve, reject) => {
        const s = createServer();
        s.once("error", reject);
        s.listen(0, "127.0.0.1", () => {
          const a = s.address();
          s.close(() => resolve(a && typeof a === "object" ? a.port : 0));
        });
      }),
    usable: (p: AgentProfile) => {
      const c = connectionOf(p);
      return !isMissing(p) && !isOut(p) && (!p.connection || Boolean(c && stateOf(c) === "ready" && !relay.overLimit(c)));
    },
    traits: (p: AgentProfile) => {
      const c = connectionOf(p);
      return { paid: Boolean(c && paysPerCall(c)), ...(c?.check && c.check.images !== null ? { images: c.check.images } : {}) };
    },
    notify: deps.notify,
    recall: (d, request) => notes.recall(d, request),
    remember: memory.add,
    keepOutputs: files.keepOutputs,
    isCode: isCodeFolder,
    newId: randomUUID,
  });

  // ── folders, servers and places of tasks ──────────────────────────────

  const envDir = (id: string): string => path.join(dir(), "env", id.replace(/[^\w.-]/g, "_"));
  const envOf = (t: Task): EnvConfig | undefined => settings.projects[homeOf(rootOf(t))]?.env ?? settings.projects[projectOf(rootOf(t))]?.env;
  const runner = createEnvRunner({
    shellEnv: deps.shellEnv,
    get: (id) => engine.get(id)?.env,
    set: engine.setEnv,
    dataDir: envDir,
    saveNow: () => flushSave(),
    takenPorts: () => engine.list().flatMap((t) => t.env?.port ?? []),
  });
  /** Counts the stops of a task's server, so that a start still waiting for the setup command gives up. */
  const halted = new Map<string, number>();
  void runner.recover(engine.list().filter((t) => t.env).map((t) => t.id));

  function isMissing(p: AgentProfile): boolean {
    if (!placeWorks(p) || !commandKnown(p)) return true;
    if (p.runtime.kind === "ssh") {
      const { hostId } = p.runtime;
      return !deps.hosts().some((h) => h.id === hostId);
    }
    if (p.runtime.kind === "docker") return !findProgram("docker", deps.shellEnv());
    if (p.agent === "acp" || p.command) return !localProgram(p, ownCliPath("opencode"), "", deps.shellEnv());
    return !deps.agentInstalled(p.agent);
  }

  type Copy = NonNullable<TaskSession["copy"]>;
  const copyBy = (t: Task, p: AgentProfile | undefined): Copy | null =>
    p?.runtime.kind === "ssh" && t.worktree ? { hostId: p.runtime.hostId, dir: remoteDir(p.runtime.cwd, t.worktree.branch) } : null;
  /** Sessions of earlier versions only wrote down the folder they worked in; the computer was that of their profile. */
  const copyOf = (t: Task, s: TaskSession): Copy | null => {
    if (s.copy || !s.remote || !s.placeCwd) return s.copy ?? null;
    const rt = s.runtime ?? settings.profiles.find((p) => p.id === s.profileId)?.runtime;
    return rt?.kind === "ssh" ? { hostId: rt.hostId, dir: s.placeCwd } : null;
  };
  /** One is as the user wrote it, the other may be the whole path. */
  const samePlace = (a: string, b: string): boolean => a === b || path.posix.basename(a) === path.posix.basename(b);

  /** Notes something about a copy in every session that worked in it. */
  const worked = (t: Task): TaskSession[] => [...(t.past ?? []), ...t.sessions];
  function markCopy(t: Task, c: Copy, what: Partial<Copy>): void {
    for (const s of worked(t)) {
      const own = copyOf(t, s);
      if (own && (own === c || (own.hostId === c.hostId && (c.id ? own.id === c.id || (!own.id && samePlace(own.dir, c.dir)) : own.dir === c.dir)))) s.copy = { ...own, ...what };
    }
  }

  /** It was read just now: it is there, and this is its name. From then on no other one is taken for it. */
  function foundCopy(t: Task, c: Copy, id: string): void {
    if (id && (!c.id || c.id === id) && (c.id !== id || c.missing || c.maybe)) markCopy(t, c, { id, missing: undefined, maybe: undefined });
  }

  /** Whether a copy that was only about to be made is there, and notes it. null: nobody could be asked. */
  async function isThere(t: Task, c: Copy): Promise<boolean | null> {
    const there = c.id ? ((await placeAt(t, c)?.holds(c.id)) ?? null) : false;
    if (there) foundCopy(t, c, c.id!);
    else if (there === false) markCopy(t, c, { gone: true });
    return there;
  }

  const places = new Map<string, SshPlace>();
  function placeAt(t: Task, copy: NonNullable<TaskSession["copy"]>): SshPlace | null {
    const session = deps.hosts().find((h) => h.id === copy.hostId);
    if (!session || !t.worktree) return null;
    const key = [t.id, JSON.stringify(session), copy.dir, t.worktree.path].join("|");
    let place = places.get(key);
    if (!place) places.set(key, (place = createSshPlace({ session, dir: copy.dir, local: t.worktree.path })));
    return place;
  }

  let looked: { at: number; machine: Promise<Machine> } | null = null;
  function machineNow(): Promise<Machine> {
    if (!looked || Date.now() - looked.at > 3000) looked = { at: Date.now(), machine: readMachine(dir()) };
    return looked.machine;
  }
  /** Asked while somebody looks at it, never in the background. */
  async function resources(): Promise<ResourceView> {
    const groups: Record<string, number[]> = {};
    for (const t of engine.list()) {
      const card = t.sessions.at(-1)?.cardId;
      const pids = [...(card && t.session !== "none" && t.session !== "closed" ? [deps.cardPid(card)] : []), ...runner.pids(t.id)].filter((n) => n > 0);
      if (pids.length) groups[t.rootId] = [...(groups[t.rootId] ?? []), ...pids];
    }
    const [machine, use] = await Promise.all([machineNow(), readTreeUse(groups)]);
    return { machine, short: shouldHold(machine, 1), use };
  }

  const serverUrls = (id: string): RegExp => new RegExp(`^http://${new URL(taskUrl(id, 1)).hostname.replace(/\./g, "\\.")}:\\d+/`);
  async function startServer(id: string): Promise<{ ok: true; url: string } | { error: string }> {
    const t = engine.get(id);
    if (!t) return { error: "not_found" };
    if (engine.isTidying(t.rootId)) return { error: "tidying" };
    const owner = envOwner(t, rootOf(t));
    const cfg = envOf(owner);
    const asked = halted.get(owner.id) ?? 0;
    if (!cfg?.dev) return { error: "no_command" };
    const cwd = owner.worktree?.path ?? owner.projectDir;
    if (owner.worktree?.removed || !existsSync(cwd)) return { error: "folder_missing" };
    if (owner.worktree && (cfg.setup || cfg.copy) && owner.env?.setup?.state !== "done") {
      const made = await runner.prepare(owner.id, { cwd, source: homeOf(rootOf(owner)), cfg });
      if ("error" in made) return made;
      if ((halted.get(owner.id) ?? 0) !== asked) return { error: "stopped" };
    }
    const r = await runner.startServer(owner.id, { cwd, cfg });
    if ("error" in r) return r;
    // The page of a task is its server's, unless the user chose another one.
    const { preview: now, previewAuto: auto } = engine.get(owner.id) ?? {};
    if (owner.id === owner.rootId && (!now || (auto ?? serverUrls(owner.id).test(now)))) engine.setPreview(owner.id, now ? new URL(new URL(now).pathname, r.url).href : r.url, true);
    return r;
  }
  async function stopServer(id: string): Promise<{ ok: true } | { error: string }> {
    const t = engine.get(id);
    if (!t) return { error: "not_found" };
    const { id: owner } = envOwner(t, rootOf(t));
    halted.set(owner, (halted.get(owner) ?? 0) + 1);
    await runner.stopServer(owner);
    return { ok: true };
  }
  const serverLog = (id: string): string => {
    const t = engine.get(id);
    const owner = t && envOwner(t, rootOf(t));
    return owner ? runner.log(owner.id) || owner.env?.server?.tail || owner.env?.setup?.tail || "" : "";
  };
  /** dev_server, called by an AI. */
  async function serverTool(t: Task, args: unknown): Promise<ToolResult> {
    // The session's process may outlive the task for a moment.
    if (t.status === "cancelled" || t.status === "paused" || rootOf(t).status === "cancelled") return { error: "The user stopped this task. End your turn." };
    const action = String((args as { action?: unknown })?.action ?? "status");
    const env = (): Task["env"] => engine.get(envOwner(t, rootOf(t)).id)?.env;
    const tail = (): string => serverLog(t.id).slice(-3000);
    const boxed = settings.profiles.find((p) => p.id === t.profileId)?.runtime.kind === "docker";
    const at = (url: string): string => (boxed ? `${seenFromBox(url)} (from your container; the user opens ${url})` : url);
    if (action === "log") return { text: tail() || "No output yet." };
    if (action === "stop") {
      await stopServer(t.id);
      return { text: "Stopped." };
    }
    if (action === "start") {
      // It ended with the task; only the user turns it on again.
      if (isFinished(t.status) || isFinished(rootOf(t).status)) return { error: "This task has ended. Do not start anything more." };
      const r = await startServer(t.id);
      return "error" in r ? { error: `The server did not start (${r.error}).\n${tail()}` } : { text: `Running at ${at(r.url)}` };
    }
    const s = env()?.server;
    return { text: s?.phase === "on" ? `Running at ${at(s.url!)}` : `Not running (${s?.phase ?? "off"}).` };
  }

  /** What nobody has committed stays; ignored files such as installed packages go with the folder. */
  async function tidyFolder(t: Task): Promise<{ ok: true } | { error: string }> {
    const cwd = t.worktree!.path;
    // Every other computer it worked on: what is still there comes home before anything is removed.
    const used = new Map<string, Copy>();
    for (const s of worked(t)) {
      const c = copyOf(t, s);
      if (c?.gone) continue;
      if (c?.maybe) {
        const there = await isThere(t, c);
        if (there === null) return { error: `place:${placeAt(t, c) ? "unreachable" : "no_host"}|${c.dir}` };
        if (!there) continue;
      }
      if (c) used.set(`${c.hostId}|${c.dir}`, { ...c, maybe: undefined });
      // Its profile is gone: nobody knows where its files are, or whether all of them came home.
      else if (s.remote && s.placeCwd) return { error: `place:no_host|${s.placeCwd}` };
    }
    if (!existsSync(cwd)) return used.size ? { error: "folder_missing" } : { ok: true };
    // Removed is only the folder this task was given: another one may stand in its place.
    if (!(await isOwnWorktree(cwd, t.worktree!.branch, homeOf(rootOf(t))))) return { error: `not_ours|${cwd}` };
    const copies = new Map<string, { place: SshPlace; copy: Copy }>();
    const putAway = (id: string | undefined, c: Copy): void => markCopy(t, { ...c, ...(id ? { id } : {}) }, { gone: true });
    for (const copy of used.values()) {
      const place = placeAt(t, copy);
      if (!place) return { error: `place:no_host|${copy.dir}` };
      const r = await place.pull(copy);
      if ("error" in r) {
        // Said once. Asked again, the user knows it, and nothing is left there to lose.
        if (r.error === "lost") putAway(copy.id, copy);
        return { error: `place:${r.error}|${r.error === "left_over" ? r.text : place.where}` };
      }
      foundCopy(t, copy, r.id);
      if (r.id) copies.set(r.id, { place, copy });
      // An earlier removal was finished just now, or it was never made.
      else putAway(copy.id, copy);
    }
    const status = await gitOut(cwd, ["status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none"], { maxBuffer: MAX_LIST });
    if (status === null) return { error: "unreadable" };
    if (status.trim()) return { error: `dirty:${status.trim().split("\n").length}` };
    // Git was told not to look at them, so it says nothing of their changes either.
    const marks = await gitOut(cwd, ["ls-files", "-v", "-z"], { maxBuffer: MAX_LIST });
    if (marks === null) return { error: "unreadable" };
    const hidden = marks.split("\0").filter((l) => /^[a-zS] /.test(l) && lstatSync(path.join(cwd, l.slice(2)), { throwIfNoEntry: false }));
    if (hidden.length) return { error: `dirty:${hidden.length}` };
    const cleaned = await runner.cleanup(t.id, { cwd, cfg: envOf(t) });
    if ("error" in cleaned) return cleaned;
    for (const [id, { place, copy }] of copies) {
      const r = await place.remove({ id });
      if ("error" in r) return { error: `place:${r.error}|${place.where}` };
      putAway(id, copy);
    }
    // What the clean-up command did to the folder counts too.
    if (!(await isOwnWorktree(cwd, t.worktree!.branch, homeOf(rootOf(t))))) return { error: `not_ours|${cwd}` };
    const gone = await removeWorktree(cwd);
    return "error" in gone ? { error: `failed|${gone.error}` } : { ok: true };
  }

  const acp: AcpDeps = {
    checkGit: engine.checkGit,
    env: deps.shellEnv,
    ownPath: () => ownCliPath("opencode"),
    host: (id) => deps.hosts().find((h) => h.id === id),
    find: findProgram,
    // Two names that differ only in what a folder's name cannot hold are two agents, with two logins.
    homeOf: (id) => path.join(dir(), "agents", /^[\w-]+$/.test(id) ? id : `${id.replace(/[^\w-]/g, "_")}-${createHash("sha256").update(id).digest("hex").slice(0, 8)}`),
    locale: deps.locale,
    signal: (cardId, s) => {
      engine.signal(cardId, s);
      const t = engine.taskByCard(cardId);
      if (t && (s.type === "working" || s.type === "idle")) deps.cardState(cardId, t.agent, s.type);
    },
    ask: (cardId, a, call) => {
      const t = engine.taskByCard(cardId);
      if (t) deps.cardState(cardId, t.agent, "attention");
      return engine.askApproval(cardId, a, call);
    },
    answered: (cardId, call) => engine.finishToolCall(cardId, call),
    tell: (id, text) => void engine.instruct(id, text),
    step: (id, s) => activity.noteStep(id, s),
    plan: (id, list) => activity.notePlan(id, list),
    cost: engine.setCost,
  };

  /** Does the program answer, and can it work with Drift? Starts it, says hello and ends it: no AI is asked. */
  async function checkAgent(id: string, port: number): Promise<AgentCheck> {
    lookAgain();
    const p = settings.profiles.find((x) => x.id === id);
    if (!p || !speaksAcp(p.agent)) return { ok: false, error: "not_found" };
    // An empty folder: a container sees all of the one it starts in.
    const here = path.join(dir(), "check");
    mkdirSync(here, { recursive: true });
    const run = await programFor(acp, p, { name: `check-${p.id}`, cwd: here, port, vars: {} });
    if ("error" in run) return { ok: false, error: run.error };
    const r = await probeAcp(run, p.runtime.kind === "local" ? 20_000 : 60_000);
    run.after?.();
    tell([]);
    return r.ok ? { ok: true, name: r.name, version: r.version, resume: r.resume || r.load, tools: r.httpMcp, login: r.authMethods.length > 0 } : { ok: false, error: r.error.slice(0, 600) };
  }

  const activity = createActivity({
    record: (id) => path.join(taskDir(id), "activity.jsonl"),
    subject: (id) => {
      const t = engine.get(id);
      return t ? { sessions: t.sessions, working: t.session === "working" } : null;
    },
    changed: (id, live) => void deps.send("tasks:live", { id, live }),
    find: (s, id) => findSession(s, engine.get(id)?.cwd ?? "", id),
  });

  // ── called by the hook server / PTY layer ─────────────────────────────

  /** Flags for a task's card, or null for any other card. */
  function launchFor(cardId: string): {
    agent: TaskAgent;
    sessionId: string;
    prompt: string;
    addDirs: string[];
    wanted: () => boolean;
    build: (port: number) => TaskLaunch;
    /** An agent without a screen of its own is opened here instead of in a terminal. */
    acp?: (port: number) => Promise<{ ok: true; backend: LocalPtyBackend } | { ok: false; error: string }>;
  } | { error: string } | null {
    const spec = engine.launchFor(cardId);
    if (!spec || "error" in spec) return spec;
    const level = spec.git ?? "commit";
    const local = spec.profile.runtime.kind === "local";
    const env = deps.shellEnv();
    const guard = local ? gitGuard(dir(), level, env, name => findProgram(name, env)) : gitRestrictions(level);
    spec.env = { ...spec.env, ...guard };
    return {
      agent: spec.agent,
      sessionId: spec.sessionId,
      prompt: spec.prompt,
      // Stopped while its window was being made: nothing is said to it.
      wanted: () => !spec.prompt || engine.mayRun(spec.token),
      addDirs: spec.agent === "claude" ? [] : spec.addDirs,
      ...(speaksAcp(spec.agent) ? { acp: async (port: number) => {
        if (local) Object.assign(spec.env, { DRIFT_HOOK_PORT: String(port), DRIFT_CARD_ID: cardId, DRIFT_RUN_ID: spec.token });
        const deps = { ...acp, wanted: () => engine.mayRun(spec.token), current: () => engine.taskByToken(spec.token) !== undefined };
        if (!spec.profile.connection) return openAcpSession(deps, cardId, spec, port);
        const c = connectionOf(spec.profile);
        if (!c || c.api !== "chat" || spec.agent !== "opencode" || spec.profile.runtime.kind !== "local" ||
            spec.profile.command || stateOf(c) !== "ready" || relay.overLimit(c)) return { ok: false as const, error: "not_ready" };
        seedConfig(c);
        const lease = relay.lease(c.id);
        const release = () => relay.release(lease);
        try {
          const managed = managedOpenCode(c, spec.profile.model, serviceDir(c.id), `http://127.0.0.1:${port}${lease}`);
          const session = await openAcpSession({ ...deps, env: () => isolatedEnvironment(acp.env()) }, cardId, {
            ...spec, profile: { ...spec.profile, model: managed.model }, env: { ...isolatedEnvironment(spec.env), ...managed.env },
          }, port);
          if (!session.ok) { release(); return session; }
          const { backend } = session;
          backend.onExit(release);
          return { ok: true as const, backend: { ...backend, dispose: () => { release(); return backend.dispose(); } } };
        } catch (error) {
          release();
          throw error;
        }
      } } : {}),
      build: (port) => {
        const here = `http://127.0.0.1:${port}`;
        const c = settings.connections.find((x) => x.id === spec.profile.connection);
        if (c) seedConfig(c);
        const l = buildTaskLaunch(spec, `${here}/task/${spec.token}`, c && { connection: c, url: here + relay.lease(c.id) });
        if (spec.agent === "gemini") {
          const file = path.join(taskDir(spec.taskId), "gemini-settings.json");
          writeFileSync(file, geminiTaskSettings(l.mcpUrl), "utf8");
          l.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = file;
        }
        return l;
      },
    };
  }

  function onHook(cardId: string, status: ClaudeAgentStatus, event: string, agentSessionId?: string, raw?: unknown): void {
    const task = engine.taskByCard(cardId);
    if (!task) return;
    if (agentSessionId) engine.signal(cardId, { type: "session-id", id: agentSessionId });
    if (task.agent === "cursor" && (status === "error" || event === "sessionEnd")) {
      forget(cardId);
      if (task.status === "paused" || task.status === "cancelled") return;
      const reason = (raw as { status?: unknown } | null)?.status;
      if (event === "sessionEnd") engine.signal(cardId, { type: "closed" });
      else if (reason === "aborted" || reason === "cancelled") engine.signal(cardId, { type: "unanswered" });
      else engine.signal(cardId, { type: "runtime-error", message: "Cursor CLI 작업이 중단됐습니다. / Cursor CLI stopped without completing the turn." });
      return;
    }
    if (event === "StopFailure") {
      const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const error = String(o.error ?? "unknown");
      const text = [o.error_details, o.last_assistant_message, error].map((x) => (typeof x === "string" ? x.trim() : "")).find(Boolean)!.slice(0, 300);
      const kind = claudeErrorKind(error);
      const session = task.sessions.at(-1);
      void (kind === "limit" && session ? claudeLimitReset(session) : Promise.resolve(undefined)).then((resetsAt) =>
        engine.signal(cardId, { type: "error", error: { kind, text, ...(resetsAt ? { resetsAt } : {}) } })
      );
      return;
    }
    if (event === "PermissionRequest") return; // askPermission()
    activity.poke(task.id);
    if (/^(BeforeTool|preToolUse)$/.test(event)) {
      const call = toolCall(raw, task.cwd);
      const [text = "", ...out] = call.detail.split("\n");
      activity.noteCall(task.id, { tool: call.tool, text, out: out.join("\n") });
    }
    // The call ran: its prompt was answered in the terminal.
    if (event === "PostToolUse" || event === "PostToolUseFailure") {
      engine.finishToolCall(cardId, toolCallRef(raw));
    }
    const s: SessionSignal =
      /^sessionstart$/i.test(event)
        ? { type: "idle" }
        : status === "running"
          ? { type: "working", ...(/prompt|^beforeagent$/i.test(event) ? { prompt: true } : { during: true }) }
          : status === "waiting"
            ? { type: "attention", text: "prompt" }
            : { type: "idle" };
    if (s.type === "working" && s.prompt) {
      left.delete(cardId);
      begun(cardId, true);
    }
    if (s.type === "attention") {
      asking(cardId);
      // Every permission comes with a request of its own: without one it asks something else.
      if (task.agent === "claude") s.text = ownAsks.get(cardId) ?? (engine.isAsked(cardId) ? "prompt" : "dialog");
    }
    if (s.type !== "attention") ownAsks.delete(cardId);
    engine.signal(cardId, s);
  }

  /** What Claude asks where only its terminal can show it. */
  const ownAsks = new Map<string, "question" | "prompt">();
  const quiet = new Map<string, { at: number; n: number }>();
  let looking = false;
  /** Ends and questions that no hook tells of (claude-state.ts). */
  async function lookAtClaude(): Promise<void> {
    if (looking) return;
    looking = true;
    try {
      for (const t of engine.list()) {
        const s = t.sessions.at(-1);
        if (t.agent !== "claude" || !s || (t.session !== "working" && t.session !== "attention")) continue;
        const state = await claudeState(s).catch(() => null);
        const last = quiet.get(s.cardId);
        const n = state?.status !== "idle" ? 0 : last?.at === state.at ? last.n + 1 : 1;
        quiet.set(s.cardId, { at: state?.at ?? 0, n });
        const missed = missedByHooks({ session: t.session, why: t.statusReason?.replace(/^attention:/, ""), state, asked: engine.isAsked(s.cardId) }, n);
        if (!missed || t.sessions.at(-1) !== s) continue;
        if (missed === "unanswered") {
          left.add(s.cardId);
          ownAsks.delete(s.cardId);
          deps.cardState(s.cardId, "claude", "idle");
        } else deps.cardState(s.cardId, "claude", missed === "working" ? "working" : "attention");
        engine.signal(s.cardId, missed === "dialog" ? { type: "attention", text: ownAsks.get(s.cardId) ?? "dialog" } : missed === "working" ? { type: "working", during: true } : { type: "unanswered" });
      }
    } finally {
      looking = false;
    }
  }
  const claudeTimer = setInterval(() => void lookAtClaude(), 2500);
  claudeTimer.unref?.();

  /**
   * A turn has begun: with what was pasted, also when the user changed it, if they entered it. A hook
   * tells of a new prompt, which no answer to a question starts; the terminal's state only that it works.
   */
  function begun(cardId: string, prompt = false): void {
    const e = entering.get(cardId);
    if (e?.sent || (prompt && e?.maybe)) forget(cardId);
  }
  /** The terminal asks something. */
  function asking(cardId: string): void {
    const e = entering.get(cardId);
    if (e) e.asked = true;
  }

  /**
   * The official way of Claude and Codex to let someone else answer a permission prompt. The
   * reply grants this one call only: no rule is stored and no mode is changed.
   */
  async function askPermission(cardId: string, raw: unknown): Promise<object | null> {
    const task = engine.taskByCard(cardId);
    if (!task) return null;
    const call = toolCallRef(raw);
    const { input } = call;
    const reason = engine.checkGit(cardId, call.tool, input);
    if (reason) return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: reason } } };
    const mark = toolCall(raw, task.cwd);
    let question: Approval["question"];
    let asked = "";
    const codex = task.agent === "codex";
    if (mark.tool === "ExitPlanMode") {
      ownAsks.set(cardId, "prompt");
      return null;
    }
    if (mark.tool === "AskUserQuestion") {
      const list = Array.isArray(input.questions) ? (input.questions as Array<Record<string, unknown>>) : [];
      const q = list[0];
      // Several questions at once, or several answers to one: only the terminal can show that.
      if (list.length !== 1 || !q || q.multiSelect === true || typeof q.question !== "string") {
        ownAsks.set(cardId, "question");
        return null;
      }
      asked = q.question;
      const options = (Array.isArray(q.options) ? q.options : []) as Array<Record<string, unknown>>;
      question = { text: asked, options: options.map((x) => ({ label: String(x.label ?? ""), ...(x.description ? { detail: String(x.description) } : {}) })).filter((x) => x.label) };
    }
    asking(cardId);
    const answer = await engine.askApproval(cardId, {
      tool: mark.tool,
      detail: mark.detail,
      risks: [...approvalRisks(mark.tool, mark.target), ...(codex && input.sandbox_permissions === "require_escalated" ? ["sandbox" as const] : [])],
      ...(typeof input.description === "string" ? { note: input.description.slice(0, 300) } : {}),
      ...(question ? { question } : {}),
      // What Codex asks for reaches past its sandbox: each time anew, never "for the rest of the task".
    }, codex ? undefined : call);
    if (!answer) return null;
    const reply = (decision: object) => ({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } });
    if (answer.stop) return reply({ behavior: "deny", message: "The user stopped this task.", ...(codex ? {} : { interrupt: true }) });
    if (question) {
      const text = answer.pick === undefined ? (answer.message ?? "") : (question.options[answer.pick]?.label ?? "");
      return reply({ behavior: "allow", updatedInput: { ...input, answers: { [asked]: text } } });
    }
    return reply(answer.allow ? { behavior: "allow" } : { behavior: "deny", message: answer.message ? `The user said no: ${answer.message}` : "The user said no. Do not try another way to do the same; continue without it or ask." });
  }

  /** Keys that answer or leave a prompt in the session's own terminal. `byHand`: by the user, not by the app for them, who has answered nothing then. */
  const typed = (cardId: string, data: string, byHand = true): void => {
    const at = engine.taskByCard(cardId);
    if (at) {
      const line = lines.get(cardId) ?? new TypedLine();
      line.feed(data, at.session === "attention");
      lines.set(cardId, line);
      // Does nothing unless a message waits for it.
      if (!halfTyped(cardId)) engine.lineFree(cardId);
    }
    // ACP says itself which question was answered (answered), and knows what stands in its line.
    if (speaksAcp(engine.taskByCard(cardId)?.agent ?? "claude")) return;
    // The user was faster than our own Enter. Shift+Enter (ESC CR) and what is pasted only add a line,
    // and while the terminal asks something, Enter answers that. Only Codex says when nothing is asked any more.
    const pasted = entering.get(cardId);
    const t = engine.taskByCard(cardId);
    if (pasted && /(?<!\x1b)[\r\n]$/.test(data)) {
      if (t?.session === "attention" || (pasted.asked && t?.agent !== "codex")) pasted.maybe = true;
      else pasted.sent = true;
    }
    // While Codex waits for Drift, its terminal shows no prompt that a key could answer. What the terminal itself says,
    // such as its colours when old output is drawn again, is no key.
    if (byHand && t?.agent !== "codex" && /[\r\n1-9yn]|^\x1b$/i.test(data) && !/^\x1b[[\]P]/.test(data)) engine.dropApprovals(cardId);
  };

  /** One MCP message of a task session. Null = nothing to answer. */
  function rpc(token: string, msg: Record<string, unknown>): Promise<object | null> {
    const t = engine.taskByToken(token);
    const tools = t ? toolsFor(t.role, {
        delegation: t.policy.delegation === "auto",
        docs: (rootOf(t).kind ?? "dev") !== "dev" || Boolean(rootOf(t).attachments?.length),
        memory: settings.memory,
        // The server runs here, with files that come back from another computer only at the end of a turn.
        server: Boolean(envOf(t)?.dev) && !t.sessions.at(-1)?.remote,
        checks: (rootOf(t).kind ?? "dev") === "dev" && !t.sessions.at(-1)?.remote,
        external: deps.external?.offers(t.id) ?? false,
      }) : null;
    return handleRpc(msg, {
      tools,
      ...(t && tools ? { instructions: instructionsFor(t.role, tools) } : {}),
      onMeta: (meta) => {
        // Codex names its session here; its hooks need a trust step first.
        const turn = meta["x-codex-turn-metadata"] as { session_id?: unknown } | undefined;
        const card = t?.sessions.at(-1)?.cardId;
        if (card && typeof turn?.session_id === "string") {
          engine.signal(card, { type: "session-id", id: turn.session_id });
        }
      },
      call: async (name, args) => {
        // Asked again after everything that takes time: the user may have stopped the task meanwhile.
        const over = (): boolean => !t || engine.taskByToken(token) !== t || t.status === "cancelled";
        if (over()) return { error: "This session is no longer attached to a Drift task." };
        if (name.startsWith("doc_") && t) {
          const card = t.sessions.at(-1)?.cardId;
          const r = await files.tool(rootOf(t), t, taskDir(t.id), name, args, async (what) => {
            // "Ask before every change" covers files Drift writes for the AI too.
            if (over()) return false;
            if (t.policy.permission !== "ask" || !card) return true;
            return (await engine.askApproval(card, { tool: name, detail: what, risks: [] }))?.allow === true && !over();
          }, () => !over() && engine.mayRun(token));
          if (r.image && isQaRole(t.role)) saveShot(token, t.id, r);
          return r;
        }
        if (name === "dev_server" && t) return serverTool(t, args);
        if (name.startsWith("external_") && t) {
          if (!deps.external || !engine.mayRun(token)) return { error: "Not available now." };
          const a = (args && typeof args === "object" ? args : {}) as { text?: unknown; id?: unknown };
          if (name === "external_read" && !a.id) return { error: "id is required" };
          const r = await deps.external.lookUp(t.id, name === "external_read" ? { id: String(a.id) } : { text: String(a.text ?? "") });
          return over() ? { error: "This session is no longer attached to a Drift task." } : r;
        }
        if (!name.startsWith("web_")) return engine.callTool(token, name, args);
        const card = t?.sessions.at(-1)?.cardId;
        if (!t || !card) return { error: "No session." };
        const r = await deps.webTool(card, name, args);
        if (r.image && name === "web_screenshot") saveShot(token, t.id, r);
        return r;
      },
    });
  }

  /** What a reviewer looked at is kept as evidence. */
  function saveShot(token: string, taskId: string, r: ToolResult): void {
    const ext = r.image!.mimeType === "image/png" ? "png" : "jpg";
    const file = path.join(taskDir(taskId), `screen-${new Date().toISOString().replace(/[:.]/g, "-")}.${ext}`);
    try {
      writeFileSync(file, Buffer.from(r.image!.data, "base64"));
      engine.addEvidence(token, file);
      r.text = `${r.text ?? ""}\nSaved: ${file}`;
    } catch (err) {
      console.error("[tasks] screenshot could not be saved", err);
    }
  }

  const rootOf = (t: Task): Task => engine.get(t.rootId) ?? t;

  // ── renderer ──────────────────────────────────────────────────────────

  function act(action: TaskAction, id: string): unknown {
    switch (action) {
      case "seen": {
        try {
          const rows = JSON.parse(id);
          if (Array.isArray(rows)) return acknowledge(rows);
        } catch { /* malformed receipt */ }
        return { error: "bad_request" };
      }
      case "resend-instructions": case "keep-instructions": return engine.recoverInstructions(id, action === "resend-instructions");
      case "pause": return engine.pause(id);
      case "resume": return engine.resume(id);
      case "cancel": return engine.cancel(id);
      case "retry": return engine.retry(id);
      case "start": case "worktree": case "over": case "first": return engine.startNow(id, action);
      case "recheck": return engine.recheck(id);
      case "fix": return engine.requestFix(id);
      case "accept": return engine.accept(id);
      case "archive": return engine.archive(id, true);
      case "unarchive": return engine.archive(id, false);
      case "session": return engine.showSession(id);
      case "wait": return engine.waitForReset(id);
      case "check": return engine.checkCurrent(id).then(() => ({ ok: true }));
      case "server-start": return startServer(id);
      case "server-stop": return stopServer(id);
      case "tidy": return engine.tidy(id);
      case "origin-seen": return engine.originSeen(id, false);
      case "origin-tell": return engine.originSeen(id, true);
      default: return { error: "unknown_action" };
    }
  }

  function tell(rootIds: string[]): void {
    deps.send("tasks:changed", {
      roots: rootIds.map((id) => ({ id, tasks: engine.family(id).map(view) })),
      accounts: engine.accounts(),
      decisions: engine.decisions(),
      signedOut: signedOut(),
      missing: missing(),
      requests: requestsView(),
    } satisfies TasksChange);
  }
  const signedOut = (): string[] => settings.profiles.filter(isOut).map((p) => p.id);
  let gone: { at: number; ids: string[] } = { at: 0, ids: [] };
  /** Looking for programs costs time, and this is asked at every change. */
  function missing(): string[] {
    if (Date.now() - gone.at > 60_000) gone = { at: Date.now(), ids: settings.profiles.filter((p) => (speaksAcp(p.agent) || p.runtime.kind !== "local") && isMissing(p)).map((p) => p.id) };
    return gone.ids;
  }

  /** A folder in the user's documents, named after the day and the work. */
  /** The first words of the request, whole words only: "분기 매출 보고서", not a name cut mid-word. */
  function shortName(goal: string): string {
    const words = safeName(titleFromGoal(goal)).split(/\s+/);
    let out = "";
    for (const w of words) {
      if (out && out.length + w.length > 24) break;
      out = out ? `${out} ${w}` : w.slice(0, 30);
    }
    return out.replace(/[\s([{.,'"-]+$/, "");
  }
  function newWorkFolder(goal: string): string {
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const name = `${day} ${shortName(goal)}`.trim();
    let p = path.join(deps.workFolder(), name);
    for (let n = 2; existsSync(p); n++) p = path.join(deps.workFolder(), `${name} (${n})`);
    mkdirSync(p, { recursive: true });
    return p;
  }

  /** Start work from any client. Files are copied before the task exists, so a bad one stops it. */
  function newTask(input: Omit<NewTaskInput, "files">, incoming: IncomingFile[] = []): { ok: true; id: string } | { error: string } {
    if (!String(input.goal ?? "").trim()) return { error: "empty_goal" };
    if (tooLong(input.goal, input.origin ? MAX_TEAM_ASK : MAX_ASK)) return { error: "too_long" };
    let cwd = typeof input.cwd === "string" ? input.cwd.trim() : "";
    if (cwd && (!existsSync(cwd) || !statSync(cwd).isDirectory())) return { error: "no_folder" };
    if (cwd && deps.notHere?.(cwd)) return { error: "own_folder" };
    const attachments = files.attach(incoming);
    if ("error" in attachments) return attachments;
    const made = cwd ? "" : (cwd = newWorkFolder(String(input.goal)));
    const r = measured("create", () => engine.create({ ...input, cwd: path.resolve(cwd), attachments }));
    if ("error" in r) {
      files.detach(attachments);
      if (made) try { rmdirSync(made); } catch { /* not empty: not ours any more */ }
    }
    return r;
  }

  /** The main folder of the repository `folder` is a worktree of, or the same folder under the name it is known by. "": itself. */
  async function mainOf(folder: string): Promise<string> {
    const main = await mainWorktree(folder).catch(() => null);
    if (main) return main;
    // A link to a folder that is a project already.
    const real = await realpath(folder).catch(() => folder);
    return real !== folder && (settings.projects[real] || engine.list().some((t) => t.role === "lead" && t.id === t.rootId && homeOf(t) === real)) ? real : "";
  }
  /**
   * The project of a folder: the one it was joined to, else the one of the repository's main folder. A folder the
   * user added as a project of its own stays one.
   */
  const boardLevels = new Map<string, GitLevel>();
  function projectFor(folder: string, main?: string): string {
    const direct = projectKey(settings.projects, folder);
    if (direct !== folder || settings.projects[folder]) return direct;
    return projectKey(settings.projects, main || folder);
  }
  /** After folders were joined or taken apart: the tasks follow, except where the user chose the project of one. */
  function sortProjects(): void {
    for (const t of engine.list()) if (t.role === "lead" && !t.projectSet && t.main !== undefined) engine.setProject(t.id, projectFor(homeOf(t), t.main), false);
  }
  /** Tasks of earlier versions: noted once. What lies at that path later belongs to other tasks. */
  async function noteMains(): Promise<void> {
    const old = engine.list().filter((t) => t.role === "lead" && t.main === undefined);
    for (const dir of new Set(old.map(homeOf))) {
      const there = existsSync(dir) ? await mainOf(dir) : "";
      for (const t of old) {
        if (homeOf(t) !== dir) continue;
        // What was written down when it was made counts more than what lies there today, unless it only says where the folder was joined to.
        const was = t.project && t.project !== dir && !t.projectSet ? t.project : "";
        const joinedTo = was && settings.projects[was]?.also?.some((d) => d === dir || d === there);
        engine.setMain(t.id, was && !joinedTo ? was : there);
      }
    }
    sortProjects();
  }
  void noteMains();

  const requests = createRequests({ ledger: engine.requests, prune: engine.forgetOld });
  const requestsView = (): RequestsView => ({ ledger: engine.requests.id, now: engine.requests.clock(), ...(newer ? { problem: "state_newer" } : engine.requests.clockAhead() ? { problem: "clock_ahead" } : {}) });
  type NewAsk = Omit<NewTaskInput, "files" | "takeOver"> & Omit<Asked, "requestId"> & { /** What the user wrote, when more has been added to it on the way here. */ said?: string };
  /** The same request again, because its answer was lost or the app was closed: the task it made, not a second one. */
  function begin(input: NewAsk, incoming: IncomingFile[], takeOver: boolean): ReturnType<typeof makeTask> {
    if (newer) return Promise.resolve({ error: "state_newer" });
    const { stamp, strict, said, ...rest } = input;
    const what = { goal: said ?? rest.goal, cwd: rest.cwd, team: rest.origin?.team?.taskId };
    return Promise.resolve(requests.once("create", { requestId: rest.requestId, stamp, strict }, hashOfRequest("create", what, incoming), (taken) => makeTask(rest, incoming, takeOver, taken)));
  }
  /** A new task; one made from a team task first tells the team who takes it. */
  async function makeTask(input: Omit<NewTaskInput, "files" | "takeOver">, incoming: IncomingFile[], takeOver: boolean, taken: () => void): Promise<{ ok: true; id: string; /** Made by an earlier try of the same request, as it was sent then. */ already?: true } | { error: string; by?: string }> {
    const wanted = input.profileId ?? settings.roles.lead ?? settings.defaultProfileId;
    const chosen = settings.profiles.find((p) => p.id === wanted);
    const folder = typeof input.cwd === "string" && input.cwd.trim() ? path.resolve(input.cwd.trim()) : "";
    // Both probes must finish before resolving policy or claiming team work.
    const main = await prepareIntake(
      () => folder ? mainOf(folder) : Promise.resolve(""),
      () => checkSignIns(chosen && isOut(chosen) ? 0 : 30_000),
    );
    if (folder) {
      const at = folder;
      // The project on screen counts, also when the task works in another folder.
      const chosen = typeof input.project === "string" && input.project ? input.project : "";
      const found = projectFor(at, main);
      input = { ...input, main, project: chosen || found, ...(chosen && chosen !== found ? { projectSet: true as const } : {}) };
    } else if (typeof input.project === "string" && input.project) input = { ...input, projectSet: true as const };
    // Somebody who has just signed in must not be told otherwise by an old answer.
    if (chosen && isOut(chosen) && !input.hold) return { error: "ai_signed_out" };
    const ref = input.origin?.team;
    if (!ref) {
      taken();
      return newTask(input, incoming);
    }
    const lead = settings.profiles.find((p) => p.id === (input.profileId || settings.roles.lead || settings.defaultProfileId))?.agent;
    const name = lead ? AGENT_NAMES[lead] : "AI";
    const claimed = await deps.team.claim(ref, name, takeOver);
    if ("error" in claimed) return claimed;
    taken();
    const r = newTask(input, incoming);
    if ("error" in r) deps.team.release(ref, name);
    return r;
  }

  /** Only what the user saw and confirmed leaves this computer. */
  async function share(p: { id: string; channel: string; name: string; text: string; files?: string[] }): Promise<{ ok: true } | { error: string }> {
    const t = engine.get(String(p.id));
    const o = t?.origin;
    if (t && o?.team) {
      const list = (p.files ?? []).map((f) => outputPath(t.id, String(f)));
      if (list.some((f) => !f)) return { error: "file" };
      const r = deps.team.change({ workspaceId: o.team.workspaceId, kind: "result", taskId: o.team.taskId, text: String(p.text), files: list as string[], agent: AGENT_NAMES[t.agent] });
      return "error" in r ? r : engine.markShared(t.id, { at: Date.now(), channel: o.channel, name: "" });
    }
    const r = await deps.upload({ channels: [String(p.channel)], name: String(p.name), text: String(p.text) });
    if ("error" in r) return r;
    return engine.markShared(p.id, { at: Date.now(), channel: p.channel, name: p.name });
  }

  const state = (): TasksState => ({
    tasks: engine.list().map(view),
    settings,
    services: services(),
    agents: agentsInstalled(),
    signedOut: signedOut(),
    missing: missing(),
    hosts: deps.hosts().map((h) => ({ id: h.id, name: h.name || h.host, ...(h.name && h.name !== h.host ? {} : { bare: true as const }) })),
    accounts: engine.accounts(),
    decisions: engine.decisions(),
    live: activity.live(),
    requests: requestsView(),
  });

  /** Where a task's changes are counted from. */
  function changeBase(id: string): { cwd: string; from: TreeSnapshot; only?: string[]; alone?: boolean } | null {
    const t = engine.get(id);
    const base = t && rootOf(t).baseline;
    if (!t || !base) return null;
    // A part in a worktree of its own began at the commit the whole started from.
    if (t.id !== t.rootId && t.worktree) return { cwd: t.cwd, from: { git: true, head: base.head, files: {} }, alone: true };
    // What came after the end is somebody else's.
    const only = ["done", "cancelled", "failed"].includes(t.status) || t.id !== t.rootId ? t.report?.changedFiles : undefined;
    return { cwd: rootOf(t).projectDir, from: base, ...(only ? { only } : {}), ...(rootOf(t).worktree ? { alone: true } : {}) };
  }
  async function changes(id: string): Promise<TaskChanges | { error: string }> {
    const b = changeBase(id);
    if (!b) return { error: "no_base" };
    if (!existsSync(b.cwd)) return { error: "folder_gone" };
    // It says that nothing changed.
    if (b.only && !b.only.length) return { git: b.from.git, branch: "", files: [], more: 0 };
    return changesSince(b.cwd, b.from, b.only, (all, to, top) => engine.ours(id, all, to, top), b.alone);
  }
  async function changeDiff(id: string, file: string): Promise<{ diff: string; truncated: boolean } | { error: string }> {
    const b = changeBase(id);
    const list = await changes(id);
    if (!b || "error" in list) return { error: "no_base" };
    return list.files.some((f) => f.path === file) ? diffSince(b.cwd, b.from, file) : { error: "not_found" };
  }

  /** More instructions, with files when there are some. */
  function instruct(id: string, text: string, incoming: IncomingFile[] = [], requestId?: string, options?: import("../../src/shared/task-core").InstructionOptions, more: Omit<Asked, "requestId"> = {}): { ok: true } | { error: string } {
    if (newer) return { error: "state_newer" };
    // Whether it goes in now or later depends on the task, and may be another when it is sent again.
    const change = options?.mode === "edit" || options?.mode === "cancel" ? { mode: options.mode, on: options.id, revision: options.revision } : {};
    return requests.once("instruct", { requestId, ...more }, hashOfRequest("instruct", { id, text, ...change }, incoming), (taken): { ok: true } | { error: string } => {
      const t = engine.get(id);
      if (!t) return { error: "not_found" };
      if (tooLong(text)) return { error: "too_long" };
      const first = rootOf(t).attachments?.[0];
      const added = files.attach(incoming, first ? path.dirname(first.path) : undefined);
      if ("error" in added) return added;
      taken(id);
      const r = measured("instruct", () => engine.instruct(id, text, false, added, requestId, options));
      if ("error" in r) files.detach(added);
      return r;
    });
  }
  /** Gives a task to another AI: that costs a new session, so it is done once for each request. */
  function handoff(id: string, profileId: string, asked: Asked = {}): { ok: true } | { error: string } {
    return requests.once("handoff", asked, hashOfRequest("handoff", { id, profileId }), (taken) => {
      taken(id);
      return engine.handoff(id, profileId);
    });
  }
  /**
   * `retry` and `recheck` use the AI again, so each request does it once. `seen`: what the user had before their eyes when
   * they stopped or accepted it (pressedFor). When that is no longer so, they decide again.
   */
  function askAct(action: TaskAction, id: string, asked: Asked & { seen?: unknown } = {}): unknown {
    if (newer && action !== "seen" && action !== "session") return { error: "state_newer" };
    if (typeof asked.seen === "string") {
      const t = engine.get(id);
      const stand = t && pressedFor(action, t, rootOf(t));
      if (stand !== undefined && stand !== asked.seen) return { error: "changed" };
    }
    if ((action !== "retry" && action !== "recheck" && action !== "fix") || asked.requestId === undefined) return act(action, id);
    return requests.once(action, asked, hashOfRequest(action, { id }), (taken) => {
      taken(id);
      return act(action, id) as { ok: true } | { error: string };
    });
  }

  /** The conversation of a Codex session that never told its id: by its brief, or by the words it was given first. */
  function findSession(s: TaskSession, cwd: string, id: string): string {
    const own = markOfSession(engine.get(id), s);
    const others = engine.list().filter((o) => o.id !== id).flatMap((o) => o.sessions.map((x) => ({ x, cwd: o.cwd, first: markOfSession(o, x) })));
    return findCodexSession(own ? { ...s, first: own } : s, cwd, id, {
      taken: new Set(others.map((o) => o.x.sessionId)),
      rivals: others.filter((o) => own && o.first === own && o.x.agent === s.agent && !o.x.sessionId && o.cwd === cwd && o.x.startedAt > s.startedAt - 60_000).map((o) => o.x.startedAt),
    });
  }

  /** What the user calls a task and how it is done. */
  function edit(id: string, c: { title?: unknown; mode?: unknown; grants?: unknown; git?: unknown }): { ok: true } | { error: string } {
    if (typeof c?.title === "string") return engine.rename(id, c.title);
    if (typeof c?.mode === "string") return engine.setMode(id, c.mode);
    if (c?.grants === false) return engine.clearGrants(id);
    if (typeof c?.git === "string") return engine.setGit(id, c.git);
    return { error: "unknown_action" };
  }
  /** Forgets a chat. What Drift kept for it goes to the trash; the project's files, commits and the AI tools' own logs stay. */
  async function remove(id: string): Promise<{ ok: true; cards: string[] } | { error: string }> {
    const root = engine.get(id);
    const given = path.join(dir(), "files", "input");
    const kept = root ? [path.join(dir(), "files", root.id), ...engine.family(id).map((t) => envDir(t.id)), ...(root.attachments ?? []).map((a) => path.dirname(a.path)).filter((d) => path.dirname(d) === given)] : [];
    const r = engine.remove(id);
    if ("error" in r) return r;
    // Somebody may have made a project of what lies there.
    const used = engine.list().map((t) => t.projectDir);
    for (const f of new Set(kept)) if (existsSync(f) && !used.some((d) => d === f || d.startsWith(f + path.sep))) await deps.trash(f).catch((err: unknown) => console.warn("[tasks] could not be put in the trash", codeOf(err)));
    return { ok: true, cards: r.cards };
  }

  /** A deliverable by the name an AI gave it, or an older version Drift kept. */
  const outputPath = (id: string, raw: string): string | null => evidencePath(id, raw);

  /** Evidence is named by AIs: only files of this task or its project open. */
  function evidencePath(taskId: string, raw: string): string | null {
    const t = engine.get(taskId);
    if (!t) return null;
    return files.find(rootOf(t), t, raw, taskDir(t.id));
  }

  async function evidence(taskId: string, raw: string): Promise<TaskEvidence> {
    const file = evidencePath(taskId, raw);
    if (!file || !statSync(file).isFile()) return { error: "not_found" };
    const mime = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" }[
      path.extname(file).slice(1).toLowerCase()
    ];
    if (statSync(file).size > 20 * 1024 * 1024) return { error: "too_big" };
    const buf = await readFile(file);
    if (mime) return { kind: "image", dataUrl: `data:${mime};base64,${buf.toString("base64")}`, path: file };
    if (buf.subarray(0, 4096).includes(0)) return { error: "binary" };
    return { kind: "text", text: buf.toString("utf8").slice(0, 200_000), path: file };
  }

  // Looking for a missing CLI runs `where` synchronously (~100 ms), and the
  // renderer reads the state on every task event.
  let agents: { at: number; value: TasksState["agents"] } | null = null;
  function agentsInstalled(): TasksState["agents"] {
    if (agents && Date.now() - agents.at <= 60_000) return agents.value;
    // Each `acp` profile names its own program: see `missing`.
    const value = { ...Object.fromEntries(CLI_AGENTS.map((a) => [a, deps.agentInstalled(a)])), acp: true } as TasksState["agents"];
    agents = { at: Date.now(), value };
    void checkSignIns();
    return value;
  }

  const { check, isOut } = loginChecks(deps.signedOut, () => tell([]));
  function checkSignIns(olderThan = 30_000): Promise<void> {
    const known = agents && Date.now() - agents.at <= 60_000 ? agents.value : null;
    const installed = new Set<TaskAgent>(CLI_AGENTS.filter(a => known ? known[a] : deps.agentInstalled(a)));
    return check(settings.profiles.filter(p => installed.has(p.agent)), olderThan);
  }

  function registerIpc(host: IpcMain): void {
    const ipc: Pick<IpcMain, "handle" | "on"> = {
      on: host.on.bind(host),
      handle: (channel, answer) => host.handle(channel, (...a) => {
        const r: unknown = answer(...a);
        if (r instanceof Promise) void r.then((x) => noted(channel, x), (err) => trouble(channel, err));
        else noted(channel, r);
        return r;
      }),
    };
    ipc.handle("tasks:state", state);
    ipc.handle("tasks:sessions", (): TaskOpenRequest[] => [...openNow.values()].filter((o) => (engine.taskByCard(o.cardId)?.session ?? "closed") !== "closed"));
    const paths = (v: unknown): IncomingFile[] => (Array.isArray(v) ? v.map((p) => ({ path: String(p) })) : []);
    ipc.handle("tasks:create", (_e, input: NewTaskInput) => {
      const { files: list, takeOver, ...rest } = input ?? {};
      return onDisk(begin(rest, paths(list), takeOver === true));
    });
    ipc.handle("tasks:decide", (_e, p: { id: string; option?: string; text?: string }) =>
      done(engine.decide(String(p?.id ?? ""), { ...(p?.option === undefined ? {} : { option: String(p.option) }), ...(p?.text ? { text: String(p.text) } : {}) }))
    );
    ipc.handle("tasks:pick-files", async () =>
      (await deps.pickFiles()).map((p) => ({ name: path.basename(p), path: p, size: statSync(p).size }))
    );
    ipc.handle("tasks:open-output", async (_e, p: { id: string; file: string }) => {
      const file = outputPath(String(p?.id ?? ""), String(p?.file ?? ""));
      if (!file) return false;
      // Written by an AI: a program is shown in its folder, never started.
      if (RUNNABLE_RE.test(file)) {
        deps.reveal(file);
        return true;
      }
      return deps.openFile(file);
    });
    ipc.handle("tasks:save-output", async (_e, p: { id: string; file: string }) => {
      const file = outputPath(String(p?.id ?? ""), String(p?.file ?? ""));
      return file ? deps.saveCopy(file) : false;
    });
    ipc.handle("tasks:version-text", async (_e, p: { id: string; n: number; name: string }) => {
      const t = engine.get(String(p?.id ?? ""));
      return t ? files.versionText(t, Number(p.n), String(p.name)).catch(() => null) : null;
    });
    ipc.handle("tasks:memory", (_e, d: string) => notes.list(String(d)));
    ipc.handle("tasks:memory-edit", (_e, p: { dir: string; id: string | null; change: { text?: string; kind?: string; pinned?: boolean } }) => {
      if (p.id) return notes.edit(String(p.dir), p.id, p.change ?? {});
      memory.add(String(p.dir), p.change?.kind, String(p.change?.text ?? ""), "user");
      return notes.list(String(p.dir));
    });
    ipc.handle("tasks:act", (_e, p: { action: TaskAction; id: string } & Asked & { seen?: string }) => askAct(p?.action, String(p?.id ?? ""), p));
    ipc.on("tasks:flush-storage", (e) => e.sender.session.flushStorageData());
    ipc.handle("tasks:instruct", (_e, p: { id: string; text: string; files?: string[]; requestId?: string; options?: import("../../src/shared/task-core").InstructionOptions; stamp?: unknown; strict?: boolean }) => onDisk(instruct(String(p?.id ?? ""), String(p?.text ?? ""), paths(p?.files), p?.requestId, p?.options, { stamp: p?.stamp, strict: p?.strict })));
    ipc.handle("tasks:requests", (_e, p: { ids?: string[]; ledger?: string }) => ({ ...requestsView(), of: requests.status((p?.ids ?? []).map((id) => ({ id })), p?.ledger) }));
    ipc.handle("tasks:preview", (_e, p: { id: string; url?: string }) => preview(String(p?.id ?? ""), String(p?.url ?? "")));
    ipc.handle("tasks:servers", async (_e, id: string) => {
      const t = engine.get(String(id));
      return t ? devServers([...new Set([t.cwd, t.projectDir])]) : [];
    });
    ipc.handle("tasks:server-log", (_e, id: string) => serverLog(String(id)));
    ipc.handle("tasks:resources", resources);
    ipc.handle("tasks:handoff", (_e, p: { id: string; profileId: string } & Asked) => handoff(String(p?.id ?? ""), String(p?.profileId ?? ""), p));
    ipc.handle("tasks:take-proposal", (_e, p: { id: string; proposalId: string }) =>
      engine.takeProposal(String(p?.id ?? ""), String(p?.proposalId ?? ""))
    );
    ipc.handle("tasks:set-project", (_e, p: { id: string; project: string }) => engine.setProject(String(p?.id ?? ""), String(p?.project ?? "")));
    ipc.handle("tasks:edit", (_e, p: { id: string; change: { title?: string; mode?: string; grants?: false; git?: string } }) => edit(String(p?.id ?? ""), p?.change));
    ipc.handle("tasks:remove", (_e, id: string) => remove(String(id)));
    ipc.handle("tasks:settings", (_e, raw, base?: unknown): TaskSettings => saveSettings(raw, base));
    ipc.handle("tasks:provider-models", async (_e, p: { connection: unknown; key?: string }) => {
      const [c] = normalizeConnections([p?.connection]);
      if (!c) return { models: [], error: "bad_address" };
      const before = settings.connections.find(x => x.id === c.id);
      const key = typeof p.key === "string" ? p.key.trim() :
        before && new URL(before.baseUrl).origin === new URL(c.baseUrl).origin ? keyOf(before) : "";
      if (c.auth !== "none" && !key) return { models: [], error: "no_key" };
      return relay.listProviderModels(c, c.auth === "none" ? "" : key);
    });
    ipc.handle("tasks:connection-save", (_e, p: { connection: unknown; key?: string }) => saveConnection(p?.connection, typeof p?.key === "string" ? p.key : undefined));
    ipc.handle("tasks:connection-remove", (_e, id: string) => removeConnection(String(id)));
    ipc.handle("tasks:changes", (_e, id: string) => changes(String(id)));
    ipc.handle("tasks:change-diff", (_e, p: { id: string; file: string }) => changeDiff(String(p?.id ?? ""), String(p?.file ?? "")));
    ipc.handle("tasks:activity", (_e, id: string): Promise<ActivityLog> => activity.log(String(id)));
    ipc.handle("tasks:usage", (): Promise<TaskUsage> => usage.collect(engine.list()));
    ipc.handle("tasks:evidence", (_e, p: { id: string; file: string }) => evidence(String(p?.id ?? ""), String(p?.file ?? "")));
    ipc.handle("tasks:reveal", (_e, p: { id: string; file: string }) => {
      const file = evidencePath(String(p?.id ?? ""), String(p?.file ?? ""));
      if (file) deps.reveal(file);
      return Boolean(file);
    });
    ipc.handle("tasks:share-preview", (_e, id: string) => {
      const t = engine.get(String(id));
      return t ? shareText(t) : "";
    });
    ipc.handle("tasks:share", (_e, p: Parameters<typeof share>[0]) => share(p));
  }

  /** The same work from another client than the window: what a phone may do is decided in electron/mobile. */
  /** "" takes the page away. */
  function preview(id: string, raw: string): { ok: true } | { error: string } {
    const url = raw ? cleanPreview(raw) : "";
    return url === null ? { error: "bad_address" } : engine.setPreview(id, url);
  }

  const client = {
    acknowledge,
    trouble,
    state,
    begin,
    instruct,
    onDisk,
    done,
    act: askAct,
    requests: { view: requestsView, status: requests.status },
    edit,
    share,
    shareText: (id: string): string => { const t = engine.get(id); return t ? shareText(t) : ""; },
    decide: engine.decide,
    handoff,
    setOrigin: engine.setOrigin,
    setOriginAccount: engine.setOriginAccount,
    markShared: engine.markShared,
    takeProposal: engine.takeProposal,
    /** A file of the task by the name its AI gave it; nothing else of this computer. */
    file: evidencePath,
    usage: (): Promise<TaskUsage> => usage.collect(engine.list()),
    memory: { list: notes.list, add: memory.add, edit: notes.edit },
    activity: activity.log,
    changes,
    changeDiff,
    serverLog,
    resources,
  };

  return {
    client,
    checkAgent,
    registerIpc,
    launchFor,
    aiRelay: relay.handle,
    askPermission,
    boardGit(cardId: string, cwd: string) {
      const level = settingsFor(settings, projectFor(cwd)).policy.git;
      boardLevels.set(cardId, level);
      if (level === "stop") return null;
      const env = deps.shellEnv();
      return gitGuard(dir(), level, env, name => findProgram(name, env));
    },
    beforeGitTool(cardId: string, raw: unknown) {
      const call = toolCallRef(raw);
      const level = boardLevels.get(cardId);
      const action = level && gitAction(call.tool, call.input);
      if (level && action && gitDenied(level, action)) return gitMessage(level, action);
      return engine.checkGit(cardId, call.tool, call.input);
    },
    gitResult: engine.gitResult,
    typed,
    halfTyped,
    onHook,
    rpc,
    /** What the terminal shows. Codex says there, and only there, that it works. */
    signal(cardId: string, s: SessionSignal): void {
      if (s.type === "closed") lines.delete(cardId);
      if (s.type === "closed") boardLevels.delete(cardId);
      if (s.type === "working") begun(cardId);
      if (s.type === "attention") asking(cardId);
      engine.signal(cardId, s);
      if (s.type === "closed") forget(cardId);
    },
    syncOrigins: engine.syncOrigins,
    noteCost: engine.noteCost,
    noteAccount: engine.noteAccount,
    /** Plan use a Claude statusline showed: of a task's account, or of the default one. */
    noteClaudeUse(cardId: string, u: { fiveHour?: PlanWindow; sevenDay?: PlanWindow }): void {
      const s = engine.taskByCard(cardId)?.sessions.at(-1);
      const row = (name: string, w?: PlanWindow) => (w ? [{ name, usedPercent: w.usedPercent, ...(w.resetsAt ? { resetsAt: w.resetsAt * 1000 } : {}) }] : []);
      engine.noteAccount({ agent: "claude", configDir: s?.configDir }, [...row("5h", u.fiveHour), ...row("7d", u.sevenDay)]);
    },
    /** The user installed, named or signed in to a tool. */
    toolsChanged(): void {
      agents = null;
      gone.at = 0;
      lookAgain();
      void checkSignIns(0);
    },
    /** How many tasks are in which state; for diagnostics. */
    counts(): Record<string, number> {
      const n: Record<string, number> = {};
      for (const t of engine.list()) n[t.status] = (n[t.status] ?? 0) + 1;
      return n;
    },
    runIsOver: (run: string): boolean => !engine.taskByToken(run),
    isTaskCard: (cardId: string): boolean => Boolean(engine.taskByCard(cardId)),
    /** A session that checks someone else's work: nothing else may be put into it. */
    isReviewer: (cardId: string): boolean => isQaRole(engine.taskByCard(cardId)?.role ?? "lead"),
    sessionOf: (cardId: string) => engine.taskByCard(cardId)?.session,
    agentOf: (cardId: string) => engine.taskByCard(cardId)?.agent,
    dispose(): void {
      clearInterval(claudeTimer);
      for (const id of [...entering.keys()]) forget(id);
      activity.dispose();
      runner.dispose();
      engine.dispose();
      relay.flush();
      flushSave();
    },
  };
}

export type TaskService = ReturnType<typeof createTaskService>;
