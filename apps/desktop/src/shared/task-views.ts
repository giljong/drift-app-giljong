/**
 * The same tasks seen as a board of stages, a timeline or a chain of AIs.
 * Everything here is worked out from what the engine recorded: no progress is
 * estimated and nothing is drawn beyond now.
 */
import { projectOf, isFinished, isQaRole, needsUser, type Task } from "./task-core";

export const STAGES = ["need", "waiting", "working", "checking", "finished"] as const;
export type Stage = (typeof STAGES)[number];

type Fam = Task[];

/** Where a piece of work stands for the person who asked for it. What needs them comes before everything else. */
export function stageOf(root: Task, family: Fam): Stage {
  if (isFinished(root.status) && root.status !== "failed") return "finished";
  // A part that failed is its lead's to deal with, as long as that is at it.
  if (family.some((x) => needsUser(x) && (x.id === root.id || x.status === "waiting" || (root.session !== "working" && !isFinished(x.status))))) return "need";
  if (root.status === "checking") return "checking";
  // `waiting` is left for another AI or a limit that ends by itself.
  if (root.status === "queued" || root.status === "paused" || root.hold?.auto) return "waiting";
  return "working";
}

export type WorkFilter = { text: string; project: string; ended: boolean };

export function matches(root: Task, family: Fam, f: WorkFilter): boolean {
  if (root.archived) return false;
  if (!f.ended && isFinished(root.status) && root.status !== "failed") return false;
  if (f.project && projectOf(root) !== f.project) return false;
  const words = f.text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const all = family.map((x) => `${x.id} ${x.title} ${x.goal} ${x.worktree?.branch ?? ""}`).join(" ").toLowerCase();
  return words.every((w) => all.includes(w));
}

/** `need` also covers a stop with an error: both wait for a person. */
export type Span = { from: number; to: number; kind: "work" | "check" | "need" | "rest" };
const SPAN: Record<string, Span["kind"]> = { running: "work", delegated: "work", checking: "check", waiting: "need", blocked: "need", failed: "need", queued: "rest", paused: "rest" };

/** What a task was doing when, from its recorded status changes. */
export function spansOf(x: Task, now: number): Span[] {
  const marks = x.events.filter((e) => e.type.startsWith("status:")).map((e) => ({ at: e.at, status: e.type.slice(7) }));
  if (!marks.length) {
    if (x.startedAt === undefined) return [];
    marks.push({ at: x.startedAt, status: x.finishedAt === undefined ? x.status : "running" });
    if (x.finishedAt !== undefined) marks.push({ at: x.finishedAt, status: "done" });
  }
  const out: Span[] = [];
  marks.forEach((m, i) => {
    const kind = SPAN[m.status];
    if (!kind) return;
    const to = marks[i + 1]?.at ?? now;
    const last = out.at(-1);
    if (last && last.kind === kind && last.to === m.at) last.to = to;
    else if (to > m.at) out.push({ from: m.at, to, kind });
  });
  return out;
}

/** Who follows whom: the lead, then the work it handed out by what each part waits for, then the reviewers. */
export function chainOf(root: Task, family: Fam): Task[][] {
  const parts = family.filter((x) => x.id !== root.id && !isQaRole(x.role));
  const depth = new Map<string, number>();
  const of = (x: Task, seen: string[]): number => {
    const known = depth.get(x.id);
    if (known !== undefined) return known;
    // A circle cannot run; it must not hang the window either.
    const before = seen.includes(x.id) ? [] : x.dependsOn.map((id) => parts.find((p) => p.id === id)).filter((p): p is Task => Boolean(p));
    const n = before.length ? 1 + Math.max(...before.map((p) => of(p, [...seen, x.id]))) : 0;
    depth.set(x.id, n);
    return n;
  };
  const levels: Task[][] = [];
  for (const x of parts) (levels[of(x, [])] ??= []).push(x);
  const reviewers = family.filter((x) => isQaRole(x.role));
  return [[root], ...levels.filter(Boolean), ...(reviewers.length ? [reviewers] : [])];
}
