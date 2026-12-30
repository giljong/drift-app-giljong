/**
 * What a phone shows of this computer's tasks. The words, colours and order come from the same
 * functions as in the window (src/renderer/tasks-format.ts), so the app on the phone only draws.
 */
import path from "node:path";
import { createHash } from "node:crypto";
import { returnGroup } from "../../src/shared/return-brief";
import { reviewEvidence, retryConditions } from "../../src/shared/review-evidence";
import { permitted } from "../../src/shared/project-access";
import { asAsked, type Decision } from "../../src/shared/decisions";
import {
  accountKey, accountUse, groupUsage, isFinished, isQaRole, isSettled, needsUser, progressOf, qaKindOf, qaRole, totalTokens,
  type AgentProfile, type QaKind, type QaRound, type Task, type CheckStep, type FollowUp,
  projectOf,
  ownProjects,
  canRunProfile,
  canTakeOver,
  gitStanding,
  checksOutcome,
  couldNotRun,
  fixableOf,
} from "../../src/shared/task-core";
import { crewOf, pressedFor, reviewNow, roundState, runsOf, standingOf, tookOver } from "../../src/shared/task-standing";
import { maskSecrets } from "../../src/shared/task-handoff";
import { localServer } from "../../src/shared/preview";
import { stageOf, type Stage } from "../../src/shared/task-views";
import type { PhoneAction } from "../../src/shared/mobile";
import { getLocale, t } from "../../src/renderer/i18n.js";
import { currentLive, receiptText, stepTimes } from "../../src/renderer/follow-up-ui.js";
import { beforeReview, teamStage, reviewPending, shownState, verifyFailed, type Mark } from "../../src/renderer/tasks-format.js";
import {
  agentName, checkLine, clockTime, dayTime, decisionBody, decisionLine, decisionNote, decisionTitle, eventText, optionText, plain, reportLine, checksOf, preparing, qaNotes, qaShort, reviewOf, reviewTiles, reasonText, sessionText, shortPath, statusOf, statusText, taskClock, verdictTone, verdictOf, kindVerdictOf, type Tone,
  bareReason, checksSaid, foundText, foundTitle, ON_PC,
  gitSummary,
  roundStateText, standingText, timeRows, versionLines,
} from "../../src/renderer/tasks-format.js";
import type { TasksState, TaskView } from "../tasks/service";
import type { TaskUsage } from "../tasks/usage";
import type { TaskChanges } from "../tasks/git-tree";
import { liveOf, oneLine, toolGroup, type ActivityLog, type Live, type Step } from "../../src/shared/activity";
import { pageOf } from "../../src/shared/task-env";
import { tellApart } from "../../src/renderer/tasks-projects.js";
import { projectsOf } from "../../src/shared/task-waits";
import { envFacts, placeLabel, type EnvFacts } from "../../src/renderer/tasks-env.js";
import { busyLine, familyLive, flowOf, nearPath, helpersOf, liveLine, planLine, taskName, waitView, type FlowKind } from "../../src/renderer/tasks-flow.js";

import { chatOf, movesText, movesTogether, reportText, stepsText } from "../../src/renderer/tasks-chat.js";
import { chaptersOf, groupOf, movesOf, type Move } from "../../src/shared/collab";
import { TASK_MODES } from "../../src/shared/task-mode";

export type Pill = { text: string; tone: Tone };
export type Block =
  | { t: "md" | "p" | "h" | "hint" | "code"; text: string }
  | { t: "list"; items: string[] }
  | { t: "facts"; rows: Array<[string, string]> }
  | { t: "rows"; items: Array<{ title: string; sub?: string; pill?: Pill; side?: string; open?: string }> }
  | { t: "files"; task: string; items: Array<{ name: string; ref: string; size?: number; image: boolean }> }
  | { t: "propose"; id: string; title: string; text: string; taken: boolean }
  | { t: "share"; text: string; files: string[]; channel: string; again: boolean }
  /** The issue a task stands for: open it, or report there. `id`: the task. */
  | { t: "issue"; id: string; title: string; url: string; again: boolean }
  | { t: "fold"; title: string; blocks: Block[] };
export type Section = { id: string; title: string; open: boolean; blocks: Block[] };
export type DecisionView = {
  id: string; kind: Decision["kind"]; taskId: string; rootId: string; title: string; task: string; at: number; line: string;
  text: string; code: string; risks: string; facts: Array<[string, string]>; consent: string; write: string; note: string;
  options: Array<{ id: string; label: string; detail: string; tone: "primary" | "danger" | ""; recommended: boolean }>;
};
export type TaskRow = {
  brief?: string;
  receipt?: string;
  id: string; title: string; status: Pill; note: string; who: string; folder: string; project: string; done: number; total: number; waiting: number;
  updatedAt: number; workedMs: number; workingSince: number; finished: boolean; archived: boolean; team: string;
  /** Where it stands for the user (src/shared/task-views.ts). */
  stage: Stage; qa?: Pill; files: number;
  /** The shape beside its state, and whether its review left something to do (shownState in src/renderer/tasks-format.ts). */
  check?: boolean;
  /** What an AI of it does right now; "" when nothing is known. */
  live: string;
  /** Moves with everything any AI of it does, so that a phone knows when to look again. */
  pulse: number;
};
export type ProjectRow = { dir: string; name: string; path: string; need: number; /** Reviews that left something to do, as the window counts them; not in `waiting`. */ check: number; working: number; waiting: number; live: string; ask: string; last: string };
export type FlowView = {
  /** Newest first. */
  items: Array<{ key: string; at: number; kind: FlowKind; who: string; title: string; body: string; md: boolean; diff: boolean; state: string; ms: number }>;
  plan: Array<{ text: string; state: string }>; said: string; now: string; at: number;
  /** Why there is less to see than expected. */
  note: string;
};
/** One piece of the conversation, oldest first. `text` is what is read, `copy` what a copy of it holds when that is more. */
export type ChatView = { key: string; at: number; k: "user" | "ai" | "steps" | "move" | "note" | "report"; title: string; text: string; tone: string; copy: string; rows: Array<{ title: string; state: string }> };
export type WaitInfo = { line: string; hint: string; by: Array<{ id: string; title: string; sub: string; pill: Pill }> };
export type ActionView = { id: PhoneAction; label: string; tone: "primary" | "danger" | ""; confirm: string; /** What it does, said next to the button. */ hint: string };
export type TaskDetail = {
  instructionModes?: Array<{ id: string; label: string }>;
  instructionReview?: boolean;
  followUps?: ReturnType<typeof phoneInstruction>[];
  activeFollowUp?: ReturnType<typeof phoneInstruction>;
  /** Which of the instructions a phone asked about the task has. */
  arrived?: string[];
  /** How it stood for these actions when the phone read it. Sent back with them (`seen`): what has changed since is not decided by an old screen. */
  stand: Record<string, string>;
  reviewStart: number;
  instructionState?: string;
  retryConditions?: string;
  id: string; rootId: string; parent: { id: string; title: string } | null; title: string; status: Pill; who: string; session: string;
  workedMs: number; workingSince: number; updatedAt: number; say: string; actions: ActionView[]; decisions: DecisionView[]; need: string;
  /** What it waits for, when that is not the user. */
  wait: WaitInfo | null; live: string; plan: string;
  /** Who works for it while it rests. Older apps show the same as text in `live`. */
  crew: WaitInfo["by"];
  handoff: Array<{ id: string; label: string }>; git: boolean; log: boolean; /** The computer can show the task's web page on the phone. */ preview: boolean; sections: Section[];
  /** Who has checked the result, when an AI should look (again): said where the report is read, with the button for it. */
  /** `action`: the button is not "recheck"; `defects`: what is wrong, said first. */
  review: { line: string; act: string; title?: string; action?: string; defects?: string[] } | null;
  /** How it is worked on, and what can be chosen instead; none for a part. */
  mode: string; modes: Array<{ id: string; label: string }>;
};

const asTask = (x: TaskView): Task => x as Task;
const isImage = (f: string): boolean => /\.(png|jpe?g|gif|webp)$/i.test(f);
const base = (f: string): string => f.split(/[\\/]/).pop() || f;
const fileBlock = (task: string, refs: string[]): Block[] =>
  refs.length ? [{ t: "files", task, items: refs.map((ref) => ({ name: base(ref), ref, image: isImage(ref) })) }] : [];
const listBlock = (title: string, items: string[]): Block[] => (items.length ? [{ t: "h", text: title }, { t: "list", items }] : []);
const compact = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

/** Allowing a kind of call for the rest of a task widens what an AI may do: only at this computer. */
export const ONLY_HERE = "always";

export function decisionView(d: Decision): DecisionView {
  const facts: Array<[string, string]> = [];
  for (const [k, v] of [["background", d.background], ["why", d.why], ["impact", d.impact]] as const) if (v) facts.push([t(`task.dec.${k}`), v]);
  return {
    id: d.id, kind: d.kind, taskId: d.taskId, rootId: d.rootId, title: decisionTitle(d), task: d.taskTitle, at: d.at,
    // A question and a command are shown whole; their first line again would only repeat it.
    line: d.kind === "question" || d.tool?.detail ? "" : plain(decisionLine(d)),
    text: d.kind === "start" ? "" : decisionBody(d),
    // Shown as it is, without Markdown: a command, and what another AI will be told.
    code: d.kind === "start" ? decisionBody(d) : d.tool?.detail ?? "",
    risks: (d.tool?.risks ?? []).map((r) => t(`task.dec.risk.${r}`)).join(" · "),
    facts,
    consent: d.consent && d.kind === "question" ? t("task.dec.consent") : "",
    write: d.freeText ? t(d.kind === "question" ? "task.dec.write" : d.kind === "approval" ? "task.dec.denyWhy" : d.kind === "qa" ? "task.dec.more" : "task.dec.change") : "",
    // What only the AI tool's own terminal can answer is not offered here, it is said.
    note: d.terminalOnly || d.options.some((o) => o.id === "session") ? t("phone.onlyPc") : decisionNote(d),
    options: d.options.filter((o) => o.id !== "session" && o.id !== ONLY_HERE).map((o) => ({ id: o.id, label: optionText(d, o), detail: o.detail ?? "", tone: o.tone ?? "", recommended: Boolean(o.recommended) })),
  };
}

/** Not words but what the phone sends back or opens: these have to stay as they are. */
const REFS = new Set(["id", "ref", "arrived", "open", "task", "taskId", "rootId", "dir", "folder", "path", "t", "kind", "tone", "files", "channel"]);
/** Words of the user and of the AIs may hold a password, too; the phone gets them without. */
function safe<T>(v: T, key = ""): T {
  if (typeof v === "string") return (REFS.has(key) ? v : maskSecrets(v)) as T;
  if (Array.isArray(v)) return (REFS.has(key) ? v : v.map((x) => safe(x))) as T;
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, safe(x, k)])) as T;
}

/** Finished tasks in the list of the phone: the latest of all, and at least so many of each project. */
const MAX_DONE = 200;
const MIN_DONE = 10;
/** A number that differs when the text does. */
const mark = (s: string): number => { let h = 1; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0; return h; };
const tipOf = (id: string): string => { const s = t(`task.tip.${id}`); return s === `task.tip.${id}` ? "" : s; };

/** Of a call that failed only what it was: its words and its output may hold addresses, folders and more. */
const programOf = (line: string): string => {
  const first = line.trim().split(/\s+/)[0]!;
  return first.includes("://") ? "" : /^[\w.-]+$/.exec(first.split(/[\\/]/).at(-1)!)?.[0] ?? "";
};
/** Of a call that went well its words stay; where the files lie, on which computer and as whom does not. */
const placeless = (line: string): string => line
  .replace(/\bfile:\/\/(?:[^\s/]*\/)+/g, "…/")
  .replace(/\b(?:scp|rsync|smb|afp|nfs|ftps?):\/\/\S+/g, "…")
  .replace(/(^|[\s"'`=:(,;&|<>[{「『〈《【（“‘])\\\\[^\s\\]+\\(?:[^\s\\]+\\)*/g, "$1…\\")
  .replace(/\b(?:ssh|sftp|git\+ssh):\/\/\S+/g, "…")
  .replace(/(^|[\s"'=(])[\w.-]+@[\w.-]+(?::[^\s"')]*)?/g, "$1…")
  .replace(/(^|[\s"'`=:(,;&|<>[{「『〈《【（“‘])(?:~|[A-Za-z]:)?[\\/](?:[^\s"'`\\/:;,|&)]+[\\/])+(?=([^\s"'`\\/;,|&)]*))/g, "$1…/");
/** In a title there is no command to read: a folder whose name has spaces is taken as one, where its next word looks like a name. */
const HOME_WITH_SPACES = /(^|[\s"'`=:(,;&|<>[{「『〈《【（“‘])(?:~|(?:[A-Za-z]:)?[\\/](?:Users|home|Volumes|mnt|media)|[A-Za-z]:)[\\/](?:(?:[^\s\\/]+\s){0,3}[A-Z0-9가-힣(][^\s\\/]*[\\/]|[^\s\\/]+[\\/])*/g;
/** Without a title of its own a part is called by the first line it was given: that may name folders, and more. The user's own words stay but for passwords. */
export const titleForPhone = (title: string, part: boolean): string => maskSecrets(part ? placeless(title.replace(HOME_WITH_SPACES, "$1…/")) : title);
const stepForPhone = (k: Step): Step => (k.kind === "tool" && k.state === "fail" ? { ...k, note: undefined, text: programOf(k.text), out: t(`task.reason.${ON_PC}`) } : k.kind === "tool" ? { ...k, text: placeless(k.text), ...(k.note ? { note: placeless(k.note) } : {}), ...(k.out ? { out: toolGroup(k.tool) === "edit" ? k.out.replace(/^@@ .*$/gm, placeless) : placeless(k.out) } : {}) } : k);

/** What an AI does right now, without folders, addresses and passwords. */
const nearby = (l: Live, cwd: string): Live => ({ ...l, ...(l.what ? { what: maskSecrets(placeless(nearPath(l.what, cwd))) } : {}), ...(l.note ? { note: maskSecrets(placeless(l.note)) } : {}), ...(l.said ? { said: maskSecrets(l.said) } : {}) });

function phoneInstruction(item: FollowUp) {
  const text = maskSecrets(item.text, true).replace(/^.*[\\/].*$/gm, "…");
  return { id: item.id, revision: item.revision, text, attachments: item.files?.length ?? 0, editable: text === item.text };
}

// Only display known command words. Arguments and arbitrary output stay on the PC.
function phoneSteps(steps: CheckStep[]): CheckStep[] {
  return steps.map(({ command, status, queuedAt, startedAt, finishedAt, reused, reason }) => ({
    command: command.trim().split(/\s+/).filter(word => /^(?:npm|npx|pnpm|yarn|bun|run|exec|node|tsc|vitest|jest|test|test:related|build|lint|type-?check|check|pytest|cargo|go|gradlew?)$/.test(word)).join(" ") || t("phone.onlyPc"),
    status, queuedAt, startedAt, finishedAt, reused,
    reason: reason && /^(unchanged|no changes|cached|disabled|not configured|no scripts?|no tests?|cancelled|timeout|skipped|reused|previous failure|변경 없음|설정 없음|취소됨|부분 검사 · 변경 관련 테스트|전체 테스트|관련 테스트를 찾지 못해 전체 테스트 실행)$/i.test(reason) ? reason : reason ? t(`task.reason.${ON_PC}`) : undefined,
  }));
}

function checkRows(steps: CheckStep[], current: boolean): Block {
  return { t: "rows", items: steps.map(step => {
    const failed = ["failed", "timeout", "error"].includes(step.status);
    const past = !current && ["queued", "running"].includes(step.status);
    const action = step.status === "timeout" ? "late" : failed ? "retry" : step.status === "skipped" ? "skip" : "";
    return {
      title: step.command,
      pill: { text: t(past ? "task.follow.previous" : "task.step." + step.status), tone: past || step.status === "skipped" ? "rest" : failed ? "bad" : step.status === "passed" ? "ok" : "work" },
      sub: [step.reused && t("task.step.reused"), !past && stepTimes(step, Date.now()), step.reason,
        action && t("task.step." + action)].filter(Boolean).join(" · "),
    };
  }) };
}

function currentRound(x: TaskView) {
  const r = reviewNow(asTask(x));
  return r && (!r.stopped || verifyFailed(r)) && !reviewPending(asTask(x)) ? r : null;
}

/** Keep machine-specific reasons and raw command output on the computer. */
export function forPhone(s: TasksState): TasksState {
  const tasks = s.tasks.map((x): TaskView => {
    const own = new Set([...x.questions.map((q) => q.text), ...x.addenda.map((a) => a.text), x.report?.summary ?? ""]);
    const why = (r: string): string => (own.has(r) || r === "answered" ? r : bareReason(r));
    return {
      ...x,
      checkSteps: x.checkSteps && phoneSteps(x.checkSteps),
      title: titleForPhone(x.title, x.id !== x.rootId),
      ...(x.statusReason ? { statusReason: why(x.statusReason) } : {}),
      ...(x.hold ? { hold: { ...x.hold, text: t(`task.reason.${ON_PC}`) } } : {}),
      ...(x.env ? { env: {
        ...x.env,
        ...(x.env.server?.error ? { server: { ...x.env.server, error: bareReason(x.env.server.error) } } : {}),
        ...(x.env.setup?.error ? { setup: { ...x.env.setup, error: bareReason(x.env.setup.error) } } : {}),
      } } : {}),
      events: x.events.map((e) => (/^(status:|error:|place:|env:|session:(error|attention)|snapshot:|folder:kept)/.test(e.type) ? { ...e, text: why(e.text) } : e)),
      qa: x.qa.map((r) => ({
        ...r,
        ...(r.verify ? { // What a check printed can name anything of this computer.
          // Whether they could run is told from what they printed, which stays here.
          verify: { status: checksOutcome(r.verify) === "error" ? "error" : r.verify.status, ...(r.verify.cause ? { cause: checksOutcome(r.verify) === "fail" && r.verify.cause !== "change" ? "unknown" as const : r.verify.cause } : {}), steps: r.verify.steps && phoneSteps(r.verify.steps),
            summary: r.verify.status === "passed" || r.verify.status === "skipped"
              ? [...new Set(r.verify.summary.match(/\b(typecheck|type-check|tsc|lint|test|build)\b(?= ✓)/g) ?? [])].join(", ")
              : [[...new Set(r.verify.summary.match(/\b(typecheck|type-check|tsc|lint|test|build)\b/g) ?? [])].join(", "), t(`task.reason.${ON_PC}`)].filter(Boolean).join(" · ") } } : {}),
        results: Object.fromEntries(Object.entries(r.results).map(([k, v]) => [k, v && couldNotRun(v) ? { ...v, summary: bareReason(v.summary), defects: [] } : v])),
      })),
    };
  });
  return {
    ...s,
    tasks: tasks.map((x) => asAsked(x as Task, s.decisions) as TaskView),
    hosts: s.hosts.map((h) => (h.bare ? { ...h, name: "" } : h)),
    live: Object.fromEntries(Object.entries(s.live).flatMap(([id, l]): [string, Live][] => {
      const task = tasks.find(x => x.id === id);
      const root = tasks.find(x => x.id === task?.rootId);
      const start = root?.qa.at(-1)?.startedAt ?? 0;
      if (!task || l.at < start || !currentLive(asTask(task), root && asTask(root), l)) return [];
      return [[id, l.state === "fail" ? { ...l, note: undefined, what: programOf(l.what ?? "") } : nearby(l, task.cwd)]];
    })),
    decisions: s.decisions.map((o) => {
      const x = tasks.find((k) => k.id === o.taskId);
      const d = { ...o, taskTitle: titleForPhone(o.taskTitle, o.taskId !== o.rootId) };
      if (d.kind === "account") return { ...d, text: x?.hold?.text ?? t(`task.reason.${ON_PC}`) };
      if (d.kind === "stuck") return { ...d, text: x?.report?.summary ?? bareReason(d.text) };
      if (d.kind !== "qa") return d;
      return { ...d, reason: bareReason(d.reason),
        // What the checks printed: as short as in the task itself.
        ...(/^verify_/.test(d.reason) ? { text: x?.qa.at(-1)?.verify?.summary ?? "", trouble: undefined }
          : d.trouble ? { trouble: [...new Set(d.trouble.map(bareReason))] } : {}) };
    }),
  };
}

export function familyReceipt(all: TaskView[]) {
  const rows = all.filter(x => x.unseen && x.cursor).map(x => ({ id: x.id, cursor: x.cursor! }));
  return { rows, receipt: rows.length ? createHash("sha256").update(JSON.stringify(rows)).digest("hex") : "" };
}

export function createView(raw: () => TasksState) {
  const state = (): TasksState => forPhone(raw());
  const family = (s: TasksState, rootId: string): TaskView[] => s.tasks.filter((x) => x.rootId === rootId);
  const profile = (s: TasksState, x: Pick<TaskView, "profileId" | "agent">): string => s.settings.profiles.find((p) => p.id === x.profileId)?.label ?? agentName(x.agent);
  /** Two folders of the same name are told apart as in the window. */
  const apart = new WeakMap<TasksState, Map<string, string>>();
  const nameOfProject = (s: TasksState, dir: string): string => {
    const plainName = (d: string): string => s.settings.projects[d]?.name || base(d);
    if (!apart.has(s)) apart.set(s, tellApart(projectsOf(s.tasks.filter((x) => x.id === x.rootId).map(asTask), ownProjects(s.settings.projects)).map((p) => ({ dir: p.dir, name: plainName(p.dir) }))));
    return apart.get(s)!.get(dir) ?? plainName(dir);
  };
  const live = (s: TasksState, x: TaskView): string => liveLine(asTask(x), s.live[x.id]).slice(0, 200);
  const pillOf = (x: TaskView, root?: TaskView): Pill => { const { text, tone } = x.id === x.rootId ? shownState(asTask(x)) : statusOf(asTask(x), root); return { text, tone }; };

  const placeOf = (s: TasksState, x: TaskView): string => placeLabel(x, s.settings.profiles, s.hosts);
  const envOf = (s: TasksState, x: TaskView): EnvFacts => {
    const all = family(s, x.rootId);
    return isQaRole(x.role) ? { rows: [], server: null, tidy: false } : envFacts(x, all, s.settings.projects[projectOf(all.find((k) => k.id === x.rootId) ?? x)]?.env, placeOf(s, x));
  };

  /** Why a task has not ended, in the words of the window. */
  const stands = (s: TasksState, x: TaskView): { line: string; then: string; facts: string } | null => {
    if (x.id !== x.rootId || isFinished(x.status)) return null;
    const st = standingOf(asTask(x), family(s, x.id).map(asTask));
    const said = standingText(st, (k) => (isQaRole(k.role) ? `${t(`task.role.${k.role}`)} (${profile(s, k)})` : `${k.id} ${k.title}`));
    return said && { ...said, facts: [st.total ? t("task.stand.progress", { done: String(st.done), total: String(st.total) }) : "", st.asks ? t("task.stand.asks", { n: String(st.asks) }) : ""].filter(Boolean).join(" · ") };
  };

  function row(s: TasksState, x: TaskView): TaskRow {
    const all = family(s, x.id);
    const kids = all.filter((k) => k.id !== x.id && !isQaRole(k.role) && k.status !== "cancelled");
    const p = progressOf(asTask(x), kids.map(asTask));
    // Whoever waits for the user speaks for the whole.
    const says = isFinished(x.status) && x.status !== "failed" ? x : (all.find((k) => needsUser(asTask(k))) ?? x);
    const st = statusOf(asTask(says), x);
    const held = waitView(asTask(says), s.tasks.map(asTask));
    const own = shownState(asTask(says));
    const check = says === x && own.check;
    const qa = check ? null : qaShort(asTask(x));
    const brief = returnGroup(all, s.decisions.some(d => d.rootId === x.id));
    return {
      ...(brief ? { brief, receipt: familyReceipt(all).receipt } : {}),
      id: x.id, title: x.title, status: check ? { text: own.text, tone: own.tone } : { text: st.text, tone: st.tone }, ...(check ? { check } : {}), note: plain((check ? checkLine(reviewOf(asTask(x))) : held?.line ?? (["running", "delegated", "checking"].includes(says.status) ? stands(s, says)?.line : undefined) ?? st.note).split("\n")[0]!).slice(0, 200), live: familyLive(x, all, (k) => live(s, k), (k) => profile(s, k)), pulse: isFinished(x.status) ? 0 : mark(JSON.stringify([all.map(k => s.live[k.id]), x.qa.at(-1)?.startedAt, x.checkSteps, x.qa.at(-1)?.verify?.steps, x.checkSteps?.some(k => k.status === "running" || k.status === "queued") ? Math.floor(Date.now() / 1000) : 0, x.followUps?.map(f => [f.id, f.revision]), x.activeFollowUp?.id])), who: profile(s, x),
      folder: projectOf(x), project: nameOfProject(s, projectOf(x)), done: kids.length ? p.done : 0, total: kids.length ? p.total : 0,
      waiting: s.decisions.filter((d) => d.rootId === x.id).length,
      updatedAt: Math.max(...all.map((k) => k.updatedAt)), workedMs: x.activeMs, workingSince: x.workingSince ?? 0,
      finished: isFinished(x.status), archived: Boolean(x.archived), team: x.origin?.kind === "team" ? x.origin.channel : "",
      stage: stageOf(asTask(x), all.map(asTask)), files: x.versions?.at(-1)?.files.length ?? x.report?.artifacts.length ?? 0,
      ...(qa ? { qa } : {}),
    };
  }

  function round(s: TasksState, root: TaskView, r: QaRound, only?: QaKind): Block[] {
    const kinds = only ? [only] : [...r.carried, ...r.kinds];
    const out: Block[] = [];
    if (!only) {
      if (r.verdict === "skipped") out.push({ t: "hint", text: t(`task.qaWhy.${r.reason}`) });
      const of = versionLines(r);
      if (of.length) out.push({ t: "facts", rows: [[t("task.qa.of"), of.join("\n")]] });
      if (r.left?.length) out.push({ t: "hint", text: t("task.qa.left", { list: r.left.slice(0, 6).join(", ") }) });
      const next = root.qa.find((k) => k.n === r.n + 1);
      if (next && r.verdict && r.verdict !== "skipped") out.push({ t: "hint", text: t(tookOver(next) ? "task.qa.keptBy" : "task.qa.after", { n: String(next.n) }) });
    }
    if (!only && r.verify && r.verify.status !== "skipped") {
      const ok = r.verify.status === "passed";
      const said = checksSaid(r.verify);
      out.push({ t: "rows", items: [{ title: t("task.qa.verify"), sub: said.why, pill: { text: said.text, tone: said.tone } }] });
      if (r.verify.detail && !ok) out.push({ t: "code", text: r.verify.detail });
    }
    if (!only && r.verify?.status === "skipped") out.push({ t: "hint", text: [t("task.qa.verify"), t("task.step.skipped"), t("task.step.skip")].join(" · ") });
    if (!only && r.verify?.steps?.length) out.push(checkRows(r.verify.steps, currentRound(root) === r));
    if (kinds.length) out.push({ t: "h", text: getLocale() === "ko" ? "독립 검수" : "Independent review" });
    for (const k of kinds) {
      const res = r.results[k];
      const v = kindVerdictOf(asTask(root), r, k);
      out.push({ t: "rows", items: [{ title: t(`task.role.qa-${k}`), ...(res ? { sub: foundText(res) } : {}), pill: { text: t(`task.verdict.${v}`), tone: verdictTone(v) } }] });
      if (!res) continue;
      if (res.adjusted) out.push({ t: "hint", text: t(`task.adjusted.${res.adjusted}`) });
      for (const d of res.defects)
        out.push({ t: "fold", title: `${foundTitle(res)}: ${d.title}`, blocks: [{ t: "facts", rows: (["steps", "expected", "actual", "cause", "evidence"] as const).filter((f) => d[f]).map((f) => [t(`task.defect.${f}`), d[f]!]) }] });
      if (res.cases.length)
        out.push({ t: "fold", title: `${t("task.sec.cases")} ${res.cases.filter((c) => c.result === "pass").length}/${res.cases.length}`, blocks: [{ t: "rows", items: res.cases.map((c) => ({ title: c.name, ...(c.evidence ? { sub: c.evidence } : {}), pill: { text: c.result === "pass" ? "✓" : c.result === "fail" ? "✕" : "?", tone: c.result === "pass" ? "ok" : c.result === "fail" ? "bad" : "need" } })) }] });
      out.push(...listBlock(t("task.sec.unverified"), res.unverified));
      const reviewer = s.tasks.find((x) => x.rootId === root.id && x.role === qaRole(k));
      if (res.evidence.length) out.push({ t: "h", text: t("task.sec.evidence") }, ...fileBlock(reviewer?.id ?? root.id, res.evidence));
    }
    return out;
  }
  const roundTitle = (x: TaskView, r: QaRound): string => [
    t("task.qa.round", { n: String(r.n) }),
    r.stopped && verifyFailed(r)
      ? [t("task.qa.verify"), checksSaid(r.verify!).text].join(" ")
      : t(`task.verdict.${verdictOf(asTask(x), r)}`),
    roundStateText(roundState(asTask(x), r)),
  ].filter(Boolean).join(" · ");

  function actions(s: TasksState, x: TaskView, root: TaskView): ActionView[] {
    const isRoot = x.id === x.rootId;
    const out: ActionView[] = [];
    const add = (id: PhoneAction, tone: ActionView["tone"] = "", confirm = "", label = t(`task.act.${id}`), hint = tipOf(id)): void => { if (!out.some((a) => a.id === id)) out.push({ id, label, tone, confirm, hint }); };
    const live = !isFinished(root.status) || isRoot;
    if (live && x.hold) {
      if (x.hold.resetsAt && !x.hold.auto && x.hold.resetsAt > Date.now()) add("wait");
      add("resume", "", "", t("task.act.tryNow"));
    } else if (live && x.status === "paused") add("resume", "primary");
    else if (live && x.status === "queued") waitView(asTask(x), s.tasks.map(asTask))?.how.forEach((h, i) => add(h.id, i ? "" : "primary", h.confirm, h.label, h.detail));
    else if (live && x.waitingFor === "decision") {
      const fixable = fixableOf(asTask(x));
      if (fixable) add("fix", "primary");
      add("recheck", fixable ? "" : "primary");
      add("accept");
    } else if (live && (x.status === "failed" || x.status === "blocked")) {
      add("retry", "primary");
      if (x.status === "blocked") add("accept");
    }
    if (!isSettled(x.status) && x.status !== "paused") add("pause");
    if (isRoot && x.report && (x.status === "done" || x.status === "waiting")) add("recheck");
    if (x.status === "cancelled") add("retry");
    if (isRoot && isFinished(x.status)) add(x.archived ? "unarchive" : "archive");
    const e = envOf(s, x);
    if (e.server?.canStart) add("server-start");
    if (e.server?.canStop) add("server-stop");
    if (e.tidy) add("tidy", "", t("task.env.tidyConfirm"));
    if (!isFinished(x.status)) add("cancel", "danger", t("task.cancelConfirm"));
    return out;
  }

  function profiles(s: TasksState): Array<{ id: string; label: string; ready: boolean }> {
    const use = (p: AgentProfile): string => {
      const u = accountUse(s.accounts[accountKey(p)], Date.now());
      return u.state === "out" ? (u.resetsAt ? t("task.use.out", { time: clockTime(u.resetsAt) }) : t("task.use.broken")) : u.left === undefined ? "" : t("task.use.left", { n: String(Math.round(u.left)) });
    };
    return s.settings.profiles
      .map((p) => ({ id: p.id, label: [p.label, p.model, use(p)].filter(Boolean).join(" · "), ready: canRunProfile(p, s) && !s.signedOut.includes(p.id) && (!p.connection || s.services[p.connection]?.state === "ready") }));
  }

  const nameIn = (s: TasksState) => (id: string): string => {
    if (id === "user") return t("task.dec.by.user");
    if (id.startsWith("profile:")) return s.settings.profiles.find((p) => p.id === id.slice(8))?.label ?? "AI";
    const x = s.tasks.find((k) => k.id === id);
    return !x ? id : x.id === x.rootId || isQaRole(x.role) ? `${t(`task.role.${x.role}`)} · ${profile(s, x)}` : x.title.slice(0, 60);
  };
  const MAX_ITEMS = 120;
  const MAX_TEXT = 20_000;
  const cut = (v: string): string => (v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT)}…` : v);
  /** The conversation as in the window (src/renderer/tasks-chat.ts). */
  function talk(s: TasksState, x: TaskView, log: ActivityLog): ChatView[] {
    const root = s.tasks.find((k) => k.id === x.rootId) ?? x;
    const name = nameIn(s);
    // A question that waits stands once, as the card that answers it.
    return chatOf(asTask(x), family(s, x.rootId).map(asTask), log, (dir) => nameOfProject(s, dir))
      .filter((i) => isFinished(x.status) || i.k !== "move" || i.move.kind !== "question" || i.move.to !== "user" || i.move.state !== "open").slice(-MAX_ITEMS).map((i): ChatView => {
      const v: ChatView = { key: `${i.k}${mark(i.key).toString(36)}`, at: i.at, k: i.k, title: "", text: "", tone: "", copy: "", rows: [] };
      switch (i.k) {
        case "user": return { ...v, text: cut(i.text) };
        case "ai": return { ...v, text: cut(i.text) };
        case "steps": return { ...v, title: stepsText(i.items), tone: i.items.some((k) => k.state === "fail") ? "bad" : "", rows: i.items.slice(-60).map((k) => ({ title: maskSecrets(k.title).slice(0, 300), state: k.state === "run" && (x.session !== "working" || i.at < (root.qa.at(-1)?.startedAt ?? 0)) ? "" : k.state ?? "" })) };
        case "move": { const m = movesText(told(i), name); return { ...v, title: m.title, text: cut(m.body), tone: m.tone }; }
        case "note": return { ...v, text: i.lines.join("\n"), tone: i.tone };
        default: {
          const p = x === root ? qaShort(asTask(x)) : null;
          return { ...v, title: t(i.earlier ? "task.chat.earlier" : x !== root ? "task.chat.partReport" : isFinished(x.status) ? "task.chat.final" : "task.chat.report"), tone: i.earlier ? "earlier" : p?.tone ?? "", text: cut(reportText("", i.report).replace(/^# \n\n/, "")), copy: cut(reportText(x.title, i.report)) };
        }
      }
    });
  }
  /** Who told, gave and answered whom, by what the user had asked for; the latest first. */
  /** What a part was given names folders of this computer; its title, which stands in the line, says enough here. */
  const told = (i: { move: Move; more?: Move[] }): typeof i => (i.move.kind === "delegate" && !i.more?.length ? { move: { ...i.move, text: "" } } : i);
  const moveRows = (s: TasksState, root: TaskView, list: Move[]): Block => ({ t: "rows", items: movesTogether(list).reverse().slice(0, 60).map((i) => {
    const m = i.move;
    const x = movesText(told(i), nameIn(s));
    const part = i.more ? undefined : [m.from, m.to].find((id) => id !== "user" && id !== root.id && id !== root.rootId);
    return { title: x.title, sub: maskSecrets(plain(x.body)).slice(0, 400), pill: { text: t(`task.collab.group.${groupOf(m.kind)}`), tone: (["ok", "bad", "need"].includes(x.tone) ? x.tone : m.kind === "review" ? "rest" : "work") as Tone }, side: dayTime(m.at), ...(part ? { open: part } : {}) };
  }) });
  function together(s: TasksState, root: TaskView): Block[] {
    const all = chaptersOf(asTask(root), movesOf(asTask(root), family(s, root.id).map(asTask))).filter((c) => c.moves.length).reverse().slice(0, 12);
    return all.map((c, i): Block => (i ? { t: "fold", title: `${clockTime(c.at)} · ${plain(c.ask.text).slice(0, 100)}`, blocks: [moveRows(s, root, c.moves)] } : moveRows(s, root, c.moves)));
  }

  return {
    projects: (s: TasksState): ProjectRow[] =>
      projectsOf(s.tasks.filter((x) => x.id === x.rootId).map(asTask), ownProjects(s.settings.projects)).slice(0, 100).map((p) => {
        const rs = p.roots as TaskView[];
        const at = rs.map((r) => { const v = stageOf(asTask(r), family(s, r.id).map(asTask)); return v !== "need" && !r.archived && shownState(asTask(r)).check ? "check" : v; });
        const doing = rs.flatMap((r) => family(s, r.id)).filter((x) => x.session === "working" && !isFinished(x.status));
        const done = rs.filter((r) => r.status === "done" && r.finishedAt).sort((a, b) => b.finishedAt! - a.finishedAt!)[0];
        const said = (k: string): string => {
          const r = rs[at.findIndex((v) => v === k)];
          return r ? `${k === "check" ? shownState(asTask(r)).text : statusText(asTask(r))}: ${r.title}` : "";
        };
        return {
          dir: p.dir, name: nameOfProject(s, p.dir), path: shortPath(p.dir, 3),
          need: at.filter((k) => k === "need").length, check: at.filter((k) => k === "check").length, working: at.filter((k) => k === "working" || k === "checking").length, waiting: at.filter((k) => k === "waiting").length,
          live: busyLine(doing, (x) => profile(s, x)),
          // Older apps show `last` only: there it says what waits, when nothing else would.
          ask: said("need"),
          last: said("need") || (doing.length ? "" : said("check") || said("waiting")) || (done ? t("phone.lastDone", { title: done.title, time: clockTime(done.finishedAt!) }) : ""),
        };
      }),
    /** The same story as in the window, ready to draw. The first four fields of `steps` are for older apps. */
    activity(id: string, all: ActivityLog): (FlowView & { chat: ChatView[] } & { steps: Array<{ kind: string; text: string }> }) | null {
      const s = state();
      const x = s.tasks.find((k) => k.id === id);
      if (!x) return null;
      const log = { ...all, steps: all.steps.map((k) => stepForPhone(k.kind === "tool" && k.state !== "fail" ? { ...k, text: nearPath(k.text, x.cwd) } : k)) };
      // Masked before it is cut and before its marks are taken out.
      const steps = safe(log.steps);
      const told = (k: TaskView): Task => ({ ...asTask(k), events: k.events.map((e) => ({ ...e, text: maskSecrets(e.text) })) });
      const root = s.tasks.find(k => k.id === x.rootId);
      const start = root?.qa.at(-1)?.startedAt ?? 0;
      const recent = steps.filter(k => (k.at ?? 0) >= start);
      const plan = (start && !recent.length) || (isQaRole(x.role) && !s.live[id]) ? [] : log.plan;
      const l = currentLive(asTask(x), root && asTask(root), liveOf(recent, plan));
      const items = flowOf(told(x), family(s, x.rootId).map(told), { steps }, (k) => maskSecrets(`${taskName(k)} · ${profile(s, k as TaskView)}`), (dir) => nameOfProject(s, dir)).reverse().slice(0, 250);
      return {
        chat: safe(talk(s, x, log)),
        items: items.map((i) => ({ key: `${i.kind}${i.at}:${mark(i.key).toString(36)}`, at: i.at, kind: i.kind, who: i.who ?? "", title: i.title, body: (i.body ?? "").length > 6000 ? `${i.body!.slice(0, 6000)}…` : (i.body ?? ""), md: Boolean(i.md), diff: Boolean(i.diff), state: i.state === "run" && (x.session !== "working" || i.at < start) ? "" : (i.state ?? ""), ms: i.ms ?? 0 })),
        plan, said: l?.said ?? "", now: liveLine(asTask(x), l), at: l?.at ?? 0,
        note: log.source === "none" && x.sessions.length && x.agent !== "claude" && x.agent !== "codex" ? t("task.flow.noRecord") : log.source === "calls" ? t("task.flow.callsOnly") : "",
        steps: steps.slice(-120).map((k) => ({ kind: k.kind, text: k.kind === "tool" ? `[${k.tool}] ${oneLine(nearPath(k.text, x.cwd)).slice(0, 300)}` : k.text })),
      };
    },
    changes: (c: TaskChanges | { error: string }): Record<string, unknown> =>
      "error" in c
        ? { repo: false, files: [], note: t(c.error === "folder_gone" ? "task.reason.folder_gone" : "task.changes.noBase") }
        : { repo: true, branch: c.branch, note: c.files.length ? t("task.changes.since", { n: String(c.files.length + c.more) }) : t("task.changes.none"), files: c.files.map((f) => ({ path: f.path, status: f.kind === "new" ? "A" : f.kind === "gone" ? "D" : "M", add: f.added ?? 0, del: f.removed ?? 0, note: f.before ? t("task.changes.before") : "" })) },
    diffError: (error: string): string => t(`task.changes.error.${["no_before", "gone", "binary"].includes(error) ? error : "other"}`),
    rows: (s: TasksState): TaskRow[] => {
      const roots = s.tasks.filter((x) => x.id === x.rootId);
      const old = Date.now() - 60 * 86_400_000;
      const all = roots.filter((x) => !x.archived || x.updatedAt > old).map((x) => row(s, x)).sort((a, b) => b.updatedAt - a.updatedAt);
      // What has not ended is always there. Of the rest the latest, and some of every project, however busy another one is.
      let done = 0;
      const per = new Map<string, number>();
      return all.filter((x) => {
        // A failed one that waits for an answer is not over for the user.
        if (x.brief || !x.finished || x.stage === "need" || x.waiting > 0) return true;
        const n = (per.get(x.folder) ?? 0) + 1;
        per.set(x.folder, n);
        return ++done <= MAX_DONE || n <= MIN_DONE;
      }).map((x) => safe(x));
    },
    decisions: (s: TasksState): DecisionView[] => safe(s.decisions.map(decisionView)),
    profiles,

    /** `sent`: instructions of the asking phone whose answer it never got. It hears of these only, and of no other ids. */
    detail(id: string, shareText: (id: string) => string, issue: (x: TaskView) => Block[] = () => [], sent: string[] = []): TaskDetail | null {
      const s = state();
      const x = s.tasks.find((k) => k.id === id);
      const root = x && s.tasks.find((k) => k.id === x.rootId);
      if (!x || !root) return null;
      const isRoot = x === root;
      const qa = isQaRole(x.role);
      const sections: Section[] = [];
      const add = (key: string, title: string, blocks: Block[], open = true): void => { if (blocks.length) sections.push({ id: key, title, open, blocks }); };


      const current = currentRound(root);
      const pending = isRoot && x.qa.length > 0 && !current;
      const stand = stands(s, x);
      const ko = getLocale() === "ko";
      const uncertain = family(s, root.id).some(v => v.uncertainInstructions?.length);
      const event = x.events.at(-1)?.type;
      const instructionState = event === "progress:status"
        ? [statusText(asTask(x)), taskClock(asTask(x)), live(s, x)].filter(Boolean).join(" · ")
        : event === "follow:queued" && x.followUps?.length ? t("task.event.follow:queued") : receiptText(x);
      if (preparing(asTask(x)) && isRoot && !x.checkSteps?.length) add("automatic", t("task.qa.verify"), [{ t: "hint", text: x.qa.length ? t("task.qa.preparing") : beforeReview(x) }]);
      if (isRoot && x.checkSteps?.length && x.status === "checking" && !current?.verify?.steps?.length)
        add("automatic", t("task.qa.verify"), [checkRows(x.checkSteps, true)]);
      if (uncertain) add("recovery", t("phone.onlyPc"), [{ t: "p", text: ko ? "마지막 지시가 AI에 전달됐는지 확인되지 않았습니다. PC에서 고를 때까지 Drift는 지시를 보내거나 세션을 자동으로 시작하지 않습니다. PC에서 터미널은 직접 열 수 있으며, 열어도 대기 중인 지시는 전송되지 않습니다." : "It is not known whether the AI got the last instruction. Until you choose on the PC, Drift sends nothing and starts no session by itself. You can still open the terminal on the PC yourself; that does not send what waits." }]);
      const checks = isRoot && x.doneCriteria?.length ? reviewEvidence(asTask(x)) : null;
      if (checks) {
        const labels = ko ? { pass: "확인됨", fail: "실패", unverified: "미확인" } : { pass: "Verified", fail: "Failed", unverified: "Unverified" };
        add("conditions", t("task.sec.done"), [
          ...(checks.obsolete ? [{ t: "hint" as const, text: ko ? "이전 검수 · 다시 확인해야 합니다." : "Earlier review · recheck required" }] : []),
          { t: "rows", items: checks.rows.map(row => ({
            title: row.id + " · " + row.text, side: labels[row.status as keyof typeof labels],
            sub: row.cases.map(c => [c.name, c.evidence, ...((c.files ?? []).map(f => path.basename(f)))].filter(Boolean).join(" · ")).join("\n"),
          })) },
        ]);
      }
      if (stand) add("stand", t("task.sec.stand"), [{ t: "p", text: stand.line }, { t: "hint", text: [stand.then, stand.facts].filter(Boolean).join("\n") }]);

      const r = x.report;
      const last = x.versions?.at(-1);
      if (r) {
        const kept = new Set((last?.files ?? []).map((f) => f.name));
        const checks = isRoot ? checksOf(asTask(x)) : [];
        const notes = qaNotes(asTask(x));
        const review = isRoot ? reviewOf(asTask(x), s.decisions.some((d) => d.rootId === x.id)) : null;
        // What was checked stands before what the AI says about its own work.
        if (checks.length || review?.ask || review?.later) add("checks", t("task.sec.qa"), [...(review?.defects.length ? [{ t: "list", items: review.defects.slice(0, 5) } as Block] : []), ...(review?.next ? [{ t: "p", text: review.next } as Block] : []), ...(review ? [{ t: "rows", items: reviewTiles(asTask(x), review).map((k, i) => ({ title: k.name, pill: { text: k.text, tone: k.tone }, sub: i ? "" : checks.filter((c) => c.name === t("task.qa.verify") && !k.text.startsWith(c.text)).map((c) => c.text).join(" · ") })) } as Block] : []), ...(notes && !review?.defects.length ? [{ t: "p", text: notes } as Block] : [])]);
        add("result", t(isRoot && x.status === "checking" ? "task.sec.resultClaimed" : "task.sec.result"), [
          { t: "md", text: r.summary },
          ...(r.changedFiles.length ? [{ t: "h", text: t("task.sec.files") } as Block, ...fileBlock(x.id, r.changedFiles)] : []),
          ...(r.artifacts.some((a) => !kept.has(base(a))) ? [{ t: "h", text: t("task.sec.artifacts") } as Block, ...fileBlock(x.id, r.artifacts.filter((a) => !kept.has(base(a))))] : []),
          ...listBlock(t("task.sec.checks"), r.checks),
          ...listBlock(t("task.sec.unverified"), r.unverified),
        ]);
      }
      add("git-policy", t("task.opt.git"), [{ t: "p", text: gitSummary(asTask(x), gitStanding(s.settings, asTask(root), asTask(x))) }, { t: "hint", text: t("task.git.onPc") }], x.events.some(e => e.type === "git:blocked"));
      const before = (x.earlier ?? []).slice().reverse();
      if (before.length) add("earlier", t("task.sec.earlier"), before.map((k) => ({ t: "fold", title: `${clockTime(k.at)} · ${reportLine(k.summary).slice(0, 120)}`, blocks: [{ t: "md", text: k.summary }, ...listBlock(t("task.sec.checks"), k.checks), ...listBlock(t("task.sec.unverified"), k.unverified)] }) as Block), false);
      if (last) add("outputs", t("task.sec.outputs"), [{ t: "files", task: x.id, items: last.files.map((f) => ({ name: f.name, ref: f.path, size: f.size, image: isImage(f.name) })) }]);
      const kids = family(s, x.id).filter((k) => k.id !== x.id);
      if (isRoot && kids.length)
        add("team", t("task.sec.team"), ((): Block[] => {
          const crew = crewOf(asTask(x), family(s, x.id).map(asTask));
          const rows = (list: Task[]): Block => ({ t: "rows", items: (list as TaskView[]).map((k) => ({
          title: isQaRole(k.role) ? t(`task.role.${k.role}`) : k.title,
          sub: [isQaRole(k.role) ? "" : t(`task.role.${k.role}`), profile(s, k), runsOf(asTask(k)).length > 1 ? t("task.team.goes", { n: String(runsOf(asTask(k)).length) }) : "", crew.active.includes(k) ? live(s, k) : crew.waiting.includes(k) ? (waitView(asTask(k), s.tasks.map(asTask))?.line ?? "") : "", k.dependsOn.length ? t("task.meta.after", { ids: k.dependsOn.map((id) => s.tasks.find((o) => o.id === id)?.title ?? id).join(", ") }) : ""].filter(Boolean).join(" · "),
          pill: pillOf(k, root), side: taskClock(asTask(k)), open: k.id,
          })) });
          const group = (label: string, list: Task[]): Block[] => (list.length ? [{ t: "h", text: t(label) }, rows(list)] : []);
          const ended = crew.ended.length ? rows(crew.ended) : null;
          return [
            ...group("task.team.active", crew.active), ...group("task.team.waiting", crew.waiting),
            ...(!crew.active.length && !crew.waiting.length && !isFinished(x.status) ? [{ t: "hint", text: t("task.team.none") } as Block] : []),
            // What has ended is history: folded while the task goes on.
            ...(ended ? (isFinished(x.status) && crew.ended.length <= 4 ? [ended] : [{ t: "fold", title: t("task.team.ended", { n: String(crew.ended.length) }), blocks: [ended] } as Block]) : []),
          ];
        })());
      if (isRoot) {
        add("team-stage", t("task.tab.team"), [{ t: "hint", text: teamStage(x, kids) }]);
        if (!x.qa.length && !pending && x.status !== "checking")
          add("qa-stage", t("task.sec.qa"), [{ t: "hint", text: beforeReview(x) }]);
      }
      if (isRoot && kids.length) add("collab", t("task.collab.talk"), together(s, x));
      if (pending && !preparing(asTask(x))) add("recheck-pending", t("task.review.now"), [{ t: "hint", text: t("task.follow.pending") }]);
      if (isRoot) for (const r of [...x.qa].reverse()) {
        const active = current === r;
        const prefix = t(active ? "task.sec.qa" : "task.follow.previous");
        add("qa-" + r.n, prefix + " · " + roundTitle(x, r), round(s, x, r), active);
      }
      if (qa && root.qa.length) {
        const r = root.qa.at(-1)!;
        add("qa-" + r.n, [current === r ? t("task.sec.qa") : t("task.follow.previous"), roundTitle(root, r)].join(" · "),
          round(s, root, r, qaKindOf(x.role)), current === r);
      }
      // What went between this one and the others, read beside its result.
      if (!isRoot) {
        const mine = movesOf(asTask(root), family(s, root.id).map(asTask)).filter((m) => m.kind !== "final" && (m.from === x.id || m.to === x.id)).slice(-40);
        if (mine.length) add("moves", t("task.peek.moves"), [moveRows(s, x, mine)]);
      }
      const e = envOf(s, x);
      if (e.server || e.rows.length)
        add("env", t("task.sec.env"), [
          ...(e.server ? [{ t: "rows", items: [{ title: t("task.env.server"), ...(e.server.url ? { sub: e.server.url } : {}), pill: { text: e.server.text, tone: e.server.tone as Tone } }] } as Block] : []),
          ...(e.rows.length ? [{ t: "facts", rows: e.rows } as Block] : []),
        ], Boolean(e.server));
      if (x.handoffs.length)
        add("workers", t("task.sec.workers"), x.handoffs.flatMap((h): Block[] => [
          { t: "rows", items: [{ title: `${h.from.model ? `${profile(s, h.from)} · ${h.from.model}` : profile(s, h.from)} → ${profile(s, h.to)}`, sub: `${clockTime(h.at)} · ${t(`task.handoff.${h.by === "policy" ? "auto" : "user"}`, { why: t(`task.handoff.why.${h.reason}`) })} · ${t("task.handoff.files", { n: String(h.files.length) })}` }] },
          { t: "fold", title: t("task.handoff.note"), blocks: [{ t: "code", text: h.note }] },
        ]));
      const o = x.origin;
      if (o)
        add("origin", t(o.kind === "ext" ? "ext.title" : "task.sec.team-origin"), [
          { t: "p", text: o.title },
          { t: "hint", text: o.shared ? t("task.origin.shared", { channel: o.shared.channel, time: clockTime(o.shared.at) }) : o.from ? t("task.origin.from", { from: o.from, channel: o.channel }) : o.channel },
          ...(o.kind === "team" && r && x.status === "done" ? [{ t: "share", text: shareText(x.id), files: (last?.files ?? []).map((f) => f.path), channel: o.channel, again: Boolean(o.shared) } as Block] : []),
          ...issue(x),
        ]);
      add("proposals", t("task.sec.proposals"), x.proposals.map((p): Block => ({ t: "propose", id: p.id, title: p.title, text: [p.reason, p.goal].filter(Boolean).join("\n\n"), taken: Boolean(p.taken) })));
      if (!qa)
        add("goal", t(isRoot ? "task.sec.goal" : "task.sec.subgoal"), [
          ...(x.goal ? [{ t: "md", text: x.goal } as Block] : []),
          ...(x.attachments?.length ? [{ t: "h", text: t("task.sec.attachments") } as Block, { t: "files", task: x.id, items: x.attachments.map((a) => ({ name: a.name, ref: a.path, size: a.size, image: isImage(a.name) })) } as Block] : []),
          ...listBlock(t("task.sec.done"), x.doneCriteria),
          ...listBlock(t("task.sec.addenda"), x.addenda.map((a) => a.text)),
        ], !r);
      const qs = x.questions.filter((k) => k.answer && k.answer !== "-");
      add("questions", t("task.sec.questions"), qs.length ? [{ t: "facts", rows: qs.map((k) => [k.text, k.answer!]) }] : [], false);
      const facts: Array<[string, string]> = [[t("task.new.folder"), shortPath(x.cwd, 3)]];
      if (x.worktree) facts.push([t("task.meta.worktree"), x.worktree.branch]);
      if (x.scope.length) facts.push([t("task.meta.scope"), x.scope.join(", ")]);
      if (isRoot) facts.unshift([t("task.meta.project"), nameOfProject(s, projectOf(x))]);
      facts.push(...timeRows(asTask(x), Date.now()));
      add("details", t("task.sec.details"), [{ t: "facts", rows: facts }], false);
      add("activity", t("task.sec.activity"), ((): Block[] => {
        const events = x.events.map((e) => ({ title: eventText(e.type === "project" ? { ...e, text: nameOfProject(s, e.text) } : e, x.report?.summary), side: dayTime(e.at) })).filter((e) => e.title).reverse().slice(0, 60);
        return events.length ? [{ t: "rows", items: events }] : [];
      })(), false);

      const closed = x.status === "cancelled" || root.archived || (!isRoot && isFinished(root.status)) || (qa && root.status !== "checking");
      const mine = s.decisions.filter((d) => (isRoot ? d.rootId === x.id : d.taskId === x.id)).map(decisionView);
      const st = pillOf(x, root);
      const all = s.tasks.map(asTask);
      const w = waitView(asTask(x), all);
      return safe({
        wait: w && { line: w.by.length ? w.short : w.line, hint: w.hint, by: w.by.slice(0, 6).map((o) => ({ id: o.id, title: taskName(o), sub: live(s, o as TaskView) || profile(s, o as TaskView), pill: pillOf(o as TaskView, s.tasks.find((k) => k.id === o.rootId)) })) },
        live: live(s, x) || helpersOf(x, family(s, x.rootId)).map((h) => `${taskName(h)} · ${live(s, h) || profile(s, h)}`).join("\n"), plan: planLine(s.live[x.id]),
        crew: ((hs) => (hs.length && x.session === "working" ? [x, ...hs] : hs))(helpersOf(x, family(s, x.rootId))).map((h) => ({ id: h.id, title: `${taskName(h)} · ${profile(s, h)}`, sub: live(s, h), pill: pillOf(h, root) })),
        id: x.id, rootId: x.rootId, parent: isRoot ? null : { id: root.id, title: root.title }, title: qa ? `${t(`task.role.${x.role}`)} · ${root.title}` : x.title, status: st,
        who: [isRoot && x.mode ? t(`task.mode.${x.mode}`) : t(`task.role.${x.role}`), profile(s, x), x.model ?? ""].filter(Boolean).join(" · "), session: sessionText(asTask(x)),
        workedMs: x.activeMs, workingSince: x.workingSince ?? 0, updatedAt: x.updatedAt,
        reviewStart: root.qa.at(-1)?.startedAt ?? 0,
        stand: Object.fromEntries(["pause", "cancel", "accept"].map((a) => [a, pressedFor(a, asTask(x), asTask(root)) ?? ""])),
        arrived: sent.filter((s) => [...(x.instructionIds ?? []), ...(x.followUps ?? []).map((f) => f.requestId), x.activeFollowUp?.requestId].some((r) => r?.endsWith(`:${s}`))),
        ...(isRoot && x.role === "lead" ? {
          instructionState,
          instructionReview: x.status === "checking",
          followUps: (x.followUps ?? []).map(phoneInstruction),
          ...(x.activeFollowUp ? { activeFollowUp: phoneInstruction(x.activeFollowUp) } : {}),
          instructionModes: x.archived ? [] : [
            { id: "auto", label: t(x.status === "checking" ? "task.follow.queue" : "task.follow.auto") },
            ...(!isFinished(x.status) ? [{ id: "after", label: t("task.follow.after") }] : []),
            { id: "now", label: t("task.follow.now") },
          ],
        } : {}),
        // A reviewer is briefed by Drift only, so nobody steers its verdict.
        say: qa || x.archived ? "" : t(x.waitingFor === "question" ? "task.input.answer" : "task.input.instruct"),
        ...(checks && x.report && !x.archived ? { retryConditions: retryConditions(asTask(x), ko) } : {}),
        actions: actions(s, x, root).filter(a => !uncertain || a.id !== "resume"), decisions: mine,
        need: mine.length || !(needsUser(asTask(x)) || x.hold || x.status === "paused") ? "" : x.status === "paused" && !x.hold ? t("task.stand.paused.then") : reasonText(asTask(x)) || statusText(asTask(x)),
        handoff: closed || uncertain ? [] : profiles(s).filter((p) => {
          const target = s.settings.profiles.find(k => k.id === p.id);
          return p.ready && target && permitted(s.settings, projectOf(root), target) && p.id !== x.profileId && (!x.sessions.length || canTakeOver(target, x));
        }).map(({ id: pid, label }) => ({ id: pid, label })),
        git: (root.kind ?? "dev") === "dev", log: x.sessions.length > 0, preview: Boolean(localServer(pageOf(root))), sections,
        review: ((r) => (r?.ask ? { line: r.next, act: r.ask === "again" ? t("task.act.recheck") : t("task.act.firstcheck") }
          : x.status === "paused" && !x.hold && r?.defects.length ? { title: r.title, defects: r.defects.slice(0, 5), line: r.next, act: t("task.act.resume"), action: "resume" } : null))(isRoot && (x.status === "done" || x.status === "paused") ? reviewOf(asTask(x)) : null),
        mode: isRoot ? x.mode ?? "" : "", modes: isRoot && !x.archived ? [...(x.mode ? [] : [""]), ...TASK_MODES].map((m) => ({ id: m, label: t(`task.mode.${m || "project"}`) })) : [],
      });
    },

    /** The pages of a project beside its tasks, as in the window (src/renderer/tasks-space.ts); "" = of all. */
    space(page: "sessions" | "results", dir = ""): Section[] {
      const s = state();
      const MAX = 30;
      const roots = s.tasks.filter((x) => x.id === x.rootId && (!dir || projectOf(x) === dir)).sort((a, b) => (b.finishedAt ?? b.updatedAt) - (a.finishedAt ?? a.updatedAt));
      const where = (r: TaskView): string => (dir ? "" : nameOfProject(s, projectOf(r)));
      const sub = (...k: string[]): string => k.filter(Boolean).join(" · ");
      const at = (x: TaskView, r: TaskView): string => (x === r ? r.title : `${isQaRole(x.role) ? t(`task.role.${x.role}`) : x.id} · ${r.title}`);
      type Item = Extract<Block, { t: "rows" }>["items"][number];
      const page_ = (id: string, title: string, items: Item[], none = ""): Section[] => (items.length || none ? [{ id, title, open: true, blocks: items.length ? [{ t: "rows", items: items.slice(0, MAX) }] : [{ t: "hint", text: none }] }] : []);
      if (page === "sessions") {
        const all = roots.filter((r) => !r.archived).flatMap((r) => family(s, r.id).map((x) => ({ x, r })));
        const busy = all.filter(({ x }) => x.session === "working" && !isFinished(x.status));
        // Not over yet: it waits for an answer, or rests between two turns.
        const isOpen = (x: TaskView): boolean => !isFinished(x.status) && ["starting", "attention", "idle"].includes(x.session) && !x.sessions.at(-1)?.endedAt;
        const resting = all.filter(({ x }) => x.sessions.length && isOpen(x));
        const past = all.filter(({ x }) => x.sessions.length && x.session !== "working" && !isOpen(x)).sort((a, b) => b.x.updatedAt - a.x.updatedAt);
        const on = all.filter(({ x }) => x.env?.server?.phase === "on");
        return [
          ...page_("now", t("space.sessions.now"), busy.map(({ x, r }) => ({ title: profile(s, x), sub: sub(where(r), at(x, r), live(s, x)), side: taskClock(asTask(x)), pill: pillOf(x, r), open: x.id })), t("space.sessions.none")),
          ...page_("open", t("phone.sessions.open"), resting.map(({ x, r }) => ({ title: profile(s, x), sub: sub(where(r), at(x, r)), pill: pillOf(x, r), open: x.id }))),
          ...page_("servers", t("space.sessions.servers"), on.map(({ x, r }) => ({ title: x.env!.server!.url ?? t("task.env.server"), sub: sub(where(r), r.title), open: x.id }))),
          ...page_("past", t("space.sessions.past"), past.map(({ x, r }) => ({ title: profile(s, x), sub: sub(where(r), at(x, r)), pill: pillOf(x, r), side: dayTime(x.updatedAt), open: x.id }))),
        ];
      }
      const reviewed = roots.flatMap((r) => { const q = r.qa.filter((k) => k.verdict && k.verdict !== "skipped").at(-1); return q ? [{ r, q }] : []; });
      const outs = roots.filter((r) => r.versions?.at(-1)?.files.length).slice(0, 10);
      return [
        ...page_("reports", t("space.results.reports"), roots.filter((r) => r.report).map((r) => ({ title: r.title, sub: sub(where(r), reportLine(r.report!.summary).slice(0, 200)), pill: pillOf(r), side: dayTime(r.finishedAt ?? r.updatedAt), open: r.id })), t("space.results.none")),
        ...page_("reviews", t("space.results.reviews"), reviewed.map(({ r, q }) => ({ title: r.title, sub: sub(where(r), t("task.qa.round", { n: String(q.n) }), reviewNow(asTask(r)) === q && !r.qaStale ? "" : roundStateText(roundState(asTask(r), q)), versionLines(q)[0] ?? ""), pill: ((v) => ({ text: t(`task.verdict.${v}`), tone: (r.qaStale && !r.qaLater ? "review" : r.qaStale ? "rest" : reviewNow(asTask(r)) !== q ? "rest" : verdictTone(v)) as Tone }))(verdictOf(asTask(r), q)), side: dayTime(q.startedAt), open: r.id })), t("space.results.noReview")),
        ...(outs.length ? [{ id: "outputs", title: t("space.results.outputs"), open: true, blocks: outs.flatMap((r): Block[] => [{ t: "h", text: r.title }, { t: "files", task: r.id, items: r.versions!.at(-1)!.files.slice(0, 6).map((f) => ({ name: f.name, ref: f.path, size: f.size, image: isImage(f.name) })) }]) }] : []),
      ];
    },

    usage(u: TaskUsage, project = ""): Section[] {
      const s = state();
      const from = new Date(Date.now() - 29 * 86_400_000);
      const day = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, "0")}-${String(from.getDate()).padStart(2, "0")}`;
      const rows = u.rows.filter((r) => r.day >= day && (!project || r.project === project));
      const usd = Object.values(u.estimatedUsd).reduce((a, b) => a + b, 0);
      const limits = s.settings.profiles.filter((p) => s.agents[p.agent] && p.runtime.kind === "local").map((p) => ({ p, a: s.accounts[accountKey(p)] })).filter((k) => k.a?.windows?.length);
      const name = (id: string): string => { const x = s.tasks.find((k) => k.id === id); return x ? `${id} ${x.title}` : id; };
      const missing = [...new Set(u.missing.map((m) => t(`task.use.missing.${m.why}`, { agent: agentName(m.agent as "claude") })))];
      return [
        { id: "limits", title: t("task.use.limits"), open: true, blocks: limits.length
          ? [{ t: "rows", items: limits.flatMap(({ p, a }) => a!.windows!.map((w) => ({ title: `${p.label} · ${w.name}`, side: `${Math.max(0, Math.round(100 - w.usedPercent))}%`, ...(w.resetsAt ? { sub: t("phone.reset", { time: clockTime(w.resetsAt) }) } : {}) }))) }]
          : [{ t: "hint", text: t("task.use.limitsNone") }] },
        { id: "tokens", title: `${t("task.use.tokens")} · ${t("task.use.period.30")}`, open: true, blocks: [
          { t: "facts", rows: [[t("task.use.tokens"), compact(rows.reduce((n, r) => n + totalTokens(r), 0))], ...(usd > 0 && !project ? [[t("task.use.estimate"), `≈ $${usd.toFixed(2)}`] as [string, string]] : [])] },
          { t: "h", text: t("task.use.by.model") },
          { t: "rows", items: groupUsage(rows, "model").slice(0, 8).map((g) => ({ title: g.key.replace(/^\w+:/, ""), side: compact(g.total) })) },
          ...(project ? [] : [{ t: "h", text: t("task.use.by.project") }, { t: "rows", items: groupUsage(rows, "project").slice(0, 20).map((g) => ({ title: nameOfProject(s, g.key), side: compact(g.total) })) }] as Block[]),
          { t: "h", text: t("task.use.by.rootId") },
          { t: "rows", items: groupUsage(rows, "rootId").slice(0, 20).map((g) => ({ title: name(g.key), side: compact(g.total) })) },
          ...(missing.length ? [{ t: "hint", text: t("task.use.missing", { list: missing.join(", ") }) } as Block] : []),
        ] },
      ];
    },
    locale: getLocale,
    folderName: (p: string): string => path.basename(p),
  };
}
export type PhoneView = ReturnType<typeof createView>;
