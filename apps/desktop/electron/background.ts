import { app, autoUpdater, BrowserWindow, Menu, nativeImage, Notification, powerSaveBlocker, Tray, type NativeImage } from "electron";

/**
 * Working on while the window is closed, for a phone that goes on using this computer. The window
 * is hidden, not destroyed: the AI sessions live in it. Off unless the user turned the phone link on.
 */
export function createBackground(deps: { window: () => BrowserWindow | null; icon: () => NativeImage | undefined; locale: () => string; busy: () => boolean }) {
  let keep = false;
  let awake = false;
  let quitting = false;
  let told = false;
  let tray: Tray | null = null;
  let blocker = -1;
  const mac = process.platform === "darwin";
  const say = (ko: string, en: string): string => (deps.locale() === "ko" ? ko : en);

  function show(): void {
    const w = deps.window();
    if (!w || w.isDestroyed()) return;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
  }

  function ensureTray(): void {
    if (tray) return;
    tray = new Tray(deps.icon()?.resize({ width: 16, height: 16 }) ?? nativeImage.createEmpty());
    tray.setToolTip(app.getName());
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: say("열기", "Open"), click: show },
      { type: "separator" },
      { label: say("완전히 종료", "Quit"), click: () => app.quit() },
    ]));
    tray.on("click", show);
  }

  app.on("before-quit", () => { quitting = true; });
  // macOS closes the windows for an update before it asks the app to quit.
  if (mac) autoUpdater.on("before-quit-for-update", () => { quitting = true; });

  function hide(w: BrowserWindow): void {
    if (!w.isFullScreen()) return w.hide();
    // Hiding a full screen window on macOS leaves an empty black space behind.
    w.once("leave-full-screen", () => w.hide());
    w.setFullScreen(false);
  }

  const api = {
    show,
    set(p: { keep: boolean; awake: boolean }): void {
      keep = p.keep;
      awake = p.awake;
      if (!keep) {
        tray?.destroy();
        tray = null;
        const w = deps.window();
        if (!mac && w && !w.isDestroyed() && !w.isVisible()) show(); // never leave it running without a way to reach it
      }
      api.tasksChanged();
    },
    watch(w: BrowserWindow): void {
      w.on("close", (e) => {
        // A closed window does not end a macOS app, so its terminals and AI sessions go on as well.
        if (quitting || !(keep || mac)) return;
        e.preventDefault();
        if (keep) ensureTray();
        w.webContents.setBackgroundThrottling(false);
        hide(w);
        if (keep && !told && Notification.isSupported()) {
          told = true;
          const n = new Notification({ title: app.getName(), body: mac
              ? say("창을 닫아도 휴대폰 연결을 위해 계속 실행합니다. 완전히 끄려면 메뉴 막대의 아이콘에서 종료하거나 ⌘Q를 누르세요.", "Still running for your phone. To quit, use the menu bar icon or press ⌘Q.")
              : say("창을 닫아도 휴대폰 연결을 위해 계속 실행합니다. 완전히 끄려면 작업 표시줄의 트레이 아이콘에서 종료하세요.", "Still running for your phone. To quit, use the icon in the tray."), silent: true });
          n.on("click", show);
          n.show();
        }
      });
      w.on("show", () => w.webContents.setBackgroundThrottling(true));
    },
    /** The computer stays awake only while something is being worked on. The screen may go dark. */
    tasksChanged(): void {
      const want = awake && deps.busy();
      if (want && blocker < 0) blocker = powerSaveBlocker.start("prevent-app-suspension");
      else if (!want && blocker >= 0) {
        powerSaveBlocker.stop(blocker);
        blocker = -1;
      }
    },
  };
  return api;
}
