import { defineConfig } from "vite";
import electron from "vite-plugin-electron/simple";
import path from "node:path";
import { cpSync, createReadStream, existsSync, statSync } from "node:fs";
import type { Plugin } from "vite";

/**
 * pdf.js CJK CMaps + standard fonts, served at ./pdfjs/ (dev) and copied into
 * dist/pdfjs (build). PDFs that don't embed their Korean fonts need them.
 */
function pdfjsAssets(): Plugin {
  const src = path.dirname(require.resolve("pdfjs-dist/package.json"));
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
      const out = options.dir ?? path.resolve(__dirname, "dist");
      for (const d of dirs) cpSync(path.join(src, d), path.join(out, "pdfjs", d), { recursive: true });
    },
  };
}

export default defineConfig({
  root: path.resolve(__dirname),
  // Electron loads the renderer via file:// — absolute /asset paths break.
  base: "./",
  resolve: {
    alias: {
      "@drift/core": path.resolve(__dirname, "../../packages/core/src"),
      "@drift/host-local": path.resolve(
        __dirname,
        "../../packages/host-local/src"
      ),
      "@drift/host-ssh": path.resolve(
        __dirname,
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
            outDir: "dist-electron",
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
                __dirname,
                "../../packages/core/src"
              ),
              "@drift/host-local": path.resolve(
                __dirname,
                "../../packages/host-local/src"
              ),
              "@drift/host-ssh": path.resolve(
                __dirname,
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
            outDir: "dist-electron",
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
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: { input: { index: path.resolve(__dirname, "index.html"), docview: path.resolve(__dirname, "docview.html") } },
  },
  server: {
    port: 5173,
  },
});
