/**
 * This computer's copy of a team's workspace, and the changes made here that the server does not
 * have yet. Plain rules without input or output, shared by the main process and the tests.
 */
import {
  isActiveRun,
  type Actor, type ErrorCode, type MessageInput, type ResultInput, type RunInput, type RunState, type SyncPage, type TaskInput, type TaskPatch,
  type TeamActivity, type TeamMessage, type TeamProject, type TeamResult, type TeamTask, type Member,
} from "../../../server/src/protocol";
import { isPrivateHost } from "./connections";
import { inside as withoutMarks, quoted, readRef } from "./issues";
import type { RequestList } from "./task-origin";
import type { Task, TaskOrigin } from "./task-core";

export type * from "../../../server/src/protocol";
export { isActiveRun as isActive } from "../../../server/src/protocol";

export type TeamCopy = {
  id: string;
  name: string;
  seq: number;
  members: Member[];
  projects: TeamProject[];
  tasks: TeamTask[];
  messages: TeamMessage[];
  results: TeamResult[];
  activity: TeamActivity[];
};

/** Kept here; the whole history stays on the server. */
const KEEP = { activity: 500, messages: 3000, results: 3000 };

export const emptyCopy = (id: string, name: string): TeamCopy => ({ id, name, seq: 0, members: [], projects: [], tasks: [], messages: [], results: [], activity: [] });

function merged<T extends { seq: number }>(old: T[], fresh: T[], key: (x: T) => unknown, keep = Infinity): T[] {
  if (!fresh.length) return old;
  const by = new Map(old.map((x) => [key(x), x]));
  for (const x of fresh) if ((by.get(key(x))?.seq ?? -1) < x.seq) by.set(key(x), x);
  const all = [...by.values()].sort((a, b) => a.seq - b.seq);
  return all.length > keep ? all.slice(-keep) : all;
}

/** Adds what is new. A page that is older than the copy (answers can overtake each other) changes nothing. */
export function applyPage(copy: TeamCopy, page: SyncPage): TeamCopy {
  const base = page.reset ? emptyCopy(copy.id, page.workspace.name) : copy;
  if (!page.reset && page.workspace.seq < copy.seq) return copy;
  return {
    id: copy.id,
    name: page.workspace.name,
    seq: page.workspace.seq,
    members: page.members,
    projects: merged(base.projects, page.projects, (x) => x.id),
    tasks: merged(base.tasks, page.tasks, (x) => x.id),
    messages: merged(base.messages, page.messages, (x) => x.id, KEEP.messages),
    results: merged(base.results, page.results, (x) => x.id, KEEP.results),
    activity: merged(base.activity, page.activity, (x) => x.seq, KEEP.activity),
  };
}

/** One entity the server answered with, before the next page brings it. */
export const withTask = (copy: TeamCopy, t: TeamTask): TeamCopy => ({ ...copy, tasks: merged(copy.tasks, [t], (x) => x.id) });

// ── changes that wait for the server ────────────────────────────────────

export type OpBody =
  | { kind: "task"; body: TaskInput }
  /** `base`, `was`: the version the user saw, and what the changed fields held in it. */
  | { kind: "edit"; taskId: string; body: Omit<TaskPatch, "version">; base: number; was: Partial<TeamTask> }
  /** `starts`: the server has not heard of this run yet. */
  | { kind: "run"; taskId: string; body: RunInput; starts?: boolean }
  | { kind: "result"; taskId: string; body: ResultInput; files: Array<{ id: string; name: string; path: string }> }
  | { kind: "message"; body: MessageInput };
export type Op = OpBody & {
  id: string;
  workspaceId: string;
  at: number;
  /** The server refused it. It is not sent again by itself. */
  failed?: { error: ErrorCode; message: string; current?: TeamTask };
};

/**
 * Adds a change to the queue. Changes that only matter in their last form replace the one that is
 * still waiting, so nobody gets a burst of outdated states after a long time offline.
 */
export function enqueue(ops: Op[], op: Op): Op[] {
  if (op.kind === "run") {
    // Also when the start was refused: should the user take over later, the state is right.
    const i = ops.findIndex((o) => o.kind === "run" && o.body.id === op.body.id);
    if (i >= 0) {
      const old = ops[i] as Op & { kind: "run" };
      const body = { ...op.body, ...(old.body.takeOver ? { takeOver: true } : {}) };
      return ops.map((o, k) => (k === i ? { ...old, body } : o));
    }
  }
  if (op.kind === "edit") {
    const i = ops.findIndex((o) => o.kind === "edit" && o.taskId === op.taskId && !o.failed);
    if (i >= 0) {
      const old = ops[i] as Op & { kind: "edit" };
      return ops.map((o, k) => (k === i ? { ...old, body: { ...old.body, ...op.body }, was: { ...op.was, ...old.was } } : o));
    }
  }
  return [...ops, op];
}

/** After an own change went through, later ones of the same task build on it and not on what it replaced. */
export function rebase(ops: Op[], done: Op, answer: TeamTask): Op[] {
  const base = done.kind === "task" ? 0 : done.kind === "edit" ? done.base : null;
  return ops.map((o) => (o.kind === "edit" && o.taskId === answer.id && o.base === base ? { ...o, base: answer.version } : o));
}

/** Somebody else changed the task, but nothing this edit touches: it can go through on the newer version. */
export function untouched(op: Op & { kind: "edit" }, current: TeamTask): boolean {
  return (Object.keys(op.was) as Array<keyof TeamTask>).every((k) => current[k] === op.was[k]);
}

/** What the user sees: the server's copy with the own waiting changes on top. */
export function withPending(copy: TeamCopy, ops: Op[], me: string): TeamCopy {
  let c = copy;
  const patch = (id: string, fn: (t: TeamTask) => TeamTask): void => {
    c = { ...c, tasks: c.tasks.map((t) => (t.id === id ? fn(t) : t)) };
  };
  const by = (agent?: string | null): Actor => ({ userId: me, agent: agent ?? null });
  for (const o of ops) {
    if (o.workspaceId !== copy.id || o.failed) continue;
    if (o.kind === "task") {
      if (c.tasks.some((t) => t.id === o.body.id)) continue;
      c = { ...c, tasks: [...c.tasks, { id: o.body.id, number: 0, projectId: o.body.projectId ?? null, title: o.body.title, body: o.body.body ?? "", status: "todo", requesterId: me, assigneeId: o.body.assigneeId ?? null, run: null, version: 0, seq: 0, createdAt: o.at, updatedAt: o.at }] };
    } else if (o.kind === "edit") {
      const { agent: _a, ...body } = o.body;
      patch(o.taskId, (t) => ({ ...t, ...body, updatedAt: o.at }));
    } else if (o.kind === "run") {
      patch(o.taskId, (t) => ({ ...t, run: { id: o.body.id, userId: me, agent: o.body.agent, state: o.body.state, startedAt: t.run?.id === o.body.id ? t.run.startedAt : o.at, updatedAt: o.at } }));
    } else if (o.kind === "message") {
      if (!c.messages.some((m) => m.id === o.body.id)) c = { ...c, messages: [...c.messages, { id: o.body.id, taskId: o.body.taskId ?? null, actor: by(o.body.agent), text: o.body.text, at: o.at, seq: 0 }] };
    } else if (!c.results.some((r) => r.id === o.body.id)) {
      c = { ...c, results: [...c.results, { id: o.body.id, taskId: o.taskId, actor: by(o.body.agent), text: o.body.text, files: o.files.map((f) => ({ id: f.id, name: f.name, size: 0 })), at: o.at, seq: 0 }] };
    }
  }
  return c;
}

// ── connection ──────────────────────────────────────────────────────────

/** Why the team part does not work right now. Personal work never depends on it. */
export type TeamLinkState =
  | { state: "connecting" | "online" }
  | { state: "offline"; why: "network" | "server" | "database" }
  | { state: "signed_out"; why: "expired" | "disabled" }
  | { state: "outdated" };

/** The address of a team server, or null when a password must not be sent there. */
export function cleanServerUrl(raw: string): string | null {
  let s = raw.trim();
  if (s && !/^[a-z]+:\/\//i.test(s)) s = `${/^(localhost|[\d.]+)(:|\/|$)/i.test(s) ? "http" : "https"}://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.username || u.password || (u.protocol !== "https:" && !(u.protocol === "http:" && isPrivateHost(u.hostname)))) return null;
  return `${u.origin}${u.pathname}`.replace(/\/+$/, "").replace(/\/(api|health)(\/.*)?$/, "");
}

// ── personal tasks made from team tasks ─────────────────────────────────

/** Where a personal task came from. `runId` is what the team sees of it: a name and a state. */
export type TeamRef = NonNullable<TaskOrigin["team"]>;
export const teamEntryId = (taskId: string): string => `team:${taskId}`;
export const requestOf = (t: Pick<TeamTask, "title" | "body">): string => (t.body.trim() ? `${t.title}\n\n${t.body.trim()}` : t.title);
/** What the field for a personal task starts with. What a member brought in from another service stays marked as such. */
export function teamGoal(t: Pick<TeamTask, "title" | "body" | "external">, ko: boolean): string {
  const ref = readRef(t.external);
  return ref ? `${withoutMarks(t.title)}\n\n${quoted(ref, requestOf(t), ko)}` : requestOf(t);
}

/** A team task as the starting point of a personal one. */
export const originOf = (copy: TeamCopy, t: TeamTask, runId: string): TaskOrigin => ({
  kind: "team", entryId: teamEntryId(t.id), channel: copy.name, title: t.title, from: copy.members.find((m) => m.id === t.requesterId)?.name ?? "?",
  text: requestOf(t), at: Date.now(), team: { workspaceId: copy.id, taskId: t.id, runId },
  ...withRef(t),
});
/** The issue comes along, so that whoever does the work can report there with their own account. */
const withRef = (t: TeamTask): Pick<TaskOrigin, "ext"> => {
  const ref = readRef(t.external);
  return ref ? { ext: ref } : {};
};

/** The only thing about a personal task that the team learns without being told. */
export function runStateOf(t: Pick<Task, "status">): RunState {
  if (t.status === "done") return "done";
  if (t.status === "failed") return "failed";
  if (t.status === "cancelled") return "stopped";
  return t.status === "waiting" || t.status === "paused" ? "waiting" : "working";
}

/** A workspace in the form in which the engine looks for news about a request. */
export function asRequests(copy: TeamCopy, me: string, now: number): RequestList {
  const name = (id: string): string => copy.members.find((m) => m.id === id)?.name ?? "?";
  return {
    channels: [copy.id],
    // People may share a name; the own runs are left out by id below.
    me: "",
    keepMs: Infinity,
    requests: copy.tasks
      .filter((t) => t.status !== "cancelled")
      .map((t) => ({
        id: teamEntryId(t.id),
        at: t.updatedAt,
        text: requestOf(t),
        handled: t.run && t.run.userId !== me && isActiveRun(t.run.state) ? { by: name(t.run.userId), at: now } : null,
      })),
  };
}
