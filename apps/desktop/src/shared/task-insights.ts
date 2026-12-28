import { isQaRole, projectOf, type Task, type QaRound } from "./task-core.js";
import { timesOf } from "./task-standing.js";

type RecordView = Omit<Task, "baseline" | "reviewed">;

function firstResult(q?: QaRound) {
  if (!q) return "unknown";
  if (q.stopped) return "stopped";
  if (q.moved) return "unknown";
  if (q.verdict === "skipped") return "skipped";
  if (!q.kinds.length || !q.finishedAt) return "unknown";
  const results = q.kinds.map(k => q.results[k]?.verdict);
  if (q.verdict === "pass" && results.every(v => v === "pass")) return "pass";
  if (q.verdict === "fail" && results.includes("fail")) return "fail";
  return "unknown";
}

/** Whole families active in the period. Never prorate a lifetime cost across dates. */
export function insights(tasks: RecordView[], estimates: Record<string, number>, dir: string, since: number, now: number) {
  const families = new Map<string, RecordView[]>();
  for (const x of tasks) {
    const members = families.get(x.rootId) ?? [];
    members.push(x);
    families.set(x.rootId, members);
  }
  let usd = 0, priced = 0, eligible = 0;
  const workedBy = new Map<string, number>();
  const included = new Set<string>();
  const quality = new Map<string, { pass: number; fail: number; skipped: number; stopped: number; unknown: number }>();
  const details = [];
  for (const root of tasks) {
    if (root.id !== root.rootId || (dir && projectOf(root) !== dir)) continue;
    const all = families.get(root.id)!;
    if (!all.some(x => x.updatedAt >= since || (x.startedAt != null && x.finishedAt == null))) continue;
    let work = 0, approvals = 0, questions = 0, decisions = 0, limit: number | undefined = 0;
    let success = 0, failed = 0, unknown = 0;
    const models = new Set<string>();
    for (const x of all) {
      included.add(x.id);
      const time = timesOf(x, now);
      work += time.worked;
      if (limit !== undefined) limit = time.parts ? limit + time.parts.limit : undefined;
      if (x.sessions.length || estimates[x.id] !== undefined) {
        eligible++;
        if ((!since || x.createdAt >= since) && estimates[x.id] != null) {
          usd += estimates[x.id]!;
          priced++;
        }
      }
      const workers = new Set(x.sessions.filter(s => !s.blank).map(s => [s.agent, s.model].filter(Boolean).join(" / ")));
      if (!workers.size && time.worked) workers.add([x.agent, x.model].filter(Boolean).join(" / "));
      if (!isQaRole(x.role)) for (const name of workers) models.add(name);
      if (time.worked) {
        // Legacy sessions have no per-session timer. Attribute mixed history only to the joint group.
        const name = workers.size === 1 ? [...workers][0]! : "joint";
        workedBy.set(name, (workedBy.get(name) ?? 0) + time.worked);
      }
      const pending = new Map<string, number>();
      for (const e of x.events) {
        if (!e.decisionId) continue;
        if (e.type === "approval:asked") pending.set(e.decisionId, e.at);
        const start = pending.get(e.decisionId);
        if (start === undefined || start > e.at) continue;
        if (e.type === "decided") questions += e.at - start;
        else if (e.type === "approval:allow" || e.type === "approval:deny") approvals += e.at - start;
        else continue;
        decisions++;
        pending.delete(e.decisionId);
      }
      for (const q of x.questions) {
        if (q.to !== "user" || q.by === "ai" || q.answeredAt == null || q.answeredAt < q.at) continue;
        decisions++;
        questions += q.answeredAt - q.at;
      }
      failed += x.failedTransfers ?? 0;
      for (const h of x.handoffs) {
        if (h.delivered && h.workStartedAt != null && h.workStartedAt >= h.at) success++;
        else unknown++;
      }
    }
    const rounds = root.qa.filter(q => q.kinds.length && q.verdict !== "skipped");
    const result = firstResult(rounds[0] ?? root.qa.find(q => q.verdict === "skipped"));
    const key = models.size > 1 ? "joint" : [...models][0] ?? "unknown";
    const group = quality.get(key) ?? { pass: 0, fail: 0, stopped: 0, skipped: 0, unknown: 0 };
    group[result]++;
    quality.set(key, group);
    details.push({ id: root.id, title: root.title, key, elapsed: root.startedAt == null ? undefined : timesOf(root, now).whole,
      work, approvals, questions, decisions, limit, retries: Math.max(0, rounds.length - 1),
      attempts: success + failed + unknown, success, failed, unknown });
  }
  return { quality, details, usd, priced, eligible, workedBy, included };
}
