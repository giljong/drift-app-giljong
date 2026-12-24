#!/usr/bin/env node
/**
 * Licence texts of everything that ships in the desktop app: the npm packages it depends on and
 * the bundled programs. Writes apps/desktop/resources/THIRD-PARTY-NOTICES.txt (not committed).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = path.join(root, "apps/desktop");
const read = (dir) => JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));

/** Where node would find `name` from `dir`. */
function find(name, dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    const at = path.join(d, "node_modules", name);
    if (existsSync(path.join(at, "package.json"))) return at;
    if (d === path.dirname(d)) return null;
  }
}

const seen = new Map();
function walk(dir) {
  const pkg = read(dir);
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
    const at = find(name, dir);
    if (!at) continue; // optional, not for this system
    const p = read(at);
    const key = `${p.name}@${p.version}`;
    if (seen.has(key)) continue;
    seen.set(key, { p, at });
    walk(at);
  }
}
walk(app);

const FILES = /^(licen[cs]e|copying|notice)([.-].*)?$/i;
const textOf = (dir) => readdirSync(dir).filter((f) => FILES.test(f)).map((f) => readFileSync(path.join(dir, f), "utf8").trim()).join("\n\n");
const missing = [];
const parts = [...seen.entries()]
  .filter(([name]) => !name.startsWith("@drift/"))
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([name, { p, at }]) => {
    const licence = typeof p.license === "string" ? p.license : (p.license?.type ?? p.licenses?.map((l) => l.type).join(" or ") ?? "");
    const text = textOf(at);
    if (!licence && !text) missing.push(name);
    return `${name}\nLicence: ${licence || "see below"}${p.homepage ? `\n${p.homepage}` : ""}\n\n${text || "(The package names its licence but contains no text of it.)"}`;
  });
// Programs and code that are not npm packages.
parts.push(
  "agent-desktop (bundled program)\nLicence: Apache-2.0\nhttps://github.com/vercel-labs/agent-desktop",
  "Win32-OpenSSH (bundled programs)\nLicence: BSD and others, see the project\nhttps://github.com/PowerShell/Win32-OpenSSH",
  `PokeTokenBar (parts of the creature game)\n\n${readFileSync(path.join(app, "electron/potomon/LICENSE-PokeTokenBar"), "utf8").trim()}`,
  "Electron and Chromium\nSee LICENSE.electron.txt and LICENSES.chromium.html in the installation folder."
);

if (missing.length) console.warn(`No licence found for: ${missing.join(", ")}`);
const line = `\n\n${"=".repeat(80)}\n\n`;
writeFileSync(path.join(app, "resources/THIRD-PARTY-NOTICES.txt"), `Drift contains the following third-party software.${line}${parts.join(line)}\n`, "utf8");
console.log(`${parts.length} notices written`);
