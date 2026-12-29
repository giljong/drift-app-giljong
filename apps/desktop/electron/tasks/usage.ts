/**
 * Tokens per task, read from the transcripts the CLIs write themselves (no AI
 * call, nothing estimated). A session belongs to one task, so its tokens can be
 * split by task, role, phase, model and account. CLIs without token records
 * (Gemini today) are listed as not collected instead of guessed.
 */
import { markOfWords } from "./first-words";
import { closeSync, createReadStream, existsSync, openSync, readdirSync, readSync } from "node:fs";
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import {
  phaseAt,
  type Task,
  type TaskSession,
  type TokenCount,
  type UsageRow,
  projectOf,
} from "../../src/shared/task-core";

type Entry = TokenCount & { at: number; model: string };
type Cached = { size: number; mtime: number; entries: Entry[] };

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Claude writes one message in several lines with the same id: keep the largest. */
export function parseClaudeLines(lines: Iterable<string>): Entry[] {
  const byId = new Map<string, Entry>();
  let n = 0;
  for (const line of lines) {
    if (!line.includes('"usage"') || !line.includes('"assistant"')) continue;
    let o: Record<string, unknown>;
    try {
      o = rec(JSON.parse(line));
    } catch {
      continue;
    }
    const m = rec(o.message);
    const at = Date.parse(String(o.timestamp ?? ""));
    if (o.type !== "assistant" || !m.usage || Number.isNaN(at)) continue;
    const u = rec(m.usage);
    const e: Entry = {
      at,
      model: typeof m.model === "string" ? m.model : "",
      input: num(u.input_tokens),
      output: num(u.output_tokens),
      cacheWrite: num(u.cache_creation_input_tokens),
      cacheRead: num(u.cache_read_input_tokens),
    };
    if (e.model === "<synthetic>") continue;
    const id = typeof m.id === "string" ? m.id : `#${n++}`;
    const prev = byId.get(id);
    if (!prev || e.output + e.input + e.cacheRead + e.cacheWrite > prev.output + prev.input + prev.cacheRead + prev.cacheWrite) {
      byId.set(id, e);
    }
  }
  return [...byId.values()];
}

/** Codex logs running totals; each increase is one call. */
export function parseCodexLines(lines: Iterable<string>): Entry[] {
  const out: Entry[] = [];
  let model = "";
  let last = "";
  for (const line of lines) {
    const ctx = line.includes('"turn_context"');
    if (!ctx && !line.includes('"token_count"')) continue;
    let o: Record<string, unknown>;
    try {
      o = rec(JSON.parse(line));
    } catch {
      continue;
    }
    const p = rec(o.payload);
    if (o.type === "turn_context") {
      if (typeof p.model === "string") model = p.model;
      continue;
    }
    if (p.type !== "token_count") continue;
    const info = rec(p.info);
    const u = rec(info.last_token_usage);
    const total = JSON.stringify(info.total_token_usage ?? null);
    const at = Date.parse(String(o.timestamp ?? ""));
    if (!info.last_token_usage || Number.isNaN(at) || total === last) continue;
    last = total;
    const cached = num(u.cached_input_tokens);
    out.push({
      at,
      model,
      input: Math.max(0, num(u.input_tokens) - cached),
      output: num(u.output_tokens),
      cacheRead: cached,
      cacheWrite: num(u.cache_write_input_tokens),
    });
  }
  return out;
}

const expand = (p: string): string => (/^~(?=[\\/]|$)/.test(p) ? path.join(os.homedir(), p.slice(1)) : p);

function claudeFiles(s: TaskSession): string[] {
  const root = path.join(s.configDir ? expand(s.configDir) : path.join(os.homedir(), ".claude"), "projects");
  if (!existsSync(root)) return [];
  const out: string[] = [];
  for (const d of readdirSync(root)) {
    const main = path.join(root, d, `${s.sessionId}.jsonl`);
    if (!existsSync(main)) continue;
    out.push(main);
    // The CLI's own subagents are part of what this task cost.
    const sub = path.join(root, d, s.sessionId, "subagents");
    if (existsSync(sub)) {
      for (const f of readdirSync(sub)) if (f.endsWith(".jsonl")) out.push(path.join(sub, f));
    }
  }
  return out;
}

/** Codex logs written around a session's start. Day folders around it are enough; a file never moves. */
function codexLogsNear(s: TaskSession): string[] {
  const root = path.join(s.configDir ? expand(s.configDir) : process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "sessions");
  return [0, -1, 1].flatMap((shift) => {
    const d = new Date(s.startedAt + shift * 86_400_000);
    const dir = path.join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
    return existsSync(dir) ? readdirSync(dir).map((f) => path.join(dir, f)) : [];
  });
}

function codexFilesOf(s: TaskSession): string[] {
  const hit = codexLogsNear(s).find((f) => f.endsWith(`${s.sessionId}.jsonl`));
  return hit ? [hit] : [];
}

const HEAD_BYTES = 1024 * 1024;
const FIRST_LINE_BYTES = 64 * 1024;

type LogMeta = { id: string; cwd: string; at: number };
/** The first line of a log never changes once it is written: read once, however often a session is looked for. */
const metas = new Map<string, LogMeta>();
function metaOf(file: string): LogMeta {
  const known = metas.get(file);
  if (known) return known;
  let head = readHead(file, FIRST_LINE_BYTES);
  if (!head.includes("\n")) head = readHead(file, HEAD_BYTES);
  // Throws while the line is still being written: it is read again next time.
  const p = rec(rec(JSON.parse(head.slice(0, head.indexOf("\n")))).payload);
  const meta = { id: typeof p.id === "string" ? p.id : "", cwd: String(p.cwd ?? ""), at: Date.parse(String(p.timestamp ?? "")) };
  metas.set(file, meta);
  return meta;
}
function readHead(file: string, bytes: number): string {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    return buf.toString("utf8", 0, readSync(fd, buf, 0, bytes, 0));
  } finally {
    closeSync(fd);
  }
}
const CLOCK_SLACK_MS = 2000;

/** Other sessions this one could be taken for. */
export type OtherSessions = {
  /** Ids that are known to be another's. */
  taken: ReadonlySet<string>;
  /** When others in this folder began with just the same words and never told their id either. */
  rivals: readonly number[];
};

/** The words a log begins with, before the first answer: the CLI's own notes to the model, and what it was given. */
function* firstWords(head: string): Generator<string> {
  for (const line of head.split("\n")) {
    if (!line.includes('"type":"message"')) continue;
    const m = rec(rec(JSON.parse(line)).payload);
    if (m.role === "assistant") return;
    if (m.role === "user" && Array.isArray(m.content)) for (const c of m.content) yield String(rec(c).text ?? "");
  }
}

/**
 * The conversation a Codex session started, read from Codex's own logs. Codex
 * only tells Drift its id with its first Drift tool call; when the app or the
 * CLI ends before that, this is the only way back to the conversation.
 */
export function findCodexSession(s: TaskSession, cwd: string, taskId: string, others: OtherSessions = { taken: new Set(), rivals: [] }): string {
  if (s.agent !== "codex" || s.remote) return "";
  // How the briefs in shared/task-core.ts begin.
  const briefed = ["task", "subtask", "QA"].map((k) => `"text":"[Drift ${k} ${taskId}]`);
  const { taken, rivals } = others;
  // A plain chat has no brief: it is known by the very words it was given.
  const isChat = (head: string): boolean => {
    for (const text of firstWords(head)) if (markOfWords(text) === s.first) return true;
    return false;
  };
  const chats: Array<{ id: string; at: number }> = [];
  const since = Math.min(s.startedAt, ...rivals) - CLOCK_SLACK_MS;
  for (const file of codexLogsNear(s)) {
    try {
      // Looked for every few seconds while a session has not told its id: only what may be it is read in full.
      const { at, ...meta } = metaOf(file);
      if (!(at >= since) || !meta.id || path.relative(meta.cwd, cwd) !== "") continue;
      const head = readHead(file, HEAD_BYTES);
      if (at >= s.startedAt - CLOCK_SLACK_MS && briefed.some((x) => head.includes(x))) return meta.id;
      if (s.first && !taken.has(meta.id) && isChat(head)) chats.push({ id: meta.id, at });
    } catch {
      /* not a log Drift can read */
    }
  }
  // The first conversation after its start is its own, unless it may just as well be that of another chat.
  const first = (start: number): { id: string; at: number } | undefined => chats.filter((c) => c.at >= start).sort((a, b) => a.at - b.at)[0];
  const own = first(s.startedAt) ?? (rivals.length ? undefined : first(s.startedAt - CLOCK_SLACK_MS));
  return !own || rivals.some((r) => (r >= s.startedAt ? r <= own.at : first(r)?.id === own.id)) ? "" : own.id;
}

/** CLIs that keep a record of their tokens Drift can read. */
const readsTokens = (s: TaskSession): boolean => s.agent === "claude" || s.agent === "codex";

/** Log files of a session on this computer, its own first. Empty: none can be read. */
export function sessionFiles(s: TaskSession): string[] {
  if (!readsTokens(s) || s.remote || !s.sessionId) return [];
  return s.agent === "codex" ? codexFilesOf(s) : claudeFiles(s);
}

export function dayOf(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export type TaskUsage = {
  rows: UsageRow[];
  /** Sessions whose tokens can't be read, with the reason. */
  missing: Array<{ taskId: string; agent: string; why: "unsupported" | "remote" | "no_file" }>;
  /** API-price equivalent the CLI itself reported (Claude only). Not a bill. */
  estimatedUsd: Record<string, number>;
};

export function createUsageReader() {
  const cache = new Map<string, Cached>();

  async function read(file: string, codex: boolean): Promise<Entry[]> {
    const st = await stat(file);
    const hit = cache.get(file);
    if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) return hit.entries;
    const lines: string[] = [];
    const rl = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
    for await (const l of rl) {
      if (codex ? l.includes('"token_count"') || l.includes('"turn_context"') : l.includes('"usage"')) lines.push(l);
    }
    const entries = codex ? parseCodexLines(lines) : parseClaudeLines(lines);
    cache.set(file, { size: st.size, mtime: st.mtimeMs, entries });
    return entries;
  }

  async function collect(tasks: Task[]): Promise<TaskUsage> {
    const roots = new Map(tasks.filter((t) => t.id === t.rootId).map((t) => [t.id, t]));
    const rows = new Map<string, UsageRow>();
    const out: TaskUsage = { rows: [], missing: [], estimatedUsd: {} };
    for (const t of tasks) {
      const root = roots.get(t.rootId) ?? t;
      const usd = t.sessions.reduce((n, s) => n + (s.costUsd ?? 0), 0);
      if (usd > 0) out.estimatedUsd[t.id] = usd;
      for (const s of t.sessions) {
        const why = !readsTokens(s) ? "unsupported" : s.remote ? "remote" : null;
        const files = sessionFiles(s);
        if (!files.length) {
          out.missing.push({ taskId: t.id, agent: s.agent, why: why ?? "no_file" });
          continue;
        }
        for (const f of files) {
          let entries: Entry[] = [];
          try {
            entries = await read(f, s.agent === "codex");
          } catch {
            out.missing.push({ taskId: t.id, agent: s.agent, why: "no_file" });
          }
          for (const e of entries) {
            const day = dayOf(e.at);
            const phase = phaseAt(t.role, e.at, root.qa);
            const key = [t.id, day, e.model, phase].join("|");
            const row = rows.get(key);
            if (row) {
              row.input += e.input;
              row.output += e.output;
              row.cacheRead += e.cacheRead;
              row.cacheWrite += e.cacheWrite;
            } else {
              rows.set(key, {
                day,
                taskId: t.id,
                rootId: t.rootId,
                project: projectOf(root),
                agent: s.agent,
                model: e.model,
                profileId: s.profileId ?? t.profileId,
                role: t.role,
                phase,
                input: e.input,
                output: e.output,
                cacheRead: e.cacheRead,
                cacheWrite: e.cacheWrite,
              });
            }
          }
        }
      }
    }
    out.rows = [...rows.values()];
    return out;
  }

  return { collect };
}
