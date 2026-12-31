import { mountCrew, type CrewState } from "./crew";
import { mascotSvg } from "./agent-mascot";
import "./styles.css";
import "./layout.css";
import { keptWidth, loadWidth, saveWidth } from "./pane-width.js";
import "./controls.css";
import { extractEditHunks } from "./claude-conflicts.js";
import { claudeModelLabel, refreshClaudeModelCatalog } from "./claude-model-catalog.js";
import { detectClaudePermissionMode } from "./claude-mode-screen.js";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import "@xterm/xterm/css/xterm.css";
import {
  attachTerminalLinkHandlers,
  joinFsPath,
  parseTerminalLinkText,
} from "./terminal-links.js";
import type { DesktopApi } from "../../electron/preload";
import type { BoardSizeId, LocalShellId, SavedSession } from "@drift/core";
import {
  applyDomI18n,
  getLocale,
  normalizeLocale,
  setLocale,
  t,
  type AppLocale,
} from "./i18n.js";
import { icons } from "./icons.js";
import { createEditorPane } from "./editor-pane.js";
import { askFsConfirm, askFsText, createFilesBrowser } from "./files-tree.js";
import {
  createMeetingPane,
  type MeetingPaneController,
} from "./meeting-pane.js";
import { showToast } from "./toast.js";
import { openHandoffSheet } from "./handoff-sheet.js";
import { createVerifyGate, type VerifyGate } from "./verify-gate.js";
import {
  openSubagentSpawner,
  returnSubagentToParent,
  type SubagentFlowDeps,
  type SubagentMetaPatch,
} from "./subagent-flow.js";
import { mountGitChanges } from "./git-changes.js";
import { createActivityTracker } from "./agent-activity.js";
import { calmMotion } from "./calm-motion.js";
import { mountTips } from "./tips.js";
import { guardTerminalKeys, guardWindowKeys } from "./stray-guard.js";
import { inFolderProject, inTeamProject, type ScopeCard, type TeamLinks } from "../shared/board-scope.js";
import { codexModels, refreshCodexModels } from "./codex-model.js";
import { codexModelCommand, detectCodexModel, type CodexLiveModel } from "../shared/codex-models.js";
import { refreshGeminiModels } from "./gemini-model.js";
import { createGeminiWatch } from "./gemini-watch.js";
import { isGeminiModel } from "../shared/gemini-models.js";
import { createTerminalOutput } from "./terminal-output.js";
import { mountGitPane, type GitPaneController } from "./git-pane.js";
import { escapeHtml } from "./html.js";
import { createJournalSidebar } from "./journal-sidebar.js";
import {
  SHORTCUT_CATEGORIES,
  SHORTCUTS,
  chordFor,
  isBoardChordEvent,
  isMacPlatform,
  type ShortcutCategory,
} from "./shortcuts.js";
import { copyText } from "./clipboard.js";
import {
  BOARD_SIZE_PRESETS,
  createBoardPane,
  normalizeBoardSizeId,
  type BoardPane,
  type ClaudeOverflowAction,
  type TerminalOverflowAction,
  type OpenInTarget,
} from "./board-pane.js";
import {
  createProjectsRail,
  folderFor,
  gitMarks,
  type ProjectFolder,
  type ProjectsRailController,
} from "./claude-projects-rail.js";
import { mountPotomonTab, type PotomonTab } from "./potomon-tab.js";
import { mountInboxPane, type InboxPane } from "./inbox-pane.js";
import { mountAutomationsPane } from "./automations-pane.js";
import { mountRailLayout, type RailController, type RailNavId, type WorkMode } from "./rail-layout.js";
import { mountTaskSettings } from "./tasks-settings.js";
import { mountTeamPane, type TeamPane } from "./team-pane.js";
import { mountSupport, type SupportUi } from "./support-ui.js";
import { mountHosts, type HostsUi } from "./hosts-ui.js";
import { mountMobile, type MobileUi } from "./mobile-ui.js";
import { mountTasksUi, type TasksUi } from "./tasks-ui.js";
import { mountIssuesSettings } from "./issues-settings.js";
import { mountProjectDock, mountProjectSwitch } from "./tasks-projects.js";
import { agentName, whyText } from "./tasks-format.js";
import { mountUpdateBar } from "./update-bar.js";
import { createPotomonWindow } from "./potomon-float.js";
import { createPotomonBattleWindow } from "./potomon-battle-float.js";
import type {
  BoardCard,
  BoardFocus,
  BoardPersistedState,
  ClaudeCard,
  ClaudeEffortLevel,
  ClaudePermissionMode,
  CardAgent,
  CliAgent,
  FlowCard,
  FlowCardStepState,
  TerminalCard,
} from "./board-types.js";
import { createFlowEditor } from "./flow-editor.js";
import { createMcpPane } from "./claude-mcp-pane.js";
import { createPipelinePanel } from "./pipeline-panel.js";
import { installXtermImeFixes } from "./xterm-ime.js";
import { installXtermPaintFix } from "./xterm-paint.js";
import type { FlowDef, FlowEvent, FlowTag } from "@drift/core";
import { openTagManager, openTagPicker, tagChipsHtml, type FlowTagApi } from "./flow-tags.js";

declare global {
  interface Window {
    cursorTerm: DesktopApi;
  }
}

const api = window.cursorTerm;
// Model picker rows come from the installed `claude` CLI (falls back to built-ins).
void refreshClaudeModelCatalog();

type TabView = {
  id: string;
  title: string;
  kind: "local" | "ssh";
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  el: HTMLDivElement;
  findBar: HTMLDivElement;
  findInput: HTMLInputElement;
  lastCols: number;
  lastRows: number;
  /** Last mount box used for fit — skip redundant fit/redraw when unchanged. */
  lastHostW?: number;
  lastHostH?: number;
  fitTimer?: number;
  /** Watches the board term host so cols/rows track card resize / tile / arrange. */
  hostRo?: ResizeObserver;
  /** Ignore fit/resize until this time so the first prompt keeps a stable COLUMNS. */
  sizeFreezeUntil?: number;
  /** Holds back keys that were not meant for a question of the CLI. */
  stray: ReturnType<typeof guardTerminalKeys>;
};

const strayKeyToast = (): void => void showToast(t("app.strayKey"), "info", { detail: t("app.strayKey.detail") });

const TERM_SEARCH_OPTS: ISearchOptions = {
  caseSensitive: false,
  incremental: true,
  decorations: {
    matchBackground: "rgba(212, 163, 90, 0.35)",
    matchOverviewRuler: "rgba(212, 163, 90, 0.7)",
    activeMatchBackground: "rgba(79, 143, 202, 0.55)",
    activeMatchColorOverviewRuler: "rgba(79, 143, 202, 0.9)",
  },
};

type MeetingMetaView = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  durationMs: number;
  status: "idle" | "recording" | "paused" | "done";
  hasAudio: boolean;
  hasTranscript: boolean;
  hasNotes: boolean;
  hasSummary: boolean;
};

const meetingState = {
  list: [] as MeetingMetaView[],
  activeId: null as string | null,
  pane: null as MeetingPaneController | null,
};

/** Bundled MesloLGS NF — must match @font-face in styles.css. CJK fallbacks after. */
const TERM_FONT_FAMILY =
  '"Drift Mono", "MesloLGS NF", Menlo, "Apple SD Gothic Neo", "Apple Gothic", "Noto Sans Mono CJK KR", "Noto Sans CJK KR", monospace';
const TERM_FONT_SIZE = 13;

async function ensureTermFont(): Promise<void> {
  try {
    // Measure cell size only after CJK fallbacks resolve — otherwise Hangul
    // paints from a late-loaded face and briefly overlaps the previous cell
    // ("붙었다 떨어짐") until the next full redraw.
    await Promise.all([
      document.fonts.load(`${TERM_FONT_SIZE}px "Drift Mono"`),
      document.fonts.load(`${TERM_FONT_SIZE}px "Apple SD Gothic Neo"`),
      document.fonts.load(`${TERM_FONT_SIZE}px "Noto Sans Mono CJK KR"`),
    ]);
    await document.fonts.ready;
  } catch {
    /* system fallback fonts still work */
  }
}

/** Remeasure after fonts settle so Hangul fallback metrics match the grid. */
function remasureTermMetrics(term: Terminal): void {
  const core = (
    term as unknown as {
      _core?: {
        _charSizeService?: { measure?: () => void };
        _renderService?: {
          clear?: () => void;
          _renderer?: {
            value?: {
              _widthCache?: { clear?: () => void };
              _setDefaultSpacing?: () => void;
            };
          };
        };
      };
    }
  )._core;
  try {
    core?._charSizeService?.measure?.();
  } catch {
    /* ignore */
  }
  // The DOM renderer caches each glyph's measured width and pads it to the
  // cell grid with letter-spacing. It only clears that cache when the base
  // cell size changes — so a Hangul glyph first measured before the CJK face
  // loaded keeps a wrong width forever and pushes the row past the right edge
  // (last column clipped). Clear it explicitly once fonts are in.
  try {
    const renderer = core?._renderService?._renderer?.value;
    renderer?._widthCache?.clear?.();
    renderer?._setDefaultSpacing?.();
  } catch {
    /* other renderer / internals changed */
  }
  try {
    term.refresh(0, Math.max(0, term.rows - 1));
  } catch {
    /* disposed */
  }
}

/** Fonts that finish loading later invalidate cached glyph widths everywhere. */
let termFontRemeasureTimer: number | undefined;
document.fonts?.addEventListener?.("loadingdone", () => {
  if (termFontRemeasureTimer != null) window.clearTimeout(termFontRemeasureTimer);
  termFontRemeasureTimer = window.setTimeout(() => {
    termFontRemeasureTimer = undefined;
    for (const tab of state.tabs.values()) remasureTermMetrics(tab.term);
  }, 120);
});

const splashStartedAt = performance.now();
const SPLASH_MIN_MS = 700;
let splashPercent = 0;

/** Boot milestones — not wall-clock ETA, just weighted steps that fill 0→100. */
const SPLASH_AT = {
  start: 4,
  fonts: 14,
  settings: 32,
  sessions: 60,
  files: 84,
  terminal: 96,
  ready: 100,
} as const;

function setSplashProgress(
  percent: number,
  message?: string,
  opts?: { absolute?: boolean }
): void {
  const next = Math.min(100, Math.round(percent));
  splashPercent = opts?.absolute ? next : Math.max(splashPercent, next);
  const fill = document.getElementById("app-splash-fill");
  const bar = document.getElementById("app-splash-bar");
  const pct = document.getElementById("app-splash-pct");
  const status = document.getElementById("app-splash-status");
  if (fill) fill.style.width = `${splashPercent}%`;
  if (bar) bar.setAttribute("aria-valuenow", String(splashPercent));
  if (pct) pct.textContent = `${splashPercent}%`;
  if (message && status) status.textContent = message;
}

async function dismissSplash(): Promise<void> {
  const root = document.getElementById("app-splash");
  if (!root || root.classList.contains("is-done")) return;
  setSplashProgress(100);
  const wait = Math.max(0, SPLASH_MIN_MS - (performance.now() - splashStartedAt));
  if (wait > 0) await new Promise((r) => window.setTimeout(r, wait));
  // Let the bar finish its CSS width transition before fading out.
  await new Promise((r) => window.setTimeout(r, 180));
  root.classList.add("is-done");
  root.setAttribute("aria-busy", "false");
}

const state = {
  sessions: [] as SavedSession[],
  tabs: new Map<string, TabView>(),
  activeTabId: null as string | null,
  locale: "ko" as AppLocale,
  localShell: "powershell" as LocalShellId,
  boardSize: "auto" as BoardSizeId,
  christmasTheme: false,
  christmasSnowAmount: 0.55,
  christmasSnowSpeed: 0.5,
  christmasSnowSmooth: false,
  autumnTheme: false,
  autumnLeafAmount: 0.55,
  autumnLeafSpeed: 0.5,
  sakuraTheme: false,
  sakuraPetalAmount: 0.55,
  sakuraPetalSpeed: 0.5,
  rainTheme: false,
  rainAmount: 0.55,
  rainSpeed: 0.5,
  firefliesTheme: false,
  firefliesAmount: 0.55,
  firefliesSpeed: 0.5,
  journalBackupEnabled: false,
  journalBackupPath: null as string | null,
  journalBackupLastAt: null as string | null,
  appVersion: "" as string,
  appPackaged: false,
};

type NavId =
  | "sessions"
  | "projects"
  | "files"
  | "flows"
  | "automations"
  | "team"
  | "inbox"
  | "tasks"
  | "meetings"
  | "journal"
  | "potomon"
  | "settings";
const tabCwds = new Map<string, string>();
/** 수신함 화면 (아래에서 mountInboxPane 으로 만든다) */
let inboxPane: InboxPane | null = null;
let rail: RailController | null = null;

if (/Mac|darwin/i.test(navigator.userAgent)) {
  document.documentElement.classList.add("is-mac");
} else if (/Win/i.test(navigator.userAgent)) {
  document.documentElement.classList.add("is-win");
}

const app = document.getElementById("app")!;
app.innerHTML = `
  <div class="shell">
    <header class="titlebar" id="status-strip">
      <div class="strip-left">
        <button type="button" class="chrome-btn" id="btn-toggle-nav" data-i18n-title="chrome.toggleNav" data-shortcut="toggle-nav" title="Toggle sidebar" aria-label="Toggle sidebar" aria-pressed="true">
          ${icons.panelLeft(16)}
        </button>
        <div class="mode-switch" role="group" data-i18n-aria-label="mode.label" aria-label="Work mode">
          <button type="button" data-mode-btn="personal" data-i18n-title="mode.personalTip" aria-pressed="false"><span data-i18n="mode.personal">Personal</span><em data-mode-badge="personal"></em></button>
          <button type="button" data-mode-btn="team" data-i18n-title="mode.teamTip" aria-pressed="true"><span data-i18n="mode.team">Team</span><em data-mode-badge="team"></em></button>
        </div>
        <div class="pj-host hidden" id="project-switch"></div>
        <div class="strip-metric" id="strip-cpu" data-i18n-title="strip.cpuTitle" title="CPU load">
          <span class="strip-metric-ico ok">${icons.cpu(13)}</span>
          <span class="strip-metric-label" id="strip-cpu-label">CPU</span>
          <span class="strip-bar"><span id="strip-cpu-bar"></span></span>
          <span class="strip-metric-val" id="strip-cpu-val">—</span>
        </div>
        <div class="strip-metric" id="strip-mem" data-i18n-title="strip.memTitle" title="Free memory (RAM)">
          <span class="strip-metric-ico">${icons.memory(13)}</span>
          <span class="strip-metric-label" data-i18n="strip.mem">Mem</span>
          <span class="strip-bar"><span id="strip-mem-bar"></span></span>
          <span class="strip-metric-val" id="strip-mem-val">—</span>
        </div>
        <div class="strip-metric" id="strip-disk" data-i18n-title="strip.diskTitle" title="Root disk usage">
          <span class="strip-metric-ico">${icons.disk(13)}</span>
          <span class="strip-metric-label" data-i18n="strip.disk">Disk</span>
          <span class="strip-bar"><span id="strip-disk-bar"></span></span>
          <span class="strip-metric-val" id="strip-disk-val">—</span>
        </div>
        <div class="strip-metric hidden" id="strip-gpu" data-i18n-title="strip.gpuTitle" title="GPU utilization">
          <span class="strip-metric-ico">${icons.monitor(13)}</span>
          <span class="strip-metric-label" data-i18n="strip.gpu">GPU</span>
          <span class="strip-bar"><span id="strip-gpu-bar"></span></span>
          <span class="strip-metric-val" id="strip-gpu-val">—</span>
        </div>
        <button type="button" class="strip-metric strip-claude-btn hidden" id="strip-claude-5h" data-i18n-aria-label="strip.claude5hTitle" aria-label="Claude 5-hour remaining" aria-expanded="false" aria-controls="strip-claude-pop">
          <span class="strip-metric-ico">${icons.bot(13)}</span>
          <span class="strip-metric-label" data-i18n="claude.usage.fiveHour">5h</span>
          <span class="strip-bar"><span id="strip-claude-5h-bar"></span><i class="strip-pace"></i></span>
          <span class="strip-metric-val" id="strip-claude-5h-val">—</span>
        </button>
        <button type="button" class="strip-metric strip-claude-btn hidden" id="strip-claude-7d" data-i18n-aria-label="strip.claude7dTitle" aria-label="Claude weekly remaining" aria-expanded="false" aria-controls="strip-claude-pop">
          <span class="strip-metric-label" data-i18n="claude.usage.sevenDay">Wk</span>
          <span class="strip-bar"><span id="strip-claude-7d-bar"></span><i class="strip-pace"></i></span>
          <span class="strip-metric-val" id="strip-claude-7d-val">—</span>
        </button>
        <div class="strip-codex hidden" id="strip-codex" aria-label="Codex"></div>
        <div class="strip-crew" id="strip-crew"></div>
      </div>
    </header>

    <div class="layout">
      <nav class="rail" aria-label="Workspace">
        <div class="rail-top">
          <button type="button" class="rail-brand" id="rail-brand" title="Drift" aria-label="Drift">
            <img class="rail-brand-mark" src="./brand/logo-mark.png" alt="" width="22" height="13" draggable="false" />
          </button>
          <div class="rail-group">
            <button type="button" class="rail-btn" data-nav="team" data-i18n-title="nav.team" title="Team tasks" aria-label="Team tasks">${icons.users(17)}<span class="rail-btn-badge hidden" aria-hidden="true"></span></button>
            <button type="button" class="rail-btn" data-nav="inbox" title="수신함" aria-label="수신함">${icons.inbox(17)}<span class="rail-btn-badge ib-rail-badge hidden" id="rail-inbox-badge" aria-hidden="true"></span></button>
            <button type="button" class="rail-btn rail-off" data-nav="tasks" data-i18n-title="nav.tasks" title="Tasks" aria-label="Tasks">${icons.list(17)}<span class="rail-btn-badge hidden" aria-hidden="true"></span></button>
            <button type="button" class="rail-btn active" data-nav="sessions" data-i18n-title="nav.sessions" title="Sessions" aria-label="Sessions">${icons.server(17)}</button>
            <button type="button" class="rail-btn" data-nav="projects" data-i18n-title="nav.projects" title="Projects" aria-label="Projects">${icons.bot(17)}</button>
            <button type="button" class="rail-btn" data-nav="files" data-i18n-title="nav.files" title="Files" aria-label="Files">${icons.folder(17)}</button>
            <button type="button" class="rail-btn rail-off" data-nav="flows" data-i18n-title="nav.flows" title="Flows" aria-label="Flows">${icons.flow(17)}<span class="rail-btn-badge hidden" aria-hidden="true"></span></button>
            <button type="button" class="rail-btn rail-off" data-nav="automations" data-i18n-title="nav.automations" title="Automations" aria-label="Automations">${icons.schedule(17)}<span class="rail-btn-badge hidden" aria-hidden="true"></span></button>
            <button type="button" class="rail-btn rail-off" data-nav="journal" data-i18n-title="nav.journal" title="Journal" aria-label="Journal">${icons.notebook(17)}</button>
            <button type="button" class="rail-btn rail-off" data-nav="meetings" data-i18n-title="nav.meetings" title="Meetings" aria-label="Meetings">${icons.mic(17)}</button>
            <button type="button" class="rail-btn hidden" data-nav="potomon" id="rail-potomon" title="포켓몬 대전" aria-label="포켓몬 대전" hidden>${icons.gamepad(17)}<span class="rail-btn-badge hidden" id="rail-potomon-badge" aria-hidden="true">1</span></button>
          </div>
        </div>
        <div class="rail-group rail-group-bottom">
          <button type="button" class="rail-btn" id="rail-more" data-i18n-title="nav.more" title="More" aria-label="More" aria-haspopup="menu" aria-expanded="false">${icons.more(17)}<span class="rail-btn-badge hidden" id="rail-more-badge" aria-hidden="true"></span></button>
          <button type="button" class="rail-btn" data-nav="settings" data-i18n-title="nav.settings" title="Settings" aria-label="Settings">${icons.settings(17)}</button>
        </div>
      </nav>
      <div class="rail-more-pop hidden" id="rail-more-pop" role="menu"></div>

      <aside class="nav-panel" id="nav-panel">
        <section class="nav-view" data-view="sessions">
          <div class="sidebar-tools">
            <button class="primary" id="btn-local">
              ${icons.terminal(14)}
              <span data-i18n="sidebar.local">Local terminal</span>
            </button>
            <button type="button" class="sidebar-add-ssh" id="btn-add-ssh" data-i18n="sidebar.addSsh">Add SSH</button>
          </div>
          <div class="section-label section-label-hosts">
            <span data-i18n="sidebar.ssh">Hosts</span>
            <div class="section-label-actions" role="group" aria-label="Host folders">
              <button
                type="button"
                class="icon ghost section-label-btn"
                id="btn-add-folder"
                data-i18n-title="sidebar.addFolder"
                title="New folder"
                aria-label="New folder"
              >${icons.folderPlus(14)}</button>
              <button
                type="button"
                class="icon ghost section-label-btn"
                id="btn-refresh-sessions"
                data-i18n-title="sidebar.refreshHosts"
                title="Refresh"
                aria-label="Refresh"
              >${icons.refresh(14)}</button>
              <button
                type="button"
                class="icon ghost section-label-btn"
                id="btn-collapse-folders"
                data-i18n-title="sidebar.collapseFolders"
                title="Collapse folders"
                aria-label="Collapse folders"
              >${icons.foldVertical(14)}</button>
            </div>
          </div>
          <div class="session-empty" id="session-empty" data-i18n-html="sidebar.empty"></div>
          <ul class="session-list" id="session-list"></ul>
        </section>

        <section class="nav-view hidden projects-view" data-view="projects">
          <div class="sidebar-tools">
            <div class="agent-tiles" role="group" data-i18n-aria-label="sidebar.agentNew" aria-label="New agent">
              <button type="button" class="agent-tile" data-agent="claude" id="btn-claude-new" data-i18n-title="board.menu.openClaude" title="New Claude session">
                <span class="agent-tile-ico crew-ch" data-s="calm" aria-hidden="true">${mascotSvg("claude")}</span>
                <span>Claude</span>
              </button>
              <button type="button" class="agent-tile" data-agent="codex" id="btn-agent-codex" data-i18n-title="board.menu.openCodex" title="New Codex session">
                <span class="agent-tile-ico crew-ch" data-s="calm" aria-hidden="true">${mascotSvg("codex")}</span>
                <span>Codex</span>
              </button>
              <button type="button" class="agent-tile" data-agent="gemini" id="btn-agent-gemini" data-i18n-title="board.menu.openGemini" title="New Gemini session">
                <span class="agent-tile-ico crew-ch" data-s="calm" aria-hidden="true">${mascotSvg("gemini")}</span>
                <span>Gemini</span>
              </button>
            </div>
          </div>
          <div class="section-label section-label-projects">
            <span data-i18n="projects.listTitle">Folders</span>
            <div class="section-label-actions" role="group" aria-label="Projects">
              <button
                type="button"
                class="icon ghost section-label-btn"
                id="btn-refresh-projects"
                data-i18n-title="projects.refresh"
                title="Refresh"
                aria-label="Refresh"
              >${icons.refresh(14)}</button>
            </div>
          </div>
          <div class="proj-search">
            <label class="proj-searchbox">${icons.search(13)}<input type="search" id="proj-search" data-i18n-placeholder="projects.import.search" data-i18n-aria-label="projects.import.search" aria-label="Search title or folder" placeholder="Search title or folder" autocomplete="off" spellcheck="false" /></label>
            <div class="proj-filter" id="proj-filter" role="radiogroup" data-i18n-aria-label="projects.import.filter" aria-label="Agent">
              <button type="button" role="radio" data-agent-filter="all" data-i18n="projects.import.filterAll">All</button>
              <button type="button" role="radio" data-agent-filter="claude" title="Claude" aria-label="Claude"><span class="claude-recent-dot" data-agent="claude"></span></button>
              <button type="button" role="radio" data-agent-filter="codex" title="Codex" aria-label="Codex"><span class="claude-recent-dot" data-agent="codex"></span></button>
              <button type="button" role="radio" data-agent-filter="gemini" title="Gemini" aria-label="Gemini"><span class="claude-recent-dot" data-agent="gemini"></span></button>
            </div>
          </div>
          <div class="claude-projects-rail" id="claude-projects-rail"></div>
          <form class="claude-wt-form hidden" id="claude-wt-form" autocomplete="off">
            <div class="claude-wt-head">
              <div class="claude-wt-repo" data-wt-repo></div>
              <button type="button" class="icon ghost" data-wt-cancel aria-label="Close">${icons.close(13)}</button>
            </div>
            <label class="claude-wt-field">
              <span data-i18n="projects.worktree.branch">Branch</span>
              <input type="text" data-wt-branch spellcheck="false" required />
            </label>
            <label class="claude-wt-field">
              <span data-i18n="projects.worktree.base">Base</span>
              <select data-wt-base></select>
            </label>
            <div class="claude-wt-preview" data-wt-preview></div>
            <div class="claude-wt-error" data-wt-error></div>
            <div class="claude-wt-actions">
              <button type="submit" class="primary" data-wt-submit data-i18n="projects.worktree.create">Create</button>
            </div>
          </form>
          <div class="section-label section-label-projects section-label-pipelines">
            <span data-i18n="pipeline.title">Spec review</span>
            <div class="section-label-actions" role="group">
              <button
                type="button"
                class="icon ghost section-label-btn"
                id="btn-pipeline-new"
                data-i18n-title="pipeline.new"
                title="New spec review"
                aria-label="New spec review"
              >${icons.plus(14)}</button>
            </div>
          </div>
          <div class="pipeline-list" id="pipeline-list"></div>
        </section>

        <section class="nav-view hidden" data-view="potomon">
          <div class="section-label"><span>포켓몬 대전</span></div>
          <p class="pt-side-hint" style="padding:8px 12px;font-size:12px;color:var(--text-2);line-height:1.6">
            접속자에게 1:1 로 도전하거나 들어온 도전을 받아 싸웁니다. 대전 서버는 연결 설정이 필요해요.
          </p>
        </section>

        <section class="nav-view hidden" data-view="flows">
          <div class="sidebar-tools sidebar-tools-split">
            <button class="primary" id="btn-new-flow">
              ${icons.flow(14)}
              <span data-i18n="sidebar.newFlow">New flow</span>
            </button>
            <button type="button" class="icon ghost" id="btn-paste-flow" data-i18n-title="flow.paste" title="Paste flow" aria-label="Paste flow">${icons.paste(15)}</button>
          </div>
          <div class="section-label section-label-hosts">
            <span data-i18n="sidebar.flows">Flows</span>
            <div class="section-label-actions" role="group" aria-label="Flow folders">
              <button
                type="button"
                class="icon ghost section-label-btn"
                id="btn-manage-flow-tags"
                data-i18n-title="flowTag.manage"
                title="Manage tags"
                aria-label="Manage tags"
              >${icons.tag(14)}</button>
              <button
                type="button"
                class="icon ghost section-label-btn"
                id="btn-add-flow-folder"
                data-i18n-title="sidebar.addFolder"
                title="New folder"
                aria-label="New folder"
              >${icons.folderPlus(14)}</button>
              <button
                type="button"
                class="icon ghost section-label-btn"
                id="btn-collapse-flow-folders"
                data-i18n-title="sidebar.collapseFolders"
                title="Collapse folders"
                aria-label="Collapse folders"
              >${icons.foldVertical(14)}</button>
            </div>
          </div>
          <div class="flow-tag-filter hidden" id="flow-tag-filter" role="group" data-i18n-aria-label="flowTag.filter" aria-label="Filter by tag"></div>
          <div class="flow-list-empty" id="flow-list-empty" data-i18n="sidebar.flowsEmpty">No saved flows yet</div>
          <div class="flow-list-empty hidden" id="flow-list-nomatch"></div>
          <ul class="flow-list" id="flow-list"></ul>
        </section>

        <section class="nav-view hidden" data-view="automations" id="automations-host"></section>

        <section class="nav-view hidden" data-view="journal">
          <div class="sidebar-tools journal-tools">
            <button class="primary" id="btn-new-journal">
              ${icons.notebook(14)}
              <span data-i18n="sidebar.journalNew">New memo</span>
            </button>
            <label class="files-filter-wrap">
              <span class="files-filter-ico">${icons.search(12)}</span>
              <input class="files-filter" id="journal-search" type="search" data-i18n-placeholder="journal.search" placeholder="Search memos" />
            </label>
          </div>
          <div class="section-label section-label-hosts">
            <span data-i18n="journal.list">Memos</span>
            <div class="section-label-actions" role="group" aria-label="Journal">
              <button
                type="button"
                class="icon ghost section-label-btn"
                id="btn-journal-folder"
                data-i18n-title="journal.folderNew"
                title="New folder"
                aria-label="New folder"
              >${icons.folderPlus(14)}</button>
              <button
                type="button"
                class="icon ghost section-label-btn"
                id="btn-journal-select"
                data-i18n-title="journal.summarizeSelected"
                title="Summarize selection"
                aria-label="Summarize selection"
              >${icons.sparkles(14)}</button>
            </div>
          </div>
          <div class="journal-list-empty" id="journal-list-empty" data-i18n="journal.listEmpty">No memos yet</div>
          <div class="journal-list" id="journal-list"></div>
        </section>

        <section class="nav-view hidden" data-view="team" id="team-list-host"></section>
        <section class="nav-view hidden" data-view="inbox" id="inbox-list-host"></section>
        <section class="nav-view hidden" data-view="tasks"><div class="ho-bar hidden" id="tasks-env"></div><div class="tk-env" id="tasks-list-host"></div></section>

        <section class="nav-view hidden" data-view="meetings">
          <div class="sidebar-tools">
            <button class="primary" id="btn-new-meeting">
              ${icons.mic(14)}
              <span data-i18n="sidebar.meeting">Start meeting</span>
            </button>
          </div>
          <div class="section-label"><span data-i18n="meeting.list">Meetings</span></div>
          <div class="meeting-list-empty" id="meeting-list-empty" data-i18n="meeting.listEmpty">No meetings yet</div>
          <ul class="meeting-list" id="meeting-list"></ul>
        </section>

        <section class="nav-view hidden" data-view="files">
          <div class="files-panel" id="files-panel">
            <div class="files-split">
              <section class="files-pane" data-scope="server">
                <button type="button" class="files-pane-head" data-collapse-toggle data-i18n-title="files.collapse" title="Collapse">
                  <span class="files-pane-chevron" aria-hidden="true">${icons.chevronDown(12)}</span>
                  <span class="files-pane-title" data-i18n="files.server">Server</span>
                  <span class="files-pane-host"></span>
                </button>
                <div class="files-pane-body">
                  <div class="files-pane-body-inner">
                    <div class="files-pathbar">
                      <button type="button" class="icon ghost files-back" data-path-back data-i18n-title="files.up" title="Go up" aria-label="Go up" disabled>${icons.back(16)}</button>
                      <nav class="files-path" aria-label="Path"></nav>
                      <button type="button" class="icon ghost files-act" data-show-hidden data-i18n-title="files.showHidden" title="Show hidden files" aria-pressed="false">${icons.eye(13)}</button>
                      <button type="button" class="icon ghost files-act" data-refresh data-i18n-title="files.refresh" title="Refresh">${icons.refresh(13)}</button>
                      <button type="button" class="icon ghost files-act" data-collapse-all data-i18n-title="files.collapseAll" title="Collapse all folders">${icons.collapseAll(13)}</button>
                    </div>
                    <div class="files-tree"></div>
                    <div class="files-empty" data-i18n="files.serverEmpty">Connect an SSH session to browse the server</div>
                  </div>
                </div>
              </section>
              <section class="files-pane" data-scope="local">
                <button type="button" class="files-pane-head" data-collapse-toggle data-i18n-title="files.collapse" title="Collapse">
                  <span class="files-pane-chevron" aria-hidden="true">${icons.chevronDown(12)}</span>
                  <span class="files-pane-title" data-i18n="files.local">This computer</span>
                  <span class="files-pane-host"></span>
                </button>
                <div class="files-pane-body">
                  <div class="files-pane-body-inner">
                    <div class="files-pathbar">
                      <button type="button" class="icon ghost files-back" data-path-back data-i18n-title="files.up" title="Go up" aria-label="Go up" disabled>${icons.back(16)}</button>
                      <nav class="files-path" aria-label="Path"></nav>
                      <button type="button" class="icon ghost files-act" data-show-hidden data-i18n-title="files.showHidden" title="Show hidden files" aria-pressed="false">${icons.eye(13)}</button>
                      <button type="button" class="icon ghost files-act" data-refresh data-i18n-title="files.refresh" title="Refresh">${icons.refresh(13)}</button>
                      <button type="button" class="icon ghost files-act" data-collapse-all data-i18n-title="files.collapseAll" title="Collapse all folders">${icons.collapseAll(13)}</button>
                      <button type="button" class="icon ghost files-open-folder" data-open-folder data-i18n-title="files.openFolder" title="Open folder" aria-label="Open folder">${icons.folderOpen(13)}</button>
                    </div>
                    <div class="files-tree"></div>
                    <div class="files-empty hidden"></div>
                  </div>
                </div>
              </section>
            </div>
          </div>
        </section>

      </aside>

      <div
        class="col-split"
        id="split-sidebar"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
      ></div>

      <section class="main">
        <div class="pj-dock hidden" id="project-dock"></div>
        <div class="main-stage" id="main-stage">
          <div class="editor-pane hidden" id="editor-pane"></div>
          <div class="main-split hidden" id="main-split" role="separator" aria-orientation="horizontal"></div>
          <div class="tv-bar hidden" id="task-view-bar"></div>
          <div class="tv-stage hidden" id="task-view-stage"></div>
          <div class="board-stage" id="board-stage"></div>
          <div class="potomon-stage hidden" id="potomon-stage"></div>
          <div class="inbox-stage hidden" id="inbox-stage"></div>
          <div class="inbox-stage git-stage" id="git-stage"></div>
          <div class="inbox-stage task-stage" id="task-stage"></div>
          <div class="inbox-stage task-stage hidden" id="team-stage"></div>
          <div class="meeting-stage hidden" id="meeting-stage">
            <div class="meeting-stage-empty" id="meeting-stage-empty">
              <div class="meeting-stage-empty-ico">${icons.mic(28)}</div>
              <p data-i18n="meeting.stageEmpty">Start a meeting from the sidebar</p>
            </div>
            <div class="meeting-stage-host" id="meeting-stage-host"></div>
          </div>
        </div>
      </section>
    </div>
  </div>
  <div class="toast-host" id="toast-host" aria-live="polite"></div>
  <div class="potomon-invite-toast" id="potomon-invite-toast" hidden role="alertdialog" aria-live="assertive">
    <div class="potomon-invite-toast-title" data-invite-title></div>
    <div class="potomon-invite-toast-meta">
      <span data-invite-size></span>
      <span class="potomon-invite-toast-count" data-invite-count></span>
    </div>
    <div class="potomon-invite-toast-actions">
      <button type="button" class="ghost" data-invite-decline>거절</button>
      <button type="button" class="primary" data-invite-accept>수락</button>
    </div>
  </div>

  <div
    class="modal-backdrop hidden"
    id="modal-settings"
    role="dialog"
    aria-modal="true"
    aria-labelledby="settings-title"
  >
    <div class="modal is-framed modal-settings">
      <aside class="settings-side">
        <h2 id="settings-title" data-i18n="settings.title">Settings</h2>
        <nav class="settings-side-nav" aria-label="Settings">
          <button type="button" class="settings-side-item is-active" data-settings-cat="general">
            <span data-i18n="settings.cat.general">General</span>
          </button>
          <button type="button" class="settings-side-item" data-settings-cat="board">
            <span data-i18n="settings.cat.board">Board</span>
          </button>
          <button type="button" class="settings-side-item" data-settings-cat="inbox">
            <span>수신함</span>
          </button>
          <button type="button" class="settings-side-item" data-settings-cat="tasks">
            <span data-i18n="task.set.title">AI team</span>
          </button>
          <button type="button" class="settings-side-item" data-settings-cat="issues">
            <span data-i18n="ext.set.title">External issues</span>
          </button>
          <button type="button" class="settings-side-item" data-settings-cat="hosts">
            <span data-i18n="settings.cat.hosts">Other computers</span>
          </button>
          <button type="button" class="settings-side-item" data-settings-cat="mobile">
            <span data-i18n="settings.cat.mobile">Phone</span>
          </button>
          ${/* Screen Recording and Accessibility are switches of macOS: on Windows there is nothing to set. */ api.platform === "win32" ? "" : `<button type="button" class="settings-side-item" data-settings-cat="permissions">
            <span data-i18n="settings.cat.permissions">Permissions</span>
          </button>`}
          <button type="button" class="settings-side-item" data-settings-cat="updates">
            <span data-i18n="settings.cat.updates">Updates</span>
          </button>
          <button type="button" class="settings-side-item" data-settings-cat="help">
            <span data-i18n="settings.cat.help">Help &amp; feedback</span>
          </button>
        </nav>
      </aside>
      <button
        type="button"
        class="ghost settings-close"
        id="btn-settings-close"
        data-i18n-title="settings.close"
        title="Close"
        aria-label="Close"
      >${icons.close(14)}</button>
      <div class="settings-body">
        <h3 class="settings-page" id="settings-page"></h3>
        <div class="settings-pane" data-settings-pane="general">
          <div class="form-grid settings-form">
            <label>
              <span data-i18n="settings.language">Language</span>
              <select id="settings-locale">
                <option value="ko">한국어</option>
                <option value="en">English</option>
              </select>
            </label>
            <label class="settings-shell hidden" id="settings-shell-row" hidden>
              <span data-i18n="settings.localShell">Local terminal</span>
              <select id="settings-local-shell">
                <option value="powershell" data-i18n="settings.shell.powershell">PowerShell</option>
                <option value="cmd" data-i18n="settings.shell.cmd">Command Prompt</option>
                <option value="gitbash" data-i18n="settings.shell.gitbash">Git Bash</option>
              </select>
              <span class="settings-hint" data-i18n="settings.localShellHint"
                >Applies to newly opened local terminals.</span
              >
            </label>
            <div class="settings-backup-block" id="settings-backup-block">
              <label
                class="settings-toggle-row"
                for="settings-journal-backup"
                id="settings-journal-backup-row"
              >
                <span class="settings-toggle-copy">
                  <span data-i18n="settings.journalBackup">Journal backup</span>
                  <span
                    class="settings-hint"
                    data-i18n="settings.journalBackupHint"
                    >Copies memos to iCloud, Drive, or a folder you choose. No encryption.</span
                  >
                </span>
                <span class="settings-switch">
                  <input
                    type="checkbox"
                    id="settings-journal-backup"
                    class="settings-toggle"
                  />
                  <span class="settings-switch-track" aria-hidden="true"></span>
                </span>
              </label>
              <div
                class="settings-backup-controls"
                id="settings-backup-controls"
                hidden
              >
                <div class="settings-backup-path-row">
                  <p class="settings-backup-path" id="settings-backup-path"></p>
                  <div class="settings-backup-actions">
                    <button
                      type="button"
                      class="ghost"
                      id="btn-backup-pick"
                      data-i18n="settings.journalBackupPick"
                    >
                      Choose folder
                    </button>
                    <button
                      type="button"
                      class="ghost"
                      id="btn-backup-open"
                      data-i18n="settings.journalBackupOpen"
                    >
                      Open
                    </button>
                  </div>
                </div>
                <p class="settings-hint" id="settings-backup-last"></p>
                <div class="settings-backup-actions">
                  <button
                    type="button"
                    class="primary"
                    id="btn-backup-now"
                    data-i18n="settings.journalBackupNow"
                  >
                    Back up now
                  </button>
                </div>
                <div class="settings-backup-list-wrap">
                  <span
                    class="settings-backup-list-label"
                    data-i18n="settings.journalBackupList"
                    >Recent backups</span
                  >
                  <ul class="settings-backup-list" id="settings-backup-list"></ul>
                  <p
                    class="settings-hint settings-backup-empty"
                    id="settings-backup-empty"
                    data-i18n="settings.journalBackupEmpty"
                    hidden
                  >
                    No backups yet.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="settings-pane hidden" data-settings-pane="board">
          <div class="form-grid settings-form">
            <label class="settings-board-size" id="settings-board-size-row">
              <span data-i18n="settings.boardSize">Board size</span>
              <select id="settings-board-size">
                <option value="auto" data-i18n="settings.boardSizeAuto">Auto · grows with cards</option>
                <option value="s" data-i18n="settings.boardSizeS">Small · 1800×1200</option>
                <option value="m" data-i18n="settings.boardSizeM">Medium · 2400×1600</option>
                <option value="l" data-i18n="settings.boardSizeL">Large · 3000×2000</option>
                <option value="xl" data-i18n="settings.boardSizeXl">Extra large · 3600×2400</option>
                <option value="2xl" data-i18n="settings.boardSize2xl">2XL · 4800×3200</option>
                <option value="3xl" data-i18n="settings.boardSize3xl">3XL · 6000×4000</option>
              </select>
              <span class="settings-hint" id="settings-board-size-hint" data-i18n="settings.boardSizeHint"
                >Auto grows the board as cards move out (up to 6000×4000).</span
              >
            </label>
            <div class="settings-theme-block">
              <label class="settings-board-theme" id="settings-board-theme-row">
                <span data-i18n="settings.boardTheme">Board theme</span>
                <select id="settings-board-theme">
                  <option value="off" data-i18n="settings.boardThemeOff">Off</option>
                  <option value="christmas" data-i18n="settings.boardThemeChristmas">Christmas snow</option>
                  <option value="autumn" data-i18n="settings.boardThemeAutumn">Autumn leaves</option>
                  <option value="sakura" data-i18n="settings.boardThemeSakura">Cherry blossoms</option>
                  <option value="rain" data-i18n="settings.boardThemeRain">Rain</option>
                  <option value="fireflies" data-i18n="settings.boardThemeFireflies">Fireflies</option>
                </select>
                <span class="settings-hint" id="settings-board-theme-hint" data-i18n="settings.boardThemeHintOff"
                  >Seasonal overlays for the board. Pick one theme at a time.</span
                >
              </label>
              <div class="settings-snow-controls" id="settings-board-theme-controls" hidden>
                <label class="settings-snow-slider" for="settings-theme-amount">
                  <span class="settings-snow-slider-label" data-i18n="settings.themeAmount">Amount</span>
                  <div class="settings-snow-slider-track">
                    <span class="settings-snow-end low" aria-hidden="true">···</span>
                    <input
                      type="range"
                      id="settings-theme-amount"
                      min="0"
                      max="100"
                      step="1"
                      value="55"
                    />
                    <span class="settings-snow-end high" aria-hidden="true">••••</span>
                  </div>
                </label>
                <label class="settings-snow-slider" for="settings-theme-speed">
                  <span class="settings-snow-slider-label" data-i18n="settings.themeSpeed">Speed</span>
                  <div class="settings-snow-slider-track">
                    <span class="settings-snow-end low" aria-hidden="true">›</span>
                    <input
                      type="range"
                      id="settings-theme-speed"
                      min="0"
                      max="100"
                      step="1"
                      value="50"
                    />
                    <span class="settings-snow-end high" aria-hidden="true">»</span>
                  </div>
                </label>
                <label
                  class="settings-toggle-row settings-snow-smooth"
                  for="settings-snow-smooth"
                  id="settings-snow-smooth-row"
                  hidden
                >
                  <span class="settings-toggle-copy">
                    <span data-i18n="settings.christmasSnowSmooth">Smoother (uses more CPU)</span>
                  </span>
                  <span class="settings-switch">
                    <input
                      type="checkbox"
                      id="settings-snow-smooth"
                      class="settings-toggle"
                    />
                    <span class="settings-switch-track" aria-hidden="true"></span>
                  </span>
                </label>
                <button
                  type="button"
                  class="settings-snow-clear"
                  id="btn-clear-theme"
                  data-i18n="settings.themeClear"
                >
                  Clear overlay
                </button>
              </div>
            </div>
          </div>
        </div>

        <div class="settings-pane hidden" data-settings-pane="inbox" id="settings-inbox"></div>
        <div class="settings-pane hidden" data-settings-pane="tasks" id="settings-tasks"></div>
        <div class="settings-pane hidden" data-settings-pane="issues" id="settings-issues"></div>
        <div class="settings-pane hidden sp-help" data-settings-pane="hosts" id="settings-hosts"></div>
        <div class="settings-pane hidden sp-help" data-settings-pane="mobile" id="settings-mobile"></div>
        <div class="settings-pane hidden sp-help" data-settings-pane="help" id="settings-help"></div>

        <div class="settings-pane hidden" data-settings-pane="permissions">
          <div class="settings-about" id="settings-perms"></div>
        </div>

        <div class="settings-pane hidden" data-settings-pane="updates">
          <div class="settings-about" id="settings-about">
            <div class="settings-update-row">
              <div class="settings-about-head">
                <span class="settings-about-label" data-i18n="settings.about">Version</span>
                <p class="settings-version" id="settings-version"></p>
                <p
                  class="settings-update-status"
                  id="settings-update-status"
                  aria-live="polite"
                ></p>
              </div>
              <div class="settings-about-actions">
                <button
                  type="button"
                  class="settings-update-check"
                  id="btn-check-update"
                  data-i18n="settings.checkUpdate"
                >
                  Check for updates
                </button>
                <button
                  type="button"
                  class="primary settings-update-go hidden"
                  id="btn-go-update"
                  data-i18n="update.download"
                >
                  Update
                </button>
              </div>
            </div>
            <p class="settings-hint settings-update-lead" data-i18n="settings.updateLead">
              Drift checks GitHub Releases for updates. Install when a newer build is available.
            </p>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div
    class="modal-backdrop hidden"
    id="modal-shortcuts"
    role="dialog"
    aria-modal="true"
    aria-labelledby="shortcuts-title"
  >
    <div class="modal is-framed modal-shortcuts">
      <header class="shortcuts-head">
        <div class="shortcuts-head-copy">
          <h2 id="shortcuts-title" data-i18n="shortcuts.title">Keyboard shortcuts</h2>
          <p class="lead" data-i18n="shortcuts.lead">
            Shortcuts for Drift. Menu items stay in sync with this list.
          </p>
        </div>
        <button
          type="button"
          class="ghost shortcuts-close"
          id="btn-shortcuts-close"
          data-i18n-title="shortcuts.close"
          title="Close"
          aria-label="Close"
        >${icons.close(14)}</button>
      </header>
      <input
        type="search"
        id="shortcuts-filter"
        class="shortcuts-filter"
        data-i18n-placeholder="shortcuts.filter"
        placeholder="Filter shortcuts"
        autocomplete="off"
        spellcheck="false"
      />
      <div class="shortcuts-list" id="shortcuts-list"></div>
    </div>
  </div>

  <div class="modal-backdrop hidden" id="modal-ssh">
    <div class="modal modal-ssh">
      <header class="ssh-modal-head">
        <h2 id="ssh-modal-title" data-i18n="ssh.title">SSH session</h2>
      </header>
      <input type="hidden" id="ssh-edit-id" value="" />
      <section class="ssh-section">
        <div class="form-grid two">
          <label>
            <span class="field-label"
              ><span data-i18n="ssh.name">Name</span
              ><abbr class="req" data-i18n-title="ssh.required" title="Required">*</abbr></span
            >
            <input id="ssh-name" placeholder="prod-gpu" required autocomplete="off" />
          </label>
          <label>
            <span class="field-label"
              ><span data-i18n="ssh.host">Host</span
              ><abbr class="req" data-i18n-title="ssh.required" title="Required">*</abbr></span
            >
            <input id="ssh-host" placeholder="192.168.1.10" required autocomplete="off" />
          </label>
          <label>
            <span class="field-label"
              ><span data-i18n="ssh.user">User</span
              ><abbr class="req" data-i18n-title="ssh.required" title="Required">*</abbr></span
            >
            <input id="ssh-user" placeholder="ubuntu" required autocomplete="off" />
          </label>
          <label>
            <span class="field-label" data-i18n="ssh.port">Port</span>
            <input id="ssh-port" type="number" placeholder="22" autocomplete="off" />
          </label>
        </div>
        <div class="ssh-password-field">
          <span class="field-label"
            ><span data-i18n="ssh.password">Password</span
            ><abbr class="req" data-i18n-title="ssh.required" title="Required">*</abbr></span
          >
          <div class="ssh-password-row" id="ssh-password-unset">
            <input
              id="ssh-password"
              type="password"
              autocomplete="new-password"
              spellcheck="false"
              required
              data-i18n-placeholder="ssh.passwordPlaceholder"
              placeholder="Stored encrypted on this device"
            />
            <button
              type="button"
              class="primary settings-key-save hidden"
              id="btn-ssh-password-save"
              data-i18n="ssh.passwordSave"
            >Save</button>
          </div>
          <div class="ssh-password-row hidden" id="ssh-password-set">
            <button
              type="button"
              class="settings-key-clear"
              id="btn-ssh-password-clear"
              data-i18n-title="ssh.passwordClear"
              title="Delete"
            >
              <span class="settings-key-clear-idle" data-i18n="ssh.passwordSaved">Saved</span>
              <span class="settings-key-clear-hover" data-i18n="ssh.passwordClear">Delete</span>
            </button>
          </div>
        </div>
      </section>
      <details class="ssh-fold" id="ssh-advanced">
        <summary data-i18n="ssh.advanced">Advanced</summary>
        <div class="form-grid ssh-fold-body">
          <label><span data-i18n="ssh.dir">Start dir</span> <input id="ssh-dir" placeholder="/home/ubuntu" /></label>
          <label><span data-i18n="ssh.jump">ProxyJump</span> <input id="ssh-jump" placeholder="bastion" /></label>
        </div>
      </details>
      <div class="actions">
        <button class="ghost" id="btn-cancel-ssh" data-i18n="ssh.cancel">Cancel</button>
        <button class="primary" id="btn-save-ssh" data-i18n="ssh.save">Save session</button>
      </div>
    </div>
  </div>

`;

const els = {
  sessionList: document.getElementById("session-list")!,
  sessionEmpty: document.getElementById("session-empty")!,
  boardStage: document.getElementById("board-stage")!,
  meetingStage: document.getElementById("meeting-stage")!,
  potomonStage: document.getElementById("potomon-stage")!,
  meetingStageHost: document.getElementById("meeting-stage-host")!,
  meetingStageEmpty: document.getElementById("meeting-stage-empty")!,
  meetingList: document.getElementById("meeting-list")!,
  meetingListEmpty: document.getElementById("meeting-list-empty")!,
  journalList: document.getElementById("journal-list")!,
  journalSearch: document.getElementById("journal-search") as HTMLInputElement,
  journalListEmpty: document.getElementById("journal-list-empty")!,
  flowList: document.getElementById("flow-list")!,
  flowListEmpty: document.getElementById("flow-list-empty")!,
  flowListNoMatch: document.getElementById("flow-list-nomatch")!,
  flowTagFilter: document.getElementById("flow-tag-filter")!,
  stripCrew: document.getElementById("strip-crew") as HTMLElement,
  stripCpu: document.getElementById("strip-cpu")!,
  stripCpuLabel: document.getElementById("strip-cpu-label")!,
  stripCpuBar: document.getElementById("strip-cpu-bar")!,
  stripCpuVal: document.getElementById("strip-cpu-val")!,
  stripMemBar: document.getElementById("strip-mem-bar")!,
  stripMemVal: document.getElementById("strip-mem-val")!,
  stripDisk: document.getElementById("strip-disk")!,
  stripDiskBar: document.getElementById("strip-disk-bar")!,
  stripDiskVal: document.getElementById("strip-disk-val")!,
  stripGpu: document.getElementById("strip-gpu")!,
  stripGpuBar: document.getElementById("strip-gpu-bar")!,
  stripGpuVal: document.getElementById("strip-gpu-val")!,
  stripClaude5h: document.getElementById("strip-claude-5h")!,
  stripClaude5hBar: document.getElementById("strip-claude-5h-bar")!,
  stripClaude5hVal: document.getElementById("strip-claude-5h-val")!,
  stripClaude7d: document.getElementById("strip-claude-7d")!,
  stripClaude7dBar: document.getElementById("strip-claude-7d-bar")!,
  stripClaude7dVal: document.getElementById("strip-claude-7d-val")!,
  modalSsh: document.getElementById("modal-ssh")!,
  modalSettings: document.getElementById("modal-settings")!,
  btnSettingsClose: document.getElementById(
    "btn-settings-close"
  ) as HTMLButtonElement,
  modalShortcuts: document.getElementById("modal-shortcuts")!,
  shortcutsList: document.getElementById("shortcuts-list")!,
  shortcutsFilter: document.getElementById(
    "shortcuts-filter"
  ) as HTMLInputElement,
  btnShortcutsClose: document.getElementById(
    "btn-shortcuts-close"
  ) as HTMLButtonElement,
  settingsLocale: document.getElementById("settings-locale") as HTMLSelectElement,
  settingsShellRow: document.getElementById("settings-shell-row") as HTMLElement,
  settingsLocalShell: document.getElementById(
    "settings-local-shell"
  ) as HTMLSelectElement,
  settingsBoardSize: document.getElementById(
    "settings-board-size"
  ) as HTMLSelectElement,
  settingsJournalBackup: document.getElementById(
    "settings-journal-backup"
  ) as HTMLInputElement,
  settingsBackupControls: document.getElementById(
    "settings-backup-controls"
  ) as HTMLElement,
  settingsBackupPath: document.getElementById(
    "settings-backup-path"
  ) as HTMLElement,
  settingsBackupLast: document.getElementById(
    "settings-backup-last"
  ) as HTMLElement,
  settingsBackupList: document.getElementById(
    "settings-backup-list"
  ) as HTMLUListElement,
  settingsBackupEmpty: document.getElementById(
    "settings-backup-empty"
  ) as HTMLElement,
  btnBackupPick: document.getElementById(
    "btn-backup-pick"
  ) as HTMLButtonElement,
  btnBackupOpen: document.getElementById(
    "btn-backup-open"
  ) as HTMLButtonElement,
  btnBackupNow: document.getElementById("btn-backup-now") as HTMLButtonElement,
  settingsBoardTheme: document.getElementById(
    "settings-board-theme"
  ) as HTMLSelectElement,
  settingsBoardThemeHint: document.getElementById(
    "settings-board-theme-hint"
  ) as HTMLElement,
  settingsBoardThemeControls: document.getElementById(
    "settings-board-theme-controls"
  ) as HTMLElement,
  settingsThemeAmount: document.getElementById(
    "settings-theme-amount"
  ) as HTMLInputElement,
  settingsThemeSpeed: document.getElementById(
    "settings-theme-speed"
  ) as HTMLInputElement,
  settingsSnowSmoothRow: document.getElementById(
    "settings-snow-smooth-row"
  ) as HTMLElement,
  settingsSnowSmooth: document.getElementById(
    "settings-snow-smooth"
  ) as HTMLInputElement,
  btnClearTheme: document.getElementById(
    "btn-clear-theme"
  ) as HTMLButtonElement,
  settingsAbout: document.getElementById("settings-about") as HTMLElement,
  settingsVersion: document.getElementById("settings-version") as HTMLElement,
  settingsUpdateStatus: document.getElementById(
    "settings-update-status"
  ) as HTMLElement,
  btnCheckUpdate: document.getElementById(
    "btn-check-update"
  ) as HTMLButtonElement,
  btnGoUpdate: document.getElementById("btn-go-update") as HTMLButtonElement,
};

/** Memo sidebar; created before the board so restored journal cards can load. */
const journal = createJournalSidebar({
  api,
  els,
  getBoard: () => board,
  getLocale: () => state.locale,
  getActiveNav: () => activeNav,
  setNav: (id) => setNav(id),
});
let boardSaveTimer: number | undefined;
let board!: BoardPane;
let verifyGate: VerifyGate | null = null;
let subagentDeps!: SubagentFlowDeps;

function scheduleBoardSave(): void {
  if (boardSaveTimer != null) window.clearTimeout(boardSaveTimer);
  boardSaveTimer = window.setTimeout(() => {
    boardSaveTimer = undefined;
    void api.saveBoard(board.toPersisted());
  }, 400);
}

async function syncLocalShellSettingsVisibility(): Promise<void> {
  try {
    const info = await api.listLocalShells();
    const onWindows = info.platform === "win32";
    els.settingsShellRow.classList.toggle("hidden", !onWindows);
    els.settingsShellRow.hidden = !onWindows;
    if (onWindows) {
      els.settingsLocalShell.value = state.localShell;
      for (const opt of Array.from(els.settingsLocalShell.options)) {
        const match = info.shells.find((s) => s.id === opt.value);
        if (!match) continue;
        opt.disabled = !match.available;
        if (!match.available && opt.selected) {
          els.settingsLocalShell.value = "powershell";
        }
      }
    }
  } catch {
    els.settingsShellRow.classList.add("hidden");
    els.settingsShellRow.hidden = true;
  }
}

type SettingsUpdateUi = {
  status: "idle" | "checking" | "latest" | "available" | "dev" | "manual" | "off" | "error";
  latestVersion: string;
  error: string;
  update: {
    version: string;
    currentVersion: string;
    releaseName?: string | null;
    releaseNotes?: string | null;
  } | null;
};

let settingsUpdateUi: SettingsUpdateUi = {
  status: "idle",
  latestVersion: "",
  error: "",
  update: null,
};

function renderSettingsVersion(): void {
  const el = els.settingsVersion;
  if (!state.appVersion) {
    el.textContent = t("settings.versionUnknown");
    els.settingsUpdateStatus.textContent = "";
    els.btnGoUpdate.classList.add("hidden");
    return;
  }
  el.textContent = state.appPackaged
    ? t("settings.version", { version: state.appVersion })
    : t("settings.versionDev", { version: state.appVersion });
  renderSettingsUpdateUi();
}

function renderSettingsUpdateUi(): void {
  const status = els.settingsUpdateStatus;
  const checkBtn = els.btnCheckUpdate;
  const goBtn = els.btnGoUpdate;
  const checking = settingsUpdateUi.status === "checking";
  checkBtn.disabled = checking || !state.appPackaged;
  checkBtn.textContent = checking
    ? t("settings.checkingUpdate")
    : t("settings.checkUpdate");

  switch (settingsUpdateUi.status) {
    case "idle":
    case "dev":
      status.textContent = "";
      goBtn.classList.add("hidden");
      break;
    case "manual":
    case "off":
      status.textContent = t(settingsUpdateUi.status === "off" ? "settings.updateOff" : "settings.updateManual");
      goBtn.classList.add("hidden");
      break;
    case "checking":
      status.textContent = t("settings.checkingUpdate");
      goBtn.classList.add("hidden");
      break;
    case "latest":
      status.textContent = t("settings.upToDate");
      goBtn.classList.add("hidden");
      break;
    case "available": {
      const bar = updateBar.state();
      const mine = bar.version === settingsUpdateUi.latestVersion;
      if (mine && bar.phase === "downloading") {
        status.textContent = t("update.downloading", { percent: String(bar.percent) });
        goBtn.classList.add("hidden");
      } else if (mine && bar.phase === "ready") {
        status.textContent = t("update.ready");
        goBtn.classList.remove("hidden");
        goBtn.textContent = t("update.install");
      } else {
        status.textContent = mine && bar.phase === "error"
          ? t("update.error", { error: bar.error })
          : t("settings.updateAvailable", { version: settingsUpdateUi.latestVersion });
        goBtn.classList.remove("hidden");
        goBtn.textContent = t("update.download");
      }
      break;
    }
    case "error":
      status.textContent = t("update.error", {
        error: settingsUpdateUi.error || "unknown",
      });
      goBtn.classList.add("hidden");
      break;
  }
}

async function checkSettingsUpdate(): Promise<void> {
  settingsUpdateUi = {
    ...settingsUpdateUi,
    status: "checking",
    error: "",
  };
  renderSettingsUpdateUi();
  try {
    const result = await api.checkForUpdate();
    if (!result.ok) {
      settingsUpdateUi = {
        status: result.reason,
        latestVersion: "",
        error: result.message ?? result.reason,
        update: null,
      };
      renderSettingsUpdateUi();
      return;
    }
    const latest = result.versionInfo ?? "";
    const newer = !!latest && latest !== state.appVersion;
    if (newer) {
      const update =
        result.update ??
        ({
          version: latest,
          currentVersion: state.appVersion,
          releaseNotes: null,
        } as const);
      settingsUpdateUi = {
        status: "available",
        latestVersion: update.version,
        error: "",
        update,
      };
      updateBar.start(update, { shown: true });
    } else {
      settingsUpdateUi = {
        status: "latest",
        latestVersion: latest || state.appVersion,
        error: "",
        update: null,
      };
    }
  } catch (err) {
    settingsUpdateUi = {
      status: "error",
      latestVersion: "",
      error: err instanceof Error ? err.message : String(err),
      update: null,
    };
  }
  renderSettingsUpdateUi();
}

function applyUiLocale(): void {
  applyDomI18n(document);
  refreshStatusStrip();
  els.settingsLocale.value = state.locale;
  if (!els.settingsShellRow.hidden) {
    els.settingsLocalShell.value = state.localShell;
  }
  els.settingsBoardSize.value = state.boardSize;
  syncJournalBackupChrome();
  syncBoardThemeUi();
  renderSettingsVersion();
  if (!els.modalShortcuts.classList.contains("hidden")) {
    renderShortcutsPanel(els.shortcutsFilter.value);
  }
  if (board) {
    applyDomI18n(board.root);
    if (broadcastOn) syncBroadcastChrome();
  }
  updateSessionEmpty();
  board?.syncEmpty();
  tasksUi?.relabel();
  issuesSettings?.relabel();
  teamPane?.relabel();
  supportUi?.relabel();
  mobileUi?.show();
  hostsUi?.relabel();
  showProjects();
}

async function applyLocale(next: AppLocale): Promise<void> {
  state.locale = next;
  setLocale(next);
  await api.setLocale(next);
  applyUiLocale();
  renderCodexStrip();
}

const SSH_FOLDERS_KEY = "drift.sshFolders";
const SSH_FOLDERS_COLLAPSED_KEY = "drift.sshFoldersCollapsed";
const SESSION_DND_TYPE = "application/x-drift-session-id";
const FOLDER_DND_TYPE = "application/x-drift-folder-name";

function normalizeFolderName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

function folderKey(name: string): string {
  return name.toLocaleLowerCase("en");
}

function loadStoredFolderNames(): string[] {
  try {
    const raw = localStorage.getItem(SSH_FOLDERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const name = normalizeFolderName(item);
      if (!name) continue;
      const key = folderKey(name);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
    return out;
  } catch {
    return [];
  }
}

function saveStoredFolderNames(names: string[]): void {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = normalizeFolderName(raw);
    if (!name) continue;
    const key = folderKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  // Preserve caller order — folders can be reordered by drag.
  try {
    localStorage.setItem(SSH_FOLDERS_KEY, JSON.stringify(out));
  } catch {
    /* ignore quota */
  }
}

function mergedFolderNames(sessions: SavedSession[]): string[] {
  const names = loadStoredFolderNames();
  const seen = new Set(names.map(folderKey));
  let changed = false;
  for (const s of sessions) {
    const name = normalizeFolderName(s.folder ?? "");
    if (!name) continue;
    const key = folderKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
    changed = true;
  }
  if (changed) saveStoredFolderNames(names);
  return names;
}

function clearFolderReorderMarks(): void {
  for (const el of els.sessionList.querySelectorAll(".session-folder")) {
    el.classList.remove("is-drop-before", "is-drop-after", "is-dragging");
  }
}

function reorderSshFolder(
  from: string,
  to: string,
  place: "before" | "after"
): void {
  if (folderKey(from) === folderKey(to)) return;
  const names = mergedFolderNames(state.sessions);
  const fromIdx = names.findIndex((n) => folderKey(n) === folderKey(from));
  if (fromIdx < 0) return;
  const [item] = names.splice(fromIdx, 1);
  if (!item) return;
  let insertAt = names.findIndex((n) => folderKey(n) === folderKey(to));
  if (insertAt < 0) return;
  if (place === "after") insertAt += 1;
  names.splice(insertAt, 0, item);
  saveStoredFolderNames(names);
  void refreshSessions();
}

function loadCollapsedFolders(): Set<string> {
  try {
    const raw = localStorage.getItem(SSH_FOLDERS_COLLAPSED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed
        .filter((x): x is string => typeof x === "string")
        .map((x) => folderKey(x))
    );
  } catch {
    return new Set();
  }
}

function saveCollapsedFolders(keys: Set<string>): void {
  try {
    localStorage.setItem(
      SSH_FOLDERS_COLLAPSED_KEY,
      JSON.stringify([...keys])
    );
  } catch {
    /* ignore */
  }
}

function isFolderCollapsed(name: string): boolean {
  return loadCollapsedFolders().has(folderKey(name));
}

function setFolderCollapsed(name: string, collapsed: boolean): void {
  const keys = loadCollapsedFolders();
  const key = folderKey(name);
  if (collapsed) keys.add(key);
  else keys.delete(key);
  saveCollapsedFolders(keys);
}

function findFolderName(
  names: string[],
  needle: string
): string | undefined {
  const key = folderKey(needle);
  return names.find((n) => folderKey(n) === key);
}

function sessionSaveInput(
  session: SavedSession,
  patch: Partial<SavedSession> = {}
): Omit<SavedSession, "id" | "createdAt" | "updatedAt"> & { id?: string } {
  const next = { ...session, ...patch };
  return {
    id: next.id,
    name: next.name,
    folder: next.folder,
    host: next.host,
    user: next.user,
    port: next.port,
    identityFile: next.identityFile,
    authorizedKeyIdentity: next.authorizedKeyIdentity,
    proxyJump: next.proxyJump,
    startDir: next.startDir,
    sshConfigHost: next.sshConfigHost,
  };
}

async function setSessionFolder(
  session: SavedSession,
  folder: string | undefined
): Promise<void> {
  const next = folder ? normalizeFolderName(folder) || undefined : undefined;
  const prev = normalizeFolderName(session.folder ?? "") || undefined;
  if (prev === next) return;
  await api.saveSession(sessionSaveInput(session, { folder: next }));
  await refreshSessions();
}

function updateSessionEmpty(): void {
  const hasFolders = loadStoredFolderNames().length > 0;
  const hasContent = state.sessions.length > 0 || hasFolders;
  els.sessionEmpty.classList.toggle("hidden", hasContent);
}

let homeDirCache = "";

function formatBytesShort(n: number): string {
  if (n < 1024 ** 2) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

const stripCrew = mountCrew(els.stripCrew, {
  getSessions: () =>
    board
      .getCards()
      .filter((c): c is ClaudeCard => c.kind === "claude")
      .map((c) => ({
        id: c.id,
        title: c.title || basenamePath(c.cwd) || "Claude",
        agent: c.agent ?? "claude",
        // A finished session keeps cheering until the user looks at it.
        status: c.agentStatus === "done" && !board.isUnseenDone(c.id) ? "idle" : crewStateOf(c.agentStatus),
      })),
  onSelect: (id) => {
    // 보드가 가려진 화면(회의)에서만 세션 탭으로 돌아온다. 그 밖의 탭은 그대로 둔다.
    if (activeNav === "meetings") setNav("sessions");
    board.focusCard(id);
  },
  label: (s) => `${s.title} · ${t(`crew.${s.status}`)}`,
  moreLabel: (n) => t("crew.more", { n: String(n) }),
});

function crewStateOf(status: string | undefined): CrewState {
  return status === "running"
    ? "run"
    : status === "waiting"
      ? "wait"
      : status === "done"
        ? "done"
        : status === "error"
          ? "err"
          : "idle";
}

let metricsInFlight = false;

function setMetricWarn(el: HTMLElement, hot: boolean): void {
  el.classList.toggle("hot", hot);
}

type ClaudeStripUsage = {
  fiveHour?: { usedPercent: number; resetsAt?: number };
  sevenDay?: { usedPercent: number; resetsAt?: number };
  updatedAt: number;
  /** True when values came from disk / last session, not a live statusline tick. */
  fromCache?: boolean;
};

let claudeStripUsage: ClaudeStripUsage | null = null;

function pruneClaudeStripWindow(
  window: { usedPercent: number; resetsAt?: number } | undefined
): { usedPercent: number; resetsAt?: number } | undefined {
  if (!window) return undefined;
  if (
    typeof window.resetsAt === "number" &&
    Number.isFinite(window.resetsAt) &&
    window.resetsAt * 1000 <= Date.now()
  ) {
    return undefined;
  }
  return window;
}

function applyClaudeStripUsage(
  next: {
    fiveHour?: { usedPercent: number; resetsAt?: number };
    sevenDay?: { usedPercent: number; resetsAt?: number };
    updatedAt?: number;
  },
  opts?: { fromCache?: boolean; preferNewer?: boolean }
): void {
  const fiveHour = pruneClaudeStripWindow(next.fiveHour);
  const sevenDay = pruneClaudeStripWindow(next.sevenDay);
  if (!fiveHour && !sevenDay) return;
  if (
    opts?.preferNewer &&
    claudeStripUsage &&
    typeof next.updatedAt === "number" &&
    next.updatedAt < claudeStripUsage.updatedAt
  ) {
    return;
  }
  claudeStripUsage = {
    fiveHour: fiveHour ?? claudeStripUsage?.fiveHour,
    sevenDay: sevenDay ?? claudeStripUsage?.sevenDay,
    updatedAt: next.updatedAt ?? Date.now(),
    fromCache: opts?.fromCache === true,
  };
  claudeStripUsage.fiveHour = pruneClaudeStripWindow(claudeStripUsage.fiveHour);
  claudeStripUsage.sevenDay = pruneClaudeStripWindow(claudeStripUsage.sevenDay);
  if (!claudeStripUsage.fiveHour && !claudeStripUsage.sevenDay) {
    claudeStripUsage = null;
  }
}

function seedClaudeStripFromFocusedCard(): void {
  if (claudeStripUsage?.fiveHour || claudeStripUsage?.sevenDay) return;
  const focus = board.getFocus();
  if (focus?.kind !== "claude") return;
  const card = board.findCard(focus.cardId);
  if (!card || card.kind !== "claude" || !card.usage) return;
  applyClaudeStripUsage(
    {
      fiveHour: card.usage.fiveHour,
      sevenDay: card.usage.sevenDay,
      updatedAt: card.usage.updatedAt,
    },
    { fromCache: true }
  );
}

const CLAUDE_FIVE_HOUR_SEC = 5 * 3600;
const CLAUDE_SEVEN_DAY_SEC = 7 * 86_400;

/** How far into its window the plan is, and whether the current burn rate empties it before reset. */
function claudePaceInfo(
  w: { usedPercent: number; resetsAt?: number },
  windowSec: number
): { elapsedPct: number; exhaustMin?: number } | null {
  if (typeof w.resetsAt !== "number") return null;
  const elapsedSec = windowSec - (w.resetsAt - Date.now() / 1000);
  const frac = elapsedSec / windowSec;
  // Too early in the window the rate is noise; past the window the data is stale.
  if (!(frac >= 0.05 && frac <= 1)) return null;
  const used = Math.max(0, Math.min(100, w.usedPercent));
  const leftSec = w.resetsAt - Date.now() / 1000;
  const exhaustSec = used > 0 ? ((100 - used) / used) * elapsedSec : Infinity;
  return {
    elapsedPct: frac * 100,
    exhaustMin: exhaustSec < leftSec ? Math.max(1, Math.round(exhaustSec / 60)) : undefined,
  };
}

/** One plan-usage meter in the top strip (Claude 5h / Wk, Codex windows). */
function paintStripUsage(
  root: HTMLElement,
  bar: HTMLElement,
  val: HTMLElement,
  window: { usedPercent: number; resetsAt?: number } | undefined,
  windowSec: number
): void {
  const tick = root.querySelector<HTMLElement>(".strip-pace");
  if (!window) {
    val.textContent = "—";
    bar.style.width = "4%";
    tick?.classList.remove("on");
    setMetricWarn(root, false);
    return;
  }
  const used = Math.max(0, Math.min(100, Math.round(window.usedPercent)));
  const left = Math.max(0, 100 - used);
  // Remaining headroom: the number and the bar fill both mean "what's left".
  val.textContent = `${left}%`;
  bar.style.width = `${Math.max(4, left)}%`;
  setMetricWarn(root, used >= 85);
  // Pace tick: where the bar would end if usage were spread evenly over the window.
  const pace = claudePaceInfo(window, windowSec);
  if (tick && pace) {
    tick.style.left = `${Math.max(0, Math.min(100, 100 - pace.elapsedPct))}%`;
    tick.classList.add("on");
  } else {
    tick?.classList.remove("on");
  }
}

// ── Codex plan usage (from its session logs; refreshed after Codex turns) ──
type CodexUsage = NonNullable<Awaited<ReturnType<typeof api.getCodexUsage>>>;
let codexUsage: CodexUsage | null = null;
let codexUsageLoading = false;
const CODEX_RECENT_MS = 24 * 3600_000;

function hasCodexCard(): boolean {
  return board.getCards().some((c) => c.kind === "claude" && c.agent === "codex");
}

async function loadCodexUsage(): Promise<void> {
  if (codexUsageLoading) return;
  codexUsageLoading = true;
  try {
    codexUsage = await api.getCodexUsage();
  } catch {
    /* keep the last value */
  } finally {
    codexUsageLoading = false;
  }
  renderCodexStrip();
}

/** Label for a Codex limit window: 5h / weekly / monthly (free plan), else its length. */
function codexWindowLabel(minutes: number): string {
  if (minutes <= 360) return t("claude.usage.fiveHour");
  if (minutes === 7 * 1440) return t("claude.usage.sevenDay");
  if (minutes >= 28 * 1440 && minutes <= 31 * 1440) return t("strip.codexMonth");
  return minutes % 1440 === 0 ? `${minutes / 1440}d` : `${Math.round(minutes / 60)}h`;
}

/** Shown while a Codex card is on the board or Codex was used in the last day. */
function renderCodexStrip(): void {
  const host = document.getElementById("strip-codex");
  if (!host) return;
  const recent = codexUsage && Date.now() - codexUsage.updatedAt < CODEX_RECENT_MS;
  if (!hasCodexCard() && !recent) {
    if (claudePopAnchor && host.contains(claudePopAnchor)) closeClaudeUsagePop();
    host.classList.add("hidden");
    host.replaceChildren();
    return;
  }
  host.classList.remove("hidden");
  // Re-rendering replaces the buttons, so an open popover has to move to the new one.
  const openMinutes =
    claudePopAnchor && host.contains(claudePopAnchor) ? claudePopAnchor.dataset.codexMinutes : undefined;
  const nowSec = Date.now() / 1000;
  // A window whose reset already passed says nothing about now.
  const windows = (codexUsage?.windows ?? []).map((w) =>
    typeof w.resetsAt === "number" && w.resetsAt < nowSec ? { ...w, stale: true } : { ...w, stale: false }
  );
  const shown = windows.length ? windows : [{ usedPercent: 0, windowMinutes: 300, stale: true }];
  host.replaceChildren(
    ...shown.map((w, i) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "strip-metric strip-claude-btn strip-codex-metric";
      el.dataset.codexMinutes = String(w.windowMinutes);
      el.setAttribute("aria-haspopup", "dialog");
      el.setAttribute("aria-expanded", "false");
      el.innerHTML = `${i === 0 ? `<span class="strip-metric-ico">${icons.terminal(13)}</span>` : ""}<span class="strip-metric-label"></span><span class="strip-bar"><span></span><i class="strip-pace"></i></span><span class="strip-metric-val"></span>`;
      const label = codexWindowLabel(w.windowMinutes);
      (el.querySelector(".strip-metric-label") as HTMLElement).textContent = label;
      paintStripUsage(
        el,
        el.querySelector(".strip-bar > span") as HTMLElement,
        el.querySelector(".strip-metric-val") as HTMLElement,
        w.stale ? undefined : w,
        w.windowMinutes * 60
      );
      const reset =
        !w.stale && typeof w.resetsAt === "number"
          ? formatClaudeResetAt(w.resetsAt).when
          : "";
      el.title = reset
        ? t("strip.codexTitleReset", { window: label, reset })
        : t("strip.codexTitle", { window: label });
      el.setAttribute("aria-label", el.title);
      el.addEventListener("click", () => {
        if (claudePopAnchor === el) closeClaudeUsagePop();
        else openClaudeUsagePop(el);
      });
      return el;
    })
  );
  if (openMinutes !== undefined) {
    const next = host.querySelector<HTMLElement>(`[data-codex-minutes="${openMinutes}"]`);
    if (next) openClaudeUsagePop(next);
    else closeClaudeUsagePop();
  }
}

function refreshClaudeStripUsage(): void {
  // Plan headroom is account-wide: show it everywhere once usage has been received.
  // A focused Claude card (with no data yet) still shows the "—" placeholder.
  const focus = board.getFocus();
  const claudeFocused = focus?.kind === "claude";
  seedClaudeStripFromFocusedCard();
  const usage = claudeStripUsage
    ? {
        ...claudeStripUsage,
        fiveHour: pruneClaudeStripWindow(claudeStripUsage.fiveHour),
        sevenDay: pruneClaudeStripWindow(claudeStripUsage.sevenDay),
      }
    : null;
  if (usage && !usage.fiveHour && !usage.sevenDay) {
    claudeStripUsage = null;
  }
  if (!claudeFocused && !claudeStripUsage) {
    els.stripClaude5h.classList.add("hidden");
    els.stripClaude7d.classList.add("hidden");
    if (!claudePopAnchor?.dataset.codexMinutes) closeClaudeUsagePop();
    return;
  }
  els.stripClaude5h.classList.remove("hidden");
  els.stripClaude7d.classList.remove("hidden");

  const paint = paintStripUsage;

  paint(
    els.stripClaude5h,
    els.stripClaude5hBar,
    els.stripClaude5hVal,
    usage?.fiveHour,
    CLAUDE_FIVE_HOUR_SEC
  );
  paint(
    els.stripClaude7d,
    els.stripClaude7dBar,
    els.stripClaude7dVal,
    usage?.sevenDay,
    CLAUDE_SEVEN_DAY_SEC
  );
  claudePopData = usage;
  if (claudePopAnchor) renderClaudeUsagePop();
}

// ── Usage popover: click a Claude or Codex meter in the strip → when that window resets ──
type ClaudePopWindow = { usedPercent: number; resetsAt?: number } | undefined;
let claudePopData: { fiveHour?: ClaudePopWindow; sevenDay?: ClaudePopWindow; fromCache?: boolean } | null = null;
let claudePopAnchor: HTMLElement | null = null;
let claudePopTimer: number | null = null;
const claudePop = document.createElement("div");
claudePop.id = "strip-claude-pop";
claudePop.className = "strip-claude-pop hidden";
claudePop.setAttribute("role", "dialog");
document.body.appendChild(claudePop);

function formatClaudeResetAt(resetsAt: number): { when: string; left: string } {
  const at = new Date(resetsAt * 1000);
  const now = new Date();
  const hm = at.toLocaleTimeString(getLocale() === "ko" ? "ko-KR" : "en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
  const dayDiff = Math.round(
    (new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() -
      new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000
  );
  const day =
    dayDiff === 0 ? t("claude.usage.today")
    : dayDiff === 1 ? t("claude.usage.tomorrow")
    : at.toLocaleDateString(getLocale() === "ko" ? "ko-KR" : "en-US", { month: "numeric", day: "numeric", weekday: "short" });
  const mins = Math.max(0, Math.round((at.getTime() - now.getTime()) / 60_000));
  const left = mins <= 0 ? t("claude.usage.resetSoon") : formatClaudeInMins(mins);
  return { when: `${day} ${hm}`, left };
}

function formatClaudeInMins(mins: number): string {
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  return d > 0 ? t("claude.usage.inDH", { d: String(d), h: String(h) })
    : h > 0 ? t("claude.usage.inHM", { h: String(h), m: String(m) })
    : t("claude.usage.inM", { m: String(m) });
}

/** The limit window behind the meter the popover is open on. */
function usagePopTarget(): { w: ClaudePopWindow; windowSec: number; pendingTip: string; cached: boolean } {
  const minutes = Number(claudePopAnchor?.dataset.codexMinutes);
  if (minutes > 0) {
    const found = codexUsage?.windows.find((c) => c.windowMinutes === minutes);
    const stale = typeof found?.resetsAt === "number" && found.resetsAt * 1000 < Date.now();
    return {
      w: stale ? undefined : found,
      windowSec: minutes * 60,
      pendingTip: t("strip.codexTitle", { window: codexWindowLabel(minutes) }),
      cached: false,
    };
  }
  const weekly = claudePopAnchor === els.stripClaude7d;
  return {
    w: weekly ? claudePopData?.sevenDay : claudePopData?.fiveHour,
    windowSec: weekly ? CLAUDE_SEVEN_DAY_SEC : CLAUDE_FIVE_HOUR_SEC,
    pendingTip: t("strip.claudePendingTip"),
    cached: !!claudePopData?.fromCache,
  };
}

function renderClaudeUsagePop(): void {
  const { w, windowSec, pendingTip, cached } = usagePopTarget();
  const reset = w?.resetsAt ? formatClaudeResetAt(w.resetsAt) : null;
  const pace = w ? claudePaceInfo(w, windowSec) : null;
  const paceHtml = pace
    ? pace.exhaustMin != null
      ? `<div class="scp-pace is-fast">${escapeHtml(t("claude.usage.paceFast", { t: formatClaudeInMins(pace.exhaustMin) }))}</div>`
      : `<div class="scp-pace">${escapeHtml(t("claude.usage.paceOk"))}</div>`
    : "";
  claudePop.innerHTML =
    (reset
      ? `<div class="scp-when">${escapeHtml(reset.when)}</div><div class="scp-left">${escapeHtml(reset.left)}</div>${paceHtml}`
      : `<div class="scp-note">${escapeHtml(w ? t("claude.usage.resetUnknown") : pendingTip)}</div>`) +
    (w && cached ? `<div class="scp-note">${escapeHtml(t("strip.claudeCachedTip"))}</div>` : "");
  positionClaudeUsagePop();
}

function positionClaudeUsagePop(): void {
  if (!claudePopAnchor) return;
  const r = claudePopAnchor.getBoundingClientRect();
  const w = claudePop.offsetWidth;
  const left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
  claudePop.style.left = `${left}px`;
  claudePop.style.top = `${r.bottom + 6}px`;
}

function openClaudeUsagePop(anchor: HTMLElement): void {
  claudePopAnchor?.setAttribute("aria-expanded", "false");
  claudePopAnchor = anchor;
  anchor.setAttribute("aria-expanded", "true");
  claudePop.setAttribute("aria-label", anchor.getAttribute("aria-label") || "");
  claudePop.classList.remove("hidden");
  renderClaudeUsagePop();
  if (claudePopTimer == null) claudePopTimer = window.setInterval(renderClaudeUsagePop, 30_000);
}

function closeClaudeUsagePop(): void {
  if (!claudePopAnchor) return;
  claudePopAnchor.setAttribute("aria-expanded", "false");
  claudePopAnchor = null;
  claudePop.classList.add("hidden");
  if (claudePopTimer != null) { window.clearInterval(claudePopTimer); claudePopTimer = null; }
}

for (const btn of [els.stripClaude5h, els.stripClaude7d]) {
  btn.addEventListener("click", () => {
    if (claudePopAnchor === btn) closeClaudeUsagePop();
    else openClaudeUsagePop(btn);
  });
}
document.addEventListener("pointerdown", (e) => {
  if (!claudePopAnchor) return;
  const target = e.target as Node;
  if (claudePop.contains(target) || els.stripClaude5h.contains(target) || els.stripClaude7d.contains(target)) return;
  if (document.getElementById("strip-codex")?.contains(target)) return;
  closeClaudeUsagePop();
}, true);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && claudePopAnchor) { closeClaudeUsagePop(); }
});
window.addEventListener("resize", positionClaudeUsagePop);
window.addEventListener("blur", closeClaudeUsagePop);

async function loadClaudeUsageCache(): Promise<void> {
  try {
    const cached = await api.getClaudeUsageCache();
    if (!cached) return;
    applyClaudeStripUsage(cached, { fromCache: true });
    refreshClaudeStripUsage();
  } catch {
    /* ignore */
  }
}

async function refreshStripMetrics(): Promise<void> {
  if (metricsInFlight) return;
  metricsInFlight = true;
  try {
    const active = state.activeTabId
      ? state.tabs.get(state.activeTabId)
      : undefined;
    const m = active
      ? await api.getTabMetrics(active.id)
      : await api.getLocalMetrics();
    const ssh = m.source === "ssh";
    els.stripCpuLabel.textContent = ssh ? t("strip.load") : t("strip.cpu");
    els.stripCpu.title = ssh ? t("strip.loadTitle") : t("strip.cpuTitle");
    if (ssh && m.load1 != null) {
      els.stripCpuVal.textContent = m.load1.toFixed(2);
      els.stripCpuVal.title = `${m.cpuPct}% · ${m.cores} cores`;
    } else {
      els.stripCpuVal.textContent = `${m.cpuPct}%`;
      els.stripCpuVal.title = "";
    }
    els.stripCpuBar.style.width = `${Math.max(4, m.cpuPct)}%`;
    setMetricWarn(els.stripCpu, m.cpuPct >= 85);

    const freePct = m.memTotalBytes
      ? Math.round((m.memFreeBytes / m.memTotalBytes) * 100)
      : 0;
    els.stripMemVal.textContent = m.memTotalBytes
      ? formatBytesShort(m.memFreeBytes)
      : "—";
    els.stripMemBar.style.width = `${Math.max(4, freePct)}%`;
    els.stripMemVal.title = m.memTotalBytes
      ? `${formatBytesShort(m.memUsedBytes)} / ${formatBytesShort(m.memTotalBytes)}`
      : m.error || "";
    setMetricWarn(
      document.getElementById("strip-mem")!,
      freePct > 0 && freePct <= 15
    );

    els.stripDiskVal.textContent = m.diskTotalBytes
      ? `${m.diskUsedPct}%`
      : "—";
    els.stripDiskBar.style.width = `${Math.max(4, m.diskUsedPct)}%`;
    els.stripDisk.title = m.diskTotalBytes
      ? `${t("strip.diskTitle")} (${m.diskMount}): ${formatBytesShort(m.diskUsedBytes)} / ${formatBytesShort(m.diskTotalBytes)}`
      : t("strip.diskTitle");
    setMetricWarn(els.stripDisk, m.diskUsedPct >= 85);

    const hasGpu = m.gpuPct != null;
    els.stripGpu.classList.toggle("hidden", !hasGpu);
    if (hasGpu) {
      const pct = m.gpuPct ?? 0;
      els.stripGpuVal.textContent = `${pct}%`;
      els.stripGpuBar.style.width = `${Math.max(4, pct)}%`;
      const bits = [m.gpuName, m.gpuMemPct != null ? `VRAM ${m.gpuMemPct}%` : ""]
        .filter(Boolean)
        .join(" · ");
      els.stripGpu.title = bits || t("strip.gpuTitle");
      setMetricWarn(els.stripGpu, pct >= 90 || (m.gpuMemPct ?? 0) >= 90);
    }
  } catch {
    /* ignore */
  } finally {
    metricsInFlight = false;
  }
}

function refreshStatusStrip(): void {
  stripCrew.refresh();
  refreshClaudeStripUsage();
}

function sshFormEls() {
  return {
    editId: document.getElementById("ssh-edit-id") as HTMLInputElement,
    name: document.getElementById("ssh-name") as HTMLInputElement,
    host: document.getElementById("ssh-host") as HTMLInputElement,
    user: document.getElementById("ssh-user") as HTMLInputElement,
    port: document.getElementById("ssh-port") as HTMLInputElement,
    password: document.getElementById("ssh-password") as HTMLInputElement,
    passwordUnset: document.getElementById("ssh-password-unset")!,
    passwordSet: document.getElementById("ssh-password-set")!,
    passwordSave: document.getElementById(
      "btn-ssh-password-save"
    ) as HTMLButtonElement,
    passwordClear: document.getElementById(
      "btn-ssh-password-clear"
    ) as HTMLButtonElement,
    jump: document.getElementById("ssh-jump") as HTMLInputElement,
    dir: document.getElementById("ssh-dir") as HTMLInputElement,
    advanced: document.getElementById("ssh-advanced") as HTMLDetailsElement,
    title: document.getElementById("ssh-modal-title")!,
    save: document.getElementById("btn-save-ssh")!,
  };
}

/** True when the open SSH modal already has an encrypted password on disk. */
let sshModalHasPassword = false;

function syncSshPasswordUi(hasSaved: boolean): void {
  const form = sshFormEls();
  const editing = Boolean(form.editId.value.trim());
  sshModalHasPassword = hasSaved;
  form.passwordUnset.classList.toggle("hidden", hasSaved);
  form.passwordSet.classList.toggle("hidden", !hasSaved);
  form.password.required = !hasSaved;
  // Edit: save password immediately via the inline button (like settings API key).
  // Add: password is saved with the bottom session Save.
  form.passwordSave.classList.toggle("hidden", hasSaved || !editing);
  if (hasSaved) form.password.value = "";
}

async function openSshModal(session?: SavedSession): Promise<void> {
  const form = sshFormEls();
  const editing = Boolean(session?.id);
  form.editId.value = session?.id ?? "";
  form.name.value = session?.name ?? "";
  form.host.value = session?.host ?? "";
  form.user.value = session?.user ?? "";
  form.port.value =
    session?.port && session.port !== 22 ? String(session.port) : "";
  form.password.value = "";
  form.jump.value = session?.proxyJump ?? "";
  form.dir.value = session?.startDir ?? "";
  form.advanced.open = Boolean(form.jump.value || form.dir.value);
  form.title.textContent = editing ? t("ssh.editTitle") : t("ssh.title");
  form.title.dataset.i18n = editing ? "ssh.editTitle" : "ssh.title";
  form.save.textContent = editing ? t("ssh.saveEdit") : t("ssh.save");
  form.save.dataset.i18n = editing ? "ssh.saveEdit" : "ssh.save";
  syncSshPasswordUi(false);
  els.modalSsh.classList.remove("hidden");
  if (session?.id) {
    const status = await api.getSshPasswordStatus(session.id);
    if (form.editId.value === session.id) {
      syncSshPasswordUi(status.hasPassword);
    }
  }
  requestAnimationFrame(() => {
    if (!form.name.value.trim()) form.name.focus();
    else if (!sshModalHasPassword) form.password.focus();
    else form.name.focus();
  });
}

function closeSshModal(): void {
  els.modalSsh.classList.add("hidden");
  const form = sshFormEls();
  form.editId.value = "";
  form.password.value = "";
  form.advanced.open = false;
  syncSshPasswordUi(false);
}

function createSessionListItem(s: SavedSession): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "session-item";
  li.draggable = true;
  li.dataset.sessionId = s.id;
  const open = document.createElement("button");
  open.className = "row";
  open.type = "button";
  const hostMeta = `${s.user}@${s.host}${s.port && s.port !== 22 ? `:${s.port}` : ""}`;
  open.innerHTML = `<strong title="${escapeHtml(s.name)}">${escapeHtml(s.name)}</strong><span class="meta" title="${escapeHtml(hostMeta)}">${escapeHtml(hostMeta)}</span>`;
  open.onclick = () => void openSsh(s.id);
  const actions = document.createElement("div");
  actions.className = "session-actions";
  const edit = document.createElement("button");
  edit.className = "session-action ghost";
  edit.type = "button";
  edit.title = t("ssh.edit");
  edit.setAttribute("aria-label", `${t("ssh.edit")} ${s.name}`);
  edit.innerHTML = icons.pencil(14);
  edit.onclick = (e) => {
    e.stopPropagation();
    void openSshModal(s);
  };
  const del = document.createElement("button");
  del.className = "session-action ghost";
  del.type = "button";
  del.title = t("ssh.delete");
  del.setAttribute("aria-label", `${t("ssh.delete")} ${s.name}`);
  del.innerHTML = icons.trash(14);
  del.onclick = async (e) => {
    e.stopPropagation();
    await api.deleteSession(s.id);
    await refreshSessions();
  };
  actions.append(edit, del);
  li.append(open, actions);

  li.addEventListener("dragstart", (e) => {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData(SESSION_DND_TYPE, s.id);
    e.dataTransfer.setData("text/plain", s.id);
    e.dataTransfer.effectAllowed = "move";
    li.classList.add("is-dragging");
    els.sessionList.classList.add("is-dragging-session");
  });
  li.addEventListener("dragend", () => {
    li.classList.remove("is-dragging");
    els.sessionList.classList.remove("is-dragging-session");
    els.sessionList.classList.remove("is-drop-ungrouped");
    for (const el of els.sessionList.querySelectorAll(".is-drop-target")) {
      el.classList.remove("is-drop-target");
    }
    clearFolderReorderMarks();
  });

  return li;
}

let sessionListDropWired = false;

function wireFolderDropTarget(
  el: HTMLElement,
  folder: string | undefined
): void {
  el.addEventListener("dragover", (e) => {
    if (!els.sessionList.classList.contains("is-dragging-session")) return;
    e.preventDefault();
    // Folder targets must stop bubbling so the root list does not also
    // highlight as the ungrouped drop zone.
    if (folder) e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    if (folder) {
      el.classList.add("is-drop-target");
      els.sessionList.classList.remove("is-drop-ungrouped");
    } else {
      els.sessionList.classList.add("is-drop-ungrouped");
    }
  });
  el.addEventListener("dragleave", (e) => {
    const related = e.relatedTarget as Node | null;
    if (related && el.contains(related)) return;
    el.classList.remove("is-drop-target");
    if (!folder) els.sessionList.classList.remove("is-drop-ungrouped");
  });
  el.addEventListener("drop", (e) => {
    if (!els.sessionList.classList.contains("is-dragging-session")) return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.remove("is-drop-target");
    els.sessionList.classList.remove("is-drop-ungrouped");
    const id =
      e.dataTransfer?.getData(SESSION_DND_TYPE) ||
      e.dataTransfer?.getData("text/plain");
    if (!id) return;
    const session = state.sessions.find((s) => s.id === id);
    if (!session) return;
    void setSessionFolder(session, folder);
  });
}

function createFolderElement(
  folderName: string,
  sessions: SavedSession[]
): HTMLLIElement {
  const collapsed = isFolderCollapsed(folderName);
  const li = document.createElement("li");
  li.className = `session-folder${collapsed ? " is-collapsed" : ""}`;
  li.dataset.folder = folderName;
  li.draggable = true;
  wireFolderDropTarget(li, folderName);

  li.addEventListener("dragstart", (e) => {
    // Nested host rows own their own drag; ignore those here.
    if ((e.target as HTMLElement | null)?.closest?.(".session-item")) return;
    if (!e.dataTransfer) return;
    e.dataTransfer.setData(FOLDER_DND_TYPE, folderName);
    e.dataTransfer.setData("text/plain", folderName);
    e.dataTransfer.effectAllowed = "move";
    li.classList.add("is-dragging");
    els.sessionList.classList.add("is-dragging-folder");
  });
  li.addEventListener("dragend", () => {
    li.classList.remove("is-dragging");
    els.sessionList.classList.remove("is-dragging-folder");
    clearFolderReorderMarks();
  });

  const head = document.createElement("div");
  head.className = "session-folder-head";

  li.addEventListener("dragover", (e) => {
    if (!els.sessionList.classList.contains("is-dragging-folder")) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    const rect = li.getBoundingClientRect();
    const before = e.clientY < rect.top + rect.height / 2;
    for (const other of els.sessionList.querySelectorAll(".session-folder")) {
      if (other === li) continue;
      other.classList.remove("is-drop-before", "is-drop-after");
    }
    li.classList.toggle("is-drop-before", before);
    li.classList.toggle("is-drop-after", !before);
  });
  li.addEventListener("dragleave", (e) => {
    if (!els.sessionList.classList.contains("is-dragging-folder")) return;
    const related = e.relatedTarget as Node | null;
    if (related && li.contains(related)) return;
    li.classList.remove("is-drop-before", "is-drop-after");
  });
  li.addEventListener("drop", (e) => {
    if (!els.sessionList.classList.contains("is-dragging-folder")) return;
    e.preventDefault();
    e.stopPropagation();
    const from =
      e.dataTransfer?.getData(FOLDER_DND_TYPE) ||
      e.dataTransfer?.getData("text/plain") ||
      "";
    const place = li.classList.contains("is-drop-before") ? "before" : "after";
    clearFolderReorderMarks();
    els.sessionList.classList.remove("is-dragging-folder");
    if (!from) return;
    reorderSshFolder(from, folderName, place);
  });

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "session-folder-toggle";
  toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
  toggle.innerHTML = `
    <span class="folder-chevron" aria-hidden="true">${icons.chevronDown(11)}</span>
    <span class="folder-ico" aria-hidden="true">${collapsed ? icons.folder(13) : icons.folderOpen(13)}</span>
    <span class="folder-name" title="${escapeHtml(folderName)}">${escapeHtml(folderName)}</span>
    <span class="folder-count">${sessions.length}</span>
  `;
  toggle.onclick = () => {
    const next = !isFolderCollapsed(folderName);
    setFolderCollapsed(folderName, next);
    void refreshSessions();
  };

  const actions = document.createElement("div");
  actions.className = "session-folder-actions";

  const openAll = document.createElement("button");
  openAll.type = "button";
  openAll.className = "session-action ghost";
  openAll.title = t("sidebar.folderOpenAll");
  openAll.setAttribute(
    "aria-label",
    `${t("sidebar.folderOpenAll")} ${folderName}`
  );
  openAll.innerHTML = icons.terminal(13);
  openAll.disabled = sessions.length === 0;
  openAll.onclick = (e) => {
    e.stopPropagation();
    void (async () => {
      for (const s of sessions) await openSsh(s.id);
    })();
  };

  const rename = document.createElement("button");
  rename.type = "button";
  rename.className = "session-action ghost";
  rename.title = t("sidebar.folderRename");
  rename.setAttribute(
    "aria-label",
    `${t("sidebar.folderRename")} ${folderName}`
  );
  rename.innerHTML = icons.pencil(13);
  rename.onclick = (e) => {
    e.stopPropagation();
    void renameSshFolder(folderName);
  };

  const del = document.createElement("button");
  del.type = "button";
  del.className = "session-action ghost";
  del.title = t("sidebar.folderDelete");
  del.setAttribute("aria-label", `${t("sidebar.folderDelete")} ${folderName}`);
  del.innerHTML = icons.trash(13);
  del.onclick = (e) => {
    e.stopPropagation();
    void deleteSshFolder(folderName);
  };

  actions.append(openAll, rename, del);
  head.append(toggle, actions);

  const list = document.createElement("ul");
  list.className = "session-folder-list";
  if (sessions.length === 0) {
    const empty = document.createElement("p");
    empty.className = "session-folder-empty";
    empty.textContent = t("sidebar.folderEmpty");
    list.append(empty);
  } else {
    for (const s of sessions) list.append(createSessionListItem(s));
  }

  li.append(head, list);
  return li;
}

async function createSshFolder(): Promise<void> {
  const raw = await askFsText({
    title: t("sidebar.folderNewTitle"),
    initial: "",
    okLabel: t("sidebar.folderCreate"),
    cancelLabel: t("files.dialogCancel"),
  });
  if (raw === null) return;
  const name = normalizeFolderName(raw);
  if (!name) {
    showToast(t("sidebar.folderNameRequired"), "info");
    return;
  }
  const folders = mergedFolderNames(state.sessions);
  if (findFolderName(folders, name)) {
    showToast(t("sidebar.folderExists"), "info");
    return;
  }
  folders.push(name);
  saveStoredFolderNames(folders);
  setFolderCollapsed(name, false);
  await refreshSessions();
}

async function renameSshFolder(from: string): Promise<void> {
  const raw = await askFsText({
    title: t("sidebar.folderRenameTitle"),
    initial: from,
    okLabel: t("sidebar.folderRename"),
    cancelLabel: t("files.dialogCancel"),
  });
  if (raw === null) return;
  const to = normalizeFolderName(raw);
  if (!to) {
    showToast(t("sidebar.folderNameRequired"), "info");
    return;
  }
  if (folderKey(to) === folderKey(from)) {
    // Same name ignoring case — still rewrite stored casing if changed.
    if (to === from) return;
  } else {
    const folders = mergedFolderNames(state.sessions);
    if (findFolderName(folders, to)) {
      showToast(t("sidebar.folderExists"), "info");
      return;
    }
  }

  const members = state.sessions.filter(
    (s) => folderKey(s.folder ?? "") === folderKey(from)
  );
  for (const s of members) {
    await api.saveSession(sessionSaveInput(s, { folder: to }));
  }

  const nextNames = loadStoredFolderNames().map((n) =>
    folderKey(n) === folderKey(from) ? to : n
  );
  if (!findFolderName(nextNames, to)) nextNames.push(to);
  saveStoredFolderNames(nextNames);

  const collapsed = loadCollapsedFolders();
  if (collapsed.delete(folderKey(from))) {
    collapsed.add(folderKey(to));
    saveCollapsedFolders(collapsed);
  }

  await refreshSessions();
}

async function deleteSshFolder(name: string): Promise<void> {
  const ok = await askFsConfirm({
    title: t("sidebar.folderDelete"),
    body: t("sidebar.folderDeleteConfirm"),
    okLabel: t("sidebar.folderDelete"),
    cancelLabel: t("files.dialogCancel"),
    danger: true,
  });
  if (!ok) return;

  const members = state.sessions.filter(
    (s) => folderKey(s.folder ?? "") === folderKey(name)
  );
  for (const s of members) {
    await api.saveSession(sessionSaveInput(s, { folder: undefined }));
  }

  saveStoredFolderNames(
    loadStoredFolderNames().filter((n) => folderKey(n) !== folderKey(name))
  );
  const collapsed = loadCollapsedFolders();
  collapsed.delete(folderKey(name));
  saveCollapsedFolders(collapsed);

  await refreshSessions();
}

async function refreshSessions(): Promise<void> {
  state.sessions = await api.getSessions();
  const folders = mergedFolderNames(state.sessions);
  els.sessionList.innerHTML = "";
  updateSessionEmpty();

  const byFolder = new Map<string, SavedSession[]>();
  for (const name of folders) byFolder.set(folderKey(name), []);
  const ungrouped: SavedSession[] = [];
  for (const s of state.sessions) {
    const name = normalizeFolderName(s.folder ?? "");
    if (!name) {
      ungrouped.push(s);
      continue;
    }
    const key = folderKey(name);
    const bucket = byFolder.get(key);
    if (bucket) bucket.push(s);
    else ungrouped.push(s);
  }

  for (const name of folders) {
    els.sessionList.append(
      createFolderElement(name, byFolder.get(folderKey(name)) ?? [])
    );
  }

  if (folders.length > 0 && ungrouped.length > 0) {
    const label = document.createElement("li");
    label.className = "session-ungrouped-label";
    label.textContent = t("sidebar.ungrouped");
    els.sessionList.append(label);
  }

  for (const s of ungrouped) {
    els.sessionList.append(createSessionListItem(s));
  }

  // Root list accepts drops → move to ungrouped.
  if (!sessionListDropWired) {
    wireFolderDropTarget(els.sessionList, undefined);
    sessionListDropWired = true;
  }
}

function remapPersistedTabIds(
  saved: BoardPersistedState,
  tabIdMap: Map<string, string>
): BoardPersistedState {
  if (tabIdMap.size === 0) return saved;
  return {
    ...saved,
    cards: saved.cards.map((c) => {
      if (c.kind === "artifact" && c.sourceTabId) {
        const next = tabIdMap.get(c.sourceTabId);
        return next ? { ...c, sourceTabId: next } : c;
      }
      return c;
    }),
  };
}

function restoreSavedBoardCards(
  saved: BoardPersistedState,
  tabIdMap: Map<string, string> = new Map()
): void {
  board.applyPersisted(
    remapPersistedTabIds(saved, tabIdMap),
    new Set(state.tabs.keys())
  );
  for (const card of board.getCards()) {
    if (card.kind !== "artifact") continue;
    void refreshArtifactCard(card.id);
  }
  for (const card of board.getCards()) {
    if (card.kind !== "journal") continue;
    void journal.hydrateJournalCard(card.id);
  }
}

/**
 * Reopen terminal cards after quit. Processes die with the app — we spawn
 * fresh shells (same cwd / SSH session) in the saved layout.
 * Returns oldTabId → newTabId for remapping artifacts.
 */
async function restoreSavedTerminals(
  saved: BoardPersistedState
): Promise<Map<string, string>> {
  const tabIdMap = new Map<string, string>();
  const terminals = saved.cards
    .filter((c): c is TerminalCard => c.kind === "terminal")
    .sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
  for (const raw of terminals) {
    const layout = {
      x: raw.x,
      y: raw.y,
      w: raw.w,
      h: raw.h,
      minimized: raw.minimized,
      z: raw.z,
    };
    let newTabId: string | null = null;
    if (raw.sshSessionId?.trim()) {
      newTabId = await openSsh(raw.sshSessionId.trim(), {
        title: raw.title,
        cardId: raw.id,
        layout,
        activate: false,
      });
    } else {
      newTabId = await openLocal({
        cwd: raw.cwd?.trim() || undefined,
        title: raw.title,
        cardId: raw.id,
        layout,
        activate: false,
      });
    }
    if (newTabId) tabIdMap.set(raw.tabId, newTabId);
  }
  return tabIdMap;
}

/** Terminal or Claude board card that owns this PTY tab. */
function ptyCardForTab(
  tabId: string
): TerminalCard | ClaudeCard | undefined {
  return board
    .getCards()
    .find(
      (c): c is TerminalCard | ClaudeCard =>
        (c.kind === "terminal" || c.kind === "claude") && c.tabId === tabId
    );
}

function isTabTerminalExpanded(tabId: string): boolean {
  const card = ptyCardForTab(tabId);
  return Boolean(card && !card.minimized);
}

function flowCardIsBusy(cardId: string): boolean {
  const card = board.findCard(cardId);
  if (!card || card.kind !== "flow") return false;
  return (
    card.runStatus === "running" ||
    card.runStatus === "waiting" ||
    Boolean(card.runId)
  );
}

async function terminalTabIsBusy(tabId: string): Promise<boolean> {
  try {
    return Boolean(await api.isTabBusy(tabId));
  } catch {
    return false;
  }
}

function closeFlowCard(cardId: string): void {
  if (flowCardIsBusy(cardId) && !window.confirm(t("close.confirmFlow"))) {
    return;
  }
  const card = board.findCard(cardId);
  if (card?.kind === "flow" && card.runId) {
    void api.abortFlow(card.runId);
  }
  board.removeCard(cardId);
  renderFlowList();
}

board = createBoardPane(els.boardStage, {
  onBoardSizeAutoGrow(size) {
    state.boardSize = size;
    els.settingsBoardSize.value = size;
    void api.setBoardSize(size);
    const dims = BOARD_SIZE_PRESETS[size as Exclude<BoardSizeId, "auto">];
    if (!dims) return;
    showToast(t("board.arrangeGrew", { size: `${dims.w}×${dims.h}` }), "info");
  },
  onOpenExternal(url: string) {
    void api.openExternal(url).then((res) => {
      if (!res.ok) showToast(t("files.openFolderFail"), "error");
    });
  },
  onCloseCard(cardId: string) {
    board.removeCard(cardId);
  },
  onFocus(focus: BoardFocus) {
    if (!focus || (focus.kind !== "claude" && focus.kind !== "terminal")) {
      projectsRail?.setActiveShown(false);
    }
    if (!focus) {
      filesFollowTabId = null;
      void syncFilesPanel();
      refreshStatusStrip();
      return;
    }
    if (focus.tabId) state.activeTabId = focus.tabId;
    if (
      focus.kind === "flow" ||
      focus.kind === "journal" ||
      focus.kind === "web"
    ) {
      filesFollowTabId = null;
      void syncFilesPanel();
    }
    if (focus.kind === "artifact" || focus.kind === "pdf") {
      void showFileCardInFiles(focus.cardId);
    }
    refreshStatusStrip();
    void refreshStripMetrics();
    // Files panel follows board terminal / Claude selection.
    if (
      (focus.kind === "terminal" || focus.kind === "claude") &&
      focus.tabId
    ) {
      filesFollowTabId = focus.tabId;
      void syncFilesPanel();
      const tab = state.tabs.get(focus.tabId);
      if (tab) {
        // Focus only — forced refit here was redrawing Claude mid-prompt
        // (glyphs jam then reflow; Ink rewrites the input line on SIGWINCH).
        // Real size changes still come from the host ResizeObserver.
        requestAnimationFrame(() => {
          tab.term.focus();
        });
      }
    }
    // Claude projects rail highlight follows the focused card cwd.
    if (focus.kind === "claude") {
      const card = board.findCard(focus.cardId);
      if (card?.kind === "claude" && card.cwd) {
        projectsRail?.setActiveCwd(card.cwd);
      }
    } else if (focus.kind === "terminal" && focus.tabId) {
      const cwd = tabCwds.get(focus.tabId);
      if (cwd) projectsRail?.setActiveCwd(cwd);
    }
  },
  onToggleMinimize(cardId) {
    const card = board.findCard(cardId);
    if (!card) return;
    if (
      card.kind === "artifact" ||
      card.kind === "journal" ||
      card.kind === "web" ||
      card.kind === "pdf"
    ) {
      board.setMinimized(cardId, !card.minimized);
      return;
    }
    if (card.kind !== "terminal" && card.kind !== "claude") return;
    const minimized = !card.minimized;
    board.setMinimized(cardId, minimized);
    if (minimized) removeBroadcastMember(card.tabId);
    if (!minimized) activateTab(card.tabId);
  },
  onTaskRender: (taskId, el) => tasksUi?.renderCard(taskId, el),
  onTaskOpen(taskId) {
    // The drawer shares its place with the team inbox and Git.
    if (activeNav === "inbox") setNav("sessions");
    tasksUi?.open(taskId);
  },
  getTaskFamilies: () => tasksUi?.families() ?? [],
  onCloseTerminal(tabId) {
    void closeTab(tabId);
  },
  onCloseFlow(cardId) {
    closeFlowCard(cardId);
  },
  onCloseFlowInspect(cardId) {
    board.removeCard(cardId);
  },
  onCloseArtifact(cardId) {
    board.removeCard(cardId);
  },
  onArtifactOpenEditor(cardId) {
    void openArtifactInEditor(cardId);
  },
  onArtifactRefresh(cardId) {
    void refreshArtifactCard(cardId);
  },
  onCloseJournal(cardId) {
    board.removeCard(cardId);
  },
  onJournalChange(cardId, patch, noteId) {
    return journal.persistJournalCard(cardId, patch, noteId);
  },
  onJournalSaveAsset(noteId, input) {
    return api.saveJournalAsset({ noteId, ...input });
  },
  onTerminalOverflowAction(tabId, action) {
    void handleTerminalOverflowAction(tabId, action);
  },
  getOpenInTargets() {
    void refreshOpenInEditors();
    return openInTargets();
  },
  onTerminalOpenIn(tabId, targetId) {
    void openTerminalCwdIn(tabId, targetId);
  },
  getTabCwd(tabId) {
    return tabCwds.get(tabId) || null;
  },
  onClaudeOverflowAction(cardId, action) {
    void handleClaudeOverflowAction(cardId, action);
  },
  onClaudeSetPermissionMode(cardId, mode) {
    void setClaudePermissionMode(cardId, mode);
  },
  onClaudeReadPermissionMode(cardId) {
    return syncClaudePermissionMode(cardId);
  },
  onClaudeSetModel(cardId, model) {
    void setClaudeModel(cardId, model);
  },
  onGeminiSetModel(cardId, model) {
    void setGeminiModel(cardId, model);
  },
  onClaudeSetEffort(cardId, effort) {
    void setClaudeEffort(cardId, effort);
  },
  onCodexSetModel(cardId, model, effort) {
    void setCodexModel(cardId, model, effort);
  },
  onClaudeInsertFiles(cardId, files) {
    void insertPathsIntoClaude(cardId, files);
  },
  pathForFile: (file) => api.getPathForFile(file),
  async ocrPdfPage(path, page, png) {
    const res = await api.ocrPdfPage({ path, page, png });
    return "lines" in res ? res.lines : null;
  },
  async readPdf(path) {
    const res = await api.readPdf(path);
    return "error" in res ? res : { data: res.data };
  },
  onDropPdfFiles(files, at) {
    absolutePathsFromFiles(files).forEach((path, i) => {
      board.addPdf({ path, x: at.x + i * 32, y: at.y + i * 32, activate: true });
    });
  },
  onPdfAsk(pdfCardId, quote) {
    void askClaudeAboutPdf(pdfCardId, quote);
  },
  onClaudeCompact(cardId) {
    const card = board.findCard(cardId);
    if (!card || card.kind !== "claude") return;
    void focusClaudeTab(card.tabId).then(() =>
      api.writeTerminal(card.tabId, "\x15/compact\r")
    );
  },
  async onClaudeGitPeek(cardId) {
    const card = board.findCard(cardId);
    if (!card || card.kind !== "claude" || !card.cwd) return null;
    const f = folderFor(card.cwd, gitFolders);
    if (!f?.branch) return null;
    const peek = await api.readGitPeek({ repo: card.cwd });
    if (!peek) return null;
    const bits: string[] = [];
    if (f.ahead) bits.push(t("claude.git.ahead", { n: String(f.ahead) }));
    if (f.behind) bits.push(t("claude.git.behind", { n: String(f.behind) }));
    if (f.changes) bits.push(t("claude.git.changes", { n: String(f.changes) }));
    const op = f.op
      ? `${f.op.kind}${f.op.step && f.op.total ? ` ${f.op.step}/${f.op.total}` : ""}`
      : undefined;
    return {
      branch: f.branch === "(detached)" ? f.detachedAt || "HEAD" : f.branch,
      upstream: peek.upstream,
      status: bits.length ? bits.join(" · ") : f.upstream ? t("projects.git.synced") : "",
      op,
      commits: peek.commits,
      pr: peek.pr,
    };
  },
  onClaudeOpenGit(cardId) {
    const card = board.findCard(cardId);
    if (card && card.kind === "claude" && card.cwd) gitPane?.open(card.cwd);
  },
  onClaudeOpenFile(_cardId, filePath) {
    void editorPane.openLocal(filePath).then((result) => {
      if (!result.ok && result.error === "too_large") {
        void openLargeFileInPager("local", filePath);
      }
    });
  },
  onClaudeInsertText(cardId, text) {
    const card = board.findCard(cardId);
    if (!card || card.kind !== "claude") return;
    api.writeTerminal(card.tabId, text);
    const tab = state.tabs.get(card.tabId);
    if (tab) {
      activateTab(tab.id);
      tab.term.focus();
    }
  },
  onClaudeDropInbox(cardId, entryId, run) {
    void inboxPane?.dropOnCard(entryId, cardId, run);
  },
  onClaudeHandoff(sourceCardId, target) {
    const source = board.findCard(sourceCardId);
    if (!source || source.kind !== "claude") return;
    const dest = "cardId" in target ? board.findCard(target.cardId) : null;
    if ("cardId" in target && dest?.kind !== "claude") return;
    const destCard = dest?.kind === "claude" ? dest : null;
    openHandoffSheet({
      sourceTitle: source.title,
      targetTitle: destCard?.title ?? null,
      draft: () => api.handoff.draft(sourceCardId),
      send: async (brief) => {
        const fail = (error: string) => {
          showToast(t("handoff.failed"), "error", { detail: error });
          return { error };
        };
        const saved = await api.handoff.save({ sourceCardId, brief });
        if ("error" in saved) return fail(saved.error);
        if (destCard) {
          const r = await api.handoff.deliver({
            targetCardId: destCard.id,
            text: `${t("handoff.pasteHead", { title: source.title })}\n\n${brief}`,
          });
          if (!("error" in r)) board.pulseHandoff(sourceCardId, destCard.id);
          return "error" in r ? fail(r.error) : r;
        }
        const pos = "x" in target ? target : { x: source.x + 40, y: source.y + 40 };
        const opened = await openClaudeSession({
          cwd: source.cwd,
          initialPrompt: t("handoff.prompt", { title: source.title, path: saved.path }),
          addDirs: [saved.dir],
          layout: { x: pos.x, y: pos.y },
        });
        return opened ? { ok: true as const } : { error: "open_failed" };
      },
    });
  },
  onClaudeOpenSubagent(cardId) {
    openSubagentSpawner(subagentDeps, cardId);
  },
  onClaudeReturnToParent(cardId) {
    void returnSubagentToParent(subagentDeps, cardId);
  },
  onClaudeVerifyAction(cardId, action) {
    if (action === "open") verifyGate?.openLog(cardId);
  },
  onToggleBroadcast() {
    toggleBroadcastInput();
  },
  onToggleBroadcastMember(tabId) {
    toggleBroadcastMember(tabId);
  },
  onFlowEdit(cardId) {
    const card = board.findCard(cardId);
    if (!card || card.kind !== "flow") return;
    flowEditor.open({
      flowId: card.flowId,
      onSaved: async (flow) => {
        void refreshFlowList();
        const current = board.findCard(cardId);
        if (current?.kind === "flow" && current.runId) {
          await api.abortFlow(current.runId);
        }
        board.updateFlowCard(cardId, {
          flowId: flow.id,
          title: flow.name,
          steps: flowStepsToCardStates(flow),
          runStatus: "idle",
          runId: undefined,
        });
        showToast(t("flow.saved"), "info");
      },
    });
  },
  onFlowCopy(cardId) {
    void copyFlowCard(cardId);
  },
  onFlowRun(cardId) {
    void runFlowCard(cardId);
  },
  onClaudeNextPick(cardId, pick) {
    board.setClaudeNextSteps(cardId, []);
    void api.claudeNextFeedback({
      cardId,
      flowId: pick.flowId,
      stage: pick.stage,
      action: "accept",
    });
    void placeFlowCard(pick.flowId).then((res) => {
      if ("error" in res) {
        showToast(res.error, "error");
        return;
      }
      nextRunWatch.set(pick.flowId, cardId);
    });
  },
  onClaudeNextDismiss(cardId, picks) {
    for (const p of picks) {
      void api.claudeNextFeedback({
        cardId,
        flowId: p.flowId,
        stage: p.stage,
        action: "dismiss",
      });
    }
  },
  onClaudeNextView(cardId) {
    for (const [flowId, owner] of nextRunWatch) {
      if (owner !== cardId) continue;
      const fc = board
        .getCards()
        .find((c): c is FlowCard => c.kind === "flow" && c.flowId === flowId);
      if (fc) board.focusCard(fc.id);
      return;
    }
  },
  onFlowAbort(cardId) {
    const card = board.findCard(cardId);
    if (!card || card.kind !== "flow" || !card.runId) return;
    void api.abortFlow(card.runId);
  },
  onFlowApprove(cardId, stepId) {
    const card = board.findCard(cardId);
    if (!card || card.kind !== "flow" || !card.runId) return;
    void api.approveFlowStep({ runId: card.runId, stepId });
  },
  onFlowStdin(cardId, data) {
    const card = board.findCard(cardId);
    if (!card || card.kind !== "flow" || !card.runId) return;
    void api.writeFlowStdin({ runId: card.runId, data });
  },
  onLayoutChange: () => {
    scheduleBoardSave();
    stripCrew.refresh();
    syncBoardScope();
  },
  onUnseenChange: () => stripCrew.refresh(),
});

verifyGate = createVerifyGate({
  findCard: (id) => board.findCard(id),
  setVerify: (cardId, info) => board.setClaudeVerify(cardId, info),
  getVerifyConfig: (cwd) => api.verify.getConfig({ cwd }),
  setVerifyConfig: (input) => api.verify.setConfig(input),
  runVerify: (input) => api.verify.run(input),
  deliverToCard: (cardId, text) =>
    api.handoff.deliver({ targetCardId: cardId, text }),
  focusClaudeTab: (tabId) => focusClaudeTab(tabId),
  showToast: (message, kind, opts) => showToast(message, kind ?? "info", opts),
});

subagentDeps = {
  findCard: (id) => board.findCard(id),
  childrenOf: (parentId) =>
    board
      .getCards()
      .filter(
        (c): c is ClaudeCard =>
          c.kind === "claude" && c.parentCardId === parentId
      ),
  openClaude: (input) => openClaudeSession(input),
  linkSubagent: (childId, parentId, opts) =>
    board.linkSubagent(childId, parentId, opts),
  freeSpotBeside: (parentId, w, h) => board.freeSpotBeside(parentId, w, h),
  parentContext: (parentId) => api.subagent.parentContext(parentId),
  addWorktree: (input) => api.addWorktree(input),
  removeWorktree: (worktreePath) => api.removeWorktree(worktreePath),
  saveBrief: (parentId, brief) =>
    api.handoff.save({ sourceCardId: parentId, brief }),
  updateClaude: (cardId, patch) => board.updateClaude(cardId, patch),
  setMinimized: (cardId, minimized) => board.setMinimized(cardId, minimized),
  deliver: (cardId, text) =>
    api.handoff.deliver({ targetCardId: cardId, text }),
  childSummary: (childId) => api.subagent.childSummary({ cardId: childId }),
  pulseHandoff: (fromId, toId) => board.pulseHandoff(fromId, toId),
  showToast: (message, kind, opts) => showToast(message, kind ?? "info", opts),
};

let projectsRail: ProjectsRailController | null = null;
let projectSwitch: ReturnType<typeof mountProjectSwitch> | null = null;
let projectDock: ReturnType<typeof mountProjectDock> | null = null;
function showProjects(): void {
  projectSwitch?.render();
  projectDock?.render();
}

// ── which project a card belongs to ─────────────────────────────────────
// Card → project it was opened in. Folders change with every `cd`; this does not.
const OWNERS_KEY = "drift.board.owners";
const cardOwners = ((): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(OWNERS_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
})();

/** "" = of no project; null = has no folder, so it may be of any. */
function cardProject(c: BoardCard, depth = 0): string | null {
  const ofTask = tasksUi?.projectOfCard(c.id, c.kind === "task" ? c.taskId : undefined);
  if (ofTask) return ofTask;
  // The project it was opened in may be part of another one by now.
  if (cardOwners[c.id]) return tasksUi?.projectOfPath(cardOwners[c.id]) ?? cardOwners[c.id];
  if ("sourceCardId" in c && c.sourceCardId && depth < 8) {
    const source = board.findCard(c.sourceCardId);
    if (source && source.id !== c.id) return cardProject(source, depth + 1);
  }
  const cwd = c.kind === "claude" ? c.cwd : c.kind === "terminal" ? tabCwds.get(c.tabId) || c.cwd : undefined;
  if (cwd) return tasksUi?.projectOfPath(cwd) ?? "";
  return c.kind === "terminal" || c.kind === "claude" ? "" : null;
}

/** Card → team project it was opened in. Kept apart: a team project is no folder. */
const TEAM_OWNERS_KEY = "drift.board.teamOwners";
const teamOwners = ((): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(TEAM_OWNERS_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
})();

function scopeCard(c: BoardCard, depth = 0): ScopeCard {
  const entry = tasksUi?.entryOfCard(c.id, c.kind === "task" ? c.taskId : undefined) ?? null;
  // What came out of another card (a file, a page, a sub-agent) stays with it.
  if (entry === null && !teamOwners[c.id] && "sourceCardId" in c && c.sourceCardId && depth < 8) {
    const source = board.findCard(c.sourceCardId);
    if (source && source.id !== c.id) return scopeCard(source, depth + 1);
  }
  return { entry, owner: teamOwners[c.id], dir: cardProject(c) };
}

let scopeCards = new Set<string>();
let boardRestored = false;
function syncBoardScope(): void {
  if (!boardRestored || !tasksUi) return;
  const team = workMode === "team";
  const now = (team ? teamPane?.projects()?.current() : tasksUi.projects().current()) ?? "";
  const all = board.getCards();
  if (now) {
    // Opened while this project was chosen, and of no other: it belongs here.
    const owners = team ? teamOwners : cardOwners;
    let news = false;
    for (const c of all) {
      if (scopeCards.has(c.id) || owners[c.id]) continue;
      if (team ? scopeCard(c).entry !== null : cardProject(c)) continue;
      owners[c.id] = now;
      news = true;
    }
    if (news) {
      const there = new Set(all.map((c) => c.id));
      for (const id of Object.keys(owners)) if (!there.has(id)) delete owners[id];
      try {
        localStorage.setItem(team ? TEAM_OWNERS_KEY : OWNERS_KEY, JSON.stringify(owners));
      } catch {
        /* no storage */
      }
    }
  }
  scopeCards = new Set(all.map((c) => c.id));
  const linked = tasksUi.linkedDirs();
  const projectOf = (entry: string): string | null => teamPane?.projectOfEntry(entry) ?? null;
  const dirs = new Map<string, Set<string>>();
  const links: TeamLinks = {
    projectOf,
    dirs: (p) => {
      if (!dirs.has(p)) dirs.set(p, new Set(linked.filter((l) => projectOf(l.entry) === p).map((l) => l.dir)));
      return dirs.get(p)!;
    },
  };
  board.setScope(now && team ? `team:${now}` : now, (c) => !now || (team ? inTeamProject : inFolderProject)(scopeCard(c), now, links));
}

async function ensureClaudeThen(open: () => Promise<unknown>): Promise<void> {
  const detected = await api.detectClaude();
  if (!detected.ok || detected.source !== "path") {
    showClaudeMissingCliToast({ allowBundled: Boolean(detected.ok && detected.source === "bundled") });
    return;
  }
  await open();
  projectsRail?.scheduleRefresh();
}
let gitPane: GitPaneController | null = null;
let gitFolders: ProjectFolder[] = [];

/** Branch and ↑↓●✓ marks in each Claude card's header, from the rail's last git read. */
function syncCardGit(): void {
  for (const c of board.getCards()) {
    if (c.kind !== "claude") continue;
    const f = c.cwd ? folderFor(c.cwd, gitFolders) : undefined;
    board.setClaudeGit(c.id, f?.branch ? gitMarks(f, "", true) : null);
  }
}
const mcpPane = createMcpPane(api);

createPipelinePanel({
  api,
  getActiveCwd: () => projectsRail?.getActiveCwd() ?? null,
  openClaude: async (input) => {
    const detected = await api.detectClaude();
    if (!detected.ok || detected.source !== "path") {
      showClaudeMissingCliToast({
        allowBundled: Boolean(detected.ok && detected.source === "bundled"),
      });
      return null;
    }
    const card = await openClaudeSession(input);
    projectsRail?.scheduleRefresh();
    return card ? { cardId: card.id, sessionId: card.sessionId } : null;
  },
  findClaudeTab: (cardId) => {
    const card = board.findCard(cardId);
    return card && card.kind === "claude" ? card.tabId : null;
  },
  focusClaudeCard: (cardId) => {
    const card = board.findCard(cardId);
    if (!card || card.kind !== "claude") return;
    board.setFocus({ kind: "claude", cardId: card.id, tabId: card.tabId });
    void focusClaudeTab(card.tabId);
  },
  openFile: (path, sourceCardId) =>
    pinArtifact({ path, sourceCardId, toast: false }),
  showToast,
});

projectsRail = createProjectsRail(api, {
  getBoardClaudeCards: () =>
    board
      .getCards()
      .filter((c): c is ClaudeCard => c.kind === "claude")
      .map((c) => ({
        cardId: c.id,
        tabId: c.tabId,
        cwd: c.cwd,
        title: c.title,
        sessionId: c.sessionId,
        agentStatus: c.agentStatus,
        agent: c.agent,
      })),
  openClaudeAt: async (cwd, opts) => {
    const detected = await api.detectClaude();
    if (!detected.ok || detected.source !== "path") {
      showClaudeMissingCliToast({
        allowBundled: Boolean(detected.ok && detected.source === "bundled"),
      });
      return;
    }
    await openClaudeSession({ cwd, title: opts?.title });
    projectsRail?.scheduleRefresh();
  },
  focusClaudeCard: (cardId) => {
    const card = board.findCard(cardId);
    if (!card || card.kind !== "claude") return;
    board.setFocus({ kind: "claude", cardId: card.id, tabId: card.tabId });
    void focusClaudeTab(card.tabId);
  },
  openClaudeResume: async (input) => {
    if (input.agent) {
      if (!(await ensureAgentCli(input.agent))) return;
      await openClaudeSession({
        cwd: input.cwd,
        sessionId: input.sessionId,
        title: input.title,
        agent: input.agent,
      });
      projectsRail?.scheduleRefresh();
      return;
    }
    const detected = await api.detectClaude();
    if (!detected.ok || detected.source !== "path") {
      showClaudeMissingCliToast({
        allowBundled: Boolean(detected.ok && detected.source === "bundled"),
      });
      return;
    }
    await openClaudeSession({
      cwd: input.cwd,
      sessionId: input.sessionId,
      title: input.title,
    });
    projectsRail?.scheduleRefresh();
  },
  openClaudeNew: () => openClaudeFromSidebar(),
  openAgentNew: (agent: CliAgent) => openAgentFromSidebar(agent),
  openAgentAt: async (agent: CliAgent, cwd: string) => {
    if (!(await ensureAgentCli(agent))) return;
    await openClaudeSession({ cwd, agent });
    projectsRail?.scheduleRefresh();
  },
  openMcp: (cwd) => void mcpPane.open(cwd),
  openGit: (cwd) => gitPane?.toggle(cwd),
  onFoldersChange: (folders) => {
    gitFolders = folders;
    syncCardGit();
  },
  pickDirectory: () => api.pickDirectory({ title: t("claude.pickCwd") }),
  showToast,
  onActiveCwdChange: () => {
    /* active cwd used by New Claude */
  },
});
void projectsRail.refresh();

gitPane = mountGitPane({
  api,
  stage: document.getElementById("git-stage")!,
  getCards: () =>
    board
      .getCards()
      .filter((c): c is ClaudeCard => c.kind === "claude")
      .map((c) => ({
        cardId: c.id,
        cwd: c.cwd,
        agentStatus: c.agentStatus,
        sessionId: c.sessionId,
        title: c.title,
      })),
  focusCard: (cardId) => {
    const card = board.findCard(cardId);
    if (!card || card.kind !== "claude") return;
    board.setFocus({ kind: "claude", cardId: card.id, tabId: card.tabId });
    void focusClaudeTab(card.tabId);
  },
  // The conversation that made a commit: its card if it's on the board, else resume it.
  openSession: async (s) => {
    const card = board
      .getCards()
      .find((c): c is ClaudeCard => c.kind === "claude" && c.sessionId?.toLowerCase() === s.sessionId.toLowerCase());
    if (card) {
      board.setFocus({ kind: "claude", cardId: card.id, tabId: card.tabId });
      void focusClaudeTab(card.tabId);
      return;
    }
    const detected = await api.detectClaude();
    if (!detected.ok || detected.source !== "path") {
      showClaudeMissingCliToast({
        allowBundled: Boolean(detected.ok && detected.source === "bundled"),
      });
      return;
    }
    await openClaudeSession({ cwd: s.cwd, sessionId: s.sessionId, title: s.title.slice(0, 60) });
    projectsRail?.scheduleRefresh();
  },
  openFile: async (filePath) => {
    const result = await editorPane.openLocal(filePath);
    if (!result.ok && result.error === "too_large") await openLargeFileInPager("local", filePath);
  },
  highlightCards: (cardIds) => board.highlightCards(cardIds),
});

// Commits made in a terminal or another app while Drift was in the background.
window.addEventListener("focus", () => {
  if (settingsModalOpen && settingsCategory === "permissions") void renderSettingsPermissions();
  projectsRail?.scheduleRefresh();
  gitPane?.scheduleRefresh();
  void gitChanges.refresh();
});

function flowStepsToCardStates(flow: FlowDef): FlowCardStepState[] {
  return flow.steps.map((s) => ({
    stepId: s.id,
    label: s.label,
    kind: s.kind,
    status: "pending" as const,
    command: s.command,
    cwd: s.cwd,
    sessionId: s.sessionId,
    paths: s.paths,
    remoteDir: s.remoteDir,
  }));
}

const flowTagApi: FlowTagApi = {
  list: () => api.listFlowTags(),
  save: (input) => api.saveFlowTag(input),
  remove: (id) => api.deleteFlowTag(id),
};

const flowEditor = createFlowEditor(document.body, {
  listFlows: () => api.listFlows(),
  upsertFlow: (input) => api.upsertFlow(input),
  deleteFlow: async (id) => {
    for (const card of [...board.getCards()]) {
      if (card.kind === "flow" && card.flowId === id && card.runId) {
        await api.abortFlow(card.runId);
      }
    }
    const res = await api.deleteFlow(id);
    for (const card of [...board.getCards()]) {
      if (card.kind === "flow" && card.flowId === id) {
        board.removeCard(card.id);
      }
    }
    await refreshFlowList();
    return res;
  },
  copyFlow: (draft) => {
    void (async () => {
      const text = await api.exportFlowText(draft);
      if (text && (await copyText(text))) showToast(t("flow.copied"), "info");
    })();
  },
  listSessions: () => api.getSessions(),
  pickDirectory: () => api.pickDirectory({}),
  tagApi: flowTagApi,
  onManageTags: openFlowTagManager,
});

function openFlowEditorAndPlace(flowId?: string): void {
  flowEditor.open({
    flowId,
    onSaved: (flow) => {
      void refreshFlowList();
      const existing = board
        .getCards()
        .find((c): c is FlowCard => c.kind === "flow" && c.flowId === flow.id);
      if (existing) {
        board.updateFlowCard(existing.id, {
          title: flow.name,
          steps: flowStepsToCardStates(flow),
          runStatus: "idle",
          runId: undefined,
        });
        board.focusCard(existing.id);
      } else {
        const card = board.addFlow({
          flowId: flow.id,
          title: flow.name,
          steps: flowStepsToCardStates(flow),
        });
        board.focusCard(card.id);
      }
      showToast(t("flow.added"), "info");
    },
  });
}

let sidebarFlows: FlowDef[] = [];
let sidebarFlowTags: FlowTag[] = [];
const FLOW_TAG_FILTER_KEY = "drift.flowTagFilter";
/** Tag id the flow list is narrowed to, or null for every flow. */
let flowTagFilter: string | null = (() => {
  try {
    return localStorage.getItem(FLOW_TAG_FILTER_KEY) || null;
  } catch {
    return null;
  }
})();

function setFlowTagFilter(id: string | null): void {
  flowTagFilter = id;
  try {
    if (id) localStorage.setItem(FLOW_TAG_FILTER_KEY, id);
    else localStorage.removeItem(FLOW_TAG_FILTER_KEY);
  } catch {
    /* 저장소 없음 */
  }
  renderFlowList();
}

function flowTagsById(): Map<string, FlowTag> {
  return new Map(sidebarFlowTags.map((tag) => [tag.id, tag]));
}

function openFlowTagManager(): void {
  openTagManager({
    api: flowTagApi,
    usage: (id) => sidebarFlows.filter((f) => f.tags?.includes(id)).length,
    onChanged: () => void refreshFlowList(),
  });
}

function openFlowTagPicker(flowId: string, anchor: HTMLElement): void {
  const flow = sidebarFlows.find((f) => f.id === flowId);
  if (!flow) return;
  openTagPicker({
    anchor,
    api: flowTagApi,
    selected: flow.tags ?? [],
    onChange: async (ids) => {
      const saved = await api.setFlowTags({ flowId, tags: ids });
      if (saved) sidebarFlows = sidebarFlows.map((f) => (f.id === flowId ? saved : f));
      sidebarFlowTags = await api.listFlowTags();
      renderFlowList();
    },
    onManage: openFlowTagManager,
  });
}

function renderFlowTagFilter(): void {
  const bar = els.flowTagFilter;
  if (flowTagFilter && !sidebarFlowTags.some((tag) => tag.id === flowTagFilter)) flowTagFilter = null;
  bar.classList.toggle("hidden", sidebarFlowTags.length === 0);
  if (!sidebarFlowTags.length) {
    bar.innerHTML = "";
    return;
  }
  const chip = (id: string, label: string, color?: string) => {
    const on = (flowTagFilter ?? "") === id;
    return `<button type="button" class="flow-tag-filter-chip${on ? " is-on" : ""}" data-tag-filter="${escapeHtml(id)}" aria-pressed="${on}"${color ? ` data-tag-color="${escapeHtml(color)}"` : ""}>${escapeHtml(label)}</button>`;
  };
  bar.innerHTML = [chip("", t("flowTag.all")), ...sidebarFlowTags.map((tag) => chip(tag.id, tag.name, tag.color))].join("");
}

const FLOW_FOLDERS_KEY = "drift.flowFolders";
const FLOW_FOLDERS_COLLAPSED_KEY = "drift.flowFoldersCollapsed";
const FLOW_DND_TYPE = "application/x-drift-flow-id";
const FLOW_FOLDER_DND_TYPE = "application/x-drift-flow-folder-name";

function loadStoredFlowFolderNames(): string[] {
  try {
    const raw = localStorage.getItem(FLOW_FOLDERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      const name = normalizeFolderName(String(item ?? ""));
      if (!name) continue;
      const key = folderKey(name);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(name);
    }
    return out;
  } catch {
    return [];
  }
}

function saveStoredFlowFolderNames(names: string[]): void {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = normalizeFolderName(raw);
    if (!name) continue;
    const key = folderKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  localStorage.setItem(FLOW_FOLDERS_KEY, JSON.stringify(out));
}

function mergedFlowFolderNames(flows: FlowDef[]): string[] {
  const names = loadStoredFlowFolderNames();
  const seen = new Set(names.map(folderKey));
  let changed = false;
  for (const f of flows) {
    const name = normalizeFolderName(f.folder ?? "");
    if (!name) continue;
    const key = folderKey(name);
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
    changed = true;
  }
  if (changed) saveStoredFlowFolderNames(names);
  return names;
}

function loadCollapsedFlowFolders(): Set<string> {
  try {
    const raw = localStorage.getItem(FLOW_FOLDERS_COLLAPSED_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed
        .map((x) => folderKey(String(x ?? "")))
        .filter(Boolean)
    );
  } catch {
    return new Set();
  }
}

function saveCollapsedFlowFolders(keys: Set<string>): void {
  localStorage.setItem(
    FLOW_FOLDERS_COLLAPSED_KEY,
    JSON.stringify([...keys])
  );
}

function isFlowFolderCollapsed(name: string): boolean {
  return loadCollapsedFlowFolders().has(folderKey(name));
}

function setFlowFolderCollapsed(name: string, collapsed: boolean): void {
  const keys = loadCollapsedFlowFolders();
  const key = folderKey(name);
  if (collapsed) keys.add(key);
  else keys.delete(key);
  saveCollapsedFlowFolders(keys);
}

function clearFlowFolderReorderMarks(): void {
  for (const el of els.flowList.querySelectorAll(".session-folder")) {
    el.classList.remove("is-drop-before", "is-drop-after");
  }
}

function reorderFlowFolder(
  from: string,
  to: string,
  place: "before" | "after"
): void {
  if (folderKey(from) === folderKey(to)) return;
  const names = mergedFlowFolderNames(sidebarFlows);
  const fromIdx = names.findIndex((n) => folderKey(n) === folderKey(from));
  if (fromIdx < 0) return;
  const [moved] = names.splice(fromIdx, 1);
  if (!moved) return;
  let insertAt = names.findIndex((n) => folderKey(n) === folderKey(to));
  if (insertAt < 0) insertAt = names.length;
  if (place === "after") insertAt += 1;
  names.splice(insertAt, 0, moved);
  saveStoredFlowFolderNames(names);
  renderFlowList();
}

async function setFlowFolder(
  flow: FlowDef,
  folder: string | undefined
): Promise<void> {
  const next = folder ? normalizeFolderName(folder) || undefined : undefined;
  const prev = normalizeFolderName(flow.folder ?? "") || undefined;
  if ((prev || "") === (next || "")) return;
  await api.upsertFlow({
    id: flow.id,
    name: flow.name,
    steps: flow.steps,
    folder: next ?? null,
  });
  await refreshFlowList();
}

function createFlowListItem(flow: FlowDef): HTMLLIElement {
  const onBoard = board
    .getCards()
    .some((c) => c.kind === "flow" && c.flowId === flow.id);
  const li = document.createElement("li");
  li.className = `flow-list-item${onBoard ? " is-on-board" : ""}`;
  li.draggable = true;
  li.dataset.flowId = flow.id;
  const chips = tagChipsHtml(flow.tags, flowTagsById());
  li.innerHTML = `
    <button type="button" class="flow-list-main" data-flow-open="${escapeHtml(flow.id)}">
      <span class="flow-list-line">
        <span class="flow-list-title">${escapeHtml(flow.name || t("flow.untitled"))}</span>
        ${chips ? `<span class="flow-list-tags">${chips}</span>` : ""}
      </span>
    </button>
    <button type="button" class="flow-list-edit icon" data-flow-tags="${escapeHtml(flow.id)}" title="${escapeHtml(t("flowTag.pick"))}" aria-label="${escapeHtml(t("flowTag.pick"))}">${icons.tag(13)}</button>
    <button type="button" class="flow-list-edit icon" data-flow-edit="${escapeHtml(flow.id)}" title="${escapeHtml(t("flow.edit"))}" aria-label="${escapeHtml(t("flow.edit"))}">${icons.pencil(13)}</button>
    <button type="button" class="flow-list-del icon" data-flow-del="${escapeHtml(flow.id)}" title="${escapeHtml(t("flow.delete"))}" aria-label="${escapeHtml(t("flow.delete"))}">${icons.trash(13)}</button>
  `;
  li.addEventListener("dragstart", (e) => {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData(FLOW_DND_TYPE, flow.id);
    e.dataTransfer.setData("text/plain", flow.id);
    e.dataTransfer.effectAllowed = "move";
    li.classList.add("is-dragging");
    els.flowList.classList.add("is-dragging-flow");
  });
  li.addEventListener("dragend", () => {
    li.classList.remove("is-dragging");
    els.flowList.classList.remove("is-dragging-flow");
    els.flowList.classList.remove("is-drop-ungrouped");
    for (const el of els.flowList.querySelectorAll(".is-drop-target")) {
      el.classList.remove("is-drop-target");
    }
    clearFlowFolderReorderMarks();
  });
  return li;
}

let flowListDropWired = false;

function wireFlowFolderDropTarget(
  el: HTMLElement,
  folder: string | undefined
): void {
  el.addEventListener("dragover", (e) => {
    if (!els.flowList.classList.contains("is-dragging-flow")) return;
    e.preventDefault();
    if (folder) e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    if (folder) {
      el.classList.add("is-drop-target");
      els.flowList.classList.remove("is-drop-ungrouped");
    } else {
      els.flowList.classList.add("is-drop-ungrouped");
    }
  });
  el.addEventListener("dragleave", (e) => {
    const related = e.relatedTarget as Node | null;
    if (related && el.contains(related)) return;
    el.classList.remove("is-drop-target");
    if (!folder) els.flowList.classList.remove("is-drop-ungrouped");
  });
  el.addEventListener("drop", (e) => {
    if (!els.flowList.classList.contains("is-dragging-flow")) return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.remove("is-drop-target");
    els.flowList.classList.remove("is-drop-ungrouped");
    const id =
      e.dataTransfer?.getData(FLOW_DND_TYPE) ||
      e.dataTransfer?.getData("text/plain");
    if (!id) return;
    const flow = sidebarFlows.find((f) => f.id === id);
    if (!flow) return;
    void setFlowFolder(flow, folder);
  });
}

function createFlowFolderElement(
  folderName: string,
  flows: FlowDef[]
): HTMLLIElement {
  const collapsed = isFlowFolderCollapsed(folderName);
  const li = document.createElement("li");
  li.className = `session-folder${collapsed ? " is-collapsed" : ""}`;
  li.dataset.folder = folderName;
  li.draggable = true;
  wireFlowFolderDropTarget(li, folderName);

  li.addEventListener("dragstart", (e) => {
    if ((e.target as HTMLElement | null)?.closest?.(".flow-list-item")) return;
    if (!e.dataTransfer) return;
    e.dataTransfer.setData(FLOW_FOLDER_DND_TYPE, folderName);
    e.dataTransfer.setData("text/plain", folderName);
    e.dataTransfer.effectAllowed = "move";
    li.classList.add("is-dragging");
    els.flowList.classList.add("is-dragging-folder");
  });
  li.addEventListener("dragend", () => {
    li.classList.remove("is-dragging");
    els.flowList.classList.remove("is-dragging-folder");
    clearFlowFolderReorderMarks();
  });

  const head = document.createElement("div");
  head.className = "session-folder-head";

  li.addEventListener("dragover", (e) => {
    if (!els.flowList.classList.contains("is-dragging-folder")) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    const rect = li.getBoundingClientRect();
    const before = e.clientY < rect.top + rect.height / 2;
    for (const other of els.flowList.querySelectorAll(".session-folder")) {
      if (other === li) continue;
      other.classList.remove("is-drop-before", "is-drop-after");
    }
    li.classList.toggle("is-drop-before", before);
    li.classList.toggle("is-drop-after", !before);
  });
  li.addEventListener("dragleave", (e) => {
    if (!els.flowList.classList.contains("is-dragging-folder")) return;
    const related = e.relatedTarget as Node | null;
    if (related && li.contains(related)) return;
    li.classList.remove("is-drop-before", "is-drop-after");
  });
  li.addEventListener("drop", (e) => {
    if (!els.flowList.classList.contains("is-dragging-folder")) return;
    e.preventDefault();
    e.stopPropagation();
    const from =
      e.dataTransfer?.getData(FLOW_FOLDER_DND_TYPE) ||
      e.dataTransfer?.getData("text/plain") ||
      "";
    const place = li.classList.contains("is-drop-before") ? "before" : "after";
    clearFlowFolderReorderMarks();
    els.flowList.classList.remove("is-dragging-folder");
    if (!from) return;
    reorderFlowFolder(from, folderName, place);
  });

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "session-folder-toggle";
  toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
  toggle.innerHTML = `
    <span class="folder-chevron" aria-hidden="true">${icons.chevronDown(11)}</span>
    <span class="folder-ico" aria-hidden="true">${collapsed ? icons.folder(13) : icons.folderOpen(13)}</span>
    <span class="folder-name" title="${escapeHtml(folderName)}">${escapeHtml(folderName)}</span>
    <span class="folder-count">${flows.length}</span>
  `;
  toggle.onclick = () => {
    setFlowFolderCollapsed(folderName, !isFlowFolderCollapsed(folderName));
    renderFlowList();
  };

  const actions = document.createElement("div");
  actions.className = "session-folder-actions";

  const openAll = document.createElement("button");
  openAll.type = "button";
  openAll.className = "session-action ghost";
  openAll.title = t("sidebar.flowFolderOpenAll");
  openAll.setAttribute(
    "aria-label",
    `${t("sidebar.flowFolderOpenAll")} ${folderName}`
  );
  openAll.innerHTML = icons.flow(13);
  openAll.disabled = flows.length === 0;
  openAll.onclick = (e) => {
    e.stopPropagation();
    void (async () => {
      for (const f of flows) await placeFlowOnBoard(f.id);
    })();
  };

  const rename = document.createElement("button");
  rename.type = "button";
  rename.className = "session-action ghost";
  rename.title = t("sidebar.folderRename");
  rename.setAttribute(
    "aria-label",
    `${t("sidebar.folderRename")} ${folderName}`
  );
  rename.innerHTML = icons.pencil(13);
  rename.onclick = (e) => {
    e.stopPropagation();
    void renameFlowFolder(folderName);
  };

  const del = document.createElement("button");
  del.type = "button";
  del.className = "session-action ghost";
  del.title = t("sidebar.folderDelete");
  del.setAttribute("aria-label", `${t("sidebar.folderDelete")} ${folderName}`);
  del.innerHTML = icons.trash(13);
  del.onclick = (e) => {
    e.stopPropagation();
    void deleteFlowFolder(folderName);
  };

  actions.append(openAll, rename, del);
  head.append(toggle, actions);

  const list = document.createElement("ul");
  list.className = "session-folder-list";
  if (flows.length === 0) {
    const empty = document.createElement("p");
    empty.className = "session-folder-empty";
    empty.textContent = t("sidebar.flowFolderEmpty");
    list.append(empty);
  } else {
    for (const f of flows) list.append(createFlowListItem(f));
  }

  li.append(head, list);
  return li;
}

async function createFlowFolder(): Promise<void> {
  const raw = await askFsText({
    title: t("sidebar.folderNewTitle"),
    initial: "",
    okLabel: t("sidebar.folderCreate"),
    cancelLabel: t("files.dialogCancel"),
  });
  if (raw === null) return;
  const name = normalizeFolderName(raw);
  if (!name) {
    showToast(t("sidebar.folderNameRequired"), "info");
    return;
  }
  const folders = mergedFlowFolderNames(sidebarFlows);
  if (findFolderName(folders, name)) {
    showToast(t("sidebar.folderExists"), "info");
    return;
  }
  folders.push(name);
  saveStoredFlowFolderNames(folders);
  setFlowFolderCollapsed(name, false);
  renderFlowList();
}

async function renameFlowFolder(from: string): Promise<void> {
  const raw = await askFsText({
    title: t("sidebar.folderRenameTitle"),
    initial: from,
    okLabel: t("sidebar.folderRename"),
    cancelLabel: t("files.dialogCancel"),
  });
  if (raw === null) return;
  const to = normalizeFolderName(raw);
  if (!to) {
    showToast(t("sidebar.folderNameRequired"), "info");
    return;
  }
  if (folderKey(to) !== folderKey(from)) {
    const folders = mergedFlowFolderNames(sidebarFlows);
    if (findFolderName(folders, to)) {
      showToast(t("sidebar.folderExists"), "info");
      return;
    }
  } else if (to === from) {
    return;
  }

  const members = sidebarFlows.filter(
    (f) => folderKey(f.folder ?? "") === folderKey(from)
  );
  for (const f of members) {
    await api.upsertFlow({
      id: f.id,
      name: f.name,
      steps: f.steps,
      folder: to,
    });
  }

  const nextNames = loadStoredFlowFolderNames().map((n) =>
    folderKey(n) === folderKey(from) ? to : n
  );
  if (!findFolderName(nextNames, to)) nextNames.push(to);
  saveStoredFlowFolderNames(nextNames);

  const collapsed = loadCollapsedFlowFolders();
  if (collapsed.delete(folderKey(from))) {
    collapsed.add(folderKey(to));
    saveCollapsedFlowFolders(collapsed);
  }

  await refreshFlowList();
}

async function deleteFlowFolder(name: string): Promise<void> {
  const ok = await askFsConfirm({
    title: t("sidebar.folderDelete"),
    body: t("sidebar.folderDeleteConfirm"),
    okLabel: t("sidebar.folderDelete"),
    cancelLabel: t("files.dialogCancel"),
    danger: true,
  });
  if (!ok) return;

  const members = sidebarFlows.filter(
    (f) => folderKey(f.folder ?? "") === folderKey(name)
  );
  for (const f of members) {
    await api.upsertFlow({
      id: f.id,
      name: f.name,
      steps: f.steps,
      folder: null,
    });
  }

  saveStoredFlowFolderNames(
    loadStoredFlowFolderNames().filter((n) => folderKey(n) !== folderKey(name))
  );
  const collapsed = loadCollapsedFlowFolders();
  collapsed.delete(folderKey(name));
  saveCollapsedFlowFolders(collapsed);

  await refreshFlowList();
}

function renderFlowList(): void {
  els.flowList.innerHTML = "";
  renderFlowTagFilter();
  const allFolders = mergedFlowFolderNames(sidebarFlows);
  const empty = sidebarFlows.length === 0 && allFolders.length === 0;
  els.flowListEmpty.classList.toggle("hidden", !empty);

  const filter = flowTagFilter;
  const shown = filter ? sidebarFlows.filter((f) => f.tags?.includes(filter)) : sidebarFlows;
  // While filtering, folders with no matching flow are left out.
  const folders = filter
    ? allFolders.filter((name) => shown.some((f) => folderKey(f.folder ?? "") === folderKey(name)))
    : allFolders;
  const noMatch = Boolean(filter) && shown.length === 0 && sidebarFlows.length > 0;
  els.flowListNoMatch.textContent = noMatch ? t("flowTag.noMatch") : "";
  els.flowListNoMatch.classList.toggle("hidden", !noMatch);

  const byFolder = new Map<string, FlowDef[]>();
  for (const name of folders) byFolder.set(folderKey(name), []);
  const ungrouped: FlowDef[] = [];
  for (const flow of shown) {
    const name = normalizeFolderName(flow.folder ?? "");
    if (!name) {
      ungrouped.push(flow);
      continue;
    }
    const key = folderKey(name);
    const bucket = byFolder.get(key);
    if (bucket) bucket.push(flow);
    else ungrouped.push(flow);
  }

  for (const name of folders) {
    els.flowList.append(
      createFlowFolderElement(name, byFolder.get(folderKey(name)) ?? [])
    );
  }

  if (folders.length > 0 && ungrouped.length > 0) {
    const label = document.createElement("li");
    label.className = "session-ungrouped-label";
    label.textContent = t("sidebar.ungrouped");
    els.flowList.append(label);
  }

  for (const flow of ungrouped) {
    els.flowList.append(createFlowListItem(flow));
  }

  if (!flowListDropWired) {
    wireFlowFolderDropTarget(els.flowList, undefined);
    flowListDropWired = true;
  }
}

async function refreshFlowList(): Promise<void> {
  try {
    [sidebarFlows, sidebarFlowTags] = await Promise.all([api.listFlows(), api.listFlowTags()]);
  } catch {
    sidebarFlows = [];
    sidebarFlowTags = [];
  }
  renderFlowList();
}

async function placeFlowOnBoard(flowId: string): Promise<void> {
  const flow =
    sidebarFlows.find((f) => f.id === flowId) || (await api.getFlow(flowId));
  if (!flow) {
    showToast(t("flow.pickOrCreate"), "error");
    await refreshFlowList();
    return;
  }
  const existing = board
    .getCards()
    .find((c): c is FlowCard => c.kind === "flow" && c.flowId === flow.id);
  if (existing) {
    board.focusCard(existing.id);
    renderFlowList();
    return;
  }
  const card = board.addFlow({
    flowId: flow.id,
    title: flow.name,
    steps: flowStepsToCardStates(flow),
  });
  board.focusCard(card.id);
  showToast(t("flow.added"), "info");
  renderFlowList();
}

async function deleteFlowFromSidebar(flowId: string): Promise<void> {
  if (!window.confirm(t("sidebar.flowDeleteConfirm"))) return;
  for (const card of [...board.getCards()]) {
    if (card.kind === "flow" && card.flowId === flowId && card.runId) {
      await api.abortFlow(card.runId);
    }
  }
  await api.deleteFlow(flowId);
  for (const card of [...board.getCards()]) {
    if (card.kind === "flow" && card.flowId === flowId) {
      board.removeCard(card.id);
    }
  }
  await refreshFlowList();
  showToast(t("flow.deleted"), "info");
}

async function runFlowCard(cardId: string): Promise<void> {
  const card = board.findCard(cardId);
  if (!card || card.kind !== "flow") return;
  // Avoid overlapping runs on the same card (stale events / double SSH).
  if (card.runId) {
    await api.abortFlow(card.runId);
  }
  const flow = await api.getFlow(card.flowId);
  if (!flow) {
    showToast(t("flow.pickOrCreate"), "error");
    flowEditor.open({
      onSaved: (saved) => {
        board.updateFlowCard(cardId, {
          flowId: saved.id,
          title: saved.name,
          steps: flowStepsToCardStates(saved),
        });
        void runFlowCard(cardId);
      },
    });
    return;
  }
  board.updateFlowCard(cardId, {
    title: flow.name,
    steps: flowStepsToCardStates(flow),
    runStatus: "running",
    runId: undefined,
  });
  const res = await api.runFlow({ flowId: flow.id, cardId });
  if ("error" in res) {
    board.updateFlowCard(cardId, { runStatus: "error", runId: undefined });
    showToast(res.error || t("flow.runFailed"), "error");
    return;
  }
  const current = board.findCard(cardId);
  if (!current || current.kind !== "flow") return;
  // finished/aborted (or started) may have already applied before invoke returned.
  // Never revive a settled card back into "running".
  if (
    current.runStatus === "done" ||
    current.runStatus === "idle" ||
    (current.runStatus === "error" && !current.runId)
  ) {
    return;
  }
  if (current.runId === res.runId) return;
  if (current.runId && current.runId !== res.runId) return;
  board.updateFlowCard(cardId, { runId: res.runId, runStatus: "running" });
}

function applyFlowEvent(event: FlowEvent): void {
  const cardId =
    event.cardId ||
    board
      .getCards()
      .find(
        (c): c is FlowCard =>
          c.kind === "flow" &&
          (("runId" in event && c.runId === event.runId) ||
            c.flowId === event.flowId)
      )?.id;
  if (!cardId) return;
  const card = board.findCard(cardId);
  if (!card || card.kind !== "flow") return;

  // Ignore late events from a previous run after restart/abort.
  if (event.type !== "started") {
    if (card.runId && event.runId && card.runId !== event.runId) return;
    if (
      !card.runId &&
      (event.type === "finished" ||
        event.type === "aborted" ||
        event.type === "step" ||
        event.type === "output" ||
        event.type === "waiting")
    ) {
      return;
    }
  }

  if (event.type === "started") {
    board.updateFlowCard(cardId, {
      runId: event.runId,
      runStatus: "running",
    });
    return;
  }
  if (event.type === "waiting") {
    const steps = (card.steps || []).map((s) =>
      s.stepId === event.stepId
        ? { ...s, status: "waiting" as const }
        : s
    );
    board.updateFlowCard(cardId, { steps, runStatus: "waiting" });
    return;
  }
  if (event.type === "output") {
    board.appendFlowStepOutput(cardId, event.stepId, event.chunk);
    return;
  }
  if (event.type === "step") {
    const steps = (card.steps || []).map((s) =>
      s.stepId === event.stepId
        ? {
            ...s,
            status: event.status,
            exitCode:
              event.exitCode !== undefined ? event.exitCode : s.exitCode,
            output: event.output ?? s.output,
            error: event.error,
          }
        : s
    );
    const runStatus =
      event.status === "waiting"
        ? "waiting"
        : event.status === "fail"
          ? "error"
          : card.runStatus === "waiting" && event.status === "ok"
            ? "running"
            : card.runStatus === "error"
              ? "error"
              : "running";
    board.updateFlowCard(cardId, {
      steps,
      runStatus: runStatus as FlowCard["runStatus"],
    });
    return;
  }
  if (event.type === "finished") {
    board.updateFlowCard(cardId, {
      runStatus: event.status === "done" ? "done" : "error",
      runId: undefined,
    });
    return;
  }
  if (event.type === "aborted") {
    board.updateFlowCard(cardId, {
      runStatus: "idle",
      runId: undefined,
    });
  }
}

api.onFlowEvent((event) => {
  applyFlowEvent(event);
  updateNextRun(event);
});
// Claude's flow_run: show the Flow on the board first so its logs and the
// approve button are visible, then main starts the run on that card.
/** Put a Flow's card on the board (reusing its card) and focus it; never runs it. */
async function placeFlowCard(
  flowId: string
): Promise<{ cardId: string } | { error: string }> {
  const flow = await api.getFlow(flowId);
  if (!flow) return { error: "Flow not found" };
  let card = board
    .getCards()
    .find((c): c is FlowCard => c.kind === "flow" && c.flowId === flow.id);
  if (card?.runId) return { error: "This flow is already running." };
  if (card) {
    board.updateFlowCard(card.id, {
      title: flow.name,
      steps: flowStepsToCardStates(flow),
      runStatus: "idle",
    });
  } else {
    card = board.addFlow({
      flowId: flow.id,
      title: flow.name,
      steps: flowStepsToCardStates(flow),
    });
  }
  board.focusCard(card.id);
  void refreshFlowList();
  return { cardId: card.id };
}

api.onFlowMcpOpen(({ reqId, flowId }) => {
  void placeFlowCard(flowId).then((res) => api.flowMcpOpened(reqId, res));
});

// Next-step suggestions under Claude cards. flowId → the Claude card whose
// suggestion opened it, so the strip can show that run's progress.
const nextRunWatch = new Map<string, string>();
api.onClaudeNextSteps(({ cardId, picks }) =>
  board.setClaudeNextSteps(cardId, picks)
);
function updateNextRun(event: FlowEvent): void {
  const claudeCardId = nextRunWatch.get(event.flowId);
  if (!claudeCardId) return;
  if (event.type === "finished" || event.type === "aborted") {
    nextRunWatch.delete(event.flowId);
    board.setClaudeNextRun(claudeCardId, null);
    return;
  }
  if (event.type === "output") return;
  const flowCard = board
    .getCards()
    .find((c): c is FlowCard => c.kind === "flow" && c.flowId === event.flowId);
  if (!flowCard) return;
  const steps = flowCard.steps || [];
  board.setClaudeNextRun(claudeCardId, {
    name: flowCard.title,
    done: steps.filter((s) => s.status === "ok").length,
    total: steps.length,
  });
}
// Claude's session_create: a new Claude card grows out of the caller, linked to
// it. The prompt is pasted into the input box once it is ready, never sent.
api.onClaudeMcpCreate(({ reqId, sourceCardId, cwd, title, prompt }) => {
  void (async () => {
    const source = board.findCard(sourceCardId);
    const card = await openClaudeSession({
      cwd,
      title,
      layout:
        (source ? board.freeSpotBeside(source.id, 720, 630) : null) ??
        (source ? { x: source.x + source.w + 120, y: source.y } : undefined),
    });
    if (!card) {
      api.claudeMcpCreated(reqId, { error: "Drift could not open the Claude session." });
      return;
    }
    if (source) board.linkClaude(card.id, source.id, { spawn: true });
    board.focusCard(card.id);
    scheduleBoardSave();
    api.claudeMcpCreated(reqId, { cardId: card.id });
    if (!prompt) return;
    // A new folder shows Claude's trust prompt first; give the user time to answer it.
    if (!(await waitClaudePromptReady(card.id, 600_000))) return;
    const live = board.findCard(card.id);
    if (live?.kind !== "claude") return;
    await api.writeTerminal(live.tabId, `\x1b[200~${prompt}\x1b[201~`);
    await focusClaudeTab(live.tabId);
  })();
});
// 메모가 앱 밖(/daily·/weekly 스킬 등)에서 추가·변경되면 목록을 다시 읽는다.
api.onJournalChanged(() => {
  if (activeNav === "journal") void journal.refreshJournalList();
});

board.root.addEventListener("board:refit-terminals", () => {
  // Card width/height animate ~280ms; fit once early and again after settle.
  scheduleBoardTerminalRefit();
});

api.onWebZoom(({ webContentsId, factor }) => {
  board.applyWebZoom(webContentsId, factor);
});

api.onWebOpenTab(({ webContentsId, url }) => {
  board.openWebFromGuest(webContentsId, url);
});

// Claude web control (MCP web_* tools) — board side of the main-process bridge.
api.onWebAiRequest(({ reqId, type, payload }) => {
  void (async () => {
    let result: unknown = null;
    try {
      if (type === "list") {
        result = board.listWebCardsForAi();
      } else if (type === "open") {
        result = board.openWebForAi(payload?.url, payload?.sourceCardId, payload?.cardId);
      } else if (type === "paint") {
        await board.paintWebForAi(String(payload?.cardId || ""), payload?.on === true);
        result = { ok: true };
      } else if (type === "active") {
        board.webAiActive(String(payload?.cardId || ""));
      } else if (type === "cursor") {
        const hasPos = typeof payload?.x === "number" && typeof payload?.y === "number";
        board.webAiCursor(
          String(payload?.cardId || ""),
          hasPos ? payload.x : null,
          hasPos ? payload.y : null,
          payload?.click === true,
          payload?.badge
        );
      } else if (type === "scan") {
        board.webAiScan(String(payload?.cardId || ""));
      } else if (type === "pdf") {
        result = await board.pdfAi(
          String(payload?.op || "view"),
          String(payload?.claudeCardId || ""),
          payload?.args
        );
      } else if (type === "confirm") {
        const ok = await askFsConfirm({
          title: t("board.webAi.confirmTitle"),
          body: t("board.webAi.confirmBody", { label: String(payload?.label || "") }),
          okLabel: t("board.webAi.confirmOk"),
          cancelLabel: t("files.dialogCancel"),
          danger: true,
        });
        result = { ok };
      }
    } catch (err) {
      result = { error: err instanceof Error ? err.message : String(err) };
    }
    if (reqId) api.webAiReply(reqId, result);
  })();
});

/**
 * Empty space kept right of the last column. Glyphs that paint a little wider
 * than their cell (bold, Hangul fallback face, Nerd Font icons, Claude's
 * cursor block, sub-pixel rounding under board zoom) were clipped by the
 * card's overflow:hidden when cols filled the mount edge-to-edge. Patchbay
 * keeps a similar right padding and doesn't show the clipping.
 */
const TERM_RIGHT_GUTTER_PX = 6;

/** How many cols the mount can hold right now. */
function termTargetCols(tab: TabView): number {
  // Same math as fit() — FitAddon reserves the overlay scrollbar width.
  return tab.fit.proposeDimensions()?.cols ?? tab.term.cols;
}

/**
 * FitAddon floors parent/cell sizes; with Meslo NF / DPR the screen canvas can
 * still be a few px wider than the mount. We use overflow-x:hidden, so that
 * shows up as the last column clipped mid-glyph — not a scrollbar.
 *
 * Size to the parent width, then shave only if the canvas actually overflows.
 * Measure screen vs mount parent; never touch rows (scrollback).
 */
function fitTerminalWithoutHScroll(tab: TabView): void {
  const termEl = tab.term.element;
  const parent = termEl?.parentElement;
  if (!termEl || !parent) return;

  // Trust FitAddon's cols: it keeps the 14px overlay-scrollbar lane free.
  // Widening past it put Claude's last column under the scrollbar (clipped).
  tab.fit.fit();

  const parentW = parent.clientWidth;

  let guard = 0;
  while (tab.term.cols > 2 && guard++ < 16) {
    const screen = termEl.querySelector(".xterm-screen") as HTMLElement | null;
    // Layout sizes only (offset/client) — getBoundingClientRect breaks under board zoom.
    const screenW = screen?.offsetWidth ?? 0;
    if (screenW <= parentW - TERM_RIGHT_GUTTER_PX && termEl.scrollWidth <= parentW) break;
    tab.term.resize(tab.term.cols - 1, tab.term.rows);
  }
}

/**
 * After open we probe/fit before the board card finishes layout, then freeze
 * SIGWINCH so Claude's first prompt stays stable. The freeze used to also
 * swallow the real (wider) host size from ResizeObserver — Claude kept the
 * probe width and left a fat empty strip on the right. Allow grow-only fits
 * during the freeze, and one forced catch-up after it ends.
 */
function scheduleOpenTerminalFitGuard(tab: TabView, freezeMs: number): void {
  const delays = [120, 400, 900, freezeMs + 50];
  for (const ms of delays) {
    window.setTimeout(() => {
      if (!state.tabs.has(tab.id)) return;
      // After the freeze, catch up both ways — a card that shrank during the
      // freeze otherwise keeps the old cols and clips on the right.
      if (ms > freezeMs) {
        syncTerminalSize(tab, { force: true });
        return;
      }
      const target = termTargetCols(tab);
      // Only act when clearly underfitted — avoid shrink churn / prompt rewrite.
      if (target > tab.term.cols + 1) {
        syncTerminalSize(tab, { force: true });
      }
    }, ms);
  }
}

/**
 * A late font remeasure can change the cell width while the card box stays
 * the same — cols must follow, or the screen outgrows the mount and the
 * right edge clips. Force past the box-unchanged skip.
 */
function remeasureAndRefit(term: Terminal, tabId: string): void {
  remasureTermMetrics(term);
  const tab = state.tabs.get(tabId);
  if (tab) syncTerminalSize(tab, { force: true });
}

/**
 * Safety net (Patchbay does the same): whenever xterm's grid changes, the PTY
 * follows. Any path that resizes xterm without syncTerminalSize otherwise
 * leaves Claude wrapping at a wider width than the screen shows.
 */
function bindPtySizeToTerm(term: Terminal, tabId: string): void {
  let timer: number | undefined;
  term.onResize(() => {
    if (timer != null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = undefined;
      const tab = state.tabs.get(tabId);
      if (!tab || tab.term !== term) return;
      const { cols, rows } = term;
      if (tab.lastCols === cols && tab.lastRows === rows) return;
      tab.lastCols = cols;
      tab.lastRows = rows;
      void api.resizeTerminal(tabId, cols, rows);
    }, 80);
  });
}

/** Keep xterm + PTY sizes locked together — never resize one without the other. */
function syncTerminalSize(tab: TabView, opts?: { force?: boolean }): void {
  if (!isTabTerminalExpanded(tab.id)) return;
  const frozen =
    !opts?.force &&
    tab.sizeFreezeUntil != null &&
    Date.now() < tab.sizeFreezeUntil;
  if (frozen) {
    // Grow-only during freeze: opening often starts from a probe size smaller
    // than the real card. Shrinking still waits — that is what rewrites Claude.
    const target = termTargetCols(tab);
    if (target <= tab.term.cols + 1) return;
  }
  // FitAddon measures term.element.parent (= tab.el). If the box did not
  // change, skip fit entirely — mid-keystroke redraw makes glyphs look
  // jammed then "pop" apart, and SIGWINCH makes Claude rewrite the line.
  const boxW = tab.el.clientWidth;
  const boxH = tab.el.clientHeight;
  if (
    !opts?.force &&
    tab.lastHostW === boxW &&
    tab.lastHostH === boxH &&
    tab.lastCols > 0
  ) {
    return;
  }
  // Measure after layout; FitAddon can under-report mid CSS transition.
  fitTerminalWithoutHScroll(tab);
  tab.lastHostW = tab.el.clientWidth;
  tab.lastHostH = tab.el.clientHeight;
  const cols = tab.term.cols;
  const rows = tab.term.rows;
  if (tab.lastCols === cols && tab.lastRows === rows) return;
  tab.lastCols = cols;
  tab.lastRows = rows;
  void api.resizeTerminal(tab.id, cols, rows);
}

function scheduleTerminalFit(tab: TabView, immediate = false): void {
  if (tab.fitTimer != null) window.clearTimeout(tab.fitTimer);
  const run = () => {
    tab.fitTimer = undefined;
    syncTerminalSize(tab);
  };
  if (immediate) {
    requestAnimationFrame(run);
    return;
  }
  tab.fitTimer = window.setTimeout(run, 80);
}

/** Refit every open terminal after board layout (tile / arrange / unlock). */
function scheduleBoardTerminalRefit(): void {
  // Board-driven layout (정리 / 여백 맞춰 보기) resizes cards on purpose. The
  // open-time size freeze is grow-only, so it would keep terminals at the old
  // column count after a shrink — drop it for these tabs before refitting.
  for (const tab of state.tabs.values()) {
    tab.sizeFreezeUntil = undefined;
  }
  const run = () => refitTerminals({ force: true });
  requestAnimationFrame(() => {
    run();
    requestAnimationFrame(run);
  });
  window.setTimeout(run, 60);
  window.setTimeout(run, 180);
  // Card transition is 280ms; measure again once it has settled.
  window.setTimeout(run, 340);
}

function activateTab(tabId: string): void {
  state.activeTabId = tabId;
  filesFollowTabId = tabId;
  board.expandTerminal(tabId);
  const active = state.tabs.get(tabId);
  if (active) {
    requestAnimationFrame(() => {
      // Soft sync (skips if mount box unchanged). Never force on activate —
      // Claude Ink rewrites the prompt on unnecessary SIGWINCH.
      syncTerminalSize(active);
      active.term.focus();
    });
  }
  void syncFilesPanel();
  refreshStatusStrip();
  void refreshStripMetrics();
}

function orderedTabIds(): string[] {
  return [...state.tabs.keys()];
}

function focusTabAt(index: number): void {
  const ids = orderedTabIds();
  if (index < 0 || index >= ids.length) return;
  activateTab(ids[index]!);
}

function focusRelativeTab(delta: number): void {
  const ids = orderedTabIds();
  if (ids.length === 0) return;
  const current = state.activeTabId
    ? ids.indexOf(state.activeTabId)
    : 0;
  const next = (current + delta + ids.length) % ids.length;
  activateTab(ids[next]!);
}

function clearActiveTerminal(): void {
  const tab = state.activeTabId
    ? state.tabs.get(state.activeTabId)
    : undefined;
  tab?.term.clear();
}

function refitTerminals(opts?: { force?: boolean }): void {
  for (const tab of state.tabs.values()) {
    syncTerminalSize(tab, { force: opts?.force });
  }
}

type SettingsCategory = "general" | "board" | "inbox" | "tasks" | "issues" | "hosts" | "mobile" | "permissions" | "updates" | "help";

let activeNav: NavId = "sessions";
let workMode: WorkMode = "team";
try {
  if (localStorage.getItem("drift.mode") === "personal") workMode = "personal";
} catch { /* 저장소를 못 읽으면 협업 모드 */ }
let tasksUi: TasksUi | null = null;
let issuesSettings: ReturnType<typeof mountIssuesSettings> | null = null;
let teamPane: TeamPane | null = null;
let supportUi: SupportUi | null = null;
let mobileUi: MobileUi | null = null;
let hostsUi: HostsUi | null = null;
const modeCounts: Record<WorkMode, Record<string, number>> = { team: {}, personal: {} };
let taskSettings: ReturnType<typeof mountTaskSettings> | null = null;
let settingsModalOpen = false;
let navBeforeSettings: Exclude<NavId, "settings"> = "sessions";
let settingsCategory: SettingsCategory = "general";

type PermKind = "screen" | "accessibility";

async function renderSettingsPermissions(): Promise<void> {
  const host = document.getElementById("settings-perms");
  if (!host) return;
  const st = await api.permissions.status();
  if (!st.supported) {
    host.textContent = t("settings.perm.macOnly");
    return;
  }
  const rows: Array<{ kind: PermKind; label: string; ok: boolean }> = [
    { kind: "screen", label: t("settings.perm.screen"), ok: st.screen },
    { kind: "accessibility", label: t("settings.perm.accessibility"), ok: st.accessibility },
  ];
  host.innerHTML = rows
    .map(
      (r) => `<div class="settings-update-row">
        <span class="settings-perm"><b>${r.label}</b><small>${t(`settings.perm.${r.kind}.hint`)}</small></span>
        ${
          r.ok
            ? `<span class="settings-version">${t("settings.perm.granted")}</span>`
            : `<button type="button" class="settings-update-check" data-perm="${r.kind}">${t("settings.perm.allow")}</button>`
        }
      </div>`
    )
    .join("");
  host.querySelectorAll<HTMLButtonElement>("[data-perm]").forEach((btn) => {
    btn.onclick = () => {
      void api.permissions.request(btn.dataset.perm as PermKind).then(() => renderSettingsPermissions());
    };
  });
}

function setSettingsCategory(cat: SettingsCategory): void {
  settingsCategory = cat;
  document
    .querySelectorAll<HTMLButtonElement>("[data-settings-cat]")
    .forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.settingsCat === cat);
    });
  document
    .querySelectorAll<HTMLElement>("[data-settings-pane]")
    .forEach((pane) => {
      pane.classList.toggle("hidden", pane.dataset.settingsPane !== cat);
    });
  // These two name themselves: one of them has pages of its own.
  const page = document.getElementById("settings-page")!;
  page.textContent = document.querySelector(`[data-settings-cat="${cat}"] > span:last-child`)?.textContent ?? "";
  page.classList.toggle("hidden", cat === "tasks" || cat === "issues");
  if (cat === "permissions") void renderSettingsPermissions();
  if (cat === "tasks") void taskSettings?.show();
  if (cat === "issues") issuesSettings?.show();
  if (cat === "help") supportUi?.showHelp();
  if (cat === "hosts") void hostsUi?.settings.show();
  if (cat === "mobile") mobileUi?.show();
}

function openSettingsModal(category?: SettingsCategory): void {
  if (!settingsModalOpen) {
    if (activeNav !== "settings") {
      navBeforeSettings = activeNav as Exclude<NavId, "settings">;
    }
  }
  settingsModalOpen = true;
  els.modalSettings.classList.remove("hidden");
  applyDomI18n(els.modalSettings);
  document.querySelectorAll<HTMLElement>(".rail-btn[data-nav]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === "settings");
  });
  rail?.sync();
  setSettingsCategory(category ?? settingsCategory);
  renderSettingsVersion();
  void syncJournalBackupUi();
}

function closeSettingsModal(): void {
  if (!settingsModalOpen) return;
  settingsModalOpen = false;
  els.modalSettings.classList.add("hidden");
  activeNav = navBeforeSettings;
  document.querySelectorAll<HTMLElement>(".rail-btn[data-nav]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === activeNav);
  });
  rail?.sync();
}

let potomonTab: PotomonTab | null = null;

const POTOMON_UNLOCK_CLICKS = 5;
const POTOMON_UNLOCK_WINDOW_MS = 1600;

/** Session-only: restarting the app hides the rail tab again. */
let potomonUnlocked = false;

function isPotomonUnlocked(): boolean {
  return potomonUnlocked;
}

/** 숨김 IP PC 인지 (main 이 이 PC 의 IP 로 정한다). 숨김 PC 에서는 탭·위젯을 보이지 않는다. */
let potomonPcHidden = false;

// 메뉴 버튼은 만들지 않는다. 로고를 5번 누르면 보드 위 게임 창이 열린다(창 자체가 입구).
function setPotomonUnlocked(unlocked: boolean): void {
  potomonUnlocked = unlocked;
  window.dispatchEvent(new Event("potomon-visibility"));
}

/** 로고 5번 클릭: 게임 창을 연다. 다시 5번 누르면 닫는다. 숨김 PC 에서는 열지 않는다. */
function toggleGameFromLogo(): void {
  if (potomonPcHidden) return;
  setPotomonUnlocked(true);
  gameWindow.toggle();
}

void window.cursorTerm.potomon.hiddenPc().then((hidden) => {
  potomonPcHidden = hidden;
  setPotomonUnlocked(potomonUnlocked);
});

function wirePotomonEasterEgg(): void {
  const brand = document.getElementById("rail-brand");
  if (!brand) return;
  let clicks = 0;
  let lastAt = 0;
  setPotomonUnlocked(false);
  try {
    localStorage.removeItem("drift.potomonUnlocked");
  } catch {
    /* ignore */
  }
  brand.addEventListener("click", () => {
    const now = Date.now();
    clicks = now - lastAt > POTOMON_UNLOCK_WINDOW_MS ? 1 : clicks + 1;
    lastAt = now;
    if (clicks < POTOMON_UNLOCK_CLICKS) return;
    clicks = 0;
    toggleGameFromLogo();
  });
}

wirePotomonEasterEgg();

// 레일: 탭을 끌어 순서를 바꾸거나 "…" 팝오버로 넣고 뺀다 (rail-layout.ts)
rail = mountRailLayout({
  group: document.querySelector<HTMLElement>(".rail-top .rail-group")!,
  moreBtn: document.getElementById("rail-more")!,
  pop: document.getElementById("rail-more-pop")!,
  getActive: () => (settingsModalOpen ? "settings" : activeNav),
  go: (id) => setNav(id),
  mode: workMode,
});
syncModeSwitch();
document.querySelectorAll<HTMLButtonElement>("[data-mode-btn]").forEach((b) => {
  b.onclick = () => setWorkMode(b.dataset.modeBtn as WorkMode);
});

// 개인 AI 작업실: 왼쪽 업무 목록 + 보드 업무 카드 + 오른쪽 상세 (tasks-ui.ts)
let localNeed = 0;
let hostsNeed = 0;
tasksUi = mountTasksUi({
  listHost: document.getElementById("tasks-list-host")!,
  stageHost: document.getElementById("task-stage")!,
  viewBar: document.getElementById("task-view-bar")!,
  viewStage: document.getElementById("task-view-stage")!,
  boardStage: els.boardStage,
  onBadge: (n) => {
    rail?.setBadge("tasks", n + hostsNeed);
    localNeed = n;
    setModeBadge("personal", n);
  },
  show: () => {
    hostsUi?.here();
    if (workMode !== "personal") setWorkMode("personal");
    if (activeNav !== "tasks") setNav("tasks");
  },
  openSettings: (policy) => {
    openSettingsModal("tasks");
    if (policy) void taskSettings?.show(policy);
  },
  openIssueSettings: () => openSettingsModal("issues"),
  pickFolder: (from) => api.pickDirectory({ title: t("claude.pickCwd"), defaultPath: from }),
  defaultFolder: () => projectsRail?.getActiveCwd() || undefined,
  openFile: (p) => {
    void editorPane.openLocal(p).then((r) => {
      if (!r.ok) showToast(t("task.evidence.missing"), "error", { detail: p });
    });
  },
  openGit: (cwd) => {
    tasksUi?.close();
    gitPane?.open(cwd);
  },
  openWeb: (url, task) => {
    tasksUi?.close();
    board.addWeb(url, { taskId: task.id, sourceCardId: task.cardId });
  },
  onOpenDrawer: () => {
    gitPane?.close();
    if (workMode === "team") document.getElementById("task-stage")?.classList.remove("hidden");
  },
  showSessionCard: (cardId) => {
    const card = board.findCard(cardId);
    if (card?.kind !== "claude") return;
    board.setMinimized(cardId, false);
    board.bringToFront(cardId);
    board.focusCard(cardId);
    void focusClaudeTab(card.tabId);
  },
  settleSession: (cardId) => {
    const card = board.findCard(cardId);
    if (card?.kind === "claude" && card.agentStatus === "running") board.updateClaude(cardId, { agentStatus: "idle" });
  },
  endSession: (cardId) => {
    const card = board.findCard(cardId);
    if (card?.kind === "claude") void closeTab(card.tabId, { force: true });
  },
  retireSession: (cardId) => {
    const card = board.findCard(cardId);
    if (card?.kind === "claude" && card.minimized) void closeTab(card.tabId, { force: true });
  },
  board,
  onProject: (dir) => {
    showProjects();
    if (dir) projectsRail?.setActiveCwd(dir);
    syncBoardScope();
  },
  sessions: (dir) => board.getCards().flatMap((c) => {
    if (c.kind !== "claude" && c.kind !== "terminal") return [];
    if (dir !== null && cardProject(c) !== dir) return [];
    return [{ cardId: c.id, title: c.title, kind: c.kind, status: c.kind === "claude" ? (c.agentStatus ?? "idle") : "" }];
  }),
  openSession: (dir, kind) => {
    if (kind === "terminal") void openLocal({ cwd: dir });
    else void ensureClaudeThen(() => openClaudeSession({ cwd: dir }));
  },
  onChange: () => {
    hostsUi?.localChanged();
    showProjects();
    syncBoardScope();
    board.refreshLinks();
    inboxPane?.refreshLinked();
    teamPane?.refreshLinked();
  },
  limits: () => [
    ...(claudeStripUsage?.fiveHour ? [{ label: `Claude ${t("claude.usage.fiveHour")}`, left: 100 - claudeStripUsage.fiveHour.usedPercent }] : []),
    ...(claudeStripUsage?.sevenDay ? [{ label: `Claude ${t("claude.usage.sevenDay")}`, left: 100 - claudeStripUsage.sevenDay.usedPercent }] : []),
    ...(codexUsage?.windows ?? []).map((w) => ({ label: "Codex", left: 100 - w.usedPercent })),
  ],
});
const projectsNow = () => (workMode === "team" ? teamPane?.projects() : (hostsUi?.projects() ?? tasksUi?.projects())) ?? null;
projectSwitch = mountProjectSwitch(document.getElementById("project-switch")!, projectsNow);
// Of your own projects the list on the left shows more, chats included.
projectDock = mountProjectDock(document.getElementById("project-dock")!, () => (workMode === "team" ? projectsNow() : null));
window.addEventListener("keydown", (e) => {
  // ⌘⇧P / Ctrl+Shift+P: switch the project
  if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey || e.code !== "KeyP") return;
  e.preventDefault();
  e.stopPropagation();
  projectSwitch?.toggle();
}, true);

taskSettings = mountTaskSettings(document.getElementById("settings-tasks")!, api.tasks, () => { if (!hostsUi?.current()) tasksUi?.setActive(true); });

// 다른 컴퓨터에서 실행하는 업무: 같은 업무 화면을 그 컴퓨터에 연결해 보여 준다 (hosts-ui.ts)
hostsUi = mountHosts({
  api: api.hosts,
  bar: document.getElementById("tasks-env")!,
  listHost: document.getElementById("tasks-list-host")!,
  stageHost: document.getElementById("task-stage")!,
  viewStage: document.getElementById("task-view-stage")!,
  boardStage: els.boardStage,
  settingsHost: document.getElementById("settings-hosts")!,
  local: () => tasksUi,
  show: () => {
    if (workMode !== "personal") setWorkMode("personal");
    if (activeNav !== "tasks") setNav("tasks");
  },
  openSettings: () => openSettingsModal("hosts"),
  sessions: () => api.getSessions(),
  openTerminal: (at) => {
    if (settingsModalOpen) closeSettingsModal();
    setNav("sessions");
    if ("sessionId" in at) void openSsh(at.sessionId);
    else void openLocal({ title: at.distro }).then((tabId) => { if (tabId) void api.writeTerminal(tabId, `wsl.exe -d "${at.distro.replace(/["`$]/g, "")}"\r`); });
  },
  pickFolder: (title) => api.pickDirectory({ title }),
  openExternal: (url) => void api.openExternal(url),
  onNeed: (n) => {
    hostsNeed = n;
    rail?.setBadge("tasks", localNeed + n);
    setModeBadge("personal", n, "hosts");
  },
  onChange: showProjects,
  look: () => createTermTheme() ?? {},
});
issuesSettings = mountIssuesSettings(document.getElementById("settings-issues")!, api.issues, {
  projects: () => (tasksUi?.projects().rows() ?? []).map((p) => ({ dir: p.id, name: p.name })),
  pickFolder: () => api.pickDirectory({ title: t("claude.pickCwd") }),
});

// The engine has opened a session, with or without this window: the board gets a card that shows it.
async function showTaskSession(req: { cardId: string; tabId: string; taskId: string; title: string; cwd: string; agent: string; sessionId: string }): Promise<void> {
  const existing = board.findCard(req.cardId);
  if (existing?.kind === "claude") {
    if (existing.tabId === req.tabId) return;
    await closeTab(existing.tabId, { force: true });
  }
  // The request can overtake the event that draws the task's card.
  for (let i = 0; i < 20 && !board.findTaskCard(req.taskId); i++) await new Promise((r) => setTimeout(r, 50));
  const at = board.findTaskCard(req.taskId);
  const used = board.getCards().filter((c) => c.kind === "claude" && c.minimized && at && Math.abs(c.x - at.x) < 8 && c.y > at.y).length;
  await openClaudeSession({
    cwd: req.cwd,
    agent: req.agent === "claude" ? undefined : (req.agent as CardAgent),
    sessionId: req.sessionId || undefined,
    cardId: req.cardId,
    title: `${req.taskId} ${req.title}`.slice(0, 60),
    layout: { ...(at ? { x: at.x, y: at.y + at.h + 8 + used * 44 } : {}), minimized: true },
    activate: false,
  });
  board.refreshLinks();
}
api.tasks.onOpen((req) => void showTaskSession(req));

// 팀 서버의 업무: 왼쪽 목록 + 오른쪽 상세 (team-pane.ts). 서버가 없으면 연결 안내만 보인다.
teamPane = mountTeamPane({
  listHost: document.getElementById("team-list-host")!,
  stageHost: document.getElementById("team-stage")!,
  onBadge: (n) => {
    rail?.setBadge("team", n);
    setModeBadge("team", n, "team");
  },
  show: () => {
    if (workMode !== "team") setWorkMode("team");
    if (activeNav !== "team") setNav("team");
  },
  delegate: (seed) => tasksUi?.compose(seed),
  linkedTask: (entryId) => tasksUi?.linkedTo(entryId) ?? null,
  openTask: (id) => {
    if (workMode !== "personal") setWorkMode("personal");
    setNav("tasks");
    tasksUi?.open(id);
  },
  onProject: () => {
    showProjects();
    syncBoardScope();
  },
  issueSettings: () => openSettingsModal("issues"),
});

// 휴대폰 연결 (mobile-ui.ts)
mobileUi = mountMobile(document.getElementById("settings-mobile")!, api.mobile, (url) => void api.openExternal(url));

// 시작 안내, 상태 점검, 피드백 (support-ui.ts)
supportUi = mountSupport(document.getElementById("settings-help")!, {
  api: api.support,
  tasks: api.tasks,
  team: api.team,
  openExternal: (url) => void api.openExternal(url),
  runInTerminal: async (command) => {
    const tabId = await openLocal({ title: command });
    if (tabId) await api.writeTerminal(tabId, `${command}\r`);
  },
  pickFolder: () => api.pickDirectory({ title: t("claude.pickCwd") }),
  compose: (seed) => tasksUi?.compose(seed),
  showTeam: (at) => {
    if (workMode !== "team") setWorkMode("team");
    setNav("team");
    if (at) teamPane?.open(at.workspaceId, at.taskId);
  },
  openAiSettings: () => openSettingsModal("tasks"),
  openHelp: () => openSettingsModal("help"),
  screenName: () => document.querySelector(`.rail-btn[data-nav="${navBeforeSettings}"]`)?.getAttribute("aria-label") ?? navBeforeSettings,
  behindSettings: async (fn) => {
    els.modalSettings.classList.add("hidden");
    try {
      await new Promise((r) => setTimeout(r, 200));
      return await fn();
    } finally {
      els.modalSettings.classList.remove("hidden");
    }
  },
  closeSettings: closeSettingsModal,
});
window.addEventListener("error", (e) => api.support.logError(e.error instanceof Error ? (e.error.stack ?? e.message) : e.message));
window.addEventListener("unhandledrejection", (e) => api.support.logError(e.reason instanceof Error ? (e.reason.stack ?? e.reason.message) : String(e.reason)));

// 수신함: 왼쪽 목록 + 가운데 미리보기 + 보내기 창 + 설정 › 수신함 (inbox-pane.ts)
inboxPane = mountInboxPane({
  listHost: document.getElementById("inbox-list-host")!,
  stageHost: document.getElementById("inbox-stage")!,
  onBadge: (n) => {
    rail?.setBadge("inbox", n);
    setModeBadge("team", n, "inbox");
  },
  delegate: (seed) => tasksUi?.compose(seed),
  linkedTask: (entryId) => tasksUi?.linkedTo(entryId) ?? null,
  openTask: (id) => {
    if (workMode !== "personal") setWorkMode("personal");
    setNav("tasks");
    tasksUi?.open(id);
  },
  openSettings: () => openSettingsModal("inbox"),
  show: () => setNav("inbox"),
  openExternal: (url) => void api.openExternal(url),
  focusCard: (id) => board.focusCard(id),
  readFile: (p) => api.readFile(p),
});
inboxPane.mountSettings(document.getElementById("settings-inbox")!);

// 자동화: 예약된 Claude 실행. 카드 모드는 여기서 보드에 카드를 연다.
mountAutomationsPane({
  api,
  host: document.getElementById("automations-host")!,
  show: () => setNav("automations"),
  onMissedChange: (n) => {
    rail?.setBadge("automations", n);
  },
});
api.onAutomationOpenCard((req) => {
  void openClaudeSession({
    cwd: req.cwd,
    title: req.title,
    initialPrompt: req.prompt.replace(/\s*\n+\s*/g, " / "),
  });
});
void api.automationsRendererReady();

/** 도전 초대가 오면 게임 탭 레일에 빨간 뱃지. 수락·거절·만료·취소 시 지움. 탭은 자동 전환하지 않음. */
function setPotomonInviteBadge(on: boolean): void {
  const badge = document.getElementById("rail-potomon-badge");
  if (!badge) return;
  badge.classList.toggle("hidden", !on);
  badge.setAttribute("aria-hidden", on ? "false" : "true");
}

/** 상단 우측 도전 알람 — 게임 창을 안 보고 있어도 수락·거절 가능 */
const potomonInviteToast = document.getElementById("potomon-invite-toast")!;
const potomonInviteTitle = potomonInviteToast.querySelector("[data-invite-title]") as HTMLElement;
const potomonInviteSize = potomonInviteToast.querySelector("[data-invite-size]") as HTMLElement;
const potomonInviteCount = potomonInviteToast.querySelector("[data-invite-count]") as HTMLElement;
let potomonInviteUntil = 0;
let potomonInviteTick: ReturnType<typeof setInterval> | null = null;

function clearPotomonInviteTick() {
  if (potomonInviteTick) {
    clearInterval(potomonInviteTick);
    potomonInviteTick = null;
  }
}

function hidePotomonInviteToast() {
  clearPotomonInviteTick();
  potomonInviteUntil = 0;
  potomonInviteToast.hidden = true;
}

function tickPotomonInviteToast() {
  const secs = Math.ceil((potomonInviteUntil - Date.now()) / 1000);
  if (secs <= 0) {
    hidePotomonInviteToast();
    return;
  }
  potomonInviteCount.textContent = `${secs}초`;
}

function showPotomonInviteToast(data: {
  fromName?: string;
  size?: number;
  until?: number;
} | null) {
  if (!data) {
    hidePotomonInviteToast();
    return;
  }
  const until = Number(data.until) || Date.now() + 60_000;
  if (Date.now() >= until) {
    hidePotomonInviteToast();
    return;
  }
  potomonInviteUntil = until;
  potomonInviteTitle.textContent = `${data.fromName ?? "상대"} 님이 대전을 신청했어요`;
  potomonInviteSize.textContent = `${Math.max(1, Number(data.size) || 1)}마리`;
  tickPotomonInviteToast();
  potomonInviteToast.hidden = false;
  clearPotomonInviteTick();
  potomonInviteTick = setInterval(tickPotomonInviteToast, 250);
}

potomonInviteToast.querySelector("[data-invite-accept]")!.addEventListener("click", async () => {
  hidePotomonInviteToast();
  setPotomonInviteBadge(false);
  if (isPotomonUnlocked() && !potomonPcHidden) gameWindow.open();
  const r = await window.cursorTerm.potomon.act("respond", true);
  if (r?.error) showToast(String(r.error), "error");
});
potomonInviteToast.querySelector("[data-invite-decline]")!.addEventListener("click", () => {
  hidePotomonInviteToast();
  setPotomonInviteBadge(false);
  void window.cursorTerm.potomon.act("respond", false);
});
/** 허브 ↔ 대전 창 보드 좌표 연결선 */
let potomonBattleLinkSvg: SVGSVGElement | null = null;
function ensurePotomonBattleLinkSvg(): SVGSVGElement | null {
  const surface = board?.getSurface() ?? null;
  if (!surface) return null;
  if (potomonBattleLinkSvg?.isConnected) return potomonBattleLinkSvg;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("pt-battle-link-svg");
  svg.setAttribute("aria-hidden", "true");
  // board-links 아래·카드 위에 두어 선이 창 뒤로 깔리게
  const links = surface.querySelector(".board-links");
  if (links?.nextSibling) surface.insertBefore(svg, links.nextSibling);
  else surface.append(svg);
  potomonBattleLinkSvg = svg;
  return svg;
}
function updatePotomonBattleLink(): void {
  const svg = ensurePotomonBattleLinkSvg();
  if (!svg) return;
  const show = gameWindow.isOpen() && battleWindow.isOpen() && !battleWindow.isMinimized();
  svg.classList.toggle("hidden", !show);
  if (!show) {
    svg.replaceChildren();
    return;
  }
  const a = gameWindow.getRect();
  const b = battleWindow.getRect();
  const acx = a.x + a.w / 2;
  const acy = a.y + a.h / 2;
  const bcx = b.x + b.w / 2;
  const bcy = b.y + b.h / 2;
  let x1: number;
  let y1: number;
  let x2: number;
  let y2: number;
  if (Math.abs(bcx - acx) >= Math.abs(bcy - acy)) {
    if (bcx >= acx) {
      x1 = a.x + a.w;
      y1 = acy;
      x2 = b.x;
      y2 = bcy;
    } else {
      x1 = a.x;
      y1 = acy;
      x2 = b.x + b.w;
      y2 = bcy;
    }
  } else if (bcy >= acy) {
    x1 = acx;
    y1 = a.y + a.h;
    x2 = bcx;
    y2 = b.y;
  } else {
    x1 = acx;
    y1 = a.y;
    x2 = bcx;
    y2 = b.y + b.h;
  }
  const dx = Math.max(48, Math.abs(x2 - x1) * 0.45);
  const dy = Math.max(48, Math.abs(y2 - y1) * 0.45);
  const horizontal = Math.abs(x2 - x1) >= Math.abs(y2 - y1);
  const c1x = horizontal ? x1 + Math.sign(x2 - x1 || 1) * dx : x1;
  const c1y = horizontal ? y1 : y1 + Math.sign(y2 - y1 || 1) * dy;
  const c2x = horizontal ? x2 - Math.sign(x2 - x1 || 1) * dx : x2;
  const c2y = horizontal ? y2 : y2 - Math.sign(y2 - y1 || 1) * dy;
  const maxX = Math.max(a.x + a.w, b.x + b.w) + 80;
  const maxY = Math.max(a.y + a.h, b.y + b.h) + 80;
  svg.setAttribute("width", String(Math.max(2400, maxX)));
  svg.setAttribute("height", String(Math.max(1600, maxY)));
  svg.innerHTML = [
    `<path class="pt-battle-link" d="M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}" />`,
    `<circle class="pt-battle-link-dot" cx="${x1}" cy="${y1}" r="3.5" />`,
    `<circle class="pt-battle-link-dot" cx="${x2}" cy="${y2}" r="3.5" />`,
  ].join("");
}

let gameWindow!: ReturnType<typeof createPotomonWindow>;

// 대전 전용 플로트 — 허브와 연결선으로 이어진다
const battleWindow = createPotomonBattleWindow({
  host: () => board?.getSurface() ?? null,
  raise: (el) => board?.raiseElement(el),
  onFocus: () => board?.clearFocus(),
  defaultBeside: () => (gameWindow?.isOpen() ? gameWindow.getRect() : null),
  onClose: () => {
    window.cursorTerm.potomon.leave();
    updatePotomonBattleLink();
  },
});

// 게임 허브 창: 보드 위에 떠 있는 창. 처음 열 때 탭을 만들고, 열 때마다 목록을 새로 가져온다.
gameWindow = createPotomonWindow({
  mountBody: (el) => {
    potomonTab = mountPotomonTab(el, { openSettings: () => openSettingsModal("inbox") });
    potomonTab.mountArena(battleWindow);
    potomonTab.onArenaDismiss(() => {
      battleWindow.close();
      updatePotomonBattleLink();
    });
  },
  onOpen: () => potomonTab?.show(),
  onToggle: (open) => {
    document.querySelectorAll<HTMLElement>(".rail-btn[data-nav='potomon']").forEach((b) => b.classList.toggle("active", open));
    window.dispatchEvent(new Event("potomon-visibility"));
    updatePotomonBattleLink();
  },
  host: () => board?.getSurface() ?? null,
  raise: (el) => board?.raiseElement(el),
  onFocus: () => board?.clearFocus(),
});

gameWindow.onLayout(updatePotomonBattleLink);
battleWindow.onLayout(updatePotomonBattleLink);
board.root.addEventListener("board:refit-terminals", () => {
  updatePotomonBattleLink();
});

function battleWindowTitle(data: any): string {
  if (!data) return "대전";
  if (data.watch) {
    return `관전 · ${data.foeName ?? data.names?.a ?? "?"} vs ${data.names?.b ?? "?"}`;
  }
  return data.foeName ? `대전 · ${data.foeName}` : "대전";
}

function syncPotomonBattleWindow(data: any): void {
  if (!isPotomonUnlocked() || potomonPcHidden) return;
  if (!data || data.closed) {
    battleWindow.close();
    updatePotomonBattleLink();
    return;
  }
  gameWindow.open();
  battleWindow.setTitle(battleWindowTitle(data));
  battleWindow.open();
  updatePotomonBattleLink();
}

window.cursorTerm.potomon.onEvent((ev, data) => {
  if (ev === "potomon:battle") {
    syncPotomonBattleWindow(data);
    return;
  }
  if (ev !== "potomon:invite") return;
  setPotomonInviteBadge(!!data);
  showPotomonInviteToast(data);
  // 상단 우측 알람에서 바로 응답 가능 — 창은 강제 오픈하지 않음(다른 작업 방해 ↓)
  // 수락 시에만 게임 창을 연다(위 accept 핸들러).
});

/** 껐다 켜도 돌아올 탭. 보드를 가리거나 임시로 뜨는 화면(회의·에이전트·설정·게임)은 뺀다. */
const LAST_NAV_KEY = "drift.lastNav";
const RESTORABLE_NAVS = new Set<NavId>(["sessions", "projects", "files", "flows", "automations", "journal", "inbox", "team", "tasks"]);

function restoreLastNav(): void {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(LAST_NAV_KEY);
  } catch { /* 저장소를 못 읽으면 기본 탭 */ }
  // Personal mode starts at the task list unless another tab was left open.
  if (!saved && workMode === "personal") saved = "tasks";
  if (!saved || saved === "sessions" || !RESTORABLE_NAVS.has(saved as NavId)) return;
  if (!rail?.has(saved as RailNavId)) return;
  setNav(saved as NavId);
}

/** Personal AI workspace or team collaboration: same board, different tabs first. */
const MODE_KEY = "drift.mode";
const lastNavByMode = new Map<WorkMode, NavId>();

function setWorkMode(next: WorkMode): void {
  if (next !== workMode) lastNavByMode.set(workMode, activeNav);
  workMode = next;
  try {
    localStorage.setItem(MODE_KEY, next);
  } catch { /* 저장 못 해도 동작에는 영향 없음 */ }
  syncModeSwitch();
  showProjects();
  syncBoardScope();
  rail?.setMode(next);
  const nav = lastNavByMode.get(next) ?? (next === "personal" ? "tasks" : teamPane?.configured() || !inboxPane?.configured() ? "team" : "inbox");
  setNav(rail?.has(nav as RailNavId) ? nav : "sessions");
}

function syncModeSwitch(): void {
  document.documentElement.dataset.mode = workMode;
  document.querySelectorAll<HTMLButtonElement>("[data-mode-btn]").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.modeBtn === workMode));
  });
}

/** What needs the user in the other mode stays visible on the switch. */
function setModeBadge(mode: WorkMode, count: number, from = "tasks"): void {
  modeCounts[mode][from] = count;
  const n = Object.values(modeCounts[mode]).reduce((a, b) => a + b, 0);
  const el = document.querySelector<HTMLElement>(`[data-mode-badge="${mode}"]`);
  if (el) el.textContent = n > 0 ? (n > 99 ? "99+" : String(n)) : "";
}

function setNav(id: NavId): void {
  if (id === "potomon" && (!isPotomonUnlocked() || potomonPcHidden)) return;
  if (id === "potomon") {
    // 게임은 탭이 아니라 보드 위 창으로 연다. 보드는 그대로 둔다.
    gameWindow.toggle();
    return;
  }
  if (id === "settings") {
    if (settingsModalOpen) closeSettingsModal();
    else openSettingsModal();
    return;
  }
  if (settingsModalOpen) {
    settingsModalOpen = false;
    els.modalSettings.classList.add("hidden");
  }
  activeNav = id;
  if (RESTORABLE_NAVS.has(id)) {
    try {
      localStorage.setItem(LAST_NAV_KEY, id);
    } catch { /* 저장 못 해도 동작에는 영향 없음 */ }
  }
  document.querySelectorAll<HTMLElement>(".rail-btn[data-nav]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.nav === id);
  });
  rail?.sync();
  rail?.closeMore();
  document.querySelectorAll<HTMLElement>(".nav-view[data-view]").forEach((view) => {
    view.classList.toggle("hidden", view.dataset.view !== id);
  });
  const meetings = id === "meetings";
  const inbox = id === "inbox";
  const team = id === "team";
  // A chat of the personal mode does not lie over the team's board; it is there again in its own mode.
  document.getElementById("task-stage")?.classList.toggle("hidden", meetings || inbox || team || (workMode === "team" && id !== "tasks"));
  teamPane?.setActive(team);
  if (hostsUi) hostsUi.setActive(id === "tasks");
  else tasksUi?.setActive(id === "tasks");
  // 수신함은 보드 위 창으로 뜬다. 보드는 그대로 둔다.
  els.boardStage.classList.toggle("hidden", meetings);
  els.meetingStage.classList.toggle("hidden", !meetings);
  document.getElementById("inbox-stage")?.classList.toggle("hidden", !inbox);
  // Git 서랍은 탭과 따로 열려 있지만, 같은 자리를 쓰는 창이 뜨는 동안은 비켜 준다.
  document.getElementById("git-stage")?.classList.toggle("hidden", meetings || inbox || team);
  const mainStage = document.getElementById("main-stage");
  mainStage?.classList.toggle("mode-meetings", meetings);
  inboxPane?.setActive(inbox);
  window.dispatchEvent(new Event("potomon-visibility"));
  if (id === "files") void syncFilesPanel(true);
  if (id === "flows") void refreshFlowList();
  if (id === "projects") void projectsRail?.refresh();
  if (id === "journal") void journal.refreshJournalList();
  if (meetings) {
    void refreshMeetingList();
    syncMeetingStageEmpty();
  } else {
    requestAnimationFrame(() => refitTerminals());
  }
  refreshStatusStrip();
}

function openSettings(): void {
  openSettingsModal("general");
}

function splitChordTokens(chord: string): string[] {
  // Keep compound / gesture chords as a single chip.
  if (
    chord.includes(" + ") ||
    chord.includes("…") ||
    /[←↑→↓]{2,}/.test(chord)
  ) {
    return [chord];
  }
  if (/[⌘⌥⇧]/.test(chord)) {
    const tokens: string[] = [];
    for (const ch of chord) {
      if ("⌘⌥⇧".includes(ch)) tokens.push(ch);
      else break;
    }
    const rest = chord.slice(tokens.length);
    if (rest) tokens.push(rest);
    return tokens.length ? tokens : [chord];
  }
  return chord
    .split("+")
    .map((s) => s.trim())
    .filter(Boolean);
}

function renderShortcutsPanel(filterRaw = ""): void {
  const q = filterRaw.trim().toLowerCase();
  const list = els.shortcutsList;
  list.innerHTML = "";
  let shown = 0;
  for (const category of SHORTCUT_CATEGORIES) {
    const items = SHORTCUTS.filter((s) => s.category === category).filter(
      (s) => {
        if (!q) return true;
        const label = t(s.labelKey).toLowerCase();
        const chord = chordFor(s).toLowerCase();
        const cat = t(`shortcuts.cat.${category}`).toLowerCase();
        return label.includes(q) || chord.includes(q) || cat.includes(q);
      }
    );
    if (items.length === 0) continue;
    const group = document.createElement("section");
    group.className = "shortcuts-group";
    const title = document.createElement("h3");
    title.className = "shortcuts-group-title";
    title.textContent = t(`shortcuts.cat.${category as ShortcutCategory}`);
    group.append(title);
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "shortcuts-row";
      const label = document.createElement("span");
      label.className = "shortcuts-label";
      label.textContent = t(item.labelKey);
      const keys = document.createElement("span");
      keys.className = "shortcuts-keys";
      for (const token of splitChordTokens(chordFor(item))) {
        const kbd = document.createElement("kbd");
        kbd.className = "shortcuts-key";
        kbd.textContent = token;
        keys.append(kbd);
      }
      row.append(label, keys);
      group.append(row);
      shown += 1;
    }
    list.append(group);
  }
  if (shown === 0) {
    const empty = document.createElement("p");
    empty.className = "shortcuts-empty";
    empty.textContent = t("shortcuts.empty");
    list.append(empty);
  }
}

function openShortcutsPanel(): void {
  els.modalShortcuts.classList.remove("hidden");
  renderShortcutsPanel(els.shortcutsFilter.value);
  applyDomI18n(els.modalShortcuts);
  requestAnimationFrame(() => {
    els.shortcutsFilter.focus();
    els.shortcutsFilter.select();
  });
}

function closeShortcutsPanel(): void {
  els.modalShortcuts.classList.add("hidden");
}

function closeTopModal(): boolean {
  if (!els.modalSettings.classList.contains("hidden")) {
    closeSettingsModal();
    return true;
  }
  if (!els.modalShortcuts.classList.contains("hidden")) {
    closeShortcutsPanel();
    return true;
  }
  if (!els.modalSsh.classList.contains("hidden")) {
    closeSshModal();
    return true;
  }
  return false;
}

// 새 버전은 창 위쪽 바로 알리고, 받기를 누르면 뒤에서 받는다 (update-bar.ts)
const updateBar = mountUpdateBar({
  host: document.body,
  api,
  onChange: () => renderSettingsUpdateUi(),
});

api.onUpdateAvailable((payload) => {
  settingsUpdateUi = {
    status: "available",
    latestVersion: payload.version,
    error: "",
    update: payload,
  };
  renderSettingsUpdateUi();
});

/** 에디터의 .md 를 수신함으로: 저장 안 된 변경이 있으면 먼저 저장한다(보내는 것은 디스크의 파일) */
async function sendEditorDocToInbox(doc: { path: string; dirty: boolean }): Promise<void> {
  if (doc.dirty) {
    const ok = await editorPane.saveActive();
    if (ok === false) return;
  }
  await inboxPane?.openSend(doc.path);
}

function handleShortcut(payload: {
  action: string;
  index?: number;
}): void {
  switch (payload.action) {
    case "inbox-send": {
      const doc = editorPane.getActiveLocalMd();
      if (doc) void sendEditorDocToInbox(doc);
      else showToast("수신함으로 보낼 .md 를 에디터에서 먼저 열어 주세요", "info", { detail: "파일 트리에서 .md 를 우클릭해 보낼 수도 있습니다" });
      break;
    }
    case "new-local":
      void openLocal();
      break;
    case "close-tab":
      // Close the focused surface first (editor → board card → terminal tab).
      if (editorPane.isFocused()) {
        void editorPane.closeActive();
        break;
      }
      {
        const focus = board.getFocus();
        if (focus?.kind === "flow") {
          closeFlowCard(focus.cardId);
          break;
        }
        if (focus?.kind === "flowInspect") {
          board.removeCard(focus.cardId);
          break;
        }
      }
      if (state.activeTabId) void closeTab(state.activeTabId);
      break;
    case "save":
      if (editorPane.isOpen()) void editorPane.saveActive();
      break;
    case "find":
      if (editorPane.isFocused()) {
        editorPane.find();
      } else if (!document.activeElement?.closest(".xterm") && inboxPane?.find()) {
        /* 수신함 미리보기 창 본문 찾기 */
      } else if (state.activeTabId && state.tabs.has(state.activeTabId)) {
        openTerminalFind(state.activeTabId);
      } else if (editorPane.isOpen()) {
        editorPane.find();
      }
      break;
    case "toggle-comment":
      if (editorPane.isOpen()) editorPane.toggleComment();
      break;
    case "clear":
      clearActiveTerminal();
      break;
    case "prev-tab":
      focusRelativeTab(-1);
      break;
    case "next-tab":
      focusRelativeTab(1);
      break;
    case "focus-tab":
      if (typeof payload.index === "number") focusTabAt(payload.index);
      break;
    case "settings":
      openSettings();
      break;
    case "keyboard-shortcuts":
      openShortcutsPanel();
      break;
    case "refit-terminals":
      requestAnimationFrame(() => refitTerminals());
      break;
    case "arrange-cards":
      board.arrangeCards();
      break;
    case "fit-terminals":
      board.fitOpenTerminals();
      break;
    case "broadcast-input":
      toggleBroadcastInput();
      break;
    default:
      break;
  }
}

let broadcastOn = false;
const broadcastMembers = new Set<string>();

function syncBroadcastChrome(): void {
  board.syncBroadcastUi(broadcastOn, broadcastMembers);
}

function setBroadcastInput(on: boolean): void {
  if (on === broadcastOn) {
    syncBroadcastChrome();
    return;
  }
  broadcastOn = on;
  if (on) {
    broadcastMembers.clear();
    for (const card of board.getCards()) {
      if (card.kind === "terminal" && !card.minimized) {
        broadcastMembers.add(card.tabId);
      }
    }
    showToast(t("board.broadcastOnToast"), "info");
  } else {
    broadcastMembers.clear();
  }
  syncBroadcastChrome();
}

let lastBroadcastToggleAt = 0;

function toggleBroadcastInput(): void {
  // Menu accelerator + xterm/window keydown can both fire for ⌥⌘B;
  // ignore the duplicate so we don't on→off in one keypress.
  const now = Date.now();
  if (now - lastBroadcastToggleAt < 250) return;
  lastBroadcastToggleAt = now;
  setBroadcastInput(!broadcastOn);
}

function toggleBroadcastMember(tabId: string): void {
  if (!broadcastOn) return;
  if (broadcastMembers.has(tabId)) broadcastMembers.delete(tabId);
  else broadcastMembers.add(tabId);
  syncBroadcastChrome();
}

function removeBroadcastMember(tabId: string): void {
  if (!broadcastMembers.has(tabId)) return;
  broadcastMembers.delete(tabId);
  if (broadcastOn) syncBroadcastChrome();
}

function fanoutBroadcastInput(sourceTabId: string, data: string): void {
  if (!broadcastOn || !broadcastMembers.has(sourceTabId)) return;
  for (const tabId of broadcastMembers) {
    if (tabId === sourceTabId) continue;
    if (!state.tabs.has(tabId)) continue;
    void api.writeTerminal(tabId, data);
  }
}

async function ensureActiveLocalTab(): Promise<TabView> {
  const followed = filesFollowTabId
    ? state.tabs.get(filesFollowTabId)
    : undefined;
  if (followed?.kind === "local") return followed;
  const active = state.activeTabId
    ? state.tabs.get(state.activeTabId)
    : undefined;
  if (active?.kind === "local") return active;
  for (const tab of state.tabs.values()) {
    if (tab.kind === "local") {
      activateTab(tab.id);
      return tab;
    }
  }
  await openLocal();
  const tab = state.activeTabId
    ? state.tabs.get(state.activeTabId)
    : undefined;
  if (!tab || tab.kind !== "local") throw new Error("No local terminal tab");
  return tab;
}

/**
 * Board surface uses CSS `transform: scale(zoom)`. xterm maps mouse with
 * getBoundingClientRect (scaled) / css.cell (unscaled), so selection lands
 * on the wrong row/col whenever zoom ≠ 1. Recompute in layout space.
 */
function patchXtermMouseForCssTransform(term: Terminal): void {
  type RenderDims = {
    dimensions: {
      css: {
        cell: { width: number; height: number };
        canvas: { width: number; height: number };
      };
    };
  };
  type MouseSvc = {
    getCoords: (
      event: MouseEvent,
      element: HTMLElement,
      colCount: number,
      rowCount: number,
      isSelection?: boolean
    ) => [number, number] | undefined;
    getMouseReportCoords: (
      event: MouseEvent,
      element: HTMLElement
    ) =>
      | { col: number; row: number; x: number; y: number }
      | undefined;
    _renderService: RenderDims;
    _charSizeService: { hasValidSize: boolean };
  };
  const core = (
    term as unknown as {
      _core?: { _mouseService?: MouseSvc; _charSizeService?: { hasValidSize: boolean } };
    }
  )._core;
  const mouse = core?._mouseService;
  if (!mouse) return;

  const cssScale = (el: HTMLElement): number => {
    const layout = el.offsetWidth;
    if (layout <= 0) return 1;
    const visual = el.getBoundingClientRect().width;
    const s = visual / layout;
    return Number.isFinite(s) && s > 0.01 ? s : 1;
  };

  const localPoint = (
    event: MouseEvent,
    element: HTMLElement
  ): { x: number; y: number } => {
    const scale = cssScale(element);
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    const padL = parseInt(style.paddingLeft, 10) || 0;
    const padT = parseInt(style.paddingTop, 10) || 0;
    // rect is scaled; computed padding is layout px — scale padding to match, then unscale.
    return {
      x: (event.clientX - rect.left - padL * scale) / scale,
      y: (event.clientY - rect.top - padT * scale) / scale,
    };
  };

  mouse.getCoords = (event, element, colCount, rowCount, isSelection) => {
    if (!mouse._charSizeService.hasValidSize) return undefined;
    const { x, y } = localPoint(event, element);
    const cellW = mouse._renderService.dimensions.css.cell.width;
    const cellH = mouse._renderService.dimensions.css.cell.height;
    if (cellW <= 0 || cellH <= 0) return undefined;
    let col = Math.ceil((x + (isSelection ? cellW / 2 : 0)) / cellW);
    let row = Math.ceil(y / cellH);
    col = Math.min(Math.max(col, 1), colCount + (isSelection ? 1 : 0));
    row = Math.min(Math.max(row, 1), rowCount);
    return [col, row];
  };

  mouse.getMouseReportCoords = (event, element) => {
    if (!mouse._charSizeService.hasValidSize) return undefined;
    const pt = localPoint(event, element);
    const cellW = mouse._renderService.dimensions.css.cell.width;
    const cellH = mouse._renderService.dimensions.css.cell.height;
    const canvasW = mouse._renderService.dimensions.css.canvas.width;
    const canvasH = mouse._renderService.dimensions.css.canvas.height;
    const x = Math.min(Math.max(pt.x, 0), canvasW - 1);
    const y = Math.min(Math.max(pt.y, 0), canvasH - 1);
    return {
      col: Math.floor(x / cellW),
      row: Math.floor(y / cellH),
      x: Math.floor(x),
      y: Math.floor(y),
    };
  };
}

function createTermTheme(): ConstructorParameters<typeof Terminal>[0] {
  return {
    cursorBlink: true,
    fontFamily: TERM_FONT_FAMILY,
    fontSize: TERM_FONT_SIZE,
    // Meslo / Powerline (agnoster) needs leading — lineHeight 1 clips glyphs;
    // 1.25 leaves room at awkward card heights after FitAddon flooring.
    lineHeight: 1.25,
    // Keep 0 — negative spacing made typed glyphs look jammed together.
    // Horizontal overflow is handled by fitTerminalWithoutHScroll + overflow-x.
    letterSpacing: 0,
    // Cleared box-drawing / block glyphs render closer to iTerm.
    customGlyphs: true,
    rescaleOverlappingGlyphs: true,
    // Required to set term.unicode.activeVersion (Hangul width).
    allowProposedApi: true,
    theme: {
      background: "#0c0e12",
      foreground: "#d7dde6",
      cursor: "#5b9fd4",
      cursorAccent: "#0c0e12",
      selectionBackground: "rgba(91, 159, 212, 0.28)",
      // xterm 6 overlay scrollbar (auto-hides when not scrolling).
      scrollbarSliderBackground: "rgba(255, 255, 255, 0.12)",
      scrollbarSliderHoverBackground: "rgba(255, 255, 255, 0.2)",
      scrollbarSliderActiveBackground: "rgba(255, 255, 255, 0.28)",
      black: "#1a1f28",
      red: "#d97884",
      green: "#3dbf7a",
      yellow: "#d4a35a",
      blue: "#5b9fd4",
      magenta: "#a78bfa",
      cyan: "#4ecdc4",
      white: "#d7dde6",
      brightBlack: "#6b7382",
      brightRed: "#e8a0a8",
      brightGreen: "#6fd49a",
      brightYellow: "#e0b87a",
      brightBlue: "#7eb6e0",
      brightMagenta: "#c4b5fd",
      brightCyan: "#7dddd7",
      brightWhite: "#f2f4f7",
    },
  };
}

function createTerminalFindBar(tabId: string): {
  bar: HTMLDivElement;
  input: HTMLInputElement;
} {
  const bar = document.createElement("div");
  bar.className = "term-find cm-simple-find hidden";
  bar.innerHTML = `
    <span class="cm-simple-find-ico" aria-hidden="true">${icons.search(14)}</span>
    <input class="cm-simple-find-input" type="text" data-i18n-placeholder="term.find" placeholder="${t("term.find")}" autocomplete="off" spellcheck="false" />
    <div class="cm-simple-find-actions">
      <button type="button" class="cm-simple-find-btn" data-find="prev" data-i18n-title="term.findPrev" title="${t("term.findPrev")}" aria-label="${t("term.findPrev")}">${icons.chevronUp(14)}</button>
      <button type="button" class="cm-simple-find-btn" data-find="next" data-i18n-title="term.findNext" title="${t("term.findNext")}" aria-label="${t("term.findNext")}">${icons.chevronDown(14)}</button>
      <button type="button" class="cm-simple-find-btn" data-find="close" data-i18n-title="term.findClose" title="${t("term.findClose")}" aria-label="${t("term.findClose")}">${icons.close(14)}</button>
    </div>
  `;
  const input = bar.querySelector(".cm-simple-find-input") as HTMLInputElement;

  const runSearch = (dir: "next" | "prev") => {
    const tab = state.tabs.get(tabId);
    if (!tab) return;
    const q = input.value;
    if (!q) {
      tab.search.clearDecorations();
      return;
    }
    if (dir === "prev") tab.search.findPrevious(q, TERM_SEARCH_OPTS);
    else tab.search.findNext(q, TERM_SEARCH_OPTS);
  };

  input.addEventListener("input", () => {
    const tab = state.tabs.get(tabId);
    if (!tab) return;
    const q = input.value;
    if (!q) {
      tab.search.clearDecorations();
      return;
    }
    tab.search.findNext(q, TERM_SEARCH_OPTS);
  });

  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeTerminalFind(tabId);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      runSearch(e.shiftKey ? "prev" : "next");
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "g") {
      e.preventDefault();
      e.stopPropagation();
      runSearch(e.shiftKey ? "prev" : "next");
    }
  });

  bar.addEventListener("mousedown", (e) => {
    if (e.target !== input) e.preventDefault();
  });

  bar.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest(
      "[data-find]"
    ) as HTMLElement | null;
    const action = btn?.dataset.find;
    if (!action) return;
    e.preventDefault();
    if (action === "prev") runSearch("prev");
    else if (action === "next") runSearch("next");
    else if (action === "close") closeTerminalFind(tabId);
    if (action !== "close") input.focus();
  });

  return { bar, input };
}

function openTerminalFind(tabId: string): void {
  const tab = state.tabs.get(tabId);
  if (!tab) return;
  // Only one terminal find bar at a time.
  for (const other of state.tabs.values()) {
    if (other.id !== tabId) closeTerminalFind(other.id, false);
  }
  tab.findBar.classList.remove("hidden");
  applyDomI18n(tab.findBar);
  requestAnimationFrame(() => {
    tab.findInput.focus();
    tab.findInput.select();
    if (tab.findInput.value) {
      tab.search.findNext(tab.findInput.value, TERM_SEARCH_OPTS);
    }
  });
}

function closeTerminalFind(tabId: string, focusTerm = true): void {
  const tab = state.tabs.get(tabId);
  if (!tab) return;
  tab.findBar.classList.add("hidden");
  tab.search.clearDecorations();
  if (focusTerm) {
    try {
      tab.term.focus();
    } catch {
      /* disposed */
    }
  }
}

/**
 * Shift+Enter → ESC CR (what Claude Code's /terminal-setup binds): a newline
 * in the prompt instead of submit. xterm otherwise sends a bare CR. While
 * Hangul is still composing, wait for compositionend so the committed
 * syllable lands before the newline.
 */
function handleShiftEnter(term: Terminal, ev: KeyboardEvent, send: (data: string) => void): boolean {
  if (ev.key !== "Enter" || !ev.shiftKey || ev.metaKey || ev.ctrlKey || ev.altKey) return false;
  ev.preventDefault();
  const composing = ev.isComposing || ev.keyCode === 229;
  const ta = term.textarea;
  if (composing && ta) {
    ta.addEventListener("compositionend", () => window.setTimeout(() => send("\x1b\r"), 0), {
      once: true,
    });
  } else {
    send("\x1b\r");
  }
  return true;
}

function mountTabView(
  tabId: string,
  title: string,
  kind: "local" | "ssh",
  opts?: {
    activate?: boolean;
    cardId?: string;
    cwd?: string;
    sshSessionId?: string;
    layout?: Partial<
      Pick<TerminalCard, "x" | "y" | "w" | "h" | "minimized" | "z">
    >;
  }
): TabView {
  board.upsertTerminal({
    tabId,
    title,
    activate: opts?.activate !== false,
    cardId: opts?.cardId,
    cwd: opts?.cwd,
    sshSessionId: opts?.sshSessionId,
    x: opts?.layout?.x,
    y: opts?.layout?.y,
    w: opts?.layout?.w,
    h: opts?.layout?.h,
    minimized: opts?.layout?.minimized,
    z: opts?.layout?.z,
  });
  const host = board.getTerminalHost(tabId);
  if (!host) throw new Error("Terminal host missing");
  const el = document.createElement("div");
  el.style.height = "100%";
  host.append(el);
  const { bar: findBar, input: findInput } = createTerminalFindBar(tabId);
  host.append(findBar);

  const term = new Terminal(createTermTheme());
  const fit = new FitAddon();
  const search = new SearchAddon();
  const unicode11 = new Unicode11Addon();
  term.loadAddon(fit);
  term.loadAddon(search);
  term.loadAddon(unicode11);
  term.open(el);
  installXtermImeFixes(term);
  installXtermPaintFix(term);
  attachTerminalLinkHandlers(term, {
    onWebUrl: (href, ev) => void handleTerminalWebLink(href, tabId, ev),
    onPath: (text, ev) => void handleTerminalPathLink(tabId, text, ev),
  });
  patchXtermMouseForCssTransform(term);
  try {
    // Hangul etc. must be width 2 like macOS zsh wcwidth, or wraps corrupt the prompt.
    term.unicode.activeVersion = "11";
  } catch (err) {
    console.warn("unicode11 activate failed", err);
  }
  remasureTermMetrics(term);
  window.setTimeout(() => remeasureAndRefit(term, tabId), 300);
  window.setTimeout(() => remeasureAndRefit(term, tabId), 1500);
  bindPtySizeToTerm(term, tabId);

  const stray = guardTerminalKeys(term, strayKeyToast);
  term.onData((data) => {
    if (!stray.data(data)) return;
    void api.writeTerminal(tabId, data);
    fanoutBroadcastInput(tabId, data);
  });

  term.attachCustomKeyEventHandler((ev) => {
    if (!stray.key(ev)) return false;
    if (ev.key === "Enter" && ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      if (ev.type === "keydown") {
        handleShiftEnter(term, ev, (data) => {
          void api.writeTerminal(tabId, data);
          fanoutBroadcastInput(tabId, data);
        });
      }
      return false;
    }
    if (ev.type !== "keydown") return true;
    if (
      ev.key === "Escape" &&
      !ev.metaKey &&
      !ev.ctrlKey &&
      !ev.altKey
    ) {
      const openFind = state.tabs.get(tabId);
      if (openFind && !openFind.findBar.classList.contains("hidden")) {
        closeTerminalFind(tabId);
        return false;
      }
      if (broadcastOn) {
        setBroadcastInput(false);
        return false;
      }
    }
    if (isBoardChordEvent(ev)) {
      // View menu / board chords — swallow so the PTY never sees them
      // (and so we don't double-toggle with the accelerator).
      const k = ev.key.toLowerCase();
      const boardKeys = isMacPlatform()
        ? new Set(["a", "s", "f", "b"])
        : new Set(["a", "e", "g", "b"]);
      if (
        boardKeys.has(k) ||
        ev.key === "ArrowLeft" ||
        ev.key === "ArrowRight" ||
        ev.key === "ArrowUp" ||
        ev.key === "ArrowDown"
      ) {
        return false;
      }
    }
    const mod = ev.metaKey || ev.ctrlKey;
    if (!mod || ev.altKey) return true;
    const key = ev.key.toLowerCase();
    if (key === "f" && !ev.shiftKey) {
      // Menu accelerator also sends find; swallow so the PTY never sees ⌘F.
      openTerminalFind(tabId);
      return false;
    }
    if (key === "g") {
      const tab = state.tabs.get(tabId);
      if (tab && !tab.findBar.classList.contains("hidden") && tab.findInput.value) {
        if (ev.shiftKey) tab.search.findPrevious(tab.findInput.value, TERM_SEARCH_OPTS);
        else tab.search.findNext(tab.findInput.value, TERM_SEARCH_OPTS);
        return false;
      }
    }
    if (key === "k" && !ev.shiftKey) {
      term.clear();
      // Local UI clear — also wipe linked broadcast terminals' scrollback.
      if (broadcastOn && broadcastMembers.has(tabId)) {
        for (const otherId of broadcastMembers) {
          if (otherId === tabId) continue;
          state.tabs.get(otherId)?.term.clear();
        }
      }
      return false;
    }
    if (key === "c" && !ev.shiftKey && term.hasSelection()) {
      void copyText(term.getSelection());
      return false;
    }
    return true;
  });

  const view: TabView = {
    id: tabId,
    title,
    kind,
    term,
    fit,
    search,
    el,
    findBar,
    findInput,
    stray,
    lastCols: 0,
    lastRows: 0,
  };
  // Board card resize / tile / arrange change the host box — keep PTY cols in sync.
  view.hostRo = new ResizeObserver(() => {
    scheduleTerminalFit(view);
  });
  view.hostRo.observe(host);
  state.tabs.set(tabId, view);
  activateTab(tabId);
  return view;
}


function formatMeetingWhen(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString(state.locale === "ko" ? "ko-KR" : "en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function syncMeetingStageEmpty(): void {
  const has = Boolean(meetingState.activeId && meetingState.pane);
  els.meetingStageEmpty.classList.toggle("hidden", has);
  els.meetingStageHost.classList.toggle("hidden", !has);
}

function renderMeetingList(): void {
  els.meetingList.innerHTML = "";
  const empty = meetingState.list.length === 0;
  els.meetingListEmpty.classList.toggle("hidden", !empty);
  for (const item of meetingState.list) {
    const li = document.createElement("li");
    li.className = `meeting-list-item${item.id === meetingState.activeId ? " active" : ""}`;
    li.innerHTML = `
      <button type="button" class="meeting-list-main" data-id="${escapeHtml(item.id)}">
        <span class="meeting-list-title">${escapeHtml(item.title)}</span>
        <span class="meeting-list-meta">${escapeHtml(formatMeetingWhen(item.createdAt))}</span>
      </button>
      <button type="button" class="meeting-list-del icon" data-del="${escapeHtml(item.id)}" data-i18n-title="meeting.delete" title="${escapeHtml(t("meeting.delete"))}" aria-label="${escapeHtml(t("meeting.delete"))}">${icons.trash(13)}</button>
    `;
    els.meetingList.append(li);
  }
}

async function refreshMeetingList(): Promise<void> {
  try {
    meetingState.list = await api.listMeetings();
  } catch {
    meetingState.list = [];
  }
  renderMeetingList();
}

function unloadActiveMeeting(): void {
  meetingState.pane?.dispose();
  meetingState.pane = null;
  meetingState.activeId = null;
  els.meetingStageHost.innerHTML = "";
  syncMeetingStageEmpty();
  renderMeetingList();
  refreshStatusStrip();
}

async function openMeetingById(id: string): Promise<void> {
  if (meetingState.activeId === id && meetingState.pane) {
    syncMeetingStageEmpty();
    renderMeetingList();
    return;
  }
  const record = await api.getMeeting(id);
  if (!record) {
    showToast(t("meeting.notFound"), "error");
    await refreshMeetingList();
    return;
  }
  meetingState.pane?.dispose();
  els.meetingStageHost.innerHTML = "";
  const pane = createMeetingPane({
    api,
    meetingId: record.meta.id,
    title: record.meta.title,
    transcript: record.transcript,
    notes: record.notes,
    summary: record.summary,
    durationMs: record.meta.durationMs,
    onTitleChange: (title) => {
      const hit = meetingState.list.find((m) => m.id === record.meta.id);
      if (hit) hit.title = title;
      renderMeetingList();
    },
  });
  pane.el.style.height = "100%";
  els.meetingStageHost.append(pane.el);
  meetingState.pane = pane;
  meetingState.activeId = record.meta.id;
  syncMeetingStageEmpty();
  renderMeetingList();
  refreshStatusStrip();
}

async function createAndOpenMeeting(): Promise<void> {
  try {
    const record = await api.createMeeting();
    await refreshMeetingList();
    // Keep the brand-new meeting at the top of the sidebar list.
    meetingState.list = [
      record.meta,
      ...meetingState.list.filter((m) => m.id !== record.meta.id),
    ];
    renderMeetingList();
    els.meetingList.scrollTop = 0;
    await openMeetingById(record.meta.id);
  } catch (err) {
    showToast(
      err instanceof Error ? err.message : String(err),
      "error"
    );
  }
}

async function deleteMeetingById(id: string): Promise<void> {
  const ok = window.confirm(t("meeting.deleteConfirm"));
  if (!ok) return;
  try {
    await api.deleteMeeting(id);
    if (meetingState.activeId === id) unloadActiveMeeting();
    await refreshMeetingList();
  } catch (err) {
    showToast(
      err instanceof Error ? err.message : String(err),
      "error"
    );
  }
}

async function waitFrames(n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    // A minimized or covered window draws no frames: go on without one then.
    await new Promise<void>((r) => {
      const timer = setTimeout(done, 200);
      function done(): void {
        clearTimeout(timer);
        r();
      }
      requestAnimationFrame(done);
    });
  }
}

async function openLocal(opts?: {
  cwd?: string;
  title?: string;
  cardId?: string;
  layout?: Partial<
    Pick<TerminalCard, "x" | "y" | "w" | "h" | "minimized" | "z">
  >;
  activate?: boolean;
}): Promise<string | null> {
  try {
    if (activeNav === "meetings") setNav("sessions");
    await ensureTermFont();
    const created = await api.createLocalTab();
    const title = opts?.title || created.title;
    const view = mountTabView(created.tabId, title, "local", {
      activate: opts?.activate !== false,
      cardId: opts?.cardId,
      cwd: opts?.cwd,
      layout: opts?.layout,
    });
    board.refreshTitles(created.tabId, title);
    // Fit the real tab xterm, then start the PTY at that exact size — no later SIGWINCH
    // before the first prompt (that was wiping agnoster on the first long wrap).
    await waitFrames(2);
    fitTerminalWithoutHScroll(view);
    const cols = Math.max(20, view.term.cols);
    const rows = Math.max(5, view.term.rows);
    view.lastCols = cols;
    view.lastRows = rows;
    const freezeMs = 2500;
    view.sizeFreezeUntil = Date.now() + freezeMs;
    view.lastHostW = view.el.clientWidth;
    view.lastHostH = view.el.clientHeight;
    const started = await api.startLocalPty(created.tabId, {
      cols,
      rows,
      cwd: opts?.cwd,
    });
    if ("error" in started) {
      showToast(`Local PTY error: ${started.error}`, "error");
      await closeTab(created.tabId, { force: true });
      return null;
    }
    if (opts?.cwd) tabCwds.set(created.tabId, opts.cwd);
    scheduleOpenTerminalFitGuard(view, freezeMs);
    await api.readyTerminal(created.tabId);
    return created.tabId;
  } catch (err) {
    showToast(
      `Local terminal failed: ${err instanceof Error ? err.message : String(err)}`,
      "error"
    );
    return null;
  }
}

function basenamePath(p: string): string {
  const parts = p.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || p || "Claude";
}

function mountClaudeTabView(
  tabId: string,
  title: string,
  cardId: string,
  opts?: { activate?: boolean }
): TabView {
  const host =
    board.getClaudeHost(cardId) ?? board.getTerminalHost(tabId);
  if (!host) throw new Error("Claude host missing");
  host.replaceChildren();
  const el = document.createElement("div");
  el.style.height = "100%";
  host.append(el);
  const { bar: findBar, input: findInput } = createTerminalFindBar(tabId);
  host.append(findBar);

  const term = new Terminal(createTermTheme());
  const fit = new FitAddon();
  const search = new SearchAddon();
  const unicode11 = new Unicode11Addon();
  term.loadAddon(fit);
  term.loadAddon(search);
  term.loadAddon(unicode11);
  term.open(el);
  installXtermImeFixes(term);
  installXtermPaintFix(term);
  attachTerminalLinkHandlers(term, {
    onWebUrl: (href, ev) => void handleTerminalWebLink(href, tabId, ev),
    onPath: (text, ev) => void handleTerminalPathLink(tabId, text, ev),
  });
  patchXtermMouseForCssTransform(term);
  try {
    term.unicode.activeVersion = "11";
  } catch (err) {
    console.warn("unicode11 activate failed", err);
  }
  remasureTermMetrics(term);
  // Late CJK face swap after first paint — one more measure once fonts settle.
  window.setTimeout(() => remeasureAndRefit(term, tabId), 300);
  window.setTimeout(() => remeasureAndRefit(term, tabId), 1500);
  bindPtySizeToTerm(term, tabId);

  const stray = guardTerminalKeys(term, strayKeyToast, { startsCli: true });
  term.onData((data) => {
    if (!stray.data(data)) return;
    agentActivity.noteInput(cardId, data);
    void api.writeTerminal(tabId, data);
  });

  term.attachCustomKeyEventHandler((ev) => {
    if (!stray.key(ev)) return false;
    if (ev.key === "Enter" && ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      if (ev.type === "keydown") {
        handleShiftEnter(term, ev, (data) => void api.writeTerminal(tabId, data));
      }
      return false;
    }
    if (ev.type !== "keydown") return true;
    if (
      ev.key === "Escape" &&
      !ev.metaKey &&
      !ev.ctrlKey &&
      !ev.altKey
    ) {
      const openFind = state.tabs.get(tabId);
      if (openFind && !openFind.findBar.classList.contains("hidden")) {
        closeTerminalFind(tabId);
        return false;
      }
    }
    if (isBoardChordEvent(ev)) {
      const k = ev.key.toLowerCase();
      const boardKeys = isMacPlatform()
        ? new Set(["a", "s", "f", "b"])
        : new Set(["a", "e", "g", "b"]);
      if (
        boardKeys.has(k) ||
        ev.key === "ArrowLeft" ||
        ev.key === "ArrowRight" ||
        ev.key === "ArrowUp" ||
        ev.key === "ArrowDown"
      ) {
        return false;
      }
    }
    const mod = ev.metaKey || ev.ctrlKey;
    if (!mod || ev.altKey) return true;
    const key = ev.key.toLowerCase();
    if (key === "f" && !ev.shiftKey) {
      openTerminalFind(tabId);
      return false;
    }
    if (key === "g") {
      const tab = state.tabs.get(tabId);
      if (tab && !tab.findBar.classList.contains("hidden") && tab.findInput.value) {
        if (ev.shiftKey) tab.search.findPrevious(tab.findInput.value, TERM_SEARCH_OPTS);
        else tab.search.findNext(tab.findInput.value, TERM_SEARCH_OPTS);
        return false;
      }
    }
    if (key === "k" && !ev.shiftKey) {
      term.clear();
      return false;
    }
    return true;
  });

  const view: TabView = {
    id: tabId,
    title,
    kind: "local",
    term,
    fit,
    search,
    el,
    findBar,
    findInput,
    stray,
    lastCols: 0,
    lastRows: 0,
  };
  // Same as local/SSH terminals: debounce host-only resize. Observing `el`
  // + force-fit caused mid-typing glyph jam and Claude prompt rewrites.
  view.hostRo = new ResizeObserver(() => {
    scheduleTerminalFit(view);
  });
  view.hostRo.observe(host);
  state.tabs.set(tabId, view);
  if (opts?.activate !== false) {
    activateTab(tabId);
  } else {
    state.activeTabId = tabId;
    requestAnimationFrame(() => syncTerminalSize(view, { force: true }));
  }
  return view;
}

async function openClaudeSession(input: {
  cwd: string;
  /** Run Codex / Gemini CLI instead of Claude Code. */
  agent?: CardAgent;
  sessionId?: string;
  cardId?: string;
  title?: string;
  initialPrompt?: string;
  addDirs?: string[];
  layout?: Partial<Pick<ClaudeCard, "x" | "y" | "w" | "h" | "minimized" | "z">>;
  activate?: boolean;
  /** Restored / spawned sub-agent fields and last verify result. */
  meta?: SubagentMetaPatch;
  /** Why no card came of it. */
  onError?: (error: string) => void;
}): Promise<ClaudeCard | null> {
  try {
    if (activeNav === "meetings") setNav("sessions");
    await ensureTermFont();

    // Match default / restored card box — the old fixed 800×400 probe left a
    // permanent right gutter whenever the real Claude card was wider.
    const probeW = Math.max(320, Math.round(input.layout?.w ?? 720));
    const probeH = Math.max(160, Math.round(input.layout?.h ?? 630));
    const probeEl = document.createElement("div");
    probeEl.style.cssText = `position:fixed;left:-9999px;top:0;width:${probeW}px;height:${probeH}px;visibility:hidden;`;
    document.body.append(probeEl);
    const probeTerm = new Terminal(createTermTheme());
    const probeFit = new FitAddon();
    probeTerm.loadAddon(probeFit);
    probeTerm.open(probeEl);
    probeFit.fit();
    const cols = Math.max(20, probeTerm.cols);
    const rows = Math.max(5, probeTerm.rows);
    probeTerm.dispose();
    probeEl.remove();

    const title = input.title || basenamePath(input.cwd);
    const agentModel =
      input.agent === "gemini" ? input.meta?.agentModel ?? lastGeminiModel() : undefined;
    const opened = await api.openClaude({
      cwd: input.cwd,
      sessionId: input.sessionId,
      cardId: input.cardId,
      title,
      cols,
      rows,
      initialPrompt: input.initialPrompt,
      addDirs: input.addDirs,
      agent: input.agent,
      agentModel,
    });
    if ("error" in opened) {
      input.onError?.(opened.error);
      if (!input.agent && isClaudeCliMissingError(opened.error)) {
        showClaudeMissingCliToast();
      } else {
        showToast(input.agent ? t("agent.openFailed", { name: agentName(input.agent) }) : t("claude.openFailed"), "error", {
          detail: t("claude.openFailed.detail", { error: input.agent ? whyText(opened.error) : opened.error }),
          ms: 7000,
        });
      }
      return null;
    }

    const card = board.addClaude({
      tabId: opened.tabId,
      title: opened.title,
      cwd: opened.cwd,
      sessionId: opened.sessionId,
      cardId: opened.cardId,
      agentStatus: "idle",
      activate: input.activate !== false,
      x: input.layout?.x,
      y: input.layout?.y,
      w: input.layout?.w,
      h: input.layout?.h,
      minimized: input.layout?.minimized,
      z: input.layout?.z,
      meta: input.agent ? { ...input.meta, agent: input.agent, ...(agentModel ? { agentModel } : {}) } : input.meta,
    });
    const view = mountClaudeTabView(opened.tabId, opened.title, card.id, {
      activate: input.activate !== false,
    });
    if (input.agent) {
      agentActivity.watch(card.id);
      agentCardByTab.set(opened.tabId, card.id);
      if (input.agent === "codex") {
        void loadCodexUsage();
        void refreshCodexModels().then(() => syncCodexModel(card.id));
      } else if (input.agent === "gemini") void refreshGeminiModels();
      // Not on restore at launch: only when the user opens one.
      if (input.activate !== false && input.agent !== "opencode" && input.agent !== "acp") showAgentIntroOnce(input.agent);
    }
    view.lastCols = cols;
    view.lastRows = rows;
    const freezeMs = 2500;
    view.sizeFreezeUntil = Date.now() + freezeMs;
    await waitFrames(3);
    fitTerminalWithoutHScroll(view);
    view.lastCols = view.term.cols;
    view.lastRows = view.term.rows;
    view.lastHostW = view.el.clientWidth;
    view.lastHostH = view.el.clientHeight;
    await api.resizeTerminal(opened.tabId, view.term.cols, view.term.rows);
    scheduleOpenTerminalFitGuard(view, freezeMs);
    await api.readyTerminal(opened.tabId);
    void api.updateClaudeSession({ cardId: card.id, title: card.title });
    tabCwds.set(opened.tabId, opened.cwd);
    refreshClaudeStripUsage();
    projectsRail?.setActiveCwd(opened.cwd);
    projectsRail?.scheduleRefresh();
    board.refreshLinks();
    scheduleBoardSave();
    return card;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    input.onError?.(msg);
    if (!input.agent && isClaudeCliMissingError(msg)) {
      showClaudeMissingCliToast();
    } else {
      showToast(input.agent ? t("agent.openFailed", { name: agentName(input.agent) }) : t("claude.openFailed"), "error", {
        detail: t("claude.openFailed.detail", { error: msg }),
        ms: 7000,
      });
    }
    return null;
  }
}

const CLAUDE_CODE_INSTALL_DOCS =
  "https://docs.anthropic.com/en/docs/claude-code/setup";

function isClaudeCliMissingError(error: string): boolean {
  const e = error.toLowerCase();
  return (
    e.includes("not found") ||
    e.includes("path") ||
    e.includes("claude code cli") ||
    e.includes("`claude`")
  );
}

function showClaudeMissingCliToast(opts?: {
  allowBundled?: boolean;
}): void {
  const actions: Array<{ label: string; onClick: () => void }> = [
    {
      label: t("claude.missingCli.docs"),
      onClick: () => {
        void api.openExternal(CLAUDE_CODE_INSTALL_DOCS);
      },
    },
  ];
  if (opts?.allowBundled) {
    actions.push({
      label: t("claude.missingCli.useApp"),
      onClick: () => {
        void continueClaudeWithFolderPick();
      },
    });
  }
  showToast(t("claude.missingCli"), "error", {
    detail: t("claude.missingCli.detail"),
    ms: 16000,
    actions,
  });
}

async function continueClaudeWithFolderPick(): Promise<void> {
  // 새 세션은 항상 폴더 선택. active cwd 는 대화상자의 시작 위치만 잡는다
  // (예전처럼 active 가 있으면 피커를 건너뛰면, 이미 연 폴더 세션이 또 생긴다).
  const active = projectsRail?.getActiveCwd() || undefined;
  const cwd = await api.pickDirectory({
    title: t("claude.pickCwd"),
    defaultPath: active,
  });
  if (!cwd) return;
  projectsRail?.setActiveCwd(cwd);
  await openClaudeSession({ cwd });
  projectsRail?.scheduleRefresh();
}

async function openClaudeFromSidebar(): Promise<void> {
  const btn = document.getElementById("btn-claude-new") as HTMLButtonElement | null;
  if (btn?.disabled) return;
  // While Claude is detected, the mascot works (state "run") instead of a spinner.
  const ico = btn?.querySelector<HTMLElement>(".agent-tile-ico");
  if (btn) {
    btn.disabled = true;
    btn.classList.add("is-busy");
    btn.setAttribute("aria-busy", "true");
    if (ico) ico.dataset.s = "run";
  }
  try {
    const detected = await api.detectClaude();
    // Require PATH-installed `claude` (same as `which claude`). Bundled Claude.app
    // alone is not enough — guide install first; optional escape hatch if bundled.
    if (!detected.ok || detected.source !== "path") {
      showClaudeMissingCliToast({
        allowBundled: Boolean(detected.ok && detected.source === "bundled"),
      });
      return;
    }
    await continueClaudeWithFolderPick();
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove("is-busy");
      btn.removeAttribute("aria-busy");
      if (ico) ico.dataset.s = "calm";
    }
  }
}

/** Codex / Gemini CLI installed? If not, say how to install it (no folder picker). */
async function ensureAgentCli(agent: CliAgent): Promise<boolean> {
  const found = await api.detectAgent(agent);
  if (found.ok) return true;
  const name = agent === "codex" ? "Codex" : "Gemini";
  showToast(t("agent.missing", { name }), "error", {
    detail: found.install,
    ms: 16000,
    action: {
      label: t("agent.copyInstall"),
      onClick: () => void copyText(found.install),
    },
  });
  return false;
}

/**
 * First Codex / Gemini card on this machine: say once what happens inside the
 * card (sign-in, trust prompts) and, for Gemini, that Drift added its hook to
 * ~/.gemini/settings.json. Remembered per viewer; failing storage just shows it again.
 */
function showAgentIntroOnce(agent: CliAgent): void {
  const key = `drift.agentIntro.${agent}`;
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, "1");
  } catch {
    /* storage blocked: show it anyway */
  }
  showToast(t(`agent.intro.${agent}.title`), "info", {
    detail: t(`agent.intro.${agent}.detail`),
    ms: 20000,
  });
}

/** "새 에이전트" → Codex / Gemini: pick a folder, open a card there. */
async function openAgentFromSidebar(agent: CliAgent): Promise<void> {
  if (!(await ensureAgentCli(agent))) return;
  const cwd = await api.pickDirectory({
    title: t("claude.pickCwd"),
    defaultPath: projectsRail?.getActiveCwd() || undefined,
  });
  if (!cwd) return;
  projectsRail?.setActiveCwd(cwd);
  await openClaudeSession({ cwd, agent });
  projectsRail?.scheduleRefresh();
}

// Codex meter: hide it when the last Codex card closes; poll while one is open.
window.setInterval(() => {
  if (hasCodexCard()) void loadCodexUsage();
  else renderCodexStrip();
}, 120_000);
void loadCodexUsage();

async function restoreSavedClaude(saved: BoardPersistedState): Promise<void> {
  for (const raw of saved.cards) {
    if (raw.kind !== "claude") continue;
    if (!raw.cwd?.trim()) continue;
    if (tasksUi && !tasksUi.shouldRestoreSession(raw.id)) continue;
    const card = await openClaudeSession({
      cwd: raw.cwd,
      agent: raw.agent,
      sessionId: raw.sessionId,
      cardId: raw.id,
      title: raw.title,
      layout: {
        x: raw.x,
        y: raw.y,
        w: raw.w,
        h: raw.h,
        minimized: raw.minimized,
        z: raw.z,
      },
      activate: false,
      meta: {
        ...(isGeminiModel(raw.agentModel) ? { agentModel: raw.agentModel } : {}),
        ...(raw.sourceCardId ? { sourceCardId: raw.sourceCardId } : {}),
        ...(raw.parentCardId ? { parentCardId: raw.parentCardId } : {}),
        ...(raw.childCardIds?.length ? { childCardIds: raw.childCardIds } : {}),
        ...(raw.subagentRole ? { subagentRole: raw.subagentRole } : {}),
        ...(raw.subagentRoleLabel ? { subagentRoleLabel: raw.subagentRoleLabel } : {}),
        ...(raw.subagentTask ? { subagentTask: raw.subagentTask } : {}),
        ...(raw.subagentReturnedAt
          ? { subagentReturnedAt: raw.subagentReturnedAt }
          : {}),
        ...(raw.subagentWorktree ? { subagentWorktree: raw.subagentWorktree } : {}),
        ...(raw.subagentBranch ? { subagentBranch: raw.subagentBranch } : {}),
        ...(raw.verify && raw.verify.status !== "verifying"
          ? { verify: raw.verify }
          : {}),
      },
    });
    if (card && raw.sourceCardId) board.linkClaude(card.id, raw.sourceCardId);
    // Chrome-only memory — real CLI mode may differ after resume.
    if (card && raw.permissionMode) {
      board.setClaudePermissionMode(card.id, raw.permissionMode);
    }
    if (card && raw.usage) {
      board.setClaudeUsage(card.id, raw.usage);
      applyClaudeStripUsage(
        {
          fiveHour: raw.usage.fiveHour,
          sevenDay: raw.usage.sevenDay,
          updatedAt: raw.usage.updatedAt,
        },
        { fromCache: true, preferNewer: true }
      );
    }
  }
  refreshClaudeStripUsage();
  projectsRail?.scheduleRefresh();
}

/** Claude Code Shift+Tab cycle (auto → manual → accept edits → plan → …). */
const CLAUDE_MODE_CYCLE: ClaudePermissionMode[] = [
  "default",
  "acceptEdits",
  "plan",
  "auto",
];

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function focusClaudeTab(tabId: string): Promise<void> {
  activateTab(tabId);
  const tab = state.tabs.get(tabId);
  if (!tab) return;
  await waitFrames(1);
  try {
    tab.term.focus();
  } catch {
    /* disposed */
  }
}

/** Send N× Shift+Tab into the Claude PTY. */
async function writeClaudeShiftTabs(tabId: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await api.writeTerminal(tabId, "\x1b[Z");
    if (i + 1 < count) await sleepMs(90);
  }
}

/** What the card's terminal shows now (bottom screen, not the scroll position). */
function readTabScreen(tabId: string): string {
  const tab = state.tabs.get(tabId);
  if (!tab) return "";
  const buf = tab.term.buffer.active;
  let screen = "";
  for (let i = 0; i < tab.term.rows; i++) {
    screen += (buf.getLine(buf.baseY + i)?.translateToString(true) ?? "") + "\n";
  }
  return screen;
}

/** Live Shift+Tab mode read from the Claude card's footer; null = can't tell. */
function readClaudeScreenMode(tabId: string): ClaudePermissionMode | "other" | null {
  const tab = state.tabs.get(tabId);
  if (!tab) return null;
  const buf = tab.term.buffer.active;
  let screen = "";
  for (let i = 0; i < tab.term.rows; i++) {
    screen += (buf.getLine(buf.viewportY + i)?.translateToString(true) ?? "") + "\n";
  }
  return detectClaudePermissionMode(screen);
}

/** Keep the card's mode chip in step with what the CLI footer shows. */
function syncClaudePermissionMode(cardId: string): ClaudePermissionMode | null {
  const card = board.findCard(cardId);
  if (!card || card.kind !== "claude") return null;
  const live = readClaudeScreenMode(card.tabId);
  if (live && live !== "other" && live !== card.permissionMode) {
    board.setClaudePermissionMode(cardId, live);
  }
  return live && live !== "other" ? live : null;
}

async function waitClaudeScreenModeChange(
  tabId: string,
  prev: ClaudePermissionMode | "other" | null,
  timeoutMs = 1200
): Promise<ClaudePermissionMode | "other" | null> {
  const started = Date.now();
  for (;;) {
    await sleepMs(60);
    const now = readClaudeScreenMode(tabId);
    if (now !== prev || Date.now() - started > timeoutMs) return now;
  }
}

async function setClaudePermissionMode(
  cardId: string,
  mode: ClaudePermissionMode
): Promise<void> {
  const card = board.findCard(cardId);
  if (!card || card.kind !== "claude") return;
  await focusClaudeTab(card.tabId);
  let live = readClaudeScreenMode(card.tabId);
  if (live) {
    // Press Shift+Tab until the footer shows the target (the real cycle can
    // include modes Drift doesn't list, e.g. bypass permissions).
    for (let i = 0; i < CLAUDE_MODE_CYCLE.length + 2 && live !== mode; i++) {
      await api.writeTerminal(card.tabId, "\x1b[Z");
      live = await waitClaudeScreenModeChange(card.tabId, live);
      if (!live) break;
    }
    if (live && live !== "other") {
      board.setClaudePermissionMode(cardId, live);
      return;
    }
  }
  // Footer unreadable: count from the remembered mode.
  const from = card.permissionMode || "auto";
  const fromIdx = CLAUDE_MODE_CYCLE.indexOf(from);
  const toIdx = CLAUDE_MODE_CYCLE.indexOf(mode);
  if (fromIdx < 0 || toIdx < 0) return;
  const steps = (toIdx - fromIdx + CLAUDE_MODE_CYCLE.length) % CLAUDE_MODE_CYCLE.length;
  board.setClaudePermissionMode(cardId, mode);
  if (steps > 0) await writeClaudeShiftTabs(card.tabId, steps);
}

async function setClaudeModel(cardId: string, model: string): Promise<void> {
  const card = board.findCard(cardId);
  if (!card || card.kind !== "claude") return;
  await focusClaudeTab(card.tabId);
  // Ctrl+U clears the current prompt line in most Claude Code builds, then
  // `/model` applies immediately.
  await api.writeTerminal(card.tabId, `\x15/model ${model}\r`);
  board.setClaudeUsage(cardId, {
    ...card.usage,
    modelId: model,
    modelLabel: claudeModelLabel(model),
    updatedAt: Date.now(),
  });
}

/** Keep a Codex card's model chip in step with the footer; null = no prompt on screen. */
function syncCodexModel(cardId: string): CodexLiveModel | null {
  const card = board.findCard(cardId);
  if (card?.kind !== "claude" || card.agent !== "codex") return null;
  const live = detectCodexModel(readTabScreen(card.tabId), codexModels());
  if (live && (live.id !== card.usage?.modelId || live.effort !== card.usage?.effortLevel)) {
    board.setClaudeUsage(cardId, {
      modelId: live.id,
      modelLabel: live.label,
      effortLevel: live.effort,
      updatedAt: Date.now(),
    });
  }
  return live;
}

const codexModelTimers = new Set<string>();
/** Codex redraws many times a second while working: read the footer at most twice a second. */
function scheduleCodexModelSync(cardId: string): void {
  if (codexModelTimers.has(cardId)) return;
  codexModelTimers.add(cardId);
  window.setTimeout(() => {
    codexModelTimers.delete(cardId);
    syncCodexModel(cardId);
  }, 500);
}

async function setCodexModel(cardId: string, modelId: string, effort?: string): Promise<void> {
  const card = board.findCard(cardId);
  const model = codexModels().find((m) => m.id === modelId);
  if (card?.kind !== "claude" || card.agent !== "codex" || !model) return;
  // Without the footer Codex is asking something (approval, sign-in, folder
  // trust), and keys typed now would answer it.
  const before = syncCodexModel(cardId);
  if (!before) {
    showToast(t("codex.model.busy"), "info");
    return;
  }
  const want = effort && model.efforts.includes(effort) ? effort : model.defaultEffort;
  if (before.id === model.id && before.effort === want) return;
  await focusClaudeTab(card.tabId);
  // Enter goes alone after the paste landed, or Codex takes it as pasted text.
  await api.writeTerminal(card.tabId, `\x15\x1b[200~${codexModelCommand(model, effort)}\x1b[201~`);
  await sleepMs(400);
  await api.writeTerminal(card.tabId, "\r");
  for (let i = 0; i < 25; i++) {
    await sleepMs(200);
    const live = syncCodexModel(cardId);
    if (live?.id === model.id && (!want || live.effort === want)) return;
  }
  showToast(t("codex.model.failed"), "error");
}

const GEMINI_MODEL_KEY = "drift.geminiModel";

/** Model last picked on a Gemini card: new cards start with it. */
function lastGeminiModel(): string | undefined {
  try {
    const v = localStorage.getItem(GEMINI_MODEL_KEY);
    return isGeminiModel(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Cards waiting for the CLI's "Model set to …" after a pick. */
const geminiModelPending = new Map<string, () => void>();

async function setGeminiModel(cardId: string, model: string): Promise<void> {
  const card = board.findCard(cardId);
  if (card?.kind !== "claude" || card.agent !== "gemini") return;
  if (geminiModelPending.has(cardId)) return;
  const remember = () => {
    try {
      localStorage.setItem(GEMINI_MODEL_KEY, model);
    } catch {
      /* storage blocked: only this card keeps it */
    }
  };
  // No hook yet: the CLI may be asking to trust the folder or sign in, and keys
  // typed now would answer that. Keep the choice for the next start instead.
  if (!agentActivity.isHooked(cardId)) {
    remember();
    board.updateClaude(cardId, { agentModel: model });
    scheduleBoardSave();
    showToast(t("gemini.model.later"), "info");
    return;
  }
  const cancel = geminiWatch.isSlow(cardId);
  if (!cancel && (card.agentStatus === "running" || card.agentStatus === "waiting")) {
    showToast(t("gemini.model.busy"), "info");
    return;
  }
  const { tabId } = card;
  const wait = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));
  const confirmed = new Promise<boolean>((resolve) => {
    geminiModelPending.set(cardId, () => resolve(true));
    window.setTimeout(() => resolve(false), 8000);
  });
  await focusClaudeTab(tabId);
  if (cancel) {
    await api.writeTerminal(tabId, "\x1b");
    geminiWatch.settle(cardId);
    handleClaudeHook({ cardId, event: "activity", status: "idle", agent: "gemini" });
    await wait(1200);
  }
  // The trailing space closes the CLI's model suggestions; without it Enter
  // only accepts the suggestion. Enter goes alone, after the paste landed.
  await api.writeTerminal(tabId, `\x15\x1b[200~/model set ${model} \x1b[201~`);
  await wait(400);
  await api.writeTerminal(tabId, "\r");
  const ok = await confirmed;
  geminiModelPending.delete(cardId);
  if (!ok) {
    showToast(t("gemini.model.failed"), "error");
    return;
  }
  remember();
  if (cancel) {
    showToast(t("gemini.model.resend"), "ok", { detail: t("gemini.model.resend.detail") });
  }
}

async function setClaudeEffort(
  cardId: string,
  effort: ClaudeEffortLevel
): Promise<void> {
  const card = board.findCard(cardId);
  if (!card || card.kind !== "claude") return;
  board.setClaudeEffortLevel(cardId, effort);
  await focusClaudeTab(card.tabId);
  await api.writeTerminal(card.tabId, `\x15/effort ${effort}\r`);
}

async function handleClaudeOverflowAction(
  cardId: string,
  action: ClaudeOverflowAction
): Promise<void> {
  const from = board.findCard(cardId);
  if (!from || from.kind !== "claude") return;
  if (action === "worktree") {
    setNav("projects");
    await projectsRail?.openWorktreeForCwd(from.cwd);
    return;
  }
  if (action === "verify") {
    void verifyGate?.runManual(cardId);
  }
}

async function openSsh(
  sessionId: string,
  opts?: {
    title?: string;
    cardId?: string;
    layout?: Partial<
      Pick<TerminalCard, "x" | "y" | "w" | "h" | "minimized" | "z">
    >;
    activate?: boolean;
  }
): Promise<string | null> {
  if (activeNav === "meetings") setNav("sessions");
  await ensureTermFont();
  await waitFrames(1);
  const probeEl = document.createElement("div");
  probeEl.style.cssText =
    "position:fixed;left:-9999px;top:0;width:720px;height:630px;visibility:hidden;";
  document.body.append(probeEl);
  const probeTerm = new Terminal(createTermTheme());
  const probeFit = new FitAddon();
  probeTerm.loadAddon(probeFit);
  probeTerm.open(probeEl);
  probeFit.fit();
  const size = {
    cols: Math.max(20, probeTerm.cols),
    rows: Math.max(5, probeTerm.rows),
  };
  probeTerm.dispose();
  probeEl.remove();

  const res = await api.openSsh(sessionId, size);
  if ("error" in res) {
    showToast(`SSH error: ${res.error}`, "error");
    return null;
  }
  const title = opts?.title || res.title;
  const view = mountTabView(res.tabId, title, "ssh", {
    activate: opts?.activate !== false,
    cardId: opts?.cardId,
    sshSessionId: sessionId,
    layout: opts?.layout,
  });
  board.refreshTitles(res.tabId, title);
  board.updateTerminalMeta(res.tabId, { sshSessionId: sessionId });
  view.lastCols = size.cols;
  view.lastRows = size.rows;
  const freezeMs = 2500;
  view.sizeFreezeUntil = Date.now() + freezeMs;
  await waitFrames(2);
  fitTerminalWithoutHScroll(view);
  view.lastCols = view.term.cols;
  view.lastRows = view.term.rows;
  view.lastHostW = view.el.clientWidth;
  view.lastHostH = view.el.clientHeight;
  await api.resizeTerminal(res.tabId, view.term.cols, view.term.rows);
  scheduleOpenTerminalFitGuard(view, freezeMs);
  if (res.label) {
    view.term.writeln(`\x1b[90mConnecting ssh ${res.label}…\x1b[0m`);
  }
  await api.readyTerminal(res.tabId);
  if (opts?.activate !== false) setNav("files");
  return res.tabId;
}

/** Escape a path for the active local shell (zsh/bash or PowerShell). */
function shellQuote(filePath: string): string {
  const win = api.platform === "win32" || /Windows/i.test(navigator.userAgent);
  if (win) {
    // PowerShell: single-quoted string; double embedded quotes.
    if (/^[A-Za-z0-9_.:\\/@%+=,-]+$/.test(filePath)) return filePath;
    // PowerShell also ends the string at ‘ ’ ‚ ‛.
    return `'${filePath.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;
  }
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(filePath)) return filePath;
  return `'${filePath.replace(/'/g, `'\\''`)}'`;
}

/** Resolve File objects to absolute paths (Electron webUtils). */
function absolutePathsFromFiles(files: File[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    const p = api.getPathForFile(file).trim();
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

/**
 * PDF card → Claude. Focus the Claude card linked to this PDF (typing the
 * selected passage into its prompt), or open a new linked Claude session in
 * the PDF's folder that reads the PDF first.
 */
async function askClaudeAboutPdf(
  pdfCardId: string,
  quote?: { text: string; page: number; image?: string }
): Promise<void> {
  const pdf = board.findCard(pdfCardId);
  if (!pdf || pdf.kind !== "pdf") return;
  // A box on an image page travels as an image through pdf_view.
  const quoted = !quote
    ? ""
    : quote.image
      ? `${t("board.pdf.areaRef", { title: pdf.title, page: String(quote.page) })} `
      : `"${quote.text.replace(/["\r\n]+/g, " ").trim().slice(0, 1500)}" (${pdf.title} p.${quote.page}) `;
  // The picked area goes into the prompt as an image file (pasted, so Claude Code attaches it).
  let imagePaste = "";
  if (quote?.image) {
    const saved = await api.savePdfArea(quote.image);
    if (!("error" in saved)) imagePaste = `\x1b[200~${shellQuote(saved.path)}\x1b[201~ `;
  }
  const linked = board.linkedClaudeForPdf(pdf.id);
  if (linked) {
    board.setFocus({ kind: "claude", cardId: linked.id, tabId: linked.tabId });
    board.focusCard(linked.id);
    await focusClaudeTab(linked.tabId);
    if (quoted) await api.writeTerminal(linked.tabId, quoted + imagePaste);
    return;
  }
  const sep = pdf.path.includes("\\") && !pdf.path.includes("/") ? "\\" : "/";
  const dir = pdf.path.slice(0, Math.max(1, pdf.path.lastIndexOf(sep))) || "/";
  // Start in the active project (already trusted) and grant the PDF's folder
  // with --add-dir: a session rooted in Downloads/Desktop would first stop at
  // Claude Code's "trust this folder?" prompt.
  const boardClaudeCwd = board
    .getCards()
    .filter((c): c is ClaudeCard => c.kind === "claude" && !!c.cwd)
    .sort((a, b) => b.z - a.z)[0]?.cwd;
  const cwd =
    projectsRail?.getActiveCwd() ||
    boardClaudeCwd ||
    homeDirCache ||
    (await api.getHomeDir()) ||
    dir;
  // Nothing is sent: once the session is ready the PDF reference (and the
  // selection, if any) is pasted so the user can type their question.
  const card = await openClaudeSession({
    cwd,
    addDirs: [dir],
    title: pdf.title.replace(/\.pdf$/i, ""),
    // Empty space beside the PDF: a card dropped on top of another one
    // hides the link line (links are drawn under cards).
    layout: board.freeSpotBeside(pdf.id) ?? { x: pdf.x + pdf.w + 120, y: pdf.y },
  });
  if (!card) return;
  board.linkPdf(pdf.id, card.id);
  board.focusCard(card.id);
  scheduleBoardSave();
  if (await waitClaudePromptReady(card.id)) {
    const title = pdf.title.replace(/["\r\n]+/g, " ").trim();
    const livePdf = board.findCard(pdf.id);
    const page = quote?.page ?? (livePdf?.kind === "pdf" ? livePdf.page : undefined) ?? 1;
    const ref = `[pdf "${title}" "${pdf.path}" p.${page}] ${quoted}`;
    const live = board.findCard(card.id);
    if (live?.kind === "claude") {
      await api.writeTerminal(live.tabId, ref + imagePaste);
      await focusClaudeTab(live.tabId);
    }
  }
}

/**
 * Resolves true once a Claude card's prompt can take typing, false if it never
 * does (closed, CLI missing, a trust prompt left unanswered). Claude Code sends
 * no hook at startup, so watch the screen: the input box (❯) is drawn, no
 * "Enter to confirm" dialog is up, and the screen has stopped changing.
 */
function waitClaudePromptReady(cardId: string, timeoutMs = 180_000): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    let last = "";
    let stable = 0;
    const tick = (): void => {
      const card = board.findCard(cardId);
      const tab = card?.kind === "claude" ? state.tabs.get(card.tabId) : undefined;
      if (!card || Date.now() - started > timeoutMs) {
        resolve(false);
        return;
      }
      if (tab) {
        const buf = tab.term.buffer.active;
        let screen = "";
        for (let i = 0; i < tab.term.rows; i++) {
          screen += (buf.getLine(buf.viewportY + i)?.translateToString(true) ?? "") + "\n";
        }
        const ready =
          /^\s*❯/m.test(screen) && !/Enter to confirm|Esc to cancel/.test(screen);
        stable = ready && screen === last ? stable + 1 : 0;
        last = screen;
        if (stable >= 2) {
          resolve(true);
          return;
        }
      }
      window.setTimeout(tick, 400);
    };
    tick();
  });
}

/** Insert quoted absolute paths into a Claude card's prompt (no Enter). */
async function insertPathsIntoClaude(
  cardId: string,
  files: File[]
): Promise<void> {
  const card = board.findCard(cardId);
  if (!card || card.kind !== "claude") return;
  const paths = absolutePathsFromFiles(files);
  if (!paths.length) {
    showToast(t("claude.attach.none"), "error");
    return;
  }
  const payload = `${paths.map(shellQuote).join(" ")} `;
  await api.writeTerminal(card.tabId, payload);
  const tab = state.tabs.get(card.tabId);
  if (tab) {
    activateTab(tab.id);
    tab.term.focus();
  }
}

/**
 * Files over the editor limit open in a pager (`less`) instead of CodeMirror.
 * Windows local shells may lack `less` — fall back to inserting the path.
 */
async function openLargeFileInPager(
  scope: "local" | "remote",
  filePath: string,
  tabId?: string
): Promise<void> {
  const quoted = shellQuote(filePath);
  if (scope === "remote") {
    if (!tabId) return;
    const tab = state.tabs.get(tabId);
    if (!tab) return;
    activateTab(tab.id);
    await api.writeTerminal(tab.id, `less -n -- ${quoted}\n`);
    tab.term.focus();
    showToast(t("editor.openedInTerminal"), "info");
    return;
  }
  const tab = await ensureActiveLocalTab();
  activateTab(tab.id);
  if (api.platform === "win32") {
    // Git Bash / some installs have less; otherwise leave the path for the user.
    await api.writeTerminal(
      tab.id,
      `if (Get-Command less -ErrorAction SilentlyContinue) { less -n -- ${quoted} } else { Write-Host ${quoted} }\n`
    );
    showToast(t("editor.openInTerminal"), "info");
  } else {
    await api.writeTerminal(tab.id, `less -n -- ${quoted}\n`);
    showToast(t("editor.openedInTerminal"), "info");
  }
  tab.term.focus();
}

async function closeTab(
  tabId: string,
  opts?: { force?: boolean }
): Promise<void> {
  const tab = state.tabs.get(tabId);
  if (!tab) return;
  const isClaude = board
    .getCards()
    .some((c) => c.kind === "claude" && c.tabId === tabId);
  if (
    !opts?.force &&
    (await terminalTabIsBusy(tabId)) &&
    !window.confirm(
      isClaude ? t("close.confirmClaude") : t("close.confirmTerminal")
    )
  ) {
    return;
  }
  if (tab.fitTimer != null) window.clearTimeout(tab.fitTimer);
  tab.hostRo?.disconnect();
  tab.stray.dispose();
  tab.search.clearDecorations();
  tab.findBar.remove();
  terminalOutput.forget(tabId);
  tab.term.dispose();
  tab.el.remove();
  state.tabs.delete(tabId);
  tabCwds.delete(tabId);
  removeBroadcastMember(tabId);
  board.removeTab(tabId);
  await api.closeTab(tabId);
  if (filesFollowTabId === tabId) filesFollowTabId = null;
  if (state.activeTabId === tabId) {
    state.activeTabId = null;
  }
  board.syncEmpty();
  refreshStatusStrip();
  refreshClaudeStripUsage();
  if (isClaude) projectsRail?.scheduleRefresh();
  void syncFilesPanel(true);
  scheduleBoardSave();
}

function layoutBesideTerminal(
  tabId: string
): Partial<Pick<ClaudeCard, "x" | "y" | "w" | "h" | "minimized" | "z">> | undefined {
  const term = board
    .getCards()
    .find(
      (c): c is TerminalCard => c.kind === "terminal" && c.tabId === tabId
    );
  if (!term) return undefined;
  const gap = 28;
  let x = term.x + term.w + gap;
  let y = term.y;
  // Prefer right; if that leaves little room, stack below.
  if (x + term.w > 4800) {
    x = term.x;
    y = term.y + term.h + gap;
  }
  return { x, y, w: term.w, h: term.h };
}

/** Terminal card ⋯ → new Claude / Codex / Gemini card in that terminal's folder. */
async function openClaudeFromTerminal(tabId: string, agent?: CliAgent): Promise<void> {
  const tab = state.tabs.get(tabId);
  if (!tab) return;
  if (tab.kind !== "local") {
    showToast(t("board.menu.openClaude.ssh"), "info");
    return;
  }
  const cwd = (await cwdForTab(tabId)) || tabCwds.get(tabId);
  if (!cwd) {
    showToast(t("board.menu.openClaude.noCwd"), "error");
    return;
  }
  tabCwds.set(tabId, cwd);
  if (agent && !(await ensureAgentCli(agent))) return;

  await openClaudeSession({
    cwd,
    agent,
    layout: layoutBesideTerminal(tabId),
  });
  board.refreshLinks();
}

/** Installed editors for "Open in …" (refreshed each time the ⋯ menu opens). */
let openInEditors: OpenInTarget[] = [];
const OPEN_IN_KEY = "drift.openIn";
const FILE_MANAGER_ID = "files";

async function refreshOpenInEditors(): Promise<void> {
  try {
    const list = await api.listEditors();
    if (Array.isArray(list)) openInEditors = list;
  } catch {
    /* keep the last list */
  }
}
void refreshOpenInEditors();

function fileManagerName(): string {
  if (api.platform === "darwin") return "Finder";
  if (api.platform === "win32") return t("board.menu.openIn.explorer");
  return t("board.menu.openIn.files");
}

function openInTargets(): { targets: OpenInTarget[]; defaultId: string } {
  const targets: OpenInTarget[] = [
    ...openInEditors,
    { id: FILE_MANAGER_ID, name: fileManagerName() },
  ];
  let saved = "";
  try {
    saved = localStorage.getItem(OPEN_IN_KEY) || "";
  } catch {
    /* storage unavailable */
  }
  const defaultId = targets.some((x) => x.id === saved) ? saved : targets[0].id;
  return { targets, defaultId };
}

async function openTerminalCwdIn(tabId: string, targetId: string): Promise<void> {
  const tab = state.tabs.get(tabId);
  if (!tab) return;
  if (tab.kind !== "local") {
    showToast(t("board.menu.openIn.ssh"), "info");
    return;
  }
  const cwd = (await cwdForTab(tabId)) || tabCwds.get(tabId);
  if (!cwd) {
    showToast(t("board.menu.openIn.noCwd"), "error");
    return;
  }
  const target = openInTargets().targets.find((x) => x.id === targetId);
  if (!target) return;
  const res =
    targetId === FILE_MANAGER_ID
      ? await api.openPath(cwd)
      : await api.openInEditor(targetId, cwd);
  if (!res.ok) {
    showToast(t("board.menu.openIn.fail", { app: target.name }), "error");
    return;
  }
  try {
    localStorage.setItem(OPEN_IN_KEY, targetId);
  } catch {
    /* storage unavailable */
  }
}

async function handleTerminalOverflowAction(
  tabId: string,
  action: TerminalOverflowAction
): Promise<void> {
  if (action === "open-claude") {
    await openClaudeFromTerminal(tabId);
    return;
  }
  if (action === "open-codex" || action === "open-gemini") {
    await openClaudeFromTerminal(tabId, action === "open-codex" ? "codex" : "gemini");
    return;
  }
}

let filesServerTabId: string | null = null;
/** Files tree follows only the terminal last selected on the board. */
let filesFollowTabId: string | null = null;

const mainStage = document.getElementById("main-stage")!;
const mainSplit = document.getElementById("main-split")!;
let editorOpen = false;

function syncMainStageLayout(): void {
  const hasEditor = editorOpen;
  const hasTerminal = state.tabs.size > 0;
  mainStage.classList.toggle("has-editor", hasEditor);
  mainStage.classList.toggle("has-terminal", hasTerminal);
  mainStage.classList.toggle("editor-only", hasEditor && !hasTerminal);
  mainSplit.classList.toggle("hidden", !(hasEditor && hasTerminal));
  requestAnimationFrame(() => refitTerminals());
}

function setEditorVisible(open: boolean): void {
  editorOpen = open;
  if (!open) setBoardCollapsed(false);
  syncMainStageLayout();
}

/** Board under the editor folded down to a thin strip (drag down past the edge). */
let boardCollapsed = false;
function setBoardCollapsed(collapsed: boolean): void {
  if (boardCollapsed === collapsed) return;
  boardCollapsed = collapsed;
  mainStage.classList.toggle("board-collapsed", collapsed);
  mainSplit.title = collapsed ? t("editor.showBoard") : "";
  requestAnimationFrame(() => refitTerminals());
}

const editorPane = createEditorPane({
  root: document.getElementById("editor-pane")!,
  readLocal: (filePath) => api.readFile(filePath),
  indentConfig: (filePath) => api.getIndentConfig(filePath),
  writeLocal: (filePath, content) => api.writeFile(filePath, content),
  readRemote: (tabId, filePath) => api.readTabFile(tabId, filePath),
  writeRemote: (tabId, filePath, content) =>
    api.writeTabFile(tabId, filePath, content),
  onResolveConflictAI: (filePath, payload) => gitChanges.resolveWithAI(filePath, payload),
  onVisibilityChange: setEditorVisible,
  onActivate: () => void revealActiveEditorFile(),
  onSendToInbox: (doc) => void sendEditorDocToInbox(doc),
  onPinToBoard({ path, tabId }) {
    setBoardCollapsed(false);
    void pinArtifact({
      path,
      sourceTabId: tabId || state.activeTabId || undefined,
    });
  },
});
document
  .getElementById("editor-pane")!
  .addEventListener("focusin", () => void revealActiveEditorFile());
{
  // Board below this height while dragging folds into the bottom strip;
  // an open board never gets shorter than BOARD_MIN_PX.
  const BOARD_COLLAPSE_PX = 56;
  const BOARD_MIN_PX = 96;
  let dragging = false;
  let dragMoved = false;
  let dragStartY = 0;
  let collapsedAtStart = false;
  mainSplit.addEventListener("mousedown", (e) => {
    if (
      e.button !== 0 ||
      !mainStage.classList.contains("has-editor") ||
      !mainStage.classList.contains("has-terminal")
    ) {
      return;
    }
    e.preventDefault();
    dragging = true;
    dragMoved = false;
    dragStartY = e.clientY;
    collapsedAtStart = boardCollapsed;
    document.body.classList.add("is-resizing-editor");
  });
  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    if (!dragMoved && Math.abs(e.clientY - dragStartY) < 4) return;
    dragMoved = true;
    const rect = mainStage.getBoundingClientRect();
    if (rect.height < 80) return;
    const y = e.clientY - rect.top;
    if (rect.height - y < BOARD_COLLAPSE_PX) {
      setBoardCollapsed(true);
      return;
    }
    setBoardCollapsed(false);
    const maxRatio = Math.max(0.2, 1 - BOARD_MIN_PX / rect.height);
    const ratio = Math.min(maxRatio, Math.max(0.2, y / rect.height));
    mainStage.style.setProperty("--editor-ratio", `${ratio * 100}%`);
    refitTerminals();
  });
  window.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    document.body.classList.remove("is-resizing-editor");
    // A plain click on the folded strip brings the board back at its last size.
    if (!dragMoved && collapsedAtStart) setBoardCollapsed(false);
  });
}

{
  const layoutEl = document.querySelector(".layout") as HTMLElement | null;
  const splitSidebar = document.getElementById("split-sidebar");
  const SIDEBAR_KEY = "drift.sidebarWidth";
  const SIDEBAR_MIN = 200;
  const SIDEBAR_MAX = 480;
  const navPanel = document.getElementById("nav-panel");
  // The wish. layout.css shows as much of it as the window has room for.
  const wish = (px: number): void => layoutEl?.style.setProperty("--sidebar", `${Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, px))}px`);
  const stored = loadWidth(SIDEBAR_KEY);
  if (stored) wish(stored);

  let drag: { x: number; from: number; to: number } | null = null;
  let sidebarRefitTimer: number | undefined;
  function scheduleSidebarRefit(delayMs = 120): void {
    if (sidebarRefitTimer != null) window.clearTimeout(sidebarRefitTimer);
    sidebarRefitTimer = window.setTimeout(() => {
      sidebarRefitTimer = undefined;
      refitTerminals();
    }, delayMs);
  }

  splitSidebar?.addEventListener("mousedown", (e) => {
    if (!navPanel || layoutEl?.classList.contains("nav-collapsed")) return;
    e.preventDefault();
    // From what is shown, not from the wish: the edge stays under the pointer.
    const from = navPanel.offsetWidth;
    drag = { x: e.clientX, from, to: from };
    splitSidebar.classList.add("is-active");
    document.body.classList.add("is-resizing-col");
  });

  window.addEventListener("mousemove", (e) => {
    if (!drag) return;
    drag.to = drag.from + (e.clientX - drag.x);
    wish(drag.to);
    // Card chrome can track live; PTY/xterm refit waits until the drag settles.
    scheduleSidebarRefit();
  });

  window.addEventListener("mouseup", () => {
    if (!drag || !navPanel) return;
    const { from, to } = drag;
    drag = null;
    splitSidebar?.classList.remove("is-active");
    document.body.classList.remove("is-resizing-col");
    const before = loadWidth(SIDEBAR_KEY) || 288;
    const shown = navPanel.offsetWidth;
    const kept = to === from ? before : to > shown ? keptWidth(to, shown, before) : shown;
    wish(kept);
    if (to !== from) saveWidth(SIDEBAR_KEY, kept);
    scheduleSidebarRefit(0);
  });
}

const filesBrowser = createFilesBrowser({
  root: document.getElementById("files-panel")!,
  localMenuExtras: ({ path: p, kind }) =>
    kind === "file" && /\.md$/i.test(p)
      ? [{ label: "수신함으로 보내기", run: () => void inboxPane?.openSend(p) }]
      : [],
  listLocal: (dirPath) => api.listDir(dirPath),
  listServer: async (dirPath) => {
    if (!filesServerTabId) {
      return { path: "", entries: [], error: "No SSH tab" };
    }
    return api.listTabDir(filesServerTabId, dirPath);
  },
  onLocalOpenDir: async (dirPath) => {
    const tab = await ensureActiveLocalTab();
    tabCwds.set(tab.id, dirPath);
    // Panel already moved via goToDir — skip setLocalRoot so cwd echo
    // cannot race and wipe the Back stack.
    await api.writeTerminal(tab.id, `cd ${shellQuote(dirPath)}\n`);
    tab.term.focus();
  },
  onLocalInsertPath: async (filePath) => {
    const tab = await ensureActiveLocalTab();
    await api.writeTerminal(tab.id, shellQuote(filePath));
    tab.term.focus();
  },
  onLocalOpenFile: async (filePath) => {
    if (/\.pdf$/i.test(filePath)) {
      board.addPdf({ path: filePath });
      return;
    }
    const result = await editorPane.openLocal(filePath);
    if (!result.ok && result.error === "too_large") {
      await openLargeFileInPager("local", filePath);
    }
  },
  onOpenLocalFolder: async (dirPath) => {
    const res = await api.openPath(dirPath);
    if (!res.ok) {
      showToast(t("files.openFolderFail"), "error", {
        detail: res.error,
      });
    }
  },
  onServerOpenDir: async (dirPath) => {
    if (!filesServerTabId) return;
    const tab = state.tabs.get(filesServerTabId);
    if (!tab) return;
    tabCwds.set(tab.id, dirPath);
    activateTab(tab.id);
    await api.writeTerminal(tab.id, `cd ${shellQuote(dirPath)}\n`);
    tab.term.focus();
  },
  onServerInsertPath: async (filePath) => {
    if (!filesServerTabId) return;
    const tab = state.tabs.get(filesServerTabId);
    if (!tab) return;
    activateTab(tab.id);
    await api.writeTerminal(tab.id, shellQuote(filePath));
    tab.term.focus();
  },
  onServerOpenFile: async (filePath) => {
    if (!filesServerTabId) return;
    const result = await editorPane.openRemote(filesServerTabId, filePath);
    if (!result.ok && result.error === "too_large") {
      await openLargeFileInPager("remote", filePath, filesServerTabId);
    }
  },
  resolveDropPaths: (files) => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const file of files) {
      const p = api.getPathForFile(file).trim();
      if (!p || seen.has(p)) continue;
      seen.add(p);
      out.push(p);
    }
    return out;
  },
  onLocalImport: (destDir, sources, transferId) =>
    api.copyFilesInto(destDir, sources, transferId),
  onServerImport: async (destDir, sources, transferId) => {
    if (!filesServerTabId) {
      return { error: "No SSH tab" };
    }
    return api.uploadFilesToTab(
      filesServerTabId,
      destDir,
      sources,
      transferId
    );
  },
  pickDownloadDirectory: () =>
    api.pickDirectory({
      title: t("files.downloadPick"),
      defaultPath: homeDirCache || undefined,
    }),
  onServerDownload: async (sources, destDir, transferId) => {
    if (!filesServerTabId) {
      return { error: "No SSH tab" };
    }
    return api.downloadFilesFromTab(
      filesServerTabId,
      destDir,
      sources,
      transferId
    );
  },
  onLocalRename: (fromPath, toPath) => api.renamePath(fromPath, toPath),
  onLocalDelete: (targetPath) => api.deletePath(targetPath),
  onServerRename: async (fromPath, toPath) => {
    if (!filesServerTabId) return { error: "No SSH tab" };
    return api.renameTabPath(filesServerTabId, fromPath, toPath);
  },
  onServerDelete: async (targetPath) => {
    if (!filesServerTabId) return { error: "No SSH tab" };
    return api.deleteTabPath(filesServerTabId, targetPath);
  },
  onTransferProgress: (cb) => api.onTransferProgress(cb),
});

const filesPanelEl = document.getElementById("files-panel")!;
const gitChanges = mountGitChanges({
  api,
  view: filesPanelEl.parentElement as HTMLElement,
  filesPanel: filesPanelEl,
  getRoot: () => (filesPanelEl.classList.contains("has-local") ? filesBrowser.localRootPath() : ""),
  onOpenDiff: (w) => gitPane?.showWorking(w),
  onCloseDiff: () => gitPane?.closeWorking(),
  onOpenFile: (absPath, loc) => void editorPane.openLocal(absPath, loc),
});

// ⌘⇧F: capture phase so a focused terminal or editor never sees it.
window.addEventListener(
  "keydown",
  (ev) => {
    const mod = isMacPlatform() ? ev.metaKey : ev.ctrlKey;
    if (!mod || !ev.shiftKey || ev.altKey || ev.key.toLowerCase() !== "f") return;
    ev.preventDefault();
    ev.stopPropagation();
    setNav("files");
    gitChanges.showSearch();
  },
  true
);

async function handleTerminalWebLink(
  href: string,
  tabId: string,
  _event: MouseEvent
): Promise<void> {
  if (!/^https?:\/\//i.test(href)) return;
  const source = board
    .getCards()
    .find(
      (c) =>
        (c.kind === "terminal" || c.kind === "claude") && c.tabId === tabId
    );
  board.addWeb(href, { sourceCardId: source?.id });
}

async function resolveTerminalPath(
  tabId: string,
  parsed: {
    path: string;
    relative: boolean;
  }
): Promise<string> {
  let path = parsed.path;
  if (path.startsWith("~/")) {
    const home = homeDirCache || (await api.getHomeDir());
    path = joinFsPath(home, path.slice(2));
    return path;
  }
  if (!parsed.relative && (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path))) {
    return path;
  }
  const cwd =
    (await cwdForTab(tabId)) ||
    tabCwds.get(tabId) ||
    (() => {
      const card = ptyCardForTab(tabId);
      return card?.kind === "claude" ? card.cwd : undefined;
    })() ||
    homeDirCache ||
    (await api.getHomeDir());
  return joinFsPath(cwd, path);
}

async function refreshArtifactCard(cardId: string): Promise<void> {
  const card = board.findCard(cardId);
  if (!card || card.kind !== "artifact") return;
  const sourceTabId = card.sourceTabId;
  const sourceTab = sourceTabId ? state.tabs.get(sourceTabId) : undefined;
  const result =
    sourceTab?.kind === "ssh"
      ? await api.readTabFile(sourceTabId!, card.path)
      : await api.readFile(card.path);
  if ("error" in result && result.error) {
    board.setArtifactContent(cardId, "", {
      error: result.error || t("board.artifactLoadFail"),
    });
    return;
  }
  if ("kind" in result && result.kind === "image") {
    board.setArtifactContent(cardId, "", {
      error: t("editor.imagePreview"),
    });
    return;
  }
  const content =
    "content" in result && typeof result.content === "string"
      ? result.content
      : "";
  board.setArtifactContent(cardId, content);
}

async function openArtifactInEditor(cardId: string): Promise<void> {
  const card = board.findCard(cardId);
  if (!card || card.kind !== "artifact") return;
  const sourceTabId = card.sourceTabId;
  const sourceTab = sourceTabId ? state.tabs.get(sourceTabId) : undefined;
  if (sourceTab?.kind === "ssh") {
    const result = await editorPane.openRemote(sourceTabId!, card.path);
    if (!result.ok && result.error === "too_large") {
      await openLargeFileInPager("remote", card.path, sourceTabId!);
    }
    return;
  }
  const result = await editorPane.openLocal(card.path);
  if (!result.ok && result.error === "too_large") {
    await openLargeFileInPager("local", card.path);
  }
}

/**
 * Pin a local/remote file path as a sticky artifact card near its source.
 * Re-pinning the same path focuses the existing card.
 */
async function pinArtifact(opts: {
  path: string;
  sourceTabId?: string;
  sourceCardId?: string;
  toast?: boolean;
}): Promise<void> {
  const path = opts.path.trim();
  if (!path) {
    showToast(t("board.artifactPinFail"), "error");
    return;
  }
  const fromSsh =
    !!opts.sourceTabId && state.tabs.get(opts.sourceTabId)?.kind === "ssh";
  if (/\.pdf$/i.test(path) && !fromSsh) {
    const src = opts.sourceCardId
      ? board.findCard(opts.sourceCardId)
      : opts.sourceTabId
        ? ptyCardForTab(opts.sourceTabId)
        : undefined;
    board.addPdf({
      path,
      sourceCardId: src?.kind === "claude" ? src.id : undefined,
    });
    return;
  }
  const sourceCard =
    opts.sourceCardId
      ? board.findCard(opts.sourceCardId)
      : opts.sourceTabId
        ? ptyCardForTab(opts.sourceTabId)
        : undefined;
  const card = board.addArtifact({
    path,
    sourceCardId:
      sourceCard &&
      (sourceCard.kind === "terminal" || sourceCard.kind === "claude")
        ? sourceCard.id
        : opts.sourceCardId,
    sourceTabId:
      sourceCard &&
      (sourceCard.kind === "terminal" || sourceCard.kind === "claude")
        ? sourceCard.tabId
        : opts.sourceTabId,
  });
  await refreshArtifactCard(card.id);
  if (opts.toast !== false) {
    showToast(t("board.artifactPinned", { name: card.title }), "ok");
  }
}

/**
 * Terminal / Claude path & file:// links → editor above the board.
 * ⌥/Alt-click pins a sticky artifact. ⌘/Ctrl-click opens in the OS file manager.
 */
async function handleTerminalPathLink(
  tabId: string,
  text: string,
  event: MouseEvent
): Promise<void> {
  const parsed = parseTerminalLinkText(text);
  if (!parsed) return;
  if (parsed.kind === "url") {
    await handleTerminalWebLink(parsed.href, tabId, event);
    return;
  }

  const abs = await resolveTerminalPath(tabId, parsed);
  const external = event.metaKey || event.ctrlKey;
  if (external) {
    const res = await api.openPath(abs);
    if (!res.ok) {
      showToast(t("files.openFolderFail"), "error", { detail: res.error });
    }
    return;
  }

  if (event.altKey) {
    // Directories are not sticky previews — only pin files.
    const tab = state.tabs.get(tabId);
    const listed =
      tab?.kind === "ssh"
        ? await api.listTabDir(tabId, abs)
        : await api.listDir(abs);
    if (!listed.error) {
      showToast(t("board.artifactPinFail"), "error", {
        detail: t("files.kindDir"),
      });
      return;
    }
    await pinArtifact({ path: abs, sourceTabId: tabId });
    return;
  }

  const tab = state.tabs.get(tabId);
  const card = ptyCardForTab(tabId);
  if (card) {
    board.expandTerminal(tabId);
    filesFollowTabId = tabId;
  }

  // Prefer directory navigation when the path is listable as a folder.
  const listed =
    tab?.kind === "ssh"
      ? await api.listTabDir(tabId, abs)
      : await api.listDir(abs);
  if (!listed.error) {
    if (tab?.kind === "ssh") {
      filesServerTabId = tabId;
      await filesBrowser.setLocal({ enabled: false });
      await filesBrowser.setServer({
        enabled: true,
        label: tab.title,
        rootPath: listed.path || abs,
      });
      await filesBrowser.revealServer(listed.path || abs);
    } else {
      filesServerTabId = null;
      await filesBrowser.setServer({ enabled: false });
      await filesBrowser.setLocal({
        enabled: true,
        rootPath: listed.path || abs,
      });
      await filesBrowser.revealLocal(listed.path || abs);
    }
    void syncFilesPanel();
    return;
  }

  const loc = { line: parsed.line, column: parsed.column };
  if (tab?.kind === "ssh") {
    filesServerTabId = tabId;
    const result = await editorPane.openRemote(tabId, abs, loc);
    if (!result.ok && result.error === "too_large") {
      await openLargeFileInPager("remote", abs, tabId);
      return;
    }
    if (result.ok) {
      await syncFilesPanel();
      await filesBrowser.revealServer(abs);
    }
    return;
  }

  const result = await editorPane.openLocal(abs, loc);
  if (!result.ok && result.error === "too_large") {
    await openLargeFileInPager("local", abs);
    return;
  }
  if (result.ok) {
    await syncFilesPanel();
    await filesBrowser.revealLocal(abs);
  }
}

async function cwdForTab(tabId: string): Promise<string | null> {
  const cached = tabCwds.get(tabId);
  if (cached) return cached;
  const res = await api.getTabCwd(tabId);
  if (res.cwd) tabCwds.set(tabId, res.cwd);
  return res.cwd;
}

async function applyCwdToFiles(tabId: string, cwd: string): Promise<void> {
  const tab = state.tabs.get(tabId);
  if (!tab || !cwd) return;
  tabCwds.set(tabId, cwd);
  if (tab.kind === "local") {
    board.updateTerminalMeta(tabId, { cwd });
  }
  // Soft terminal↔Claude path links follow live cwd.
  board.refreshLinks();
  // Only the board-selected terminal drives the files panel.
  if (filesFollowTabId !== tabId) return;
  if (!ptyCardForTab(tabId)) {
    filesFollowTabId = null;
    filesBrowser.setIdle(t("files.noTerminal"));
    return;
  }
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  if (tab.kind === "local") {
    filesServerTabId = null;
    const cur = filesBrowser.localRootPath();
    if (cur && norm(cur) === norm(cwd)) return;
    await filesBrowser.setServer({ enabled: false });
    await filesBrowser.setLocal({ enabled: true, rootPath: cwd });
    return;
  }
  filesServerTabId = tabId;
  await filesBrowser.setLocal({ enabled: false });
  await filesBrowser.setServer({
    enabled: true,
    label: tab.title,
    rootPath: cwd,
  });
}

/** 열려 있는 에디터 파일을, 지금 보이는 트리 루트 안에 있으면 폴더를 펼쳐 보여 준다. */
async function revealActiveEditorFile(): Promise<void> {
  const doc = editorPane.getActiveDoc();
  if (!doc || !editorPane.isOpen()) return;
  if (doc.scope === "remote") {
    if (!doc.tabId || doc.tabId !== filesServerTabId) return;
    await filesBrowser.revealServer(doc.path, true);
  } else {
    await filesBrowser.revealLocal(doc.path, true);
  }
}

/**
 * A pinned file / PDF card keeps the folder Files already shows (or, if none,
 * the terminal/Claude card that pinned it) and highlights the file there.
 */
async function showFileCardInFiles(cardId: string): Promise<void> {
  const card = board.findCard(cardId);
  if (!card || (card.kind !== "artifact" && card.kind !== "pdf")) return;
  const source = card.kind === "artifact" ? card.sourceTabId : undefined;
  if (!filesFollowTabId && source && state.tabs.get(source) && ptyCardForTab(source)) {
    filesFollowTabId = source;
    await syncFilesPanelInner();
  }
  if (card.path) await filesBrowser.revealLocal(card.path, true);
}

async function syncFilesPanel(_force = false): Promise<void> {
  await syncFilesPanelInner();
  void revealActiveEditorFile();
}

async function syncFilesPanelInner(): Promise<void> {
  const tab = filesFollowTabId
    ? state.tabs.get(filesFollowTabId)
    : undefined;
  // Files follow a board terminal/Claude card — a live PTY without a card is ignored.
  const boardTerminal = tab ? ptyCardForTab(tab.id) : undefined;
  // Restore this terminal's pane collapse / tree expand before loading paths.
  filesBrowser.setFollowSession(boardTerminal ? filesFollowTabId : null);
  if (!tab || !boardTerminal) {
    filesServerTabId = null;
    if (filesFollowTabId && !boardTerminal) filesFollowTabId = null;
    filesBrowser.setIdle(t("files.noTerminal"));
    return;
  }

  if (tab.kind === "local") {
    filesServerTabId = null;
    const cwd =
      (await cwdForTab(tab.id)) ||
      homeDirCache ||
      (await api.getHomeDir());
    await filesBrowser.setServer({ enabled: false });
    await filesBrowser.setLocal({ enabled: true, rootPath: cwd });
    return;
  }

  filesServerTabId = tab.id;
  const cwd = (await cwdForTab(tab.id)) || "~";
  await filesBrowser.setLocal({ enabled: false });
  await filesBrowser.setServer({
    enabled: true,
    label: tab.title,
    rootPath: cwd,
  });
}

// Wire UI
document.getElementById("btn-local")!.onclick = () => void openLocal();

type ClaudeHookEvent = Parameters<Parameters<typeof api.onClaudeHook>[0]>[0];

const terminalOutput = createTerminalOutput({
  write: (tabId, data) => state.tabs.get(tabId)?.term.write(data),
  isFocused: (tabId) => {
    const input = state.tabs.get(tabId)?.term.textarea;
    return !!input && document.activeElement === input;
  },
});

/** Codex / Gemini cards: status from terminal activity until a hook arrives. */
const agentActivity = createActivityTracker({
  quietMs: 4000,
  minRunMs: 1500,
  onStatus: (cardId, status) => {
    const card = board.findCard(cardId);
    if (card?.kind !== "claude" || !card.agent) return;
    handleClaudeHook({ cardId, event: "activity", status, agent: card.agent });
  },
});
/** PTY tab → Codex / Gemini card it runs in (for the activity fallback). */
const agentCardByTab = new Map<string, string>();

/**
 * A cancelled turn (Esc) sends no end-of-turn hook from Gemini, so the card
 * would stay "running". While working, both CLIs redraw an elapsed-time
 * spinner every second; this long with no output at all means the turn is over.
 */
const AGENT_STALL_MS = 15_000;
const agentStallTimers = new Map<string, number>();

/** Gemini cards: no answer for this long after a prompt → offer another model. */
const GEMINI_SLOW_MS = 30_000;
const geminiWatch = createGeminiWatch({
  slowMs: GEMINI_SLOW_MS,
  onSlow: (cardId, slow) => board.setGeminiSlow(cardId, slow),
  onModel: (cardId, model) => {
    board.updateClaude(cardId, { agentModel: model });
    scheduleBoardSave();
    geminiModelPending.get(cardId)?.();
  },
});
function armAgentStall(cardId: string): void {
  const prev = agentStallTimers.get(cardId);
  if (prev) window.clearTimeout(prev);
  agentStallTimers.set(
    cardId,
    window.setTimeout(() => {
      agentStallTimers.delete(cardId);
      const card = board.findCard(cardId);
      if (card?.kind !== "claude" || !card.agent || card.agentStatus !== "running") return;
      handleClaudeHook({ cardId, event: "activity", status: "idle", agent: card.agent });
    }, AGENT_STALL_MS)
  );
}
function clearAgentStall(cardId: string): void {
  const prev = agentStallTimers.get(cardId);
  if (prev) window.clearTimeout(prev);
  agentStallTimers.delete(cardId);
}

function handleClaudeHook(payload: ClaudeHookEvent): void {
  // Guessed from terminal output (no hook yet): update the badge only — no
  // alerts and no verify run, since a quiet CLI may just be asking for approval.
  const fromActivity = payload.event === "activity";
  if (payload.agent && !fromActivity) agentActivity.noteHook(payload.cardId);
  if (payload.agent === "gemini") geminiWatch.noteHook(payload.cardId, payload.event);
  if (payload.agent) {
    if (payload.status === "running") armAgentStall(payload.cardId);
    else clearAgentStall(payload.cardId);
  }
  const prevCard = board.findCard(payload.cardId);
  const prevStatus = prevCard?.kind === "claude" ? prevCard.agentStatus : undefined;
  board.setClaudeAgentStatus(payload.cardId, payload.status);
  // Codex / Gemini: keep the CLI's session id so a restart resumes it.
  if (
    payload.agentSessionId &&
    prevCard?.kind === "claude" &&
    prevCard.sessionId !== payload.agentSessionId
  ) {
    board.updateClaude(payload.cardId, { sessionId: payload.agentSessionId });
    scheduleBoardSave();
  }
  // A new turn starts: remember which files were already dirty so the verify
  // gate only reacts to what this turn changes.
  if (
    payload.status === "running" &&
    prevStatus !== "running" &&
    prevStatus !== "waiting" &&
    prevCard?.kind === "claude" &&
    !fromActivity
  ) {
    void api.verify.turnStart({ cardId: payload.cardId, cwd: prevCard.cwd });
  }
  // Local verify gate: only after a real working turn finishes (done).
  if (
    payload.status === "done" &&
    (prevStatus === "running" || prevStatus === "waiting") &&
    // Tasks are checked by their own QA step.
    !payload.cardId.startsWith("task-")
  ) {
    verifyGate?.afterClaudeDone(payload.cardId);
  }
  if (!payload.agent) syncClaudePermissionMode(payload.cardId);
  stripCrew.refresh();
  // A Claude card edited files or stopped: its worktree's git state changed.
  if (payload.editedFile || payload.status !== "running") {
    projectsRail?.scheduleRefresh(1500);
    gitPane?.scheduleRefresh();
    void gitChanges.refresh();
  } else {
    gitPane?.refreshCards();
  }
  if (payload.editedFile) {
    const conflict = board.noteClaudeEdit(
      payload.cardId,
      payload.editedFile,
      extractEditHunks(payload.raw)
    );
    if (conflict) {
      showToast(
        t("claude.conflict.toast", {
          file: basenamePath(conflict.file),
          others: conflict.otherTitles.join(", "),
        }),
        "error",
        {
          action: {
            label: t("claude.conflict.show"),
            onClick: () => board.openClaudeConflictDiff(conflict.file),
          },
        }
      );
    }
  }
  if (
    !fromActivity &&
    !document.hasFocus() &&
    (payload.status === "done" ||
      payload.status === "error" ||
      payload.status === "waiting")
  ) {
    api.requestAttention();
  }
  // "작업 시작" card finished a turn: its PR button may show from now on.
  // Codex writes its rate-limit snapshot when a turn ends.
  if (
    payload.agent === "codex" &&
    (payload.status === "done" || payload.status === "waiting")
  ) {
    window.setTimeout(() => void loadCodexUsage(), 1500);
  }
  const turnOver =
    payload.status === "done" ||
    (fromActivity && payload.status === "waiting" && prevStatus === "running");
  void api.updateClaudeSession({
    cardId: payload.cardId,
    status: payload.status,
  });
  projectsRail?.scheduleRefresh();
}
api.onClaudeHook(handleClaudeHook);
api.onClaudeFocusCard((cardId) => {
  if (activeNav === "meetings") setNav("sessions");
  board.focusCard(cardId);
});
api.onBoardAiActivity((p) => board.pulseAiActivity(p.fromCardId, p.tool, p.hint));
api.onBoardHandoff((p) => board.pulseHandoff(p.fromCardId, p.toCardId));
api.onClaudeUsage((payload) => {
  if (payload.fiveHour || payload.sevenDay) {
    applyClaudeStripUsage(
      {
        fiveHour: payload.fiveHour,
        sevenDay: payload.sevenDay,
        updatedAt: payload.updatedAt,
      },
      { fromCache: false }
    );
    refreshClaudeStripUsage();
  }
  board.setClaudeUsage(payload.cardId, {
    fiveHour: payload.fiveHour,
    sevenDay: payload.sevenDay,
    contextPercent: payload.contextPercent,
    costUsd: payload.costUsd,
    contextTokens: payload.contextTokens,
    contextSize: payload.contextSize,
    linesAdded: payload.linesAdded,
    linesRemoved: payload.linesRemoved,
    durationMs: payload.durationMs,
    apiDurationMs: payload.apiDurationMs,
    modelId: payload.modelId,
    modelLabel: payload.modelLabel,
    effortLevel: payload.effortLevel,
    updatedAt: payload.updatedAt,
  });
});
async function copyFlowCard(cardId: string): Promise<void> {
  const card = board.findCard(cardId);
  if (!card || card.kind !== "flow") return;
  const text = await api.exportFlowText(card.flowId);
  if (!text) {
    showToast(t("flow.pickOrCreate"), "error");
    return;
  }
  if (await copyText(text)) showToast(t("flow.copied"), "info");
}

/** Import a flow from clipboard text and place it on the board (never auto-runs). */
async function pasteFlowFromText(text: string, quiet = false): Promise<boolean> {
  const res = await api.importFlowText(text);
  if ("error" in res) {
    if (!quiet) showToast(t("flow.pasteInvalid"), "error");
    return false;
  }
  const { flow, missingSessions } = res;
  void refreshFlowList();
  const card = board.addFlow({
    flowId: flow.id,
    title: flow.name,
    steps: flowStepsToCardStates(flow),
  });
  board.focusCard(card.id);
  showToast(
    missingSessions > 0
      ? t("flow.pastedNeedSession", { n: String(missingSessions) })
      : t("flow.pasted"),
    "info"
  );
  return true;
}

document.getElementById("btn-paste-flow")!.onclick = () => {
  void (async () => {
    setNav("flows");
    await pasteFlowFromText(await api.readClipboardText());
  })();
};

function isEditableTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.tagName === "SELECT" ||
    el.isContentEditable
  );
}

// ⌘C on a focused flow card copies it; ⌘V pastes a copied flow onto the board.
// Both stay out of the way of text fields and terminals (xterm uses a textarea).
window.addEventListener("keydown", (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
  if (isEditableTarget(e.target)) return;
  const key = e.key.toLowerCase();
  if (key === "c") {
    const focus = board.getFocus();
    if (focus?.kind !== "flow") return;
    if (window.getSelection()?.toString()) return;
    e.preventDefault();
    void copyFlowCard(focus.cardId);
  } else if (key === "v") {
    void (async () => {
      const text = await api.readClipboardText();
      if (text.trimStart().startsWith("drift-flow:")) {
        await pasteFlowFromText(text, true);
      }
    })();
  }
});

document.getElementById("btn-new-flow")!.onclick = () => {
  setNav("flows");
  openFlowEditorAndPlace();
};
els.flowList.addEventListener("click", (e) => {
  const tagBtn = (e.target as HTMLElement).closest<HTMLElement>("[data-flow-tags]");
  if (tagBtn?.dataset.flowTags) {
    e.preventDefault();
    openFlowTagPicker(tagBtn.dataset.flowTags, tagBtn);
    return;
  }
  const del = (e.target as HTMLElement).closest(
    "[data-flow-del]"
  ) as HTMLElement | null;
  if (del?.dataset.flowDel) {
    e.preventDefault();
    void deleteFlowFromSidebar(del.dataset.flowDel);
    return;
  }
  const edit = (e.target as HTMLElement).closest(
    "[data-flow-edit]"
  ) as HTMLElement | null;
  if (edit?.dataset.flowEdit) {
    e.preventDefault();
    openFlowEditorAndPlace(edit.dataset.flowEdit);
    return;
  }
  const open = (e.target as HTMLElement).closest(
    "[data-flow-open]"
  ) as HTMLElement | null;
  if (open?.dataset.flowOpen) void placeFlowOnBoard(open.dataset.flowOpen);
});
journal.bindEvents();

document.getElementById("btn-new-meeting")!.onclick = () => {
  setNav("meetings");
  void createAndOpenMeeting();
};
els.meetingList.addEventListener("click", (e) => {
  const del = (e.target as HTMLElement).closest(
    "[data-del]"
  ) as HTMLElement | null;
  if (del?.dataset.del) {
    e.preventDefault();
    void deleteMeetingById(del.dataset.del);
    return;
  }
  const open = (e.target as HTMLElement).closest(
    "[data-id]"
  ) as HTMLElement | null;
  if (open?.dataset.id) void openMeetingById(open.dataset.id);
});
document.getElementById("btn-add-folder")!.onclick = () => {
  void createSshFolder();
};
document.getElementById("btn-add-flow-folder")!.onclick = () => {
  void createFlowFolder();
};
document.getElementById("btn-manage-flow-tags")!.onclick = () => openFlowTagManager();
els.flowTagFilter.addEventListener("click", (e) => {
  const chip = (e.target as HTMLElement).closest<HTMLElement>("[data-tag-filter]");
  if (!chip) return;
  const id = chip.dataset.tagFilter || null;
  setFlowTagFilter(id === flowTagFilter ? null : id);
});
document.getElementById("btn-refresh-sessions")!.onclick = () => {
  void importSshHostsFromConfig();
};
document.getElementById("btn-collapse-folders")!.onclick = () => {
  const folders = mergedFolderNames(state.sessions);
  if (folders.length === 0) return;
  const collapsed = loadCollapsedFolders();
  for (const name of folders) collapsed.add(folderKey(name));
  saveCollapsedFolders(collapsed);
  void refreshSessions();
};
document.getElementById("btn-collapse-flow-folders")!.onclick = () => {
  const folders = mergedFlowFolderNames(sidebarFlows);
  if (folders.length === 0) return;
  const collapsed = loadCollapsedFlowFolders();
  for (const name of folders) collapsed.add(folderKey(name));
  saveCollapsedFlowFolders(collapsed);
  renderFlowList();
};
document.getElementById("btn-add-ssh")!.onclick = () => {
  void openSshModal();
};
document.getElementById("btn-cancel-ssh")!.onclick = () => closeSshModal();
els.btnShortcutsClose.onclick = () => closeShortcutsPanel();
els.modalShortcuts.addEventListener("click", (e) => {
  if (e.target === els.modalShortcuts) closeShortcutsPanel();
});
els.btnSettingsClose.onclick = () => closeSettingsModal();
els.modalSettings.addEventListener("click", (e) => {
  if (e.target === els.modalSettings) closeSettingsModal();
});
document
  .querySelectorAll<HTMLButtonElement>("[data-settings-cat]")
  .forEach((btn) => {
    btn.onclick = () => {
      const cat = btn.dataset.settingsCat as SettingsCategory | undefined;
      if (cat) setSettingsCategory(cat);
    };
  });
els.shortcutsFilter.addEventListener("input", () => {
  renderShortcutsPanel(els.shortcutsFilter.value);
});
els.shortcutsFilter.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    closeShortcutsPanel();
  }
});
document.getElementById("btn-ssh-password-save")!.onclick = () => {
  void (async () => {
    const form = sshFormEls();
    const sessionId = form.editId.value.trim();
    const value = form.password.value.trim();
    if (!sessionId) return;
    if (!value) {
      showToast(t("ssh.passwordSaveNeed"), "info");
      form.password.focus();
      return;
    }
    form.passwordSave.disabled = true;
    try {
      const result = await api.setSshPassword(sessionId, value);
      if (!result.ok) {
        showToast(t("ssh.passwordSaveFail"), "error");
        return;
      }
      syncSshPasswordUi(true);
      showToast(t("ssh.passwordSaveOk"), "ok");
    } finally {
      form.passwordSave.disabled = false;
    }
  })();
};
document.getElementById("btn-ssh-password-clear")!.onclick = () => {
  void (async () => {
    const form = sshFormEls();
    const sessionId = form.editId.value.trim();
    form.password.value = "";
    if (sessionId) {
      form.passwordClear.disabled = true;
      try {
        await api.clearSshPassword(sessionId);
      } finally {
        form.passwordClear.disabled = false;
      }
    }
    syncSshPasswordUi(false);
  })();
};
document.getElementById("btn-save-ssh")!.onclick = async () => {
  const form = sshFormEls();
  const name = form.name.value.trim();
  const host = form.host.value.trim();
  const user = form.user.value.trim();
  const portRaw = form.port.value;
  const proxyJump = form.jump.value.trim();
  const startDir = form.dir.value.trim();
  const password = form.password.value.trim();
  if (!name || !host || !user) {
    showToast(t("ssh.requiredHint"), "info");
    (!name ? form.name : !host ? form.host : form.user).focus();
    return;
  }
  // Password is required for create and edit (Windows file listing cannot
  // reuse the interactive login without a stored password).
  if (!sshModalHasPassword && !password) {
    showToast(t("ssh.passwordRequiredHint"), "info");
    syncSshPasswordUi(false);
    form.password.focus();
    return;
  }
  const editId = form.editId.value.trim();
  const existing = editId
    ? state.sessions.find((s) => s.id === editId)
    : undefined;
  const saved = await api.saveSession({
    id: editId || undefined,
    name,
    host,
    user,
    port: portRaw ? Number(portRaw) : undefined,
    // Keep folder grouping when editing from the modal.
    folder: existing?.folder,
    // Keep imported IdentityFile if present; the modal no longer edits keys.
    identityFile: existing?.identityFile,
    authorizedKeyIdentity: existing?.authorizedKeyIdentity,
    proxyJump: proxyJump || undefined,
    startDir: startDir || undefined,
  });
  if (password) {
    const result = await api.setSshPassword(saved.id, password);
    if (!result.ok) {
      showToast(t("ssh.passwordSaveFail"), "error");
      return;
    }
  }
  closeSshModal();
  await refreshSessions();
};
async function importSshHostsFromConfig(): Promise<void> {
  const btn = document.getElementById(
    "btn-refresh-sessions"
  ) as HTMLButtonElement | null;
  if (btn) btn.disabled = true;
  try {
    const result = await api.importSshConfig();
    await refreshSessions();
    if (result.missingConfig) {
      showToast(t("ssh.importMissing"), "info");
    } else if (result.found === 0) {
      showToast(t("ssh.importEmpty"), "info");
    } else if (result.created === 0) {
      showToast(
        t("ssh.importUpdated", { count: String(result.updated) }),
        "ok"
      );
    } else {
      showToast(
        t("ssh.importOk", {
          created: String(result.created),
          total: String(result.found),
        }),
        "ok"
      );
    }
  } catch (err) {
    showToast(
      t("ssh.importFail", {
        error: err instanceof Error ? err.message : String(err),
      }),
      "error"
    );
  } finally {
    if (btn) btn.disabled = false;
  }
}

document.querySelectorAll<HTMLButtonElement>(".rail-btn[data-nav]").forEach((btn) => {
  btn.onclick = () => {
    const id = btn.dataset.nav as NavId | undefined;
    if (id) setNav(id);
  };
});

api.onShortcut((payload) => handleShortcut(payload));
guardWindowKeys(strayKeyToast);
calmMotion();
mountTips();
api.onSeen((seen) => document.documentElement.classList.toggle("unseen", !seen));

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && closeTopModal()) {
    e.preventDefault();
    return;
  }
  // ⌘B / Ctrl+B — toggle left sidebar (VS Code style)
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "b") {
    e.preventDefault();
    toggleNavPanel();
  }
});
els.settingsLocale.onchange = () => {
  void applyLocale(normalizeLocale(els.settingsLocale.value));
};

els.settingsBoardSize.onchange = () => {
  void (async () => {
    const next = normalizeBoardSizeId(els.settingsBoardSize.value);
    els.settingsBoardSize.value = next;
    try {
      const saved = await api.setBoardSize(next);
      state.boardSize = normalizeBoardSizeId(saved.boardSize);
      board.setBoardSize(state.boardSize);
      const dims =
        state.boardSize === "auto" ? null : BOARD_SIZE_PRESETS[state.boardSize];
      showToast(
        t("settings.boardSizeChanged", {
          size: dims ? `${dims.w}×${dims.h}` : t("settings.boardSizeAutoShort"),
        }),
        "info"
      );
    } catch (err) {
      els.settingsBoardSize.value = state.boardSize;
      showToast(
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  })();
};

function driftBackupsFolder(picked: string): string {
  const normalized = picked.replace(/[/\\]+$/, "");
  if (/(^|[/\\])Drift Backups$/i.test(normalized)) return normalized;
  return `${normalized}/Drift Backups`;
}

function formatBackupPath(p: string | null | undefined): string {
  const raw = (p ?? "").trim();
  if (!raw) return t("settings.journalBackupNoPath");
  const home = homeDirCache?.trim();
  if (
    home &&
    (raw === home ||
      raw.startsWith(home + "/") ||
      raw.startsWith(home + "\\"))
  ) {
    return `~${raw.slice(home.length)}`;
  }
  return raw;
}

function formatBackupWhen(iso: string | null | undefined): string {
  if (!iso) return t("settings.journalBackupNever");
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return t("settings.journalBackupNever");
  try {
    return new Intl.DateTimeFormat(state.locale === "ko" ? "ko-KR" : "en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(d);
  } catch {
    return d.toLocaleString();
  }
}

function applyJournalBackupSettings(next: {
  journalBackupEnabled?: boolean;
  journalBackupPath?: string | null;
  journalBackupLastAt?: string | null;
}): void {
  if (typeof next.journalBackupEnabled === "boolean") {
    state.journalBackupEnabled = next.journalBackupEnabled;
  }
  if ("journalBackupPath" in next) {
    state.journalBackupPath = next.journalBackupPath ?? null;
  }
  if ("journalBackupLastAt" in next) {
    state.journalBackupLastAt = next.journalBackupLastAt ?? null;
  }
}

async function refreshJournalBackupList(): Promise<void> {
  const list = els.settingsBackupList;
  const empty = els.settingsBackupEmpty;
  list.innerHTML = "";
  if (!state.journalBackupPath) {
    empty.hidden = false;
    return;
  }
  let entries: Array<{
    id: string;
    path: string;
    exportedAt: string;
    appVersion?: string;
  }> = [];
  try {
    entries = await api.listJournalBackups();
  } catch {
    entries = [];
  }
  empty.hidden = entries.length > 0;
  for (const entry of entries.slice(0, 10)) {
    const li = document.createElement("li");
    li.className = "settings-backup-item";
    const when = formatBackupWhen(entry.exportedAt);
    const ver = entry.appVersion ? ` · v${entry.appVersion}` : "";
    const meta = document.createElement("span");
    meta.className = "settings-backup-item-meta";
    meta.innerHTML = `
      <span class="settings-backup-item-when">${escapeHtml(when)}</span>
      <span class="settings-backup-item-ver">${escapeHtml(ver)}</span>
    `;
    const actions = document.createElement("span");
    actions.className = "settings-backup-item-actions";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ghost settings-backup-restore";
    btn.dataset.path = entry.path;
    btn.textContent = t("settings.journalBackupRestore");
    const del = document.createElement("button");
    del.type = "button";
    del.className = "ghost settings-backup-delete";
    del.dataset.path = entry.path;
    del.textContent = t("settings.journalBackupDelete");
    actions.append(btn, del);
    li.append(meta, actions);
    list.append(li);
  }
}

function syncJournalBackupChrome(): void {
  els.settingsJournalBackup.checked = state.journalBackupEnabled;
  els.settingsBackupControls.hidden = !state.journalBackupEnabled;
  els.settingsBackupPath.textContent = formatBackupPath(state.journalBackupPath);
  els.settingsBackupLast.textContent = t("settings.journalBackupLast", {
    when: formatBackupWhen(state.journalBackupLastAt),
  });
  els.btnBackupOpen.disabled = !state.journalBackupPath;
  els.btnBackupNow.disabled = !state.journalBackupPath;
}

async function syncJournalBackupUi(): Promise<void> {
  syncJournalBackupChrome();
  if (state.journalBackupEnabled) {
    await refreshJournalBackupList();
  } else {
    els.settingsBackupList.innerHTML = "";
    els.settingsBackupEmpty.hidden = true;
  }
}

els.settingsJournalBackup.onchange = () => {
  void (async () => {
    const enabled = els.settingsJournalBackup.checked;
    let path = state.journalBackupPath;
    if (enabled && !path) {
      try {
        const candidates = await api.listJournalBackupCandidates();
        path = candidates[0]?.path ?? null;
      } catch {
        path = null;
      }
      if (!path) {
        const picked = await api.pickDirectory({
          title: t("settings.journalBackupPick"),
        });
        if (picked) path = driftBackupsFolder(picked);
      }
      if (!path) {
        els.settingsJournalBackup.checked = false;
        showToast(t("settings.journalBackupNeedPath"), "info");
        return;
      }
    }
    try {
      const next = await api.setJournalBackup({ enabled, path });
      applyJournalBackupSettings(next);
      await syncJournalBackupUi();
      if (enabled) {
        showToast(t("settings.journalBackupOn"), "info");
      }
    } catch (err) {
      els.settingsJournalBackup.checked = state.journalBackupEnabled;
      showToast(
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  })();
};

els.btnBackupPick.onclick = () => {
  void (async () => {
    const picked = await api.pickDirectory({
      title: t("settings.journalBackupPick"),
      defaultPath: state.journalBackupPath || undefined,
    });
    if (!picked) return;
    const path = driftBackupsFolder(picked);
    try {
      const next = await api.setJournalBackup({
        enabled: true,
        path,
      });
      applyJournalBackupSettings(next);
      els.settingsJournalBackup.checked = true;
      await syncJournalBackupUi();
      showToast(t("settings.journalBackupPathSet"), "info");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : String(err),
        "error"
      );
    }
  })();
};

els.btnBackupOpen.onclick = () => {
  const p = state.journalBackupPath;
  if (!p) return;
  void api.openPath(p);
};

els.btnBackupNow.onclick = () => {
  void (async () => {
    els.btnBackupNow.disabled = true;
    try {
      const result = await api.runJournalBackup();
      if ("error" in result) {
        showToast(
          t("settings.journalBackupFail", { error: result.error }),
          "error"
        );
        return;
      }
      state.journalBackupLastAt = result.exportedAt;
      syncJournalBackupChrome();
      await refreshJournalBackupList();
      showToast(t("settings.journalBackupDone"), "info");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : String(err),
        "error"
      );
    } finally {
      els.btnBackupNow.disabled = !state.journalBackupPath;
    }
  })();
};

els.settingsBackupList.onclick = (e) => {
  const delBtn = (e.target as HTMLElement).closest<HTMLButtonElement>(
    "button.settings-backup-delete"
  );
  if (delBtn) {
    const delPath = delBtn.dataset.path?.trim();
    if (!delPath) return;
    void (async () => {
      const ok = await askFsConfirm({
        title: t("settings.journalBackupDelete"),
        body: t("settings.journalBackupDeleteConfirm"),
        okLabel: t("settings.journalBackupDelete"),
        cancelLabel: t("files.dialogCancel"),
        danger: true,
      });
      if (!ok) return;
      delBtn.disabled = true;
      try {
        const result = await api.deleteJournalBackup({ path: delPath });
        if ("error" in result) {
          showToast(
            t("settings.journalBackupDeleteFail", { error: result.error }),
            "error"
          );
          return;
        }
        await refreshJournalBackupList();
        showToast(t("settings.journalBackupDeleted"), "info");
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err), "error");
      } finally {
        delBtn.disabled = false;
      }
    })();
    return;
  }
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(
    "button.settings-backup-restore"
  );
  if (!btn) return;
  const snapPath = btn.dataset.path?.trim();
  if (!snapPath) return;
  void (async () => {
    const ok = await askFsConfirm({
      title: t("settings.journalBackupRestore"),
      body: t("settings.journalBackupRestoreConfirm"),
      okLabel: t("settings.journalBackupRestore"),
      cancelLabel: t("files.dialogCancel"),
      danger: true,
    });
    if (!ok) return;
    btn.disabled = true;
    try {
      const result = await api.restoreJournalBackup({ path: snapPath });
      if ("error" in result) {
        showToast(
          t("settings.journalBackupRestoreFail", { error: result.error }),
          "error"
        );
        return;
      }
      journal.state.activeId = null;
      await journal.refreshJournalList();
      await refreshJournalBackupList();
      showToast(t("settings.journalBackupRestored"), "info");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : String(err),
        "error"
      );
    } finally {
      btn.disabled = false;
    }
  })();
};

function clampUnitUi(n: number, fallback: number): number {
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0, n));
}

type BoardThemeId =
  | "off"
  | "christmas"
  | "autumn"
  | "sakura"
  | "rain"
  | "fireflies";

function currentBoardTheme(): BoardThemeId {
  if (state.christmasTheme) return "christmas";
  if (state.autumnTheme) return "autumn";
  if (state.sakuraTheme) return "sakura";
  if (state.rainTheme) return "rain";
  if (state.firefliesTheme) return "fireflies";
  return "off";
}

function boardThemeHintKey(theme: BoardThemeId): string {
  if (theme === "christmas") return "settings.christmasThemeHint";
  if (theme === "autumn") return "settings.autumnThemeHint";
  if (theme === "sakura") return "settings.sakuraThemeHint";
  if (theme === "rain") return "settings.rainThemeHint";
  if (theme === "fireflies") return "settings.firefliesThemeHint";
  return "settings.boardThemeHintOff";
}

function themeAmount(theme: BoardThemeId): number {
  if (theme === "autumn") return state.autumnLeafAmount;
  if (theme === "sakura") return state.sakuraPetalAmount;
  if (theme === "rain") return state.rainAmount;
  if (theme === "fireflies") return state.firefliesAmount;
  return state.christmasSnowAmount;
}

function themeSpeed(theme: BoardThemeId): number {
  if (theme === "autumn") return state.autumnLeafSpeed;
  if (theme === "sakura") return state.sakuraPetalSpeed;
  if (theme === "rain") return state.rainSpeed;
  if (theme === "fireflies") return state.firefliesSpeed;
  return state.christmasSnowSpeed;
}

function setThemeAmount(theme: BoardThemeId, v: number): void {
  if (theme === "autumn") state.autumnLeafAmount = v;
  else if (theme === "sakura") state.sakuraPetalAmount = v;
  else if (theme === "rain") state.rainAmount = v;
  else if (theme === "fireflies") state.firefliesAmount = v;
  else state.christmasSnowAmount = v;
}

function setThemeSpeed(theme: BoardThemeId, v: number): void {
  if (theme === "autumn") state.autumnLeafSpeed = v;
  else if (theme === "sakura") state.sakuraPetalSpeed = v;
  else if (theme === "rain") state.rainSpeed = v;
  else if (theme === "fireflies") state.firefliesSpeed = v;
  else state.christmasSnowSpeed = v;
}

function themeClearKey(theme: BoardThemeId): string {
  if (theme === "autumn") return "settings.autumnLeafClear";
  if (theme === "sakura") return "settings.sakuraPetalClear";
  if (theme === "rain") return "settings.rainClear";
  if (theme === "fireflies") return "settings.firefliesClear";
  return "settings.christmasSnowClear";
}

function syncBoardThemeUi(): void {
  const theme = currentBoardTheme();
  els.settingsBoardTheme.value = theme;
  els.settingsBoardThemeHint.setAttribute("data-i18n", boardThemeHintKey(theme));
  els.settingsBoardThemeHint.textContent = t(boardThemeHintKey(theme));

  const on = theme !== "off";
  els.settingsBoardThemeControls.hidden = !on;
  els.settingsBoardThemeControls.classList.toggle("is-open", on);

  els.settingsThemeAmount.value = String(Math.round(themeAmount(theme) * 100));
  els.settingsThemeSpeed.value = String(Math.round(themeSpeed(theme) * 100));

  const isChristmas = theme === "christmas";
  els.settingsSnowSmoothRow.hidden = !isChristmas;
  els.settingsSnowSmooth.checked = state.christmasSnowSmooth;

  const clearKey = themeClearKey(theme);
  els.btnClearTheme.setAttribute("data-i18n", clearKey);
  els.btnClearTheme.textContent = t(clearKey);
}

function applySnowOptionsToBoard(): void {
  board?.setChristmasSnowOptions({
    amount: state.christmasSnowAmount,
    speed: state.christmasSnowSpeed,
    smooth: state.christmasSnowSmooth,
  });
}

function applyAutumnOptionsToBoard(): void {
  board?.setAutumnLeafOptions({
    amount: state.autumnLeafAmount,
    speed: state.autumnLeafSpeed,
  });
}

function applySakuraOptionsToBoard(): void {
  board?.setSakuraPetalOptions({
    amount: state.sakuraPetalAmount,
    speed: state.sakuraPetalSpeed,
  });
}

function applyRainOptionsToBoard(): void {
  board?.setRainOptions({
    amount: state.rainAmount,
    speed: state.rainSpeed,
  });
}

function applyFirefliesOptionsToBoard(): void {
  board?.setFirefliesOptions({
    amount: state.firefliesAmount,
    speed: state.firefliesSpeed,
  });
}

async function applyBoardTheme(theme: BoardThemeId): Promise<void> {
  const prev = currentBoardTheme();
  if (prev === theme) {
    syncBoardThemeUi();
    return;
  }

  state.christmasTheme = theme === "christmas";
  state.autumnTheme = theme === "autumn";
  state.sakuraTheme = theme === "sakura";
  state.rainTheme = theme === "rain";
  state.firefliesTheme = theme === "fireflies";
  syncBoardThemeUi();

  board.setChristmasTheme(state.christmasTheme);
  board.setAutumnTheme(state.autumnTheme);
  board.setSakuraTheme(state.sakuraTheme);
  board.setRainTheme(state.rainTheme);
  board.setFirefliesTheme(state.firefliesTheme);
  if (state.christmasTheme) applySnowOptionsToBoard();
  if (state.autumnTheme) applyAutumnOptionsToBoard();
  if (state.sakuraTheme) applySakuraOptionsToBoard();
  if (state.rainTheme) applyRainOptionsToBoard();
  if (state.firefliesTheme) applyFirefliesOptionsToBoard();

  if (theme === "christmas") {
    await api.setChristmasTheme(true);
  } else if (theme === "autumn") {
    await api.setAutumnTheme(true);
  } else if (theme === "sakura") {
    await api.setSakuraTheme(true);
  } else if (theme === "rain") {
    await api.setRainTheme(true);
  } else if (theme === "fireflies") {
    await api.setFirefliesTheme(true);
  } else if (prev === "christmas") {
    await api.setChristmasTheme(false);
  } else if (prev === "autumn") {
    await api.setAutumnTheme(false);
  } else if (prev === "sakura") {
    await api.setSakuraTheme(false);
  } else if (prev === "rain") {
    await api.setRainTheme(false);
  } else if (prev === "fireflies") {
    await api.setFirefliesTheme(false);
  }
}

els.settingsBoardTheme.onchange = () => {
  const raw = els.settingsBoardTheme.value;
  const theme: BoardThemeId =
    raw === "christmas" ||
    raw === "autumn" ||
    raw === "sakura" ||
    raw === "rain" ||
    raw === "fireflies"
      ? raw
      : "off";
  void applyBoardTheme(theme);
};

let themePatchTimer: number | undefined;
function queueActiveThemePatch(): void {
  const theme = currentBoardTheme();
  if (theme === "christmas") {
    applySnowOptionsToBoard();
    window.clearTimeout(themePatchTimer);
    themePatchTimer = window.setTimeout(() => {
      void api.setChristmasSnow({
        amount: state.christmasSnowAmount,
        speed: state.christmasSnowSpeed,
        smooth: state.christmasSnowSmooth,
      });
    }, 180);
  } else if (theme === "autumn") {
    applyAutumnOptionsToBoard();
    window.clearTimeout(themePatchTimer);
    themePatchTimer = window.setTimeout(() => {
      void api.setAutumnLeaves({
        amount: state.autumnLeafAmount,
        speed: state.autumnLeafSpeed,
      });
    }, 180);
  } else if (theme === "sakura") {
    applySakuraOptionsToBoard();
    window.clearTimeout(themePatchTimer);
    themePatchTimer = window.setTimeout(() => {
      void api.setSakuraPetals({
        amount: state.sakuraPetalAmount,
        speed: state.sakuraPetalSpeed,
      });
    }, 180);
  } else if (theme === "rain") {
    applyRainOptionsToBoard();
    window.clearTimeout(themePatchTimer);
    themePatchTimer = window.setTimeout(() => {
      void api.setRain({
        amount: state.rainAmount,
        speed: state.rainSpeed,
      });
    }, 180);
  } else if (theme === "fireflies") {
    applyFirefliesOptionsToBoard();
    window.clearTimeout(themePatchTimer);
    themePatchTimer = window.setTimeout(() => {
      void api.setFireflies({
        amount: state.firefliesAmount,
        speed: state.firefliesSpeed,
      });
    }, 180);
  }
}

els.settingsThemeAmount.oninput = () => {
  const theme = currentBoardTheme();
  const v = clampUnitUi(Number(els.settingsThemeAmount.value) / 100, themeAmount(theme));
  setThemeAmount(theme, v);
  queueActiveThemePatch();
};
els.settingsThemeSpeed.oninput = () => {
  const theme = currentBoardTheme();
  const v = clampUnitUi(Number(els.settingsThemeSpeed.value) / 100, themeSpeed(theme));
  setThemeSpeed(theme, v);
  queueActiveThemePatch();
};
els.settingsSnowSmooth.onchange = () => {
  state.christmasSnowSmooth = els.settingsSnowSmooth.checked;
  queueActiveThemePatch();
};
els.btnClearTheme.onclick = () => {
  const theme = currentBoardTheme();
  if (theme === "autumn") {
    board.clearAutumnLeaves();
  } else if (theme === "sakura") {
    board.clearSakuraPetals();
  } else if (theme === "rain") {
    board.clearRain();
  } else if (theme === "fireflies") {
    board.clearFireflies();
  } else {
    board.clearChristmasSnow();
  }
};
els.btnCheckUpdate.onclick = () => {
  void checkSettingsUpdate();
};
els.btnGoUpdate.onclick = () => {
  const update = settingsUpdateUi.update;
  if (updateBar.state().phase === "ready") updateBar.install();
  else if (update) {
    updateBar.start(update, { shown: true });
    updateBar.download();
  }
};
els.settingsLocalShell.onchange = async () => {
  const next = els.settingsLocalShell.value as LocalShellId;
  if (next !== "powershell" && next !== "cmd" && next !== "gitbash") return;
  state.localShell = next;
  await api.setLocalShell(next);
};
let navCollapsed = false;

function applyPanelLayout(): void {
  const layout = document.querySelector(".layout");
  layout?.classList.toggle("nav-collapsed", navCollapsed);
  const navBtn = document.getElementById("btn-toggle-nav");
  navBtn?.setAttribute("aria-pressed", navCollapsed ? "false" : "true");
  navBtn?.classList.toggle("active", !navCollapsed);
  try {
    localStorage.setItem("drift.navCollapsed", navCollapsed ? "1" : "0");
  } catch {
    /* ignore */
  }
  requestAnimationFrame(() => refitTerminals());
}

try {
  navCollapsed = localStorage.getItem("drift.navCollapsed") === "1";
} catch {
  /* ignore */
}
applyPanelLayout();

function toggleNavPanel(): void {
  navCollapsed = !navCollapsed;
  applyPanelLayout();
}

document.getElementById("btn-toggle-nav")!.onclick = () => {
  toggleNavPanel();
};

api.onTerminalData(({ tabId, data }) => {
  terminalOutput.push(tabId, data);
  const agentCard = agentCardByTab.get(tabId);
  if (agentCard) {
    agentActivity.noteOutput(agentCard);
    const c = board.findCard(agentCard);
    if (c?.kind === "claude" && c.agent === "gemini") geminiWatch.noteOutput(agentCard, data);
    else if (c?.kind === "claude" && c.agent === "codex") scheduleCodexModelSync(agentCard);
    if (agentStallTimers.has(agentCard)) armAgentStall(agentCard);
  }
});

api.onTerminalCwd(({ tabId, cwd }) => {
  void applyCwdToFiles(tabId, cwd);
});

window.addEventListener("resize", () => {
  if (!state.activeTabId) return;
  const tab = state.tabs.get(state.activeTabId);
  if (!tab) return;
  scheduleTerminalFit(tab);
});

void (async () => {
  try {
    setSplashProgress(SPLASH_AT.start, t("splash.starting"));
    setSplashProgress(SPLASH_AT.fonts, t("splash.fonts"));
    await ensureTermFont();

    setSplashProgress(SPLASH_AT.settings, t("splash.settings"));
    const settings = await api.getSettings();
    state.locale = normalizeLocale(settings.locale);
    state.localShell =
      settings.localShell === "cmd" || settings.localShell === "gitbash"
        ? settings.localShell
        : "powershell";
    state.boardSize = normalizeBoardSizeId(settings.boardSize);
    state.christmasTheme = settings.christmasTheme === true;
    state.christmasSnowAmount = clampUnitUi(
      settings.christmasSnowAmount,
      0.55
    );
    state.christmasSnowSpeed = clampUnitUi(settings.christmasSnowSpeed, 0.5);
    state.christmasSnowSmooth = settings.christmasSnowSmooth === true;
    state.autumnTheme = settings.autumnTheme === true;
    state.autumnLeafAmount = clampUnitUi(settings.autumnLeafAmount, 0.55);
    state.autumnLeafSpeed = clampUnitUi(settings.autumnLeafSpeed, 0.5);
    state.sakuraTheme = settings.sakuraTheme === true;
    state.sakuraPetalAmount = clampUnitUi(settings.sakuraPetalAmount, 0.55);
    state.sakuraPetalSpeed = clampUnitUi(settings.sakuraPetalSpeed, 0.5);
    state.rainTheme = settings.rainTheme === true;
    state.rainAmount = clampUnitUi(settings.rainAmount, 0.55);
    state.rainSpeed = clampUnitUi(settings.rainSpeed, 0.5);
    state.firefliesTheme = settings.firefliesTheme === true;
    state.firefliesAmount = clampUnitUi(settings.firefliesAmount, 0.55);
    state.firefliesSpeed = clampUnitUi(settings.firefliesSpeed, 0.5);
    state.journalBackupEnabled = settings.journalBackupEnabled === true;
    state.journalBackupPath =
      typeof settings.journalBackupPath === "string" &&
      settings.journalBackupPath.trim()
        ? settings.journalBackupPath.trim()
        : null;
    state.journalBackupLastAt =
      typeof settings.journalBackupLastAt === "string" &&
      settings.journalBackupLastAt.trim()
        ? settings.journalBackupLastAt.trim()
        : null;
    const flags = [
      "christmasTheme",
      "autumnTheme",
      "sakuraTheme",
      "rainTheme",
      "firefliesTheme",
    ] as const;
    const active = flags.filter((k) => state[k]);
    if (active.length > 1) {
      for (const k of flags) state[k] = k === active[0];
    }
    setLocale(state.locale);
    try {
      const ver = await api.getAppVersion();
      state.appVersion = ver.version;
      state.appPackaged = ver.packaged;
    } catch {
      /* ignore */
    }
    await syncLocalShellSettingsVisibility();
    applyUiLocale();
    // Locale may have changed splash copy — refresh current line.
    setSplashProgress(SPLASH_AT.sessions, t("splash.sessions"));
    await refreshSessions();

    setSplashProgress(SPLASH_AT.files, t("splash.files"));
    homeDirCache = await api.getHomeDir();
    await syncFilesPanel();

    setSplashProgress(SPLASH_AT.terminal, t("splash.terminal"));
    let savedBoard: BoardPersistedState = { cards: [] };
    try {
      savedBoard = (await api.getBoard()) as BoardPersistedState;
    } catch {
      /* first launch */
    }
    // Wait one frame so the terminal host has its final flex size.
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    board.setBoardSize(state.boardSize);
    await loadClaudeUsageCache();
    // Restore previous terminal cards (fresh shells in saved cwd/SSH layout).
    // Only open a default local tab when the board had none.
    const termTabIdMap = await restoreSavedTerminals(savedBoard);
    if (termTabIdMap.size === 0) {
      await openLocal();
    }
    restoreSavedBoardCards(savedBoard, termTabIdMap);
    await tasksUi?.ready.then(
      () => tasksUi?.tidyBoard(board.getCards().flatMap((c) => (c.kind === "task" ? [{ id: c.id, taskId: c.taskId }] : []))),
      () => undefined // the task list could not be read: leave the board alone
    );
    await restoreSavedClaude(savedBoard);
    // Opened while there was no window, or since this one was loaded anew.
    for (const s of await api.tasks.sessions().catch(() => [])) if (!board.findCard(s.cardId)) await showTaskSession(s);
    scopeCards = new Set(board.getCards().map((c) => c.id));
    boardRestored = true;
    syncBoardScope();
    applySnowOptionsToBoard();
    applyAutumnOptionsToBoard();
    applySakuraOptionsToBoard();
    applyRainOptionsToBoard();
    applyFirefliesOptionsToBoard();
    board.setChristmasTheme(state.christmasTheme);
    board.setAutumnTheme(state.autumnTheme);
    board.setSakuraTheme(state.sakuraTheme);
    board.setRainTheme(state.rainTheme);
    board.setFirefliesTheme(state.firefliesTheme);
    refreshStatusStrip();
    void refreshStripMetrics();
    window.setInterval(() => {
      if (!document.hidden) void refreshStripMetrics();
    }, 2500);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void refreshStripMetrics();
    });

    restoreLastNav();
    setSplashProgress(SPLASH_AT.ready, t("splash.ready"));
    void api.support.state().then((s) => { if (s.guide) supportUi?.openGuide(); });
    // 업데이트 확인은 시작을 막지 않는다. 새 버전이 있으면 위쪽 바로 알리고, 받기는 사용자가 누를 때
    void api.checkForUpdate().then((updateCheck) => {
      if (!updateCheck.ok || !updateCheck.available || !updateCheck.update) return;
      settingsUpdateUi = {
        status: "available",
        latestVersion: updateCheck.update.version,
        error: "",
        update: updateCheck.update,
      };
      renderSettingsUpdateUi();
      updateBar.start(updateCheck.update);
    }).catch(() => { /* 오프라인 등: 다음 주기 확인 때 다시 */ });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    setSplashProgress(splashPercent, detail || t("splash.starting"));
    console.error(err);
  } finally {
    await dismissSplash();
  }
})();
