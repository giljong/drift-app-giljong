/** Task state → words and colours, shared by cards, list, drawer and the phone (electron/mobile/view.ts). */
import { askOf, isPermission, type Decision, type DecisionOption } from "../shared/decisions.js";
import { AGENT_NAMES, checksOutcome, couldNotRun, isFinished, isQaRole, qaKindOf, roundDefects, type GitStanding, type LocalVerify, type QaReport, type QaRound, type Task, type TaskAgent } from "../shared/task-core.js";
import { roundState, timesOf, type RoundState, type Standing } from "../shared/task-standing.js";
import { getLocale, t } from "./i18n.js";

export const esc = (s: string): string =>
  String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export const agentName = (a: TaskAgent): string => AGENT_NAMES[a];

/** What counts now, whose limit that is, what was refused and what to do about it. The same words on the phone. */
export function gitSummary(x: Pick<Task, "events">, g: GitStanding): string {
  const name = (level: string): string => t(`task.opt.git.${level}`);
  const events = new Map<string, string>();
  for (const e of x.events) {
    // What an earlier limit refused says nothing about this one; the record of the task keeps it.
    if (e.type === "git:set") for (const k of events.keys()) if (k.startsWith("git:blocked") && !k.endsWith("protected")) events.delete(k);
    if (e.type === "git:blocked" || e.type === "git:observed") events.set(e.type + e.text, eventText(e));
  }
  return [
    t("task.git.now", { level: name(g.now ?? g.level) }),
    g.now ? t("task.git.next", { level: name(g.level) }) : "",
    t(`task.git.cap.${g.by}`, { level: name(g.cap) }),
    ...events.values(),
    t("task.git.unknown"),
    t("task.git.partly"),
  ].filter(Boolean).join("\n");
}
/** A refusal the user has not answered yet, by another limit or by keeping this one. */
export const gitOpen = (x: Pick<Task, "events">): boolean =>
  [...x.events].reverse().find((e) => ["git:set", "git:kept"].includes(e.type) || (e.type === "git:blocked" && e.text !== "protected"))?.type === "git:blocked";

export type Tone = "work" | "review" | "need" | "bad" | "ok" | "rest";

/** `need` = the user has to act; the only colour that asks for attention. */
export function statusTone(x: Pick<Task, "status" | "waitingFor" | "hold">): Tone {
  switch (x.status) {
    case "running":
    case "delegated":
      return "work";
    case "checking":
      return "review";
    case "waiting":
      return x.waitingFor === "peer" || x.hold?.auto ? "rest" : "need";
    case "failed":
    case "blocked":
      return "bad";
    case "done":
      return "ok";
    default:
      return "rest";
  }
}

export function statusText(x: Pick<Task, "status" | "waitingFor" | "statusReason" | "hold">): string {
  if (x.hold?.auto) return t("task.wait.reset");
  if (x.status === "waiting" && x.statusReason?.startsWith("attention:")) {
    const ask = askOf(x.statusReason.slice(10));
    if (!isPermission(ask)) return t(ask === "question" ? "task.wait.question" : "task.wait.session");
  }
  if (x.status === "done" && x.statusReason === "answered") return t("task.status.answered");
  return x.status === "waiting" ? t(`task.wait.${x.waitingFor ?? "approval"}`) : t(`task.status.${x.status}`);
}

/** The session in words that say what it rests for; nothing where the state says it all. */
export function sessionText(x: Pick<Task, "status" | "session">): string {
  // Paused or not begun, that there is no session says nothing new.
  if (isFinished(x.status) || x.status === "paused" || x.status === "queued" || (x.status === "waiting" && x.session === "closed")) return "";
  if (x.session !== "idle") return t(`task.session.${x.session}`);
  if (x.status === "delegated") return t("task.session.forParts");
  if (x.status === "checking") return t("task.session.forCheck");
  return x.status === "running" ? t("task.session.idle") : "";
}

type Said = { text: string; tone: Tone };
/** They did not pass, whether they found something or could not run: `checksOutcome` tells which. */
export const verifyFailed = (r: QaRound): boolean => ["fail", "error"].includes(checksOutcome(r.verify));
const checksTone = (o: string): Tone => (o === "pass" ? "ok" : o === "fail" ? "bad" : o === "error" ? "need" : "rest");
/** The project's own checks of a round: what they came to, and why. */
export function checksSaid(v: LocalVerify): Said & { why: string } {
  const o = checksOutcome(v);
  return { text: t(`task.verdict.${o}`), tone: checksTone(o), why: o === "error" && v.summary ? troubleText(v.summary) : v.summary };
}
type Checked = Pick<Task, "status" | "qa" | "qaStale" | "qaLater" | "addenda" | "statusReason" | "requirementRevision" | "checkSteps">;

export function reviewPending(x: Checked): boolean {
  const last = x.qa.at(-1);
  return !!last && (x.statusReason === "fixing" || (x.requirementRevision ?? 0) > (last.requirementRevision ?? 0) ||
    (!!last.verdict && (x.qaStale || outdated(x))));
}

function checkStatus(x: Checked): string {
  const steps = x.checkSteps;
  if (!steps?.length) return t("task.step.queued");
  const state = (["running", "queued", "timeout", "error", "failed", "passed", "skipped"] as const)
    .find(status => steps.some(step => step.status === status));
  return t("task.step." + state);
}
/** The last review is about a result that is being changed again. */
const outdated = (x: Checked): boolean => Boolean(x.qa.length) && roundState(x, x.qa.at(-1)!) === "earlier";
/** Checking has begun and there is no new round yet: the last verdict is about older work. */
export const preparing = (x: Pick<Task, "status" | "qa">): boolean => x.status === "checking" && (!x.qa.length || Boolean(x.qa.at(-1)!.verdict));
/** What a review came to. One without a verdict goes on only while its task does, and no later one has begun. */
export const verdictOf = (x: Pick<Task, "status" | "qa">, r: QaRound): string => (r.stopped ? "stopped" : r.verdict) ?? (isFinished(x.status) || x.status === "paused" || r.n !== x.qa.at(-1)?.n ? "stopped" : "running");
/** Automatic checks may still be running while a reviewer reads the code. */
export const checkingNow = (x: Checked): boolean => preparing(x) || (x.status === "checking" && !!x.qa.at(-1)?.checksPending);
export function kindVerdictOf(x: Pick<Task, "status" | "qa">, r: QaRound, k: QaRound["kinds"][number]): string {
  if (r.carried.includes(k)) return "carried";
  if (r.results[k]) return r.results[k]!.verdict;
  if (r.checksPending && k !== "func" && verdictOf(x, r) === "running") return "waitChecks";
  return r.verdict && !r.stopped ? "unverified" : verdictOf(x, r);
}
/** Every check of the current round by itself: the project's own, and each reviewer's. */
export function checksOf(x: Checked): Array<Said & { name: string }> {
  if (preparing(x)) return [{ name: t("task.qa.verify"), text: checkStatus(x), tone: "review" }];
  const r = x.qa.at(-1);
  if (!r || reviewPending(x) || (r.verdict === "skipped" && !verifyFailed(r))) return [];
  const v = r.verify;
  return [
    ...(checkingNow(x) ? [{ name: t("task.qa.verify"), text: checkStatus(x), tone: "review" as Tone }] : []),
    ...(v && v.status !== "skipped" ? [{ name: t("task.qa.verify"), text: ((s) => `${s.text}${v.status === "passed" ? "" : `: ${s.why}`}`)(checksSaid(v)), tone: checksSaid(v).tone }] : []),
    ...[...r.carried, ...r.kinds].map((k) => {
      const s = kindVerdictOf(x, r, k);
      return { name: t(`task.role.qa-${k}`), text: t(`task.verdict.${s}`), tone: verdictTone(s) };
    }),
  ];
}
/** What a verdict alone would hide: small defects and what nobody could check. */
export function qaNotes(x: Checked): string {
  if (preparing(x) || reviewPending(x)) return "";
  const all = Object.values(x.qa.at(-1)?.results ?? {});
  const last = x.qa.at(-1);
  const found = last ? roundDefects(last) : [];
  const open = all.reduce((n, k) => n + (k?.unverified.length ?? 0), 0);
  return [
    found.length ? t(found.every((d) => d.severity === "low") ? "task.qa.minor" : "task.qa.found", { n: String(found.length) }) : "",
    open ? t("task.qa.open", { n: String(open) }) : "",
  ].filter(Boolean).join(" · ");
}
/** The later tasks whose passed review was about the files as they are now. */
export const laterBy = (x: Pick<Task, "qaStale" | "qaLater">): string => (x.qaStale ? (x.qaLater ?? []).join(", ") : "");
/** A review in a few words for lists. A pass does not hide what stands next to it. */
export function qaShort(x: Checked): Said | null {
  if (preparing(x)) return { text: `${t("task.sec.qa")} ${t("task.verdict.running")}`, tone: "review" };
  const r = x.qa.at(-1);
  // Not the user's turn: an AI can look again. Never looked at is something else than looked at too early.
  if (r?.verdict === "skipped" && x.qaStale && !outdated(x)) return { text: t("task.qa.unseen"), tone: "review" };
  if (reviewPending(x) && !x.qaStale && !r?.stopped) return { text: t("task.follow.pending"), tone: "review" };
  // A later task had these files reviewed: nothing is left to do here.
  if (r?.verdict && laterBy(x) && !outdated(x)) return { text: t("task.qa.later", { by: laterBy(x) }), tone: "rest" };
  if (r?.verdict && x.qaStale && !outdated(x)) return { text: t("task.qa.again"), tone: "review" };
  // Nobody reviewed it, and still its own checks have failed.
  if (r?.verdict === "skipped" && verifyFailed(r) && !outdated(x)) return { text: `${t("task.qa.verify")} ${checksSaid(r.verify!).text}`, tone: "need" };
  if (!r || r.verdict === "skipped" || outdated(x)) return null;

  const v = verdictOf(x, r);
  const bad = verifyFailed(r);
  return {
    text: [`${t("task.sec.qa")} ${t(`task.verdict.${v}`)}`, bad ? `${t("task.qa.verify")} ${checksSaid(r.verify!).text}` : "", qaNotes(x)].filter(Boolean).join(" · "),
    tone: bad && verdictTone(v) !== "bad" ? "need" : verdictTone(v),
  };
}

export type Review = {
  /** Automatic checks, the independent AI, the user: three different things that "reviewed" could mean. */
  rows: Array<Said & { name: string }>;
  /** The outcome in a few words, for who reads nothing else. */
  title: string;
  tone: Tone;
  /** What the reviewers found, while it is not fixed. */
  defects: string[];
  /** What the state means and who does something about it. */
  next: string;
  /** "again": an AI can review what is there now. */
  ask: "again" | "first" | "";
  /** Later tasks had the changed files reviewed: another review is possible, and not needed. */
  later: boolean;
  /** Files that changed after the review, as far as they were noted. */
  changed: string;
  /** What no AI could check, in its own words. */
  open: string[];
};
/**
 * Where the check of a task stands, told apart by who checks. All of it from its rounds, report and events.
 * `asked`: something of it waits for the user, such as the question of a reviewer; the task itself does not show that.
 */
export function reviewOf(x: Checked & Pick<Task, "waitingFor" | "report" | "events" | "hold">, asked = false): Review | null {
  const r = x.qa.at(-1);
  if (!r && x.status !== "checking") return null;
  const running = preparing(x) || (x.status === "checking" && !r?.verdict);
  const old = (outdated(x) || (!x.qaStale && reviewPending(x))) && !running;
  const stale = Boolean(x.qaStale) && !old && !running;
  const later = stale ? laterBy(x) : "";
  const seen = Boolean(r && (r.kinds.length || r.carried.length));
  const v = r?.verdict;
  const checks = ((): Said => {
    if (checkingNow(x)) return { text: checkStatus(x), tone: "review" };
    const k = r?.verify?.status;
    if (!k || k === "skipped") return { text: t(k === "skipped" && !stale && !old ? "task.step.skipped" : "task.review.notRun"), tone: "rest" };
    const { text, tone } = checksSaid(r!.verify!);
    const s: Said = { text, tone };
    return stale || old ? { text: t("task.review.old", { text: s.text }), tone: "rest" } : s;
  })();
  const ai = ((): Said => {
    if (running && r?.checksPending && r.results.func) return { text: t("task.verdict.waitChecks"), tone: "review" };
    if (running) return { text: preparing(x) ? t("task.status.queued") : t("task.verdict.running"), tone: "review" };
    if (v === "skipped" && !old && !stale && !verifyFailed(r!)) return { text: t("task.verdict.skipped"), tone: "rest" };
    if (!seen || v === "skipped") return { text: t("task.review.notDone"), tone: "rest" };
    // Stopped or given up in the middle of it: there is no result, not even an older one.
    if (verdictOf(x, r!) === "stopped") return { text: t("task.review.stopped"), tone: "rest" };
    if (x.statusReason === "fixing") return { text: t("task.follow.pending"), tone: "review" };
    if (old) return { text: t("task.review.onlyEarlier"), tone: "rest" };
    if (stale) return v === "pass" && !later ? { text: t("task.review.void"), tone: "review" } : { text: t("task.review.old", { text: t(`task.verdict.${v}`) }), tone: "rest" };
    return v === "fail" ? { text: t("task.review.fail"), tone: "bad" } : { text: t(`task.verdict.${v!}`), tone: verdictTone(v!) };
  })();
  const asks = !isFinished(x.status) && x.status !== "paused" && (asked || (x.status === "waiting" && x.waitingFor !== "peer" && !x.hold?.auto));
  const open = old || running ? [] : [...new Set([...(x.report?.unverified ?? []), ...Object.values(r?.results ?? {}).flatMap((k) => k?.unverified ?? [])])];
  const user: Said = asks ? { text: t("task.review.user.now"), tone: "need" } : open.length ? { text: t("task.review.user.some", { n: String(open.length) }), tone: "rest" } : { text: t(isFinished(x.status) ? "task.review.user.no" : "task.review.user.later"), tone: "rest" };
  const next = asks ? "user" : x.status === "cancelled" ? "" : x.status === "paused" ? (v === "fail" && !old && !stale ? "pausedFail" : "paused") : running ? "running" : x.statusReason === "fixing" ? "fixing" : old ? "again" : later ? "later" : stale ? (v === "skipped" ? "staleSkip" : v === "pass" ? "stalePass" : "staleOther") : v === "pass" && r?.kinds.length ? "pass" : "";
  const says = next === "stalePass" || next === "staleOther" ? "stale" : next || (r && verdictOf(x, r) === "stopped" ? "stopped" : seen && v && v !== "skipped" ? (v === "fail" ? "fail" : v === "pass" ? "pass" : v === "error" ? "error" : "unsure") : "none");
  return {
    title: t(`task.review.title.${says}`),
    defects: v === "fail" && !old && !stale && !running && r ? roundDefects(r).map((d) => d.title) : [],
    tone: ({ user: "need", running: "review", fixing: "review", again: "review", stale: "review", staleSkip: "review", pass: r && verifyFailed(r) ? checksSaid(r.verify!).tone : "ok", fail: "bad", pausedFail: "bad", unsure: "need", error: "need" } as Record<string, Tone>)[says] ?? "rest",
    rows: [{ name: t("task.review.checks"), ...checks }, { name: t("task.review.ai"), ...ai }, { name: t("task.review.user"), ...user }],
    next: next === "running" && preparing(x) ? t(x.checkSteps?.length ? "task.review.next.checks" : "task.review.next.preparing")
      : next ? t(`task.review.next.${next}`, { by: later }) : v === "skipped" ? t(`task.qaWhy.${r!.reason}`) : "",
    later: Boolean(later),
    ask: x.status === "done" && x.report && stale && !later ? (seen && v !== "skipped" ? "again" : "first") : "",
    changed: stale ? ([...x.events].reverse().find((e) => /^qa:(stale|moved|missed)$/.test(e.type))?.text ?? "") : "",
    open,
  };
}

/** What is wrong with a review, in one line. */
export function checkLine(v: Review | null): string {
  const files = (v?.changed ?? "").split(", ").filter(Boolean);
  return v?.defects[0] ?? (files.length ? t("task.review.changed", { list: files.slice(0, 2).join(", ") }) : v?.next ?? "");
}

/** The same with each reviewer by itself, as long as what they said is about the result as it is now. */
export function reviewTiles(x: Checked, r: Review): Array<Said & { name: string }> {
  const ai = x.qaStale ? [] : checksOf(x).filter((k) => k.name !== t("task.qa.verify"));
  const [checks, any, user] = r.rows as [Review["rows"][number], Review["rows"][number], Review["rows"][number]];
  return [checks, ...(ai.length ? ai : [any]), user];
}

/** Which result a review is about, when that is not the one the task has now. */
export const roundStateText = (s: RoundState): string => (s === "now" || s === "running" ? "" : t(`task.qa.state.${s}`));
/** The commits a review was made of. */
export const versionLines = (r: Pick<QaRound, "target">): string[] =>
  (r.target ?? []).map((v) => [v.repo, v.branch, v.head ? v.head.slice(0, 7) : t("task.qa.noCommit"), v.dirty ? t("task.qa.dirty", { n: String(v.dirty) }) : ""].filter(Boolean).join(" · "));

/** Why it has not ended, in one line, and what ends it. Nothing for what the state alone says. */
export function standingText(s: Standing, nameOf: (x: Task) => string): { line: string; then: string } | null {
  const key = `task.stand.${s.code}`;
  const line = t(key, { who: s.by.length ? `${nameOf(s.by[0]!)}${s.by.length > 1 ? ` ${t("task.stand.more", { n: String(s.by.length - 1) })}` : ""}` : "" });
  const then = s.followUps && ["reviewing", "verifying", "working"].includes(s.code)
    ? t("task.follow.then", { n: String(s.followUps) }) : t(`${key}.then`);
  return line === key ? null : { line: line.replace(/: $/, ""), then };
}

export function verdictTone(v: string): Tone {
  if (v === "pass" || v === "carried") return "ok";
  if (v === "fail") return "bad";
  if (v === "running" || v === "waitChecks") return "review";
  return v === "skipped" || v === "stopped" ? "rest" : "need";
}

/** Everything that is not one of our codes: said without what it was. */
export const ON_PC = "on_pc";
/**
 * The reason without anything that was added to it for this computer's own screen: that can name folders and
 * other computers. Only our own codes go through: one word may be the name of a computer just as well.
 */
const CODES: ReadonlySet<string> = new Set(
  // Without words of their own here: states of the engine, and answers that the phone's app has words for.
  ("memory_full team_unknown team_account account_disabled bad_invite bad_login email_taken not_drift not_running offline signed_out sso_failed team_unavailable too_large " +
    "parent mode_later cancelled refused gone level code expired version file binary empty empty_goal too_long ai_signed_out attachment_missing attachment_unreadable attachment_too_big bad_address bad_request key_again lost no_base no_before no_folder " +
    "no_key_store no_preview no_reset_time no_session not_failed not_found not_paused not_queued not_usable nothing_to_accept nothing_to_fix other_reason parent_finished review_closed terminal_only " +
    "too_big too_many_tries unknown_action unknown_device unknown_option unknown_result unknown_state left_over submodule").split(" ")
);
export function bareReason(r: string): string {
  if (!r || /^dependency:[\w.]+$|^attention:(start|submit|prompt|typing|trust|hooks|dialog|question|unanswered)$|^dirty:\d+$|^windows_value\|[A-Za-z_]\w*$/.test(r)) return r;
  const ours = (c: string): boolean => CODES.has(c) || ["reason", "err", "reason.place"].some((k) => known(`task.${k}.${c}`) !== "");
  if (r.startsWith("attention:")) return "attention:prompt";
  if (r.startsWith("worktree: ")) return "worktree_failed";
  const at = /^(env|place):([a-z]+(?:_[a-z]+)*)(?=[|\s]|$)/.exec(r);
  if (at && r.startsWith("env:windows_value|")) return `env:${bareReason(r.slice(4))}`;
  if (at && ours(at[2]!)) return at[0];
  if (/^(env|place):\S/.test(r)) return `${r.slice(0, r.indexOf(":"))}:${ON_PC}`;
  const code = /^([a-z]+(?:_[a-z]+)*)(\||$)/.exec(r)?.[1];
  return code && ours(code) ? code : ON_PC;
}

/** One word, or words joined by "_" or ":": nothing a person wrote. */
const isCode = (s: string): boolean => /^[a-z][a-z0-9]*([_:][a-z0-9_:]+)?$/.test(s);
/** An error code of a button in words. A code without any is not shown; the log of the app has it. */
export function errorLine(error: string): string {
  return errorWords(error) || (isCode(error.split("|")[0]!.trim()) || /^(\w*Error\b|E[A-Z]{3,}\b)/.test(error) || !error.trim() ? t("task.err.unknown") : error);
}
/** "" when there are no words for it. */
export function errorWords(error: string): string {
  const m = /^dirty:(\d+)$/.exec(error);
  if (m) return t("task.err.dirty", { n: m[1]! });
  if (error.startsWith("place:")) return `${t("task.err.kept")} ${whyText(error)}`;
  const [code = "", ...text] = error.split("|");
  return known(`task.err.${code}`, { text: text.join("|") }).trim() || known(`task.reason.${code}`) || known(`task.new.${code}`);
}

/** A recorded reason in words, wherever it is shown. */
export const whyText = (reason: string, role: Task["role"] = "lead"): string => reasonText({ status: "queued", statusReason: reason, role });

/** What a reviewer found; for one that broke down, why. */
export const foundText = (r: Pick<QaReport, "verdict" | "summary">): string => (couldNotRun(r) ? troubleText(r.summary) : r.summary);
/** What the list beside a verdict is about: defects of the work, or what kept the reviewer from looking. */
export const foundTitle = (r: Pick<QaReport, "verdict">): string => t(couldNotRun(r) ? "task.sec.trouble" : "task.sec.defects");
/** Why a reviewer could not run: a code of ours in words, its own words as they are. */
export function troubleText(why: string): string {
  const own = known(`task.trouble.${why}`);
  if (own) return own;
  const s = whyText(why);
  return s === why ? errorLine(why) : s;
}

/** Why the task is where it is, in words. Codes come from electron/tasks/engine.ts. */
export function reasonText(x: Pick<Task, "status" | "statusReason" | "role" | "waitingFor" | "hold"> & Partial<Pick<Task, "report" | "agent">>): string {
  if (x.status === "waiting" && x.waitingFor === "limit") {
    const at = x.hold?.resetsAt;
    return at ? t(x.hold?.auto ? "task.hold.auto" : "task.hold.reset", { time: clockTime(at) }) : t("task.hold.unknown");
  }
  if (x.statusReason === "answered") return "";
  if (x.status === "waiting" && x.waitingFor === "account") return t("task.hold.account", { text: x.hold?.text ?? "" });
  const r = x.statusReason;
  if (!r) return "";
  if (r === "user" && x.status === "cancelled") return t("task.reason.user_cancelled");
  if (x.status === "cancelled" && r.startsWith("lead: ")) return t("task.reason.lead_cancelled", { text: r.slice(6) });
  // Somebody's own words, whatever they look like.
  if ((x.status === "waiting" && (x.waitingFor === "question" || x.waitingFor === "peer")) || r === x.report?.summary) return r;
  if (/^(env|place):\S|^worktree: /.test(r)) {
    const [code = "", ...text] = r.slice(r.indexOf(":") + 1).trim().split("|");
    if (r.startsWith("env:")) return t("task.reason.env", { text: errorLine(r.slice(4)) });
    if (r.startsWith("worktree")) return code;
    return [known(`task.reason.place.${code.split(" ")[0]}`) || t("task.reason.place.failed"), text.join("|").trim()].filter(Boolean).join("\n");
  }
  if (r.startsWith("gate: ")) return t("task.reason.gate");
  if (r.startsWith("dependency:")) return t("task.reason.dependency", { id: r.slice(11) });
  if (r.startsWith("attention:")) {
    return t(`task.reason.${askOf(r.slice(10), x.agent)}`);
  }
  const key = `task.reason.${r === "files" && x.role === "lead" ? "filesRoot" : r}`;
  const s = /^[\w]+$/.test(r) ? t(key) : key;
  // A code of a button may be the reason as well, and has words that say what to do.
  return s !== key ? s : /_/.test(r) && isCode(r) ? known(`task.err.${r}`) || t("task.reason.unknown") : r;
}

export const clockTime = (at: number): string =>
  new Date(at).toLocaleString(getLocale() === "ko" ? "ko-KR" : "en-US", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });

const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();
/** For the window: today's things say only the time. The phone may show its texts days later, so it keeps the date. */
export const dayTime = (at: number, now = Date.now()): string =>
  sameDay(at, now) ? new Date(at).toLocaleTimeString(getLocale() === "ko" ? "ko-KR" : "en-US", { hour: "numeric", minute: "2-digit" }) : clockTime(at);

/** One-line previews: an AI's Markdown marks are noise there. */
export const plain = (s: string): string => s.replace(/^#+\s+/gm, "").replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1").replace(/`+|\*\*/g, "");

/** What a report says first: its first sentence, not the heading, the table or the label above it. */
export function reportLine(summary: string): string {
  const rows = summary.split("\n").map((l) => l.trim()).filter(Boolean);
  const item = /^([-*]|\d+[.)])\s+/;
  // A short line is a label when a list, a table or a colon follows it; otherwise it is what was done.
  const label = (l: string, next = ""): boolean => /^\*\*[^*]+\*\*:?$|:$/.test(l.replace(item, "")) || (!item.test(l) && !/[.!?]$/.test(l) && l.length <= 20 && (item.test(next) || next.startsWith("|")));
  const said = rows.find((l, i) => !/^(#|\||```|---|===)/.test(l) && !label(l, rows[i + 1]));
  return plain((said ?? rows.find((l) => !/^(\||```|---|===)/.test(l)) ?? "").replace(/^([-*]|\d+[.)])\s+/, ""));
}

export function elapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const ko = getLocale() === "ko";
  const two = (a: number, x: string, b: number, y: string): string => (b ? `${a}${x} ${b}${y}` : `${a}${x}`);
  if (s < 60) return ko ? `${s}초` : `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return ko ? two(m, "분", s % 60, "초") : `${m}m ${s % 60}s`;
  return ko ? two(Math.floor(m / 60), "시간", m % 60, "분") : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** Time an AI really worked on this task. */
export function taskClock(x: Pick<Task, "activeMs" | "workingSince">, now = Date.now()): string {
  const ms = x.activeMs + (x.workingSince ? now - x.workingSince : 0);
  return ms > 0 ? elapsed(ms) : "";
}

/** Where the time went, each number with what it means. */
export function timeRows(x: Task, now: number): Array<[string, string]> {
  const s = timesOf(x, now);
  const p = s.parts;
  const rows: Array<[string, number]> = [
    ["worked", s.worked], ["given", p?.given ?? 0], ["checking", p?.checking ?? 0], ["user", p?.user ?? 0], ["limit", p?.limit ?? 0], ["queue", p?.queue ?? 0], ["rested", p?.rested ?? 0],
    [x.finishedAt === undefined ? "sofar" : "whole", s.whole],
  ];
  return rows.filter(([k, ms]) => ms >= 1000 && (k !== "queue" || ms >= 60_000)).map(([k, ms]) => [t(`task.time.${k}`), elapsed(ms)]);
}

export function shortPath(p: string, parts = 2): string {
  const seg = p.split(/[\\/]/).filter(Boolean);
  return seg.length <= parts ? p : `…/${seg.slice(-parts).join("/")}`;
}

type StatusFields = Pick<Task, "status" | "waitingFor" | "statusReason" | "hold" | "role" | "report">;
export type Mark = "need" | "fail" | "again" | "live" | "paused" | "wait" | "done" | "off";
/** `check`: its review left something to do. */
export type Shown = Said & { mark: Mark; check: boolean };
/** A task's state as every list, board and phone shows it. Ended with its review out of date is not simply done, and stopped with defects is not simply paused. */
export function shownState(x: Checked & Pick<Task, "waitingFor" | "hold">): Shown {
  const review = qaShort(x);
  if (x.status === "done" && review?.tone === "review") return { ...review, mark: "again", check: true };
  if (x.status === "paused" && review?.tone === "bad") return { text: t("task.state.qaFailed"), tone: "bad", mark: "fail", check: true };
  const tone = statusTone(x);
  const mark: Mark = tone === "need" ? "need" : tone === "bad" ? "fail" : tone === "work" || tone === "review" ? "live" : x.status === "done" ? "done" : x.status === "paused" ? "paused" : x.status === "cancelled" ? "off" : "wait";
  return { text: statusText(x), tone, mark, check: false };
}

/** A reviewer that is done says what it found, not that it is done. */
export function statusOf(x: StatusFields, root?: Pick<Task, "qa"> & Partial<Pick<Task, "qaStale">>): { text: string; tone: Tone; note: string } {
  if (isQaRole(x.role) && x.status === "done") {
    const kind = qaKindOf(x.role);
    const r = [...(root?.qa ?? [])].reverse().find((q) => q.results[kind])?.results[kind];
    // About files that have changed since: said with it, and no longer in the colour of a result.
    if (r && root?.qaStale) return { text: t("task.review.old", { text: t(`task.verdict.${r.verdict}`) }), tone: "rest", note: foundText(r) };
    if (r) return { text: t(`task.verdict.${r.verdict}`), tone: verdictTone(r.verdict), note: foundText(r) };
  }
  return { text: statusText(x), tone: statusTone(x), note: reasonText(x) || reportLine(x.report?.summary ?? "") };
}

/** A line of a task's history; empty for what only the engine cares about. */
export function eventText(e: { type: string; text: string }, said?: string): string {
  if (e.type === "git:blocked" || e.type === "git:observed")
    return t(e.type === "git:observed" ? "task.git.observed" : e.text === "protected" ? "task.git.never" : "task.git.blocked", { name: t("task.git." + e.text) });
  if (e.type.startsWith("git:")) {
    const [a = "", b = "", by = ""] = e.text.split("|");
    const level = (v: string): string => t(`task.opt.git.${v}`);
    if (e.type === "git:set") return t("task.event.git:set", { from: level(a), to: level(b) });
    if (e.type === "git:kept") return t("task.event.git:kept", { level: level(a) });
    if (e.type === "git:refused") return t("task.event.git:refused", { level: level(a), why: t(`task.git.cap.${by}`, { level: level(b) }) });
  }
  // Said by "answered" already.
  if (e.type === "status:done" && e.text === "answered") return "";
  if (e.type === "mode") return e.text.startsWith("ai|") ? t("task.event.mode.ai") : t("task.event.mode", { text: t(`task.mode.${e.text.split("|")[1]}`) });
  if (e.type === "approval:always") return t("task.event.approval:always", { text: grantText(e.text.split("|").slice(1).join("|").split(", ")) });
  if (e.type.startsWith("status:")) {
    // A state alone does not say why it changed.
    const why = e.text ? plain(e.text === said ? e.text : e.type === "status:cancelled" && e.text === "user" ? t("task.reason.user_cancelled") : whyText(e.text)).split("\n")[0]! : "";
    return `${t(`task.status.${e.type.slice(7)}`)}${why ? `: ${why}` : ""}`;
  }
  const qa = e.type.match(/^qa:(func|ui|doc):(\w+)$/);
  if (qa) return `${t(`task.role.qa-${qa[1]}`)}: ${t(`task.verdict.${qa[2]}`)}`;
  if (e.type === "qa:start") return t("task.event.qa:start", { text: e.text.split("+").map((k) => t(`task.role.qa-${k}`)).join(", ") });
  if (e.type === "qa:skipped") return `${t("task.sec.qa")} · ${t(`task.qaWhy.${e.text === "recheck" ? "kept" : e.text}`)}`;
  const whole = e.type.match(/^qa:(pass|fail|unverified|error)$/);
  if (whole) return `${t("task.event.qa:end", { text: t(`task.verdict.${whole[1]}`) })}${e.text ? ` · ${t("task.qa.verify")} ${t(`task.verdict.${e.text === "failed" ? "fail" : "error"}`)}` : ""}`;
  if (e.type === "decided" || e.type === "approval:allow" || e.type === "approval:deny") {
    const [by = "", ...rest] = e.text.split("|");
    const who = by === "user" ? t("task.dec.by.user") : by === "ai" ? t("task.dec.by.ai") : t("task.dec.by.device", { name: by });
    const what = e.type === "decided" ? rest.slice(1).join("|") : rest.join("|");
    // Up to beta.6 an answered question was written down as a permission, with the whole call.
    if (e.type !== "decided" && what.startsWith("AskUserQuestion: ")) return `${who} · ${t("task.dec.answeredQuestion")}`;
    const label = t(`task.dec.${what}`);
    const act = t(`task.act.${what}`);
    return `${who} · ${e.type === "decided" ? (label !== `task.dec.${what}` ? label : act !== `task.act.${what}` ? act : what) : `${t(e.type === "approval:allow" ? "task.dec.allow" : "task.dec.deny")}: ${what}`}`;
  }
  if (e.type === "route") {
    const [name = "", why = ""] = e.text.split("|");
    return t("task.event.route", { text: `${name} (${why.split(",").map((w) => t(`task.route.${w}`)).join(", ")})` });
  }
  if (e.type === "project") return t("task.event.project", { text: /^(?:[A-Za-z]:)?[\\/]/.test(e.text) ? (e.text.split(/[\\/]/).filter(Boolean).at(-1) ?? e.text) : e.text });
  // Which files, by name: whole paths are in the list of changes.
  if (/^qa:(stale|moved|missed)$/.test(e.type)) {
    const all = e.text.split(", ").filter(Boolean).map((f) => f.split("/").at(-1)!);
    return t(`task.event.${e.type}`, { text: `${all.slice(0, 3).join(", ")}${all.length > 3 ? ` ${t("task.stand.more", { n: String(all.length - 3) })}` : ""}` });
  }
  const key = `task.event.${e.type}`;
  // These carry a reason; in the others the words are somebody's own.
  const s = t(key, { text: /:(error|kept)$/.test(e.type) && e.text ? plain(e.type !== "folder:kept" && /^(env|place):/.test(e.text) ? whyText(e.text) : errorLine(e.text)).split("\n")[0]! : e.text });
  return s === key ? "" : s;
}

/** What "allow for this task" covers, in words. */
export const grantText = (grants: readonly string[]): string => grants.map((g) => (g === "edit" ? t("task.dec.always.edit") : g.replace(/^run:/, ""))).join(", ");

// ── decisions ─────────────────────────────────────────────────────────

const known = (key: string, vars?: Record<string, string>): string => {
  const s = t(key, vars);
  return s === key ? "" : s;
};

export function optionText(d: Decision, o: DecisionOption): string {
  if (o.id.startsWith("handoff:")) return t("task.dec.handoff", { name: o.label ?? "" });
  if (o.label) return o.label;
  if (d.kind === "result" && o.id === "accept") return t("task.dec.confirm");
  if (o.id === "resume") return t("task.act.tryNow");
  if (o.id === "origin-seen") return t("task.act.originKeep");
  return known(`task.dec.${o.id}`) || t(`task.act.${o.id}`);
}

/** What it is about, in one line: list rows and notifications. */
export function decisionLine(d: Decision): string {
  if (d.kind === "approval") return d.tool ? `${d.tool.name}: ${d.tool.detail.split("\n")[0]}` : t(`task.reason.${askOf(d.reason)}`);
  if (d.kind === "question" || d.kind === "start") return d.text.split("\n")[0]!;
  if (d.kind === "account") return d.resetsAt ? t("task.hold.reset", { time: clockTime(d.resetsAt) }) : t("task.hold.unknown");
  if (d.kind === "origin") return t(`task.origin.${d.reason}`, { by: d.text });
  if (d.kind === "result") return t("task.dec.resultLine");
  if (d.kind === "qa") return known(`task.reason.${d.reason}`) || whyText(d.reason).split("\n")[0]!;
  return known(`task.reason.${d.reason}`) || (d.said ? d.text : whyText(d.text)).split("\n")[0] || t(`task.status.${d.reason}`);
}

/** What the user can best do about a review that did not pass. */
export const decisionNote = (d: Decision): string => (d.advice ? t(`task.dec.advice.${d.advice}`) : "");

/** The longer text below the line; "" when the line says it all. */
export function decisionBody(d: Decision): string {
  if (d.kind === "stuck") {
    // Its first line stands above as the line of the decision.
    const line = decisionLine(d);
    const [first = "", ...rest] = (d.said ? d.text : whyText(d.text)).split("\n");
    return first === line ? rest.join("\n").trim() : d.said ? d.text : rest.join("\n");
  }
  if (d.kind === "start") return d.text.split("\n").slice(1).join("\n").trim();
  if (d.kind === "qa") {
    const trouble = [...new Set((d.trouble ?? []).map(troubleText))].join("\n");
    // Beside findings it has to be told apart from them: it is not what the fix is about.
    return d.text && trouble ? `${d.text}\n\n${t("task.dec.trouble")}\n${trouble}` : d.text || trouble;
  }
  return d.kind === "question" || d.kind === "origin" || (d.kind === "approval" && d.tool) ? d.text : "";
}

export const decisionTitle = (d: Decision): string =>
  d.kind === "approval" && d.tool ? t("task.dec.kind.approvalOf", { tool: d.tool.name })
    : d.kind === "approval" && !isPermission(askOf(d.reason)) ? t(d.reason === "question" ? "task.dec.kind.question" : "task.wait.session")
    : t(`task.dec.kind.${d.kind}`);

/** "2 min ago" says better than a clock whether an AI is still at it. */
export function ago(at: number, now = Date.now()): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return t("task.flow.justNow");
  const f = new Intl.RelativeTimeFormat(getLocale() === "ko" ? "ko" : "en", { numeric: "auto" });
  return min < 60 ? f.format(-min, "minute") : min < 1440 ? f.format(-Math.round(min / 60), "hour") : f.format(-Math.round(min / 1440), "day");
}

/** Describe only observed work. A missing review is not a skipped review. */
export function teamStage(x: Pick<Task, "status">, children: readonly Pick<Task, "status" | "role">[]): string {
  const ko = getLocale() === "ko";
  const jobs = children.filter(c => !isQaRole(c.role));
  if (jobs.some(c => c.status === "running")) return ko ? "하위 업무 진행 중" : "Subtasks in progress";
  if (jobs.some(c => !isFinished(c.status))) return ko ? "나누어 맡긴 일의 상태" : "Subtasks assigned";
  if (jobs.length) {
    if (jobs.some(c => c.status !== "done")) return ko ? "하위 업무 종료 · 결과 확인" : "Subtasks ended · check results";
    return x.status === "running" || x.status === "delegated"
      ? ko ? "하위 업무 완료 · 담당 AI가 후속 작업 중" : "Subtasks complete · lead continuing"
      : ko ? "하위 업무 완료" : "Subtasks complete";
  }
  if (x.status === "queued") return ko ? "협업 필요 여부 판단 전" : "Awaiting assignment";
  if (x.status === "running") return ko ? "담당 AI가 단독 수행 중" : "Lead working independently";
  if (x.status === "done") return ko ? "하위 업무 없음" : "No subtasks";
  return ko ? "나누어 맡긴 일이 없습니다" : "No subtasks assigned";
}

export function beforeReview(x: Pick<Task, "status" | "waitingFor" | "report">): string {
  const ko = getLocale() === "ko";
  if (isFinished(x.status)) return ko ? "검수 실행 기록 없음" : "No review recorded";
  if (x.report && x.status === "waiting" && x.waitingFor !== "peer") return t("task.review.user.now");
  if (x.status === "checking") return ko ? "검수 준비 중" : "Preparing review";
  return x.report ? (ko ? "검수 실행 기록 없음" : "No review recorded") :
    ko ? "구현 완료 대기 중 · 결과 보고 후 검수 범위를 판단합니다." : "Waiting for implementation. Review scope is determined after the report.";
}
