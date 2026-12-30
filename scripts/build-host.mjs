/**
 * Bundles drift-host (apps/desktop/electron/host/main.ts) into one file for Node.
 *   node scripts/build-host.mjs [output folder]           the program alone, with node-pty from this checkout
 *   node scripts/build-host.mjs --package [output folder]  a folder and .tar.gz with its own Node, for the system this runs on
 */
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktop = path.join(repo, "apps/desktop");
const version = JSON.parse(readFileSync(path.join(desktop, "package.json"), "utf8")).version;

export async function buildHost(outfile) {
  await build({
    entryPoints: [path.join(desktop, "electron/host/main.ts")],
    outfile, bundle: true, platform: "node", target: "node22", format: "cjs", logLevel: "error",
    // Electron is named in types only; a call of it here would be a mistake and fails at once.
    external: ["node-pty", "electron", "bufferutil", "utf-8-validate"],
    alias: Object.fromEntries(["core", "host-local", "host-ssh"].map((p) => [`@drift/${p}`, path.join(repo, "packages", p, "src")])),
    define: { "process.env.DRIFT_HOST_VERSION": JSON.stringify(version) },
  });
  return outfile;
}

async function packageHost(out) {
  const target = `${process.platform}-${process.arch}`;
  const name = `drift-host-${version}-${target}`;
  const dir = path.join(out, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, "lib"), { recursive: true });
  await buildHost(path.join(dir, "lib/drift-host.cjs"));
  const pty = path.join(repo, "node_modules/node-pty");
  if (!existsSync(path.join(pty, "build/Release/pty.node")) && !existsSync(path.join(pty, "prebuilds", target))) throw new Error("node-pty is not built for this system");
  for (const d of ["lib", "package.json", "LICENSE", "build/Release", `prebuilds/${target}`]) {
    if (existsSync(path.join(pty, d))) cpSync(path.join(pty, d), path.join(dir, "node_modules/node-pty", d), { recursive: true, filter: (f) => !/\.(o|a|d|test\.js|map)$|obj\.target|\.deps/.test(f) });
  }
  const node = realpathSync(process.execPath);
  copyFileSync(node, path.join(dir, "node"));
  chmodSync(path.join(dir, "node"), 0o755);
  const license = path.resolve(path.dirname(node), "../LICENSE");
  if (existsSync(license)) copyFileSync(license, path.join(dir, "node.LICENSE"));
  writeFileSync(path.join(dir, "drift-host"), `#!/bin/sh\nd=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec "$d/node" --disable-warning=ExperimentalWarning "$d/lib/drift-host.cjs" "$@"\n`);
  chmodSync(path.join(dir, "drift-host"), 0o755);
  const tar = path.join(out, `${name}.tar.gz`);
  const r = spawnSync("tar", ["-czf", tar, "-C", out, name], { stdio: "inherit" });
  if (r.status !== 0) throw new Error("tar failed");
  const sha = createHash("sha256").update(readFileSync(tar)).digest("hex");
  writeFileSync(`${tar}.sha256`, `${sha}  ${path.basename(tar)}\n`);
  console.log(tar, sha);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const rest = process.argv.slice(2).filter((a) => a !== "--package");
  const out = path.resolve(rest[0] ?? path.join(desktop, "out/host"));
  mkdirSync(out, { recursive: true });
  if (process.argv.includes("--package")) await packageHost(out);
  else console.log(await buildHost(path.join(out, "drift-host.cjs")));
}
