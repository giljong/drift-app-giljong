/** Task state → words and colours, shared by cards, list, drawer and the phone (electron/mobile/view.ts). */
import type { Decision, DecisionOption } from "../shared/decisions.js";
import { AGENT_NAMES, isFinished, isQaRole, qaKindOf, type QaRound, type Task, type TaskAgent } from "../shared/task-core.js";
import { roundState, timesOf, type RoundState, type Standing } from "../shared/task-standing.js";
import { getLocale, t } from "./i18n.js";

export const esc = (s: string): string =>
  String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export const agentName = (a: TaskAgent): string => AGENT_NAMES[a];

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
  if (x.statusReason === "attention:start" || x.statusReason === "attention:submit" || x.statusReason === "attention:typing") return t("task.wait.session");
  if (x.status === "done" && x.statusReason === "answered") return t("task.status.answered");
  return x.status === "waiting" ? t(`task.wait.${x.waitingFor ?? "approval"}`) : t(`task.status.${x.status}`);
}

/** The session in words that say what it rests for; nothing where the state says it all. */
export function sessionText(x: Pick<Task, "status" | "session">): string {
  if (isFinished(x.status)) return "";
  if (x.session !== "idle") return t(`task.session.${x.session}`);
  if (x.status === "delegated") return t("task.session.forParts");
  if (x.status === "checking") return t("task.session.forCheck");
  return x.status === "running" ? t("task.session.idle") : "";
}

type Said = { text: string; tone: Tone };
const verifyFailed = (r: QaRound): boolean => r.verify?.status === "failed" || r.verify?.status === "error";
type Checked = Pick<Task, "status" | "qa" | "qaStale" | "addenda" | "statusReason">;
/** The last review is about a result that is being changed again. */
const outdated = (x: Checked): boolean => Boolean(x.qa.length) && roundState(x, x.qa.at(-1)!) === "earlier";
/** Checking has begun and there is no new round yet: the last verdict is about older work. */
export const preparing = (x: Pick<Task, "status" | "qa">): boolean => x.status === "checking" && (!x.qa.length || Boolean(x.qa.at(-1)!.verdict));
/** Every check of the current round by itself: the project's own, and each reviewer's. */
export function checksOf(x: Checked): Array<Said & { name: string }> {
  if (preparing(x)) return [{ name: t("task.qa.verify"), text: t("task.verdict.running"), tone: "review" }];
  const r = x.qa.at(-1);
  if (!r || r.verdict === "skipped" || outdated(x)) return [];
  const v = r.verify;
  return [
    ...(v && v.status !== "skipped" ? [{ name: t("task.qa.verify"), text: `${t(`task.verdict.${v.status === "passed" ? "pass" : v.status === "failed" ? "fail" : "error"}`)}${v.status === "passed" ? "" : `: ${v.summary}`}`, tone: (v.status === "passed" ? "ok" : "bad") as Tone }] : []),
    ...[...r.carried, ...r.kinds].map((k) => {
      const s = r.carried.includes(k) ? "carried" : (r.results[k]?.verdict ?? (r.verdict ? "unverified" : "running"));
      return { name: t(`task.role.qa-${k}`), text: t(`task.verdict.${s}`), tone: verdictTone(s) };
    }),
  ];
}
/** What a verdict alone would hide: small defects and what nobody could check. */
export function qaNotes(x: Checked): string {
  if (preparing(x) || outdated(x)) return "";
  const all = Object.values(x.qa.at(-1)?.results ?? {});
  const found = all.flatMap((k) => k?.defects ?? []);
  const open = all.reduce((n, k) => n + (k?.unverified.length ?? 0), 0);
  return [
    found.length ? t(found.every((d) => d.severity === "low") ? "task.qa.minor" : "task.qa.found", { n: String(found.length) }) : "",
    open ? t("task.qa.open", { n: String(open) }) : "",
  ].filter(Boolean).join(" · ");
}
/** A review in a few words for lists. A pass does not hide what stands next to it. */
export function qaShort(x: Checked): Said | null {
  if (preparing(x)) return { text: `${t("task.sec.qa")} ${t("task.verdict.running")}`, tone: "review" };
  const r = x.qa.at(-1);
  if (r?.verdict === "skipped" && x.qaStale && !outdated(x)) return { text: t("task.qa.again"), tone: "need" };
  if (!r || r.verdict === "skipped" || outdated(x)) return null;
  if (r.verdict && x.qaStale) return { text: t("task.qa.again"), tone: "need" };
  const v = r.verdict ?? "running";
  const bad = verifyFailed(r);
  return {
    text: [`${t("task.sec.qa")} ${t(`task.verdict.${v}`)}`, bad ? `${t("task.qa.verify")} ${t(`task.verdict.${r.verify!.status === "failed" ? "fail" : "error"}`)}` : "", qaNotes(x)].filter(Boolean).join(" · "),
    tone: bad && verdictTone(v) !== "bad" ? "need" : verdictTone(v),
  };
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
  return line === key ? null : { line: line.replace(/: $/, ""), then: t(`${key}.then`) };
}

export function verdictTone(v: string): Tone {
  if (v === "pass" || v === "carried") return "ok";
  if (v === "fail") return "bad";
  if (v === "running") return "review";
  return v === "skipped" ? "rest" : "need";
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
  if (!r || /^dependency:[\w.]+$|^attention:(start|submit|prompt|typing)$|^dirty:\d+$|^windows_value\|[A-Za-z_]\w*$/.test(r)) return r;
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

/** An error code of a button in words; anything else as it came. */
export function errorLine(error: string): string {
  const m = /^dirty:(\d+)$/.exec(error);
  if (m) return t("task.err.dirty", { n: m[1]! });
  if (error.startsWith("place:")) return `${t("task.err.kept")} ${whyText(error)}`;
  const [code = "", ...text] = error.split("|");
  return known(`task.err.${code}`, { text: text.join("|") }).trim() || known(`task.reason.${code}`) || known(`task.new.${code}`) || error;
}

/** A recorded reason in words, wherever it is shown. */
export const whyText = (reason: string, role: Task["role"] = "lead"): string => reasonText({ status: "queued", statusReason: reason, role });

/** What a reviewer found; for one that broke down, why. */
export const foundText = (r: { verdict: string; summary: string }): string => (r.verdict === "error" ? whyText(r.summary) : r.summary);

/** Why the task is where it is, in words. Codes come from electron/tasks/engine.ts. */
export function reasonText(x: Pick<Task, "status" | "statusReason" | "role" | "waitingFor" | "hold"> & Partial<Pick<Task, "report">>): string {
  if (x.status === "waiting" && x.waitingFor === "limit") {
    const at = x.hold?.resetsAt;
    return at ? t(x.hold?.auto ? "task.hold.auto" : "task.hold.reset", { time: clockTime(at) }) : t("task.hold.unknown");
  }
  if (x.statusReason === "answered") return "";
  if (x.status === "waiting" && x.waitingFor === "account") return t("task.hold.account", { text: x.hold?.text ?? "" });
  const r = x.statusReason;
  if (!r) return "";
  if (r === "user" && x.status === "cancelled") return t("task.reason.user_cancelled");
  // Somebody's own words, whatever they look like.
  if ((x.status === "waiting" && (x.waitingFor === "question" || x.waitingFor === "peer")) || r === x.report?.summary) return r;
  if (/^(env|place):\S|^worktree: /.test(r)) {
    const [code = "", ...text] = r.slice(r.indexOf(":") + 1).trim().split("|");
    if (r.startsWith("env:")) return t("task.reason.env", { text: errorLine(r.slice(4)) });
    if (r.startsWith("worktree")) return code;
    return [known(`task.reason.place.${code.split(" ")[0]}`) || t("task.reason.place.failed"), text.join("|").trim()].filter(Boolean).join("\n");
  }
  if (r.startsWith("dependency:")) return t("task.reason.dependency", { id: r.slice(11) });
  if (r.startsWith("attention:")) {
    const why = r.slice(10);
    return t(`task.reason.${why === "start" || why === "submit" || why === "typing" ? why : "prompt"}`);
  }
  const key = `task.reason.${r === "files" && x.role === "lead" ? "filesRoot" : r}`;
  const s = /^[\w]+$/.test(r) ? t(key) : key;
  return s === key ? r : s;
}

export const clockTime = (at: number): string =>
  new Date(at).toLocaleString(getLocale() === "ko" ? "ko-KR" : "en-US", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });

/** One-line previews: an AI's Markdown marks are noise there. */
export const plain = (s: string): string => s.replace(/^#+\s+/gm, "").replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1").replace(/`+|\*\*/g, "");

export function elapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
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
    ["worked", s.worked], ["given", p?.given ?? 0], ["checking", p?.checking ?? 0], ["user", p?.user ?? 0], ["queue", p?.queue ?? 0], ["rested", p?.rested ?? 0],
    [x.finishedAt === undefined ? "sofar" : "whole", s.whole],
  ];
  return rows.filter(([k, ms]) => ms >= 1000 && (k !== "queue" || ms >= 60_000)).map(([k, ms]) => [t(`task.time.${k}`), elapsed(ms)]);
}

export function shortPath(p: string, parts = 2): string {
  const seg = p.split(/[\\/]/).filter(Boolean);
  return seg.length <= parts ? p : `…/${seg.slice(-parts).join("/")}`;
}

type StatusFields = Pick<Task, "status" | "waitingFor" | "statusReason" | "hold" | "role" | "report">;
/** A reviewer that is done says what it found, not that it is done. */
export function statusOf(x: StatusFields, root?: Pick<Task, "qa">): { text: string; tone: Tone; note: string } {
  if (isQaRole(x.role) && x.status === "done") {
    const kind = qaKindOf(x.role);
    const r = [...(root?.qa ?? [])].reverse().find((q) => q.results[kind])?.results[kind];
    if (r) return { text: t(`task.verdict.${r.verdict}`), tone: verdictTone(r.verdict), note: foundText(r) };
  }
  return { text: statusText(x), tone: statusTone(x), note: reasonText(x) || (x.report?.summary ?? "") };
}

/** A line of a task's history; empty for what only the engine cares about. */
export function eventText(e: { type: string; text: string }, said?: string): string {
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
    const label = t(`task.dec.${what}`);
    const act = t(`task.act.${what}`);
    return `${who} · ${e.type === "decided" ? (label !== `task.dec.${what}` ? label : act !== `task.act.${what}` ? act : what) : `${t(e.type === "approval:allow" ? "task.dec.allow" : "task.dec.deny")}: ${what}`}`;
  }
  if (e.type === "route") {
    const [name = "", why = ""] = e.text.split("|");
    return t("task.event.route", { text: `${name} (${why.split(",").map((w) => t(`task.route.${w}`)).join(", ")})` });
  }
  if (e.type === "project") return t("task.event.project", { text: /^(?:[A-Za-z]:)?[\\/]/.test(e.text) ? (e.text.split(/[\\/]/).filter(Boolean).at(-1) ?? e.text) : e.text });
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
  if (d.kind === "approval") return d.tool ? `${d.tool.name}: ${d.tool.detail.split("\n")[0]}` : t(`task.reason.${["start", "submit", "typing"].includes(d.reason) ? d.reason : "prompt"}`);
  if (d.kind === "question") return d.text.split("\n")[0]!;
  if (d.kind === "account") return d.resetsAt ? t("task.hold.reset", { time: clockTime(d.resetsAt) }) : t("task.hold.unknown");
  if (d.kind === "origin") return t(`task.origin.${d.reason}`, { by: d.text });
  if (d.kind === "result") return t("task.dec.resultLine");
  return known(`task.reason.${d.reason}`) || (d.said ? d.text : whyText(d.text)).split("\n")[0] || t(`task.status.${d.reason}`);
}

/** The longer text below the line; "" when the line says it all. */
export function decisionBody(d: Decision): string {
  if (d.kind === "stuck") {
    if (d.said) return d.text;
    const [first = "", ...rest] = whyText(d.text).split("\n");
    return first === d.text.split("\n")[0] ? d.text : rest.join("\n");
  }
  // What a check says is its own words, unless it could not run: then it is a code.
  if (d.kind === "qa") return d.text.split("\n").map((l) => known(`task.reason.${l.trim()}`) || l).join("\n");
  return d.kind === "question" || d.kind === "origin" || (d.kind === "approval" && d.tool) ? d.text : "";
}

export const decisionTitle = (d: Decision): string =>
  d.kind === "approval" && d.tool ? t("task.dec.kind.approvalOf", { tool: d.tool.name }) : t(`task.dec.kind.${d.kind}`);

/** "2 min ago" says better than a clock whether an AI is still at it. */
export function ago(at: number, now = Date.now()): string {
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return t("task.flow.justNow");
  const f = new Intl.RelativeTimeFormat(getLocale() === "ko" ? "ko" : "en", { numeric: "auto" });
  return min < 60 ? f.format(-min, "minute") : min < 1440 ? f.format(-Math.round(min / 60), "hour") : f.format(-Math.round(min / 1440), "day");
}
