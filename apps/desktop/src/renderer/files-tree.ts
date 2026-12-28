import { icons } from "./icons.js";
import { fileIconSvg, folderIconSvg } from "./file-icons.js";
import { t } from "./i18n.js";
import { showToast } from "./toast.js";
import { copyText } from "./clipboard.js";

export type FsEntry = {
  name: string;
  path: string;
  kind: "dir" | "file";
  size?: number;
};

export type ListDirResult = {
  path: string;
  entries: FsEntry[];
  home?: string;
  error?: string;
};

type ListDir = (dirPath?: string) => Promise<ListDirResult>;

type PaneScope = "local" | "server";

type ImportResult = { error?: string } | void;

export type TransferProgress = {
  transferId: string;
  percent: number;
  transferred: number;
  total: number;
  currentName?: string;
};

type PaneCallbacks = {
  listDir: ListDir;
  onOpenDir: (dirPath: string) => void | Promise<void>;
  onInsertPath: (filePath: string) => void | Promise<void>;
  onOpenFile?: (filePath: string) => void | Promise<void>;
  /** Open the current directory in the OS file manager (local only). */
  onOpenFolder?: (dirPath: string) => void | Promise<void>;
  resolveDropPaths?: (files: File[]) => string[];
  onImportFiles?: (
    destDir: string,
    sources: string[],
    transferId: string
  ) => Promise<ImportResult>;
  pickDownloadDir?: () => Promise<string | null>;
  onDownloadPaths?: (
    sources: string[],
    destDir: string,
    transferId: string
  ) => Promise<ImportResult>;
  onRenamePath?: (
    fromPath: string,
    toPath: string
  ) => Promise<ImportResult>;
  onDeletePath?: (targetPath: string) => Promise<ImportResult>;
  /** 우클릭 메뉴에 덧붙일 항목 (예: .md → 수신함으로 보내기) */
  menuExtras?: (target: { path: string; kind: "file" | "dir" }) => Array<{ label: string; run: () => void }>;
  onTransferProgress?: (
    cb: (payload: TransferProgress) => void
  ) => () => void;
  /** i18n keys differ slightly for local copy vs SSH upload */
  importBusyKey?: string;
  importOkKey?: string;
  importFailKey?: string;
  downloadBusyKey?: string;
  downloadOkKey?: string;
  downloadFailKey?: string;
};

function hasFilePayload(dt: DataTransfer | null): boolean {
  if (!dt) return false;
  if (dt.files && dt.files.length > 0) return true;
  return Array.from(dt.types || []).some(
    (t) => t === "Files" || t === "public.file-url" || t === "text/uri-list"
  );
}

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0 B";
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"] as const;
  let v = n;
  let i = -1;
  do {
    v /= 1024;
    i += 1;
  } while (v >= 1024 && i < units.length - 1);
  const digits = v >= 100 || i === 0 ? 0 : v >= 10 ? 1 : 2;
  return `${v.toFixed(digits)} ${units[i]}`;
}

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatSize(n?: number): string {
  if (n == null || !Number.isFinite(n)) return "";
  if (n < 1000) return `${n} B`;
  if (n < 1000 * 1000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} KB`;
  if (n < 1000 * 1000 * 1000)
    return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0)} MB`;
  return `${(n / 1_000_000_000).toFixed(1)} GB`;
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, "/");
}

function pathBasename(p: string): string {
  const cleaned = normalizePath(p).replace(/\/+$/, "");
  const i = cleaned.lastIndexOf("/");
  return i >= 0 ? cleaned.slice(i + 1) : cleaned;
}

function pathDirname(p: string): string {
  const cleaned = normalizePath(p).replace(/\/+$/, "");
  if (!cleaned || cleaned === "/") return "/";
  // Windows drive root: C: or C:/
  if (/^[A-Za-z]:$/.test(cleaned)) return cleaned + "/";
  const i = cleaned.lastIndexOf("/");
  if (i < 0) return "/";
  if (i === 0) return "/";
  const parent = cleaned.slice(0, i);
  if (/^[A-Za-z]:$/.test(parent)) return parent + "/";
  return parent || "/";
}

function canGoUp(p: string): boolean {
  const cur = normalizePath(p).replace(/\/+$/, "") || "/";
  if (cur === "/" || /^[A-Za-z]:$/.test(cur)) return false;
  const parent = pathDirname(cur);
  const parentNorm = normalizePath(parent).replace(/\/+$/, "") || "/";
  return parentNorm !== cur;
}

type PathCrumb = { label: string; path: string; current: boolean };

function buildBreadcrumbs(absPath: string, home?: string): PathCrumb[] {
  const raw = normalizePath(absPath);
  const cleaned = raw.replace(/\/+$/, "") || "/";
  const h = home ? normalizePath(home).replace(/\/+$/, "") : "";

  const crumbs: PathCrumb[] = [];
  if (h && (cleaned === h || cleaned.startsWith(h + "/"))) {
    crumbs.push({ label: "~", path: h, current: cleaned === h });
    if (cleaned !== h) {
      const rest = cleaned.slice(h.length + 1).split("/").filter(Boolean);
      let acc = h;
      rest.forEach((seg, i) => {
        acc = `${acc}/${seg}`;
        crumbs.push({
          label: seg,
          path: acc,
          current: i === rest.length - 1,
        });
      });
    }
    return crumbs;
  }

  if (/^[A-Za-z]:/.test(cleaned)) {
    const drive = cleaned.slice(0, 2);
    const drivePath = `${drive}/`;
    crumbs.push({
      label: drive,
      path: drivePath,
      current: cleaned === drive || cleaned === drivePath.replace(/\/$/, ""),
    });
    const rest = cleaned.slice(2).replace(/^\//, "").split("/").filter(Boolean);
    let acc = drive;
    rest.forEach((seg, i) => {
      acc = `${acc}/${seg}`;
      crumbs.push({
        label: seg,
        path: acc,
        current: i === rest.length - 1,
      });
    });
    return crumbs;
  }

  crumbs.push({ label: "/", path: "/", current: cleaned === "/" });
  if (cleaned !== "/") {
    const rest = cleaned.replace(/^\//, "").split("/").filter(Boolean);
    let acc = "";
    rest.forEach((seg, i) => {
      acc = `${acc}/${seg}`;
      crumbs.push({
        label: seg,
        path: acc,
        current: i === rest.length - 1,
      });
    });
  }
  return crumbs;
}

function pathJoin(parent: string, name: string): string {
  if (!parent || parent === "/") return `/${name}`.replace(/\/{2,}/g, "/");
  return `${parent.replace(/\/+$/, "")}/${name}`;
}

function newTransferId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `xfer-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

let sharedMenu: HTMLElement | null = null;
let sharedDialog: HTMLElement | null = null;

function hideFsMenu(): void {
  sharedMenu?.classList.add("hidden");
}

function ensureFsMenu(): HTMLElement {
  if (sharedMenu?.isConnected) return sharedMenu;
  sharedMenu = document.createElement("div");
  sharedMenu.className = "fs-menu hidden";
  sharedMenu.setAttribute("role", "menu");
  document.body.append(sharedMenu);
  document.addEventListener("click", () => hideFsMenu());
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") hideFsMenu();
    },
    true
  );
  return sharedMenu;
}

function ensureFsDialog(): HTMLElement {
  if (sharedDialog?.isConnected) return sharedDialog;
  sharedDialog = document.createElement("div");
  sharedDialog.className = "fs-dialog-backdrop hidden";
  sharedDialog.innerHTML = `
    <div class="fs-dialog" role="dialog" aria-modal="true">
      <div class="fs-dialog-title"></div>
      <p class="fs-dialog-body hidden"></p>
      <input class="fs-dialog-input hidden" type="text" autocomplete="off" spellcheck="false" />
      <div class="fs-dialog-actions">
        <button type="button" class="fs-dialog-cancel"></button>
        <button type="button" class="fs-dialog-ok primary"></button>
      </div>
    </div>
  `;
  document.body.append(sharedDialog);
  return sharedDialog;
}

function closeFsDialog(): void {
  sharedDialog?.classList.add("hidden");
}

/** Electron blocks window.prompt / window.confirm — use an in-app dialog. */
export function askFsText(opts: {
  title: string;
  initial: string;
  okLabel: string;
  cancelLabel: string;
}): Promise<string | null> {
  return new Promise((resolve) => {
    const root = ensureFsDialog();
    const titleEl = root.querySelector(".fs-dialog-title") as HTMLElement;
    const bodyEl = root.querySelector(".fs-dialog-body") as HTMLElement;
    const input = root.querySelector(".fs-dialog-input") as HTMLInputElement;
    const cancelBtn = root.querySelector(
      ".fs-dialog-cancel"
    ) as HTMLButtonElement;
    const okBtn = root.querySelector(".fs-dialog-ok") as HTMLButtonElement;
    titleEl.textContent = opts.title;
    bodyEl.classList.add("hidden");
    bodyEl.textContent = "";
    input.classList.remove("hidden");
    input.value = opts.initial;
    cancelBtn.textContent = opts.cancelLabel;
    okBtn.textContent = opts.okLabel;
    okBtn.classList.add("primary");
    okBtn.classList.remove("danger");
    root.classList.remove("hidden");

    const finish = (value: string | null) => {
      cancelBtn.onclick = null;
      okBtn.onclick = null;
      input.onkeydown = null;
      root.onclick = null;
      closeFsDialog();
      resolve(value);
    };

    cancelBtn.onclick = () => finish(null);
    okBtn.onclick = () => finish(input.value);
    input.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        finish(input.value);
      }
      if (e.key === "Escape") {
        e.preventDefault();
        finish(null);
      }
    };
    root.onclick = (e) => {
      if (e.target === root) finish(null);
    };
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  });
}

export function askFsConfirm(opts: {
  title: string;
  body: string;
  okLabel: string;
  cancelLabel: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    const root = ensureFsDialog();
    const titleEl = root.querySelector(".fs-dialog-title") as HTMLElement;
    const bodyEl = root.querySelector(".fs-dialog-body") as HTMLElement;
    const input = root.querySelector(".fs-dialog-input") as HTMLInputElement;
    const cancelBtn = root.querySelector(
      ".fs-dialog-cancel"
    ) as HTMLButtonElement;
    const okBtn = root.querySelector(".fs-dialog-ok") as HTMLButtonElement;
    titleEl.textContent = opts.title;
    bodyEl.classList.remove("hidden");
    bodyEl.textContent = opts.body;
    input.classList.add("hidden");
    cancelBtn.textContent = opts.cancelLabel;
    okBtn.textContent = opts.okLabel;
    okBtn.classList.toggle("danger", Boolean(opts.danger));
    okBtn.classList.toggle("primary", !opts.danger);
    root.classList.remove("hidden");

    const finish = (value: boolean) => {
      cancelBtn.onclick = null;
      okBtn.onclick = null;
      root.onclick = null;
      root.onkeydown = null;
      closeFsDialog();
      resolve(value);
    };

    root.onkeydown = (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    };
    cancelBtn.onclick = () => finish(false);
    okBtn.onclick = () => finish(true);
    root.onclick = (e) => {
      if (e.target === root) finish(false);
    };
    requestAnimationFrame(() => okBtn.focus());
  });
}

type PaneApi = {
  setEnabled: (on: boolean, message?: string) => void;
  clear: () => void;
  setMeta: (label: string) => void;
  setRoot: (rootPath: string) => Promise<void>;
  refresh: () => Promise<void>;
  rootPath: () => string;
  /** Expand ancestors and highlight a file/dir under the pane root. */
  revealPath: (filePath: string, keepRoot?: boolean) => Promise<void>;
  /** Collapse open/closed is remembered per terminal session. */
  setSessionKey: (sessionKey: string | null) => void;
};

function collapseStorageKey(scope: PaneScope, sessionKey: string): string {
  return sessionKey
    ? `drift.files.collapsed.${scope}.${sessionKey}`
    : `drift.files.collapsed.${scope}`;
}

const SHOW_HIDDEN_KEY = "drift.files.showHidden";
const showHiddenListeners = new Set<() => void>();

function readShowHidden(): boolean {
  try {
    return localStorage.getItem(SHOW_HIDDEN_KEY) === "1";
  } catch {
    return false;
  }
}

let showHidden = readShowHidden();

function setShowHidden(on: boolean): void {
  showHidden = on;
  try {
    localStorage.setItem(SHOW_HIDDEN_KEY, on ? "1" : "0");
  } catch {
    /* ignore */
  }
  for (const fn of showHiddenListeners) fn();
}

function isHiddenName(name: string): boolean {
  // .env 계열은 개발자가 자주 여는 파일이라 숨김 토글과 무관하게 항상 보인다.
  if (name === ".env" || name.startsWith(".env.")) return false;
  return name.startsWith(".");
}

function createPane(
  root: HTMLElement,
  scope: PaneScope,
  opts: PaneCallbacks
): PaneApi {
  const headBtn = root.querySelector(
    "[data-collapse-toggle]"
  ) as HTMLButtonElement | null;
  const titleEl = root.querySelector(".files-pane-title") as HTMLElement;
  const hostEl = root.querySelector(".files-pane-host") as HTMLElement;
  const pathEl = root.querySelector(".files-path") as HTMLElement;
  const pathInput = document.createElement("input");
  pathInput.className = "files-path-input hidden";
  pathInput.type = "text";
  pathInput.spellcheck = false;
  pathInput.autocomplete = "off";
  pathInput.setAttribute("aria-label", t("files.pathEdit"));
  pathEl.insertAdjacentElement("afterend", pathInput);
  const backBtn = root.querySelector(
    "[data-path-back]"
  ) as HTMLButtonElement | null;
  const treeEl = root.querySelector(".files-tree") as HTMLElement;
  const emptyEl = root.querySelector(".files-empty") as HTMLElement;
  const refreshBtn = root.querySelector("[data-refresh]") as HTMLButtonElement | null;
  const openFolderBtn = root.querySelector(
    "[data-open-folder]"
  ) as HTMLButtonElement | null;
  const showHiddenBtn = root.querySelector(
    "[data-show-hidden]"
  ) as HTMLButtonElement | null;

  const bodyEl = root.querySelector(".files-pane-body") as HTMLElement | null;
  const expanded = new Set<string>();
  const cache = new Map<string, FsEntry[]>();
  const errors = new Map<string, string>();
  /** In-memory tree expand state per terminal, survives tab switches. */
  const sessionExpanded = new Map<string, string[]>();
  const sessionRoot = new Map<string, string>();
  /** 세션 복원 직후, 같은 루트가 다시 들어오면 펼침을 지우지 않는다. */
  let restoreRoot = "";
  let sessionKey = "";
  let home = "";
  let rootPath = "";
  let enabled = false;
  let emptyMessage = "";
  let metaLabel = "";
  let dragDepth = 0;
  let importing = false;

  const busyKey = opts.importBusyKey ?? "files.dropping";
  const okKey = opts.importOkKey ?? "files.dropOk";
  const failKey = opts.importFailKey ?? "files.dropFail";

  const transferEl = document.createElement("div");
  transferEl.className = "files-transfer hidden";
  transferEl.innerHTML = `
    <div class="files-transfer-meta">
      <span class="files-transfer-label"></span>
    </div>
    <div class="files-transfer-bar" aria-hidden="true">
      <div class="files-transfer-fill"></div>
    </div>
  `;
  const transferLabel = transferEl.querySelector(
    ".files-transfer-label"
  ) as HTMLElement;
  const transferFill = transferEl.querySelector(
    ".files-transfer-fill"
  ) as HTMLElement;
  const pathbarEl = root.querySelector(".files-pathbar");
  if (pathbarEl?.parentElement) {
    pathbarEl.insertAdjacentElement("afterend", transferEl);
  }

  function restoreHostMeta(): void {
    hostEl.textContent = metaLabel;
    hostEl.title = metaLabel;
    hostEl.classList.remove("is-status");
  }

  function showTransferProgress(p: {
    percent: number;
    currentName?: string;
    transferred?: number;
    total?: number;
  }): void {
    const pct = Math.max(0, Math.min(100, Math.round(p.percent)));
    transferEl.classList.remove("hidden");
    transferFill.style.width = `${pct}%`;
    const hasBytes =
      typeof p.transferred === "number" &&
      typeof p.total === "number" &&
      p.total > 0 &&
      // file-count totals from legacy paths are tiny; prefer byte labels
      // when total looks like a byte count (or transferred already grew).
      (p.total >= 1024 || p.transferred >= 1024 || pct > 0);
    let label: string;
    if (hasBytes && p.currentName) {
      label = t("files.progressNamedBytes", {
        percent: String(pct),
        name: p.currentName,
        done: formatBytes(p.transferred!),
        total: formatBytes(p.total!),
      });
    } else if (hasBytes) {
      label = t("files.progressBytes", {
        percent: String(pct),
        done: formatBytes(p.transferred!),
        total: formatBytes(p.total!),
      });
    } else if (p.currentName) {
      label = t("files.progressNamed", {
        percent: String(pct),
        name: p.currentName,
      });
    } else {
      label = t("files.progress", { percent: String(pct) });
    }
    transferLabel.textContent = label;
  }

  function hideTransferProgress(): void {
    transferEl.classList.add("hidden");
    transferFill.style.width = "0%";
    transferLabel.textContent = "";
    restoreHostMeta();
  }

  function clearDirDropTargets(): void {
    root
      .querySelectorAll(".fs-row.drop-target")
      .forEach((el) => el.classList.remove("drop-target"));
  }

  function clearPaneDrop(): void {
    dragDepth = 0;
    bodyEl?.classList.remove("drop-target");
    clearDirDropTargets();
  }

  function destFromPoint(clientX: number, clientY: number): string | null {
    const hit = document.elementFromPoint(clientX, clientY);
    const row = hit?.closest?.(
      '.fs-row[data-kind="dir"]'
    ) as HTMLElement | null;
    if (row?.dataset.path) return row.dataset.path;
    return rootPath || null;
  }

  function readCollapsed(key: string): boolean {
    try {
      return localStorage.getItem(collapseStorageKey(scope, key)) === "1";
    } catch {
      return false;
    }
  }

  function applyCollapsed(on: boolean, persist = true): void {
    root.classList.toggle("collapsed", on);
    if (headBtn) {
      headBtn.title = on ? t("files.expand") : t("files.collapse");
      headBtn.setAttribute("aria-expanded", on ? "false" : "true");
    }
    if (!persist || !sessionKey) return;
    try {
      localStorage.setItem(
        collapseStorageKey(scope, sessionKey),
        on ? "1" : "0"
      );
    } catch {
      /* ignore */
    }
  }

  function setSessionKey(next: string | null): void {
    const key = next || "";
    if (sessionKey && sessionKey !== key) {
      sessionExpanded.set(sessionKey, [...expanded]);
      if (rootPath) sessionRoot.set(sessionKey, rootPath);
    }
    if (key === sessionKey) {
      applyCollapsed(key ? readCollapsed(key) : false, false);
      return;
    }
    sessionKey = key;
    expanded.clear();
    const saved = key ? sessionExpanded.get(key) : undefined;
    if (saved) {
      for (const p of saved) expanded.add(p);
    }
    restoreRoot = (key && sessionRoot.get(key)) || "";
    applyCollapsed(key ? readCollapsed(key) : false, false);
  }

  headBtn?.addEventListener("click", () => {
    applyCollapsed(!root.classList.contains("collapsed"), true);
  });

  function samePath(a: string, b: string): boolean {
    return (
      normalizePath(a).replace(/\/+$/, "") ===
      normalizePath(b).replace(/\/+$/, "")
    );
  }

  function syncUpBtn(): void {
    if (!backBtn) return;
    const canUp = Boolean(enabled && rootPath && canGoUp(rootPath));
    backBtn.disabled = !canUp;
    backBtn.classList.toggle("is-enabled", canUp);
    backBtn.title = t("files.up");
    backBtn.setAttribute("aria-label", t("files.up"));
    backBtn.setAttribute("aria-disabled", canUp ? "false" : "true");
  }

  function goToDir(next: string): void {
    if (!next || !enabled) return;
    if (rootPath && samePath(next, rootPath)) return;
    // Click/breadcrumb/up navigates into a folder — it is not a chevron
    // expand. Clear in-tree expands so going back to the parent does not
    // re-open the folder we left (that left "Empty" wedged between siblings).
    expanded.clear();
    expanded.add(next);
    rootPath = next;
    syncUpBtn();
    void opts.onOpenDir(rootPath);
    void render();
  }

  function goUp(): void {
    if (!enabled || !rootPath || !canGoUp(rootPath)) return;
    const parent = pathDirname(rootPath);
    if (!parent || samePath(parent, rootPath)) return;
    goToDir(parent);
  }

  let pathEditing = false;
  let pathEditCommitting = false;

  function pathForEditDisplay(abs: string): string {
    const h = home ? normalizePath(home).replace(/\/+$/, "") : "";
    const c = normalizePath(abs).replace(/\/+$/, "") || "/";
    if (h && (c === h || c.startsWith(`${h}/`))) {
      return c === h ? "~" : `~${c.slice(h.length)}`;
    }
    return abs;
  }

  function resolveTypedPath(raw: string): string | null {
    let p = raw.trim();
    if (!p) return null;
    p = normalizePath(p);
    const h = home ? normalizePath(home).replace(/\/+$/, "") : "";
    if (p === "~") {
      if (!h) return null;
      return h;
    }
    if (p.startsWith("~/")) {
      if (!h) return null;
      return pathJoin(h, p.slice(2));
    }
    // Relative → under the current folder.
    if (!p.startsWith("/") && !/^[A-Za-z]:(\/|$)/.test(p)) {
      if (!rootPath) return null;
      return pathJoin(rootPath, p);
    }
    return p.replace(/\/+$/, "") || "/";
  }

  function endPathEdit(restoreCrumbs: boolean): void {
    if (!pathEditing) return;
    pathEditing = false;
    pathInput.classList.add("hidden");
    pathEl.classList.remove("hidden");
    if (restoreCrumbs) renderPathBar();
  }

  function beginPathEdit(): void {
    if (!enabled || !rootPath || pathEditing) return;
    pathEditing = true;
    pathEl.classList.add("hidden");
    pathInput.classList.remove("hidden");
    pathInput.value = pathForEditDisplay(rootPath);
    pathInput.placeholder = t("files.pathEditPlaceholder");
    pathInput.setAttribute("aria-label", t("files.pathEdit"));
    requestAnimationFrame(() => {
      pathInput.focus();
      pathInput.select();
    });
  }

  async function commitPathEdit(): Promise<void> {
    if (!pathEditing || pathEditCommitting) return;
    pathEditCommitting = true;
    try {
      const next = resolveTypedPath(pathInput.value);
      if (!next) {
        endPathEdit(true);
        return;
      }
      if (rootPath && samePath(next, rootPath)) {
        endPathEdit(true);
        return;
      }
      const res = await opts.listDir(next);
      if (res.error) {
        showToast(t("files.pathEditFail"), "error", {
          detail: res.error,
        });
        pathInput.focus();
        pathInput.select();
        return;
      }
      const canonical = res.path || next;
      endPathEdit(false);
      goToDir(canonical);
    } finally {
      pathEditCommitting = false;
    }
  }

  function renderPathBar(): void {
    if (pathEditing) return;
    pathEl.setAttribute("aria-label", t("files.breadcrumb"));
    pathEl.title = rootPath
      ? `${rootPath}\n${t("files.pathEditHint")}`
      : "";
    if (!rootPath) {
      pathEl.innerHTML = "";
      syncUpBtn();
      if (openFolderBtn) openFolderBtn.disabled = true;
      return;
    }
    const crumbs = buildBreadcrumbs(rootPath, home || undefined);
    pathEl.innerHTML = crumbs
      .map((c, i) => {
        const sep =
          i === 0
            ? ""
            : `<span class="files-crumb-sep" aria-hidden="true">${icons.chevronRight(10)}</span>`;
        if (c.current) {
          return `${sep}<span class="files-crumb is-current" title="${escapeHtml(c.path)}">${escapeHtml(c.label)}</span>`;
        }
        return `${sep}<button type="button" class="files-crumb" data-crumb-path="${escapeHtml(c.path)}" title="${escapeHtml(c.path)}">${escapeHtml(c.label)}</button>`;
      })
      .join("");
    syncUpBtn();
    if (openFolderBtn) {
      openFolderBtn.disabled = !enabled;
      openFolderBtn.title = t("files.openFolder");
      openFolderBtn.setAttribute("aria-label", t("files.openFolder"));
    }
    // Keep the current (rightmost) crumb visible when the trail overflows.
    requestAnimationFrame(() => {
      pathEl.scrollLeft = pathEl.scrollWidth;
    });
  }

  function showEmpty(msg: string): void {
    emptyEl.textContent = msg;
    emptyEl.classList.remove("hidden");
    treeEl.classList.add("hidden");
    endPathEdit(false);
    pathEl.innerHTML = "";
    syncUpBtn();
    if (openFolderBtn) openFolderBtn.disabled = true;
  }

  function showTree(): void {
    emptyEl.classList.add("hidden");
    treeEl.classList.remove("hidden");
  }

  async function load(dir: string): Promise<FsEntry[]> {
    if (cache.has(dir)) return cache.get(dir)!;
    const res = await opts.listDir(dir);
    if (res.home) home = res.home;
    if (res.path && res.path !== dir) {
      // Remote ls may resolve to a canonical path.
    }
    if (res.error) {
      errors.set(dir, res.error);
      cache.set(dir, []);
      return [];
    }
    errors.delete(dir);
    cache.set(dir, res.entries);
    return res.entries;
  }

  function isVisible(name: string): boolean {
    return showHidden || !isHiddenName(name);
  }

  function syncShowHiddenBtn(): void {
    if (!showHiddenBtn) return;
    showHiddenBtn.setAttribute("aria-pressed", showHidden ? "true" : "false");
    showHiddenBtn.classList.toggle("is-on", showHidden);
    showHiddenBtn.title = showHidden
      ? t("files.hideHidden")
      : t("files.showHidden");
    showHiddenBtn.innerHTML = icons.eye(13);
  }

  syncShowHiddenBtn();
  const onShowHiddenChange = (): void => {
    syncShowHiddenBtn();
    void render();
  };
  showHiddenListeners.add(onShowHiddenChange);

  function rowHtml(entry: FsEntry, depth: number, open: boolean): string {
    const pad = 4 + depth * 12;
    const size =
      entry.kind === "file" ? formatSize(entry.size) : "";
    if (entry.kind === "dir") {
      return `
        <div class="fs-row" data-kind="dir" data-path="${escapeHtml(entry.path)}" style="padding-left:${pad}px">
          <button type="button" class="fs-twist" data-twist aria-label="Toggle">${open ? icons.chevronDown(11) : icons.chevronRight(11)}</button>
          <button type="button" class="fs-name" data-select-path>
            <span class="fs-ico">${folderIconSvg(entry.name, open, 14)}</span>
            <span class="fs-label">${escapeHtml(entry.name)}</span>
          </button>
          <span class="fs-size"></span>
        </div>
        <div class="fs-children${open ? "" : " hidden"}" data-parent="${escapeHtml(entry.path)}"></div>
      `;
    }
    return `
      <div class="fs-row" data-kind="file" data-path="${escapeHtml(entry.path)}" style="padding-left:${pad + 16}px">
        <button type="button" class="fs-name" data-select-path>
          <span class="fs-ico">${fileIconSvg(entry.name, 14)}</span>
          <span class="fs-label">${escapeHtml(entry.name)}</span>
        </button>
        <span class="fs-size">${escapeHtml(size)}</span>
      </div>
    `;
  }

  function childOf(container: HTMLElement, parentPath: string): HTMLElement | null {
    for (const el of container.children) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.classList.contains("fs-children") && el.dataset.parent === parentPath) {
        return el;
      }
    }
    return null;
  }

  async function fill(container: HTMLElement, dir: string, depth: number): Promise<void> {
    const entries = (await load(dir)).filter((e) => isVisible(e.name));
    const err = errors.get(dir);
    if (err && entries.length === 0) {
      container.innerHTML = `<div class="fs-muted fs-error">${escapeHtml(err)}</div>`;
      return;
    }
    const parts: string[] = [];
    for (const e of entries) {
      const open = e.kind === "dir" && expanded.has(e.path);
      parts.push(rowHtml(e, depth, open));
    }
    container.innerHTML =
      parts.join("") ||
      `<div class="fs-muted">Empty</div>`;
    for (const e of entries) {
      if (e.kind !== "dir" || !expanded.has(e.path)) continue;
      const child = childOf(container, e.path);
      if (child) await fill(child, e.path, depth + 1);
    }
  }

  let renderGen = 0;
  let latestRender: Promise<void> = Promise.resolve();

  /** Re-render the tree; when several overlap, each resolves after the newest has swapped in. */
  function render(focusPath?: string): Promise<void> {
    const run = renderNow(focusPath);
    latestRender = run;
    return run.then(() => latestRender);
  }

  async function renderNow(focusPath?: string): Promise<void> {
    if (!enabled) {
      showEmpty(emptyMessage || "Unavailable");
      return;
    }
    if (!rootPath) {
      showEmpty(emptyMessage || "…");
      return;
    }
    showTree();
    renderPathBar();
    const gen = ++renderGen;
    const activePath =
      focusPath ??
      (treeEl.querySelector(".fs-row.active") as HTMLElement | null)?.dataset.path;
    // Build off-screen and swap in one go. Emptying the live list first
    // reset its scroll to 0, and a second render started meanwhile then
    // "restored" that 0 — the list jumped whenever a file opened.
    const holder = document.createElement("div");
    holder.innerHTML = `<div class="fs-children" data-parent="${escapeHtml(rootPath)}"></div>`;
    const child = childOf(holder, rootPath);
    if (child) await fill(child, rootPath, 0);
    if (gen !== renderGen) return; // a newer render swaps in instead
    const top = treeEl.scrollTop;
    treeEl.replaceChildren(...holder.childNodes);
    treeEl.scrollTop = top;
    if (activePath) selectRow(activePath);
  }

  function findRow(path: string): HTMLElement | null {
    for (const el of treeEl.querySelectorAll(".fs-row")) {
      if (el instanceof HTMLElement && el.dataset.path === path) return el;
    }
    return null;
  }

  /** Scroll the list only as far as needed to show `row`; never moves outer panels. */
  function scrollRowIntoTree(row: HTMLElement): void {
    const box = treeEl.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    if (r.top < box.top) treeEl.scrollTop += r.top - box.top;
    else if (r.bottom > box.bottom) treeEl.scrollTop += r.bottom - box.bottom;
  }

  function selectRow(path: string): void {
    treeEl.querySelectorAll(".fs-row.active").forEach((el) => el.classList.remove("active"));
    for (const el of treeEl.querySelectorAll(".fs-row")) {
      if (el instanceof HTMLElement && el.dataset.path === path) {
        el.classList.add("active");
        break;
      }
    }
  }

  treeEl.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const twist = target.closest("[data-twist]") as HTMLElement | null;
    const select = target.closest("[data-select-path]") as HTMLElement | null;

    if (twist) {
      e.preventDefault();
      e.stopPropagation();
      const row = twist.closest(".fs-row") as HTMLElement | null;
      const p = row?.dataset.path;
      if (!p) return;
      if (expanded.has(p)) expanded.delete(p);
      else expanded.add(p);
      void render(p);
      return;
    }

    if (select) {
      e.preventDefault();
      const row = select.closest("[data-path]") as HTMLElement | null;
      const p = row?.dataset.path;
      if (!p) return;
      // Single click selects; on a folder it also toggles expand/collapse.
      // Double-click navigates into the folder (the second click of the
      // pair is ignored here so the toggle doesn't flicker).
      selectRow(p);
      if (row?.dataset.kind === "dir" && e.detail < 2) {
        if (expanded.has(p)) expanded.delete(p);
        else expanded.add(p);
        void render(p);
      }
    }
  });

  treeEl.addEventListener("dblclick", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("[data-twist]")) return;
    const select = target.closest("[data-select-path]") as HTMLElement | null;
    const row = (select?.closest("[data-path]") ||
      target.closest(".fs-row[data-path]")) as HTMLElement | null;
    const p = row?.dataset.path;
    const kind = row?.dataset.kind;
    if (!p || !kind) return;
    e.preventDefault();
    selectRow(p);
    // Folders only expand or collapse on click; going into one is in the right-click menu.
    if (kind === "dir") return;
    if (opts.onOpenFile) {
      void opts.onOpenFile(p);
    } else {
      void opts.onInsertPath(p);
    }
  });

  treeEl.addEventListener("contextmenu", (e) => {
    if (!enabled || importing) return;
    const row = (e.target as HTMLElement).closest(
      ".fs-row[data-path]"
    ) as HTMLElement | null;
    if (!row?.dataset.path) return;
    e.preventDefault();
    e.stopPropagation();
    const targetPath = row.dataset.path;
    const kind = (row.dataset.kind as "file" | "dir") || "file";
    const name = pathBasename(targetPath);
    const menu = ensureFsMenu();
    const items: Array<{
      id: string;
      label: string;
      danger?: boolean;
      disabled?: boolean;
    }> = [];
    if (kind === "dir") items.push({ id: "enter", label: t("files.goInto") });
    if (kind === "file" && opts.onOpenFile) {
      items.push({ id: "open", label: t("files.openEditor") });
    }
    if (opts.onDownloadPaths) {
      items.push({ id: "download", label: t("files.download") });
    }
    if (opts.onRenamePath) {
      items.push({ id: "rename", label: t("files.rename") });
    }
    items.push({ id: "copy", label: t("files.copyPath") });
    const extras = opts.menuExtras?.({ path: targetPath, kind }) ?? [];
    extras.forEach((x, i) => items.push({ id: `extra-${i}`, label: x.label }));
    if (opts.onDeletePath) {
      items.push({ id: "delete", label: t("files.delete"), danger: true });
    }
    if (!items.length) return;
    menu.innerHTML = items
      .map(
        (it) =>
          `<button type="button" class="fs-menu-item${it.danger ? " danger" : ""}" data-action="${it.id}" role="menuitem">${escapeHtml(it.label)}</button>`
      )
      .join("");
    menu.classList.remove("hidden");
    const pad = 8;
    const rect = menu.getBoundingClientRect();
    const w = rect.width || 160;
    const h = rect.height || items.length * 32;
    let left = e.clientX;
    let top = e.clientY;
    if (left + w > window.innerWidth - pad) left = window.innerWidth - w - pad;
    if (top + h > window.innerHeight - pad) top = window.innerHeight - h - pad;
    menu.style.left = `${Math.max(pad, left)}px`;
    menu.style.top = `${Math.max(pad, top)}px`;

    menu.querySelectorAll<HTMLButtonElement>("[data-action]").forEach((btn) => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        hideFsMenu();
        const action = btn.dataset.action;
        if (action?.startsWith("extra-")) {
          extras[Number(action.slice(6))]?.run();
          return;
        }
        if (action === "enter") {
          goToDir(targetPath);
          return;
        }
        if (action === "open" && opts.onOpenFile) {
          void opts.onOpenFile(targetPath);
          return;
        }
        if (action === "copy") {
          void copyText(targetPath).then((ok) => {
            if (ok) showToast(t("files.pathCopied"), "ok");
            else showToast(t("files.pathCopyFail"), "error");
          });
          return;
        }
        if (action === "rename" && opts.onRenamePath) {
          void askFsText({
            title: t("files.rename"),
            initial: name,
            okLabel: t("files.rename"),
            cancelLabel: t("files.dialogCancel"),
          }).then((next) => {
            if (next == null) return;
            const trimmed = next.trim();
            if (!trimmed || trimmed === name) return;
            if (trimmed.includes("/") || trimmed.includes("\\")) {
              showToast(t("files.renameInvalid"), "error");
              return;
            }
            const toPath = pathJoin(pathDirname(targetPath), trimmed);
            void opts.onRenamePath!(targetPath, toPath).then(async (res) => {
              if (res && "error" in res && res.error) {
                showToast(t("files.renameFail"), "error", {
                  detail: res.error,
                });
                return;
              }
              showToast(t("files.renameOk"), "ok");
              cache.clear();
              errors.clear();
              await render(toPath);
            });
          });
          return;
        }
        if (action === "delete" && opts.onDeletePath) {
          void askFsConfirm({
            title: t("files.delete"),
            body: t("files.deleteConfirm", {
              name,
              kind: kind === "dir" ? t("files.kindDir") : t("files.kindFile"),
            }),
            okLabel: t("files.delete"),
            cancelLabel: t("files.dialogCancel"),
            danger: true,
          }).then((ok) => {
            if (!ok) return;
            void opts.onDeletePath!(targetPath).then(async (res) => {
              if (res && "error" in res && res.error) {
                showToast(t("files.deleteFail"), "error", {
                  detail: res.error,
                });
                return;
              }
              showToast(t("files.deleteOk"), "ok");
              cache.clear();
              errors.clear();
              await render();
            });
          });
          return;
        }
        if (action === "download" && opts.onDownloadPaths) {
          void (async () => {
            const dest = opts.pickDownloadDir
              ? await opts.pickDownloadDir()
              : null;
            if (!dest) return;
            const transferId = newTransferId();
            importing = true;
            showTransferProgress({
              percent: 0,
              currentName: t(opts.downloadBusyKey ?? "files.downloading"),
            });
            const stopProgress = opts.onTransferProgress?.((payload) => {
              if (payload.transferId !== transferId) return;
              showTransferProgress({
                percent: payload.percent,
                currentName: payload.currentName,
                transferred: payload.transferred,
                total: payload.total,
              });
            });
            try {
              const res = await opts.onDownloadPaths!(
                [targetPath],
                dest,
                transferId
              );
              if (res && "error" in res && res.error) {
                hideTransferProgress();
                showToast(
                  t(opts.downloadFailKey ?? "files.downloadFail"),
                  "error",
                  { detail: res.error }
                );
                return;
              }
              showTransferProgress({ percent: 100 });
              showToast(t(opts.downloadOkKey ?? "files.downloadOk"), "ok");
              window.setTimeout(() => hideTransferProgress(), 500);
            } catch (err: unknown) {
              hideTransferProgress();
              const detail = err instanceof Error ? err.message : String(err);
              showToast(
                t(opts.downloadFailKey ?? "files.downloadFail"),
                "error",
                { detail }
              );
            } finally {
              stopProgress?.();
              importing = false;
            }
          })();
        }
      };
    });
  });

  showHiddenBtn?.addEventListener("click", () => {
    setShowHidden(!showHidden);
  });

  openFolderBtn?.addEventListener("click", () => {
    if (!rootPath || !enabled || !opts.onOpenFolder) return;
    void Promise.resolve(opts.onOpenFolder(rootPath)).catch((err: unknown) => {
      const detail = err instanceof Error ? err.message : String(err);
      showToast(t("files.openFolderFail"), "error", { detail });
    });
  });

  refreshBtn?.addEventListener("click", () => {
    void api.refresh();
  });

  root
    .querySelector("[data-collapse-all]")
    ?.addEventListener("click", () => {
      if (!rootPath || !enabled) return;
      expanded.clear();
      expanded.add(rootPath);
      void render();
    });

  pathEl.addEventListener("click", (e) => {
    if (!rootPath || !enabled || pathEditing) return;
    const crumb = (e.target as HTMLElement).closest(
      "[data-crumb-path]"
    ) as HTMLElement | null;
    const next = crumb?.dataset.crumbPath;
    if (!next) return;
    goToDir(next);
  });

  pathEl.addEventListener("dblclick", (e) => {
    if (!rootPath || !enabled) return;
    e.preventDefault();
    e.stopPropagation();
    beginPathEdit();
  });

  pathInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      void commitPathEdit();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      endPathEdit(true);
    }
  });

  pathInput.addEventListener("blur", () => {
    if (!pathEditing || pathEditCommitting) return;
    // Delay so a click on a crumb/button after cancel isn't racing.
    window.setTimeout(() => {
      if (!pathEditing || pathEditCommitting) return;
      if (document.activeElement === pathInput) return;
      void commitPathEdit();
    }, 0);
  });

  backBtn?.addEventListener("click", () => {
    if (pathEditing) endPathEdit(true);
    goUp();
  });

  if (bodyEl && opts.onImportFiles && opts.resolveDropPaths) {
    bodyEl.dataset.dropHint = t("files.dropHint");

    bodyEl.addEventListener("dragenter", (e) => {
      if (!enabled || importing || !hasFilePayload(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      bodyEl.dataset.dropHint = t("files.dropHint");
      dragDepth += 1;
      bodyEl.classList.add("drop-target");
    });

    bodyEl.addEventListener("dragleave", (e) => {
      if (!enabled) return;
      e.preventDefault();
      e.stopPropagation();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        bodyEl.classList.remove("drop-target");
        clearDirDropTargets();
      }
    });

    bodyEl.addEventListener("dragover", (e) => {
      if (!enabled || importing || !hasFilePayload(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      clearDirDropTargets();
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      const row = hit?.closest?.(
        '.fs-row[data-kind="dir"]'
      ) as HTMLElement | null;
      row?.classList.add("drop-target");
    });

    bodyEl.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const dt = e.dataTransfer;
      clearPaneDrop();
      if (!enabled || importing || !dt || !opts.onImportFiles || !opts.resolveDropPaths) {
        return;
      }
      const dest = destFromPoint(e.clientX, e.clientY);
      if (!dest) return;
      const sources = opts.resolveDropPaths(Array.from(dt.files || []));
      if (!sources.length) {
        showToast(t("files.dropNoPath"), "error");
        return;
      }
      importing = true;
      const transferId = newTransferId();
      showTransferProgress({ percent: 0, currentName: t(busyKey) });
      const stopProgress = opts.onTransferProgress?.((payload) => {
        if (payload.transferId !== transferId) return;
        showTransferProgress({
          percent: payload.percent,
          currentName: payload.currentName,
          transferred: payload.transferred,
          total: payload.total,
        });
      });
      void opts
        .onImportFiles(dest, sources, transferId)
        .then(async (res) => {
          if (res && "error" in res && res.error) {
            hideTransferProgress();
            showToast(t(failKey), "error", { detail: res.error });
            return;
          }
          showTransferProgress({ percent: 100 });
          showToast(t(okKey), "ok");
          window.setTimeout(() => hideTransferProgress(), 500);
          cache.clear();
          await api.refresh();
        })
        .catch((err: unknown) => {
          hideTransferProgress();
          const detail = err instanceof Error ? err.message : String(err);
          showToast(t(failKey), "error", { detail });
        })
        .finally(() => {
          stopProgress?.();
          importing = false;
        });
    });
  }

  const api: PaneApi = {
    setEnabled(on, message) {
      enabled = on;
      emptyMessage = message ?? "";
      root.classList.toggle("disabled", !on);
      if (!on) {
        clearPaneDrop();
        rootPath = "";
        cache.clear();
        errors.clear();
        treeEl.innerHTML = "";
        showEmpty(emptyMessage);
        return;
      }
      // Re-show the tree after coming back from the disabled empty state
      // (e.g. local tab → SSH tab) without waiting for a manual refresh.
      if (rootPath) void render();
    },
    clear() {
      enabled = false;
      emptyMessage = "";
      rootPath = "";
      cache.clear();
      errors.clear();
      treeEl.innerHTML = "";
      root.classList.add("disabled");
      clearPaneDrop();
      endPathEdit(false);
      showEmpty("");
    },
    setMeta(label) {
      metaLabel = label;
      restoreHostMeta();
      titleEl.dataset.scope = scope;
    },
    setSessionKey,
    async setRoot(next) {
      if (!next) return;
      if (
        rootPath &&
        samePath(rootPath, next) &&
        cache.has(rootPath) &&
        !errors.has(rootPath)
      ) {
        if (expanded.size === 0) expanded.add(rootPath);
        await render();
        return;
      }
      let pathChanged = !rootPath || !samePath(rootPath, next);
      if (pathChanged && restoreRoot && expanded.size > 0 && samePath(restoreRoot, next)) {
        pathChanged = false;
      }
      restoreRoot = "";
      rootPath = next;
      // New cwd (terminal follow / external set): drop stale expands so a
      // previously visited child is not shown open with "Empty" mid-list.
      if (pathChanged) {
        expanded.clear();
        expanded.add(next);
      } else if (expanded.size === 0) {
        expanded.add(next);
      }
      cache.clear();
      errors.clear();
      const res = await opts.listDir(next);
      if (res.home) home = res.home;
      if (res.error) errors.set(res.path || next, res.error);
      else cache.set(res.path || next, res.entries);
      rootPath = res.path || next;
      if (pathChanged || expanded.size === 0) {
        expanded.clear();
        expanded.add(rootPath);
      } else {
        expanded.add(rootPath);
      }
      if (res.path && res.path !== next) {
        cache.set(next, res.entries);
        if (res.error) errors.set(next, res.error);
      }
      await render();
    },
    async refresh() {
      cache.clear();
      errors.clear();
      await render();
    },
    rootPath: () => rootPath,
    async revealPath(filePath, keepRoot = false) {
      if (!enabled || !filePath) return;
      const target = normalizePath(filePath).replace(/\/+$/, "") || "/";
      const parent = pathDirname(target);
      const rootNorm = rootPath
        ? normalizePath(rootPath).replace(/\/+$/, "") || "/"
        : "";
      const underRoot =
        !!rootNorm &&
        (target === rootNorm ||
          target.startsWith(`${rootNorm}/`) ||
          parent === rootNorm ||
          parent.startsWith(`${rootNorm}/`));
      if (!underRoot) {
        if (keepRoot) return;
        await api.setRoot(parent);
      }
      const rootN = normalizePath(rootPath).replace(/\/+$/, "") || "/";
      const toExpand: string[] = [];
      let cur = pathDirname(target);
      while (cur) {
        const n = normalizePath(cur).replace(/\/+$/, "") || "/";
        if (n === rootN) break;
        if (!(n === rootN || n.startsWith(`${rootN}/`))) break;
        toExpand.push(cur);
        const next = pathDirname(cur);
        if (next === cur) break;
        cur = next;
      }
      applyCollapsed(false, true);
      // Already on screen (e.g. clicked in this list): just move the highlight.
      const alreadyOpen =
        expanded.has(rootPath) && toExpand.every((p) => expanded.has(p));
      if (alreadyOpen && findRow(target)) {
        selectRow(target);
        const row = findRow(target);
        if (row) scrollRowIntoTree(row);
        return;
      }
      for (const p of toExpand.reverse()) expanded.add(p);
      expanded.add(rootPath);
      await render(target);
      requestAnimationFrame(() => {
        const row = findRow(target);
        if (row) scrollRowIntoTree(row);
      });
    },
  };

  return api;
}

export type FilesBrowser = {
  refresh: () => Promise<void>;
  setLocalRoot: (path: string) => Promise<void>;
  setLocal: (opts: {
    enabled: boolean;
    rootPath?: string;
    message?: string;
  }) => Promise<void>;
  localRootPath: () => string;
  setServer: (opts: {
    enabled: boolean;
    label?: string;
    rootPath?: string;
    message?: string;
  }) => Promise<void>;
  /** Highlight a path in the local or server files pane. */
  revealLocal: (filePath: string, keepRoot?: boolean) => Promise<void>;
  revealServer: (filePath: string, keepRoot?: boolean) => Promise<void>;
  /** No terminal selected — hide both panes and show an idle hint. */
  setIdle: (message: string) => void;
  /** Bind pane collapse/expand memory to a terminal tab id. */
  setFollowSession: (tabId: string | null) => void;
};

export function createFilesBrowser(opts: {
  root: HTMLElement;
  listLocal: ListDir;
  listServer: ListDir;
  onLocalOpenDir: (dirPath: string) => void | Promise<void>;
  onLocalInsertPath: (filePath: string) => void | Promise<void>;
  onLocalOpenFile?: (filePath: string) => void | Promise<void>;
  onOpenLocalFolder?: (dirPath: string) => void | Promise<void>;
  onServerOpenDir: (dirPath: string) => void | Promise<void>;
  onServerInsertPath: (filePath: string) => void | Promise<void>;
  onServerOpenFile?: (filePath: string) => void | Promise<void>;
  resolveDropPaths?: (files: File[]) => string[];
  onLocalImport?: (
    destDir: string,
    sources: string[],
    transferId: string
  ) => Promise<ImportResult>;
  onServerImport?: (
    destDir: string,
    sources: string[],
    transferId: string
  ) => Promise<ImportResult>;
  onServerDownload?: (
    sources: string[],
    destDir: string,
    transferId: string
  ) => Promise<ImportResult>;
  pickDownloadDirectory?: () => Promise<string | null>;
  onLocalRename?: (
    fromPath: string,
    toPath: string
  ) => Promise<ImportResult>;
  onLocalDelete?: (targetPath: string) => Promise<ImportResult>;
  localMenuExtras?: PaneCallbacks["menuExtras"];
  onServerRename?: (
    fromPath: string,
    toPath: string
  ) => Promise<ImportResult>;
  onServerDelete?: (targetPath: string) => Promise<ImportResult>;
  onTransferProgress?: (
    cb: (payload: TransferProgress) => void
  ) => () => void;
}): FilesBrowser {
  const localRoot = opts.root.querySelector(
    '[data-scope="local"]'
  ) as HTMLElement;
  const serverRoot = opts.root.querySelector(
    '[data-scope="server"]'
  ) as HTMLElement;

  const idleEl = document.createElement("div");
  idleEl.className = "files-idle";
  idleEl.setAttribute("role", "status");
  idleEl.textContent = t("files.noTerminal");
  opts.root.prepend(idleEl);

  function setIdle(message: string): void {
    opts.root.classList.remove("has-local", "has-server");
    opts.root.classList.add("is-idle");
    idleEl.textContent = message || t("files.noTerminal");
    idleEl.classList.remove("hidden");
    local.clear();
    server.clear();
  }

  function clearIdle(): void {
    opts.root.classList.remove("is-idle");
    idleEl.classList.add("hidden");
  }

  const local = createPane(localRoot, "local", {
    listDir: opts.listLocal,
    onOpenDir: opts.onLocalOpenDir,
    onInsertPath: opts.onLocalInsertPath,
    onOpenFile: opts.onLocalOpenFile,
    onOpenFolder: opts.onOpenLocalFolder,
    resolveDropPaths: opts.resolveDropPaths,
    onImportFiles: opts.onLocalImport,
    onRenamePath: opts.onLocalRename,
    onDeletePath: opts.onLocalDelete,
    menuExtras: opts.localMenuExtras,
    onTransferProgress: opts.onTransferProgress,
    importBusyKey: "files.dropping",
    importOkKey: "files.dropOk",
    importFailKey: "files.dropFail",
  });
  const server = createPane(serverRoot, "server", {
    listDir: opts.listServer,
    onOpenDir: opts.onServerOpenDir,
    onInsertPath: opts.onServerInsertPath,
    onOpenFile: opts.onServerOpenFile,
    resolveDropPaths: opts.resolveDropPaths,
    onImportFiles: opts.onServerImport,
    pickDownloadDir: opts.pickDownloadDirectory,
    onDownloadPaths: opts.onServerDownload,
    onRenamePath: opts.onServerRename,
    onDeletePath: opts.onServerDelete,
    onTransferProgress: opts.onTransferProgress,
    importBusyKey: "files.uploading",
    importOkKey: "files.uploadOk",
    importFailKey: "files.uploadFail",
    downloadBusyKey: "files.downloading",
    downloadOkKey: "files.downloadOk",
    downloadFailKey: "files.downloadFail",
  });

  // Start with no terminal selected — don't browse home until focus.
  setIdle(t("files.noTerminal"));

  return {
    refresh: async () => {
      await Promise.all([local.refresh(), server.refresh()]);
    },
    setFollowSession: (tabId) => {
      local.setSessionKey(tabId);
      server.setSessionKey(tabId);
    },
    setIdle,
    setLocalRoot: async (path) => {
      clearIdle();
      opts.root.classList.toggle("has-local", true);
      local.setEnabled(true);
      await local.setRoot(path);
    },
    setLocal: async ({ enabled, rootPath, message }) => {
      if (!enabled) {
        opts.root.classList.toggle("has-local", false);
        local.clear();
        if (message) local.setEnabled(false, message);
        return;
      }
      clearIdle();
      opts.root.classList.toggle("has-local", true);
      local.setEnabled(true);
      if (rootPath) await local.setRoot(rootPath);
      else await local.refresh();
    },
    localRootPath: () => local.rootPath(),
    revealLocal: (filePath, keepRoot) => local.revealPath(filePath, keepRoot),
    revealServer: (filePath, keepRoot) => server.revealPath(filePath, keepRoot),
    setServer: async ({ enabled, label, rootPath, message }) => {
      if (label != null) server.setMeta(label);
      if (!enabled) {
        opts.root.classList.toggle("has-server", false);
        server.clear();
        if (message) server.setEnabled(false, message);
        return;
      }
      clearIdle();
      opts.root.classList.toggle("has-server", true);
      server.setEnabled(true);
      if (rootPath) {
        await server.setRoot(rootPath);
      } else {
        await server.refresh();
      }
    },
  };
}
