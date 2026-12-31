import { build } from "vite";
import electron from "electron";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import config from "./vite.config.mjs";

const here = import.meta.dirname;
const out = path.resolve(here, "../../out");
await mkdir(out, { recursive: true });
const artifacts = await mkdtemp(path.join(out, "ui-"));
console.log(artifacts);
const root = await mkdtemp(path.join(tmpdir(), "drift-ui-"));
try {
  // No dev server, production main/preload, or inherited CLI credentials.
  await build({
    configFile: false, envFile: false, root: config.root, base: "./",
    resolve: config.resolve, logLevel: "error",
    plugins: [{
      name: "fixture",
      transformIndexHtml: {
        order: "pre",
        handler: html => html.replace(/<link[^>]*cdn\.jsdelivr\.net[^>]*>/g, "")
          .replace('/src/renderer/main.ts', '../../tools/docs-capture/fixture.js'),
      },
    }],
    build: { target: "chrome130", outDir: path.join(root, "dist"), minify: false },
  });
  console.log("렌더러 빌드 완료", root);
  const env = { UI_OUTPUT: artifacts, UI_WORKSPACE: process.argv.includes("--workspace") ? "1" : "", HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
    TMPDIR: root, TEMP: root, TMP: root, XDG_CONFIG_HOME: root, XDG_CACHE_HOME: root };
  for (const key of ["SystemRoot", "WINDIR", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XAUTHORITY", "LANG"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const child = spawn(electron, [path.join(here, "window.cjs"), "--user-data-dir=" + path.join(root, "profile"),
    "--use-mock-keychain", "--password-store=basic"], { cwd: root, env, stdio: "inherit", timeout: 60000 });
  const stop = () => child.kill();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", code => resolve(code ?? 1));
  });
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
}
