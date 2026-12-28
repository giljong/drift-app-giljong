/** Help, feedback and outside connections: rules and types shared by the main process and the window. */
import type { CLI_AGENTS, TaskAgent } from "./task-core";

/** Tools Drift knows how to find, sign in to and look after. */
export type KnownAgent = (typeof CLI_AGENTS)[number];
import { maskSecrets } from "./task-handoff";

// ── outside connections ─────────────────────────────────────────────────

/** Connections this app makes by itself. AI services and the team server are switched where they are set up. */
export const EXTERNAL = ["updates", "creatures"] as const;
export type ExternalId = (typeof EXTERNAL)[number];
export const readExternalOff = (v: unknown): ExternalId[] => EXTERNAL.filter((x) => Array.isArray(v) && v.includes(x));

// ── state of this computer ──────────────────────────────────────────────

export type LoginState = "in" | "out" | "unknown";
/** `blocked`: it is there but cannot be started, for example because the organisation does not allow it. */
export type AiTool = { agent: KnownAgent; installed: boolean; blocked?: boolean; version: string; login: LoginState; path?: string; /** The user said where it is. */ own?: boolean;
  successor?: { path: string; version: string };
};
export type HealthItem = { id: "git" | "folder" | "secrets" | "team" | "updates"; ok: boolean; detail: string };
export type Health = { tools: AiTool[]; items: HealthItem[] };

/** What to type to sign in; the tools have their own sign-in and Drift never sees it. */
export const LOGIN_COMMAND: Record<KnownAgent, string> = {
  claude: "claude auth login",
  codex: "codex login",
  gemini: "gemini",
  cursor: "cursor-agent login",
  opencode: "opencode auth login",
};
export const INSTALL_PAGE: Record<KnownAgent, string> = {
  claude: "https://code.claude.com/docs/en/setup",
  codex: "https://developers.openai.com/codex/cli",
  gemini: "https://geminicli.com/docs/get-started/installation",
  cursor: "https://cursor.com/cli",
  opencode: "https://opencode.ai/docs/",
};

/** Reads what a tool's own status command answered. Anything not understood stays unknown. */
export function readLogin(agent: TaskAgent, code: number | null, text: string): LoginState {
  if (agent === "cursor") {
    if (code !== 0 && code !== 1) return "unknown";
    const clean = text.replace(/\x1b\[[0-9;]*m/g, "").replace(/\s+/g, " ");
    if (/\b(?:not (?:logged in|signed in|authenticated)|login required|logged out|signed out)\b/i.test(clean)) return "out";
    return code === 0 && /\b(?:logged in|signed in|authenticated as)\b/i.test(clean) ? "in" : "unknown";
  }
  if (agent === "claude") {
    const m = /"loggedIn"\s*:\s*(true|false)/.exec(text);
    return m ? (m[1] === "true" ? "in" : "out") : "unknown";
  }
  if (/not (logged|signed) in|not authenticated|login required/i.test(text)) return "out";
  if (code === 0 && /(logged|signed) in/i.test(text)) return "in";
  return "unknown";
}

// ── feedback ────────────────────────────────────────────────────────────

export const FEEDBACK_KINDS = ["bug", "idea", "question"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_STATES = ["new", "doing", "done", "dropped"] as const;
export type FeedbackState = (typeof FEEDBACK_STATES)[number];

export type FeedbackApp = { name: string; version: string; os: string; locale: string };
export type Feedback = {
  id: string;
  at: number;
  kind: FeedbackKind;
  title: string;
  body: string;
  /** Name of the screen it is about, as the user saw it. */
  screen: string;
  app: FeedbackApp;
  files: string[];
  state: FeedbackState;
  /** Sent to a team: its state is the state of that task from then on. */
  team?: { workspaceId: string; taskId: string };
};
export type FeedbackInput = {
  kind: FeedbackKind;
  title: string;
  body: string;
  screen: string;
  screenshot: boolean;
  diagnostics: boolean;
};

/** The report as text, for a file, a team task or an AI task. */
export function feedbackText(f: Pick<Feedback, "body" | "screen" | "app">, words: { screen: string; app: string }): string {
  return [f.body.trim(), "", `${words.screen}: ${f.screen || "-"}`, `${words.app}: ${f.app.name} ${f.app.version} · ${f.app.os}`].join("\n").trim();
}

/** Makes a log line safe to keep: one line, no secrets, no name of the user's home folder. */
export function logLine(text: string, home: string): string {
  // Paths appear with either kind of slash, and doubled inside JSON.
  const parts = home.split(/[\\/]+/).filter(Boolean).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const homeRe = parts.length ? new RegExp(`${home.startsWith("/") ? "/" : ""}${parts.join("[\\\\/]+")}`, "gi") : null;
  // An address starts where its word starts: looking from every letter takes seconds on long text without spaces.
  const plain = maskSecrets(homeRe ? text.replace(homeRe, "~") : text).replace(/(?<![\w.+-])[\w.+-]+@[\w-]+\.[\w.-]+/g, "[mail]");
  return plain.replace(/\s*[\r\n]+\s*/g, " ⏎ ").slice(0, 1000);
}
