#!/usr/bin/env node
/**
 * Download the prebuilt agent-desktop CLI (vercel-labs/agent-desktop, Apache-2.0)
 * into apps/desktop/resources/agent-desktop/<platform>-<arch>/ so Drift ships it
 * and users never have to install it.
 *
 * Usage: node scripts/fetch-agent-desktop.mjs <darwin|win32> [arch ...]
 *   darwin → arm64 + x64 by default, win32 → x64 by default.
 * Archives are verified against the release's checksums.txt.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const VERSION = "1.4.1";
const BASE = `https://github.com/vercel-labs/agent-desktop/releases/download/v${VERSION}`;
const TARGETS = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "win32-x64": "x86_64-pc-windows-msvc",
};
const DEFAULT_ARCHS = { darwin: ["arm64", "x64"], win32: ["x64"] };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outRoot = path.join(root, "apps/desktop/resources/agent-desktop");

async function get(url) {
  const res = await fetch(url, { headers: { "User-Agent": "drift-fetch-agent-desktop" } });
  if (!res.ok) throw new Error(`Download failed HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function withRetry(fn, attempts = 5) {
  let last;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      console.warn(`Attempt ${i}/${attempts} failed: ${err instanceof Error ? err.message : err}`);
      if (i < attempts) await new Promise((r) => setTimeout(r, Math.min(30_000, 1000 * 2 ** (i - 1))));
    }
  }
  throw last;
}

async function fetchOne(key, checksums) {
  const dir = path.join(outRoot, key);
  const stamp = path.join(dir, ".version");
  const exe = path.join(dir, key.startsWith("win32") ? "agent-desktop.exe" : "agent-desktop");
  if (existsSync(exe) && existsSync(stamp) && (await readFile(stamp, "utf8")).trim() === VERSION) {
    console.log(`agent-desktop ${key} already present (${VERSION})`);
    return;
  }
  const asset = `agent-desktop-v${VERSION}-${TARGETS[key]}.tar.gz`;
  const expected = checksums.get(asset);
  if (!expected) throw new Error(`No checksum for ${asset}`);
  console.log(`Downloading ${asset}`);
  const data = await withRetry(() => get(`${BASE}/${asset}`));
  const actual = createHash("sha256").update(data).digest("hex");
  if (actual !== expected) throw new Error(`Checksum mismatch for ${asset}: ${actual} != ${expected}`);

  const tmp = await mkdtemp(path.join(os.tmpdir(), "drift-agent-desktop-"));
  try {
    const archive = path.join(tmp, asset);
    await writeFile(archive, data);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    // bsdtar ships with macOS and Windows 10+; GNU tar on Linux. Use a relative
    // archive path with cwd so "C:\" paths are not read as a remote host.
    // By its full path on Windows: Git Bash puts a GNU tar first, which cannot write to "C:\\".
    const tar = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
    execFileSync(tar, ["-xzf", asset, "-C", dir], { cwd: tmp, stdio: "inherit" });
    if (!existsSync(exe)) throw new Error(`${path.basename(exe)} missing after extract — archive layout changed?`);
    if (!key.startsWith("win32")) {
      for (const f of readdirSync(dir)) chmodSync(path.join(dir, f), 0o755);
    }
    await writeFile(stamp, `${VERSION}\n`, "utf8");
    console.log(`Installed agent-desktop ${VERSION} → ${dir}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function main() {
  const [platform, ...archArgs] = process.argv.slice(2);
  if (!DEFAULT_ARCHS[platform]) throw new Error("Usage: fetch-agent-desktop.mjs <darwin|win32> [arch ...]");
  const archs = archArgs.length ? archArgs : DEFAULT_ARCHS[platform];
  const keys = archs.map((a) => `${platform}-${a}`);
  for (const k of keys) if (!TARGETS[k]) throw new Error(`Unsupported target ${k}`);

  const text = (await withRetry(() => get(`${BASE}/checksums.txt`))).toString("utf8");
  const checksums = new Map(
    text.split(/\r?\n/).map((l) => l.trim().split(/\s+/)).filter((p) => p.length === 2).map(([h, n]) => [n, h])
  );
  for (const k of keys) await fetchOne(k, checksums);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
