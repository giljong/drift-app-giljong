/**
 * What can be read from a session's own log after the fact, without asking its
 * AI: how the last turn ended, and the last things it said and ran.
 */
import { open } from "node:fs/promises";
import type { TaskSession, TurnError } from "../../src/shared/task-core";
import { parseCodexRateLimits } from "../codex-usage";
import { sessionFiles } from "./usage";

const TAIL_BYTES = 512 * 1024;

type Row = Record<string, unknown>;
const rec = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");

async function tailOf(file: string): Promise<string> {
  const fh = await open(file, "r");
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    const text = buf.toString("utf8");
    return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    await fh.close();
  }
}

function rowsOf(text: string): Row[] {
  const out: Row[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(rec(JSON.parse(line)));
    } catch {
      /* a half-written last line */
    }
  }
  return out;
}

const LIMIT_RE = /usage[_ ]limit|rate[_ ]limit|quota/i;
const ACCOUNT_RE = /auth|login|billing|credit|unauthorized|forbidden|organi[sz]ation|account/i;

/** Claude's StopFailure hook names the kind of error. */
export function claudeErrorKind(error: string): TurnError["kind"] {
  if (error === "rate_limit") return "limit";
  if (["authentication_failed", "oauth_org_not_allowed", "account_on_hold", "billing_error", "model_not_found", "cloud_credential_error"].includes(error)) {
    return "account";
  }
  return "transient";
}

/** Reset time of the newest usage-limit row in a Claude transcript. */
export function parseClaudeLimit(text: string): number | undefined {
  for (const o of rowsOf(text).reverse()) {
    if (o.type !== "assistant") continue;
    if (!o.isApiErrorMessage) return undefined;
    const at = Number(rec(o.quotaLimits).resetsAt ?? rec(rec(o.apiErrorParams).rate_limit_info).resetsAt);
    return Number.isFinite(at) && at > 0 ? at * 1000 : undefined;
  }
  return undefined;
}

/** How Codex's last turn ended; null when it ended normally. */
export function parseCodexTurnError(text: string): TurnError | null {
  const rows = rowsOf(text);
  let from = 0;
  rows.forEach((o, i) => {
    if (rec(o.payload).type === "task_started" || rec(o.payload).type === "user_message") from = i;
  });
  const turn = rows.slice(from);
  const errors = turn.filter((o) => ["error", "stream_error"].includes(str(rec(o.payload).type)));
  // Work after an error means the CLI recovered by itself.
  const last = errors.at(-1);
  const recovered = last && turn.slice(turn.indexOf(last) + 1).some((o) => /^(agent_message|function_call|message|custom_tool_call)$/.test(str(rec(o.payload).type)));
  const windows = parseCodexRateLimits(turn.map((o) => JSON.stringify(o)).join("\n")) ?? [];
  const full = windows.filter((w) => w.usedPercent >= 100);
  const reset = full.map((w) => w.resetsAt ?? 0).sort((a, b) => b - a)[0];
  const reached = turn.some((o) => Boolean(rec(rec(o.payload).rate_limits).rate_limit_reached_type));
  if (last && !recovered) {
    const p = rec(last.payload);
    const info = typeof p.codex_error_info === "string" ? p.codex_error_info : JSON.stringify(p.codex_error_info ?? "");
    const message = str(p.message) || info;
    const kind = LIMIT_RE.test(`${info} ${message}`) ? "limit" : ACCOUNT_RE.test(`${info} ${message}`) ? "account" : "transient";
    return { kind, text: message.slice(0, 300), ...(kind === "limit" && reset ? { resetsAt: reset * 1000 } : {}) };
  }
  // A full window alone is not a failed turn: the last allowed turn also ends at 100 %.
  const answered = turn.some((o) => rec(o.payload).type === "task_complete" && str(rec(o.payload).last_agent_message));
  if ((reached || full.length) && !answered) {
    return { kind: "limit", text: "Codex usage limit reached", ...(reset ? { resetsAt: reset * 1000 } : {}) };
  }
  return null;
}

function claudeSteps(rows: Row[]): string[] {
  const out: string[] = [];
  for (const o of rows) {
    if (o.type !== "assistant" || o.isApiErrorMessage || o.isSidechain) continue;
    const content = rec(o.message).content;
    for (const c of Array.isArray(content) ? content.map(rec) : []) {
      if (c.type === "text" && str(c.text).trim()) out.push(str(c.text).trim());
      if (c.type === "tool_use") {
        const i = rec(c.input);
        const what = str(i.file_path) || str(i.command) || str(i.pattern) || str(i.url);
        if (!str(c.name).startsWith("mcp__drift")) out.push(`[${str(c.name)}] ${what.replace(/\s+/g, " ").slice(0, 200)}`);
      }
    }
  }
  return out;
}

function codexSteps(rows: Row[]): string[] {
  const out: string[] = [];
  for (const o of rows) {
    if (o.type !== "response_item") continue;
    const p = rec(o.payload);
    if (p.type === "message" && p.role === "assistant") {
      const text = (Array.isArray(p.content) ? p.content : []).map((c) => str(rec(c).text)).join("\n").trim();
      if (text) out.push(text);
    } else if (p.type === "function_call" || p.type === "custom_tool_call") {
      const raw = str(p.arguments) || str(p.input);
      if (/^(task_|qa_|web_)/.test(str(p.name)) || str(p.namespace).includes("drift")) continue;
      const patched = [...raw.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((m) => m[1]);
      let what = patched.join(", ");
      if (!what) {
        try {
          const a = rec(JSON.parse(raw));
          what = Array.isArray(a.command) ? a.command.join(" ") : str(a.command) || str(a.cmd);
        } catch {
          what = raw;
        }
      }
      out.push(`[${str(p.name)}] ${(what || "").replace(/\s+/g, " ").slice(0, 200)}`);
    }
  }
  return out;
}

/** Newest steps that fit, oldest first. Long texts keep their end: conclusions come last. */
export function lastSteps(text: string, codex: boolean, maxChars = 3000): string {
  const steps = codex ? codexSteps(rowsOf(text)) : claudeSteps(rowsOf(text));
  const out: string[] = [];
  let left = maxChars;
  for (const s of steps.reverse()) {
    const cut = s.length > 1200 ? `…${s.slice(-1200)}` : s;
    if (cut.length + 1 > left || out.length >= 25) break;
    out.unshift(cut);
    left -= cut.length + 1;
  }
  return out.join("\n");
}

async function logOf(s: TaskSession): Promise<string> {
  const file = sessionFiles(s)[0];
  if (!file) return "";
  try {
    return await tailOf(file);
  } catch {
    return "";
  }
}

export async function sessionTail(s: TaskSession): Promise<string> {
  const text = await logOf(s);
  return text ? lastSteps(text, s.agent === "codex") : "";
}

/** Codex has no hook for a failed turn: its log tells. */
export async function codexTurnEnd(s: TaskSession): Promise<{ error: TurnError | null; windows: NonNullable<ReturnType<typeof parseCodexRateLimits>> }> {
  const text = await logOf(s);
  return { error: text ? parseCodexTurnError(text) : null, windows: (text && parseCodexRateLimits(text)) || [] };
}

export async function claudeLimitReset(s: TaskSession): Promise<number | undefined> {
  return parseClaudeLimit(await logOf(s));
}
