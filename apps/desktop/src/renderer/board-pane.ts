import { savePdfMarks, loadPdfMarks } from "./pdf-marks-store";
import { mascotSvg, type MascotAgent } from "./agent-mascot";
import type { BoardSizeId } from "@drift/core";
import { AGENT_NAMES } from "../shared/task-core.js";
import { icons } from "./icons.js";
import { escapeHtml } from "./html.js";
import { t } from "./i18n.js";
import {
  claudeModelOptionFor,
  claudeModelsMore,
  claudeModelsPrimary,
  refreshClaudeModelCatalog,
  type ClaudeModelOption,
} from "./claude-model-catalog.js";
import { codexModels, refreshCodexModels } from "./codex-model.js";
import { geminiModels, refreshGeminiModels } from "./gemini-model.js";
import { geminiModelLabel } from "../shared/gemini-models.js";
import { isBoardChordEvent, labelWithChord } from "./shortcuts.js";
import {
  createBoardSnow,
  type BoardSnow,
  type BoardSnowOptions,
} from "./board-snow.js";
import {
  createBoardLeaves,
  type BoardLeaves,
  type BoardLeavesOptions,
} from "./board-leaves.js";
import {
  createBoardSakura,
  type BoardSakura,
  type BoardSakuraOptions,
} from "./board-sakura.js";
import {
  createBoardRain,
  type BoardRain,
  type BoardRainOptions,
} from "./board-rain.js";
import {
  createBoardFireflies,
  type BoardFireflies,
  type BoardFirefliesOptions,
} from "./board-fireflies.js";
import type {
  ArtifactCard,
  BoardCamera,
  BoardCard,
  BoardFocus,
  BoardPersistedState,
  ClaudeAgentStatus,
  ClaudeCard,
  ClaudeEffortLevel,
  ClaudePermissionMode,
  ClaudeUsageSnapshot,
  ClaudeVerifyInfo,
  FlowCard,
  FlowCardRunStatus,
  FlowCardStepState,
  FlowInspectCard,
  JournalCard,
  PdfCard,
  TaskCard,
  PdfCardNote,
  PdfCardRef,
  PdfCardInk,
  TerminalCard,
} from "./board-types.js";
import type { WebCard, ClaudeNextPick } from "./board-types.js";
import { basenamePath, highlightArtifactHtml, renderArtifactHtml } from "./artifact-preview.js";
import { renderMarkdown } from "./markdown.js";
import {
  mountJournalEditor,
  type JournalEditorController,
} from "./journal-editor.js";
import { askFsText } from "./files-tree.js";
import { createEditTracker, type EditHunk } from "./claude-conflicts.js";
import { openConflictDiff } from "./claude-conflict-diff.js";
import {
  mountPdfViewer,
  openPdfDocument,
  type OcrLine,
  type PdfSearchHit,
  type PdfSelection,
  type PdfViewer,
} from "./pdf-view.js";
import { diffPdfs } from "./pdf-diff.js";
import { SUBAGENT_ROLE_PRESETS } from "../shared/subagent-core.js";

/** Extensible overflow actions on each terminal card (⋯ menu). */
export type TerminalOverflowAction =
  | "open-claude"
  | "open-codex"
  | "open-gemini"
  | "gather-cwd"
  | "fit-cwd";

/** Overflow actions on Claude cards. */
export type ClaudeOverflowAction = "worktree" | "verify";

/** 수신함 지시서 끌어 놓기용 dataTransfer 형식 (값 = 지시서 id) */
export const INBOX_DND_TYPE = "application/x-drift-inbox";
/** 넘기기 아이콘 끌기 (값 = 출발 Claude 카드 id) */
export const HANDOFF_DND_TYPE = "application/x-drift-handoff";

/** 웹 카드의 AI 아이콘 끌기 (값 = 웹 카드 id) → Claude 카드에 놓아 연결 */
export const WEB_DND_TYPE = "application/x-drift-web-card";
/** PDF 카드의 Claude 아이콘 끌기 (값 = PDF 카드 id) → Claude 카드에 놓아 연결 */
export const PDF_DND_TYPE = "application/x-drift-pdf-card";
/** Dragging the "Ask Claude" chip of a picked PDF area onto a Claude card. */
export const PDF_QUOTE_DND_TYPE = "application/x-drift-pdf-quote";

/** Task cards and session cards that belong together (ids of board cards). */
export type TaskBoardFamily = {
  items: Array<{ cardId: string; sessionCardIds: string[] }>;
  links: Array<{ from: string; to: string; active: boolean; dep?: boolean }>;
};

export type HandoffTarget = { cardId: string } | { x: number; y: number };

export type ClaudeGitPeek = {
  branch: string;
  upstream: string | null;
  /** One sentence: what's to push / pull / commit. */
  status: string;
  op?: string;
  commits: Array<{ hash: string; at: number; subject: string; claude: boolean }>;
  pr?: { number: number; url: string; state: string; ci: string; title: string } | null;
};

export type BoardPaneHandlers = {
  onFocus: (focus: BoardFocus) => void;
  /** "카드 정리" enlarged the board so every card fits. */
  onBoardSizeAutoGrow?: (size: BoardSizeId) => void;
  /** Open a URL in the system browser (web card fallback). */
  onOpenExternal: (url: string) => void;
  /** Remove any card by id (web cards). */
  onCloseCard: (cardId: string) => void;
  onLayoutChange: () => void;
  /** A card's unseen (needs-attention) glow turned on or off. */
  onUnseenChange?: () => void;
  onCloseTerminal: (tabId: string) => void;
  onCloseFlow: (cardId: string) => void;
  onCloseFlowInspect: (cardId: string) => void;
  onCloseArtifact: (cardId: string) => void;
  /** Open the pinned file in the main editor. */
  onArtifactOpenEditor: (cardId: string) => void;
  /** Reload file bytes into the sticky preview. */
  onArtifactRefresh: (cardId: string) => void;
  onCloseJournal: (cardId: string) => void;
  /** Debounced body/title edits from the journal card. */
  onJournalChange: (
    cardId: string,
    patch: { title?: string; body?: string },
    noteId?: string
  ) => Promise<boolean> | void;
  /** Persist a pasted/dropped image under the note media folder. */
  onJournalSaveAsset: (
    noteId: string,
    input: { mime: string; dataBase64: string; name?: string }
  ) => Promise<{ ok: true; relativePath: string } | { error: string }>;
  onToggleMinimize: (cardId: string) => void;
  onToggleBroadcast: () => void;
  onToggleBroadcastMember: (tabId: string) => void;
  onTerminalOverflowAction: (
    tabId: string,
    action: TerminalOverflowAction
  ) => void;
  /** Targets for "Open in …"; first-choice id is the last one used. */
  getOpenInTargets: () => { targets: OpenInTarget[]; defaultId: string };
  onTerminalOpenIn: (tabId: string, targetId: string) => void;
  /** Live PTY cwd for soft terminal↔Claude path links. */
  getTabCwd?: (tabId: string) => string | null | undefined;
  onClaudeOverflowAction: (
    cardId: string,
    action: ClaudeOverflowAction
  ) => void;
  onClaudeSetPermissionMode: (
    cardId: string,
    mode: ClaudePermissionMode
  ) => void;
  /** Read the live mode from the Claude footer (and sync the card); null = unknown. */
  onClaudeReadPermissionMode?: (cardId: string) => ClaudePermissionMode | null;
  /** `/model <id>` — alias or full model id. */
  onClaudeSetModel: (cardId: string, model: string) => void;
  /** Gemini card: switch the CLI to this model. */
  onGeminiSetModel: (cardId: string, model: string) => void;
  onClaudeSetEffort: (cardId: string, effort: ClaudeEffortLevel) => void;
  /** Codex card: switch model and / or reasoning effort. */
  onCodexSetModel: (cardId: string, model: string, effort?: string) => void;
  /** Drop / file-picker → insert absolute paths into the Claude prompt. */
  onClaudeInsertFiles?: (cardId: string, files: File[]) => void;
  /** Usage popover: run `/compact` in the card. */
  onClaudeCompact?: (cardId: string) => void;
  /** Branch popover content for a Claude card (null when it has no repo). */
  onClaudeGitPeek?: (cardId: string) => Promise<ClaudeGitPeek | null>;
  /** Branch popover: open the Git drawer for the card's repo. */
  onClaudeOpenGit?: (cardId: string) => void;
  /** Usage popover: open a file the session edited. */
  onClaudeOpenFile?: (cardId: string, path: string) => void;
  /** 수신함 목록에서 끌어 온 지시서를 놓음. run = ⌘ 누른 채 놓음 */
  onClaudeDropInbox?: (cardId: string, entryId: string, run: boolean) => void;
  /** 프롬프트에 텍스트를 그대로 삽입 (웹 카드 참조 등) */
  onClaudeInsertText?: (cardId: string, text: string) => void;
  /** 넘기기 아이콘을 다른 Claude 카드(cardId)나 빈 보드(world x/y)에 놓음 */
  onClaudeHandoff?: (sourceCardId: string, target: HandoffTarget) => void;
  /** "+ 서브" button — open the sub-agent sheet for this Claude card. */
  onClaudeOpenSubagent?: (cardId: string) => void;
  /** "작업 시작" card: open the PR sheet, or the PR once it exists. */
  /** Child sub-agent card: "결과 부모로 보내기". */
  onClaudeReturnToParent?: (cardId: string) => void;
  /** Local verify badge clicked. */
  onClaudeVerifyAction?: (cardId: string, action: "open") => void;
  /** PDF bytes for a PDF card (main process reads the file). */
  readPdf?: (path: string) => Promise<{ data: Uint8Array } | { error: string }>;
  /** Absolute path of a dropped file (Electron webUtils). */
  pathForFile?: (file: File) => string;
  /** OCR a rendered PDF page; null when OCR isn't available (non-macOS). */
  ocrPdfPage?: (path: string, page: number, png: string) => Promise<OcrLine[] | null>;
  /** PDF files dropped on empty board space (world coords). */
  onDropPdfFiles?: (files: File[], at: { x: number; y: number }) => void;
  /** Talk to Claude about this PDF: focus the linked Claude card or open one. quote = selected text. */
  onPdfAsk?: (pdfCardId: string, quote?: PdfSelection) => void;
  /** A suggested next Flow was clicked under a Claude card. */
  onClaudeNextPick?: (cardId: string, pick: ClaudeNextPick) => void;
  /** The suggestion strip under a Claude card was closed. */
  onClaudeNextDismiss?: (cardId: string, picks: ClaudeNextPick[]) => void;
  /** "보기" on a running suggested Flow: focus its card. */
  onClaudeNextView?: (cardId: string) => void;
  /** Personal AI workspace: fill a task card, act on it, and what belongs to it. */
  onTaskRender?: (taskId: string, el: HTMLElement) => void;
  onTaskOpen?: (taskId: string) => void;
  getTaskFamilies?: () => TaskBoardFamily[];
  onFlowRun: (cardId: string) => void;
  onFlowAbort: (cardId: string) => void;
  onFlowApprove: (cardId: string, stepId: string) => void;
  onFlowStdin: (cardId: string, data: string) => void;
  onFlowEdit: (cardId: string) => void;
  onFlowCopy: (cardId: string) => void;
};

/** Eight-edge resize chrome shared by every board card. */
const CARD_RESIZE_EDGES_HTML = `
      <div class="board-card-edges" aria-hidden="true">
        <div class="board-card-edge" data-edge="n"></div>
        <div class="board-card-edge" data-edge="s"></div>
        <div class="board-card-edge" data-edge="e"></div>
        <div class="board-card-edge" data-edge="w"></div>
        <div class="board-card-edge" data-edge="ne"></div>
        <div class="board-card-edge" data-edge="nw"></div>
        <div class="board-card-edge is-grip" data-edge="se"></div>
        <div class="board-card-edge" data-edge="sw"></div>
      </div>`;

const CARD_RESIZE_EDGES_FLOW_HTML = `
      <div class="board-card-edges flow-chrome" aria-hidden="true">
        <div class="board-card-edge" data-edge="n"></div>
        <div class="board-card-edge" data-edge="s"></div>
        <div class="board-card-edge" data-edge="e"></div>
        <div class="board-card-edge" data-edge="w"></div>
        <div class="board-card-edge" data-edge="ne"></div>
        <div class="board-card-edge" data-edge="nw"></div>
        <div class="board-card-edge is-grip" data-edge="se"></div>
        <div class="board-card-edge" data-edge="sw"></div>
      </div>`;

const CLAUDE_PERMISSION_MODES: Array<{
  id: ClaudePermissionMode;
  labelKey: string;
  tipKey: string;
}> = [
  {
    id: "default",
    labelKey: "claude.mode.default",
    tipKey: "claude.mode.defaultTip",
  },
  {
    id: "acceptEdits",
    labelKey: "claude.mode.acceptEdits",
    tipKey: "claude.mode.acceptEditsTip",
  },
  {
    id: "plan",
    labelKey: "claude.mode.plan",
    tipKey: "claude.mode.planTip",
  },
  {
    id: "auto",
    labelKey: "claude.mode.auto",
    tipKey: "claude.mode.autoTip",
  },
];

function claudeModelCreditsBadge(opt: ClaudeModelOption): string {
  if (!opt.credits) return "";
  return `<span class="claude-picker-badge claude-picker-badge-credits" title="${t("claude.model.creditsTip")}">${t("claude.model.credits")}</span>`;
}

function claudeModelRowHtml(opt: ClaudeModelOption, card: ClaudeCard): string {
  const selected = modelOptionSelected(opt, card);
  const trailing = selected
    ? `<span class="board-overflow-ico" aria-hidden="true">${icons.check(13)}</span>`
    : "";
  return `
      <button type="button" class="board-overflow-item${selected ? " is-active" : ""}" role="menuitemradio" aria-checked="${selected ? "true" : "false"}" data-model="${opt.id}">
        <span class="board-overflow-label">${opt.label}</span>
        ${claudeModelCreditsBadge(opt)}
        ${trailing}
      </button>`;
}

const CLAUDE_EFFORT_LEVELS: Array<{
  id: ClaudeEffortLevel;
  labelKey: string;
  tipKey: string;
  recommended?: boolean;
}> = [
  { id: "low", labelKey: "claude.effort.low", tipKey: "claude.effort.lowTip" },
  {
    id: "medium",
    labelKey: "claude.effort.medium",
    tipKey: "claude.effort.mediumTip",
    recommended: true,
  },
  {
    id: "high",
    labelKey: "claude.effort.high",
    tipKey: "claude.effort.highTip",
  },
  {
    id: "xhigh",
    labelKey: "claude.effort.xhigh",
    tipKey: "claude.effort.xhighTip",
  },
  { id: "max", labelKey: "claude.effort.max", tipKey: "claude.effort.maxTip" },
];

function claudeModeLabel(mode: ClaudePermissionMode | undefined): string {
  const row = CLAUDE_PERMISSION_MODES.find((m) => m.id === (mode || "auto"));
  return row ? t(row.labelKey) : t("claude.mode.auto");
}

function claudeEffortLabel(
  level: string | undefined
): string | null {
  if (!level || level === "auto") return null;
  const row = CLAUDE_EFFORT_LEVELS.find((e) => e.id === level);
  return row ? t(row.labelKey) : level;
}

/** Effort rows the card's current model accepts (all when unknown). */
function claudeEffortLevelsFor(card: ClaudeCard): typeof CLAUDE_EFFORT_LEVELS {
  const opt = claudeModelOptionFor(card.usage?.modelId, card.usage?.modelLabel);
  const allowed = opt?.effortLevels;
  if (!allowed?.length) return CLAUDE_EFFORT_LEVELS;
  const rows = CLAUDE_EFFORT_LEVELS.filter((e) => allowed.includes(e.id));
  return rows.length ? rows : CLAUDE_EFFORT_LEVELS;
}

function claudeModelChipLabel(card: ClaudeCard): string {
  if (card.agent === "gemini") {
    return geminiModelLabel(card.agentModel) ?? t("claude.model.unknown");
  }
  const model =
    card.usage?.modelLabel?.trim() || t("claude.model.unknown");
  const effort = claudeEffortLabel(
    card.effortLevel || card.usage?.effortLevel
  );
  return effort ? `${model} ${effort}` : model;
}

function modelOptionSelected(
  opt: ClaudeModelOption,
  card: ClaudeCard
): boolean {
  const best = claudeModelOptionFor(card.usage?.modelId, card.usage?.modelLabel);
  return best?.id === opt.id;
}

type PtyBoardCard = TerminalCard | ClaudeCard;

function isPtyCard(card: BoardCard): card is PtyBoardCard {
  return card.kind === "terminal" || card.kind === "claude";
}

function isPtyExpanded(card: BoardCard): boolean {
  if (card.kind === "terminal") return !card.minimized;
  if (card.kind === "claude") return !card.minimized;
  return false;
}

/** Terminal ⋯ menu top row: a new agent card in this folder, agents side by side. */
const TERMINAL_AGENT_ITEMS: Array<{
  id: TerminalOverflowAction;
  name: string;
  titleKey: string;
  agent: MascotAgent;
}> = [
  { id: "open-claude", name: "Claude", titleKey: "board.menu.openClaude", agent: "claude" },
  { id: "open-codex", name: "Codex", titleKey: "board.menu.openCodex", agent: "codex" },
  { id: "open-gemini", name: "Gemini", titleKey: "board.menu.openGemini", agent: "gemini" },
];

const TERMINAL_OVERFLOW_ITEMS: Array<{
  id: TerminalOverflowAction;
  labelKey: string;
  icon: (size?: number) => string;
}> = [
  {
    id: "fit-cwd",
    labelKey: "board.menu.fitCwd",
    icon: icons.tileFit,
  },
  {
    id: "gather-cwd",
    labelKey: "board.menu.gatherCwd",
    icon: icons.gatherPair,
  },
];

/** "Open in …" targets for the terminal ⋯ menu: installed editors + file manager. */
export type OpenInTarget = { id: string; name: string; icon?: string };

function openInIconHtml(target: OpenInTarget): string {
  return target.icon
    ? `<img class="board-overflow-appico" src="${escapeHtml(target.icon)}" alt="" />`
    : icons.openCursor(14);
}

const FLOW_EDGE_D = "M 2 20 C 20 8, 36 32, 54 20";

/** Particles streaming into the step that is running. */
function flowEdgeStream(): string {
  let out = "";
  for (let i = 0; i < 5; i++) {
    const b = (-i * 0.24).toFixed(2);
    out += `<circle class="flow-edge-dot" r="${i % 2 ? 1.5 : 2}"><animateMotion dur="1.2s" begin="${b}s" repeatCount="indefinite" path="${FLOW_EDGE_D}" /><animate attributeName="opacity" dur="1.2s" begin="${b}s" repeatCount="indefinite" values="0;1;1;0" keyTimes="0;.15;.85;1" /></circle>`;
  }
  return out;
}

/** Edge after a failed step: particles run into a wall and scatter. */
function flowEdgeBlocked(): string {
  let out = "";
  for (let i = 0; i < 2; i++) {
    const b = (-i * 1.1).toFixed(2);
    out += `<circle class="flow-edge-dot is-fail" r="1.8"><animateMotion dur="2.2s" begin="${b}s" repeatCount="indefinite" path="${FLOW_EDGE_D}" keyPoints="0;0.8;0.8" keyTimes="0;.7;1" calcMode="linear" /><animate attributeName="opacity" dur="2.2s" begin="${b}s" repeatCount="indefinite" values="0;1;1;0;0" keyTimes="0;.1;.68;.74;1" /></circle>`;
  }
  out += `<circle class="flow-edge-ring" cx="44" cy="22" r="2"><animate attributeName="r" dur="1.1s" repeatCount="indefinite" values="2;9;9" keyTimes="0;.8;1" /><animate attributeName="opacity" dur="1.1s" repeatCount="indefinite" values="0.8;0;0" keyTimes="0;.8;1" /></circle>`;
  return out;
}

export type BoardPane = {
  root: HTMLElement;
  /** One Claude card sent work/messages to another: a burst flies between them. */
  pulseHandoff: (fromCardId: string, toCardId: string) => void;
  /** Claude used a card built on it: stream particles along the link. */
  pulseAiActivity: (fromCardId: string, tool: string, hint?: string) => void;
  surface: HTMLElement;
  getCards: () => BoardCard[];
  /** True while the card's finished-glow is on, i.e. the user hasn't looked at it yet. */
  isUnseenDone: (cardId: string) => boolean;
  getFocus: () => BoardFocus;
  setFocus: (focus: BoardFocus) => void;
  upsertTerminal: (input: {
    tabId: string;
    title: string;
    activate?: boolean;
    cardId?: string;
    cwd?: string;
    sshSessionId?: string;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    minimized?: boolean;
    z?: number;
  }) => TerminalCard;
  /** Stamp cwd / ssh session onto a live terminal card for quit→reopen. */
  updateTerminalMeta: (
    tabId: string,
    patch: Partial<Pick<TerminalCard, "cwd" | "sshSessionId" | "title">>
  ) => void;
  addClaude: (input: {
    tabId: string;
    title: string;
    cwd: string;
    sessionId: string;
    cardId?: string;
    agentStatus?: ClaudeAgentStatus;
    activate?: boolean;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    minimized?: boolean;
    z?: number;
    /** Restored / spawned sub-agent fields and last verify result. */
    meta?: Partial<
      Pick<
        ClaudeCard,
        | "agent"
        | "sourceCardId"
        | "parentCardId"
        | "childCardIds"
        | "subagentRole"
        | "subagentRoleLabel"
        | "subagentTask"
        | "subagentReturnedAt"
        | "subagentWorktree"
        | "subagentBranch"
        | "verify"
      >
    >;
  }) => ClaudeCard;
  updateClaude: (
    cardId: string,
    patch: Partial<
      Pick<
        ClaudeCard,
        | "tabId"
        | "title"
        | "cwd"
        | "sessionId"
        | "agentStatus"
        | "parentCardId"
        | "childCardIds"
        | "subagentRole"
        | "agentModel"
        | "subagentRoleLabel"
        | "subagentTask"
        | "subagentReturnedAt"
        | "subagentWorktree"
        | "subagentBranch"
        | "verify"
      >
    >
  ) => void;
  /** Local verify gate badge / last result (null clears). */
  setClaudeVerify: (cardId: string, verify: ClaudeVerifyInfo | null) => void;
  /** Link a "+ 서브" child to its parent (badge, connecting line, strip). */
  linkSubagent: (
    childCardId: string,
    parentCardId: string,
    opts?: { spawn?: boolean }
  ) => void;
  setClaudeAgentStatus: (cardId: string, status: ClaudeAgentStatus) => void;
  /** Next-step suggestions under a Claude card (empty hides the strip). */
  setClaudeNextSteps: (cardId: string, picks: ClaudeNextPick[]) => void;
  /** Progress of a suggested Flow that is running (null clears it). */
  setClaudeNextRun: (
    cardId: string,
    run: { name: string; done: number; total: number } | null
  ) => void;
  /** Branch and git status marks in a Claude card's header (null clears them). */
  setClaudeGit: (cardId: string, marks: Array<{ text: string; tone: string; title: string }> | null) => void;
  /** Outline these cards (e.g. while their branch is hovered in the Git drawer). */
  highlightCards: (cardIds: string[]) => void;
  setClaudeUsage: (cardId: string, usage: ClaudeUsageSnapshot) => void;
  setClaudePermissionMode: (
    cardId: string,
    mode: ClaudePermissionMode
  ) => void;
  setClaudeEffortLevel: (cardId: string, effort: ClaudeEffortLevel) => void;
  getTerminalHost: (tabId: string) => HTMLElement | null;
  getClaudeHost: (cardId: string) => HTMLElement | null;
  minimizeOtherTerminals: (exceptTabId: string) => void;
  expandTerminal: (tabId: string) => void;
  removeTab: (tabId: string) => void;
  addFlow: (input: {
    flowId: string;
    title: string;
    steps?: FlowCardStepState[];
  }) => FlowCard;
  /** Pin a file as a sticky artifact card on the board. */
  addArtifact: (input: {
    path: string;
    title?: string;
    sourceCardId?: string;
    sourceTabId?: string;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    activate?: boolean;
  }) => ArtifactCard;
  setArtifactContent: (
    cardId: string,
    content: string,
    opts?: { error?: string }
  ) => void;
  findArtifactByPath: (path: string) => ArtifactCard | undefined;
  /** Open or focus a journal memo card on the board. */
  addJournal: (input: {
    noteId: string;
    title: string;
    date: string;
    noteKind?: "memo" | "summary";
    body?: string;
    x?: number;
    y?: number;
    w?: number;
    h?: number;
    activate?: boolean;
  }) => JournalCard;
  setJournalContent: (
    cardId: string,
    content: { title?: string; body?: string; date?: string; noteKind?: "memo" | "summary" }
  ) => void;
  findJournalByNoteId: (noteId: string) => JournalCard | undefined;
  /** Open (or focus) a PDF card for a local file. */
  addPdf: (input: {
    path: string;
    title?: string;
    sourceCardId?: string;
    x?: number;
    y?: number;
    activate?: boolean;
  }) => PdfCard;
  /** Link a PDF card to a Claude card (soft link + pdf_view default). */
  linkPdf: (pdfCardId: string, claudeCardId: string) => void;
  /** Mark a Claude card as created by another Claude card (link line; spawn grows it out of the source). */
  linkClaude: (childCardId: string, sourceCardId: string, opts?: { spawn?: boolean }) => void;
  /**
   * Top-left for a w×h card beside `cardId` that overlaps no other card
   * (so the link line between them stays visible).
   */
  freeSpotBeside: (cardId: string, w?: number, h?: number) => { x: number; y: number } | null;
  /** Claude cards linked to this PDF (newest first). */
  linkedClaudeForPdf: (pdfCardId: string) => ClaudeCard | undefined;
  /** Claude pdf_* tools: view / annotate / clear / goto / compare on a PDF card. */
  pdfAi: (
    op: string,
    claudeCardId: string,
    args: unknown
  ) => Promise<{ text?: string; image?: { data: string; mimeType: string }; error?: string }>;
  /** Open (or focus) a live web card for a URL. */
  addWeb: (url: string, opts?: { sourceCardId?: string; taskId?: string }) => WebCard;
  /** Reflect a page zoom change made inside a web card guest (keyboard). */
  applyWebZoom: (webContentsId: number, factor: number) => void;
  /** Open a link from a web card guest as a new linked web card (new tab). */
  openWebFromGuest: (webContentsId: number, url: string) => void;
  /** Claude web control: web cards with their guest ids and AI permission. */
  listWebCardsForAi: () => Array<{
    cardId: string;
    title: string;
    url: string;
    webContentsId: number | null;
    aiAllowed: boolean;
    sourceCardId?: string;
  }>;
  /** Claude web control: open (or navigate) a web card for Claude. */
  openWebForAi: (
    url: string,
    sourceCardId: string | undefined,
    cardId?: string
  ) => { cardId?: string; needsPermission?: boolean; error?: string };
  /** Have an off-screen web card drawn (unseen) while its picture is taken. */
  paintWebForAi: (cardId: string, on: boolean) => Promise<void>;
  /** Card of a personal AI task (created once per task). */
  addTask: (input: { taskId: string; title: string; parentTaskId?: string; activate?: boolean }) => TaskCard;
  refreshTask: (taskId: string, title: string) => void;
  findTaskCard: (taskId: string) => TaskCard | undefined;
  webAiActive: (cardId: string) => void;
  webAiCursor: (
    cardId: string,
    x: number | null,
    y: number | null,
    click: boolean,
    badge?: WebAiBadge
  ) => void;
  webAiScan: (cardId: string) => void;
  updateFlowCard: (
    cardId: string,
    patch: Partial<
      Pick<FlowCard, "title" | "flowId" | "runStatus" | "runId" | "steps">
    >
  ) => void;
  /** Append live log text without rebuilding the whole flow card. */
  appendFlowStepOutput: (cardId: string, stepId: string, chunk: string) => void;
  applyPersisted: (state: BoardPersistedState, liveTabIds: Set<string>) => void;
  toPersisted: () => BoardPersistedState;
  /** Gemini card: show / hide "no answer yet". */
  setGeminiSlow: (cardId: string, slow: boolean) => void;
  refreshTitles: (tabId: string, title: string) => void;
  syncEmpty: () => void;
  bringToFront: (cardId: string) => void;
  /** 보드의 카메라 면. 보드 위에 떠 있는 창(게임 등)을 여기에 넣으면 보드와 함께 움직인다. */
  getSurface: () => HTMLElement;
  /** 보드의 카드 포커스를 푼다 (보드 밖 창이 포커스를 가져갈 때 쓴다). */
  clearFocus: () => void;
  /** 보드 카드와 같은 z 순서 카운터로 이 요소를 맨 위에 올린다. */
  raiseElement: (el: HTMLElement) => void;
  /** Unlock view, focus, bring forward, and center the camera on a card. */
  focusCard: (cardId: string) => void;
  /**
   * Record a file a Claude card edited. Returns the other cards' titles when
   * this is a new same-file conflict (for a one-time toast), else null.
   */
  noteClaudeEdit: (
    cardId: string,
    file: string,
    hunks?: EditHunk[]
  ) => { file: string; otherIds: string[]; otherTitles: string[] } | null;
  /** Side-by-side changes each Claude card made to `file`. */
  openClaudeConflictDiff: (file: string) => void;
  setMinimized: (cardId: string, minimized: boolean) => void;
  findCard: (cardId: string) => BoardCard | undefined;
  removeCard: (cardId: string) => void;
  /** Apply a canvas size preset; clamps cards/camera into the new world. */
  setBoardSize: (size: BoardSizeId) => void;
  getBoardSize: () => BoardSizeId;
  setChristmasTheme: (enabled: boolean) => void;
  setChristmasSnowOptions: (opts: Partial<BoardSnowOptions>) => void;
  clearChristmasSnow: () => void;
  setAutumnTheme: (enabled: boolean) => void;
  setAutumnLeafOptions: (opts: Partial<BoardLeavesOptions>) => void;
  clearAutumnLeaves: () => void;
  setSakuraTheme: (enabled: boolean) => void;
  setSakuraPetalOptions: (opts: Partial<BoardSakuraOptions>) => void;
  clearSakuraPetals: () => void;
  setRainTheme: (enabled: boolean) => void;
  setRainOptions: (opts: Partial<BoardRainOptions>) => void;
  clearRain: () => void;
  setFirefliesTheme: (enabled: boolean) => void;
  setFirefliesOptions: (opts: Partial<BoardFirefliesOptions>) => void;
  clearFireflies: () => void;
  arrangeCards: () => void;
  tileOpenTerminals: () => void;
  fitOpenTerminals: () => void;
  /** Sync broadcast mode + member tab ids onto card chrome. */
  syncBroadcastUi: (active: boolean, memberTabIds: Iterable<string>) => void;
  /** Redraw soft links (e.g. after terminal cwd changes). */
  refreshLinks: () => void;
  /**
   * Show only the cards of one project. The others stay where they are, keep
   * their size and go on running; each project keeps its own view of the board.
   */
  setScope: (key: string, shown: (card: BoardCard) => boolean) => void;
  isShown: (cardId: string) => boolean;
};

function uid(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

const TERM_W = 720;
const TERM_H = 630;
const FLOW_W = 520;
const FLOW_H = 220;
const FLOW_INSPECT_W = 360;
const FLOW_INSPECT_H = 420;
const ARTIFACT_W = 380;
const ARTIFACT_H = 440;
const JOURNAL_W = 420;
const JOURNAL_H = 520;
/**
 * Injected into each web card page (no preload / no Node in guests). Reports
 * trackpad horizontal swipes and mouse back/forward buttons to the card via
 * console messages prefixed with __drift_nav__. A swipe is ignored when the
 * page handles the wheel itself or something under the pointer can still
 * scroll horizontally in that direction (carousels, wide tables, maps).
 */
const WEB_NAV_JS = `(() => {
  if (window.__driftNav) return;
  window.__driftNav = true;
  const send = (o) => console.debug('__drift_nav__' + JSON.stringify(o));
  const canScrollX = (start, dir) => {
    const room = (el) => dir < 0 ? el.scrollLeft > 0 : el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    let el = start instanceof Element ? start : null;
    while (el && el !== document.documentElement && el !== document.body) {
      const st = getComputedStyle(el);
      if (/(auto|scroll)/.test(st.overflowX) && el.scrollWidth > el.clientWidth + 1 && room(el)) return true;
      el = el.parentElement;
    }
    const se = document.scrollingElement;
    return !!se && se.scrollWidth > se.clientWidth + 1 && room(se);
  };
  let acc = 0, active = false, blocked = false, idle = 0, last = 0;
  const finish = () => {
    if (active && !blocked) send({ t: 'end', acc });
    active = false; blocked = false; acc = 0;
  };
  window.addEventListener('wheel', (e) => {
    if (e.ctrlKey) return;
    clearTimeout(idle);
    idle = setTimeout(finish, 180);
    if (!active) {
      const ax = Math.abs(e.deltaX), ay = Math.abs(e.deltaY);
      if (ax < 2 || ax < ay * 1.3) return;
      active = true; acc = 0;
      blocked = e.defaultPrevented || canScrollX(e.target, e.deltaX);
    }
    if (blocked) return;
    acc += e.deltaX;
    const now = performance.now();
    if (now - last > 30) { last = now; send({ t: 'move', acc }); }
  }, { passive: true });
  // Space = board hand tool. Key events inside a <webview> never reach the
  // host window, so relay them (and stop the page from scrolling on Space).
  const typing = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  let spaceDown = false;
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.metaKey || e.ctrlKey || e.altKey || typing(document.activeElement)) return;
    e.preventDefault();
    if (!e.repeat && !spaceDown) { spaceDown = true; send({ t: 'space', down: true }); }
  }, true);
  const spaceUp = () => { if (spaceDown) { spaceDown = false; send({ t: 'space', down: false }); } };
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') spaceUp(); }, true);
  window.addEventListener('blur', spaceUp);
  window.addEventListener('mouseup', (e) => {
    if (e.button === 3) send({ t: 'back' });
    else if (e.button === 4) send({ t: 'forward' });
  }, true);
})()`;

/** Horizontal swipe distance (px of wheel delta) that commits back/forward. */
const WEB_SWIPE_THRESHOLD = /Windows/i.test(navigator.userAgent) ? 220 : 140;

/** What the Claude cursor is doing, shown as a small badge next to it. */
export type WebAiBadge =
  | { kind: "typing" }
  | { kind: "key"; key: string }
  | { kind: "scroll"; dir: "up" | "down" };

const WEB_AI_KEY_LABELS: Record<string, string> = {
  Enter: "⏎ Enter",
  Tab: "⇥ Tab",
  Escape: "Esc",
  Backspace: "⌫",
  Delete: "Del",
  Space: "Space",
  Up: "↑",
  Down: "↓",
  Left: "←",
  Right: "→",
  PageUp: "Page ↑",
  PageDown: "Page ↓",
  Home: "Home",
  End: "End",
};

function webAiBadgeText(badge: WebAiBadge): string {
  if (badge.kind === "typing") return t("board.webAi.typing");
  if (badge.kind === "key") return WEB_AI_KEY_LABELS[badge.key] ?? badge.key;
  return `${badge.dir === "up" ? "↑" : "↓"} ${t("board.webAi.scroll")}`;
}

/** Browser-style page zoom steps for web cards (kept in sync with main). */
const WEB_ZOOM_LEVELS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

function stepWebZoom(current: number, dir: 1 | -1): number {
  if (dir > 0) {
    return WEB_ZOOM_LEVELS.find((l) => l > current + 0.001) ?? WEB_ZOOM_LEVELS[WEB_ZOOM_LEVELS.length - 1];
  }
  const lower = [...WEB_ZOOM_LEVELS].reverse().find((l) => l < current - 0.001);
  return lower ?? WEB_ZOOM_LEVELS[0];
}

const PDF_W = 560;
const PDF_H = 720;
const WEB_W = 640;
const WEB_H = 460;
const TASK_W = 300;
const TASK_H = 148;
const CHIP_W = 200;
const CHIP_H = 36;
const ZOOM_ABS_MIN = 0.15;
const ZOOM_MAX = 4;
const ZOOM_BTN_STEP = 1.25;
const GRID_BASE = 24;
/**
 * Canvas bounds (Figma-style hard edge). Fixed presets, or "auto" which
 * grows right/bottom as cards move out (capped at 3xl). Nothing paints the
 * whole world anymore (links SVG covers only the cards), so big sizes are
 * cheap; the cap keeps minimap/zoom-out usable.
 */
export type FixedBoardSizeId = Exclude<BoardSizeId, "auto">;

export const BOARD_SIZE_PRESETS: Record<
  FixedBoardSizeId,
  { w: number; h: number; label: string }
> = {
  s: { w: 1800, h: 1200, label: "1800×1200" },
  m: { w: 2400, h: 1600, label: "2400×1600" },
  l: { w: 3000, h: 2000, label: "3000×2000" },
  xl: { w: 3600, h: 2400, label: "3600×2400" },
  "2xl": { w: 4800, h: 3200, label: "4800×3200" },
  "3xl": { w: 6000, h: 4000, label: "6000×4000" },
};

/** Smallest → largest; "auto" grows within [s, 3xl]. */
const FIXED_BOARD_SIZES: FixedBoardSizeId[] = ["s", "m", "l", "xl", "2xl", "3xl"];
/** Room auto mode keeps past the farthest card edge. */
const AUTO_BOARD_MARGIN = 320;

const WORLD = {
  x: 0,
  y: 0,
  w: BOARD_SIZE_PRESETS.m.w,
  h: BOARD_SIZE_PRESETS.m.h,
};

export function normalizeBoardSizeId(value: unknown): BoardSizeId {
  if (value === "auto") return "auto";
  if (typeof value === "string" && (FIXED_BOARD_SIZES as string[]).includes(value)) {
    return value as FixedBoardSizeId;
  }
  return "auto";
}

function wheelDeltaY(e: WheelEvent): number {
  let dy = e.deltaY;
  if (e.deltaMode === 1) dy *= 16;
  else if (e.deltaMode === 2) dy *= 800;
  return dy;
}

function cardScrollSurface(target: Element): HTMLElement | null {
  // Only real log/chat scroll regions — not the flow node strip (board pans).
  const flowOut = target.closest(".flow-step-out");
  if (flowOut instanceof HTMLElement) return flowOut;
  const flowInspect = target.closest(".flow-inspect-body");
  if (flowInspect instanceof HTMLElement) return flowInspect;
  const artifactBody = target.closest(".artifact-body");
  if (artifactBody instanceof HTMLElement) return artifactBody;
  const pdfBody = target.closest(".pdf-body, .pdf-side, .pdf-list");
  if (pdfBody instanceof HTMLElement) return pdfBody;
  const journalEdit =
    target.closest(".journal-editor-shell") ||
    target.closest(".journal-editor") ||
    target.closest(".ProseMirror.journal-prose");
  if (journalEdit instanceof HTMLElement) {
    const shell = journalEdit.classList.contains("journal-editor-shell")
      ? journalEdit
      : journalEdit.closest(".journal-editor-shell");
    if (shell instanceof HTMLElement) return shell;
    const host = journalEdit.classList.contains("journal-editor")
      ? journalEdit
      : journalEdit.closest(".journal-editor");
    if (host instanceof HTMLElement) return host;
    return journalEdit;
  }
  const journalBody = target.closest(".journal-body");
  if (journalBody instanceof HTMLElement) {
    const shell = journalBody.querySelector(".journal-editor-shell");
    if (shell instanceof HTMLElement) return shell;
    const editor = journalBody.querySelector(".journal-editor");
    if (editor instanceof HTMLElement) return editor;
  }
  // 보드 위 게임 창: 포커스된 창의 본문만 스크롤 (카드와 같은 규칙)
  const gameScroll = target.closest(".pt-win.is-focused .pt-root");
  if (gameScroll instanceof HTMLElement) return gameScroll;
  const term =
    target.closest(".xterm-viewport") ??
    target.closest(".xterm")?.querySelector(".xterm-viewport");
  return term instanceof HTMLElement ? term : null;
}

/** True when `el` can still move in the wheel's vertical direction. */
function canScrollVertically(el: HTMLElement, dy: number): boolean {
  const oy = getComputedStyle(el).overflowY;
  // xterm-viewport may report overflow as "hidden" while still scrolling.
  // Textareas sometimes report overflowY as "" / "visible" in Chromium
  // even with overflow:auto in CSS — still treat them as scroll surfaces.
  const isXtermViewport = el.classList.contains("xterm-viewport");
  const isTextarea = el instanceof HTMLTextAreaElement;
  if (
    !isXtermViewport &&
    !isTextarea &&
    oy !== "auto" &&
    oy !== "scroll" &&
    oy !== "overlay"
  ) {
    return false;
  }
  const max = el.scrollHeight - el.clientHeight;
  if (max <= 1) return false;
  if (dy < 0) return el.scrollTop > 0;
  if (dy > 0) return el.scrollTop < max - 1;
  return false;
}

type MapFrame = {
  worldX: number;
  worldY: number;
  scale: number;
  ox: number;
  oy: number;
};

/** Lightweight note formatting: a leading [tag] becomes a heading, "- " / "· " lines become a list. */
function renderRichNote(el: HTMLElement, text: string): void {
  el.replaceChildren();
  let list: HTMLUListElement | null = null;
  let first = true;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      list = null;
      continue;
    }
    const bullet = /^[-·•*]\s+(.*)$/.exec(line);
    if (bullet) {
      if (!list) {
        list = document.createElement("ul");
        list.className = "pdf-rich-list";
        el.append(list);
      }
      const li = document.createElement("li");
      li.textContent = bullet[1];
      list.append(li);
      first = false;
      continue;
    }
    list = null;
    const p = document.createElement("p");
    const tag = first ? /^\[([^\]]{1,40})\]\s*(.*)$/.exec(line) : null;
    if (tag) {
      const b = document.createElement("strong");
      b.className = "pdf-rich-tag";
      b.textContent = tag[1];
      p.append(b);
      if (tag[2]) p.append(document.createTextNode(tag[2]));
    } else {
      p.textContent = line;
    }
    el.append(p);
    first = false;
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    el.isContentEditable
  );
}

function cardTitle(card: BoardCard): string {
  if (
    card.kind === "terminal" ||
    card.kind === "claude" ||
    card.kind === "artifact" ||
    card.kind === "journal" ||
    card.kind === "web" ||
    card.kind === "pdf" ||
    card.kind === "task"
  ) {
    return card.title;
  }
  return card.title || "Flow";
}

function cardSize(card: BoardCard): { w: number; h: number } {
  if (
    ((card.kind === "terminal" || card.kind === "claude") &&
      card.minimized) ||
    (card.kind === "artifact" && card.minimized) ||
    (card.kind === "journal" && card.minimized) ||
    (card.kind === "web" && card.minimized) ||
    (card.kind === "pdf" && card.minimized)
  ) {
    return { w: CHIP_W, h: CHIP_H };
  }
  return { w: card.w, h: card.h };
}

function isMinimizedCard(card: BoardCard): boolean {
  return (
    (isPtyCard(card) && Boolean(card.minimized)) ||
    (card.kind === "artifact" && Boolean(card.minimized)) ||
    (card.kind === "journal" && Boolean(card.minimized)) ||
    (card.kind === "web" && Boolean(card.minimized)) ||
    (card.kind === "pdf" && Boolean(card.minimized))
  );
}

function normalizeCwdKey(cwd: string): string {
  return cwd.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
}

function normalizeArtifactPath(path: string): string {
  return path.replace(/\\/g, "/");
}

function sameCwdPath(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false;
  return normalizeCwdKey(a) === normalizeCwdKey(b);
}

export function createBoardPane(
  root: HTMLElement,
  handlers: BoardPaneHandlers
): BoardPane {
  let cards: BoardCard[] = [];
  let focus: BoardFocus = null;
  let zCounter = 1;
  let boardSelf: BoardPane | null = null;
  const cardEls = new Map<string, HTMLElement>();
  /** Web card id → Claude web control hooks (permission, overlay, cursor). */
  const webAiHooks = new Map<
    string,
    {
      setAllowed: (allowed: boolean) => void;
      active: () => void;
      cursor: (
        x: number | null,
        y: number | null,
        click: boolean,
        badge?: WebAiBadge
      ) => void;
      scan: () => void;
      navigate: (url: string) => void;
      /** Claude 카드에 연결 + AI 제어 켜기 (드롭) */
      link: (sourceCardId: string) => void;
    }
  >();
  /** Web card id → its webview + a hook to reflect zoom changed in the guest. */
  const webZoomSync = new Map<
    string,
    { view: { getWebContentsId: () => number; isConnected: boolean }; apply: (f: number) => void }
  >();
  const journalEditors = new Map<string, JournalEditorController>();
  /** PDF card id → live viewer (pdf.js) + last selection, for pdf_view. */
  const pdfViewers = new Map<
    string,
    {
      viewer: PdfViewer;
      /** Live selection (cleared when the user clicks elsewhere). */
      selection: PdfSelection | null;
      /** Last selection sent with "Claude에게" — pdf_view keeps showing it. */
      shared?: PdfSelection;
    }
  >();
  /** PDF card id → card-level actions for Claude's pdf_* tools. */
  const pdfCardHooks = new Map<
    string,
    {
      setNotes: (notes: PdfCardNote[]) => void;
      setRefs: (refs: PdfCardRef[]) => void;
      selectRef: (id: string) => Promise<void>;
      compare: (oldPath: string) => Promise<{ text?: string; error?: string }>;
      setSidebar: (open: boolean) => void;
    }
  >();
  /** PDF card id → send the picked selection to its linked Claude (chip click or drop). */
  const pdfQuoteSenders = new Map<string, () => void>();
  /** PDF card id → zoom by factor (pinch / ctrl+wheel inside the page). */
  const pdfZoomHooks = new Map<string, (factor: number) => void>();
  /** Flush a journal card's debounced body save (close / unload). */
  const journalFlushers = new Map<string, () => void>();
  window.addEventListener("beforeunload", () => {
    for (const flush of journalFlushers.values()) flush();
  });
  let camera: BoardCamera = { x: 0, y: 0, zoom: 1 };
  /** Card id → its rect before a header double-click maximized it. */
  const maximizedCards = new Map<
    string,
    {
      prev: { x: number; y: number; w: number; h: number };
      at: { x: number; y: number; w: number; h: number };
      camera: BoardCamera;
    }
  >();
  let boardSizeId: BoardSizeId = "auto";
  let spaceHeld = false;
  function setSpaceHeld(on: boolean): void {
    if (on && viewLocked) return;
    spaceHeld = on;
    viewport.classList.toggle("is-space", on);
  }
  let panning = false;
  /** When true, pan/zoom (trackpad, Space-drag, minimap, shortcuts) are frozen. */
  let viewLocked = false;
  /** Active fill/fit packing — relayout when the viewport size changes. */
  let tileLayoutMode: "fill" | "fit" | null = null;
  /** When set, fill/fit only packs these PTY cards (cwd gather). */
  let tileCardIds: Set<string> | null = null;
  /** Fit relative to the current view position instead of the board origin. */
  let tileKeepView = false;
  let tileRelayoutRaf = 0;
  let tileSettleTimer: number | undefined;
  let lastTileViewport = { w: 0, h: 0 };
  let mapFrame: MapFrame = { worldX: 0, worldY: 0, scale: 1, ox: 0, oy: 0 };
  let mapCollapsed = false;
  let minimapDirty = true;
  const UNSEEN = ["is-unseen-done", "is-unseen-error", "is-unseen-waiting"];
  let persistTimer: number | null = null;
  let overflowMenuEl: HTMLDivElement | null = null;
  /** Chip a card chrome menu hangs from; the menu follows it when the board moves. */
  let chromeMenuAnchor: HTMLElement | null = null;
  const editTracker = createEditTracker();
  /** "file|otherId" pairs already announced, so each conflict toasts once. */
  const announcedConflicts = new Set<string>();
  /** Every file each Claude card edited while Drift was running, newest last. */
  const claudeEditedFiles = new Map<string, Map<string, string>>();

  function closeTerminalOverflowMenu(): void {
    overflowMenuEl?.remove();
    overflowMenuEl = null;
    chromeMenuAnchor?.setAttribute("aria-expanded", "false");
    chromeMenuAnchor = null;
    document.querySelectorAll(".claude-picker-flyout").forEach((n) => n.remove());
    document.removeEventListener("pointerdown", onOverflowOutside, true);
    document.removeEventListener("keydown", onOverflowKeydown, true);
  }

  function onOverflowOutside(e: PointerEvent): void {
    const t = e.target as Node | null;
    if (!t) return;
    if (overflowMenuEl?.contains(t)) return;
    if (t instanceof Element && t.closest(".claude-picker-flyout")) return;
    if (
      t instanceof Element &&
      (t.closest(".board-card-more") ||
        t.closest("[data-claude-mode]") ||
        t.closest("[data-claude-model]") ||
        t.closest("[data-gemini-slow]") ||
        t.closest("[data-claude-conflict]") ||
        t.closest("[data-claude-usage]") ||
        t.closest("[data-claude-git]"))
    ) {
      return;
    }
    closeTerminalOverflowMenu();
  }

  function onOverflowKeydown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      const fly = document.querySelector(".claude-picker-flyout");
      if (fly) {
        fly.remove();
        return;
      }
      closeTerminalOverflowMenu();
    }
  }

  function openInRowHtml(): string {
    const { targets, defaultId } = handlers.getOpenInTargets();
    const main = targets.find((x) => x.id === defaultId) ?? targets[0];
    if (!main) return "";
    const label = t("board.menu.openIn", { app: main.name });
    const more =
      targets.length > 1
        ? `<button type="button" class="board-overflow-more" data-open-in-more aria-haspopup="menu" title="${t("board.menu.openInOther")}" aria-label="${t("board.menu.openInOther")}">${icons.chevronRight(12)}</button>`
        : "";
    return `
      <div class="board-overflow-split">
        <button type="button" class="board-overflow-item" role="menuitem" data-open-in="${escapeHtml(main.id)}">
          <span class="board-overflow-ico" aria-hidden="true">${openInIconHtml(main)}</span>
          <span class="board-overflow-label">${escapeHtml(label)}</span>
        </button>${more}
      </div>`;
  }

  /** Chevron next to "Open in …" shows every installed editor in a flyout. */
  function wireOpenInFlyout(menu: HTMLElement, tabId: string): void {
    const pick = (id: string | undefined) => {
      if (!id) return;
      closeTerminalOverflowMenu();
      handlers.onTerminalOpenIn(tabId, id);
    };
    menu.querySelector("[data-open-in]")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      pick((e.currentTarget as HTMLElement).dataset.openIn);
    });
    const moreBtn = menu.querySelector("[data-open-in-more]") as HTMLElement | null;
    if (!moreBtn) return;
    let closeTimer: number | undefined;
    const clearClose = () => {
      if (closeTimer !== undefined) window.clearTimeout(closeTimer);
      closeTimer = undefined;
    };
    const closeFly = () => {
      clearClose();
      document.querySelectorAll(".claude-picker-flyout").forEach((n) => n.remove());
      moreBtn.classList.remove("is-open");
    };
    const scheduleClose = () => {
      clearClose();
      closeTimer = window.setTimeout(closeFly, 280);
    };
    const openFly = () => {
      clearClose();
      if (document.querySelector(".open-in-flyout")) return;
      closeFly();
      const { targets, defaultId } = handlers.getOpenInTargets();
      moreBtn.classList.add("is-open");
      const fly = document.createElement("div");
      fly.className =
        "board-overflow-menu claude-picker-flyout open-in-flyout";
      fly.setAttribute("role", "menu");
      fly.innerHTML = targets
        .map(
          (x, i) => `
        ${i === targets.length - 1 && i > 0 ? `<div class="board-overflow-sep" role="separator"></div>` : ""}
        <button type="button" class="board-overflow-item${x.id === defaultId ? " is-active" : ""}" role="menuitem" data-open-in="${escapeHtml(x.id)}">
          <span class="board-overflow-ico" aria-hidden="true">${openInIconHtml(x)}</span>
          <span class="board-overflow-label">${escapeHtml(x.name)}</span>
        </button>`
        )
        .join("");
      document.body.append(fly);
      const parentRect = menu.getBoundingClientRect();
      const btnRect = moreBtn.getBoundingClientRect();
      const fw = fly.offsetWidth;
      const fh = fly.offsetHeight;
      let left = parentRect.right - 2;
      if (left + fw > window.innerWidth - 8) {
        left = Math.max(8, parentRect.left - fw + 2);
      }
      const top = Math.max(8, Math.min(btnRect.top - 4, window.innerHeight - fh - 8));
      fly.style.left = `${left}px`;
      fly.style.top = `${top}px`;
      fly.addEventListener("pointerenter", clearClose);
      fly.addEventListener("pointerleave", scheduleClose);
      fly.addEventListener("pointerdown", (ev) => ev.stopPropagation());
      fly.addEventListener("click", (ev) => {
        const b = (ev.target as HTMLElement).closest("[data-open-in]") as HTMLElement | null;
        if (b) pick(b.dataset.openIn);
      });
    };
    moreBtn.addEventListener("pointerenter", openFly);
    moreBtn.addEventListener("pointerleave", (e) => {
      const to = e.relatedTarget;
      if (to instanceof Element && to.closest(".open-in-flyout")) {
        clearClose();
        return;
      }
      scheduleClose();
    });
    moreBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openFly();
    });
  }

  function openTerminalOverflowMenu(
    anchor: HTMLElement,
    tabId: string
  ): void {
    closeTerminalOverflowMenu();
    const menu = document.createElement("div");
    menu.className = "board-overflow-menu";
    menu.setAttribute("role", "menu");
    menu.innerHTML = `
      <div class="board-overflow-caption">${t("board.menu.newSession")}</div>
      <div class="agent-pick" role="group" aria-label="${t("board.menu.newSession")}">
        ${TERMINAL_AGENT_ITEMS.map(
          (a) => `
        <button type="button" class="agent-pick-item" role="menuitem" data-action="${a.id}" data-agent="${a.id.replace("open-", "")}" title="${t(a.titleKey)}">
          <span class="agent-pick-ico crew-ch" data-s="calm" aria-hidden="true">${mascotSvg(a.agent)}</span>
          <span>${a.name}</span>
        </button>`
        ).join("")}
      </div>
      <div class="board-overflow-sep" role="separator"></div>
      ${TERMINAL_OVERFLOW_ITEMS.map(
        (item) => `
      <button type="button" class="board-overflow-item" role="menuitem" data-action="${item.id}">
        <span class="board-overflow-ico" aria-hidden="true">${item.icon(14)}</span>
        <span class="board-overflow-label">${t(item.labelKey)}</span>
      </button>`
      ).join("")}
      ${openInRowHtml()}`;
    document.body.append(menu);
    overflowMenuEl = menu;
    wireOpenInFlyout(menu, tabId);

    const rect = anchor.getBoundingClientRect();
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    let left = rect.right - mw;
    let top = rect.bottom + 4;
    left = Math.max(8, Math.min(left, window.innerWidth - mw - 8));
    if (top + mh > window.innerHeight - 8) {
      top = Math.max(8, rect.top - mh - 4);
    }
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    menu.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest(
        "[data-action]"
      ) as HTMLButtonElement | null;
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const action = btn.dataset.action as TerminalOverflowAction | undefined;
      closeTerminalOverflowMenu();
      if (action === "gather-cwd" || action === "fit-cwd") {
        const owner = cards.find(
          (c): c is TerminalCard => c.kind === "terminal" && c.tabId === tabId
        );
        if (owner) {
          if (action === "fit-cwd") gatherCwdPair(owner.id);
          else gatherCwdLinkedRow(owner.id);
        }
        return;
      }
      if (
        action === "open-claude" ||
        action === "open-codex" ||
        action === "open-gemini"
      ) {
        handlers.onTerminalOverflowAction(tabId, action);
      }
    });

    document.addEventListener("pointerdown", onOverflowOutside, true);
    document.addEventListener("keydown", onOverflowKeydown, true);
  }

  root.innerHTML = `
    <p class="board-none hidden" data-i18n="board.empty"></p>
    <div class="board-viewport" id="board-viewport" tabindex="-1">
      <div class="board-grid" id="board-grid" aria-hidden="true"></div>
      <div class="board-surface" id="board-surface">
        <svg class="board-links" id="board-links" aria-hidden="true"></svg>
        <canvas class="board-flow" id="board-flow" aria-hidden="true"></canvas>
      </div>
      <div class="board-chrome" id="board-chrome">
        <div class="board-tools-hud" id="board-tools-hud" role="group" aria-label="Board tools">
          <div class="board-cursor-wrap">
            <button type="button" class="icon ghost" id="btn-board-cursor" title="${t("board.cursorTool")}" aria-label="${t("board.cursorTool")}" aria-haspopup="menu" aria-expanded="false"></button>
            <div class="board-cursor-pop" id="board-cursor-pop" role="menu" hidden>
              <button type="button" class="icon ghost" data-tool="hand" role="menuitemradio" title="${t("board.toolHand")}" aria-label="${t("board.toolHand")}">${icons.hand(14)}</button>
              <button type="button" class="icon ghost" data-tool="select" role="menuitemradio" title="${t("board.toolSelect")}" aria-label="${t("board.toolSelect")}">${icons.pointer(14)}</button>
            </div>
          </div>
          <span class="board-tools-sep" aria-hidden="true"></span>
          <div class="board-add-wrap">
            <button type="button" class="icon ghost" id="btn-board-add" title="${t("board.addWeb")}" aria-label="${t("board.addWeb")}" aria-haspopup="dialog" aria-expanded="false">${icons.plus(14)}</button>
            <form class="board-add-pop" id="board-add-pop" hidden>
              <input type="text" class="board-add-input" id="board-add-input" spellcheck="false" autocomplete="off" placeholder="${t("board.web.address")}" aria-label="${t("board.web.address")}" />
            </form>
          </div>
          <button type="button" class="icon ghost" id="btn-board-arrange" data-i18n-title="board.arrange" data-shortcut="arrange-cards" title="${labelWithChord(t("board.arrange"), "arrange-cards")}" aria-label="${labelWithChord(t("board.arrange"), "arrange-cards")}">${icons.arrange(14)}</button>
          <button type="button" class="icon ghost" id="btn-board-tile-fit" data-i18n-title="board.tileFit" data-shortcut="tile-fit" title="${labelWithChord(t("board.tileFit"), "tile-fit")}" aria-label="${labelWithChord(t("board.tileFit"), "tile-fit")}">${icons.tileFit(14)}</button>
          <button type="button" class="icon ghost" id="btn-board-lock" data-i18n-title="board.lockView" title="${t("board.lockView")}" aria-label="${t("board.lockView")}" aria-pressed="false">${icons.lockView(14)}</button>
          <button type="button" class="icon ghost" id="btn-board-broadcast" data-i18n-title="board.broadcast" data-shortcut="broadcast" title="${labelWithChord(t("board.broadcast"), "broadcast")}" aria-label="${labelWithChord(t("board.broadcast"), "broadcast")}" aria-pressed="false">${icons.broadcast(14)}</button>
        </div>
        <aside class="board-minimap" id="board-minimap" aria-label="${t("board.minimap")}">
          <header class="board-minimap-head">
            <span class="board-minimap-title" data-i18n="board.minimap">Map</span>
            <div class="board-minimap-actions">
              <button type="button" class="icon ghost" id="btn-board-map-toggle" data-i18n-title="board.minimapToggle" title="Toggle map">${icons.chevronDown(12)}</button>
            </div>
          </header>
          <div class="board-minimap-body" id="board-minimap-body">
            <div class="board-minimap-world" id="board-minimap-world"></div>
            <div class="board-minimap-view" id="board-minimap-view"></div>
          </div>
          <div class="board-minimap-zoom" role="group" aria-label="Zoom">
            <button type="button" class="icon ghost" id="btn-board-zoom-out" data-i18n-title="board.zoomOut" title="Zoom out">${icons.zoomOut(14)}</button>
            <button type="button" class="board-zoom-label" id="btn-board-zoom-reset" data-i18n-title="board.zoomReset" title="Reset zoom">100%</button>
            <button type="button" class="icon ghost" id="btn-board-zoom-in" data-i18n-title="board.zoomIn" title="Zoom in">${icons.zoomIn(14)}</button>
          </div>
        </aside>
      </div>
    </div>
  `;

  const viewport = root.querySelector("#board-viewport") as HTMLElement;
  const grid = root.querySelector("#board-grid") as HTMLElement;
  const surface = root.querySelector("#board-surface") as HTMLElement;
  const linksSvg = root.querySelector("#board-links") as SVGSVGElement;
  const flowCanvas = root.querySelector("#board-flow") as HTMLCanvasElement;

  /** Browser focus/scrollIntoView can shift overflow:hidden viewports. */
  function pinBoardViewportScroll(): void {
    if (viewport.scrollTop) viewport.scrollTop = 0;
    if (viewport.scrollLeft) viewport.scrollLeft = 0;
    if (root.scrollTop) root.scrollTop = 0;
    if (root.scrollLeft) root.scrollLeft = 0;
  }
  viewport.addEventListener("scroll", pinBoardViewportScroll, {
    passive: true,
  });
  root.addEventListener("scroll", pinBoardViewportScroll, { passive: true });
  const zoomLabel = root.querySelector(
    "#btn-board-zoom-reset"
  ) as HTMLButtonElement;
  const lockBtn = root.querySelector("#btn-board-lock") as HTMLButtonElement;
  const broadcastBtn = root.querySelector(
    "#btn-board-broadcast"
  ) as HTMLButtonElement;
  let broadcastActive = false;
  const broadcastMembers = new Set<string>();
  const zoomInBtn = root.querySelector(
    "#btn-board-zoom-in"
  ) as HTMLButtonElement;
  const zoomOutBtn = root.querySelector(
    "#btn-board-zoom-out"
  ) as HTMLButtonElement;
  const minimap = root.querySelector("#board-minimap") as HTMLElement;
  const minimapBody = root.querySelector("#board-minimap-body") as HTMLElement;
  const minimapWorld = root.querySelector(
    "#board-minimap-world"
  ) as HTMLElement;
  const minimapView = root.querySelector("#board-minimap-view") as HTMLElement;
  const mapToggleBtn = root.querySelector(
    "#btn-board-map-toggle"
  ) as HTMLButtonElement;

  function syncViewLockUi(): void {
    viewport.classList.toggle("is-view-locked", viewLocked);
    lockBtn.classList.toggle("is-active", viewLocked);
    lockBtn.setAttribute("aria-pressed", viewLocked ? "true" : "false");
    const label = viewLocked ? t("board.unlockView") : t("board.lockView");
    lockBtn.title = label;
    lockBtn.setAttribute("aria-label", label);
    lockBtn.setAttribute("data-i18n-title", viewLocked ? "board.unlockView" : "board.lockView");
    lockBtn.innerHTML = viewLocked ? icons.unlockView(14) : icons.lockView(14);
    for (const btn of [zoomInBtn, zoomOutBtn, zoomLabel]) {
      btn.disabled = viewLocked;
      btn.toggleAttribute("aria-disabled", viewLocked);
    }
  }

  function clearTileRelayoutSchedulers(): void {
    if (tileRelayoutRaf) {
      cancelAnimationFrame(tileRelayoutRaf);
      tileRelayoutRaf = 0;
    }
    if (tileSettleTimer != null) {
      window.clearTimeout(tileSettleTimer);
      tileSettleTimer = undefined;
    }
  }

  function setViewLocked(locked: boolean): void {
    if (!locked) {
      tileLayoutMode = null;
      tileCardIds = null;
      clearTileRelayoutSchedulers();
    }
    if (viewLocked === locked) {
      syncViewLockUi();
      return;
    }
    viewLocked = locked;
    if (locked) {
      panning = false;
      spaceHeld = false;
      viewport.classList.remove("is-panning", "is-space");
    }
    syncViewLockUi();
  }

  const roofProvider = () =>
    cards
      .filter((c) => isPtyExpanded(c))
      .map((c) => {
        const { w, h } = cardSize(c);
        return { id: c.id, x: c.x, y: c.y, w, h, z: c.z };
      });

  const snow: BoardSnow = createBoardSnow({
    viewport,
    world: WORLD,
    getCamera: () => camera,
    getRoofs: roofProvider,
  });

  const leaves: BoardLeaves = createBoardLeaves({
    viewport,
    world: WORLD,
    getCamera: () => camera,
    getRoofs: roofProvider,
  });

  const sakura: BoardSakura = createBoardSakura({
    viewport,
    world: WORLD,
    getCamera: () => camera,
    getRoofs: roofProvider,
  });

  const rain: BoardRain = createBoardRain({
    viewport,
    world: WORLD,
    getCamera: () => camera,
    getRoofs: roofProvider,
  });

  const fireflies: BoardFireflies = createBoardFireflies({
    viewport,
    world: WORLD,
    getCamera: () => camera,
    getRoofs: roofProvider,
  });

  function disableSeasonalExcept(
    keep: "snow" | "leaves" | "sakura" | "rain" | "fireflies" | null
  ): void {
    if (keep !== "snow") snow.setEnabled(false);
    if (keep !== "leaves") leaves.setEnabled(false);
    if (keep !== "sakura") sakura.setEnabled(false);
    if (keep !== "rain") rain.setEnabled(false);
    if (keep !== "fireflies") fireflies.setEnabled(false);
  }

  function nextZ(): number {
    // Stay above every live card — restored Claude/prompt z can outrun zCounter.
    let maxZ = zCounter;
    for (const c of cards) {
      if (c.z > maxZ) maxZ = c.z;
    }
    zCounter = maxZ + 1;
    return zCounter;
  }

  function syncEmpty(): void {}

  function cardRect(card: BoardCard): {
    x: number;
    y: number;
    w: number;
    h: number;
  } {
    const { w, h } = cardSize(card);
    return { x: card.x, y: card.y, w, h };
  }

  function linkAnchors(
    fromCard: BoardCard,
    toCard: BoardCard
  ): {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  } {
    const a = cardRect(fromCard);
    const b = cardRect(toCard);
    const acx = a.x + a.w / 2;
    const acy = a.y + a.h / 2;
    const bcx = b.x + b.w / 2;
    const bcy = b.y + b.h / 2;
    if (Math.abs(bcx - acx) >= Math.abs(bcy - acy)) {
      if (bcx >= acx) {
        return { x1: a.x + a.w, y1: acy, x2: b.x, y2: bcy };
      }
      return { x1: a.x, y1: acy, x2: b.x + b.w, y2: bcy };
    }
    if (bcy >= acy) {
      return { x1: acx, y1: a.y + a.h, x2: bcx, y2: b.y };
    }
    return { x1: acx, y1: a.y, x2: bcx, y2: b.y + b.h };
  }

  /** Links where one card was built on another (key = "sourceId>targetId"). */
  type FlowPt = [number, number];
  const flowLinks: Array<{ key: string; p: [FlowPt, FlowPt, FlowPt, FlowPt] }> = [];
  type FlowParticle = {
    t: number;
    v: number;
    off: number;
    r: number;
    a: number;
    rev: boolean;
    px: number | null;
    py: number | null;
  };
  type FlowLinkState = {
    parts: FlowParticle[];
    glowEnd: number;
    glowStart: number;
    acc: number;
  };
  const flowState = new Map<string, FlowLinkState>();
  /** Active pulses: Claude is using the card right now. */
  const flowPulse = new Map<
    string,
    { reverse: boolean; until: number; rate?: number }
  >();
  /** One-off links (card → card handoff) that have no permanent line. */
  const flowTransient = new Map<string, { key: string; p: [FlowPt, FlowPt, FlowPt, FlowPt] }>();
  const FLOW_PULSE_MS = 1900;
  let flowRaf = 0;
  let flowTimer = 0;
  let flowLast = 0;
  let flowRgb: [number, number, number] = [217, 119, 87];
  let flowOrigin = { x: 0, y: 0, w: 1, h: 1 };

  function parseCssColor(v: string): [number, number, number] | null {
    const s = v.trim();
    const hex = /^#([0-9a-f]{6})$/i.exec(s);
    if (hex) {
      const n = parseInt(hex[1], 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    const rgb = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(s);
    return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
  }

  function bezierAt(p: FlowPt[], t: number): FlowPt {
    const u = 1 - t;
    return [
      u * u * u * p[0][0] + 3 * u * u * t * p[1][0] + 3 * u * t * t * p[2][0] + t * t * t * p[3][0],
      u * u * u * p[0][1] + 3 * u * u * t * p[1][1] + 3 * u * t * t * p[2][1] + t * t * t * p[3][1],
    ];
  }

  function bezierNormal(p: FlowPt[], t: number): FlowPt {
    const a = bezierAt(p, Math.max(0, t - 0.001));
    const b = bezierAt(p, Math.min(1, t + 0.001));
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1;
    return [-dy / l, dx / l];
  }

  function flowGauss(): number {
    return (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
  }

  function stopFlow(): void {
    if (flowRaf) cancelAnimationFrame(flowRaf);
    if (flowTimer) window.clearTimeout(flowTimer);
    flowRaf = 0;
    flowTimer = 0;
    const ctx = flowCanvas.getContext("2d");
    ctx?.setTransform(1, 0, 0, 1, 0, 0);
    ctx?.clearRect(0, 0, flowCanvas.width, flowCanvas.height);
  }

  function startFlow(): void {
    if (flowRaf || flowTimer) return;
    flowLast = performance.now();
    flowRaf = requestAnimationFrame(drawFlow);
  }

  /**
   * Claude just used a card that was built on it (read a PDF, looked at a
   * web page…). Particles pour from that card into Claude for reads, and from
   * Claude into the card for things it does to it (marking, clicking).
   */
  function pulseAiActivity(fromCardId: string, tool: string, hint?: string): void {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const kind = tool.startsWith("pdf_") ? "pdf" : tool.startsWith("web_") ? "web" : null;
    if (!kind) return;
    const reverse = !/^(pdf_(annotate|goto|locate|clear|refs)|web_(open|click|type|key|scroll))$/.test(tool);
    let targets = cards.filter(
      (c) => c.kind === kind && !c.minimized && "sourceCardId" in c && c.sourceCardId === fromCardId
    );
    const h = (hint || "").trim().toLowerCase();
    if (h && targets.length > 1) {
      const named = targets.filter(
        (c) =>
          c.id.toLowerCase() === h ||
          String((c as { title?: string }).title || "").toLowerCase().includes(h)
      );
      if (named.length) targets = named;
    }
    for (const c of targets) {
      flowPulse.set(`${fromCardId}>${c.id}`, {
        reverse,
        until: performance.now() + FLOW_PULSE_MS,
      });
    }
    if (targets.length) startFlow();
  }

  function pulseHandoff(fromCardId: string, toCardId: string): void {
    const a = cards.find((c) => c.id === fromCardId);
    const b = cards.find((c) => c.id === toCardId);
    if (!a || !b || a.id === b.id) return;
    const rcv = cardEls.get(b.id);
    if (rcv) {
      rcv.classList.remove("is-received");
      void rcv.offsetWidth;
      rcv.classList.add("is-received");
      window.setTimeout(() => rcv.classList.remove("is-received"), 1400);
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const { x1, y1, x2, y2 } = linkAnchors(a, b);
    const dx = Math.max(48, Math.abs(x2 - x1) * 0.45);
    const dy = Math.max(48, Math.abs(y2 - y1) * 0.45);
    const horizontal = Math.abs(x2 - x1) >= Math.abs(y2 - y1);
    const sx = Math.sign(x2 - x1 || 1);
    const sy = Math.sign(y2 - y1 || 1);
    const key = `h:${fromCardId}>${toCardId}`;
    flowTransient.set(key, {
      key,
      p: [
        [x1, y1],
        [horizontal ? x1 + sx * dx : x1, horizontal ? y1 : y1 + sy * dy],
        [horizontal ? x2 - sx * dx : x2, horizontal ? y2 : y2 - sy * dy],
        [x2, y2],
      ],
    });
    flowPulse.set(key, { reverse: false, until: performance.now() + 750, rate: 110 });
    startFlow();
  }

  /** Particles streaming between a card and the Claude card that uses it. */
  function drawFlow(now: number): void {
    flowRaf = 0;
    if (!root.isConnected) return;
    if (document.hidden || root.offsetParent === null) {
      flowPulse.clear();
      flowState.clear();
      return;
    }
    const dt = Math.min(0.05, (now - flowLast) / 1000);
    flowLast = now;
    const dpr = window.devicePixelRatio || 1;
    const maxSide = Math.max(flowOrigin.w, flowOrigin.h, 1);
    const bs = Math.min(Math.max(camera.zoom * dpr, 0.75), 2, 4096 / maxSide);
    const bw = Math.max(1, Math.round(flowOrigin.w * bs));
    const bh = Math.max(1, Math.round(flowOrigin.h * bs));
    if (flowCanvas.width !== bw || flowCanvas.height !== bh) {
      flowCanvas.width = bw;
      flowCanvas.height = bh;
    }
    const ctx = flowCanvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, bw, bh);
    ctx.setTransform(bs, 0, 0, bs, -flowOrigin.x * bs, -flowOrigin.y * bs);
    const rgb = flowRgb.join(",");
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    let busy = false;
    for (const link of [...flowLinks, ...flowTransient.values()]) {
      const pulse = flowPulse.get(link.key);
      let st = flowState.get(link.key);
      if (!st && !pulse) continue;
      if (!st) {
        st = { parts: [], glowEnd: 0, glowStart: 0, acc: 0 };
        flowState.set(link.key, st);
      }
      const p = link.p;
      if (link.key.startsWith("h:") && pulse && now < pulse.until + 400) {
        // Faint wire for the duration of a handoff, so the burst has a path.
        ctx.globalCompositeOperation = "source-over";
        const fade = Math.min(1, (pulse.until + 400 - now) / 400);
        ctx.strokeStyle = `rgba(${rgb},${0.22 * fade})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(p[0][0], p[0][1]);
        ctx.bezierCurveTo(p[1][0], p[1][1], p[2][0], p[2][1], p[3][0], p[3][1]);
        ctx.stroke();
        ctx.globalCompositeOperation = "lighter";
      }
      if (pulse && now < pulse.until) {
        // Ease the stream out over the last half second.
        const ease = Math.min(1, (pulse.until - now) / 500);
        st.acc += dt * (pulse.rate ?? 46) * ease;
        while (st.acc >= 1) {
          st.acc -= 1;
          st.parts.push({
            t: 0,
            v: 0.28 + Math.random() * 0.22,
            off: flowGauss() * 15,
            r: 0.8 + Math.random() * 1.1,
            a: 0.5 + Math.random() * 0.5,
            rev: pulse.reverse,
            px: null,
            py: null,
          });
        }
      }
      for (let i = st.parts.length - 1; i >= 0; i--) {
        const q = st.parts[i];
        q.t += q.v * dt * (0.55 + q.t * 1.5);
        if (q.t >= 1) {
          if (q.rev) st.glowStart = Math.min(1, st.glowStart + 0.07);
          else st.glowEnd = Math.min(1, st.glowEnd + 0.07);
          st.parts.splice(i, 1);
          continue;
        }
        const s = q.rev ? 1 - q.t : q.t;
        const f = Math.pow(1 - q.t, 1.6);
        const n = bezierNormal(p, s);
        const c = bezierAt(p, s);
        const x = c[0] + n[0] * q.off * f;
        const y = c[1] + n[1] * q.off * f;
        const fade = Math.min(1, q.t / 0.12) * q.a;
        const sz = q.r * (1 + q.t * 0.6);
        if (q.px != null && q.py != null) {
          ctx.strokeStyle = `rgba(${rgb},${0.55 * fade})`;
          ctx.lineWidth = sz * 1.6;
          ctx.beginPath();
          ctx.moveTo(q.px, q.py);
          ctx.lineTo(x, y);
          ctx.stroke();
        }
        ctx.fillStyle = `rgba(255,226,208,${0.9 * fade})`;
        ctx.beginPath();
        ctx.arc(x, y, sz * 0.7, 0, Math.PI * 2);
        ctx.fill();
        q.px = x;
        q.py = y;
      }
      st.glowEnd *= Math.pow(0.02, dt);
      st.glowStart *= Math.pow(0.02, dt);
      for (const [g, e] of [
        [st.glowEnd, p[3]],
        [st.glowStart, p[0]],
      ] as Array<[number, FlowPt]>) {
        if (g < 0.01) continue;
        const R = 24 + g * 22;
        const rg = ctx.createRadialGradient(e[0], e[1], 0, e[0], e[1], R);
        rg.addColorStop(0, `rgba(${rgb},${g * 0.6})`);
        rg.addColorStop(1, `rgba(${rgb},0)`);
        ctx.fillStyle = rg;
        ctx.beginPath();
        ctx.arc(e[0], e[1], R, 0, Math.PI * 2);
        ctx.fill();
      }
      const emitting = pulse != null && now < pulse.until + (link.key.startsWith("h:") ? 400 : 0);
      if (emitting || st.parts.length > 0 || st.glowEnd > 0.01 || st.glowStart > 0.01) {
        busy = true;
      } else {
        flowState.delete(link.key);
        flowPulse.delete(link.key);
        flowTransient.delete(link.key);
      }
    }
    ctx.globalCompositeOperation = "source-over";
    if (busy) flowRaf = requestAnimationFrame(drawFlow);
    else stopFlow();
  }

  function pushBezierPath(
    parts: string[],
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    active: boolean,
    kind: "term" | "sub" | "cwd" | "web",
    flowKey: string | null = null
  ): void {
    const dx = Math.max(48, Math.abs(x2 - x1) * 0.45);
    const dy = Math.max(48, Math.abs(y2 - y1) * 0.45);
    const horizontal = Math.abs(x2 - x1) >= Math.abs(y2 - y1);
    const c1x = horizontal ? x1 + Math.sign(x2 - x1 || 1) * dx : x1;
    const c1y = horizontal ? y1 : y1 + Math.sign(y2 - y1 || 1) * dy;
    const c2x = horizontal ? x2 - Math.sign(x2 - x1 || 1) * dx : x2;
    const c2y = horizontal ? y2 : y2 - Math.sign(y2 - y1 || 1) * dy;
    const base =
      kind === "sub"
        ? "board-link board-link-sub"
        : kind === "cwd"
          ? "board-link board-link-cwd"
          : kind === "web"
            ? "board-link board-link-web"
            : "board-link";
    const cls = active ? `${base} is-active` : base;
    const dotExtra =
      kind === "sub"
        ? " is-sub"
        : kind === "cwd"
          ? " is-cwd"
          : kind === "web"
            ? " is-web"
            : "";
    const d = `M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}`;
    if (flowKey) {
      flowLinks.push({
        key: flowKey,
        p: [
          [x1, y1],
          [c1x, c1y],
          [c2x, c2y],
          [x2, y2],
        ],
      });
    }
    parts.push(
      `<path class="${cls}" d="${d}" />`,
      `<circle class="board-link-dot${active ? " is-active" : ""}${dotExtra}" cx="${x1}" cy="${y1}" r="3.5" />`,
      `<circle class="board-link-dot${active ? " is-active" : ""}${dotExtra}" cx="${x2}" cy="${y2}" r="3.5" />`
    );
  }

  function pushBezierLink(
    parts: string[],
    from: BoardCard,
    to: BoardCard,
    active: boolean,
    kind: "term" | "sub" | "cwd" | "web",
    flowKey: string | null = null
  ): void {
    const { x1, y1, x2, y2 } = linkAnchors(from, to);
    pushBezierPath(parts, x1, y1, x2, y2, active, kind, flowKey);
  }

  function cwdForPtyCard(card: BoardCard): string | null {
    if (card.kind === "terminal") {
      return handlers.getTabCwd?.(card.tabId) || null;
    }
    if (card.kind === "claude") return card.cwd || null;
    return null;
  }

  /** Soft partners for a terminal/Claude card (same cwd, opposite kind). */
  function findCwdPartners(card: BoardCard): Array<TerminalCard | ClaudeCard> {
    const cwd = cwdForPtyCard(card);
    if (!cwd) return [];
    if (card.kind === "terminal") {
      return cards.filter(
        (c): c is ClaudeCard =>
          c.kind === "claude" && sameCwdPath(c.cwd, cwd)
      );
    }
    if (card.kind === "claude") {
      return cards.filter(
        (c): c is TerminalCard =>
          c.kind === "terminal" &&
          sameCwdPath(handlers.getTabCwd?.(c.tabId), cwd)
      );
    }
    return [];
  }

  function cwdPairIds(focusCardId: string | undefined): Set<string> {
    const linked = new Set<string>();
    if (!focusCardId) return linked;
    const focused = cards.find((c) => c.id === focusCardId);
    if (!focused) return linked;
    for (const p of findCwdPartners(focused)) linked.add(p.id);
    return linked;
  }

  /** Show/hide the gather button when a soft path pair exists. */
  function syncCwdPairChrome(): void {
    for (const card of cards) {
      if (card.kind !== "terminal" && card.kind !== "claude") continue;
      const el = cardEls.get(card.id);
      if (!el) continue;
      const hasPair = findCwdPartners(card).length > 0;
      el.classList.toggle("has-cwd-pair", hasPair);
      const btn = el.querySelector(
        "[data-cwd-gather]"
      ) as HTMLButtonElement | null;
      if (btn) {
        btn.disabled = !hasPair;
        btn.title = t("board.gatherCwdPair.tip");
        btn.setAttribute("aria-label", t("board.gatherCwdPair"));
      }
    }
  }

  /** Every terminal + Claude sharing this card's cwd (including itself). */
  function findCwdGroup(card: BoardCard): PtyBoardCard[] {
    const cwd = cwdForPtyCard(card);
    if (!cwd) return [];
    return cards.filter((c): c is PtyBoardCard => {
      if (!isPtyCard(c)) return false;
      return sameCwdPath(cwdForPtyCard(c), cwd);
    });
  }

  /**
   * Gather same-folder terminal + Claude into an edge-to-edge viewport tile
   * and lock the view (same as Fill terminals, but only this cwd group).
   */
  function gatherCwdPair(cardId: string): void {
    const source = cards.find((c) => c.id === cardId);
    if (!source || (source.kind !== "terminal" && source.kind !== "claude")) {
      return;
    }
    // Only the cards linked to the source by the cwd connector lines
    // (opposite kind, same folder, not minimized), plus the source itself.
    const linked = findCwdPartners(source).filter((c) => !c.minimized);
    const group: PtyBoardCard[] = [source, ...linked];
    if (group.length < 2) return;

    for (const c of group) {
      if ("minimized" in c && c.minimized) c.minimized = false;
    }
    // Terminal left, Claude right: one row, side by side.
    group.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "terminal" ? -1 : 1;
      return a.z - b.z;
    });

    layoutOpenTerminals("fit", {
      ids: group.map((c) => c.id),
      keepView: true,
    });
    setFocus({ kind: source.kind, cardId: source.id, tabId: source.tabId });
    syncCwdPairChrome();
  }

  /**
   * Move linked same-folder cards into a plain row beside the source,
   * keeping their sizes. Does not lock or resize the view.
   */
  function gatherCwdLinkedRow(cardId: string): void {
    const source = cards.find((c) => c.id === cardId);
    if (!source || (source.kind !== "terminal" && source.kind !== "claude")) {
      return;
    }
    const linked = findCwdPartners(source).filter((c) => !c.minimized);
    const group: PtyBoardCard[] = [source, ...linked];
    if (group.length < 2) return;
    group.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "terminal" ? -1 : 1;
      return a.z - b.z;
    });
    const GAP = 16;
    let x = Math.min(...group.map((c) => c.x));
    for (const c of group) {
      c.x = x;
      c.y = source.y;
      clampCardInWorld(c);
      layoutCard(c);
      x = c.x + c.w + GAP;
    }
    updateLinks();
    markMinimapDirty();
    schedulePersist();
    setFocus({ kind: source.kind, cardId: source.id, tabId: source.tabId });
    syncCwdPairChrome();
  }

  /** World-space anchor on a flow step node (bottom-center), for inspect links. */
  function flowStepWorldAnchor(
    flow: FlowCard,
    stepId: string
  ): { x: number; y: number } | null {
    const el = cardEls.get(flow.id);
    if (!el) return null;
    const node = el.querySelector(
      `[data-step-id="${CSS.escape(stepId)}"]`
    ) as HTMLElement | null;
    if (!node) return null;
    const zoom = Math.max(0.01, camera.zoom);
    const cardScreen = el.getBoundingClientRect();
    const nodeScreen = node.getBoundingClientRect();
    const ox = (nodeScreen.left + nodeScreen.width / 2 - cardScreen.left) / zoom;
    const oy = (nodeScreen.bottom - cardScreen.top) / zoom;
    return { x: flow.x + ox, y: flow.y + oy };
  }

  function pushFlowInspectLink(
    parts: string[],
    flow: FlowCard,
    inspect: FlowInspectCard,
    active: boolean
  ): void {
    const from =
      flowStepWorldAnchor(flow, inspect.stepId) ||
      (() => {
        const a = cardRect(flow);
        return { x: a.x + a.w / 2, y: a.y + a.h / 2 };
      })();
    const b = cardRect(inspect);
    const bcx = b.x + b.w / 2;
    const bcy = b.y + b.h / 2;
    let x2: number;
    let y2: number;
    if (Math.abs(bcx - from.x) >= Math.abs(bcy - from.y)) {
      if (bcx >= from.x) {
        x2 = b.x;
        y2 = bcy;
      } else {
        x2 = b.x + b.w;
        y2 = bcy;
      }
    } else if (bcy >= from.y) {
      x2 = bcx;
      y2 = b.y;
    } else {
      x2 = bcx;
      y2 = b.y + b.h;
    }
    pushBezierPath(parts, from.x, from.y, x2, y2, active, "sub");
  }

  function updateLinks(): void {
    const cards = shownCards();
    // Only paint where cards (and so links) are — a world-sized SVG layer is
    // what blew Chromium's tile memory when zooming on big boards.
    const ext = contentExtents();
    const pad = 240;
    const lx = ext ? Math.floor(ext.minX - pad) : 0;
    const ly = ext ? Math.floor(ext.minY - pad) : 0;
    const lw = ext ? Math.ceil(ext.maxX - ext.minX + pad * 2) : 1;
    const lh = ext ? Math.ceil(ext.maxY - ext.minY + pad * 2) : 1;
    linksSvg.style.left = `${lx}px`;
    linksSvg.style.top = `${ly}px`;
    linksSvg.setAttribute("width", String(lw));
    linksSvg.setAttribute("height", String(lh));
    linksSvg.setAttribute("viewBox", `${lx} ${ly} ${lw} ${lh}`);

    const parts: string[] = [];
    flowLinks.length = 0;
    for (const inspect of cards) {
      if (inspect.kind !== "flowInspect") continue;
      const flow = cards.find(
        (c): c is FlowCard =>
          c.kind === "flow" && c.id === inspect.flowCardId
      );
      if (!flow) continue;
      const active =
        focus?.cardId === inspect.id ||
        focus?.cardId === flow.id ||
        Boolean(
          flow.steps?.some(
            (s) =>
              s.stepId === inspect.stepId &&
              (s.status === "running" || s.status === "waiting")
          )
        );
      pushFlowInspectLink(parts, flow, inspect, active);
    }
    // Soft path links: local terminal cwd ↔ Claude session cwd.
    for (const term of cards) {
      if (term.kind !== "terminal" || term.minimized) continue;
      const cwd = handlers.getTabCwd?.(term.tabId);
      if (!cwd) continue;
      for (const claude of cards) {
        if (claude.kind !== "claude" || claude.minimized) continue;
        if (!sameCwdPath(claude.cwd, cwd)) continue;
        const active =
          focus?.cardId === term.id ||
          focus?.cardId === claude.id ||
          (focus?.tabId === term.tabId && focus.kind === "terminal") ||
          (focus?.tabId === claude.tabId && focus.kind === "claude");
        pushBezierLink(parts, term, claude, active, "cwd");
      }
    }
    // Artifact sticky → source Claude/terminal card.
    for (const art of cards) {
      if (art.kind !== "artifact" || art.minimized || !art.sourceCardId) continue;
      const source = cards.find((c) => c.id === art.sourceCardId);
      if (!source) continue;
      if (
        (source.kind === "terminal" || source.kind === "claude") &&
        source.minimized
      ) {
        continue;
      }
      const active =
        focus?.cardId === art.id || focus?.cardId === source.id;
      pushBezierLink(parts, source, art, active, "cwd");
    }
    // Web card opened from a terminal/Claude card → soft provenance link.
    for (const web of cards) {
      if (web.kind !== "web" || web.minimized || !web.sourceCardId) continue;
      const source = cards.find((c) => c.id === web.sourceCardId);
      if (!source || source.id === web.id) continue;
      if (
        (source.kind === "terminal" || source.kind === "claude") &&
        source.minimized
      ) {
        continue;
      }
      const active =
        focus?.cardId === web.id || focus?.cardId === source.id;
      pushBezierLink(parts, source, web, active, "web", `${source.id}>${web.id}`);
    }
    // PDF card linked to a Claude card.
    for (const pdf of cards) {
      if (pdf.kind !== "pdf" || pdf.minimized || !pdf.sourceCardId) continue;
      const source = cards.find((c) => c.id === pdf.sourceCardId);
      if (!source || source.id === pdf.id) continue;
      if (
        (source.kind === "terminal" || source.kind === "claude") &&
        source.minimized
      ) {
        continue;
      }
      const active =
        focus?.cardId === pdf.id || focus?.cardId === source.id;
      pushBezierLink(parts, source, pdf, active, "term", `${source.id}>${pdf.id}`);
    }
    // Claude card created by another Claude card (session_create).
    for (const child of cards) {
      if (child.kind !== "claude" || child.minimized || !child.sourceCardId) continue;
      const source = cards.find((c) => c.id === child.sourceCardId);
      if (!source || source.id === child.id || source.kind !== "claude" || source.minimized) continue;
      const active = focus?.cardId === child.id || focus?.cardId === source.id;
      pushBezierLink(parts, source, child, active, "term");
    }
    // Personal AI tasks: instruction → subtasks → their sessions.
    for (const fam of handlers.getTaskFamilies?.() ?? []) {
      for (const l of fam.links) {
        const a = cards.find((c) => c.id === l.from);
        const b = cards.find((c) => c.id === l.to);
        if (!a || !b) continue;
        const active = l.active || focus?.cardId === a.id || focus?.cardId === b.id;
        pushBezierLink(parts, a, b, active, l.dep ? "cwd" : "sub");
      }
    }
    linksSvg.innerHTML = parts.join("");
    flowOrigin = { x: lx, y: ly, w: lw, h: lh };
    flowCanvas.style.left = `${lx}px`;
    flowCanvas.style.top = `${ly}px`;
    flowCanvas.style.width = `${lw}px`;
    flowCanvas.style.height = `${lh}px`;
    if (flowLinks.length > 0) {
      const col = parseCssColor(getComputedStyle(root).getPropertyValue("--claude"));
      if (col) flowRgb = col;
    } else {
      stopFlow();
      flowState.clear();
      flowPulse.clear();
      flowCanvas.width = 1;
      flowCanvas.height = 1;
    }
  }

  function schedulePersist(): void {
    if (persistTimer != null) window.clearTimeout(persistTimer);
    persistTimer = window.setTimeout(() => {
      persistTimer = null;
      handlers.onLayoutChange();
    }, 180);
  }

  /** Cards of other projects (setScope). */
  const elsewhere = new Set<string>();
  const shownCards = (): BoardCard[] => (elsewhere.size ? cards.filter((c) => !elsewhere.has(c.id)) : cards);
  let scopeKey: string | null = null;
  const CAMERAS_KEY = "drift.board.cameras";
  const cameras = ((): Record<string, { x: number; y: number; zoom: number }> => {
    try {
      return JSON.parse(localStorage.getItem(CAMERAS_KEY) ?? "{}") ?? {};
    } catch {
      return {};
    }
  })();
  function keepCamera(): void {
    if (scopeKey === null) return;
    cameras[scopeKey] = { ...camera };
    try {
      localStorage.setItem(CAMERAS_KEY, JSON.stringify(cameras));
    } catch {
      /* no storage */
    }
  }
  function setScope(key: string, shown: (card: BoardCard) => boolean): void {
    const next = new Set(cards.filter((c) => !shown(c)).map((c) => c.id));
    const moved = key !== scopeKey;
    if (!moved && next.size === elsewhere.size && [...next].every((id) => elsewhere.has(id))) return;
    if (moved) keepCamera();
    elsewhere.clear();
    for (const id of next) elsewhere.add(id);
    for (const [id, el] of cardEls) {
      el.classList.toggle("is-elsewhere", next.has(id));
      el.inert = next.has(id);
    }
    if (focus && next.has(focus.cardId)) setFocus(null);
    const first = scopeKey === null;
    scopeKey = key;
    const kept = cameras[key];
    // At launch the board's own saved view counts.
    if (moved && !first) {
      if (kept && Number.isFinite(kept.x + kept.y + kept.zoom)) {
        Object.assign(camera, { x: kept.x, y: kept.y, zoom: kept.zoom });
        applyCamera(true);
      } else if (shownCards().length) fitAll();
    }
    updateLinks();
    markMinimapDirty();
    updateMinimap();
  }

  function contentExtents(): {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  } | null {
    const cards = shownCards();
    if (cards.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const card of cards) {
      const { w, h } = cardSize(card);
      minX = Math.min(minX, card.x);
      minY = Math.min(minY, card.y);
      maxX = Math.max(maxX, card.x + w);
      maxY = Math.max(maxY, card.y + h);
    }
    return { minX, minY, maxX, maxY };
  }

  function contentBounds(): {
    x: number;
    y: number;
    w: number;
    h: number;
  } {
    const ext = contentExtents();
    if (!ext) {
      return { x: WORLD.x, y: WORLD.y, w: WORLD.w, h: WORLD.h };
    }
    const pad = 64;
    return {
      x: ext.minX - pad,
      y: ext.minY - pad,
      w: Math.max(320, ext.maxX - ext.minX + pad * 2),
      h: Math.max(240, ext.maxY - ext.minY + pad * 2),
    };
  }

  /**
   * Cover the viewport at min zoom (no letterbox margin outside the canvas).
   * max(vw/W, vh/H) → canvas always fills the screen when fully zoomed out.
   */
  function canvasMinZoom(): number {
    const vw = Math.max(1, viewport.clientWidth);
    const vh = Math.max(1, viewport.clientHeight);
    const cover = Math.max(vw / WORLD.w, vh / WORLD.h);
    return Math.max(ZOOM_ABS_MIN, cover);
  }

  function clampZoom(z: number): number {
    return clamp(z, canvasMinZoom(), ZOOM_MAX);
  }

  /** Hard stop at canvas edges — same idea as Figma's ±65k wall. */
  // Reading clientWidth right after writing transform forces a layout every
  // pan frame; keep the size cached and refresh it on resize.
  let vpW = 0;
  let vpH = 0;
  new ResizeObserver(() => {
    vpW = viewport.clientWidth;
    vpH = viewport.clientHeight;
  }).observe(viewport);
  function clampCamera(): void {
    const vw = vpW || viewport.clientWidth || 1;
    const vh = vpH || viewport.clientHeight || 1;
    const viewW = vw / camera.zoom;
    const viewH = vh / camera.zoom;

    let viewLeft = -camera.x / camera.zoom;
    let viewTop = -camera.y / camera.zoom;

    // With canvasMinZoom, view should not exceed the world; keep a safe branch anyway.
    if (viewW >= WORLD.w - 0.5) {
      viewLeft = WORLD.x + (WORLD.w - viewW) / 2;
    } else {
      viewLeft = clamp(viewLeft, WORLD.x, WORLD.x + WORLD.w - viewW);
    }
    if (viewH >= WORLD.h - 0.5) {
      viewTop = WORLD.y + (WORLD.h - viewH) / 2;
    } else {
      viewTop = clamp(viewTop, WORLD.y, WORLD.y + WORLD.h - viewH);
    }

    camera.x = -viewLeft * camera.zoom;
    camera.y = -viewTop * camera.zoom;
  }

  function clampCardInWorld(card: BoardCard): void {
    const { w, h } = cardSize(card);
    if (boardSizeId === "auto") growAutoWorld(card.x + w, card.y + h);
    card.x = clamp(card.x, WORLD.x, WORLD.x + WORLD.w - w);
    card.y = clamp(card.y, WORLD.y, WORLD.y + WORLD.h - h);
  }

  /** Auto mode: extend right/bottom so (right, bottom) fits, up to 3xl. */
  function growAutoWorld(right: number, bottom: number): void {
    const cap = BOARD_SIZE_PRESETS["3xl"];
    const w = Math.min(cap.w, Math.max(WORLD.w, Math.ceil(right + AUTO_BOARD_MARGIN)));
    const h = Math.min(cap.h, Math.max(WORLD.h, Math.ceil(bottom + AUTO_BOARD_MARGIN)));
    if (w === WORLD.w && h === WORLD.h) return;
    WORLD.w = w;
    WORLD.h = h;
    markMinimapDirty();
  }

  /** Auto mode size that fits the given extent (or the cards), within [s, 3xl]. */
  function autoWorldDims(need?: { w: number; h: number }): { w: number; h: number } {
    const min = BOARD_SIZE_PRESETS.s;
    const cap = BOARD_SIZE_PRESETS["3xl"];
    const ext = contentExtents();
    const needW = need?.w ?? (ext ? ext.maxX + AUTO_BOARD_MARGIN : 0);
    const needH = need?.h ?? (ext ? ext.maxY + AUTO_BOARD_MARGIN : 0);
    return {
      w: Math.min(cap.w, Math.max(min.w, Math.ceil(needW))),
      h: Math.min(cap.h, Math.max(min.h, Math.ceil(needH))),
    };
  }

  function applyBoardSize(next: BoardSizeId): void {
    const id = normalizeBoardSizeId(next);
    const dims = id === "auto" ? autoWorldDims() : BOARD_SIZE_PRESETS[id];
    if (WORLD.w === dims.w && WORLD.h === dims.h && boardSizeId === id) {
      return;
    }
    boardSizeId = id;
    setWorldDims(dims.w, dims.h);
  }

  function setWorldDims(w: number, h: number): void {
    WORLD.w = w;
    WORLD.h = h;
    for (const card of cards) {
      if (!isMinimizedCard(card)) {
        card.w = Math.min(card.w, WORLD.w);
        card.h = Math.min(card.h, WORLD.h);
      }
      clampCardInWorld(card);
      layoutCard(card);
    }
    camera.zoom = clampZoom(camera.zoom);
    clampCamera();
    applyCamera(true);
    markMinimapDirty();
    schedulePersist();
  }

  function mapLayout(): {
    scale: number;
    ox: number;
    oy: number;
    bodyW: number;
    bodyH: number;
  } {
    const bodyW = minimapBody.clientWidth || 160;
    const bodyH = minimapBody.clientHeight || 96;
    const scale = Math.min(bodyW / WORLD.w, bodyH / WORLD.h);
    const drawW = WORLD.w * scale;
    const drawH = WORLD.h * scale;
    return {
      scale,
      ox: (bodyW - drawW) / 2,
      oy: (bodyH - drawH) / 2,
      bodyW,
      bodyH,
    };
  }

  function rebuildMinimapCards(): void {
    const cards = shownCards();
    const { scale, ox, oy } = mapLayout();
    minimapWorld.innerHTML = "";

    const matEl = document.createElement("div");
    matEl.className = "board-minimap-mat";
    matEl.style.left = `${ox}px`;
    matEl.style.top = `${oy}px`;
    matEl.style.width = `${WORLD.w * scale}px`;
    matEl.style.height = `${WORLD.h * scale}px`;
    minimapWorld.append(matEl);

    for (const card of cards) {
      const { w, h } = cardSize(card);
      const node = document.createElement("div");
      const chip = isMinimizedCard(card);
      node.className = `board-minimap-card board-minimap-card-${card.kind}${
        focus?.cardId === card.id ? " is-focused" : ""
      }${chip ? " is-chip" : ""}`;
      node.dataset.cardId = card.id;
      if (card.kind === "claude" && card.agent) node.dataset.agent = card.agent;
      const unseen = UNSEEN.find((c) => cardEls.get(card.id)?.classList.contains(c));
      if (unseen) node.classList.add(unseen);
      if (card.kind === "claude" && card.agentStatus === "running") {
        node.classList.add("is-running");
      }
      if (cardEls.get(card.id)?.classList.contains("has-conflict")) {
        node.classList.add("has-conflict");
      }
      node.style.left = `${ox + (card.x - WORLD.x) * scale}px`;
      node.style.top = `${oy + (card.y - WORLD.y) * scale}px`;
      node.style.width = `${Math.max(3, w * scale)}px`;
      node.style.height = `${Math.max(3, h * scale)}px`;
      if (w * scale >= 28 && h * scale >= 14) {
        const label = document.createElement("span");
        label.className = "board-minimap-card-label";
        label.textContent = cardTitle(card);
        node.append(label);
      }
      minimapWorld.append(node);
    }
    minimapDirty = false;
  }

  function updateMinimap(): void {
    noneEl.classList.toggle("hidden", shownCards().length > 0);
    if (mapCollapsed) return;
    if (minimapDirty) rebuildMinimapCards();

    const { scale, ox, oy } = mapLayout();
    const vw = vpW || viewport.clientWidth || 1;
    const vh = vpH || viewport.clientHeight || 1;
    const viewX = -camera.x / camera.zoom;
    const viewY = -camera.y / camera.zoom;
    const viewW = vw / camera.zoom;
    const viewH = vh / camera.zoom;

    mapFrame = { worldX: WORLD.x, worldY: WORLD.y, scale, ox, oy };

    // Keep mat size in sync without rebuilding cards every pan
    const matEl = minimapWorld.querySelector(
      ".board-minimap-mat"
    ) as HTMLElement | null;
    if (matEl) {
      matEl.style.left = `${ox}px`;
      matEl.style.top = `${oy}px`;
      matEl.style.width = `${WORLD.w * scale}px`;
      matEl.style.height = `${WORLD.h * scale}px`;
    }

    for (const node of minimapWorld.children) {
      const el = node as HTMLElement;
      if (el.classList.contains("board-minimap-mat")) continue;
      el.classList.toggle("is-focused", el.dataset.cardId === focus?.cardId);
    }

    minimapView.style.left = `${ox + (viewX - WORLD.x) * scale}px`;
    minimapView.style.top = `${oy + (viewY - WORLD.y) * scale}px`;
    minimapView.style.width = `${Math.max(8, Math.min(viewW * scale, WORLD.w * scale))}px`;
    minimapView.style.height = `${Math.max(8, Math.min(viewH * scale, WORLD.h * scale))}px`;
  }

  let lastAppliedZoom = NaN;
  function applyCamera(persist = false): void {
    camera.zoom = clampZoom(camera.zoom);
    clampCamera();
    pinBoardViewportScroll();
    surface.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`;

    // Grid cell size and the zoom label only depend on zoom; skip them while
    // just panning.
    if (camera.zoom !== lastAppliedZoom) {
      lastAppliedZoom = camera.zoom;
      const cell = Math.max(10, GRID_BASE * camera.zoom);
      grid.style.backgroundSize = `${cell}px ${cell}px`;
      zoomLabel.textContent = `${Math.round(camera.zoom * 100)}%`;
    }
    grid.style.backgroundPosition = `${camera.x}px ${camera.y}px`;
    if (overflowMenuEl && chromeMenuAnchor?.isConnected) {
      // A chip panned out of the board (under the sidebar or off-screen)
      // takes its menu with it instead of leaving it floating over other UI.
      const a = chromeMenuAnchor.getBoundingClientRect();
      const v = viewport.getBoundingClientRect();
      if (a.left < v.left || a.right > v.right || a.top < v.top || a.bottom > v.bottom) {
        closeTerminalOverflowMenu();
      } else {
        placeClaudeChromeMenu(chromeMenuAnchor, overflowMenuEl);
      }
    }
    updateMinimap();
    if (persist) schedulePersist();
  }

  function zoomAt(nextZoom: number, clientX: number, clientY: number): void {
    if (viewLocked) return;
    const rect = viewport.getBoundingClientRect();
    const vx = clientX - rect.left;
    const vy = clientY - rect.top;
    const wx = (vx - camera.x) / camera.zoom;
    const wy = (vy - camera.y) / camera.zoom;
    camera.zoom = clampZoom(nextZoom);
    camera.x = vx - wx * camera.zoom;
    camera.y = vy - wy * camera.zoom;
    applyCamera(true);
  }

  function zoomByFactor(factor: number): void {
    if (viewLocked) return;
    const rect = viewport.getBoundingClientRect();
    zoomAt(
      camera.zoom * factor,
      rect.left + rect.width / 2,
      rect.top + rect.height / 2
    );
  }

  function fitAll(): void {
    if (viewLocked) return;
    const bounds = contentBounds();
    const vw = viewport.clientWidth || 1;
    const vh = viewport.clientHeight || 1;
    const pad = 72;
    camera.zoom = clampZoom(
      Math.min((vw - pad * 2) / bounds.w, (vh - pad * 2) / bounds.h)
    );
    camera.x = (vw - bounds.w * camera.zoom) / 2 - bounds.x * camera.zoom;
    camera.y = (vh - bounds.h * camera.zoom) / 2 - bounds.y * camera.zoom;
    applyCamera(true);
  }

  /**
   * Pack open terminals into the viewport.
   * Flow groups stay free on the board (n8n-style) so inspect panels don't
   * collide with tiled terminal cells.
   * - fill: edge-to-edge, no gaps (flush chrome on terminals)
   * - fit: small outer margin + gaps so every tile is visible at once
   */
  function layoutOpenTerminals(
    mode: "fill" | "fit",
    opts?: {
      animate?: boolean;
      refit?: boolean;
      persist?: boolean;
      ids?: string[];
      keepView?: boolean;
    }
  ): void {
    if (opts?.ids) {
      tileCardIds = new Set(opts.ids);
    }
    if (opts?.keepView !== undefined) tileKeepView = opts.keepView;
    const cards = shownCards();
    const tiles = cards.filter((c): c is PtyBoardCard => {
      if (!isPtyExpanded(c)) return false;
      if (tileCardIds && tileCardIds.size > 0) return tileCardIds.has(c.id);
      return true;
    });
    if (tiles.length === 0) {
      tileLayoutMode = null;
      tileCardIds = null;
      return;
    }
    if (opts?.ids) {
      // Keep gather order (terminals then Claude).
      const order = new Map(opts.ids.map((id, i) => [id, i]));
      tiles.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    }

    const animate = opts?.animate !== false;
    const shouldRefit = opts?.refit !== false;
    const shouldPersist = opts?.persist !== false;
    const vw = Math.max(1, viewport.clientWidth);
    const vh = Math.max(1, viewport.clientHeight);
    lastTileViewport = { w: vw, h: vh };
    tileLayoutMode = mode;
    const n = tiles.length;
    const cols = Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const pad = mode === "fit" ? 20 : 0;
    const gap = mode === "fit" ? 12 : 0;
    const usableW = Math.max(1, vw - pad * 2);
    const usableH = Math.max(1, vh - pad * 2);

    // Keep the tile block inside the world canvas at zoom 1.
    const maxOriginX = Math.max(WORLD.x, WORLD.x + WORLD.w - vw);
    const maxOriginY = Math.max(WORLD.y, WORLD.y + WORLD.h - vh);
    const baseX = tileKeepView
      ? -camera.x / Math.max(0.01, camera.zoom)
      : WORLD.x + 24;
    const baseY = tileKeepView
      ? -camera.y / Math.max(0.01, camera.zoom)
      : WORLD.y + 24;
    const originX = clamp(baseX, WORLD.x, maxOriginX);
    const originY = clamp(baseY, WORLD.y, maxOriginY);

    camera.zoom = 1;
    camera.x = -originX;
    camera.y = -originY;

    for (const card of cards) {
      if (isPtyCard(card)) {
        cardEls.get(card.id)?.classList.remove("is-tiled");
      }
    }

    for (let i = 0; i < n; i++) {
      const row = Math.floor(i / cols);
      const rowStart = row * cols;
      const itemsInRow = Math.min(cols, n - rowStart);
      const col = i - rowStart;
      const cellW =
        (usableW - gap * Math.max(0, itemsInRow - 1)) / itemsInRow;
      const cellH = (usableH - gap * Math.max(0, rows - 1)) / rows;
      const tile = tiles[i]!;
      tile.x = originX + pad + col * (cellW + gap);
      tile.y = originY + pad + row * (cellH + gap);
      tile.w = cellW;
      tile.h = cellH;
      if (animate || shouldPersist) tile.z = nextZ();
      clampCardInWorld(tile);
    }

    for (const tile of tiles) {
      const el = cardEls.get(tile.id);
      if (animate) el?.classList.add("is-arranging");
      if (mode === "fill" && isPtyCard(tile)) {
        el?.classList.add("is-tiled");
      }
    }
    if (animate) void surface.offsetWidth;
    applyCamera(true);
    for (const tile of tiles) {
      layoutCard(tile);
    }
    if (animate) {
      window.setTimeout(() => {
        for (const tile of tiles) {
          cardEls.get(tile.id)?.classList.remove("is-arranging");
        }
      }, 320);
    }

    updateLinks();
    markMinimapDirty();
    if (shouldPersist) schedulePersist();
    setViewLocked(true);
    if (shouldRefit) {
      root.dispatchEvent(
        new CustomEvent("board:refit-terminals", { bubbles: true })
      );
    }
  }

  /** Follow the viewport every frame; refit PTY/xterm once resizing settles. */
  function scheduleTileRelayout(): void {
    if (!tileLayoutMode) return;
    if (tileRelayoutRaf) return;
    tileRelayoutRaf = requestAnimationFrame(() => {
      tileRelayoutRaf = 0;
      const mode = tileLayoutMode;
      if (!mode) return;
      // Board folded away under the editor: keep the tiles as they were.
      if (viewport.clientWidth < 40 || viewport.clientHeight < 40) return;
      const vw = Math.max(1, viewport.clientWidth);
      const vh = Math.max(1, viewport.clientHeight);
      if (
        Math.abs(vw - lastTileViewport.w) < 0.5 &&
        Math.abs(vh - lastTileViewport.h) < 0.5
      ) {
        return;
      }
      // Geometry only — xterm/PTY resize is expensive and causes the stutter.
      layoutOpenTerminals(mode, {
        animate: false,
        refit: false,
        persist: false,
        keepView: tileKeepView,
      });
      if (tileSettleTimer != null) window.clearTimeout(tileSettleTimer);
      tileSettleTimer = window.setTimeout(() => {
        tileSettleTimer = undefined;
        if (!tileLayoutMode) return;
        schedulePersist();
        root.dispatchEvent(
          new CustomEvent("board:refit-terminals", { bubbles: true })
        );
      }, 140);
    });
  }

  function tileOpenTerminals(): void {
    tileCardIds = null;
    layoutOpenTerminals("fill", { keepView: false });
  }

  function fitOpenTerminals(): void {
    tileCardIds = null;
    layoutOpenTerminals("fit", { keepView: false });
  }

  /**
   * Tidy every card on the board: session clusters (terminal/Claude + linked
   * files/web) first, then flows with their inspect panels, then
   * everything else (memos, unlinked files/web…) in linked groups.
   */
  function arrangeCards(): void {
    const cards = shownCards();
    if (cards.length === 0) return;

    setViewLocked(false);
    for (const card of cards) {
      if (isPtyCard(card)) {
        cardEls.get(card.id)?.classList.remove("is-tiled");
      }
    }

    /** Positions every card; returns the space the layout actually needs. */
    const placeAll = (): { w: number; h: number } => {
      const GAP_X = 56;
      const GAP_Y = 40;
      const GROUP_GAP_X = 80;
      const GROUP_GAP_Y = 72;
      const ORIGIN_X = 80;
      const ORIGIN_Y = 80;

      // Linked cards move together: same-folder terminal↔Claude pairs, plus
      // artifacts / URL cards attached to a card. Each cluster is laid out as a
      // block so "정리" never separates what the connector lines tie together.
      const parent = new Map<string, string>();
      const find = (id: string): string => {
        let r = id;
        while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
        return r;
      };
      const union = (a: string, b: string): void => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent.set(rb, ra);
      };
      const ids = new Set(cards.map((c) => c.id));
      for (const card of cards) {
        if (isPtyCard(card)) {
          for (const partner of findCwdPartners(card)) union(card.id, partner.id);
        }
      }
      for (const card of cards) {
        if (
          (card.kind === "artifact" || card.kind === "web" || card.kind === "pdf") &&
          card.sourceCardId &&
          ids.has(card.sourceCardId)
        ) {
          union(card.id, card.sourceCardId);
        }
      }

      type Unit = {
        term: PtyBoardCard;
        termSize: { w: number; h: number };
        w: number;
        h: number;
      };
      /** Every card given a new position — leftovers are placed at the end. */
      const placed = new Set<string>();
      const boxOf = (c: BoardCard): { w: number; h: number } =>
        "minimized" in c && c.minimized ? { w: CHIP_W, h: CHIP_H } : { w: c.w, h: c.h };
      const unitLayout = (term: PtyBoardCard): Unit => {
        const termSize = term.minimized
          ? { w: CHIP_W, h: CHIP_H }
          : { w: term.w, h: term.h };
        return { term, termSize, w: termSize.w, h: Math.max(termSize.h, 1) };
      };
      const placeUnit = (u: Unit, x: number, y: number): void => {
        u.term.x = x;
        u.term.y = y;
        clampCardInWorld(u.term);
        placed.add(u.term.id);
      };

      let colX = ORIGIN_X;
      let y = ORIGIN_Y;
      let colW = 0;
      /** Unclamped extent of the layout — tells whether the board is big enough. */
      let maxBottom = ORIGIN_Y;
      let maxRight = ORIGIN_X;
      const noteExtent = (bottom: number): void => {
        maxBottom = Math.max(maxBottom, bottom);
        maxRight = Math.max(maxRight, colX + colW);
      };
      const placeCluster = (units: Unit[], extras: BoardCard[]): void => {
        const unitsW = units.reduce((sum, u, i) => sum + u.w + (i > 0 ? GAP_X : 0), 0);
        const unitsH = units.reduce((m, u) => Math.max(m, u.h), 0);
        const extraW = extras.reduce((m, e) => Math.max(m, boxOf(e).w), 0);
        const extrasH = extras.reduce((sum, e, i) => sum + boxOf(e).h + (i > 0 ? GAP_Y : 0), 0);
        const groupW = unitsW + (extras.length ? GAP_X + extraW : 0);
        const groupH = Math.max(unitsH, extrasH, 1);
        if (y > ORIGIN_Y && y + groupH > WORLD.y + WORLD.h - 48) {
          colX += colW + GROUP_GAP_X;
          y = ORIGIN_Y;
          colW = 0;
        }
        let x = colX;
        for (const u of units) {
          placeUnit(u, x, y);
          x += u.w + GAP_X;
        }
        if (extras.length) {
          const ex = colX + unitsW + GAP_X;
          let ey = y;
          for (const e of extras) {
            e.x = ex;
            e.y = ey;
            clampCardInWorld(e);
            placed.add(e.id);
            ey += boxOf(e).h + GAP_Y;
          }
        }
        colW = Math.max(colW, groupW);
        noteExtent(y + groupH);
        y += groupH + GROUP_GAP_Y;
      };

      // Personal AI tasks: the instruction on the left, its subtasks in a column
      // to the right, each with its sessions underneath.
      for (const fam of handlers.getTaskFamilies?.() ?? []) {
        const items = fam.items
          .map((i) => ({
            task: cards.find((c) => c.id === i.cardId),
            sessions: i.sessionCardIds.map((id) => cards.find((c) => c.id === id)).filter((c): c is BoardCard => Boolean(c)),
          }))
          .filter((i): i is { task: BoardCard; sessions: BoardCard[] } => Boolean(i.task));
        if (!items.length) continue;
        const sizeOf = (i: (typeof items)[number]) => ({
          w: Math.max(boxOf(i.task).w, ...i.sessions.map((s) => boxOf(s).w)),
          h: i.sessions.reduce((n, s) => n + 8 + boxOf(s).h, boxOf(i.task).h),
        });
        const [lead, ...subs] = items;
        const leadSize = sizeOf(lead!);
        const subsH = subs.reduce((n, s, k) => n + sizeOf(s).h + (k ? 28 : 0), 0);
        const groupH = Math.max(leadSize.h, subsH);
        if (y > ORIGIN_Y && y + groupH > WORLD.y + WORLD.h - 48) {
          colX += colW + GROUP_GAP_X;
          y = ORIGIN_Y;
          colW = 0;
        }
        const put = (i: (typeof items)[number], x: number, top: number): void => {
          let cy = top;
          for (const c of [i.task, ...i.sessions]) {
            c.x = x;
            c.y = cy;
            clampCardInWorld(c);
            placed.add(c.id);
            cy += boxOf(c).h + 8;
          }
        };
        put(lead!, colX, y);
        const subX = colX + leadSize.w + 120;
        let sy = y;
        for (const s of subs) {
          put(s, subX, sy);
          sy += sizeOf(s).h + 28;
        }
        const subW = subs.reduce((m, s) => Math.max(m, sizeOf(s).w), 0);
        colW = Math.max(colW, leadSize.w + (subs.length ? 120 + subW : 0));
        noteExtent(y + groupH);
        y += groupH + GROUP_GAP_Y;
      }

      // Clusters in board order (first appearance of a member card).
      const clusterOrder: string[] = [];
      const clusterPtys = new Map<string, PtyBoardCard[]>();
      for (const card of cards) {
        if (!isPtyCard(card) || placed.has(card.id)) continue;
        const root = find(card.id);
        if (!clusterPtys.has(root)) {
          clusterPtys.set(root, []);
          clusterOrder.push(root);
        }
        clusterPtys.get(root)!.push(card);
      }
      for (const root of clusterOrder) {
        const ptys = [...clusterPtys.get(root)!].sort((a, b) => {
          if (a.kind !== b.kind) return a.kind === "terminal" ? -1 : 1;
          return a.z - b.z;
        });
        const units = ptys.map((pty) => unitLayout(pty));
        const extras = cards.filter(
          (c): c is ArtifactCard | WebCard | PdfCard =>
            (c.kind === "artifact" || c.kind === "web" || c.kind === "pdf") &&
            !!c.sourceCardId &&
            find(c.id) === root
        );
        placeCluster(units, extras);
      }

      // Flows, each with its inspect panels stacked to the right.
      const flowCards = cards.filter((c): c is FlowCard => c.kind === "flow");
      for (const flow of flowCards) {
        const inspects = cards.filter(
          (c): c is FlowInspectCard => c.kind === "flowInspect" && c.flowCardId === flow.id
        );
        const { w: fw, h: fh } = boxOf(flow);
        const inspW = inspects.reduce((m, c) => Math.max(m, boxOf(c).w), 0);
        const inspH = inspects.reduce((sum, c, i) => sum + boxOf(c).h + (i > 0 ? GAP_Y : 0), 0);
        const groupH = Math.max(fh, inspH);
        if (y > ORIGIN_Y && y + groupH > WORLD.y + WORLD.h - 48) {
          colX += colW + GROUP_GAP_X;
          y = ORIGIN_Y;
          colW = 0;
        }
        flow.x = colX;
        flow.y = y;
        clampCardInWorld(flow);
        placed.add(flow.id);
        let iy = y;
        for (const insp of inspects) {
          insp.x = colX + fw + GAP_X;
          insp.y = iy;
          clampCardInWorld(insp);
          placed.add(insp.id);
          iy += boxOf(insp).h + GAP_Y;
        }
        colW = Math.max(colW, fw + (inspects.length ? GAP_X + inspW : 0));
        noteExtent(y + groupH);
        y += groupH + GROUP_GAP_Y;
      }

      // Everything not placed yet (memos, files/web not tied to a session,
      // stray inspect panels…). Linked cards stay together: the first
      // non-file/web card anchors the group, the rest stack to its right.
      const leftoverGroups = new Map<string, BoardCard[]>();
      for (const card of cards) {
        if (placed.has(card.id)) continue;
        const key = find(card.id);
        if (!leftoverGroups.has(key)) leftoverGroups.set(key, []);
        leftoverGroups.get(key)!.push(card);
      }
      for (const group of leftoverGroups.values()) {
        const anchorIdx = Math.max(
          0,
          group.findIndex(
            (c) => c.kind !== "artifact" && c.kind !== "web" && c.kind !== "pdf"
          )
        );
        const anchor = group[anchorIdx]!;
        const rest = group.filter((_, i) => i !== anchorIdx);
        const a = boxOf(anchor);
        const restW = rest.reduce((m, c) => Math.max(m, boxOf(c).w), 0);
        const restH = rest.reduce((sum, c, i) => sum + boxOf(c).h + (i > 0 ? GAP_Y : 0), 0);
        const groupH = Math.max(a.h, restH);
        if (y > ORIGIN_Y && y + groupH > WORLD.y + WORLD.h - 48) {
          colX += colW + GROUP_GAP_X;
          y = ORIGIN_Y;
          colW = 0;
        }
        anchor.x = colX;
        anchor.y = y;
        clampCardInWorld(anchor);
        let ry = y;
        for (const c of rest) {
          c.x = colX + a.w + GAP_X;
          c.y = ry;
          clampCardInWorld(c);
          ry += boxOf(c).h + GAP_Y;
        }
        colW = Math.max(colW, a.w + (rest.length ? GAP_X + restW : 0));
        noteExtent(y + groupH);
        y += groupH + GROUP_GAP_Y;
      }
      return { w: maxRight + 48, h: maxBottom + 48 };
    };

    // Too many cards for this board → clamping would pile them on top of
    // each other. Try board sizes from small up until the layout fits.
    if (boardSizeId === "auto") {
      // Lay out inside the smallest preset box that fits, then shrink/grow
      // the board to exactly what the layout uses.
      let need = { w: 0, h: 0 };
      for (const id of FIXED_BOARD_SIZES) {
        const p = BOARD_SIZE_PRESETS[id];
        WORLD.w = p.w;
        WORLD.h = p.h;
        need = placeAll();
        if (need.w <= p.w && need.h <= p.h) break;
      }
      const dims = autoWorldDims(need);
      setWorldDims(dims.w, dims.h);
    } else {
      const startSize = boardSizeId;
      let sizeIdx = Math.max(0, FIXED_BOARD_SIZES.indexOf(boardSizeId));
      for (;;) {
        const need = placeAll();
        if (
          (need.w <= WORLD.w && need.h <= WORLD.h) ||
          sizeIdx >= FIXED_BOARD_SIZES.length - 1
        ) {
          break;
        }
        sizeIdx++;
        applyBoardSize(FIXED_BOARD_SIZES[sizeIdx]!);
      }
      if (boardSizeId !== startSize) handlers.onBoardSizeAutoGrow?.(boardSizeId);
    }

    for (const card of cards) {
      cardEls.get(card.id)?.classList.add("is-arranging");
    }
    // Force a style flush so the transition starts from the old transform.
    void surface.offsetWidth;
    for (const card of cards) {
      layoutCard(card);
    }
    window.setTimeout(() => {
      for (const card of cards) {
        cardEls.get(card.id)?.classList.remove("is-arranging");
      }
    }, 320);

    updateLinks();
    markMinimapDirty();
    fitAll();
    schedulePersist();
    root.dispatchEvent(
      new CustomEvent("board:refit-terminals", { bubbles: true })
    );
  }

  function resetZoom(): void {
    const rect = viewport.getBoundingClientRect();
    zoomAt(1, rect.left + rect.width / 2, rect.top + rect.height / 2);
  }

  function clientToWorldOnMap(
    clientX: number,
    clientY: number
  ): { x: number; y: number } {
    const rect = minimapBody.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    return {
      x: mapFrame.worldX + (mx - mapFrame.ox) / mapFrame.scale,
      y: mapFrame.worldY + (my - mapFrame.oy) / mapFrame.scale,
    };
  }

  function centerCameraOnWorld(worldX: number, worldY: number): void {
    if (viewLocked) return;
    const vw = viewport.clientWidth || 1;
    const vh = viewport.clientHeight || 1;
    camera.x = vw / 2 - worldX * camera.zoom;
    camera.y = vh / 2 - worldY * camera.zoom;
    applyCamera(true);
  }

  function setFocus(
    next: BoardFocus,
    opts?: { skipDomMove?: boolean }
  ): void {
    focus = next;
    // Board pan / card-header pointerdowns preventDefault, so the browser never
    // moves DOM focus — a memo editor would keep its caret (and swallow ⌘B etc.)
    // after the user clicked away. Drop focus held by any card that is no longer
    // the board focus.
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body) {
      const nextEl = next?.cardId ? cardEls.get(next.cardId) : undefined;
      if (!nextEl?.contains(active)) {
        for (const el of cardEls.values()) {
          if (el.contains(active)) {
            active.blur();
            break;
          }
        }
      }
    }
    // Any focus (click, chord, minimap, chrome) must raise the card above
    // siblings — otherwise a rear window can be "focused" while still buried.
    if (next?.cardId) bringToFront(next.cardId, opts);
    const pairIds = cwdPairIds(next?.cardId);
    for (const [id, el] of cardEls) {
      el.classList.toggle("is-focused", Boolean(next && next.cardId === id));
      el.classList.toggle("is-cwd-pair", pairIds.has(id));
      if (next?.cardId === id) clearUnseen(el);
    }
    if (broadcastActive) syncBroadcastUi(true, broadcastMembers);
    syncCwdPairChrome();
    updateLinks();
    updateMinimap();
    handlers.onFocus(next);
  }

  function bringToFront(
    cardId: string,
    opts?: { skipDomMove?: boolean }
  ): void {
    const card = cards.find((c) => c.id === cardId);
    if (!card) return;
    const el = cardEls.get(cardId);
    const maxZ = cards.reduce((m, c) => Math.max(m, c.z), 0);
    if (card.z < maxZ || card.z < zCounter) {
      card.z = nextZ();
      if (el) el.style.zIndex = String(card.z);
      schedulePersist();
    }
    // Skip DOM reparent while clicking inside a memo editor — moving the card
    // node clears the caret / selection mid-edit.
    // PDF too: reparenting resets the scroller's scrollTop (page jumps back).
    // Task cards: a click on the card or its button is the point, and the z-index is enough.
    if (opts?.skipDomMove || card.kind === "web" || card.kind === "pdf" || card.kind === "task") return;
    // Defer reparent — synchronous surface.append during pointerdown cancels
    // the following click, so mode/model chrome chips appear dead.
    if (el && el.parentElement === surface && surface.lastElementChild !== el) {
      requestAnimationFrame(() => {
        if (el.isConnected && el.parentElement === surface) surface.append(el);
      });
    }
  }

  /** 카드와 미니맵 칸의 반짝임을 같이 맞춘다. status 없으면 끈다 */
  function setUnseen(el: HTMLElement, status?: string): void {
    el.classList.remove(...UNSEEN);
    if (status) el.classList.add(`is-unseen-${status}`);
    const id = el.dataset.cardId;
    const node = id
      ? (minimapWorld.querySelector(`[data-card-id="${CSS.escape(id)}"]`) as HTMLElement | null)
      : null;
    if (node) {
      node.classList.remove(...UNSEEN);
      if (status) node.classList.add(`is-unseen-${status}`);
    }
    handlers.onUnseenChange?.();
  }

  function clearUnseen(el: HTMLElement): void {
    setUnseen(el);
  }

  // Coming back to the app counts as seeing the already-focused card.
  window.addEventListener("focus", () => {
    const el = focus?.cardId ? cardEls.get(focus.cardId) : undefined;
    if (el) clearUnseen(el);
  });

  function focusCard(cardId: string): void {
    const card = cards.find((c) => c.id === cardId);
    if (!card) return;
    setViewLocked(false);
    if (card.kind === "terminal") {
      setFocus({ kind: "terminal", cardId: card.id, tabId: card.tabId });
    } else if (card.kind === "claude") {
      setFocus({ kind: "claude", cardId: card.id, tabId: card.tabId });
    } else if (card.kind === "artifact") {
      setFocus({
        kind: "artifact",
        cardId: card.id,
        tabId: card.sourceTabId,
      });
    } else if (card.kind === "journal") {
      setFocus({ kind: "journal", cardId: card.id });
    } else if (card.kind === "web") {
      setFocus({ kind: "web", cardId: card.id });
    } else if (card.kind === "pdf") {
      setFocus({ kind: "pdf", cardId: card.id });
    } else if (card.kind === "flowInspect") {
      setFocus({ kind: "flowInspect", cardId: card.id });
    } else if (card.kind === "task") {
      setFocus({ kind: "task", cardId: card.id });
    } else {
      setFocus({ kind: "flow", cardId: card.id });
    }
    const center = cardCenter(card);
    centerCameraOnWorld(center.x, center.y);
  }

  function cardCenter(card: BoardCard): { x: number; y: number } {
    const { w, h } = cardSize(card);
    return { x: card.x + w / 2, y: card.y + h / 2 };
  }

  function viewportWorldCenter(): { x: number; y: number } {
    const vw = viewport.clientWidth || 1;
    const vh = viewport.clientHeight || 1;
    return {
      x: (-camera.x + vw / 2) / camera.zoom,
      y: (-camera.y + vh / 2) / camera.zoom,
    };
  }

  function ensureCardVisible(card: BoardCard): void {
    const { w, h } = cardSize(card);
    const vw = viewport.clientWidth || 1;
    const vh = viewport.clientHeight || 1;
    const viewLeft = -camera.x / camera.zoom;
    const viewTop = -camera.y / camera.zoom;
    const viewRight = viewLeft + vw / camera.zoom;
    const viewBottom = viewTop + vh / camera.zoom;
    const pad = 48 / camera.zoom;
    if (
      card.x < viewLeft + pad ||
      card.y < viewTop + pad ||
      card.x + w > viewRight - pad ||
      card.y + h > viewBottom - pad
    ) {
      centerCameraOnWorld(card.x + w / 2, card.y + h / 2);
    }
  }

  /** Move focus to the nearest card in a screen-direction (⌥⌘ + arrows). */
  function focusNeighbor(
    dir: "left" | "right" | "up" | "down"
  ): boolean {
    const cards = shownCards();
    if (cards.length === 0) return false;
    const current = focus
      ? cards.find((c) => c.id === focus!.cardId)
      : undefined;
    const origin = current ? cardCenter(current) : viewportWorldCenter();

    let best: BoardCard | null = null;
    let bestScore = Infinity;
    for (const card of cards) {
      if (current && card.id === current.id) continue;
      const c = cardCenter(card);
      const dx = c.x - origin.x;
      const dy = c.y - origin.y;
      let primary = 0;
      let secondary = 0;
      if (dir === "right") {
        primary = dx;
        secondary = Math.abs(dy);
      } else if (dir === "left") {
        primary = -dx;
        secondary = Math.abs(dy);
      } else if (dir === "down") {
        primary = dy;
        secondary = Math.abs(dx);
      } else {
        primary = -dy;
        secondary = Math.abs(dx);
      }
      // Must be clearly in that direction (centers).
      if (primary <= 8) continue;
      const score = primary + secondary * 2.5;
      if (score < bestScore) {
        bestScore = score;
        best = card;
      }
    }
    if (!best) return false;

    bringToFront(best.id);
    if (best.kind === "flow") {
      setFocus({ kind: "flow", cardId: best.id });
    } else if (best.kind === "flowInspect") {
      setFocus({ kind: "flowInspect", cardId: best.id });
    } else if (best.kind === "artifact") {
      setFocus({
        kind: "artifact",
        cardId: best.id,
        tabId: best.sourceTabId,
      });
    } else if (best.kind === "journal") {
      setFocus({ kind: "journal", cardId: best.id });
    } else if (best.kind === "web") {
      setFocus({ kind: "web", cardId: best.id });
    } else if (best.kind === "pdf") {
      setFocus({ kind: "pdf", cardId: best.id });
    } else if (best.kind === "task") {
      setFocus({ kind: "task", cardId: best.id });
    } else {
      setFocus({ kind: best.kind, cardId: best.id, tabId: best.tabId });
    }
    ensureCardVisible(best);
    cardEls.get(best.id)?.focus({ preventScroll: true });
    return true;
  }

  function layoutCard(card: BoardCard): void {
    const el = cardEls.get(card.id);
    if (!el) return;
    const minimized = isMinimizedCard(card);
    const w = minimized ? CHIP_W : card.w;
    const h = minimized ? CHIP_H : card.h;
    el.style.transform = `translate(${card.x}px, ${card.y}px)`;
    // Where this card sits and what it was built on — used to fly it out of
    // (and back into) its source card.
    el.dataset.cx = String(card.x + w / 2);
    el.dataset.cy = String(card.y + h / 2);
    if ("sourceCardId" in card && card.sourceCardId) el.dataset.srcCard = card.sourceCardId;
    else delete el.dataset.srcCard;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
    el.style.zIndex = String(card.z);
    el.classList.toggle("is-minimized", minimized);
    if (
      isPtyCard(card) ||
      card.kind === "artifact" ||
      card.kind === "journal" ||
      card.kind === "web" ||
      card.kind === "pdf"
    ) {
      const minBtn = el.querySelector(
        ".board-card-min"
      ) as HTMLButtonElement | null;
      if (minBtn) {
        const label = minimized ? t("board.expand") : t("board.minimize");
        minBtn.title = label;
        minBtn.setAttribute("aria-label", label);
      }
    }
    updateLinks();
  }

  const noneEl = root.querySelector(".board-none") as HTMLElement;
  function markMinimapDirty(): void {
    minimapDirty = true;
    updateMinimap();
    updateLinks();
  }

  function wireDrag(el: HTMLElement, cardId: string): void {
    const head = el.querySelector(".board-card-head") as HTMLElement | null;
    if (!head) return;
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let originX = 0;
    let originY = 0;
    let lastCardX = 0;
    /** Other selected cards dragged along: id → where each started. */
    let along: Array<{ card: BoardCard; x: number; y: number }> = [];

    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      const card = cards.find((c) => c.id === cardId);
      if (!card) return;
      card.x = originX + (e.clientX - startX) / camera.zoom;
      card.y = originY + (e.clientY - startY) / camera.zoom;
      clampCardInWorld(card);
      for (const o of along) {
        o.card.x = o.x + (card.x - originX);
        o.card.y = o.y + (card.y - originY);
        clampCardInWorld(o.card);
        layoutCard(o.card);
      }
      if (isPtyExpanded(card)) {
        snow.shake(card.id, card.x - lastCardX);
        leaves.shake(card.id, card.x - lastCardX);
        sakura.shake(card.id, card.x - lastCardX);
        rain.shake(card.id, card.x - lastCardX);
        fireflies.shake(card.id, card.x - lastCardX);
      }
      lastCardX = card.x;
      layoutCard(card);
      markMinimapDirty();
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      schedulePersist();
    };

    head.addEventListener("pointerdown", (e) => {
      if ((e.target as HTMLElement).closest("button, input, textarea, select")) {
        return;
      }
      if (spaceHeld || e.button === 1) return;
      const card = cards.find((c) => c.id === cardId);
      if (!card) return;
      if (e.shiftKey && e.button === 0) {
        // Shift+click on a header adds / removes the card from the selection.
        const next = new Set(selectedIds);
        if (next.has(cardId)) next.delete(cardId);
        else next.add(cardId);
        setSelection(next);
        e.preventDefault();
        return;
      }
      along = [];
      if (selectedIds.has(cardId) && selectedIds.size > 1) {
        for (const id of selectedIds) {
          const other = cards.find((c) => c.id === id);
          if (other && other.id !== cardId) {
            along.push({ card: other, x: other.x, y: other.y });
            cardEls.get(id)?.classList.remove("is-tiled");
          }
        }
      } else if (selectedIds.size) {
        setSelection(new Set());
      }
      // A task card takes its minimized session chips along.
      if (card.kind === "task") {
        const mine = (handlers.getTaskFamilies?.() ?? []).flatMap((f) => f.items).find((i) => i.cardId === cardId);
        for (const id of mine?.sessionCardIds ?? []) {
          const chip = cards.find((c) => c.id === id);
          if (chip && isMinimizedCard(chip) && !along.some((o) => o.card.id === id)) {
            along.push({ card: chip, x: chip.x, y: chip.y });
          }
        }
      }
      // Raise + focus immediately so a buried window comes forward on grab.
      if (card.kind === "terminal") {
        setFocus({ kind: "terminal", cardId: card.id, tabId: card.tabId });
      } else if (card.kind === "claude") {
        setFocus({ kind: "claude", cardId: card.id, tabId: card.tabId });
      } else if (card.kind === "artifact") {
        setFocus({
          kind: "artifact",
          cardId: card.id,
          tabId: card.sourceTabId,
        });
      } else if (card.kind === "journal") {
        setFocus({ kind: "journal", cardId: card.id });
      } else if (card.kind === "web") {
        setFocus({ kind: "web", cardId: card.id });
      } else if (card.kind === "pdf") {
        setFocus({ kind: "pdf", cardId: card.id });
      } else if (card.kind === "flowInspect") {
        setFocus({ kind: "flowInspect", cardId: card.id });
      } else if (card.kind === "task") {
        setFocus({ kind: "task", cardId: card.id });
      } else {
        setFocus({ kind: "flow", cardId: card.id });
      }
      dragging = true;
      el.classList.remove("is-tiled");
      startX = e.clientX;
      startY = e.clientY;
      originX = card.x;
      originY = card.y;
      lastCardX = card.x;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      e.preventDefault();
    });

    head.addEventListener("dblclick", (e) => {
      const target = e.target as HTMLElement;
      if (
        target.closest(
          "button, input, textarea, select, a, [contenteditable='true']"
        )
      ) {
        return;
      }
      e.preventDefault();
      toggleCardMaximize(cardId);
    });
  }

  /**
   * Header double-click: grow the card to fill the visible board (with a
   * margin) at 100% zoom; double-click again to put it back. Moving or
   * resizing the maximized card forgets the old rect.
   */
  function toggleCardMaximize(cardId: string): void {
    const card = cards.find((c) => c.id === cardId);
    if (!card || isMinimizedCard(card)) return;
    const el = cardEls.get(cardId);
    const saved = maximizedCards.get(cardId);
    maximizedCards.delete(cardId);
    const near = (a: number, b: number) => Math.abs(a - b) < 4;
    const stillMaximized =
      saved &&
      near(card.x, saved.at.x) &&
      near(card.y, saved.at.y) &&
      near(card.w, saved.at.w) &&
      near(card.h, saved.at.h);

    const prevCamera = { ...camera };
    if (stillMaximized) {
      Object.assign(card, saved.prev);
      if (!viewLocked) camera = { ...saved.camera };
    } else {
      const vw = Math.max(1, viewport.clientWidth);
      const vh = Math.max(1, viewport.clientHeight);
      if (!viewLocked && camera.zoom !== 1) {
        const center = viewportWorldCenter();
        camera.zoom = 1;
        camera.x = vw / 2 - center.x;
        camera.y = vh / 2 - center.y;
      }
      applyCamera();
      const zoom = Math.max(0.01, camera.zoom);
      const pad = 24 / zoom;
      const { minW, minH } = cardMinSize(card);
      const prev = { x: card.x, y: card.y, w: card.w, h: card.h };
      card.x = -camera.x / zoom + pad;
      card.y = -camera.y / zoom + pad;
      card.w = Math.max(minW, vw / zoom - pad * 2);
      card.h = Math.max(minH, vh / zoom - pad * 2);
      clampCardInWorld(card);
      maximizedCards.set(cardId, {
        prev,
        at: { x: card.x, y: card.y, w: card.w, h: card.h },
        camera: prevCamera,
      });
    }

    el?.classList.remove("is-tiled");
    bringToFront(cardId);
    el?.classList.add("is-arranging");
    void surface.offsetWidth;
    applyCamera(true);
    layoutCard(card);
    window.setTimeout(() => el?.classList.remove("is-arranging"), 320);
    markMinimapDirty();
    schedulePersist();
    if (isPtyCard(card)) {
      window.setTimeout(() => {
        root.dispatchEvent(
          new CustomEvent("board:refit-terminals", { bubbles: true })
        );
      }, 320);
    }
  }

  type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

  function cardMinSize(card: BoardCard): { minW: number; minH: number } {
    if (card.kind === "flow") return { minW: 360, minH: 180 };
    if (card.kind === "flowInspect") return { minW: 280, minH: 220 };
    if (card.kind === "artifact") return { minW: 260, minH: 200 };
    if (card.kind === "journal") return { minW: 300, minH: 260 };
    if (card.kind === "web") return { minW: 320, minH: 220 };
    if (card.kind === "pdf") return { minW: 300, minH: 260 };
    if (card.kind === "task") return { minW: 240, minH: 120 };
    return { minW: 280, minH: 200 };
  }

  function rangesOverlap(
    a0: number,
    a1: number,
    b0: number,
    b1: number,
    pad = 2
  ): boolean {
    return a0 < b1 - pad && b0 < a1 - pad;
  }

  type LinkedNeighbor = {
    card: BoardCard;
    side: "e" | "w" | "s" | "n";
    originX: number;
    originY: number;
    originW: number;
    originH: number;
  };

  function findLinkedNeighbors(
    card: BoardCard,
    edge: ResizeEdge
  ): LinkedNeighbor[] {
    if (!tileLayoutMode) return [];
    const eps = tileLayoutMode === "fit" ? 14 : 6;
    const out: LinkedNeighbor[] = [];
    const wantE = edge.includes("e");
    const wantW = edge.includes("w");
    const wantS = edge.includes("s");
    const wantN = edge.includes("n");
    for (const other of cards) {
      if (other.id === card.id) continue;
      if (!isPtyExpanded(other)) continue;
      if (wantE && Math.abs(other.x - (card.x + card.w)) <= eps) {
        if (rangesOverlap(card.y, card.y + card.h, other.y, other.y + other.h)) {
          out.push({
            card: other,
            side: "e",
            originX: other.x,
            originY: other.y,
            originW: other.w,
            originH: other.h,
          });
        }
      }
      if (wantW && Math.abs(card.x - (other.x + other.w)) <= eps) {
        if (rangesOverlap(card.y, card.y + card.h, other.y, other.y + other.h)) {
          out.push({
            card: other,
            side: "w",
            originX: other.x,
            originY: other.y,
            originW: other.w,
            originH: other.h,
          });
        }
      }
      if (wantS && Math.abs(other.y - (card.y + card.h)) <= eps) {
        if (rangesOverlap(card.x, card.x + card.w, other.x, other.x + other.w)) {
          out.push({
            card: other,
            side: "s",
            originX: other.x,
            originY: other.y,
            originW: other.w,
            originH: other.h,
          });
        }
      }
      if (wantN && Math.abs(card.y - (other.y + other.h)) <= eps) {
        if (rangesOverlap(card.x, card.x + card.w, other.x, other.x + other.w)) {
          out.push({
            card: other,
            side: "n",
            originX: other.x,
            originY: other.y,
            originW: other.w,
            originH: other.h,
          });
        }
      }
    }
    return out;
  }

  function wireResize(el: HTMLElement, cardId: string): void {
    const handles = el.querySelectorAll(
      ".board-card-edge"
    ) as NodeListOf<HTMLElement>;
    if (!handles.length) return;

    for (const handle of handles) {
      const edge = (handle.dataset.edge || "se") as ResizeEdge;
      let resizing = false;
      let startX = 0;
      let startY = 0;
      let originX = 0;
      let originY = 0;
      let originW = 0;
      let originH = 0;
      let linked: LinkedNeighbor[] = [];
      let linkedResize = false;

      const onMove = (e: PointerEvent) => {
        if (!resizing) return;
        const card = cards.find((c) => c.id === cardId);
        if (!card || isMinimizedCard(card)) {
          return;
        }
        const { minW, minH } = cardMinSize(card);
        let dx = (e.clientX - startX) / camera.zoom;
        let dy = (e.clientY - startY) / camera.zoom;

        // Clamp so this card and linked neighbors keep min size.
        if (edge.includes("e")) {
          let maxDx = WORLD.x + WORLD.w - originX - minW;
          for (const n of linked) {
            if (n.side === "e") maxDx = Math.min(maxDx, n.originW - cardMinSize(n.card).minW);
          }
          dx = Math.min(Math.max(dx, minW - originW), maxDx);
        }
        if (edge.includes("w")) {
          let maxDx = originW - minW;
          let minDx = WORLD.x - originX;
          for (const n of linked) {
            if (n.side === "w") minDx = Math.max(minDx, cardMinSize(n.card).minW - n.originW);
          }
          dx = Math.min(Math.max(dx, minDx), maxDx);
        }
        if (edge.includes("s")) {
          let maxDy = WORLD.y + WORLD.h - originY - minH;
          for (const n of linked) {
            if (n.side === "s") maxDy = Math.min(maxDy, n.originH - cardMinSize(n.card).minH);
          }
          dy = Math.min(Math.max(dy, minH - originH), maxDy);
        }
        if (edge.includes("n")) {
          let maxDy = originH - minH;
          let minDy = WORLD.y - originY;
          for (const n of linked) {
            if (n.side === "n") minDy = Math.max(minDy, cardMinSize(n.card).minH - n.originH);
          }
          dy = Math.min(Math.max(dy, minDy), maxDy);
        }

        let nextX = originX;
        let nextY = originY;
        let nextW = originW;
        let nextH = originH;
        if (edge.includes("e")) nextW = originW + dx;
        if (edge.includes("w")) {
          nextX = originX + dx;
          nextW = originW - dx;
        }
        if (edge.includes("s")) nextH = originH + dy;
        if (edge.includes("n")) {
          nextY = originY + dy;
          nextH = originH - dy;
        }
        card.x = nextX;
        card.y = nextY;
        card.w = nextW;
        card.h = nextH;
        layoutCard(card);

        for (const n of linked) {
          if (n.side === "e") {
            n.card.x = n.originX + dx;
            n.card.w = n.originW - dx;
          } else if (n.side === "w") {
            n.card.w = n.originW + dx;
          } else if (n.side === "s") {
            n.card.y = n.originY + dy;
            n.card.h = n.originH - dy;
          } else if (n.side === "n") {
            n.card.h = n.originH + dy;
          }
          layoutCard(n.card);
        }
        markMinimapDirty();
      };

      const onUp = () => {
        if (!resizing) return;
        resizing = false;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        schedulePersist();
        const touched = new Set<string>([cardId, ...linked.map((n) => n.card.id)]);
        let needsRefit = false;
        for (const id of touched) {
          const kind = cards.find((c) => c.id === id)?.kind;
          if (kind === "terminal" || kind === "claude") needsRefit = true;
        }
        if (needsRefit) {
          root.dispatchEvent(
            new CustomEvent("board:refit-terminals", { bubbles: true })
          );
        }
        linked = [];
        linkedResize = false;
      };

      handle.addEventListener("pointerdown", (e) => {
        const card = cards.find((c) => c.id === cardId);
        if (!card || isMinimizedCard(card)) {
          return;
        }
        if (e.button !== 0) return;
        resizing = true;
        startX = e.clientX;
        startY = e.clientY;
        originX = card.x;
        originY = card.y;
        originW = card.w;
        originH = card.h;
        linked = findLinkedNeighbors(card, edge);
        linkedResize = linked.length > 0;
        // Solo resize leaves tile flush; linked resize keeps the pack together.
        if (!linkedResize) el.classList.remove("is-tiled");
        bringToFront(cardId);
        handle.setPointerCapture?.(e.pointerId);
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        e.preventDefault();
        e.stopPropagation();
      });
    }
  }

  function buildTerminalCard(card: TerminalCard): HTMLElement {
    const el = document.createElement("article");
    el.className = "board-card board-card-terminal";
    el.tabIndex = -1;
    el.dataset.cardId = card.id;
    el.dataset.tabId = card.tabId;
    el.innerHTML = `
      <header class="board-card-head">
        <button type="button" class="board-card-broadcast-chip" data-broadcast-member data-i18n-title="board.broadcastMember" title="${t("board.broadcastMember")}" aria-label="${t("board.broadcastMember")}" aria-pressed="false">${icons.broadcastMember(12)}</button>
        <span class="board-card-ico" aria-hidden="true">${icons.terminal(13)}</span>
        <span class="board-card-title"></span>
        <span class="board-card-broadcast-badge is-hidden" data-broadcast-badge aria-hidden="true"></span>
        <div class="board-card-actions">
          ${
            TERMINAL_OVERFLOW_ITEMS.length
              ? `<button type="button" class="icon ghost board-card-more" data-i18n-title="board.menu.more" title="${t("board.menu.more")}" aria-label="${t("board.menu.more")}" aria-haspopup="menu">${icons.more(13)}</button>`
              : ""
          }
          <button type="button" class="icon ghost board-card-min" data-i18n-title="board.minimize" title="Minimize">${icons.chevronDown(12)}</button>
          <button type="button" class="icon ghost board-card-close" data-i18n-title="board.close" title="Close">×</button>
        </div>
      </header>
      <div class="board-card-body">
        <div class="board-term-host" data-term-host></div>
      </div>
      ${CARD_RESIZE_EDGES_HTML}
    `;
    (el.querySelector(".board-card-title") as HTMLElement).textContent =
      card.title;
    el.addEventListener("pointerdown", (e) => {
      if (spaceHeld || e.button !== 0) return;
      // Always raise + focus, including chrome buttons (⋯ / broadcast).
      setFocus({ kind: "terminal", cardId: card.id, tabId: card.tabId });
      // Minimized chips stay collapsed — expand only via the chevron button.
    });
    el.querySelector("[data-broadcast-member]")!.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      handlers.onToggleBroadcastMember(card.tabId);
    });
    el.querySelector(".board-card-more")?.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const btn = e.currentTarget as HTMLElement;
      if (overflowMenuEl) {
        closeTerminalOverflowMenu();
        return;
      }
      openTerminalOverflowMenu(btn, card.tabId);
    });
    el.querySelector(".board-card-min")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onToggleMinimize(card.id);
    });
    el.querySelector(".board-card-close")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onCloseTerminal(card.tabId);
    });
    wireDrag(el, card.id);
    wireResize(el, card.id);
    return el;
  }

  function syncClaudeStatusBadge(card: ClaudeCard): void {
    const el = cardEls.get(card.id);
    if (!el) return;
    const badge = el.querySelector(
      "[data-claude-status]"
    ) as HTMLElement | null;
    if (!badge) return;
    const status = card.agentStatus || "idle";
    badge.dataset.status = status;
    // Running is shown by the light orbiting the card border, not a pill.
    badge.classList.toggle("is-hidden", status === "idle" || status === "running");
    const running = status === "running";
    el.classList.toggle("is-running", running);
    minimapWorld
      .querySelector(`[data-card-id="${CSS.escape(card.id)}"]`)
      ?.classList.toggle("is-running", running);
    const label =
      status === "running"
        ? t("claude.status.running")
        : status === "waiting"
          ? t("claude.status.waiting")
          : status === "done"
            ? t(card.id.startsWith("task-") ? "claude.status.turnEnded" : "claude.status.done")
            : status === "error"
              ? t("claude.status.error")
              : "";
    badge.textContent = label;
  }

  function formatUsd(n: number): string {
    return `$${n < 10 ? n.toFixed(2) : n < 100 ? n.toFixed(1) : Math.round(n)}`;
  }

  function syncClaudeUsageUi(card: ClaudeCard): void {
    const el = cardEls.get(card.id);
    if (!el) return;
    const wrap = el.querySelector("[data-claude-usage]") as HTMLElement | null;
    if (!wrap) return;
    // Plan limits live in the top strip. Cards show this session's context
    // fill as a gauge and what the session has cost so far.
    const ctx = card.usage?.contextPercent;
    const cost = card.usage?.costUsd;
    const hasCtx = typeof ctx === "number";
    const hasCost = typeof cost === "number" && cost > 0;
    if (!hasCtx && !hasCost) {
      wrap.classList.add("is-hidden");
      wrap.replaceChildren();
      wrap.removeAttribute("title");
      return;
    }
    const tips: string[] = [];
    let html = "";
    if (hasCtx) {
      const used = Math.round(ctx);
      const level = used >= 90 ? " is-crit" : used >= 75 ? " is-warn" : "";
      html += `<span class="claude-usage-chip is-ctx${level}" data-kind="ctx"><span class="claude-ctx-gauge" aria-hidden="true"><span style="width:${used}%"></span></span><span class="claude-usage-val">${used}%</span></span>`;
      tips.push(t("claude.usage.contextTip", { used: String(used) }));
    }
    if (hasCost) {
      html += `<span class="claude-usage-chip is-cost" data-kind="cost"><span class="claude-usage-val">${formatUsd(cost)}</span></span>`;
      tips.push(t("claude.usage.costTip", { cost: formatUsd(cost) }));
    }
    wrap.classList.remove("is-hidden");
    wrap.innerHTML = html;
    wrap.title = tips.join(" · ");
  }

  function claudeTitleOf(cardId: string): string {
    const c = cards.find((x) => x.id === cardId);
    return c && c.kind === "claude" ? c.title : cardId;
  }

  function syncClaudeConflictUi(card: ClaudeCard): void {
    const el = cardEls.get(card.id);
    if (!el) return;
    const chip = el.querySelector("[data-claude-conflict]") as HTMLElement | null;
    if (!chip) return;
    const conflicts = editTracker.conflictsFor(card.id);
    el.classList.toggle("has-conflict", conflicts.length > 0);
    minimapWorld
      .querySelector(`[data-card-id="${CSS.escape(card.id)}"]`)
      ?.classList.toggle("has-conflict", conflicts.length > 0);
    if (!conflicts.length) {
      chip.classList.add("is-hidden");
      chip.removeAttribute("title");
      return;
    }
    chip.classList.remove("is-hidden");
    const count = chip.querySelector("[data-claude-conflict-count]");
    if (count) count.textContent = String(conflicts.length);
    chip.title = conflicts
      .map(
        (c) =>
          `${basenamePath(c.file)} ← ${c.others.map(claudeTitleOf).join(", ")}`
      )
      .join("\n");
  }

  function syncAllClaudeConflicts(): void {
    for (const c of cards) if (c.kind === "claude") syncClaudeConflictUi(c);
  }

  window.setInterval(() => {
    if (editTracker.prune()) syncAllClaudeConflicts();
  }, 60_000);

  function openClaudeConflictMenu(anchor: HTMLElement, card: ClaudeCard): void {
    closeTerminalOverflowMenu();
    const conflicts = editTracker.conflictsFor(card.id);
    if (!conflicts.length) return;
    const esc = (v: string) =>
      v.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
    const menu = document.createElement("div");
    menu.className = "board-overflow-menu claude-chrome-menu claude-conflict-menu";
    menu.setAttribute("role", "menu");
    menu.innerHTML = conflicts
      .flatMap((c) =>
        c.others.map(
          (other) => `
      <button type="button" class="board-overflow-item" role="menuitem" data-conflict-file="${esc(c.file)}" title="${esc(c.file)}">
        <span class="board-overflow-label">${esc(basenamePath(c.file))}</span>
        <span class="claude-conflict-peer">${esc(claudeTitleOf(other))}</span>
      </button>`
        )
      )
      .join("");
    document.body.append(menu);
    overflowMenuEl = menu;
    placeClaudeChromeMenu(anchor, menu);
    menu.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest(
        "[data-conflict-file]"
      ) as HTMLElement | null;
      const file = btn?.dataset.conflictFile;
      if (!file) return;
      closeTerminalOverflowMenu();
      showConflictDiff(file);
    });
    document.addEventListener("pointerdown", onOverflowOutside, true);
    document.addEventListener("keydown", onOverflowKeydown, true);
  }

  function showConflictDiff(file: string): void {
    const live = new Set(cards.filter((c) => c.kind === "claude").map((c) => c.id));
    openConflictDiff({
      file,
      entries: editTracker.editsFor(file).filter((e) => live.has(e.cardId)),
      titleOf: claudeTitleOf,
      onFocusCard: focusCard,
    });
  }

  function formatTokens(n: number): string {
    if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
    if (n >= 1000) return `${+(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`;
    return String(Math.round(n));
  }

  function formatDuration(ms: number): string {
    const sec = Math.round(ms / 1000);
    if (sec < 60) return t("claude.usage.durS", { n: String(sec) });
    const min = Math.round(sec / 60);
    if (min < 60) return t("claude.usage.durM", { n: String(min) });
    return t("claude.usage.durHM", {
      h: String(Math.floor(min / 60)),
      m: String(min % 60),
    });
  }

  function openClaudeUsagePopover(anchor: HTMLElement, card: ClaudeCard): void {
    closeTerminalOverflowMenu();
    const u = card.usage;
    if (!u) return;
    const esc = (v: string) =>
      v.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
    const parts: string[] = [];

    const ctx = u.contextPercent;
    if (typeof ctx === "number") {
      const used = Math.round(ctx);
      const level = used >= 90 ? " is-crit" : used >= 75 ? " is-warn" : "";
      const tokens =
        u.contextTokens != null && u.contextSize
          ? t("claude.usage.tokens", {
              used: formatTokens(u.contextTokens),
              size: formatTokens(u.contextSize),
            })
          : `${used}%`;
      parts.push(`
        <div class="cup-ctx${level}">
          <div class="cup-line"><span class="cup-k">${t("claude.usage.popContext")}</span><span class="cup-v">${esc(tokens)}</span></div>
          <div class="cup-gauge" aria-hidden="true"><span style="width:${used}%"></span></div>
          ${used >= 75 ? `<button type="button" class="cup-compact" data-cup-compact>/compact</button>` : ""}
        </div>`);
    }

    const stats: string[] = [];
    if (u.linesAdded != null || u.linesRemoved != null) {
      stats.push(
        `<span class="cup-k">${t("claude.usage.lines")}</span><span class="cup-v"><span class="cup-add">+${u.linesAdded ?? 0}</span> <span class="cup-del">−${u.linesRemoved ?? 0}</span></span>`
      );
    }
    if (typeof u.costUsd === "number" && u.costUsd > 0) {
      stats.push(
        `<span class="cup-k">${t("claude.usage.cost")}</span><span class="cup-v">${formatUsd(u.costUsd)}</span>`
      );
    }
    if (u.durationMs != null) {
      const api =
        u.apiDurationMs
          ? ` <span class="cup-sub">${t("claude.usage.apiTime", { t: formatDuration(u.apiDurationMs) })}</span>`
          : "";
      stats.push(
        `<span class="cup-k">${t("claude.usage.time")}</span><span class="cup-v">${formatDuration(u.durationMs)}${api}</span>`
      );
    }
    if (stats.length) parts.push(`<div class="cup-stats">${stats.join("")}</div>`);

    const edited = [...(claudeEditedFiles.get(card.id)?.values() ?? [])].reverse();
    if (edited.length) {
      const conflicted = new Set(
        editTracker.conflictsFor(card.id).map((c) => c.file)
      );
      const root = card.cwd.replace(/\\/g, "/").replace(/\/$/, "") + "/";
      const shown = edited.slice(0, 30);
      parts.push(`
        <div class="cup-files">
          <div class="cup-head">${t("claude.usage.files")} <span class="cup-sub">${edited.length}</span></div>
          ${shown
            .map((f) => {
              const norm = f.replace(/\\/g, "/");
              const rel = norm.startsWith(root) ? norm.slice(root.length) : norm;
              const slash = rel.lastIndexOf("/");
              const name = slash >= 0 ? rel.slice(slash + 1) : rel;
              const dir = slash >= 0 ? rel.slice(0, slash) : "";
              return `<button type="button" class="cup-file${conflicted.has(f) ? " is-conflict" : ""}" data-cup-file="${esc(f)}" title="${esc(f)}"><span class="cup-file-name">${esc(name)}</span><span class="cup-file-dir">${esc(dir)}</span></button>`;
            })
            .join("")}
          ${edited.length > shown.length ? `<div class="cup-sub cup-more">+${edited.length - shown.length}</div>` : ""}
        </div>`);
    }
    if (!parts.length) return;

    const menu = document.createElement("div");
    menu.className = "board-overflow-menu claude-chrome-menu claude-usage-pop";
    menu.setAttribute("role", "dialog");
    menu.innerHTML = parts.join("");
    document.body.append(menu);
    overflowMenuEl = menu;
    placeClaudeChromeMenu(anchor, menu);
    menu.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("[data-cup-compact]")) {
        closeTerminalOverflowMenu();
        handlers.onClaudeCompact?.(card.id);
        return;
      }
      const file = (target.closest("[data-cup-file]") as HTMLElement | null)
        ?.dataset.cupFile;
      if (file) {
        closeTerminalOverflowMenu();
        handlers.onClaudeOpenFile?.(card.id, file);
      }
    });
    document.addEventListener("pointerdown", onOverflowOutside, true);
    document.addEventListener("keydown", onOverflowKeydown, true);
  }

  async function openClaudeGitPopover(anchor: HTMLElement, card: ClaudeCard): Promise<void> {
    closeTerminalOverflowMenu();
    const peek = await handlers.onClaudeGitPeek?.(card.id);
    if (!peek || overflowMenuEl) return;
    const esc = (v: string) =>
      v.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
    const rtf = new Intl.RelativeTimeFormat(document.documentElement.lang || undefined, {
      numeric: "auto",
      style: "short",
    });
    const ago = (at: number) => {
      const min = Math.round((at - Date.now()) / 60000);
      if (Math.abs(min) < 60) return rtf.format(min, "minute");
      const h = Math.round(min / 60);
      if (Math.abs(h) < 24) return rtf.format(h, "hour");
      return rtf.format(Math.round(h / 24), "day");
    };
    const parts: string[] = [];
    parts.push(
      `<div class="cgp-branch"><span class="cgp-name">${esc(peek.branch)}</span>${peek.upstream ? `<span class="cup-sub">→ ${esc(peek.upstream)}</span>` : ""}</div>`
    );
    if (peek.op) parts.push(`<div class="cgp-op">${esc(peek.op)}</div>`);
    if (peek.status) parts.push(`<div class="cup-sub">${esc(peek.status)}</div>`);
    if (peek.commits.length) {
      parts.push(
        `<div class="cgp-commits">${peek.commits
          .map(
            (c) =>
              `<div class="cgp-commit" title="${esc(c.subject)}"><span class="cgp-hash">${esc(c.hash)}</span><span class="cgp-subject">${esc(c.subject)}</span>${c.claude ? `<span class="cgp-claude" title="${esc(t("git.claudeCommit"))}">${icons.bot(11)}</span>` : ""}<span class="cup-sub">${esc(ago(c.at))}</span></div>`
          )
          .join("")}</div>`
      );
    }
    if (peek.pr) {
      const ci = peek.pr.state === "open" && peek.pr.ci !== "none" ? ` · ${t(`git.ci.${peek.pr.ci}`)}` : "";
      const st = peek.pr.state !== "open" ? ` · ${t(`git.pr.${peek.pr.state}`)}` : "";
      parts.push(
        `<button type="button" class="cgp-pr" data-cgp-pr="${esc(peek.pr.url)}" title="${esc(peek.pr.title)}">#${peek.pr.number}${esc(st + ci)}</button>`
      );
    }
    parts.push(`<button type="button" class="cgp-open" data-cgp-open>${t("claude.git.openDrawer")}</button>`);

    const menu = document.createElement("div");
    menu.className = "board-overflow-menu claude-chrome-menu claude-usage-pop claude-git-pop";
    menu.setAttribute("role", "dialog");
    menu.innerHTML = parts.join("");
    document.body.append(menu);
    overflowMenuEl = menu;
    placeClaudeChromeMenu(anchor, menu);
    menu.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      const url = (target.closest("[data-cgp-pr]") as HTMLElement | null)?.dataset.cgpPr;
      if (url) {
        closeTerminalOverflowMenu();
        handlers.onOpenExternal(url);
        return;
      }
      if (target.closest("[data-cgp-open]")) {
        closeTerminalOverflowMenu();
        handlers.onClaudeOpenGit?.(card.id);
      }
    });
    document.addEventListener("pointerdown", onOverflowOutside, true);
    document.addEventListener("keydown", onOverflowKeydown, true);
  }

  function syncClaudeChromeUi(card: ClaudeCard): void {
    const el = cardEls.get(card.id);
    if (!el) return;
    syncClaudeSubagentChrome(card);
    syncClaudeVerifyUi(card);
    const modeLabel = el.querySelector(
      "[data-claude-mode-label]"
    ) as HTMLElement | null;
    if (modeLabel) modeLabel.textContent = claudeModeLabel(card.permissionMode);
    const modeBtn = el.querySelector(
      "[data-claude-mode]"
    ) as HTMLElement | null;
    if (modeBtn) {
      modeBtn.title = t("claude.mode.chipTip");
      modeBtn.setAttribute("aria-label", t("claude.mode.chipTip"));
    }
    const modelLabel = el.querySelector(
      "[data-claude-model-label]"
    ) as HTMLElement | null;
    if (modelLabel) modelLabel.textContent = claudeModelChipLabel(card);
    const modelBtn = el.querySelector(
      "[data-claude-model]"
    ) as HTMLElement | null;
    if (modelBtn) {
      const tip = t(card.agent === "gemini" ? "gemini.model.chipTip" : "claude.model.chipTip");
      modelBtn.title = tip;
      modelBtn.setAttribute("aria-label", tip);
    }
  }

  function placeClaudeChromeMenu(anchor: HTMLElement, menu: HTMLElement): void {
    chromeMenuAnchor = anchor;
    anchor.setAttribute("aria-expanded", "true");
    const rect = anchor.getBoundingClientRect();
    // Stay inside the board area so menus never cover the sidebar.
    const v = viewport.getBoundingClientRect();
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    let left = rect.left;
    let top = rect.top - mh - 4;
    left = Math.max(v.left + 8, Math.min(left, v.right - mw - 8));
    if (top < v.top + 8) top = Math.min(v.bottom - mh - 8, rect.bottom + 4);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  function openClaudeModeMenu(anchor: HTMLElement, card: ClaudeCard): void {
    closeTerminalOverflowMenu();
    const current =
      handlers.onClaudeReadPermissionMode?.(card.id) ||
      card.permissionMode ||
      "auto";
    const menu = document.createElement("div");
    menu.className = "board-overflow-menu claude-chrome-menu";
    menu.setAttribute("role", "menu");
    menu.innerHTML = CLAUDE_PERMISSION_MODES.map(
      (m) => `
      <button type="button" class="board-overflow-item${m.id === current ? " is-active" : ""}" role="menuitemradio" aria-checked="${m.id === current ? "true" : "false"}" data-mode="${m.id}" title="${t(m.tipKey)}">
        <span class="board-overflow-label">${t(m.labelKey)}</span>
        ${m.id === current ? `<span class="board-overflow-ico" aria-hidden="true">${icons.check(13)}</span>` : ""}
      </button>`
    ).join("");
    document.body.append(menu);
    overflowMenuEl = menu;
    placeClaudeChromeMenu(anchor, menu);

    menu.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest(
        "[data-mode]"
      ) as HTMLElement | null;
      const mode = btn?.dataset.mode as ClaudePermissionMode | undefined;
      if (!mode) return;
      closeTerminalOverflowMenu();
      handlers.onClaudeSetPermissionMode(card.id, mode);
    });
    document.addEventListener("pointerdown", onOverflowOutside, true);
    document.addEventListener("keydown", onOverflowKeydown, true);
  }

  /** Codex card: its models, then the effort levels of the current one. */
  async function openCodexModelMenu(anchor: HTMLElement, card: ClaudeCard): Promise<void> {
    closeTerminalOverflowMenu();
    const models = codexModels().length ? codexModels() : await refreshCodexModels();
    // Closed, or another menu opened, while the list loaded.
    if (!anchor.isConnected || overflowMenuEl) return;
    void refreshCodexModels();
    const current = models.find((m) => m.id === card.usage?.modelId);
    const effortNow = card.usage?.effortLevel;
    const row = (attr: string, id: string, label: string, on: boolean) => `
      <button type="button" class="board-overflow-item${on ? " is-active" : ""}" role="menuitemradio" aria-checked="${on}" ${attr}="${escapeHtml(id)}">
        <span class="board-overflow-label">${escapeHtml(label)}</span>
        ${on ? `<span class="board-overflow-ico" aria-hidden="true">${icons.check(13)}</span>` : ""}
      </button>`;
    const menu = document.createElement("div");
    menu.className = "board-overflow-menu claude-chrome-menu claude-model-picker";
    menu.setAttribute("role", "menu");
    menu.innerHTML = models.length
      ? `<div class="claude-picker-head">${t("claude.model.pickerTitle")}</div>
      ${models
        .filter((m) => !m.hidden || m === current)
        .map((m) => row("data-model", m.id, m.label, m === current))
        .join("")}
      ${
        current?.efforts.length
          ? `<div class="claude-picker-head">${t("claude.effort.label")}</div>
      ${current.efforts
        .map((e) => row("data-effort", e, claudeEffortLabel(e) ?? e, e === effortNow))
        .join("")}`
          : ""
      }`
      : `<div class="claude-picker-head">${t("codex.model.none")}</div>`;
    document.body.append(menu);
    overflowMenuEl = menu;
    placeClaudeChromeMenu(anchor, menu);
    menu.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-model], [data-effort]");
      if (!btn) return;
      closeTerminalOverflowMenu();
      const model = btn.dataset.model ?? current?.id;
      if (model) handlers.onCodexSetModel(card.id, model, btn.dataset.effort ?? effortNow);
    });
    document.addEventListener("pointerdown", onOverflowOutside, true);
    document.addEventListener("keydown", onOverflowKeydown, true);
  }

  function openGeminiModelMenu(anchor: HTMLElement, card: ClaudeCard): void {
    closeTerminalOverflowMenu();
    const menu = document.createElement("div");
    menu.className = "board-overflow-menu claude-chrome-menu claude-model-picker";
    menu.setAttribute("role", "menu");
    // Picks up a CLI update for the next time the menu opens.
    void refreshGeminiModels();
    menu.innerHTML = geminiModels().map((m) => {
      const on = m.id === card.agentModel;
      return `
      <button type="button" class="board-overflow-item${on ? " is-active" : ""}" role="menuitemradio" aria-checked="${on}" data-model="${m.id}">
        <span class="board-overflow-label">${escapeHtml(m.label)}</span>
        ${on ? `<span class="board-overflow-ico" aria-hidden="true">${icons.check(13)}</span>` : ""}
      </button>`;
    }).join("");
    document.body.append(menu);
    overflowMenuEl = menu;
    placeClaudeChromeMenu(anchor, menu);
    menu.addEventListener("click", (e) => {
      const model = (e.target as HTMLElement).closest<HTMLElement>("[data-model]")?.dataset.model;
      if (!model) return;
      closeTerminalOverflowMenu();
      handlers.onGeminiSetModel(card.id, model);
    });
    document.addEventListener("pointerdown", onOverflowOutside, true);
    document.addEventListener("keydown", onOverflowKeydown, true);
  }

  function openClaudeModelMenu(anchor: HTMLElement, card: ClaudeCard): void {
    if (card.agent === "codex") {
      void openCodexModelMenu(anchor, card);
      return;
    }
    if (card.agent === "gemini") {
      openGeminiModelMenu(anchor, card);
      return;
    }
    closeTerminalOverflowMenu();
    // Picks up a `claude` update for the next time the menu opens.
    void refreshClaudeModelCatalog();
    const effortNow =
      card.effortLevel ||
      (card.usage?.effortLevel as ClaudeEffortLevel | undefined) ||
      "medium";
    const effortLabel =
      claudeEffortLabel(effortNow) || t("claude.effort.medium");

    const menu = document.createElement("div");
    menu.className = "board-overflow-menu claude-chrome-menu claude-model-picker";
    menu.setAttribute("role", "menu");
    menu.innerHTML = `
      <div class="claude-picker-head">${t("claude.model.pickerTitle")}</div>
      ${claudeModelsPrimary().map((m) => claudeModelRowHtml(m, card)).join("")}
      <button type="button" class="board-overflow-item claude-picker-sub" data-open-effort>
        <span class="board-overflow-label">${t("claude.effort.label")}</span>
        <span class="claude-picker-subval">${effortLabel}</span>
        <span class="board-overflow-ico" aria-hidden="true">${icons.chevronRight(13)}</span>
      </button>
      <button type="button" class="board-overflow-item claude-picker-sub" data-open-more>
        <span class="board-overflow-label">${t("claude.model.more")}</span>
        <span class="board-overflow-ico" aria-hidden="true">${icons.chevronRight(13)}</span>
      </button>`;
    document.body.append(menu);
    overflowMenuEl = menu;
    placeClaudeChromeMenu(anchor, menu);

    let flyoutKind: "effort" | "more" | null = null;
    let closeFlyTimer: number | undefined;

    const clearCloseFlyTimer = () => {
      if (closeFlyTimer != null) {
        window.clearTimeout(closeFlyTimer);
        closeFlyTimer = undefined;
      }
    };

    const closeFlyout = () => {
      clearCloseFlyTimer();
      document.querySelectorAll(".claude-picker-flyout").forEach((n) => n.remove());
      flyoutKind = null;
      menu
        .querySelectorAll(".claude-picker-sub.is-open")
        .forEach((n) => n.classList.remove("is-open"));
    };

    const scheduleCloseFlyout = () => {
      clearCloseFlyTimer();
      // Longer grace so the pointer can cross the gap into the flyout.
      closeFlyTimer = window.setTimeout(() => closeFlyout(), 280);
    };

    const openSubmenu = (
      kind: "effort" | "more",
      fromBtn: HTMLElement
    ): void => {
      clearCloseFlyTimer();
      if (flyoutKind === kind) {
        const existing = document.querySelector(".claude-picker-flyout");
        if (existing) return;
      }
      closeFlyout();
      clearCloseFlyTimer();
      flyoutKind = kind;
      fromBtn.classList.add("is-open");
      const fly = document.createElement("div");
      fly.className =
        "board-overflow-menu claude-chrome-menu claude-picker-flyout";
      fly.setAttribute("role", "menu");
      if (kind === "effort") {
        fly.classList.add("claude-effort-flyout");
        fly.innerHTML = `
        <div class="claude-effort-desc">${t("claude.effort.desc")}</div>
        ${claudeEffortLevelsFor(card).map((e) => {
          const selected = e.id === effortNow;
          const badge = e.recommended
            ? `<span class="claude-picker-badge">${t("claude.effort.recommended")}</span>`
            : "";
          return `
        <button type="button" class="board-overflow-item${selected ? " is-active" : ""}" role="menuitemradio" data-effort="${e.id}" title="${t(e.tipKey)}">
          <span class="board-overflow-label">${t(e.labelKey)}</span>
          ${badge}
          ${selected ? `<span class="board-overflow-ico" aria-hidden="true">${icons.check(13)}</span>` : ""}
        </button>`;
        }).join("")}`;
      } else {
        fly.classList.add("claude-more-flyout");
        fly.innerHTML = claudeModelsMore().map((m) =>
          claudeModelRowHtml(m, card)
        ).join("");
      }
      document.body.append(fly);
      const parentRect = menu.getBoundingClientRect();
      const btnRect = fromBtn.getBoundingClientRect();
      const fw = fly.offsetWidth;
      const fh = fly.offsetHeight;
      // Overlap 2px so hover doesn't fall through the gap.
      let left = parentRect.right - 2;
      if (left + fw > window.innerWidth - 8) {
        left = Math.max(8, parentRect.left - fw + 2);
      }
      let top = btnRect.top;
      top = Math.max(8, Math.min(top, window.innerHeight - fh - 8));
      fly.style.left = `${left}px`;
      fly.style.top = `${top}px`;

      fly.addEventListener("pointerenter", () => clearCloseFlyTimer());
      fly.addEventListener("pointerleave", () => scheduleCloseFlyout());
      fly.addEventListener("click", (ev) => {
        const effortBtn = (ev.target as HTMLElement).closest(
          "[data-effort]"
        ) as HTMLElement | null;
        if (effortBtn?.dataset.effort) {
          closeTerminalOverflowMenu();
          handlers.onClaudeSetEffort(
            card.id,
            effortBtn.dataset.effort as ClaudeEffortLevel
          );
          return;
        }
        const modelBtn = (ev.target as HTMLElement).closest(
          "[data-model]"
        ) as HTMLElement | null;
        if (modelBtn?.dataset.model) {
          closeTerminalOverflowMenu();
          handlers.onClaudeSetModel(card.id, modelBtn.dataset.model);
        }
      });
      fly.addEventListener("pointerdown", (ev) => ev.stopPropagation());
    };

    const wireSubHover = (sel: string, kind: "effort" | "more") => {
      const btn = menu.querySelector(sel) as HTMLElement | null;
      if (!btn) return;
      btn.addEventListener("pointerenter", () => openSubmenu(kind, btn));
      btn.addEventListener("pointerleave", (e) => {
        const to = e.relatedTarget;
        if (to instanceof Element && to.closest(".claude-picker-flyout")) {
          clearCloseFlyTimer();
          return;
        }
        scheduleCloseFlyout();
      });
      // Keep click as a fallback for touch / keyboard activation.
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openSubmenu(kind, btn);
      });
    };
    wireSubHover("[data-open-effort]", "effort");
    wireSubHover("[data-open-more]", "more");

    menu.addEventListener("pointerleave", (e) => {
      const to = e.relatedTarget;
      if (to instanceof Element && to.closest(".claude-picker-flyout")) return;
      scheduleCloseFlyout();
    });

    menu.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest(
        "[data-model]"
      ) as HTMLElement | null;
      if (!btn?.dataset.model) return;
      if (btn.closest("[data-open-more], [data-open-effort]")) return;
      closeTerminalOverflowMenu();
      handlers.onClaudeSetModel(card.id, btn.dataset.model);
    });
    document.addEventListener("pointerdown", onOverflowOutside, true);
    document.addEventListener("keydown", onOverflowKeydown, true);
  }

  function openClaudeOverflowMenu(
    anchor: HTMLElement,
    cardId: string
  ): void {
    closeTerminalOverflowMenu();
    const menu = document.createElement("div");
    menu.className = "board-overflow-menu";
    menu.setAttribute("role", "menu");
    menu.innerHTML = `
      <button type="button" class="board-overflow-item" role="menuitem" data-action="cwd-fit">
        <span class="board-overflow-ico" aria-hidden="true">${icons.tileFit(14)}</span>
        <span class="board-overflow-label">${t("board.menu.fitCwd")}</span>
      </button>
      <button type="button" class="board-overflow-item" role="menuitem" data-action="cwd-gather">
        <span class="board-overflow-ico" aria-hidden="true">${icons.gatherPair(14)}</span>
        <span class="board-overflow-label">${t("board.menu.gatherCwd")}</span>
      </button>
      <button type="button" class="board-overflow-item" role="menuitem" data-action="worktree">
        <span class="board-overflow-ico" aria-hidden="true">${icons.gitBranch(14)}</span>
        <span class="board-overflow-label">${t("claude.worktree")}</span>
      </button>
      <button type="button" class="board-overflow-item" role="menuitem" data-action="verify">
        <span class="board-overflow-ico" aria-hidden="true">${icons.checkCircle(14)}</span>
        <span class="board-overflow-label">${t("verify.menuRun")}</span>
      </button>`;
    document.body.append(menu);
    overflowMenuEl = menu;

    const rect = anchor.getBoundingClientRect();
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    let left = rect.right - mw;
    let top = rect.bottom + 4;
    left = Math.max(8, Math.min(left, window.innerWidth - mw - 8));
    if (top + mh > window.innerHeight - 8) {
      top = Math.max(8, rect.top - mh - 4);
    }
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    menu.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest(
        "[data-action]"
      ) as HTMLElement | null;
      if (!btn?.dataset.action) return;
      closeTerminalOverflowMenu();
      if (btn.dataset.action === "cwd-fit") {
        gatherCwdPair(cardId);
        return;
      }
      if (btn.dataset.action === "cwd-gather") {
        gatherCwdLinkedRow(cardId);
        return;
      }
      handlers.onClaudeOverflowAction(
        cardId,
        btn.dataset.action as ClaudeOverflowAction
      );
    });
    document.addEventListener("pointerdown", onOverflowOutside, true);
    document.addEventListener("keydown", onOverflowKeydown, true);
  }

  const nextPicks = new Map<string, ClaudeNextPick[]>();
  const nextRun = new Map<
    string,
    { name: string; done: number; total: number }
  >();

  function nextReasonText(p: ClaudeNextPick): string {
    const r = p.reason;
    if (r.kind === "edited") return t("next.reason.edited", { count: String(r.count) });
    if (r.kind === "verify") return t("next.reason.verify");
    return r.days === undefined
      ? t("next.reason.deployFirst")
      : t("next.reason.deploy", { days: String(r.days) });
  }

  function syncClaudeNextUi(cardId: string): void {
    const host = cardEls
      .get(cardId)
      ?.querySelector("[data-claude-next]") as HTMLElement | null;
    if (!host) return;
    host.replaceChildren();
    const run = nextRun.get(cardId);
    const picks = nextPicks.get(cardId) ?? [];
    if (run) {
      const label = document.createElement("span");
      label.className = "claude-next-run";
      const spin = document.createElement("span");
      spin.className = "claude-next-spin";
      spin.setAttribute("aria-hidden", "true");
      const text = document.createElement("span");
      text.className = "claude-next-run-text";
      text.textContent = t("next.run", {
        name: run.name,
        done: String(run.done),
        total: String(run.total),
      });
      const view = document.createElement("button");
      view.type = "button";
      view.className = "claude-next-pick";
      view.textContent = t("next.view");
      view.addEventListener("click", () => handlers.onClaudeNextView?.(cardId));
      label.append(spin, text);
      host.append(label, view);
      return;
    }
    if (!picks.length) return;
    for (const p of picks) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "claude-next-pick" + (p.main ? " is-main" : "");
      b.title = nextReasonText(p);
      if (p.main) {
        const go = document.createElement("span");
        go.className = "claude-next-go";
        go.setAttribute("aria-hidden", "true");
        go.textContent = "▶";
        b.append(go);
      }
      const name = document.createElement("span");
      name.className = "claude-next-name";
      name.textContent = p.name;
      b.append(name);
      if (p.lastOk) {
        const ok = document.createElement("span");
        ok.className = "claude-next-ok";
        ok.setAttribute("aria-hidden", "true");
        ok.textContent = "✓";
        b.append(ok);
      }
      b.addEventListener("click", () => handlers.onClaudeNextPick?.(cardId, p));
      host.append(b);
    }
    const x = document.createElement("button");
    x.type = "button";
    x.className = "claude-next-x";
    x.title = t("next.dismiss");
    x.setAttribute("aria-label", t("next.dismiss"));
    x.textContent = "✕";
    x.addEventListener("click", () => {
      const cur = nextPicks.get(cardId) ?? [];
      nextPicks.delete(cardId);
      syncClaudeNextUi(cardId);
      handlers.onClaudeNextDismiss?.(cardId, cur);
    });
    host.append(x);
  }

  function claudeSubagentChildren(parentId: string): ClaudeCard[] {
    return cards.filter(
      (c): c is ClaudeCard => c.kind === "claude" && c.parentCardId === parentId
    );
  }

  function registerChildCardId(parentId: string, childId: string): void {
    const parent = cards.find(
      (c): c is ClaudeCard => c.kind === "claude" && c.id === parentId
    );
    if (!parent) return;
    const set = new Set(parent.childCardIds ?? []);
    set.add(childId);
    parent.childCardIds = [...set];
  }

  function unregisterChildCardId(parentId: string, childId: string): void {
    const parent = cards.find(
      (c): c is ClaudeCard => c.kind === "claude" && c.id === parentId
    );
    if (!parent?.childCardIds) return;
    const next = parent.childCardIds.filter((id) => id !== childId);
    if (next.length) parent.childCardIds = next;
    else delete parent.childCardIds;
  }

  /** Closing a sub-agent (or its parent) drops the stale link on the other side. */
  function pruneSubagentLinksAfterRemoval(removeIds: string[]): void {
    const gone = new Set(removeIds);
    let touched = false;
    for (const c of cards) {
      if (c.kind !== "claude") continue;
      if (c.parentCardId && gone.has(c.parentCardId)) {
        delete c.parentCardId;
        if (c.sourceCardId && gone.has(c.sourceCardId)) delete c.sourceCardId;
        syncClaudeSubagentChrome(c);
        touched = true;
      }
      if (c.childCardIds?.some((id) => gone.has(id))) {
        const next = c.childCardIds.filter((id) => !gone.has(id));
        if (next.length) c.childCardIds = next;
        else delete c.childCardIds;
        touched = true;
      }
    }
    if (touched) {
      syncAllSubagentStrips();
      updateLinks();
    }
  }

  function claudeSubagentRoleText(card: ClaudeCard): string {
    const custom = card.subagentRoleLabel?.trim();
    if (card.subagentRole && card.subagentRole !== "custom") {
      const preset = SUBAGENT_ROLE_PRESETS.find((p) => p.id === card.subagentRole);
      if (preset) {
        const translated = t(preset.labelKey);
        return translated === preset.labelKey ? preset.label : translated;
      }
    }
    return custom || t("subagent.role.custom");
  }

  function claudeSubagentStatusKey(card: ClaudeCard): string {
    if (card.subagentReturnedAt) return "returned";
    const s = card.agentStatus || "idle";
    return s === "running" || s === "waiting" || s === "done" || s === "error"
      ? s
      : "idle";
  }

  function syncClaudeSubagentStrip(parent: ClaudeCard): void {
    const el = cardEls.get(parent.id);
    const strip = el?.querySelector(
      "[data-claude-subagents]"
    ) as HTMLElement | null;
    if (!strip) return;
    const kids = claudeSubagentChildren(parent.id);
    if (!kids.length) {
      strip.classList.add("is-hidden");
      strip.replaceChildren();
      return;
    }
    strip.classList.remove("is-hidden");
    strip.replaceChildren();
    let cost = 0;
    for (const k of kids) {
      const c = k.usage?.costUsd;
      if (typeof c === "number" && Number.isFinite(c)) cost += c;
    }
    const label = document.createElement("span");
    label.className = "claude-subagents-label";
    const base = t("subagent.stripLabel", { n: String(kids.length) });
    label.textContent = cost > 0 ? `${base} · ${formatUsd(cost)}` : base;
    strip.append(label);
    const list = document.createElement("span");
    list.className = "claude-subagents-list";
    for (const child of kids) {
      const statusKey = claudeSubagentStatusKey(child);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className =
        "claude-subagent-chip" + (child.minimized ? " is-minimized" : "");
      chip.dataset.subId = child.id;
      chip.dataset.status = statusKey;
      chip.title = `${claudeSubagentRoleText(child)} · ${child.title}${
        child.subagentWorktree ? `\n${child.subagentWorktree}` : ""
      }`;
      const role = document.createElement("span");
      role.className = "claude-subagent-role";
      role.textContent = claudeSubagentRoleText(child);
      const name = document.createElement("span");
      name.className = "claude-subagent-title";
      name.textContent = child.title;
      const state = document.createElement("span");
      state.className = "claude-subagent-state";
      state.textContent = t(`subagent.status.${statusKey}`);
      chip.append(role, name, state);
      list.append(chip);
    }
    strip.append(list);
    const allMin = kids.every((k) => k.minimized);
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "claude-subagents-toggle";
    toggle.dataset.subCollapse = "1";
    toggle.textContent = allMin ? t("subagent.expand") : t("subagent.collapse");
    toggle.title = toggle.textContent;
    strip.append(toggle);
  }

  function syncAllSubagentStrips(): void {
    for (const c of cards) {
      if (c.kind === "claude") syncClaudeSubagentStrip(c);
    }
  }

  function syncClaudeSubagentChrome(card: ClaudeCard): void {
    const el = cardEls.get(card.id);
    if (!el) return;
    const roleBadge = el.querySelector(
      "[data-claude-sub-role]"
    ) as HTMLElement | null;
    if (roleBadge) {
      const isChild = Boolean(card.parentCardId);
      roleBadge.classList.toggle("is-hidden", !isChild);
      roleBadge.textContent = isChild
        ? t("subagent.badge", { role: claudeSubagentRoleText(card) })
        : "";
      roleBadge.title = isChild ? card.title : "";
    }
    const ret = el.querySelector(
      "[data-claude-return]"
    ) as HTMLButtonElement | null;
    if (ret) {
      const isChild = Boolean(card.parentCardId);
      ret.classList.toggle("is-hidden", !isChild);
      ret.textContent = card.subagentReturnedAt
        ? t("subagent.returnLabelAgain")
        : t("subagent.returnLabel");
      ret.title = ret.textContent;
    }
  }

  function syncClaudeVerifyUi(card: ClaudeCard): void {
    const el = cardEls.get(card.id);
    if (!el) return;
    const badge = el.querySelector(
      "[data-claude-verify]"
    ) as HTMLButtonElement | null;
    if (!badge) return;
    const v = card.verify;
    if (!v) {
      badge.classList.add("is-hidden");
      badge.dataset.status = "";
      badge.replaceChildren();
      badge.removeAttribute("title");
      return;
    }
    badge.classList.remove("is-hidden");
    badge.dataset.status = v.status;
    const label =
      v.status === "verifying"
        ? t("verify.status.verifying")
        : v.status === "passed"
          ? t("verify.status.passed")
          : v.status === "failed"
            ? t("verify.status.failed")
            : v.status === "error"
              ? t("verify.status.error")
              : "";
    badge.innerHTML =
      v.status === "verifying"
        ? `<span class="claude-verify-spin" aria-hidden="true">${icons.loading(11)}</span><span>${label}</span>`
        : `<span class="claude-verify-dot" aria-hidden="true"></span><span>${label}</span>`;
    const tip = [v.summary || v.message || "", t("verify.badgeTip")]
      .filter(Boolean)
      .join(" · ");
    badge.title = tip;
    badge.setAttribute("aria-label", `${label} · ${t("verify.badgeTip")}`);
  }

  function buildClaudeCard(card: ClaudeCard): HTMLElement {
    const el = document.createElement("article");
    el.className = "board-card board-card-claude";
    el.tabIndex = -1;
    el.dataset.cardId = card.id;
    el.dataset.tabId = card.tabId;
    // Codex / Gemini: CSS hides the Claude-only chrome (mode, model, + 서브).
    if (card.agent) el.dataset.agent = card.agent;
    el.innerHTML = `
      <header class="board-card-head">
        <span class="board-card-ico board-card-ico-claude" aria-hidden="true">${
          card.agent === "codex" ? icons.terminal(13) : card.agent === "gemini" ? icons.sparkles(13) : icons.bot(13)
        }</span>
        <span class="board-card-title"></span>
        ${card.agent ? `<span class="claude-agent-tag">${AGENT_NAMES[card.agent]}</span>` : ""}
        <span class="claude-sub-role is-hidden" data-claude-sub-role></span>
        <span class="board-card-git" data-claude-git></span>
        <button type="button" class="claude-conflict-chip is-hidden" data-claude-conflict aria-haspopup="menu">${icons.alert(11)}<span data-claude-conflict-count></span></button>
        <span class="claude-usage" data-claude-usage role="button" aria-haspopup="dialog" aria-live="polite"></span>
        <button type="button" class="claude-verify-badge is-hidden" data-claude-verify data-status=""></button>
        <span class="board-card-status is-hidden" data-claude-status data-status="idle"></span>
        <div class="board-card-actions">
          <button type="button" class="icon ghost board-card-more" data-i18n-title="board.menu.more" title="${t("board.menu.more")}" aria-label="${t("board.menu.more")}" aria-haspopup="menu">${icons.more(13)}</button>
          <button type="button" class="icon ghost board-card-min" data-i18n-title="board.minimize" title="Minimize">${icons.chevronDown(12)}</button>
          <button type="button" class="icon ghost board-card-close" data-i18n-title="board.close" title="Close">×</button>
        </div>
      </header>
      <div class="claude-subagents is-hidden" data-claude-subagents></div>
      <div class="board-card-body">
        <div class="board-term-host" data-term-host></div>
        <div class="claude-chrome" data-claude-chrome>
          <button type="button" class="mode-chip claude-chrome-chip" data-claude-mode aria-haspopup="menu" aria-expanded="false">
            <span class="mode-icon" aria-hidden="true">${icons.lockView(12)}</span>
            <span data-claude-mode-label></span>
            <span class="mode-caret" aria-hidden="true">${icons.chevronDown(12)}</span>
          </button>
          <button type="button" class="model-chip claude-chrome-chip" data-claude-model aria-haspopup="menu" aria-expanded="false">
            <span class="mode-icon" aria-hidden="true">${icons.sparkles(12)}</span>
            <span data-claude-model-label></span>
            <span class="mode-caret" aria-hidden="true">${icons.chevronDown(12)}</span>
          </button>
          ${card.agent === "gemini" ? `<button type="button" class="claude-chrome-chip gemini-slow is-hidden" data-gemini-slow aria-haspopup="menu" aria-expanded="false">${t("gemini.slow")}</button>` : ""}
          <div class="claude-next" data-claude-next></div>
          <button type="button" class="claude-chrome-chip claude-subagent-btn" data-claude-subagent title="${t("subagent.addTitle")}">${t("subagent.add")}</button>
          <button type="button" class="claude-chrome-chip claude-return-btn is-hidden" data-claude-return>${t("subagent.returnLabel")}</button>
          <input type="file" class="claude-file-input" data-claude-file-input multiple hidden />
          <button type="button" class="icon ghost claude-attach-btn" data-claude-attach data-i18n-title="claude.attach" title="${t("claude.attach")}" aria-label="${t("claude.attach")}">${icons.attach(15)}</button>
          <button type="button" class="icon ghost claude-attach-btn board-card-handoff" data-claude-handoff draggable="true" data-i18n-title="board.handoff" title="${t("board.handoff")}" aria-label="${t("board.handoff")}">${icons.paperPlane(15)}</button>
        </div>
        <div class="claude-drop-hint" data-claude-drop-hint data-i18n="claude.attach.dropHint" aria-hidden="true">${t("claude.attach.dropHint")}</div>
      </div>
      ${CARD_RESIZE_EDGES_HTML}
    `;
    (el.querySelector(".board-card-title") as HTMLElement).textContent =
      card.title;
    (el.querySelector(".board-card-title") as HTMLElement).title = card.cwd;
    syncClaudeUsageUi(card);
    syncClaudeChromeUi(card);
    syncClaudeConflictUi(card);
    queueMicrotask(() => syncClaudeNextUi(card.id));

    // File paths → Claude prompt (DnD + paperclip picker).
    const body = el.querySelector(".board-card-body") as HTMLElement;
    const fileInput = el.querySelector(
      "[data-claude-file-input]"
    ) as HTMLInputElement;
    const attachBtn = el.querySelector(
      "[data-claude-attach]"
    ) as HTMLButtonElement;
    let fileDragDepth = 0;
    const isFileDrag = (dt: DataTransfer | null) =>
      !!dt &&
      [...dt.types].some(
        (t) =>
          t === "Files" ||
          t === INBOX_DND_TYPE ||
          t === WEB_DND_TYPE ||
          t === PDF_DND_TYPE ||
          t === PDF_QUOTE_DND_TYPE
      );
    const setFileDragover = (on: boolean) => {
      el.classList.toggle("is-file-dragover", on);
    };
    attachBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      setFocus({ kind: "claude", cardId: card.id, tabId: card.tabId });
      fileInput.click();
    });
    fileInput.addEventListener("change", () => {
      const files = [...(fileInput.files || [])];
      fileInput.value = "";
      if (!files.length) return;
      handlers.onClaudeInsertFiles?.(card.id, files);
    });

    // 넘기기: only this icon starts a handoff drag; the header still moves the card.
    const handoffBtn = el.querySelector(
      "[data-claude-handoff]"
    ) as HTMLButtonElement;
    // "+ 서브" sub-agent sheet trigger.
    const subagentBtn = el.querySelector(
      "[data-claude-subagent]"
    ) as HTMLButtonElement;
    subagentBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    subagentBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      setFocus({ kind: "claude", cardId: card.id, tabId: card.tabId });
      handlers.onClaudeOpenSubagent?.(card.id);
    });

    // Child sub-agent: "결과 부모로 보내기".
    const returnBtn = el.querySelector(
      "[data-claude-return]"
    ) as HTMLButtonElement;
    returnBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    returnBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      handlers.onClaudeReturnToParent?.(card.id);
    });

    // Local verify badge → log viewer.
    const verifyBadge = el.querySelector(
      "[data-claude-verify]"
    ) as HTMLButtonElement;
    verifyBadge.addEventListener("pointerdown", (e) => e.stopPropagation());
    verifyBadge.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      handlers.onClaudeVerifyAction?.(card.id, "open");
    });

    // Parent card's compact child strip: chip focuses the child, toggle collapses/expands all.
    const stripEl = el.querySelector(
      "[data-claude-subagents]"
    ) as HTMLElement;
    stripEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    stripEl.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const target = e.target as HTMLElement;
      if (target.closest("[data-sub-collapse]")) {
        const kids = claudeSubagentChildren(card.id);
        if (!kids.length) return;
        const allMin = kids.every((k) => k.minimized);
        for (const k of kids) boardSelf?.setMinimized(k.id, !allMin);
        syncAllSubagentStrips();
        return;
      }
      const chip = target.closest("[data-sub-id]") as HTMLElement | null;
      const id = chip?.dataset.subId;
      if (!id) return;
      const child = cards.find(
        (c): c is ClaudeCard => c.kind === "claude" && c.id === id
      );
      if (!child) return;
      if (child.minimized) boardSelf?.setMinimized(child.id, false);
      focusCard(child.id);
    });

    handoffBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    handoffBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      playHandoffHint(handoffBtn, card.id);
    });
    handoffBtn.addEventListener("dragstart", (e) => {
      if (!e.dataTransfer) return;
      e.stopPropagation();
      handoffSourceId = card.id;
      e.dataTransfer.setData(HANDOFF_DND_TYPE, card.id);
      e.dataTransfer.effectAllowed = "copy";
      const live = liveClaude();
      const chip = document.createElement("div");
      chip.className = "handoff-drag-chip";
      chip.textContent = live?.title || card.title;
      document.body.append(chip);
      e.dataTransfer.setDragImage(chip, 12, 12);
      setTimeout(() => chip.remove(), 0);
      root.classList.add("is-handoff-dragging");
      el.classList.add("is-handoff-source");
    });
    handoffBtn.addEventListener("dragend", () => {
      endHandoffDrag();
    });
    body.addEventListener("dragenter", (e) => {
      if (!isFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      fileDragDepth += 1;
      setFileDragover(true);
    });
    body.addEventListener("dragover", (e) => {
      if (!isFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      setFileDragover(true);
    });
    body.addEventListener("dragleave", (e) => {
      if (!isFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      fileDragDepth = Math.max(0, fileDragDepth - 1);
      if (fileDragDepth === 0) setFileDragover(false);
    });
    body.addEventListener("drop", (e) => {
      if (!isFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      fileDragDepth = 0;
      setFileDragover(false);
      const webId = e.dataTransfer?.getData(WEB_DND_TYPE);
      if (webId) {
        const web = cards.find((c) => c.id === webId);
        if (web?.kind !== "web") return;
        webAiHooks.get(web.id)?.link(card.id);
        setFocus({ kind: "claude", cardId: card.id, tabId: card.tabId });
        const title = web.title.replace(/["\r\n]+/g, " ").trim();
        handlers.onClaudeInsertText?.(
          card.id,
          `[web:${web.id} "${title}" ${web.url}] `
        );
        return;
      }
      const quotePdfId = e.dataTransfer?.getData(PDF_QUOTE_DND_TYPE);
      if (quotePdfId) {
        const pdf = cards.find((c) => c.id === quotePdfId);
        if (pdf?.kind !== "pdf") return;
        pdf.sourceCardId = card.id;
        updateLinks();
        schedulePersist();
        pdfQuoteSenders.get(pdf.id)?.();
        return;
      }
      const pdfId = e.dataTransfer?.getData(PDF_DND_TYPE);
      if (pdfId) {
        const pdf = cards.find((c) => c.id === pdfId);
        if (pdf?.kind !== "pdf") return;
        pdf.sourceCardId = card.id;
        updateLinks();
        schedulePersist();
        setFocus({ kind: "claude", cardId: card.id, tabId: card.tabId });
        handlers.onClaudeInsertText?.(card.id, pdfReference(pdf));
        return;
      }
      const entryId = e.dataTransfer?.getData(INBOX_DND_TYPE);
      if (entryId) {
        handlers.onClaudeDropInbox?.(card.id, entryId, e.metaKey || e.ctrlKey);
        return;
      }
      const files = e.dataTransfer ? [...e.dataTransfer.files] : [];
      if (!files.length) return;
      setFocus({ kind: "claude", cardId: card.id, tabId: card.tabId });
      handlers.onClaudeInsertFiles?.(card.id, files);
    });

    el.addEventListener("pointerdown", (e) => {
      if (spaceHeld || e.button !== 0) return;
      // Chrome chips handle their own pointerdown (stopPropagation).
      if (
        (e.target as HTMLElement).closest(
          "[data-claude-chrome], .board-card-more, [data-cwd-gather], [data-claude-conflict], [data-claude-usage], [data-claude-git]"
        )
      ) {
        return;
      }
      setFocus({ kind: "claude", cardId: card.id, tabId: card.tabId });
    });

    const liveClaude = () =>
      cards.find(
        (c): c is ClaudeCard => c.kind === "claude" && c.id === card.id
      );

    const onChromePointerDown = (
      e: PointerEvent,
      open: (btn: HTMLElement, live: ClaudeCard) => void
    ) => {
      if (spaceHeld || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      setFocus({ kind: "claude", cardId: card.id, tabId: card.tabId });
      const btn = e.currentTarget as HTMLElement;
      const live = liveClaude();
      if (!live) return;
      // Toggle: second press on the same chip closes.
      if (overflowMenuEl) {
        closeTerminalOverflowMenu();
        return;
      }
      open(btn, live);
    };

    el.querySelector("[data-claude-mode]")!.addEventListener(
      "pointerdown",
      (e) =>
        onChromePointerDown(e as PointerEvent, (btn, live) =>
          openClaudeModeMenu(btn, live)
        )
    );
    el.querySelector("[data-claude-model]")!.addEventListener(
      "pointerdown",
      (e) =>
        onChromePointerDown(e as PointerEvent, (btn, live) =>
          openClaudeModelMenu(btn, live)
        )
    );
    el.querySelector("[data-gemini-slow]")?.addEventListener(
      "pointerdown",
      (e) =>
        onChromePointerDown(e as PointerEvent, (btn, live) =>
          openGeminiModelMenu(btn, live)
        )
    );
    el.querySelector("[data-claude-conflict]")!.addEventListener(
      "pointerdown",
      (e) =>
        onChromePointerDown(e as PointerEvent, (btn, live) =>
          openClaudeConflictMenu(btn, live)
        )
    );
    el.querySelector("[data-claude-usage]")!.addEventListener(
      "pointerdown",
      (e) =>
        onChromePointerDown(e as PointerEvent, (btn, live) =>
          openClaudeUsagePopover(btn, live)
        )
    );
    el.querySelector("[data-claude-git]")!.addEventListener(
      "pointerdown",
      (e) =>
        onChromePointerDown(e as PointerEvent, (btn, live) => {
          void openClaudeGitPopover(btn, live);
        })
    );
    el.querySelector(".board-card-more")!.addEventListener(
      "pointerdown",
      (e) => {
        const pe = e as PointerEvent;
        if (spaceHeld || pe.button !== 0) return;
        pe.preventDefault();
        pe.stopPropagation();
        setFocus({ kind: "claude", cardId: card.id, tabId: card.tabId });
        const btn = pe.currentTarget as HTMLElement;
        if (overflowMenuEl) {
          closeTerminalOverflowMenu();
          return;
        }
        openClaudeOverflowMenu(btn, card.id);
      }
    );
    el.querySelector(".board-card-min")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onToggleMinimize(card.id);
    });
    el.querySelector(".board-card-close")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onCloseTerminal(card.tabId);
    });
    wireDrag(el, card.id);
    wireResize(el, card.id);
    return el;
  }

  function syncBroadcastUi(
    active: boolean,
    memberTabIds: Iterable<string>
  ): void {
    broadcastActive = active;
    // Snapshot first — callers often pass `broadcastMembers` itself; clearing
    // that live Set before iterating would wipe every member (focus changes).
    const nextMembers = new Set(memberTabIds);
    broadcastMembers.clear();
    for (const id of nextMembers) broadcastMembers.add(id);
    viewport.classList.toggle("is-broadcast", active);
    broadcastBtn.classList.toggle("is-active", active);
    broadcastBtn.setAttribute("aria-pressed", active ? "true" : "false");
    const label = labelWithChord(
      active ? t("board.broadcastOff") : t("board.broadcast"),
      "broadcast"
    );
    broadcastBtn.title = label;
    broadcastBtn.setAttribute("aria-label", label);
    broadcastBtn.setAttribute(
      "data-i18n-title",
      active ? "board.broadcastOff" : "board.broadcast"
    );
    broadcastBtn.setAttribute("data-shortcut", "broadcast");
    const sourceTabId =
      focus?.kind === "terminal" ? focus.tabId : null;
    for (const card of cards) {
      if (card.kind !== "terminal") continue;
      const el = cardEls.get(card.id);
      if (!el) continue;
      const member = active && broadcastMembers.has(card.tabId);
      const source = member && sourceTabId === card.tabId;
      el.classList.toggle("is-broadcast", member);
      el.classList.toggle("is-broadcast-source", Boolean(source));
      const chip = el.querySelector(
        "[data-broadcast-member]"
      ) as HTMLButtonElement | null;
      if (chip) {
        chip.classList.toggle("is-member", member);
        chip.setAttribute("aria-pressed", member ? "true" : "false");
        const chipLabel = member
          ? t("board.broadcastMemberOff")
          : t("board.broadcastMember");
        chip.title = chipLabel;
        chip.setAttribute("aria-label", chipLabel);
        chip.setAttribute(
          "data-i18n-title",
          member ? "board.broadcastMemberOff" : "board.broadcastMember"
        );
      }
      const badge = el.querySelector(
        "[data-broadcast-badge]"
      ) as HTMLElement | null;
      if (badge) {
        badge.classList.toggle("is-hidden", !member);
        badge.classList.toggle("is-source", Boolean(source));
        badge.textContent = member
          ? source
            ? t("board.broadcastBadgeSource")
            : t("board.broadcastBadge")
          : "";
        badge.setAttribute("aria-hidden", member ? "false" : "true");
      }
    }
  }

  function flowStepCommandText(step: FlowCardStepState): string {
    if (step.kind === "approve") return "";
    if (step.kind === "upload") {
      const paths = (step.paths || []).map((p) => p.trim()).filter(Boolean);
      const dest = (step.remoteDir || "~").trim();
      if (paths.length === 0) return `upload → ${dest}`;
      return `upload ${paths.join(" ")}\n→ ${dest}`;
    }
    return (step.command || "").trim();
  }

  function flowKindIcon(kind: string, size = 11): string {
    switch (kind) {
      case "local":
        return icons.terminal(size);
      case "ssh":
        return icons.server(size);
      case "upload":
        return icons.upload(size);
      case "approve":
        return icons.checkCircle(size);
      default:
        return icons.flow(size);
    }
  }

  function flowKindLabel(kind: string): string {
    const key = `flow.kind.${kind}`;
    const label = t(key);
    return label === key ? kind : label;
  }

  function flowStepStatusLabel(status: FlowCardStepState["status"]): string {
    return t(`flow.stepStatus.${status}`);
  }

  function renderFlowInspectBody(
    body: HTMLElement,
    flowCardId: string,
    step: FlowCardStepState,
    opts?: { focusStdin?: boolean }
  ): void {
    const waiting = step.status === "waiting";
    const running = step.status === "running";
    const cmd = flowStepCommandText(step);
    const cwd = (step.cwd || "").trim();
    const logText = (step.output || "").trim()
      ? step.output!
      : step.error && step.status === "fail"
        ? step.error
        : "";
    const exitLabel =
      step.exitCode != null
        ? `exit ${step.exitCode}`
        : step.error?.match(/^Exit\s+\d+/i)?.[0] || "";
    const hasMeta = Boolean(cmd || cwd || exitLabel);
    const showConsole =
      Boolean(logText) || running || waiting || step.status === "fail";
    body.dataset.status = step.status;
    body.innerHTML = `
      <div class="flow-detail-head">
        <div class="flow-detail-title">
          <span class="flow-detail-kind" data-kind="${step.kind}">${flowKindIcon(step.kind, 11)}<span></span></span>
          <span class="flow-detail-label"></span>
        </div>
        <span class="flow-detail-status" data-status="${step.status}">${flowStepStatusLabel(step.status)}</span>
      </div>
      ${
        hasMeta
          ? `<div class="flow-step-meta">
              ${cwd ? `<div class="flow-step-cwd-line"><span class="flow-meta-key">cwd</span> <code class="flow-meta-val" data-flow-cwd></code></div>` : ""}
              ${cmd ? `<pre class="flow-step-cmd" data-flow-cmd></pre>` : ""}
              ${exitLabel ? `<div class="flow-step-exit" data-status="${step.status}">${exitLabel}</div>` : ""}
            </div>`
          : ""
      }
      ${
        showConsole
          ? `<div class="flow-detail-console" data-status="${step.status}">
              <pre class="flow-step-out${logText ? "" : " is-empty"}" data-flow-out></pre>
              ${
                !logText
                  ? `<p class="flow-detail-log-idle">${t("flow.detailLogIdle")}</p>`
                  : ""
              }
            </div>`
          : `<p class="flow-detail-hint">${
              step.status === "pending"
                ? t("flow.detailIdle")
                : t("flow.detailLogIdle")
            }</p>`
      }
      ${
        waiting
          ? `<button type="button" class="primary flow-step-approve" data-approve-step="${step.stepId}">${t("flow.approve")}</button>`
          : ""
      }
      ${
        running
          ? `<form class="flow-stdin-row" data-flow-stdin>
              <input type="text" class="flow-stdin-input" autocomplete="off" spellcheck="false" placeholder="${t("flow.stdinPlaceholder")}" />
              <button type="submit" class="primary flow-stdin-send">${t("flow.stdinSend")}</button>
            </form>`
          : ""
      }
    `;
    const kindText = body.querySelector(
      ".flow-detail-kind span"
    ) as HTMLElement | null;
    if (kindText) kindText.textContent = flowKindLabel(step.kind);
    (body.querySelector(".flow-detail-label") as HTMLElement).textContent =
      step.label;
    const cwdEl = body.querySelector("[data-flow-cwd]") as HTMLElement | null;
    if (cwdEl) cwdEl.textContent = cwd;
    const cmdEl = body.querySelector("[data-flow-cmd]") as HTMLElement | null;
    if (cmdEl) cmdEl.textContent = cmd;
    const out = body.querySelector("[data-flow-out]") as HTMLPreElement | null;
    if (out) {
      out.textContent = logText;
      if (logText) out.scrollTop = out.scrollHeight;
    }
    body
      .querySelector<HTMLButtonElement>("[data-approve-step]")
      ?.addEventListener("click", (e) => {
        e.stopPropagation();
        handlers.onFlowApprove(flowCardId, step.stepId);
      });
    const stdinForm = body.querySelector(
      "[data-flow-stdin]"
    ) as HTMLFormElement | null;
    const stdinInput = body.querySelector(
      ".flow-stdin-input"
    ) as HTMLInputElement | null;
    stdinForm?.addEventListener("submit", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const value = stdinInput?.value ?? "";
      if (!stdinInput) return;
      handlers.onFlowStdin(flowCardId, value);
      stdinInput.value = "";
      stdinInput.focus({ preventScroll: true });
    });
    // Never auto-focus on routine status sync — focus() scrolls the board
    // viewport and shoves the map/HUD off-screen.
    if (stdinInput && running && opts?.focusStdin) {
      requestAnimationFrame(() =>
        stdinInput.focus({ preventScroll: true })
      );
    }
  }

  function syncFlowInspectUi(
    card: FlowInspectCard,
    opts?: { focusStdin?: boolean }
  ): void {
    const el = cardEls.get(card.id);
    if (!el) return;
    const flow = cards.find(
      (c): c is FlowCard => c.kind === "flow" && c.id === card.flowCardId
    );
    const step = flow?.steps?.find((s) => s.stepId === card.stepId);
    const titleEl = el.querySelector(".board-card-title") as HTMLElement | null;
    if (titleEl) {
      titleEl.textContent = step?.label || card.title || t("flow.inspectTitle");
    }
    const body = el.querySelector(
      "[data-flow-inspect-body]"
    ) as HTMLElement | null;
    if (!body) return;
    if (!flow || !step) {
      body.innerHTML = `<p class="flow-detail-empty">${t("flow.detailEmpty")}</p>`;
      return;
    }
    card.title = step.label;
    renderFlowInspectBody(body, flow.id, step, opts);
  }

  /** Keep the inspect panel near the flow and inside the current camera view. */
  function placeFlowInspectNear(flow: FlowCard, inspect: FlowInspectCard): void {
    const gap = 28;
    const vw = Math.max(1, viewport.clientWidth);
    const vh = Math.max(1, viewport.clientHeight);
    const zoom = Math.max(0.01, camera.zoom);
    const viewLeft = -camera.x / zoom;
    const viewTop = -camera.y / zoom;
    const viewRight = viewLeft + vw / zoom;
    const viewBottom = viewTop + vh / zoom;
    const pad = 16 / zoom;
    const w = inspect.w;
    const h = inspect.h;

    let x = flow.x + flow.w + gap;
    let y = flow.y;
    const fitsRight = x + w <= viewRight - pad;
    const fitsLeft = flow.x - w - gap >= viewLeft + pad;
    if (!fitsRight && fitsLeft) {
      x = flow.x - w - gap;
    } else if (!fitsRight && !fitsLeft) {
      // Not enough side room (common in tile/locked views) — dock over the flow.
      x = Math.min(flow.x + Math.max(24, flow.w - w - 16), viewRight - w - pad);
      x = Math.max(viewLeft + pad, x);
      y = flow.y + 40;
    }

    if (y + h > viewBottom - pad) {
      y = Math.max(viewTop + pad, viewBottom - h - pad);
    }
    if (y < viewTop + pad) y = viewTop + pad;

    inspect.x = x;
    inspect.y = y;
    clampCardInWorld(inspect);
  }

  function openFlowInspect(flowCardId: string, stepId: string): void {
    const flow = cards.find(
      (c): c is FlowCard => c.kind === "flow" && c.id === flowCardId
    );
    if (!flow) return;
    const step = flow.steps?.find((s) => s.stepId === stepId);
    if (!step) return;
    let inspect = cards.find(
      (c): c is FlowInspectCard =>
        c.kind === "flowInspect" && c.flowCardId === flowCardId
    );
    const created = !inspect;
    if (!inspect) {
      inspect = {
        id: uid("flowInspect"),
        kind: "flowInspect",
        flowCardId,
        stepId,
        title: step.label,
        x: flow.x,
        y: flow.y,
        w: FLOW_INSPECT_W,
        // Don't tie height to the short frameless flow card — stdin was clipping.
        h: FLOW_INSPECT_H,
        z: nextZ(),
      };
      placeFlowInspectNear(flow, inspect);
      cards = [...cards, inspect];
      mountCard(inspect);
    } else {
      inspect.stepId = stepId;
      inspect.title = step.label;
      // Re-dock when the flow moved or the view was tiled after open.
      if (tileLayoutMode || viewLocked) {
        placeFlowInspectNear(flow, inspect);
        layoutCard(inspect);
      }
      bringToFront(inspect.id);
    }
    syncFlowInspectUi(inspect, { focusStdin: true });
    pinBoardViewportScroll();
    // Avoid camera jumps that unlock a tiled board layout.
    if (!viewLocked && created) {
      setFocus({ kind: "flowInspect", cardId: inspect.id });
    } else {
      focus = { kind: "flowInspect", cardId: inspect.id };
      for (const [id, el] of cardEls) {
        el.classList.toggle("is-focused", id === inspect!.id);
      }
      updateLinks();
      handlers.onFocus(focus);
    }
    updateLinks();
    markMinimapDirty();
    schedulePersist();
  }

  function syncFlowCardUi(card: FlowCard): void {
    const el = cardEls.get(card.id);
    if (!el) return;
    const statusEl = el.querySelector(
      "[data-flow-status]"
    ) as HTMLElement | null;
    if (statusEl) {
      const st = card.runStatus || "idle";
      statusEl.dataset.status = st;
      statusEl.classList.toggle("is-hidden", st === "idle");
      statusEl.textContent =
        st === "running"
          ? t("flow.status.running")
          : st === "waiting"
            ? t("flow.status.waiting")
            : st === "done"
              ? t("flow.status.done")
              : st === "error"
                ? t("flow.status.error")
                : "";
    }
    el.dataset.runStatus = card.runStatus || "idle";
    const pipeline = el.querySelector(
      "[data-flow-pipeline]"
    ) as HTMLElement | null;
    if (pipeline) {
      const steps = card.steps || [];
      const parts: string[] = [];
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i]!;
        if (i > 0) {
          const prev = steps[i - 1]!;
          const edgeOn =
            prev.status === "ok" ||
            step.status === "running" ||
            step.status === "waiting" ||
            step.status === "ok" ||
            step.status === "fail";
          const edgeFail = prev.status === "fail";
          const edgeLive =
            step.status === "running" || step.status === "waiting";
          parts.push(`
            <div class="flow-edge${edgeOn ? " is-on" : ""}${edgeFail ? " is-fail" : ""}${edgeLive ? " is-live" : ""}" aria-hidden="true">
              <svg class="flow-edge-svg" viewBox="0 0 56 40" preserveAspectRatio="none">
                <path class="flow-edge-path" d="${FLOW_EDGE_D}" />${edgeLive ? flowEdgeStream() : edgeFail ? flowEdgeBlocked() : ""}
              </svg>
            </div>`);
        }
        const badge =
          step.status === "ok" ? "✓" : step.status === "fail" ? "!" : "";
        const showBadge =
          step.status === "ok" ||
          step.status === "fail" ||
          step.status === "running" ||
          step.status === "waiting";
        const isFirst = i === 0;
        const isLast = i === steps.length - 1;
        parts.push(`
          <button type="button" class="flow-node" data-step-id="${step.stepId}" data-status="${step.status}" data-kind="${step.kind}" data-flow-select-step="${step.stepId}" title="${flowStepStatusLabel(step.status)}">
            ${isFirst ? "" : `<span class="flow-node-port flow-node-port-in" aria-hidden="true"></span>`}
            <span class="flow-node-ico" aria-hidden="true">${flowKindIcon(step.kind, 16)}</span>
            <span class="flow-node-label"></span>
            <span class="flow-node-kind">${flowKindLabel(step.kind)}</span>
            ${
              showBadge
                ? `<span class="flow-node-badge" data-status="${step.status}" aria-hidden="true">${badge}</span>`
                : ""
            }
            ${isLast ? "" : `<span class="flow-node-port flow-node-port-out" aria-hidden="true"></span>`}
          </button>`);
      }
      pipeline.innerHTML = parts.join("");
      for (const step of steps) {
        const node = pipeline.querySelector(
          `[data-step-id="${step.stepId}"] .flow-node-label`
        ) as HTMLElement | null;
        if (node) node.textContent = step.label;
      }
      const liveStep = steps.find(
        (s) => s.status === "running" || s.status === "waiting"
      );
      const inspect = cards.find(
        (c): c is FlowInspectCard =>
          c.kind === "flowInspect" && c.flowCardId === card.id
      );
      const selectedId =
        liveStep?.stepId ||
        inspect?.stepId ||
        el.dataset.flowSelectedStep ||
        steps[0]?.stepId;
      if (selectedId) el.dataset.flowSelectedStep = selectedId;

      pipeline
        .querySelectorAll<HTMLElement>("[data-flow-select-step]")
        .forEach((btn) => {
          btn.classList.toggle(
            "is-selected",
            Boolean(selectedId && btn.dataset.flowSelectStep === selectedId)
          );
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            const id = btn.dataset.flowSelectStep;
            if (!id) return;
            el.dataset.flowSelectedStep = id;
            openFlowInspect(card.id, id);
            pipeline
              .querySelectorAll<HTMLElement>("[data-flow-select-step]")
              .forEach((b) =>
                b.classList.toggle(
                  "is-selected",
                  b.dataset.flowSelectStep === id
                )
              );
          });
        });

      if (liveStep) {
        if (!inspect || inspect.stepId !== liveStep.stepId) {
          openFlowInspect(card.id, liveStep.stepId);
        } else {
          syncFlowInspectUi(inspect);
        }
      } else if (inspect) {
        syncFlowInspectUi(inspect);
      }
    }
    const runBtn = el.querySelector(
      "[data-flow-run]"
    ) as HTMLButtonElement | null;
    const abortBtn = el.querySelector(
      "[data-flow-abort]"
    ) as HTMLButtonElement | null;
    const settled =
      card.runStatus === "done" || card.runStatus === "idle";
    if (settled && card.runId) card.runId = undefined;
    const busy =
      !settled &&
      (card.runStatus === "running" ||
        card.runStatus === "waiting" ||
        Boolean(card.runId));
    if (runBtn) runBtn.disabled = busy;
    if (abortBtn) abortBtn.classList.toggle("hidden", !busy);
    updateLinks();
  }

  function buildFlowCard(card: FlowCard): HTMLElement {
    const el = document.createElement("article");
    el.className = "board-card board-card-flow";
    el.tabIndex = -1;
    el.dataset.cardId = card.id;
    el.dataset.flowId = card.flowId;
    el.innerHTML = `
      <header class="board-card-head flow-chrome">
        <span class="board-card-ico" aria-hidden="true">${icons.flow(13)}</span>
        <span class="board-card-title"></span>
        <span class="board-card-status is-hidden" data-flow-status data-status="idle"></span>
        <div class="board-card-actions">
          <button type="button" class="icon ghost" data-flow-copy data-i18n-title="flow.copy" title="${t("flow.copy")}">${icons.copy(13)}</button>
          <button type="button" class="icon ghost" data-flow-edit data-i18n-title="flow.edit" title="${t("flow.edit")}">${icons.pencil(13)}</button>
          <button type="button" class="icon ghost board-card-close" data-i18n-title="board.close" title="Close">×</button>
        </div>
      </header>
      <div class="board-card-body board-flow-body">
        <div class="flow-canvas">
          <div class="flow-pipeline" data-flow-pipeline></div>
          <div class="flow-card-actions flow-chrome">
            <button type="button" class="primary" data-flow-run>${t("flow.execute")}</button>
            <button type="button" class="ghost hidden" data-flow-abort>${t("flow.abort")}</button>
          </div>
        </div>
      </div>
      ${CARD_RESIZE_EDGES_FLOW_HTML}
    `;
    (el.querySelector(".board-card-title") as HTMLElement).textContent =
      card.title || t("flow.untitled");
    el.addEventListener("mousedown", () => {
      if (spaceHeld) return;
      bringToFront(card.id);
      setFocus({ kind: "flow", cardId: card.id });
    });
    el.querySelector(".board-card-close")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onCloseFlow(card.id);
    });
    el.querySelector("[data-flow-copy]")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onFlowCopy(card.id);
    });
    el.querySelector("[data-flow-edit]")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onFlowEdit(card.id);
    });
    el.querySelector("[data-flow-run]")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onFlowRun(card.id);
    });
    el.querySelector("[data-flow-abort]")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onFlowAbort(card.id);
    });
    wireDrag(el, card.id);
    wireResize(el, card.id);
    return el;
  }

  function buildFlowInspectCard(card: FlowInspectCard): HTMLElement {
    const el = document.createElement("article");
    el.className = "board-card board-card-flow-inspect";
    el.tabIndex = -1;
    el.dataset.cardId = card.id;
    el.dataset.flowCardId = card.flowCardId;
    el.innerHTML = `
      <header class="board-card-head">
        <span class="board-card-ico" aria-hidden="true">${icons.panelRight(13)}</span>
        <span class="board-card-title"></span>
        <div class="board-card-actions">
          <button type="button" class="icon ghost board-card-close" data-i18n-title="board.close" title="Close">×</button>
        </div>
      </header>
      <div class="board-card-body flow-inspect-body" data-flow-inspect-body></div>
      ${CARD_RESIZE_EDGES_HTML}
    `;
    (el.querySelector(".board-card-title") as HTMLElement).textContent =
      card.title || t("flow.inspectTitle");
    el.addEventListener("mousedown", () => {
      if (spaceHeld) return;
      bringToFront(card.id);
      setFocus({ kind: "flowInspect", cardId: card.id });
    });
    el.querySelector(".board-card-close")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onCloseFlowInspect(card.id);
    });
    wireDrag(el, card.id);
    wireResize(el, card.id);
    return el;
  }

  function paintArtifactBody(
    el: HTMLElement,
    card: ArtifactCard,
    content: string,
    error?: string
  ): void {
    const body = el.querySelector(".artifact-body") as HTMLElement | null;
    if (!body) return;
    if (error) {
      body.innerHTML = `<p class="artifact-error">${escapeArtifactText(error)}</p>`;
      return;
    }
    body.innerHTML = renderArtifactHtml(card.path, content);
    const plain = body.firstElementChild;
    void highlightArtifactHtml(card.path, content).then((html) => {
      if (html && body.firstElementChild === plain) body.innerHTML = html;
    });
  }

  function escapeArtifactText(s: string): string {
    return s
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function webTitleFromUrl(url: string): string {
    try {
      return new URL(url).host || url;
    } catch {
      return url;
    }
  }

  /** Sends the page of a card somewhere else. */
  const webGo = new Map<string, (url: string) => void>();
  const sameSite = (a: string, b: string): boolean => {
    try {
      return new URL(a).origin === new URL(b).origin;
    } catch {
      return false;
    }
  };

  /** Open a live web card for url, or focus the existing card for the same url. */
  function openWebCard(
    url: string,
    opts?: { sourceCardId?: string; taskId?: string }
  ): WebCard {
    const existing = cards.find(
      // A task finds its own page again, wherever the user went in it.
      (c): c is WebCard => c.kind === "web" && (opts?.taskId ? c.taskId === opts.taskId : c.url === url)
    );
    if (existing) {
      if (opts?.taskId && !sameSite(existing.url, url)) webGo.get(existing.id)?.(url);
      if (opts?.sourceCardId && !existing.sourceCardId) {
        existing.sourceCardId = opts.sourceCardId;
        cardEls
          .get(existing.id)
          ?.querySelector(".board-card-web-unlink")
          ?.removeAttribute("hidden");
        updateLinks();
      }
      if (existing.minimized) {
        existing.minimized = false;
        layoutCard(existing);
      }
      bringToFront(existing.id);
      setFocus({ kind: "web", cardId: existing.id });
      ensureCardVisible(existing);
      schedulePersist();
      return existing;
    }
    const origin = cascadeOrigin(WEB_W, WEB_H);
    const card: WebCard = {
      id: uid("web"),
      kind: "web",
      url,
      title: webTitleFromUrl(url),
      x: origin.x,
      y: origin.y,
      w: WEB_W,
      h: WEB_H,
      z: nextZ(),
      sourceCardId: opts?.sourceCardId,
      ...(opts?.taskId ? { taskId: opts.taskId } : {}),
    };
    clampCardInWorld(card);
    cards = [...cards, card];
    const el = buildWebCard(card);
    cardEls.set(card.id, el);
    surface.append(el);
    layoutCard(card);
    playSpawn(card);
    markMinimapDirty();
    setFocus({ kind: "web", cardId: card.id });
    ensureCardVisible(card);
    syncEmpty();
    schedulePersist();
    return card;
  }

  type WebviewElement = HTMLElement & {
    src: string;
    reload: () => void;
    stop: () => void;
    goBack: () => void;
    goForward: () => void;
    canGoBack: () => boolean;
    canGoForward: () => boolean;
    setZoomFactor: (factor: number) => void;
    executeJavaScript: (code: string) => Promise<unknown>;
    getWebContentsId: () => number;
  };

  /** Board web card id whose webview hosts this guest webContents. */
  function webCardIdForContents(webContentsId: number): string | undefined {
    for (const [cardId, entry] of webZoomSync) {
      if (!entry.view.isConnected) continue;
      try {
        if (entry.view.getWebContentsId() === webContentsId) return cardId;
      } catch {
        /* not attached yet */
      }
    }
    return undefined;
  }

  /** Address bar input → URL. Bare words go to a web search, like a browser. */
  function resolveWebAddress(input: string): string {
    const v = input.trim();
    if (!v) return "";
    if (/^https?:\/\//i.test(v)) return v;
    if (/^[^\s]+\.[^\s]+$/.test(v) && !/\s/.test(v)) return `https://${v}`;
    return `https://www.google.com/search?q=${encodeURIComponent(v)}`;
  }

  function buildWebCard(card: WebCard): HTMLElement {
    const el = document.createElement("article");
    el.className = "board-card board-card-web";
    el.tabIndex = -1;
    el.dataset.cardId = card.id;
    el.innerHTML = `
      <header class="board-card-head">
        <span class="board-card-ico" aria-hidden="true">${icons.globe(13)}</span>
        <span class="board-web-task" hidden></span>
        <span class="board-card-title"></span>
        <div class="board-card-actions">
          <button type="button" class="icon ghost board-card-web-ai" title="${t("board.webAi.toggle")}" aria-label="${t("board.webAi.toggle")}" aria-pressed="false">${icons.bot(12)}</button>
          <button type="button" class="icon ghost board-card-web-unlink" title="${t("board.web.unlink")}" aria-label="${t("board.web.unlink")}"${card.sourceCardId ? "" : " hidden"}>${icons.unlink(12)}</button>
          <button type="button" class="icon ghost board-card-min" title="${t("board.minimize")}" aria-label="${t("board.minimize")}">${icons.chevronDown(12)}</button>
          <button type="button" class="icon ghost board-card-close" title="${t("board.close")}" aria-label="${t("board.close")}">×</button>
        </div>
      </header>
      <div class="board-web-nav">
        <button type="button" class="icon ghost board-web-back" title="${t("board.web.back")}" aria-label="${t("board.web.back")}" disabled>${icons.arrowLeft(13)}</button>
        <button type="button" class="icon ghost board-web-forward" title="${t("board.web.forward")}" aria-label="${t("board.web.forward")}" disabled>${icons.arrowRight(13)}</button>
        <button type="button" class="icon ghost board-web-reload" title="${t("board.web.reload")}" aria-label="${t("board.web.reload")}">${icons.refresh(12)}</button>
        <input type="text" class="board-web-address" spellcheck="false" autocomplete="off" placeholder="${t("board.web.address")}" aria-label="${t("board.web.address")}" />
        <button type="button" class="ghost board-web-zoom" title="${t("board.web.zoomReset")}" aria-label="${t("board.web.zoomReset")}" hidden>100%</button>
        <button type="button" class="icon ghost board-card-web-external" title="${t("board.web.external")}" aria-label="${t("board.web.external")}">${icons.externalLink(12)}</button>
      </div>
      <div class="board-web-progress" aria-hidden="true"></div>
      <div class="board-card-body board-web-body">
        <webview class="board-web-view" partition="persist:drift-web" allowpopups></webview>
        <div class="board-web-ai-overlay" hidden>
          <button type="button" class="board-web-ai-stop">${t("board.webAi.stop")}</button>
        </div>
        <div class="board-web-ai-cursor" hidden aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24"><path d="M4 2l16 9.5-7 1.6L9.4 21z" fill="#d97757" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>
          <span class="board-web-ai-cursor-label">Claude</span>
          <span class="board-web-ai-badge" hidden></span>
        </div>
        <div class="board-web-ai-scan" aria-hidden="true"></div>
        <div class="board-web-swipe" hidden aria-hidden="true"></div>
        <div class="board-web-error" hidden>
          <p class="board-web-error-msg"></p>
          <button type="button" class="ghost board-web-retry">${t("board.web.retry")}</button>
        </div>
      </div>
      ${CARD_RESIZE_EDGES_HTML}
    `;
    const titleEl = el.querySelector(".board-card-title") as HTMLElement;
    titleEl.textContent = card.title;
    titleEl.title = card.url;

    const view = el.querySelector(".board-web-view") as WebviewElement;
    const address = el.querySelector(".board-web-address") as HTMLInputElement;
    const backBtn = el.querySelector(".board-web-back") as HTMLButtonElement;
    const forwardBtn = el.querySelector(".board-web-forward") as HTMLButtonElement;
    const reloadBtn = el.querySelector(".board-web-reload") as HTMLButtonElement;
    const errorBox = el.querySelector(".board-web-error") as HTMLElement;
    const errorMsg = el.querySelector(".board-web-error-msg") as HTMLElement;
    const taskEl = el.querySelector(".board-web-task") as HTMLElement;
    taskEl.textContent = card.taskId ?? "";
    taskEl.hidden = !card.taskId;
    webGo.set(card.id, (url) => view.setAttribute("src", url));
    view.setAttribute("src", card.url);
    address.value = card.url;

    const syncNavState = (): void => {
      let back = false;
      let fwd = false;
      try {
        back = view.canGoBack();
        fwd = view.canGoForward();
      } catch {
        /* webview not attached yet */
      }
      backBtn.disabled = !back;
      forwardBtn.disabled = !fwd;
    };
    const setLoading = (loading: boolean): void => {
      el.classList.toggle("is-loading", loading);
      reloadBtn.innerHTML = loading ? icons.stopRec(10) : icons.refresh(12);
      const label = loading ? t("board.web.stop") : t("board.web.reload");
      reloadBtn.title = label;
      reloadBtn.setAttribute("aria-label", label);
    };
    const hideError = (): void => {
      errorBox.hidden = true;
    };

    view.addEventListener("page-title-updated", (e) => {
      const title = (e as unknown as { title?: string }).title?.trim();
      if (!title) return;
      card.title = title;
      titleEl.textContent = title;
      schedulePersist();
    });
    const onNavigated = (url: string | undefined): void => {
      if (!url) return;
      if (url !== card.url) {
        card.url = url;
        titleEl.title = url;
        schedulePersist();
      }
      if (document.activeElement !== address) address.value = url;
      syncNavState();
    };
    view.addEventListener("did-navigate", (e) => {
      hideError();
      onNavigated((e as unknown as { url?: string }).url);
    });
    view.addEventListener("did-navigate-in-page", (e) => {
      const ev = e as unknown as { url?: string; isMainFrame?: boolean };
      if (ev.isMainFrame) onNavigated(ev.url);
    });
    view.addEventListener("did-start-loading", () => {
      hideError();
      setLoading(true);
    });
    view.addEventListener("did-stop-loading", () => {
      setLoading(false);
      syncNavState();
    });
    view.addEventListener("did-fail-load", (e) => {
      const ev = e as unknown as {
        errorCode?: number;
        errorDescription?: string;
        isMainFrame?: boolean;
      };
      // -3 is ERR_ABORTED (navigation replaced by another one) — not an error page.
      if (!ev.isMainFrame || ev.errorCode === -3) return;
      errorMsg.textContent = `${t("board.web.loadFail")}${ev.errorDescription ? ` (${ev.errorDescription})` : ""}`;
      errorBox.hidden = false;
      setLoading(false);
    });

    address.addEventListener("focus", () => address.select());
    address.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        const next = resolveWebAddress(address.value);
        if (!next) return;
        hideError();
        view.src = next;
        address.blur();
      } else if (e.key === "Escape") {
        address.value = card.url;
        address.blur();
      }
    });
    address.addEventListener("keyup", (e) => e.stopPropagation());
    backBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!backBtn.disabled) view.goBack();
    });
    forwardBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!forwardBtn.disabled) view.goForward();
    });
    el.querySelector(".board-web-retry")!.addEventListener("click", (e) => {
      e.stopPropagation();
      hideError();
      view.reload();
    });
    // Page zoom (like a browser). The chip shows only when not 100%.
    const zoomBtn = el.querySelector(".board-web-zoom") as HTMLButtonElement;
    const showZoom = (factor: number): void => {
      const pct = Math.round(factor * 100);
      zoomBtn.textContent = `${pct}%`;
      zoomBtn.hidden = pct === 100;
    };
    const rememberZoom = (factor: number): void => {
      card.zoom = Math.abs(factor - 1) < 0.001 ? undefined : factor;
      showZoom(factor);
      schedulePersist();
    };
    const setZoom = (factor: number): void => {
      try {
        view.setZoomFactor(factor);
      } catch {
        /* guest not ready yet; dom-ready re-applies card.zoom */
      }
      rememberZoom(factor);
    };
    // Back/forward like a browser: trackpad swipe, mouse side buttons.
    const swipeEl = el.querySelector(".board-web-swipe") as HTMLElement;
    let swipeSide: "back" | "forward" | null = null;
    let swipeHideTimer: number | undefined;
    const canGo = (dir: "back" | "forward"): boolean => {
      try {
        return dir === "back" ? view.canGoBack() : view.canGoForward();
      } catch {
        return false;
      }
    };
    const goHistory = (dir: "back" | "forward"): void => {
      if (!canGo(dir)) return;
      if (dir === "back") view.goBack();
      else view.goForward();
    };
    const hideSwipe = (): void => {
      if (swipeHideTimer != null) window.clearTimeout(swipeHideTimer);
      swipeHideTimer = undefined;
      swipeEl.hidden = true;
      swipeSide = null;
    };
    const showSwipe = (acc: number): void => {
      const side = acc < 0 ? "back" : "forward";
      if (side !== swipeSide) {
        swipeSide = side;
        swipeEl.dataset.side = side;
        swipeEl.innerHTML = side === "back" ? icons.arrowLeft(16) : icons.arrowRight(16);
      }
      const able = canGo(side);
      const p = Math.min(1, Math.abs(acc) / WEB_SWIPE_THRESHOLD);
      swipeEl.hidden = false;
      swipeEl.style.setProperty("--p", String(p));
      swipeEl.classList.toggle("is-disabled", !able);
      swipeEl.classList.toggle("is-ready", able && p >= 1);
      // Fallback if the end message never arrives (page navigated mid-gesture).
      if (swipeHideTimer != null) window.clearTimeout(swipeHideTimer);
      swipeHideTimer = window.setTimeout(hideSwipe, 700);
    };
    view.addEventListener("console-message", (e) => {
      const msg = (e as unknown as { message?: string }).message || "";
      if (!msg.startsWith("__drift_nav__")) return;
      let data: { t?: string; acc?: number };
      try {
        data = JSON.parse(msg.slice("__drift_nav__".length));
      } catch {
        return;
      }
      if (data.t === "move") {
        showSwipe(Number(data.acc) || 0);
      } else if (data.t === "end") {
        const acc = Number(data.acc) || 0;
        hideSwipe();
        if (Math.abs(acc) >= WEB_SWIPE_THRESHOLD) goHistory(acc < 0 ? "back" : "forward");
      } else if (data.t === "back" || data.t === "forward") {
        goHistory(data.t);
      } else if (data.t === "space") {
        setSpaceHeld(Boolean((data as { down?: boolean }).down));
      }
    });
    view.addEventListener("dom-ready", () => {
      view.executeJavaScript(WEB_NAV_JS).catch(() => undefined);
    });
    // Same history keys when the card chrome (not the page) has focus.
    el.addEventListener("keydown", (e) => {
      const isMac = /Mac/i.test(navigator.platform);
      const back = isMac
        ? e.metaKey && !e.altKey && e.key === "["
        : e.altKey && !e.ctrlKey && e.key === "ArrowLeft";
      const forward = isMac
        ? e.metaKey && !e.altKey && e.key === "]"
        : e.altKey && !e.ctrlKey && e.key === "ArrowRight";
      if (!back && !forward) return;
      e.preventDefault();
      goHistory(back ? "back" : "forward");
    });

    view.addEventListener("dom-ready", () => {
      if (card.zoom) {
        try {
          view.setZoomFactor(card.zoom);
        } catch {
          /* ignore */
        }
      }
      showZoom(card.zoom ?? 1);
    });
    zoomBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setZoom(1);
    });
    webZoomSync.set(card.id, { view, apply: rememberZoom });

    // Claude web control: per-card permission, "working" overlay, AI cursor.
    const aiBtn = el.querySelector(".board-card-web-ai") as HTMLButtonElement;
    const aiOverlay = el.querySelector(".board-web-ai-overlay") as HTMLElement;
    const aiCursor = el.querySelector(".board-web-ai-cursor") as HTMLElement;
    const aiBadge = el.querySelector(".board-web-ai-badge") as HTMLElement;
    const aiScan = el.querySelector(".board-web-ai-scan") as HTMLElement;
    const bodyEl = el.querySelector(".board-web-body") as HTMLElement;
    let aiPos: { x: number; y: number } | null = null;
    let aiBadgeTimer: number | undefined;
    let aiIdleTimer: number | undefined;
    const hideAiActivity = (): void => {
      if (aiIdleTimer != null) window.clearTimeout(aiIdleTimer);
      aiIdleTimer = undefined;
      aiOverlay.hidden = true;
      aiCursor.hidden = true;
      aiBadge.hidden = true;
      aiPos = null;
      el.classList.remove("is-ai-active");
    };
    const setAiAllowed = (allowed: boolean): void => {
      card.aiAllowed = allowed;
      aiBtn.classList.toggle("is-active", allowed);
      aiBtn.setAttribute("aria-pressed", allowed ? "true" : "false");
      el.classList.toggle("is-ai-allowed", allowed);
      if (!allowed) hideAiActivity();
    };
    aiBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setAiAllowed(!card.aiAllowed);
    });
    // Drag the bot icon onto a Claude card → link + enable AI control.
    aiBtn.draggable = true;
    aiBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    aiBtn.addEventListener("dragstart", (e) => {
      if (!e.dataTransfer) return;
      e.stopPropagation();
      e.dataTransfer.setData(WEB_DND_TYPE, card.id);
      e.dataTransfer.effectAllowed = "copy";
      const chip = document.createElement("div");
      chip.className = "handoff-drag-chip";
      chip.textContent = card.title || card.url;
      document.body.append(chip);
      e.dataTransfer.setDragImage(chip, 12, 12);
      setTimeout(() => chip.remove(), 0);
    });
    // Taking over: clicking the overlay stops Claude and revokes control.
    aiOverlay.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      setAiAllowed(false);
    });
    webAiHooks.set(card.id, {
      setAllowed: setAiAllowed,
      active: () => {
        if (!card.aiAllowed) return;
        aiOverlay.hidden = false;
        el.classList.add("is-ai-active");
        if (aiIdleTimer != null) window.clearTimeout(aiIdleTimer);
        aiIdleTimer = window.setTimeout(hideAiActivity, 10_000);
      },
      cursor: (x, y, click, badge) => {
        if (!card.aiAllowed) return;
        if (x != null && y != null) {
          aiPos = { x, y };
        } else if (!aiPos) {
          aiPos = {
            x: Math.round(bodyEl.clientWidth / 2),
            y: Math.round(bodyEl.clientHeight / 2),
          };
        }
        aiCursor.hidden = false;
        aiCursor.style.transform = `translate(${aiPos.x}px, ${aiPos.y}px)`;
        if (click) {
          aiCursor.classList.remove("is-click");
          void aiCursor.offsetWidth;
          aiCursor.classList.add("is-click");
        }
        if (badge) {
          aiBadge.textContent = webAiBadgeText(badge);
          aiBadge.dataset.kind = badge.kind;
          aiBadge.hidden = false;
          if (aiBadgeTimer != null) window.clearTimeout(aiBadgeTimer);
          aiBadgeTimer = window.setTimeout(() => {
            aiBadge.hidden = true;
          }, badge.kind === "typing" ? 2200 : 1400);
        }
      },
      scan: () => {
        if (!card.aiAllowed) return;
        aiScan.classList.remove("is-scanning");
        void aiScan.offsetWidth;
        aiScan.classList.add("is-scanning");
      },
      navigate: (url) => {
        hideError();
        view.src = url;
      },
      link: (sourceCardId) => {
        card.sourceCardId = sourceCardId;
        el.querySelector(".board-card-web-unlink")?.removeAttribute("hidden");
        setAiAllowed(true);
        updateLinks();
        schedulePersist();
      },
    });
    setAiAllowed(card.aiAllowed === true);
    showZoom(card.zoom ?? 1);

    // Card chrome shortcuts: Cmd/Ctrl+L address bar, Cmd/Ctrl + = - 0 zoom.
    el.addEventListener("keydown", (e) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "l") {
        e.preventDefault();
        address.focus();
      } else if (key === "=" || key === "+") {
        e.preventDefault();
        setZoom(stepWebZoom(card.zoom ?? 1, 1));
      } else if (key === "-" || key === "_") {
        e.preventDefault();
        setZoom(stepWebZoom(card.zoom ?? 1, -1));
      } else if (key === "0") {
        e.preventDefault();
        setZoom(1);
      }
    });

    el.addEventListener("pointerdown", (e) => {
      if (spaceHeld || e.button !== 0) return;
      bringToFront(card.id);
      setFocus({ kind: "web", cardId: card.id });
      // The guest page swallows pointer events, so while the card itself is
      // grabbed (header or resize edge) let the host see the moves.
      if (!(e.target as HTMLElement).closest(".board-web-body")) {
        el.classList.add("is-interacting");
        const release = (): void => {
          el.classList.remove("is-interacting");
          window.removeEventListener("pointerup", release);
          window.removeEventListener("pointercancel", release);
        };
        window.addEventListener("pointerup", release);
        window.addEventListener("pointercancel", release);
      }
    });
    reloadBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (el.classList.contains("is-loading")) view.stop();
      else view.reload();
    });
    el.querySelector(".board-card-web-external")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onOpenExternal(card.url);
    });
    el.querySelector(".board-card-web-unlink")?.addEventListener("click", (e) => {
      e.stopPropagation();
      delete card.sourceCardId;
      el.querySelector(".board-card-web-unlink")?.setAttribute("hidden", "");
      updateLinks();
      schedulePersist();
    });
    el.querySelector(".board-card-min")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onToggleMinimize(card.id);
    });
    el.querySelector(".board-card-close")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onCloseCard(card.id);
    });
    wireDrag(el, card.id);
    wireResize(el, card.id);
    return el;
  }

  /** Open a PDF card for path, or focus the existing card for the same file. */
  function openPdfCard(input: {
    path: string;
    title?: string;
    sourceCardId?: string;
    x?: number;
    y?: number;
    activate?: boolean;
  }): PdfCard {
    const key = normalizeArtifactPath(input.path);
    const existing = cards.find(
      (c): c is PdfCard => c.kind === "pdf" && normalizeArtifactPath(c.path) === key
    );
    if (existing) {
      if (existing.minimized) {
        existing.minimized = false;
        layoutCard(existing);
      }
      if (input.sourceCardId && !existing.sourceCardId) {
        existing.sourceCardId = input.sourceCardId;
        updateLinks();
      }
      bringToFront(existing.id);
      if (input.activate !== false) {
        setFocus({ kind: "pdf", cardId: existing.id });
        ensureCardVisible(existing);
      }
      schedulePersist();
      return existing;
    }
    const origin = cascadeOrigin(PDF_W, PDF_H);
    const card: PdfCard = {
      id: uid("pdf"),
      kind: "pdf",
      path: input.path,
      title: input.title || basenamePath(input.path),
      sourceCardId: input.sourceCardId,
      x: input.x ?? origin.x,
      y: input.y ?? origin.y,
      w: PDF_W,
      h: PDF_H,
      z: nextZ(),
    };
    clampCardInWorld(card);
    cards = [...cards, card];
    mountCard(card);
    playSpawn(card);
    if (input.activate !== false) {
      setFocus({ kind: "pdf", cardId: card.id });
      ensureCardVisible(card);
    }
    syncEmpty();
    updateLinks();
    schedulePersist();
    return card;
  }

  function buildPdfCard(card: PdfCard): HTMLElement {
    const el = document.createElement("article");
    el.className = "board-card board-card-pdf";
    el.tabIndex = -1;
    el.dataset.cardId = card.id;
    el.innerHTML = `
      <header class="board-card-head">
        <span class="board-card-ico" aria-hidden="true">${icons.fileText(13)}</span>
        <span class="board-card-title"></span>
        <div class="board-card-actions">
          <span class="pdf-page-ind" hidden></span>
          <button type="button" class="icon ghost pdf-side-toggle" title="${t("board.pdf.pages")}" aria-label="${t("board.pdf.pages")}" aria-pressed="false">${icons.panelLeft(12)}</button>
          <button type="button" class="icon ghost pdf-list-toggle" title="${t("board.pdf.marksList")}" aria-label="${t("board.pdf.marksList")}" aria-pressed="false">${icons.list(12)}</button>
          <button type="button" class="icon ghost pdf-draw-toggle" title="${t("board.pdf.draw")}" aria-label="${t("board.pdf.draw")}" aria-pressed="false">${icons.pencil(12)}</button>
          <button type="button" class="icon ghost pdf-search-toggle" title="${t("board.pdf.search")}" aria-label="${t("board.pdf.search")}">${icons.search(12)}</button>
          <button type="button" class="icon ghost pdf-zoom-out" title="${t("board.pdf.zoomOut")}" aria-label="${t("board.pdf.zoomOut")}">${icons.minus(12)}</button>
          <button type="button" class="ghost pdf-zoom-level" title="${t("board.pdf.fitWidth")}" aria-label="${t("board.pdf.fitWidth")}"></button>
          <button type="button" class="icon ghost pdf-zoom-in" title="${t("board.pdf.zoomIn")}" aria-label="${t("board.pdf.zoomIn")}">${icons.plus(12)}</button>
          <button type="button" class="icon ghost board-card-pdf-ai" title="${t("board.pdf.ask")}" aria-label="${t("board.pdf.ask")}">${icons.bot(12)}</button>
          <button type="button" class="icon ghost board-card-min" title="${t("board.minimize")}" aria-label="${t("board.minimize")}">${icons.chevronDown(12)}</button>
          <button type="button" class="icon ghost board-card-close" title="${t("board.close")}" aria-label="${t("board.close")}">×</button>
        </div>
      </header>
      <div class="pdf-search" hidden>
        <input type="text" class="pdf-search-input" spellcheck="false" autocomplete="off" placeholder="${t("board.pdf.search")}" />
        <span class="pdf-search-count"></span>
        <button type="button" class="icon ghost pdf-search-prev" aria-label="${t("board.pdf.searchPrev")}">${icons.chevronUp(12)}</button>
        <button type="button" class="icon ghost pdf-search-next" aria-label="${t("board.pdf.searchNext")}">${icons.chevronDown(12)}</button>
        <button type="button" class="icon ghost pdf-search-close" aria-label="${t("board.close")}">×</button>
      </div>
      <div class="pdf-tools" hidden>
        <button type="button" class="icon ghost" data-tool="pen" title="${t("board.pdf.toolPen")}" aria-label="${t("board.pdf.toolPen")}">${icons.pencil(13)}</button>
        <button type="button" class="icon ghost" data-tool="hl" title="${t("board.pdf.toolHl")}" aria-label="${t("board.pdf.toolHl")}">${icons.highlighter(13)}</button>
        <button type="button" class="icon ghost" data-tool="memo" title="${t("board.pdf.toolMemo")}" aria-label="${t("board.pdf.toolMemo")}">${icons.stickyNote(13)}</button>
        <button type="button" class="icon ghost" data-tool="eraser" title="${t("board.pdf.toolEraser")}" aria-label="${t("board.pdf.toolEraser")}">${icons.eraser(13)}</button>
        <span class="pdf-tools-sp"></span>
        <button type="button" class="icon ghost pdf-tools-undo" title="${t("board.pdf.inkUndo")}" aria-label="${t("board.pdf.inkUndo")}">${icons.undo(13)}</button>
        <button type="button" class="icon ghost pdf-tools-clear" title="${t("board.pdf.inkClear")}" aria-label="${t("board.pdf.inkClear")}">${icons.trash(13)}</button>
      </div>
      <div class="pdf-banner" hidden>
        <span class="pdf-banner-text"></span>
        <button type="button" class="ghost pdf-banner-clear">${t("board.pdf.clearMarks")}</button>
      </div>
      <div class="pdf-main">
        <div class="pdf-side" hidden></div>
        <div class="board-card-body pdf-body">
          <p class="pdf-status">${t("board.artifactLoading")}</p>
        </div>
        <div class="pdf-list" hidden></div>
      </div>
      <button type="button" class="pdf-quote-chip" hidden>${icons.bot(12)}<span>${t("board.pdf.quote")}</span></button>
      <div class="pdf-note-pop" hidden>
        <div class="pdf-note-pop-head"><span class="pdf-note-pop-meta"></span><button type="button" class="icon ghost pdf-note-pop-del" title="${t("board.pdf.deleteMark")}" aria-label="${t("board.pdf.deleteMark")}">${icons.trash(12)}</button></div>
        <div class="pdf-note-pop-text"></div>
        <textarea class="pdf-note-pop-edit" rows="3" hidden spellcheck="false" placeholder="${t("board.pdf.memoPlaceholder")}"></textarea>
      </div>
      <div class="pdf-drop-hint" hidden>${t("board.pdf.dropCompare")}</div>
      ${CARD_RESIZE_EDGES_HTML}
    `;
    const titleEl = el.querySelector(".board-card-title") as HTMLElement;
    titleEl.textContent = card.title;
    titleEl.title = card.path;
    const body = el.querySelector(".pdf-body") as HTMLElement;
    const side = el.querySelector(".pdf-side") as HTMLElement;
    const status = el.querySelector(".pdf-status") as HTMLElement;
    const pageInd = el.querySelector(".pdf-page-ind") as HTMLElement;
    const zoomLevel = el.querySelector(".pdf-zoom-level") as HTMLButtonElement;
    const quoteChip = el.querySelector(".pdf-quote-chip") as HTMLButtonElement;
    const aiBtn = el.querySelector(".board-card-pdf-ai") as HTMLButtonElement;
    const sideBtn = el.querySelector(".pdf-side-toggle") as HTMLButtonElement;
    const searchBar = el.querySelector(".pdf-search") as HTMLElement;
    const searchInput = el.querySelector(".pdf-search-input") as HTMLInputElement;
    const searchCount = el.querySelector(".pdf-search-count") as HTMLElement;
    const banner = el.querySelector(".pdf-banner") as HTMLElement;
    const bannerText = el.querySelector(".pdf-banner-text") as HTMLElement;
    const notePop = el.querySelector(".pdf-note-pop") as HTMLElement;
    const dropHint = el.querySelector(".pdf-drop-hint") as HTMLElement;
    const listEl = el.querySelector(".pdf-list") as HTMLElement;
    const listBtn = el.querySelector(".pdf-list-toggle") as HTMLButtonElement;
    const drawBtn = el.querySelector(".pdf-draw-toggle") as HTMLButtonElement;
    const toolsBar = el.querySelector(".pdf-tools") as HTMLElement;
    const noteEdit = el.querySelector(".pdf-note-pop-edit") as HTMLTextAreaElement;

    let viewer: PdfViewer | null = null;
    let pendingQuote: PdfSelection | null = null;
    let total = 0;
    const showZoom = (): void => {
      if (!viewer) {
        zoomLevel.textContent = "";
        return;
      }
      zoomLevel.textContent = `${Math.round(viewer.getZoom() * 100)}%`;
      zoomLevel.classList.toggle("is-fit", viewer.isFitWidth());
    };
    const hideQuote = (): void => {
      pendingQuote = null;
      quoteChip.hidden = true;
      viewer?.clearBox();
      const entry = pdfViewers.get(card.id);
      if (entry) entry.selection = null;
    };
    /** Place a floating element (chip / popover) under a screen rect. */
    const placeUnder = (node: HTMLElement, rect: DOMRect, width: number): void => {
      const box = el.getBoundingClientRect();
      const z = camera.zoom || 1;
      const left = (rect.left + rect.width / 2 - box.left) / z - width / 2;
      const top = (rect.bottom - box.top) / z + 6;
      node.style.left = `${Math.max(8, Math.min(card.w - width - 8, left))}px`;
      node.style.top = `${Math.max(36, Math.min(card.h - 40, top))}px`;
    };

    // ── Page list ──────────────────────────────────────────────────
    const THUMB_W = 84;
    let thumbsBuilt = false;
    const thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const btn = entry.target as HTMLElement;
          thumbObserver.unobserve(btn);
          const page = Number(btn.dataset.page);
          void viewer?.thumbnail(page, THUMB_W).then((canvas) => {
            if (!canvas) return;
            const img = btn.querySelector(".pdf-thumb-img");
            img?.querySelector("canvas")?.remove();
            img?.prepend(canvas);
          });
        }
      },
      { root: side, rootMargin: "300px" }
    );
    const buildThumbs = (): void => {
      if (thumbsBuilt || !viewer || !total) return;
      thumbsBuilt = true;
      for (let p = 1; p <= total; p++) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "pdf-thumb";
        btn.dataset.page = String(p);
        btn.innerHTML = `<span class="pdf-thumb-img"><svg class="pdf-thumb-trace" viewBox="0 0 100 100" preserveAspectRatio="none"></svg></span><span class="pdf-thumb-num">${p}</span><span class="pdf-thumb-badge" hidden></span>`;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const first = (card.notes ?? []).find((n) => n.page === p);
          const firstRef = (card.refs ?? []).find((r) => r.page === p);
          if (first) viewer?.focusNote(first.id);
          else if (firstRef) void selectRef(firstRef.id);
          else viewer?.goToPage(p);
        });
        side.append(btn);
        thumbObserver.observe(btn);
      }
      syncThumbs();
      thumbsSeen = true;
    };
    let thumbsSeen = false;
    const syncThumbs = (): void => {
      const byPage = new Map<number, PdfCardNote[]>();
      for (const n of card.notes ?? []) {
        byPage.set(n.page, [...(byPage.get(n.page) ?? []), n]);
      }
      const refsByPage = new Map<number, PdfCardRef[]>();
      for (const r of card.refs ?? []) {
        refsByPage.set(r.page, [...(refsByPage.get(r.page) ?? []), r]);
      }
      // Same numbering as the marks list: Claude notes, ordered by page then position.
      const numById = new Map<string, number>();
      let seq = 0;
      for (const n of [...(card.notes ?? [])].sort((a, b) => a.page - b.page || (a.box?.y ?? 0) - (b.box?.y ?? 0))) {
        if (n.source !== "user") numById.set(n.id, ++seq);
      }
      let popped = 0;
      for (const btn of side.querySelectorAll<HTMLElement>(".pdf-thumb")) {
        const p = Number(btn.dataset.page);
        const list = byPage.get(p) ?? [];
        const refsHere = refsByPage.get(p) ?? [];
        const count = list.length + refsHere.length;
        const badge = btn.querySelector(".pdf-thumb-badge") as HTMLElement;
        const nums = list.map((n) => numById.get(n.id)).filter((x): x is number => x !== undefined);
        const label = nums.length && !refsHere.length ? (nums.length === 1 ? String(nums[0]) : `${Math.min(...nums)}–${Math.max(...nums)}`) : String(count);
        const fresh = count > 0 && (badge.hidden || badge.textContent !== label);
        badge.hidden = !count;
        badge.textContent = label;
        if (fresh && thumbsSeen) {
          // Badges light up one after another, top to bottom.
          badge.style.animationDelay = `${Math.min(popped++ * 0.12, 1.5)}s`;
          badge.classList.remove("is-pop");
          void badge.offsetWidth;
          badge.classList.add("is-pop");
        }
        badge.classList.toggle("is-claude", refsHere.length > 0 || list.some((n) => n.source !== "diff"));
        const strokes = (card.ink ?? []).filter((st) => st.page === p);
        btn.classList.toggle("has-notes", count > 0);
        btn.classList.toggle("has-ink", strokes.length > 0);
        btn.classList.toggle("is-current", p === (card.page ?? 1));
        btn.title = [...refsHere.map((r) => r.label), ...list.map((n) => n.note), ...(strokes.length ? [t("board.pdf.inkCount", { n: String(strokes.length) })] : [])].join("\n");
        // Traces: what is marked / drawn on the page, in miniature.
        const trace = btn.querySelector(".pdf-thumb-trace");
        if (trace) {
          const f = (v: number): string => (v * 100).toFixed(1);
          let svg = "";
          for (const st of strokes) {
            svg += `<polyline class="is-${st.tool}" points="${st.pts.map(([x, y]) => `${f(x)},${f(y)}`).join(" ")}"/>`;
          }
          let pin = 0;
          for (const n of list) {
            if (n.source === "user" && n.box) {
              svg += `<rect class="is-user" x="${f(n.box.x)}" y="${f(n.box.y)}" width="14" height="9"/>`;
            } else if (n.box) {
              svg += `<rect class="is-${n.source ?? "claude"}" x="${f(n.box.x)}" y="${f(n.box.y)}" width="${f(n.box.w)}" height="${f(n.box.h)}"/>`;
            } else {
              svg += `<circle class="is-${n.source ?? "claude"}" cx="92" cy="${8 + pin++ * 9}" r="3.2"/>`;
            }
          }
          if (trace.innerHTML !== svg) trace.innerHTML = svg;
        }
      }
    };
    const setSidebar = (open: boolean): void => {
      card.sidebar = open ? undefined : false;
      side.hidden = !open;
      sideBtn.classList.toggle("is-active", open);
      sideBtn.setAttribute("aria-pressed", open ? "true" : "false");
      if (open) buildThumbs();
      viewer?.fitIfCropped();
      schedulePersist();
    };
    sideBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setSidebar(side.hidden);
    });

    // ── Marks (diff boxes + Claude notes) ──────────────────────────
    const syncBanner = (): void => {
      const notes = card.notes ?? [];
      if (!notes.length) {
        banner.hidden = true;
        return;
      }
      const pages = new Set(notes.map((n) => n.page)).size;
      const diff = notes.some((n) => n.source === "diff");
      bannerText.textContent = diff && card.comparedWith
        ? t("board.pdf.bannerDiff", {
            old: basenamePath(card.comparedWith),
            n: String(notes.length),
            pages: String(pages),
          })
        : t("board.pdf.bannerNotes", { n: String(notes.length), pages: String(pages) });
      banner.hidden = false;
    };
    /** Content fingerprint of the loaded PDF; marks are kept per path + fingerprint. */
    let pdfFp: string | null = null;
    const persistMarks = (): void => {
      if (pdfFp) savePdfMarks(card.path, pdfFp, { notes: card.notes, ink: card.ink, refs: card.refs });
    };
    const applyNotes = (): void => {
      persistMarks();
      viewer?.setNotes(card.notes ?? []);
      syncThumbs();
      syncBanner();
      renderList();
      markMinimapDirty();
      schedulePersist();
    };
    const setNotes = (notes: PdfCardNote[]): void => {
      card.notes = notes.length ? notes : undefined;
      if (!notes.length) delete card.comparedWith;
      notePop.hidden = true;
      applyNotes();
      if (notes.length && side.hidden) setSidebar(true);
    };
    el.querySelector(".pdf-banner-clear")!.addEventListener("click", (e) => {
      e.stopPropagation();
      // The user's own memos stay; only marks from Claude / compare / sent go.
      setNotes((card.notes ?? []).filter((n) => n.source === "user"));
    });
    let popNoteId: string | null = null;
    el.querySelector(".pdf-note-pop-del")!.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = popNoteId;
      popNoteId = null;
      if (id) setNotes((card.notes ?? []).filter((n) => n.id !== id));
      notePop.hidden = true;
    });
    const nextNoteId = (prefix: string): string => {
      const max = (card.notes ?? []).reduce(
        (m, n) => (n.id.startsWith(prefix) ? Math.max(m, Number(n.id.slice(prefix.length)) || 0) : m),
        0
      );
      return `${prefix}${max + 1}`;
    };

    // ── Mark list (numbered, like the pins on the pages) ────────────
    const sourceLabel = (src: PdfCardNote["source"]): string =>
      src === "diff"
        ? t("board.pdf.markDiff")
        : src === "sent"
          ? t("board.pdf.markSent")
          : src === "user"
            ? t("board.pdf.markMemo")
            : "Claude";
    let activeRefId: string | null = null;
    const collapsedGroups = new Set<string>();
    const expandedRefs = new Set<string>();
    const renderRefs = (withMarks: boolean): void => {
      const refs = card.refs ?? [];
      if (!refs.length) return;
      const head = document.createElement("div");
      head.className = "pdf-list-head pdf-refs-head";
      const title = document.createElement("span");
      title.textContent = `${t("board.pdf.refsHead")} · ${refs.length}`;
      const clr = document.createElement("button");
      clr.type = "button";
      clr.className = "icon ghost pdf-refs-clear";
      clr.title = t("board.pdf.refsClear");
      clr.setAttribute("aria-label", t("board.pdf.refsClear"));
      clr.innerHTML = icons.trash(11);
      clr.addEventListener("click", (e) => {
        e.stopPropagation();
        setRefs([]);
      });
      head.append(title, clr);
      listEl.append(head);
      // Groups keep the order Claude sent them in.
      const groups = new Map<string, PdfCardRef[]>();
      for (const r of refs) groups.set(r.group ?? "", [...(groups.get(r.group ?? "") ?? []), r]);
      for (const [name, items] of groups) {
        const folded = name !== "" && collapsedGroups.has(name);
        if (name) {
          const gh = document.createElement("button");
          gh.type = "button";
          gh.className = "pdf-ref-group" + (folded ? " is-folded" : "");
          gh.innerHTML = `<span class="pdf-ref-caret">${icons.chevronDown(10)}</span><span class="pdf-ref-group-name"></span><span class="pdf-ref-group-n"></span>`;
          (gh.querySelector(".pdf-ref-group-name") as HTMLElement).textContent = name;
          (gh.querySelector(".pdf-ref-group-n") as HTMLElement).textContent = String(items.length);
          gh.addEventListener("click", (e) => {
            e.stopPropagation();
            if (collapsedGroups.has(name)) collapsedGroups.delete(name);
            else collapsedGroups.add(name);
            renderList();
          });
          listEl.append(gh);
        }
        if (folded) continue;
        for (const r of items) {
          const li = document.createElement("div");
          const open = expandedRefs.has(r.id);
          li.className = "pdf-ref" + (r.id === activeRefId ? " is-active" : "") + (open ? " is-open" : "");
          li.dataset.refId = r.id;
          const row = document.createElement("div");
          row.className = "pdf-ref-row";
          const pg = document.createElement("span");
          pg.className = "pdf-ref-page";
          pg.textContent = `p.${r.page}`;
          const lab = document.createElement("span");
          lab.className = "pdf-ref-label";
          lab.textContent = r.label;
          row.append(pg, lab);
          if (r.detail || r.quote) {
            const more = document.createElement("button");
            more.type = "button";
            more.className = "icon ghost pdf-ref-more";
            more.title = t("board.pdf.refsMore");
            more.setAttribute("aria-label", t("board.pdf.refsMore"));
            more.setAttribute("aria-expanded", open ? "true" : "false");
            more.innerHTML = icons.chevronDown(11);
            more.addEventListener("click", (e) => {
              e.stopPropagation();
              if (expandedRefs.has(r.id)) expandedRefs.delete(r.id);
              else expandedRefs.add(r.id);
              renderList();
            });
            row.append(more);
          }
          const del = document.createElement("button");
          del.type = "button";
          del.className = "icon ghost pdf-ref-del";
          del.title = t("board.pdf.deleteMark");
          del.setAttribute("aria-label", t("board.pdf.deleteMark"));
          del.textContent = "×";
          del.addEventListener("click", (e) => {
            e.stopPropagation();
            setRefs((card.refs ?? []).filter((x) => x.id !== r.id));
          });
          row.append(del);
          li.append(row);
          if (r.quote) {
            const q = document.createElement("div");
            q.className = "pdf-ref-quote";
            q.textContent = r.quote;
            li.append(q);
          }
          if (r.matched === false && r.quote && !r.box) {
            const warn = document.createElement("div");
            warn.className = "pdf-ref-warn";
            warn.textContent = t("board.pdf.refsNoMatch");
            li.append(warn);
          }
          if (open && r.detail) {
            const d = document.createElement("div");
            d.className = "pdf-ref-detail";
            renderRichNote(d, r.detail);
            li.append(d);
          }
          li.addEventListener("click", (e) => {
            e.stopPropagation();
            void selectRef(r.id);
          });
          listEl.append(li);
        }
      }
      if (withMarks) {
        const sep = document.createElement("div");
        sep.className = "pdf-list-head";
        sep.textContent = t("board.pdf.marksList");
        listEl.append(sep);
      }
    };
    function renderList(): void {
      if (listEl.hidden) return;
      const notes = [...(card.notes ?? [])].sort(
        (a, b) => a.page - b.page || (a.box?.y ?? 0) - (b.box?.y ?? 0)
      );
      listEl.replaceChildren();
      const strokes = card.ink ?? [];
      if (card.refs?.length) renderRefs(notes.length > 0 || strokes.length > 0);
      else {
        const head = document.createElement("div");
        head.className = "pdf-list-head";
        head.textContent = t("board.pdf.marksList");
        listEl.append(head);
      }
      if (!notes.length && !strokes.length) {
        if (card.refs?.length) return;
        const empty = document.createElement("p");
        empty.className = "pdf-list-empty";
        empty.textContent = t("board.pdf.marksEmpty");
        listEl.append(empty);
        return;
      }
      let num = 0;
      for (const n of notes) {
        const li = document.createElement("div");
        li.className = `pdf-list-item is-${n.source ?? "claude"}`;
        li.dataset.noteId = n.id;
        const badge = document.createElement("span");
        badge.className = "pdf-list-num";
        badge.textContent = n.source === "user" ? "" : String(++num);
        if (n.source === "user") badge.innerHTML = icons.stickyNote(10);
        const body = document.createElement("div");
        body.className = "pdf-list-body";
        const top = document.createElement("div");
        top.className = "pdf-list-top";
        const pill = document.createElement("span");
        pill.className = `pdf-pill is-${n.source ?? "claude"}`;
        pill.textContent = sourceLabel(n.source);
        const pg = document.createElement("span");
        pg.className = "pdf-list-page";
        pg.textContent = `p.${n.page}`;
        const del = document.createElement("button");
        del.type = "button";
        del.className = "icon ghost pdf-list-del";
        del.title = t("board.pdf.deleteMark");
        del.setAttribute("aria-label", t("board.pdf.deleteMark"));
        del.textContent = "×";
        top.append(pill, pg, del);
        const text = document.createElement("div");
        text.className = "pdf-list-text";
        text.textContent = n.note || t("board.pdf.memoEmpty");
        body.append(top, text);
        li.append(badge, body);
        li.addEventListener("mouseenter", () => viewer?.litNote(n.id));
        li.addEventListener("mouseleave", () => viewer?.litNote(null));
        li.addEventListener("click", (e) => {
          e.stopPropagation();
          viewer?.focusNote(n.id);
        });
        del.addEventListener("click", (e) => {
          e.stopPropagation();
          setNotes((card.notes ?? []).filter((x) => x.id !== n.id));
        });
        listEl.append(li);
      }
      const inkPages = new Map<number, number>();
      for (const st of strokes) inkPages.set(st.page, (inkPages.get(st.page) ?? 0) + 1);
      for (const [page, count] of [...inkPages].sort((a, b) => a[0] - b[0])) {
        const li = document.createElement("div");
        li.className = "pdf-list-item is-ink";
        li.innerHTML = `<span class="pdf-list-num">${icons.pencil(10)}</span><div class="pdf-list-body"><div class="pdf-list-top"><span class="pdf-pill is-user"></span><span class="pdf-list-page"></span></div><div class="pdf-list-text"></div></div>`;
        (li.querySelector(".pdf-pill") as HTMLElement).textContent = t("board.pdf.markInk");
        (li.querySelector(".pdf-list-page") as HTMLElement).textContent = `p.${page}`;
        (li.querySelector(".pdf-list-text") as HTMLElement).textContent = t("board.pdf.inkCount", { n: String(count) });
        li.addEventListener("click", (e) => {
          e.stopPropagation();
          viewer?.goToPage(page);
        });
        listEl.append(li);
      }
    }
    const setList = (open: boolean): void => {
      card.marksList = open ? true : undefined;
      listEl.hidden = !open;
      listBtn.classList.toggle("is-active", open);
      listBtn.setAttribute("aria-pressed", open ? "true" : "false");
      renderList();
      viewer?.fitIfCropped();
      schedulePersist();
    };
    const setRefs = (refs: PdfCardRef[]): void => {
      card.refs = refs.length ? refs : undefined;
      persistMarks();
      if (activeRefId && !refs.some((r) => r.id === activeRefId)) activeRefId = null;
      if (refs.length && listEl.hidden) setList(true);
      else renderList();
      syncThumbs();
      markMinimapDirty();
      schedulePersist();
    };
    /** Go to a reference: turn to its page and sweep a marker over the quote. */
    const selectRef = async (id: string): Promise<void> => {
      const ref = (card.refs ?? []).find((r) => r.id === id);
      if (!ref || !viewer) return;
      activeRefId = id;
      renderList();
      listEl.querySelector(".pdf-ref.is-active")?.scrollIntoView({ block: "nearest" });
      if (ref.quote || ref.box) {
        const r = await viewer.locate(ref.page, { quote: ref.quote, box: ref.box, label: ref.label });
        if (!r.found) viewer.goToPage(ref.page);
      } else {
        viewer.clearLocate();
        viewer.goToPage(ref.page);
      }
    };
    listBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setList(listEl.hidden);
    });
    const hoverList = (id: string | null): void => {
      listEl.querySelectorAll(".is-lit").forEach((x) => x.classList.remove("is-lit"));
      if (id) {
        const li = listEl.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(id)}"]`);
        li?.classList.add("is-lit");
        li?.scrollIntoView({ block: "nearest" });
      }
    };

    // ── Note popover (read, or edit a memo) ─────────────────────────
    const closeNotePop = (): void => {
      if (!notePop.hidden && popNoteId) {
        const n = (card.notes ?? []).find((x) => x.id === popNoteId);
        // An empty memo isn't kept.
        if (n?.source === "user" && !n.note.trim()) {
          popNoteId = null;
          setNotes((card.notes ?? []).filter((x) => x.id !== n.id));
        }
      }
      notePop.hidden = true;
    };
    const openNotePop = (id: string, rect: DOMRect): void => {
      const note = (card.notes ?? []).find((n) => n.id === id);
      if (!note) return;
      popNoteId = id;
      quoteChip.hidden = true;
      (notePop.querySelector(".pdf-note-pop-meta") as HTMLElement).textContent =
        `p.${note.page} · ${sourceLabel(note.source)}`;
      const textEl = notePop.querySelector(".pdf-note-pop-text") as HTMLElement;
      const editable = note.source === "user";
      textEl.hidden = editable;
      noteEdit.hidden = !editable;
      renderRichNote(textEl, note.note);
      noteEdit.value = note.note;
      placeUnder(notePop, rect, 320);
      notePop.hidden = false;
      if (editable) setTimeout(() => noteEdit.focus(), 0);
    };
    noteEdit.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        closeNotePop();
        el.focus({ preventScroll: true });
      }
    });
    noteEdit.addEventListener("input", () => {
      const n = (card.notes ?? []).find((x) => x.id === popNoteId);
      if (!n) return;
      n.note = noteEdit.value;
      applyNotes();
    });

    // ── Drawing tools ───────────────────────────────────────────────
    let tool: "pen" | "hl" | "eraser" | "memo" | null = null;
    const setTool = (next: typeof tool): void => {
      tool = next;
      viewer?.setTool(next);
      for (const b of toolsBar.querySelectorAll<HTMLElement>("[data-tool]")) {
        b.classList.toggle("is-active", b.dataset.tool === next);
      }
      el.classList.toggle("is-inking", !!next);
      if (next) {
        quoteChip.hidden = true;
        pendingQuote = null;
      }
    };
    const setToolsOpen = (open: boolean): void => {
      toolsBar.hidden = !open;
      drawBtn.classList.toggle("is-active", open);
      drawBtn.setAttribute("aria-pressed", open ? "true" : "false");
      if (open) setTool(tool ?? "pen");
      else setTool(null);
    };
    drawBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setToolsOpen(toolsBar.hidden);
    });
    for (const b of toolsBar.querySelectorAll<HTMLElement>("[data-tool]")) {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        const next = b.dataset.tool as typeof tool;
        setTool(tool === next ? null : next);
      });
    }
    const setInk = (ink: PdfCardInk[]): void => {
      card.ink = ink.length ? ink : undefined;
      persistMarks();
      viewer?.setInk(ink);
      syncThumbs();
      renderList();
      markMinimapDirty();
      schedulePersist();
    };
    toolsBar.querySelector(".pdf-tools-undo")!.addEventListener("click", (e) => {
      e.stopPropagation();
      setInk((card.ink ?? []).slice(0, -1));
    });
    toolsBar.querySelector(".pdf-tools-clear")!.addEventListener("click", (e) => {
      e.stopPropagation();
      setInk([]);
    });

    // ── Search ─────────────────────────────────────────────────────
    let hits: PdfSearchHit[] = [];
    let hitIdx = -1;
    let searchSeq = 0;
    const showHit = (i: number): void => {
      if (!hits.length || !viewer) return;
      hitIdx = (i + hits.length) % hits.length;
      const hit = hits[hitIdx]!;
      const nth = hits.slice(0, hitIdx).filter((h) => h.page === hit.page).length;
      viewer.revealHit(hit.page, nth);
      searchCount.textContent = `${hitIdx + 1}/${hits.length}`;
    };
    const runSearch = async (): Promise<void> => {
      const q = searchInput.value.trim();
      const seq = ++searchSeq;
      viewer?.setHighlight(q);
      if (!q || !viewer) {
        hits = [];
        searchCount.textContent = "";
        return;
      }
      searchCount.textContent = "…";
      const found = await viewer.search(q, (done, all) => {
        if (seq === searchSeq) searchCount.textContent = `${Math.round((done / all) * 100)}%`;
      });
      if (seq !== searchSeq) return;
      hits = found;
      if (!hits.length) {
        searchCount.textContent = t("board.pdf.searchNone");
        return;
      }
      // Start at the first match from the current page on.
      const from = hits.findIndex((h) => h.page >= (card.page ?? 1));
      showHit(from < 0 ? 0 : from);
    };
    const openSearch = (): void => {
      searchBar.hidden = false;
      searchInput.focus();
      searchInput.select();
    };
    const closeSearch = (): void => {
      searchBar.hidden = true;
      searchSeq++;
      hits = [];
      searchCount.textContent = "";
      viewer?.setHighlight("");
      el.focus({ preventScroll: true });
    };
    let lastQuery = "";
    searchInput.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        closeSearch();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (searchInput.value.trim() !== lastQuery || !hits.length) {
          lastQuery = searchInput.value.trim();
          void runSearch();
        } else {
          showHit(hitIdx + (e.shiftKey ? -1 : 1));
        }
      }
    });
    el.querySelector(".pdf-search-toggle")!.addEventListener("click", (e) => {
      e.stopPropagation();
      if (searchBar.hidden) openSearch();
      else closeSearch();
    });
    el.querySelector(".pdf-search-next")!.addEventListener("click", (e) => {
      e.stopPropagation();
      showHit(hitIdx + 1);
    });
    el.querySelector(".pdf-search-prev")!.addEventListener("click", (e) => {
      e.stopPropagation();
      showHit(hitIdx - 1);
    });
    el.querySelector(".pdf-search-close")!.addEventListener("click", (e) => {
      e.stopPropagation();
      closeSearch();
    });

    // ── Compare with a previous version ────────────────────────────
    const compare = async (oldPath: string): Promise<{ text?: string; error?: string }> => {
      if (!viewer?.getDocument()) return { error: "The PDF is still loading." };
      if (!handlers.readPdf) return { error: "unavailable" };
      const res = await handlers.readPdf(oldPath);
      if ("error" in res) return { error: `Could not read ${oldPath}: ${res.error}` };
      bannerText.textContent = t("board.pdf.comparing", { pct: "0" });
      banner.hidden = false;
      const task = openPdfDocument(res.data);
      try {
        const oldDoc = await task.promise;
        const result = await diffPdfs(oldDoc, viewer.getDocument()!, (done, all) => {
          bannerText.textContent = t("board.pdf.comparing", {
            pct: String(Math.round((done / all) * 100)),
          });
        });
        const notes: PdfCardNote[] = [];
        let n = 0;
        for (const p of result.pages) {
          if (p.oldPage == null) {
            notes.push({ id: `d${++n}`, page: p.page, note: t("board.pdf.diffNewPage"), source: "diff" });
            continue;
          }
          for (const box of p.boxes) {
            notes.push({
              id: `d${++n}`,
              page: p.page,
              note: t("board.pdf.diffChanged", { old: String(p.oldPage) }),
              box,
              source: "diff",
            });
          }
        }
        for (const o of result.removed) {
          // Pin removed pages on the page that now sits where they were.
          const at = Math.min(Math.max(1, o), result.newTotal);
          notes.push({ id: `d${++n}`, page: at, note: t("board.pdf.diffRemoved", { old: String(o) }), source: "diff" });
        }
        card.comparedWith = oldPath;
        const keep = (card.notes ?? []).filter((x) => x.source !== "diff");
        setNotes([...keep, ...notes]);
        if (!notes.length) {
          bannerText.textContent = t("board.pdf.diffSame", { old: basenamePath(oldPath) });
          banner.hidden = false;
        }
        const first = notes[0];
        if (first) viewer.focusNote(first.id);
        const lines = [
          `Compared "${card.title}" (new, ${result.newTotal} pages) with "${basenamePath(oldPath)}" (old, ${result.oldTotal} pages).`,
          notes.length
            ? `${notes.length} changed areas are now marked on the PDF card (ids below; boxes are page fractions x,y,w,h).`
            : "No visual differences found.",
          ...notes.map((x) =>
            `- ${x.id} page ${x.page}: ${x.note}${x.box ? ` box ${x.box.x.toFixed(3)},${x.box.y.toFixed(3)},${x.box.w.toFixed(3)},${x.box.h.toFixed(3)}` : ""}`
          ),
          "",
          "Next: look at each changed page with pdf_view (page N) and describe what changed with pdf_annotate, passing the same id so the mark gets your description.",
        ];
        return { text: lines.join("\n") };
      } catch (err) {
        syncBanner();
        return { error: err instanceof Error ? err.message : String(err) };
      } finally {
        void task.destroy();
      }
    };

    // Drop another PDF on this card → compare it as the previous version.
    const isPdfFileDrag = (dt: DataTransfer | null): boolean =>
      !!dt && [...dt.types].includes("Files");
    let dropDepth = 0;
    el.addEventListener("dragenter", (e) => {
      if (!isPdfFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      dropDepth++;
      dropHint.hidden = false;
    });
    el.addEventListener("dragover", (e) => {
      if (!isPdfFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    });
    el.addEventListener("dragleave", () => {
      dropDepth = Math.max(0, dropDepth - 1);
      if (!dropDepth) dropHint.hidden = true;
    });
    el.addEventListener("drop", (e) => {
      if (!isPdfFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      dropDepth = 0;
      dropHint.hidden = true;
      const file = [...(e.dataTransfer?.files ?? [])].find((f) => /\.pdf$/i.test(f.name));
      const path = file ? handlers.pathForFile?.(file) : "";
      if (path && normalizeArtifactPath(path) !== normalizeArtifactPath(card.path)) {
        void compare(path);
      }
    });

    void (async () => {
      const res = handlers.readPdf
        ? await handlers.readPdf(card.path)
        : { error: "unavailable" };
      if (cardEls.get(card.id) !== el) return; // closed while loading
      if ("error" in res) {
        status.textContent =
          res.error === "too_large"
            ? t("board.pdf.tooLarge")
            : res.error === "not_found"
              ? t("board.pdf.notFound")
              : t("board.pdf.failed", { error: res.error });
        status.classList.add("is-error");
        return;
      }
      status.remove();
      viewer = mountPdfViewer(body, {
        data: res.data,
        page: card.page,
        zoom: card.zoom,
        ocr: handlers.ocrPdfPage
          ? (page, png) => handlers.ocrPdfPage!(card.path, page, png)
          : undefined,
        onReady: (n) => {
          total = n;
          showZoom();
          pdfFp = viewer?.getDocument()?.fingerprints?.[0] ?? null;
          // A card opened fresh gets back the marks kept for this file.
          if (pdfFp && !card.notes?.length && !card.ink?.length && !card.refs?.length) {
            const saved = loadPdfMarks(card.path, pdfFp);
            if (saved) {
              card.notes = saved.notes?.length ? saved.notes : undefined;
              card.ink = saved.ink?.length ? saved.ink : undefined;
              card.refs = saved.refs?.length ? saved.refs : undefined;
              if (card.notes || card.ink || card.refs) card.marksList = true;
              schedulePersist();
            }
          } else {
            persistMarks();
          }
          viewer?.setNotes(card.notes ?? []);
          viewer?.setInk(card.ink ?? []);
          syncBanner();
          if (card.sidebar !== false) setSidebar(true);
          if (card.marksList) setList(true);
          syncThumbs();
        },
        onPage: (page, all) => {
          pageInd.hidden = false;
          pageInd.textContent = `${page} / ${all}`;
          if (card.page !== page) {
            card.page = page;
            schedulePersist();
            syncThumbs();
            side
              .querySelector<HTMLElement>(`.pdf-thumb[data-page="${page}"]`)
              ?.scrollIntoView({ block: "nearest" });
          }
        },
        onZoom: (z) => {
          card.zoom = z == null ? undefined : Math.round(z * 100) / 100;
          showZoom();
          schedulePersist();
        },
        onSelection: (sel, rect) => {
          const entry = pdfViewers.get(card.id);
          if (entry) entry.selection = sel;
          if (!sel || !rect) {
            pendingQuote = null;
            quoteChip.hidden = true;
            return;
          }
          pendingQuote = sel;
          notePop.hidden = true;
          placeUnder(quoteChip, rect, 110);
          quoteChip.hidden = false;
        },
        onNoteClick: (id, rect) => openNotePop(id, rect),
        onNoteHover: hoverList,
        onInk: (ink) => {
          card.ink = ink.length ? ink : undefined;
          syncThumbs();
          renderList();
          markMinimapDirty();
          schedulePersist();
        },
        onMemo: (page, x, y) => {
          const id = nextNoteId("m");
          const box = { x: Math.min(0.92, x), y: Math.min(0.96, y), w: 0.05, h: 0.03 };
          setNotes([...(card.notes ?? []), { id, page, note: "", box, source: "user" }]);
          setTool(null);
          const pin = body.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(id)}"]`);
          if (pin) openNotePop(id, pin.getBoundingClientRect());
        },
        onError: (message) => {
          const msg =
            message === "password"
              ? t("board.pdf.password")
              : t("board.pdf.failed", { error: message });
          body.innerHTML = `<p class="pdf-status is-error"></p>`;
          (body.firstElementChild as HTMLElement).textContent = msg;
        },
      });
      pdfViewers.set(card.id, { viewer, selection: null });
      pdfCardHooks.set(card.id, { setNotes, setRefs, selectRef, compare, setSidebar });
      showZoom();
    })();

    // Capture phase on pointerdown: children (page text, marks) stop or cancel
    // mousedown, which left the note popover open when clicking elsewhere.
    el.addEventListener(
      "pointerdown",
      (e) => {
        if (e.button !== 0) return;
        const target = e.target as HTMLElement;
        if (!target.closest(".pdf-quote-chip")) quoteChip.hidden = true;
        if (!target.closest(".pdf-note-pop, .pdf-note-box, .pdf-note-pin, .pdf-note-memo")) closeNotePop();
      },
      true,
    );
    el.addEventListener("mousedown", (e) => {
      if (spaceHeld) return;
      // No DOM reparent: it would cancel a text selection being started.
      bringToFront(card.id, { skipDomMove: true });
      setFocus({ kind: "pdf", cardId: card.id });
    });
    const stepZoom = (dir: 1 | -1): void => {
      if (!viewer) return;
      const z = viewer.getZoom();
      viewer.setZoom(dir > 0 ? z * 1.2 : z / 1.2);
    };
    el.querySelector(".pdf-zoom-in")!.addEventListener("click", (e) => {
      e.stopPropagation();
      stepZoom(1);
    });
    el.querySelector(".pdf-zoom-out")!.addEventListener("click", (e) => {
      e.stopPropagation();
      stepZoom(-1);
    });
    zoomLevel.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!viewer) return;
      if (viewer.isFitWidth()) viewer.setZoom(1);
      else viewer.setFitWidth();
    });
    /** Go to a page and keep the page list's selection on it. */
    const stepPage = (to: number, focusThumb: boolean): void => {
      if (!viewer || !total) return;
      const page = Math.min(total, Math.max(1, to));
      viewer.goToPage(page);
      const thumb = side.querySelector<HTMLElement>(`.pdf-thumb[data-page="${page}"]`);
      thumb?.scrollIntoView({ block: "nearest" });
      if (focusThumb) thumb?.focus({ preventScroll: true });
    };
    el.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !searchBar.hidden) {
        closeSearch();
        return;
      }
      if (e.key === "Escape" && tool) {
        setTool(null);
        return;
      }
      // Plain keys page through the PDF (not while typing in the search box).
      if (!e.metaKey && !e.ctrlKey && !e.altKey && !isTypingTarget(e.target) && viewer) {
        const inSide = side.contains(e.target as Node);
        const cur = viewer.getPage();
        const next =
          e.key === "PageDown" || (e.key === " " && !e.shiftKey) ||
          (inSide && (e.key === "ArrowDown" || e.key === "ArrowRight"))
            ? cur + 1
            : e.key === "PageUp" || (e.key === " " && e.shiftKey) ||
                (inSide && (e.key === "ArrowUp" || e.key === "ArrowLeft"))
              ? cur - 1
              : e.key === "Home"
                ? 1
                : e.key === "End"
                  ? total
                  : null;
        if (next != null) {
          e.preventDefault();
          e.stopPropagation();
          stepPage(next, inSide);
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          e.stopPropagation();
          body.scrollBy({ top: e.key === "ArrowDown" ? 80 : -80 });
          return;
        }
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "f") {
        e.preventDefault();
        openSearch();
      } else if (key === "=" || key === "+") {
        e.preventDefault();
        stepZoom(1);
      } else if (key === "-" || key === "_") {
        e.preventDefault();
        stepZoom(-1);
      } else if (key === "0") {
        e.preventDefault();
        viewer?.setFitWidth();
      }
    });
    pdfZoomHooks.set(card.id, (factor) => {
      if (viewer) viewer.setZoom(viewer.getZoom() * factor);
    });

    const sendQuote = (): void => {
      const quote = pendingQuote;
      const entry = pdfViewers.get(card.id);
      if (entry && quote) entry.shared = quote;
      hideQuote();
      window.getSelection()?.removeAllRanges();
      if (quote) {
        // Leave a numbered mark where it came from, listed on the right.
        const text = quote.text ? quote.text.slice(0, 200) : t("board.pdf.sentArea");
        const dup = (card.notes ?? []).some(
          (n) => n.source === "sent" && n.page === quote.page && n.note === text
        );
        if (!dup) {
          setNotes([
            ...(card.notes ?? []),
            { id: nextNoteId("s"), page: quote.page, note: text, box: quote.box, source: "sent" },
          ]);
        }
        if (listEl.hidden) setList(true);
        handlers.onPdfAsk?.(card.id, quote);
      }
    };
    pdfQuoteSenders.set(card.id, sendQuote);
    quoteChip.addEventListener("click", (e) => {
      e.stopPropagation();
      sendQuote();
    });
    // Drag the chip onto a Claude card to send the pick there (links the two).
    quoteChip.draggable = true;
    quoteChip.addEventListener("dragstart", (e) => {
      if (!e.dataTransfer || !pendingQuote) {
        e.preventDefault();
        return;
      }
      e.stopPropagation();
      e.dataTransfer.setData(PDF_QUOTE_DND_TYPE, card.id);
      e.dataTransfer.effectAllowed = "copy";
    });

    // Click: talk about this PDF. Drag onto a Claude card: link + reference.
    aiBtn.draggable = true;
    aiBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    aiBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onPdfAsk?.(card.id);
    });
    aiBtn.addEventListener("dragstart", (e) => {
      if (!e.dataTransfer) return;
      e.stopPropagation();
      e.dataTransfer.setData(PDF_DND_TYPE, card.id);
      e.dataTransfer.effectAllowed = "copy";
      const chip = document.createElement("div");
      chip.className = "handoff-drag-chip";
      chip.textContent = card.title;
      document.body.append(chip);
      e.dataTransfer.setDragImage(chip, 12, 12);
      setTimeout(() => chip.remove(), 0);
    });
    el.querySelector(".board-card-min")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onToggleMinimize(card.id);
    });
    el.querySelector(".board-card-close")!.addEventListener("click", (e) => {
      e.stopPropagation();
      thumbObserver.disconnect();
      handlers.onCloseCard(card.id);
    });
    wireDrag(el, card.id);
    wireResize(el, card.id);
    return el;
  }

  /** `[pdf:id "title" "path" p.N]` reference typed into a Claude prompt. */
  function pdfReference(pdf: PdfCard): string {
    const title = pdf.title.replace(/["\r\n]+/g, " ").trim();
    const page = pdfViewers.get(pdf.id)?.viewer.getPage() ?? pdf.page ?? 1;
    return `[pdf:${pdf.id} "${title}" "${pdf.path}" p.${page}] `;
  }

  function buildArtifactCard(card: ArtifactCard): HTMLElement {
    const el = document.createElement("article");
    el.className = "board-card board-card-artifact";
    el.tabIndex = -1;
    el.dataset.cardId = card.id;
    el.dataset.artifactPath = card.path;
    el.innerHTML = `
      <header class="board-card-head">
        <span class="board-card-ico" aria-hidden="true">${icons.stickyNote(13)}</span>
        <span class="board-card-title"></span>
        <div class="board-card-actions">
          <button type="button" class="icon ghost board-card-refresh" data-i18n-title="board.artifactRefresh" title="${t("board.artifactRefresh")}" aria-label="${t("board.artifactRefresh")}">${icons.refresh(12)}</button>
          <button type="button" class="icon ghost board-card-open-editor" data-i18n-title="board.artifactOpenEditor" title="${t("board.artifactOpenEditor")}" aria-label="${t("board.artifactOpenEditor")}">${icons.pencil(12)}</button>
          <button type="button" class="icon ghost board-card-min" data-i18n-title="board.minimize" title="${t("board.minimize")}" aria-label="${t("board.minimize")}">${icons.chevronDown(12)}</button>
          <button type="button" class="icon ghost board-card-close" data-i18n-title="board.close" title="${t("board.close")}" aria-label="${t("board.close")}">×</button>
        </div>
      </header>
      <div class="board-card-path artifact-path" title=""></div>
      <div class="board-card-body artifact-body">
        <p class="artifact-loading">${t("board.artifactLoading")}</p>
      </div>
      ${CARD_RESIZE_EDGES_HTML}
    `;
    const titleEl = el.querySelector(".board-card-title") as HTMLElement;
    titleEl.textContent = card.title || basenamePath(card.path);
    const pathEl = el.querySelector(".artifact-path") as HTMLElement;
    pathEl.textContent = card.path;
    pathEl.title = card.path;

    el.addEventListener("mousedown", () => {
      if (spaceHeld) return;
      bringToFront(card.id);
      setFocus({
        kind: "artifact",
        cardId: card.id,
        tabId: card.sourceTabId,
      });
    });
    el.querySelector(".board-card-close")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onCloseArtifact(card.id);
    });
    el.querySelector(".board-card-min")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onToggleMinimize(card.id);
    });
    el.querySelector(".board-card-open-editor")!.addEventListener(
      "click",
      (e) => {
        e.stopPropagation();
        handlers.onArtifactOpenEditor(card.id);
      }
    );
    el.querySelector(".board-card-refresh")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onArtifactRefresh(card.id);
    });
    wireDrag(el, card.id);
    wireResize(el, card.id);
    return el;
  }

  /** Task of the personal AI workspace; tasks-ui.ts fills in the content. */
  function buildTaskCard(card: TaskCard): HTMLElement {
    const el = document.createElement("article");
    el.className = "board-card board-card-task";
    el.tabIndex = -1;
    el.dataset.cardId = card.id;
    el.dataset.taskId = card.taskId;
    el.innerHTML = `
      <header class="board-card-head">
        <span class="board-card-ico" aria-hidden="true">${icons.bot(13)}</span>
        <span class="board-card-title"></span>
        <div class="board-card-actions">
          <button type="button" class="icon ghost board-card-close" title="${t("task.hideCard")}" aria-label="${t("task.hideCard")}">×</button>
        </div>
      </header>
      <div class="board-card-body task-card-body"></div>
      ${CARD_RESIZE_EDGES_HTML}
    `;
    (el.querySelector(".board-card-title") as HTMLElement).textContent = card.title;
    el.addEventListener("mousedown", () => {
      if (spaceHeld) return;
      bringToFront(card.id);
      setFocus({ kind: "task", cardId: card.id });
    });
    el.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("button, .board-card-head")) return;
      // The end of marking text is not a click on the card.
      if (window.getSelection()?.toString()) return;
      handlers.onTaskOpen?.(card.taskId);
    });
    el.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.target !== el) return;
      e.preventDefault();
      handlers.onTaskOpen?.(card.taskId);
    });
    el.querySelector(".board-card-close")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onCloseCard(card.id);
    });
    handlers.onTaskRender?.(card.taskId, el);
    wireDrag(el, card.id);
    wireResize(el, card.id);
    return el;
  }

  function focusJournalEditor(
    cardId: string,
    where: "end" | "start" | "preserve" = "preserve"
  ): void {
    journalEditors.get(cardId)?.focus(where);
  }

  async function openJournalTitleEditor(
    card: JournalCard,
    el: HTMLElement
  ): Promise<void> {
    const titleEl = el.querySelector(".journal-title") as HTMLElement | null;
    if (!titleEl) return;
    const next = await askFsText({
      title: t("journal.editTitle"),
      initial: card.title,
      okLabel: t("journal.editTitle"),
      cancelLabel: t("files.dialogCancel"),
    });
    if (next == null) return;
    const title = next.trim() || card.title;
    card.title = title;
    titleEl.textContent = title;
    handlers.onJournalChange(card.id, { title });
    markMinimapDirty();
  }

  function buildJournalCard(
    card: JournalCard,
    initialBody = ""
  ): HTMLElement {
    const el = document.createElement("article");
    el.className = "board-card board-card-journal";
    el.tabIndex = -1;
    el.dataset.cardId = card.id;
    el.dataset.noteId = card.noteId;
    el.innerHTML = `
      <header class="board-card-head">
        <span class="board-card-ico" aria-hidden="true">${icons.notebook(13)}</span>
        <span class="board-card-title journal-title"></span>
        <div class="board-card-actions">
          <button type="button" class="icon ghost board-card-more" data-i18n-title="board.menu.more" title="${t("board.menu.more")}" aria-label="${t("board.menu.more")}" aria-haspopup="menu">${icons.more(13)}</button>
          <button type="button" class="icon ghost board-card-min" data-i18n-title="board.minimize" title="${t("board.minimize")}" aria-label="${t("board.minimize")}">${icons.chevronDown(12)}</button>
          <button type="button" class="icon ghost board-card-close" data-i18n-title="board.close" title="${t("board.close")}" aria-label="${t("board.close")}">×</button>
        </div>
      </header>
      <div class="journal-meta">
        <span class="journal-date"></span>
        <span class="journal-kind"></span>
        <span class="journal-save-status" aria-live="polite"></span>
      </div>
      <div class="board-card-body journal-body">
        <div class="journal-editor"></div>
      </div>
      ${CARD_RESIZE_EDGES_HTML}
    `;
    const titleEl = el.querySelector(".journal-title") as HTMLElement;
    titleEl.textContent = card.title;
    const dateEl = el.querySelector(".journal-date") as HTMLElement;
    dateEl.textContent = card.date;
    const kindEl = el.querySelector(".journal-kind") as HTMLElement;
    kindEl.textContent =
      card.noteKind === "summary"
        ? t("journal.kindSummary")
        : t("journal.kindMemo");
    const host = el.querySelector(".journal-editor") as HTMLElement;

    const statusEl = el.querySelector(".journal-save-status") as HTMLElement;
    let statusHideTimer: number | undefined;
    const setSaveStatus = (state: "dirty" | "saving" | "saved" | "error") => {
      window.clearTimeout(statusHideTimer);
      statusEl.dataset.state = state;
      statusEl.textContent = t(`journal.save.${state}`);
      if (state === "saved") {
        statusHideTimer = window.setTimeout(() => {
          statusEl.dataset.state = "idle";
        }, 2500);
      }
    };
    let saveTimer: number | undefined;
    let pendingBody: string | null = null;
    let saveSeq = 0;
    const flushSave = () => {
      window.clearTimeout(saveTimer);
      if (pendingBody == null) return;
      const body = pendingBody;
      pendingBody = null;
      const seq = ++saveSeq;
      setSaveStatus("saving");
      void Promise.resolve(
        handlers.onJournalChange(card.id, { body }, card.noteId)
      )
        .then((ok) => {
          if (seq !== saveSeq || pendingBody != null) return;
          setSaveStatus(ok === false ? "error" : "saved");
        })
        .catch(() => {
          if (seq === saveSeq) setSaveStatus("error");
        });
    };
    journalFlushers.set(card.id, flushSave);
    const controller = mountJournalEditor(host, {
      noteId: card.noteId,
      initialMarkdown: initialBody,
      onChange: (body) => {
        pendingBody = body;
        setSaveStatus("dirty");
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(flushSave, 400);
      },
      saveAsset: (input) => handlers.onJournalSaveAsset(card.noteId, input),
      onOpenLink: (url) => {
        openWebCard(url);
      },
    });
    journalEditors.set(card.id, controller);

    el.querySelector(".board-card-more")!.addEventListener("click", (e) => {
      e.stopPropagation();
      closeTerminalOverflowMenu();
      const anchor = e.currentTarget as HTMLElement;
      const menu = document.createElement("div");
      menu.className = "board-overflow-menu";
      menu.setAttribute("role", "menu");
      menu.innerHTML = `
        <button type="button" class="board-overflow-item" role="menuitem" data-action="edit-title">
          <span class="board-overflow-ico" aria-hidden="true">${icons.pencil(14)}</span>
          <span class="board-overflow-label">${t("journal.editTitle")}</span>
        </button>`;
      document.body.append(menu);
      overflowMenuEl = menu;
      const rect = anchor.getBoundingClientRect();
      const mw = menu.offsetWidth;
      let left = rect.right - mw;
      let top = rect.bottom + 4;
      left = Math.max(8, Math.min(left, window.innerWidth - mw - 8));
      if (top + menu.offsetHeight > window.innerHeight - 8) {
        top = Math.max(8, rect.top - menu.offsetHeight - 4);
      }
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
      menu.addEventListener("click", (ev) => {
        const btn = (ev.target as HTMLElement).closest(
          "[data-action]"
        ) as HTMLButtonElement | null;
        if (!btn) return;
        ev.preventDefault();
        ev.stopPropagation();
        closeTerminalOverflowMenu();
        if (btn.dataset.action === "edit-title") {
          void openJournalTitleEditor(card, el);
        }
      });
      document.addEventListener("pointerdown", onOverflowOutside, true);
      document.addEventListener("keydown", onOverflowKeydown, true);
    });

    titleEl.title = t("journal.editTitleHint");
    titleEl.addEventListener("dblclick", (e) => {
      e.preventDefault();
      e.stopPropagation();
      void openJournalTitleEditor(card, el);
    });

    el.addEventListener("pointerdown", (e) => {
      if (spaceHeld || e.button !== 0) return;
      const target = e.target as HTMLElement;
      if (target.closest("button, .journal-toolbar, .journal-bubble-menu")) {
        return;
      }
      // Clicks inside the prose editor: raise via z-index only — never steal
      // caret with focus("end") or DOM reparent (that was jumping the cursor).
      const inProse = Boolean(target.closest(".ProseMirror, .journal-editor-shell"));
      bringToFront(card.id, { skipDomMove: inProse });
      setFocus({ kind: "journal", cardId: card.id }, { skipDomMove: inProse });
      if (inProse) return;
      if (target.closest(".journal-body") && !target.closest("a")) {
        focusJournalEditor(card.id, "preserve");
      }
    });
    el.querySelector(".board-card-close")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onCloseJournal(card.id);
    });
    el.querySelector(".board-card-min")!.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onToggleMinimize(card.id);
    });
    wireDrag(el, card.id);
    wireResize(el, card.id);
    return el;
  }

  function mountCard(card: BoardCard): void {
    const el =
      card.kind === "terminal"
        ? buildTerminalCard(card)
        : card.kind === "claude"
          ? buildClaudeCard(card)
          : card.kind === "flowInspect"
            ? buildFlowInspectCard(card)
            : card.kind === "artifact"
              ? buildArtifactCard(card)
              : card.kind === "journal"
                ? buildJournalCard(card)
                : card.kind === "web"
                  ? buildWebCard(card)
                  : card.kind === "pdf"
                    ? buildPdfCard(card)
                    : card.kind === "task"
                      ? buildTaskCard(card)
                      : buildFlowCard(card);
    cardEls.set(card.id, el);
    surface.append(el);
    layoutCard(card);
    if (card.kind === "claude") {
      syncClaudeStatusBadge(card);
      syncClaudeUsageUi(card);
      syncClaudeChromeUi(card);
      syncClaudeSubagentStrip(card);
    }
    if (card.kind === "flow") syncFlowCardUi(card);
    if (card.kind === "flowInspect") syncFlowInspectUi(card);
    markMinimapDirty();
  }

  /** A card built on another one grows out of it. */
  function playSpawn(card: BoardCard): void {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const srcId = "sourceCardId" in card ? card.sourceCardId : undefined;
    const src = srcId ? cards.find((c) => c.id === srcId) : undefined;
    const el = cardEls.get(card.id);
    if (!src || !el || typeof el.animate !== "function") return;
    const a = cardRect(src);
    const b = cardRect(card);
    const dx = a.x + a.w / 2 - (b.x + b.w / 2);
    const dy = a.y + a.h / 2 - (b.y + b.h / 2);
    el.animate(
      [
        { translate: `${dx}px ${dy}px`, scale: "0.3", opacity: 0, filter: "blur(4px)" },
        { translate: "0px 0px", scale: "1", opacity: 1, filter: "blur(0px)" },
      ],
      { duration: 520, easing: "cubic-bezier(.3,.7,.2,1)" }
    );
  }

  function removeCardEl(cardId: string): void {
    pdfViewers.get(cardId)?.viewer.destroy();
    pdfViewers.delete(cardId);
    pdfZoomHooks.delete(cardId);
    pdfCardHooks.delete(cardId);
    pdfQuoteSenders.delete(cardId);
    journalFlushers.get(cardId)?.();
    journalFlushers.delete(cardId);
    const journal = journalEditors.get(cardId);
    if (journal) {
      journal.destroy();
      journalEditors.delete(cardId);
    }
    const gone = cardEls.get(cardId);
    cardEls.delete(cardId);
    maximizedCards.delete(cardId);
    const srcCard = gone?.dataset.srcCard ? cards.find((c) => c.id === gone.dataset.srcCard) : undefined;
    if (
      gone &&
      srcCard &&
      typeof gone.animate === "function" &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      // Closing a card built on another: it flows back into its source.
      const r = cardRect(srcCard);
      const dx = r.x + r.w / 2 - Number(gone.dataset.cx || 0);
      const dy = r.y + r.h / 2 - Number(gone.dataset.cy || 0);
      gone.style.pointerEvents = "none";
      const anim = gone.animate(
        [
          { translate: "0px 0px", scale: "1", opacity: 1, filter: "blur(0px)" },
          { translate: `${dx}px ${dy}px`, scale: "0.2", opacity: 0, filter: "blur(5px)" },
        ],
        { duration: 380, easing: "cubic-bezier(.5,0,.8,.4)", fill: "forwards" }
      );
      anim.onfinish = () => gone.remove();
      anim.oncancel = () => gone.remove();
    } else {
      gone?.remove();
    }
    markMinimapDirty();
  }

  function freeSpotBeside(
    anchor: BoardCard,
    w: number,
    h: number
  ): { x: number; y: number } {
    const GAP = 120;
    const PAD = 24;
    const a = cardRect(anchor);
    const overlapsAny = (x: number, y: number, rw: number, rh: number, pad: number): boolean =>
      cards.some((c) => {
        if (c.id === anchor.id) return false;
        const r = cardRect(c);
        return (
          x < r.x + r.w + pad &&
          r.x < x + rw + pad &&
          y < r.y + r.h + pad &&
          r.y < y + rh + pad
        );
      });
    const hits = (x: number, y: number): boolean => {
      // Right/bottom may run past the world: the auto board grows to fit.
      if (
        x < WORLD.x ||
        y < WORLD.y ||
        (boardSizeId !== "auto" &&
          (x + w > WORLD.x + WORLD.w || y + h > WORLD.y + WORLD.h)) ||
        overlapsAny(x, y, w, h, PAD)
      ) {
        return true;
      }
      // The link runs between the facing edges' midpoints: keep that clear too.
      const cx = x + w / 2;
      const cy = y + h / 2;
      const acx = a.x + a.w / 2;
      const acy = a.y + a.h / 2;
      let p1: { x: number; y: number };
      let p2: { x: number; y: number };
      if (Math.abs(cx - acx) >= Math.abs(cy - acy)) {
        p1 = { x: cx >= acx ? a.x + a.w : a.x, y: acy };
        p2 = { x: cx >= acx ? x : x + w, y: cy };
      } else {
        p1 = { x: acx, y: cy >= acy ? a.y + a.h : a.y };
        p2 = { x: cx, y: cy >= acy ? y : y + h };
      }
      const lx = Math.min(p1.x, p2.x);
      const ly = Math.min(p1.y, p2.y);
      return overlapsAny(lx, ly, Math.abs(p2.x - p1.x), Math.abs(p2.y - p1.y), 4);
    };
    const candidates: Array<{ x: number; y: number }> = [
      { x: a.x + a.w + GAP, y: a.y },
      { x: a.x, y: a.y + a.h + GAP },
      { x: a.x - GAP - w, y: a.y },
      { x: a.x, y: a.y - GAP - h },
    ];
    // Then further out to the right / below, in card-sized steps.
    for (let i = 1; i <= 8; i++) {
      const dy = i * (h / 2);
      candidates.push({ x: a.x + a.w + GAP, y: a.y + dy });
      candidates.push({ x: a.x + a.w + GAP, y: a.y - dy });
      candidates.push({ x: a.x - GAP - w, y: a.y + dy });
      candidates.push({ x: a.x - GAP - w, y: a.y - dy });
    }
    return candidates.find((c) => !hits(c.x, c.y)) ?? candidates[0]!;
  }

  /** Spawn near the current camera view (not world 0,0). */
  function cascadeOrigin(
    cardW = TERM_W,
    cardH = TERM_H
  ): { x: number; y: number } {
    const center = viewportWorldCenter();
    const n = cards.filter((c) => isPtyCard(c)).length;
    const col = n % 3;
    const row = Math.floor(n / 3) % 3;
    const offsetX = col * 56 + row * 12;
    const offsetY = row * 48 + col * 16;
    let x = center.x - cardW / 2 + offsetX;
    let y = center.y - cardH / 2 + offsetY;
    x = Math.max(WORLD.x, Math.min(WORLD.x + WORLD.w - cardW, x));
    y = Math.max(WORLD.y, Math.min(WORLD.y + WORLD.h - cardH, y));
    return { x, y };
  }

  // ── Cursor tool + multi-select ─────────────────────────────────
  let cursorTool: "hand" | "select" = "hand";
  const selectedIds = new Set<string>();
  const cursorBtn = root.querySelector("#btn-board-cursor") as HTMLButtonElement;
  const cursorPop = root.querySelector("#board-cursor-pop") as HTMLElement;
  const selBar = document.createElement("div");
  selBar.className = "board-sel-bar";
  selBar.hidden = true;
  selBar.innerHTML = `<span class="board-sel-count"></span><button type="button" class="icon ghost" title="${t("board.selectClear")}" aria-label="${t("board.selectClear")}">×</button>`;
  viewport.append(selBar);

  function syncCursorUi(): void {
    cursorBtn.innerHTML = `${cursorTool === "hand" ? icons.hand(14) : icons.pointer(14)}<span class="board-cursor-caret"></span>`;
    viewport.classList.toggle("is-tool-select", cursorTool === "select");
    for (const b of cursorPop.querySelectorAll<HTMLElement>("[data-tool]")) {
      const on = b.dataset.tool === cursorTool;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-checked", on ? "true" : "false");
    }
  }
  function setCursorTool(next: "hand" | "select"): void {
    cursorTool = next;
    setCursorPopOpen(false);
    syncCursorUi();
  }
  function setCursorPopOpen(open: boolean): void {
    cursorPop.hidden = !open;
    cursorBtn.setAttribute("aria-expanded", open ? "true" : "false");
  }
  cursorBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setCursorPopOpen(cursorPop.hidden);
  });
  for (const b of cursorPop.querySelectorAll<HTMLElement>("[data-tool]")) {
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      setCursorTool(b.dataset.tool === "select" ? "select" : "hand");
    });
  }
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!cursorPop.hidden && !(e.target as HTMLElement).closest(".board-cursor-wrap")) {
        setCursorPopOpen(false);
      }
    },
    true
  );
  syncCursorUi();

  function setSelection(next: Set<string>): void {
    selectedIds.clear();
    for (const id of next) if (cards.some((c) => c.id === id)) selectedIds.add(id);
    for (const [id, el] of cardEls) el.classList.toggle("is-selected", selectedIds.has(id));
    selBar.hidden = selectedIds.size === 0;
    (selBar.querySelector(".board-sel-count") as HTMLElement).textContent = t(
      "board.selectedCount",
      { n: String(selectedIds.size) }
    );
  }
  selBar.querySelector("button")!.addEventListener("click", (e) => {
    e.stopPropagation();
    setSelection(new Set());
  });

  /** Drag a box on empty board: every card it touches becomes selected. */
  function startMarquee(e: PointerEvent): void {
    const rect = viewport.getBoundingClientRect();
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    const base = additive ? new Set(selectedIds) : new Set<string>();
    const x0 = e.clientX;
    const y0 = e.clientY;
    let box: HTMLElement | null = null;
    let moved = false;
    const toWorld = (cx: number, cy: number) => ({
      x: (cx - rect.left - camera.x) / camera.zoom,
      y: (cy - rect.top - camera.y) / camera.zoom,
    });
    const onMove = (ev: PointerEvent): void => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      moved = true;
      if (!box) {
        box = document.createElement("div");
        box.className = "board-marquee";
        viewport.append(box);
      }
      const l = Math.min(x0, ev.clientX);
      const tp = Math.min(y0, ev.clientY);
      const w = Math.abs(ev.clientX - x0);
      const h = Math.abs(ev.clientY - y0);
      Object.assign(box.style, {
        left: `${l - rect.left}px`,
        top: `${tp - rect.top}px`,
        width: `${w}px`,
        height: `${h}px`,
      });
      const a = toWorld(l, tp);
      const b = toWorld(l + w, tp + h);
      const next = new Set(base);
      for (const c of cards) {
        const size = cardSize(c);
        if (c.x < b.x && c.x + size.w > a.x && c.y < b.y && c.y + size.h > a.y) next.add(c.id);
      }
      setSelection(next);
    };
    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      box?.remove();
      if (!moved && !additive) setSelection(new Set());
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    e.preventDefault();
  }

  let wheelPanRaf = 0;
  function startPan(e: PointerEvent): void {
    if (viewLocked) return;
    panning = true;
    const startX = e.clientX;
    const startY = e.clientY;
    const originX = camera.x;
    const originY = camera.y;
    viewport.classList.add("is-panning");
    let raf = 0;
    const flush = () => {
      raf = 0;
      if (!panning || viewLocked) return;
      applyCamera();
    };
    const onMove = (ev: PointerEvent) => {
      if (!panning || viewLocked) return;
      camera.x = originX + (ev.clientX - startX);
      camera.y = originY + (ev.clientY - startY);
      // Pointer events can outrun the screen; apply once per frame.
      if (!raf) raf = requestAnimationFrame(flush);
    };
    const onUp = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        flush();
      }
      panning = false;
      viewport.classList.remove("is-panning");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      schedulePersist();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    e.preventDefault();
  }

  // Capture phase so Space / middle-mouse win over card drag
  viewport.addEventListener(
    "pointerdown",
    (e) => {
      const target = e.target as HTMLElement;
      if (target.closest(".board-chrome, .board-sel-bar")) return;
      const cardHit = target.closest(".board-card") as HTMLElement | null;
      const overCard = Boolean(cardHit);
      // Selected cards stay selected only while you work with them.
      if (e.button === 0 && cardHit && !e.shiftKey && selectedIds.size) {
        if (!selectedIds.has(cardHit.dataset.cardId ?? "")) setSelection(new Set());
      }
      if (
        e.button === 0 &&
        !overCard &&
        !spaceHeld &&
        (cursorTool === "select" || e.shiftKey)
      ) {
        if (!(e.shiftKey || e.metaKey || e.ctrlKey)) setFocus(null);
        startMarquee(e);
        e.stopPropagation();
        return;
      }
      if (viewLocked) {
        if (e.button === 0 && !overCard) setFocus(null);
        return;
      }
      const wantPan =
        e.button === 1 || spaceHeld || (e.button === 0 && !overCard);
      if (!wantPan) return;
      if (e.button === 0 && !overCard && !spaceHeld) {
        setFocus(null);
      }
      startPan(e);
      e.stopPropagation();
    },
    true
  );

  // Capture for board pan/zoom. Focused card scrolls vertically only while
  // content can move; otherwise (and for horizontal) the board pans.
  viewport.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        const pdfEl =
          focus?.kind === "pdf" && e.target instanceof Element
            ? e.target.closest(".pdf-body")
            : null;
        if (pdfEl && cardEls.get(focus!.cardId)?.contains(pdfEl)) {
          const d = wheelDeltaY(e);
          const k = Math.abs(d) < 12 ? 0.014 : 0.0032;
          pdfZoomHooks.get(focus!.cardId)?.(Math.exp(-d * k));
          return;
        }
        if (viewLocked) return;
        const dy = wheelDeltaY(e);
        // Trackpad pinch sends tiny deltas; mouse notches are ~100.
        const intensity = Math.abs(dy) < 12 ? 0.014 : 0.0032;
        zoomAt(camera.zoom * Math.exp(-dy * intensity), e.clientX, e.clientY);
        return;
      }
      const target = e.target;
      // 게임 창도 카드처럼 포커스(is-focused)일 때만 내부 스크롤. 아니면 보드 팬.
      const inFocusedGame =
        target instanceof Element && Boolean(target.closest(".pt-win.is-focused"));
      if (target instanceof Element && (focus || inFocusedGame)) {
        const cardEl = focus ? cardEls.get(focus.cardId) : undefined;
        const scrollSurface =
          inFocusedGame || cardEl?.contains(target) ? cardScrollSurface(target) : null;
        if (scrollSurface) {
          const dx = e.deltaX;
          const dy = wheelDeltaY(e);
          // Shift+wheel or sideways-dominant trackpad → pan board left/right.
          if (
            !e.shiftKey &&
            Math.abs(dx) > Math.abs(dy) &&
            scrollSurface.classList.contains("pdf-body") &&
            (dx < 0
              ? scrollSurface.scrollLeft > 0
              : scrollSurface.scrollLeft + scrollSurface.clientWidth <
                scrollSurface.scrollWidth - 1)
          ) {
            return; // zoomed-in PDF wider than the card: scroll it sideways
          }
          if (e.shiftKey || Math.abs(dx) > Math.abs(dy)) {
            e.preventDefault();
            e.stopPropagation();
            if (viewLocked) return;
            camera.x -= e.shiftKey ? dy : dx;
            applyCamera(true);
            return;
          }
          if (canScrollVertically(scrollSurface, dy)) {
            // Drive scroll ourselves for journal panes — capture-phase board
            // wheel + flex-clipped textarea often never gets a native scroll.
            if (
              scrollSurface.classList.contains("journal-editor") ||
              scrollSurface.classList.contains("journal-preview")
            ) {
              e.preventDefault();
              e.stopPropagation();
              scrollSurface.scrollTop += dy;
              return;
            }
            return;
          }
          // xterm may still consume wheel with no DOM overflow: alt buffer and
          // mouse tracking (Claude Code, vim, less). Let it reach xterm instead
          // of stealing the gesture for board pan.
          if (scrollSurface.classList.contains("xterm-viewport")) {
            return;
          }
          // Other surfaces (chat/log) at edge — fall through to board pan.
        }
      }

      e.preventDefault();
      e.stopPropagation();
      if (viewLocked) return;
      camera.x -= e.deltaX;
      camera.y -= wheelDeltaY(e);
      // Trackpads can send several wheel events per frame; apply once.
      if (!wheelPanRaf) {
        wheelPanRaf = requestAnimationFrame(() => {
          wheelPanRaf = 0;
          applyCamera(true);
        });
      }
    },
    { passive: false, capture: true }
  );

  window.addEventListener("keydown", (e) => {
    if (!root.isConnected || root.closest(".hidden")) return;

    // ⌥⌘←↑→↓ on mac / Ctrl+Shift+←↑→↓ on Windows: focus nearest card.
    // Layout shortcuts are registered on the app View menu so they still
    // work while a terminal has focus.
    if (isBoardChordEvent(e)) {
      const dirs = {
        ArrowLeft: "left",
        ArrowRight: "right",
        ArrowUp: "up",
        ArrowDown: "down",
      } as const;
      const dir = dirs[e.key as keyof typeof dirs];
      if (dir) {
        if (focusNeighbor(dir)) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      // Broadcast / arrange / tile are owned by the View menu — do not
      // handle letters here (that would double-fire with the accelerator).
    }

    if (
      broadcastActive &&
      e.key === "Escape" &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !isTypingTarget(e.target)
    ) {
      e.preventDefault();
      handlers.onToggleBroadcast();
      return;
    }

    // ⌥H / ⌥V: hand / select tool. Works even while a terminal or input has
    // focus (⌥ never types a plain letter there). Match by e.code because ⌥
    // changes e.key on macOS and Korean IME changes it too.
    if (
      e.altKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.shiftKey &&
      !e.repeat &&
      (e.code === "KeyH" || e.code === "KeyV")
    ) {
      e.preventDefault();
      e.stopPropagation();
      setCursorTool(e.code === "KeyH" ? "hand" : "select");
      return;
    }

    if (isTypingTarget(e.target)) return;

    if (e.key === "Escape" && selectedIds.size && !e.metaKey && !e.ctrlKey) {
      setSelection(new Set());
      return;
    }
    if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.repeat) {
      const k = e.key.toLowerCase();
      if (k === "h" || k === "v") {
        e.preventDefault();
        setCursorTool(k === "h" ? "hand" : "select");
        return;
      }
    }

    if (e.code === "Space" && !e.repeat) {
      if (viewLocked) return;
      setSpaceHeld(true);
      e.preventDefault();
      return;
    }

    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key === "0") {
      if (!viewLocked) resetZoom();
      e.preventDefault();
      return;
    }
    if (mod && e.key === "1") {
      if (!viewLocked) fitAll();
      e.preventDefault();
      return;
    }
    if (e.key === "=" || e.key === "+") {
      if (!viewLocked) zoomByFactor(ZOOM_BTN_STEP);
      e.preventDefault();
      return;
    }
    if (e.key === "-" || e.key === "_") {
      if (!viewLocked) zoomByFactor(1 / ZOOM_BTN_STEP);
      e.preventDefault();
      return;
    }
    if (e.key === "0" && !mod) {
      if (!viewLocked) resetZoom();
      e.preventDefault();
      return;
    }
    if (e.key === "1" && !mod) {
      if (!viewLocked) fitAll();
      e.preventDefault();
    }
  });

  // 넘기기 drop: a Claude card (not the source) = deliver there; empty board = new card.
  let handoffSourceId: string | null = null;
  let handoffHoverEl: HTMLElement | null = null;
  const isHandoffDrag = (dt: DataTransfer | null) =>
    !!dt && [...dt.types].includes(HANDOFF_DND_TYPE);
  const handoffTargetAt = (
    target: EventTarget | null
  ): { el: HTMLElement | null; cardId: string | null; blocked: boolean } => {
    const cardEl = (target as HTMLElement | null)?.closest?.(
      ".board-card"
    ) as HTMLElement | null;
    if (!cardEl) return { el: null, cardId: null, blocked: false };
    const id = cardEl.dataset.cardId || "";
    const c = cards.find((x) => x.id === id);
    if (!c || c.kind !== "claude" || id === handoffSourceId) {
      return { el: cardEl, cardId: null, blocked: true };
    }
    return { el: cardEl, cardId: id, blocked: false };
  };
  const setHandoffHover = (next: HTMLElement | null) => {
    if (handoffHoverEl === next) return;
    handoffHoverEl?.classList.remove("is-handoff-target");
    handoffHoverEl = next;
    handoffHoverEl?.classList.add("is-handoff-target");
  };
  /** Click on the plane: paper planes fly to every drop target so the drag is discoverable. */
  function playHandoffHint(btn: HTMLElement, sourceId: string): void {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const from = btn.getBoundingClientRect();
    const fx = from.left + from.width / 2;
    const fy = from.top + from.height / 2;
    const view = viewport.getBoundingClientRect();

    btn.classList.remove("is-hinting");
    void btn.offsetWidth;
    btn.classList.add("is-hinting");
    btn.addEventListener("animationend", () => btn.classList.remove("is-hinting"), { once: true });

    const bubble = document.createElement("div");
    bubble.className = "handoff-hint-bubble";
    bubble.textContent = t("board.handoff.hint");
    document.body.append(bubble);
    const bw = bubble.offsetWidth;
    bubble.style.left = `${Math.max(8, Math.min(window.innerWidth - bw - 8, fx - bw / 2))}px`;
    bubble.style.top = `${Math.max(8, from.top - bubble.offsetHeight - 8)}px`;
    setTimeout(() => bubble.classList.add("is-leaving"), 1800);
    setTimeout(() => bubble.remove(), 2100);

    const targets: Array<{ el: HTMLElement | null; x: number; y: number }> = [];
    for (const c of cards) {
      if (c.kind !== "claude" || c.id === sourceId) continue;
      const cardEl = root.querySelector(
        `.board-card[data-card-id="${CSS.escape(c.id)}"]`
      ) as HTMLElement | null;
      if (!cardEl) continue;
      const r = cardEl.getBoundingClientRect();
      if (r.right < view.left || r.left > view.right || r.bottom < view.top || r.top > view.bottom) continue;
      targets.push({
        el: cardEl,
        x: Math.min(Math.max(r.left + r.width / 2, view.left + 20), view.right - 20),
        y: Math.min(Math.max(r.top + 18, view.top + 20), view.bottom - 20),
      });
    }
    // Nothing to land on: drift off toward open board space (a new card).
    if (!targets.length) targets.push({ el: null, x: fx + 90, y: fy - 90 });

    targets.slice(0, 6).forEach((tg, i) => {
      const pulse = () => {
        if (!tg.el) return;
        tg.el.classList.remove("is-handoff-hint");
        void tg.el.offsetWidth;
        tg.el.classList.add("is-handoff-hint");
        setTimeout(() => tg.el?.classList.remove("is-handoff-hint"), 1000);
      };
      if (reduce) {
        pulse();
        return;
      }
      const dx = tg.x - fx;
      const dy = tg.y - fy;
      // Lucide's send icon points up-right (−45°).
      const rot = (Math.atan2(dy, dx) * 180) / Math.PI + 45;
      const plane = document.createElement("div");
      plane.className = "handoff-fly";
      plane.innerHTML = icons.paperPlane(16);
      plane.style.left = `${fx - 10}px`;
      plane.style.top = `${fy - 10}px`;
      document.body.append(plane);
      const lift = Math.min(80, Math.hypot(dx, dy) * 0.25);
      const anim = plane.animate(
        [
          { transform: `translate(0px, 0px) rotate(${rot}deg) scale(0.6)`, opacity: 0 },
          { transform: `translate(${dx * 0.1}px, ${dy * 0.1 - lift * 0.3}px) rotate(${rot}deg) scale(1)`, opacity: 1, offset: 0.12 },
          { transform: `translate(${dx * 0.5}px, ${dy * 0.5 - lift}px) rotate(${rot}deg) scale(1.1)`, opacity: 1, offset: 0.5 },
          { transform: `translate(${dx}px, ${dy}px) rotate(${rot}deg) scale(0.9)`, opacity: 1, offset: 0.88 },
          { transform: `translate(${dx}px, ${dy}px) rotate(${rot}deg) scale(0.4)`, opacity: 0 },
        ],
        { duration: 820, delay: i * 90, easing: "cubic-bezier(0.45, 0, 0.25, 1)", fill: "both" }
      );
      anim.onfinish = () => {
        plane.remove();
        pulse();
      };
      anim.oncancel = () => plane.remove();
    });
  }

  function endHandoffDrag(): void {
    handoffSourceId = null;
    setHandoffHover(null);
    root.classList.remove("is-handoff-dragging");
    root
      .querySelectorAll(".is-handoff-source")
      .forEach((n) => n.classList.remove("is-handoff-source"));
  }
  viewport.addEventListener("dragover", (e) => {
    if (!isHandoffDrag(e.dataTransfer)) return;
    const hit = handoffTargetAt(e.target);
    if (hit.blocked) {
      setHandoffHover(null);
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
      return;
    }
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    setHandoffHover(hit.cardId ? hit.el : null);
  });
  viewport.addEventListener("dragleave", (e) => {
    if (!isHandoffDrag(e.dataTransfer)) return;
    if (!viewport.contains(e.relatedTarget as Node | null)) setHandoffHover(null);
  });
  viewport.addEventListener("drop", (e) => {
    if (!isHandoffDrag(e.dataTransfer)) return;
    e.preventDefault();
    const sourceId =
      e.dataTransfer?.getData(HANDOFF_DND_TYPE) || handoffSourceId;
    const hit = handoffTargetAt(e.target);
    endHandoffDrag();
    if (!sourceId || hit.blocked) return;
    if (hit.cardId) {
      handlers.onClaudeHandoff?.(sourceId, { cardId: hit.cardId });
      return;
    }
    const rect = viewport.getBoundingClientRect();
    handlers.onClaudeHandoff?.(sourceId, {
      x: (e.clientX - rect.left - camera.x) / camera.zoom,
      y: (e.clientY - rect.top - camera.y) / camera.zoom,
    });
  });

  // PDF files from Finder dropped on empty board space → PDF cards.
  const isPdfFileDrag = (dt: DataTransfer | null): boolean =>
    !!dt &&
    [...dt.types].includes("Files") &&
    [...dt.items].some(
      (it) => it.kind === "file" && (it.type === "application/pdf" || it.type === "")
    );
  const overCard = (target: EventTarget | null): boolean =>
    target instanceof Element && Boolean(target.closest(".board-card"));
  viewport.addEventListener("dragover", (e) => {
    if (isHandoffDrag(e.dataTransfer) || !isPdfFileDrag(e.dataTransfer)) return;
    if (overCard(e.target)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  });
  viewport.addEventListener("drop", (e) => {
    if (isHandoffDrag(e.dataTransfer) || overCard(e.target)) return;
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
    // Never let a file dropped on the board navigate the window.
    e.preventDefault();
    const files = [...e.dataTransfer.files].filter((f) => /\.pdf$/i.test(f.name));
    if (!files.length) return;
    const rect = viewport.getBoundingClientRect();
    handlers.onDropPdfFiles?.(files, {
      x: (e.clientX - rect.left - camera.x) / camera.zoom,
      y: (e.clientY - rect.top - camera.y) / camera.zoom,
    });
  });

  window.addEventListener("keyup", (e) => {
    if (e.code !== "Space") return;
    setSpaceHeld(false);
  });

  // Minimap: click / drag to move camera; drag view rect feels like Figma
  let mapDragging = false;
  minimapBody.addEventListener("pointerdown", (e) => {
    if (mapCollapsed || viewLocked) return;
    mapDragging = true;
    minimap.classList.add("is-dragging");
    const world = clientToWorldOnMap(e.clientX, e.clientY);
    centerCameraOnWorld(world.x, world.y);
    const onMove = (ev: PointerEvent) => {
      if (!mapDragging || viewLocked) return;
      const next = clientToWorldOnMap(ev.clientX, ev.clientY);
      centerCameraOnWorld(next.x, next.y);
    };
    const onUp = () => {
      mapDragging = false;
      minimap.classList.remove("is-dragging");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    e.preventDefault();
    e.stopPropagation();
  });

  minimapBody.addEventListener("dblclick", (e) => {
    if (!viewLocked) fitAll();
    e.preventDefault();
  });

  root.querySelector("#btn-board-arrange")!.addEventListener("click", () => {
    arrangeCards();
  });
  const addBtn = root.querySelector("#btn-board-add") as HTMLButtonElement;
  const addPop = root.querySelector("#board-add-pop") as HTMLFormElement;
  const addInput = root.querySelector("#board-add-input") as HTMLInputElement;
  const setAddOpen = (open: boolean): void => {
    addPop.hidden = !open;
    addBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      addInput.value = "";
      requestAnimationFrame(() => addInput.focus());
    }
  };
  addBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setAddOpen(addPop.hidden);
  });
  addPop.addEventListener("submit", (e) => {
    e.preventDefault();
    const next = resolveWebAddress(addInput.value);
    if (!next) return;
    setAddOpen(false);
    openWebCard(next);
  });
  addInput.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      setAddOpen(false);
      addBtn.focus();
    }
  });
  addInput.addEventListener("keyup", (e) => e.stopPropagation());
  document.addEventListener("pointerdown", (e) => {
    if (addPop.hidden) return;
    const target = e.target as Node | null;
    if (target && (addPop.contains(target) || addBtn.contains(target))) return;
    setAddOpen(false);
  });
  root.querySelector("#btn-board-tile-fit")!.addEventListener("click", () => {
    fitOpenTerminals();
  });
  lockBtn.addEventListener("click", () => {
    setViewLocked(!viewLocked);
  });
  broadcastBtn.addEventListener("click", () => {
    handlers.onToggleBroadcast();
  });
  root.querySelector("#btn-board-zoom-in")!.addEventListener("click", () => {
    zoomByFactor(ZOOM_BTN_STEP);
  });
  root.querySelector("#btn-board-zoom-out")!.addEventListener("click", () => {
    zoomByFactor(1 / ZOOM_BTN_STEP);
  });
  zoomLabel.addEventListener("click", () => {
    resetZoom();
  });
  mapToggleBtn.addEventListener("click", () => {
    mapCollapsed = !mapCollapsed;
    minimap.classList.toggle("is-collapsed", mapCollapsed);
    mapToggleBtn.innerHTML = mapCollapsed
      ? icons.chevronUp(12)
      : icons.chevronDown(12);
    if (!mapCollapsed) {
      minimapDirty = true;
      updateMinimap();
    }
  });

  const resizeObserver = new ResizeObserver((entries) => {
    minimapDirty = true;
    let viewportChanged = false;
    for (const entry of entries) {
      if (entry.target === viewport) viewportChanged = true;
    }
    if (viewportChanged && tileLayoutMode) {
      scheduleTileRelayout();
    } else {
      applyCamera();
    }
  });
  resizeObserver.observe(viewport);
  resizeObserver.observe(minimapBody);

  const api: BoardPane = {
    root,
    surface,
    getCards: () => cards,
    isUnseenDone: (cardId) => !!cardEls.get(cardId)?.classList.contains("is-unseen-done"),
    getFocus: () => focus,
    setFocus,
    upsertTerminal({
      tabId,
      title,
      activate = true,
      cardId,
      cwd,
      sshSessionId,
      x,
      y,
      w,
      h,
      minimized,
      z,
    }) {
      let card = cards.find(
        (c): c is TerminalCard =>
          c.kind === "terminal" &&
          (c.tabId === tabId || (Boolean(cardId) && c.id === cardId))
      );
      if (!card) {
        const origin = cascadeOrigin(TERM_W, TERM_H);
        card = {
          id: cardId || uid("term"),
          kind: "terminal",
          tabId,
          title,
          minimized: Boolean(minimized),
          x: x ?? origin.x,
          y: y ?? origin.y,
          w: w ?? TERM_W,
          h: h ?? TERM_H,
          z: z ?? nextZ(),
          cwd,
          sshSessionId,
        };
        clampCardInWorld(card);
        cards = [...cards, card];
        mountCard(card);
      } else {
        card.tabId = tabId;
        card.title = title;
        if (cwd !== undefined) card.cwd = cwd || undefined;
        if (sshSessionId !== undefined) {
          card.sshSessionId = sshSessionId || undefined;
        }
        if (typeof x === "number") card.x = x;
        if (typeof y === "number") card.y = y;
        if (typeof w === "number") card.w = w;
        if (typeof h === "number") card.h = h;
        if (typeof minimized === "boolean") card.minimized = minimized;
        if (typeof z === "number") card.z = z;
        const el = cardEls.get(card.id);
        if (el) {
          el.dataset.tabId = tabId;
          const titleEl = el.querySelector(".board-card-title");
          if (titleEl) titleEl.textContent = title;
          layoutCard(card);
        }
        markMinimapDirty();
      }
      if (activate) {
        // Keep other terminals open — exclusive minimize buried chips under the
        // new card and made the previous session impossible to restore.
        card.minimized = false;
        card.z = nextZ();
        layoutCard(card);
        setFocus({ kind: "terminal", cardId: card.id, tabId });
      }
      syncEmpty();
      markMinimapDirty();
      schedulePersist();
      return card;
    },
    updateTerminalMeta(tabId, patch) {
      const card = cards.find(
        (c): c is TerminalCard => c.kind === "terminal" && c.tabId === tabId
      );
      if (!card) return;
      if (patch.cwd !== undefined) card.cwd = patch.cwd || undefined;
      if (patch.sshSessionId !== undefined) {
        card.sshSessionId = patch.sshSessionId || undefined;
      }
      if (patch.title !== undefined) {
        card.title = patch.title;
        const el = cardEls.get(card.id);
        const titleEl = el?.querySelector(".board-card-title");
        if (titleEl) titleEl.textContent = patch.title;
      }
      schedulePersist();
    },
    addClaude({
      tabId,
      title,
      cwd,
      sessionId,
      cardId,
      agentStatus,
      activate = true,
      x,
      y,
      w,
      h,
      minimized,
      z,
      meta,
    }) {
      let card = cards.find(
        (c): c is ClaudeCard =>
          c.kind === "claude" &&
          (c.id === cardId || (Boolean(tabId) && c.tabId === tabId))
      );
      if (!card) {
        const origin = cascadeOrigin(TERM_W, TERM_H);
        card = {
          ...(meta ?? {}),
          id: cardId || uid("claude"),
          kind: "claude",
          tabId,
          title,
          cwd,
          sessionId,
          agentStatus: agentStatus || "idle",
          permissionMode: "auto",
          minimized: Boolean(minimized),
          x: x ?? origin.x,
          y: y ?? origin.y,
          w: w ?? TERM_W,
          h: h ?? TERM_H,
          z: z ?? nextZ(),
        };
        if (meta?.childCardIds?.length) {
          card.childCardIds = [...new Set(meta.childCardIds)];
        }
        clampCardInWorld(card);
        cards = [...cards, card];
        if (card.parentCardId) registerChildCardId(card.parentCardId, card.id);
        mountCard(card);
        if (card.parentCardId || card.childCardIds?.length) {
          syncAllSubagentStrips();
          updateLinks();
        }
      } else {
        card.tabId = tabId;
        card.title = title;
        card.cwd = cwd;
        card.sessionId = sessionId;
        if (agentStatus) card.agentStatus = agentStatus;
        if (meta) Object.assign(card, meta);
        if (meta?.parentCardId) registerChildCardId(meta.parentCardId, card.id);
        const el = cardEls.get(card.id);
        if (el) {
          el.dataset.tabId = tabId;
          const titleEl = el.querySelector(".board-card-title");
          if (titleEl) titleEl.textContent = title;
          if (titleEl) (titleEl as HTMLElement).title = cwd;
          syncClaudeStatusBadge(card);
          syncClaudeChromeUi(card);
          syncClaudeSubagentStrip(card);
        }
        markMinimapDirty();
      }
      if (activate) {
        card.minimized = false;
        card.z = nextZ();
        layoutCard(card);
        setFocus({ kind: "claude", cardId: card.id, tabId });
      }
      syncEmpty();
      markMinimapDirty();
      schedulePersist();
      return card;
    },
    updateClaude(cardId, patch) {
      const card = cards.find(
        (c): c is ClaudeCard => c.kind === "claude" && c.id === cardId
      );
      if (!card) return;
      const prevParent = card.parentCardId;
      Object.assign(card, patch);
      if (patch.parentCardId !== undefined && patch.parentCardId !== prevParent) {
        if (prevParent) unregisterChildCardId(prevParent, card.id);
        if (patch.parentCardId) registerChildCardId(patch.parentCardId, card.id);
        syncAllSubagentStrips();
        updateLinks();
      }
      const el = cardEls.get(card.id);
      if (el) {
        if (patch.tabId) el.dataset.tabId = patch.tabId;
        if (patch.title) {
          const titleEl = el.querySelector(".board-card-title");
          if (titleEl) titleEl.textContent = patch.title;
        }
        if (patch.cwd) {
          const titleEl = el.querySelector<HTMLElement>(".board-card-title");
          if (titleEl) titleEl.title = patch.cwd;
        }
        if (patch.agentStatus) syncClaudeStatusBadge(card);
        if (
          "verify" in patch ||
          "agentModel" in patch ||
          "subagentRoleLabel" in patch ||
          "subagentRole" in patch ||
          "subagentReturnedAt" in patch ||
          "subagentWorktree" in patch ||
          "parentCardId" in patch
        ) {
          syncClaudeChromeUi(card);
        }
      }
      if (
        "subagentReturnedAt" in patch ||
        "subagentTask" in patch ||
        "parentCardId" in patch
      ) {
        syncAllSubagentStrips();
      }
      markMinimapDirty();
      schedulePersist();
    },
    setGeminiSlow(cardId, slow) {
      cardEls.get(cardId)?.querySelector("[data-gemini-slow]")?.classList.toggle("is-hidden", !slow);
    },
    setClaudeVerify(cardId, verify) {
      const card = cards.find(
        (c): c is ClaudeCard => c.kind === "claude" && c.id === cardId
      );
      if (!card) return;
      if (verify) card.verify = verify;
      else delete card.verify;
      syncClaudeVerifyUi(card);
      schedulePersist();
    },
    setClaudeGit(cardId, marks) {
      const box = cardEls.get(cardId)?.querySelector<HTMLElement>("[data-claude-git]");
      if (!box) return;
      const key = JSON.stringify(marks ?? []);
      if (box.dataset.key === key) return;
      box.dataset.key = key;
      box.replaceChildren(
        ...(marks ?? []).map((m) => {
          const span = document.createElement("span");
          span.className = `board-card-git-mark tone-${m.tone}`;
          span.textContent = m.text;
          span.title = m.title;
          if (m.text !== m.title) span.setAttribute("aria-label", m.title);
          return span;
        })
      );
    },
    highlightCards(cardIds) {
      const on = new Set(cardIds);
      for (const [id, el] of cardEls) el.classList.toggle("is-git-hover", on.has(id));
    },
    setClaudeAgentStatus(cardId, status) {
      const card = cards.find(
        (c): c is ClaudeCard => c.kind === "claude" && c.id === cardId
      );
      if (!card) return;
      const prev = card.agentStatus;
      card.agentStatus = status;
      syncClaudeStatusBadge(card);
      syncAllSubagentStrips();
      cardEls.get(card.id)?.classList.toggle("is-working", status === "running");
      // Needs the user (finished / failed / asking) while they were elsewhere
      // → glow until the card is focused. A focused card counts as unseen too
      // when the app window itself is in the background.
      const el = cardEls.get(card.id);
      if (el && status !== prev) {
        const attention =
          status === "done" || status === "error" || status === "waiting";
        const seen = focus?.cardId === card.id && document.hasFocus();
        setUnseen(el, attention && !seen ? status : undefined);
      }
      schedulePersist();
    },
    setClaudeNextSteps(cardId, picks) {
      if (picks.length) nextPicks.set(cardId, picks);
      else nextPicks.delete(cardId);
      syncClaudeNextUi(cardId);
    },
    setClaudeNextRun(cardId, run) {
      if (run) nextRun.set(cardId, run);
      else nextRun.delete(cardId);
      syncClaudeNextUi(cardId);
    },
    setClaudeUsage(cardId, usage) {
      const card = cards.find(
        (c): c is ClaudeCard => c.kind === "claude" && c.id === cardId
      );
      if (!card) return;
      // Fields a tick doesn't carry keep their last value.
      const defined = Object.fromEntries(
        Object.entries(usage).filter(([, v]) => v !== undefined)
      ) as Partial<ClaudeUsageSnapshot>;
      card.usage = {
        ...card.usage,
        ...defined,
        updatedAt: usage.updatedAt,
      };
      if (usage.effortLevel) {
        card.effortLevel = usage.effortLevel as ClaudeEffortLevel;
      }
      syncClaudeUsageUi(card);
      syncClaudeChromeUi(card);
      syncAllSubagentStrips();
      if (usage.fiveHour || usage.sevenDay) schedulePersist();
    },
    setClaudePermissionMode(cardId, mode) {
      const card = cards.find(
        (c): c is ClaudeCard => c.kind === "claude" && c.id === cardId
      );
      if (!card) return;
      card.permissionMode = mode;
      syncClaudeChromeUi(card);
    },
    setClaudeEffortLevel(cardId, effort) {
      const card = cards.find(
        (c): c is ClaudeCard => c.kind === "claude" && c.id === cardId
      );
      if (!card) return;
      card.effortLevel = effort;
      if (card.usage) {
        card.usage = { ...card.usage, effortLevel: effort };
      }
      syncClaudeChromeUi(card);
    },
    getTerminalHost(tabId) {
      const card = cards.find(
        (c): c is PtyBoardCard => isPtyCard(c) && c.tabId === tabId
      );
      if (!card) return null;
      const el = cardEls.get(card.id);
      return (
        (el?.querySelector("[data-term-host]") as HTMLElement | null) ?? null
      );
    },
    getClaudeHost(cardId) {
      const card = cards.find(
        (c): c is ClaudeCard => c.kind === "claude" && c.id === cardId
      );
      if (!card) return null;
      const el = cardEls.get(card.id);
      return (
        (el?.querySelector("[data-term-host]") as HTMLElement | null) ?? null
      );
    },
    minimizeOtherTerminals(exceptTabId) {
      for (const c of cards) {
        if (isPtyCard(c) && c.tabId !== exceptTabId) {
          if (!c.minimized) {
            snow.dump(c.id);
            leaves.dump(c.id);
            sakura.dump(c.id);
            rain.dump(c.id);
            fireflies.dump(c.id);
          }
          c.minimized = true;
          layoutCard(c);
        }
      }
      markMinimapDirty();
      schedulePersist();
    },
    expandTerminal(tabId) {
      const card = cards.find(
        (c): c is PtyBoardCard => isPtyCard(c) && c.tabId === tabId
      );
      if (!card) return;
      card.minimized = false;
      bringToFront(card.id);
      layoutCard(card);
      setFocus({
        kind: card.kind,
        cardId: card.id,
        tabId,
      });
      markMinimapDirty();
      schedulePersist();
    },
    removeTab(tabId) {
      const removeIds = cards
        .filter(
          (c) =>
            (c.kind === "terminal" || c.kind === "claude") &&
            c.tabId === tabId
        )
        .map((c) => c.id);
      for (const id of removeIds) {
        snow.dump(id);
        leaves.dump(id);
        sakura.dump(id);
        rain.dump(id);
        fireflies.dump(id);
      }
      cards = cards.filter(
        (c) =>
          !(
            (c.kind === "terminal" || c.kind === "claude") &&
            c.tabId === tabId
          )
      );
      for (const id of removeIds) removeCardEl(id);
      pruneSubagentLinksAfterRemoval(removeIds);
      // Closing the focused terminal clears selection — do not auto-pick
      // another card (that would keep the Files "This computer" pane open).
      if (focus && focus.tabId === tabId) {
        setFocus(null);
      }
      syncEmpty();
      markMinimapDirty();
      schedulePersist();
    },
    addFlow({ flowId, title, steps }) {
      const origin = cascadeOrigin(FLOW_W, FLOW_H);
      const card: FlowCard = {
        id: uid("flow"),
        kind: "flow",
        flowId,
        title: title || t("flow.untitled"),
        runStatus: "idle",
        steps: steps || [],
        x: origin.x,
        y: origin.y,
        w: FLOW_W,
        h: FLOW_H,
        z: nextZ(),
      };
      clampCardInWorld(card);
      cards = [...cards, card];
      mountCard(card);
      syncFlowCardUi(card);
      setFocus({ kind: "flow", cardId: card.id });
      syncEmpty();
      schedulePersist();
      return card;
    },
    addArtifact(input) {
      const pathKey = normalizeArtifactPath(input.path);
      const existing = cards.find(
        (c): c is ArtifactCard =>
          c.kind === "artifact" && normalizeArtifactPath(c.path) === pathKey
      );
      if (existing) {
        if (existing.minimized) {
          existing.minimized = false;
          layoutCard(existing);
        }
        if (input.sourceCardId && !existing.sourceCardId) {
          existing.sourceCardId = input.sourceCardId;
        }
        if (input.sourceTabId && !existing.sourceTabId) {
          existing.sourceTabId = input.sourceTabId;
        }
        bringToFront(existing.id);
        if (input.activate !== false) {
          setFocus({
            kind: "artifact",
            cardId: existing.id,
            tabId: existing.sourceTabId,
          });
          ensureCardVisible(existing);
        }
        updateLinks();
        schedulePersist();
        return existing;
      }

      const source = input.sourceCardId
        ? cards.find((c) => c.id === input.sourceCardId)
        : undefined;
      const origin = cascadeOrigin(ARTIFACT_W, ARTIFACT_H);
      let x = input.x ?? origin.x;
      let y = input.y ?? origin.y;
      if (source && input.x === undefined && input.y === undefined) {
        x = source.x + source.w + 48;
        y = source.y;
      }
      const card: ArtifactCard = {
        id: uid("artifact"),
        kind: "artifact",
        path: input.path,
        title: input.title || basenamePath(input.path),
        sourceCardId: input.sourceCardId,
        sourceTabId: input.sourceTabId,
        x,
        y,
        w: input.w ?? ARTIFACT_W,
        h: input.h ?? ARTIFACT_H,
        z: nextZ(),
      };
      clampCardInWorld(card);
      cards = [...cards, card];
      mountCard(card);
      playSpawn(card);
      if (input.activate !== false) {
        setFocus({
          kind: "artifact",
          cardId: card.id,
          tabId: card.sourceTabId,
        });
        ensureCardVisible(card);
      }
      syncEmpty();
      updateLinks();
      schedulePersist();
      return card;
    },
    setArtifactContent(cardId, content, opts) {
      const card = cards.find(
        (c): c is ArtifactCard => c.kind === "artifact" && c.id === cardId
      );
      if (!card) return;
      const el = cardEls.get(card.id);
      if (!el) return;
      paintArtifactBody(el, card, content, opts?.error);
    },
    findArtifactByPath(path) {
      const key = normalizeArtifactPath(path);
      return cards.find(
        (c): c is ArtifactCard =>
          c.kind === "artifact" && normalizeArtifactPath(c.path) === key
      );
    },
    addPdf(input) {
      return openPdfCard(input);
    },
    linkPdf(pdfCardId, claudeCardId) {
      const pdf = cards.find((c): c is PdfCard => c.kind === "pdf" && c.id === pdfCardId);
      if (!pdf || pdf.sourceCardId === claudeCardId) return;
      pdf.sourceCardId = claudeCardId;
      updateLinks();
      schedulePersist();
    },
    linkClaude(childCardId, sourceCardId, opts) {
      const child = cards.find((c): c is ClaudeCard => c.kind === "claude" && c.id === childCardId);
      if (!child || childCardId === sourceCardId) return;
      child.sourceCardId = sourceCardId;
      layoutCard(child);
      if (opts?.spawn) playSpawn(child);
      updateLinks();
      schedulePersist();
    },
    linkSubagent(childCardId, parentCardId, opts) {
      const child = cards.find(
        (c): c is ClaudeCard => c.kind === "claude" && c.id === childCardId
      );
      const parent = cards.find(
        (c): c is ClaudeCard => c.kind === "claude" && c.id === parentCardId
      );
      if (!child || !parent || child.id === parent.id) return;
      child.sourceCardId = parentCardId;
      child.parentCardId = parentCardId;
      registerChildCardId(parentCardId, childCardId);
      layoutCard(child);
      if (opts?.spawn) playSpawn(child);
      updateLinks();
      syncAllSubagentStrips();
      schedulePersist();
    },
    freeSpotBeside(cardId, w = TERM_W, h = TERM_H) {
      const anchor = cards.find((c) => c.id === cardId);
      return anchor ? freeSpotBeside(anchor, w, h) : null;
    },
    linkedClaudeForPdf(pdfCardId) {
      const pdf = cards.find((c): c is PdfCard => c.kind === "pdf" && c.id === pdfCardId);
      if (!pdf?.sourceCardId) return undefined;
      const claude = cards.find((c) => c.id === pdf.sourceCardId);
      return claude?.kind === "claude" ? claude : undefined;
    },
    async pdfAi(op, claudeCardId, rawArgs) {
      const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
      const pdfs = cards.filter((c): c is PdfCard => c.kind === "pdf");
      const describe = (c: PdfCard): string => `- ${c.id} "${c.title}" ${c.path}`;
      if (!pdfs.length) return { error: "No PDF cards on the Drift board." };
      // Which PDF: explicit id/title, else the one linked to this session, else the only one.
      let pdf: PdfCard | undefined;
      const q = typeof args.pdf === "string" ? args.pdf.trim().toLowerCase() : "";
      if (q) {
        pdf =
          pdfs.find((c) => c.id.toLowerCase() === q) ||
          pdfs.find((c) => c.title.toLowerCase().includes(q)) ||
          pdfs.find((c) => c.path.toLowerCase().includes(q));
        if (!pdf) {
          return { error: `PDF card not found: ${args.pdf}\n${pdfs.map(describe).join("\n")}` };
        }
      } else {
        const linked = pdfs.filter((c) => c.sourceCardId === claudeCardId);
        if (linked.length) pdf = [...linked].sort((a, b) => b.z - a.z)[0];
        else if (pdfs.length === 1) pdf = pdfs[0];
        else {
          return {
            error: `Several PDF cards are open; pass "pdf" (id or title).\n${pdfs.map(describe).join("\n")}`,
          };
        }
      }
      const target = pdf!;
      const live = pdfViewers.get(target.id);
      const hooks = pdfCardHooks.get(target.id);
      if (!live || !hooks) return { error: `PDF card "${target.title}" is still loading. Try again in a moment.` };
      const total = live.viewer.getTotal();
      const notes = target.notes ?? [];
      const fmtNote = (n: PdfCardNote): string =>
        `- ${n.id} page ${n.page} [${n.source === "diff" ? "diff" : n.source === "sent" ? "sent by the user to you" : n.source === "user" ? "user memo" : "note"}]: ${n.note}${n.box ? ` (box ${n.box.x.toFixed(3)},${n.box.y.toFixed(3)},${n.box.w.toFixed(3)},${n.box.h.toFixed(3)})` : ""}`;
      const clampPage = (v: unknown): number | null => {
        const n = Math.round(Number(v));
        return Number.isFinite(n) && n >= 1 && n <= total ? n : null;
      };

      if (op === "view") {
        const asked = args.page != null ? clampPage(args.page) : null;
        if (args.page != null && asked == null) return { error: `page must be 1–${total}` };
        const page = asked ?? live.viewer.getPage();
        const lines = [
          `PDF card ${target.id} "${target.title}"`,
          `path: ${target.path}`,
          `The user is viewing page ${live.viewer.getPage()} of ${total}.${asked ? ` Showing page ${page}.` : ""}`,
        ];
        let image: string | undefined;
        const sel = live.selection ?? live.shared;
        if (!asked || sel?.page === page) {
          if (sel?.image) {
            lines.push(`The user selected an area on page ${sel.page}; the attached image is that area.`);
            image = sel.image;
          } else if (sel?.text) {
            lines.push(`Selected text (page ${sel.page}): "${sel.text.slice(0, 2000)}"`);
          } else {
            lines.push("Nothing is selected.");
          }
        }
        const pageNotes = notes.filter((n) => n.page === page);
        if (pageNotes.length) lines.push("", `Marks on page ${page}:`, ...pageNotes.map(fmtNote));
        const strokes = target.ink ?? [];
        if (strokes.length) {
          const per = new Map<number, number>();
          for (const st of strokes) per.set(st.page, (per.get(st.page) ?? 0) + 1);
          lines.push(
            `The user drew on the pages (pen / highlighter strokes): ${[...per].map(([p, c]) => `p.${p}×${c}`).join(", ")}. The page image shows those drawings in red / yellow.`
          );
        }
        if (notes.length > pageNotes.length) {
          const counts = new Map<number, number>();
          for (const n of notes) counts.set(n.page, (counts.get(n.page) ?? 0) + 1);
          lines.push(`Pages with marks: ${[...counts].map(([p, c]) => `${p}(${c})`).join(", ")}`);
        }
        const imagePage = await live.viewer.isImagePage(page);
        const text = await live.viewer.pageText(page, 3000);
        if (imagePage) {
          lines.push("", `Page ${page} is an image (no text layer).${text ? " OCR text:" : ""}`);
          if (text) lines.push(text);
          if (!image) {
            image = await live.viewer.pageImage(page);
            lines.push("The attached image is the whole page.");
          }
        } else if (text) {
          lines.push("", `--- Text of page ${page} ---`, text);
        }
        const m = image?.match(/^data:(image\/[a-z]+);base64,(.+)$/);
        return {
          text: lines.join("\n"),
          ...(m ? { image: { mimeType: m[1]!, data: m[2]! } } : {}),
        };
      }

      if (op === "annotate") {
        const items = Array.isArray(args.notes) ? args.notes : [];
        if (!items.length) return { error: "notes must be a non-empty array of {page, note, box?, id?}" };
        let next: PdfCardNote[] = args.replace === true
          ? notes.filter((n) => n.source !== "claude")
          : [...notes];
        const done: string[] = [];
        let seq = next.reduce((m, n) => Math.max(m, Number(n.id.replace(/\D/g, "")) || 0), 0);
        for (const raw of items) {
          const it = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
          const text = typeof it.note === "string" ? it.note.trim() : "";
          if (!text) continue;
          const b = it.box as Record<string, unknown> | undefined;
          const box =
            b && [b.x, b.y, b.w, b.h].every((v) => typeof v === "number")
              ? {
                  x: Math.min(1, Math.max(0, b.x as number)),
                  y: Math.min(1, Math.max(0, b.y as number)),
                  w: Math.min(1, Math.max(0.005, b.w as number)),
                  h: Math.min(1, Math.max(0.005, b.h as number)),
                }
              : undefined;
          const existing = typeof it.id === "string" ? next.find((n) => n.id === it.id) : undefined;
          if (existing) {
            existing.note = text;
            if (box) existing.box = box;
            done.push(existing.id);
            continue;
          }
          const page = clampPage(it.page);
          if (page == null) return { error: `page must be 1–${total} (got ${String(it.page)})` };
          const id = `n${++seq}`;
          next.push({ id, page, note: text, box, source: "claude" });
          done.push(id);
        }
        hooks.setNotes(next);
        return { text: `Marked ${done.length} notes on "${target.title}": ${done.join(", ")}. The user sees them in the page list and on the pages.` };
      }

      if (op === "locate") {
        const page = clampPage(args.page);
        if (page == null) return { error: `page must be 1–${total}` };
        const quote = typeof args.quote === "string" ? args.quote.trim() : "";
        const b = args.box as Record<string, unknown> | undefined;
        const box =
          b && [b.x, b.y, b.w, b.h].every((v) => typeof v === "number")
            ? {
                x: Math.min(1, Math.max(0, b.x as number)),
                y: Math.min(1, Math.max(0, b.y as number)),
                w: Math.min(1, Math.max(0.005, b.w as number)),
                h: Math.min(1, Math.max(0.005, b.h as number)),
              }
            : undefined;
        if (!quote && !box) return { error: "pass quote (exact words from the passage) or box" };
        const label = typeof args.label === "string" ? args.label.trim().slice(0, 60) : "";
        const r = await live.viewer.locate(page, { quote, box, label: label || t("board.pdf.locateHere") });
        if (!r.found || !r.box) {
          return {
            error: `Could not find that text on page ${page}. Read the page with pdf_view (page ${page}), copy the passage exactly, or pass box.`,
          };
        }
        const from = Math.round((r.box.y + r.box.h / 2) * 100);
        return { text: `Marked it on page ${page} of "${target.title}", about ${from}% from the top. The user sees an animated marker there.` };
      }

      if (op === "refs") {
        const items = Array.isArray(args.items) ? args.items : [];
        if (!items.length) return { error: "items must be a non-empty array of {label, page, quote?, box?, detail?, group?, id?}" };
        const next: PdfCardRef[] = args.replace === true ? [] : [...(target.refs ?? [])];
        let seq = next.reduce((m, r) => Math.max(m, Number(r.id.replace(/\D/g, "")) || 0), 0);
        const fresh: PdfCardRef[] = [];
        for (const raw of items) {
          const it = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
          const label = typeof it.label === "string" ? it.label.trim().slice(0, 80) : "";
          if (!label) return { error: "every item needs a label (short title for the list)" };
          const page = clampPage(it.page);
          if (page == null) return { error: `page must be 1–${total} (got ${String(it.page)}, item "${label}")` };
          const b = it.box as Record<string, unknown> | undefined;
          const box =
            b && [b.x, b.y, b.w, b.h].every((v) => typeof v === "number")
              ? {
                  x: Math.min(1, Math.max(0, b.x as number)),
                  y: Math.min(1, Math.max(0, b.y as number)),
                  w: Math.min(1, Math.max(0.005, b.w as number)),
                  h: Math.min(1, Math.max(0.005, b.h as number)),
                }
              : undefined;
          const quote = typeof it.quote === "string" ? it.quote.trim().slice(0, 600) : "";
          const detail = typeof it.detail === "string" ? it.detail.trim().slice(0, 2000) : "";
          const group = typeof it.group === "string" ? it.group.trim().slice(0, 60) : "";
          const given = typeof it.id === "string" ? it.id.trim() : "";
          const existing = given ? next.find((r) => r.id === given) : undefined;
          const ref: PdfCardRef = {
            id: existing?.id ?? (given && !next.some((r) => r.id === given) ? given : `r${++seq}`),
            label,
            page,
            ...(group ? { group } : {}),
            ...(quote ? { quote } : {}),
            ...(box ? { box } : {}),
            ...(detail ? { detail } : {}),
          };
          if (existing) next[next.indexOf(existing)] = ref;
          else next.push(ref);
          fresh.push(ref);
        }
        // Check every quote against its page text (no scrolling, no marker).
        await Promise.all(
          fresh.map(async (r) => {
            if (r.quote) r.matched = await live.viewer.hasQuote(r.page, r.quote);
          })
        );
        hooks.setRefs(next);
        const lines = fresh.map((r) => {
          const how = !r.quote
            ? r.box ? "box only" : "page only"
            : r.matched ? "quote matched"
            : r.box ? "quote NOT found, box used instead" : "quote NOT found, no box: page only";
          return `- ${r.id} p.${r.page} "${r.label}": ${how}`;
        });
        const bad = fresh.filter((r) => r.quote && !r.matched && !r.box).length;
        return {
          text: `Sent ${fresh.length} references to "${target.title}" (${next.length} in the list). The user sees them in the right panel, grouped, and clicking one turns to the page and marks the quote. pdf_goto with note set to an id shows it.\n${lines.join("\n")}${bad ? `\n${bad} quote(s) were not found: re-copy the words from pdf_view (page N) or pass box, using the same id.` : ""}`,
        };
      }

      if (op === "clear") {
        live.viewer.clearLocate();
        const which = typeof args.source === "string" ? args.source : "all";
        const refCount = (target.refs ?? []).length;
        if (which === "all" || which === "refs") hooks.setRefs([]);
        if (which === "refs") return { text: `Cleared ${refCount} references.` };
        // The user's own memos and what they sent stay unless the user deletes them.
        const keep =
          which === "all"
            ? notes.filter((n) => n.source === "user" || n.source === "sent")
            : notes.filter((n) => (which === "diff" ? n.source !== "diff" : n.source !== "claude"));
        hooks.setNotes(keep);
        return { text: `Cleared ${notes.length - keep.length} marks${which === "all" ? ` and ${refCount} references` : ""}.` };
      }

      if (op === "goto") {
        if (typeof args.note === "string" && notes.some((n) => n.id === args.note)) {
          live.viewer.focusNote(args.note);
          return { text: `Showing mark ${args.note} to the user.` };
        }
        if (typeof args.note === "string" && (target.refs ?? []).some((r) => r.id === args.note)) {
          await hooks.selectRef(args.note);
          return { text: `Showing reference ${args.note} to the user.` };
        }
        const page = clampPage(args.page);
        if (page == null) return { error: `page must be 1–${total}` };
        live.viewer.goToPage(page);
        return { text: `The PDF card now shows page ${page}.` };
      }

      if (op === "compare") {
        const against = typeof args.against === "string" ? args.against.trim() : "";
        if (!against) return { error: "against: path of the previous version PDF is required" };
        return hooks.compare(against);
      }

      return { error: `Unknown PDF operation: ${op}` };
    },
    addWeb(url, opts) {
      return openWebCard(url, opts);
    },
    applyWebZoom(webContentsId, factor) {
      const cardId = webCardIdForContents(webContentsId);
      if (cardId) webZoomSync.get(cardId)?.apply(factor);
    },
    openWebFromGuest(webContentsId, url) {
      const cardId = webCardIdForContents(webContentsId);
      openWebCard(url, cardId ? { sourceCardId: cardId } : undefined);
    },
    listWebCardsForAi() {
      return cards
        .filter((c): c is WebCard => c.kind === "web")
        .map((c) => {
          let webContentsId: number | null = null;
          const entry = webZoomSync.get(c.id);
          if (entry?.view.isConnected) {
            try {
              webContentsId = entry.view.getWebContentsId();
            } catch {
              webContentsId = null;
            }
          }
          return {
            cardId: c.id,
            title: c.title,
            url: c.url,
            webContentsId,
            aiAllowed: c.aiAllowed === true,
            sourceCardId: c.sourceCardId,
          };
        });
    },
    openWebForAi(url, sourceCardId, cardId) {
      if (cardId) {
        const existing = cards.find(
          (c): c is WebCard => c.kind === "web" && c.id === cardId
        );
        if (!existing) return { error: `Web card not found: ${cardId}` };
        if (!existing.aiAllowed) return { cardId, needsPermission: true };
        webAiHooks.get(cardId)?.navigate(url);
        return { cardId };
      }
      const before = new Set(
        cards.filter((c) => c.kind === "web").map((c) => c.id)
      );
      const card = openWebCard(url, sourceCardId ? { sourceCardId } : undefined);
      if (before.has(card.id)) {
        // Reused the user's existing card for this URL: needs their OK.
        return card.aiAllowed ? { cardId: card.id } : { cardId: card.id, needsPermission: true };
      }
      webAiHooks.get(card.id)?.setAllowed(true);
      return { cardId: card.id };
    },
    async paintWebForAi(cardId, on) {
      const el = cardEls.get(cardId);
      const view = el?.querySelector<HTMLElement>(".board-web-view");
      if (!el || !view) return;
      // Always measure from the card's real place: the board may have moved since.
      for (const p of ["translate", "scale", "transform-origin", "opacity", "pointer-events"]) el.style.removeProperty(p);
      if (!on) return;
      const box = root.getBoundingClientRect();
      const r = view.getBoundingClientRect();
      if (r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom) return;
      // Chromium draws no frames for a guest outside the window: capturePage waits forever.
      const c = el.getBoundingClientRect();
      const zoom = Math.max(0.01, camera.zoom);
      el.style.transformOrigin = "0 0";
      el.style.scale = String(1 / zoom);
      el.style.translate = `${(box.left - c.left) / zoom}px ${(box.top - c.top) / zoom}px`;
      el.style.opacity = "0";
      el.style.pointerEvents = "none";
      await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    },
    addTask(input) {
      const existing = cards.find((c): c is TaskCard => c.kind === "task" && c.taskId === input.taskId);
      if (existing) return existing;
      const parent = cards.find((c): c is TaskCard => c.kind === "task" && c.taskId === input.parentTaskId);
      const rowH = TASK_H + 8 + CHIP_H + 28;
      const hits = (x: number, y: number): boolean =>
        cards.some((c) => {
          const r = cardRect(c);
          // A task made a moment ago has no session chip yet; its place below the card is taken.
          const h = c.kind === "task" ? r.h + 8 + CHIP_H : r.h;
          return x < r.x + r.w + 16 && r.x < x + TASK_W + 16 && y < r.y + h + 16 && r.y < y + rowH;
        });
      const center = viewportWorldCenter();
      let x = parent ? parent.x + parent.w + 120 : center.x - TASK_W / 2;
      let y = parent ? parent.y : center.y - TASK_H;
      for (let i = 0; i < 200 && hits(x, y); i++) {
        y += parent ? rowH : 40;
        if (y + rowH > WORLD.y + WORLD.h - 24) {
          y = parent ? parent.y : center.y - TASK_H;
          x += TASK_W + 40;
        }
      }
      const card: TaskCard = {
        id: uid("task-card"),
        kind: "task",
        taskId: input.taskId,
        title: input.title,
        x,
        y,
        w: TASK_W,
        h: TASK_H,
        z: nextZ(),
      };
      clampCardInWorld(card);
      cards = [...cards, card];
      mountCard(card);
      if (input.activate) {
        setFocus({ kind: "task", cardId: card.id });
        ensureCardVisible(card);
      }
      syncEmpty();
      schedulePersist();
      return card;
    },
    refreshTask(taskId, title) {
      const card = cards.find((c): c is TaskCard => c.kind === "task" && c.taskId === taskId);
      const el = card && cardEls.get(card.id);
      if (!card || !el) return;
      card.title = title;
      (el.querySelector(".board-card-title") as HTMLElement).textContent = title;
      handlers.onTaskRender?.(taskId, el);
      updateLinks();
    },
    findTaskCard(taskId) {
      return cards.find((c): c is TaskCard => c.kind === "task" && c.taskId === taskId);
    },
    webAiActive(cardId) {
      webAiHooks.get(cardId)?.active();
    },
    webAiCursor(cardId, x, y, click, badge) {
      webAiHooks.get(cardId)?.cursor(x, y, click, badge);
    },
    webAiScan(cardId) {
      webAiHooks.get(cardId)?.scan();
    },
    addJournal(input) {
      const existing = cards.find(
        (c): c is JournalCard =>
          c.kind === "journal" && c.noteId === input.noteId
      );
      if (existing) {
        if (existing.minimized) {
          existing.minimized = false;
          layoutCard(existing);
        }
        existing.title = input.title || existing.title;
        existing.date = input.date || existing.date;
        if (input.noteKind) existing.noteKind = input.noteKind;
        const el = cardEls.get(existing.id);
        if (el) {
          const titleEl = el.querySelector(".journal-title");
          if (titleEl) titleEl.textContent = existing.title;
          const dateEl = el.querySelector(".journal-date");
          if (dateEl) dateEl.textContent = existing.date;
          const kindEl = el.querySelector(".journal-kind");
          if (kindEl) {
            kindEl.textContent =
              existing.noteKind === "summary"
                ? t("journal.kindSummary")
                : t("journal.kindMemo");
          }
          if (input.body != null) {
            journalEditors.get(existing.id)?.setMarkdown(input.body);
          }
        }
        bringToFront(existing.id);
        if (input.activate !== false) {
          setFocus({ kind: "journal", cardId: existing.id });
          ensureCardVisible(existing);
          focusJournalEditor(existing.id, "end");
        }
        schedulePersist();
        return existing;
      }

      const origin = cascadeOrigin(JOURNAL_W, JOURNAL_H);
      const card: JournalCard = {
        id: uid("journal"),
        kind: "journal",
        noteId: input.noteId,
        title: input.title,
        date: input.date,
        noteKind: input.noteKind || "memo",
        x: input.x ?? origin.x,
        y: input.y ?? origin.y,
        w: input.w ?? JOURNAL_W,
        h: input.h ?? JOURNAL_H,
        z: nextZ(),
      };
      clampCardInWorld(card);
      cards = [...cards, card];
      const el = buildJournalCard(card, input.body ?? "");
      cardEls.set(card.id, el);
      surface.append(el);
      layoutCard(card);
      markMinimapDirty();
      if (input.activate !== false) {
        setFocus({ kind: "journal", cardId: card.id });
        ensureCardVisible(card);
        focusJournalEditor(card.id, "end");
      }
      syncEmpty();
      schedulePersist();
      return card;
    },
    setJournalContent(cardId, content) {
      const card = cards.find(
        (c): c is JournalCard => c.kind === "journal" && c.id === cardId
      );
      if (!card) return;
      if (content.title != null) card.title = content.title;
      if (content.date != null) card.date = content.date;
      if (content.noteKind != null) card.noteKind = content.noteKind;
      const el = cardEls.get(card.id);
      if (!el) return;
      if (content.title != null) {
        const titleEl = el.querySelector(".journal-title");
        if (titleEl) titleEl.textContent = content.title;
      }
      if (content.date != null) {
        const dateEl = el.querySelector(".journal-date");
        if (dateEl) dateEl.textContent = content.date;
      }
      if (content.noteKind != null) {
        const kindEl = el.querySelector(".journal-kind");
        if (kindEl) {
          kindEl.textContent =
            content.noteKind === "summary"
              ? t("journal.kindSummary")
              : t("journal.kindMemo");
        }
      }
      if (content.body != null) {
        journalEditors.get(card.id)?.setMarkdown(content.body);
      }
      markMinimapDirty();
    },
    findJournalByNoteId(noteId) {
      return cards.find(
        (c): c is JournalCard => c.kind === "journal" && c.noteId === noteId
      );
    },
    updateFlowCard(cardId, patch) {
      const card = cards.find(
        (c): c is FlowCard => c.kind === "flow" && c.id === cardId
      );
      if (!card) return;
      if (patch.title !== undefined) card.title = patch.title;
      if (patch.flowId !== undefined) card.flowId = patch.flowId;
      if (patch.runStatus !== undefined) card.runStatus = patch.runStatus;
      if (patch.runId !== undefined) card.runId = patch.runId;
      if (patch.steps !== undefined) card.steps = patch.steps;
      const el = cardEls.get(card.id);
      const titleEl = el?.querySelector(".board-card-title");
      if (titleEl) titleEl.textContent = card.title;
      syncFlowCardUi(card);
      markMinimapDirty();
      schedulePersist();
    },
    appendFlowStepOutput(cardId, stepId, chunk) {
      if (!chunk) return;
      const card = cards.find(
        (c): c is FlowCard => c.kind === "flow" && c.id === cardId
      );
      if (!card) return;
      const step = (card.steps || []).find((s) => s.stepId === stepId);
      if (!step) return;
      const next = `${step.output || ""}${chunk}`;
      step.output = next.length > 100_000 ? next.slice(-100_000) : next;
      const flowEl = cardEls.get(card.id);
      if (flowEl) flowEl.dataset.flowSelectedStep = stepId;
      const inspect = cards.find(
        (c): c is FlowInspectCard =>
          c.kind === "flowInspect" &&
          c.flowCardId === cardId &&
          c.stepId === stepId
      );
      if (!inspect) {
        openFlowInspect(cardId, stepId);
        return;
      }
      const body = cardEls
        .get(inspect.id)
        ?.querySelector("[data-flow-inspect-body]") as HTMLElement | null;
      if (!body) {
        syncFlowInspectUi(inspect);
        return;
      }
      let out = body.querySelector(
        "[data-flow-out]"
      ) as HTMLPreElement | null;
      if (!out) {
        renderFlowInspectBody(body, card.id, step);
        out = body.querySelector(
          "[data-flow-out]"
        ) as HTMLPreElement | null;
      }
      if (!out) return;
      // Drop the idle overlay / transparent empty state so live chunks show.
      out.classList.remove("is-empty");
      body.querySelector(".flow-detail-log-idle")?.remove();
      out.textContent = step.output;
      out.scrollTop = out.scrollHeight;
    },
    applyPersisted(state, liveTabIds) {
      // Keep live terminal/claude cards (openLocal/openClaude may already have mounted them).
      // Only replace flow/artifact/journal/web cards from disk — never wipe active PTYs.
      const keptPty = cards.filter(
        (c): c is PtyBoardCard => isPtyCard(c) && liveTabIds.has(c.tabId)
      );
      for (const [id, el] of [...cardEls]) {
        const existing = cards.find((c) => c.id === id);
        if (
          existing &&
          isPtyCard(existing) &&
          liveTabIds.has(existing.tabId)
        ) {
          continue;
        }
        el.remove();
        cardEls.delete(id);
      }
      cards = [...keptPty];
      zCounter = Math.max(1, ...keptPty.map((c) => c.z), 1);

      for (const raw of state.cards) {
        if (raw.kind === "claude") {
          // Claude PTYs are reopened by the renderer after applyPersisted.
          // Skip here so we don't mount empty shells with stale tabIds.
          continue;
        }
        if (raw.kind === "flowInspect") {
          // Inspect panels are session-only; reopen by clicking a step.
          continue;
        }
        if (raw.kind === "artifact") {
          if (!raw.path?.trim()) continue;
          const card: ArtifactCard = {
            ...raw,
            kind: "artifact",
            path: raw.path,
            title: raw.title || basenamePath(raw.path),
            sourceCardId: raw.sourceCardId,
            sourceTabId: raw.sourceTabId,
            minimized: Boolean(raw.minimized),
            z: nextZ(),
          };
          cards.push(card);
          continue;
        }
        if (raw.kind === "task") {
          if (!raw.taskId?.trim()) continue;
          cards.push({ ...raw, z: nextZ() });
          continue;
        }
        if (raw.kind === "web") {
          if (!raw.url?.trim()) continue;
          const card: WebCard = {
            ...raw,
            kind: "web",
            url: raw.url,
            title: raw.title || webTitleFromUrl(raw.url),
            minimized: Boolean(raw.minimized),
            aiAllowed: false,
            z: nextZ(),
          };
          cards.push(card);
          continue;
        }
        if (raw.kind === "pdf") {
          if (!raw.path?.trim()) continue;
          const card: PdfCard = {
            ...raw,
            kind: "pdf",
            path: raw.path,
            title: raw.title || basenamePath(raw.path),
            minimized: Boolean(raw.minimized),
            z: nextZ(),
          };
          cards.push(card);
          continue;
        }
        if (raw.kind === "journal") {
          if (!raw.noteId?.trim()) continue;
          const card: JournalCard = {
            ...raw,
            kind: "journal",
            noteId: raw.noteId,
            title: raw.title || t("journal.untitled"),
            date: raw.date || "",
            noteKind: raw.noteKind || "memo",
            minimized: Boolean(raw.minimized),
            z: nextZ(),
          };
          cards.push(card);
          continue;
        }
        if (raw.kind === "flow") {
          const savedStatus = raw.runStatus || "idle";
          const card: FlowCard = {
            ...raw,
            kind: "flow",
            runStatus:
              savedStatus === "running" || savedStatus === "waiting"
                ? "idle"
                : savedStatus,
            runId: undefined,
            steps: (raw.steps || []).map((s) => ({
              ...s,
              status:
                s.status === "running" || s.status === "waiting"
                  ? "pending"
                  : s.status,
            })),
            z: nextZ(),
          };
          cards.push(card);
        }
        // Anything else (e.g. legacy "prompt" cards from the removed Cursor
        // agent) is dropped.
      }
      for (const card of cards) {
        if (card.kind === "flow") {
          mountCard(card);
          syncFlowCardUi(card);
        } else if (card.kind === "artifact") {
          mountCard(card);
        } else if (card.kind === "journal") {
          mountCard(card);
        } else if (card.kind === "web" || card.kind === "pdf" || card.kind === "task") {
          mountCard(card);
        }
      }
      // Auto board: size to the restored cards before the camera is clamped.
      if (boardSizeId === "auto") {
        const dims = autoWorldDims();
        WORLD.w = dims.w;
        WORLD.h = dims.h;
      }
      if (state.camera) {
        camera = {
          x: state.camera.x ?? 0,
          y: state.camera.y ?? 0,
          zoom: clampZoom(state.camera.zoom ?? 1),
        };
      }
      applyCamera();
      // Saved camera can leave the new terminal off-screen — bring focus into view.
      const focused =
        (focus && cards.find((c) => c.id === focus!.cardId)) ||
        keptPty[0];
      if (focused) {
        ensureCardVisible(focused);
        if (!focus || focus.cardId !== focused.id) {
          if (focused.kind === "terminal" || focused.kind === "claude") {
            setFocus({
              kind: focused.kind,
              cardId: focused.id,
              tabId: focused.tabId,
            });
          }
        } else {
          markMinimapDirty();
          updateMinimap();
        }
      } else {
        setFocus(null);
      }
      syncEmpty();
      updateLinks();
      markMinimapDirty();
      updateMinimap();
    },
    toPersisted() {
      return {
        cards: cards.map((c) => {
          if (c.kind === "claude") {
            const status = c.agentStatus || "idle";
            const copy: ClaudeCard = {
              ...c,
              agentStatus:
                status === "running" || status === "waiting" ? "idle" : status,
            };
            // A verify spinner is session-only; don't restore "verifying" forever.
            if (copy.verify?.status === "verifying") delete copy.verify;
            return copy;
          }
          return { ...c };
        }),
        camera: { ...camera },
      };
    },
    refreshTitles(tabId, title) {
      for (const c of cards) {
        if (
          (c.kind === "terminal" || c.kind === "claude") &&
          c.tabId === tabId
        ) {
          c.title = title;
          const el = cardEls.get(c.id);
          const titleEl = el?.querySelector(".board-card-title");
          if (titleEl) titleEl.textContent = title;
        }
      }
      markMinimapDirty();
    },
    syncEmpty,
    bringToFront,
    getSurface() {
      return surface;
    },
    clearFocus() {
      setFocus(null);
    },
    raiseElement(el: HTMLElement) {
      el.style.zIndex = String(nextZ());
    },
    pulseAiActivity,
    pulseHandoff,
    focusCard,
    openClaudeConflictDiff(file) {
      showConflictDiff(file);
    },
    noteClaudeEdit(cardId, file, hunks) {
      const card = cards.find(
        (c): c is ClaudeCard => c.kind === "claude" && c.id === cardId
      );
      if (!card) return null;
      let mine = claudeEditedFiles.get(cardId);
      if (!mine) claudeEditedFiles.set(cardId, (mine = new Map()));
      const fileKey = file.replace(/\\/g, "/").toLowerCase();
      mine.delete(fileKey); // re-insert so the newest edit sorts last
      mine.set(fileKey, file);
      // Only live Claude cards count as peers.
      const others = editTracker
        .record(cardId, file, Date.now(), hunks)
        .filter((id) => cards.some((c) => c.kind === "claude" && c.id === id));
      syncClaudeConflictUi(card);
      for (const id of others) {
        const peer = cards.find((c) => c.id === id);
        if (peer?.kind === "claude") syncClaudeConflictUi(peer);
      }
      const fresh = others.filter((id) => {
        const key = [cardId, id].sort().join("|") + "|" + file;
        if (announcedConflicts.has(key)) return false;
        announcedConflicts.add(key);
        return true;
      });
      if (!fresh.length) return null;
      return { file, otherIds: fresh, otherTitles: fresh.map(claudeTitleOf) };
    },
    setMinimized(cardId, minimized) {
      const card = cards.find((c) => c.id === cardId);
      if (!card) return;
      if (isPtyCard(card)) {
        if (minimized && !card.minimized) {
          snow.dump(cardId);
          leaves.dump(cardId);
          sakura.dump(cardId);
          rain.dump(cardId);
          fireflies.dump(cardId);
        }
        card.minimized = minimized;
      } else if (
        card.kind === "artifact" ||
        card.kind === "journal" ||
        card.kind === "web" ||
        card.kind === "pdf"
      ) {
        card.minimized = minimized;
      } else {
        return;
      }
      layoutCard(card);
      markMinimapDirty();
      syncAllSubagentStrips();
      schedulePersist();
    },
    findCard(cardId) {
      return cards.find((c) => c.id === cardId);
    },
    setBoardSize(size) {
      applyBoardSize(size);
    },
    getBoardSize() {
      return boardSizeId;
    },
    setChristmasTheme(enabled) {
      if (enabled) disableSeasonalExcept("snow");
      snow.setEnabled(enabled);
    },
    setChristmasSnowOptions(opts) {
      snow.setOptions(opts);
    },
    clearChristmasSnow() {
      snow.clearAll();
    },
    setAutumnTheme(enabled) {
      if (enabled) disableSeasonalExcept("leaves");
      leaves.setEnabled(enabled);
    },
    setAutumnLeafOptions(opts) {
      leaves.setOptions(opts);
    },
    clearAutumnLeaves() {
      leaves.clearAll();
    },
    setSakuraTheme(enabled) {
      if (enabled) disableSeasonalExcept("sakura");
      sakura.setEnabled(enabled);
    },
    setSakuraPetalOptions(opts) {
      sakura.setOptions(opts);
    },
    clearSakuraPetals() {
      sakura.clearAll();
    },
    setRainTheme(enabled) {
      if (enabled) disableSeasonalExcept("rain");
      rain.setEnabled(enabled);
    },
    setRainOptions(opts) {
      rain.setOptions(opts);
    },
    clearRain() {
      rain.clearAll();
    },
    setFirefliesTheme(enabled) {
      if (enabled) disableSeasonalExcept("fireflies");
      fireflies.setEnabled(enabled);
    },
    setFirefliesOptions(opts) {
      fireflies.setOptions(opts);
    },
    clearFireflies() {
      fireflies.clearAll();
    },
    arrangeCards() {
      arrangeCards();
    },
    tileOpenTerminals() {
      tileOpenTerminals();
    },
    fitOpenTerminals() {
      fitOpenTerminals();
    },
    syncBroadcastUi,
    removeCard(cardId) {
      const target = cards.find((c) => c.id === cardId);
      if (!target) return;
      const removeIds = [
        cardId,
        ...(target.kind === "flow"
          ? cards
              .filter(
                (c) => c.kind === "flowInspect" && c.flowCardId === cardId
              )
              .map((c) => c.id)
          : []),
      ];
      for (const id of removeIds) {
        snow.dump(id);
        leaves.dump(id);
        sakura.dump(id);
        rain.dump(id);
        fireflies.dump(id);
      }
      cards = cards.filter((c) => !removeIds.includes(c.id));
      for (const id of removeIds) removeCardEl(id);
      pruneSubagentLinksAfterRemoval(removeIds);
      if (removeIds.some((id) => selectedIds.has(id))) {
        setSelection(new Set([...selectedIds].filter((id) => !removeIds.includes(id))));
      }
      for (const id of removeIds) {
        claudeEditedFiles.delete(id);
        for (const peerId of editTracker.forget(id)) {
          const peer = cards.find((c) => c.id === peerId);
          if (peer?.kind === "claude") syncClaudeConflictUi(peer);
        }
      }
      if (focus && removeIds.includes(focus.cardId)) {
        const next = cards[0];
        if (!next) {
          setFocus(null);
        } else if (next.kind === "flow") {
          setFocus({ kind: "flow", cardId: next.id });
        } else if (next.kind === "flowInspect") {
          setFocus({ kind: "flowInspect", cardId: next.id });
        } else if (next.kind === "artifact") {
          setFocus({
            kind: "artifact",
            cardId: next.id,
            tabId: next.sourceTabId,
          });
        } else if (next.kind === "journal") {
          setFocus({ kind: "journal", cardId: next.id });
        } else if (next.kind === "web") {
          setFocus({ kind: "web", cardId: next.id });
        } else if (next.kind === "pdf") {
          setFocus({ kind: "pdf", cardId: next.id });
        } else if (next.kind === "task") {
          setFocus({ kind: "task", cardId: next.id });
        } else {
          setFocus({ kind: next.kind, cardId: next.id, tabId: next.tabId });
        }
      }
      syncEmpty();
      updateLinks();
      schedulePersist();
    },
    setScope,
    isShown: (cardId) => !elsewhere.has(cardId),
    refreshLinks() {
      const pairIds = cwdPairIds(focus?.cardId);
      for (const [id, el] of cardEls) {
        el.classList.toggle("is-cwd-pair", pairIds.has(id));
      }
      syncCwdPairChrome();
      updateLinks();
    },
  };

  syncEmpty();
  syncViewLockUi();
  applyCamera();
  boardSelf = api;
  return api;
}
