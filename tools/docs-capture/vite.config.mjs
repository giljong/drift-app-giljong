import { defineConfig, normalizePath } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, "../../apps/desktop");
const pk = (p) => path.resolve(desktop, "../../packages", p, "src");
export default defineConfig({
  root: desktop,
  base: "./",
  resolve: { alias: { "@drift/core": pk("core"), "@drift/host-local": pk("host-local"), "@drift/host-ssh": pk("host-ssh") } },
  server: { host: "127.0.0.1", port: 0, fs: { allow: [desktop, here, path.resolve(desktop, "../../packages"), path.resolve(desktop, "../../node_modules")] } },
  plugins: [{
    name: "inject-stub",
    transformIndexHtml: () => [{ tag: "script", attrs: { src: "/@fs/" + normalizePath(path.resolve(here, "stub.js")) }, injectTo: "head-prepend" }],
  }],
});
