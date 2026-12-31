import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { RequestStamp } from "../src/shared/request-ledger";
import type { Level, MobileView } from "../src/shared/mobile";
import type { FeedbackView, SupportState } from "./support/service";
import type { AiTool, ExternalId, Feedback, FeedbackInput, FeedbackState, Health, ToolPathResult } from "../src/shared/support";
import type { PipelineRun, PipelineStageKey } from "./pipelines";
import type { ClaudeModelCatalog } from "./claude-models";
import type { MemoryNote } from "../src/shared/memory";
import type { DecisionInputs } from "./tasks/engine";
import type { Connection } from "../src/shared/connections";
import type { Failure, SignIn, TeamChange, TeamView } from "./team/service";
import type { ServerInfo } from "../src/shared/team-sync";
import type { IssueCalls } from "./issues/ipc";
import type { IssuesView } from "../src/shared/issues";
import type { AgentCheck, ResourceView, ServiceInfo, NewTaskInput, TaskAction, TasksChange, TaskEvidence, TaskOpenRequest, TasksState, TaskView } from "./tasks/service";
import type { TaskUsage } from "./tasks/usage";
import type { TaskChanges } from "./tasks/git-tree";
import type { ActivityLog, Live } from "../src/shared/activity";
import type { TaskAgent, TaskSettings } from "../src/shared/task-core";
import type { CodexModel } from "../src/shared/codex-models";
import type { GeminiModelOption } from "../src/shared/gemini-models";
import type {
  AppLocale,
  AppSettings,
  BoardSizeId,
  FlowDef,
  FlowEvent,
  FlowStep,
  LocalShellId,
  SavedSession,
} from "@drift/core";

export type PermissionStatus = { supported: boolean; screen: boolean; accessibility: boolean };

export type DesktopApi = {
  /** Node process.platform from the preload (darwin | win32 | linux | …). */
  platform: NodeJS.Platform;
  getSessions: () => Promise<SavedSession[]>;
  saveSession: (
    input: Omit<SavedSession, "id" | "createdAt" | "updatedAt"> & {
      id?: string;
    }
  ) => Promise<SavedSession>;
  deleteSession: (id: string) => Promise<boolean>;
  importSshConfig: () => Promise<{
    sessions: SavedSession[];
    created: number;
    updated: number;
    found: number;
    missingConfig: boolean;
  }>;

  createLocalTab: () => Promise<{ tabId: string; title: string }>;
  startLocalPty: (
    tabId: string,
    size: { cols: number; rows: number; cwd?: string }
  ) => Promise<{ ok: true } | { error: string }>;
  openLocal: (size?: {
    cols: number;
    rows: number;
    cwd?: string;
  }) => Promise<{ tabId: string; title: string } | { error: string }>;
  openSsh: (
    sessionId: string,
    size?: { cols: number; rows: number }
  ) => Promise<
    | { tabId: string; title: string; kind?: "ssh"; label?: string }
    | { error: string }
  >;
  detectClaude: () => Promise<
    | { ok: true; path: string; source: "path" | "bundled" }
    | { ok: false; error: string }
  >;
  /** Models the installed `claude` CLI offers in `/model`; null if unknown. */
  getClaudeModels: () => Promise<ClaudeModelCatalog | null>;
  /** Models the installed `codex` CLI offers; empty if unknown. */
  getCodexModels: () => Promise<CodexModel[]>;
  /** Models the installed `gemini` CLI offers; empty if unknown. */
  getGeminiModels: () => Promise<GeminiModelOption[]>;
  onClaudeModelsChanged: (cb: (catalog: ClaudeModelCatalog) => void) => () => void;
  openClaude: (input: {
    cwd: string;
    cardId?: string;
    sessionId?: string;
    title?: string;
    cols?: number;
    rows?: number;
    /** Single-line prompt submitted when the new session starts. */
    initialPrompt?: string;
    /** Extra folders Claude may read/write (--add-dir). */
    addDirs?: string[];
    /** Run Codex / Gemini CLI in the card instead of Claude Code. */
    agent?: "codex" | "gemini" | "cursor" | "opencode" | "acp";
    /** Gemini card: model to start with. */
    agentModel?: string;
  }) => Promise<
    | {
        tabId: string;
        cardId: string;
        sessionId: string;
        title: string;
        cwd: string;
      }
    | { error: string }
  >;
  updateClaudeSession: (input: {
    cardId: string;
    title?: string;
    status?: "idle" | "running" | "waiting" | "done" | "error";
  }) => Promise<{ ok: boolean }>;
  listClaudeProjects: (input?: { extraCwds?: string[] }) => Promise<{
    folders: Array<{
      path: string;
      branch?: string;
      worktreeOf?: string;
      changes?: number;
      ahead?: number;
      behind?: number;
      upstream?: boolean;
      detachedAt?: string;
      op?: {
        kind: "rebase" | "merge" | "cherry-pick" | "revert";
        step?: number;
        total?: number;
      };
      trusted?: boolean;
      listedInClaude?: boolean;
    }>;
  }>;
  readGitGraph: (input: {
    repo: string;
    scope: "main" | "all";
    limit?: number;
  }) => Promise<import("./git-graph").GitGraph | { error: string }>;
  readGitPeek: (input: {
    repo: string;
  }) => Promise<
    | (import("./git-graph").GitPeek & { pr: import("./git-prs").BranchPr | null })
    | null
  >;
  readGitPrs: (input: {
    repo: string;
    force?: boolean;
  }) => Promise<Record<string, import("./git-prs").BranchPr> | null>;
  readGitCommit: (input: {
    repo: string;
    hash: string;
  }) => Promise<import("./git-commit").CommitDetail | { error: string }>;
  readGitFileDiff: (input: {
    repo: string;
    hash: string;
    path: string;
    oldPath?: string;
  }) => Promise<{ diff: string; truncated: boolean } | { error: string }>;
  findGitCommitSession: (input: {
    hash: string;
    subject: string;
    at: number;
    paths: string[];
  }) => Promise<import("./git-commit").CommitSession | null>;
  readGitChanges: (input: {
    repo: string;
  }) => Promise<import("./git-changes").GitChanges>;
  stageGitPaths: (input: {
    repo: string;
    paths: string[];
    unstage?: boolean;
  }) => Promise<{ ok: true } | { error: string }>;
  discardGitPaths: (input: {
    repo: string;
    paths: string[];
  }) => Promise<{ ok: true } | { error: string }>;
  commitGitStaged: (input: {
    repo: string;
    message: string;
  }) => Promise<{ ok: true; hash: string } | { error: string }>;
  readGitChangeDiff: (input: {
    repo: string;
    path: string;
    side: "staged" | "unstaged";
    untracked?: boolean;
  }) => Promise<{ diff: string; truncated: boolean } | { error: string }>;
  suggestGitMessage: (input: {
    repo: string;
  }) => Promise<{ message: string } | { error: string }>;
  resolveGitConflictFile: (input: {
    repo: string;
    path: string;
    side: "current" | "incoming";
  }) => Promise<{ ok: true } | { error: string }>;
  abortGitMerge: (input: { repo: string }) => Promise<{ ok: true } | { error: string }>;
  resolveGitConflictAI: (input: {
    repo: string;
    path: string;
    currentLabel: string;
    incomingLabel: string;
    current: string;
    incoming: string;
    before: string;
    after: string;
  }) => Promise<{ text: string } | { error: string }>;
  listClaudeTranscripts: () => Promise<{
    sessions: Array<{
      agent: "claude" | "codex" | "gemini" | "cursor";
      id: string;
      cwd: string;
      title: string;
      at: number;
      onBoard: boolean;
    }>;
  }>;
  deleteClaudeTranscript: (
    sessionId: string,
    agent?: "claude" | "codex" | "gemini" | "cursor"
  ) => Promise<{ ok: true; path: string } | { error: string }>;
  forgetClaudeProject: (
    folderPath: string
  ) => Promise<{ ok: true; removed: string[] } | { error: string }>;
  listPipelines: () => Promise<PipelineRun[]>;
  createPipeline: (input: {
    sourcePath: string;
    cwd: string | null;
  }) => Promise<{ run: PipelineRun } | { error: string }>;
  savePipeline: (run: PipelineRun) => Promise<PipelineRun>;
  deletePipeline: (id: string) => Promise<{ ok: true }>;
  pipelineOutputInfo: (input: {
    id: string;
    key: PipelineStageKey;
  }) => Promise<{ exists: boolean; mtimeMs?: number; size?: number }>;
  exportPipelinePlan: (input: {
    id: string;
    destDir: string;
  }) => Promise<{ ok: true; path: string; masked: number } | { error: string }>;
  pickPipelineSpec: () => Promise<string | null>;
  getClaudeMcpConfig: (cwd: string | null) => Promise<{
    servers: Array<{
      name: string;
      scope: "local" | "project" | "user" | "drift";
      type: string;
      target: string;
      envKeys: string[];
      disabled?: boolean;
    }>;
  }>;
  checkClaudeMcpHealth: (cwd: string | null) => Promise<
    | {
        ok: true;
        servers: Array<{
          name: string;
          target: string;
          state: "connected" | "auth" | "failed" | "unknown";
          detail?: string;
        }>;
      }
    | { ok: false; error: string }
  >;
  resolveGitRoot: (cwd: string) => Promise<{ root: string | null }>;
  listGitBranches: (
    repo: string
  ) => Promise<{ branches: string[]; current: string | null }>;
  previewWorktree: (input: {
    repo: string;
    branch: string;
  }) => Promise<{ path: string } | { error: string }>;
  addWorktree: (input: {
    repo: string;
    branch: string;
    baseRef?: string;
  }) => Promise<{ path: string } | { error: string }>;
  removeWorktree: (
    worktreePath: string
  ) => Promise<{ ok: true } | { error: string }>;
  /** Flows Drift suggests under a Claude card once its turn ends (empty = hide). */
  onClaudeNextSteps: (
    cb: (payload: {
      cardId: string;
      picks: Array<{
        flowId: string;
        name: string;
        stage: "test" | "deploy" | "verify";
        reason:
          | { kind: "edited"; count: number }
          | { kind: "deploy"; days?: number }
          | { kind: "verify" };
        lastOk?: boolean;
        main: boolean;
      }>;
    }) => void
  ) => () => void;
  claudeNextFeedback: (input: {
    cardId: string;
    flowId: string;
    stage: "test" | "deploy" | "verify";
    action: "accept" | "dismiss";
  }) => Promise<void>;
  /** Codex plan usage from its newest session log (null = none yet). */
  getCodexUsage: () => Promise<import("./codex-usage").CodexUsage | null>;
  /** Is the Codex / Gemini CLI installed? (install = the command to suggest) */
  detectAgent: (
    agent: "codex" | "gemini" | "cursor"
  ) => Promise<{ ok: true; path: string } | { ok: false; error: string; install: string }>;
  onClaudeHook: (
    cb: (payload: {
      cardId: string;
      event: string;
      status: "idle" | "running" | "waiting" | "done" | "error";
      raw?: unknown;
      editedFile?: string;
      agent?: "codex" | "gemini" | "cursor" | "opencode" | "acp";
      /** Codex / Gemini session id to save on the card for resume. */
      agentSessionId?: string;
    }) => void
  ) => () => void;
  getClaudeUsageCache: () => Promise<{
    fiveHour?: { usedPercent: number; resetsAt?: number };
    sevenDay?: { usedPercent: number; resetsAt?: number };
    updatedAt: number;
  } | null>;
  /** OS notification clicked → focus that Claude card. */
  onClaudeFocusCard: (cb: (cardId: string) => void) => () => void;
  /** Claude used a board card (PDF/web tool): animate the link. */
  onBoardAiActivity: (
    cb: (payload: { fromCardId: string; tool: string; hint?: string }) => void
  ) => () => void;
  /** One Claude session sent a message to another: animate the handoff. */
  onBoardHandoff: (
    cb: (payload: { fromCardId: string; toCardId: string }) => void
  ) => () => void;
  onClaudeUsage: (
    cb: (payload: {
      cardId: string;
      fiveHour?: { usedPercent: number; resetsAt?: number };
      sevenDay?: { usedPercent: number; resetsAt?: number };
      contextPercent?: number | null;
      costUsd?: number;
      contextTokens?: number;
      contextSize?: number;
      linesAdded?: number;
      linesRemoved?: number;
      durationMs?: number;
      apiDurationMs?: number;
      modelId?: string;
      modelLabel?: string;
      effortLevel?: string;
      updatedAt: number;
    }) => void
  ) => () => void;
  closeTab: (tabId: string) => Promise<void>;
  /** Local PTY only: true when the shell has a child process running. */
  isTabBusy: (tabId: string) => Promise<boolean>;
  readyTerminal: (tabId: string) => Promise<void>;
  /** Fire-and-forget PTY write — avoids per-keystroke invoke round-trips. */
  writeTerminal: (tabId: string, data: string) => void;
  resizeTerminal: (
    tabId: string,
    cols: number,
    rows: number
  ) => Promise<void>;
  onTerminalData: (
    cb: (payload: { tabId: string; data: string }) => void
  ) => () => void;
  getTabCwd: (tabId: string) => Promise<{ cwd: string | null }>;
  onTerminalCwd: (
    cb: (payload: { tabId: string; cwd: string }) => void
  ) => () => void;

  getSettings: () => Promise<AppSettings>;
  setLocale: (locale: AppLocale) => Promise<AppSettings>;
  setLocalShell: (shell: LocalShellId) => Promise<AppSettings>;
  setBoardSize: (size: BoardSizeId) => Promise<AppSettings>;
  setChristmasTheme: (enabled: boolean) => Promise<AppSettings>;
  setChristmasSnow: (patch: {
    amount?: number;
    speed?: number;
    smooth?: boolean;
  }) => Promise<AppSettings>;
  setAutumnTheme: (enabled: boolean) => Promise<AppSettings>;
  setAutumnLeaves: (patch: {
    amount?: number;
    speed?: number;
  }) => Promise<AppSettings>;
  setSakuraTheme: (enabled: boolean) => Promise<AppSettings>;
  setSakuraPetals: (patch: {
    amount?: number;
    speed?: number;
  }) => Promise<AppSettings>;
  setRainTheme: (enabled: boolean) => Promise<AppSettings>;
  setRain: (patch: {
    amount?: number;
    speed?: number;
  }) => Promise<AppSettings>;
  setFirefliesTheme: (enabled: boolean) => Promise<AppSettings>;
  setFireflies: (patch: {
    amount?: number;
    speed?: number;
  }) => Promise<AppSettings>;
  listLocalShells: () => Promise<{
    platform: string;
    current: LocalShellId;
    shells: Array<{
      id: LocalShellId;
      available: boolean;
      path: string | null;
    }>;
  }>;
  getBoard: () => Promise<unknown>;
  saveBoard: (state: unknown) => Promise<{ ok: true }>;
  listAutomations: () => Promise<import("./automations").AutomationsState>;
  upsertAutomation: (
    input: import("./automations").AutomationInput
  ) => Promise<import("./automations").AutomationsState>;
  setAutomationEnabled: (
    id: string,
    enabled: boolean
  ) => Promise<import("./automations").AutomationsState>;
  removeAutomation: (id: string) => Promise<import("./automations").AutomationsState>;
  runAutomation: (id: string) => Promise<{ ok: boolean; error?: string }>;
  dismissAutomationMissed: (
    id: string
  ) => Promise<import("./automations").AutomationsState>;
  automationsRendererReady: () => Promise<{ ok: true }>;
  onAutomationsChanged: (
    cb: (state: import("./automations").AutomationsState) => void
  ) => () => void;
  onAutomationOpenCard: (
    cb: (req: import("./automations").AutomationCardRequest) => void
  ) => () => void;
  onAutomationFocus: (cb: (automationId: string) => void) => () => void;
  listFlows: () => Promise<FlowDef[]>;
  getFlow: (id: string) => Promise<FlowDef | null>;
  upsertFlow: (input: {
    id?: string;
    name: string;
    steps: FlowStep[];
    folder?: string | null;
    tags?: string[] | null;
  }) => Promise<FlowDef>;
  deleteFlow: (id: string) => Promise<{ ok: boolean }>;
  listFlowTags: () => Promise<import("@drift/core").FlowTag[]>;
  saveFlowTag: (input: {
    id?: string;
    name: string;
    color?: string;
  }) => Promise<import("@drift/core").FlowTag | { error: "name_required" | "name_taken" | "not_found" }>;
  deleteFlowTag: (id: string) => Promise<{ ok: boolean }>;
  setFlowTags: (input: { flowId: string; tags: string[] }) => Promise<FlowDef | null>;
  exportFlowText: (
    ref: string | { name: string; steps: FlowStep[] }
  ) => Promise<string | null>;
  importFlowText: (
    text: string
  ) => Promise<
    { flow: FlowDef; missingSessions: number } | { error: "not-a-flow" }
  >;
  readClipboardText: () => Promise<string>;
  runFlow: (input: {
    flowId: string;
    cardId?: string;
  }) => Promise<{ runId: string } | { error: string }>;
  approveFlowStep: (input: {
    runId: string;
    stepId: string;
  }) => Promise<{ ok: true } | { error: string }>;
  abortFlow: (runId?: string) => Promise<{ stopped: string[] }>;
  writeFlowStdin: (input: {
    runId: string;
    data: string;
  }) => Promise<{ ok: true } | { error: string }>;
  onFlowEvent: (cb: (event: FlowEvent) => void) => () => void;
  /** Claude asked (MCP flow_run) to place a Flow card on the board and run it there. */
  onFlowMcpOpen: (
    cb: (req: { reqId: string; flowId: string }) => void
  ) => () => void;
  flowMcpOpened: (
    reqId: string,
    result: { cardId: string } | { error: string }
  ) => void;
  /** Claude asked (MCP session_create) to open a new Claude card beside it. */
  onClaudeMcpCreate: (
    cb: (req: { reqId: string; sourceCardId: string; cwd: string; title: string; prompt: string }) => void
  ) => () => void;
  claudeMcpCreated: (
    reqId: string,
    result: { cardId: string } | { error: string }
  ) => void;

  openExternal: (url: string) => Promise<{ ok: boolean }>;
  openPath: (
    targetPath: string
  ) => Promise<{ ok: true } | { ok: false; error?: string }>;
  /** Code editors installed on this machine (icon = data URL). */
  listEditors: () => Promise<Array<{ id: string; name: string; icon?: string }>>;
  /** Open a local folder in an installed editor. */
  openInEditor: (
    editorId: string,
    targetPath: string
  ) => Promise<{ ok: true } | { ok: false; error?: string }>;
  /** Whether the window can be seen: false while it is hidden or minimised. */
  onSeen: (cb: (seen: boolean) => void) => void;
  onShortcut: (
    cb: (payload: { action: string; index?: number }) => void
  ) => () => void;
  getPathForFile: (file: File) => string;
  getHomeDir: () => Promise<string>;
  pickDirectory: (opts?: {
    title?: string;
    defaultPath?: string;
  }) => Promise<string | null>;
  listSshIdentities: () => Promise<
    Array<{ path: string; label: string; hasPublicKey: boolean }>
  >;
  defaultSshIdentity: () => Promise<string | null>;
  pickSshIdentity: () => Promise<string | null>;
  readSshPublicKey: (
    identityPath: string
  ) => Promise<
    { ok: true; content: string; path: string } | { ok: false; reason: string }
  >;
  copySshPublicKey: (
    identityPath: string
  ) => Promise<
    | { ok: true; path: string }
    | { ok: false; reason: string }
  >;
  writeClipboardText: (text: string) => Promise<{ ok: boolean }>;
  generateSshIdentity: (nameHint?: string) => Promise<
    | { ok: true; path: string; publicKeyPath: string }
    | { ok: false; reason: string; detail?: string }
  >;
  getSshPasswordStatus: (
    sessionId: string
  ) => Promise<{ hasPassword: boolean }>;
  setSshPassword: (
    sessionId: string,
    password: string
  ) => Promise<{ ok: true } | { ok: false; reason: string }>;
  clearSshPassword: (sessionId: string) => Promise<{ ok: true }>;
  installSshPublicKey: (input: {
    sessionId?: string;
    identityPath: string;
    password?: string;
    session?: {
      name?: string;
      host: string;
      user: string;
      port?: number;
      proxyJump?: string;
    };
  }) => Promise<
    { ok: true } | { ok: false; reason: string; detail?: string }
  >;
  getLocalMetrics: () => Promise<{
    source: "local" | "ssh";
    cpuPct: number;
    load1: number;
    memUsedBytes: number;
    memFreeBytes: number;
    memTotalBytes: number;
    cores: number;
    diskUsedPct: number;
    diskUsedBytes: number;
    diskTotalBytes: number;
    diskMount: string;
    gpuPct: number | null;
    gpuMemPct: number | null;
    gpuName: string | null;
    hostLabel?: string;
    error?: string;
  }>;
  getTabMetrics: (tabId?: string) => Promise<{
    source: "local" | "ssh";
    cpuPct: number;
    load1: number;
    memUsedBytes: number;
    memFreeBytes: number;
    memTotalBytes: number;
    cores: number;
    diskUsedPct: number;
    diskUsedBytes: number;
    diskTotalBytes: number;
    diskMount: string;
    gpuPct: number | null;
    gpuMemPct: number | null;
    gpuName: string | null;
    hostLabel?: string;
    error?: string;
  }>;
  getIndentConfig: (filePath: string) => Promise<import("./editor-config").IndentConfig>;
  searchFiles: (input: {
    id: number;
    root: string;
    query: string;
    mode: "content" | "name";
    caseSensitive?: boolean;
    regex?: boolean;
    wholeWord?: boolean;
  }) => Promise<import("./file-search").SearchResult>;
  listDir: (dirPath?: string) => Promise<{
    path: string;
    home?: string;
    entries: Array<{
      name: string;
      path: string;
      kind: "dir" | "file";
      size?: number;
    }>;
    error?: string;
  }>;
  listTabDir: (
    tabId: string,
    dirPath?: string
  ) => Promise<{
    path: string;
    home?: string;
    entries: Array<{
      name: string;
      path: string;
      kind: "dir" | "file";
      size?: number;
    }>;
    error?: string;
  }>;
  readFile: (
    filePath: string
  ) => Promise<
    | { path: string; kind: "text"; content: string }
    | { path: string; kind: "image"; mime: string; dataUrl: string }
    | { error: string }
  >;
  /** OCR one rendered PDF page (macOS Vision); cached per file + page. */
  ocrPdfPage: (input: {
    path: string;
    page: number;
    png: string;
  }) => Promise<
    | { lines: Array<{ t: string; x: number; y: number; w: number; h: number }> }
    | { unsupported: true }
    | { error: string }
  >;
  /** Save a PDF area crop (PNG data URL) to a file; returns its path. */
  savePdfArea: (png: string) => Promise<{ path: string } | { error: string }>;
  /** Raw bytes of a local PDF (board PDF cards). */
  readPdf: (
    filePath: string
  ) => Promise<{ path: string; data: Uint8Array } | { error: string }>;
  writeFile: (
    filePath: string,
    content: string
  ) => Promise<{ ok: true; path: string } | { error: string }>;
  readTabFile: (
    tabId: string,
    filePath: string
  ) => Promise<
    | { path: string; kind: "text"; content: string }
    | { path: string; kind: "image"; mime: string; dataUrl: string }
    | { error: string }
  >;
  writeTabFile: (
    tabId: string,
    filePath: string,
    content: string
  ) => Promise<{ ok: true; path: string } | { error: string }>;
  copyFilesInto: (
    destDir: string,
    sources: string[],
    transferId?: string
  ) => Promise<{ ok?: true; copied?: string[]; error?: string }>;
  uploadFilesToTab: (
    tabId: string,
    destDir: string,
    sources: string[],
    transferId?: string
  ) => Promise<{ ok?: true; error?: string }>;
  downloadFilesFromTab: (
    tabId: string,
    destDir: string,
    sources: string[],
    transferId?: string
  ) => Promise<{ ok?: true; error?: string }>;
  renamePath: (
    fromPath: string,
    toPath: string
  ) => Promise<{ ok?: true; error?: string }>;
  deletePath: (targetPath: string) => Promise<{ ok?: true; error?: string }>;
  renameTabPath: (
    tabId: string,
    fromPath: string,
    toPath: string
  ) => Promise<{ ok?: true; error?: string }>;
  deleteTabPath: (
    tabId: string,
    targetPath: string
  ) => Promise<{ ok?: true; error?: string }>;
  onTransferProgress: (
    cb: (payload: {
      transferId: string;
      percent: number;
      transferred: number;
      total: number;
      currentName?: string;
    }) => void
  ) => () => void;

  /** Page zoom changed inside a board web card (keyboard in the guest page). */
  onWebZoom: (
    cb: (payload: { webContentsId: number; factor: number }) => void
  ) => () => void;

  /** A link inside a web card asked to open as a new tab. */
  onWebOpenTab: (
    cb: (payload: { webContentsId: number; url: string }) => void
  ) => () => void;

  /** Claude web control: requests from main (list/open/cursor/active/confirm). */
  onWebAiRequest: (
    cb: (req: { reqId: string; type: string; payload: any }) => void
  ) => () => void;
  webAiReply: (reqId: string, result: unknown) => void;
  /** Bounce the Dock icon (macOS) / flash the taskbar when the app is in the background. */
  requestAttention: () => void;

  getAppVersion: () => Promise<{ version: string; packaged: boolean }>;
  checkForUpdate: () => Promise<
    | {
        ok: true;
        versionInfo: string | null;
        available: boolean;
        update: {
          version: string;
          currentVersion: string;
          releaseName?: string | null;
          releaseNotes?: string | null;
        } | null;
      }
    | { ok: false; reason: "dev" | "error" | "manual" | "off"; message?: string }
  >;
  downloadUpdate: () => Promise<
    | { ok: true }
    | { ok: false; reason: "dev" | "error" | "manual" | "off"; message?: string }
  >;
  /** `anyway`: although AI tasks are at work ("busy", their number in `message`). */
  installUpdate: (anyway?: boolean) => Promise<
    | { ok: true; version: string | null }
    | { ok: false; reason: "busy" | "dev" | "error" | "manual" | "off"; message?: string }
  >;
  dismissUpdate: (version: string) => Promise<{ ok: true }>;
  onUpdateAvailable: (
    cb: (payload: {
      version: string;
      currentVersion: string;
      releaseName?: string | null;
      releaseNotes?: string | null;
    }) => void
  ) => () => void;
  onUpdateProgress: (
    cb: (payload: {
      percent: number;
      bytesPerSecond: number;
      transferred: number;
      total: number;
    }) => void
  ) => () => void;
  onUpdateDownloaded: (
    cb: (payload: { version: string; currentVersion: string }) => void
  ) => () => void;
  onUpdateError: (cb: (payload: { message: string }) => void) => () => void;

  listMeetings: () => Promise<
    Array<{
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
    }>
  >;
  createMeeting: (title?: string) => Promise<{
    meta: {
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
    transcript: string;
    notes: string;
    summary: string;
    audioPath: string | null;
  }>;
  getMeeting: (id: string) => Promise<{
    meta: {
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
    transcript: string;
    notes: string;
    summary: string;
    audioPath: string | null;
  } | null>;
  saveMeeting: (input: {
    id: string;
    title?: string;
    durationMs?: number;
    status?: "idle" | "recording" | "paused" | "done";
    transcript?: string;
    notes?: string;
    summary?: string;
  }) => Promise<{
    meta: {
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
    transcript: string;
    notes: string;
    summary: string;
    audioPath: string | null;
  } | null>;
  saveMeetingAudio: (
    id: string,
    data: ArrayBuffer | Uint8Array
  ) => Promise<{
    meta: {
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
    transcript: string;
    notes: string;
    summary: string;
    audioPath: string | null;
  } | null>;
  deleteMeeting: (id: string) => Promise<{ ok: true }>;
  exportMeeting: (
    id: string
  ) => Promise<
    | { ok: true; path: string }
    | { ok: false; canceled?: boolean; error?: string }
  >;
  summarizeMeeting: (
    id: string
  ) => Promise<
    | {
        ok: true;
        summary: string;
        meeting: {
          meta: {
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
          transcript: string;
          notes: string;
          summary: string;
          audioPath: string | null;
        } | null;
        runId: string;
      }
    | { error: string; runId?: string }
  >;
  onJournalChanged: (cb: () => void) => () => void;
  searchJournalNotes: (query: string) => Promise<Array<{ id: string; snippet: string }>>;
  listJournalNotes: () => Promise<
    Array<{
      id: string;
      title: string;
      date: string;
      kind: "memo" | "summary";
      range?: "day" | "week" | "selected";
      folderId?: string | null;
      createdAt: string;
      updatedAt: string;
    }>
  >;
  createJournalNote: (input?: {
    title?: string;
    date?: string;
    kind?: "memo" | "summary";
    range?: "day" | "week" | "selected";
    folderId?: string | null;
    body?: string;
  }) => Promise<{
    meta: {
      id: string;
      title: string;
      date: string;
      kind: "memo" | "summary";
      range?: "day" | "week" | "selected";
      folderId?: string | null;
      createdAt: string;
      updatedAt: string;
    };
    body: string;
  }>;
  getJournalNote: (id: string) => Promise<{
    meta: {
      id: string;
      title: string;
      date: string;
      kind: "memo" | "summary";
      range?: "day" | "week" | "selected";
      folderId?: string | null;
      createdAt: string;
      updatedAt: string;
    };
    body: string;
  } | null>;
  saveJournalNote: (input: {
    id: string;
    title?: string;
    date?: string;
    body?: string;
    folderId?: string | null;
  }) => Promise<{
    meta: {
      id: string;
      title: string;
      date: string;
      kind: "memo" | "summary";
      range?: "day" | "week" | "selected";
      folderId?: string | null;
      createdAt: string;
      updatedAt: string;
    };
    body: string;
  } | null>;
  deleteJournalNote: (id: string) => Promise<{ ok: true }>;
  listJournalFolders: () => Promise<
    Array<{ id: string; name: string; createdAt: string; updatedAt: string }>
  >;
  createJournalFolder: (
    name: string
  ) => Promise<{ id: string; name: string; createdAt: string; updatedAt: string }>;
  renameJournalFolder: (input: {
    id: string;
    name: string;
  }) => Promise<{
    id: string;
    name: string;
    createdAt: string;
    updatedAt: string;
  } | null>;
  deleteJournalFolder: (id: string) => Promise<{ ok: true }>;
  saveJournalAsset: (input: {
    noteId: string;
    mime: string;
    dataBase64: string;
    name?: string;
  }) => Promise<{ ok: true; relativePath: string } | { error: string }>;
  listJournalBackupCandidates: () => Promise<
    Array<{ id: string; label: string; root: string; path: string }>
  >;
  listJournalBackups: () => Promise<
    Array<{
      id: string;
      path: string;
      exportedAt: string;
      appVersion?: string;
    }>
  >;
  setJournalBackup: (input: {
    enabled?: boolean;
    path?: string | null;
  }) => Promise<AppSettings>;
  runJournalBackup: () => Promise<
    | { ok: true; path: string; exportedAt: string }
    | { error: string }
  >;
  restoreJournalBackup: (input: {
    path: string;
  }) => Promise<{ ok: true } | { error: string }>;
  deleteJournalBackup: (input: {
    path: string;
  }) => Promise<{ ok: true } | { error: string }>;
  summarizeJournal: (
    input:
      | { mode: "note"; id: string }
      | { mode: "selected"; ids: string[] }
      | { mode: "day"; date?: string }
      | { mode: "week"; date?: string }
  ) => Promise<
    | {
        ok: true;
        note: {
          meta: {
            id: string;
            title: string;
            date: string;
            kind: "memo" | "summary";
            range?: "day" | "week" | "selected";
            folderId?: string | null;
            createdAt: string;
            updatedAt: string;
          };
          body: string;
        };
        runId?: string;
      }
    | { error: string; runId?: string }
  >;
  potomon: PotomonBridge;
  inbox: InboxBridge;
  handoff: HandoffBridge;
  subagent: SubagentBridge;
  verify: VerifyBridge;
  tasks: TasksBridge;
  hosts: HostsBridge;
  team: TeamBridge;
  issues: IssuesBridge;
  support: SupportBridge;
  mobile: MobileBridge;
  permissions: {
    status: () => Promise<PermissionStatus>;
    request: (kind: "screen" | "accessibility") => Promise<PermissionStatus>;
  };
};

/** Personal AI workspace (electron/tasks/service.ts). */
export type TasksBridge = {
  aiAccount: (input: import("../src/shared/ai-accounts").AccountRequest) => Promise<import("../src/shared/ai-accounts").AccountReply>;
  onLoginProgress: (cb: (p: import("../src/shared/ai-accounts").LoginProgress) => void) => () => void;
  state: () => Promise<TasksState>;
  create: (input: NewTaskInput) => Promise<{ ok: true; id: string } | { error: string; by?: string; renew?: true }>;
  /** `asked`: which request this is, and what the user saw when they pressed it (src/shared/task-standing.ts). */
  act: (action: TaskAction, id: string, asked?: { requestId?: string; stamp?: RequestStamp; seen?: string }) => Promise<{ ok: true } | { error: string }>;
  instruct: (id: string, text: string, files?: string[], requestId?: string, options?: import("../src/shared/task-core").InstructionOptions, stamp?: RequestStamp) => Promise<{ ok: true } | { error: string; renew?: true }>;
  /** Answer a decision card. Fails with "gone" when it was already settled. */
  /** Has the browser write its storage to disk now. By itself it takes its time, and a crash meanwhile loses it. */
  flushStorage: () => void;
  decide: (id: string, input: DecisionInputs) => Promise<{ ok: true; id?: string; /** Done, but not on disk yet. */ unsaved?: true } | { error: string }>;
  pickFiles: () => Promise<Array<{ name: string; path: string; size: number }>>;
  /** Open a deliverable with the computer's own program, or save a copy elsewhere. */
  openOutput: (id: string, file: string) => Promise<boolean>;
  saveOutput: (id: string, file: string) => Promise<boolean>;
  versionText: (id: string, n: number, name: string) => Promise<string | null>;
  memory: (dir: string) => Promise<MemoryNote[]>;
  editMemory: (dir: string, id: string | null, change: { text?: string; kind?: string; pinned?: boolean }) => Promise<MemoryNote[]>;
  /** Give the task to another profile; it goes on from where it stands. */
  handoff: (id: string, profileId: string, asked?: { requestId?: string; stamp?: RequestStamp }) => Promise<{ ok: true } | { error: string }>;
  /** The web page a task works on; "" takes it away. */
  setPreview: (id: string, url: string) => Promise<{ ok: true } | { error: string }>;
  /** Ports of servers started in the task's folder. */
  devServers: (id: string) => Promise<number[]>;
  /** Output of the task's preparation and server. */
  serverLog: (id: string) => Promise<string>;
  /** Load of this computer and what each task uses; measured when asked. */
  resources: () => Promise<ResourceView>;
  /** Starts an agent once to see whether it answers. No AI is asked. */
  checkAgent: (profileId: string) => Promise<AgentCheck>;
  takeProposal: (id: string, proposalId: string) => Promise<{ ok: true; id: string } | { error: string }>;
  /** `base`: the settings that were read before the change; only what differs from them is written. */
  /** Counts a task to another project; where it works stays. */
  setProject: (id: string, project: string) => Promise<{ ok: true } | { error: string }>;
  /** Its name, how it is done (src/shared/task-mode.ts), or taking back what was allowed for all of it. */
  edit: (id: string, change: { title?: string; mode?: string; grants?: false; git?: string }) => Promise<{ ok: true } | { error: string }>;
  /** Forgets a finished task and its parts; the project's files stay. */
  remove: (id: string) => Promise<{ ok: true; cards: string[] } | { error: string }>;
  saveSettings: (settings: TaskSettings, base?: TaskSettings) => Promise<TaskSettings>;
  /** `key` goes one way: it is stored encrypted and never comes back. */
  listProviderModels: (connection: Connection, key?: string) => Promise<{ models: string[]; error?: string }>;
  saveConnection: (connection: Connection, key?: string) => Promise<{ settings: TaskSettings; services: Record<string, ServiceInfo> } | { error: string }>;
  removeConnection: (id: string) => Promise<{ settings: TaskSettings; services: Record<string, ServiceInfo> }>;
  /** Files that differ since the task began, and the diff of one of them. */
  changes: (id: string) => Promise<TaskChanges | { error: string }>;
  changeDiff: (id: string, file: string) => Promise<{ diff: string; truncated: boolean } | { error: string }>;
  /** Steps and checklist of a task's sessions, from what their CLIs recorded. */
  activity: (id: string) => Promise<ActivityLog>;
  onLive: (cb: (p: { id: string; live: Live | null }) => void) => () => void;
  usage: () => Promise<TaskUsage>;
  evidence: (id: string, file: string) => Promise<TaskEvidence>;
  reveal: (id: string, file: string) => Promise<boolean>;
  sharePreview: (id: string) => Promise<string>;
  share: (input: { id: string; channel: string; name: string; text: string; files?: string[] }) => Promise<{ ok: true } | { error: string }>;
  onChanged: (cb: (p: TasksChange) => void) => () => void;
/** What is open already, for a window that comes later. */
  sessions: () => Promise<TaskOpenRequest[]>;
  onOpen: (cb: (req: TaskOpenRequest) => void) => () => void;
  onFocus: (cb: (taskId: string) => void) => () => void;
};

/** Other computers that do the work (electron/hosts/service.ts). */
type HostsApi = import("./hosts/service").HostsService;
export type HostsBridge = {
  view: () => Promise<import("./hosts/service").HostView[]>;
  onChanged: (cb: (v: import("./hosts/service").HostView[]) => void) => () => void;
  /** What a host says by itself. `host:fresh`: it is there again, and what is known of it is out of date. */
  onEvent: (cb: (e: { id: string; channel: string; payload: unknown }) => void) => () => void;
  onInstalling: (cb: (p: { id: string; share: number }) => void) => () => void;
  /** Its tasks, asked for like those of this computer. */
  tasks: (id: string) => TasksBridge;
  /** Fails with the code of what went wrong. */
  call: (id: string, channel: string, ...args: unknown[]) => Promise<any>;
  distros: () => Promise<string[]>;
  fingerprint: (sessionId: string) => ReturnType<HostsApi["fingerprint"]>;
  add: (o: { kind: "ssh" | "wsl"; sessionId?: string; distro?: string; fingerprint?: string }) => ReturnType<HostsApi["add"]>;
  trust: (id: string, sha256: string) => ReturnType<HostsApi["trustAgain"]>;
  probe: (id: string) => ReturnType<HostsApi["probe"]>;
  /** `pick`: with a package the user chooses. */
  install: (id: string, pick?: boolean) => ReturnType<HostsApi["install"]>;
  back: (id: string) => Promise<{ ok: true } | { error: string; detail?: string }>;
  removeProgram: (id: string) => Promise<boolean>;
  rename: (id: string, name: string) => Promise<void>;
  forget: (id: string) => Promise<void>;
  connect: (id: string) => Promise<void>;
  disconnect: (id: string) => Promise<void>;
  planSend: (local: string) => ReturnType<HostsApi["planSend"]>;
  sendProject: (id: string, o: { local: string; changes: boolean; hostId?: string }) => ReturnType<HostsApi["sendProject"]>;
  /** `into`: the folder here, when it is not known where the project came from. */
  receive: (id: string, taskId: string, into?: string, expected?: Parameters<HostsApi["receive"]>[3]) => ReturnType<HostsApi["receive"]>;
  /** null: none of them. */
  takeFiles: (key: string, only: string[] | null) => Promise<ReturnType<HostsApi["takeFiles"]>>;
  /** Files of this computer for a task over there. */
  bring: (id: string, files: string[]) => Promise<{ files: Array<{ name: string; path: string }> } | { error: string }>;
  /** Shows a web page a task over there serves, in a window of its own. */
  openWeb: (id: string, url: string) => Promise<{ ok: true } | { error: string; detail?: string }>;
};

/** Guide, state of this computer, outside connections, feedback (electron/support/service.ts). */
export type SupportBridge = {
  state: () => Promise<SupportState>;
  guideDone: () => Promise<void>;
  /** Copies the original Drift's data and starts the app again. */
  importOriginal: () => Promise<{ ok: true } | { error: string }>;
  setExternal: (id: ExternalId, on: boolean) => Promise<SupportState>;
  /** `again`: also look at the PATH anew. */
  tools: (again?: boolean) => Promise<AiTool[]>;
  /** Asks one tool about its sign-in. */
  signedIn: (agent: TaskAgent) => Promise<boolean>;
  /** The system asks the user for its key store ("waiting"), or did not open it ("refused"). */
  onKeyStore: (cb: (state: "" | "waiting" | "refused") => void) => void;
  /** Opens the file dialog for the program of an AI tool, or goes back to finding it. */
  setTool: (agent: TaskAgent, clear?: boolean) => Promise<ToolPathResult>;
  health: () => Promise<Health>;
  /** The text a report would carry, for the user to read first. */
  diagnostics: () => Promise<string>;
  /** Picture of this window (PNG, base64). */
  capture: () => Promise<string | null>;
  feedback: () => Promise<FeedbackView[]>;
  addFeedback: (p: { input: FeedbackInput; screenshot?: string; diagnostics?: string }) => Promise<Feedback | { error: string }>;
  setFeedbackState: (id: string, state: FeedbackState) => Promise<FeedbackView[]>;
  removeFeedback: (id: string) => Promise<FeedbackView[]>;
  feedbackToTeam: (id: string, workspaceId: string, projectId: string | null) => Promise<{ ok: true } | { error: string }>;
  feedbackFiles: (id: string) => Promise<string[]>;
  exportFeedback: (id: string) => Promise<boolean>;
  openLicenses: () => Promise<void>;
  logError: (text: string) => void;
};

/** The user's phones (electron/mobile/service.ts). */
export type MobileBridge = {
  state: () => Promise<MobileView>;
  set: (p: { on?: boolean; background?: boolean; awake?: boolean; address?: string }) => Promise<MobileView>;
  /** Opens the folder dialog; phones may then start work there. */
  addFolder: () => Promise<MobileView>;
  removeFolder: (dir: string) => Promise<MobileView>;
  pair: () => Promise<MobileView>;
  endPairing: () => Promise<MobileView>;
  /** null: no. */
  answer: (id: string, level: Level | null) => Promise<MobileView>;
  setLevel: (id: string, level: Level) => Promise<MobileView>;
  remove: (id: string) => Promise<MobileView>;
  /** Another key; every phone has to be added again. */
  rekey: () => Promise<MobileView>;
  onChanged: (cb: (v: MobileView) => void) => () => void;
};

/** Work kept in other services (electron/issues/ipc.ts). */
export type IssuesBridge = {
  call: <K extends keyof IssueCalls>(name: K, ...args: Parameters<IssueCalls[K]>) => Promise<Awaited<ReturnType<IssueCalls[K]>>>;
  onChanged: (cb: (v: IssuesView) => void) => () => void;
};

/** Team server (electron/team/service.ts). */
export type TeamBridge = {
  state: () => Promise<TeamView>;
  probe: (url: string) => Promise<{ url: string; info: ServerInfo } | Failure>;
  signIn: (url: string, how: SignIn) => Promise<{ ok: true } | Failure>;
  cancelSignIn: () => Promise<void>;
  /** `forget`: the server's address goes, too. */
  signOut: (forget: boolean) => Promise<void>;
  change: (c: TeamChange) => Promise<{ ok: true; waiting: boolean } | Failure>;
  settle: (id: string, again: boolean) => Promise<void>;
  ask: (what: string, args?: unknown) => Promise<{ ok: true; value: unknown } | Failure>;
  refresh: () => Promise<void>;
  download: (p: { workspaceId: string; fileId: string; name: string }) => Promise<{ ok: true; path: string } | Failure>;
  onChanged: (cb: (v: TeamView) => void) => () => void;
  onFocus: (cb: (p: { workspaceId: string; taskId: string | null }) => void) => () => void;
};

// 넘기기 (electron/handoff.ts 와 짝)
export type HandoffBridge = {
  /** 출발 카드 대화를 인계 브리프로 요약 (claude -p) */
  draft: (sourceCardId: string) => Promise<{ ok: true; brief: string } | { error: string }>;
  save: (input: { sourceCardId: string; brief: string }) => Promise<{ ok: true; path: string; dir: string } | { error: string }>;
  /** 기존 카드 입력칸에 붙여넣고 Enter */
  deliver: (input: { targetCardId: string; text: string }) => Promise<{ ok: true } | { error: string }>;
};

// "+ 서브" (electron/subagent-ipc.ts 와 짝)
export type SubagentBridge = {
  /** 부모 세션 대화 기록의 꼬리 (토큰 없이 로컬로 정리) */
  parentContext: (
    cardId: string
  ) => Promise<{ ok: true; brief: string } | { error: string }>;
  /** 자식 세션 요약 + git diff --stat */
  childSummary: (input: { cardId: string; includeDiff?: boolean }) => Promise<
    { ok: true; summary: string; diffStat: string } | { error: string }
  >;
};

// 로컬 검증 게이트 (electron/verify-runner.ts 와 짝)
export type VerifyBridge = {
  getConfig: (input: { cwd: string }) => Promise<
    import("../src/shared/verify-core").VerifyConfigView | { error: string }
  >;
  setConfig: (input: {
    cwd: string;
    commands?: string[] | null;
    autoRun?: boolean;
    autoRetry?: boolean;
  }) => Promise<
    import("../src/shared/verify-core").VerifyConfigView | { error: string }
  >;
  /** A Claude turn started: remember which files were already dirty. */
  turnStart: (input: {
    cardId: string;
    cwd: string;
  }) => Promise<{ ok: true } | { error: string }>;
  run: (input: {
    cardId?: string;
    cwd: string;
    trigger?: "auto" | "manual";
  }) => Promise<import("../src/shared/verify-core").VerifyRunResult>;
};

// 수신함 (electron/inbox/service.ts 와 짝). 상태는 onEvent("state") 로 통째로 온다.
export type InboxBridge = {
  state: () => Promise<any>;
  refresh: () => Promise<any>;
  reconnect: () => Promise<any>;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  /** 지시서를 Claude 카드 입력칸에 넣는다. run = 넣고 Enter 까지 */
  deliver: (id: string, cardId: string, run: boolean) => Promise<{ ok: true } | { error: string }>;
  sessions: () => Promise<Array<{ cardId: string; title: string; cwd: string; status: string }>>;
  /** Handed to the personal AI team: the team sees it as taken, nothing more. */
  markDelegated: (id: string, cwd: string) => Promise<void>;
  upload: (req: { channels: string[]; name: string; text: string; to?: string[] }) => Promise<any>;
  setPrefs: (p: Record<string, unknown>) => Promise<void>;
  /** version: 접속자 목록·서버에 보낼 버전 (비우면 Drift 앱 버전). 토큰을 비우면 이전 토큰을 쓴다 */
  setServerConfig: (url: string, token: string, version?: string) => Promise<any>;
  clearServerConfig: () => Promise<any>;
  /** 다른 팀 채널에 묻기 (답은 [질문·답] 탭에 온다) */
  ask: (channel: string, question: string) => Promise<{ result: string; id?: string } | { error: string }>;
  qaRefresh: () => Promise<any>;
  /** 글을 Claude 카드 입력칸에 넣는다. run = Enter 까지 */
  deliverText: (cardId: string, text: string, run: boolean) => Promise<{ ok: true } | { error: string }>;
  onEvent: (cb: (ev: string, data: any) => void) => () => void;
};

// 포켓몬 대전 탭 (electron/potomon/service.ts 와 짝)
// 포켓몬 게임 탭 (electron/potomon/service.ts 와 짝). 동작은 act(이름, ...인자) 하나로 부른다(서버가 이름표를 확인한다).
export type PotomonBridge = {
  state: () => Promise<any>;
  act: (name: string, ...args: unknown[]) => Promise<any>;
  /** 숨김 IP PC 인지 (이 PC 에서는 게임을 보이지 않는다) */
  hiddenPc: () => Promise<boolean>;
  sprite: (speciesID: number, shiny: boolean, back: boolean) => Promise<string | null>;
  speciesName: (speciesID: number) => Promise<string | null>;
  choose: (move: number) => void;
  chat: (text: string) => void;
  surrender: () => void;
  leave: () => void;
  /** 서버·성장·대전 이벤트 구독. 해제 함수를 돌려준다. */
  onEvent: (cb: (ev: string, data: any) => void) => () => void;
};

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

type Heard = (payload: never) => void;
/** The tasks of this computer, or of another one (`hosts.tasks`): the same questions, asked somewhere else. */
const tasksOver = (ask: (channel: string, ...args: unknown[]) => Promise<any>, on: (channel: string, cb: Heard) => () => void): TasksBridge => ({
  state: () => ask("tasks:state"),
  create: (input) => ask("tasks:create", input),
  act: (action, id, asked) => ask("tasks:act", { ...asked, action, id }),
  instruct: (id, text, files, requestId, options, stamp) => ask("tasks:instruct", { id, text, files, requestId, options, stamp }),
  flushStorage: () => ipcRenderer.send("tasks:flush-storage"),
  decide: (id, input) => ask("tasks:decide", { id, ...input }),
  pickFiles: () => ask("tasks:pick-files"),
  openOutput: (id, file) => ask("tasks:open-output", { id, file }),
  saveOutput: (id, file) => ask("tasks:save-output", { id, file }),
  versionText: (id, n, name) => ask("tasks:version-text", { id, n, name }),
  memory: (dir) => ask("tasks:memory", dir),
  editMemory: (dir, id, change) => ask("tasks:memory-edit", { dir, id, change }),
  handoff: (id, profileId, asked) => ask("tasks:handoff", { ...asked, id, profileId }),
  setPreview: (id, url) => ask("tasks:preview", { id, url }),
  devServers: (id) => ask("tasks:servers", id),
  serverLog: (id) => ask("tasks:server-log", id),
  resources: () => ask("tasks:resources"),
  checkAgent: (id) => ask("tasks:check-agent", id),
  takeProposal: (id, proposalId) => ask("tasks:take-proposal", { id, proposalId }),
  setProject: (id, project) => ask("tasks:set-project", { id, project }),
  edit: (id, change) => ask("tasks:edit", { id, change }),
  remove: (id) => ask("tasks:remove", id),
  saveSettings: (settings, base) => ask("tasks:settings", settings, base),
  aiAccount: (input) => ask("tasks:ai-account", input),
  onLoginProgress: (cb) => on("tasks:login-progress", cb as Heard),
  listProviderModels: (connection, key) => ask("tasks:provider-models", { connection, key }),
  saveConnection: (connection, key) => ask("tasks:connection-save", { connection, ...(key === undefined ? {} : { key }) }),
  removeConnection: (id) => ask("tasks:connection-remove", id),
  changes: (id) => ask("tasks:changes", id),
  changeDiff: (id, file) => ask("tasks:change-diff", { id, file }),
  activity: (id) => ask("tasks:activity", id),
  onLive: (cb) => on("tasks:live", cb as Heard),
  usage: () => ask("tasks:usage"),
  evidence: (id, file) => ask("tasks:evidence", { id, file }),
  reveal: (id, file) => ask("tasks:reveal", { id, file }),
  sharePreview: (id) => ask("tasks:share-preview", id),
  share: (input) => ask("tasks:share", input),
  onChanged: (cb) => on("tasks:changed", cb as Heard),
  onOpen: (cb) => on("tasks:open", cb as Heard),
  sessions: () => ask("tasks:sessions"),
  onFocus: (cb) => on("tasks:focus", cb as Heard),
});

/** Answers of these say themselves that something did not work; the others have to fail. */
const SAYS_WHY = new Set(["create", "act", "instruct", "decide", "handoff", "preview", "take-proposal", "set-project", "edit", "remove", "changes", "change-diff", "evidence", "connection-save"].map((x) => `tasks:${x}`));
const SAYS_NO = new Set(["tasks:open-output", "tasks:save-output", "tasks:reveal"]);
const callHost = async (id: string, channel: string, ...args: unknown[]): Promise<any> => {
  const r = (await ipcRenderer.invoke("hosts:call", id, channel, args)) as { value?: unknown; error?: string };
  if (r.error === undefined) return r.value;
  if (SAYS_NO.has(channel)) return false;
  // Whether it arrived is not known: for what goes through the outbox that is no answer at all, and it asks again.
  if (SAYS_WHY.has(channel) && !(r.error === "answer_lost" && /^tasks:(create|instruct)$/.test(channel))) return { error: r.error };
  throw new Error(r.error);
};
const hostsBridge: HostsBridge = {
  view: () => ipcRenderer.invoke("hosts:view"),
  onChanged: (cb) => subscribe("hosts:changed", cb),
  onEvent: (cb) => subscribe("hosts:event", cb),
  onInstalling: (cb) => subscribe("hosts:installing", cb),
  tasks: (id) => tasksOver((channel, ...args) => callHost(id, channel, ...args), (channel, cb) => subscribe<{ id: string; channel: string; payload: never }>("hosts:event", (e) => { if (e.id === id && e.channel === channel) cb(e.payload); })),
  call: callHost,
  distros: () => ipcRenderer.invoke("hosts:distros"),
  fingerprint: (sessionId) => ipcRenderer.invoke("hosts:fingerprint", sessionId),
  add: (o) => ipcRenderer.invoke("hosts:add", o),
  trust: (id, sha256) => ipcRenderer.invoke("hosts:trust", id, sha256),
  probe: (id) => ipcRenderer.invoke("hosts:probe", id),
  install: (id, pick) => ipcRenderer.invoke("hosts:install", id, pick === true),
  back: (id) => ipcRenderer.invoke("hosts:back", id),
  removeProgram: (id) => ipcRenderer.invoke("hosts:remove-program", id),
  rename: (id, name) => ipcRenderer.invoke("hosts:rename", id, name),
  forget: (id) => ipcRenderer.invoke("hosts:forget", id),
  connect: (id) => ipcRenderer.invoke("hosts:connect", id),
  disconnect: (id) => ipcRenderer.invoke("hosts:disconnect", id),
  planSend: (local) => ipcRenderer.invoke("hosts:plan-send", local),
  sendProject: (id, o) => ipcRenderer.invoke("hosts:send-project", id, o),
  receive: (id, taskId, into, expected) => ipcRenderer.invoke("hosts:receive", id, taskId, into, expected),
  takeFiles: (key, only) => ipcRenderer.invoke("hosts:take-files", key, only),
  bring: (id, files) => ipcRenderer.invoke("hosts:bring", id, files),
  openWeb: (id, url) => ipcRenderer.invoke("hosts:open", id, url),
};

const api: DesktopApi = {
  platform: process.platform,
  getSessions: () => ipcRenderer.invoke("sessions:list"),
  saveSession: (input) => ipcRenderer.invoke("sessions:save", input),
  deleteSession: (id) => ipcRenderer.invoke("sessions:delete", id),
  importSshConfig: () => ipcRenderer.invoke("sessions:import-ssh-config"),

  createLocalTab: () => ipcRenderer.invoke("term:create-local-tab"),
  startLocalPty: (tabId, size) =>
    ipcRenderer.invoke("term:start-local", { tabId, ...size }),
  openLocal: (size) => ipcRenderer.invoke("term:open-local", size),
  openSsh: (sessionId, size) =>
    ipcRenderer.invoke("term:open-ssh", sessionId, size),
  detectClaude: () => ipcRenderer.invoke("claude:detect"),
  getClaudeModels: () => ipcRenderer.invoke("claude:models"),
  getCodexModels: () => ipcRenderer.invoke("codex:models"),
  getGeminiModels: () => ipcRenderer.invoke("gemini:models"),
  onClaudeModelsChanged: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, catalog: ClaudeModelCatalog) =>
      cb(catalog);
    ipcRenderer.on("claude:models-changed", listener);
    return () => ipcRenderer.removeListener("claude:models-changed", listener);
  },
  openClaude: (input) => ipcRenderer.invoke("claude:open", input),
  detectAgent: (agent) => ipcRenderer.invoke("agent:detect", agent),
  getCodexUsage: () => ipcRenderer.invoke("codex:usage"),
  updateClaudeSession: (input) =>
    ipcRenderer.invoke("claude:update-session", input),
  listClaudeProjects: (input) =>
    ipcRenderer.invoke("claude:list-projects", input ?? {}),
  readGitGraph: (input) => ipcRenderer.invoke("git:graph", input),
  readGitCommit: (input) => ipcRenderer.invoke("git:commit", input),
  readGitPrs: (input) => ipcRenderer.invoke("git:prs", input),
  readGitPeek: (input) => ipcRenderer.invoke("git:peek", input),
  readGitFileDiff: (input) => ipcRenderer.invoke("git:file-diff", input),
  findGitCommitSession: (input) => ipcRenderer.invoke("git:commit-session", input),
  readGitChanges: (input) => ipcRenderer.invoke("git:changes", input),
  stageGitPaths: (input) => ipcRenderer.invoke("git:stage", input),
  discardGitPaths: (input) => ipcRenderer.invoke("git:discard", input),
  commitGitStaged: (input) => ipcRenderer.invoke("git:commit-staged", input),
  readGitChangeDiff: (input) => ipcRenderer.invoke("git:change-diff", input),
  suggestGitMessage: (input) => ipcRenderer.invoke("git:suggest-message", input),
  resolveGitConflictFile: (input) => ipcRenderer.invoke("git:resolve-file", input),
  abortGitMerge: (input) => ipcRenderer.invoke("git:merge-abort", input),
  resolveGitConflictAI: (input) => ipcRenderer.invoke("git:resolve-ai", input),
  listClaudeTranscripts: () => ipcRenderer.invoke("claude:list-transcripts"),
  deleteClaudeTranscript: (sessionId, agent) =>
    ipcRenderer.invoke("claude:delete-transcript", sessionId, agent),
  forgetClaudeProject: (folderPath) =>
    ipcRenderer.invoke("claude:forget-project", folderPath),
  listPipelines: () => ipcRenderer.invoke("pipeline:list"),
  createPipeline: (input) => ipcRenderer.invoke("pipeline:create", input),
  savePipeline: (run) => ipcRenderer.invoke("pipeline:save", run),
  deletePipeline: (id) => ipcRenderer.invoke("pipeline:delete", id),
  pipelineOutputInfo: (input) => ipcRenderer.invoke("pipeline:output-info", input),
  exportPipelinePlan: (input) => ipcRenderer.invoke("pipeline:export", input),
  pickPipelineSpec: () => ipcRenderer.invoke("pipeline:pick-spec"),
  getClaudeMcpConfig: (cwd) => ipcRenderer.invoke("claude:mcp-config", cwd),
  checkClaudeMcpHealth: (cwd) => ipcRenderer.invoke("claude:mcp-health", cwd),
  resolveGitRoot: (cwd) => ipcRenderer.invoke("git:resolve-root", cwd),
  listGitBranches: (repo) => ipcRenderer.invoke("git:branches", repo),
  previewWorktree: (input) => ipcRenderer.invoke("git:worktree-preview", input),
  addWorktree: (input) => ipcRenderer.invoke("git:worktree-add", input),
  removeWorktree: (worktreePath) =>
    ipcRenderer.invoke("git:worktree-remove", worktreePath),
  onClaudeNextSteps: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]) =>
      cb(payload);
    ipcRenderer.on("claude:next-steps", listener);
    return () => ipcRenderer.removeListener("claude:next-steps", listener);
  },
  claudeNextFeedback: (input) => ipcRenderer.invoke("claude:next-feedback", input),
  onClaudeHook: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: {
        cardId: string;
        event: string;
        status: "idle" | "running" | "waiting" | "done" | "error";
        raw?: unknown;
        editedFile?: string;
        agent?: "codex" | "gemini" | "cursor";
        agentSessionId?: string;
      }
    ) => cb(payload);
    ipcRenderer.on("claude:hook", listener);
    return () => ipcRenderer.removeListener("claude:hook", listener);
  },
  getClaudeUsageCache: () => ipcRenderer.invoke("claude:get-usage-cache"),
  onClaudeFocusCard: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, cardId: string) => cb(cardId);
    ipcRenderer.on("claude:focus-card", listener);
    return () => ipcRenderer.removeListener("claude:focus-card", listener);
  },
  onClaudeUsage: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: {
        cardId: string;
        fiveHour?: { usedPercent: number; resetsAt?: number };
        sevenDay?: { usedPercent: number; resetsAt?: number };
        contextPercent?: number | null;
        costUsd?: number;
        contextTokens?: number;
        contextSize?: number;
        linesAdded?: number;
        linesRemoved?: number;
        durationMs?: number;
        apiDurationMs?: number;
        modelId?: string;
        modelLabel?: string;
        effortLevel?: string;
        updatedAt: number;
      }
    ) => cb(payload);
    ipcRenderer.on("claude:usage", listener);
    return () => ipcRenderer.removeListener("claude:usage", listener);
  },
  onBoardAiActivity: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { fromCardId: string; tool: string; hint?: string }
    ) => cb(payload);
    ipcRenderer.on("board:ai-activity", listener);
    return () => ipcRenderer.removeListener("board:ai-activity", listener);
  },
  onBoardHandoff: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { fromCardId: string; toCardId: string }
    ) => cb(payload);
    ipcRenderer.on("board:handoff", listener);
    return () => ipcRenderer.removeListener("board:handoff", listener);
  },
  closeTab: (tabId) => ipcRenderer.invoke("term:close", tabId),
  isTabBusy: (tabId) => ipcRenderer.invoke("term:is-busy", tabId),
  readyTerminal: (tabId) => ipcRenderer.invoke("term:ready", tabId),
  writeTerminal: (tabId, data) => {
    ipcRenderer.send("term:write", { tabId, data });
  },
  resizeTerminal: (tabId, cols, rows) =>
    ipcRenderer.invoke("term:resize", { tabId, cols, rows }),
  onTerminalData: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { tabId: string; data: string }
    ) => cb(payload);
    ipcRenderer.on("term:data", listener);
    return () => ipcRenderer.removeListener("term:data", listener);
  },
  getTabCwd: (tabId) => ipcRenderer.invoke("term:get-cwd", tabId),
  onTerminalCwd: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { tabId: string; cwd: string }
    ) => cb(payload);
    ipcRenderer.on("term:cwd", listener);
    return () => ipcRenderer.removeListener("term:cwd", listener);
  },

  getSettings: () => ipcRenderer.invoke("settings:get"),
  setLocale: (locale) => ipcRenderer.invoke("settings:set-locale", locale),
  setLocalShell: (shell) =>
    ipcRenderer.invoke("settings:set-local-shell", shell),
  setBoardSize: (size) => ipcRenderer.invoke("settings:set-board-size", size),
  setChristmasTheme: (enabled) =>
    ipcRenderer.invoke("settings:set-christmas-theme", enabled),
  setChristmasSnow: (patch) =>
    ipcRenderer.invoke("settings:set-christmas-snow", patch),
  setAutumnTheme: (enabled) =>
    ipcRenderer.invoke("settings:set-autumn-theme", enabled),
  setAutumnLeaves: (patch) =>
    ipcRenderer.invoke("settings:set-autumn-leaves", patch),
  setSakuraTheme: (enabled) =>
    ipcRenderer.invoke("settings:set-sakura-theme", enabled),
  setSakuraPetals: (patch) =>
    ipcRenderer.invoke("settings:set-sakura-petals", patch),
  setRainTheme: (enabled) =>
    ipcRenderer.invoke("settings:set-rain-theme", enabled),
  setRain: (patch) => ipcRenderer.invoke("settings:set-rain", patch),
  setFirefliesTheme: (enabled) =>
    ipcRenderer.invoke("settings:set-fireflies-theme", enabled),
  setFireflies: (patch) => ipcRenderer.invoke("settings:set-fireflies", patch),
  listLocalShells: () => ipcRenderer.invoke("settings:list-local-shells"),
  getBoard: () => ipcRenderer.invoke("board:get"),
  saveBoard: (state) => ipcRenderer.invoke("board:save", state),
  listAutomations: () => ipcRenderer.invoke("automations:list"),
  upsertAutomation: (input) => ipcRenderer.invoke("automations:upsert", input),
  setAutomationEnabled: (id, enabled) =>
    ipcRenderer.invoke("automations:set-enabled", id, enabled),
  removeAutomation: (id) => ipcRenderer.invoke("automations:remove", id),
  runAutomation: (id) => ipcRenderer.invoke("automations:run", id),
  dismissAutomationMissed: (id) => ipcRenderer.invoke("automations:dismiss-missed", id),
  automationsRendererReady: () => ipcRenderer.invoke("automations:renderer-ready"),
  onAutomationsChanged: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, state: import("./automations").AutomationsState) => cb(state);
    ipcRenderer.on("automations:changed", listener);
    return () => ipcRenderer.removeListener("automations:changed", listener);
  },
  onAutomationOpenCard: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, req: import("./automations").AutomationCardRequest) => cb(req);
    ipcRenderer.on("automations:open-card", listener);
    return () => ipcRenderer.removeListener("automations:open-card", listener);
  },
  onAutomationFocus: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, id: string) => cb(id);
    ipcRenderer.on("automations:focus", listener);
    return () => ipcRenderer.removeListener("automations:focus", listener);
  },
  listFlows: () => ipcRenderer.invoke("flows:list"),
  getFlow: (id) => ipcRenderer.invoke("flows:get", id),
  upsertFlow: (input) => ipcRenderer.invoke("flows:upsert", input),
  deleteFlow: (id) => ipcRenderer.invoke("flows:delete", id),
  listFlowTags: () => ipcRenderer.invoke("flows:tags"),
  saveFlowTag: (input) => ipcRenderer.invoke("flows:tag-save", input),
  deleteFlowTag: (id) => ipcRenderer.invoke("flows:tag-delete", id),
  setFlowTags: (input) => ipcRenderer.invoke("flows:set-tags", input),
  exportFlowText: (ref) => ipcRenderer.invoke("flows:export-text", ref),
  importFlowText: (text) => ipcRenderer.invoke("flows:import-text", text),
  readClipboardText: () => ipcRenderer.invoke("clipboard:read-text"),
  runFlow: (input) => ipcRenderer.invoke("flows:run", input),
  approveFlowStep: (input) => ipcRenderer.invoke("flows:approve", input),
  abortFlow: (runId) => ipcRenderer.invoke("flows:abort", runId),
  writeFlowStdin: (input) => ipcRenderer.invoke("flows:stdin", input),
  onFlowMcpOpen: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      req: { reqId: string; flowId: string }
    ) => cb(req);
    ipcRenderer.on("flows:mcp-open", listener);
    return () => ipcRenderer.removeListener("flows:mcp-open", listener);
  },
  flowMcpOpened: (reqId, result) => {
    ipcRenderer.send("flows:mcp-opened", { reqId, result });
  },
  onClaudeMcpCreate: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      req: { reqId: string; sourceCardId: string; cwd: string; title: string; prompt: string }
    ) => cb(req);
    ipcRenderer.on("claude:mcp-create", listener);
    return () => ipcRenderer.removeListener("claude:mcp-create", listener);
  },
  claudeMcpCreated: (reqId, result) => {
    ipcRenderer.send("claude:mcp-created", { reqId, result });
  },
  onFlowEvent: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, event: FlowEvent) =>
      cb(event);
    ipcRenderer.on("flows:event", listener);
    return () => ipcRenderer.removeListener("flows:event", listener);
  },

  openExternal: (url) => ipcRenderer.invoke("shell:open-external", url),
  openPath: (targetPath) => ipcRenderer.invoke("shell:open-path", targetPath),
  listEditors: () => ipcRenderer.invoke("shell:list-editors"),
  openInEditor: (editorId, targetPath) =>
    ipcRenderer.invoke("shell:open-in-editor", editorId, targetPath),
  onSeen: (cb) => void ipcRenderer.on("app:seen", (_e, seen: boolean) => cb(seen)),
  onShortcut: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { action: string; index?: number }
    ) => cb(payload);
    ipcRenderer.on("app:shortcut", listener);
    return () => ipcRenderer.removeListener("app:shortcut", listener);
  },
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  getHomeDir: () => ipcRenderer.invoke("fs:home"),
  pickDirectory: (opts) => ipcRenderer.invoke("fs:pick-directory", opts),
  listSshIdentities: () => ipcRenderer.invoke("ssh:list-identities"),
  defaultSshIdentity: () => ipcRenderer.invoke("ssh:default-identity"),
  pickSshIdentity: () => ipcRenderer.invoke("ssh:pick-identity"),
  readSshPublicKey: (identityPath) =>
    ipcRenderer.invoke("ssh:read-public-key", identityPath),
  copySshPublicKey: (identityPath) =>
    ipcRenderer.invoke("ssh:copy-public-key", identityPath),
  writeClipboardText: (text) =>
    ipcRenderer.invoke("clipboard:write-text", text),
  generateSshIdentity: (nameHint) =>
    ipcRenderer.invoke("ssh:generate-identity", nameHint),
  getSshPasswordStatus: (sessionId) =>
    ipcRenderer.invoke("ssh:password-status", sessionId),
  setSshPassword: (sessionId, password) =>
    ipcRenderer.invoke("ssh:set-password", { sessionId, password }),
  clearSshPassword: (sessionId) =>
    ipcRenderer.invoke("ssh:clear-password", sessionId),
  installSshPublicKey: (input) =>
    ipcRenderer.invoke("ssh:install-public-key", input),
  getLocalMetrics: () => ipcRenderer.invoke("metrics:local"),
  getTabMetrics: (tabId) => ipcRenderer.invoke("metrics:tab", tabId),
  getIndentConfig: (filePath) => ipcRenderer.invoke("fs:indent-config", filePath),
  searchFiles: (input) => ipcRenderer.invoke("fs:search", input),
  listDir: (dirPath) => ipcRenderer.invoke("fs:list", dirPath),
  listTabDir: (tabId, dirPath) =>
    ipcRenderer.invoke("fs:list-tab", { tabId, dirPath }),
  readFile: (filePath) => ipcRenderer.invoke("fs:read-file", filePath),
  readPdf: (filePath) => ipcRenderer.invoke("fs:read-pdf", filePath),
  savePdfArea: (png) => ipcRenderer.invoke("pdf:save-area", png),
  ocrPdfPage: (input) => ipcRenderer.invoke("pdf:ocr", input),
  writeFile: (filePath, content) =>
    ipcRenderer.invoke("fs:write-file", { path: filePath, content }),
  readTabFile: (tabId, filePath) =>
    ipcRenderer.invoke("fs:read-tab-file", { tabId, path: filePath }),
  writeTabFile: (tabId, filePath, content) =>
    ipcRenderer.invoke("fs:write-tab-file", {
      tabId,
      path: filePath,
      content,
    }),
  copyFilesInto: (destDir, sources, transferId) =>
    ipcRenderer.invoke("fs:copy-into", { destDir, sources, transferId }),
  uploadFilesToTab: (tabId, destDir, sources, transferId) =>
    ipcRenderer.invoke("fs:upload-tab", {
      tabId,
      destDir,
      sources,
      transferId,
    }),
  downloadFilesFromTab: (tabId, destDir, sources, transferId) =>
    ipcRenderer.invoke("fs:download-tab", {
      tabId,
      destDir,
      sources,
      transferId,
    }),
  renamePath: (fromPath, toPath) =>
    ipcRenderer.invoke("fs:rename", { fromPath, toPath }),
  deletePath: (targetPath) => ipcRenderer.invoke("fs:delete", { targetPath }),
  renameTabPath: (tabId, fromPath, toPath) =>
    ipcRenderer.invoke("fs:rename-tab", { tabId, fromPath, toPath }),
  deleteTabPath: (tabId, targetPath) =>
    ipcRenderer.invoke("fs:delete-tab", { tabId, targetPath }),
  onTransferProgress: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: {
        transferId: string;
        percent: number;
        transferred: number;
        total: number;
        currentName?: string;
      }
    ) => cb(payload);
    ipcRenderer.on("fs:transfer-progress", listener);
    return () => ipcRenderer.removeListener("fs:transfer-progress", listener);
  },
  onWebZoom: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { webContentsId: number; factor: number }
    ) => cb(payload);
    ipcRenderer.on("web:zoom", listener);
    return () => ipcRenderer.removeListener("web:zoom", listener);
  },
  onWebAiRequest: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      req: { reqId: string; type: string; payload: any }
    ) => cb(req);
    ipcRenderer.on("web:ai-request", listener);
    return () => ipcRenderer.removeListener("web:ai-request", listener);
  },
  webAiReply: (reqId, result) => {
    ipcRenderer.send("web:ai-reply", { reqId, result });
  },
  requestAttention: () => {
    ipcRenderer.send("app:request-attention");
  },
  onWebOpenTab: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { webContentsId: number; url: string }
    ) => cb(payload);
    ipcRenderer.on("web:open-tab", listener);
    return () => ipcRenderer.removeListener("web:open-tab", listener);
  },

  getAppVersion: () => ipcRenderer.invoke("updater:get-version"),
  checkForUpdate: () => ipcRenderer.invoke("updater:check"),
  downloadUpdate: () => ipcRenderer.invoke("updater:download"),
  installUpdate: (anyway) => ipcRenderer.invoke("updater:install", anyway === true),
  dismissUpdate: (version) => ipcRenderer.invoke("updater:dismiss", version),
  onUpdateAvailable: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: {
        version: string;
        currentVersion: string;
        releaseName?: string | null;
        releaseNotes?: string | null;
      }
    ) => cb(payload);
    ipcRenderer.on("updater:available", listener);
    return () => ipcRenderer.removeListener("updater:available", listener);
  },
  onUpdateProgress: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: {
        percent: number;
        bytesPerSecond: number;
        transferred: number;
        total: number;
      }
    ) => cb(payload);
    ipcRenderer.on("updater:progress", listener);
    return () => ipcRenderer.removeListener("updater:progress", listener);
  },
  onUpdateDownloaded: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { version: string; currentVersion: string }
    ) => cb(payload);
    ipcRenderer.on("updater:downloaded", listener);
    return () => ipcRenderer.removeListener("updater:downloaded", listener);
  },
  onUpdateError: (cb) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      payload: { message: string }
    ) => cb(payload);
    ipcRenderer.on("updater:error", listener);
    return () => ipcRenderer.removeListener("updater:error", listener);
  },

  listMeetings: () => ipcRenderer.invoke("meeting:list"),
  createMeeting: (title) => ipcRenderer.invoke("meeting:create", title),
  getMeeting: (id) => ipcRenderer.invoke("meeting:get", id),
  saveMeeting: (input) => ipcRenderer.invoke("meeting:save", input),
  saveMeetingAudio: (id, data) =>
    ipcRenderer.invoke("meeting:save-audio", { id, data }),
  deleteMeeting: (id) => ipcRenderer.invoke("meeting:delete", id),
  exportMeeting: (id) => ipcRenderer.invoke("meeting:export", id),
  summarizeMeeting: (id) => ipcRenderer.invoke("meeting:summarize", id),
  onJournalChanged: (cb) => {
    const listener = () => cb();
    ipcRenderer.on("journal:changed", listener);
    return () => ipcRenderer.removeListener("journal:changed", listener);
  },
  listJournalNotes: () => ipcRenderer.invoke("journal:list"),
  searchJournalNotes: (query) => ipcRenderer.invoke("journal:search", query),
  createJournalNote: (input) => ipcRenderer.invoke("journal:create", input),
  getJournalNote: (id) => ipcRenderer.invoke("journal:get", id),
  saveJournalNote: (input) => ipcRenderer.invoke("journal:save", input),
  deleteJournalNote: (id) => ipcRenderer.invoke("journal:delete", id),
  listJournalFolders: () => ipcRenderer.invoke("journal:folders-list"),
  createJournalFolder: (name) =>
    ipcRenderer.invoke("journal:folder-create", name),
  renameJournalFolder: (input) =>
    ipcRenderer.invoke("journal:folder-rename", input),
  deleteJournalFolder: (id) => ipcRenderer.invoke("journal:folder-delete", id),
  saveJournalAsset: (input) => ipcRenderer.invoke("journal:save-asset", input),
  listJournalBackupCandidates: () =>
    ipcRenderer.invoke("journal:backup-candidates"),
  listJournalBackups: () => ipcRenderer.invoke("journal:backup-list"),
  setJournalBackup: (input) => ipcRenderer.invoke("journal:backup-set", input),
  runJournalBackup: () => ipcRenderer.invoke("journal:backup-now"),
  restoreJournalBackup: (input) =>
    ipcRenderer.invoke("journal:backup-restore", input),
  deleteJournalBackup: (input) =>
    ipcRenderer.invoke("journal:backup-delete", input),
  summarizeJournal: (input) => ipcRenderer.invoke("journal:summarize", input),
  inbox: {
    state: () => ipcRenderer.invoke("inbox:state"),
    refresh: () => ipcRenderer.invoke("inbox:refresh"),
    reconnect: () => ipcRenderer.invoke("inbox:reconnect"),
    markRead: (id) => ipcRenderer.invoke("inbox:mark-read", id),
    markAllRead: () => ipcRenderer.invoke("inbox:mark-all-read"),
    deliver: (id, cardId, run) => ipcRenderer.invoke("inbox:deliver", id, cardId, run),
    sessions: () => ipcRenderer.invoke("inbox:sessions"),
    markDelegated: (id, cwd) => ipcRenderer.invoke("inbox:mark-delegated", id, cwd),
    upload: (req) => ipcRenderer.invoke("inbox:upload", req),
    setPrefs: (p) => ipcRenderer.invoke("inbox:set-prefs", p),
    setServerConfig: (url, token, version) => ipcRenderer.invoke("inbox:config-set", url, token, version),
    clearServerConfig: () => ipcRenderer.invoke("inbox:config-clear"),
    ask: (channel, question) => ipcRenderer.invoke("inbox:ask", channel, question),
    qaRefresh: () => ipcRenderer.invoke("inbox:qa-refresh"),
    deliverText: (cardId, text, run) => ipcRenderer.invoke("inbox:deliver-text", cardId, text, run),
    onEvent: (cb) => {
      const handler = (_e: unknown, msg: { ev: string; data: unknown }) => cb(msg.ev, msg.data);
      ipcRenderer.on("inbox:event", handler);
      return () => ipcRenderer.off("inbox:event", handler);
    },
  },
  handoff: {
    draft: (sourceCardId) => ipcRenderer.invoke("handoff:draft", sourceCardId),
    save: (input) => ipcRenderer.invoke("handoff:save", input),
    deliver: (input) => ipcRenderer.invoke("handoff:deliver", input),
  },
  subagent: {
    parentContext: (cardId) =>
      ipcRenderer.invoke("subagent:parent-context", cardId),
    childSummary: (input) =>
      ipcRenderer.invoke("subagent:child-summary", input),
  },
  verify: {
    getConfig: (input) => ipcRenderer.invoke("verify:get-config", input),
    setConfig: (input) => ipcRenderer.invoke("verify:set-config", input),
    turnStart: (input) => ipcRenderer.invoke("verify:turn-start", input),
    run: (input) => ipcRenderer.invoke("verify:run", input),
  },
  tasks: tasksOver((channel, ...args) => ipcRenderer.invoke(channel, ...args), subscribe),
  hosts: hostsBridge,
  issues: {
    call: (name, ...args) => ipcRenderer.invoke("issues:call", name, args),
    onChanged: (cb) => subscribe("issues:changed", cb),
  },
  team: {
    state: () => ipcRenderer.invoke("team:state"),
    probe: (url) => ipcRenderer.invoke("team:probe", url),
    signIn: (url, how) => ipcRenderer.invoke("team:sign-in", { url, how }),
    cancelSignIn: () => ipcRenderer.invoke("team:cancel-sign-in"),
    signOut: (forget) => ipcRenderer.invoke("team:sign-out", forget),
    change: (c) => ipcRenderer.invoke("team:change", c),
    settle: (id, again) => ipcRenderer.invoke("team:settle", { id, again }),
    ask: (what, args) => ipcRenderer.invoke("team:ask", { what, args }),
    refresh: () => ipcRenderer.invoke("team:refresh"),
    download: (p) => ipcRenderer.invoke("team:download", p),
    onChanged: (cb) => subscribe("team:changed", cb),
    onFocus: (cb) => subscribe("team:focus", cb),
  },
  mobile: {
    state: () => ipcRenderer.invoke("mobile:state"),
    set: (p) => ipcRenderer.invoke("mobile:set", p),
    addFolder: () => ipcRenderer.invoke("mobile:folder", {}),
    removeFolder: (dir) => ipcRenderer.invoke("mobile:folder", { remove: dir }),
    pair: () => ipcRenderer.invoke("mobile:pair"),
    endPairing: () => ipcRenderer.invoke("mobile:pair-end"),
    answer: (id, level) => ipcRenderer.invoke("mobile:answer", { id, level }),
    setLevel: (id, level) => ipcRenderer.invoke("mobile:level", { id, level }),
    remove: (id) => ipcRenderer.invoke("mobile:remove", id),
    rekey: () => ipcRenderer.invoke("mobile:rekey"),
    onChanged: (cb) => {
      const h = (_e: unknown, v: MobileView) => cb(v);
      ipcRenderer.on("mobile:changed", h);
      return () => ipcRenderer.removeListener("mobile:changed", h);
    },
  },
  support: {
    state: () => ipcRenderer.invoke("support:state"),
    guideDone: () => ipcRenderer.invoke("support:guide-done"),
    importOriginal: () => ipcRenderer.invoke("support:import"),
    setExternal: (id, on) => ipcRenderer.invoke("support:external", { id, on }),
    tools: (again) => ipcRenderer.invoke("support:tools", again),
    signedIn: (agent) => ipcRenderer.invoke("support:signed-in", agent),
    onKeyStore: (cb) => {
      ipcRenderer.on("support:key-store", (_e, s) => cb(s));
      void ipcRenderer.invoke("support:key-store").then((s) => { if (s) cb(s); });
    },
    setTool: (agent, clear) => ipcRenderer.invoke("support:tool-path", { agent, clear }),
    health: () => ipcRenderer.invoke("support:health"),
    diagnostics: () => ipcRenderer.invoke("support:diagnostics"),
    capture: () => ipcRenderer.invoke("support:capture"),
    feedback: () => ipcRenderer.invoke("support:feedback"),
    addFeedback: (p) => ipcRenderer.invoke("support:feedback-add", p),
    setFeedbackState: (id, state) => ipcRenderer.invoke("support:feedback-state", { id, state }),
    removeFeedback: (id) => ipcRenderer.invoke("support:feedback-remove", id),
    feedbackToTeam: (id, workspaceId, projectId) => ipcRenderer.invoke("support:feedback-team", { id, workspaceId, projectId }),
    feedbackFiles: (id) => ipcRenderer.invoke("support:feedback-files", id),
    exportFeedback: (id) => ipcRenderer.invoke("support:feedback-export", id),
    openLicenses: () => ipcRenderer.invoke("support:licenses"),
    logError: (text) => ipcRenderer.send("support:error", text),
  },
  permissions: {
    status: () => ipcRenderer.invoke("permissions:status"),
    request: (kind) => ipcRenderer.invoke("permissions:request", kind),
  },
  potomon: {
    state: () => ipcRenderer.invoke("potomon:state"),
    act: (name, ...args) => ipcRenderer.invoke("potomon:act", name, ...args),
    hiddenPc: () => ipcRenderer.invoke("potomon:hidden-pc"),
    sprite: (speciesID, shiny, back) => ipcRenderer.invoke("potomon:sprite", speciesID, shiny, back),
    speciesName: (speciesID) => ipcRenderer.invoke("potomon:species-name", speciesID),
    choose: (move) => ipcRenderer.send("potomon:choose", move),
    chat: (text) => ipcRenderer.send("potomon:chat", text),
    surrender: () => ipcRenderer.send("potomon:surrender"),
    leave: () => ipcRenderer.send("potomon:leave"),
    onEvent: (cb) => {
      const handler = (_e: unknown, msg: { ev: string; data: unknown }) => cb(msg.ev, msg.data);
      ipcRenderer.on("potomon:event", handler);
      return () => ipcRenderer.off("potomon:event", handler);
    },
  },
};

contextBridge.exposeInMainWorld("cursorTerm", api);
