/**
 * Helpers for the optional `agent-desktop` CLI (vercel-labs/agent-desktop):
 * locating the binary, building command lines, parsing its single-line JSON
 * envelope, and the pure safety checks shared by the `desktop_*` MCP tools.
 *
 * Drift ships a pinned prebuilt CLI (scripts/fetch-agent-desktop.mjs →
 * resources/agent-desktop/<platform>-<arch>/). It is looked up in this order:
 *   1. DRIFT_AGENT_DESKTOP_BIN environment variable
 *   2. the bundled copy (bundledDirs)
 *   3. a local node_modules/.bin (cwd, app dir, extra dirs) and their parents
 *   4. well-known global install locations (Homebrew, ~/.local/bin, npm -g, nvm, …)
 *   5. PATH as seen by a login shell (which/where)
 * macOS additionally needs Accessibility permission (`agent-desktop permissions --guide`).
 */
import { execFileSync, spawn } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { localShellEnv } from "@drift/host-local";

export type AdError = {
  code?: string;
  message?: string;
  suggestion?: string;
  details?: unknown;
  recovery?: unknown;
  disposition?: unknown;
};

export type AdEnvelope = {
  version?: string;
  ok?: boolean;
  command?: string;
  data?: unknown;
  error?: AdError;
};

export type AgentDesktopLocation =
  | { ok: true; path: string; source: "env" | "bundled" | "local" | "global" | "path" }
  | { ok: false; searched: string[] };

export type ResolveAgentDesktopOptions = {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  cwd?: string;
  home?: string;
  /** Extra directories to anchor local node_modules lookups (app dir, resources). */
  extraDirs?: string[];
  /** Directories holding the bundled CLI (agent-desktop[.exe] directly inside). */
  bundledDirs?: string[];
  /** Skip the login-shell `which` fallback (tests). */
  usePathLookup?: boolean;
};

export function agentDesktopBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "agent-desktop.cmd" : "agent-desktop";
}

function isExecutableFile(file: string, platform: NodeJS.Platform): boolean {
  try {
    if (!existsSync(file)) return false;
    if (platform !== "win32") accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Walk up from a directory looking for node_modules/.bin/agent-desktop. */
function localCandidates(startDir: string, binName: string, platform: NodeJS.Platform): string[] {
  const out: string[] = [];
  let dir = path.resolve(startDir);
  for (let i = 0; i < 6; i++) {
    const bin = path.join(dir, "node_modules", ".bin", binName);
    out.push(bin);
    if (platform === "win32") out.push(path.join(dir, "node_modules", ".bin", "agent-desktop"));
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return out;
}

function nvmVersionBins(home: string, binName: string): string[] {
  const out: string[] = [];
  const roots = [
    path.join(home, ".nvm", "versions", "node"),
    path.join(home, ".local", "share", "fnm", "node-versions"),
  ];
  for (const root of roots) {
    try {
      const versions = readdirSync(root).sort((a, b) =>
        b.localeCompare(a, undefined, { numeric: true })
      );
      for (const ver of versions.slice(0, 5)) {
        out.push(path.join(root, ver, "bin", binName));
        out.push(path.join(root, ver, "installation", "bin", binName));
      }
    } catch {
      /* not installed */
    }
  }
  return out;
}

/** Well-known global install paths that a Dock-launched Electron app misses on PATH. */
function globalCandidates(home: string, binName: string, platform: NodeJS.Platform): string[] {
  if (platform === "win32") {
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return [
      path.join(appData, "npm", binName),
      path.join(appData, "npm", "agent-desktop"),
      path.join(localAppData, "pnpm", binName),
      path.join(localAppData, "pnpm", "agent-desktop.cmd"),
      path.join(home, ".bun", "bin", "agent-desktop.exe"),
      path.join(home, ".local", "bin", binName),
    ];
  }
  return [
    "/opt/homebrew/bin/agent-desktop",
    "/usr/local/bin/agent-desktop",
    "/usr/bin/agent-desktop",
    path.join(home, ".local", "bin", "agent-desktop"),
    path.join(home, ".npm-global", "bin", "agent-desktop"),
    path.join(home, ".bun", "bin", "agent-desktop"),
    path.join(home, ".volta", "bin", "agent-desktop"),
    path.join(home, ".asdf", "shims", "agent-desktop"),
    path.join(home, ".local", "share", "pnpm", "agent-desktop"),
    ...nvmVersionBins(home, "agent-desktop"),
  ];
}

function whichOnPath(env: Record<string, string>, platform: NodeJS.Platform): string | null {
  try {
    const out = execFileSync(platform === "win32" ? "where" : "which", ["agent-desktop"], {
      encoding: "utf8",
      timeout: 5000,
      env,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return (
      out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean) || null
    );
  } catch {
    return null;
  }
}

export function resolveAgentDesktop(
  opts: ResolveAgentDesktopOptions = {}
): AgentDesktopLocation {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.home ?? env.HOME ?? env.USERPROFILE ?? os.homedir();
  const binName = agentDesktopBinaryName(platform);
  const searched: string[] = [];

  const override = (env.DRIFT_AGENT_DESKTOP_BIN || "").trim();
  if (override) {
    searched.push(override);
    if (isExecutableFile(override, platform)) {
      return { ok: true, path: override, source: "env" };
    }
  }

  const bundledName = platform === "win32" ? "agent-desktop.exe" : "agent-desktop";
  for (const dir of opts.bundledDirs ?? []) {
    const candidate = path.join(dir, bundledName);
    searched.push(candidate);
    if (isExecutableFile(candidate, platform)) {
      return { ok: true, path: candidate, source: "bundled" };
    }
  }

  const localRoots = [opts.cwd ?? process.cwd(), ...(opts.extraDirs ?? [])].filter(Boolean);
  for (const root of localRoots) {
    for (const candidate of localCandidates(root, binName, platform)) {
      if (searched.includes(candidate)) continue;
      searched.push(candidate);
      if (isExecutableFile(candidate, platform)) {
        return { ok: true, path: candidate, source: "local" };
      }
    }
  }

  for (const candidate of globalCandidates(home, binName, platform)) {
    if (searched.includes(candidate)) continue;
    searched.push(candidate);
    if (isExecutableFile(candidate, platform)) {
      return { ok: true, path: candidate, source: "global" };
    }
  }

  if (opts.usePathLookup !== false) {
    const shellEnv = { ...localShellEnv(), ...env } as Record<string, string>;
    const found = whichOnPath(shellEnv, platform);
    if (found) {
      searched.push(found);
      if (isExecutableFile(found, platform)) {
        return { ok: true, path: found, source: "path" };
      }
    }
  }

  return { ok: false, searched };
}

export const AGENT_DESKTOP_INSTALL_HINT =
  "The agent-desktop CLI that ships with Drift was not found (reinstall Drift), or install it yourself: `npm install -g agent-desktop`, then call desktop_status again. On macOS, run `agent-desktop permissions --guide` in Terminal to grant Accessibility permission.";

export function notInstalledMessage(searched: string[] = []): string {
  const lines = [
    "agent-desktop CLI is not installed (or not executable).",
    AGENT_DESKTOP_INSTALL_HINT,
  ];
  if (searched.length) {
    lines.push(`Looked for: DRIFT_AGENT_DESKTOP_BIN, the bundled copy, local node_modules/.bin, Homebrew/npm/bun global bins and PATH.`);
  }
  return lines.join("\n");
}

export type RunAgentDesktopResult =
  | { ok: true; envelope: AdEnvelope }
  | {
      ok: false;
      envelope?: AdEnvelope;
      message: string;
      stderr?: string;
      code?: number | null;
      timedOut?: boolean;
    };

function quoteWinArg(arg: string): string {
  if (!/[\s"&|<>^]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

/** Run one agent-desktop command and parse the JSON envelope it prints. */
export function runAgentDesktop(
  bin: string,
  argv: string[],
  opts: { timeoutMs?: number; stdin?: string; env?: NodeJS.ProcessEnv } = {}
): Promise<RunAgentDesktopResult> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const env = { ...localShellEnv(), ...(opts.env ?? process.env) };
  const isWindowsScript = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  const comspec = process.env.ComSpec || "cmd.exe";
  const command = isWindowsScript ? comspec : bin;
  const args = isWindowsScript
    ? ["/d", "/s", "/c", `"${[bin, ...argv].map(quoteWinArg).join(" ")}"`]
    : argv;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (r: RunAgentDesktopResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        // The cmd.exe line is quoted above; Node would escape those quotes again and break it.
        windowsVerbatimArguments: isWindowsScript,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      finish({ ok: false, message });
      return;
    }

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }, 1500).unref?.();
      finish({
        ok: false,
        message: `agent-desktop ${argv[0] ?? ""} timed out after ${timeoutMs} ms.`,
        stderr,
        timedOut: true,
      });
    }, timeoutMs);

    child.stdout!.on("data", (chunk: Buffer | string) => {
      if (stdout.length < 8 * 1024 * 1024) stdout += chunk.toString();
    });
    child.stderr!.on("data", (chunk: Buffer | string) => {
      if (stderr.length < 1024 * 1024) stderr += chunk.toString();
    });
    child.on("error", (err) => {
      finish({ ok: false, message: err.message, stderr });
    });
    child.on("close", (code) => {
      const lines = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      let envelope: AdEnvelope | undefined;
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]!;
        if (!line.startsWith("{")) continue;
        try {
          const parsed = JSON.parse(line) as AdEnvelope;
          if (parsed && typeof parsed === "object" && ("ok" in parsed || "error" in parsed || "data" in parsed)) {
            envelope = parsed;
            break;
          }
        } catch {
          /* keep looking */
        }
      }
      if (envelope && envelope.ok === true) {
        finish({ ok: true, envelope });
        return;
      }
      if (envelope) {
        finish({
          ok: false,
          envelope,
          message: formatAdError(envelope),
          stderr: stderr.trim() || undefined,
          code,
        });
        return;
      }
      const detail = [stderr.trim(), stdout.trim()].filter(Boolean).join("\n").slice(0, 2000);
      finish({
        ok: false,
        message: detail || `agent-desktop exited with code ${code ?? "?"} and printed no JSON result.`,
        stderr: stderr.trim() || undefined,
        code,
      });
    });

    if (opts.stdin !== undefined) {
      try {
        child.stdin!.end(opts.stdin, "utf8");
      } catch {
        /* ignore */
      }
    } else {
      try {
        child.stdin!.end();
      } catch {
        /* ignore */
      }
    }
  });
}

export function formatAdError(envelope: AdEnvelope | undefined, fallback?: string): string {
  const e = envelope?.error;
  if (!e) return fallback || "agent-desktop command failed.";
  const code = typeof e.code === "string" ? e.code : "ERROR";
  const parts = [`agent-desktop error ${code}: ${typeof e.message === "string" ? e.message : ""}`.trim()];
  if (typeof e.suggestion === "string" && e.suggestion.trim()) {
    parts.push(`Suggestion: ${e.suggestion.trim()}`);
  }
  if (code === "PERM_DENIED") {
    parts.push(
      "Accessibility permission is missing. On macOS run `agent-desktop permissions --guide` in Terminal (System Settings → Privacy & Security → Accessibility), allow the app that launches agent-desktop, then restart Drift."
    );
  }
  if (code === "STALE_REF" || code === "SNAPSHOT_NOT_FOUND" || code === "AMBIGUOUS_TARGET") {
    parts.push(
      "Call desktop_snapshot again (pass window_id from desktop_surfaces when the app has several windows) and use the new refs."
    );
  }
  if (code === "POLICY_DENIED") {
    parts.push(
      "Headless mode refused this action because it needs physical input or focus. Retry with headed:true only if the user asked for visible/foreground control."
    );
  }
  if (code === "APP_NOT_FOUND" || code === "WINDOW_NOT_FOUND") {
    parts.push("Check the running app/window name with desktop_surfaces first.");
  }
  return parts.join("\n");
}

/* ------------------------------------------------------------------ */
/* Snapshot refs and sensitive fields                                  */
/* ------------------------------------------------------------------ */

export function parseRef(ref: unknown): { snapshotId: string; key: string } | null {
  if (typeof ref !== "string") return null;
  const m = /^@([A-Za-z0-9_-]+):(e\d+)$/.exec(ref.trim());
  return m ? { snapshotId: m[1]!, key: m[2]! } : null;
}

/** Same rule as screen_type: text that looks like a password is never typed by Claude. */
export const SENSITIVE_TEXT_RE = /password|passcode|암호|비밀번호/i;

export function looksLikePassword(text: string): boolean {
  return SENSITIVE_TEXT_RE.test(text);
}

type TreeNode = {
  role?: unknown;
  name?: unknown;
  description?: unknown;
  ref_id?: unknown;
  states?: unknown;
  children?: unknown;
};

/**
 * Refs that must not receive typed text: fields the OS marks secure, and text
 * fields whose accessible name/description says password/passcode/암호/비밀번호.
 */
export function collectSensitiveRefs(tree: unknown): Set<string> {
  const out = new Set<string>();
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const n = node as TreeNode;
    const ref = typeof n.ref_id === "string" ? n.ref_id : "";
    const states = Array.isArray(n.states) ? n.states.map((s) => String(s).toLowerCase()) : [];
    const role = typeof n.role === "string" ? n.role.toLowerCase() : "";
    const label = [n.name, n.description]
      .filter((v): v is string => typeof v === "string")
      .join(" ");
    const isTextField = /textfield|textarea|searchfield|textbox|securetextfield/.test(role);
    if (
      ref &&
      (states.includes("secure") ||
        role.includes("secure") ||
        (isTextField && SENSITIVE_TEXT_RE.test(label)))
    ) {
      out.add(ref);
    }
    if (Array.isArray(n.children)) {
      for (const child of n.children) walk(child);
    }
  };
  walk(tree);
  return out;
}

/** Collect secure refs from a `find` result's match/matches array. */
export function collectSensitiveRefsFromMatches(data: unknown): Set<string> {
  const out = new Set<string>();
  if (!data || typeof data !== "object") return out;
  const d = data as { match?: unknown; matches?: unknown };
  const items = [
    ...(Array.isArray(d.matches) ? d.matches : []),
    ...(d.match ? [d.match] : []),
  ];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const n = item as TreeNode;
    const ref = typeof n.ref_id === "string" ? n.ref_id : "";
    if (!ref) continue;
    const states = Array.isArray(n.states) ? n.states.map((s) => String(s).toLowerCase()) : [];
    if (states.includes("secure")) out.add(ref);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Command builders                                                    */
/* ------------------------------------------------------------------ */

export const DESKTOP_ACTIONS = [
  "click",
  "double-click",
  "type",
  "set-value",
  "clear",
  "press",
  "select",
  "toggle",
  "check",
  "uncheck",
  "scroll",
  "scroll-to",
  "focus",
  "expand",
  "collapse",
] as const;

export type DesktopAction = (typeof DESKTOP_ACTIONS)[number];

export type BuiltAction =
  | { ok: true; argv: string[]; stdin?: string; app?: string; ref?: string }
  | { ok: false; error: string };

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function intInRange(v: unknown, min: number, max: number): number | null | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const n = Math.round(v);
  if (n < min || n > max) return null;
  return n;
}

const DIRS = new Set(["up", "down", "left", "right"]);

/**
 * Turn a `desktop_act` tool call into agent-desktop argv.
 * Only the allow-listed semantic ref actions (and scoped `press`) are built;
 * there is no launch/close-app/clipboard/mouse/--force path.
 */
export function buildActionArgs(raw: Record<string, unknown>): BuiltAction {
  const action = str(raw.action) as DesktopAction;
  if (!DESKTOP_ACTIONS.includes(action)) {
    return {
      ok: false,
      error: `action must be one of: ${DESKTOP_ACTIONS.join(", ")}.`,
    };
  }
  const headed = raw.headed === true;
  const timeoutRaw = intInRange(raw.timeout_ms, 0, 120_000);
  if (timeoutRaw === null) return { ok: false, error: "timeout_ms must be between 0 and 120000." };
  const timeoutArgs = timeoutRaw !== undefined ? ["--timeout-ms", String(timeoutRaw)] : [];
  const head = headed ? ["--headed"] : [];

  if (action === "press") {
    const combo = str(raw.combo ?? raw.keys ?? raw.key).replace(/\s+/g, "");
    if (!combo) return { ok: false, error: "press needs combo (e.g. \"return\", \"cmd+s\")." };
    if (!/^[A-Za-z0-9_+\-]+$/.test(combo)) {
      return { ok: false, error: "combo may only contain key names joined with + (e.g. cmd+shift+z)." };
    }
    const app = str(raw.app);
    if (!app) {
      return { ok: false, error: "press needs app so the target app's permission can be checked." };
    }
    const windowId = str(raw.window_id);
    const argv = [...head, "press", combo, "--app", app];
    if (windowId) argv.push("--window-id", windowId);
    argv.push(...timeoutArgs);
    return { ok: true, argv, app };
  }

  const ref = str(raw.ref);
  const parsed = parseRef(ref);
  if (!parsed) {
    return {
      ok: false,
      error: "ref must be a qualified ref from desktop_snapshot/desktop_find, looking like @snapshot_id:e12.",
    };
  }
  const base = [...head, action, ref];

  if (action === "type") {
    const text = typeof raw.text === "string" ? raw.text : "";
    if (!text) return { ok: false, error: "type needs text." };
    if (Buffer.byteLength(text, "utf8") > 10_000) {
      return { ok: false, error: "type text is limited to 10,000 bytes (UTF-8)." };
    }
    if (looksLikePassword(text)) {
      return {
        ok: false,
        error: "Refusing to type what looks like a password. Ask the user to type it themselves.",
      };
    }
    return { ok: true, argv: [...base, "--stdin", ...timeoutArgs], stdin: text, ref };
  }
  if (action === "set-value") {
    const value = typeof raw.value === "string" ? raw.value : typeof raw.text === "string" ? raw.text : null;
    if (value === null) return { ok: false, error: "set-value needs value." };
    if (Buffer.byteLength(value, "utf8") > 128 * 1024) {
      return { ok: false, error: "set-value is limited to 128 KiB (UTF-8)." };
    }
    if (looksLikePassword(value)) {
      return {
        ok: false,
        error: "Refusing to write what looks like a password. Ask the user to type it themselves.",
      };
    }
    return { ok: true, argv: [...base, "--stdin", ...timeoutArgs], stdin: value, ref };
  }
  if (action === "select") {
    const value = str(raw.value ?? raw.option ?? raw.text);
    if (!value) return { ok: false, error: "select needs value (the option's display text)." };
    return { ok: true, argv: [...base, value, ...timeoutArgs], ref };
  }
  if (action === "scroll") {
    const direction = str(raw.direction).toLowerCase() || "down";
    if (!DIRS.has(direction)) {
      return { ok: false, error: "direction must be up, down, left or right." };
    }
    const amountRaw = intInRange(raw.amount, 1, 200);
    if (amountRaw === null) return { ok: false, error: "amount must be between 1 and 200." };
    const amount = amountRaw ?? 3;
    return {
      ok: true,
      argv: [...base, "--direction", direction, "--amount", String(amount), ...timeoutArgs],
      ref,
    };
  }
  if (
    action === "click" ||
    action === "double-click" ||
    action === "clear" ||
    action === "toggle" ||
    action === "check" ||
    action === "uncheck" ||
    action === "scroll-to" ||
    action === "focus" ||
    action === "expand" ||
    action === "collapse"
  ) {
    return { ok: true, argv: [...base, ...timeoutArgs], ref };
  }
  return { ok: false, error: `Unsupported action: ${action}` };
}

/** Build argv for `desktop_snapshot`. */
export function buildSnapshotArgs(raw: Record<string, unknown>): BuiltAction {
  const app = str(raw.app);
  if (!app) return { ok: false, error: "app is required (e.g. \"Notes\", \"Finder\"). See desktop_surfaces." };
  const argv = ["snapshot", "--app", app];
  const windowId = str(raw.window_id);
  if (windowId) argv.push("--window-id", windowId);
  if (raw.interactive_only !== false) argv.push("-i");
  if (raw.compact !== false) argv.push("--compact");
  if (raw.skeleton === true) argv.push("--skeleton");
  if (raw.include_bounds === true) argv.push("--include-bounds");
  const root = str(raw.root);
  if (root) argv.push("--root", root);
  const surface = str(raw.surface);
  if (surface) argv.push("--surface", surface);
  const since = str(raw.since);
  if (since) argv.push("--since", since);
  const depth = intInRange(raw.max_depth, 1, 128);
  if (depth === null) return { ok: false, error: "max_depth must be between 1 and 128." };
  if (depth !== undefined) argv.push("--max-depth", String(depth));
  const timeout = intInRange(raw.timeout_ms, 100, 120_000);
  if (timeout === null) return { ok: false, error: "timeout_ms must be between 100 and 120000." };
  if (timeout !== undefined) argv.push("--timeout-ms", String(timeout));
  return { ok: true, argv, app };
}

/** Build argv for `desktop_find`. */
export function buildFindArgs(raw: Record<string, unknown>): BuiltAction {
  const app = str(raw.app);
  if (!app) return { ok: false, error: "app is required. See desktop_surfaces." };
  const argv = ["find", "--app", app];
  const windowId = str(raw.window_id);
  if (windowId) argv.push("--window-id", windowId);
  for (const [key, flag] of [
    ["role", "--role"],
    ["name", "--name"],
    ["value", "--value"],
    ["text", "--text"],
    ["description", "--description"],
    ["native_id", "--native-id"],
    ["root", "--root"],
    ["surface", "--surface"],
  ] as const) {
    const v = str(raw[key]);
    if (v) argv.push(flag, v);
  }
  if (raw.exact === true) argv.push("--exact");
  if (raw.count === true) argv.push("--count");
  if (raw.first === true) argv.push("--first");
  if (raw.last === true) argv.push("--last");
  const nth = intInRange(raw.nth, 0, 100_000);
  if (nth === null) return { ok: false, error: "nth must be a non-negative integer." };
  if (nth !== undefined) argv.push("--nth", String(nth));
  const limit = intInRange(raw.limit, 0, 10_000);
  if (limit === null) return { ok: false, error: "limit must be between 0 and 10000." };
  if (limit !== undefined) argv.push("--limit", String(limit));
  const timeout = intInRange(raw.timeout_ms, 100, 120_000);
  if (timeout === null) return { ok: false, error: "timeout_ms must be between 100 and 120000." };
  if (timeout !== undefined) argv.push("--timeout-ms", String(timeout));
  return { ok: true, argv, app };
}
