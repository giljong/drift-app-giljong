/**
 * What a task waits for, which tasks that is about, and what would really get it going.
 * Worked out from what the engine recorded; the window and the phone show the same.
 */
import { projectOf, type Task } from "./task-core";

/** Ways to start a queued task that is held back. Each lifts exactly one limit. */
export const START_HOW = ["worktree", "first", "over", "start"] as const;
export type StartHow = (typeof START_HOW)[number];

/** Held back because the computer is short of something: `memory`, `disk` or `cpu`. */
export const isShort = (reason: string | undefined): boolean => /^(memory|disk|cpu)$/.test(reason ?? "");

type Held = Pick<Task, "status" | "statusReason" | "role" | "canSplit" | "worktree" | "workspace">;

/** Only what helps against the reason it is held for; the safest first. */
export function startsOf(t: Held): StartHow[] {
  if (t.status !== "queued") return [];
  if (t.statusReason === "slots") return ["first", "over"];
  if (isShort(t.statusReason)) return ["over"];
  if (t.statusReason !== "files") return [];
  return [...(t.canSplit && t.role === "lead" && !t.worktree ? (["worktree"] as const) : []), "start"];
}

export type Wait = {
  /** `folder`: another task works there. `scope`: both would change the same files. */
  why: "folder" | "scope" | "slots" | "deps" | "parent" | "peer" | "memory" | "disk" | "cpu";
  /** The tasks it waits for, as far as they still exist. */
  by: Task[];
  how: StartHow[];
};

export function waitOf(t: Task, all: readonly Task[]): Wait | null {
  const find = (ids: string[]): Task[] => ids.flatMap((id) => all.find((x) => x.id === id) ?? []);
  if (t.status === "waiting" && t.waitingFor === "peer") {
    return { why: "peer", by: find([...new Set(t.questions.filter((q) => q.to !== "user" && !q.answer).map((q) => q.to === "lead" ? t.rootId : q.to))]), how: [] };
  }
  if (t.status !== "queued" || !t.statusReason) return null;
  const why = t.statusReason === "files" ? (t.role === "lead" ? "folder" : "scope") : t.statusReason;
  if (why === "memory" || why === "disk" || why === "cpu") return { why, by: [], how: startsOf(t) };
  if (why !== "folder" && why !== "scope" && why !== "slots" && why !== "deps" && why !== "parent") return null;
  // "To the front" means something only when somebody else is ahead.
  const ahead = all.some((o) => o.id !== t.id && o.status === "queued" && o.statusReason === "slots" && ((o.first ?? 0) - (t.first ?? 0) || t.createdAt - o.createdAt) > 0);
  return { why, by: find(t.heldBy ?? []), how: startsOf(t).filter((h) => h !== "first" || ahead) };
}

export type ProjectView = {
  dir: string;
  /** Tasks (roots) of it that are not put away. */
  roots: Task[];
  lastAt: number;
};

/** Projects: the folders tasks belong to, and those the user added. Latest activity first. */
export function projectsOf(roots: readonly Task[], added: readonly string[]): ProjectView[] {
  const out = new Map<string, ProjectView>(added.map((dir) => [dir, { dir, roots: [], lastAt: 0 }]));
  for (const r of roots) {
    if (r.archived) continue;
    const dir = projectOf(r);
    const p = out.get(dir) ?? { dir, roots: [], lastAt: 0 };
    p.roots.push(r);
    p.lastAt = Math.max(p.lastAt, r.updatedAt);
    out.set(dir, p);
  }
  return [...out.values()].sort((a, b) => b.lastAt - a.lastAt || a.dir.localeCompare(b.dir));
}
