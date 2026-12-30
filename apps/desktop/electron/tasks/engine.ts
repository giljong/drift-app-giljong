import { requiresFullCheck } from "../verify-scope";
/**
 * Task engine: turns one instruction into a lead session, optional subtasks,
 * independent QA and a result — by reacting to events (hooks, MCP calls, PTY
 * state, user actions). It never asks an AI for status and never polls one.
 *
 * All I/O comes in through `deps`, so the whole flow runs in unit tests.
 */
import { grantsFor, isGranted, modeOf, modePolicy, type TaskMode } from "../../src/shared/task-mode";
import { createHash } from "node:crypto";
import { availableParallelism, freemem } from "node:os";
import { markOfWords } from "./first-words";
import { existsSync, lstatSync, statSync, realpathSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ToolCallRef } from "./tool-call";
import { needsChecks, planQa, type FileChange } from "../../src/shared/qa-plan";
import { cutSomewhere, joined, repoOf, scopeOf, versionsOf, within, type Scoped } from "../../src/shared/task-scope";
import { chooseProfile, mayAutoUse, type RouteNeed, type RouteReason } from "../../src/shared/routing";
import {
  AUTO_PROFILE,
  FIRST_WORDS,
  checkFailureText,
  checksOutcome,
  checksReason,
  roundDefects,
  fixableOf,
  MAX_ADDENDA,
  MAX_AI_MESSAGES,
  MAX_CHILDREN,
  TOLD_ADDENDA,
  modeText,
  type BriefContext,
  accountKey,
  accountUse,
  aggregateQa,
  canMove,
  childrenResultText,
  combinedReport,
  cleanText,
  MAX_ASK,
  MAX_TEAM_ASK,
  tooLong,
  decideStarts,
  againText,
  defectsText,
  earlyDefectsText,
  followUps,
  REVIEW_AGAIN,
  fingerprintOf,
  isFinished,
  isQaRole,
  isSettled,
  leadBrief,
  NUDGE_TEXT,
  normalizePolicy,
  parseDelegation,
  holdsSlot,
  missedLanguage,
  parseQaReport,
  parseReport,
  pickSuccessor,
  planRecheck,
  profileFor,
  qaBrief,
  qaRole,
  recheckText,
  sameDefects,
  titleFromGoal,
  workerBrief,
  qaKindOf,
  QA_KINDS,
  type AccountState,
  type AgentProfile,
  type LocalVerify,
  type OutputVersion,
  type QaKind,
  type QaRound,
  type QaVerdict,
  type Task,
  type TaskAgent,
  type TaskAttachment,
  type InstructionOptions,
  type TaskHandoff,
  type TaskMessage,
  type TaskOrigin,
  type TaskPolicy,
  type TaskQuestion,
  type TaskReport,
  type TaskRole,
  type TaskSession,
  type TaskSettings,
  type TaskStatus,
  type TreeSnapshot,
  type TurnError,
  type WaitReason,
  type Worker,
  untangled,
  envOwner,
  homeOf,
  projectOf,
  projectKey,
  normGoal,
  placeOf,
  settingsFor,
  scopesOf,
  gitStanding,
  placeWorks,
  canTakeOver,
} from "../../src/shared/task-core";
import { decisionsOf, needsConsent, type Approval, type Decision } from "../../src/shared/decisions";
import { detectKind, isDocumentFile, WORK_KINDS, type WorkKind } from "../../src/shared/work-kind";
import { spentOn } from "../../src/shared/task-standing";
import { conditionBrief, linkCases, missingEvidence } from "./review-evidence";
import { reviewEvidence, type ReviewRound } from "../../src/shared/review-evidence";
import { capGit, GIT_LEVELS, gitAction, gitDenied, gitMessage, gitRule, looserGit, type GitLevel } from "../../src/shared/git-policy";
import { isShort, startsOf, type StartHow } from "../../src/shared/task-waits";
import { quoted } from "../../src/shared/issues";
import { originNews, type RequestList } from "../../src/shared/task-origin";
import { handoffNote, type HandoffFacts } from "../../src/shared/task-handoff";
import { onAccount } from "../../src/shared/account-policy";
import { identity, nextAllowed, permitted } from "../../src/shared/project-access";
import { createLedger, type LedgerState, type RequestRow } from "../../src/shared/request-ledger";

export type LaunchSpec = {
  git?: TaskPolicy["git"];
  taskId: string;
  token: string;
  agent: TaskAgent;
  profile: AgentProfile;
  cwd: string;
  /** The same folder as the agent sees it, on another computer. */
  placeCwd?: string;
  /** Resume this CLI session; empty = new one. */
  sessionId: string;
  prompt: string;
  /** The whole assignment, for an agent that turns out not to know the conversation any more. */
  freshPrompt?: string;
  /** The messages in the prompt. */
  ids?: string[];
  permission: TaskPolicy["permission"];
  /** Folders the session may use besides cwd. */
  addDirs: string[];
  /** Folders the session may only read (the user's attachments). */
  readDirs: string[];
  /** Product folder a reviewer must not edit. */
  readOnlyDir?: string;
  env: Record<string, string>;
};

export type OpenRequest = {
  taskId: string;
  rootId: string;
  cardId: string;
  title: string;
  cwd: string;
  agent: TaskAgent;
  sessionId: string;
};

export type SessionSignal =
  /** `during`: a turn that had begun before goes on; it does not say that a new one began. */
  | { type: "working"; during?: boolean; /** The user or Drift just sent it a prompt. */ prompt?: boolean }
  | { type: "attention"; text?: string }
  | { type: "idle" }
  /** The turn is over and there is no answer: stopped in the terminal, or refused and not sent again. */
  | { type: "unanswered" }
  | { type: "runtime-error"; message: string }
  | { type: "closed"; reason?: "cursor_sqlite_blocked" | "cursor_policy_blocked" }
  /** The turn ended because the CLI got an error instead of an answer. */
  | { type: "error"; error: TurnError }
  /** `anew`: it could not go on with the conversation it was given, and this one has heard nothing yet. */
  | { type: "session-id"; id: string; anew?: boolean };

/** What the user said to a CLI's permission prompt or its own question. */
/** `stop`: the user stopped the task instead of answering, so the turn ends too. */
export type ApprovalAnswer = { allow: boolean; message?: string; pick?: number; stop?: true };

export type DecisionInputs = { option?: string; text?: string };

export type EngineState = {
  seq: number;
  tasks: Task[];
  accounts?: Record<string, AccountState>;
  /** Which requests were taken over. Missing: written by a version without it. */
  requests?: LedgerState;
};

export type TaskNotice = "done" | "needsUser" | "failed" | "handoff" | "origin";

export type EngineDeps = {
  settings: () => TaskSettings;
  load: () => EngineState;
  save: (state: EngineState) => void;
  /** On disk before it returns. False: it could not be written, and nothing may be given to an AI that rests on it. */
  checkpoint?: (state: EngineState) => boolean;
  /** For the app's log: what the user is told in other words. */
  trouble?: (where: string, err: unknown) => void;
  /** Something the UI shows changed. */
  changed: (rootIds: string[]) => void;
  /** Open the session's card on the board (main → renderer). */
  open: (req: OpenRequest) => Promise<{ ok: true } | { error: string }>;
  /** Type a message into a session, submitted. False when there is no PTY. */
  send: (cardId: string, text: string, ids: string[]) => boolean;
  /** Something of the user stands in its input line, not sent yet. */
  halfTyped?: (cardId: string) => boolean;
  pressEnter: (cardId: string) => void;
  /** "wiped": the last message had not been entered yet, and never will be. */
  interrupt: (cardId: string) => "wiped" | void;
  /** The messages that were sent to the card and its AI has not been given yet: what it says now is not about them. null: not known. */
  unheard?: (cardId: string) => string[] | null;
  /** End a session for good: its process and everything it started. */
  close: (cardId: string) => void;
  /** Error that ended the last turn, for CLIs without a hook that says so. */
  turnError?: (session: TaskSession) => Promise<TurnError | null>;
  /** Id of the conversation a session started, when the CLI never told it. "" = unknown. */
  findSession?: (session: TaskSession, cwd: string, taskId: string) => string;
  /** The last things a session said and ran, read from its log. */
  sessionTail?: (session: TaskSession) => Promise<string>;
  gitPlace?: (cwd: string) => Promise<HandoffFacts["git"]>;
  /** `alone`: other worktrees of the repository are not this task's. */
  snapshot: (cwd: string, alone?: boolean, also?: string[]) => Promise<TreeSnapshot>;
  /** Where paths of a snapshot start, when that is not the folder itself. */
  topOf?: (cwd: string) => Promise<string>;
  changedFiles: (cwd: string, from: TreeSnapshot, to: TreeSnapshot) => Promise<string[]>;
  changeDetails: (cwd: string, from: TreeSnapshot, files: string[]) => Promise<FileChange[]>;
  /** Which of these files the project's tests mention. */
  testedFiles: (cwd: string, files: string[]) => Promise<string[]>;
  /** Those git keeps track of. */
  trackedOf?: (cwd: string, files: string[]) => Promise<string[]>;
  verify: (cwd: string, o?: import("../../src/shared/task-core").CheckOptions) => Promise<LocalVerify>;
  /** The folder is a git repository's own root, so a task can get a worktree of it. */
  canSplit?: (dir: string) => Promise<boolean>;
  addWorktree: (repo: string, branch: string) => Promise<{ path: string } | { error: string }>;
  /**
   * Copies and the setup command for a task's own folder. Null: nothing to do. May take minutes,
   * so nothing else waits for it.
   */
  prepare?: (t: Task) => Promise<{ ok: true } | { error: string }> | null;
  /** Port, address and variables for the sessions of a folder; `ensure` looks whether the port is still free. */
  envVars?: (owner: Task) => Record<string, string>;
  ensureEnv?: (owner: Task) => Promise<void>;
  /** The task ended: its server and setup command end with it. */
  ended?: (t: Task) => void;
  /** Removes a task's own folder when nothing uncommitted is in it. */
  tidy?: (t: Task) => Promise<{ ok: true } | { error: string }>;
  /** What this computer is short of, with that many AIs at work. */
  shortOf?: (running: number) => Promise<string | null>;
  /** Files to and from another computer an agent works on. */
  /** `began`: where the copy is, told before the first file is sent. */
  push?: (t: Task, profile: AgentProfile, copy: TaskSession["copy"], began: (copy: NonNullable<TaskSession["copy"]>) => void) => Promise<{ ok: true; cwd: string; copy?: TaskSession["copy"] } | { error: string }>;
  pull?: (t: Task, s: TaskSession) => Promise<{ ok: true } | { error: string }>;
  /** Existing folder for a task's evidence and scratch files. */
  taskDir: (taskId: string) => string;
  freePort: () => Promise<number>;
  /** User-facing notice (OS notification / toast). */
  /** The profile's CLI is installed / reachable. */
  usable?: (profile: AgentProfile) => boolean;
  /** What is known about a profile's service, for automatic choice. */
  traits?: (profile: AgentProfile) => { paid: boolean; images?: boolean };
  notify: (task: Task, kind: TaskNotice) => void;
  /** Project memory: notes for a request, and a new note. */
  recall?: (projectDir: string, request: string) => string[];
  remember?: (projectDir: string, kind: unknown, text: string, from: string) => { ok: true } | { error: string };
  /** Keep a copy of the deliverables among these files. */
  keepOutputs?: (root: Task, files: string[], n: number) => Promise<OutputVersion["files"]>;
  /** The folder holds source code. */
  isCode?: (cwd: string) => boolean;
  newId: () => string;
  now?: () => number;
};

const START_TIMEOUT_MS = 25_000;
const SUBMIT_CHECK_MS = 8_000;
/** So long an unfinished line of the user holds a message back before they are told. */
const LINE_MS = 10_000;
const TURN_END_MS = 1_500;
const STOP_MS = 3_000;
const MAX_EVENTS = 200;
/** After the reset time the service names, so the first request is not early. */
const RESET_SLACK_MS = 30_000;
/** A wait for a reset looks at the clock this often: timers stand still while the computer sleeps, and overflow after 24 days. */
const HOLD_CHECK_MS = 60_000;
const TRANSIENT_WAIT_MS = 60_000;
const MAX_TRANSIENT = 2;
const MAX_FINISHED_ROOTS = 200;
/** How often a computer that was short of something is looked at again, while work waits for it. */
const SHORT_CHECK_MS = 15_000;
/** A tool call waits this long for the project's checks. */
const CHECKS_WAIT_MS = 240_000;
/** Suggestions kept with a task. */
const MAX_PROPOSALS = 30;

/** Git names folders without links in their path; what a task was given may have one. */
const realDir = (dir: string): string => {
  try { return realpathSync.native(dir); } catch { return dir; }
};
/** Where a file really is, or would be: also when it, or the folders on the way, do not exist yet. Null: a link into nowhere. */
function realAt(p: string): string | null {
  try { return realpathSync.native(p); } catch { /* not there */ }
  try { lstatSync(p); return null; } catch { /* nor a link */ }
  const up = path.dirname(p);
  const at = up === p ? p : realAt(up);
  return at === null ? null : path.join(at, path.basename(p));
}
/** The whole list of files was kept here before, half a megabyte per round. */
/** How many lines changed; undefined when one of the files is not known line by line. */
const linesOf = (changes: FileChange[], files: number): number | undefined =>
  changes.length === files && files > 0 && changes.every((c) => c.added && c.removed) ? changes.reduce((n, c) => n + c.added!.length + c.removed!.length, 0) : undefined;

const hashOf = (fingerprint: string): string => (/^[0-9a-f]{64}$/.test(fingerprint) ? fingerprint : createHash("sha256").update(fingerprint).digest("hex"));

/** Time in each state, from a history that is still complete. */
function spentOf(t: Task): Pick<Task, "spent" | "statusAt"> {
  const marks = (t.events ?? []).filter((e) => e.type.startsWith("status:"));
  if (!marks.length || t.events[0]!.at > t.createdAt + 60_000) return {};
  const spent: NonNullable<Task["spent"]> = {};
  marks.forEach((m, i) => {
    const next = marks[i + 1]?.at;
    const was = m.type.slice(7) as TaskStatus;
    if (next !== undefined) spent[was] = (spent[was] ?? 0) + Math.max(0, next - m.at);
  });
  return { spent, statusAt: marks.at(-1)!.at };
}

/** Tasks as an earlier version left them. */
function upgraded(t: Task): Task {
  return {
    ...t,
    handoffs: t.handoffs ?? [],
    addenda: t.addenda ?? [],
    events: t.events ?? [],
    outbox: t.outbox ?? [],
    questions: t.questions ?? [],
    sessions: t.sessions ?? [],
    proposals: t.proposals ?? [],
    policy: normalizePolicy(t.policy),
    qa: (t.qa ?? []).map((r) => (r.fingerprint ? { ...r, fingerprint: hashOf(r.fingerprint) } : r)),
    ...(t.baseline && !t.baseline.at && t.startedAt ? { baseline: { ...t.baseline, at: t.startedAt } } : {}),
    ...(t.reviewed && !t.reviewed.at && t.qa?.at(-1) ? { reviewed: { ...t.reviewed, at: t.qa.at(-1)!.startedAt } } : {}),
    ...(t.spent || t.statusAt ? {} : spentOf(t)),
  };
}

const CONTINUE_TEXT = "[Drift] The last turn was cut off by the service, not by you. Check where you left off and continue; do not repeat finished work.";

export type CreateInput = {
  goal: string;
  title?: string;
  cwd: string;
  /** The project, when that is not the folder. `projectSet`: the user chose it. */
  project?: string;
  projectSet?: true;
  main?: string;
  doneCriteria?: string[];
  profileId?: string;
  /** For this task only, instead of the profile's own. */
  model?: string;
  policy?: Partial<TaskPolicy>;
  origin?: TaskOrigin;
  relatedIds?: string[];
  /** Work in a new git worktree instead of the folder itself. */
  worktree?: boolean;
  /** Missing: worked out from the request. */
  kind?: WorkKind;
  /** Missing: by the rules of the project alone. */
  mode?: TaskMode;
  /** Copies already made for this task. */
  attachments?: TaskAttachment[];
  /** Only taken over: nothing starts, and nothing is spent, until the user says so. */
  hold?: boolean;
  /** Which sending of the user's this is: the same one again makes no second task. */
  requestId?: string;
};

export type Result<T = object> = ({ ok: true } & T) | { error: string };

export function createTaskEngine(deps: EngineDeps) {
  const now = deps.now ?? Date.now;
  const loaded = deps.load();
  let seq = loaded.seq;
  const tasks = new Map<string, Task>(
    // Fields added since the state was written.
    loaded.tasks.map((t) => [t.id, upgraded(t)])
  );
  const accounts: Record<string, AccountState> = loaded.accounts ?? {};
  const requests = createLedger(loaded.requests, { now, newId: deps.newId });
  const knows = (t: Task, id: string): boolean => t.requestId === id || Boolean(t.instructionIds?.includes(id) || t.followUps?.some((f) => f.requestId === id)) || t.activeFollowUp?.requestId === id;
  // What earlier versions wrote down with the tasks themselves.
  if (!loaded.requests) for (const t of tasks.values()) {
    const of = [...(t.requestId ? [["create", t.requestId]] : []), ...[...(t.instructionIds ?? []), ...(t.followUps ?? []).map((f) => f.requestId), t.activeFollowUp?.requestId].filter(Boolean).map((id) => ["instruct", id!])];
    for (const [kind, id] of of) if (!requests.get(id!)) {
      requests.note({ id: id!, hash: "", kind: kind!, taskId: t.id, at: t.createdAt });
      requests.settle(id!, kind === "create" ? { ok: true, id: t.id } : { ok: true });
    }
  }
  // Closed in the middle: what stands with the task was done. Of the rest nobody knows, and it says so.
  for (const r of requests.state().rows) if (!r.result) {
    const t = [...tasks.values()].find((x) => knows(x, r.id));
    if (t) requests.settle(r.id, r.kind === "create" ? { ok: true, id: t.id } : { ok: true }, t.id);
  }
  /** Its task still goes on, so it may still be under way. */
  const stillOpen = (r: RequestRow): boolean => { const t = tasks.get(r.taskId ?? ""); return Boolean(t && !isFinished(t.status)); };
  requests.prune(stillOpen);
  /** Turns in a row that ended in a passing error, per task. */
  const hiccups = new Map<string, number>();
  /** Tasks whose AI is being replaced right now. */
  const switching = new Map<string, symbol>();
  /** Cards whose CLI may show a limit or login menu: a typed message could answer it. */
  /** Cards whose session has given a sign of life since it was opened. */
  const heard = new Set<string>();
  /** Cards that were asked for, and not wanted any more before the window took their prompt. */
  const withdrawn = new Set<string>();
  /** When the user stopped a task: what its AI still says of that turn is no sign that it goes on. */
  const stoppedAt = new Map<string, number>();
  /** Stopped before its prompt was heard of: until then that may still come. */
  const late = new Map<string, number>();
  /** Opened with a prompt that nothing was heard of yet. That its CLI is ready does not say so. */
  const unread = new Set<string>();
  /** Its turn began, or it is known that none will. */
  const begunTurn = (t: Task): void => {
    unread.delete(t.id);
    const s = cur(t);
    if (s) delete s.asked;
  };
  /** Task → the messages in the prompt its process was started with. */
  const startedWith = new Map<string, TaskMessage[]>();
  /** How often the user stopped a task or told it something: a report from before that is not about it. */
  const asks = new Map<string, number>();
  const stuck = new Set<string>();
  /** Permission prompts a CLI holds open for an answer, newest last. Gone after a restart, like the prompts. */
  const approvals = new Map<string, Approval & { cardId: string; call?: ToolCallRef; resolve: (a: ApprovalAnswer | null) => void }>();
  const byCard = new Map<string, string>();
  const tokens = new Map<string, string>();
  const launches = new Map<string, LaunchSpec>();
  /** Root id → the gate run in progress; a stale run stops when this moves on. */
  const gates = new Map<string, number>();
  const checks = new Map<string, AbortController>();
  function invalidateChecks(id: string) {
    checks.get(id)?.abort();
    checks.delete(id);
    gates.set(id, (gates.get(id) ?? 0) + 1);
    const root = get(id);
    if (root) {
      const last = root.qa.at(-1);
      if (last?.checksPending) delete last.checksPending;
      for (const step of root.checkSteps ?? []) if (step.status === "running" || step.status === "queued") {
        step.status = "skipped";
        step.reason = "중단됨";
        step.finishedAt = now();
      }
    }
  }
  const timers = new Map<string, NodeJS.Timeout>();
  const dirty = new Set<string>();
  let flushQueued = false;
  let ticking = false;
  let tickAgain = false;

  // ── bookkeeping ───────────────────────────────────────────────────────

  function touch(t: Task): void {
    t.updatedAt = now();
    dirty.add(t.rootId);
    if (flushQueued) return;
    flushQueued = true;
    queueMicrotask(() => {
      flushQueued = false;
      const ids = [...dirty];
      dirty.clear();
      deps.save(state());
      deps.changed(ids);
    });
  }

  const state = (): EngineState => ({ seq, tasks: [...tasks.values()], accounts, requests: requests.state() });

  function log(t: Task, type: string, text = "", decisionId?: string): void {
    t.activitySeq = (t.activitySeq ?? t.events.length) + 1;
    t.events.push({ at: now(), type, text: text.slice(0, 500), ...(decisionId ? { decisionId } : {}) });
    if (t.events.length > MAX_EVENTS) t.events.splice(0, t.events.length - MAX_EVENTS);
    touch(t);
  }

  const get = (id: string): Task | undefined => tasks.get(id);
  const rootOf = (t: Task): Task => tasks.get(t.rootId) ?? t;
  const family = (rootId: string): Task[] => [...tasks.values()].filter((t) => t.rootId === rootId);
  const workChildren = (root: Task): Task[] =>
    family(root.id).filter((t) => t.id !== root.id && !isQaRole(t.role));
  const requiredPart = (child: Task, parts: Task[]) => child.required === true || child.role === "review" ||
    parts.some(other => other.status !== "cancelled" && other.dependsOn.includes(child.id));
  const qaTask = (root: Task, kind: QaKind): Task | undefined =>
    family(root.id).find((t) => t.role === qaRole(kind));
  /** The session that works on the task; none after it was given up or handed over. */
  const cur = (t: Task): TaskSession | undefined => {
    const s = t.sessions.at(-1);
    return s && !s.dead && !s.endedAt ? s : undefined;
  };
  const live = (t: Task): boolean => t.session !== "none" && t.session !== "closed";

  function setTimer(key: string, ms: number, fn: () => void): void {
    clearTimer(key);
    const h = setTimeout(() => {
      timers.delete(key);
      fn();
    }, ms);
    h.unref?.();
    timers.set(key, h);
  }
  function clearTimer(key: string): void {
    const h = timers.get(key);
    if (h) clearTimeout(h);
    timers.delete(key);
  }

  function move(t: Task, to: TaskStatus, reason?: string, waitingFor?: WaitReason): boolean {
    if (!canMove(t.status, to)) return false;
    // The review they asked for is over, or it is their turn.
    if (to === "done" || (to === "waiting" && waitingFor === "decision")) delete t.userRound;
    if (to === "done" && t.role === "lead") {
      if (t.followUps?.length) return advance(t);
      delete t.activeFollowUp;
    }
    const from = t.status;
    if (from !== to) {
      const on = spentOn(t);
      if (t.spent && t.statusAt) t.spent[on] = (t.spent[on] ?? 0) + Math.max(0, now() - t.statusAt);
      t.statusAt = now();
    }
    t.status = to;
    if (to !== "paused") delete t.leadPaused;
    t.statusReason = reason;
    t.waitingFor = to === "waiting" ? waitingFor : undefined;
    if (to !== "waiting" || (waitingFor !== "limit" && waitingFor !== "account")) {
      delete t.hold;
      clearTimer(`hold:${t.id}`);
    }
    if (to === "running" && !t.startedAt) t.startedAt = now();
    if (isFinished(to)) {
      t.finishedAt = now();
      if (from !== to) deps.ended?.(t);
    }
    else delete t.finishedAt;
    if (from !== to) log(t, `status:${to}`, reason);
    else touch(t);
    if (from !== to || waitingFor) {
      const mine = t.role === "lead";
      if (to === "done" && mine) deps.notify(t, "done");
      else if (to === "failed" && mine) deps.notify(t, "failed");
      else if ((to === "waiting" && waitingFor !== "peer") || (to === "blocked" && mine)) {
        deps.notify(t, "needsUser");
      }
    }
    return true;
  }

  function newTask(input: Partial<Task> & Pick<Task, "id" | "role" | "title" | "goal" | "cwd" | "policy">, profile: AgentProfile): Task {
    const at = now();
    const t: Task = {
      rootId: input.id,
      doneCriteria: [],
      scope: [],
      materials: [],
      projectDir: input.cwd,
      workspace: "shared",
      dependsOn: [],
      relatedIds: [],
      profileId: profile.id,
      assignedAccount: identity(deps.settings(), profile),
      agent: profile.agent,
      ...(profile.model ? { model: profile.model } : {}),
      status: "queued",
      session: "none",
      sessions: [],
      handoffs: [],
      addenda: [],
      questions: [],
      outbox: [],
      nudges: 0,
      qa: [],
      proposals: [],
      events: [],
      activeMs: 0,
      spent: {},
      statusAt: now(),
      createdAt: at,
      updatedAt: at,
      ...input,
    };
    tasks.set(t.id, t);
    log(t, "created");
    return t;
  }

  // ── messages ──────────────────────────────────────────────────────────

  function post(t: Task, from: string, kind: TaskMessage["kind"], text: string): void {
    t.outbox.push({ id: deps.newId(), from, kind, text, at: now() });
    const sent = t.outbox.filter((m) => m.sentAt && !m.open);
    // Keep what is still to be delivered; trim old history.
    if (sent.length > 60) {
      const drop = new Set(sent.slice(0, sent.length - 60).map((m) => m.id));
      t.outbox = t.outbox.filter((m) => !drop.has(m.id));
    }
    touch(t);
    void deliver(t);
  }

  function takePending(t: Task): string | null {
    const pending = t.outbox.filter((m) => !m.sentAt);
    for (const m of pending) [m.sentAt, m.open] = [now(), true];
    // Save the dispatch intent before handing it to a non-transactional CLI. Otherwise a crash leaves no trace of what
    // the AI was given, and the same request, sent again, runs twice.
    if (pending.length && deps.checkpoint?.(state()) === false) {
      for (const m of pending) { delete m.sentAt; delete m.open; }
      unsaved(t);
      return null;
    }
    return pending
      .map((m) => (m.maybe ? `[You may have had this already. Do not repeat what is done.]\n` : "") + (m.from === "user" ? `[User] ${m.text}` : m.text))
      .join("\n\n---\n\n");
  }

  /** What its AI was to be given is not on disk, so it was not given: it waits until the user goes on. */
  function unsaved(t: Task): void {
    if (isQaRole(t.role)) fail(t, "save_failed");
    else move(t, "paused", "save_failed");
  }

  /** Card → the Git limit in what was last sent there: told once its AI has begun with it. */
  const saidGit = new Map<string, GitLevel>();
  /** The limit in words, for a conversation that was told another one. */
  function gitNews(t: Task, s: TaskSession | undefined): string {
    return s?.gitTold && s.gitTold !== t.policy.git ? gitRule(t.policy.git, true) : "";
  }

  /** Sent, and still held on the way to its AI. */
  function onWay(t: Task): TaskMessage[] {
    const open = t.outbox.filter((m) => m.open);
    const held = open.length && deps.unheard ? deps.unheard(cur(t)?.cardId ?? "") : [];
    return held === null ? open : open.filter((m) => held.includes(m.id));
  }
  /** Its AI has begun: it knows everything but what is still on the way. */
  function heardOf(t: Task): void {
    const but = onWay(t);
    const s = cur(t);
    const said = s && saidGit.get(s.cardId);
    if (said) {
      s.gitTold = said;
      saidGit.delete(s.cardId);
    }
    for (const m of t.outbox) if (m.open && !but.includes(m)) {
      m.acknowledgedAt = now();
      delete m.open;
      delete m.maybe;
    }
  }
  /** Those that came to nothing are sent again. */
  function putBack(t: Task, but: TaskMessage[] = []): void {
    for (const m of t.outbox) {
      if (!m.open || but.includes(m)) continue;
      delete m.open;
      delete m.sentAt;
    }
  }

  const hasPending = (t: Task): boolean => t.outbox.some((m) => !m.sentAt);

  /** Send queued messages once the session can take them. Never types over a prompt. */
  async function deliver(t: Task): Promise<void> {
    if (!hasPending(t) || unsure(t) || t.status === "paused" || t.status === "cancelled" || t.status === "queued") return;
    // Out of quota or handing over: the messages wait for whoever continues.
    if (t.hold || switching.has(t.id)) return;
    // Being made ready, or put away: the session that opens next takes them along.
    if (begun.has(t.id) || tidying.has(t.rootId)) return;
    // Never opened: its folder, its preparation and the note of how the files were still have to be made.
    if (!t.sessions.length && !isQaRole(t.role)) {
      if (move(t, "queued")) void tick();
      return;
    }
    if (t.session === "working" || t.session === "attention" || t.session === "starting") return;
    // Stopped before its window opened: there is nobody yet to send it to.
    if (t.session === "idle" && openings.has(t.id)) t.session = "closed";
    if (t.session === "idle") {
      if (!stillAssigned(t)) return fail(t, "not_usable");
      refreshGitLimit(t);
      const s = cur(t);
      if (s && !stuck.has(s.cardId) && deps.halfTyped?.(s.cardId)) {
        // Theirs first: it goes on by itself once they have sent or emptied the line (lineFree).
        setTimer(`line:${t.id}`, LINE_MS, () => {
          if (t.session === "idle" && hasPending(t) && deps.halfTyped?.(s.cardId) && !["paused", "cancelled", "queued", "checking"].includes(t.status)) move(t, "waiting", "attention:typing", "approval");
        });
        return;
      }
      // It could not go on with its conversation, and began one that knows nothing of the task.
      const start = s?.blank && s.sessionId ? startPrompt(t) : "";
      const ids = t.outbox.filter((m) => !m.sentAt).map((m) => m.id);
      if (s && start) s.asked = [FIRST_WORDS];
      const words = takePending(t);
      if (words === null) {
        if (s) delete s.asked;
        return;
      }
      // Also when it was reopened since, only to be looked at: nobody has told it yet.
      const text = [start ? `${start}\n\n${gitRule(t.policy.git)}` : gitNews(t, s), start ? saidSince(t, words) : "", words].filter(Boolean).join("\n\n---\n\n");
      if (s && (stuck.delete(s.cardId) || (s.git && s.git !== t.policy.git))) {
        // Same conversation, new process: this one hangs, or was started with another Git limit.
        t.session = "closed";
        deps.close(s.cardId);
      } else if (s && deps.send(s.cardId, text, ids)) {
        // Pasted, not sent yet: they count as given once its turn begins.
        saidGit.set(s.cardId, t.policy.git);
        delete s.blank;
        t.nudges = 0;
        markWorking(t);
        resumeAfterInput(t);
        // Pasted but not submitted (slow TUI): press Enter once more, then ask the user.
        t.session = "starting";
        setTimer(`start:${t.id}`, SUBMIT_CHECK_MS, () => {
          if (t.session !== "starting") return;
          deps.pressEnter(s.cardId);
          setTimer(`start:${t.id}`, SUBMIT_CHECK_MS, () => {
            if (t.session === "starting") onAttention(t, "submit");
          });
        });
        touch(t);
        return;
      }
      t.session = "closed";
      await openSession(t, words);
      return;
    }
    await openSession(t, takePending(t));
  }

  /** The input line of a session is empty again. */
  function lineFree(cardId: string): void {
    const t = get(byCard.get(cardId) ?? "");
    if (!t || cur(t)?.cardId !== cardId || !hasPending(t) || t.session !== "idle") return;
    clearTimer(`line:${t.id}`);
    // What the user has just sent begins a turn of its own; the messages follow it.
    setTimer(`line:${t.id}`, 600, () => void deliver(t));
  }

  /** A message was accepted: the task is moving again. */
  function resumeAfterInput(t: Task): void {
    if (t.status === "running" || t.status === "checking") return;
    move(t, "running");
  }

  // ── sessions ──────────────────────────────────────────────────────────

  /** What a lead has to know about who is there. */
  function briefOf(t: Task): BriefContext {
    const team =
      t.policy.delegation === "auto"
        ? delegationProfiles(t).map((p) => ({
            id: p.id,
            desc: [p.agent, p.model, p.runtime.kind === "ssh" ? "remote" : ""].filter(Boolean).join(", "),
          }))
        : [];
    return { team, remote: away(profileOf(t)) };
  }

  function startPrompt(t: Task): string {
    const root = rootOf(t);
    const settings = settingsFor(deps.settings(), projectOf(root));
    const memory = settings.memory && !isQaRole(t.role) ? (deps.recall?.(projectOf(root), `${root.goal}\n${t.goal}`) ?? []) : [];
    const files = root.attachments ?? [];
    if (t.role === "lead") return leadBrief(t, { ...briefOf(t), memory, attachments: files });
    if (isQaRole(t.role)) return t.goal;
    const inputs = t.dependsOn
      .map(get)
      .filter((d): d is Task => Boolean(d?.report))
      .map((d) => ({
        title: d.title,
        summary: d.report!.summary,
        files: d.report!.changedFiles,
        ...(d.worktree ? { branch: d.worktree.branch } : {}),
      }));
    return workerBrief(t, { inputs, userText: root.goal, memory, attachments: files, kind: root.kind, remote: away(profileOf(t)) });
  }

  const profileOf = (t: Task): AgentProfile => {
    const settings = deps.settings();
    const own = settings.profiles.find((p) => p.id === t.profileId);
    return own && own.agent === t.agent ? own : profileFor(settings, t.role, { agent: t.agent });
  };
  /** Works in a copy of the folder on another computer. */
  const away = (p: AgentProfile): boolean => p.runtime.kind === "ssh";
  /** Can go on with this task: files are only carried to another computer from a folder that is the task's alone. */
  const allowed = (t: Task, p: AgentProfile) => scopesOf(rootOf(t)).every(dir => permitted(deps.settings(), dir, p));
  const usableFor = (t: Task) => (p: AgentProfile): boolean => allowed(t, p) && (deps.usable?.(p) ?? true) && placeWorks(p) && canTakeOver(p, t);
  function stillAssigned(t: Task): boolean {
    const p = profileOf(t);
    if (!allowed(t, p) || p.id !== t.profileId || p.agent !== t.agent) return false;
    if (t.assignedAccount) return identity(deps.settings(), p) === t.assignedAccount;
    const old = t.sessions.at(-1);
    return !old || old.profileId !== p.id || accountKey(old) === accountKey(p);
  }
  function successor(t: Task) {
    // "Stop and tell me", said for this very task, also stops the change of accounts.
    if (rootOf(t).own?.handoff === "ask") return undefined;
    const tried = new Set(t.triedAccounts ?? []);
    tried.add(accountKey(profileOf(t)));
    return nextAllowed(deps.settings(), projectOf(rootOf(t)), profileOf(t), accounts, now(), usableFor(t), tried, true, t.policy.handoff)?.profile;
  }
  const mayUse = (p: AgentProfile): boolean => mayAutoUse(p, deps.traits?.(p).paid ?? false);
  function delegationProfiles(t: Task): AgentProfile[] {
    return deps.settings().profiles.filter(p =>
      allowed(t, p) && (deps.usable?.(p) ?? true) && (mayUse(p) || p.id === t.profileId));
  }

  /** Who does a new piece of work: the profile that was named, the one set for the role, or the best fit by rules. */
  function pickProfile(role: TaskRole, need: Omit<RouteNeed, "role">, project: string, want: { profileId?: string; agent?: TaskAgent; own?: AgentProfile; dirs?: string[] } = {}): { profile: AgentProfile; why?: RouteReason[]; none?: true } {
    const all = settingsFor(deps.settings(), project);
    // Reviewers look at the folder on this computer.
    const admits = (p: AgentProfile) => [project, ...(want.dirs ?? [])].every(dir => permitted(all, dir, p));
    const settings = { ...all, profiles: all.profiles.filter(p => admits(p) &&
      (!want.own || ((deps.usable?.(p) ?? true) && (mayUse(p) || p.id === want.own.id))) &&
      (!isQaRole(role) || (!away(p) && placeWorks(p)))) };
    const requested = want.profileId ?? (want.agent ? undefined : all.roles[role] ?? all.defaultProfileId);
    const denied = all.profiles.find(p => p.id === requested &&
      (!admits(p) || (want.own && !settings.profiles.some(x => x.id === p.id))));
    if (denied) return { profile: denied, none: true };
    const own = want.own && settings.profiles.find((p) => p.id === want.own!.id);
    if (!settings.profiles.length) return { profile: want.own ?? all.profiles[0]!, none: true };
    const asked = settings.profiles.find((p) => p.id === want.profileId);
    if (asked) return { profile: asked };
    // `own` is the AI that asks: besides itself it only gets those the user lets Drift choose.
    const may = (p: AgentProfile): boolean => mayUse(p) || p.id === own?.id;
    const named = settings.roles[role] ?? settings.defaultProfileId;
    let fixed = profileFor(settings, role, want);
    if (want.own && fixed.id !== named && !may(fixed)) {
      const other = settings.profiles.find((p) => may(p) && (!want.agent || p.agent === want.agent)) ?? own;
      if (!other) return { profile: fixed, none: true };
      fixed = other;
    }
    if (want.profileId !== AUTO_PROFILE && (settings.roles[role] ?? settings.defaultProfileId) !== AUTO_PROFILE) return { profile: fixed };
    const busy: Record<string, number> = {};
    for (const t of tasks.values()) {
      if (t.session !== "working" && t.session !== "starting") continue;
      const key = accountKey(profileOf(t));
      busy[key] = (busy[key] ?? 0) + 1;
    }
    const history = [...tasks.values()]
      .filter((t) => t.id === t.rootId && projectOf(t) === project && (t.status === "done" || t.status === "failed"))
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((t) => ({ profileId: t.profileId, kind: t.kind ?? ("dev" as const), ok: t.status === "done" && t.qa?.at(-1)?.verdict !== "fail" }));
    const best = chooseProfile(
      settings.profiles.filter((p) => !want.agent || p.agent === want.agent),
      { ...need, role },
      { usable: (p) => deps.usable?.(p) ?? true, paid: (p) => deps.traits?.(p).paid ?? false, images: (p) => deps.traits?.(p).images, accounts, busy, history, now: now() }
    );
    if (best) return best;
    // Nobody is free or allowed. One that is only busy or out of quota can be waited for; one that cannot run or was not allowed is never taken.
    const pool = settings.profiles.filter((p) => may(p) && (!want.agent || p.agent === want.agent));
    const next = pool.find((p) => deps.usable?.(p) ?? true) ;
    return next ? { profile: next } : { profile: fixed, none: true };
  }
  /** Written down so the user can see why an AI was chosen. */
  const logPick = (t: Task, p: { profile: AgentProfile; why?: RouteReason[] }): void => {
    if (p.why) log(t, "route", `${p.profile.label}|${p.why.join(",")}`);
  };

  const workerOf = (t: Task): Worker => ({ profileId: t.profileId, agent: t.agent, ...(t.model ? { model: t.model } : {}) });

  /** The conversation this account already has about the task. Others cannot be opened with it. */
  const ownSession = (t: Task, profile: AgentProfile): TaskSession | undefined =>
    [...t.sessions].reverse().find((s) => s.sessionId && !s.dead && accountKey(s) === accountKey(profile));

  /** A session cut off before it named its conversation can still be continued. */
  function nameSessions(t: Task): void {
    for (const s of t.sessions) if (!s.sessionId && !s.dead) s.sessionId = deps.findSession?.(s, t.cwd, t.id) ?? "";
  }

  /** The opening under way, with the words it carries: a later one takes its place, and the words. */
  const openings = new Map<string, { extra: string }>();
  /** The last one of each task, also after it went through: an answer to an earlier one says nothing any more. */
  const opened = new Map<string, object>();
  const revoke = (t: Task): void => {
    for (const [tok, id] of tokens) if (id === t.id) tokens.delete(tok);
  };
  /** What the user said since the start: an AI that begins anew has not heard it. */
  function saidSince(t: Task, already: string): string {
    const uncertain = new Set(t.outbox.filter(m => t.uncertainInstructions?.includes(m.id)).map(m => m.text));
    const said = [
      ...t.addenda.slice(-TOLD_ADDENDA).map((a) => a.text),
      ...t.questions.filter((q) => q.from === t.id && q.answer && q.answer !== "-" && !t.addenda.some((a) => a.text === q.answer)).map((q) => `${q.text} → ${q.answer}`),
    ].filter((x) => !already.includes(x) && !uncertain.has(x));
    return said.length ? `## Asked by the user after the start\n${said.map((x) => `- ${x}`).join("\n")}` : "";
  }

  /** Nobody knows whether its AI got what it was given last. Until the user says so, nothing is sent and no session is opened for it. */
  const unsure = (t: Task): boolean => Boolean(t.uncertainInstructions?.length);
  /** The user wants a stopped task to go on, and has that to say first. */
  function askFirst(t: Task): void {
    if (t.status === "paused" || !move(t, "running") || !move(t, "paused", "restart")) return;
    t.events.push({ at: now(), type: "paused:from", text: "running" });
  }

  /** Its conversation never began, but its copy of the folder is there: it is used again, and removed in the end. */
  function keepPlace(t: Task, s: TaskSession): void {
    if (!(s.copy ? !s.copy.gone : s.remote && s.placeCwd)) return;
    const same = (x: TaskSession): boolean => (s.copy?.id ? x.copy?.id === s.copy.id : !x.copy && x.placeCwd === s.placeCwd);
    t.past = [...(t.past ?? []).filter((x) => !same(x) && !x.copy?.gone), s];
  }

  // Restores and handoffs can only tighten a saved task, including tasks from older versions.
  function refreshGitLimit(t: Task): void {
    const git = gitStanding(deps.settings(), rootOf(t), t).level;
    if (git !== t.policy.git) {
      setLevel(t, git);
      touch(t);
    }
  }
  /** What its conversations were started with and told is written down first: sessions from before that was kept do not say it. */
  function setLevel(t: Task, git: GitLevel): void {
    for (const s of t.sessions) s.gitTold ??= t.policy.git;
    const s = cur(t);
    if (s && live(t)) s.git ??= t.policy.git;
    t.policy = { ...t.policy, git };
  }

  async function openSession(t: Task, words: string | null = ""): Promise<void> {
    if (words === null) return;
    refreshGitLimit(t);
    if (t.policy.git === "stop") {
      begun.delete(t.id);
      putBack(t);
      log(t, "git:blocked", "stop");
      // Whoever waits for it must hear that nothing will come.
      if (isQaRole(t.role)) return reviewerFailed(t, "git_policy");
      move(t, "blocked", "git_policy");
      return settled(t);
    }
    begun.delete(t.id);
    if (!stillAssigned(t)) {
      putBack(t);
      return fail(t, "not_usable");
    }
    const extra = [openings.get(t.id)?.extra, words].filter(Boolean).join("\n\n---\n\n");
    const mine = { extra };
    openings.set(t.id, mine);
    opened.set(t.id, mine);
    // A new process follows: the one before it has no say any more.
    revoke(t);
    nameSessions(t);
    const profile = profileOf(t);
    const open = cur(t);
    // The profile's account was changed in the settings: that login does not know the conversation.
    if (open && accountKey(open) !== accountKey(profile)) endSession(t);
    // Continue the same conversation when it exists: resuming is far cheaper than briefing again.
    const prev = ownSession(t, profile);
    const resume = prev?.sessionId ?? "";
    const handoff = t.handoffs.at(-1);
    const note = handoff && !handoff.delivered ? handoff.note : "";
    const anew = (): string => [startPrompt(t), gitRule(t.policy.git), note, note ? "" : saidSince(t, extra), extra].filter(Boolean).join("\n\n---\n\n");
    // A conversation that goes on was told another limit.
    const rule = extra || note ? gitNews(t, prev) : "";
    const briefed = !resume || Boolean(prev?.blank);
    const prompt = briefed ? anew() : [rule, note, extra].filter(Boolean).join("\n\n---\n\n");
    const place = placeOf(profile);
    // A card that was called back stays so: its window may still come, and must not take what is meant for the new one.
    const had = prev?.cardId || cur(t)?.cardId;
    const cardId = had && !withdrawn.has(had) ? had : `task-${t.id}-${deps.newId().slice(0, 8)}`;
    if (prev) {
      // Last in the list = the one at work.
      t.sessions = [...t.sessions.filter((s) => s !== prev), prev];
      delete prev.endedAt;
      prev.cardId = cardId;
    } else if (cur(t)) {
      // Opened before, but it never named its conversation.
      keepPlace(t, t.sessions.pop()!);
    }
    if (handoff) handoff.resumed = handoff.delivered ? handoff.resumed : Boolean(resume);
    if (!prev) {
      t.sessions.push({
        cardId,
        sessionId: "",
        agent: t.agent,
        profileId: profile.id,
        ...(profile.configDir ? { configDir: profile.configDir } : {}),
        ...(t.model ? { model: t.model } : {}),
        ...(place ? { place } : {}),
        ...(profile.runtime.kind === "local" ? {} : { runtime: profile.runtime }),
        ...(away(profile) ? { remote: true } : {}),
        startedAt: now(),
      });
    }
    byCard.set(cardId, t.id);
    t.session = "starting";
    if (prompt) {
      if (t.status !== "checking") move(t, "running");
      t.nudges = 0;
    }
    heard.delete(cardId);
    log(t, "session:open", profile.label);
    /** Stopped, or given to another AI, while files or ports were being made ready. */
    const over = (): boolean => openings.get(t.id) !== mine || cur(t)?.cardId !== cardId || t.session !== "starting";
    const broken = (error: string): void => {
      clearTimer(`start:${t.id}`);
      if (openings.get(t.id) === mine) openings.delete(t.id);
      t.session = "closed";
      if (launches.delete(cardId)) withdrawn.add(cardId);
      putBack(t);
      log(t, "session:error", error);
      // Stopped meanwhile: nothing to fail, the next message opens it again.
      if (t.status === "paused" || t.status === "cancelled") return touch(t);
      fail(t, error);
    };
    if (!placeWorks(profile)) return broken("place:unsupported");
    // Reviewers look at the folder on this computer.
    if (away(profile) && isQaRole(t.role)) return broken("no_auto_profile");
    const owner = envOwner(t, rootOf(t));
    if (needsReady(owner)) {
      const bad = await makeReady(owner);
      if (over()) return;
      if (bad) return broken(bad);
    }
    if (deps.ensureEnv) {
      await deps.ensureEnv(owner).catch((err) => log(t, "env:error", String(err)));
      if (over()) return;
    }
    if (away(profile) && deps.push) {
      const s = cur(t)!;
      // Also for a folder that was made earlier, for an AI on this computer.
      const whole = await wholeRepo(t);
      if (over()) return;
      if (!whole) return broken("place:not_root");
      const sending = deps.push(t, profile, s.copy, (copy) => {
        // Written down also when it was stopped meanwhile: there is something to bring back and to remove.
        s.copy = copy;
        touch(t);
      }).catch((err) => ({ error: `place:failed ${String(err)}` }));
      pushing.set(t.id, sending);
      const sent = await sending;
      if (pushing.get(t.id) === sending) pushing.delete(t.id);
      if (over()) return;
      if ("error" in sent) return broken(sent.error);
      cur(t)!.placeCwd = sent.cwd;
      if (sent.copy) cur(t)!.copy = sent.copy;
    }
    openings.delete(t.id);
    // The first words of a session are no message of their own: that it begins has to be on disk as well.
    if (prompt) cur(t)!.asked = [...(briefed || note ? [FIRST_WORDS] : []), ...t.outbox.filter((m) => m.open).map((m) => m.id)];
    if (prompt && deps.checkpoint?.(state()) === false) {
      delete cur(t)!.asked;
      t.session = "closed";
      putBack(t);
      return unsaved(t);
    }
    prepareLaunch(t, profile, resume, prompt, cardId);
    if (!resume && prompt) cur(t)!.first = markOfWords(prompt);
    launches.get(cardId)!.ids = t.outbox.filter((m) => m.open).map((m) => m.id);
    if (resume && prompt) launches.get(cardId)!.freshPrompt = anew();
    const token = launches.get(cardId)!.token;
    if (prompt) {
      unread.add(t.id);
      saidGit.set(cardId, t.policy.git);
    }
    else begunTurn(t);
    if (prompt) {
      setTimer(`start:${t.id}`, START_TIMEOUT_MS, () => {
        if (t.session === "starting") onAttention(t, "start");
      });
    }
    const r = await deps.open({
      taskId: t.id,
      rootId: t.rootId,
      cardId,
      title: t.title,
      cwd: t.cwd,
      agent: t.agent,
      sessionId: resume,
    });
    if (cur(t)?.cardId !== cardId || opened.get(t.id) !== mine) return;
    // Heard from it already? Then the window was only slow to answer.
    if ("error" in r && !heard.has(cardId)) {
      broken(r.error);
    } else {
      // Stopped before it got them: they wait for the next start.
      if (mayRun(token)) {
        startedWith.set(t.id, t.outbox.filter((m) => m.open));
        heardOf(t);
        delete cur(t)!.blank;
        if (note && handoff) handoff.delivered = true;
      }
      touch(t);
    }
  }
  /** The session with this token was given a prompt, and nobody has stopped the task since. */
  function mayRun(token: string): boolean {
    const t = get(tokens.get(token) ?? "");
    return Boolean(t && t.status !== "paused" && t.status !== "cancelled");
  }

  /** Files on their way to another computer: nothing of the task is put away meanwhile. */
  const pushing = new Map<string, Promise<unknown>>();

  /** Folders that are back but whose setup has not run yet. */
  const unready = new Set<string>();
  const needsReady = (t: Task): boolean =>
    // Also when an earlier try got the folder but its setup command failed.
    Boolean(t.worktree && (t.worktree.removed || unready.has(t.id) || (t.env?.setup && t.env.setup.state !== "done")));
  const readying = new Map<string, Promise<string>>();
  /** The task's own folder, there and prepared. Asked twice, it is done once. Empty = done. */
  function makeReady(t: Task): Promise<string> {
    const under = readying.get(t.id);
    if (under) return under;
    const p = (async () => {
      if (t.worktree!.removed) {
        const bad = await restoreFolder(t);
        if (bad) return bad;
      }
      const made = await deps.prepare?.(t)?.catch((err) => ({ error: String(err) }));
      if (made && "error" in made) return `env:${made.error}`;
      unready.delete(t.id);
      return "";
    })().finally(() => readying.delete(t.id));
    readying.set(t.id, p);
    return p;
  }

  /** A worktree holds the whole repository: from a part of one, more than the user chose would go to the other computer. */
  const wholeRepo = async (t: Task): Promise<boolean> => !deps.canSplit || deps.canSplit(homeOf(rootOf(t))).catch(() => false);

  /** What an AI on another computer changed. "" = it is all here. */
  async function fetchBack(t: Task, s = t.sessions.at(-1)): Promise<string> {
    if (!(s?.copy || s?.remote) || !deps.pull) return "";
    const r = await deps.pull(t, s).catch((err) => ({ error: `place:failed ${String(err)}` }));
    if ("error" in r) {
      log(t, "place:error", r.error);
      return r.error;
    }
    return "";
  }

  /** The task's own folder again, after it was tidied away. Empty = done. */
  async function restoreFolder(t: Task): Promise<string> {
    const r = await deps.addWorktree(t.home ?? rootOf(t).projectDir, t.worktree!.branch);
    if ("error" in r) return `worktree: ${r.error}`;
    const { removed: _back, ...kept } = t.worktree!;
    t.worktree = { ...kept, path: r.path };
    unready.add(t.id);
    log(t, "folder:back");
    return "";
  }

  /** End the current session so that it can never act on this task again. */
  function endSession(t: Task): void {
    clearTimer(`start:${t.id}`);
    clearTimer(`turn:${t.id}`);
    revoke(t);
    markResting(t);
    if (!openings.has(t.id)) putBack(t);
    const s = cur(t);
    if (!s) return;
    dropApprovals(s.cardId);
    s.endedAt = now();
    t.session = "closed";
    if (launches.delete(s.cardId)) withdrawn.add(s.cardId);
    costSeen.delete(s.cardId);
    log(t, "session:ended");
    // An open CLI continues by itself when its limit resets; a closed one cannot.
    deps.close(s.cardId);
  }

  function prepareLaunch(t: Task, profile: AgentProfile, resume: string, prompt: string, cardId: string): LaunchSpec {
    revoke(t);
    const token = deps.newId();
    tokens.set(token, t.id);
    const dir = deps.taskDir(t.id);
    const spec: LaunchSpec = {
      taskId: t.id,
      token,
      agent: t.agent,
      profile: { ...profile, ...(t.model ? { model: t.model } : {}) },
      cwd: t.cwd,
      ...(away(profile) && cur(t)?.placeCwd ? { placeCwd: cur(t)!.placeCwd } : {}),
      sessionId: resume,
      prompt,
      permission: t.policy.permission,
      git: t.policy.git,
      // Only reviewers write outside the project (their scripts and evidence).
      addDirs: isQaRole(t.role) ? [dir] : [],
      readDirs: rootOf(t).attachments?.length ? [path.dirname(rootOf(t).attachments![0]!.path)] : [],
      ...(isQaRole(t.role) ? { readOnlyDir: t.projectDir } : {}),
      env: { ...deps.envVars?.(envOwner(t, rootOf(t))), DRIFT_TASK_ID: t.id, DRIFT_TASK_DIR: dir },
    };
    launches.set(cardId, spec);
    return spec;
  }

  /** Called when a task's card opens its PTY (also when the board restores it). */
  function launchFor(cardId: string): LaunchSpec | { error: string } | null {
    // The window was slow, and the task was stopped or given to another card meanwhile.
    if (withdrawn.has(cardId)) return { error: "stopped" };
    const t = [...tasks.values()].find((x) => cur(x)?.cardId === cardId);
    if (!t) return null;
    if (!stillAssigned(t)) return { error: "not_usable" };
    byCard.set(cardId, t.id);
    refreshGitLimit(t);
    if (t.policy.git === "stop") return { error: "git_policy" };
    const ready = launches.get(cardId);
    if (ready) {
      launches.delete(cardId);
      cur(t)!.git = t.policy.git;
      return { ...ready, git: t.policy.git };
    }
    // Board restore: reopen the conversation, send nothing.
    const no = cannotShow(t);
    if (no) return { error: no };
    const profile = profileOf(t);
    nameSessions(t);
    const s = cur(t)!;
    const spec = prepareLaunch(t, { ...profile, configDir: s.configDir }, s.sessionId, "", cardId);
    launches.delete(cardId);
    if (!s.sessionId) s.blank = true;
    s.git = t.policy.git;
    t.session = "starting";
    touch(t);
    return spec;
  }

  /** Why a task's conversation cannot be opened just to look at it. Empty: it can. */
  function cannotShow(t: Task): string {
    if (tidying.has(t.rootId)) return "tidying";
    if (openings.has(t.id) || begun.has(t.id) || switching.has(t.id)) return "busy";
    if (envOwner(t, rootOf(t)).worktree?.removed) return "folder_missing";
    const p = profileOf(t);
    if (!placeWorks(p)) return "place:unsupported";
    // Its profile runs somewhere else by now: the conversation is not there, nor are the files.
    const s = cur(t);
    if (s && ((s.remote ?? false) !== away(p) || (away(p) && (!s.placeCwd || s.copy?.gone || (s.copy && p.runtime.kind === "ssh" && s.copy.hostId !== p.runtime.hostId))))) return "place:moved";
    return "";
  }

  function markWorking(t: Task): void {
    if (!t.workingSince) t.workingSince = now();
  }
  function markResting(t: Task): void {
    if (t.workingSince) t.activeMs += Math.max(0, now() - t.workingSince);
    delete t.workingSince;
  }

  function onAttention(t: Task, why: string): void {
    markResting(t);
    t.session = "attention";
    if (t.status === "running" || t.status === "delegated") {
      move(t, "waiting", `attention:${why}`, "approval");
    } else {
      log(t, "session:attention", why);
    }
  }

  function signal(cardId: string, s: SessionSignal): void {
    const t = get(byCard.get(cardId) ?? "");
    const session = t && cur(t);
    if (!t || !session || session.cardId !== cardId) return;
    if (s.type === "session-id") {
      if (s.id && session.sessionId !== s.id) {
        if (s.anew) session.blank = true;
        session.sessionId = s.id;
        touch(t);
      }
      return;
    }
    clearTimer(`start:${t.id}`);
    if (s.type === "runtime-error") {
      clearTimer(`turn:${t.id}`);
      begunTurn(t);
      dropApprovals(cardId);
      markResting(t);
      t.session = "idle";
      if (t.status === "running" || t.status === "waiting") fail(t, s.message);
      return;
    }
    if (s.type === "closed" || s.type === "error") begunTurn(t);
    if (s.type === "closed") heard.delete(cardId);
    else heard.add(cardId);
    if (s.type === "closed" || s.type === "idle" || s.type === "unanswered" || s.type === "error") dropApprovals(cardId);
    if (s.type === "error") {
      clearTimer(`turn:${t.id}`);
      markResting(t);
      t.session = "idle";
      void turnFailed(t, s.error);
      return;
    }
    if (s.type === "unanswered") {
      if (t.session !== "working" && t.session !== "attention") return;
      clearTimer(`turn:${t.id}`);
      markResting(t);
      t.session = "idle";
      if (t.status === "running" || (t.status === "waiting" && t.waitingFor === "approval")) move(t, "waiting", "attention:unanswered", "approval");
      else touch(t);
      if (hasPending(t)) void deliver(t);
      return;
    }
    if (s.type === "working") {
      // Codex works on in its own eyes while its hook waits for the answer here.
      if (t.agent === "codex" && !s.prompt && [...approvals.values()].some((a) => a.cardId === cardId)) return;
      if (t.status === "paused") {
        if (s.during) return;
        const was = late.get(t.id) ?? 0;
        late.delete(t.id);
        // Still on its way when the user stopped it: stopped again, now that it can be.
        if (was > now()) {
          begunTurn(t);
          heardOf(t);
          stoppedAt.set(t.id, now());
          stopTurn(cardId);
          return;
        }
        if (!s.prompt && (stoppedAt.get(t.id) ?? 0) > now() - STOP_MS) return;
      }
      begunTurn(t);
      heardOf(t);
      clearTimer(`turn:${t.id}`);
      if (t.session === "working") return;
      t.session = "working";
      const transfer = t.handoffs.at(-1);
      if (transfer && transfer.to.profileId === t.profileId && !transfer.workStartedAt) transfer.workStartedAt = now();
      markWorking(t);
      const wasPrompt = t.status === "waiting" && t.waitingFor === "approval";
      // The user picked the session up by hand: follow what actually happens.
      const byHand = ["delegated", "paused", "blocked", "failed", "waiting"].includes(t.status) || (t.mode === "chat" && t.status === "done" && Boolean(s.prompt));
      if (byHand && s.prompt && !wasPrompt) heardUser(t);
      if (wasPrompt || byHand) move(t, "running");
      else touch(t);
      return;
    }
    if (s.type === "attention") {
      // The CLI's own limit menu is not a question for this task.
      if (t.hold) return;
      if (t.session !== "attention") onAttention(t, s.text || "prompt");
      return;
    }
    if (s.type === "idle") {
      markResting(t);
      if (t.session === "idle") return;
      const fresh = t.session === "starting";
      t.session = "idle";
      touch(t);
      if (hasPending(t)) {
        void deliver(t);
        return;
      }
      // A CLI reports idle once while starting up, before it reads the prompt.
      if (fresh) {
        if (t.status === "running") {
          setTimer(`start:${t.id}`, START_TIMEOUT_MS, () => {
            if (t.session === "idle" && t.status === "running") onAttention(t, "start");
          });
        }
        return;
      }
      setTimer(`turn:${t.id}`, TURN_END_MS, () => void turnEnded(t));
      return;
    }
    // closed
    clearTimer(`turn:${t.id}`);
    if (t.session === "closed") return;
    markResting(t);
    // What it had not begun with went with it.
    if (!openings.has(t.id)) putBack(t);
    t.session = "closed";
    log(t, "session:closed");
    if (isQaRole(t.role) && !isSettled(t.status)) {
      reviewerFailed(t, "session_closed");
      return;
    }
    if (t.status === "running" || (t.status === "waiting" && t.waitingFor === "approval")) {
      move(t, "paused", s.reason ?? "session_closed");
    }
  }

  async function turnEnded(t: Task): Promise<void> {
    if (t.session !== "idle") return;
    await fetchBack(t);
    if (t.session !== "idle") return;
    if (hasPending(t)) return deliver(t);
    if (t.status === "done" && t.role === "lead") return checkStale(t);
    if (t.status !== "running") return;
    const s = cur(t);
    const error = s && (await deps.turnError?.(s).catch(() => null));
    if (t.session !== "idle" || t.status !== "running") return;
    if (error) return turnFailed(t, error);
    hiccups.delete(t.id);
    const open = t.questions.filter((q) => !q.answer);
    if (open.some((q) => q.to === "user")) {
      move(t, "waiting", open.find((q) => q.to === "user")!.text, "question");
      return;
    }
    if (open.length) {
      move(t, "waiting", open[0]!.text, "peer");
      return;
    }
    if (t.role === "lead" && workChildren(t).some((c) => !isSettled(c.status))) {
      move(t, "delegated");
      return;
    }
    if (t.role === "lead" && tellLead(t)) return;
    if (t.mode === "chat") {
      // The answer is what was asked for; the next words go on from here.
      log(t, "answered");
      move(t, "done", "answered");
      settledRoot(t);
      return;
    }
    if (t.nudges < 1) {
      t.outbox.push({ id: deps.newId(), from: "drift", kind: "nudge", text: [NUDGE_TEXT, takeTold(t)].filter(Boolean).join("\n\n"), at: now() });
      log(t, "nudge");
      await deliver(t);
      t.nudges = 1; // deliver() clears it for real messages
      return;
    }
    if (isQaRole(t.role)) reviewerFailed(t, "no_report");
    else move(t, "blocked", "no_report");
    settled(t);
  }

  // ── a turn that broke off ─────────────────────────────────────────────

  async function turnFailed(t: Task, error: TurnError): Promise<void> {
    if (isFinished(t.status) || t.status === "paused" || t.hold) return;
    log(t, `error:${error.kind}`, error.text);
    const profile = profileOf(t);
    const s = cur(t);
    if (s && error.kind !== "transient") stuck.add(s.cardId);
    // Its result is with the reviewers: what it thinks meanwhile may break off without stopping them.
    if (t.role === "lead" && t.status === "checking") return;
    if (error.kind === "transient") {
      const n = (hiccups.get(t.id) ?? 0) + 1;
      hiccups.set(t.id, n);
      if (n <= MAX_TRANSIENT) {
        // The CLI gave up after its own retries; one message continues the same conversation.
        t.statusReason = "hiccup";
        touch(t);
        setTimer(`hold:${t.id}`, TRANSIENT_WAIT_MS * n, () => {
          if (t.session !== "idle" || !["running", "waiting"].includes(t.status)) return;
          post(t, "drift", "note", CONTINUE_TEXT);
        });
        return;
      }
    }
    const key = accountKey(profile);
    accounts[key] = {
      ...accounts[key],
      at: now(),
      ...(error.kind === "limit" && error.resetsAt ? { limitedUntil: error.resetsAt } : {}),
      // Unknown reset time or a refused login: not used by itself until it works again.
      ...(error.kind !== "limit" || !error.resetsAt ? { broken: error.text.slice(0, 200) || error.kind } : {}),
    };
    await outOfReach(t, error);
  }

  /** The task's account cannot go on: do what the user chose for this case. */
  async function outOfReach(t: Task, error: TurnError): Promise<void> {
    const mode = t.policy.handoff;
    const why = error.kind === "limit" ? "limit" : "account";
    if (why === "limit") {
      const next = successor(t);
      if (next) {
        await handOver(t, next, "policy", why);
        return;
      }
      if (mode === "auto") log(t, "handoff:none");
    }
    const auto = mode !== "ask" && why === "limit" && Boolean(error.resetsAt);
    move(t, "waiting", error.text, why);
    t.hold = { text: error.text, ...(error.resetsAt ? { resetsAt: error.resetsAt } : {}), ...(auto ? { auto: true } : {}) };
    touch(t);
    armHold(t);
  }

  function armHold(t: Task): void {
    const h = t.hold;
    if (!h?.auto || !h.resetsAt) return;
    const left = Math.max(0, h.resetsAt + RESET_SLACK_MS - now());
    setTimer(`hold:${t.id}`, Math.min(left, HOLD_CHECK_MS), () => {
      if (t.hold !== h) return;
      if (left > HOLD_CHECK_MS || h.resetsAt! + RESET_SLACK_MS > now()) return armHold(t);
      // The user has not let the whole task go on yet: resume() comes back here.
      if (t.id !== t.rootId && rootOf(t).status === "paused") return;
      void continueHeld(t);
    });
  }

  /** Go on with the same account after a limit or an account problem. */
  async function continueHeld(t: Task): Promise<void> {
    if (t.status !== "waiting" || !t.hold || unsure(t)) return;
    const a = accounts[accountKey(profileOf(t))];
    delete a?.limitedUntil;
    delete a?.broken;
    if (a?.windows) a.windows = a.windows.filter((w) => w.resetsAt && w.resetsAt > now() && w.usedPercent < 100);
    log(t, "hold:continue");
    if (!t.sessions.length) {
      move(t, "queued");
      await tick();
      return;
    }
    move(t, "running");
    post(t, "drift", "note", CONTINUE_TEXT);
  }

  // ── handover ──────────────────────────────────────────────────────────

  /** `keepModel`: another account of the same service goes on with the model the task had. */
  function assign(t: Task, to: AgentProfile, keepModel = false): void {
    const same = keepModel && t.agent === to.agent && !to.connection && !profileOf(t).connection;
    t.assignedAccount = identity(deps.settings(), to);
    t.profileId = to.id;
    t.agent = to.agent;
    if (to.model) t.model = to.model;
    else if (!same) delete t.model;
  }

  async function handOver(t: Task, to: AgentProfile, by: TaskHandoff["by"], reason: TaskHandoff["reason"]): Promise<void> {
    if (switching.has(t.id)) return;
    const mine = Symbol();
    switching.set(t.id, mine);
    /** Cancelled meanwhile, also when it was started again since. */
    const off = (): boolean => switching.get(t.id) !== mine;
    const from = workerOf(t);
    if (by === "policy") t.triedAccounts = [...new Set([...(t.triedAccounts ?? []), accountKey(profileOf(t))])];
    else delete t.triedAccounts;
    const fromLabel = profileOf(t).label;
    // Decided before anything is awaited: what the task was doing.
    const wasActive = ["running", "waiting", "failed", "blocked"].includes(t.status);
    const wasPaused = t.status === "paused";
    const told = t.status === "failed" && Boolean(t.statusReason?.startsWith("place:"));
    const old = t.sessions.at(-1);
    const root = rootOf(t);
    try {
      // First of all: from here on the old session can neither write nor report.
      endSession(t);
      const lost = old ? await fetchBack(t, old) : "";
      // Nobody goes on from files that are known to be out of date, unless the user says so once they know.
      if (off()) return;
      if (lost && !(by === "user" && told)) {
        fail(t, lost);
        return;
      }
      if (lost) giveUp(t, lost);
      const seen = ownSession(t, to);
      const [tail, place, snap] = await Promise.all([
        old ? deps.sessionTail?.(old).catch(() => "") : "",
        deps.gitPlace?.(t.cwd).catch(() => null),
        look(root).catch(() => null),
      ]);
      const base = root.baseline;
      if (off()) return;
      const files = base && snap ? await mineOf(root, base, snap).then((m) => m.files).catch(() => []) : [];
      const note = handoffNote(t, {
        reason,
        fromLabel,
        git: place ?? null,
        files,
        usersFiles: base?.git ? Object.keys(base.files).filter((f) => !files.includes(f)) : [],
        children: t.role === "lead" ? workChildren(t) : [],
        root,
        ...(tail ? { tail } : {}),
        ...(seen ? { returning: true } : {}),
        ...(isQaRole(t.role) ? { evidenceDir: deps.taskDir(t.id) } : {}),
      }) + (lost ? "\n\nIts last changes are still on the computer it worked on and could not be copied here. Check what is missing." : "");
      if (off()) return;
      assign(t, to, by === "policy");
      const next: TaskHandoff = { at: now(), by, reason, from, to: workerOf(t), files, note };
      const last = t.handoffs.at(-1);
      // The one before never started: its note is replaced, not lost.
      if (last && !last.delivered) {
        t.failedTransfers = (t.failedTransfers ?? 0) + 1;
        t.handoffs[t.handoffs.length - 1] = { ...next, from: last.from };
      }
      else t.handoffs.push(next);
      hiccups.delete(t.id);
      log(t, `handoff:${reason}`, `${fromLabel} → ${to.label}`);
      if (by === "policy" && t.id === root.id) deps.notify(t, "handoff");
    } finally {
      if (!off()) switching.delete(t.id);
    }
    if (t.status === "cancelled") return;
    if (isQaRole(t.role) && root.status !== "checking") return;
    if (t.status === "paused") {
      // Paused meanwhile: the new AI starts when the user resumes.
      if (wasPaused) resume(t.id);
      return;
    }
    // Finished, waiting for subtasks or being reviewed: the next message opens the new session.
    if (!wasActive) return;
    if (unsure(t)) return askFirst(t);
    shelve(t);
    t.nudges = 0;
    if (t.status === "failed" || t.status === "blocked") reviveDependents(t);
    move(t, "running");
    await openSession(t, takePending(t));
  }

  /** The user goes on although a copy is gone: it is not asked for again. */
  function giveUp(t: Task, reason: string): void {
    if (!/^place:lost\b/.test(reason)) return;
    const gone = [...(t.past ?? []), ...t.sessions].filter((s) => s.copy?.missing);
    for (const s of gone.length ? gone : t.sessions.slice(-1)) if (s.copy) s.copy.gone = true;
  }

  /** Subtasks that only failed because this one did get another chance too. */
  function reviveDependents(t: Task): void {
    for (const c of family(t.rootId)) {
      if (c.status === "blocked" && c.statusReason === `dependency:${t.id}`) move(c, "queued");
    }
  }

  /** The user gives the task to another AI or account, at any point of the work. */
  function handoff(id: string, profileId: string): Result {
    const t = get(id);
    const to = deps.settings().profiles.find((p) => p.id === profileId);
    if (!t || !to) return { error: "not_found" };
    if (t.status === "cancelled") return { error: "cancelled" };
    if (!allowed(t, to) || !(deps.usable?.(to) ?? true)) return { error: "not_usable" };
    if (tidying.has(t.rootId)) return { error: "tidying" };
    if (away(to) && t.worktree?.part) return { error: "place:not_root" };
    // Before the first start it still gets a folder of its own.
    if (!usableFor(t)(to) && (t.sessions.length || isQaRole(t.role))) return { error: "needs_worktree" };
    if (switching.has(id)) return { error: "busy" };
    const parent = t.parentId ? get(t.parentId) : undefined;
    if (parent && isFinished(parent.status)) return { error: "parent_finished" };
    if (isQaRole(t.role) && rootOf(t).status !== "checking") return { error: "review_closed" };
    // Asked for by name, so what went wrong there earlier is the user's call.
    delete accounts[accountKey(to)]?.broken;
    if (!t.sessions.length) {
      assign(t, to);
      log(t, "profile", to.label);
      if (t.status === "waiting") move(t, "queued");
      void tick();
      return { ok: true };
    }
    const why = t.waitingFor === "limit" ? "limit" : t.waitingFor === "account" ? "account" : t.status === "failed" || t.statusReason === "session_closed" ? "failed" : "user";
    void handOver(t, to, "user", why);
    return { ok: true };
  }

  /** Wait for the reset instead of handing over, for this task only. */
  function waitForReset(id: string): Result {
    const t = get(id);
    if (!t?.hold) return { error: "not_found" };
    if (!t.hold.resetsAt) return { error: "no_reset_time" };
    t.hold.auto = true;
    log(t, "hold:wait");
    armHold(t);
    return { ok: true };
  }

  /** Plan use a CLI reported about the account behind a profile or session. */
  function noteAccount(who: Pick<AgentProfile, "agent" | "configDir">, windows: NonNullable<AccountState["windows"]>): void {
    if (!windows.length) return;
    const key = accountKey(who);
    const prev = accounts[key];
    // Numbers prove that the login answers; a limit stays until its own reset time.
    const { broken: _gone, ...rest } = prev ?? { at: 0 };
    accounts[key] = { ...rest, windows, at: now() };
  }

  // ── is the verdict still about these files? ───────────────────────────

  const look = (root: Task): Promise<TreeSnapshot> => deps.snapshot(root.projectDir, Boolean(root.worktree), root.repos);

  /** Everything its reports name: who else works in the same folder is told apart by it. */
  const namedBy = (root: Task): string[] => [root, ...workChildren(root)].flatMap((t) => t.report?.changedFiles ?? []);

  /** What changed between two states of the folder, without what is known to be somebody else's. */
  async function mineOf(root: Task, from: TreeSnapshot, to: TreeSnapshot): Promise<Scoped> {
    return ours(root, await deps.changedFiles(root.projectDir, from, to), to, (await deps.topOf?.(root.projectDir)) ?? root.projectDir);
  }
  function ours(root: Task, all: string[], to: TreeSnapshot, top: string): Scoped {
    const since = root.startedAt ?? root.createdAt;
    const others = [...tasks.values()].filter((o) => (o.rootId !== root.id ? o.updatedAt >= since && o.projectDir !== root.projectDir : o.id !== root.id && Boolean(o.worktree)));
    return scopeOf(all, {
      top,
      dir: to.git ? realDir(root.projectDir) : root.projectDir,
      before: root.baseline ?? to,
      now: to,
      named: namedBy(root),
      repos: root.repos ?? [],
      seen: root.qa.flatMap((r) => r.files),
      others: others.flatMap((o) => [...(o.rootId !== root.id ? [o.projectDir] : []), ...(o.worktree ? [o.worktree.path] : [])]),
    });
  }

  /** Files the last QA round looked at that are different now. */
  async function movedSince(root: Task): Promise<string[]> {
    if (!root.reviewed) return [];
    return (await mineOf(root, root.reviewed, await look(root))).files;
  }

  /**
   * Earlier versions did not look into the repositories of a folder and said "no files were changed".
   * Such a round is not made better afterwards, but it is said that it saw nothing.
   */
  async function missedThen(root: Task): Promise<string[]> {
    const last = root.qa.at(-1);
    if (last?.reason !== "noChanges" || last.target || !root.baseline || root.baseline.repos) return [];
    const now = await look(root);
    const { files } = await mineOf(root, root.baseline, now);
    return files.filter((f) => repoOf(now, f));
  }

  /** The user kept working in a finished session: the QA verdict may no longer hold. */
  async function checkStale(root: Task, onlyOwn = false): Promise<void> {
    await voidVerdict(root, onlyOwn);
    await noteLater(root, onlyOwn);
  }

  async function voidVerdict(root: Task, onlyOwn: boolean): Promise<void> {
    const settled = () => root.status === "done" || (root.status === "waiting" && root.waitingFor === "decision");
    if (!settled() || root.qaStale || !root.qa.at(-1)?.verdict) return;
    const round: ReviewRound = root.qa.at(-1)!;
    const own = ownFiles(root);
    const missed = await missedThen(root).catch(() => []);
    const moved = round.submission && !root.reviewed ? ["?"] : missed.length ? missed :
      (await movedSince(root).catch(() => ["?"])).filter((f) => f === "?" || !onlyOwn || own.has(f));
    if (root.qa.at(-1) !== round || !settled() || root.qaStale) return;
    const lost = lostFiles(root, round);
    if (lost.length) round.missingEvidence = lost;
    if (!moved.length && !lost.length) return;
    root.qaStale = true;
    root.qaMoved = moved;
    log(root, missed.length ? "qa:missed" : "qa:stale", moved.slice(0, 10).join(", "));
  }

  const ownFiles = (root: Task): Set<string> => new Set([...root.qa.flatMap((r) => r.files), ...(root.report?.changedFiles ?? [])]);

  /** An independent review that ended well, project checks included. */
  function passedReview(root: Task): boolean {
    const r = root.qa.at(-1);
    return r?.verdict === "pass" && !r.stopped && !r.moved && Boolean(r.kinds.length || r.carried.length) &&
      r.verify?.status !== "failed" && r.verify?.status !== "error" && !(r as ReviewRound).missingEvidence?.length;
  }

  /**
   * Chats that follow each other change the same files, and each voids the verdict before it. Where a later
   * one passed its own review of exactly what is there now, that is said instead of asking for another review.
   * `qaStale` stays: the later review was not about what this task was asked for.
   */
  async function noteLater(root: Task, onlyOwn: boolean): Promise<void> {
    const round = root.qa.at(-1);
    if (!root.qaStale || !round) return;
    let later: string[] = [];
    if (root.status === "done" && root.reviewed && passedReview(root) && !lostFiles(root, round).length) {
      try {
        const there = await look(root);
        const moved = (await mineOf(root, root.reviewed, there)).files;
        if (root.qa.at(-1) !== round || !root.qaStale) return;
        // Its own session went on: whatever is different now counts, not only what was reviewed.
        if (!onlyOwn && root.qaMoved) root.qaMoved = [...new Set([...root.qaMoved, ...moved])];
        const own = ownFiles(root);
        const noted = root.qaMoved;
        const open = noted ? moved.filter((f) => own.has(f) || noted.includes(f)) : moved;
        if (open.length && !noted?.includes("?")) later = await laterReviews(root, round, open, there);
      } catch { later = []; }
      if (root.qa.at(-1) !== round || !root.qaStale) return;
    }
    if (later.join() === (root.qaLater ?? []).join()) return;
    if (later.length) root.qaLater = later;
    else delete root.qaLater;
    touch(root);
  }

  /** The later tasks that reviewed all of these files as they are `there`; none when one file is left over. */
  async function laterReviews(root: Task, round: QaRound, files: string[], there: TreeSnapshot): Promise<string[]> {
    const left = new Set(files);
    const by: string[] = [];
    const later = [...tasks.values()]
      .filter((o) => o.role === "lead" && o.id !== root.id && o.projectDir === root.projectDir && passedReview(o) && o.qa.at(-1)!.startedAt > round.startedAt)
      .sort((a, b) => b.qa.at(-1)!.startedAt - a.qa.at(-1)!.startedAt);
    for (const o of later) {
      const seen = o.reviewed;
      // Where not everything could be read, "no difference" proves nothing.
      if (!left.size || !seen || seen.cut || there.cut) continue;
      const looked = new Set(o.qa.flatMap((r) => r.files));
      const mine = [...left].filter((f) => looked.has(f) && repoOf(seen, f) === repoOf(there, f));
      if (!mine.length) continue;
      const since = new Set(await deps.changedFiles(root.projectDir, seen, there));
      const held = mine.filter((f) => !since.has(f));
      if (held.length) by.push(o.id);
      for (const f of held) left.delete(f);
    }
    return left.size ? [] : by;
  }

  /** A review has passed: tasks before it that asked for another one because of these files need none. */
  async function calmEarlier(root: Task): Promise<void> {
    for (const o of [...tasks.values()])
      if (o.role === "lead" && o.id !== root.id && !o.archived && o.qaStale && !o.qaLater && o.projectDir === root.projectDir) await noteLater(o, true);
  }

  function lostFiles(root: Task, round: QaRound): string[] {
    return missingEvidence(root, round, k => qaTask(root, k as QaKind), deps.taskDir);
  }

  /** Asked when the user looks at a finished task: other people and tools change files too. */
  async function checkCurrent(id: string): Promise<void> {
    const root = get(id);
    if (root?.role === "lead") await checkStale(root, true);
  }

  function fail(t: Task, reason: string): void {
    if (isQaRole(t.role)) {
      reviewerFailed(t, reason);
      return;
    }
    move(t, "failed", reason);
    settled(t);
  }

  // ── scheduling ────────────────────────────────────────────────────────

  async function tick(): Promise<void> {
    if (ticking) {
      tickAgain = true;
      return;
    }
    ticking = true;
    try {
      do {
        tickAgain = false;
        const all = [...tasks.values()];
        const usable = all.filter((t) => {
          if (t.status !== "queued" || t.id === t.rootId) return true;
          const root = rootOf(t);
          return root.status !== "paused" && root.status !== "cancelled";
        });
        const d = decideStarts(usable, deps.settings().maxParallel);
        // Looked at only when something could start.
        if (d.start.length && deps.shortOf && deps.settings().guard) {
          const busy = all.filter(holdsSlot).length;
          const go: string[] = [];
          for (const id of d.start) {
            const short = get(id)!.overSlots ? null : await deps.shortOf(busy + go.length).catch(() => null);
            if (short) d.held[id] = short as "slots";
            else go.push(id);
          }
          if (go.length < d.start.length) setTimer("short", SHORT_CHECK_MS, () => void tick());
          d.start = go;
        }
        for (const b of d.blocked) {
          const t = get(b.id)!;
          move(t, "blocked", `dependency:${b.by}`);
          settled(t);
          tickAgain = true;
        }
        for (const t of all) {
          if (t.status !== "queued") continue;
          const off = !usable.includes(t);
          const why = off ? "parent" : d.held[t.id];
          const by = off ? [t.rootId] : (d.by[t.id] ?? []);
          if (t.statusReason === why && (t.heldBy ?? []).join() === by.join()) continue;
          t.statusReason = why;
          if (by.length) t.heldBy = by;
          else delete t.heldBy;
          if (why === "files" && t.role === "lead" && !t.worktree) void offerSplit(t);
          touch(t);
        }
        for (const id of d.start) if (get(id)) await start(get(id)!);
      } while (tickAgain);
    } finally {
      ticking = false;
    }
  }

  async function offerSplit(t: Task): Promise<void> {
    const ok = (await deps.canSplit?.(t.projectDir).catch(() => false)) ?? false;
    if (Boolean(t.canSplit) === ok) return;
    if (ok) t.canSplit = true;
    else delete t.canSplit;
    touch(t);
  }

  async function start(t: Task): Promise<void> {
    const held = (): boolean => t.status !== "queued" || (t.id !== t.rootId && ["paused", "cancelled"].includes(rootOf(t).status));
    // Also when that changed while this computer was looked at.
    if (held()) return;
    // Each of these was said for this one start.
    for (const k of ["force", "overSlots", "first", "heldBy", "canSplit"] as const) delete t[k];
    if (!placeWorks(profileOf(t))) return fail(t, "place:unsupported");
    if (away(profileOf(t)) && !t.worktree) {
      if (!(await wholeRepo(t))) {
        if (t.status === "queued") fail(t, "place:not_root");
        return;
      }
      if (held()) return;
      t.workspace = "worktree";
    }
    if (t.workspace === "worktree" && !t.worktree) {
      const branch = `drift/${t.id.toLowerCase().replace(/[^\w-]+/g, "-")}-${deps.newId().slice(0, 4)}`;
      const r = await deps.addWorktree(t.projectDir, branch);
      if ("error" in r) {
        if (t.status === "queued") fail(t, `worktree: ${r.error}`);
        return;
      }
      // Written down also when the task was cancelled meanwhile: the folder is there and can be tidied.
      const whole = await wholeRepo(t);
      t.worktree = { path: r.path, branch, ...(whole ? {} : { part: true }) };
      t.cwd = r.path;
      if (t.role === "lead") {
        t.home = t.projectDir;
        t.projectDir = r.path;
      }
      if (held()) return touch(t);
    }
    const mine = Symbol();
    begun.set(t.id, mine);
    const made = t.worktree && !isQaRole(t.role) && (t.worktree.removed ? makeReady(t) : deps.prepare?.(t)?.then((r) => ("error" in r ? `env:${r.error}` : "")));
    if (!made) return begin(t, mine);
    move(t, "running", "preparing");
    void made.catch((err) => `env:${String(err)}`).then((bad) => {
      // Paused, cancelled or started again meanwhile.
      if (begun.get(t.id) !== mine || t.status !== "running" || live(t)) return;
      if (bad) {
        begun.delete(t.id);
        return fail(t, bad);
      }
      return begin(t, mine);
    });
  }

  /** The start of a task that is being made ready; a newer start takes its place. */
  const begun = new Map<string, symbol>();

  /** Everything is in place: note how the files are now, and open the session. */
  async function begin(t: Task, mine: symbol): Promise<void> {
    const at = t.status;
    if (t.role === "lead" && !t.baseline) {
      try {
        t.baseline = await look(t);
      } catch (err) {
        log(t, "snapshot:error", String(err));
      }
      if (t.status !== at || begun.get(t.id) !== mine) return;
    }
    // Known to be out of quota: a session would only be refused.
    const use = accountUse(accounts[accountKey(profileOf(t))], now());
    if (use.state === "out" && use.resetsAt) {
      const next =
        t.sessions.length ? undefined : successor(t);
      if (!next) {
        begun.delete(t.id);
        return outOfReach(t, { kind: "limit", text: "", resetsAt: use.resetsAt });
      }
      t.triedAccounts = [accountKey(profileOf(t))];
      assign(t, next, true);
      deps.notify(t, "handoff");
      log(t, "profile", next.label);
    }
    await openSession(t, takePending(t));
  }

  /** A child reached an end state: wake the lead once, when all of them have. */
  function settled(t: Task): void {
    void tick();
    if (isQaRole(t.role) || t.role === "lead" || !t.parentId) return;
    const lead = get(t.parentId);
    if (lead && !isFinished(lead.status)) tellLead(lead);
  }

  /** True when the lead (or Drift for it) goes on from its subtasks' results. */
  function tellLead(lead: Task): boolean {
    const children = workChildren(lead);
    if (children.some((c) => !isSettled(c.status))) return false;
    const news = children.filter((c) => !c.events.some((e) => e.type === "result:sent" && e.at >= (c.finishedAt ?? c.updatedAt)));
    if (!news.length) return false;
    const complete = lead.autoFinish && !hasPending(lead) && children.every((c) =>
      (c.status === "done" && c.report && !c.worktree) || (c.status === "cancelled" && !requiredPart(c, children)));
    if (complete && children.some((c) => c.status === "done")) {
      // Its turn is about to end; turnEnded() comes back here.
      if (lead.status === "running" && lead.session === "working") return false;
      if (lead.status === "delegated" || lead.status === "running") {
        for (const c of news) c.events.push({ at: now(), type: "result:sent", text: "" });
        lead.report = combinedReport(children.filter((c) => c.status === "done"), now());
        log(lead, "reported", "auto");
        void runGate(lead);
        return true;
      }
    }
    for (const c of news) c.events.push({ at: now(), type: "result:sent", text: "" });
    // The calling lead gets this result synchronously. A second queued wake-up would reject its report.
    if (lead.status === "running" && news.every(c => c.status === "cancelled" && c.cancellation?.by === lead.id)) return true;
    if (news.every((c) => c.status === "cancelled" && !c.cancellation && !requiredPart(c, children))) {
      post(lead, "drift", "result", "[Drift] The user cancelled the subtasks. Continue without them and finish with task_report.");
      return true;
    }
    post(lead, "drift", "result", childrenResultText(news));
    return true;
  }

  // ── QA gate ───────────────────────────────────────────────────────────

  async function runGate(root: Task, force?: "recheck"): Promise<void> {
    invalidateChecks(root.id);
    root.checkSteps = [];
    const run = (gates.get(root.id) ?? 0) + 1;
    gates.set(root.id, run);
    const stale = (): boolean => gates.get(root.id) !== run || root.status !== "checking";
    dropEarly(root);
    // The checks run on the folder as a session would find it: there, and prepared.
    if (needsReady(root)) {
      if (!move(root, "checking", "preparing")) return;
      const bad = await makeReady(root);
      if (stale()) return;
      if (bad) return void move(root, "waiting", bad, "decision");
    }
    if (!move(root, "checking", "verify")) return;
    const prev: ReviewRound | undefined = root.qa.at(-1);
    const goal = [root.goal, ...root.doneCriteria, ...root.addenda.slice(-TOLD_ADDENDA).map((a) => a.text)].join("\n");
    let files: string[];
    let changes: FileChange[];
    let tested: string[] = [];
    let snap: TreeSnapshot;
    let left: string[] = [];
    let blind = false;
    let verify: LocalVerify = { status: "skipped", summary: "" };
    let parallel: Promise<LocalVerify> | undefined;
    const work = root.kind ?? "dev";
    let code = false;
    try {
      snap = await look(root);
      const deep = await deeper(root, snap);
      if (deep.length) {
        root.repos = [...(root.repos ?? []), ...deep];
        snap = await look(root);
      }
      const base = root.baseline ?? snap;
      const mine = await mineOf(root, base, snap);
      ({ files, left } = mine);
      root.repos = [...new Set([...(root.repos ?? []), ...mine.spoken])].slice(-40);
      changes = await deps.changeDetails(root.projectDir, base, files);
      // What its report names and nothing here can measure: outside the folder, or in one too big to compare.
      const loose = await unmeasured(root, snap, files);
      files = [...files, ...loose];
      changes = [...changes, ...loose.map((f) => ({ path: f }))].map((c) => inRepo(snap, c));
      blind = !files.length && (cutSomewhere(snap) || cutSomewhere(base));
      code = snap.git || files.some((f) => repoOf(snap, f));
      if (stale()) return;
      // Free of tokens, so it runs whenever code changed — even with QA off.
      if (code || work === "dev") {
        const candidate = planQa({ policy: root.policy.qa, changes, verify: "passed", goal, work, code, tested: files });
        const overlap = candidate.kinds.includes("func") && (root.policy.qa === "always" || prev?.verdict === "fail" || candidate.risks.length > 0) &&
          deps.settings().maxParallel > 1 && availableParallelism() >= 2 && freemem() > 768 * 1024 ** 2 &&
          !blind && !left.length && !root.worktree?.removed && checks.size === 0;
        const controller = new AbortController();
        checks.set(root.id, controller);
        const job = verifyAll(root, snap, changes, force ?? "completion", controller.signal)
          .catch((): LocalVerify => ({ status: "error", summary: "검사 실행 오류", cause: "unknown" }))
          .finally(() => { if (checks.get(root.id) === controller) checks.delete(root.id); });
        if (overlap) parallel = job;
        else verify = await job;
      }
      if (stale()) return;
      // Only looked up when the answer decides.
      const ask = { policy: root.policy.qa, changes, verify: verify.status, goal, work, code };
      if (planQa(ask).kinds.length && !planQa({ ...ask, tested: files }).kinds.length) {
        tested = await deps.testedFiles(root.projectDir, files);
      }
    } catch (err) {
      deps.trouble?.(`${root.id} review`, err);
      if (!stale()) move(root, "waiting", `gate: ${err instanceof Error ? err.message : String(err)}`, "decision");
      return;
    }
    if (stale()) return;
    await keepVersion(root, files);
    if (stale()) return;
    const plan = planQa({ policy: root.policy.qa, changes, verify: verify.status, tested, goal, work, code });
    // A round that only carried earlier passes on is still a review of these files.
    const recheck = prev?.verdict && prev.verdict !== "skipped" && prev.kinds.length + prev.carried.length > 0;
    let kinds = plan.kinds;
    let carried: QaKind[] = [];
    let roundFiles = files;
    let sinceLast = changes;
    if (recheck && root.policy.qa !== "off") {
      const before = root.reviewed;
      roundFiles =
        prev!.fingerprint === hashOf(fingerprintOf(snap)) ? [] : before ? (await mineOf(root, before, snap)).files : files;
      // Left out last time and part of the work now: nobody has looked at it, changed since or not.
      const seen = new Set(root.qa.flatMap((r) => r.files));
      const late = files.filter((f) => !seen.has(f) || prev!.left?.includes(repoOf(snap, f)));
      roundFiles = [...new Set([...roundFiles, ...late])];
      const since = before ? [...(await deps.changeDetails(root.projectDir, before, roundFiles.filter((f) => !late.includes(f)))).map((c) => inRepo(snap, c)), ...changes.filter((c) => late.includes(c.path))] : changes;
      if (stale()) return;
      sinceLast = since;
      ({ kinds, carried } = planRecheck(prev!, since, root.policy.qa, work, work === "dev" || code));
      // Tests nobody ran prove nothing, in this round as in the first.
      if (!kinds.includes("func") && planQa({ policy: root.policy.qa, goal, work, code, changes: since, verify: verify.status }).reason === "testsNotRun") kinds = ["func", ...kinds];
      if (force === "recheck" && !kinds.length) kinds = prev!.kinds.length ? prev!.kinds : prev!.carried;
      carried = carried.filter((k) => !kinds.includes(k));
      if ((prev!.requirementRevision ?? 0) !== (root.requirementRevision ?? 0) ||
          prev!.stopped || prev!.moved || root.qaStale || prev!.missingEvidence?.length ||
          (root.doneCriteria.length && (prev!.verdict === "unverified" || roundFiles.length ||
            JSON.stringify(prev!.submission?.criteria) !== JSON.stringify(root.doneCriteria) || lostFiles(root, prev!).length)) ||
          // Keep file-only passes on an identical tree after a fresh report. Requirement
          // verdicts and mandatory independent reviews also cover the instructions.
          // A fresh file-only review can stay scoped to the delta. Never reuse a verdict
          // for a changed instruction if the delta would otherwise carry an earlier pass.
          ((root.doneCriteria.length || (root.policy.qa === "always" && (!roundFiles.length || carried.length))) &&
            (root.addenda.some(a => a.at > prev!.startedAt) ||
              (prev!.submission && prev!.submission.instructions !== root.addenda.length)))) {
        kinds = [...new Set([...kinds, ...carried])];
        carried = [];
        roundFiles = files;
        sinceLast = changes;
      }
    }
    // The user wants somebody to look, whatever the rules make of the change.
    else if (force === "recheck" && !kinds.length) kinds = [work === "dev" ? "func" : "doc"];
    const inRound = new Set(roundFiles);
    const lines = linesOf(sinceLast.filter((c) => inRound.has(c.path)), roundFiles.length);
    const round: ReviewRound = {
      requirementRevision: root.requirementRevision,
      submission: { reportAt: root.report!.at, instructions: root.addenda.length, criteria: [...root.doneCriteria] },
      n: root.qa.length + 1,
      kinds,
      carried,
      reason: recheck ? (kinds.length ? "recheck" : "kept") : force && !plan.kinds.length ? "asked" : blind && plan.reason === "noChanges" ? "unseen" : plan.reason,
      files: roundFiles,
      target: versionsOf(snap, files),
      ...(left.length ? { left } : {}),
      ...(plan.risks.length ? { risks: plan.risks } : {}),
      ...(lines === undefined ? {} : { lines }),
      verify,
      results: Object.fromEntries(carried.flatMap((k) => (prev?.results[k] ? [[k, prev.results[k]!]] : []))),
      startedAt: now(),
      fingerprint: hashOf(fingerprintOf(snap)),
    };
    root.reviewed = snap;
    // Only now: a check that is stopped before this leaves the last review as void as it was.
    delete root.qaStale;
    delete root.qaMoved;
    delete root.qaLater;
    root.qa.push(round);
    // Only code inspection is independent of the project's build and test
    // outputs. Screen reviewers and any dependent work wait for the result.
    let early = false;
    if (parallel) {
      let settled = false;
      void parallel.then(() => { settled = true; });
      await Promise.resolve();
      if (stale()) return;
      if (!settled && kinds.includes("func")) {
        early = true;
        round.checksPending = true;
        delete round.verify;
        root.statusReason = "qa";
        log(root, "qa:start", "func");
        await startReviewer(root, "func", round, prev, stale);
        if (stale()) return;
        void tick();
      }
      verify = await parallel;
      if (stale()) return;
      round.verify = verify;
      delete round.checksPending;
      touch(root);
    }
    if (verify.status === "failed" || verify.status === "error") {
      if (early) stopReview(root);
      round.verdict = "unverified";
      round.finishedAt = now();
      round.stopped = true;
      const priorFailure = checksOutcome(prev?.verify) === "fail";
      log(root, "verify:failed", verify.summary);
      if (checksOutcome(verify) === "error") deps.trouble?.(`${root.id} checks`, verify.summary);
      if (verify.cause === "change" && root.policy.autoFix && !root.userRound && !priorFailure && root.policy.maxFixRounds > 0) {
        move(root, "running", "verify_failed");
        post(root, "drift", "defects", checkFailureText(verify));
      } else move(root, "waiting", checksReason(verify), "decision");
      return;
    }
    if (!kinds.length) {
      let moved = false;
      if (code && verify.status === "passed") {
        try { moved = fingerprintOf(await look(root)) !== fingerprintOf(snap); }
        catch { moved = true; }
      }
      if (moved) {
        if (stale()) return;
        round.moved = root.qaStale = true;
        round.verdict = "unverified";
        round.finishedAt = now();
        move(root, "waiting", "qa_moved", "decision");
        return;
      }
      if (stale()) return;
      round.finishedAt = now();
      if (carried.length) round.verdict = "pass";
      else round.verdict = "skipped";
      log(root, "qa:skipped", round.reason);
      finish(root);
      settledRoot(root);
      return;
    }
    root.statusReason = "qa";
    if (!early) log(root, "qa:start", kinds.join("+"));
    for (const k of kinds) {
      if (early && k === "func") continue;
      await startReviewer(root, k, round, prev, stale);
      if (stale()) return;
    }
    if (early && kinds.every(k => round.results[k])) void finishRound(root);
    void tick();
  }

  /** Repositories within the folder that lie deeper than is looked, but that its reports name. From the folder's top. */
  async function deeper(root: Task, snap: TreeSnapshot): Promise<string[]> {
    if (!snap.git || !deps.topOf) return [];
    const top = await deps.topOf(root.projectDir);
    const known = new Set(Object.keys(snap.repos ?? {}).map((r) => joined(top, r)));
    const asked = new Set<string>();
    const out = new Set<string>();
    for (const f of namedBy(root).slice(0, 300)) {
      for (const full of [joined(realDir(root.projectDir), f), joined(top, f)]) {
        // The folder itself may be what is named.
        for (let dir of [full, path.dirname(full)]) {
          if (!within(top, dir) || dir === top || asked.has(dir)) continue;
          asked.add(dir);
          if (dir !== full) for (let up = dir; !existsSync(up); up = dir) { dir = path.dirname(up); if (!within(top, dir) || dir === top) break; }
          if (dir === top || !existsSync(dir) || !statSync(dir).isDirectory()) continue;
          const at = joined(await deps.topOf(dir), "");
          if (at !== joined(top, "") && within(top, at) && !known.has(at)) out.add(at.slice(joined(top, "").length + 1));
        }
      }
    }
    return [...out].slice(0, 20);
  }

  const slashed = (p: string): string => joined(p, "");
  const inRepo = (snap: TreeSnapshot, c: FileChange): FileChange => {
    const at = repoOf(snap, c.path);
    return at ? { ...c, at } : c;
  };

  /** Files its reports name that are neither in the folder nor known to be unchanged. What lies in the folder is named from its top. */
  async function unmeasured(root: Task, snap: TreeSnapshot, files: string[]): Promise<string[]> {
    if ((root.kind ?? "dev") !== "dev") return [];
    const top = (await deps.topOf?.(root.projectDir)) ?? root.projectDir;
    const known = new Set(files.map((f) => joined(top, f)));
    /** Whether the place it lies in was not seen whole; null: it lies in none that was looked at. */
    const since = root.baseline;
    const unsure = (full: string): boolean | null => {
      const repos = Object.entries(snap.repos ?? {}).filter(([r]) => within(joined(top, r), full)).sort(([a], [b]) => b.length - a.length);
      // Found only because it was named: how it was before is a guess, and "nothing changed" as well.
      return repos[0] ? Boolean(repos[0][1].cut || (repos[0][1].deep && !since?.repos?.[repos[0][0]])) : within(top, full) ? Boolean(snap.cut) : null;
    };
    const own = [...new Set([root, ...workChildren(root)].map((t) => deps.taskDir(t.id)))];
    const out = new Set<string>();
    const dir = snap.git ? realDir(root.projectDir) : root.projectDir;
    // What a part did in a folder of its own counts once it is merged.
    own.push(...workChildren(root).flatMap((t) => (t.worktree ? [t.worktree.path] : [])));
    for (const f of namedBy(root)) {
      // Named from the folder of the task, or from the top of its repository.
      const places = [...new Set([joined(dir, f), joined(top, f)])];
      const sure = places.some((p) => known.has(p));
      for (const full of places) {
        // The same path may lead to a file in both.
        if (known.has(full) || (sure && !existsSync(full))) continue;
        if (own.some((d) => within(d, full))) continue;
        const open = unsure(full);
        if (open ? existsSync(full) || !(snap.cut && within(top, full)) : open === null && path.isAbsolute(f) && existsSync(full)) out.add(within(top, full) && full !== slashed(top) ? full.slice(slashed(top).length + 1) : full);
      }
    }
    return [...out].slice(0, 100);
  }

  /** The project's own checks, in each repository that changed. */
  async function verifyAll(root: Task, snap: TreeSnapshot, changes: FileChange[], purpose: "iteration" | "completion" | "recheck", signal?: AbortSignal): Promise<LocalVerify> {
    const fresh = purpose === "recheck";
    // The lead's in-progress checks can be scoped. A report can finish the
    // task, so its gate must also enforce the user's completion criteria.
    const requested = [root.goal, ...root.addenda.map(a => a.text)];
    const required = fresh || requested.some(text => text.split("\n").some(line =>
      requiresFullCheck(line) && (purpose === "completion" || !/(?:최종\s*완료|완료\s*(?:조건|전)|before completion)/i.test(line)))) ||
      root.doneCriteria.some(line => (purpose === "completion" || /매번|매\s*회|항상|every (?:run|check)/i.test(line)) &&
        (requiresFullCheck(line) || /전체\s*회귀|\bnpm\s+(?:run\s+)?test\b/i.test(line)));
    const places = [...new Set(changes.map((c) => repoOf(snap, c.path)))];
    if (!places.length && required) places.push("");
    if (!places.length) return { status: "skipped", summary: "" };
    const top = places.some(Boolean) ? ((await deps.topOf?.(root.projectDir)) ?? root.projectDir) : root.projectDir;
    const all: Array<LocalVerify & { repo: string }> = [];
    const completed: NonNullable<Task["checkSteps"]> = [];
    for (const r of places) {
      if (signal?.aborted) return { status: "error", summary: "검사 중단" };
      const dir = r ? joined(top, r) : root.projectDir;
      const files = changes.filter(c => repoOf(snap, c.path) === r).map(c => r ? c.path.slice(r.length + 1) : c.path);
      const full = required || !!snap.cut || !!snap.repos?.[r]?.cut;
      const progress = (steps: NonNullable<Task["checkSteps"]>) => {
        if (signal?.aborted || (!signal && checks.has(root.id))) return;
        root.checkSteps = [...completed, ...steps.map(s => ({ ...s }))];
        touch(root);
      };
      const configuredOnly = !full && !needsChecks(changes.filter(c => repoOf(snap, c.path) === r));
      let result = await deps.verify(dir, { fresh, full, files, progress, signal, configuredOnly });
      if (result.cause === "transient" && !signal?.aborted) {
        completed.push(...(result.steps ?? []));
        result = await deps.verify(dir, { fresh: true, full, files, progress, signal, configuredOnly });
      }
      if (signal?.aborted) return { status: "error", summary: "검사 중단" };
      completed.push(...(result.steps ?? []));
      progress([]);
      // Attribute only syntax diagnostics on demonstrably new, unique lines.
      if (result.status === "failed" && result.cause === "unknown" && result.detail) {
        for (const match of result.detail.matchAll(/^([^\r\n()]+\.tsx?)\((\d+),\d+\): error TS(?:1005|1109|1128|1134|1160)\b/gm)) {
          const file = slashed(match[1]!.trim()).replace(/^\.\//, "");
          if (!files.includes(file)) continue;
          const change = changes.find(c => c.path === (r ? r + "/" + file : file));
          const lines = change?.text?.split(/\r?\n/);
          const line = lines?.[Number(match[2]) - 1];
          if (line?.trim() && change?.added?.includes(line) && !change.removed?.includes(line) &&
              lines?.indexOf(line) === lines?.lastIndexOf(line) && !root.baseline?.files[change.path]) {
            result = { ...result, cause: "change" };
            break;
          }
        }
      }
      all.push({ repo: r, ...result });
    }
    if (all.length === 1) {
      const { repo, ...result } = all[0]!;
      return { ...result, ...(completed.length ? { steps: completed } : {}) };
    }
    // One place that could not be checked is not vouched for by the others.
    const worst = (["failed", "error", "skipped", "passed"] as const).find((s) => all.some((v) => v.status === s))!;
    const words = (l: typeof all) => l.flatMap((v) => (v.detail ? [`${v.repo || "."}\n${v.detail}`] : [])).join("\n\n");
    const detail = words(all);
    // What this change broke counts before a place whose checks could not run.
    const bad = all.filter((v) => v.status === worst);
    const mine = bad.filter((v) => v.cause === "change");
    const cause = (mine[0] ?? bad.find((v) => checksOutcome(v) === "fail") ?? bad[0])?.cause;
    return { status: worst, steps: completed, cause,
      ...(mine.length && mine.length < all.length ? { toFix: [...mine.map((v) => `${v.repo || "."}: ${v.summary}`), words(mine)].join("\n") } : {}),
      summary: all.filter((v) => v.summary).map((v) => `${v.repo || "."}: ${v.summary}`).join(" / "), ...(detail ? { detail } : {}) };
  }

  /** All checks are through: done, or shown to the user first when they asked for that. */
  function finish(root: Task): void {
    const verified = root.qa.at(-1)?.verify?.status;
    if (verified === "failed" || verified === "error") {
      move(root, "waiting", checksReason(root.qa.at(-1)?.verify), "decision");
      return;
    }
    if (root.policy.confirmResult) move(root, "waiting", "result", "decision");
    else move(root, "done");
  }

  /** Remember the deliverables of this report, unless they are the same as last time. */
  async function keepVersion(root: Task, changed: string[]): Promise<void> {
    if (!deps.keepOutputs) return;
    const work = root.kind ?? "dev";
    // Drafts and working files are not deliverables: what the AI named counts, and only without that the documents it wrote.
    const named = root.report?.artifacts ?? [];
    const wanted = named.length || work === "dev" ? named : changed.filter(isDocumentFile);
    if (!wanted.length) return;
    const versions = (root.versions ??= []);
    const n = (versions.at(-1)?.n ?? 0) + 1;
    const files = await deps.keepOutputs(root, [...new Set(wanted)], n).catch(() => []);
    const id = (v: OutputVersion["files"]): string => v.map((f) => `${f.path}:${f.hash}`).sort().join("|");
    if (!files.length || id(files) === id(versions.at(-1)?.files ?? [])) return;
    versions.push({ n, at: now(), files });
    if (versions.length > 20) versions.shift();
    touch(root);
  }

  async function startReviewer(root: Task, kind: QaKind, round: QaRound, prev: QaRound | undefined, stale: () => boolean): Promise<void> {
    const old = qaTask(root, kind);
    const role = qaRole(kind);
    const pick = pickProfile(role, { kind: root.kind ?? "dev", text: root.goal, files: round.files, attachments: root.report?.artifacts, author: profileOf(root) }, projectOf(root), { own: profileOf(root), dirs: scopesOf(root) });
    /** The one it had may look again: it can, and the user lets Drift choose it, or chose it. */
    const again = (q: Task): boolean => {
      const p = profileOf(q);
      const asked = q.handoffs.at(-1)?.by === "user" || q.events.some((e) => e.type === "profile");
      return usableFor(q)(p) && (asked || mayUse(p) || (!pick.none && (p.id === pick.profile.id || p.id === root.profileId)));
    };
    if (old && old.cwd !== root.projectDir) {
      // Of an earlier version: it had a folder of its own, where these changes are not.
      endSession(old);
      for (const s of old.sessions) s.dead = true;
      old.cwd = old.projectDir = root.projectDir;
    }
    // Pictures of an earlier state prove nothing about this one.
    if (old) evidence.delete(old.id);
    if (old && cur(old)?.sessionId && again(old)) {
      old.report = undefined;
      move(old, "running");
      post(old, "drift", "instruction", recheckText(round, root.report!, prev?.results[kind], root.addenda.filter((a) => a.at > (prev?.startedAt ?? 0)).map((a) => a.text)) + conditionBrief(root) + parallelNotice(round));
      return;
    }
    const id = old?.id ?? `${root.id}.Q${QA_KINDS.indexOf(kind) + 1}`;
    const dir = deps.taskDir(id);
    const port = await deps.freePort();
    // The change it was to look at is not the last one any more.
    if (stale()) return;
    const goal = qaBrief(id, {
      kind,
      goal: root.goal,
      doneCriteria: root.doneCriteria,
      addenda: root.addenda.slice(-TOLD_ADDENDA).map((a) => a.text),
      risks: round.risks,
      lines: round.lines,
      report: root.report!,
      files: round.files,
      target: round.target,
      verify: round.verify,
      evidenceDir: dir,
      port,
      web: true,
      work: root.kind ?? "dev",
      attachments: root.attachments,
      artifacts: root.report!.artifacts,
    }) + conditionBrief(root) + parallelNotice(round);
    if (old) {
      // Chosen again: the one that broke down may be the reason why.
      const fits = again(old);
      if (!pick.none && !fits) {
        if (cur(old)) endSession(old);
        assign(old, pick.profile);
        logPick(old, pick);
      }
      move(old, "queued");
      Object.assign(old, { goal, report: undefined, nudges: 0, policy: root.policy });
      if (pick.none && !fits) reviewerFailed(old, "no_auto_profile");
      return;
    }
    const t = newTask(
      {
        id,
        rootId: root.id,
        parentId: root.id,
        role,
        title: { func: "기능 QA", ui: "화면 QA", doc: "내용 검토" }[kind],
        goal,
        cwd: root.projectDir,
        policy: root.policy,
      },
      pick.profile
    );
    logPick(t, pick);
    // Nobody the user allows can look at this folder: they decide, instead of an AI that sees other files.
    if (pick.none) reviewerFailed(t, "no_auto_profile");
  }

  function reviewerFailed(t: Task, reason: string): void {
    const root = rootOf(t);
    const round = root.qa.at(-1);
    move(t, "failed", reason);
    deps.trouble?.(`${t.id} review`, reason);
    const kind = qaKindOf(t.role);
    if (round && !round.verdict && !round.results[kind]) {
      round.results[kind] = {
        verdict: "error",
        summary: reason,
        cases: [],
        defects: [],
        unverified: [],
        evidence: evidenceOf(t),
        at: now(),
      };
      touch(root);
    }
    void finishRound(root);
  }

  /** Reports sent back once for a fault plain code can see. The second one counts as it is. */
  const sentBack = new Set<string>();
  function sendBack(key: string): boolean {
    if (sentBack.has(key)) return false;
    sentBack.add(key);
    return true;
  }

  /** What the gate would run now: the checks of each repository that changed, or those of the folder. */
  async function checksOf(t: Task): Promise<LocalVerify> {
    const snap = await look(t);
    const base = t.baseline ?? snap;
    const { files } = await mineOf(t, base, snap);
    const changes = files.length ? (await deps.changeDetails(t.projectDir, base, files)).map((c) => inRepo(snap, c)) : [];
    const r = await verifyAll(t, snap, changes, "iteration");
    return r.status === "skipped" ? deps.verify(t.projectDir) : r;
  }

  /** The project's checks a lead asked for, while they run. */
  const checking = new Map<string, Promise<LocalVerify>>();
  /** Something is different from when the task began; unsure counts as no. */
  async function hasChanged(t: Task): Promise<boolean> {
    if (!t.baseline) return false;
    try {
      return (await mineOf(t, t.baseline, await look(t))).files.length > 0;
    } catch {
      return false;
    }
  }

  const evidence = new Map<string, string[]>();
  const evidenceOf = (t: Task): string[] => evidence.get(t.id) ?? [];

  function parallelNotice(round: QaRound): string {
    return round.checksPending ? "\n[Drift] Automatic checks run concurrently. Inspect code read-only. Do not run builds, servers, tests, browsers or modify files. Drift combines independent findings with check evidence." : "";
  }

  async function finishRound(root: Task): Promise<void> {
    const round = root.qa.at(-1);
    if (!round || round.checksPending || round.verdict || root.status !== "checking") return;
    if (round.kinds.some((k) => !round.results[k])) return tellEarly(root, round);
    const run = gates.get(root.id);
    let verdict: QaVerdict = aggregateQa(round);
    try {
      const snap = await look(root);
      if (gates.get(root.id) !== run || root.status !== "checking" || round.verdict) return;
      const before = root.reviewed;
      // New untracked files are leftovers of running things; edits to files that
      // were part of the reviewed state are not.
      // What the task has touched, and what git keeps track of, is no leftover.
      const all = before ? (await mineOf(root, before, snap)).files : [];
      const kept = new Set([...root.qa.flatMap((r) => r.files), ...(all.length ? ((await deps.trackedOf?.(root.projectDir, all)) ?? []) : [])]);
      let edited =
        before &&
        all.filter((f) => {
          if (kept.has(f)) return true;
          const r = repoOf(snap, f);
          const [was, is] = r ? [before.repos?.[r], snap.repos![r]!] : [before, snap];
          const name = r ? f.slice(r.length + 1) : f;
          return !was || name in was.files || is.head !== was.head || is.files[name] === "gone";
        });
      // A repository that was looked at is not there any more, or is none.
      const missing = before ? [...new Set(root.qa.flatMap((r) => r.files).map((f) => repoOf(before, f)))].concat(root.repos ?? []).filter((r, i, all) => r && before.repos?.[r] && (!snap.repos?.[r] || (before.repos[r].head && !snap.repos[r].head)) && all.indexOf(r) === i) : [];
      if (root.status !== "checking" || round.verdict) return;
      if (missing.length) edited = [...(edited ?? []), ...missing];
      if (edited?.length) {
        if (verdict === "pass") verdict = "unverified";
        root.qaStale = true;
        round.moved = true;
        log(root, "qa:moved", edited.slice(0, 10).join(", "));
      }
    } catch {
      if (verdict === "pass") verdict = "unverified";
    }
    if (gates.get(root.id) !== run || root.status !== "checking" || round.verdict) return;
    if (root.doneCriteria.length) {
      const lost = lostFiles(root, round);
      if (lost.length) {
        (round as ReviewRound).missingEvidence = lost;
        root.qaStale = true;
        if (verdict === "pass") verdict = "unverified";
      }
    }
    round.verdict = verdict;
    if (verdict === "pass" && reviewEvidence(root).rows.some(row => row.status !== "pass")) {
      round.verdict = verdict = "unverified";
    }
    round.finishedAt = now();
    dropEarly(root);
    // The verdict is the reviewers'; failing project checks are said next to it.
    const own = checksOutcome(round.verify);
    log(root, `qa:${verdict}`, own === "fail" ? "failed" : own === "error" ? "error" : "");
    void tick();
    if (verdict === "pass") {
      suggest(root, round);
      finish(root);
      settledRoot(root);
      void calmEarlier(root);
      return;
    }
    if (verdict !== "fail") {
      move(root, "waiting", root.qaStale ? "qa_moved" : verdict === "error" && roundDefects(round).length ? "qa_partial" : `qa_${verdict}`, "decision");
      return;
    }
    const fails = root.qa.filter((r) => r.verdict === "fail");
    const before = fails.at(-2);
    if (before && sameDefects(before, round)) {
      move(root, "waiting", "qa_same", "decision");
    } else if (!root.policy.autoFix) {
      move(root, "waiting", "qa_fail", "decision");
    } else if (fails.length > root.policy.maxFixRounds) {
      move(root, "waiting", "qa_limit", "decision");
    } else if (root.userRound) {
      move(root, "waiting", "qa_fail", "decision");
    } else {
      sendDefects(root, round);
    }
  }

  /**
   * One reviewer has found what must be fixed, another is still at work: the lead thinks about the fix meanwhile.
   * It changes nothing yet, so all of them judge the same files. Not when a fix would not be asked for anyway.
   */
  function tellEarly(root: Task, round: QaRound): void {
    if (aggregateQa({ kinds: round.kinds.filter((k) => round.results[k]), results: round.results }) !== "fail") return;
    if (root.outbox.some((m) => m.kind === "early" && m.at >= round.startedAt)) return;
    const fails = root.qa.filter((r) => r.verdict === "fail");
    if (!root.policy.autoFix || root.userRound || root.autoFinish || fails.length >= root.policy.maxFixRounds || (fails.length && sameDefects(fails.at(-1)!, round))) return;
    // Only to a conversation that is open and well: nothing is started or asked for this.
    const s = cur(root);
    if (!s || root.hold || stuck.has(s.cardId) || !["idle", "working"].includes(root.session)) return;
    post(root, "drift", "early", earlyDefectsText(round));
  }
  /** Not read yet, and no longer true. */
  function dropEarly(root: Task): void {
    root.outbox = root.outbox.filter((m) => m.kind !== "early" || m.sentAt);
  }

  /** What a passed review leaves to do is offered as work of its own instead of making this one longer. */
  function suggest(root: Task, round: QaRound): void {
    const known = new Set(root.proposals.map((p) => normGoal(p.title)));
    for (const f of followUps(round)) {
      if (root.proposals.length >= MAX_PROPOSALS) return;
      if (known.has(normGoal(f.title))) continue;
      known.add(normGoal(f.title));
      root.proposals.push({ id: deps.newId(), ...f, at: now() });
    }
  }

  /** `asked`: the user wants it, whatever the limits of fixing by itself say, with what they have to add. */
  function sendDefects(root: Task, round: QaRound, asked?: { words: string; checks: boolean }): void {
    move(root, "running", "fixing");
    // A lead that was not woken for the results has not seen them yet.
    const unseen = root.autoFinish ? `[Drift] Your subtasks delivered this:\n${root.report?.summary ?? ""}\n\n` : "";
    delete root.autoFinish;
    post(root, "drift", "defects", unseen +
      (asked?.checks ? checkFailureText(round.verify!) : defectsText(round, root.outbox.some((m) => m.kind === "early" && m.at >= round.startedAt), Boolean(asked))) +
      (asked?.words ? `\n\nThe user adds:\n${asked.words}` : ""));
    // It came to a stop while it prepared: nobody was told as long as the review ran.
    if (root.session === "attention") onAttention(root, "prompt");
  }

  function settledRoot(root: Task): void {
    void tick();
    // Bound the store: forget the oldest finished tasks past the limit.
    const old = [...tasks.values()]
      .filter((t) => t.id === t.rootId && t.archived && isFinished(t.status) && t.id !== root.id)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(MAX_FINISHED_ROOTS);
    for (const r of old) for (const t of family(r.id)) tasks.delete(t.id);
  }

  // ── tools called by AIs ───────────────────────────────────────────────

  function taskByToken(token: string): Task | undefined {
    return get(tokens.get(token) ?? "");
  }

  /** When the user last said something about the task: from there on AIs count what they do among themselves. */
  const saidAt = (root: Task): number => Math.max(root.askedAt ?? 0, ...family(root.id).map((t) => t.addenda.at(-1)?.at ?? 0));
  const heardUser = (t: Task): void => { rootOf(t).askedAt = now(); };
  function aiMessages(root: Task): number {
    const since = saidAt(root);
    return family(root.id).reduce((n, t) => n + t.outbox.filter((m) => m.from !== "drift" && m.from !== "user" && m.at > since).length, 0);
  }
  /** Parts that count: those of this request, and those still at work. */
  const openParts = (root: Task): number => workChildren(root).filter((c) => c.status !== "cancelled" && (!isFinished(c.status) || c.createdAt > saidAt(root))).length;

  function peer(t: Task, to: string): Task | undefined {
    if (to === "lead") return t.role === "lead" ? undefined : rootOf(t);
    const p = get(to);
    return p && p.rootId === t.rootId && p.id !== t.id ? p : undefined;
  }

  async function callTool(token: string, name: string, args: unknown): Promise<{ text: string } | { error: string }> {
    const t = taskByToken(token);
    if (!t) return { error: "This session is no longer attached to a Drift task." };
    const a = untangled((args && typeof args === "object" ? args : {}) as Record<string, unknown>);
    if (t.status === "cancelled") return { error: "The user cancelled this task. Stop working on it." };
    if (name === "task_get") {
      if (a.id === undefined || a.id === "" || a.id === t.id) return { text: isQaRole(t.role) ? t.goal : startPrompt(t) };
      if (isQaRole(t.role)) return { error: "Reviewers read only their own brief." };
      return relatedTask(rootOf(t), a.id);
    }
    if (t.status === "paused") return { error: "The user paused this task. End your turn; they will tell you when to go on." };
    // A call proves the session is alive, whatever its last signal was.
    // Unless a message is still on its way to it: then this belongs to what it did before.
    const card = cur(t)?.cardId ?? "";
    const waiting = onWay(t).some((m) => m.kind !== "nudge");
    if (!waiting) signal(card, { type: "working" });

    if (name === "task_children") {
      if (t.role !== "lead" || t.id !== t.rootId || t.policy.delegation === "off" ||
          !["running", "delegated"].includes(t.status)) return { error: "Only an active delegating lead can manage its own tasks." };
      const parts = workChildren(t).filter(c => c.parentId === t.id);
      const child = parts.find(c => c.id === a.id);
      if (a.id !== undefined && !child) return { error: "Unknown direct task." };
      if (a.action === "list") return { text: JSON.stringify((child ? [child] : parts).map(c => ({
        id: c.id, title: c.title, status: c.status, reason: c.statusReason, required: requiredPart(c, parts),
        cancellation: c.cancellation, result: child ? c.report : c.report?.summary.slice(0, 500),
      }))) };
      if (!child || isFinished(child.status)) return { error: "Select an unfinished direct task." };
      const reason = cleanText(a.reason, 400);
      if (a.action === "cancel") {
        if (!reason || requiredPart(child, parts)) return { error: "Cancellation needs a reason and an optional task without dependants." };
        child.cancellation = { by: t.id, reason, at: now() };
        delete t.autoFinish;
        cancel(child.id);
      } else if (a.action === "pause") {
        if (!["queued", "running"].includes(child.status) || child.hold) return { error: "Task cannot be paused now." };
        pause(child.id);
        if (child.status !== "paused") return { error: "Pause failed." };
        child.leadPaused = true;
      } else if (a.action === "resume") {
        if (!child.leadPaused || child.status !== "paused" || child.hold) return { error: "Only a pause by this lead may be resumed." };
        const result = resume(child.id);
        if ("error" in result) return result;
      } else return { error: "Unknown action." };
      log(t, "child:" + a.action, [child.id, reason].filter(Boolean).join(" · "));
      return { text: JSON.stringify({ id: child.id, status: child.status }) };
    }

    if (name === "task_delegate") {
      if (t.role !== "lead") return { error: "Only the lead can delegate." };
      if (t.policy.delegation === "off") return { error: "Delegation is off for this task. Do it yourself." };
      if (t.status !== "running") return { error: `Cannot delegate now (task is ${t.status}).` };
      const parsed = parseDelegation(a.tasks, workChildren(t), openParts(t));
      if ("error" in parsed) {
        if (/^At most/.test(parsed.error)) log(t, "limit:parts", String(MAX_CHILDREN));
        return parsed;
      }
      // A service that costs money per call is the user's to choose, not an AI's.
      const open = delegationProfiles(t);
      const bad = parsed.items.find((i) => i.profileId && !open.some((p) => p.id === i.profileId));
      if (bad) return { error: `Unknown profile "${bad.profileId}". Use one of: ${open.map((p) => p.id).join(", ")}` };
      const other = parsed.items.find((i) => !i.profileId && i.agent && !open.some((p) => p.agent === i.agent));
      if (other) return { error: `The user has not allowed "${other.agent}" for work that Drift hands out. Leave the agent out, or use one of: ${[...new Set(open.map((p) => p.agent))].join(", ")}` };
      if (parsed.items.some((i) => i.role === "review") && t.policy.qa !== "off" && !sentBack.has(`review:${t.id}:${saidAt(t)}`) && (await hasChanged(t))) {
        if (taskByToken(token) !== t || t.status !== "running") return { error: "The user stopped this task meanwhile. End your turn." };
        sendBack(`review:${t.id}:${saidAt(t)}`);
        return { error: "Nothing was created. This task has changed files, and Drift has the whole result reviewed independently after your task_report; a review now would be paid for twice. Finish and report. Only if the user named who shall review, or it is about something else than your own changes, send the same call once more." };
      }
      // Resolve the entire batch before creating any task. Settings may have changed during hasChanged.
      const available = delegationProfiles(t);
      const batch = parsed.items.map(it => ({ it, pick: pickProfile(it.role, {
        kind: t.kind ?? "dev", text: `${it.title}\n${it.goal}`, files: it.scope,
        author: it.role === "review" ? profileOf(t) : undefined,
      }, projectOf(t), { profileId: it.profileId, agent: it.agent, own: profileOf(t), dirs: scopesOf(rootOf(t)) }) }));
      if (batch.some(({ it, pick }) => pick.none || !available.some(p => p.id === pick.profile.id) ||
        (it.profileId && it.profileId !== pick.profile.id) || (!it.profileId && it.agent && it.agent !== pick.profile.agent))) {
        return { error: "No eligible profile for this delegation. Nothing was created. Check the project and signed-in accounts." };
      }
      const ids = new Map<string, string>();
      let n = workChildren(t).length;
      for (const it of parsed.items) ids.set(it.key, `${t.id}.${++n}`);
      for (const { it, pick } of batch) {
        const child = newTask(
          {
            id: ids.get(it.key)!,
            rootId: t.id,
            parentId: t.id,
            role: it.role,
            title: it.title,
            goal: it.goal,
            doneCriteria: it.doneCriteria,
            scope: it.scope,
            materials: it.materials,
            workspace: it.workspace,
            dependsOn: it.dependsOn.map((d) => ids.get(d) ?? d),
            required: it.required,
            cwd: t.projectDir,
            policy: t.policy,
          },
          pick.profile
        );
        logPick(child, pick);
      }
      if (a.finish === true) t.autoFinish = true;
      else delete t.autoFinish;
      log(t, "delegated", [...ids.values()].join(", "));
      void tick();
      const made = parsed.items.map((it) => `${ids.get(it.key)} ${it.title}`).join("; ");
      // Work was handed out in a conversation: from now on it is one that Drift keeps together.
      const grown = t.mode === "chat";
      if (grown) {
        applyMode(t, "team");
        delete t.tellMode;
        log(t, "mode", "ai|team");
      }
      return { text: `Created: ${made}. End your turn now; ${t.autoFinish ? "Drift closes the task from their reports, and wakes you only if something fails." : "Drift wakes you once with all results."}${grown ? " This conversation is now a Drift task: put the results together, then finish with task_report." : ""}` };
    }

    if (name === "task_report") {
      if (isQaRole(t.role)) return { error: "Reviewers finish with qa_report." };
      if (t.status === "checking") return { text: "Already recorded; Drift is checking it. End your turn." };
      if (t.status !== "running" && t.status !== "waiting") return { error: `Cannot report now (task is ${t.status}).` };
      const r = parseReport(a, now());
      if ("error" in r) return r;
      const lang = missedLanguage(rootOf(t).goal, r.summary);
      if (lang && sendBack(`${t.id}:${t.sessions.length}`)) return { error: `Not recorded: the user reads this. Send the same report again in ${lang}.` };
      const more = (): boolean => t.outbox.some((m) => !m.sentAt && (m.from === "user" || m.kind === "result"));
      const later = { error: "Not recorded: there is a new message for you. End your turn now; you get it next. Report when that is done too." };
      if (waiting || more()) return later;
      const heardSoFar = asks.get(t.id);
      const lost = await fetchBack(t);
      if (taskByToken(token) !== t || !["running", "waiting"].includes(get(t.id)?.status ?? "")) return { error: "Not recorded: the user stopped this task meanwhile. End your turn." };
      if (asks.get(t.id) !== heardSoFar || more()) return later;
      if (lost) return { error: `Not recorded: your files could not be copied back to the user's computer (${lost.slice(0, 300)}). Try once more; if it fails again, end your turn.` };
      const next = a.after_review;
      if (next !== undefined && (typeof next !== "string" || tooLong(next) || t.role !== "lead" || t.mode === "chat" || r.outcome !== "done"))
        return { error: "Invalid after_review. Use only for remaining lead work after a successful review." };
      return acceptReport(t, r, cleanText(next, MAX_ASK));
    }

    if (name === "qa_report") {
      if (!isQaRole(t.role)) return { error: "Only a reviewer can call qa_report." };
      const root = rootOf(t);
      const round = root.qa.at(-1);
      const kind = qaKindOf(t.role);
      if (!round || round.verdict || !round.kinds.includes(kind) || root.status !== "checking") {
        return { error: "This review round is closed. End your turn." };
      }
      // Said once more about the version before: this one it has not even been told of.
      if (waiting || hasPending(t)) return { error: "Not recorded: the files have changed since. End your turn now; your next message says what to look at." };
      const r = parseQaReport(a, now());
      if ("error" in r) return r;
      const lang = missedLanguage(root.goal, r.summary);
      const unseen = kind === "ui" && (r.verdict === "pass" || r.verdict === "fail") && !evidenceOf(t).length;
      const onlyLow = r.verdict === "fail" && r.defects.length > 0 && r.defects.every((d) => d.severity === "low");
      if ((lang || unseen || onlyLow) && sendBack(`${t.id}:${round.n}`)) {
        return {
          error: `Not recorded. ${[
            unseen && "You have not looked at the screen: no screenshot was taken in this round. Open it, use it and take one, then report what you saw. If it cannot be opened, report unverified with the reason.",
            onlyLow && "Low defects alone are a pass with remarks: keep them listed and report pass, or raise the severity of the one that matters.",
            lang && `Write the report in ${lang}: the user reads it.`,
          ].filter(Boolean).join(" ")}`,
        };
      }
      if (unseen && r.verdict === "pass") {
        r.verdict = "unverified";
        r.adjusted = "no_screen";
      }
      r.evidence = [...new Set([...r.evidence, ...evidenceOf(t)])];
      linkCases(root, r, a.cases);
      round.results[kind] = r;
      move(t, "done");
      log(root, `qa:${kind}:${r.verdict}`, r.summary);
      void finishRound(root);
      return {
        text:
          r.adjusted === "no_executed_case"
            ? "Recorded as unverified: no executed case was reported. End your turn."
            : "Recorded. End your turn.",
      };
    }

    if (name === "task_ask" || name === "task_message") {
      const text = cleanText(a.text, 4000);
      if (!text) return { error: "text is required" };
      const to = cleanText(a.to, 60) || "lead";
      const ask = name === "task_ask";
      if (to === "user") {
        if (!ask) return { error: 'Use task_ask for the user, or put it in your report.' };
        const q = userQuestion(t, a, text);
        if ("error" in q) return q;
        if (t.policy.decisions === "auto" && q.recommend !== undefined && !needsConsent(q)) {
          const pick = q.options![q.recommend]!.label;
          t.questions.push({ ...q, answer: pick, answeredAt: now(), by: "ai" });
          log(t, "decided", `ai|question|${pick}`);
          return { text: `Taken: ${pick}. It is noted for the user, who lets you settle such choices. Go on.` };
        }
        t.questions.push(q);
        move(t, "waiting", text, "question");
        return { text: "The user was asked. End your turn; the answer arrives as a message." };
      }
      if (isQaRole(t.role)) return { error: 'Reviewers stay independent: ask only to:"user", or report it.' };
      const p = peer(t, to);
      if (!p || isQaRole(p.role)) {
        const names = family(t.rootId).filter((x) => x.id !== t.id && !isQaRole(x.role)).map((x) => `${x.id} ${x.title}`);
        return { error: `Unknown task "${to}". Here: ${names.join("; ") || "none"}` };
      }
      if (p.status === "cancelled") return { error: `${p.id} was cancelled.` };
      if (aiMessages(rootOf(t)) >= MAX_AI_MESSAGES) {
        // Said where the user looks, too: nothing else would tell them why work slows down.
        if (rootOf(t).events.at(-1)?.type !== "limit:messages") log(rootOf(t), "limit:messages", String(MAX_AI_MESSAGES));
        return { error: `Not sent: AIs of this task have sent each other ${MAX_AI_MESSAGES} messages since the user last spoke. Settle it yourself, or tell the user where it stands with task_ask (to:"user"); their answer, or any new instruction, opens the way again.` };
      }
      if (ask) t.questions.push({ id: deps.newId(), from: t.id, to: p.id, text, at: now() });
      // Any message back answers what the other side asked.
      for (const q of p.questions) {
        if (q.to === t.id && !q.answer) {
          q.answer = text;
          q.answeredAt = now();
        }
      }
      log(t, ask ? "asked" : "messaged", `${p.id}: ${text}`);
      const head = ask
        ? `[Drift] Question from ${t.id} "${t.title}":`
        : `[Drift] Message from ${t.id} "${t.title}":`;
      const foot = ask ? `\n\nReply with task_message to:"${t.id}".` : "";
      // The lead asking a finished subtask for more reopens it (its context is still there).
      const again = p.role === "review" && t.role === "lead" && (isFinished(p.status) || p.status === "blocked");
      const looks = again ? p.events.filter((e) => e.type === "reported" && e.at > saidAt(rootOf(t))).length : 0;
      if (isFinished(p.status) || p.status === "blocked") reopen(p);
      post(p, t.id, ask ? "question" : "answer", `${head}\n${text}${again ? `\n\n${REVIEW_AGAIN}` : ""}${foot}`);
      return { text: `${ask ? "Sent. End your turn; the reply arrives as a message." : "Sent."}${againText(p.id, looks)}` };
    }

    if (name === "project_checks") {
      if (t.role !== "lead") return { error: "Only the lead runs the project's checks." };
      if (t.mode === "chat") return { error: "This is a conversation: run them yourself if they are wanted." };
      let run = checking.get(t.id);
      if (!run) {
        run = checksOf(t).catch((err): LocalVerify => ({ status: "error", summary: err instanceof Error ? err.message : String(err) }));
        checking.set(t.id, run);
        void run.then(() => checking.delete(t.id));
      }
      // Some CLIs give up on a tool that is silent for long.
      const r = await Promise.race([run, new Promise<null>((done) => setTimer(`checks:${t.id}`, CHECKS_WAIT_MS, () => done(null)))]);
      if (!r) return { text: "Still running. Call project_checks again to wait for the result." };
      clearTimer(`checks:${t.id}`);
      if (r.status === "skipped") return { text: "Drift knows no checks for this project. Run what fits yourself." };
      return { text: `${r.status}: ${r.summary}${r.detail ? `\n${r.detail}` : ""}${r.status === "passed" ? "\nDrift takes this over as long as the files stay as they are." : ""}` };
    }

    if (name === "memory_save") {
      if (isQaRole(t.role)) return { error: "Reviewers do not write project notes." };
      const text = cleanText(a.text, 500);
      if (!text) return { error: "text is required" };
      if (!settingsFor(deps.settings(), projectOf(rootOf(t))).memory || !deps.remember) return { text: "Project notes are turned off. Go on." };
      const r = deps.remember(projectOf(rootOf(t)), a.kind, text, t.rootId);
      if ("error" in r) return r;
      log(t, "remembered", text);
      return { text: "Noted for later tasks." };
    }

    if (name === "task_propose") {
      const title = cleanText(a.title, 120);
      if (!title) return { error: "title is required" };
      const root = rootOf(t);
      const goal = cleanText(a.goal, MAX_ASK);
      const asked = a.start === true;
      if (asked && t.id !== root.id) return { error: "Only the lead passes on the user's wish for a separate task. Leave start out to suggest it." };
      if (asked && !goal) return { error: "goal is required with start: the new task's AI sees nothing of this conversation." };
      const shown = "The user sees a card with a Start button in this conversation. Only their click starts the task, so do not say that it has started, do not start it another way and do not do the work here.";
      // Called twice, or suggested before: one card, not two.
      const same = root.proposals.find((p) => !p.taken && normGoal(p.title) === normGoal(title));
      if (same) {
        if (!asked) return { text: "Already noted for the user. Do not work on it." };
        if (same.laterAt !== undefined && same.laterAt >= (root.askedAt ?? 0)) return { text: "The user has put this off. It stays among the suggestions, where they can start it. Do not ask again unless they do." };
        if (!same.asked || same.goal !== goal) {
          // Another text is another question: a yes to what stood there before must not count for it.
          Object.assign(same, { id: deps.newId(), asked: true, goal, at: now() });
          delete same.laterAt;
          log(root, "proposal", title);
          deps.notify(root, "needsUser");
        }
        return { text: shown };
      }
      if (root.proposals.filter((p) => !p.taken && (!asked || p.asked)).length >= 10) return { error: "Enough proposals for this task." };
      root.proposals.push({ id: deps.newId(), title, reason: cleanText(a.reason, 600), at: now(), ...(goal ? { goal } : {}), ...(asked ? { asked } : {}) });
      log(root, "proposal", title);
      if (asked) deps.notify(root, "needsUser");
      return { text: asked ? shown : "Noted for the user. Do not work on it." };
    }
    return { error: `Unknown tool ${name}` };
  }

  /** What became of a task that was started from this one, or that this one was started from. No others: they are not this AI's business. */
  function relatedTask(root: Task, id: unknown): { text: string } | { error: string } {
    const near = root.relatedIds.flatMap((x) => get(x) ?? []).filter((x) => x.id === x.rootId);
    const waits = root.proposals.filter((p) => (p.asked || p.laterAt !== undefined) && !p.taken).map((p) => ({ title: p.title, status: p.asked ? "waiting for the user to press Start" : "put off by the user" }));
    const brief = (x: Task) => ({ id: x.id, title: x.title, status: x.status, ...(x.waitingFor ? { waiting_for: x.waitingFor } : {}) });
    if (id === "related") return { text: JSON.stringify([...near.map(brief), ...waits]) };
    const one = near.find((x) => x.id === id);
    if (!one) return { error: `Only tasks related to this one can be read. Here: ${near.map((x) => `${x.id} ${x.title}`).join("; ") || "none"}` };
    return { text: JSON.stringify({ ...brief(one), result: one.report ?? (one.mode === "chat" ? "A conversation: its answer stands in that task, there is no report." : "No result yet.") }) };
  }

  function userQuestion(t: Task, a: Record<string, unknown>, text: string): TaskQuestion | { error: string } {
    const options = (Array.isArray(a.options) ? a.options : []).slice(0, 6).flatMap((o) => {
      const x = (o && typeof o === "object" ? o : { label: o }) as Record<string, unknown>;
      const label = cleanText(x.label, 160);
      const detail = cleanText(x.detail, 500);
      return label ? [{ label, ...(detail ? { detail } : {}) }] : [];
    });
    const want = cleanText(a.recommend, 160);
    const recommend = want ? options.findIndex((o) => o.label === want) : -1;
    if (want && recommend < 0) return { error: `recommend must be the label of one of the options: ${options.map((o) => o.label).join(" | ") || "(none given)"}` };
    const part = (key: string, max: number): string => cleanText(a[key], max);
    const lang = missedLanguage(rootOf(t).goal, [text, ...options.map((o) => o.label)].join(" "));
    if (lang && sendBack(`ask:${t.id}`)) return { error: `Not asked: the user reads this. Ask again in ${lang}.` };
    return {
      id: deps.newId(),
      from: t.id,
      to: "user",
      text,
      at: now(),
      ...(options.length ? { options } : {}),
      ...(recommend >= 0 ? { recommend } : {}),
      ...(part("why", 800) ? { why: part("why", 800) } : {}),
      ...(part("background", 1500) ? { background: part("background", 1500) } : {}),
      ...(part("impact", 800) ? { impact: part("impact", 800) } : {}),
      ...(a.consent === true ? { consent: true } : {}),
    };
  }

  // ── permission prompts ────────────────────────────────────────────────

  /**
   * A CLI shows a permission prompt and lets Drift answer it too (Claude's
   * PermissionRequest hook). The terminal keeps its own prompt; whoever answers
   * first wins. Null = no answer from here.
   */
  function gitResult(cardId: string, action: string, ok: boolean) {
    const task = get(byCard.get(cardId) ?? "");
    if (task && cur(task)?.cardId === cardId && /^(commit|push|merge|request|protected)$/.test(action))
      log(task, ok ? "git:observed" : "git:blocked", action);
  }

  function checkGit(cardId: string, tool: string, input: unknown, succeeded = false): string | undefined {
    const task = get(byCard.get(cardId) ?? "");
    if (!task || cur(task)?.cardId !== cardId) return;
    const action = gitAction(tool, input);
    if (!action) return;
    // Also when the limit was raised: this process was started with the old one, and what it runs holds to that.
    const level = capGit(gitStanding(deps.settings(), rootOf(task), task).level, cur(task)!.git);
    if (gitDenied(level, action)) {
      if (!succeeded) log(task, "git:blocked", action);
      return gitMessage(level, action);
    }
    if (succeeded) log(task, "git:observed", action);
  }

  function askApproval(cardId: string, a: Pick<Approval, "tool" | "detail" | "note" | "risks" | "question">, call?: ToolCallRef): Promise<ApprovalAnswer | null> {
    const t = get(byCard.get(cardId) ?? "");
    if (!t || cur(t)?.cardId !== cardId) return Promise.resolve(null);
    const denied = checkGit(cardId, call?.tool ?? a.tool, call?.input ?? a.detail) || checkGit(cardId, a.tool, a.detail);
    if (denied) return Promise.resolve({ allow: false, message: denied });
    const kinds = grantable(t, a, call);
    if (isGranted(rootOf(t).grants, kinds)) {
      log(t, "approval:granted", `${a.tool}: ${a.detail}`);
      return Promise.resolve({ allow: true });
    }
    return new Promise((resolve) => {
      const id = deps.newId();
      approvals.set(id, { ...a, ...(kinds.length ? { grants: kinds } : {}), id, taskId: t.id, cardId, call, at: now(), resolve });
      signal(cardId, { type: "attention", text: "prompt" });
      // A question of the AI's own program: its words, not the call they came in.
      log(t, "approval:asked", a.question ? a.question.text : `${a.tool}: ${a.detail}`, id);
    });
  }

  /** What allowing this call for the whole task would cover. Nothing where it could do harm that is hard to undo, or reaches past the task's folder. */
  function grantable(t: Task, a: Pick<Approval, "tool" | "detail" | "risks" | "question">, call?: ToolCallRef): string[] {
    if (a.question || a.risks.length || !call) return [];
    const i = call.input;
    const file = i.file_path ?? i.notebook_path;
    if (typeof file === "string") {
      if (isQaRole(t.role)) return [];
      const full = path.resolve(t.cwd, file);
      const real = realAt(full);
      // Settings of the AI's own program say what it may do: those stay a question each time, also through a link.
      return real && within(realDir(t.cwd), joined("", real)) && ![full, real].some((p) => /(^|[\\/])(\.git|\.claude|\.codex|\.husky|\.env[^\\/]*|\.mcp\.json)([\\/]|$)/.test(p)) ? grantsFor(a.tool, full) : [];
    }
    if (typeof i.command !== "string") return [];
    // A link in the folder may lead out of it.
    const home = realDir(t.cwd);
    const leads = i.command.split(/[\s"'=;|&]+/).slice(0, 200).some((w) => {
      if (!w || w.startsWith("-") || w.length > 1000) return false;
      const full = path.resolve(t.cwd, w);
      const real = realAt(full);
      return !real || (real !== full && !within(home, joined("", real)));
    });
    return leads ? [] : grantsFor(a.tool, i.command, t.cwd);
  }

  /** One completed call can close only one prompt. Prefer its ID, then the
   * original input when either hook lacks an ID. Display text can collide. */
  function finishToolCall(cardId: string, call: ToolCallRef): void {
    const pending = [...approvals.values()].filter((a) => a.cardId === cardId && a.tool === call.tool);
    const byId = call.id && pending.find((a) => a.call?.id === call.id);
    const match = byId || pending.find((a) => a.call && (!call.id || !a.call.id) && isDeepStrictEqual(a.call.input, call.input));
    if (match) dropApprovals(cardId, (a) => a.id === match.id);
  }

  /** The prompt was answered in the terminal, or its session is gone. */
  function dropApprovals(cardId: string, match?: (a: Approval) => boolean): void {
    for (const [id, a] of approvals) {
      if (a.cardId !== cardId || (match && !match(a))) continue;
      approvals.delete(id);
      a.resolve(null);
      const t = get(a.taskId);
      if (t) touch(t);
    }
  }

  /**
   * End the turn a session is in. A prompt left open would swallow the next
   * message, or take it for an answer, so it is refused first.
   */
  function stopTurn(cardId: string): "wiped" | void {
    for (const [id, a] of approvals) {
      if (a.cardId !== cardId) continue;
      approvals.delete(id);
      a.resolve({ allow: false, stop: true });
    }
    return deps.interrupt(cardId);
  }

  function answerApproval(id: string, answer: ApprovalAnswer, by: string): Result {
    const a = approvals.get(id);
    const t = a && get(a.taskId);
    if (!a || !t) return { error: "gone" };
    approvals.delete(id);
    a.resolve(answer);
    // An answer to a question is told as any other answer, not as a permission.
    if (a.question) log(t, "decided", `${by}|question|${(answer.pick === undefined ? (answer.message ?? "") : (a.question.options[answer.pick]?.label ?? "")).slice(0, 200)}`, id);
    else log(t, answer.allow ? "approval:allow" : "approval:deny", `${by}|${a.tool}: ${a.detail}`, id);
    if (![...approvals.values()].some((x) => x.cardId === a.cardId)) signal(a.cardId, { type: "working" });
    return { ok: true };
  }

  // ── decision cards ────────────────────────────────────────────────────

  function decisions(): Decision[] {
    const settings = deps.settings();
    return decisionsOf({
      tasks: [...tasks.values()],
      approvals: [...approvals.values()].map(({ resolve: _r, cardId: _c, call: _call, ...a }) => a),
      handoverTo: (t) => {
        const best = pickSuccessor(settings, profileOf(t), accounts, now(), usableFor(t))?.id;
        return settings.profiles
          .filter((p) => p.id !== t.profileId && accountKey(p) !== accountKey(profileOf(t)) && usableFor(t)(p) && accountUse(accounts[accountKey(p)], now()).state !== "out")
          .slice(0, 4)
          .map((p) => ({ id: p.id, label: p.label, ...(p.id === best ? { recommended: true } : {}) }));
      },
    });
  }

  /**
   * The user's answer to a card, from any device. The card must still be open
   * and offer that option: a second answer, or one to an old card, does nothing.
   */
  function decide(id: string, input: DecisionInputs, by = "user"): Result | Result<{ id: string }> {
    const d = decisions().find((x) => x.id === id);
    if (!d) return { error: "gone" };
    const t = get(d.taskId)!;
    const text = cleanText(input.text, 4000);
    const option = input.option;
    if (option !== undefined && !d.options.some((o) => o.id === option)) return { error: "unknown_option" };
    if (option === undefined && !(text && d.freeText)) return { error: "empty" };
    const approval = id.startsWith(`${t.id}:approval:`) ? id.slice(`${t.id}:approval:`.length) : "";
    if (approval) {
      if (option?.startsWith("pick:")) return answerApproval(approval, { allow: true, pick: Number(option.slice(5)) }, by);
      if (d.kind === "question") return answerApproval(approval, { allow: true, message: text }, by);
      if (option === "always") {
        const root = rootOf(t);
        root.grants = [...new Set([...(root.grants ?? []), ...(approvals.get(approval)?.grants ?? [])])];
        log(root, "approval:always", `${by}|${(approvals.get(approval)?.grants ?? []).map((g) => g.replace(/^run:/, "")).join(", ")}`);
      }
      return answerApproval(approval, { allow: option === "allow" || option === "always", ...(text ? { message: text } : {}) }, by);
    }
    if (d.kind === "question") {
      const q = t.questions.find((k) => id === `${t.id}:question:${k.id}`)!;
      const label = option ? q.options![Number(option.slice(7))]!.label : "";
      return answerQuestion(t, q, [label, text].filter(Boolean).join("\n"), by);
    }
    if (option === "session") return { error: "terminal_only" };
    if (d.kind === "start") {
      const p = t.proposals.find((x) => id === `${t.id}:start:${x.id}`)!;
      if (option === "start-task") {
        const r = takeProposal(t.id, p.id);
        if ("ok" in r) log(t, "decided", `${by}|start|start-task`);
        return r;
      }
      // It stays among the suggestions, where it can still be started.
      p.asked = false;
      p.laterAt = now();
      log(t, "decided", `${by}|start|start-later`);
      return { ok: true };
    }
    log(t, "decided", `${by}|${d.kind}|${option ?? text.slice(0, 120)}`);
    if (option === undefined) return instruct(t.id, text);
    if (option.startsWith("handoff:")) return handoff(t.id, option.slice(8));
    switch (option) {
      case "origin-tell": return originSeen(t.id, true);
      case "origin-seen": return originSeen(t.id, false);
      case "cancel": return cancel(t.id);
      case "fix": return requestFix(t.id, text);
      case "recheck": return recheck(t.id);
      case "accept": return accept(t.id);
      case "wait": return waitForReset(t.id);
      case "resume": return resume(t.id);
      case "start": return startNow(t.id);
      case "retry": return retry(t.id);
      default: return { error: "unknown_option" };
    }
  }

  function answerQuestion(t: Task, q: TaskQuestion, answer: string, by: string): Result {
    q.answer = answer;
    q.answeredAt = now();
    q.by = by;
    log(t, "decided", `${by}|question|${answer.slice(0, 200)}`);
    heardUser(t);
    t.addenda.push({ at: now(), text: `${q.text.split("\n")[0]!.slice(0, 300)} → ${answer}` });
    const text = `Answer to "${q.text.split("\n")[0]!.slice(0, 200)}": ${answer}`;
    const more = t.questions.some((k) => k.to === "user" && !k.answer);
    const told = more ? "" : takeTold(t);
    if (more) {
      // The AI goes on once it has all the answers it asked for.
      t.outbox.push({ id: deps.newId(), from: "user", kind: "answer", text, at: now() });
      touch(t);
    } else post(t, "user", "answer", [text, told].filter(Boolean).join("\n\n"));
    return { ok: true };
  }

  /** The rules of a mode the user changed to, once, for a session that began with others. A new one gets them with its brief. */
  function takeTold(t: Task): string {
    const told = t.tellMode && t.sessions.some((x) => !x.dead) ? modeText(t, briefOf(t)) : "";
    delete t.tellMode;
    return told;
  }

  async function acceptReport(t: Task, r: TaskReport, afterReview = ""): Promise<{ text: string } | { error: string }> {
    delete t.autoFinish;
    if (t.role === "lead" && r.outcome === "done") {
      const parts = workChildren(t);
      const missing = parts.filter(c => requiredPart(c, parts) && (c.status !== "done" || c.report?.outcome !== "done"));
      if (missing.length) return { error: "Required tasks must succeed before completion: " + missing.map(c => c.id).join(", ") };
      const open = parts.filter((c) => !isSettled(c.status));
      if (open.length) {
        return { error: `Subtasks are still open: ${open.map((c) => c.id).join(", ")}. End your turn; their results will arrive.` };
      }
      if (afterReview && !t.followUps?.some(f => f.text === afterReview)) {
        if (t.followUps?.some(f => f.source === "plan") || t.activeFollowUp?.text === afterReview)
          return { error: "A continuation already exists. Do not submit the same phase again." };
        (t.followUps ??= []).unshift({ id: deps.newId(), at: now(), revision: 1, text: afterReview, source: "plan" });
        log(t, "follow:queued");
      }
    }
    shelve(t);
    t.report = r;
    for (const q of t.questions) if (!q.answer) q.answer = "-";
    log(t, "reported", r.summary);
    if (r.outcome !== "done") {
      move(t, r.outcome, r.summary);
      settled(t);
      return { text: "Recorded. End your turn." };
    }
    if (t.mode === "chat") {
      move(t, "done", "answered");
      settledRoot(t);
      return { text: "Recorded. End your turn." };
    }
    if (t.role === "lead") {
      void runGate(t);
      return { text: t.followUps?.length
        ? "Phase recorded. Work remains queued. End your turn; Drift resumes you after verification."
        : "Recorded. Drift now checks the change. End your turn; if QA finds defects you will get them." };
    }
    // The files a child really left behind matter more than its list, but only
    // the root can be measured: children share the folder.
    move(t, "done");
    settled(t);
    return { text: "Recorded. End your turn." };
  }

  const costSeen = new Map<string, number>();
  /** The CLI's own running cost; it starts from zero again when resumed. */
  function noteCost(cardId: string, usd: number): void {
    const t = get(byCard.get(cardId) ?? "");
    const s = t && cur(t);
    if (!t || !s || s.cardId !== cardId) return;
    const prev = costSeen.get(cardId) ?? 0;
    const step = usd >= prev ? usd - prev : usd;
    costSeen.set(cardId, usd);
    if (step <= 0) return;
    s.costUsd = (s.costUsd ?? 0) + step;
    touch(t);
  }

  /** What a whole conversation cost so far, as its agent says. */
  function setCost(cardId: string, usd: number): void {
    const t = get(byCard.get(cardId) ?? "");
    const s = t && cur(t);
    if (!t || !s || s.cardId !== cardId || !(usd > (s.costUsd ?? 0))) return;
    s.costUsd = usd;
    touch(t);
  }

  function addEvidence(token: string, file: string): void {
    const t = taskByToken(token);
    if (!t) return;
    const list = evidence.get(t.id) ?? [];
    if (!evidence.has(t.id)) evidence.set(t.id, list);
    list.push(file);
  }

  // ── user actions ──────────────────────────────────────────────────────

  function create(input: CreateInput): Result<{ id: string }> {
    const max = input.origin ? MAX_TEAM_ASK : MAX_ASK;
    const goal = cleanText(input.goal, max);
    if (!goal) return { error: "empty_goal" };
    if (tooLong(input.goal, max)) return { error: "too_long" };
    const same = input.origin && openOf(input.origin);
    if (same) return { error: `linked:${same.id}` };
    const settings = settingsFor(deps.settings(), input.project ?? input.cwd);
    const mode = modeOf(input.mode);
    const policy = normalizePolicy(input.policy, modePolicy(mode, settings.policy));
    policy.git = capGit(settings.policy.git, policy.git);
    const dirs = [input.cwd, input.main || input.cwd];
    for (const dir of dirs) policy.git = capGit(settingsFor(deps.settings(), projectKey(deps.settings().projects, dir)).policy.git, policy.git);
    const files = input.attachments ?? [];
    const kind =
      WORK_KINDS.find((k) => k === input.kind) ??
      detectKind(goal, { code: deps.isCode?.(input.cwd) ?? true, attachments: files.map((f) => f.name) });
    const pick = pickProfile("lead", { kind, text: goal, attachments: files.map((f) => f.name) }, input.project ?? input.cwd, { profileId: input.profileId, dirs });
    if (pick.none) return { error: "no_auto_profile" };
    const model = pick.profile.id === input.profileId && onAccount(pick.profile) ? cleanText(input.model, 80) : "";
    const t = newTask(
      {
        ...(/^[\w.:\-\[\]/@]+$/.test(model) ? { model } : {}),
        id: `T${++seq}`,
        kind,
        ...(mode ? { mode } : {}),
        ...(files.length ? { attachments: files } : {}),
        uid: deps.newId(),
        ...(input.requestId ? { requestId: input.requestId } : {}),
        role: "lead",
        title: cleanText(input.title, 80) || titleFromGoal(goal),
        goal,
        doneCriteria: input.doneCriteria ?? [],
        cwd: input.cwd,
        ...(input.project && input.project !== input.cwd ? { project: input.project, ...(input.projectSet ? { projectSet: true as const } : {}) } : {}),
        ...(input.main !== undefined ? { main: input.main } : {}),
        policy,
        ...(input.policy && Object.keys(input.policy).length ? { own: input.policy } : {}),
        relatedIds: (input.relatedIds ?? []).filter((id) => tasks.has(id)),
        ...(input.worktree ? { workspace: "worktree" as const } : {}),
        ...(input.origin ? { origin: { ...input.origin, takenAt: now() } } : {}),
      },
      pick.profile
    );
    logPick(t, pick);
    if (input.hold && move(t, "paused", "imported")) t.events.push({ at: now(), type: "paused:from", text: "queued" });
    void tick();
    return { ok: true, id: t.id };
  }

  /** The task that already stands for this issue. A second one would do the same work again. */
  const openOf = (o: TaskOrigin): Task | undefined =>
    o.ext && [...tasks.values()].find((t) => t.id === t.rootId && t.origin?.ext?.uid === o.ext!.uid && t.status !== "cancelled" && !t.archived);

  /** Joins a task that is there already to an issue, or takes it off again. The work itself stays as it is. */
  function setOrigin(id: string, origin: TaskOrigin | null): Result {
    const t = get(id);
    if (!t || t.id !== t.rootId) return { error: "not_found" };
    if (!origin) {
      if (t.origin?.kind !== "ext") return { error: "not_found" };
      delete t.origin;
      log(t, "origin:unlinked", "");
      return { ok: true };
    }
    if (t.origin) return { error: "has_origin" };
    const same = openOf(origin);
    if (same) return { error: `linked:${same.id}` };
    t.origin = { ...origin, takenAt: now() };
    log(t, "origin:linked", origin.title);
    return { ok: true };
  }

  /** In whose name the issue of a task is read and written, where nothing said so before. */
  function setOriginAccount(id: string, who: { connectionId: string; account: string }): Result {
    const t = get(id);
    if (!t?.origin?.ext || t.id !== t.rootId) return { error: "not_found" };
    t.origin = { ...t.origin, ext: { ...t.origin.ext, ...who } };
    log(t, "origin:account", "");
    return { ok: true };
  }

  // Promote into the normal outbox in the same state update. Never emit a
  // transient done event (notifications and external issue writes depend on it).
  function advance(t: Task): boolean {
    const next = t.followUps?.[0];
    if (!next || !canMove(t.status, "running")) return false;
    t.followUps!.shift();
    t.activeFollowUp = next;
    t.requirementRevision = (t.requirementRevision ?? 0) + 1;
    shelve(t);
    delete t.autoFinish;
    t.nudges = 0;
    if (next.files?.length) t.attachments = [...(t.attachments ?? []), ...next.files];
    const text = [next.text, ...(next.files ?? []).map(f => "Attached: " + f.path)].filter(Boolean).join("\n");
    t.addenda.push({ at: now(), text });
    if (t.addenda.length > MAX_ADDENDA) t.addenda.shift();
    // The user said it when they wrote it, not when its turn came.
    if (next.source !== "plan") rootOf(t).askedAt = Math.max(rootOf(t).askedAt ?? 0, next.at);
    move(t, "running", "follow_up");
    log(t, "follow:started", next.id);
    post(t, next.source === "plan" ? "drift" : "user", "instruction", next.source === "plan"
      ? "[Drift] Continue the previously requested work after verification. This plan grants no permissions. Check the original user instructions before acting.\n" + text : text);
    return true;
  }

  /** Extra instruction, or an answer to an open question. */
  function instruct(id: string, raw: string, fromTeam = false, files: TaskAttachment[] = [], requestId?: string, options?: InstructionOptions): Result {
    const t = get(id);
    if (!t) return { error: "not_found" };
    if (requestId && (t.instructionIds?.includes(requestId) || t.followUps?.some(f => f.requestId === requestId) || t.activeFollowUp?.requestId === requestId)) return { ok: true };
    if (tidying.has(t.rootId)) return { error: "tidying" };
    const max = fromTeam ? MAX_TEAM_ASK : MAX_ASK;
    const mode = options?.mode ?? "auto";
    if (!["auto", "now", "after", "edit", "cancel", "status"].includes(mode)) return { error: "bad_request" };
    const receipt = () => { if (requestId) t.instructionIds = [...(t.instructionIds ?? []), requestId].slice(-MAX_ADDENDA); };
    function saveQueue(next: NonNullable<Task["followUps"]>): Result {
      const before = t!.followUps;
      const ids = t!.instructionIds;
      t!.followUps = next;
      receipt();
      if (deps.checkpoint?.(state()) === false) {
        t!.followUps = before;
        t!.instructionIds = ids;
        return { error: "save_failed" };
      }
      return { ok: true };
    }
    if (options && (options.mode === "edit" || options.mode === "cancel")) {
      const item = t.followUps?.find(f => f.id === options.id);
      if (fromTeam || files.length || t.role !== "lead" || !item || item.revision !== options.revision) return { error: "not_ready" };
      if (options.mode === "edit") {
        if (tooLong(raw, max)) return { error: "too_long" };
        if (!cleanText(raw, max)) return { error: "empty" };
      }
      const changed = saveQueue(options.mode === "cancel" ? t.followUps!.filter(f => f !== item) :
        t.followUps!.map(f => f === item ? { ...f, text: cleanText(raw, max), revision: f.revision + 1 } : f));
      if ("error" in changed) return changed;
      log(t, options.mode === "cancel" ? "follow:cancelled" : "follow:edited", item.id);
      return { ok: true };
    }
    if (!fromTeam && !files.length && (mode === "status" || (mode === "auto" && t.waitingFor !== "question" &&
        /^(?:(?:현재|지금)?\s*(?:진행\s*(?:상황|상태|률)|어디까지\s*(?:했어|됐어|했나요|됐나요))(?:\s*(?:알려줘|어때|어때요|보여줘))?|status|progress(?: update)?|how(?:'s| is) it going)\s*[?？.]*$/i.test(raw.trim())))) {
      receipt();
      log(t, "progress:status", t.status);
      return { ok: true };
    }
    // Said, not cut: the end of an instruction is as good as its beginning.
    if (tooLong(raw, max)) return { error: "too_long" };
    const text = [cleanText(raw, max), ...(files.length ? [`Attached:\n${files.map((f) => `- ${f.path}`).join("\n")}`] : [])].filter(Boolean).join("\n\n");
    if (!text) return { error: "empty" };
    if (!fromTeam && (mode === "after" || (mode === "auto" && t.role === "lead" && t.status === "checking")) && !isFinished(t.status)) {
      if (t.role !== "lead" || t.archived || (t.followUps?.length ?? 0) >= 100) return { error: "not_ready" };
      const changed = saveQueue([...(t.followUps ?? []), { id: deps.newId(), at: now(), source: "user", text: cleanText(raw, max), revision: 1, requestId,
        ...(files.length ? { files } : {}) }]);
      if ("error" in changed) return changed;
      log(t, "follow:queued");
      return { ok: true };
    }
    if (mode === "now" && t.role === "lead") t.requirementRevision = (t.requirementRevision ?? 0) + 1;
    if (files.length) {
      const root = rootOf(t);
      root.attachments = [...(root.attachments ?? []), ...files];
    }
    for (const q of t.questions) {
      if (q.to === "user" && !q.answer) {
        q.answer = text;
        q.answeredAt = now();
        q.by = "user";
      }
    }
    log(t, fromTeam ? "origin:told" : "user", fromTeam ? "" : text);
    asks.set(t.id, (asks.get(t.id) ?? 0) + 1);
    t.addenda.push({ at: now(), text });
    if (t.addenda.length > MAX_ADDENDA) t.addenda.shift();
    heardUser(t);
    // New work, not the review they had asked for. Said while a fix is under way it is part of that fix.
    if (t.status === "checking" || isFinished(t.status)) delete t.userRound;
    const told = takeTold(t);
    delete t.autoFinish;
    // The last result does not answer this: no review of it, and no yes to it, may end the task.
    shelve(t);
    if (t.status === "waiting" && t.waitingFor === "decision") move(t, "running");
    if (unsure(t) && isSettled(t.status)) askFirst(t);
    if (t.status === "cancelled") move(t, "running");
    if (t.status === "checking" && t.role === "lead") {
      // The result is changing under the reviewers: stop paying for this round.
      stopReview(t);
      move(t, "running");
    }
    if (t.status === "paused" && !unsure(t)) move(t, "running");
    if (isFinished(t.status) || t.status === "blocked") reopen(t);
    const words = fromTeam ? `${rootOf(t).origin?.kind === "ext" ? "The issue this work came from has changed" : "The team changed the request"}. It now reads:\n\n${text}` : text;
    // Persist the receipt together with the queued message in post().
    receipt();
    post(t, "user", "instruction", told ? `${words}\n\n---\n\n${told}` : words);
    return { ok: true };
  }

  /** The report no longer answers what was asked. What it had checked, and had not, can still be read. */
  function shelve(t: Task): void {
    if (t.report) t.earlier = [...(t.earlier ?? []), t.report].slice(-5);
    t.report = undefined;
  }

  function reopen(t: Task): void {
    if (t.status === "blocked" || isFinished(t.status)) {
      shelve(t);
      move(t, "running");
      t.nudges = 0;
    }
  }

  function stopReview(root: Task): void {
    invalidateChecks(root.id);
    for (const q of family(root.id).filter((x) => isQaRole(x.role) && !isSettled(x.status))) {
      putAway(q);
      move(q, "cancelled");
    }
    dropEarly(root);
    const round = root.qa.at(-1);
    if (round && !round.verdict) {
      round.verdict = "unverified";
      round.stopped = true;
      round.finishedAt = now();
    }
  }

  /** Ends the process of a reviewer whose round is over: what it still says is about files that have changed. */
  function putAway(q: Task): void {
    const s = cur(q);
    revoke(q);
    openings.delete(q.id);
    clearTimer(`start:${q.id}`);
    clearTimer(`turn:${q.id}`);
    markResting(q);
    if (!s) return;
    if (launches.delete(s.cardId)) withdrawn.add(s.cardId);
    dropApprovals(s.cardId);
    if (!live(q)) return;
    q.session = "closed";
    deps.close(s.cardId);
  }

  function pause(id: string, why = "user"): Result {
    const t = get(id);
    if (!t) return { error: "not_found" };
    const targets = t.role === "lead" ? family(t.id) : [t];
    const round = t.role === "lead" ? t.qa.at(-1) : undefined;
    if (round && !round.verdict) {
      round.verdict = "unverified";
      round.stopped = true;
      round.finishedAt = now();
    }
    for (const x of targets) {
      if (isSettled(x.status) || x.status === "paused") continue;
      if (x.id !== t.id && x.status === "queued") continue; // held by the paused root
      const s = cur(x);
      const first = unread.has(x.id);
      // Also when it only looks idle: a message may be about to be entered.
      const busy = first || ["working", "starting", "attention"].includes(x.session) || onWay(x).length > 0;
      const wiped = s && busy && stopTurn(s.cardId) === "wiped";
      late.delete(x.id);
      if ((first || x.session === "starting") && !wiped) late.set(x.id, now() + (first ? START_TIMEOUT_MS : STOP_MS));
      markResting(x);
      asks.set(x.id, (asks.get(x.id) ?? 0) + 1);
      // Its turn never began: it is said again, unless its session still holds it and says it when it goes on.
      if (busy && !openings.has(x.id)) putBack(x, onWay(x));
      if (live(x)) x.session = "idle";
      clearTimer(`start:${x.id}`);
      clearTimer(`turn:${x.id}`);
      begun.delete(x.id);
      // The window has not taken it yet: nobody was given the prompt.
      if (s && launches.delete(s.cardId)) {
        withdrawn.add(s.cardId);
        putBack(x);
        late.delete(x.id);
        begunTurn(x);
        x.session = "closed";
      }
      stoppedAt.set(x.id, now());
      const was = x.status;
      if (move(x, "paused", why)) x.events.push({ at: now(), type: "paused:from", text: was });
    }
    if (t.role === "lead") invalidateChecks(t.id);
    return { ok: true };
  }

  const pausedFrom = (t: Task): string =>
    [...t.events].reverse().find((e) => e.type === "paused:from")?.text ?? "running";

  function resume(id: string): Result {
    const t = get(id);
    if (!t) return { error: "not_found" };
    if (unsure(t)) return { error: "delivery_unsure" };
    if (t.hold) {
      void continueHeld(t);
      return { ok: true };
    }
    if (t.status !== "paused") return { error: "not_paused" };
    const targets = t.role === "lead" ? [t, ...family(t.id).filter((x) => x.id !== t.id && (x.status === "paused" || x.hold))] : [t];
    if (targets.some(unsure)) return { error: "delivery_unsure" };
    for (const x of targets) {
      if (x.hold && !isQaRole(x.role)) {
        // Still out of quota, or its reset passed while the task was stopped.
        armHold(x);
        continue;
      }
      const from = pausedFrom(x);
      if (from === "checking" && x.report) {
        void runGate(x);
        continue;
      }
      if (isQaRole(x.role)) {
        // The gate decides which reviewers run again.
        putAway(x);
        clearTimer(`hold:${x.id}`);
        delete x.hold;
        delete x.waitingFor;
        x.status = "cancelled";
        log(x, "status:cancelled");
        continue;
      }
      if (from === "queued" || !x.sessions.length) {
        move(x, "queued");
        continue;
      }
      if (from === "delegated" && workChildren(x).some((c) => !isSettled(c.status))) {
        move(x, "delegated");
        continue;
      }
      move(x, "running");
      if (!hasPending(x)) {
        post(x, "drift", "note", "[Drift] The user resumed this task. Check where you left off and continue.");
      } else void deliver(x);
    }
    void tick();
    return { ok: true };
  }

  function cancel(id: string): Result {
    const t = get(id);
    if (!t) return { error: "not_found" };
    const targets = t.role === "lead" ? family(t.id) : [t];
    for (const x of targets) {
      if (isFinished(x.status)) continue;
      // Servers and shells it started end with it. The conversation can still be reopened.
      const s = cur(x);
      markResting(x);
      begun.delete(x.id);
      switching.delete(x.id);
      openings.delete(x.id);
      opened.delete(x.id);
      revoke(x);
      if (s) {
        dropApprovals(s.cardId);
        if (launches.delete(s.cardId)) withdrawn.add(s.cardId);
      }
      if (s && live(x)) {
        x.session = "closed";
        deps.close(s.cardId);
        void fetchBack(x);
      }
      clearTimer(`start:${x.id}`);
      clearTimer(`turn:${x.id}`);
      // What the user said and nobody has heard is still for whoever goes on with it.
      putBack(x);
      for (const m of x.outbox) if (!m.sentAt && m.from !== "user") m.sentAt = now();
      if (isQaRole(x.role) && x.id === t.id) {
        reviewerFailed(x, "cancelled");
        continue;
      }
      move(x, "cancelled", x.cancellation ? "lead: " + x.cancellation.reason : "user");
    }
    if (t.role === "lead") invalidateChecks(t.id);
    settled(t);
    return { ok: true };
  }

  /**
   * Get a queued task going, by what it really waits for: `start` shares the folder with
   * the task that is busy there, `worktree` gives it a folder of its own, `over` goes above
   * the number of parallel AIs once, `first` puts it at the front of the queue.
   */
  function startNow(id: string, how: StartHow = "start"): Result {
    const t = get(id);
    if (!t || t.status !== "queued") return { error: "not_queued" };
    if (!startsOf(t).includes(how)) return { error: "other_reason" };
    if (how === "start") t.force = true;
    else if (how === "over") t.overSlots = true;
    else if (how === "first") t.first = now();
    else t.workspace = "worktree";
    // Going past a shortage is not going past the number of AIs.
    if (how === "over" && isShort(t.statusReason)) log(t, "start:short", t.statusReason!);
    else log(t, `start:${how}`, (t.heldBy ?? []).join(", "));
    void tick();
    return { ok: true };
  }

  /** Try again after a failure, keeping the conversation when there is one. */
  function retry(id: string): Result {
    const t = get(id);
    if (!t) return { error: "not_found" };
    if (tidying.has(t.rootId)) return { error: "tidying" };
    if (isQaRole(t.role)) return recheck(t.rootId);
    if (!["failed", "blocked", "cancelled"].includes(t.status)) return { error: "not_failed" };
    const parent = t.parentId ? get(t.parentId) : undefined;
    if (parent && isFinished(parent.status)) return { error: "parent_finished" };
    delete t.cancellation;
    // It was told that the copy over there is gone, and wants to go on from what is here.
    if (t.status === "failed") giveUp(t, t.statusReason ?? "");
    shelve(t);
    t.nudges = 0;
    log(t, "retry");
    heardUser(t);
    nameSessions(t);
    if (unsure(t)) askFirst(t);
    else if (t.sessions.some((s) => s.sessionId && !s.dead)) {
      move(t, "running");
      post(t, "drift", "note", "[Drift] The user asked you to try this task again. Look at why it stopped, then finish it and report.");
    } else {
      for (const s of t.sessions) if (!s.sessionId) keepPlace(t, s);
      t.sessions = t.sessions.filter((s) => s.sessionId);
      move(t, "queued");
      void tick();
    }
    reviveDependents(t);
    return { ok: true };
  }

  function recheck(id: string): Result {
    const root = get(id);
    if (!root || root.role !== "lead") return { error: "not_found" };
    if (!root.report) return { error: "no_report" };
    if (tidying.has(id)) return { error: "tidying" };
    // Waiting for an answer or a permission, it is at work on something else than what it reported.
    if (root.status !== "done" && !(root.status === "waiting" && root.waitingFor === "decision")) return { error: "busy" };
    for (const k of QA_KINDS) {
      const q = qaTask(root, k);
      // A reviewer that broke down starts over; one that finished keeps its context.
      if (q && q.status === "failed") for (const s of q.sessions) s.dead = true;
    }
    if (root.policy.qa === "off") root.policy = { ...root.policy, qa: "always" };
    if (root.qa.at(-1)?.verdict === "skipped") root.policy = { ...root.policy, qa: "always" };
    root.userRound = true;
    void runGate(root, "recheck");
    return { ok: true };
  }

  /** One fix and the review of it. What that finds waits for the user, however many fixes the policy would still allow. */
  function requestFix(id: string, words = ""): Result {
    const root = get(id);
    if (!root) return { error: "not_found" };
    // Pressed twice, or on two devices: it is being fixed.
    if (root.status === "running" && root.statusReason === "fixing") return { ok: true };
    const what = root.status === "waiting" && root.waitingFor === "decision" ? fixableOf(root) : "";
    if (!what) return { error: "nothing_to_fix" };
    if (tidying.has(id)) return { error: "tidying" };
    heardUser(root);
    if (words) {
      // The reviewers judge by it as well.
      root.addenda.push({ at: now(), text: words });
      if (root.addenda.length > MAX_ADDENDA) root.addenda.shift();
    }
    if (root.policy.qa === "off") root.policy = { ...root.policy, qa: "always" };
    root.userRound = true;
    sendDefects(root, root.qa.at(-1)!, { words, checks: what === "checks" });
    return { ok: true };
  }

  /** The user takes the result as it is. The QA verdict stays what it was. */
  function accept(id: string): Result {
    const t = get(id);
    if (!t) return { error: "not_found" };
    if (!(t.status === "waiting" && t.waitingFor === "decision") && t.status !== "blocked") {
      return { error: "nothing_to_accept" };
    }
    const check = t.qa.at(-1)?.verify?.status;
    if (t.role === "lead" && (check === "failed" || check === "error")) return { error: "checks_open" };
    if (t.role === "lead" && t.followUps?.length && (t.statusReason !== "result" || t.qaStale)) return { error: "queue_open" };
    log(t, "accepted");
    // Taken as it is: the remarks of its last review are kept like those of one that passed.
    const last = t.qa.at(-1);
    if (last?.verdict && !last.stopped) suggest(t, last);
    move(t, "done", "accepted");
    settled(t);
    if (t.role === "lead") settledRoot(t);
    return { ok: true };
  }

  function setMain(id: string, main: string): void {
    const root = get(id);
    if (root) root.main = main;
  }

  /** Counted to another project from now on. It goes on where it is: folder, branch and sessions stay. */
  function setProject(id: string, project: string, byUser = true): Result {
    const root = get(id);
    if (!root || root.role !== "lead") return { error: "not_found" };
    const was = projectOf(root);
    if (project === homeOf(root)) delete root.project;
    else root.project = project;
    if (byUser) root.projectSet = true;
    if (projectOf(root) !== was) {
      if (byUser) log(root, "project", project);
      else touch(root);
    }
    return { ok: true };
  }

  /** The rules change, the conversation goes on; its AI is told with the user's next words. */
  function applyMode(root: Task, mode: TaskMode): void {
    root.mode = mode;
    const policy = modePolicy(mode, settingsFor(deps.settings(), projectOf(root)).policy);
    const qa = mode !== "careful" && root.own?.qa ? normalizePolicy(root.own, policy).qa : policy.qa;
    root.policy = { ...root.policy, qa, delegation: policy.delegation };
    for (const x of family(root.id)) if (x.id !== root.id && !isFinished(x.status)) x.policy = { ...x.policy, qa };
  }
  function setMode(id: string, raw: string): Result {
    const root = get(id);
    const mode = modeOf(raw);
    if (!root || root.role !== "lead" || !mode) return { error: "not_found" };
    if (root.mode === mode) return { ok: true };
    if (root.status === "checking") return { error: "busy" };
    // A plain chat ends with the answer: what was begun by other rules is first brought to its end by them.
    if (mode === "chat" && !root.tellMode && !isFinished(root.status)) return { error: "mode_later" };
    const talked = root.mode === "chat" || mode === "chat";
    applyMode(root, mode);
    if (talked) root.tellMode = true;
    log(root, "mode", `user|${mode}`);
    void tick();
    return { ok: true };
  }

  function rename(id: string, raw: string): Result {
    const root = get(id);
    const title = cleanText(raw, 80).replace(/\s+/g, " ");
    if (!root || root.role !== "lead") return { error: "not_found" };
    if (!title) return { error: "empty" };
    root.title = title;
    root.named = true;
    touch(root);
    return { ok: true };
  }

  /**
   * The user says how far this task may go with Git. Only the window on this computer leads here: no tool of an AI, no report and no phone.
   * Never above what the general settings and the project allow. Parts that exist keep a stricter limit of their own.
   * A process holds to the limit it was started with. More is therefore given with the next message, in a new process of
   * the same conversation; less counts at once, so what still runs with more is ended.
   */
  function setGit(id: string, raw: unknown): Result {
    const root = get(id);
    const level = GIT_LEVELS.find((x) => x === raw);
    if (!root || root.id !== root.rootId || !level) return { error: "not_found" };
    if (tidying.has(id)) return { error: "tidying" };
    const { cap, by } = gitStanding(deps.settings(), root);
    if (looserGit(level, cap)) {
      log(root, "git:refused", `${level}|${cap}|${by}`);
      return { error: `git_cap_${by}` };
    }
    // What the limits took meanwhile is gone for good, also for the parts: this gives nothing back to them.
    for (const x of family(root.id)) refreshGitLimit(x);
    const was = root.policy.git;
    if (level === was) {
      log(root, "git:kept", level);
      return { ok: true };
    }
    for (const x of family(root.id)) if (x === root || looserGit(x.policy.git, level)) setLevel(x, level);
    log(root, "git:set", `${was}|${level}`);
    const over = looserGit(level, was) ? [] : family(root.id).filter((x) => live(x) && cur(x) && looserGit(cur(x)!.git ?? was, x.policy.git));
    // Given to a process that has not read them yet, and ends here.
    for (const x of over) if (unread.has(x.id)) for (const m of startedWith.get(x.id) ?? []) {
      delete m.sentAt;
      delete m.acknowledgedAt;
    }
    // Work that only waits a moment (for its next try, to be read) has nobody to go on with it either.
    if (over.some((x) => x.status === "running" || unread.has(x.id) || ["working", "starting", "attention"].includes(x.session) || onWay(x).length > 0)) pause(root.id, "git_lowered");
    for (const x of over) if (cur(x)) endSession(x);
    void tick();
    return { ok: true };
  }

  /** The user takes back what they allowed for the rest of the task. */
  function clearGrants(id: string): Result {
    const root = get(id);
    if (!root?.grants) return { error: "not_found" };
    delete root.grants;
    log(root, "approval:cleared");
    return { ok: true };
  }

  /** Forgets a conversation and its parts. The files of the project, its branches and the AI programs' own logs stay. */
  function remove(id: string): Result<{ ids: string[]; cards: string[] }> {
    const root = get(id);
    if (!root || root.role !== "lead") return { error: "not_found" };
    if (tidying.has(id)) return { error: "tidying" };
    const all = family(id);
    // At work: stopping it is a decision of its own.
    if (all.some((x) => !isFinished(x.status) || x.session === "working" || x.session === "starting")) return { error: "not_finished" };
    if (all.some((x) => x.worktree && !x.worktree.removed)) return { error: "has_folder" };
    const cards = all.flatMap((x) => x.sessions.map((s) => s.cardId));
    for (const x of all) {
      if (cur(x)) endSession(x);
      revoke(x);
      for (const key of ["start", "turn", "hold", "line"]) clearTimer(`${key}:${x.id}`);
    }
    for (const x of all) tasks.delete(x.id);
    for (const c of cards) byCard.delete(c);
    for (const o of tasks.values()) if (o.relatedIds.includes(id)) o.relatedIds = o.relatedIds.filter((r) => r !== id);
    dirty.add(id);
    deps.save(state());
    deps.changed([id]);
    void tick();
    return { ok: true, ids: all.map((x) => x.id), cards };
  }

  function archive(id: string, on: boolean): Result {
    const root = get(id);
    if (!root || root.role !== "lead") return { error: "not_found" };
    if (on && !isFinished(root.status)) return { error: "not_finished" };
    root.archived = on;
    touch(root);
    return { ok: true };
  }

  /** Puts away the folders a finished task worked in. Branches, conversations and records stay. */
  const tidying = new Map<string, Promise<Result>>();
  /** Until it is through, nothing of the task starts again. Asked twice, it runs once. */
  function tidy(id: string): Promise<Result> {
    const under = tidying.get(id);
    if (under) return under;
    // Set before the first step, so that nothing slips in between.
    const p = Promise.resolve().then(() => tidyAll(id)).finally(() => tidying.delete(id));
    tidying.set(id, p);
    return p;
  }

  async function tidyAll(id: string): Promise<Result> {
    const root = get(id);
    if (!root || root.role !== "lead" || !deps.tidy) return { error: "not_found" };
    if (!isFinished(root.status)) return { error: "not_finished" };
    const list = family(id).filter((x) => x.worktree && !x.worktree.removed);
    if (!list.length) return family(id).some((x) => x.worktree) ? { ok: true } : { error: "no_worktree" };
    // Subtasks first: when one of them holds unsaved work, the whole stays usable.
    for (const x of list.reverse()) {
      const s = cur(x);
      if (s && live(x)) {
        x.session = "closed";
        deps.close(s.cardId);
      }
      revoke(x);
      await pushing.get(x.id);
      const r = await deps.tidy(x);
      if ("error" in r) {
        log(x, "folder:kept", r.error);
        return r;
      }
      x.worktree = { ...x.worktree!, removed: true };
      delete x.env;
      log(x, "folder:tidied", x.worktree.branch);
    }
    return { ok: true };
  }

  function setEnv(id: string, env: Task["env"]): void {
    const t = get(id);
    if (!t || !env) return;
    t.env = env;
    touch(t);
  }

  function setPreview(id: string, url: string, auto = false): Result {
    const root = get(id);
    if (!root || root.role !== "lead") return { error: "not_found" };
    if (url) root.preview = url;
    else delete root.preview;
    root.previewAuto = auto;
    touch(root);
    return { ok: true };
  }

  function takeProposal(id: string, proposalId: string): Result<{ id: string }> {
    const root = get(id);
    const p = root?.proposals.find((x) => x.id === proposalId);
    if (!root || !p || p.taken) return { error: "not_found" };
    const r = create({
      goal: p.goal ? `${p.title}\n\n${p.goal}` : p.reason ? `${p.title}\n\n${p.reason}` : p.title,
      cwd: root.projectDir,
      project: projectOf(root),
      ...(root.projectSet ? { projectSet: true as const } : {}),
      ...(root.main !== undefined ? { main: root.main } : {}),
      policy: root.policy,
      relatedIds: [root.id],
    });
    if ("ok" in r) {
      p.taken = true;
      p.startedAs = r.id;
      root.relatedIds.push(r.id);
      touch(root);
    }
    return r;
  }

  function markShared(id: string, shared: NonNullable<TaskOrigin["shared"]>): Result {
    const root = get(id);
    if (!root?.origin) return { error: "not_found" };
    root.origin.shared = shared;
    log(root, "shared", shared.channel);
    return { ok: true };
  }

  /** The team's inbox was read: did a request change after it was taken over? */
  function syncOrigins(list: RequestList): void {
    for (const root of tasks.values()) {
      if (!root.origin || root.archived || root.status === "cancelled") continue;
      const news = originNews(root.origin, list, now(), !isFinished(root.status));
      if (!news) continue;
      root.origin.change = news;
      log(root, `origin:${news.kind}`, news.kind === "taken" ? news.by : "");
      deps.notify(root, "origin");
    }
  }

  /** The user has dealt with the news. `tell`: the AI gets the new wording. */
  function originSeen(id: string, tell: boolean): Result {
    const root = get(id);
    const o = root?.origin;
    if (!root || !o?.change) return { error: "not_found" };
    const c = o.change;
    if (tell && c.kind === "changed" && tooLong(c.text, MAX_TEAM_ASK)) return { error: "too_long" };
    if (c.kind === "changed") o.text = c.text;
    else o.seen = c.kind === "taken" ? `taken:${c.by}` : c.kind;
    delete o.change;
    touch(root);
    if (tell && c.kind === "changed") return instruct(id, o.ext ? quoted(o.ext, c.text) : c.text, true);
    return { ok: true };
  }

  /** Reopen a task's session card without telling the AI anything. */
  async function showSession(id: string): Promise<Result<{ cardId: string }>> {
    const t = get(id);
    const s = t && cur(t);
    if (!t || !s) return { error: "no_session" };
    if (live(t)) return { ok: true, cardId: s.cardId };
    const no = cannotShow(t);
    if (no) return { error: no };
    if (withdrawn.has(s.cardId)) s.cardId = `task-${t.id}-${deps.newId().slice(0, 8)}`;
    byCard.set(s.cardId, t.id);
    const under = showing.get(s.cardId);
    if (under) return under;
    const p = show(t, s).finally(() => showing.delete(s.cardId));
    showing.set(s.cardId, p);
    return p;
  }
  /** Asked twice, one window opens it once. */
  const showing = new Map<string, Promise<Result<{ cardId: string }>>>();
  async function show(t: Task, s: TaskSession): Promise<Result<{ cardId: string }>> {
    const r = await deps.open({
      taskId: t.id,
      rootId: t.rootId,
      cardId: s.cardId,
      title: t.title,
      cwd: t.cwd,
      agent: t.agent,
      sessionId: s.sessionId,
    });
    return "error" in r ? r : { ok: true, cardId: s.cardId };
  }

  // ── startup ───────────────────────────────────────────────────────────
  // Nothing continues by itself after a restart: that would spend tokens the
  // user did not ask for. Active work becomes "paused" with one-click resume.
  for (const t of tasks.values()) {
    if (t.session !== "none") t.session = "closed";
    if (t.role === "lead" && t.status === "done" && t.followUps?.length) {
      // Recover an interrupted hand-off without spending tokens on startup.
      t.status = "paused";
      delete t.finishedAt;
      t.statusReason = "restart";
      t.events.push({ at: now(), type: "paused:from", text: "checking" });
    }
    // An unclean stop can leave a submitted instruction without a receipt. Never replay it silently.
    // Words a process was started with count as given once it is open: until its turn was heard of, that is not known.
    const asked = isQaRole(t.role) || isSettled(t.status) ? [] : (cur(t)?.asked ?? []);
    for (const s of t.sessions) delete s.asked;
    for (const m of t.outbox) if (asked.includes(m.id)) {
      m.open = true;
      delete m.acknowledgedAt;
    }
    const unknown = t.outbox.filter(m => m.open && ((m.from === "user" && (m.kind === "instruction" || m.kind === "answer")) || (m.from === "drift" && m.kind === "instruction" && t.activeFollowUp?.source === "plan")));
    const open = [...(asked.includes(FIRST_WORDS) ? [FIRST_WORDS] : []), ...unknown.map(m => m.id)];
    if (open.length) {
      t.uncertainInstructions = open;
      for (const m of unknown) delete m.open;
    }
    for (const m of t.outbox) if (m.open) m.maybe = true;
    putBack(t);
    if (t.workingSince) {
      t.activeMs += Math.max(0, t.updatedAt - t.workingSince);
      delete t.workingSince;
    }
    for (const s of t.sessions) byCard.set(s.cardId, t.id);
    // The user chose to wait: that choice outlives the restart.
    armHold(t);
    const active =
      ["queued", "running", "delegated", "checking"].includes(t.status) ||
      // Saved while its answer was on the way, it still seems to wait for that: only a paused task can ask what became of it.
      (t.status === "waiting" && (t.waitingFor === "approval" || t.waitingFor === "peer" || (open.length > 0 && !t.hold)));
    if (!active) continue;
    if (t.role !== "lead" && t.status === "queued" && !open.length) continue;
    const was = t.status;
    if (t.role === "lead" && was === "checking") invalidateChecks(t.id);
    t.status = "paused";
    t.statusReason = "restart";
    delete t.waitingFor;
    t.events.push({ at: now(), type: "status:paused", text: "restart" }, { at: now(), type: "paused:from", text: was });
    const round = t.role === "lead" ? t.qa.at(-1) : undefined;
    if (round && !round.verdict) {
      round.verdict = "unverified";
      round.stopped = true;
      round.finishedAt = now();
    }
  }

  return {
    ours: (id: string, all: string[], to: TreeSnapshot, top: string): string[] => {
      const t = get(id);
      return !t || (t.id !== t.rootId && t.worktree) ? all : ours(rootOf(t), all, to, top).files;
    },
    list: (): Task[] => [...tasks.values()],
    get,
    family,
    requests,
    forgetOld: (): number => requests.prune(stillOpen),
    /** On disk before it returns. */
    keep: (): boolean => deps.checkpoint?.(state()) !== false,
    create,
    instruct,
    pause: (id: string): Result => pause(id),
    resume,
    cancel,
    recoverInstructions(id: string, resend: boolean): Result {
      const t = get(id);
      if (!t?.uncertainInstructions?.length) return { error: "delivery_settled" };
      if (resend) for (const m of t.outbox) if (t.uncertainInstructions.includes(m.id)) delete m.sentAt;
      const first = t.uncertainInstructions.includes(FIRST_WORDS);
      const s = cur(t);
      const handoff = t.handoffs.at(-1);
      delete t.uncertainInstructions;
      if (first && !resend) post(t, "drift", "note", "[Drift] The app closed while this task was being given to an AI. An earlier session may have done part of it. Check the files and what was done before you go on, and do not repeat it.");
      if (first && resend) {
        // Also when its conversation is found: it is given the whole task again.
        if (s) s.blank = true;
        if (handoff && !handoff.workStartedAt) handoff.delivered = false;
      }
      touch(t);
      // Not paused: the user went on in its window meanwhile, or it waits for its quota.
      armHold(t);
      if (first && resend && t.status === "running" && !hasPending(t)) post(t, "drift", "note", "[Drift] The user asked for this task to be given to you again.");
      else void deliver(t);
      return { ok: true };
    },
    retry,
    startNow,
    recheck,
    requestFix,
    accept,
    decisions,
    decide,
    askApproval,
    finishToolCall,
    isAsked: (cardId: string): boolean => [...approvals.values()].some((a) => a.cardId === cardId),
    lineFree,
    dropApprovals,
    archive,
    setMode,
    rename,
    remove,
    clearGrants,
    setGit,
    setProject,
    setMain,
    tidy,
    isTidying: (rootId: string): boolean => tidying.has(rootId),
    setEnv,
    log: (id: string, type: string, text?: string): void => { const t = get(id); if (t) log(t, type, text); },
    setPreview,
    takeProposal,
    markShared,
    setOrigin,
    setOriginAccount,
    handoff,
    waitForReset,
    noteAccount,
    checkCurrent,
    syncOrigins,
    originSeen,
    accounts: (): Record<string, AccountState> => accounts,
    showSession,
    signal,
    launchFor,
    taskByToken,
    mayRun,
    checkGit,
    gitResult,
    taskByCard: (cardId: string): Task | undefined => get(byCard.get(cardId) ?? ""),
    callTool,
    addEvidence,
    noteCost,
    setCost,
    tick,
    dispose(): void {
      for (const id of checks.keys()) invalidateChecks(id);
      // On orderly shutdown the terminal still knows which messages never left the input queue.
      for (const t of tasks.values()) {
        const held = onWay(t);
        for (const m of held) { delete m.open; delete m.sentAt; }
      }
      for (const h of timers.values()) clearTimeout(h);
      timers.clear();
      for (const a of approvals.values()) a.resolve(null);
      approvals.clear();
      deps.save(state());
    },
  };
}

export type TaskEngine = ReturnType<typeof createTaskEngine>;
