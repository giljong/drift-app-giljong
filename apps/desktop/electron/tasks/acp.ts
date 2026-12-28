/** ACP v1 over stdio. Only the presentation side speaks terminal escape sequences. */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { constants } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { newId } from "@drift/core";
import type { LocalPtyBackend } from "@drift/host-local";
import { maskSecrets } from "../../src/shared/task-handoff";
import { rec, str, type Row } from "./steps";

export type AcpLaunch = {
  file: string;
  args: string[];
  spawnCwd: string;
  sessionCwd: string;
  env: Record<string, string>;
  label: string;
  mcp?: { name: string; url: string };
  sessionId?: string;
  prompt?: string;
  /** Said instead of `prompt` when the conversation could not be continued. */
  freshPrompt?: string;
  /** The messages in the prompt. */
  ids?: string[];
  model?: string;
  strictModel?: boolean;
  readOnly?: boolean;
  cancelMs?: number;
  /** Asked before the first prompt goes out: false when the task was stopped meanwhile. */
  wanted?: () => boolean;
  locale: "ko" | "en";
};

export type AcpTool = {
  id: string;
  kind: string;
  title: string;
  status: "pending" | "in_progress" | "completed" | "failed";
  paths: string[];
  input?: unknown;
  /** What it changes in files, as far as the agent says. */
  diffs?: Array<{ path: string; before: string; after: string }>;
  output?: string;
};
export type AcpPermission = { tool: AcpTool; options: Array<{ id: string; name: string; kind: string }> };
export type AcpErrorKind = "auth" | "limit" | "transient" | "other";
export type AcpEvents = {
  onState(s: "working" | "attention" | "idle"): void;
  /** `anew`: the conversation it was given could not be continued, and the new one was told nothing. */
  onSession(id: string, anew?: boolean): void;
  onTool(t: AcpTool): void;
  onText(text: string): void;
  onPlan(entries: Array<{ text: string; status: string }>): void;
  /** A question is closed, whoever answered it. */
  onAnswered?(p: AcpPermission): void;
  onPermission(p: AcpPermission): Promise<{ optionId: string } | { cancelled: true } | null>;
  onUsage(u: { usedTokens?: number; contextTokens?: number; costUsd?: number }): void;
  onError(e: { kind: AcpErrorKind; text: string }): void;
};

type Command = Pick<AcpLaunch, "file" | "args" | "spawnCwd" | "env">;
type Exit = { exitCode: number; signal?: number };
type Id = string | number;
const rows = (v: unknown): Row[] => Array.isArray(v) ? v.map(rec) : [];

// An escape (including an OSC title or clipboard payload) can span several ACP chunks.
function textFilter() {
  let state: "text" | "escape" | "csi" | "string" | "end" = "text";
  let cr = false;
  return (s: string) => {
    if (state === "text" && !cr && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(s)) return s;
    let out = "";
    for (const ch of s) {
      const skip = cr && ch === "\n";
      cr = false;
      if (skip) continue;
      if (state === "string" || state === "end") {
        if (ch === "\x07" || ch === "\x9c" || (state === "end" && ch === "\\")) state = "text";
        else state = ch === "\x1b" ? "end" : "string";
      } else if (ch === "\x1b") state = "escape";
      else if (ch === "\x9b" || (state === "escape" && ch === "[")) state = "csi";
      else if (/[\x90\x98\x9d-\x9f]/.test(ch) || (state === "escape" && "]PX^_".includes(ch))) state = "string";
      else if (state === "csi" || state === "escape") {
        if (ch >= (state === "csi" ? "@" : "0")) state = "text";
      } else if (ch === "\r" || ch === "\n") {
        out += "\n";
        cr = ch === "\r";
      } else if (ch === "\t") out += "    ";
      else if (!/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(ch)) out += ch;
    }
    return out;
  };
}

const clean = (s: string) => textFilter()(s);

function errorText(error: unknown): string {
  return maskSecrets(clean(error instanceof Error ? error.message : String(error)));
}

function errorKind(error: unknown, message: string): AcpErrorKind {
  const { code, data } = rec(error);
  const detail = rec(data);
  const text = [code, message, str(data), detail.message, detail.status, detail.statusCode, detail.code]
    .filter((v) => typeof v === "string" || typeof v === "number").join(" ");
  if (code === -32000 || /\b(?:401|403)\b|invalid[ _-]*(?:api[ _-]*)?key|unauthorized|authentication failed/i.test(text)) return "auth";
  if (/\b429\b|quota|(?:rate|usage)[ _-]*limit|too many requests/i.test(text)) return "limit";
  if (/\b5\d\d\b|network|timed? ?out|temporar|connection (?:lost|reset|refused)|socket hang up|fetch failed|ECONN|EAI_AGAIN|ENET|ENOTFOUND|EHOSTUNREACH|EPIPE/i.test(text)) return "transient";
  return "other";
}

const windows = process.platform === "win32";

const running = new Set<number>();
/** The app is gone in a moment: nothing can be waited for any more. */
export function endAllAcp(): void {
  for (const pid of running) {
    if (windows) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 5000 });
    else try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ }
  }
  running.clear();
}

async function shutdown(child: ChildProcessWithoutNullStreams, closed: Promise<void>): Promise<void> {
  // Windows taskkill /T needs the parent to still exist when it enumerates descendants.
  if (!windows) child.stdin.end();
  const pid = child.pid;
  if (!pid) return;
  if (!windows) await Promise.race([closed, delay(300)]);
  if (windows) {
    if (child.exitCode !== null || child.signalCode !== null) return void running.delete(pid);
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.on("error", () => child.kill());
      killer.once("close", code => {
        if (code !== 0 && child.exitCode === null && !child.signalCode) child.kill();
        resolve();
      });
    });
  } else {
    // The leader may have exited on EOF while its children still own the group.
    try {
      process.kill(-pid, "SIGTERM");
      await delay(300);
      process.kill(-pid, "SIGKILL");
    } catch { /* group gone */ }
  }
  await Promise.race([closed, delay(500)]);
  running.delete(pid);
}

function connect(
  launch: Command,
  receive?: (method: string, params: Row, id?: Id) => boolean,
  onClose?: (info: Exit, error: Error) => void
) {
  const child = spawn(launch.file, launch.args, {
    cwd: launch.spawnCwd, env: launch.env, windowsHide: true, detached: !windows, shell: false,
  });
  if (child.pid) running.add(child.pid);
  let stderr = "";
  let failure: Error | undefined;
  let stopping: Promise<void> | undefined;
  let seq = 0;
  // Setup and prompt turns are serialized. Incoming agent requests have their own IDs.
  let pending: { id: number; resolve: (v: Row) => void; reject: (e: Error) => void } | undefined;

  const closed = new Promise<void>((resolve) => {
    child.once("close", (code, signal) => {
      const detail = stderr.trim();
      const error = new Error([failure?.message || `ACP ${signal || code}`, detail].filter(Boolean).join("\n"));
      failure = error;
      pending?.reject(error);
      pending = undefined;
      resolve();
      onClose?.({ exitCode: code ?? 1, signal: signal ? constants.signals[signal] : undefined }, error);
    });
  });
  const stop = () => stopping ??= shutdown(child, closed);
  const fail = (e: Error) => {
    failure ??= e;
    void stop();
  };
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.stderr.on("error", fail);
  child.stderr.setEncoding("utf8").on("data", (s: string) => { stderr = (stderr + s).slice(-4096); });
  child.once("exit", stop);

  function send(message: Row): void {
    if (!stopping && child.stdin.writable) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }

  function receiveLine(line: string) {
    let msg: Row;
    try { msg = rec(JSON.parse(line)); } catch { return; }
    if (msg.jsonrpc !== "2.0") return;
    const { id, method, result, error } = msg;
    if (id !== undefined && typeof id !== "string" && typeof id !== "number") return;
    if (typeof method === "string") {
      if (!receive?.(method, rec(msg.params), id) && id !== undefined) {
        send({ id, error: { code: -32601, message: "Method not found" } });
      }
    } else if (pending && pending.id === id && (error || "result" in msg)) {
      const request = pending;
      pending = undefined;
      if (error) {
        const { message, code, data } = rec(error);
        request.reject(Object.assign(new Error(str(message) || `ACP ${typeof code === "number" ? code : "error"}`), { code, data }));
      } else request.resolve(rec(result));
    }
  }

  async function read() {
    // Run the response continuation before any following updates in the same chunk.
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    for await (const line of lines) receiveLine(line);
  }
  void read().catch(fail);

  function request(method: string, params: Row): Promise<Row> {
    return new Promise((resolve, reject) => {
      if (stopping || failure || !child.stdin.writable) return reject(failure ?? new Error("ACP disconnected"));
      if (pending) return reject(new Error("ACP request already pending"));
      const id = ++seq;
      pending = { id, resolve, reject };
      send({ id, method, params });
    });
  }

  async function initialize(timeoutMs: number) {
    const timer = setTimeout(() => pending?.reject(new Error("ACP initialize timeout")), timeoutMs);
    try {
      const info = await request("initialize", { protocolVersion: 1, clientCapabilities: {} });
      if (info.protocolVersion !== 1) throw new Error("ACP v1 required");
      const caps = rec(info.agentCapabilities);
      return {
        name: str(rec(info.agentInfo).name) || launch.file,
        version: str(rec(info.agentInfo).version),
        resume: !!rec(caps.sessionCapabilities).resume,
        load: caps.loadSession === true,
        httpMcp: rec(caps.mcpCapabilities).http === true,
        authMethods: rows(info.authMethods).map((m) => str(m.id) || str(m.name)).filter(Boolean),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return { pid: child.pid ?? 0, request, send, initialize, stop };
}

type Probe = { ok: true; name: string; version: string; resume: boolean; load: boolean; httpMcp: boolean; authMethods: string[] }
  | { ok: false; error: string };

export async function probeAcp(launch: Command, timeoutMs = 10_000): Promise<Probe> {
  let rpc: ReturnType<typeof connect> | undefined;
  try {
    rpc = connect(launch);
    return { ok: true, ...await rpc.initialize(timeoutMs) };
  } catch (error) {
    return { ok: false, error: errorText(error) };
  } finally {
    await rpc?.stop();
  }
}

async function setModel(rpc: ReturnType<typeof connect>, sessionId: string, session: Row, model: string): Promise<boolean> {
  for (const config of rows(session.configOptions)) {
    if (config.category !== "model" || config.type !== "select" || !str(config.id)) continue;
    const options = rows(config.options).flatMap((o) => Array.isArray(o.options) ? rows(o.options) : [o]);
    const found = options.find((o) => o.value === model) ?? options.find((o) => o.name === model);
    if (!found || !str(found.value)) continue;
    if (found.value !== config.currentValue) {
      await rpc.request("session/set_config_option", { sessionId, configId: config.id, value: found.value });
    }
    return true;
  }
  const models = rec(session.models);
  const available = rows(models.availableModels);
  const found = available.find((m) => m.modelId === model) ?? available.find((m) => m.name === model);
  if (!found || !str(found.modelId)) return false;
  if (found.modelId !== models.currentModelId) await rpc.request("session/set_model", { sessionId, modelId: found.modelId });
  return true;
}

const PATH_KEYS = /^(?:file_?path|path|file|filename|target_?file|(?:old|new|source|destination|from|to)_?path|source|destination)$/i;
/** Every file a call names in what it passes on, whatever the agent says about it elsewhere. */
function namedFiles(input: unknown, depth = 0): string[] {
  if (depth > 4 || !input || typeof input !== "object") return [];
  if (Array.isArray(input)) return input.slice(0, 500).flatMap((x) => namedFiles(x, depth + 1));
  return Object.entries(input as Row).flatMap(([k, v]) => {
    if (Array.isArray(v) && /^(?:paths|files|file_?paths|targets)$/i.test(k)) return v.slice(0, 500).flatMap((x) => (typeof x === "string" ? [x] : namedFiles(x, depth + 1)));
    if (typeof v !== "string") return namedFiles(v, depth + 1);
    if (PATH_KEYS.test(k)) return [v];
    return /patch|diff/i.test(k) ? [...v.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map((m) => m[1]!.trim()) : [];
  });
}

function toolOf(call: Row, previous: AcpTool | undefined, cwd: string): AcpTool {
  const content = rows(call.content);
  const input = call.rawInput ?? previous?.input;
  const paths = Array.isArray(call.locations) ? rows(call.locations).map((l) => str(l.path)) : previous?.paths ?? [];
  const diffs = content.filter((c) => c.type === "diff").map((c) => str(c.path));
  const raw = rec(input);
  const text = content.map((c) => c.type === "content" ? str(rec(c.content).text) : "").filter(Boolean).join("\n");
  let output = text || str(call.rawOutput);
  if (!output && call.rawOutput != null) {
    try { output = JSON.stringify(call.rawOutput); } catch { /* too deeply nested */ }
  }
  const kind = clean(str(call.kind)) || previous?.kind || "other";
  // Done is done: what comes in later about it was only late.
  const status = previous && /^(completed|failed)$/.test(previous.status) && /^(pending|in_progress)$/.test(str(call.status)) ? previous.status : call.status;
  // With ".." in it a path may lead elsewhere through a link: only the same words are the same file then.
  const full = (f: string): string => path.resolve(cwd, f);
  const said = [...paths, ...diffs].map(clean).filter(Boolean);
  const more = /^(edit|delete|move)$/.test(kind) ? namedFiles(input) : said.length ? [] : [str(raw.filePath) || str(raw.file_path) || str(raw.path)];
  return {
    id: str(call.toolCallId), kind,
    title: clean(str(call.title) || str(call.name)) || previous?.title || kind,
    status: status === "pending" || status === "in_progress" || status === "failed" || status === "completed"
      ? status : previous?.status ?? "pending",
    paths: [...said, ...more.map(clean).filter(Boolean)].filter((f, i, all) => all.findIndex((x) => x === f || (!/(^|[\\/])\.\.([\\/]|$)/.test(`${x}/${f}`) && full(x) === full(f))) === i),
    input,
    ...(diffs.length ? { diffs: content.filter((c) => c.type === "diff").map((c) => ({ path: clean(str(c.path)), before: str(c.oldText), after: str(c.newText) })) } : previous?.diffs ? { diffs: previous.diffs } : {}),
    output: output ? clean(output) : previous?.output,
  };
}

function describeTool(tool: AcpTool): string {
  const raw = rec(tool.input);
  return [tool.title, ...tool.paths, str(raw.command) || str(raw.url) || str(raw.query)].filter(Boolean).join("  ");
}

function terminal() {
  const listeners = new Set<(chunk: string) => void>();
  const emit = (s: string) => { for (const cb of listeners) cb(s); };
  let cols = 120;
  let column = 0;
  let draft = "";
  let held = "";
  const clear = "\r\x1b[2K";

  function print(text: string, color: number, streaming = false) {
    let out = draft ? clear : "";
    out += `\x1b[${color}m`;
    for (const ch of text) {
      const width = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60]|\p{Extended_Pictographic}/u.test(ch) ? 2 : 1;
      if (ch === "\n" || column + width > cols) {
        out += "\r\n";
        column = 0;
        if (ch === "\n") continue;
      }
      out += ch;
      column += width;
    }
    if (!streaming) {
      out += "\r\n";
      column = 0;
    }
    emit(out + "\x1b[0m" + draft);
  }

  // While the user is typing, put complete lines above the draft, not one line per token.
  function chunk(text: string) {
    if (!draft) {
      print(held + text, 39, true);
      held = "";
    } else {
      const end = text.lastIndexOf("\n");
      if (end >= 0) {
        print(held + text.slice(0, end), 39);
        held = "";
      }
      held += text.slice(end + 1);
    }
  }

  function finish() {
    if (column) emit("\r\n");
    column = 0;
    if (held) print(held, 39);
    held = "";
  }

  function echo(input: string) {
    // Keep the editable preview on one row even for a multi-line paste.
    const tail = clean(input.slice(-cols)).replace(/\n/g, "↵");
    const next = tail ? "› " + Array.from(tail).slice(-Math.max(1, Math.floor((cols - 3) / 2))).join("") : "";
    if (draft === next) return;
    draft = next;
    emit((column ? "\r\n" : clear) + draft);
    column = 0;
  }

  return {
    chunk, echo, finish,
    line(text: string, color = 39) { finish(); print(clean(text), color); },
    resize(n: number) { if (n > 0) cols = Math.floor(n); },
    onData(cb: (chunk: string) => void) {
      listeners.add(cb);
      cb("\x1b[?2004h");
      return () => listeners.delete(cb);
    },
    end() { emit("\x1b[?2004l"); listeners.clear(); },
  };
}

function lineEditor(
  submit: (text: string) => void,
  interrupt: (escape: boolean) => void,
  select: (keys: string) => boolean,
  echo: (text: string) => void
) {
  let input = "";
  let paste = false;
  let partial = "";
  const write = (data: string): void => {
    data = partial + data;
    partial = "";
    if (!paste && select(data)) return;
    if (!paste && data === "\x1b") return interrupt(true);
    for (let i = 0; i < data.length; i++) {
      const ch = data[i];
      if (ch === "\x1b") {
        const marker = paste ? "\x1b[201~" : "\x1b[200~";
        if (data.startsWith(marker, i)) {
          paste = !paste;
          i += marker.length - 1;
          continue;
        }
        if (marker.startsWith(data.slice(i))) {
          partial = data.slice(i);
          break;
        }
        // Arrow keys and other xterm sequences are not prompt text.
        if (!paste) {
          i += data.slice(i + 1).match(/^(?:\[[0-?]*[ -/]*[@-~]|O.)/)?.[0].length ?? 0;
          continue;
        }
      }
      if (paste) input += ch;
      else if (ch === "\x03") {
        input = "";
        interrupt(false);
      } else if (ch === "\x7f" || ch === "\b") input = input.replace(/.$/su, "");
      else if (ch === "\r" || ch === "\n") {
        echo("");
        submit(input.replace(/\r\n?/g, "\n"));
        input = "";
      } else if (ch >= " " || ch === "\t") input += ch;
    }
    echo(input);
  };
  return { write, text: (): string => input };
}

export function createAcpBackend(launch: AcpLaunch, events: AcpEvents): LocalPtyBackend & { /** Ids of the messages it was given and has not asked its agent yet. */ unsent: () => string[]; /** The messages in what was just typed into its line. */ name: (ids: string[]) => void; /** Whether such a message still stands there. */ typing: () => boolean; /** Enter for that line alone, whatever is asked meanwhile. */ enter: () => void; /** Something of the user stands in the line, and no message of Drift. */ draft: () => boolean } {
  const ko = launch.locale === "ko";
  const screen = terminal();
  const exits = new Set<(info: Exit) => void>();
  const queue: Array<{ text: string; ids: string[] }> = launch.prompt?.trim() ? [{ text: launch.prompt, ids: launch.ids ?? [] }] : [];
  /** The messages in the line that is being typed. */
  let typed: string[] = [];
  let entering = false;
  const tools = new Map<string, AcpTool>();
  /** Calls of earlier turns: news about them is late. */
  const past = new Set<string>();
  const permissions = new Map<Id, AcpPermission>();
  let giveUp: NodeJS.Timeout | undefined;
  let sessionId = "";
  let ready = false;
  let busy = false;
  let cancelling = false;
  let held = false;
  let ended = false;
  let disposed = false;
  let digits = "";
  let message = "";
  let messageId = "";
  let filter = textFilter();
  const rpc = connect(launch, receive, closed);

  function report(error: unknown) {
    const text = errorText(error);
    screen.line(`! ${text}`, 31);
    events.onError({ kind: errorKind(error, text), text });
  }

  function flush() {
    screen.finish();
    const text = message;
    filter = textFilter();
    message = messageId = "";
    if (text.trim()) events.onText(text);
  }

  function update(u: Row) {
    switch (u.sessionUpdate) {
      case "agent_message_chunk": {
        const block = rec(u.content);
        if (block.type !== "text" || !str(block.text)) break;
        const id = str(u.messageId);
        if (id !== messageId) flush();
        messageId = id;
        const text = filter(str(block.text));
        message += text;
        if (text) screen.chunk(text);
        break;
      }
      case "tool_call":
      case "tool_call_update": {
        const id = str(u.toolCallId);
        if (!id) break;
        // An agent may count its calls anew in every turn: a new one says so.
        if (u.sessionUpdate === "tool_call") past.delete(id);
        else if (past.has(id)) break;
        if (!messageId) flush();
        const tool = toolOf(u, tools.get(id), launch.sessionCwd);
        tools.set(id, tool);
        screen.line(`[${tool.status}] ${describeTool(tool)}`, tool.status === "failed" ? 31 : 36);
        events.onTool(tool);
        break;
      }
      case "plan": {
        if (!messageId) flush();
        const entries = rows(u.entries).map((e) => ({ text: clean(str(e.content)), status: clean(str(e.status)) }));
        for (const e of entries) screen.line(`• [${e.status}] ${e.text}`, 35);
        events.onPlan(entries);
        break;
      }
      case "usage_update": {
        const { used, size } = u;
        const { currency, amount } = rec(u.cost);
        events.onUsage({
          usedTokens: typeof used === "number" ? used : undefined,
          contextTokens: typeof size === "number" ? size : undefined,
          costUsd: currency === "USD" && typeof amount === "number" ? amount : undefined,
        });
        break;
      }
    }
  }

  function reply(id: Id, optionId?: string) {
    const outcome = optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" };
    rpc.send({ id, result: { outcome } });
  }

  function answer(id: Id, optionId?: string) {
    const p = permissions.get(id);
    if (!p) return;
    const current = permissions.values().next().value === p;
    permissions.delete(id);
    const option = p.options.find((o) => o.id === optionId);
    reply(id, option?.id);
    events.onAnswered?.({ tool: p.tool, options: p.options });
    if (current) {
      screen.line(`→ ${option?.name ?? (ko ? "취소" : "Cancelled")}`, 33);
      if (permissions.size) void ask();
      else if (busy) events.onState("working");
    }
  }

  function cancelPermissions() {
    const open = [...permissions];
    permissions.clear();
    for (const [id, p] of open) {
      reply(id);
      events.onAnswered?.(p);
    }
  }

  // Only the first outstanding request owns the number keys.
  async function ask() {
    const [id, p] = permissions.entries().next().value!;
    digits = "";
    screen.line(`${ko ? "승인 요청" : "Permission"} [${p.tool.kind}] ${describeTool(p.tool)}`, 33);
    p.options.forEach((o, i) => screen.line(`  ${i + 1}. ${o.name} (${o.kind})`, 33));
    if (p.options.length > 9) screen.line(ko ? "번호 입력 후 Enter" : "Enter a number and press Enter", 33);
    screen.line(ko ? "Esc 거절" : "Esc to reject", 33);
    events.onState("attention");
    if (permissions.get(id) !== p) return;
    try {
      const choice = await events.onPermission(p);
      // IDs can be reused after a terminal answer or cancellation.
      if (choice && permissions.get(id) === p) answer(id, "optionId" in choice ? choice.optionId : undefined);
    } catch {
      if (permissions.get(id) === p) answer(id);
    }
  }

  function receive(method: string, params: Row, id?: Id): boolean {
    if (disposed || ended) return false;
    if (method === "$/cancel_request" && id === undefined) {
      const key = params.requestId;
      if (typeof key === "string" || typeof key === "number") answer(key);
      return true;
    }
    // A load replays the old transcript before it returns the session.
    const live = sessionId && params.sessionId === sessionId;
    if (method === "session/update" && id === undefined) {
      if (live) update(rec(params.update));
      return true;
    }
    if (method !== "session/request_permission" || id === undefined) return false;
    const call = rec(params.toolCall);
    const tool = toolOf(call, tools.get(str(call.toolCallId)), launch.sessionCwd);
    // A reviewer runs tests and uses its task tools: only what changes files is off the table.
    const restrict = launch.readOnly && (["edit", "delete", "move", "switch_mode"].includes(tool.kind) || Boolean(tool.diffs?.length));
    const options = rows(params.options).map((o) => ({
      id: str(o.optionId), name: clean(str(o.name)), kind: clean(str(o.kind)),
    })).filter((o) => o.id && o.name && (!restrict || o.kind === "reject_once" || o.kind === "reject_always"));
    if (!live || !busy || cancelling || !tool.id || !options.length) {
      reply(id);
    } else {
      if (!messageId) flush();
      permissions.set(id, { tool, options });
      if (permissions.size === 1) void ask();
    }
    return true;
  }

  function cancel() {
    if (!busy || cancelling) return;
    cancelling = true;
    // An agent that does not answer any more is ended; the next message opens the conversation again.
    giveUp = setTimeout(() => {
      screen.line(ko ? "응답이 없어 에이전트를 종료합니다." : "No answer. Ending the agent.", 33);
      void rpc.stop();
    }, launch.cancelMs ?? 15_000);
    giveUp.unref?.();
    rpc.send({ method: "session/cancel", params: { sessionId } });
    cancelPermissions();
  }

  const { write, text: inLine } = lineEditor((text) => {
    const ids = typed;
    typed = [];
    if (!text.trim()) return;
    // Stopped before it had begun: it still has to hear what it is about.
    const all = [...(held && ready ? queue.splice(0) : []), { text, ids }];
    queue.push({ text: all.map((x) => x.text).join("\n\n---\n\n"), ids: all.flatMap((x) => x.ids) });
    held = false;
    void pump();
  }, (escape) => {
    if (!escape) typed = [];
    const current = permissions.entries().next().value;
    if (escape && current) answer(current[0], current[1].options.find((o) => o.kind === "reject_once")?.id);
    else if (!ready) held = true;
    else cancel();
  }, (keys) => {
    if (entering) return false;
    const current = permissions.entries().next().value;
    if (!current) return false;
    if (!/^\d+[\r\n]?$/.test(keys) && !(digits && /^[\r\n]$/.test(keys))) {
      digits = "";
      return false;
    }
    // Do not approve option 1 on the way to typing 10.
    const options = current[1].options;
    if (options.length > 9 && !/[\r\n]$/.test(keys)) {
      digits += keys;
      return true;
    }
    const option = options[Number(digits + keys) - 1];
    digits = "";
    if (option) answer(current[0], option.id);
    return true;
  }, screen.echo);

  async function pump() {
    if (!ready || held || busy || disposed || ended || !queue.length) return;
    if (launch.wanted && !launch.wanted()) return void (held = true);
    const { text } = queue.shift()!;
    busy = true;
    cancelling = false;
    screen.line(`› ${text}`, 32);
    const result = rpc.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
    events.onState("working");
    try {
      const { stopReason } = await result;
      if (disposed || ended) return;
      flush();
      if (stopReason === "refusal" || stopReason === "max_tokens" || stopReason === "max_turn_requests") {
        screen.line(`${ko ? "응답 중단" : "Stopped"} (${stopReason})`, 33);
      }
    } catch (error) {
      if (disposed || ended) return;
      flush();
      if (!cancelling || rec(error).code !== -32800) report(error);
    }
    clearTimeout(giveUp);
    cancelPermissions();
    for (const id of tools.keys()) past.add(id);
    tools.clear();
    busy = false;
    events.onState("idle");
    void pump();
  }

  async function start() {
    const caps = await rpc.initialize(30_000);
    if (disposed || ended) return;
    if (launch.mcp && !caps.httpMcp) {
      throw new Error(ko ? "Drift의 업무 도구를 쓸 수 없는 에이전트입니다 (HTTP MCP)." : "This agent cannot use Drift task tools (HTTP MCP).");
    }
    const existing = launch.sessionId;
    const method = existing && caps.resume ? "session/resume" : existing && caps.load ? "session/load" : "session/new";
    if (existing && method === "session/new") {
      screen.line(ko ? "이어 열기를 지원하지 않아 새 세션을 엽니다." : "Cannot resume. Opening a new session.", 33);
      // It knows nothing of the task: "go on" would tell it nothing.
      if (launch.freshPrompt && queue[0]?.text === launch.prompt) queue[0].text = launch.freshPrompt;
    }
    const session = await rpc.request(method, {
      cwd: launch.sessionCwd,
      mcpServers: launch.mcp ? [{ type: "http", name: launch.mcp.name, url: launch.mcp.url, headers: [] }] : [],
      ...(method === "session/new" ? {} : { sessionId: existing }),
    });
    if (disposed || ended) return;
    sessionId = method === "session/new" ? str(session.sessionId) : existing!;
    if (!sessionId) throw new Error(ko ? "세션 ID가 없습니다." : "Missing ACP session ID");
    screen.line(`${launch.label} · ${launch.sessionCwd}`, 36);
    // With something to say to it, it is told all (freshPrompt).
    events.onSession(sessionId, Boolean(existing) && method === "session/new" && !queue.length);
    if (launch.model && !await setModel(rpc, sessionId, session, launch.model)) {
      if (launch.strictModel) throw new Error(ko ? "선택한 계정의 모델을 확인할 수 없습니다." : "Could not verify the selected account’s model.");
      screen.line(ko ? `모델을 찾을 수 없어 현재 모델을 유지합니다 (${launch.model}).` : `Model unavailable, keeping current model (${launch.model}).`, 33);
    }
    if (disposed || ended) return;
    ready = true;
    if (queue.length && !held) void pump();
    if (!busy) events.onState("idle");
  }

  function closed(info: Exit, error: Error) {
    clearTimeout(giveUp);
    if (disposed) return;
    if (!ended) {
      ended = true;
      permissions.clear();
      flush();
      if (cancelling && busy) events.onState("idle");
      else if (!ready || busy || info.exitCode !== 0) {
        report(new Error(`${ko ? "에이전트가 종료되었습니다" : "Agent exited"} (${error.message})`));
        events.onState("idle");
      }
    }
    screen.end();
    for (const cb of exits) cb(info);
    exits.clear();
  }

  void start().catch((error) => {
    if (disposed || ended) return;
    ended = true;
    report(error);
    events.onState("idle");
    void rpc.stop();
  });

  return {
    id: newId(), pid: rpc.pid, target: { kind: "local", cwd: launch.sessionCwd },
    onData: screen.onData,
    onExit(cb) {
      exits.add(cb);
      return () => exits.delete(cb);
    },
    unsent: () => (disposed || ended ? [] : [...queue.flatMap((x) => x.ids), ...typed]),
    name(ids) { typed.push(...ids); },
    typing: () => !disposed && !ended && typed.length > 0,
    draft: () => !disposed && !ended && !typed.length && inLine().trim() !== "",
    enter() {
      if (disposed || ended || !typed.length) return;
      entering = true;
      write("\r");
      entering = false;
    },
    write(data) { if (!disposed && !ended) write(data); },
    resize: screen.resize,
    async getCwd() { return launch.sessionCwd; },
    async exec() { throw new Error(ko ? "ACP는 exec를 지원하지 않습니다." : "ACP does not support exec"); },
    dispose() {
      if (!disposed) {
        disposed = true;
        if (!ended) cancel();
        screen.end();
        exits.clear();
      }
      return rpc.stop();
    },
  };
}
