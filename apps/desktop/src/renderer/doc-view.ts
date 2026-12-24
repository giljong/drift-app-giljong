/** Hidden page behind doc_read / doc_view (electron/doc-window.ts): pdf.js without a native canvas module. */
import { openPdfDocument } from "./pdf-view.js";

const MAX_PAGES = 300;

declare global {
  interface Window {
    driftDoc: { text: (b64: string) => Promise<string>; picture: (b64: string, page: number) => Promise<{ url: string; pages: number }> };
  }
}

const bytes = (b64: string): Uint8Array => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

window.driftDoc = {
  async text(b64) {
    const doc = await openPdfDocument(bytes(b64)).promise;
    const out: string[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
      const items = (await (await doc.getPage(n)).getTextContent()).items as Array<{ str?: string; hasEOL?: boolean }>;
      const text = items.map((i) => (i.str ?? "") + (i.hasEOL ? "\n" : "")).join("").replace(/[ \t]+/g, " ").trim();
      out.push(`## Page ${n} of ${doc.numPages}\n${text || "(no text: the page is a picture; use doc_view)"}`);
    }
    return out.join("\n\n");
  },
  async picture(b64, page) {
    const doc = await openPdfDocument(bytes(b64)).promise;
    const p = await doc.getPage(Math.min(Math.max(1, page), doc.numPages));
    const base = p.getViewport({ scale: 1 });
    const viewport = p.getViewport({ scale: Math.min(2, 1400 / Math.max(base.width, base.height)) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await p.render({ canvas, viewport }).promise;
    return { url: canvas.toDataURL("image/jpeg", 0.85), pages: doc.numPages };
  },
};
document.documentElement.dataset.ready = "1";
