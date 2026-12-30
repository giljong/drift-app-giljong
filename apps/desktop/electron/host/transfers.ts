/** Files on their way over the connection, in pieces. What arrives is counted while it arrives: a stated size proves nothing. */
import { createHash, randomUUID, type Hash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";
import { FILE_PIECE } from "../../src/shared/host-protocol";

const MAX_OPEN = 8;
/** Not taken up again after so long: a connection may have ended in the middle. */
const STALE_MS = 60 * 60_000;
/** A file that arrived is copied by the task that uses it. An instruction that has not gone out yet may still name it. */
const KEEP_MS = 7 * 24 * 60 * 60_000;
const PART = ".part";

type In = { dir: string; file: string; fd: number; size: number; got: number; hash: Hash; at: number };
type Out = { fd: number; size: number; at: number; after?: () => void };

export function createTransfers(root: string, maxFile: number) {
  const incoming = new Map<string, In>();
  const outgoing = new Map<string, Out>();
  // Half files of a run that was cut off: nothing refers to them.
  for (const d of names()) if (d.endsWith(PART)) rmSync(path.join(root, d), { recursive: true, force: true });

  function names(): string[] { try { return readdirSync(root); } catch { return []; } }

  function drop(id: string): void {
    const x = incoming.get(id);
    if (!x) return;
    incoming.delete(id);
    try { closeSync(x.fd); } catch { /* is closed */ }
    rmSync(x.dir, { recursive: true, force: true });
  }
  function shut(id: string): void {
    const x = outgoing.get(id);
    if (!x) return;
    outgoing.delete(id);
    try { closeSync(x.fd); } catch { /* is closed */ }
    x.after?.();
  }
  function tidy(): void {
    const old = Date.now() - STALE_MS;
    for (const [id, x] of incoming) if (x.at < old) drop(id);
    for (const [id, x] of outgoing) if (x.at < old) shut(id);
    for (const d of names()) {
      const at = path.join(root, d);
      try { if (!d.endsWith(PART) && Date.now() - statSync(at).mtimeMs > KEEP_MS) rmSync(at, { recursive: true, force: true }); } catch { /* the next time */ }
    }
  }

  return {
    begin(name: unknown, size: unknown): { id: string } | { error: string } {
      tidy();
      if (incoming.size >= MAX_OPEN) return { error: "too_many" };
      if (typeof size !== "number" || !Number.isInteger(size) || size < 0) return { error: "bad_input" };
      if (size > maxFile) return { error: "file_too_big" };
      const plain = path.basename(String(name ?? "").replace(/[\\\x00-\x1f]/g, "_")).slice(0, 200);
      const id = randomUUID();
      const dir = path.join(root, id + PART);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = path.join(dir, !plain || plain === "." || plain === ".." ? "file" : plain);
      incoming.set(id, { dir, file, fd: openSync(file, "wx", 0o600), size, got: 0, hash: createHash("sha256"), at: Date.now() });
      return { id };
    },
    piece(id: string, data: unknown): { ok: true } | { error: string } {
      const x = incoming.get(id);
      if (!x) return { error: "no_transfer" };
      const bytes = Buffer.from(String(data ?? ""), "base64");
      if (x.got + bytes.length > x.size) { drop(id); return { error: "file_too_big" }; }
      try {
        writeSync(x.fd, bytes);
      } catch (err) {
        drop(id);
        return { error: (err as NodeJS.ErrnoException).code === "ENOSPC" ? "disk_full" : "write_failed" };
      }
      x.hash.update(bytes);
      x.got += bytes.length;
      x.at = Date.now();
      return { ok: true };
    },
    /** Complete and as it was sent: the file is there to be used, once. */
    end(id: string, sha256: unknown): { path: string } | { error: string } {
      const x = incoming.get(id);
      if (!x) return { error: "no_transfer" };
      if (x.got !== x.size || x.hash.digest("hex") !== sha256) { drop(id); return { error: "damaged" }; }
      incoming.delete(id);
      closeSync(x.fd);
      const dir = path.join(root, id);
      renameSync(x.dir, dir);
      return { path: path.join(dir, path.basename(x.file)) };
    },
    /** `after`: the file was made for this and is not needed any longer. */
    offer(file: string, after?: () => void): { id: string; size: number } | { error: string } {
      tidy();
      if (outgoing.size >= MAX_OPEN) { after?.(); return { error: "too_many" }; }
      const s = statSync(file);
      if (!s.isFile()) { after?.(); return { error: "not_found" }; }
      const id = randomUUID();
      outgoing.set(id, { fd: openSync(file, "r"), size: s.size, at: Date.now(), after });
      return { id, size: s.size };
    },
    read(id: string, at: unknown): { data: string; end: boolean } | { error: string } {
      const x = outgoing.get(id);
      if (!x || typeof at !== "number" || !Number.isInteger(at) || at < 0) return { error: "no_transfer" };
      const buf = Buffer.alloc(Math.min(FILE_PIECE, Math.max(0, x.size - at)));
      const n = buf.length ? readSync(x.fd, buf, 0, buf.length, at) : 0;
      x.at = Date.now();
      const end = at + n >= x.size || n === 0;
      if (end) shut(id);
      return { data: buf.subarray(0, n).toString("base64"), end };
    },
    dispose(): void {
      for (const id of [...incoming.keys()]) drop(id);
      for (const id of [...outgoing.keys()]) shut(id);
    },
  };
}
export type Transfers = ReturnType<typeof createTransfers>;
