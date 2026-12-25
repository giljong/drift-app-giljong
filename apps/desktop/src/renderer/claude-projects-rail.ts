/**
 * Sessions sidebar: Claude projects / worktrees rail + import popover.
 */
import { icons } from "./icons.js";
import { mascotSvg } from "./agent-mascot";
import { t } from "./i18n.js";
import { askFsConfirm } from "./files-tree.js";

export type ProjectFolder = {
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
};

/** One mark in a row's git status line. */
export type GitMark = {
  text: string;
  tone: "plain" | "ok" | "warn" | "pull";
  title: string;
};

/**
 * Turn a folder's git state into the small marks shown under its name:
 * branch, in-progress operation, ↑ahead ↓behind, ●changes, ✓ in sync.
 */
/** The folder a path belongs to: itself, or the deepest listed folder containing it. */
export function folderFor(cwd: string, folders: ProjectFolder[]): ProjectFolder | undefined {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const target = norm(cwd);
  let best: ProjectFolder | undefined;
  for (const f of folders) {
    const p = norm(f.path);
    if (target !== p && !target.startsWith(`${p}/`)) continue;
    if (!best || p.length > norm(best.path).length) best = f;
  }
  return best;
}

export function gitMarks(f: ProjectFolder, label: string, compact = false): GitMark[] {
  const marks: GitMark[] = [];
  if (f.branch === "(detached)") {
    marks.push({
      text: f.detachedAt || "HEAD",
      tone: "warn",
      title: t("projects.git.detached"),
    });
  } else if (f.branch && f.branch !== label) {
    marks.push({ text: f.branch, tone: "plain", title: f.branch });
  }
  if (f.op) {
    const steps = f.op.step && f.op.total ? ` ${f.op.step}/${f.op.total}` : "";
    marks.push({
      text: `${f.op.kind}${steps}`,
      tone: "warn",
      title: t("projects.git.op"),
    });
  }
  const ahead = f.ahead ?? 0;
  const behind = f.behind ?? 0;
  const diverged = ahead > 0 && behind > 0;
  if (ahead) {
    marks.push({
      text: `↑${ahead}`,
      tone: diverged ? "warn" : "plain",
      title: t("projects.git.ahead", { n: String(ahead) }),
    });
  }
  if (behind) {
    marks.push({
      text: `↓${behind}`,
      tone: diverged ? "warn" : "pull",
      title: t("projects.git.behind", { n: String(behind) }),
    });
  }
  if (f.changes) {
    marks.push({
      text: compact ? "●" : `●${f.changes}`,
      tone: "warn",
      title: t("projects.git.changes", { n: String(f.changes) }),
    });
  }
  if (!compact && f.upstream && !ahead && !behind && !f.changes && !f.op) {
    marks.push({ text: "✓", tone: "ok", title: t("projects.git.synced") });
  }
  return marks;
}

export type BoardClaudeRef = {
  cardId: string;
  tabId: string;
  cwd: string;
  title: string;
  sessionId: string;
  agentStatus?: string;
  /** Codex / Gemini card; Claude when absent. */
  agent?: "codex" | "gemini" | "cursor" | "opencode" | "acp";
};

export type TranscriptAgent = "claude" | "codex" | "gemini" | "cursor";
/** An ACP agent has a card while it works, but no conversation file of its own to list. */
type RailAgent = TranscriptAgent | "opencode" | "acp";

export type ClaudeTranscriptRow = {
  agent: TranscriptAgent;
  id: string;
  cwd: string;
  title: string;
  at: number;
  onBoard: boolean;
};

export type ProjectsRailApi = {
  listClaudeProjects: (input?: {
    extraCwds?: string[];
  }) => Promise<{ folders: ProjectFolder[] }>;
  listClaudeTranscripts: () => Promise<{ sessions: ClaudeTranscriptRow[] }>;
  deleteClaudeTranscript: (
    sessionId: string,
    agent?: TranscriptAgent
  ) => Promise<{ ok: true; path: string } | { error: string }>;
  forgetClaudeProject: (
    folderPath: string
  ) => Promise<{ ok: true; removed: string[] } | { error: string }>;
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
  resolveGitRoot: (cwd: string) => Promise<{ root: string | null }>;
};

export type ProjectsRailHandlers = {
  getBoardClaudeCards: () => BoardClaudeRef[];
  openClaudeAt: (cwd: string, opts?: { title?: string }) => void | Promise<void>;
  focusClaudeCard: (cardId: string) => void;
  openClaudeResume: (input: {
    cwd: string;
    sessionId: string;
    title: string;
    /** Codex / Gemini chat; Claude when omitted. */
    agent?: "codex" | "gemini" | "cursor";
  }) => void | Promise<void>;
  /** Start a brand-new Claude session (folder pick + detect). */
  openClaudeNew?: () => void | Promise<void>;
  /** Folder row ⋯ → new Codex / Gemini card in that folder. */
  openAgentAt?: (agent: "codex" | "gemini" | "cursor", cwd: string) => void | Promise<void>;
  /** Claude menu → new Codex / Gemini CLI card. */
  openAgentNew?: (agent: "codex" | "gemini" | "cursor") => void | Promise<void>;
  /** Show MCP servers Claude would load in this folder (null = user scope). */
  openMcp?: (cwd: string | null) => void;
  /** Open the Git drawer on this folder's repository. */
  openGit?: (cwd: string) => void;
  /** Folders (with git state) were re-read. */
  onFoldersChange?: (folders: ProjectFolder[]) => void;
  pickDirectory: () => Promise<string | null>;
  showToast: (
    message: string,
    kind?: "info" | "ok" | "error",
    opts?: { detail?: string; ms?: number }
  ) => void;
  onActiveCwdChange?: (cwd: string | null) => void;
};

function basenamePath(p: string): string {
  const parts = p.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || p;
}

function samePath(a: string, b: string): boolean {
  return a.replace(/\\/g, "/").toLowerCase() === b.replace(/\\/g, "/").toLowerCase();
}

function agoLabel(ms: number): string {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return t("projects.ago.justNow");
  if (min < 60) return t("projects.ago.minutes", { n: String(min) });
  if (min < 1440)
    return t("projects.ago.hours", { n: String(Math.round(min / 60)) });
  return t("projects.ago.days", { n: String(Math.round(min / 1440)) });
}

const AGENT_NAMES: Record<RailAgent, string> = {
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
  cursor: "Cursor",
  opencode: "OpenCode",
  acp: "ACP",
};
const AGENT_FILTER_KEY = "drift.pastSessions.filter";
/** Past chats shown under a folder before "Show N more" (open cards come first). */
const RECENT_ROWS = 5;
/** Past chats on disk are re-read at most this often for the sidebar. */
const RECENT_TTL_MS = 60_000;

export type RecentItem =
  | { kind: "card"; agent: RailAgent; title: string; cardId: string; status?: string }
  | { kind: "chat"; agent: TranscriptAgent; title: string; row: ClaudeTranscriptRow };

/**
 * Sidebar lines for one folder: its open cards, then its newest past chats
 * that are not on the board. A card still titled after the folder shows its
 * chat's first prompt, or the agent's name.
 */
export function recentForFolder(
  folder: string | string[],
  cards: BoardClaudeRef[],
  chats: ClaudeTranscriptRow[],
  max = RECENT_ROWS
): { items: RecentItem[]; total: number } {
  const same = (a: string, b: string) =>
    a.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() ===
    b.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  // A repo's worktrees count as the repo: pass every path.
  const paths = Array.isArray(folder) ? folder : [folder];
  const inFolder = (p: string) => paths.some((f) => same(p, f));
  const here = chats.filter((c) => inFolder(c.cwd)).sort((a, b) => b.at - a.at);
  const bySession = new Map(here.map((c) => [c.id.toLowerCase(), c]));
  const names = new Set(paths.map((p) => p.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || p));
  const items: RecentItem[] = cards
    .filter((c) => inFolder(c.cwd))
    .map((c) => {
      const agent: RailAgent = c.agent ?? "claude";
      const chat = c.sessionId ? bySession.get(c.sessionId.toLowerCase()) : undefined;
      // "" = no prompt yet; the sidebar labels it "New chat".
      const title = c.title && !names.has(c.title) ? c.title : chat?.title || "";
      return { kind: "card" as const, agent, title, cardId: c.cardId, status: c.agentStatus };
    });
  const onBoard = new Set(cards.map((c) => c.sessionId?.toLowerCase()).filter(Boolean));
  for (const row of here) {
    if (items.length >= max) break;
    if (onBoard.has(row.id.toLowerCase())) continue;
    items.push({ kind: "chat", agent: row.agent, title: row.title, row });
  }
  return { items, total: here.length };
}

/**
 * A chat title for display: dropped files (file:///…/shot.png) show as their
 * name, and pasted-image markers ([Image #1]) are dropped so the words show.
 */
export function displayTitle(title: string): string {
  const s = title
    .replace(/file:\/\/\/?\S*?\/([^\s/]+)(?=\s|$)/g, "$1")
    .replace(/\[Image #\d+\]\s*/g, "")
    .trim();
  return s || title.trim();
}

function readAgentFilter(): TranscriptAgent | "all" {
  try {
    const v = localStorage.getItem(AGENT_FILTER_KEY);
    if (v === "claude" || v === "codex" || v === "gemini") return v;
  } catch {
    /* storage blocked */
  }
  return "all";
}

const WT_SCOPE_KEY = "drift.sidebar.worktreeScope";

function readWtScope(): Map<string, string> {
  try {
    const raw = localStorage.getItem(WT_SCOPE_KEY);
    return new Map(raw ? (Object.entries(JSON.parse(raw)) as Array<[string, string]>) : []);
  } catch {
    return new Map();
  }
}

function saveWtScope(m: Map<string, string>): void {
  try {
    localStorage.setItem(WT_SCOPE_KEY, JSON.stringify(Object.fromEntries(m)));
  } catch {
    /* storage blocked: the choice just resets */
  }
}

function statusRank(status: string | undefined): number {
  if (status === "waiting") return 3;
  if (status === "running") return 2;
  if (status === "done" || status === "error") return 1;
  return 0;
}

function aggregateStatus(cards: BoardClaudeRef[]): string | null {
  let best: string | null = null;
  let bestRank = -1;
  for (const c of cards) {
    const r = statusRank(c.agentStatus);
    if (r > bestRank) {
      bestRank = r;
      best = c.agentStatus || "idle";
    }
  }
  return best;
}

export function createProjectsRail(
  api: ProjectsRailApi,
  handlers: ProjectsRailHandlers
) {
  const railEl = document.getElementById("claude-projects-rail");
  const formEl = document.getElementById("claude-wt-form") as HTMLFormElement | null;
  const searchEl = document.getElementById("proj-search") as HTMLInputElement | null;

  let folders: ProjectFolder[] = [];
  let activeCwd: string | null = null;
  /** Highlight only while a card at activeCwd has focus; cwd stays for New Claude. */
  let activeShown = false;
  let highlightCwd: string | null = null;
  let highlightTimer = 0;
  let wtRepo: string | null = null;
  /** Past chats of every agent (sidebar chat lists). */
  let recentChats: ClaudeTranscriptRow[] = [];
  let recentLoadedAt = 0;
  let recentLoading: Promise<void> | null = null;
  let agentFilter: TranscriptAgent | "all" = readAgentFilter();
  /** Sidebar search text. */
  let query = "";
  /** Folders listing every chat, not just the newest few. */
  const showAll = new Set<string>();
  /** The selected folder's chat list was folded by clicking the folder again. */
  let chatsFolded = false;
  /** "Other folders" (no chats, no cards) unfolded at the bottom. */
  let otherOpen = false;
  /** Per repo: which workspace's chats to list ("all", or a folder path). */
  const wtScope = readWtScope();
  let refreshTimer = 0;

  function setActiveShown(on: boolean): void {
    if (activeShown === on) return;
    activeShown = on;
    render();
  }

  function setActiveCwd(cwd: string | null): void {
    if (cwd == null && activeCwd == null) return;
    if (cwd && activeCwd && samePath(cwd, activeCwd)) {
      setActiveShown(true);
      return;
    }
    activeCwd = cwd;
    activeShown = cwd != null;
    handlers.onActiveCwdChange?.(cwd);
    render();
    if (!cwd || !railEl) return;
    for (const row of railEl.querySelectorAll(".claude-proj-row")) {
      const el = row as HTMLElement;
      if (el.dataset.path && samePath(el.dataset.path, cwd)) {
        el.scrollIntoView({ block: "nearest" });
        break;
      }
    }
  }

  function getActiveCwd(): string | null {
    return activeCwd;
  }

  /** Worktrees of a repo folder (shown as part of it, not as rows). */
  function worktreesOf(f: ProjectFolder): ProjectFolder[] {
    return f.worktreeOf ? [] : folders.filter((w) => w.worktreeOf && samePath(w.worktreeOf, f.path));
  }

  /** The folder's own path plus its worktrees'. */
  function pathsOf(f: ProjectFolder): string[] {
    return [f.path, ...worktreesOf(f).map((w) => w.path)];
  }

  /** Branch of the worktree a path is in, when it is one. */
  function worktreeBranch(p: string): string | null {
    const w = folders.find((f) => f.worktreeOf && samePath(f.path, p));
    return w ? w.branch || basenamePath(w.path) : null;
  }

  function cardsAt(p: string): BoardClaudeRef[] {
    return handlers.getBoardClaudeCards().filter((c) => samePath(c.cwd, p));
  }

  function scheduleRefresh(delayMs = 200): void {
    if (refreshTimer) return;
    refreshTimer = window.setTimeout(() => {
      refreshTimer = 0;
      void refresh();
    }, delayMs);
  }

  let refreshing: Promise<void> | null = null;
  let refreshAgain = false;

  /**
   * Folders only Codex / Gemini worked in are not Claude projects: list them
   * too (last 30 days, not temp dirs) so their chats have a place.
   */
  function agentChatFolders(): string[] {
    const since = Date.now() - 30 * 86_400_000;
    const out = new Map<string, string>();
    for (const c of recentChats) {
      if (c.agent === "claude" || !c.cwd || c.at < since) continue;
      if (/^\/(private\/)?(tmp|var\/folders)\//.test(c.cwd)) continue;
      out.set(c.cwd.toLowerCase(), c.cwd);
    }
    return [...out.values()];
  }

  function loadRecentChats(force = false): void {
    if (recentLoading) return;
    if (!force && Date.now() - recentLoadedAt < RECENT_TTL_MS) return;
    recentLoading = (async () => {
      try {
        const res = await api.listClaudeTranscripts();
        recentChats = res.sessions || [];
      } catch {
        /* keep the last list */
      }
      recentLoadedAt = Date.now();
      recentLoading = null;
      if (agentChatFolders().some((p) => !folders.some((f) => samePath(f.path, p)))) scheduleRefresh();
      render();
    })();
  }

  async function refresh(): Promise<void> {
    if (!railEl) return;
    loadRecentChats();
    // One git sweep at a time; a request during a sweep runs once after it.
    if (refreshing) {
      refreshAgain = true;
      return refreshing;
    }
    refreshing = (async () => {
      do {
        refreshAgain = false;
        const extra = [...handlers.getBoardClaudeCards().map((c) => c.cwd), ...agentChatFolders()];
        try {
          const res = await api.listClaudeProjects({ extraCwds: extra });
          folders = res.folders || [];
        } catch {
          folders = [];
        }
        render();
        handlers.onFoldersChange?.(folders);
      } while (refreshAgain);
    })();
    try {
      await refreshing;
    } finally {
      refreshing = null;
    }
  }

  function openWorktreeForm(repo: string): void {
    if (!formEl) return;
    wtRepo = repo;
    formEl.classList.remove("hidden");
    const repoLabel = formEl.querySelector("[data-wt-repo]") as HTMLElement | null;
    const errEl = formEl.querySelector("[data-wt-error]") as HTMLElement | null;
    const branchInput = formEl.querySelector(
      "[data-wt-branch]"
    ) as HTMLInputElement | null;
    const baseSelect = formEl.querySelector(
      "[data-wt-base]"
    ) as HTMLSelectElement | null;
    const previewEl = formEl.querySelector(
      "[data-wt-preview]"
    ) as HTMLElement | null;
    if (repoLabel) {
      repoLabel.textContent = t("projects.worktree.addTo", {
        name: basenamePath(repo),
      });
    }
    if (errEl) errEl.textContent = "";
    if (branchInput) branchInput.value = "";
    if (previewEl) previewEl.textContent = "";
    void (async () => {
      if (!baseSelect) return;
      baseSelect.replaceChildren();
      const headOpt = document.createElement("option");
      headOpt.value = "HEAD";
      headOpt.textContent = "HEAD";
      baseSelect.append(headOpt);
      const { branches, current } = await api.listGitBranches(repo);
      for (const b of branches) {
        const opt = document.createElement("option");
        opt.value = b;
        opt.textContent = b;
        if (current && b === current) opt.selected = true;
        baseSelect.append(opt);
      }
      if (!current) baseSelect.value = "HEAD";
    })();
    branchInput?.focus();
    void updatePreview();
  }

  function closeWorktreeForm(): void {
    wtRepo = null;
    formEl?.classList.add("hidden");
  }

  async function updatePreview(): Promise<void> {
    if (!formEl || !wtRepo) return;
    const branchInput = formEl.querySelector(
      "[data-wt-branch]"
    ) as HTMLInputElement | null;
    const previewEl = formEl.querySelector(
      "[data-wt-preview]"
    ) as HTMLElement | null;
    const branch = branchInput?.value.trim() || "";
    if (!previewEl) return;
    if (!branch) {
      previewEl.textContent = "";
      return;
    }
    const res = await api.previewWorktree({ repo: wtRepo, branch });
    if ("error" in res) {
      previewEl.textContent = res.error;
      previewEl.classList.add("is-error");
    } else {
      previewEl.textContent = res.path;
      previewEl.classList.remove("is-error");
    }
  }

  async function submitWorktree(e: Event): Promise<void> {
    e.preventDefault();
    if (!formEl || !wtRepo) return;
    const branchInput = formEl.querySelector(
      "[data-wt-branch]"
    ) as HTMLInputElement | null;
    const baseSelect = formEl.querySelector(
      "[data-wt-base]"
    ) as HTMLSelectElement | null;
    const errEl = formEl.querySelector("[data-wt-error]") as HTMLElement | null;
    const submitBtn = formEl.querySelector(
      "[data-wt-submit]"
    ) as HTMLButtonElement | null;
    const branch = branchInput?.value.trim() || "";
    if (!branch) return;
    if (errEl) errEl.textContent = "";
    if (submitBtn) submitBtn.disabled = true;
    const res = await api.addWorktree({
      repo: wtRepo,
      branch,
      baseRef: baseSelect?.value || "HEAD",
    });
    if (submitBtn) submitBtn.disabled = false;
    if ("error" in res) {
      if (errEl) errEl.textContent = res.error;
      handlers.showToast(t("projects.worktree.fail"), "error", {
        detail: res.error,
        ms: 7000,
      });
      return;
    }
    closeWorktreeForm();
    setActiveCwd(res.path);
    await refresh();
    await handlers.openClaudeAt(res.path);
  }

  async function removeWt(path: string): Promise<void> {
    const ok = await askFsConfirm({
      title: t("projects.worktree.removeTitle"),
      body: t("projects.worktree.removeBody", { path }),
      okLabel: t("projects.worktree.remove"),
      cancelLabel: t("files.dialogCancel"),
      danger: true,
    });
    if (!ok) return;
    const res = await api.removeWorktree(path);
    if ("error" in res) {
      handlers.showToast(t("projects.worktree.removeFail"), "error", {
        detail: res.error,
        ms: 7000,
      });
      return;
    }
    if (activeCwd && samePath(activeCwd, path)) setActiveCwd(null);
    await refresh();
  }

  async function forgetFolder(f: ProjectFolder): Promise<void> {
    const ok = await askFsConfirm({
      title: t("projects.forgetTitle"),
      body: t("projects.forgetBody", {
        name: basenamePath(f.path),
        path: f.path,
      }),
      okLabel: t("projects.forget"),
      cancelLabel: t("files.dialogCancel"),
      danger: false,
    });
    if (!ok) return;
    const res = await api.forgetClaudeProject(f.path);
    if ("error" in res) {
      handlers.showToast(t("projects.forgetFail"), "error", {
        detail: res.error,
        ms: 7000,
      });
      return;
    }
    if (activeCwd && samePath(activeCwd, f.path)) setActiveCwd(null);
    handlers.showToast(t("projects.forgetOk", { name: basenamePath(f.path) }), "ok");
    await refresh();
  }

  let rowPopover: HTMLElement | null = null;
  function closeRowPopover(): void {
    rowPopover?.remove();
    rowPopover = null;
    document.removeEventListener("pointerdown", onPopoverOutside, true);
    document.removeEventListener("keydown", onPopoverKey, true);
  }
  function onPopoverOutside(e: Event): void {
    if (rowPopover && !rowPopover.contains(e.target as Node)) closeRowPopover();
  }
  function onPopoverKey(e: KeyboardEvent): void {
    if (e.key === "Escape") closeRowPopover();
  }
  function openRowPopover(
    anchor: HTMLElement,
    items: { label: string; icon: string; danger?: boolean; sep?: boolean; run: () => void }[]
  ): void {
    const wasOpen = rowPopover !== null;
    closeRowPopover();
    if (wasOpen) return;
    const pop = document.createElement("div");
    pop.className = "claude-proj-menu";
    pop.setAttribute("role", "menu");
    for (const it of items) {
      if (it.sep && pop.childElementCount) {
        const sep = document.createElement("div");
        sep.className = "claude-proj-menu-sep";
        sep.setAttribute("role", "separator");
        pop.append(sep);
      }
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "menuitem");
      if (it.danger) b.classList.add("is-danger");
      b.innerHTML = `${it.icon}<span></span>`;
      (b.lastElementChild as HTMLElement).textContent = it.label;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        closeRowPopover();
        it.run();
      });
      pop.append(b);
    }
    showRowPopover(anchor, pop);
  }

  /** "+" on a folder row: the three agents side by side, as on the sidebar top. */
  function openAgentPopover(anchor: HTMLElement, cwd: string): void {
    const wasOpen = rowPopover !== null;
    closeRowPopover();
    if (wasOpen) return;
    const pop = document.createElement("div");
    pop.className = "claude-proj-menu claude-proj-agent-menu";
    pop.setAttribute("role", "menu");
    const caption = document.createElement("div");
    caption.className = "board-overflow-caption";
    caption.textContent = t("board.menu.newSession");
    const pick = document.createElement("div");
    pick.className = "agent-pick";
    pick.setAttribute("role", "group");
    const agents = [
      { id: "claude", name: "Claude", title: t("board.menu.openClaude") },
      { id: "codex", name: "Codex", title: t("board.menu.openCodex") },
      { id: "gemini", name: "Gemini", title: t("board.menu.openGemini") },
    ] as const;
    for (const a of agents) {
      if (a.id !== "claude" && !handlers.openAgentAt) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "agent-pick-item";
      b.dataset.agent = a.id;
      b.setAttribute("role", "menuitem");
      b.title = a.title;
      b.innerHTML = `<span class="agent-pick-ico crew-ch" data-s="calm" aria-hidden="true">${mascotSvg(a.id)}</span><span>${a.name}</span>`;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        closeRowPopover();
        setActiveCwd(cwd);
        if (a.id === "claude") void handlers.openClaudeAt(cwd);
        else void handlers.openAgentAt?.(a.id, cwd);
      });
      pick.append(b);
    }
    pop.append(caption, pick);
    showRowPopover(anchor, pop);
  }

  function showRowPopover(anchor: HTMLElement, pop: HTMLElement): void {
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    pop.style.left = `${Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))}px`;
    const below = r.bottom + 4;
    pop.style.top = `${below + h > window.innerHeight - 8 ? r.top - h - 4 : below}px`;
    rowPopover = pop;
    document.addEventListener("pointerdown", onPopoverOutside, true);
    document.addEventListener("keydown", onPopoverKey, true);
  }

  function renderRow(
    f: ProjectFolder,
    label: string,
    badge: string | null,
    repoForWt: string | null
  ): HTMLElement {
    const sessions = pathsOf(f).flatMap((p) => cardsAt(p));
    const row = document.createElement("div");
    row.className = "claude-proj-row";
    row.tabIndex = 0;
    row.dataset.path = f.path;
    row.title = f.path;
    if (activeShown && activeCwd && samePath(activeCwd, f.path)) {
      row.classList.add("is-active");
    }
    if (highlightCwd && samePath(highlightCwd, f.path)) {
      row.classList.add("is-flash");
    }
    const st = aggregateStatus(sessions);
    if (st) row.classList.add(`st-${st}`);

    const top = document.createElement("div");
    top.className = "claude-proj-row-top";

    const main = document.createElement("div");
    main.className = "claude-proj-main";
    const line = document.createElement("div");
    line.className = "claude-proj-line";
    const name = document.createElement("span");
    name.className = "claude-proj-name";
    name.textContent = label;
    line.append(name);
    if (badge) {
      const b = document.createElement("span");
      b.className = "claude-proj-badge";
      b.textContent = badge;
      line.append(b);
    }
    main.append(line);

    // Branch and changes live on each card's branch chip: cards in one folder
    // can be on different branches, so the folder row doesn't claim one.

    const actions = document.createElement("div");
    actions.className = "claude-proj-actions";

    // "+" starts a session (any agent); "⋯" holds the folder's tools.
    type MenuItem = { label: string; icon: string; danger?: boolean; sep?: boolean; run: () => void };
    const menuItems: MenuItem[] = [];
    // Git lives on the cards (branch chip); here only for folders with no card open.
    if (handlers.openGit && f.branch) {
      menuItems.push({
        label: t("git.open"),
        icon: icons.gitGraph(13),
        run: () => handlers.openGit?.(f.path),
      });
    }
    if (repoForWt) {
      menuItems.push({
        label: t("projects.worktree.add"),
        icon: icons.gitBranch(13),
        run: () => openWorktreeForm(repoForWt),
      });
    }
    if (handlers.openMcp) {
      menuItems.push({
        label: t("mcp.openForFolder"),
        icon: icons.server(13),
        run: () => {
          setActiveCwd(f.path);
          handlers.openMcp?.(f.path);
        },
      });
    }
    worktreesOf(f).forEach((w, i) => {
      menuItems.push({
        label: t("projects.worktree.removeNamed", { name: w.branch || basenamePath(w.path) }),
        icon: icons.gitBranch(13),
        danger: true,
        sep: i === 0,
        run: () => void removeWt(w.path),
      });
    });
    if (f.worktreeOf) {
      menuItems.push({
        label: t("projects.worktree.remove"),
        icon: icons.trash(13),
        danger: true,
        sep: true,
        run: () => void removeWt(f.path),
      });
    } else if (f.listedInClaude) {
      menuItems.push({
        label: t("projects.forget"),
        icon: icons.close(13),
        danger: true,
        sep: true,
        run: () => void forgetFolder(f),
      });
    }

    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "icon ghost claude-proj-action";
    openBtn.title = t("board.menu.newSession");
    openBtn.setAttribute("aria-label", t("board.menu.newSession"));
    openBtn.setAttribute("aria-haspopup", "menu");
    openBtn.innerHTML = icons.plus(14);
    openBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openAgentPopover(openBtn, f.path);
    });
    actions.append(openBtn);

    if (menuItems.length) {
      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "icon ghost claude-proj-action";
      moreBtn.title = t("projects.import.more");
      moreBtn.setAttribute("aria-label", t("projects.import.more"));
      moreBtn.setAttribute("aria-haspopup", "menu");
      moreBtn.innerHTML = icons.more(14);
      moreBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openRowPopover(moreBtn, menuItems);
      });
      actions.append(moreBtn);
    }

    top.append(main, actions);
    row.append(top);

    const selected = Boolean(activeCwd && samePath(activeCwd, f.path));
    const searching = Boolean(query.trim());
    const chatsBox = searching || (selected && !chatsFolded) ? renderChats(f, sessions) : null;
    if (chatsBox) row.append(chatsBox);
    else if (sessions.length) {
      // Other folders: how many cards are open there; a dot only while one is busy.
      const pill = document.createElement("span");
      pill.className = "claude-proj-cards";
      pill.title = t("projects.cards.title", { n: String(sessions.length) });
      const busy = sessions.find((s) => s.agentStatus === "waiting") ?? sessions.find((s) => s.agentStatus === "running");
      if (busy) {
        const dot = document.createElement("span");
        dot.className = "claude-recent-dot";
        dot.dataset.agent = busy.agent ?? "claude";
        dot.dataset.status = busy.agentStatus;
        pill.append(dot);
      }
      pill.append(t("projects.cards", { n: String(sessions.length) }));
      line.append(pill);
    }

    const pick = () => {
      // Clicking the selected folder again folds / unfolds its chats.
      if (selected) {
        chatsFolded = !chatsFolded;
        render();
        return;
      }
      chatsFolded = false;
      setActiveCwd(f.path);
      if (sessions[0]) handlers.focusClaudeCard(sessions[0].cardId);
    };
    row.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("button")) return;
      pick();
    });
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        pick();
      }
    });

    return row;
  }

  /** Matches the sidebar's search box and agent filter. */
  function chatVisible(c: ClaudeTranscriptRow, q: string, folderHit: boolean): boolean {
    if (agentFilter !== "all" && c.agent !== agentFilter) return false;
    if (!q || folderHit) return true;
    return c.title.toLowerCase().includes(q);
  }

  function folderHit(f: ProjectFolder, q: string): boolean {
    if (!q) return false;
    return [f, ...worktreesOf(f)].some(
      (x) => x.path.toLowerCase().includes(q) || (x.branch ?? "").toLowerCase().includes(q)
    );
  }

  /** While searching: folders with a matching chat or name. */
  function folderVisible(f: ProjectFolder): boolean {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const hit = folderHit(f, q);
    const paths = pathsOf(f);
    return hit || recentChats.some((c) => paths.some((p) => samePath(c.cwd, p)) && chatVisible(c, q, false));
  }

  function chatMenu(anchor: HTMLElement, c: ClaudeTranscriptRow, onBoard: boolean): void {
    openRowPopover(anchor, [
      {
        label: t("projects.import.delete"),
        icon: icons.trash(13),
        danger: true,
        run: () => {
          if (onBoard) handlers.showToast(t("projects.import.deleteOnBoard"), "error");
          else void deleteChat(c);
        },
      },
    ]);
  }

  /** Chats under a folder: open cards first, then past chats (5, then "N more"). */
  /** Chips to pick one workspace of a repo with worktrees (main or a worktree). */
  function renderScopeChips(f: ProjectFolder, scope: string): HTMLElement {
    const chips = document.createElement("div");
    chips.className = "claude-wt-chips";
    chips.setAttribute("role", "radiogroup");
    const options = [
      { id: "all", label: t("projects.import.filterAll"), wt: false },
      { id: f.path, label: f.branch || basenamePath(f.path), wt: false },
      ...worktreesOf(f).map((w) => ({ id: w.path, label: w.branch || basenamePath(w.path), wt: true })),
    ];
    for (const o of options) {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(o.id === scope));
      b.title = o.id === "all" ? f.path : o.id;
      if (o.wt) b.innerHTML = icons.gitBranch(10);
      b.append(o.label);
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        if (o.id === "all") wtScope.delete(f.path.toLowerCase());
        else wtScope.set(f.path.toLowerCase(), o.id);
        saveWtScope(wtScope);
        render();
      });
      chips.append(b);
    }
    return chips;
  }

  function renderChats(f: ProjectFolder, sessions: BoardClaudeRef[]): HTMLElement | null {
    const q = query.trim().toLowerCase();
    const key = f.path.toLowerCase();
    const worktrees = worktreesOf(f);
    // Searching a branch or worktree name narrows to that workspace.
    const rootHit = Boolean(q) && f.path.toLowerCase().includes(q);
    const wtHits = q && !rootHit
      ? worktrees.filter((w) => w.path.toLowerCase().includes(q) || (w.branch ?? "").toLowerCase().includes(q))
      : [];
    const hit = rootHit || wtHits.length > 0;
    const saved = wtScope.get(key);
    const scope =
      worktrees.length && saved && pathsOf(f).some((p) => samePath(p, saved)) ? saved : "all";
    const paths = wtHits.length ? wtHits.map((w) => w.path) : scope === "all" ? pathsOf(f) : [scope];
    const inScope = (p: string) => paths.some((x) => samePath(p, x));
    const chats = recentChats.filter((c) => chatVisible(c, q, hit));
    const cards = sessions.filter(
      (s) => inScope(s.cwd) && (agentFilter === "all" || (s.agent ?? "claude") === agentFilter)
    );
    const limit = showAll.has(key) ? Number.MAX_SAFE_INTEGER : RECENT_ROWS;
    const { items } = recentForFolder(paths, q && !hit ? [] : cards, chats, limit);
    const showChips = worktrees.length > 0 && !wtHits.length;
    if (!items.length && !showChips && !wtHits.length) return null;
    const box = document.createElement("div");
    box.className = "claude-recent";
    if (showChips) box.append(renderScopeChips(f, scope));
    if (!items.length) {
      const none = document.createElement("span");
      none.className = "claude-recent-none";
      none.textContent = t("projects.import.noneMatch");
      box.append(none);
    }
    for (const it of items) {
      const line = document.createElement("div");
      line.className = "claude-recent-line";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "claude-recent-item";
      btn.dataset.agent = it.agent;
      const label = it.title ? displayTitle(it.title) : t("projects.recent.newChat");
      btn.title = `${AGENT_NAMES[it.agent]} · ${label}`;
      const dot = document.createElement("span");
      dot.className = "claude-recent-dot";
      dot.dataset.agent = it.agent;
      const name = document.createElement("span");
      name.className = "claude-recent-title";
      name.textContent = label;
      if (!it.title) name.classList.add("is-new");
      const side = document.createElement("span");
      side.className = "claude-recent-when";
      if (it.kind === "card") {
        if (it.status) dot.dataset.status = it.status;
        btn.classList.add("is-card");
        // Open cards say something only when it matters: busy or waiting on you.
        side.textContent =
          it.status === "running"
            ? t("projects.recent.running")
            : it.status === "waiting"
              ? t("projects.recent.waiting")
              : "";
        if (it.status === "waiting") side.classList.add("is-waiting");
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          handlers.focusClaudeCard(it.cardId);
        });
        btn.append(dot, name, side);
        line.append(btn);
      } else {
        const branch = worktreeBranch(it.row.cwd);
        if (branch) {
          // Chat from one of the repo's worktrees: a small branch mark.
          name.insertAdjacentHTML("afterbegin", `<span class="claude-recent-wt" aria-hidden="true">${icons.gitBranch(11)}</span>`);
          btn.title = `${AGENT_NAMES[it.agent]} · ${branch} · ${label}`;
        }
        side.textContent = agoLabel(it.row.at);
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          void openChat(it.row);
        });
        btn.append(dot, name, side);
        const more = document.createElement("button");
        more.type = "button";
        more.className = "icon ghost claude-recent-more";
        more.title = t("projects.import.more");
        more.setAttribute("aria-label", t("projects.import.more"));
        more.setAttribute("aria-haspopup", "menu");
        more.innerHTML = icons.more(13);
        const row = it.row;
        more.addEventListener("click", (e) => {
          e.stopPropagation();
          chatMenu(more, row, false);
        });
        line.append(btn, more);
      }
      box.append(line);
    }
    // Chats of this folder not listed yet (ones open on the board are cards above).
    const onBoard = new Set(sessions.map((s) => s.sessionId?.toLowerCase()).filter(Boolean));
    const notOnBoard = chats.filter(
      (c) => paths.some((p) => samePath(c.cwd, p)) && !onBoard.has(c.id.toLowerCase())
    ).length;
    const rest = notOnBoard - items.filter((i) => i.kind === "chat").length;
    if (rest > 0) {
      const all = document.createElement("button");
      all.type = "button";
      all.className = "claude-recent-all";
      all.textContent = t("projects.import.showMore", { n: String(rest) });
      all.addEventListener("click", (e) => {
        e.stopPropagation();
        showAll.add(key);
        render();
      });
      box.append(all);
    }
    return box;
  }

  function render(): void {
    if (!railEl) return;
    const roots = folders.filter((f) => !f.worktreeOf);
    const groups: HTMLElement[] = [];
    const searching = Boolean(query.trim());

    // Folders you actually work in: a past chat, an open card, or selected.
    const isActive = (f: ProjectFolder): boolean =>
      pathsOf(f).some(
        (p) =>
          Boolean(activeCwd && samePath(activeCwd, p)) ||
          cardsAt(p).length > 0 ||
          recentChats.some((c) => samePath(c.cwd, p))
      );
    // One row per repo; its worktrees' chats and cards are listed under it.
    const pushGroup = (root: ProjectFolder): void => {
      if (searching && !folderVisible(root)) return;
      const section = document.createElement("section");
      section.className = "claude-proj-group";
      section.append(renderRow(root, basenamePath(root.path), null, root.path));
      groups.push(section);
    };
    const activeRoots = searching ? roots : roots.filter(isActive);
    const otherRoots = searching ? [] : roots.filter((r) => !isActive(r));
    activeRoots.forEach((r) => pushGroup(r));
    if (otherRoots.length) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "claude-proj-other";
      toggle.setAttribute("aria-expanded", String(otherOpen));
      toggle.innerHTML = `<span class="claude-proj-chev" aria-hidden="true">${icons.chevronRight(10)}</span><span></span>`;
      (toggle.lastElementChild as HTMLElement).textContent = t("projects.other", { n: String(otherRoots.length) });
      toggle.addEventListener("click", () => {
        otherOpen = !otherOpen;
        render();
      });
      groups.push(toggle);
      if (otherOpen) otherRoots.forEach((r) => pushGroup(r));
    }

    // Folders that are worktrees of unknown roots
    const orphanWts = folders.filter(
      (f) =>
        f.worktreeOf &&
        !roots.some((r) => samePath(r.path, f.worktreeOf!)) &&
        (!searching || folderVisible(f))
    );
    if (orphanWts.length) {
      const section = document.createElement("section");
      section.className = "claude-proj-group";
      for (const f of orphanWts) {
        section.append(
          renderRow(
            f,
            f.branch || basenamePath(f.path),
            t("projects.badge.worktree"),
            f.worktreeOf || null
          )
        );
      }
      groups.push(section);
    }

    if (!groups.length) {
      const empty = document.createElement("p");
      empty.className = "claude-proj-empty";
      empty.textContent = searching ? t("projects.import.noneMatch") : t("projects.empty");
      railEl.replaceChildren(empty);
      return;
    }
    railEl.replaceChildren(...groups);

    if (highlightCwd) {
      const rows = railEl.querySelectorAll(".claude-proj-row");
      for (const row of rows) {
        const el = row as HTMLElement;
        if (el.dataset.path && samePath(el.dataset.path, highlightCwd)) {
          el.scrollIntoView({ block: "nearest" });
          break;
        }
      }
    }
  }

  function highlightPath(cwd: string): void {
    highlightCwd = cwd;
    setActiveCwd(cwd);
    render();
    if (highlightTimer) window.clearTimeout(highlightTimer);
    highlightTimer = window.setTimeout(() => {
      highlightCwd = null;
      render();
    }, 1600);
  }

  async function deleteChat(s: ClaudeTranscriptRow): Promise<void> {
    if (s.onBoard) {
      handlers.showToast(t("projects.import.deleteOnBoard"), "error");
      return;
    }
    const ok = await askFsConfirm({
      title: t("projects.import.deleteTitle"),
      body: t("projects.import.deleteBody", { title: s.title, agent: AGENT_NAMES[s.agent] }),
      okLabel: t("projects.import.delete"),
      cancelLabel: t("files.dialogCancel"),
      danger: true,
    });
    if (!ok) return;
    const res = await api.deleteClaudeTranscript(s.id, s.agent);
    if ("error" in res) {
      handlers.showToast(t("projects.import.deleteFail"), "error", {
        detail: res.error,
        ms: 7000,
      });
      return;
    }
    recentChats = recentChats.filter((row) => !(row.id === s.id && row.agent === s.agent));
    render();
  }

  async function openChat(s: ClaudeTranscriptRow): Promise<void> {
    const onBoard = handlers
      .getBoardClaudeCards()
      .find((c) => c.sessionId.toLowerCase() === s.id.toLowerCase());
    if (onBoard) {
      handlers.focusClaudeCard(onBoard.cardId);
      return;
    }
    let cwd = s.cwd;
    if (!cwd) {
      cwd = (await handlers.pickDirectory()) || "";
      if (!cwd) return;
    }
    setActiveCwd(cwd);
    await handlers.openClaudeResume({
      cwd,
      sessionId: s.id,
      title: s.title,
      agent: s.agent === "claude" ? undefined : s.agent,
    });
  }

  /** Open worktree form for a card cwd (resolves git root). */
  async function openWorktreeForCwd(cwd: string): Promise<void> {
    const { root } = await api.resolveGitRoot(cwd);
    if (!root) {
      handlers.showToast(t("projects.worktree.notGit"), "error");
      return;
    }
    openWorktreeForm(root);
  }

  // Wire form once
  if (formEl) {
    formEl.addEventListener("submit", (e) => void submitWorktree(e));
    formEl
      .querySelector("[data-wt-cancel]")
      ?.addEventListener("click", () => closeWorktreeForm());
    formEl
      .querySelector("[data-wt-branch]")
      ?.addEventListener("input", () => void updatePreview());
  }
  searchEl?.addEventListener("input", () => {
    query = searchEl.value;
    loadRecentChats();
    render();
  });
  searchEl?.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && searchEl.value) {
      e.stopPropagation();
      searchEl.value = "";
      query = "";
      render();
    }
  });
  function syncFilter(): void {
    for (const btn of document.querySelectorAll<HTMLButtonElement>("#proj-filter [data-agent-filter]")) {
      btn.setAttribute("aria-checked", String(btn.dataset.agentFilter === agentFilter));
    }
  }
  syncFilter();
  for (const btn of document.querySelectorAll<HTMLButtonElement>("#proj-filter [data-agent-filter]")) {
    btn.addEventListener("click", () => {
      const v = btn.dataset.agentFilter;
      agentFilter = v === "claude" || v === "codex" || v === "gemini" ? v : "all";
      try {
        localStorage.setItem(AGENT_FILTER_KEY, agentFilter);
      } catch {
        /* storage blocked */
      }
      syncFilter();
      render();
    });
  }
  document.getElementById("btn-claude-new")?.addEventListener("click", () => {
    void handlers.openClaudeNew?.();
  });
  for (const agent of ["codex", "gemini"] as const) {
    document.getElementById(`btn-agent-${agent}`)?.addEventListener("click", () => {
      void handlers.openAgentNew?.(agent);
    });
  }
  document
    .getElementById("btn-refresh-projects")
    ?.addEventListener("click", () => void refresh());
  return {
    refresh,
    scheduleRefresh,
    getActiveCwd,
    setActiveCwd,
    setActiveShown,
    highlightPath,
    openWorktreeForCwd,
  };
}

export type ProjectsRailController = ReturnType<typeof createProjectsRail>;
