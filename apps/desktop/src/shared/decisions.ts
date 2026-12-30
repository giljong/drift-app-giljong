/**
 * Decision cards: everything that waits for the user, in one list, worked out
 * from the tasks' state. Nothing is stored, so a card can never be out of step
 * with its task: once the task has moved on, its id is no longer in the list and
 * answering it (from another device, or twice) does nothing.
 */
import { checksOutcome, couldNotRun, fixableOf, isFinished, isQaRole, needsUser, qaAdvice, roundDefects, roundTrouble, type QaAdvice, type Task, type TaskQuestion } from "./task-core";

/** Short, and another one for another text. */
const textMark = (s: string): string => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0;
  return `x${h.toString(36)}`;
};

export type DecisionKind =
  /** An AI asks: a choice, a direction, a fact only the user knows. */
  | "question"
  /** A CLI asks for permission to use a tool. */
  | "approval"
  /** QA failed or could not conclude. */
  | "qa"
  /** The user wants to see results before they count as done. */
  | "result"
  /** Account out of quota or refused. */
  | "account"
  /** Stopped with an error or without a result. */
  | "stuck"
  /** The team's request behind the task changed. */
  | "origin"
  /** The user asked an AI for a separate task: it starts only with their yes. */
  | "start"
  /** Another task works in the same folder. */;

export type DecisionOption = {
  id: string;
  /** Written by an AI. Without it the client shows its own text for `id`. */
  label?: string;
  detail?: string;
  recommended?: boolean;
  /** Needs a profile id: `handoff:<profileId>`. */
  tone?: "primary" | "danger";
};

export type Decision = {
  id: string;
  kind: DecisionKind;
  taskId: string;
  rootId: string;
  /** Title of the task it belongs to. */
  taskTitle: string;
  at: number;
  /** AI or service text; a client has its own words for `reason`. */
  text: string;
  /** Why reviewers could not run, as recorded: may be codes, so a client says them in its own words. */
  trouble?: string[];
  /** `text` is what an AI reported, not a reason of Drift's. */
  said?: true;
  /** Code for the client's wording, e.g. `qa_fail`, `limit`. */
  reason: string;
  background?: string;
  /** A review that did not pass: what is best done about it. */
  advice?: QaAdvice;
  options: DecisionOption[];
  /** Why the recommended option. */
  why?: string;
  impact?: string;
  /** Wider permission, sending data out, cost, deleting: never settled by an AI. */
  consent?: boolean;
  /** A written answer is possible. */
  freeText?: boolean;
  /** Can only be answered in the session's own terminal. */
  terminalOnly?: boolean;
  evidence?: string[];
  /** Approval: what exactly would run. */
  tool?: { name: string; detail: string; risks: ApprovalRisk[] };
  resetsAt?: number;
  /** Approval: what the option `always` covers. "edit": changes to files in the task's folder. */
  grants?: string[];
};

export type ApprovalRisk = "delete" | "send" | "publish" | "install" | "money" | "system" | "outside" | "sandbox";

export type Approval = {
  id: string;
  taskId: string;
  tool: string;
  detail: string;
  /** The AI's own words about the call. */
  note?: string;
  risks: ApprovalRisk[];
  at: number;
  /** What "for the rest of this task" would cover; missing: not offered. */
  grants?: string[];
  /** Claude's own multiple-choice question, not a permission. */
  question?: { text: string; options: Array<{ label: string; detail?: string }> };
};

const RISKS: Array<[ApprovalRisk, RegExp]> = [
  ["delete", /\brm\s|\brmdir\b|\bdel\s|Remove-Item|\bunlink\b|\bdrop\s+(table|database)|\btruncate\b|git\s+(reset\s+--hard|clean|checkout\s+--)|--force\b/i],
  ["publish", /git\s+push|\b(npm|yarn|pnpm)\s+publish|gh\s+(pr|release)\s+(create|merge)|\bdeploy\b|docker\s+push/i],
  ["send", /\bcurl\b|\bwget\b|Invoke-(WebRequest|RestMethod)|\bscp\b|\brsync\b|\bssh\b|sendmail|\bWebFetch\b/i],
  ["install", /\b(npm|pnpm|yarn)\s+(i|install|add)\b|\bpip3?\s+install|\bbrew\s+install|\bwinget\b|\bchoco\b|\bapt(-get)?\s+install/i],
  ["money", /payment|billing|checkout|purchase|결제|구매|송금/i],
  ["system", /\bsudo\b|\breg\s+(add|delete)|Set-ExecutionPolicy|\bchmod\b|\bchown\b|\bshutdown\b|\bsc\s+(create|delete)|schtasks|Stop-Process|taskkill/i],
];

/** What a call could do that is hard to undo. A hint for the reader, never a permission. */
export function approvalRisks(tool: string, detail: string): ApprovalRisk[] {
  return RISKS.filter(([, re]) => re.test(`${tool} ${detail}`)).map(([r]) => r);
}

/**
 * Subjects an AI may never settle by itself, whatever it calls them. Errs on the
 * side of asking.
 */
const CONSENT_RE =
  /권한|승인|동의|결제|과금|유료|요금|비용|구매|구독|삭제|지우|외부.{0,8}(전송|공유|공개|업로드)|전송|발송|공개|배포|푸시|병합|비밀번호|인증\s*정보|개인\s*정보|계정|\b(permission|consent|approve|pay|paid|cost|price|purchase|subscri|bill|delete|remove|erase|drop|overwrite|send|e-?mail|upload|publish|release|deploy|push|merge|password|credential|token|secret|personal data|account)/i;

export const needsConsent = (q: Pick<TaskQuestion, "text" | "options" | "consent" | "impact" | "background">): boolean =>
  Boolean(q.consent) ||
  CONSENT_RE.test([q.text, q.background, q.impact, ...(q.options ?? []).flatMap((o) => [o.label, o.detail])].filter(Boolean).join("\n"));

/** What a session asks where only its own terminal can answer. "prompt", "codex": a permission; the others are not. */
const TERMINAL_ASKS = ["start", "submit", "typing", "trust", "hooks", "dialog", "question", "unanswered", "codex"];
export const askOf = (reason: string, agent?: string): string => (TERMINAL_ASKS.includes(reason) ? reason : agent === "codex" ? "codex" : "prompt");
export const isPermission = (ask: string): boolean => ask === "prompt" || ask === "codex";

/** What is open tells more than the state of the terminal: a question reads as one, and what can be answered in Drift does not send anyone to the session. */
export function asAsked<T extends Pick<Task, "id" | "waitingFor" | "statusReason">>(x: T, open: readonly Pick<Decision, "taskId" | "kind" | "reason">[]): T {
  if (x.waitingFor !== "approval") return x;
  const mine = open.filter((d) => d.taskId === x.id);
  if (mine.some((d) => d.kind === "question")) return { ...x, waitingFor: "question", statusReason: undefined };
  return mine.some((d) => d.kind === "approval" && d.reason === "permission") ? { ...x, statusReason: undefined } : x;
}

export type DecisionInput = {
  tasks: Task[];
  approvals: Approval[];
  /** Where a stopped task could go on: profile ids with a label. */
  handoverTo: (t: Task) => Array<{ id: string; label: string; recommended?: boolean }>;
};

const opt = (id: string, extra: Omit<DecisionOption, "id"> = {}): DecisionOption => ({ id, ...extra });

export function decisionsOf({ tasks, approvals, handoverTo }: DecisionInput): Decision[] {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const out: Decision[] = [];
  for (const t of tasks) {
    const root = byId.get(t.rootId) ?? t;
    if (root.archived || (t.id !== root.id && isFinished(root.status))) continue;
    const base = { taskId: t.id, rootId: t.rootId, taskTitle: isQaRole(t.role) || t.id !== root.id ? `${root.title} · ${t.title}` : t.title, at: t.updatedAt };
    const add = (d: Omit<Decision, "taskId" | "rootId" | "taskTitle" | "at"> & { at?: number }): void => void out.push({ ...base, ...d });

    const change = t.origin?.change;
    if (change) {
      add({
        id: `${t.id}:origin:${change.kind}:${change.at}`,
        kind: "origin",
        reason: change.kind,
        at: change.at,
        text: change.kind === "changed" ? change.text : change.kind === "taken" ? change.by : "",
        options: change.kind === "changed" ? [opt("origin-tell", { recommended: true }), opt("origin-seen")] : [...(isFinished(t.status) ? [] : [opt("cancel", { tone: "danger" })]), opt("origin-seen")],
      });
    }

    for (const p of t.proposals ?? []) {
      if (!p.asked || p.taken) continue;
      add({
        id: `${t.id}:start:${p.id}`,
        kind: "start",
        reason: "start",
        at: p.at,
        text: [p.title, p.goal || p.reason].filter(Boolean).join("\n"),
        options: [opt("start-task", { tone: "primary" }), opt("start-later")],
        consent: true,
      });
    }

    const mine = approvals.filter((a) => a.taskId === t.id);
    for (const a of mine) {
      add(
        a.question
          ? {
              id: `${t.id}:approval:${a.id}`,
              kind: "question",
              reason: "question",
              at: a.at,
              text: a.question.text,
              options: a.question.options.map((o, i) => opt(`pick:${i}`, { label: o.label, ...(o.detail ? { detail: o.detail } : {}) })),
              freeText: true,
            }
          : {
              id: `${t.id}:approval:${a.id}`,
              kind: "approval",
              reason: "permission",
              at: a.at,
              text: a.note ?? "",
              tool: { name: a.tool, detail: a.detail, risks: a.risks },
              consent: true,
              options: [opt("allow", { tone: "primary" }), ...(a.grants?.length ? [opt("always")] : []), opt("deny")],
              ...(a.grants?.length ? { grants: a.grants.map((g) => g.replace(/^run:/, "")) } : {}),
              freeText: true,
            }
      );
    }
    if (t.status === "waiting" && t.waitingFor === "approval" && !mine.length) {
      add({
        id: `${t.id}:prompt:${t.updatedAt}`,
        kind: "approval",
        reason: askOf(t.statusReason?.replace(/^attention:/, "") || "prompt", t.agent),
        text: "",
        options: [opt("session", { tone: "primary" })],
        consent: true,
        terminalOnly: true,
      });
      continue;
    }
    if (t.status === "waiting" && t.waitingFor === "question") {
      for (const q of t.questions.filter((k) => k.to === "user" && !k.answer)) {
        add({
          id: `${t.id}:question:${q.id}`,
          kind: "question",
          reason: "question",
          at: q.at,
          text: q.text,
          ...(q.background ? { background: q.background } : {}),
          options: (q.options ?? []).map((o, i) => opt(`option:${i}`, { label: o.label, ...(o.detail ? { detail: o.detail } : {}), ...(q.recommend === i ? { recommended: true } : {}) })),
          ...(q.why ? { why: q.why } : {}),
          ...(q.impact ? { impact: q.impact } : {}),
          ...(needsConsent(q) ? { consent: true } : {}),
          freeText: true,
        });
      }
      continue;
    }
    if (t.status === "waiting" && t.waitingFor === "decision") {
      const last = t.qa.at(-1);
      const shown = t.statusReason === "result";
      const fixable = shown ? "" : fixableOf(t);
      // Stopped before a review of its own: what the one before found is not why.
      const reviewed = /^qa_/.test(t.statusReason ?? "");
      const defects = last && reviewed ? roundDefects(last) : [];
      const checks = /^verify_/.test(t.statusReason ?? "") ? last?.verify : undefined;
      const stopped = checksOutcome(checks) === "error";
      const why = checks ? (stopped ? "" : checks.summary) : reviewed ? Object.values(last?.results ?? {}).filter((r) => !couldNotRun(r)).map((r) => r!.summary).join("\n") : "";
      const trouble = last && reviewed ? roundTrouble(last) : stopped && checks!.summary ? [checks!.summary] : [];
      add({
        // The reason tells two of them apart; one in free words does so without being readable.
        id: `${t.id}:${shown ? "result" : "qa"}:${last?.n ?? 0}:${/^\w*$/.test(t.statusReason ?? "") ? (t.statusReason ?? "") : textMark(t.statusReason!)}`,
        kind: shown ? "result" : "qa",
        reason: t.statusReason ?? "decision",
        text: shown ? (t.report?.summary ?? "") : defects.length ? defects.map((d) => d.title).join("\n") : why,
        ...(trouble.length ? { trouble } : {}),
        ...(shown ? {} : { advice: qaAdvice(t) }),
        options: shown
          ? [opt("accept", { tone: "primary" })]
          : [...(fixable ? [opt("fix", { recommended: true })] : []), opt("recheck", fixable ? {} : { recommended: true }), opt("accept")],
        evidence: last ? [...new Set(Object.values(last.results).flatMap((r) => r!.evidence))].slice(0, 12) : [],
        // Words instead of a button = "change this": a normal instruction.
        freeText: true,
      });
      continue;
    }
    if (t.hold && !t.hold.auto) {
      const to = handoverTo(t);
      add({
        id: `${t.id}:account:${t.waitingFor}:${t.hold.resetsAt ?? 0}`,
        kind: "account",
        reason: t.waitingFor ?? "account",
        text: t.hold.text,
        ...(t.hold.resetsAt ? { resetsAt: t.hold.resetsAt } : {}),
        options: [
          ...to.map((p) => opt(`handoff:${p.id}`, { label: p.label, ...(p.recommended ? { recommended: true } : {}) })),
          ...(t.hold.resetsAt ? [opt("wait")] : []),
          opt("resume"),
        ],
      });
      continue;
    }
    if (needsUser(t) && (t.status === "failed" || t.status === "blocked") && (t.id === root.id || root.status === "waiting")) {
      add({
        id: `${t.id}:stuck:${t.status}:${t.finishedAt ?? t.updatedAt}`,
        kind: "stuck",
        reason: t.status,
        text: t.report?.summary ?? t.statusReason ?? "",
        ...(t.report ? { said: true as const } : {}),
        options: [opt("retry", { recommended: true }), ...(t.status === "blocked" ? [opt("accept")] : [])],
        freeText: true,
      });
    }
  }
  // What blocks a running AI comes first, then the oldest.
  const rank = (d: Decision): number => (d.kind === "approval" ? 0 : d.kind === "question" ? 1 : d.kind === "origin" ? 3 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || a.at - b.at);
}
