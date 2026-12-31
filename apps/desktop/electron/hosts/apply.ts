/**
 * Puts files that were received, and checked, into a folder without Git. Each is compared with what was sent and with
 * what lies there now: one that both sides changed is put beside the other, never over it. Nothing is removed.
 */
import { randomUUID } from "node:crypto";
import { chmodSync, constants, copyFileSync, lstatSync, mkdirSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { besideName, faultOfNames, influences, receivedNameKey } from "../../src/shared/received-names";
import { hashFile, type PackHead } from "./pack";

export type FileStand = "new" | "changed" | "both" | "same";
export type Compared = { path: string; stand: FileStand; influence?: true };
type Base = Readonly<Record<string, string>>;

/** The hash of a file, null when there is none, "odd" for a link or anything else that is no plain file. */
function hashAt(root: string, name: string): string | null {
  const s = lstatSync(path.join(root, name), { throwIfNoEntry: false });
  return !s ? null : s.isFile() ? hashFile(path.join(root, name)) : "odd";
}

export function compare(root: string, head: PackHead, base: Base): { files: Compared[]; /** Removed over there; only told. */ gone: string[] } {
  const loud = new Set(influences(head.files.map((f) => f.path)));
  return {
    files: head.files.map((f) => {
      const here = hashAt(root, f.path);
      const stand: FileStand = here === f.sha ? "same" : here === null ? (base[f.path] ? "both" : "new") : here === base[f.path] ? "changed" : "both";
      return { path: f.path, stand, ...(loud.has(f.path) ? { influence: true as const } : {}) };
    }),
    gone: (head.gone ?? []).filter((g) => hashAt(root, g) !== null),
  };
}

/** Every folder on the way is a folder of its own, and still inside the project: none is a link that leads elsewhere. */
function safeParent(root: string, name: string): string | null {
  const real = realpathSync(root);
  let at = real;
  for (const part of name.split("/").slice(0, -1)) {
    at = path.join(at, part);
    const s = lstatSync(at, { throwIfNoEntry: false });
    if (!s) mkdirSync(at);
    else if (!s.isDirectory()) return null;
    // A junction counts as a folder on Windows, and shows where it leads only like this.
    if (realpathSync(at) !== at) return null;
  }
  return path.join(at, name.split("/").at(-1)!);
}

export type Applied = { ok: true; written: string[]; beside: Array<{ path: string; as: string }>; /** Copies of what was replaced. */ kept: string } | { error: "outside" | "name" | "write_failed" | "disk_full"; name?: string };
/**
 * `only`: what the user chose. `there`: names in the folder now, which a new one may not turn into on a disk that ignores case.
 * Everything is copied beside its place first and only then renamed, so that a full disk leaves the old files.
 */
export function applyPack(root: string, staged: string, head: PackHead, base: Base, o: { only: readonly string[]; host: string; keep: string; there?: readonly string[] }): Applied {
  const chosen = head.files.filter((f) => o.only.includes(f.path));
  const clash = faultOfNames(chosen.map((f) => f.path), o.there);
  if (clash) return { error: "name", name: clash.name };
  // Reserve the whole selection before naming any conflict copies, including future directories.
  const reserved = new Set<string>();
  for (const name of [...(o.there ?? []), ...chosen.map((f) => f.path)]) {
    for (let n = name; n !== "." && !reserved.has(receivedNameKey(n)); n = path.posix.dirname(n)) {
      reserved.add(receivedNameKey(n));
    }
  }
  const steps: Array<{ tmp: string; to: string; name: string; old: boolean }> = [];
  const beside: Array<{ path: string; as: string }> = [];
  const written: string[] = [];
  const done: typeof steps = [];
  try {
    for (const f of compare(root, { ...head, files: chosen }, base).files) {
      if (f.stand === "same") continue;
      const as = f.stand === "both" ? besideName(f.path, o.host, (n) => reserved.has(receivedNameKey(n)) || !!lstatSync(path.join(root, n), { throwIfNoEntry: false })) : f.path;
      reserved.add(receivedNameKey(as));
      const to = safeParent(root, as);
      if (!to) { for (const s of steps) rmSync(s.tmp, { force: true }); return { error: "outside", name: f.path }; }
      const tmp = path.join(path.dirname(to), `.drift-in-${randomUUID()}`);
      // Only clean up files we successfully created ourselves.
      copyFileSync(path.join(staged, f.path), tmp, constants.COPYFILE_EXCL);
      steps.push({ tmp, to, name: as, old: f.stand === "changed" });
      // A file that stays keeps who may read and run it.
      if (f.stand === "changed") chmodSync(tmp, statSync(to).mode & 0o777);
      if (as === f.path) written.push(as);
      else beside.push({ path: f.path, as });
    }
    for (const s of steps.filter((x) => x.old)) {
      const copy = path.join(o.keep, s.name);
      mkdirSync(path.dirname(copy), { recursive: true });
      copyFileSync(s.to, copy);
    }
    for (const s of steps) {
      // Looked at again: the folder may have become a link since.
      if (safeParent(root, s.name) !== s.to) throw Object.assign(new Error("moved"), { code: "OUTSIDE", at: s.name });
      renameSync(s.tmp, s.to);
      done.push(s);
    }
    return { ok: true, written, beside, kept: o.keep };
  } catch (err) {
    for (const s of steps) rmSync(s.tmp, { force: true });
    // What was replaced already goes back; a half of a result is none.
    for (const s of done) { if (s.old) copyFileSync(path.join(o.keep, s.name), s.to); else rmSync(s.to, { force: true }); }
    const code = (err as NodeJS.ErrnoException).code;
    return { error: code === "ENOSPC" ? "disk_full" : code === "OUTSIDE" ? "outside" : "write_failed" };
  }
}
