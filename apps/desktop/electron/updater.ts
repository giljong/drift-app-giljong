import { app, BrowserWindow, ipcMain } from "electron";
import { edition } from "./edition";
import { checkFile, findRelease, signedSums, type Found } from "./update-source";
import { autoUpdater, type UpdateInfo } from "electron-updater";
import { createHash } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { spawn } from "node:child_process";

export type UpdateAvailablePayload = {
  version: string;
  currentVersion: string;
  releaseName?: string | null;
  releaseNotes?: string | null;
};

export type UpdateProgressPayload = {
  percent: number;
  bytesPerSecond: number;
  transferred: number;
  total: number;
};

type DismissedState = {
  version?: string;
};

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const GITHUB_OWNER = "doob9p";
const GITHUB_REPO = "drift-app";

let started = false;
let downloadedVersion: string | null = null;
let pendingInfo: UpdateInfo | null = null;
let downloadedZipPath: string | null = null;
/** 같은 버전을 두 번 받지 않게 진행 중인 다운로드를 공유한다 */
let downloading: { version: string; promise: Promise<void> } | null = null;
let installStarted = false;
/** The release that the last check found, for a build that follows the releases of its own repository. */
let found: Found | null = null;
const FEED = process.platform === "darwin" ? "latest-mac.yml" : "latest.yml";
/** Address of the folder with the files of the update. null: the original's releases. */
const feedUrl = (): string | null => (edition.updates.kind === "feed" ? edition.updates.url : edition.updates.kind === "releases" ? (found?.base ?? "") : null);

/** Points the updater at the newest release. false: there is nothing newer. */
async function aim(): Promise<boolean> {
  if (edition.updates.kind !== "releases") return true;
  const next = await findRelease(fetch, edition.updates, app.getVersion(), FEED);
  // What is being downloaded, or waits for a restart, stays what it is.
  if (downloading) return true;
  found = next;
  if (found) autoUpdater.setFeedURL({ provider: "generic", url: found.base, channel: "latest" });
  return Boolean(found);
}
const notesOf = (info: UpdateInfo): string | null => toPlainReleaseNotes(edition.updates.kind === "releases" ? found?.notes : info.releaseNotes);
/** Only what the publisher signed is ever installed. */
async function checkSigned(file: string, name: string, version: string): Promise<void> {
  if (edition.updates.kind !== "releases") return;
  try {
    if (!found || found.version !== version) throw new Error("The release has changed. Check for updates again.");
    checkFile(await signedSums(fetch, edition.updates, found), name, version, await hashFile(file, "sha256", "hex"));
  } catch (err) {
    rmSync(file, { force: true });
    throw err;
  }
}

function dismissedPath(): string {
  return path.join(app.getPath("userData"), "drift", "update-dismissed.json");
}

function writeDismissed(version: string): void {
  const file = dismissedPath();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ version } satisfies DismissedState), "utf8");
}

/** GitHub release bodies often arrive as HTML; the UI shows plain text. */
function toPlainReleaseNotes(raw: unknown): string | null {
  const parts: string[] = [];
  if (typeof raw === "string") {
    parts.push(raw);
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string") parts.push(item);
      else if (item && typeof item === "object" && "note" in item) {
        const note = (item as { note?: unknown }).note;
        if (typeof note === "string") parts.push(note);
      }
    }
  }
  const joined = parts.join("\n").trim();
  if (!joined) return null;

  const text = joined
    .replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .replace(/<\/\s*p\s*>/gi, "\n")
    .replace(/<\/\s*div\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .split("\n")
    .filter((line) => !/^\s*Co-authored-by:/i.test(line))
    .join("\n")
    .trim();

  return text || null;
}

function clearDismissed(): void {
  const file = dismissedPath();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({} satisfies DismissedState), "utf8");
}

function send(
  win: BrowserWindow | null,
  channel: string,
  payload?: unknown
): void {
  if (!win || win.isDestroyed()) return;
  win.webContents.send(channel, payload);
}

function appBundlePath(): string {
  // .../Drift.app/Contents/MacOS/Drift → .../Drift.app
  return path.resolve(process.execPath, "../../..");
}

function pickMacZip(info: UpdateInfo): { fileName: string; sha512: string; size?: number } {
  const files = info.files ?? [];
  const zip =
    files.find((f) => /\.zip$/i.test(f.url)) ??
    (/\.zip$/i.test(info.path ?? "")
      ? { url: info.path!, sha512: info.sha512, size: undefined }
      : undefined);
  if (!zip?.url || !zip.sha512) {
    throw new Error("No macOS zip asset found in update feed");
  }
  const fileName = path.basename(zip.url);
  return { fileName, sha512: zip.sha512, size: zip.size };
}

/** latest-mac.yml 에서 zip 항목을 읽는다 (캐시된 pendingInfo sha 가 어긋날 때 대비). */
function parseMacYmlZip(yml: string): { fileName: string; sha512: string; size?: number } | null {
  const blocks = yml.split(/\n(?= {2}- url:)/);
  for (const block of blocks) {
    if (!/\.zip\b/i.test(block)) continue;
    const url = block.match(/url:\s*(\S+)/)?.[1];
    const sha512 = block.match(/sha512:\s*(\S+)/)?.[1];
    const sizeRaw = block.match(/size:\s*(\d+)/)?.[1];
    if (!url || !sha512) continue;
    return {
      fileName: path.basename(url.replace(/[?"'].*$/, "")),
      sha512,
      size: sizeRaw ? Number(sizeRaw) : undefined,
    };
  }
  const pathUrl = yml.match(/^path:\s*(\S+)/m)?.[1];
  const sha512 = yml.match(/^sha512:\s*(\S+)/m)?.[1];
  if (pathUrl && sha512 && /\.zip$/i.test(pathUrl)) {
    return { fileName: path.basename(pathUrl), sha512 };
  }
  return null;
}

async function fetchLiveMacZipMeta(version: string): Promise<{ fileName: string; sha512: string; size?: number } | null> {
  const urls = [
    ...(feedUrl() !== null
      ? [`${feedUrl()}/latest-mac.yml?t=${Date.now()}`]
      : [
          `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest/download/latest-mac.yml?t=${Date.now()}`,
          `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/download/v${version}/latest-mac.yml?t=${Date.now()}`,
        ]),
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        redirect: "follow",
        headers: { "Cache-Control": "no-cache", Pragma: "no-cache" },
      });
      if (!res.ok) continue;
      const text = await res.text();
      if (!text.includes(`version: ${version}`) && !text.includes(`version: '${version}'`)) {
        // still accept if it's the only latest feed
      }
      const parsed = parseMacYmlZip(text);
      if (parsed?.sha512) return parsed;
    } catch {
      /* try next */
    }
  }
  return null;
}

function releaseAssetUrl(version: string, fileName: string): string {
  if (feedUrl() !== null) return `${feedUrl()}/${fileName}`;
  return `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases/download/v${version}/${fileName}`;
}

const sha512File = (filePath: string): Promise<string> => hashFile(filePath, "sha512", "base64");
async function hashFile(filePath: string, kind: "sha512" | "sha256", as: "base64" | "hex"): Promise<string> {
  const hash = createHash(kind);
  const { createReadStream } = await import("node:fs");
  await pipeline(createReadStream(filePath), hash);
  return hash.digest(as);
}

async function downloadToFile(
  url: string,
  dest: string,
  onProgress: (payload: UpdateProgressPayload) => void
): Promise<void> {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) {
    throw new Error(`Download failed (${res.status})`);
  }
  const total = Number(res.headers.get("content-length") || 0);
  let transferred = 0;
  let lastTs = Date.now();
  let lastBytes = 0;

  await mkdir(path.dirname(dest), { recursive: true });
  const partial = `${dest}.partial`;
  const nodeStream = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
  nodeStream.on("data", (chunk: Buffer) => {
    transferred += chunk.length;
    const now = Date.now();
    const dt = Math.max(1, now - lastTs);
    const bytesPerSecond = ((transferred - lastBytes) * 1000) / dt;
    if (now - lastTs >= 200 || transferred === total) {
      lastTs = now;
      lastBytes = transferred;
      onProgress({
        percent: total > 0 ? (transferred / total) * 100 : 0,
        bytesPerSecond,
        transferred,
        total,
      });
    }
  });
  await pipeline(nodeStream, createWriteStream(partial));
  renameSync(partial, dest);
}

/**
 * Squirrel.Mac / ShipIt rejects unsigned (identity: null) builds.
 * Download the zip ourselves, verify sha512, then swap the .app via a helper script.
 */
async function downloadMacUpdate(
  getWindow: () => BrowserWindow | null
): Promise<void> {
  if (!pendingInfo) {
    throw new Error("No pending update");
  }
  const version = pendingInfo.version;
  // GitHub/CDN 또는 electron-updater 캐시 때문에 pendingInfo.sha512 가
  // 실제 zip 과 어긋날 수 있다. 다운로드 직전에 피드에서 다시 읽는다.
  const live = await fetchLiveMacZipMeta(version);
  const meta = live ?? pickMacZip(pendingInfo);
  const { fileName, sha512 } = meta;
  const url = releaseAssetUrl(version, fileName);
  const dest = path.join(
    app.getPath("temp"),
    "drift-updates",
    `Drift-${version}-mac-arm64.zip`
  );

  if (existsSync(dest)) {
    rmSync(dest, { force: true });
  }

  await downloadToFile(url, dest, (progress) => {
    send(getWindow(), "updater:progress", progress);
  });

  const actual = await sha512File(dest);
  if (actual !== sha512) {
    // 캐시된 yml 이 옛 해시면 실제 파일 해시와 live 피드를 한 번 더 맞춰 본다.
    const retryMeta = await fetchLiveMacZipMeta(version);
    if (!retryMeta || actual !== retryMeta.sha512) {
      rmSync(dest, { force: true });
      throw new Error("Update archive checksum mismatch");
    }
  }

  await checkSigned(dest, fileName, version);

  downloadedZipPath = dest;
  downloadedVersion = version;
  clearDismissed();
  send(getWindow(), "updater:downloaded", {
    version,
    currentVersion: app.getVersion(),
  });
}

/** 받아 둔 zip 으로 .app 을 바꾸는 도우미를 띄운다. relaunch 면 바꾼 뒤 다시 연다 */
function spawnMacInstaller(relaunch: boolean): void {
  if (!downloadedZipPath || !existsSync(downloadedZipPath)) {
    throw new Error("Update archive missing — download again");
  }
  const appPath = appBundlePath();
  if (!appPath.endsWith(".app") || !existsSync(appPath)) {
    throw new Error(`Cannot locate Drift.app (${appPath})`);
  }

  installStarted = true;
  const work = mkdtempSync(path.join(tmpdir(), "drift-install-"));
  const scriptPath = path.join(work, "install.sh");
  const logPath = path.join(app.getPath("logs"), "drift-update.log");

  const script = `#!/bin/bash
set -euo pipefail
APP_PATH=${JSON.stringify(appPath)}
ZIP_PATH=${JSON.stringify(downloadedZipPath)}
LOG=${JSON.stringify(logPath)}
mkdir -p "$(dirname "$LOG")"
exec >>"$LOG" 2>&1
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) install start"

# Wait until this Drift process exits (and release file locks).
for i in $(seq 1 60); do
  if ! pgrep -f "$APP_PATH/Contents/MacOS/" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done
sleep 1

TMP=$(mktemp -d)
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

# ditto preserves macOS metadata / symlinks better than unzip.
ditto -x -k "$ZIP_PATH" "$TMP"
NEW_APP=$(find "$TMP" -maxdepth 2 -name "*.app" -print | head -n 1)
if [ -z "$NEW_APP" ] || [ ! -d "$NEW_APP" ]; then
  echo "no .app in zip"
  exit 1
fi

BACKUP="\${APP_PATH}.drift-bak"
rm -rf "$BACKUP"
mv "$APP_PATH" "$BACKUP"
if ! mv "$NEW_APP" "$APP_PATH"; then
  mv "$BACKUP" "$APP_PATH"
  echo "replace failed; restored backup"
  exit 1
fi

# Unsigned builds: clear quarantine so Gatekeeper does not block relaunch.
xattr -cr "$APP_PATH" || true
rm -rf "$BACKUP"
rm -f "$ZIP_PATH"
${relaunch ? 'open "$APP_PATH"' : "# 종료하면서 설치: 다시 열지 않는다"}
echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) install done"
`;

  writeFileSync(scriptPath, script, { mode: 0o755 });

  const child = spawn("/bin/bash", [scriptPath], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
}

function installMacUpdate(): void {
  spawnMacInstaller(true);
  // Give the helper a moment to start before we tear down.
  setTimeout(() => app.quit(), 300);
}

export function initAutoUpdater(
  getWindow: () => BrowserWindow | null,
  /** The user's or the organisation's switch for update checks. */
  opts: { allowed: () => boolean; onError: (err: unknown) => void; /** AI tasks at work that a restart would stop. */ busy: () => number }
): void {
  if (started) return;
  started = true;
  const off = () => (edition.updates.kind === "manual" ? ("manual" as const) : opts.allowed() ? null : ("off" as const));

  ipcMain.handle("updater:get-version", () => ({
    version: app.getVersion(),
    packaged: app.isPackaged,
  }));

  ipcMain.handle("updater:check", async () => {
    if (!app.isPackaged) return { ok: false as const, reason: "dev" as const };
    const why = off();
    if (why) return { ok: false as const, reason: why };
    try {
      if (!(await aim())) return { ok: true as const, versionInfo: app.getVersion(), available: false, update: null };
      const result = await autoUpdater.checkForUpdates();
      const info = result?.updateInfo ?? null;
      const version = info?.version ?? null;
      const available = !!version && version !== app.getVersion();
      const update = available && info
        ? ({
            version: info.version,
            currentVersion: app.getVersion(),
            releaseName: info.releaseName,
            releaseNotes: notesOf(info),
          } satisfies UpdateAvailablePayload)
        : null;
      return {
        ok: true as const,
        versionInfo: version,
        available,
        update,
      };
    } catch (err) {
      return {
        ok: false as const,
        reason: "error" as const,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle("updater:download", async () => {
    if (!app.isPackaged) return { ok: false as const, reason: "dev" as const };
    try {
      const version = pendingInfo?.version ?? "";
      if (version && downloadedVersion === version) {
        // 이미 받아 둠: 화면만 다시 맞춘다
        send(getWindow(), "updater:downloaded", { version, currentVersion: app.getVersion() });
        return { ok: true as const };
      }
      if (!downloading || downloading.version !== version) {
        const promise = process.platform === "darwin"
          ? downloadMacUpdate(getWindow)
          : autoUpdater.downloadUpdate().then(async (files) => {
              if (edition.updates.kind !== "releases") return;
              await checkSigned(files[0]!, path.basename(pendingInfo?.files?.[0]?.url ?? ""), version);
              downloadedVersion = version;
              autoUpdater.autoInstallOnAppQuit = true;
              clearDismissed();
              send(getWindow(), "updater:downloaded", { version, currentVersion: app.getVersion() });
            });
        downloading = { version, promise };
        promise.finally(() => { if (downloading?.promise === promise) downloading = null; }).catch(() => {});
      }
      await downloading.promise;
      return { ok: true as const };
    } catch (err) {
      return {
        ok: false as const,
        reason: "error" as const,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle("updater:install", async (_e, anyway?: unknown) => {
    if (!app.isPackaged) return { ok: false as const, reason: "dev" as const };
    if (anyway !== true && opts.busy() > 0) return { ok: false as const, reason: "busy" as const, message: String(opts.busy()) };
    if (edition.updates.kind === "releases" && !downloadedVersion) return { ok: false as const, reason: "error" as const, message: "Download the update first" };
    try {
      if (process.platform === "darwin") {
        installMacUpdate();
        return { ok: true as const, version: downloadedVersion };
      }
      autoUpdater.quitAndInstall(false, true);
      return { ok: true as const, version: downloadedVersion };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      send(getWindow(), "updater:error", { message });
      return {
        ok: false as const,
        reason: "error" as const,
        message,
      };
    }
  });

  ipcMain.handle("updater:dismiss", (_e, version: string) => {
    if (typeof version === "string" && version.length > 0) {
      writeDismissed(version);
    }
    return { ok: true as const };
  });

  // Dev / unpackaged, or a build without an update address: IPC only. No network update checks.
  if (!app.isPackaged || edition.updates.kind === "manual") return;

  // Said here as well, and not left to app-update.yml: a custom build must never be replaced by the original.
  if (edition.updates.kind === "feed") autoUpdater.setFeedURL({ provider: "generic", url: edition.updates.url, channel: "latest" });
  autoUpdater.autoDownload = false;
  // Not before its signature has been checked.
  autoUpdater.autoInstallOnAppQuit = process.platform !== "darwin" && edition.updates.kind !== "releases";
  autoUpdater.allowPrerelease = edition.custom;

  autoUpdater.on("update-available", (info) => {
    pendingInfo = info;
    const payload: UpdateAvailablePayload = {
      version: info.version,
      currentVersion: app.getVersion(),
      releaseName: info.releaseName,
      releaseNotes: notesOf(info),
    };
    send(getWindow(), "updater:available", payload);
  });

  autoUpdater.on("download-progress", (progress) => {
    if (process.platform === "darwin") return;
    const payload: UpdateProgressPayload = {
      percent: progress.percent,
      bytesPerSecond: progress.bytesPerSecond,
      transferred: progress.transferred,
      total: progress.total,
    };
    send(getWindow(), "updater:progress", payload);
  });

  autoUpdater.on("update-downloaded", (info) => {
    if (process.platform === "darwin" || edition.updates.kind === "releases") return;
    downloadedVersion = info.version;
    clearDismissed();
    send(getWindow(), "updater:downloaded", {
      version: info.version,
      currentVersion: app.getVersion(),
    });
  });

  // macOS: 받아 두고 재시작하지 않았으면 종료할 때 설치한다(Windows 의 autoInstallOnAppQuit 와 같은 동작)
  app.on("will-quit", () => {
    if (process.platform !== "darwin" || installStarted) return;
    if (!downloadedZipPath || !existsSync(downloadedZipPath)) return;
    try {
      spawnMacInstaller(false);
    } catch (err) {
      console.warn("[updater] install on quit failed:", err);
    }
  });

  autoUpdater.on("error", (err) => {
    opts.onError(err);
    send(getWindow(), "updater:error", {
      message: err?.message || String(err),
    });
  });

  const runCheck = () => {
    if (off()) return;
    void aim().then((there) => (there ? autoUpdater.checkForUpdates() : null)).catch(() => {
      /* surfaced via error event, or tried again later */
    });
  };

  // First check is driven by the intro splash (renderer `checkForUpdate`).
  // Keep a periodic check for long-running sessions.
  setInterval(runCheck, CHECK_INTERVAL_MS);
}
