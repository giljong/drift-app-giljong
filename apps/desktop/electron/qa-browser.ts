/**
 * A browser of its own for each QA reviewer. It is drawn off screen: a card on
 * the board stops being drawn when Drift is covered or minimized, and then there
 * is no picture to judge. Its cookies and storage live in memory only.
 */
import { BrowserWindow, type WebContents } from "electron";

/** A reviewer may think for a while between two calls. */
const IDLE_MS = 10 * 60_000;
const SIZE = { width: 1280, height: 800 };
const isWeb = (url: string): boolean => /^https?:\/\//i.test(url) || url === "about:blank";

export function createQaBrowsers() {
  const open = new Map<string, { win: BrowserWindow; idle: NodeJS.Timeout }>();

  function close(owner: string): void {
    const b = open.get(owner);
    if (!b) return;
    clearTimeout(b.idle);
    open.delete(owner);
    if (!b.win.isDestroyed()) b.win.destroy();
  }

  function get(owner: string): WebContents | null {
    const b = open.get(owner);
    if (!b || b.win.isDestroyed()) return null;
    clearTimeout(b.idle);
    b.idle = setTimeout(() => close(owner), IDLE_MS);
    return b.win.webContents;
  }

  function create(owner: string): WebContents {
    const win = new BrowserWindow({
      ...SIZE,
      show: false,
      useContentSize: true,
      webPreferences: {
        offscreen: true,
        partition: `drift-qa-${owner}`,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        // Nobody sees an alert() of a hidden page, and it would block the page.
        disableDialogs: true,
      },
    });
    const wc = win.webContents;
    wc.setFrameRate(10);
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void wc.loadURL(url).catch(() => {});
      return { action: "deny" };
    });
    wc.on("will-navigate", (e) => {
      if (!isWeb(e.url)) e.preventDefault();
    });
    wc.on("will-prevent-unload", (e) => e.preventDefault());
    wc.session.setPermissionRequestHandler((_wc, _permission, done) => done(false));
    wc.session.setPermissionCheckHandler(() => false);
    wc.session.on("will-download", (e) => e.preventDefault());
    open.set(owner, { win, idle: setTimeout(() => close(owner), IDLE_MS) });
    return wc;
  }

  return {
    get,
    close,
    closeAll: (): void => [...open.keys()].forEach(close),
    /** Loads the page in the owner's browser; an error text when it can't be reached. */
    async load(owner: string, url: string): Promise<{ wc: WebContents } | { error: string }> {
      const wc = get(owner) ?? create(owner);
      try {
        await wc.loadURL(url);
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        // A page that redirects itself while loading aborts the first load.
        if (!text.includes("ERR_ABORTED")) return { error: `The page did not load: ${text}` };
      }
      return { wc };
    },
    async resize(owner: string, width: number, height: number): Promise<void> {
      open.get(owner)?.win.setContentSize(width, height);
    },
  };
}

export type QaBrowsers = ReturnType<typeof createQaBrowsers>;
