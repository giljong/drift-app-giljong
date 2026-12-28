/** Two computers for the tests of files between them: the other one is another home folder, and `ssh` runs its last word there. */
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";
import type { SavedSession } from "@drift/core";
import { createSshPlace, remoteDir, type KnownCopy } from "../electron/tasks/place";

export const session = { id: "h", name: "Box", host: "box.example", user: "me", port: 22 } as unknown as SavedSession;
export let dir = "", local = "", far = "", ssh = "";
export const git = (...a: string[]): string => execFileSync("git", ["-C", local, ...a], { encoding: "utf8" }).trim();
export const put = (root: string, name: string, text: string): void => { mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); writeFileSync(path.join(root, name), text); };
export const read = (root: string, name: string): string => readFileSync(path.join(root, name), "utf8");
export const there = (): string => path.join(far, ".drift/work/t1");
/** As the service asks: a folder that is there already is one that an earlier session worked in. */
export const place = () => {
  const p = createSshPlace({ session, dir: remoteDir(undefined, "t1"), local, ssh });
  let used = false;
  const known = (): KnownCopy | undefined => { const k = !used && existsSync(there()) ? {} : undefined; used = true; return k; };
  return { ...p, pull: (k = known()) => p.pull(k), push: (o: Parameters<typeof p.push>[0] = {}) => p.push({ known: known(), ...o }), remove: (k = known()) => p.remove(k) };
};

/** The other side's git, with `body` run when `when` is among its words, once. */
export const shim = (when: string, body: string): void => {
  const bin = path.join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase "$*" in *"${when}"*) if [ ! -e '${dir}/shim' ]; then : > '${dir}/shim'; ${body}; fi;; esac\nexec '${real}' "$@"\n`);
  chmodSync(path.join(bin, "git"), 0o755);
  writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\ncd '${far}' && PATH='${bin}':"$PATH" HOME='${far}' exec sh -c "$last"\n`);
};

export const again = (when: string, body: string): void => { rmSync(path.join(dir, "shim"), { force: true }); shim(when, body); };

/** Names and marks as version beta.2 of this left them. */
export const asOld = (note: string): void => {
  const far = (...a: string[]): string => execFileSync("git", ["-C", there(), ...a], { encoding: "utf8" }).trim();
  far("update-ref", "-d", "refs/drift/done");
  writeFileSync(path.join(there(), ".git/drift-work"), "");
  for (const r of git("for-each-ref", "--format=%(refname)", "refs/drift").split("\n")) git("update-ref", "-d", r);
  if (note) git("update-ref", "refs/drift/t1-0123456789ab", note);
};

export function twoComputers(): void {
  // One repository is made for the file; every case gets its own copy of it.
  let first = "";
  beforeAll(() => {
    first = local = realpathSync(mkdtempSync(path.join(os.tmpdir(), "drift-place-first-")));
    execFileSync("git", ["init", "-q", local]);
    put(local, "a.txt", "one\ntwo\nthree\nfour\nfive\n");
    put(local, ".gitignore", "secret\n");
    git("add", "-A");
    git("commit", "-qm", "first");
  });
  afterAll(() => rmSync(first, { recursive: true, force: true }));
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "drift-place-test-")));
    local = path.join(dir, "local");
    far = path.join(dir, "far");
    cpSync(first, local, { recursive: true, preserveTimestamps: true });
    mkdirSync(far);
    ssh = path.join(dir, "ssh");
    writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\ncd '${far}' && HOME='${far}' exec sh -c "$last"\n`);
    chmodSync(ssh, 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
}
