import type { SubagentRoleId } from "../shared/subagent-core.js";
import type {
  VerifySkipReason,
  VerifyStatus,
  VerifyTrigger,
} from "../shared/verify-core.js";

export type BoardCardBase = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
};

export type TerminalCard = BoardCardBase & {
  kind: "terminal";
  tabId: string;
  minimized: boolean;
  title: string;
  /** Last known local cwd — reopen shell here after quit. */
  cwd?: string;
  /** When set, this card was an SSH tab; reopen that session after quit. */
  sshSessionId?: string;
};

/** Claude Code agent pane (PTY + session resume), distinct from plain terminals. */
export type ClaudeAgentStatus =
  | "idle"
  | "running"
  | "waiting"
  | "done"
  | "error";

/**
 * Claude Code permission modes (Shift+Tab cycle).
 * `default` is labeled Manual in the CLI status bar.
 */
export type ClaudePermissionMode =
  | "default"
  | "acceptEdits"
  | "plan"
  | "auto";

/** Claude Code `/effort` levels. */
export type ClaudeEffortLevel =
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max"
  | "auto";

/** Plan rate limits from Claude Code statusline (Pro/Max). */
export type ClaudeRateWindow = {
  /** 0–100 used. */
  usedPercent: number;
  /** Unix epoch seconds when this window resets. */
  resetsAt?: number;
};

export type ClaudeUsageSnapshot = {
  fiveHour?: ClaudeRateWindow;
  sevenDay?: ClaudeRateWindow;
  /** Context window fill for the current session (0–100). */
  contextPercent?: number | null;
  /** Session cost so far (statusline `cost.total_cost_usd`). */
  costUsd?: number;
  contextTokens?: number;
  contextSize?: number;
  linesAdded?: number;
  linesRemoved?: number;
  durationMs?: number;
  apiDurationMs?: number;
  /** From statusline `model.id` / `model.display_name`. */
  modelId?: string;
  modelLabel?: string;
  /** From statusline `effort.level`. */
  effortLevel?: ClaudeEffortLevel | string;
  updatedAt: number;
};

export type ClaudeVerifyInfo = {
  status: VerifyStatus | "verifying";
  at: number;
  trigger?: VerifyTrigger;
  summary?: string;
  errorSummary?: string;
  logTail?: string;
  commands?: string[];
  changedFiles?: string[];
  reason?: VerifySkipReason;
  message?: string;
};

/** Other agent CLIs a "claude" card can run instead of Claude Code. */
export type CliAgent = "codex" | "gemini" | "cursor";
/** What a card may show: these two only work for a task (ACP). */
export type CardAgent = CliAgent | "opencode" | "acp";

export type ClaudeCard = BoardCardBase & {
  kind: "claude";
  tabId: string;
  title: string;
  cwd: string;
  /**
   * Claude Code session UUID for --resume / --session-id. For Codex / Gemini
   * cards: the CLI's own session id, saved after the first turn ("" before).
   */
  sessionId: string;
  /** Runs Codex / Gemini CLI instead of Claude Code (absent = Claude). */
  agent?: CardAgent;
  /** Gemini card: model picked on the card (absent = the CLI's own default). */
  agentModel?: string;
  agentStatus?: ClaudeAgentStatus;
  usage?: ClaudeUsageSnapshot;
  /**
   * Optimistic permission mode for the chrome control.
   * Claude Code does not expose live mode on the statusline yet.
   */
  permissionMode?: ClaudePermissionMode;
  /** Optimistic effort until the next statusline tick. */
  effortLevel?: ClaudeEffortLevel;
  minimized?: boolean;
  /** Claude card that created this one (MCP session_create). */
  sourceCardId?: string;
  /** Parent Claude card when this card is a "+ 서브" sub-agent. */
  parentCardId?: string;
  /** Child Claude cards spawned from this card (mirrors parentCardId). */
  childCardIds?: string[];
  /** "+ 서브" role preset id. */
  subagentRole?: SubagentRoleId;
  /** Role label shown on the badge (custom label or preset label). */
  subagentRoleLabel?: string;
  /** Instruction typed in the sub-agent sheet. */
  subagentTask?: string;
  /** Epoch ms when "결과 부모로 보내기" delivered the summary to the parent. */
  subagentReturnedAt?: number;
  /** Worktree folder / branch when spawned with worktree separation. */
  subagentWorktree?: string;
  subagentBranch?: string;
  /** Local verify gate badge / last result. */
  verify?: ClaudeVerifyInfo;
};

export type FlowCardRunStatus =
  | "idle"
  | "running"
  | "waiting"
  | "done"
  | "error";

export type FlowCardStepState = {
  stepId: string;
  label: string;
  kind: string;
  status: "pending" | "running" | "waiting" | "ok" | "fail" | "skipped";
  /** Shell command (local / ssh). */
  command?: string;
  cwd?: string;
  sessionId?: string;
  paths?: string[];
  remoteDir?: string;
  exitCode?: number | null;
  output?: string;
  error?: string;
};

/** Board card that runs a saved deploy/build flow. */
export type FlowCard = BoardCardBase & {
  kind: "flow";
  flowId: string;
  title: string;
  runStatus?: FlowCardRunStatus;
  runId?: string;
  steps?: FlowCardStepState[];
};

/** Detached step inspector linked to a flow card (n8n-style detail pane). */
export type FlowInspectCard = BoardCardBase & {
  kind: "flowInspect";
  flowCardId: string;
  stepId: string;
  title: string;
};

/**
 * Sticky board card for a pinned local file (often Claude-written md/diff).
 * Content is loaded live — not persisted in the board snapshot.
 */
export type ArtifactCard = BoardCardBase & {
  kind: "artifact";
  path: string;
  title: string;
  /** Claude/terminal card that pinned this, for soft link + placement. */
  sourceCardId?: string;
  sourceTabId?: string;
  minimized?: boolean;
};

/** A task of the personal AI workspace. Its content lives in the task store. */
export type TaskCard = BoardCardBase & {
  kind: "task";
  taskId: string;
  title: string;
};

/**
 * Editable markdown journal memo on the board.
 * Body is stored in the journal file store — board snapshot keeps noteId only.
 */
export type JournalCard = BoardCardBase & {
  kind: "journal";
  noteId: string;
  title: string;
  /** Local YYYY-MM-DD */
  date: string;
  noteKind?: "memo" | "summary";
  minimized?: boolean;
};

/**
 * Live web page card (Electron <webview>). Opened from terminal/Claude links
 * and memo links. Only the URL is persisted; the page reloads on restore.
 */
export type WebCard = BoardCardBase & {
  kind: "web";
  url: string;
  title: string;
  minimized?: boolean;
  /** Terminal/Claude card the URL was opened from (draws a soft link). */
  sourceCardId?: string;
  /** Page zoom factor (1 = 100%); omitted when 100%. */
  zoom?: number;
  /** The task whose page this is: two tasks can use the same address. */
  taskId?: string;
  /** Claude may drive this page (MCP web_* tools). Reset to off on restore. */
  aiAllowed?: boolean;
};

/**
 * PDF opened on the board (pdf.js). Only the path and reading position are
 * persisted; bytes are read again on restore.
 */
export type PdfCard = BoardCardBase & {
  kind: "pdf";
  path: string;
  title: string;
  /** Last page the user was reading (1-based). */
  page?: number;
  /** Zoom factor; omitted = fit to card width. */
  zoom?: number;
  /** Claude card this PDF is linked to (draws a soft link, pdf_view default). */
  sourceCardId?: string;
  minimized?: boolean;
  /** Page list (thumbnails) on the left; open unless explicitly false. */
  sidebar?: boolean;
  /** Marks on pages: version-diff boxes and Claude's notes. */
  notes?: PdfCardNote[];
  /** Freehand strokes the user drew on pages. */
  ink?: PdfCardInk[];
  /** Mark list on the right; closed unless true. */
  marksList?: boolean;
  /** Reference list Claude sent with pdf_refs (right panel, kept with the card). */
  refs?: PdfCardRef[];
  /** Previous version this PDF was last compared with. */
  comparedWith?: string;
};

export type PdfCardNote = {
  id: string;
  page: number;
  note: string;
  /** Page fractions (0–1), origin top-left. */
  box?: { x: number; y: number; w: number; h: number };
  /** diff = version compare; claude = Claude's note; sent = sent to Claude; user = the user's memo. */
  source?: "diff" | "claude" | "sent" | "user";
};

export type PdfCardRef = {
  id: string;
  /** Section title in the list. */
  group?: string;
  label: string;
  page: number;
  /** Words copied from the page; the marker is painted over them. */
  quote?: string;
  /** Page fractions (0–1), used when the quote does not match. */
  box?: { x: number; y: number; w: number; h: number };
  detail?: string;
  /** Did the quote match the page text (false = box / page only). */
  matched?: boolean;
};

export type PdfCardInk = {
  id: string;
  page: number;
  tool: "pen" | "hl";
  /** Points in page fractions (0–1), origin top-left. */
  pts: Array<[number, number]>;
};

export type BoardCard =
  | TerminalCard
  | ClaudeCard
  | FlowCard
  | FlowInspectCard
  | ArtifactCard
  | JournalCard
  | WebCard
  | PdfCard
  | TaskCard;

export type BoardCamera = {
  x: number;
  y: number;
  zoom: number;
};

export type BoardPersistedState = {
  cards: BoardCard[];
  camera?: BoardCamera;
};

export type BoardFocus = {
  kind:
    | "terminal"
    | "claude"
    | "flow"
    | "flowInspect"
    | "artifact"
    | "journal"
    | "web"
    | "pdf"
    | "task";
  cardId: string;
  tabId?: string;
} | null;

/** A Flow Drift suggests under a Claude card once its turn ends. */
export type ClaudeNextPick = {
  flowId: string;
  name: string;
  stage: "test" | "deploy" | "verify";
  reason:
    | { kind: "edited"; count: number }
    | { kind: "deploy"; days?: number }
    | { kind: "verify" };
  lastOk?: boolean;
  main: boolean;
};
