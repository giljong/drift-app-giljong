/**
 * A web page that a task serves on another computer, looked at here. Its storage is its own and is gone with the
 * window: it has nothing to do with the pages on the board or with what this computer is signed in to.
 */
import { BrowserWindow, session, shell } from "electron";

const isLocal = (url: string): boolean => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) && u.hostname === "localhost"; } catch { return false; } };

export function createHostWeb() {
  const open = new Map<string, BrowserWindow>();
  return {
    async show(host: { id: string; name: string }, url: string): Promise<void> {
      let win = open.get(host.id);
      if (!win || win.isDestroyed()) {
        // Without "persist:" it is kept in memory only.
        const own = session.fromPartition(`drift-host-${host.id}`);
        own.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
        own.setPermissionCheckHandler(() => false);
        const w = (win = new BrowserWindow({ width: 1180, height: 820, title: host.name, autoHideMenuBar: true, webPreferences: { session: own, sandbox: true, contextIsolation: true, nodeIntegration: false } }));
        open.set(host.id, w);
        w.on("closed", () => { if (open.get(host.id) === w) open.delete(host.id); });
        // Whose page this is stays in sight, whatever the page calls itself.
        w.on("page-title-updated", (e, title) => { e.preventDefault(); w.setTitle(`${host.name} · ${title}`); });
        // The page comes from the other computer: it opens nothing here by itself, only what was just clicked.
        let touched = 0;
        w.webContents.on("input-event", (_e, i) => { if (/^(mouseDown|mouseUp|rawKeyDown|keyDown|gestureTap)$/.test(i.type)) touched = Date.now(); });
        const outside = (url: string): void => {
          if (!/^https?:\/\//.test(url) || Date.now() - touched > 1000) return;
          touched = 0;
          void shell.openExternal(url);
        };
        w.webContents.setWindowOpenHandler((d) => {
          if (isLocal(d.url)) void w.loadURL(d.url);
          else outside(d.url);
          return { action: "deny" };
        });
        w.webContents.on("will-navigate", (e) => { if (!isLocal(e.url)) { e.preventDefault(); outside(e.url); } });
      }
      win.show();
      win.focus();
      await win.loadURL(url).catch(() => undefined);
    },
    close(id: string): void { open.get(id)?.close(); },
  };
}
