import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readdirSync, readSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ownCliPath } from "./cli-paths";
import { cursorInstall } from "./cursor-cli";

/**
 * Codex CLI and Gemini CLI cards. They run as `kind: "claude"` board cards with
 * an `agent` field, so status badges, notifications, the verify gate and restore
 * work the same way. Only the command line and the hook wiring differ.
 *
 * Both CLIs run command hooks (JSON on stdin). Every card uses the SAME hook
 * command — a relay script that reads DRIFT_HOOK_PORT / DRIFT_CARD_ID from the
 * environment the card's PTY sets. Outside a Drift card it does nothing.
 * Keeping the command identical matters for Codex: it asks the user to trust a
 * hook once, by its content.
 */

export type AgentKind = "codex" | "gemini" | "cursor";

export const AGENT_KINDS: readonly AgentKind[] = ["codex", "gemini", "cursor"];

export function isAgentKind(v: unknown): v is AgentKind {
  return AGENT_KINDS.some((k) => k === v);
}

/** Shown in the card header / toasts. */
export const AGENT_LABEL: Record<AgentKind, string> = {
  codex: "Codex",
  gemini: "Gemini",
  cursor: "Cursor",
};

export const AGENT_INSTALL_HINT: Record<AgentKind, string> = {
  codex: "npm install -g @openai/codex",
  gemini: "npm install -g @google/gemini-cli",
  cursor: "https://cursor.com/cli",
};

/** The command to look for. `cursor` alone is the editor, not the agent. */
const AGENT_BIN: Record<AgentKind, string> = { codex: "codex", gemini: "gemini", cursor: "cursor-agent" };

/** Hook events each CLI reports to Drift (all map through mapHookToStatus). */
export const CODEX_HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "Stop",
] as const;

export const GEMINI_HOOK_EVENTS = [
  "SessionStart",
  "BeforeAgent",
  "BeforeTool",
  "Notification",
  "AfterAgent",
  "SessionEnd",
] as const;

/** Names from Cursor's hooks.json (version 1). */
export const CURSOR_HOOK_EVENTS = ["sessionStart", "beforeSubmitPrompt", "preToolUse", "postToolUse", "stop", "sessionEnd"] as const;

/** Marker that identifies Drift's own entries in ~/.gemini/settings.json. */
export const DRIFT_HOOK_MARKER = "drift-agent-hook";

/**
 * Relay run by the CLI for every hook: forwards stdin to Drift's local hook
 * server. Prints "{}" first (Gemini reads hook stdout as JSON) and always exits
 * 0 so a closed Drift never blocks the agent.
 */
export const AGENT_HOOK_RELAY_SOURCE = `/* ${DRIFT_HOOK_MARKER}: forwards Codex/Gemini hook payloads to Drift. */
const http = require("node:http");
process.stdout.write("{}\\n");
const port = process.env.DRIFT_HOOK_PORT;
const card = process.env.DRIFT_CARD_ID;
if (!port || !card) process.exit(0);
let body = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { body += c; });
process.stdin.on("end", () => {
  if (!body.trim()) process.exit(0);
  const req = http.request({
    host: "127.0.0.1", port, method: "POST",
    path: "/hook/" + encodeURIComponent(card) + (process.env.DRIFT_RUN_ID ? "?run=" + encodeURIComponent(process.env.DRIFT_RUN_ID) : ""),
    headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
    timeout: 1500,
  }, (res) => { res.resume(); res.on("end", () => process.exit(0)); });
  req.on("error", () => process.exit(0));
  req.on("timeout", () => { req.destroy(); process.exit(0); });
  req.end(body);
});
setTimeout(() => process.exit(0), 3000).unref();
`;

/**
 * Codex's PermissionRequest hook: hands the request to Drift and waits. Only an answer of the user is
 * passed on. Without one (Drift closed, no task, an error) it says nothing, and Codex asks in its
 * own terminal as always. A file and a command of its own: Codex asks the user to trust exactly this.
 */
export const CODEX_APPROVAL_SOURCE = `/* ${DRIFT_HOOK_MARKER}: asks Drift for Codex approvals. */
const http = require("node:http");
const port = process.env.DRIFT_HOOK_PORT;
const card = process.env.DRIFT_CARD_ID;
if (!port || !card) process.exit(0);
let body = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { body += c; });
process.stdin.on("end", () => {
  const req = http.request({
    host: "127.0.0.1", port, method: "POST",
    path: "/hook/" + encodeURIComponent(card) + (process.env.DRIFT_RUN_ID ? "?run=" + encodeURIComponent(process.env.DRIFT_RUN_ID) : ""),
    headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
  }, (res) => {
    let text = "";
    res.setEncoding("utf8");
    res.on("data", (c) => { text += c; });
    res.on("end", () => {
      let d;
      try { d = JSON.parse(text).hookSpecificOutput.decision; } catch {}
      if (res.statusCode !== 200 || !d || (d.behavior !== "allow" && d.behavior !== "deny")) process.exit(0);
      const decision = d.behavior === "allow" ? { behavior: "allow" } : { behavior: "deny", message: String(d.message || "The user said no.") };
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }), () => process.exit(0));
    });
  });
  req.on("error", () => process.exit(0));
  req.end(body);
});
`;

/** The value for "codex -c". The same in every session, so that it is trusted once; a day to answer. */
export const codexApprovalHook = (command: string): string =>
  `hooks.PermissionRequest=[{hooks=[{type="command",command=${tomlString(command)},timeout=86400}]}]`;

function hasSpaceOutsideQuotes(s: string): boolean {
  let inside = false;
  for (const ch of s) {
    if (ch === '"') inside = !inside;
    else if (!inside && /\s/.test(ch)) return true;
  }
  return false;
}

/**
 * Quote one argument for the shell that runs the card's command line: a POSIX
 * login shell, or Windows PowerShell 5.1 (Windows cards always run there, see
 * claude-host.ts). PowerShell 5.1 does not escape inner quotes when it calls a
 * native program, so `"` and a trailing backslash are escaped here.
 */
export function quoteForShell(p: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return `'${p.replace(/'/g, `'\\''`)}'`;
  let arg = p.replace(/(\\*)"/g, '$1$1\\"');
  if (/\s/.test(arg)) {
    // PowerShell adds the outer quotes only when it sees a space outside inner
    // quotes (`k="a b"` has none). A trailing space forces it; the prompts and
    // TOML values that contain quotes don't care.
    if (!hasSpaceOutsideQuotes(arg)) arg += " ";
    arg = arg.replace(/(\\+)$/, "$1$1");
  }
  // PowerShell ends the string at a typographic quote too (‘ ’ ‚ ‛): left alone, the
  // rest of a prompt would run as commands.
  return `'${arg.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;
}

/** Cursor ships its own node next to its script, with modules built for that version. */
function bundledNode(script: string): string | null {
  const own = path.join(path.dirname(script), "node.exe");
  return existsSync(own) ? own : null;
}

/**
 * Start of a command line that runs `cliPath`. PowerShell needs the call
 * operator — a quoted path alone is just a string there. npm installs resolve
 * to a script (see `resolveWindowsCli`), which runs through node.
 */
export function shellCall(cliPath: string, platform: NodeJS.Platform = process.platform): string {
  const q = (s: string) => quoteForShell(s, platform);
  if (platform !== "win32") return q(cliPath);
  // PowerShell 7 escapes quotes itself unless told not to; 5.1 ignores this.
  const legacy = "$PSNativeCommandArgumentPassing='Legacy'; ";
  if (!/\.[cm]?js$/i.test(cliPath)) return `${legacy}& ${q(cliPath)}`;
  const own = bundledNode(cliPath);
  return `${legacy}& ${own ? q(own) : "node"} ${q(cliPath)}`;
}

/** Program + arguments to `spawn` a detected CLI (an npm script runs through node). */
export function cliSpawnArgs(cliPath: string, args: string[]): [string, string[]] {
  return process.platform === "win32" && /\.[cm]?js$/i.test(cliPath)
    ? [bundledNode(cliPath) ?? "node", [cliPath, ...args]]
    : [cliPath, args];
}

/**
 * Pick a runnable file from `where <cli>` output. npm puts an extensionless
 * shell script and a .cmd next to each other; neither can be started from
 * PowerShell with safe quoting, so follow the .cmd to the real .exe / .js.
 */
export function resolveWindowsCli(
  candidates: string[],
  read: (p: string) => string = (p) => readFileSync(p, "utf8"),
  exists: (p: string) => boolean = existsSync
): string | null {
  const exe = candidates.find((c) => /\.exe$/i.test(c) && exists(c));
  if (exe) return exe;
  for (const shim of candidates.filter((c) => /\.cmd$/i.test(c))) {
    try {
      const target = read(shim).match(/%(?:~dp0|dp0%)\\([^"%]*node_modules[^"%]*\.(?:[cm]?js|exe))"/i)?.[1];
      const full = target ? path.win32.join(path.win32.dirname(shim), target) : "";
      if (full && exists(full)) return full;
    } catch {
      /* unreadable shim: try the next one */
    }
  }
  return null;
}

/**
 * Windows wrapper around a relay script. Hook runners there use cmd, PowerShell
 * or Git Bash depending on the CLI, so `VAR=1 program` has no common spelling.
 * Paths come from the environment and %~dp0: cmd reads this file in the OEM
 * code page, where a non-ASCII install path would break.
 */
export function windowsRelayWrapper(scriptName: string): string {
  return ["@echo off", "if not defined DRIFT_EXEC exit /b 0", "set ELECTRON_RUN_AS_NODE=1", `"%DRIFT_EXEC%" "%~dp0${scriptName}"`, ""].join("\r\n");
}

/**
 * The single hook command shared by every card. No per-card values in it, so
 * its content (and Codex's trust hash) stays the same across cards and launches.
 */
export function agentHookCommand(
  execPath: string,
  relayPath: string,
  platform: NodeJS.Platform = process.platform
): string {
  // Windows: relayPath is the .cmd wrapper (windowsRelayWrapper).
  if (platform === "win32") return `cmd.exe /d /c "${relayPath}"`;
  return `ELECTRON_RUN_AS_NODE=1 ${quoteForShell(execPath, platform)} ${quoteForShell(relayPath, platform)}`;
}

/** TOML basic string (for `codex -c key=value`). */
export function tomlString(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isAgentSessionId(id: unknown): id is string {
  return typeof id === "string" && UUID_RE.test(id);
}

/** Session id a hook payload carries: `session_id`, in Cursor `conversation_id`. */
export function hookSessionId(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { session_id, conversation_id } = raw as Record<string, unknown>;
  return [session_id, conversation_id].find(isAgentSessionId);
}

/**
 * Session id worth saving for resume: only from a hook of a turn that started
 * (prompt / tool). SessionStart and SessionEnd carry an id even when the user
 * never sent a message, and Gemini can't resume such a session.
 */
export function resumableSessionId(
  status: "idle" | "running" | "waiting" | "done" | "error",
  raw: unknown
): string | undefined {
  return status === "running" ? hookSessionId(raw) : undefined;
}

export type AgentCommandInput = {
  agent: AgentKind;
  cliPath: string;
  hookCommand: string;
  /** Codex: its approvals go through Drift (codexApprovalHook). */
  approvalHook?: string;
  /** Resume this session when set (only ids the CLI already saved). */
  resumeId?: string;
  /** Same profile directory the launched Codex will use. */
  codexHome?: string;
  initialPrompt?: string;
  addDirs?: string[];
  /** Extra CLI arguments (unquoted), e.g. the model or a task's MCP server. */
  extraArgs?: string[];
  /** Keep line breaks in the prompt (task briefs). */
  multiline?: boolean;
  platform?: NodeJS.Platform;
};

/** Shell command line that starts the agent CLI in the card's PTY. */
export function buildAgentCommand(input: AgentCommandInput): string {
  const platform = input.platform ?? process.platform;
  const q = (v: string) => quoteForShell(v, platform);
  const cli = shellCall(input.cliPath, platform);
  const prompt = (
    input.multiline ? input.initialPrompt : input.initialPrompt?.replace(/[\r\n]+/g, " ")
  )?.trim();
  const extra = (input.extraArgs || []).map((a) => ` ${q(a)}`).join("");
  const dirs = (input.addDirs || []).filter(Boolean);
  if (input.agent === "codex") {
    const hookValue = `[{hooks=[{type="command",command=${tomlString(input.hookCommand)}}]}]`;
    const status = !input.hookCommand ? "" : CODEX_HOOK_EVENTS.map(
      (e) => ` -c ${q(`hooks.${e}=${hookValue}`)}`
    ).join("");
    const hooks = status + (input.approvalHook ? ` -c ${q(input.approvalHook)}` : "");
    // `codex resume` refuses --add-dir and exits; the session keeps what it was started with.
    const addDirs = input.resumeId ? "" : dirs.map((d) => ` --add-dir ${q(d)}`).join("");
    // Choose once, before sending anything. Never replay a prompt on a PTY error.
    const fork = input.resumeId && codexWriterBusy(input.resumeId, input.codexHome);
    const head = input.resumeId
      ? `${cli} ${fork ? "fork" : "resume"} ${q(input.resumeId)}`
      : cli;
    const promptArg = prompt ? ` ${q(prompt)}` : "";
    return `${head}${hooks}${extra}${addDirs}${promptArg}`;
  }
  if (input.agent === "cursor") {
    // Hooks and Drift's tools come from a plugin folder of this session (see cursorPluginFiles).
    const resume = input.resumeId ? ` --resume ${q(input.resumeId)}` : "";
    const more = dirs.map((d) => ` --add-dir ${q(d)}`).join("");
    return `${cli}${resume}${extra}${more}${prompt ? ` ${prompt.startsWith("-") ? "-- " : ""}${q(prompt)}` : ""}`;
  }
  // Gemini: hooks live in ~/.gemini/settings.json (see mergeGeminiHooks).
  const resume = input.resumeId ? ` --resume ${q(input.resumeId)}` : "";
  const include = dirs.length
    ? dirs.map((d) => ` --include-directories ${q(d)}`).join("")
    : "";
  // -i runs the prompt and stays interactive (a bare positional also works,
  // but -i keeps the intent explicit).
  const promptArg = prompt ? ` -i ${q(prompt)}` : "";
  return `${cli}${resume}${extra}${include}${promptArg}`;
}

/**
 * A Cursor plugin for one session: Drift's hooks and tools, without a change to the user's own
 * ~/.cursor files (which the Cursor editor reads too).
 */
export function cursorPluginFiles(hookCommand: string, mcp?: { name: string; url: string }, policyCommand = hookCommand): Record<string, string> {
  const hooks = Object.fromEntries(CURSOR_HOOK_EVENTS.map((e) => [e, [{ command: e === "preToolUse" ? policyCommand : hookCommand }]]));
  return {
    ".cursor-plugin/plugin.json": JSON.stringify({ name: "drift", version: "1.0.0", description: "Drift task tools and session state" }, null, 2),
    "hooks/hooks.json": JSON.stringify({ version: 1, hooks }, null, 2),
    ...(mcp ? { "mcp.json": JSON.stringify({ mcpServers: { [mcp.name]: { url: mcp.url } } }, null, 2) } : {}),
  };
}

type HookEntry = { type?: string; command?: string; name?: string; timeout?: number };
type HookGroup = { matcher?: string; hooks?: HookEntry[] };

function isDriftGroup(g: unknown): boolean {
  if (!g || typeof g !== "object") return false;
  const hooks = (g as HookGroup).hooks;
  return (
    Array.isArray(hooks) &&
    hooks.some(
      (h) =>
        (h && typeof h === "object" && h.name === DRIFT_HOOK_MARKER) ||
        (typeof h?.command === "string" && h.command.includes(DRIFT_HOOK_MARKER))
    )
  );
}

/**
 * ~/.gemini/settings.json with Drift's hook added to each event. Other hooks
 * and settings are kept as they are; an older Drift entry is replaced.
 * Returns null when nothing changes (so the file is not rewritten).
 */
export function mergeGeminiHooks(
  settings: Record<string, unknown>,
  hookCommand: string
): Record<string, unknown> | null {
  const next: Record<string, unknown> = { ...settings };
  const hooks: Record<string, unknown> =
    settings.hooks && typeof settings.hooks === "object" && !Array.isArray(settings.hooks)
      ? { ...(settings.hooks as Record<string, unknown>) }
      : {};
  const entry: HookEntry = {
    type: "command",
    name: DRIFT_HOOK_MARKER,
    command: hookCommand,
    timeout: 5000,
  };
  let changed = false;
  for (const event of GEMINI_HOOK_EVENTS) {
    const groups = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
    const others = groups.filter((g) => !isDriftGroup(g));
    const mine = groups.find(isDriftGroup) as HookGroup | undefined;
    const same =
      mine?.hooks?.length === 1 &&
      mine.hooks[0]?.command === hookCommand &&
      mine.hooks[0]?.name === DRIFT_HOOK_MARKER &&
      mine.matcher === "*" &&
      groups.filter(isDriftGroup).length === 1;
    if (same) continue;
    changed = true;
    hooks[event] = [...others, { matcher: "*", hooks: [entry] }];
  }
  if (!changed) return null;
  next.hooks = hooks;
  return next;
}

/** Codex Desktop can hold a thread open even after its Drift terminal closed.
 * Windows enforces the byte-range lock even on an empty file. Probe without
 * creating, acquiring or removing a lock. On Unix reads ignore advisory locks,
 * so conservatively branch when Codex has left a writer marker. */
function codexWriterBusy(id: string, home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex")): boolean {
  if (!isAgentSessionId(id)) return false;
  const file = path.join(home, "thread-writer-locks", id.toLowerCase() + ".lock");
  if (process.platform !== "win32") return existsSync(file);
  try {
    const fd = openSync(file, "r");
    try {
      readSync(fd, Buffer.alloc(1), 0, 1, 0);
      return false;
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EBUSY";
  }
}

/** True when Codex already wrote a rollout for this session id. */
export function hasCodexSession(
  sessionId: string,
  home = os.homedir(),
  codexHome = process.env.CODEX_HOME || path.join(home, ".codex")
): boolean {
  if (!isAgentSessionId(sessionId)) return false;
  const root = path.join(codexHome, "sessions");
  try {
    if (!existsSync(root)) return false;
    const entries = readdirSync(root, { recursive: true }) as string[];
    return entries.some((p) => p.endsWith(`${sessionId}.jsonl`));
  } catch {
    return false;
  }
}

/** Candidate install paths Dock-launched Electron may not have on PATH. */
function knownAgentPaths(bin: string, home = os.homedir()): string[] {
  if (process.platform === "win32") return bin === "cursor-agent" ? cursorScripts(path.join(process.env.LOCALAPPDATA ?? "", "cursor-agent", "versions")) : [];
  const out = [
    path.join(home, ".local", "bin", bin),
    "/opt/homebrew/bin/" + bin,
    "/usr/local/bin/" + bin,
  ];
  const nvmDir = process.env.NVM_DIR || path.join(home, ".nvm");
  out.push(path.join(nvmDir, "current", "bin", bin));
  try {
    const versionsRoot = path.join(nvmDir, "versions", "node");
    if (existsSync(versionsRoot)) {
      const versions = readdirSync(versionsRoot).sort((a, b) =>
        b.localeCompare(a, undefined, { numeric: true })
      );
      for (const ver of versions.slice(0, 3)) out.push(path.join(versionsRoot, ver, "bin", bin));
    }
  } catch {
    /* ignore */
  }
  return out;
}

/** Its starters are scripts PowerShell cannot be given safe arguments through: newest version first. */
export function cursorScripts(versions: string, denied?: () => void): string[] {
  try {
    return readdirSync(versions)
      .filter((d) => /^\d+\.\d+\.\d+(?:[-+.][\w.-]+)?$/.test(d))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((d) => path.join(versions, d, "index.js"));
  } catch (error) {
    if (["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) denied?.();
    return [];
  }
}

export type AgentCliDetect =
  | { ok: true; path: string }
  | { ok: false; error: string; install: string };

const found = new Map<string, string>();
/** Looking costs a process; what is missing is not looked for again at every question. */
const missed = new Map<string, number>();
const MISS_MS = 10_000;
/** The user installed something. */
export const lookAgain = (): void => missed.clear();

/**
 * Path of a program: well-known installs first, then `which` with the login-shell
 * env. A hit is cached; a miss is looked for again next time (the user may
 * install it while Drift is open).
 */
export function findProgram(bin: string, env: NodeJS.ProcessEnv): string | null {
  if (/[\\/]/.test(bin)) {
    const file = bin.replace(/^~(?=[\\/])/, os.homedir());
    return path.isAbsolute(file) && existsSync(file) ? file : null;
  }
  // A leading dash would be an option of `which`.
  if (!/^[\w@.][\w@.+-]*$/.test(bin)) return null;
  const hit = found.get(bin);
  if (hit && existsSync(hit)) return hit;
  if (Date.now() - (missed.get(bin) ?? 0) < MISS_MS) return null;
  let file = knownAgentPaths(bin).find((p) => existsSync(p)) ?? "";
  if (!file) {
    try {
      const which = process.platform === "win32" ? "where" : "which";
      const lines = execFileSync(which, [bin], { encoding: "utf8", timeout: 5000, env, stdio: ["ignore", "pipe", "ignore"] })
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      file = (process.platform === "win32" ? resolveWindowsCli(lines) : lines[0]) ?? "";
    } catch {
      /* not found */
    }
  }
  if (!file || !existsSync(file)) {
    missed.set(bin, Date.now());
    return null;
  }
  found.set(bin, file);
  return file;
}

export function detectAgentCli(agent: AgentKind, env: NodeJS.ProcessEnv): AgentCliDetect {
  const own = ownCliPath(agent);
  if (agent === "cursor") {
    const found = cursorInstall(env, own, cursorScripts);
    if (found.cli) return { ok: true, path: found.cli };
    return { ok: false, error: found.error ?? "후속 Grok CLI가 감지됐습니다. 별도 ACP 프로필에서 grok agent stdio를 지정하세요.", install: AGENT_INSTALL_HINT.cursor };
  }
  const bin = AGENT_BIN[agent];
  const file = own || findProgram(bin, env);
  if (file) return { ok: true, path: file };
  return {
    ok: false,
    error: `${AGENT_LABEL[agent]} CLI (\`${bin}\`) was not found. Install with: ${AGENT_INSTALL_HINT[agent]}`,
    install: AGENT_INSTALL_HINT[agent],
  };
}
