/**
 * PDFs and pictures of documents, drawn in a hidden window without network:
 * whatever a document contains, it cannot fetch or send anything.
 */
import { BrowserWindow } from "electron";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { officeHtml } from "./doc-tools";

const SIZE = { width: 1100, height: 1400 };
const MAX_FILE = 60 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

type Picture = { data: string; mimeType: string; pages: number };

export function createDocWindow(deps: { viewer: () => string }) {
  /** One at a time: a document can be heavy, and nobody is watching. */
  let queue: Promise<unknown> = Promise.resolve();

  function withWindow<T>(url: string, fn: (win: BrowserWindow) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const win = new BrowserWindow({
        ...SIZE,
        show: false,
        useContentSize: true,
        webPreferences: { offscreen: true, partition: "drift-doc", sandbox: true, contextIsolation: false, nodeIntegration: false, disableDialogs: true },
      });
      const wc = win.webContents;
      const home = new URL(url).origin;
      wc.session.webRequest.onBeforeRequest((d, done) => {
        const local = /^(file|data|blob|devtools):/.test(d.url) || (home !== "null" && d.url.startsWith(home));
        done({ cancel: !local });
      });
      wc.setWindowOpenHandler(() => ({ action: "deny" }));
      wc.on("will-navigate", (e) => e.preventDefault());
      wc.session.setPermissionRequestHandler((_w, _p, done) => done(false));
      let timer: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([
          (async () => {
            await win.loadURL(url);
            return fn(win);
          })(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("The document took too long.")), TIMEOUT_MS);
          }),
        ]);
      } finally {
        clearTimeout(timer);
        if (!win.isDestroyed()) win.destroy();
      }
    };
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  }

  /** `html` is written next to nothing of the user's: its pictures use absolute paths. */
  async function withHtml<T>(html: string, base: string, fn: (win: BrowserWindow) => Promise<T>): Promise<T> {
    const dir = mkdtempSync(path.join(os.tmpdir(), "drift-doc-"));
    const file = path.join(dir, "page.html");
    try {
      writeFileSync(file, html.replace("<style>", `<base href="${pathToFileURL(base + path.sep).href}"><style>`), "utf8");
      return await withWindow(pathToFileURL(file).href, fn);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const b64 = (file: string): string => {
    const buf = readFileSync(file);
    if (buf.length > MAX_FILE) throw new Error("The file is too large.");
    return buf.toString("base64");
  };
  const pdf = <T>(source: string | Buffer, call: (data: string) => string): Promise<T> => {
    const data = JSON.stringify(typeof source === "string" ? b64(source) : source.toString("base64"));
    return withWindow(deps.viewer(), (win) => win.webContents.executeJavaScript(call(data)) as Promise<T>);
  };

  async function shoot(win: BrowserWindow, page: number): Promise<Picture> {
    const wc = win.webContents;
    const height = (await wc.executeJavaScript("document.documentElement.scrollHeight")) as number;
    // Windows may give the window less height than asked for.
    const view = (await wc.executeJavaScript("window.innerHeight")) as number;
    const pages = Math.max(1, Math.ceil(height / view));
    await wc.executeJavaScript(`window.scrollTo(0, ${(Math.min(page, pages) - 1) * view}); new Promise((r) => requestAnimationFrame(() => setTimeout(r, 250)))`);
    const image = await wc.capturePage();
    return { data: image.toJPEG(85).toString("base64"), mimeType: "image/jpeg", pages };
  }

  const printed = (win: BrowserWindow): Promise<Buffer> =>
    win.webContents.printToPDF({ pageSize: "A4", printBackground: true, preferCSSPageSize: true, margins: { top: 0.7, bottom: 0.7, left: 0.7, right: 0.7 } });

  async function pdfPicture(source: string | Buffer, page: number): Promise<Picture> {
    const r = await pdf<{ url: string; pages: number }>(source, (d) => `window.driftDoc.picture(${d}, ${Math.floor(page)})`);
    return { data: r.url.slice(r.url.indexOf(",") + 1), mimeType: "image/jpeg", pages: r.pages };
  }

  return {
    pdfText: (file: string): Promise<string> => pdf<string>(file, (d) => `window.driftDoc.text(${d})`),
    async picture(file: string, page = 1): Promise<Picture | null> {
      const ext = path.extname(file).toLowerCase();
      if (ext === ".pdf") return pdfPicture(file, page);
      if (ext === ".html" || ext === ".htm") return withWindow(pathToFileURL(file).href, (win) => shoot(win, page));
      const html = officeHtml(file);
      // Printed first, so that pages are A4 pages and slides are slides.
      return html === null ? null : pdfPicture(await withHtml(html, path.dirname(file), printed), page);
    },
    pdfFromHtmlFile: (file: string): Promise<Buffer> => withWindow(pathToFileURL(file).href, printed),
    pdfFromHtml: (html: string, base: string): Promise<Buffer> => withHtml(html, base, printed),
  };
}

export type DocWindow = ReturnType<typeof createDocWindow>;
