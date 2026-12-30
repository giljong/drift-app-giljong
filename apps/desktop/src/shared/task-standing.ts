/**
 * Where a task stands and why it has not ended, worked out from what the engine recorded.
 * The window and the phone say the same, because both ask here.
 */
import { isFinished, isQaRole, isSettled, needsUser, type QaRound, type Task, type TaskStatus } from "./task-core";

/** What a task that has not ended is waiting for, or doing. */
export type StandingCode =
  /** Its parts are being worked on. */
  | "parts"
  /** It gave its parts away, and none of them goes on: each is stopped, or waits for the user. */
  | "parts_stuck"
  /** It works on what the user asked for after its last report. */
  | "asked_more"
  | "working"
  /** All parts have ended; it puts them together and has not reported yet. */
  | "combining"
  /** Its session rests and it has not reported: Drift has asked it to. */
  | "report_due"
  | "opening"
  | "fixing"
  | "verifying"
  | "reviewing"
  /** Something waits for the user; `by` says where. */
  | "user"
  | "limit"
  | "paused"
  | "queued"
  | "blocked"
  | "failed"
  | "done"
  | "cancelled";

export type Standing = {
  code: StandingCode;
  /** The parts or reviewers it is about. */
  by: Task[];
  done: number;
  total: number;
  /** How many instructions came after the first one, and whether the last of them is still open. */
  asks: number;
  followUps?: number;
};

const parts = (root: Task, family: readonly Task[]): Task[] => family.filter((x) => x.id !== root.id && x.rootId === root.id && !isQaRole(x.role));
const reviewers = (root: Task, family: readonly Task[]): Task[] => family.filter((x) => x.rootId === root.id && isQaRole(x.role));

export function standingOf(x: Task, family: readonly Task[]): Standing {
  const kids = x.id === x.rootId ? parts(x, family).filter((k) => k.status !== "cancelled") : [];
  const base = { done: kids.filter((k) => k.status === "done").length, total: kids.length, asks: x.addenda.length };
  const say = (code: StandingCode, by: Task[] = []): Standing => ({ code, by, ...base,
    ...(x.followUps?.length ? { followUps: x.followUps.length } : {}) });
  if (x.status === "done" || x.status === "cancelled" || x.status === "failed" || x.status === "blocked" || x.status === "paused" || x.status === "queued") return say(x.status);
  if (x.status === "waiting") {
    if (x.hold && x.waitingFor === "limit") return say("limit");
    if (x.waitingFor === "peer") return say("parts", kids.filter((k) => !isSettled(k.status)));
    return say("user", [x]);
  }
  if (x.status === "checking") {
    const round = x.qa.at(-1);
    if (round?.checksPending && round.results.func) return say("verifying");
    return x.statusReason === "qa" ? say("reviewing", reviewers(x, family).filter((r) => !isSettled(r.status))) : say("verifying");
  }
  const open = kids.filter((k) => !isSettled(k.status));
  const ask = open.filter((k) => needsUser(k));
  const still = open.filter((k) => !ask.includes(k) && k.status !== "paused");
  if (x.status === "delegated" || (x.session !== "working" && open.length)) {
    if (still.length) return say("parts", still);
    if (ask.length) return say("user", ask);
    if (open.length) return say("parts_stuck", open);
  }
  if (x.statusReason === "fixing") return say("fixing");
  if (x.session === "starting" || x.session === "none") return say("opening");
  if (x.session === "idle") return say("report_due");
  // Its last report was about what had been asked by then.
  const reported = lastAt(x, "reported");
  const told = x.addenda.at(-1)?.at ?? 0;
  if (reported && told > reported) return say(kids.some((k) => (k.startedAt ?? k.createdAt) > told || (k.finishedAt ?? 0) > told) && !open.length ? "combining" : "asked_more", open);
  return say(kids.length && !open.length ? "combining" : "working", open);
}

function lastAt(x: Task, type: string): number {
  for (let i = x.events.length - 1; i >= 0; i--) if (x.events[i]!.type === type) return x.events[i]!.at;
  return 0;
}

// ── reviews ───────────────────────────────────────────────────────────────

/**
 * What a review still says about the task as it is now.
 * `now`: it is about the last result. `moved`: files have changed since. `earlier`: more was asked for, or
 * reported, after it. `replaced`: a later round looked again. `kept`: the later ones took its verdict over.
 */
export type RoundState = "running" | "now" | "moved" | "earlier" | "replaced" | "kept";
/** A round in which nobody looked, because the verdict before still held. Earlier versions called it a recheck. */
export const tookOver = (r: Pick<QaRound, "kinds" | "reason" | "verdict">): boolean => !r.kinds.length && r.verdict !== "skipped" && (r.reason === "kept" || r.reason === "recheck");
export function roundState(root: Pick<Task, "qa" | "qaStale" | "addenda" | "status" | "statusReason">, r: QaRound): RoundState {
  const later = root.qa.filter((k) => k.n > r.n);
  if (later.length) return later.some((k) => k.kinds.length) ? "replaced" : !later.every(tookOver) ? "earlier" : ((s) => (s === "now" ? "kept" : s))(roundState(root, root.qa.at(-1)!));
  if (!r.verdict) return "running";
  // Being worked on again: whatever it said, it was not about what comes out of that.
  if ((root.addenda.at(-1)?.at ?? 0) > r.startedAt) return "earlier";
  if (root.status === "checking") return "earlier";
  return root.qaStale ? "moved" : "now";
}
/** The review whose verdict counts for the task as it stands; none while it is being changed. */
export function reviewNow(root: Pick<Task, "qa" | "qaStale" | "addenda" | "status" | "statusReason">): QaRound | null {
  const r = root.qa.at(-1);
  return r && roundState(root, r) !== "earlier" ? r : null;
}

// ── one piece of work, more than once ─────────────────────────────────────

/** One go at a part: from being started (again) to its report. */
export type Run = { n: number; from: number; to?: number; end: "open" | "done" | "failed" | "cancelled" | "blocked"; said: string };

/** A part that was sent back works again under the same number; its events tell the goes apart. */
export function runsOf(x: Pick<Task, "events" | "startedAt" | "status" | "report" | "finishedAt">): Run[] {
  const out: Run[] = [];
  let said = "";
  for (const e of x.events) {
    const last = out.at(-1);
    if (e.type === "reported") said = e.text;
    else if (e.type === "status:running" && (!last || last.to !== undefined)) {
      out.push({ n: out.length + 1, from: e.at, end: "open", said: "" });
      said = "";
    } else if (last && last.to === undefined && /^status:(done|failed|cancelled|blocked)$/.test(e.type)) {
      Object.assign(last, { to: e.at, end: e.type.slice(7), said });
    }
  }
  // The beginning of a long history is dropped; how it ended is still known.
  if (!out.length && x.startedAt !== undefined) out.push({ n: 1, from: x.startedAt, ...(x.finishedAt !== undefined ? { to: x.finishedAt } : {}), end: isFinished(x.status) ? (x.status as "done") : "open", said: x.report?.summary ?? "" });
  return out;
}

export type Crew = {
  /** At work right now. */
  active: Task[];
  /** Not at work, and not finished: queued, asking, stopped. */
  waiting: Task[];
  /** Parts that have ended, the latest first. */
  ended: Task[];
};
/** Who does something for the task now, who waits, and who is through. Reviewers of rounds that are over are history. */
export function crewOf(root: Task, family: readonly Task[]): Crew {
  const all = family.filter((x) => x.rootId === root.id && x.id !== root.id);
  const over = isFinished(root.status);
  const live = (x: Task): boolean => !isSettled(x.status) && !over && !(isQaRole(x.role) && root.status !== "checking");
  const active = all.filter((x) => live(x) && (x.session === "working" || x.session === "starting"));
  const waiting = all.filter((x) => (live(x) && !active.includes(x)) || (!over && x.status === "blocked"));
  const ended = all.filter((x) => !active.includes(x) && !waiting.includes(x)).sort((a, b) => (b.finishedAt ?? b.updatedAt) - (a.finishedAt ?? a.updatedAt));
  return { active, waiting, ended };
}

// ── time ──────────────────────────────────────────────────────────────────

export type Times = {
  /** An AI was at work (this task's own session). */
  worked: number;
  /** From the first start until it ended, or now. */
  whole: number;
  /** Known only when every state was recorded from the beginning. */
  parts?: { given: number; user: number; limit: number; queue: number; checking: number; rested: number };
};
const NONE = { given: 0, user: 0, limit: 0, queue: 0, checking: 0, rested: 0 };
const WHERE: Partial<Record<TaskStatus, keyof typeof NONE>> = { delegated: "given", waiting: "user", blocked: "user", paused: "user", queued: "queue", checking: "checking", done: "rested", failed: "rested", cancelled: "rested" };

/** Waiting for an account to be free again is nobody's decision that is missing. */
export const spentOn = (x: Pick<Task, "status"> & Partial<Pick<Task, "waitingFor">>): TaskStatus | "limit" => (x.status === "waiting" && x.waitingFor === "limit" ? "limit" : x.status);

export function timesOf(x: Pick<Task, "activeMs" | "workingSince" | "startedAt" | "createdAt" | "finishedAt" | "spent" | "statusAt" | "status"> & Partial<Pick<Task, "waitingFor">>, now: number): Times {
  const worked = x.activeMs + (x.workingSince ? Math.max(0, now - x.workingSince) : 0);
  const end = x.finishedAt ?? now;
  const whole = x.startedAt === undefined ? 0 : Math.max(0, end - x.startedAt);
  if (!x.spent || !x.statusAt) return { worked, whole };
  const parts = { ...NONE };
  const add = (s: TaskStatus | "limit", ms: number): void => {
    const k = s === "limit" ? s : WHERE[s];
    if (k) parts[k] += Math.max(0, ms);
  };
  for (const [s, ms] of Object.entries(x.spent)) add(s as TaskStatus | "limit", ms);
  // After the end nothing more is spent on it.
  if (x.finishedAt === undefined) add(spentOn(x), now - x.statusAt);
  return { worked, whole, parts };
}

/**
 * What a button that stops or accepts a task was pressed for. Sent along with it: when it comes late, and the task has
 * moved on since, it is not done to something the user has not seen. undefined: the action does not depend on it.
 */
export function pressedFor(action: string, t: Task, root: Task): string | undefined {
  const asked = root.askedAt ?? 0;
  // Whether it runs, is checked or waits does not matter to one who wants it stopped.
  if (action === "pause" || action === "cancel") return `${isFinished(t.status) ? t.status : "open"}:${asked}`;
  if (action === "accept") return [t.status, t.waitingFor ?? "", t.report?.at ?? 0, t.qa.length, asked].join(":");
  return undefined;
}
