/**
 * What a task needs to run its project in its own folder: the commands the user set,
 * its port and address, and the variables every command of it gets. No I/O here.
 */

export type EnvConfig = {
  /** Runs once in a new work folder (npm ci). */
  setup?: string;
  /** Development server (npm run dev -- --port $PORT). */
  dev?: string;
  /** Runs before the work folder is removed. */
  cleanup?: string;
  /** Files and folders to bring over from the original folder, relative to it (.env.local). */
  copy?: string[];
  vars?: Record<string, string>;
  /** Leave the server on when the task ends. Off by default. */
  keepServer?: boolean;
};

export type ServerPhase = "off" | "starting" | "on" | "failed" | "stopped";

export type TaskEnv = {
  /** The task's own; used again as long as it is free. */
  port: number;
  setup?: { state: "running" | "done" | "failed"; at: number; pid?: number; startMark?: string; run?: string; ms?: number; code?: number | null; tail?: string; /** Why it failed, as a code. */ error?: string };
  copied?: string[];
  /** The clean-up command at work: after a crash of the app this tells whose process it is. */
  cleaning?: { pid?: number; at: number; startMark?: string; run?: string };
  /** `error`: why it did not start, as a code. */
  server?: { phase: ServerPhase; error?: string; pid?: number; startedAt?: number; url?: string; code?: number | null; tail?: string; startMark?: string; /** Its name in the environment of its processes. */ run?: string };
};

const MAX_COMMAND = 4000;
const MAX_VALUE = 4000;
export const MAX_VARS = 100;
export const MAX_COPY = 50;
const MAX_PATH = 500;

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Without these a command does not start as the user's, or not on the task's own port. */
const RESERVED_RE = /^(PATH|PATHEXT|HOME|USERPROFILE|SHELL|COMSPEC|SYSTEMROOT|USER|LOGNAME|PORT|DRIFT_.*|ELECTRON_.*|DYLD_.*|LD_.*|__PROTO__)$/i;

/** Too long is refused, not cut: half a command is another command. */
const command = (v: unknown): string | undefined => {
  const s = typeof v === "string" ? v.trim() : "";
  return s && s.length <= MAX_COMMAND && !s.includes("\0") ? s : undefined;
};

/** A path below the original folder, with "/" between its parts; null for anything else. */
function copyPath(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s || s.length > MAX_PATH || s.includes("\0") || /^([\\/]|[A-Za-z]:)/.test(s)) return null;
  const parts = s.split(/[\\/]+/).filter((p) => p && p !== ".");
  // Windows ignores dots and spaces at the end of a name; macOS and Windows ignore case.
  if (!parts.length || parts.some((p) => p === ".." || /^\.git[. ]*$/i.test(p))) return null;
  return parts.join("/");
}

export function normalizeEnvConfig(raw: unknown): EnvConfig | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: EnvConfig = {};
  for (const key of ["setup", "dev", "cleanup"] as const) {
    const c = command(r[key]);
    if (c) out[key] = c;
  }
  if (Array.isArray(r.copy)) {
    const copy = [...new Set(r.copy.map(copyPath).filter((p): p is string => p !== null))].slice(0, MAX_COPY);
    if (copy.length) out.copy = copy;
  }
  if (r.vars && typeof r.vars === "object" && !Array.isArray(r.vars)) {
    const vars = Object.entries(r.vars)
      .filter((e): e is [string, string] => NAME_RE.test(e[0]) && e[0].length <= 100 && !RESERVED_RE.test(e[0]) && typeof e[1] === "string" && e[1].length <= MAX_VALUE && !e[1].includes("\0"))
      .slice(0, MAX_VARS);
    if (vars.length) out.vars = Object.fromEntries(vars);
  }
  if (r.keepServer === true) out.keepServer = true;
  return Object.keys(out).length ? out : undefined;
}

/**
 * What an AI session gets of them. Its login, its service and how its program starts come from the
 * profile only: otherwise a key meant for the app under development would quietly pay for the AI.
 */
const AGENT_OWN_RE = /^(CLAUDE|CODEX|ANTHROPIC|OPENAI|OPENCODE|GEMINI|GOOGLE|CURSOR|COPILOT|QWEN|KIMI|GOOSE|AWS|XDG|NODE_OPTIONS$|BASH_ENV$|ENV$|ZDOTDIR$|GIT_)/i;
export const agentVars = (vars: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(vars).filter(([k]) => !AGENT_OWN_RE.test(k)));

/** A host name of its own per task, so that cookies and storage of two tasks do not mix. */
export function taskUrl(id: string, port: number): string {
  const host = id.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 63).replace(/^-+|-+$/g, "") || "task";
  return `http://${host}.localhost:${port}/`;
}

/** The page of a task, while it is there: at the address of its own server only as long as that runs. */
export function pageOf(t: { id: string; preview?: string; previewAuto?: boolean; env?: TaskEnv }): string | undefined {
  // Without the note (earlier versions) the address says whose it is.
  if (!t.preview || t.previewAuto === false || new URL(t.preview).hostname !== new URL(taskUrl(t.id, 1)).hostname) return t.preview;
  const s = t.env?.server;
  return s?.phase === "on" && s.url && new URL(s.url).origin === new URL(t.preview).origin ? t.preview : undefined;
}

/** Puts values in for $NAME and ${NAME} of the given variables; everything else stays as written. */
export function fillVars(text: string, vars: Record<string, string>): string {
  return text.replace(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, (all, a?: string, b?: string) => {
    const name = a ?? b ?? "";
    return Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : all;
  });
}

export function envVars(id: string, env: Pick<TaskEnv, "port">, cfg: EnvConfig | undefined, dirs: { data: string }): Record<string, string> {
  const ours: Record<string, string> = {
    PORT: String(env.port),
    DRIFT_TASK_PORT: String(env.port),
    DRIFT_TASK_URL: taskUrl(id, env.port),
    DRIFT_TASK_DATA: dirs.data,
    DRIFT_TASK_ID: id,
  };
  const vars = Object.entries(cfg?.vars ?? {}).map(([k, v]) => [k, fillVars(v, ours)]);
  return { ...Object.fromEntries(vars), ...ours };
}
