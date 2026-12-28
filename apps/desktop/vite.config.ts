import { defineConfig } from "vite";
import electron from "vite-plugin-electron/simple";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { cpSync, createReadStream, existsSync, statSync } from "node:fs";
import type { Plugin } from "vite";

const desktopRoot = path.dirname(fileURLToPath(import.meta.url));
const verify = process.env.DRIFT_VERIFY_BUILD === "1";
const mainOutput = verify ? "out/verify/dist-electron" : "dist-electron";

/**
 * pdf.js CJK CMaps + standard fonts, served at ./pdfjs/ (dev) and copied into
 * dist/pdfjs (build). PDFs that don't embed their Korean fonts need them.
 */
function pdfjsAssets(): Plugin {
  const src = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  const dirs = ["cmaps", "standard_fonts"];
  return {
    name: "drift-pdfjs-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = req.url?.match(/\/pdfjs\/(cmaps|standard_fonts)\/([^?#]+)/);
        if (!m) return next();
        const file = path.join(src, m[1]!, path.basename(decodeURIComponent(m[2]!)));
        if (!existsSync(file) || !statSync(file).isFile()) return next();
        createReadStream(file).pipe(res);
      });
    },
    writeBundle(options) {
      const out = options.dir ?? path.resolve(desktopRoot, "dist");
      for (const d of dirs) cpSync(path.join(src, d), path.join(out, "pdfjs", d), { recursive: true });
    },
  };
}

export default defineConfig({
  root: desktopRoot,
  // Electron loads the renderer via file:// — absolute /asset paths break.
  base: "./",
  resolve: {
    alias: {
      "@drift/core": path.resolve(desktopRoot, "../../packages/core/src"),
      "@drift/host-local": path.resolve(
        desktopRoot,
        "../../packages/host-local/src"
      ),
      "@drift/host-ssh": path.resolve(
        desktopRoot,
        "../../packages/host-ssh/src"
      ),
    },
  },
  plugins: [
    pdfjsAssets(),
    electron({
      main: {
        entry: "electron/main.ts",
        vite: {
          build: {
            outDir: mainOutput,
            rollupOptions: {
              external: [
                "electron",
                // ws(socket.io-client 의 하위 의존성)가 선택적으로 require 한다. 번들에 넣으면 해석 실패 → 외부로 둔다
                "bufferutil",
                "utf-8-validate",
                "electron-updater",
                "node-pty",
                /^node:/,
              ],
            },
          },
          resolve: {
            alias: {
              "@drift/core": path.resolve(
                desktopRoot,
                "../../packages/core/src"
              ),
              "@drift/host-local": path.resolve(
                desktopRoot,
                "../../packages/host-local/src"
              ),
              "@drift/host-ssh": path.resolve(
                desktopRoot,
                "../../packages/host-ssh/src"
              ),
            },
          },
        },
      },
      preload: {
        input: "electron/preload.ts",
        vite: {
          build: {
            outDir: mainOutput,
            rollupOptions: {
              external: ["electron"],
            },
          },
        },
      },
      renderer: {},
    }),
  ],
  build: {
    // Electron ships a modern Chromium. Vite's default target (chrome87) lowers
    // `r ||= {}` in xterm's requestMode and drops the `let r` — vim's DECRQM query
    // then throws ReferenceError and freezes the terminal.
    target: "chrome130",
    outDir: verify ? "out/verify/dist" : "dist",
    emptyOutDir: true,
    rollupOptions: { input: { index: path.resolve(desktopRoot, "index.html"), docview: path.resolve(desktopRoot, "docview.html") } },
  },
  server: {
    port: 5173,
  },
});
