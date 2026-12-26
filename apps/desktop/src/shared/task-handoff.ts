/**
 * What an AI is told when it takes over a running task. Drift writes this from
 * what it knows and measures (task record, git, QA, the old session's log): the
 * previous AI may be out of quota or gone, so it is never asked for a summary.
 */
import { isQaRole, isSettled, roundDefects, type Task, type TaskHandoff } from "./task-core";

export type HandoffFacts = {
  reason: TaskHandoff["reason"];
  fromLabel: string;
  /** Where the work stands. */
  git?: { root: string; branch: string; head: string; dirty: number } | null;
  /** Files changed since the task began, measured from the folder. */
  files: string[];
  /** Uncommitted before the task began: the user's own. */
  usersFiles: string[];
  /** Subtasks of a lead. */
  children: Task[];
  /** Root of the task, for its QA rounds. */
  root: Task;
  /** End of the previous session's log: its own words and what it ran. */
  tail?: string;
  /** The new AI already knows the task from an earlier turn at it. */
  returning?: boolean;
  /** Folder the previous reviewer kept its evidence in. */
  evidenceDir?: string;
};

const MAX_LIST = 60;
const list = (items: string[]): string =>
  items.length ? `${items.slice(0, MAX_LIST).map((x) => `- ${x}`).join("\n")}${items.length > MAX_LIST ? `\n- … ${items.length - MAX_LIST} more` : ""}` : "";
const part = (title: string, body: string): string => (body ? `\n\n### ${title}\n${body}` : "");

const SECRET_WORD = /password|passwd|pwd|passphrase|secret|token|credential|(?:api|access|private)[_-]?key/i;
/** Words with such a word in them that are none: what splits text into tokens, how many there are, which kind. */
const PLAIN_WORD = /tokeni[sz](?:er|ed|e|ing|ation)|token[_-]?(?:count|limit|budget|usage|size|length|type)|passwordless|secretar(?:y|ies|iat)/gi;
/** A field whose name only looks like one of a secret, or that holds a number of tokens. */
const plainField = (name: string, val: string): boolean => !SECRET_WORD.test(name.replace(PLAIN_WORD, " ")) || (/tokens["']?\s*[=:]\s*$/i.test(name) && /^\d{1,9}$/.test(val));
/** For `replace` with a pattern of (name with its sign)(value). What stands in the value of a plain field may be a field too. */
export const hideField = (re: RegExp) => function hide(_all: string, head: string, val: string): string {
  return plainField(head, val) ? head + val.replace(re, hide) : `${head}[hidden]`;
};
const NAME = "(?:password|passwd|passphrase|secrets?|token|api[_-]?key|credentials?)";
/** In quotes (also escaped ones, as in a command inside JSON) it may hold spaces. */
const value = (min: number, bare: string): string => `(?!\\[hidden\\])(?:"(?:[^"\\\\\\n]|\\\\.){${min},}"|'[^'\\n]{${min},}'|\\\\"[^"\\n]{${min},}"|${bare})`;
const LONG = `[^\\s"',;]{6,}`;
/** `--password x`, `--authToken x`, also as neighbours in a list of arguments. Not `--max-tokens 9000`. A short word of letters is one of a sentence. */
const FLAG_RE = new RegExp(`((?:^|[\\s"'\`(=\\[])--?(?!(?:max|min|num|total)[-_])[\\w-]*${NAME}(?:["'][ \\t]*,\\s*|[ \\t]+))(?!-)(${value(1, `${LONG}|(?=[^\\s"',;]*[^\\sA-Za-z"',;.])[^\\s"',;]+`)})`, "gim");
/** `password=x`, `"token": "x"`; a short one only when it is written as in a command. */
const FIELD_RE = new RegExp(`(\\b[\\w-]{0,64}(?:password|passwd|secret|token|api[_-]?key|credential)[\\w-]{0,64}["']?\\s*[=:]\\s*)(${value(6, `${LONG}|(?<==)(?=[^\\s"',;]*\\d)(?=[^\\s"',;]*[A-Za-z])[\\x21-\\x7e]{2,5}(?=\\s|$)`)})`, "gi");
/** Nothing but Korean after an option is the next word of a sentence. */
const flagValue = (all: string, head: string, val: string): string => (/^[\u3131-\uD79D]+[.,!?]*$/.test(val) ? all : `${head}[hidden]`);

/** Obvious secrets do not travel from one account's log to another service. */
export function maskSecrets(s: string): string {
  return s
    .replace(/\b(sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]+)/g, "[hidden]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[hidden]")
    .replace(FIELD_RE, hideField(FIELD_RE))
    .replace(FLAG_RE, flagValue)
    .replace(/(\bBearer\s+)[\w.~+/-]{12,}=*/g, "$1[hidden]");
}

const WHY: Record<TaskHandoff["reason"], string> = {
  user: "The user moved the task to you.",
  limit: "Its account reached the usage limit in the middle of the work.",
  account: "Its account or service stopped answering in the middle of the work.",
  failed: "Its session broke off.",
};

export function handoffNote(t: Task, f: HandoffFacts): string {
  const qa = isQaRole(t.role);
  const last = f.root.qa.at(-1);
  const where = [
    `Folder: ${t.cwd}`,
    f.git ? `Git: branch ${f.git.branch || "(detached)"} at ${f.git.head || "no commit yet"}, ${f.git.dirty} uncommitted file(s)` : "No git here.",
    t.worktree ? `Own worktree on branch ${t.worktree.branch}` : "",
  ].filter(Boolean);
  const children = f.children.map((c) => {
    const what = c.report?.summary ?? (isSettled(c.status) ? "no report" : "still working; its result will reach you");
    return `${c.id} ${c.title} — ${c.status}: ${what.slice(0, 1200)}${c.worktree ? ` (branch ${c.worktree.branch} at ${c.worktree.path})` : ""}`;
  });
  const defects = !qa && last?.verdict === "fail" ? roundDefects(last).map((d) => `${d.title}: expected ${d.expected || "-"}, actual ${d.actual || "-"}`) : [];
  const review = !qa && last?.verdict ? `Round ${last.n}: ${last.verdict}` : "";
  const asked = t.questions.filter((q) => q.from === t.id);
  const answers = asked.filter((q) => q.answer && q.answer !== "-").map((q) => `${q.text} → ${q.answer}`);
  const open = asked.filter((q) => !q.answer).map((q) => q.text);
  const checks = f.root.report?.checks ?? [];

  const facts =
    part("Where", list(where)) +
    part("Files changed since the task began (committed or not)", list(f.files)) +
    part("Uncommitted before the task began — the user's own, keep them", list(f.usersFiles)) +
    part("Asked by the user after the start", list(t.addenda.map((a) => a.text))) +
    part("Questions already answered", list(answers)) +
    part("Questions still open", list(open)) +
    part("Subtasks", list(children)) +
    (qa ? "" : part("Checks reported so far", list(checks))) +
    part("QA so far", [review, list(defects)].filter(Boolean).join("\n")) +
    (qa && f.evidenceDir ? part("Evidence folder of the previous reviewer", f.evidenceDir) : "") +
    (f.tail ? part("End of the previous session (its words, not verified)", maskSecrets(f.tail)) : "");

  const rules = [
    qa
      ? "Reuse evidence that is already there and complete; run the cases that are missing. The verdict is yours."
      : "First look at what exists: git status, git diff and the files above. Compare it with the goal and list for yourself what is left.",
    "Do not redo finished work or checks that still hold. Continue the unfinished part; a file may be half edited.",
    "Never discard, stash or overwrite uncommitted changes you did not make.",
    "The previous session is closed and cannot answer. Where this note and the files disagree, the files are right.",
  ];
  return `## You are taking over ${f.returning ? "again" : "this task"}
${f.fromLabel} worked on it until now. ${WHY[f.reason]} ${f.returning ? "You worked on it earlier; this is what changed since." : "Same task, same folder."}${facts}

### Rules for the takeover
${list(rules)}`;
}
