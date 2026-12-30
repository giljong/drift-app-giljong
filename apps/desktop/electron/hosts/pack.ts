/**
 * Files of a folder in one file: a line of JSON that says what follows, then the contents one after the other. Not
 * compressed, so that nothing can grow while it is unpacked, and with no way to say "link" or "device".
 */
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, rmSync, writeSync } from "node:fs";
import path from "node:path";
import { faultOfNames, type NameFault } from "../../src/shared/received-names";

export type PackFile = { path: string; size: number; sha: string; run?: true };
export type PackHead = { drift: "pack"; files: PackFile[]; gone?: string[] };
export type PackLimits = { file: number; all: number; count: number };
export const PACK_LIMITS: PackLimits = { file: 100 * 1024 * 1024, all: 1024 * 1024 * 1024, count: 20_000 };
export type PackError = "not_a_pack" | "too_many" | "file_too_big" | "all_too_big" | "damaged" | "disk_full" | "write_failed" | `name_${NameFault}`;
const MAX_HEAD = 16 * 1024 * 1024;
const PIECE = 1024 * 1024;

/** Made again by whoever needs it, or not to be handed on without being asked for by name. */
const SKIP = new Set(["node_modules", ".git", ".hg", ".svn", ".venv", "venv", "__pycache__", ".gradle", ".next", ".turbo", ".cache", ".drift-host", ".DS_Store", "Thumbs.db"]);
const SECRET_RE = /^(\.env(\..*)?|.*\.(pem|key|p12|pfx|jks|keystore)|id_(rsa|dsa|ecdsa|ed25519)|\.netrc|credentials(\.json)?)$/i;
const TEMPLATE_RE = /^\.env\.(example|sample|template)$/i;
export const isSecretName = (file: string): boolean => { const name = file.slice(file.lastIndexOf("/") + 1); return SECRET_RE.test(name) && !TEMPLATE_RE.test(name); };

export type Listing = { files: Array<{ path: string; size: number; run?: true }>; /** Left out: they look like secrets. */ secrets: string[]; /** Links and other things that are no plain files. */ odd: string[]; tooBig: string[]; more: boolean };
/** What would be sent of a folder. Reads names and sizes only. */
export function listFolder(root: string, limits: PackLimits = PACK_LIMITS): Listing {
  const out: Listing = { files: [], secrets: [], odd: [], tooBig: [], more: false };
  const walk = (dir: string): void => {
    for (const d of readdirSync(path.join(root, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (out.more) return;
      const name = dir ? `${dir}/${d.name}` : d.name;
      if (SKIP.has(d.name)) continue;
      if (d.isDirectory()) { walk(name); continue; }
      if (!d.isFile()) { out.odd.push(name); continue; }
      if (isSecretName(d.name)) { out.secrets.push(name); continue; }
      const s = lstatSync(path.join(root, name));
      if (s.size > limits.file) { out.tooBig.push(name); continue; }
      if (out.files.length >= limits.count) { out.more = true; return; }
      out.files.push({ path: name, size: s.size, ...(s.mode & 0o100 && process.platform !== "win32" ? { run: true as const } : {}) });
    }
  };
  walk("");
  return out;
}

function copyHashed(from: string, to: number | null): { size: number; sha: string } {
  // A link that took the place of the file since it was listed is not followed.
  const fd = openSync(from, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!fstatSync(fd).isFile()) throw new Error("not a file");
    const hash = createHash("sha256");
    const buf = Buffer.allocUnsafe(PIECE);
    let size = 0;
    for (let n; (n = readSync(fd, buf, 0, PIECE, null)) > 0; size += n) {
      hash.update(buf.subarray(0, n));
      if (to !== null) writeSync(to, buf, 0, n);
    }
    return { size, sha: hash.digest("hex") };
  } finally {
    closeSync(fd);
  }
}
export const hashFile = (file: string): string => copyHashed(file, null).sha;

export function writePack(root: string, files: ReadonlyArray<{ path: string; run?: true }>, to: string, gone: string[] = []): PackHead {
  const head: PackHead = { drift: "pack", files: files.map((f) => { const { size, sha } = copyHashed(path.join(root, f.path), null); return { path: f.path, size, sha, ...(f.run ? { run: true as const } : {}) }; }), ...(gone.length ? { gone } : {}) };
  const fd = openSync(to, "wx", 0o600);
  try {
    writeSync(fd, `${JSON.stringify(head)}\n`);
    for (const f of head.files) {
      const { sha } = copyHashed(path.join(root, f.path), fd);
      if (sha !== f.sha) throw new Error(`changed while it was read: ${f.path}`);
    }
  } finally {
    closeSync(fd);
  }
  return head;
}

/** Unpacks into a new, empty folder of ours, or leaves nothing. The whole list is judged before the first file is written. */
export function readPack(from: string, to: string, limits: PackLimits = PACK_LIMITS): { ok: true; head: PackHead } | { error: PackError; name?: string } {
  const fd = openSync(from, "r");
  const buf = Buffer.allocUnsafe(PIECE);
  let have = Buffer.alloc(0);
  const more = (): boolean => { const n = readSync(fd, buf, 0, PIECE, null); have = Buffer.concat([have, buf.subarray(0, n)]); return n > 0; };
  try {
    let end = -1;
    while ((end = have.indexOf(10)) < 0) if (have.length > MAX_HEAD || !more()) return { error: "not_a_pack" };
    let head: PackHead;
    try { head = JSON.parse(have.subarray(0, end).toString("utf8")) as PackHead; } catch { return { error: "not_a_pack" }; }
    if (head?.drift !== "pack" || !Array.isArray(head.files) || !head.files.every((f) => f && typeof f.path === "string" && Number.isInteger(f.size) && f.size >= 0 && typeof f.sha === "string")) return { error: "not_a_pack" };
    const gone = Array.isArray(head.gone) ? head.gone.filter((g): g is string => typeof g === "string") : [];
    if (head.files.length > limits.count) return { error: "too_many" };
    const bad = faultOfNames(head.files.map((f) => f.path)) ?? faultOfNames(gone);
    if (bad) return { error: `name_${bad.fault}`, name: bad.name };
    have = have.subarray(end + 1);
    let all = 0;
    mkdirSync(to, { recursive: true, mode: 0o700 });
    for (const f of head.files) {
      if (f.size > limits.file) return { error: "file_too_big", name: f.path };
      if ((all += f.size) > limits.all) return { error: "all_too_big" };
      const file = path.join(to, f.path);
      mkdirSync(path.dirname(file), { recursive: true });
      const out = openSync(file, "wx", f.run === true ? 0o755 : 0o644);
      const hash = createHash("sha256");
      let left = f.size;
      try {
        while (left > 0) {
          if (!have.length && !more()) return { error: "damaged", name: f.path };
          const part = have.subarray(0, Math.min(left, have.length));
          writeSync(out, part);
          hash.update(part);
          have = have.subarray(part.length);
          left -= part.length;
        }
      } finally {
        closeSync(out);
      }
      if (hash.digest("hex") !== f.sha) return { error: "damaged", name: f.path };
    }
    // Something after what was announced: it is not what it says it is.
    if (have.length || more()) return { error: "damaged" };
    return { ok: true, head: { drift: "pack", files: head.files, ...(gone.length ? { gone } : {}) } };
  } catch (err) {
    return { error: (err as NodeJS.ErrnoException).code === "ENOSPC" ? "disk_full" : "write_failed" };
  } finally {
    closeSync(fd);
  }
}
/** `readPack`, and nothing is left when it was refused. */
export function unpack(from: string, to: string, limits?: PackLimits): ReturnType<typeof readPack> {
  const r = readPack(from, to, limits);
  if ("error" in r) rmSync(to, { recursive: true, force: true });
  return r;
}
