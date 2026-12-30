/**
 * How the AIs of a task work together, worked out from what the engine recorded: who gave what to whom, asked,
 * answered, handed over, checked and sent back. Nothing is guessed: what was not recorded is not here.
 */
import { couldNotRun, isQaRole, qaRole, roundDefects, type QaKind, type Task } from "./task-core";
import { chainOf } from "./task-views";

export const MOVES = ["request", "delegate", "input", "question", "answer", "message", "result", "review", "verdict", "defects", "takeover", "final"] as const;
export type MoveKind = (typeof MOVES)[number];
/** What a reader looks for: work given, words between AIs, results, checking. */
export const MOVE_GROUPS = { work: ["request", "delegate", "input", "takeover"], talk: ["question", "answer", "message"], result: ["result", "final"], check: ["review", "verdict", "defects"] } as const satisfies Record<string, readonly MoveKind[]>;
export type MoveGroup = keyof typeof MOVE_GROUPS;
export const groupOf = (k: MoveKind): MoveGroup => (Object.keys(MOVE_GROUPS) as MoveGroup[]).find((g) => (MOVE_GROUPS[g] as readonly string[]).includes(k))!;

/** `from`, `to`: "user" or a task id. */
export type Move = {
  key: string;
  at: number;
  kind: MoveKind;
  from: string;
  to: string;
  text: string;
  /** Verdict, and for a question whether it is still open. */
  state?: "pass" | "fail" | "open" | "unclear" | "error";
  /** An answer nobody gave: the AI was free to settle it. */
  auto?: true;
  /** The round of review it belongs to. */
  round?: number;
};

const ORDER: Record<MoveKind, number> = Object.fromEntries(MOVES.map((k, i) => [k, i])) as Record<MoveKind, number>;

export function movesOf(root: Task, family: readonly Task[]): Move[] {
  const out: Move[] = [];
  const all = family.filter((x) => x.rootId === root.id);
  const has = (id: string): boolean => id === "user" || all.some((x) => x.id === id);
  const add = (m: Omit<Move, "key">): void => { if (has(m.from) && has(m.to)) out.push({ ...m, key: `${m.kind}:${m.from}:${m.to}:${m.at}:${m.round ?? ""}` }); };

  add({ at: root.createdAt, kind: "request", from: "user", to: root.id, text: root.goal });
  for (const x of all) {
    // What the user answered stands with its question.
    const answers = new Set(x.questions.map((q) => q.answeredAt).filter(Boolean));
    for (const a of x.addenda) if (!answers.has(a.at)) add({ at: a.at, kind: "request", from: "user", to: x.id, text: a.text });
    for (const q of x.questions) {
      add({ at: q.at, kind: "question", from: q.from, to: q.to, text: q.text, ...(q.answer ? {} : { state: "open" as const }) });
      if (q.answer && q.answer !== "-" && q.answeredAt) add({ at: q.answeredAt, kind: "answer", from: q.to, to: q.from, text: q.answer, ...(q.by === "ai" ? { auto: true as const } : {}) });
    }
    for (const m of x.outbox ?? []) if (m.from !== "drift" && m.from !== "user" && (m.kind === "note" || (m.kind === "answer" && !x.questions.some((q) => q.to === m.from && q.answer && m.text.includes(q.answer))))) add({ at: m.at, kind: "message", from: m.from, to: x.id, text: m.text.replace(/^\[Drift\] Message from [^\n]*\n/, "") });
    for (const h of x.handoffs) add({ at: h.at, kind: "takeover", from: x.id, to: x.id, text: `${h.from.profileId}|${h.to.profileId}|${h.reason}` });
    if (x.id === root.id || isQaRole(x.role)) continue;
    add({ at: x.createdAt, kind: "delegate", from: root.id, to: x.id, text: x.goal });
    if (x.startedAt !== undefined) for (const d of x.dependsOn) add({ at: x.startedAt, kind: "input", from: d, to: x.id, text: "" });
    for (const e of x.events) if (e.type === "reported") add({ at: e.at, kind: "result", from: x.id, to: root.id, text: e.text });
  }
  for (const r of root.qa) {
    const who = (k: QaKind): Task | undefined => all.find((x) => x.role === qaRole(k));
    for (const k of r.kinds) {
      const x = who(k);
      if (!x) continue;
      add({ at: r.startedAt, kind: "review", from: root.id, to: x.id, text: "", round: r.n });
      const res = r.results[k];
      const said = root.events.find((e) => e.at >= r.startedAt && e.type.startsWith(`qa:${k}:`)) ?? x.events.find((e) => e.at >= r.startedAt && e.type.startsWith(`qa:${k}:`));
      if (res) add({ at: said?.at ?? r.finishedAt ?? r.startedAt, kind: "verdict", from: x.id, to: root.id, text: res.summary, state: couldNotRun(res) ? "error" : res.verdict === "pass" ? "pass" : res.verdict === "fail" ? "fail" : "unclear", round: r.n });
    }
    // Sent back to be fixed, which is not the same as having been found.
    const next = root.qa.find((k) => k.n === r.n + 1)?.startedAt ?? Infinity;
    const back = r.verdict === "fail" && root.outbox?.find((m) => m.kind === "defects" && m.at >= (r.finishedAt ?? r.startedAt) && m.at < next);
    // Each reviewer's own.
    if (back) for (const k of r.kinds) {
      const found = roundDefects(r).filter((d) => d.kind === k);
      if (found.length) add({ at: back.at, kind: "defects", from: who(k)?.id ?? "", to: root.id, text: found.map((d) => d.title).join("\n"), round: r.n });
    }
  }
  for (const e of root.events) if (e.type === "status:done") add({ at: e.at, kind: "final", from: root.id, to: "user", text: e.text === "answered" ? "" : (root.finishedAt === e.at ? root.report?.summary : undefined) ?? "" });
  return out.sort((a, b) => a.at - b.at || ORDER[a.kind] - ORDER[b.kind]);
}

/** Everything from one thing the user asked for to the next; the newest is what goes on now. */
export type Chapter = { at: number; ask: Move; moves: Move[] };
export function chaptersOf(root: Task, moves: readonly Move[]): Chapter[] {
  const out: Chapter[] = [];
  for (const m of moves) {
    if (m.kind === "request" && m.to === root.id) out.push({ at: m.at, ask: m, moves: [] });
    else out.at(-1)?.moves.push(m);
  }
  return out;
}

export type Link = { from: string; to: string; kind: "delegate" | "input" | "review" | "defects" };
/** Who stands where: the lead, the parts in the order they wait for each other, the reviewers. */
export type TeamMap = { columns: string[][]; links: Link[] };
export function teamMap(root: Task, family: readonly Task[]): TeamMap {
  const alive = family.filter((x) => x.rootId === root.id && (x.status !== "cancelled" || x.id === root.id));
  const columns = chainOf(root, alive).map((c) => c.map((x) => x.id));
  const links: Link[] = [];
  for (const x of alive) {
    if (x.id === root.id) continue;
    if (isQaRole(x.role)) {
      links.push({ from: root.id, to: x.id, kind: "review" });
      const r = [...root.qa].reverse().find((k) => k.results[x.role.slice(3) as QaKind]);
      if (r?.results[x.role.slice(3) as QaKind]?.verdict === "fail" && root.outbox?.some((m) => m.kind === "defects" && m.at >= (r.finishedAt ?? r.startedAt))) links.push({ from: x.id, to: root.id, kind: "defects" });
      continue;
    }
    const before = x.dependsOn.filter((d) => alive.some((o) => o.id === d));
    if (!before.length) links.push({ from: root.id, to: x.id, kind: "delegate" });
    for (const d of before) links.push({ from: d, to: x.id, kind: "input" });
  }
  return { columns, links };
}
