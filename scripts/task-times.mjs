#!/usr/bin/env node
/**
 * 업무 기록(state.json)에서 시간이 어디에 쓰였는지 나눠 보여 준다. 읽기만 한다.
 *
 *   node scripts/task-times.mjs [state.json] [업무 id ...] [--json] [--since=ms] [--until=ms]
 *
 * 총괄 업무의 상태 기록만으로 나누므로 칸이 서로 겹치지 않고, 합이 전체와 같다.
 * 기록에 없는 시간은 추정하지 않는다. 기록이 잘려 나간 업무는 "일부"로 표시한다.
 */
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2).filter((a) => a !== "--json" && !/^--(since|until)=/.test(a));
const since = Number(process.argv.find(a => a.startsWith("--since="))?.slice(8) ?? 0);
const until = Number(process.argv.find(a => a.startsWith("--until="))?.slice(8) ?? Infinity);
if (!(since >= 0 && until > since)) throw new Error("시작·종료 시각은 밀리초 단위로 입력하세요.");
const span = (a, b) => Math.max(0, Math.min(b, until) - Math.max(a, since));
const file = args[0]?.endsWith(".json") ? args.shift() : path.join(os.homedir(), "Library/Application Support/Drift Workspace/drift/tasks/state.json");
const { tasks } = JSON.parse(readFileSync(file, "utf8"));
const isQa = (t) => t.role.startsWith("qa-");
const min = (ms) => Math.round(ms / 6000) / 10;

function timesOf(root) {
  const out = { ai: 0, delegated: 0, user: 0, limit: 0, queue: 0, checks: 0, review: 0, rest: 0 };
  let at = root.createdAt;
  let on = "queue";
  let limited = false;
  for (const e of root.events) {
    const next =
      e.type === "error:limit" ? ((limited = true), null)
      : e.type === "qa:start" ? "review"
      : e.type === "status:waiting" ? (limited ? "limit" : "user")
      : { "status:running": "ai", "status:delegated": "delegated", "status:checking": "checks", "status:queued": "queue", "status:paused": "user", "status:blocked": "user", "status:done": "rest", "status:failed": "rest", "status:cancelled": "rest" }[e.type];
    if (!next) continue;
    if (next !== "limit" && next !== "user") limited = false;
    out[on] += span(at, e.at);
    [at, on] = [e.at, next];
  }
  if (on !== "rest") out[on] += span(at, root.finishedAt ?? root.updatedAt);
  return out;
}

const rows = tasks.filter((t) => t.id === t.rootId && (!args.length || args.includes(t.id))).map((root) => {
  const kids = tasks.filter((t) => t.rootId === root.id && t.id !== root.id);
  const reviews = kids.filter((t) => t.role === "review");
  const sum = (xs) => xs.reduce((n, t) => n + t.activeMs, 0);
  const steps = root.qa.flatMap(r => r.verify?.steps ?? []).filter(s => s.finishedAt >= since && s.queuedAt < until);
  const messages = (root.outbox ?? []).filter(m => m.kind === "instruction" && m.at >= since && m.at < until);
  const phases = {
    instructions: (root.addenda ?? []).filter(a => a.at >= since && a.at < until).length,
    checksMs: steps.filter(s => s.startedAt).map(s => ({ wait: span(s.queuedAt, s.startedAt), run: span(s.startedAt, s.finishedAt), reused: !!s.reused })),
    dispatchMs: messages.filter(m => m.sentAt && m.acknowledgedAt && m.acknowledgedAt < until)
      .map(m => ({ queue: m.sentAt - m.at, toSession: m.acknowledgedAt - m.sentAt })),
  };
  return {
    id: root.id,
    mode: root.mode ?? "-",
    status: root.status,
    ...Object.fromEntries(Object.entries(timesOf(root)).map(([k, v]) => [k, min(v)])),
    ...phases,
    ...((since || until !== Infinity) ? { whole: false, sessions: undefined } : {
    // 겹쳐서 일한 시간. 위의 칸과 더하지 않는다.
    leadWork: min(root.activeMs),
    partWork: min(sum(kids.filter((t) => !isQa(t) && t.role !== "review"))),
    leadReviews: reviews.reduce((n, t) => n + t.events.filter((e) => e.type === "reported").length, 0),
    leadReviewWork: min(sum(reviews)),
    driftReviews: root.qa.filter((r) => r.kinds.length).length,
    driftReviewWork: min(sum(kids.filter(isQa))),
    sessions: 1 + kids.length,
    whole: root.events[0]?.type === "created",
    }),
  };
});

if (process.argv.includes("--json")) console.log(JSON.stringify(rows, null, 1));
else {
  console.log("분 단위. AI·하위·사용자·한도·대기열·검사·검수·쉼은 겹치지 않는다. 쉼은 끝난 뒤 다음 지시까지다.");
  console.table(Object.fromEntries(rows.map((r) => [r.id + (r.whole ? "" : " (일부)"), {
    방식: r.mode, 상태: r.status, "총괄 AI": r.ai, "하위 기다림": r.delegated, 사용자: r.user, 한도: r.limit, 대기열: r.queue, "프로젝트 검사": r.checks, "Drift 검수": r.review, 쉼: r.rest,
    "추가 지시": r.instructions,
    ...(r.sessions ? { "세션": r.sessions, "총괄이 시킨 검수(회/분)": `${r.leadReviews}/${r.leadReviewWork}`, "Drift 검수(회/분)": `${r.driftReviews}/${r.driftReviewWork}` } : {}),
  }])));
}
