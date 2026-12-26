/**
 * Which independent checks a change needs, decided from what changed — not from
 * how much. Plain code over the diff: no AI is asked, so deciding costs nothing.
 *
 * Every changed file gets a `weight` (can it change what the program does?) and
 * the `kinds` of check that would notice a mistake in it. Anything that cannot
 * be told for sure counts as behaviour.
 */
import type { LocalVerify, QaKind, QaPolicy } from "./task-core";
import { isDocumentFile, type WorkKind } from "./work-kind";

/** One changed file against the state the task started from. */
export type FileChange = {
  path: string;
  /** The repository within the folder that it lies in. */
  at?: string;
  /** Changed lines. Missing: unknown (binary, too big, no git, edited before the task). */
  added?: string[];
  removed?: string[];
  /** Edited before the task, too: lines of the last commit that are no longer there, whoever took them out. */
  gone?: string[];
  /** Content now, to tell what the file is for (first part of a big one). */
  text?: string;
};

export type ChangeWeight =
  /** Cannot change behaviour: docs, comments, formatting, repo housekeeping. */
  | "none"
  /** Words between tags. */
  | "text"
  /** Same code, other values: a number, a string. */
  | "value"
  | "tests"
  | "behaviour";

export type RiskArea = "access" | "secrets" | "money" | "data" | "delete" | "release";

export type ClassifiedFile = {
  path: string;
  weight: ChangeWeight;
  /** Checks that would notice a mistake here. */
  kinds: QaKind[];
  risks: RiskArea[];
};

export type QaPlan = {
  kinds: QaKind[];
  /** i18n key `task.qaWhy.<reason>`: the user always sees why QA ran or not. */
  reason: string;
  /** What the reviewer should look at first. */
  risks: RiskArea[];
};

const slash = (p: string): string => p.replace(/\\/g, "/");
/** The part of the path that says what a file is: how the folders around its repository are called says nothing. */
function placeOf(c: Pick<FileChange, "path" | "at">): string {
  const p = slash(c.path);
  if (c.at && p.startsWith(`${c.at}/`)) return p.slice(c.at.length + 1);
  return /^([a-z]:)?\//i.test(p) ? p.slice(p.lastIndexOf("/") + 1) : p;
}
const ext = (p: string): string => (p.match(/\.([^./]+)$/)?.[1] ?? "").toLowerCase();

const DOC_RE = /(^|\/)(license|changelog|readme|authors|notice)(\.[^/]*)?$|\.(md|mdx|txt|rst|adoc|log)$/i;
const HOUSEKEEPING_RE = /(^|\/)(\.gitignore|\.gitattributes|\.editorconfig|\.prettierrc[^/]*|\.prettierignore|\.vscode\/.*|\.idea\/.*)$/i;
/** Written by tools, not by the task. */
const GENERATED_RE = /(^|\/)(node_modules|dist|build|out|coverage|\.next|\.cache|__pycache__|target)\//i;
export const isGenerated = (p: string): boolean => GENERATED_RE.test(slash(p));
const ASSET_RE = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|mp[34]|pdf)$/i;
const TEST_RE = /(^|\/)(tests?|__tests__|spec|e2e)\/|[._-](test|spec)\.[^/]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py|rb)$/i;
const STYLE = new Set(["css", "scss", "sass", "less", "styl"]);
const MARKUP = new Set(["html", "htm", "svg", "xaml", "qml", "storyboard", "xib"]);
const COMPONENT = new Set(["vue", "svelte", "astro", "tsx", "jsx"]);
const SCRIPT = new Set(["ts", "js", "mjs", "cjs", "mts", "cts"]);
const SLASH_COMMENTS = new Set([
  ...SCRIPT, "tsx", "jsx", "go", "rs", "java", "kt", "kts", "swift", "c", "cc", "cpp", "h", "hpp", "cs", "php", "dart", "scala", "scss", "less",
]);
const HASH_COMMENTS = new Set(["py", "rb", "sh", "bash", "ps1", "yml", "yaml", "toml", "ex", "exs", "pl", "r"]);
/** Whitespace is part of the program. */
const INDENT_MATTERS = new Set(["py", "yml", "yaml", "pug", "sass", "styl", "coffee", "haml", "md"]);

/** Comments that tools obey. */
const DIRECTIVE_RE =
  /^#!|@ts-|eslint|prettier-ignore|istanbul|c8 ignore|v8 ignore|@jsx|@vite|webpack|#\s*(type|noqa|pragma|pylint|mypy|coding|frozen_string)|\/\/go:|\/\/\s*\+build|\/\/\/\s*<|#(if|else|endif|include|define|region|requires)|sourceMappingURL/i;

function isComment(line: string, e: string): boolean {
  const s = line.trim();
  if (!s) return true;
  if (DIRECTIVE_RE.test(s)) return false;
  if (SLASH_COMMENTS.has(e)) {
    if (s.startsWith("//")) return true;
    if (s.startsWith("/*")) return s.length > 3 && s.indexOf("*/") === s.length - 2;
    // Inside a block comment. A multiplication that starts a line ends like code does.
    if (/^\*(\s|$)/.test(s)) return !/[;,(){}[\]]$/.test(s) && !s.includes("*/");
    return false;
  }
  if (HASH_COMMENTS.has(e)) return s.startsWith("#");
  if (e === "css") return s.startsWith("/*") && s.indexOf("*/") === s.length - 2;
  if (MARKUP.has(e) || e === "vue") return s.startsWith("<!--") && s.indexOf("-->") === s.length - 3;
  if (e === "sql" || e === "lua") return s.startsWith("--");
  return false;
}

/**
 * Drops whole comments. A block comment counts only when all of it is here: a
 * lone opening or closing line can switch the code between them off or on.
 */
function withoutComments(lines: string[], e: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i]!.trim();
    if (SLASH_COMMENTS.has(e) && s.startsWith("/*") && !s.includes("*/") && !DIRECTIVE_RE.test(s)) {
      let end = i + 1;
      while (end < lines.length && /^\*(\s|$)/.test(lines[end]!.trim())) end++;
      if (end > i + 1 && lines[end]?.trim() === "*/") {
        i = end;
        continue;
      }
    }
    if (!isComment(lines[i]!, e)) out.push(lines[i]!);
  }
  return out;
}

const joined = (lines: string[], e: string): string =>
  withoutComments(lines, e)
    .map((l) => (INDENT_MATTERS.has(e) ? l.trimEnd() : l.replace(/\s+/g, " ").trim()))
    .join("\n");

/** Markup without the words a visitor reads. */
const tagsOnly = (s: string): string => s.replace(/>[^<>]*</g, "><").replace(/^[^<>]+$/gm, "").replace(/\s+/g, " ").trim();

const maskValues = (s: string): string =>
  s
    .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\$]|\\.)*`/g, '""')
    .replace(/\b(0x[\da-f]+|\d[\d_]*(\.\d+)?)\b/gi, "0")
    .replace(/\b(true|false)\b/g, "true");

/** The code draws or reacts to a screen. */
const DOM_RE =
  /\bdocument\.|\bquerySelector|\bgetElementById|\.innerHTML|\.textContent|\.innerText|\.classList|\.className|\.dataset\b|addEventListener|createElement|\.(focus|blur|click|showModal)\(|\bReact\b|\buseState\b|\.style\./;
/** Work a screen check would only see by accident. */
const LOGIC_RE =
  /\b(for|while|switch|catch|throw|await|async|fetch|reduce|sort|filter|JSON|Math|Date|parseInt|parseFloat|Number|localStorage|sessionStorage|import|export|class)\b|[^=!<>]=>\s*\{?\s*[\w(]+\s*[-+*/%]/;
const MARKUP_BEHAVIOUR_RE = /<script|<form|<input|<select|<button|<a\b|\bon[a-z]+\s*=|\b(href|src|action|method|name|type|id|for|value|required|disabled)\s*=/i;

const RISKS: Array<[RiskArea, RegExp]> = [
  ["access", /auth|login|logout|session|permission|role\b|roles\b|\bacl\b|\brbac\b|\badmin|csrf|cors|sandbox|policy|allowlist|blocklist/i],
  ["secrets", /password|passwd|secret|token|credential|api[_-]?key|encrypt|decrypt|private[_-]?key/i],
  ["money", /payment|billing|invoice|\bprice|checkout|refund|currency/i],
  ["data", /migrat|schema|\balter table|\bupdate\s+\w+\s+set\b|\binsert into\b|transaction|serialize/i],
  ["delete", /\bdelete\b|\bdrop\b|truncate|\bunlink|\brm(Sync|dir)?\b|removeItem|overwrite/i],
  ["release", /(^|\/)(package\.json|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|cargo\.toml|go\.mod|requirements[^/]*\.txt|pyproject\.toml|dockerfile[^/]*|\.github\/workflows\/.*|\.env[^/]*)$/i],
];

function risksOf(path: string, lines: string[]): RiskArea[] {
  const text = lines.join("\n");
  return RISKS.filter(([area, re]) => re.test(path) || (area !== "release" && re.test(text))).map(([a]) => a);
}

export function classify(c: FileChange): ClassifiedFile {
  const path = slash(c.path);
  const own = placeOf(c);
  const e = ext(path);
  const out = (weight: ChangeWeight, kinds: QaKind[] = [], risks: RiskArea[] = []): ClassifiedFile => ({ path, weight, kinds, risks });
  if (GENERATED_RE.test(own) || HOUSEKEEPING_RE.test(own)) return out("none");
  // requirements.txt is a dependency list, not prose.
  if (DOC_RE.test(path) && !/requirements[^/]*\.txt$/i.test(path)) return out("none");

  const known = c.added !== undefined && c.removed !== undefined;
  const added = c.added ?? [];
  const removed = c.removed ?? [];
  const lines = [...added, ...removed];
  const before = joined(removed, e);
  const after = joined(added, e);
  if (known && before === after) {
    // Only comments, blank lines or spacing — unless lines were swapped or it is binary.
    if (lines.length) return out("none");
  }
  if (TEST_RE.test(own)) return out("tests");

  // What changed is not known: then all of it may have.
  const risks = risksOf(path, known ? lines : [...(c.text ?? "").split("\n"), ...(c.gone ?? [])]);
  if (ASSET_RE.test(path)) return out("value", ["ui"]);
  if (STYLE.has(e)) return out("behaviour", ["ui"]);
  if (MARKUP.has(e)) {
    if (known && removed.length && added.length && tagsOnly(removed.join(" ")) === tagsOnly(added.join(" "))) return out("text", ["ui"]);
    const acts = !known || lines.some((l) => MARKUP_BEHAVIOUR_RE.test(l));
    return out("behaviour", acts && risks.length ? ["func", "ui"] : ["ui"], risks);
  }
  const value = known && before !== "" && maskValues(before) === maskValues(after);
  const screen = COMPONENT.has(e) || (SCRIPT.has(e) && DOM_RE.test(c.text ?? lines.join("\n")));
  if (screen) {
    // The screen reviewer uses the page itself; a second session is worth it
    // only for work that does not show there.
    const func = !known || risks.length > 0 || lines.some((l) => !isComment(l, e) && LOGIC_RE.test(l));
    return out(value ? "value" : "behaviour", func ? ["func", "ui"] : ["ui"], risks);
  }
  return out(value ? "value" : "behaviour", ["func"], risks);
}

/** Something the project's own checks (types, tests, lint) could notice. */
export const needsChecks = (changes: FileChange[]): boolean =>
  changes.some((c) => {
    const f = classify(c);
    const e = ext(f.path);
    return f.weight !== "none" && f.weight !== "text" && !STYLE.has(e) && !MARKUP.has(e) && !ASSET_RE.test(f.path);
  });

/** The user asked for a check in so many words. */
const ASKED_RE = /검수|검증해|검증\s*하|테스트\s*(까지|도)?\s*(해|하)|동작.{0,6}확인|\bQA\b|\bverify\b|\btest (it|this|that)\b/i;
export const asksForCheck = (goal: string): boolean => ASKED_RE.test(goal);

export type QaInput = {
  policy: QaPolicy;
  changes: FileChange[];
  verify?: LocalVerify["status"];
  /** Changed files the project's tests refer to (forward slashes). */
  tested?: string[];
  /** The user's request and its done criteria. */
  goal?: string;
  /** What kind of work it was; development when not said. */
  work?: WorkKind;
  /** The folder is a code repository: code changed on the way is checked as code too. */
  code?: boolean;
};

const uniq = <T>(xs: T[]): T[] => [...new Set(xs)];
const order = (kinds: QaKind[]): QaKind[] => (["func", "ui"] as const).filter((k) => kinds.includes(k));

/** A page that signs somebody in is more than something to read; where only risks are looked at, it is one. */
export const actingPage = (c: FileChange, policy: QaPolicy): boolean => policy === "risk" && MARKUP.has(ext(slash(c.path))) && classify(c).risks.length > 0;

export function planQa(input: QaInput): QaPlan {
  const none = (reason: string): QaPlan => ({ kinds: [], reason, risks: [] });
  if (input.policy === "off") return none("off");
  if (input.work && input.work !== "dev") {
    const acts = (c: FileChange): boolean => actingPage(c, input.policy);
    const written = input.changes.filter((c) => isDocumentFile(slash(c.path)) && !GENERATED_RE.test(placeOf(c)) && !acts(c));
    const code = input.code || input.changes.some(acts) ? planQa({ ...input, work: "dev", changes: input.changes.filter((c) => !written.includes(c)) }) : none("noChanges");
    // An answer without a file is judged by its reader, unless they asked for a check.
    const look = (written.length > 0 && input.policy !== "risk") || input.policy === "always" || asksForCheck(input.goal ?? "");
    if (!look) return code;
    return { kinds: [...code.kinds, "doc"], reason: written.length ? "content" : "asked", risks: code.risks };
  }
  const files = input.changes.filter((c) => !GENERATED_RE.test(placeOf(c))).map(classify);
  if (!files.length) return none("noChanges");
  const risks = uniq(files.flatMap((f) => f.risks));
  const real = files.filter((f) => f.weight !== "none");
  if (input.policy === "always") {
    const kinds = order(uniq<QaKind>(["func", ...files.flatMap((f) => f.kinds)]));
    return { kinds, reason: "always", risks };
  }
  // Nothing is known about what changed in it: that it is harmless cannot be said.
  const unread = input.changes.some((c) => c.added === undefined && c.text === undefined && classify(c).weight === "behaviour");
  if (input.policy === "risk" && input.verify !== "failed" && input.verify !== "error" && !risks.length && !unread && !asksForCheck(input.goal ?? "")) return none("lowRisk");
  const failed = input.verify === "failed" || input.verify === "error";
  const asked = asksForCheck(input.goal ?? "");
  const full = (list: ClassifiedFile[], reason?: string): QaPlan => {
    const kinds = order(uniq<QaKind>([...list.flatMap((f) => f.kinds), ...(failed ? ["func" as const] : [])]));
    return { kinds, reason: reason ?? (kinds.length === 2 ? "codeAndUi" : kinds[0] === "ui" ? "uiOnly" : "codeOnly"), risks };
  };
  if (!real.length) {
    if (failed) return full([], "checksFailed");
    return none(files.every((f) => DOC_RE.test(f.path)) ? "docsOnly" : "noBehaviour");
  }

  // Tests on their own are judged by running them, which Drift already did.
  const code = real.filter((f) => f.weight !== "tests");
  if (!code.length) return input.verify === "passed" ? none("testsOnly") : { kinds: ["func"], reason: "testsNotRun", risks };

  const heavy = code.filter((f) => f.weight === "behaviour");
  if (heavy.length || failed) return full(code);
  if (asked) return full(code, "asked");
  // What is left is wording, images and values.
  const tested = new Set((input.tested ?? []).map(slash));
  const open = code.filter((f) => f.weight === "value" && (f.risks.length > 0 || f.kinds.includes("ui") || input.verify !== "passed" || !tested.has(f.path)));
  if (open.length) return full(open);
  return none(code.every((f) => f.weight === "text") ? "textOnly" : "valuesTested");
}
