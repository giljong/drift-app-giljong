/**
 * The key of the phone link on a computer without a key store of its system: a file only the account of the host can
 * read. Whoever gets into that account gets the key as well; docs-src/hosts.md says so.
 *
 * A file somebody else could have read is not used and not put right in silence: its key may be known already. Nothing
 * here writes a key, or a message that might hold one, anywhere else.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, existsSync, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SecretStore } from "../secret-store";

/** `key_place`: the data folder lies where no key may be. `key_folder`: the folder of the keys is a link or somebody else's. `key_open`: others could have read a key, or put it there. */
export type KeyTrouble = "" | "key_place" | "key_folder" | "key_open";
export type KeyFiles = SecretStore & { trouble: () => KeyTrouble };

const TEMPORARY = [os.tmpdir(), "/tmp", "/var/tmp", "/dev/shm", "/run"];
const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL } = constants;
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const codeOf = (err: unknown): string => String((err as NodeJS.ErrnoException)?.code ?? "failed");
const real = (p: string): string => { try { return realpathSync(p); } catch { return path.resolve(p); } };
const holds = (dir: string, p: string): boolean => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/** Where the keys of a host lie. */
export const keyFolder = (dataDir: string): string => path.join(dataDir, "keys");

/** The folder of a task may neither hold the keys nor be the folder of the keys. */
export const touchesKeys = (dataDir: string, folder: string): boolean => {
  const [keys, at] = [path.join(real(dataDir), "keys"), real(folder)];
  return holds(at, keys) || holds(keys, at);
};

/** Tests lie in a temporary folder: `temporary` and `upTo` say what is judged there. */
export function createKeyFiles(dataDir: string, o: { temporary?: string[]; upTo?: string } = {}): KeyFiles {
  const dir = keyFolder(dataDir);
  const file = (name: string): string => path.join(dir, `${name.replace(/[^\w-]/g, "_")}.key`);
  const open = new Map<string, string>();
  const me = process.getuid?.();
  let trouble: KeyTrouble = "";

  /** Not in a repository, not where files come and go, not below a folder everybody may write to. */
  function goodPlace(): boolean {
    const at = real(dataDir);
    if ((o.temporary ?? TEMPORARY).some((t) => holds(real(t), at))) return false;
    const upTo = o.upTo === undefined ? undefined : real(o.upTo);
    for (let p = at; p !== upTo; p = path.dirname(p)) {
      if (existsSync(path.join(p, ".git"))) return false;
      try { if (statSync(p).mode & 0o002) return false; } catch (err) { if (codeOf(err) !== "ENOENT") return false; }
      if (path.dirname(p) === p) break;
    }
    return true;
  }
  /** A link counts, also one that leads nowhere for now. */
  const there = (): boolean => !!lstatSync(dir, { throwIfNoEntry: false });
  /** Of this account and closed to all others. */
  function closedFolder(): boolean {
    const judge = (): { mine: boolean; closed: boolean } => { const s = lstatSync(dir); return { mine: s.isDirectory() && s.uid === me, closed: (s.mode & 0o777) === 0o700 }; };
    const s = judge();
    if (!s.mine) return false;
    if (s.closed) return true;
    chmodSync(dir, 0o700);
    return judge().closed;
  }
  function read(at: string): void {
    let fd: number;
    try { fd = openSync(at, O_RDONLY | NOFOLLOW); } catch (err) {
      // A link in its place, or a file of somebody else.
      if (/^(ELOOP|EACCES|EPERM)$/.test(codeOf(err))) trouble = "key_open";
      else if (codeOf(err) !== "ENOENT") console.warn("[keys] could not be read", codeOf(err));
      return;
    }
    try {
      const s = fstatSync(fd);
      if (!s.isFile() || s.uid !== me || s.mode & 0o077) trouble = "key_open";
      else open.set(at, readFileSync(fd, "utf8"));
    } catch (err) {
      console.warn("[keys] could not be read", codeOf(err));
    } finally {
      closeSync(fd);
    }
  }
  /** Closed to others from its first moment; under its name only when it is whole and on the disk. */
  function write(at: string, value: string): void {
    const tmp = path.join(dir, `.new-${randomBytes(6).toString("hex")}.key`);
    const fd = openSync(tmp, O_WRONLY | O_CREAT | O_EXCL | NOFOLLOW, 0o600);
    try {
      try {
        fchmodSync(fd, 0o600);
        const s = fstatSync(fd);
        // A disk that knows no permissions, such as one of Windows: nothing has been written yet.
        if (s.uid !== me || (s.mode & 0o777) !== 0o600) throw Object.assign(new Error("open to others"), { code: "EPERM" });
        writeFileSync(fd, value);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, at);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
    const d = openSync(dir, O_RDONLY);
    try { fsyncSync(d); } finally { closeSync(d); }
  }

  return {
    /** Judged anew each time: permissions can change while the host runs. */
    async ready(): Promise<void> {
      open.clear();
      trouble = "";
      if (!goodPlace()) { trouble = "key_place"; return; }
      if (!there()) return;
      try {
        if (!closedFolder()) { trouble = "key_folder"; return; }
        for (const f of readdirSync(dir)) if (f.startsWith(".new-")) rmSync(path.join(dir, f), { force: true }); else if (f.endsWith(".key")) read(path.join(dir, f));
      } catch (err) {
        console.warn("[keys] could not be read", codeOf(err));
      }
    },
    trouble: () => trouble,
    available: async () => me !== undefined && goodPlace(),
    has: (name) => { try { lstatSync(file(name)); return true; } catch { return false; } },
    get: (name) => open.get(file(name)) ?? "",
    /** Empty removes it. */
    async set(name, value): Promise<boolean> {
      const at = file(name);
      try {
        if (!value) {
          // Behind a link lies something that is not ours to remove.
          if (there() && !closedFolder()) return false;
          open.delete(at);
          rmSync(at, { force: true });
          return true;
        }
        if (me === undefined || !goodPlace()) return false;
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        // Judged once more now that it is there: a link on the way to it shows only then.
        if (!closedFolder() || !goodPlace()) return false;
        // Should it become part of a repository one day, neither the keys nor the phones of this host do.
        const ignore = path.join(dataDir, ".gitignore");
        if (!existsSync(ignore)) writeFileSync(ignore, "*\n", { mode: 0o600 });
        write(at, value);
        open.delete(at);
        read(at);
        return open.get(at) === value;
      } catch (err) {
        console.warn("[keys] could not be written", codeOf(err));
        return false;
      }
    },
  };
}
