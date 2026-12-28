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

const SECRET_WORD = /password|passwd|pwd|passphrase|secret|token|credential|(?:api|access|private)[_ -]?key|비밀번호|패스워드|(?:API|시크릿|액세스) ?(?:키|토큰)/i;
/** Names with such a word in them that are none: what splits text into tokens, and what is said about a token or a password. */
const PLAIN_WORD = /tokeni[sz](?:er|ed|e|ing|ation)|passwordless|secretar(?:y|ies|iat)|token[_-]?(?:endpoint|ur[il]|audience|scope|issuer|issued)s?(?![a-z])|(?:password|passwd|passphrase|secret|token|credential|key)s?[_-]?(?:min(?:imum)?|max(?:imum)?)?[_-]?(?:length|len|size|count|limit|budget|usage|type|name|expiry|expires|expired|expiration|ttl|lifetime|age|version|policy|rule|strength|attempt|required|enabled)s?(?![a-z])/g;
export function isSecretName(name: string): boolean {
  const words = name.replace(/([a-z\d])([A-Z])/g, "$1_$2").toLowerCase();
  // `passWord` is one word after all.
  return SECRET_WORD.test(SECRET_WORD.test(words) ? words.replace(PLAIN_WORD, " ") : name);
}
const FLAG_WORD = /(?:password|passwd|pwd|passphrase|secrets?|token|credentials?|(?:api|access|secret)[_-]?key)$/i;
/** Both start only where a name starts, and never look back into it: a long line takes no longer than its length. */
const FIELD_RE = /(?<![\w-])((?:비밀번호|패스워드|(?:API|시크릿|액세스) ?(?:키|토큰))|(?:(?:[Aa][Pp][Ii]|[Aa]ccess|[Pp]rivate) (?=[Kk]ey))?[\w-]+)(\\?["']?(?:\*{1,3}|`)?\s*(?:=>|:=|[=:](?![=:]))(?:\*{1,3}(?=\s))?\s*)/g;
const FLAG_RE = /(?<![\w-])(--?[\w-]+)(\\?["'][ \t]*,\s*|[ \t]+(?:\\\n[ \t]*)?)/g;
/** In quotes (also escaped ones, as in a command inside JSON) it may hold spaces; what was cut off has no end. */
const QUOTED = /"(?:[^"\\\n]|\\.)*"?|'[^'\n]*'?|\\"(?:(?!\\")[^\n])*(?:\\")?/y;
/** Behind the end of the `${…}` that starts at `i`, whatever stands in it; 0 when it has none on this line. */
export function closed(s: string, i: number): number {
  if (!/^\$\{\w/.test(s.slice(i, i + 3))) return 0;
  let deep = 0;
  for (let k = i + 1; k < s.length && k < i + 4000 && s[k] !== "\n"; k++) {
    if (/["']/.test(s[k]!) && /[-=+?]/.test(s[k - 1]!)) {
      // A default in quotes may hold the closing sign.
      const end = s.indexOf(s[k]!, k + 1);
      const nl = s.indexOf("\n", k);
      if (end > 0 && (nl < 0 || end < nl)) k = end;
    } else if (s[k] === "{") deep++;
    else if (s[k] === "}" && --deep === 0) return k + 1;
  }
  return 0;
}
/** What stands in quotes right behind something goes on with it: `${A:-x}"the rest"`. */
const GLUED = /(["'])[^"'\n]+\1/y;
/** The quote at `i` ends a text that began before `from`. */
function endsQuote(s: string, from: number, i: number): boolean {
  // With and without apostrophes: in doubt it goes on, and more is hidden.
  return openAt(s, from, false) === s[i] && openAt(s, from, true) === s[i];
}
/** The quote that is open at `from`. `words`: the apostrophe of a word opens nothing. */
function openAt(s: string, from: number, words: boolean): string {
  let open = "";
  for (let k = Math.max(s.lastIndexOf("\n", from - 1) + 1, from - 2000); k < from; k++) {
    const c = s[k]!;
    if (open) {
      if (c === "\\" && open === '"') k++;
      else if (c === open) open = "";
    } else if (c === "\\") k++;
    else if (c === '"' || (c === "'" && !(words && /[A-Za-z]/.test(s[k - 1] ?? "") && /[A-Za-z]/.test(s[k + 1] ?? "")))) open = c;
  }
  return open;
}
/** A value that has a `${…}` in it, to its end: `${A:-two words}_rest`. "" when it has none. */
function expanded(s: string, from: number): string {
  let at = from;
  let last = 0;
  for (let n = 0; ; n++) {
    // Nobody writes that many: what is left of the line belongs to it.
    if (n > 400) { const nl = s.indexOf("\n", at); return s.slice(from, nl < 0 ? s.length : nl); }
    const to = closed(s, at);
    if (to) { at = last = to; continue; }
    // What was cut off, or cannot be told: to the end of the line.
    if (/^\$\{\w+:?[-=+]/.test(s.slice(at, at + 200))) { const nl = s.indexOf("\n", at); return s.slice(from, nl < 0 ? s.length : nl); }
    const glued = last && /["']/.test(s[at] ?? "") && !endsQuote(s, from, at) ? read(GLUED, s, at) : "";
    if (glued) { at += glued.length; continue; }
    const bare = read(BARE, s, at);
    const next = bare.indexOf("${", bare.startsWith("${") ? 2 : 0);
    if (!bare) break;
    if (next >= 0) { at += next; continue; }
    // Closing signs behind it belong to what is around it.
    if (!last || !/^[})\];.,]+$/.test(bare)) {
      at += bare.length;
      if (last && /["']/.test(s[at] ?? "") && !endsQuote(s, from, at)) {
        const more = read(GLUED, s, at);
        if (more) { at += more.length; continue; }
      }
    }
    break;
  }
  return last ? s.slice(from, at) : "";
}
const BARE = /(?:[^\s"',;]|[,;](?=[^\s"'}\]])(?![\w-]+["']?\s*[=:]))+/y;
const LITERAL = /^(?:v\d{1,2}|null|undefined|true|false|none|nil|string|number|boolean)[.,;)}\]]*$/i;
/** The next word of a sentence rather than a value: a few letters, or Korean, also after a number. */
const SHORT_WORD = /^[A-Za-z]{1,5}[.,:;)}\]]*$/;
const KOREAN_WORD = /^\(?[A-Za-z]{0,2}\d*[\u3131-\uD79D][\u3131-\uD79D()]*[.,!?]*$/;
/** The line up to an option starts with a program, not with a sentence. */
const PROGRAM = /^[\s{[("'`$>\\]*(?:[\w-]+\\?["']\s*:\s*[\\"'[]+)?(?=[^\s"']*[A-Za-z])[\w./~][^\s"']*(?<![\u3131-\uD79D])["']?\s(?!\s*[\u3131-\uD79D])/;

const read = (re: RegExp, s: string, at: number): string => { re.lastIndex = at; return re.exec(s)?.[0] ?? ""; };

/** All of the value, not only its beginning. */
const HIDDEN_ALREADY = /^(?:\\?(["'])\[hidden\]\\?\1|(?:\\?["']?(?:\$\{\w+:?[-=+])+)?\[hidden\](?=[\s"',;)}\]&|\\@]|$))/;
/** A variable or the output of a command: the text does not hold the value. `${NAME:-abcd}` does. */
const REFERENCE = /^\\?["']?\$(?:\(|\{\w+(?::?\?[^}]*)?\}\\?["']?$|[A-Z_][A-Z\d_]*\\?["']?$)/;

/** `password: |` in YAML, also in a difference: every line that stands further in belongs to the value. */
function hideBlocks(s: string): string {
  if (!/[|>][-+\d]*(?:[ \t]+#[^\n]*|[ \t]*)\r?\n/.test(s)) return s;
  let deep = -1;
  let diff = false;
  return s.split("\n").map((l, i, all) => {
    let [, mark = "", gap = "", rest = ""] = /^([-+]?)([ \t]*)(.*)$/s.exec(l)!;
    // `- password: |` begins an item of a list, unless the lines after it are marked, too.
    if (deep < 0) diff = mark === "+" || /^-/.test(all[i + 1] ?? "");
    if (mark === "-" && !diff) [mark, gap, rest] = ["", "", l];
    if (deep >= 0) {
      if (!rest.trim()) return l;
      if (gap.length > deep) return `${mark}${gap}[hidden]`;
      deep = -1;
    }
    const head = /^(- +)?["']?([\w.-]+)["']?:[ \t]*(?:[!&]\S+[ \t]+)?[|>][-+\d]*(?:[ \t]+#.*|[ \t]*)\r?$/.exec(rest);
    if (head && isSecretName(head[2]!)) deep = gap.length + (head[1]?.length ?? 0);
    return l;
  }).join("\n");
}

/** Goes from name to name; `secret` says whether the value after it is hidden. What stands in a value that is not may be a name again. */
function hideValues(s: string, names: RegExp, secret: (name: string, sign: string, value: string, quoted: boolean, at: number) => boolean): string {
  let out = "";
  let done = 0;
  names.lastIndex = 0;
  for (let m = names.exec(s); m; m = names.exec(s)) {
    const from = names.lastIndex;
    if (!isSecretName(m[1]!)) continue;
    const had = HIDDEN_ALREADY.exec(s.slice(from, from + 120));
    if (had) { names.lastIndex = from + had[0].length; continue; }
    const open = expanded(s, from);
    // Said when there is no such variable, and no value.
    if (/^\$\{\w+:?\?/.test(open) && closed(open, 0) === open.length) { names.lastIndex = from + open.length; continue; }
    const quoted = read(QUOTED, s, from);
    const value = (open && !REFERENCE.test(open) && !/^(?:\$\{\w+:?[-=+])+(?:\$\w+|\[hidden\])?\}+$/.test(open) ? open : "") || quoted || read(BARE, s, from);
    if (!value || /^\\?["']{1,2}$/.test(value) || LITERAL.test(value) || REFERENCE.test(value) || !secret(m[1]!, m[2]!, value, Boolean(quoted), m.index)) continue;
    out += `${s.slice(done, from)}[hidden]`;
    done = names.lastIndex = from + value.length;
  }
  return out + s.slice(done);
}

/** `password=x`, `"token": "x"`. `all`: output of a program, where a short word is a value too. */
const hideFields = (s: string, all: boolean): string => hideValues(s, FIELD_RE, (name, sign, value, quoted) => {
  // `token => token.text` is a function; `'token' => 'x'` a pair.
  if (sign.includes("=>") && !quoted && !/^\\?["']/.test(sign)) return false;
  if (/tokens/i.test(name) && /^["']?\d{1,9}(?!\w|\.\w|[!@#$%^&*~+/=-])/.test(value)) return false;
  if (/^-*(?:old)?pwd$/i.test(name) && /^["']?(?:[/~]|[A-Za-z]:\\)/.test(value)) return false;
  // The quote ended a text that has the word in it; it does not begin a value.
  if (quoted) return !(/^:/.test(sign) && /^["'][,}\]]/.test(value));
  if (sign.includes("\n") && value.length < 6) return false;
  return all || /^\\?["']?=$/.test(sign) || !(SHORT_WORD.test(value) || KOREAN_WORD.test(value));
});

/** `--password x`, `--authToken x`, also as neighbours in a list of arguments. Not `--max-tokens 9000`. */
function hideFlags(s: string): string {
  let [line, next] = [0, s.indexOf("\n")];
  return hideValues(s, FLAG_RE, (name, _sign, value, quoted, at) => {
    if (!FLAG_WORD.test(name) || /^--?(?:max|min|num|total|no)[-_]/i.test(name)) return false;
    if (quoted) return true;
    if (/^-|^(?:[|&<>]+|\\)$/.test(value) || SHORT_WORD.test(value)) return false;
    while (next >= 0 && next < at) [line, next] = [next + 1, s.indexOf("\n", next + 1)];
    return !KOREAN_WORD.test(value) || PROGRAM.test(s.slice(line, Math.min(at, line + 300)));
  });
}

/** Who signs in, and with what: `user:password@`. What stands after a port (`:3000?to=me@x`) is none. */
const LOGIN_PART = /((?!localhost:\d{2,5}[,;])[^\s:/@"'`]*:)(?!\d{2,5}[?#(\u3131-\uD79D])([^\s/@"'`]+)@/y;
export type Span = { from: number; to: number };
export function loginsIn(s: string, part: RegExp): Span[] {
  const out: Span[] = [];
  for (let i = s.indexOf("://"); i >= 0; i = s.indexOf("://", i + 3)) {
    if (!/[a-z\d]/i.test(s[i - 1] ?? "")) continue;
    part.lastIndex = i + 3;
    const m = part.exec(s);
    if (m && m[2] !== "[hidden]") out.push({ from: i + 3 + m[1]!.length, to: i + 3 + m[1]!.length + m[2]!.length });
  }
  return out;
}

const HEADER_NAME = /(?<![\w-])((?:proxy-)?authorization|(?:set-)?cookie|x-[\w-]*(?:key|token|secret|auth))(?:(\\?["'])\s*[:=,]\s*|\s*[:=](?:\\?\s)*)(\\?["'`])?/gi;
const SCHEME = /^(?:Bearer|Basic|Digest|token|ApiKey)(?:\\?\s)+/i;
const LINE_END = /\r|\n|\\[rn]/g;
const HEADER_REFERENCE = /^(?:\$[A-Za-z_]\w*$|\$\(|\$$|`|%\w+%$|<[^>]*>?$|\{+[^}]*\}+$|\[hidden)/;
/**
 * The values of headers wherever they stand: in the settings of a program, in JSON, in a script. A header is as long
 * as the text in quotes that holds it. `strict`: in any text, where only what looks like one counts.
 */
export function headersIn(s: string, strict = false): Span[] {
  const out: Span[] = [];
  HEADER_NAME.lastIndex = 0;
  let line = -1;
  for (let m = HEADER_NAME.exec(s); m; m = HEADER_NAME.exec(s)) {
    let from = HEADER_NAME.lastIndex;
    const cookie = /cookie$/i.test(m[1]!);
    const before = /(\\?["'`])$/.exec(s.slice(Math.max(0, m.index - 2), m.index))?.[1];
    // Between which quotes: its own, or those of the whole header.
    const quote = m[3] ?? (m[2] ? "" : before ?? "");
    if (line < from) {
      LINE_END.lastIndex = from;
      line = LINE_END.exec(s)?.index ?? s.length;
    }
    let to = line;
    const raw = !quote && (m.index === 0 || /[\r\n]|\\[rn]$/.test(s.slice(Math.max(0, m.index - 2), m.index)));
    // A line of a settings file or of a change to one: its own, though not at the beginning.
    const setIn = !quote && /(?:^|[\r\n]|\\n)[-+ \t]+$/.test(s.slice(Math.max(0, m.index - 80), m.index));
    if (quote) {
      for (let k = from; k < to; k++) {
        if (closed(s, k)) { k = closed(s, k) - 1; continue; }
        if (s.startsWith(quote, k) && (quote.length > 1 || s[k - 1] !== "\\")) { to = k; break; }
      }
    }
    const digest = /^Digest\s/i.test(s.slice(from, from + 7));
    const scheme = SCHEME.exec(s.slice(from, Math.min(to, from + 40)))?.[0].length ?? 0;
    from += scheme;
    if (!quote) {
      // The name of the first cookie may hold what would end a value: `user[session]=`.
      let k = from + (cookie ? /^[^\s=;,"'`\\]+\s*=\s*/.exec(s.slice(from, Math.min(to, from + 200)))?.[0].length ?? 0 : 0);
      while (k < to) {
        const end = closed(s, k);
        if (end) { k = end; continue; }
        // `sid="…"`
        const shut = s[k] === '"' && /=\s*$/.test(s.slice(Math.max(from, k - 8), k)) ? s.indexOf('"', k + 1) : -1;
        if (shut > 0 && shut < to) { k = shut + 1; continue; }
        // `Name:\ value`, as one word of a command.
        if (s[k] === "\\" && (s[k + 1] === " " || (s[k + 1] === '"' && /=\s*$/.test(s.slice(Math.max(from, k - 8), k))))) {
          const end = s[k + 1] === '"' ? s.indexOf('\\"', k + 2) : k;
          if (end >= 0 && end < to) { k = end + 2; continue; }
        }
        if (/[\s"'`\\,;)}\]]/.test(s[k]!)) {
          // The next cookie of the same line.
          const more = cookie || digest ? /^(?:\s*\\?[;,](?:\\?\s)*(?:[^\s=;,"'\\]+\s*=\s*|[\w.-]+(?=\s*\\?;|$))|\s+=\s*)/.exec(s.slice(k, Math.min(to, k + 200)))?.[0].length ?? (s[k - 1] === "=" ? /^[ \t]+(?=["\w%+/-])/.exec(s.slice(k, k + 20))?.[0].length : 0) : 0;
          if (!more) break;
          k += more;
        } else k++;
      }
      to = k;
    }
    while (to > from && /\s/.test(s[to - 1]!)) to--;
    const value = s.slice(from, to);
    if (!value || HEADER_REFERENCE.test(value) || /^\$\{\w+(?::?\?[^}]*|[^\w:}?=+-][^}]*)?\}$/.test(value)) continue;
    if (/^(?:true|false|null|undefined|none)$/i.test(value)) continue;
    // Something with a number in it, or one long word that fills such a line: a program goes on after a name, or names something of something.
    const bare = setIn && !/[(]|^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$]+)+$/.test(value) && (/\d/.test(value) || (/^[^\s.,;{}[\]$<>]{12,}$/.test(value) && /^\s*(?:#.*)?$/.test(s.slice(to, line))));
    // The name of something in a program, and no text.
    const given = /(?:\S|\\\s)$/.test(m[0]) && /^[\s=]?$/.test(s[m.index - 1] ?? "");
    if (!quote && !raw && !scheme && !given && !bare && /^[A-Za-z_$][\w$.?]*(?:\(|$)/.test(value)) continue;
    if (strict && !scheme && !bare && !(cookie && /^[^\s=;,"']+\s*=\s*[^\s=]/.test(value)) && !(!cookie && /^(?=\S*\d)(?=\S*[A-Za-z])\S{6,}$/.test(value))) continue;
    out.push({ from, to });
    HEADER_NAME.lastIndex = to;
  }
  return out;
}
function hideSpans(s: string, find: (s: string) => Span[]): string {
  let out = "";
  let at = 0;
  for (const x of find(s).sort((a, b) => a.from - b.from)) {
    if (x.from < at) { at = Math.max(at, x.to); continue; }
    out += `${s.slice(at, x.from)}[hidden]`;
    at = x.to;
  }
  return out + s.slice(at);
}

/** Obvious secrets do not travel from one account's log to another service. */
export function maskSecrets(s: string, output = false): string {
  s = s.replace(/(https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/(?:ai|task)\/)[\w-]{12,}/gi, "$1[hidden]");
  return hideFlags(hideFields(hideSpans(hideBlocks(s), (x) => [...loginsIn(x, LOGIN_PART), ...headersIn(x, true)])
    .replace(/\b(sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]+)/g, "[hidden]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[hidden]"), output))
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
