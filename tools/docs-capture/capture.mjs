import { createServer } from "vite";
import config from "./vite.config.mjs";
import puppeteer from "puppeteer-core";
import { scenes } from "./scenes.mjs";
import fs from "node:fs";
const out = process.argv[3] || "out";
const only = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const server = await createServer({ ...config, configFile: false });
let b;
try {
  await server.listen();
  b = await puppeteer.launch({
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }),
    headless: true, defaultViewport: { width: 1600, height: 960, deviceScaleFactor: 2 },
  });
  for (const [name, sc] of Object.entries(scenes)) {
    if (only && only !== "all" && only !== name) continue;
    const p = await b.newPage();
    if (sc.viewport) await p.setViewport({ ...sc.viewport, deviceScaleFactor: 2 });
    const errs = [];
    p.on("pageerror", (e) => errs.push(e.message));
    await p.evaluateOnNewDocument((s) => { window.__scene = s; }, sc.scene || {});
    await p.goto(server.resolvedUrls.local[0], { waitUntil: "networkidle2" });
    await new Promise((r) => setTimeout(r, 1800));
    for (const [ev, payload] of sc.after || []) await p.evaluate((e, pl) => window.__emit(e, pl), ev, payload);
    if (sc.arrange) { await p.click("#btn-board-arrange"); await new Promise((r) => setTimeout(r, 1000)); }
    for (const fn of sc.steps || []) await fn(p);
    await new Promise((r) => setTimeout(r, 600));
    await p.screenshot({ path: `${out}/${sc.file}.png`, ...(sc.clip ? { clip: sc.clip } : {}) });
    console.log(name, "→", `${out}/${sc.file}.png`, errs.length ? "ERR: " + [...new Set(errs)].join("; ") : "");
    await p.close();
  }
} finally {
  try { await b?.close(); } finally { await server.close(); }
}
