/**
 * Pure helpers for the local verify gate (no DOM / no Node).
 * Shared by the Electron main process, the renderer and unit tests.
 */

import { maskSecrets } from "./task-handoff";
import type { CheckStep, LocalVerify } from "./task-core";
export type VerifyTrigger = "auto" | "manual";
export type VerifyStatus = "passed" | "failed" | "error" | "skipped";
export type VerifySkipReason = "not_repo" | "no_code_changes" | "no_commands" | "auto_off";
export type VerifyConfigSource = "config" | "auto" | "none";

export type VerifyCommandResult = {
  command: string;
  /** null when killed by timeout or the process could not start. */
  exitCode: number | null;
  durationMs: number;
  output: string;
  timedOut?: boolean;
};

export type VerifyRunResult = {
  steps?: CheckStep[];
  cause?: LocalVerify["cause"];
  status: VerifyStatus;
  at: number;
  trigger: VerifyTrigger;
  cwd: string;
  root?: string;
  commands: VerifyCommandResult[];
  changedFiles: string[];
  reason?: VerifySkipReason;
  summary: string;
  errorSummary?: string;
  logTail: string;
  /** Set when status === "error". */
  message?: string;
};

export type VerifyConfigView = {
  cwd: string;
  root: string | null;
  detected: string[];
  configured: string[] | null;
  effective: string[];
  source: VerifyConfigSource;
  /** Verify automatically when a Claude turn ends (default on). */
  autoRun: boolean;
  autoRetry: boolean;
};

export const MAX_VERIFY_COMMANDS = 8;
export const MAX_ERROR_SUMMARY_LINES = 30;
export const MAX_ERROR_SUMMARY_CHARS = 4500;

const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

export function cleanVerifyText(text: string): string {
  return maskSecrets(stripAnsi(text), true);
}

/** A location in a changed file alone cannot establish a regression. */
export function verifyFailure(r: VerifyCommandResult): { cause: NonNullable<LocalVerify["cause"]>; reason: string } {
  if (r.timedOut) return { cause: "timeout", reason: "검사 제한 시간 초과" };
  const patterns = [
    ["permission", /\b(?:EACCES|EPERM|permission denied|access is denied)\b/i, "권한 오류"],
    ["transient", /\b(?:ECONNRESET|EAI_AGAIN|ETIMEDOUT|EADDRINUSE|EBUSY)\b/i, "일시적인 연결 또는 자원 오류"],
    ["environment", /\b(?:command not found|is not recognized as an internal|spawn .+ ENOENT|ENOSPC|EBADENGINE|ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND)\b/i, "실행 환경 오류"],
  ] as const;
  for (const [cause, pattern, label] of patterns) {
    const match = pattern.exec(r.output);
    if (match) return { cause, reason: label + " (" + match[0].slice(0, 120) + ")" };
  }
  return { cause: "unknown", reason: r.exitCode === null ? "명령 비정상 종료" : "종료 코드 " + r.exitCode + " · 변경과의 인과관계 미확인" };
}

/**
 * Sensible default commands from a package.json's scripts.
 * Only fast, local, zero-token checks: typecheck → test → lint (when present).
 * Placeholder `npm init` test scripts (`echo "Error: no test specified" && exit 1`) are ignored.
 */
export function detectVerifyCommands(pkg: unknown): string[] {
  const scripts =
    pkg && typeof pkg === "object"
      ? (pkg as { scripts?: unknown }).scripts
      : undefined;
  if (!scripts || typeof scripts !== "object") return [];
  const s = scripts as Record<string, unknown>;
  const has = (k: string) => typeof s[k] === "string" && String(s[k]).trim().length > 0;
  const out: string[] = [];
  if (has("typecheck")) out.push("npm run typecheck");
  else if (has("type-check")) out.push("npm run type-check");
  else if (has("tsc")) out.push("npm run tsc");
  if (has("test") && !/no test specified/i.test(String(s.test))) out.push("npm test");
  if (has("lint")) out.push("npm run lint");
  return out;
}

/** null = auto-detect; [] = explicitly no commands. */
export function normalizeVerifyCommands(input: unknown): string[] | null {
  if (!Array.isArray(input)) return null;
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    const cmd = raw.replace(/[\r\n]+/g, " ").trim();
    if (!cmd || cmd.length > 400) continue;
    if (!out.includes(cmd)) out.push(cmd);
    if (out.length >= MAX_VERIFY_COMMANDS) break;
  }
  return out;
}

export function resolveVerifyCommands(
  configured: string[] | null | undefined,
  pkg: unknown
): { commands: string[]; source: VerifyConfigSource } {
  const detected = detectVerifyCommands(pkg);
  if (Array.isArray(configured)) {
    return { commands: configured, source: configured.length ? "config" : "none" };
  }
  return { commands: detected, source: detected.length ? "auto" : "none" };
}

const CODE_EXTS = new Set([
  "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs",
  "json", "css", "scss", "sass", "less", "html", "htm",
  "vue", "svelte", "astro", "py", "pyi", "go", "rs", "java", "kt", "kts",
  "swift", "m", "mm", "c", "cc", "cpp", "cxx", "h", "hpp", "cs",
  "rb", "php", "sh", "bash", "zsh", "fish", "ps1", "sql", "graphql", "gql",
  "proto", "yml", "yaml", "toml",
]);

const NON_CODE_BASENAMES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "cargo.lock",
  "poetry.lock",
  "composer.lock",
  "gemfile.lock",
]);

/**
 * Is this changed path a code file (worth running local verification for)?
 * Docs, images, notes, lockfiles and generated/minified output are not.
 */
export function isCodeFile(filePath: string): boolean {
  const norm = String(filePath || "").replace(/\\/g, "/").replace(/^\.\//, "");
  if (!norm) return false;
  if (/(^|\/)(node_modules|dist|coverage|\.next|build)\//i.test(norm)) return false;
  const base = norm.slice(norm.lastIndexOf("/") + 1).toLowerCase();
  if (!base || NON_CODE_BASENAMES.has(base)) return false;
  if (/\.(min\.js|min\.css|map)$/i.test(base)) return false;
  const dot = base.lastIndexOf(".");
  if (dot < 0) return false;
  return CODE_EXTS.has(base.slice(dot + 1));
}

export function filterCodeFiles(files: string[]): string[] {
  return files.filter(isCodeFile);
}

/**
 * Dirty files whose fingerprint (mtime/size or "gone") differs between the
 * turn-start snapshot and now: new, edited again, or no longer dirty.
 */
export function changedSinceSnapshot(
  before: Record<string, string>,
  after: Record<string, string>
): string[] {
  const out = new Set<string>();
  for (const [file, fp] of Object.entries(after)) {
    if (before[file] !== fp) out.add(file);
  }
  for (const file of Object.keys(before)) {
    if (!(file in after)) out.add(file);
  }
  return [...out].sort();
}

export function hasCodeChanges(files: string[]): boolean {
  return files.some(isCodeFile);
}

const STRONG_ERROR_RE = new RegExp(
  [
    "\\berror\\s+TS\\d+",
    "\\bTS\\d{4}:",
    "(^|\\s)error\\s*:",
    "^(Error|TypeError|ReferenceError|SyntaxError|RangeError|AssertionError|EvalError|URIError):",
    "\\b(TypeError|ReferenceError|SyntaxError|RangeError|AssertionError|EvalError|URIError):",
    "\\bFAIL\\b",
    "\\bFailed to (compile|resolve|run|build|load)\\b",
    "\\bCannot find (module|name)\\b",
    "\\bModule not found\\b",
    "\\bERR_[A-Z0-9_]+",
    "\\bnot ok \\d+",
    "(^|\\s)(✗|✘|×|✖)\\s",
    "^\\s*●\\s",
    "\\bpanic:",
    "^\\s*Traceback \\(most recent call last\\)",
    "^\\s*File \".+\", line \\d+",
    "\\bExpected\\b.*\\bReceived\\b",
    "\\bexit (code|status) [1-9]\\d*",
    "\\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|vue|svelte|py|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|sh):\\d+(:\\d+)?",
    "\\.(ts|tsx|js|jsx|vue|svelte)\\(\\d+,\\d+\\)",
    "^\\s*\\d+:\\d+\\s+error\\s+",
    "^error(\\[E\\d+\\])?:",
    "^\\s*error:",
  ].join("|"),
  "i"
);

const DETAIL_LINE_RE = new RegExp(
  [
    "^\\s{2,}\\S",
    "^\\s*at\\s+",
    "^\\s*[>|]\\s?",
    "^\\s*[\\^~-]+\\s*$",
    "^\\s*(Expected|Received|Actual|Diff|snapshot)\\b",
    "^\\s*\\.\\.\\.\\s*$",
  ].join("|")
);

function clampLine(line: string, maxLen: number): string {
  const t = line.replace(/\s+$/, "");
  return t.length > maxLen ? `${t.slice(0, Math.max(1, maxLen - 1))}…` : t;
}

/**
 * Extract the actionable part of a long verify log: file paths + error
 * messages (about 20–40 lines by default), trimming progress bars, install
 * noise and repeated blank lines. Falls back to the log tail when nothing
 * matches a known error pattern.
 */
export function extractErrorSummary(
  log: string,
  opts: { maxLines?: number; maxChars?: number; maxLineLength?: number } = {}
): string {
  const maxLines = opts.maxLines ?? MAX_ERROR_SUMMARY_LINES;
  const maxChars = opts.maxChars ?? MAX_ERROR_SUMMARY_CHARS;
  const maxLineLength = opts.maxLineLength ?? 240;
  const clean = cleanVerifyText(String(log || "")).replace(/\r\n?/g, "\n");
  const lines = clean.split("\n").map((l) => l.replace(/\s+$/, ""));
  if (!lines.some((l) => l.trim())) return "";

  const picked = new Set<number>();
  const strong: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (STRONG_ERROR_RE.test(lines[i]!)) strong.push(i);
  }

  const addAround = (idx: number) => {
    picked.add(idx);
    // One preceding header line (test name / file path) when it explains the error.
    if (idx > 0 && lines[idx - 1]!.trim() && !picked.has(idx - 1)) {
      const prev = lines[idx - 1]!;
      if (/●|FAIL|✗|✘|^(?:PASS|RUN|File)\b|\.(test|spec)\.|\bdescribe\b|\bit\(/i.test(prev) || /^\S.{0,100}$/.test(prev)) {
        // Only take a short, non-noisy preceding line.
        if (prev.length <= 160 && !/\b(progress|Downloading|added \d+ packages)\b/i.test(prev)) {
          picked.add(idx - 1);
        }
      }
    }
    // Up to 3 indented detail lines below the error.
    for (let j = 1; j <= 3 && idx + j < lines.length; j++) {
      const next = lines[idx + j]!;
      if (!next.trim()) break;
      if (STRONG_ERROR_RE.test(next)) break;
      if (!DETAIL_LINE_RE.test(next)) break;
      picked.add(idx + j);
    }
  };

  if (strong.length) {
    for (const i of strong) {
      addAround(i);
      if (picked.size >= maxLines * 2) break;
    }
  } else {
    // No recognisable error lines: keep the last non-empty tail.
    for (let i = lines.length - 1; i >= 0 && picked.size < maxLines; i--) {
      if (lines[i]!.trim()) picked.add(i);
    }
  }

  let omitted = picked.size < lines.filter((l) => l.trim()).length;
  const ordered = [...picked].sort((a, b) => a - b);
  const out: string[] = [];
  let chars = 0;
  for (const i of ordered) {
    if (out.length >= maxLines) {
      omitted = true;
      break;
    }
    const line = clampLine(lines[i]!, maxLineLength);
    if (!line.trim()) continue;
    // Collapse consecutive duplicate lines.
    if (out.length && out[out.length - 1] === line) continue;
    if (chars + line.length + 1 > maxChars) {
      omitted = true;
      break;
    }
    out.push(line);
    chars += line.length + 1;
  }
  if (omitted && out.length) out.push("… (일부 생략)");
  return out.join("\n");
}

export function shortCommandLabel(command: string): string {
  const parts = command.trim().split(/\s+/);
  if (parts[0] === "npm" && parts[1] === "run" && parts[2]) return parts[2]!;
  if (parts[0] === "npm" && (parts[1] === "test" || parts[1] === "t")) return "test";
  const cmd = command.trim();
  return cmd.length > 24 ? `…${cmd.slice(-23)}` : cmd;
}

/** e.g. "typecheck ✓ · test ✗" */
export function buildVerifySummary(commands: VerifyCommandResult[]): string {
  return commands
    .map((c) => {
      const ok = c.exitCode === 0 && !c.timedOut;
      const mark = ok ? "✓" : c.timedOut ? "⏱" : "✗";
      // Before it is cut: without its name nobody can tell a token any more.
      return `${shortCommandLabel(maskSecrets(c.command))} ${mark}`;
    })
    .join(" · ");
}

export function buildErrorFixPrompt(input: {
  title?: string;
  commands?: string[];
  summary?: string;
  errorSummary?: string;
  logTail?: string;
}): string {
  const summary =
    (input.errorSummary || "").trim() ||
    (input.logTail || "")
      .trim()
      .split("\n")
      .slice(-30)
      .join("\n");
  const lines: string[] = [
    "로컬 검증에서 오류가 났어. 아래 오류를 확인하고 원인을 찾아 최소 수정으로 고쳐 줘. 고친 뒤에는 무엇을 고쳤는지 짧게 요약해 줘.",
    "",
  ];
  if (input.commands?.length) lines.push(`실행한 명령: ${input.commands.join(" → ")}`);
  if (input.summary?.trim()) lines.push(`결과: ${input.summary.trim()}`);
  lines.push(
    "",
    "--- 오류 요약 ---",
    summary || "(오류 요약을 추출하지 못했습니다. 검증 로그를 확인해 줘.)"
  );
  return lines.join("\n");
}
